import type { AnimationPlayer, AnimationState, Model3D } from '@pixi/3d';
import type { AnimatedSprite, FrameObject, Texture } from 'pixi.js';
import { prepareStepTicker } from './updatables';

/* -------------------------------------------------------------------------- */
/* 3D Model Animator (Weight-Ramped Cross-Fade & One-Shot Return)             */
/* -------------------------------------------------------------------------- */

export interface ModelAnimator3DOptions {
  /** Default locomotion clip returned to after one-shot clips finish. */
  readonly defaultClip?: string;
  /** Default cross-fade duration in seconds. Defaults to `0.25`. */
  readonly defaultFadeSeconds?: number;
  /** Initial clip to start playing immediately (if present). */
  readonly initialClip?: string;
}

export interface ModelClipPlayOptions {
  readonly loop?: boolean;
  readonly speed?: number;
  readonly restart?: boolean;
}

export interface ModelOneShotOptions {
  /** Clip to automatically return to once the one-shot finishes (defaults to `defaultClip` or previous locomotion clip). */
  readonly returnTo?: string;
  /** Optional cross-fade duration when entering the one-shot. Defaults to `0.1`. */
  readonly fadeInSeconds?: number;
  /** Optional cross-fade duration when returning to the locomotion clip. Defaults to `0.15`. */
  readonly fadeOutSeconds?: number;
  /** Playback speed multiplier. Defaults to `1`. */
  readonly speed?: number;
  /** Optional callback fired when the one-shot finishes. */
  readonly onComplete?: () => void;
}

export interface ModelAnimator3D {
  readonly player: AnimationPlayer;
  /** Immediately play `clip`, stopping all other active clips. */
  play(clip: string, options?: ModelClipPlayOptions): AnimationState;
  /** Smoothly cross-fade from the current clip to `clip` via relative weight ramping. */
  crossFadeTo(
    clip: string,
    durationSeconds?: number,
    options?: Omit<ModelClipPlayOptions, 'restart'>,
  ): AnimationState;
  /**
   * Play a non-looping one-shot clip from `t = 0` (`gotoAndPlay(0)`) and automatically
   * return to `returnTo` (or the prior locomotion clip) when finished.
   */
  playOneShot(clip: string, options?: ModelOneShotOptions): AnimationState;
  /** Stop every clip and clear any active cross-fade. */
  stop(): void;
  /** Explicitly step cross-fade weights and `player.update(ticker)` (`autoUpdate: false`). */
  update(dtSeconds: number): void;
  /** Current active clip label, or `null` when stopped. */
  getCurrentClip(): string | null;
  /** Whether a cross-fade transition is currently in progress. */
  isFading(): boolean;
  /** Clean up callbacks and stop playback. */
  dispose(): void;
}

function resolveAnimationPlayer(
  target: Model3D | AnimationPlayer,
): AnimationPlayer {
  if (typeof (target as Partial<AnimationPlayer>).getState === 'function') {
    return target as AnimationPlayer;
  }
  const model = target as Model3D;
  if (model.player === undefined) {
    throw new Error(
      '[brought/render] createModelAnimator3D requires a Model3D with an AnimationPlayer (model.player is undefined).',
    );
  }
  return model.player;
}

/**
 * Create an `autoUpdate: false` 3D clip animator supporting smooth weight-ramped
 * `crossFadeTo(clip, durationSeconds)` and one-shot clips that return cleanly to
 * locomotion clips without touching `Ticker.shared`.
 */
export function createModelAnimator3D(
  target: Model3D | AnimationPlayer,
  options: ModelAnimator3DOptions = {},
): ModelAnimator3D {
  const player = resolveAnimationPlayer(target);
  player.autoUpdate = false;

  const defaultFadeSeconds = Math.max(0, options.defaultFadeSeconds ?? 0.25);
  let locomotionClip: string | null = options.defaultClip ?? null;
  let currentClip: string | null = null;
  let currentState: AnimationState | null = null;
  let fadingOutState: AnimationState | null = null;
  let fadingOutSavedSpeed: number | null = null;
  let fadingOutSavedLoop: boolean | null = null;
  let fadeElapsed = 0;
  let fadeDuration = 0;
  let disposed = false;

  interface PendingOneShot {
    readonly state: AnimationState;
    readonly returnTo: string | null;
    readonly fadeOut: number;
    readonly speed: number;
    readonly onComplete?: () => void;
    completedNotified: boolean;
    fadeOutStarted: boolean;
  }

  let pendingOneShot: PendingOneShot | null = null;
  let fadingOutOneShot: PendingOneShot | null = null;

  const clearFade = (notifyOneShot = false): void => {
    if (fadingOutState !== null) {
      fadingOutState.onComplete = null;
      if (fadingOutSavedSpeed !== null) {
        fadingOutState.animationSpeed = fadingOutSavedSpeed;
        fadingOutSavedSpeed = null;
      }
      if (fadingOutSavedLoop !== null) {
        fadingOutState.loop = fadingOutSavedLoop;
        fadingOutSavedLoop = null;
      }
      fadingOutState.stop();
      fadingOutState.weight = 1;
      fadingOutState = null;
    }
    const finishedOneShot = fadingOutOneShot;
    fadingOutOneShot = null;
    fadeElapsed = 0;
    fadeDuration = 0;
    if (
      notifyOneShot &&
      finishedOneShot !== null &&
      !finishedOneShot.completedNotified
    ) {
      finishedOneShot.completedNotified = true;
      finishedOneShot.onComplete?.();
    }
  };

  const freezeStateAtEndPose = (state: AnimationState, speed: number): void => {
    if (fadingOutSavedSpeed === null) {
      fadingOutSavedSpeed = speed;
      fadingOutSavedLoop = state.loop;
    }
    state.time = speed < 0 ? 0 : state.animation.duration;
    state.animationSpeed = 0;
    state.loop = true;
    state.play();
  };

  const play = (
    clip: string,
    playOptions: ModelClipPlayOptions = {},
  ): AnimationState => {
    pendingOneShot = null;
    clearFade(false);
    if (currentState !== null) {
      currentState.onComplete = null;
    }
    player.stop();

    const state = player.getState(clip);
    state.loop = playOptions.loop ?? true;
    state.animationSpeed = playOptions.speed ?? 1;
    state.weight = 1;
    state.onComplete = null;

    if (playOptions.restart ?? true) {
      state.gotoAndPlay(0);
    } else {
      state.play();
    }

    currentClip = clip;
    currentState = state;
    if (state.loop) {
      locomotionClip = clip;
    }
    return state;
  };

  const crossFadeTo = (
    clip: string,
    durationSeconds: number = defaultFadeSeconds,
    fadeOptions: Omit<ModelClipPlayOptions, 'restart'> = {},
  ): AnimationState => {
    const nextState = player.getState(clip);
    const loop = fadeOptions.loop ?? true;
    const speed = fadeOptions.speed ?? 1;

    if (
      currentState === null ||
      currentState === nextState ||
      !Number.isFinite(durationSeconds) ||
      durationSeconds <= 0
    ) {
      return play(clip, { loop, speed, restart: currentState !== nextState });
    }

    pendingOneShot = null;
    clearFade(false);

    fadingOutState = currentState;
    fadingOutState.onComplete = null;
    fadingOutState.weight = 1;

    currentState = nextState;
    currentClip = clip;
    currentState.loop = loop;
    currentState.animationSpeed = speed;
    currentState.weight = 0;
    currentState.onComplete = null;
    currentState.gotoAndPlay(0);

    fadeElapsed = 0;
    fadeDuration = durationSeconds;

    if (loop) {
      locomotionClip = clip;
    }
    return currentState;
  };

  const beginOneShotFadeOut = (
    oneShot: PendingOneShot,
    alreadyAtEnd: boolean,
  ): void => {
    if (disposed || oneShot.fadeOutStarted) {
      return;
    }
    oneShot.fadeOutStarted = true;
    if (pendingOneShot === oneShot) {
      pendingOneShot = null;
    }

    if (oneShot.returnTo === null) {
      if (alreadyAtEnd && !oneShot.completedNotified) {
        oneShot.completedNotified = true;
        oneShot.onComplete?.();
      }
      return;
    }

    if (oneShot.fadeOut <= 0) {
      if (!oneShot.completedNotified) {
        oneShot.completedNotified = true;
        oneShot.onComplete?.();
      }
      play(oneShot.returnTo, { loop: true, restart: true });
      return;
    }

    const outgoing = oneShot.state;
    const nextState = player.getState(oneShot.returnTo);
    if (outgoing === nextState) {
      if (alreadyAtEnd && !oneShot.completedNotified) {
        oneShot.completedNotified = true;
        oneShot.onComplete?.();
      }
      play(oneShot.returnTo, { loop: true, restart: true });
      return;
    }

    clearFade(false);

    if (alreadyAtEnd) {
      // Hold the completed one-shot at its end pose while blending out so
      // `@pixi/3d` blends both clips instead of snapping immediately to `returnTo`.
      freezeStateAtEndPose(outgoing, oneShot.speed);
    } else {
      outgoing.onComplete = () => {
        if (disposed) {
          return;
        }
        outgoing.onComplete = null;
        if (!oneShot.completedNotified) {
          oneShot.completedNotified = true;
          oneShot.onComplete?.();
        }
        if (
          fadingOutState === outgoing &&
          fadeDuration > 0 &&
          fadeElapsed < fadeDuration
        ) {
          freezeStateAtEndPose(outgoing, oneShot.speed);
        }
      };
    }

    fadingOutState = outgoing;
    fadingOutState.weight = 1;
    fadingOutOneShot = oneShot;

    currentState = nextState;
    currentClip = oneShot.returnTo;
    currentState.loop = true;
    currentState.animationSpeed = 1;
    currentState.weight = 0;
    currentState.onComplete = null;
    currentState.gotoAndPlay(0);
    locomotionClip = oneShot.returnTo;

    fadeElapsed = 0;
    fadeDuration = oneShot.fadeOut;
  };

  const playOneShot = (
    clip: string,
    oneShotOptions: ModelOneShotOptions = {},
  ): AnimationState => {
    const returnTo = oneShotOptions.returnTo ?? locomotionClip;
    const fadeIn = Math.max(0, oneShotOptions.fadeInSeconds ?? 0.1);
    const fadeOut = Math.max(0, oneShotOptions.fadeOutSeconds ?? 0.15);
    const speed = oneShotOptions.speed ?? 1;

    const state =
      currentState !== null && currentState !== player.getState(clip) && fadeIn > 0
        ? crossFadeTo(clip, fadeIn, { loop: false, speed })
        : play(clip, { loop: false, speed, restart: true });

    const oneShot: PendingOneShot = {
      state,
      returnTo,
      fadeOut,
      speed,
      onComplete: oneShotOptions.onComplete,
      completedNotified: false,
      fadeOutStarted: false,
    };
    pendingOneShot = oneShot;

    state.onComplete = () => {
      if (disposed || pendingOneShot !== oneShot) {
        return;
      }
      state.onComplete = null;
      if (!oneShot.completedNotified) {
        oneShot.completedNotified = true;
        oneShot.onComplete?.();
      }
      beginOneShotFadeOut(oneShot, true);
    };

    return state;
  };

  if (options.initialClip !== undefined) {
    play(options.initialClip, { loop: true, restart: true });
  } else if (options.defaultClip !== undefined) {
    play(options.defaultClip, { loop: true, restart: true });
  }

  return {
    player,
    play,
    crossFadeTo,
    playOneShot,
    stop(): void {
      pendingOneShot = null;
      clearFade(false);
      if (currentState !== null) {
        currentState.onComplete = null;
      }
      player.stop();
      currentClip = null;
      currentState = null;
    },
    update(dtSeconds: number): void {
      if (disposed || !Number.isFinite(dtSeconds) || dtSeconds <= 0) {
        return;
      }

      if (fadingOutState !== null && currentState !== null && fadeDuration > 0) {
        fadeElapsed += dtSeconds;
        const t = Math.min(1, fadeElapsed / fadeDuration);
        currentState.weight = t;
        fadingOutState.weight = 1 - t;
        if (t >= 1) {
          clearFade(true);
          currentState.weight = 1;
        }
      }

      const ticker = prepareStepTicker(dtSeconds);
      player.update(ticker);

      if (
        pendingOneShot !== null &&
        !pendingOneShot.fadeOutStarted &&
        pendingOneShot.returnTo !== null &&
        pendingOneShot.fadeOut > 0 &&
        pendingOneShot.state.playing
      ) {
        const st = pendingOneShot.state;
        const absSpeed = Math.abs(st.animationSpeed);
        if (absSpeed > 0) {
          const remaining =
            st.animationSpeed > 0
              ? (st.animation.duration - st.time) / absSpeed
              : st.time / absSpeed;
          if (remaining <= pendingOneShot.fadeOut + 1e-6) {
            beginOneShotFadeOut(pendingOneShot, false);
          }
        }
      }
    },
    getCurrentClip(): string | null {
      return currentClip;
    },
    isFading(): boolean {
      return fadingOutState !== null;
    },
    dispose(): void {
      if (disposed) {
        return;
      }
      disposed = true;
      pendingOneShot = null;
      clearFade(false);
      if (currentState !== null) {
        currentState.onComplete = null;
      }
      player.stop();
      currentClip = null;
      currentState = null;
    },
  };
}

/* -------------------------------------------------------------------------- */
/* 2D Sprite Animator (Clip Map, Swap-Freeze Fix, Aseprite/Ritmo-FX Durations)*/
/* -------------------------------------------------------------------------- */

/**
 * Minimal Aseprite / Ritmo-FX spritesheet structure holding per-frame millisecond durations.
 */
export interface AsepriteSpritesheetLike {
  readonly textures: Readonly<Record<string, Texture>>;
  readonly data?: {
    readonly frames?: Readonly<Record<string, { readonly duration?: number }>>;
  };
}

/**
 * Parse Aseprite or Ritmo-FX per-frame millisecond `duration` values from a loaded
 * PixiJS `Spritesheet` into a `FrameObject[]` ready for `AnimatedSprite` or
 * {@link createSpriteAnimator2D}.
 */
export function parseAsepriteFrameDurations(
  sheet: AsepriteSpritesheetLike,
  frameKeys?: readonly string[],
  defaultDurationMs = 100,
): FrameObject[] {
  const keys = frameKeys ?? Object.keys(sheet.textures);
  const frameData = sheet.data?.frames;
  const fallbackMs = Math.max(1, defaultDurationMs);
  const result: FrameObject[] = [];

  for (const key of keys) {
    const texture = sheet.textures[key];
    if (texture === undefined) {
      throw new Error(
        `[brought/render] parseAsepriteFrameDurations: missing texture for frame "${key}".`,
      );
    }
    const rawDuration = frameData?.[key]?.duration;
    const time =
      typeof rawDuration === 'number' &&
      Number.isFinite(rawDuration) &&
      rawDuration > 0
        ? rawDuration
        : fallbackMs;
    result.push({ texture, time });
  }

  return result;
}

/**
 * Named 2D sprite animation clip definition.
 */
export interface SpriteClip2D {
  /** Frame textures or `{ texture, time }` millisecond frame objects. */
  readonly frames: readonly Texture[] | readonly FrameObject[];
  /** Playback rate in frames per second (used when `frames` is `Texture[]` without `durationsMs`). Defaults to `12`. */
  readonly fps?: number;
  /** Optional per-frame durations in milliseconds (Aseprite/Ritmo-FX style) paired with `Texture[]`. */
  readonly durationsMs?: readonly number[];
  /** Whether the clip loops. Defaults to `true`. */
  readonly loop?: boolean;
}

export interface SpriteAnimator2DOptions {
  /** Initial clip to start playing immediately. */
  readonly initialClip?: string;
  /** Default speed multiplier applied on top of clip FPS / frame timings. Defaults to `1`. */
  readonly speed?: number;
}

export interface SpriteAnimator2D {
  readonly sprite: AnimatedSprite;
  /** Play a named clip, automatically calling `gotoAndPlay(0)` to prevent Pixi's `.textures` swap freeze. */
  play(
    clipName: string,
    options?: { readonly forceRestart?: boolean; readonly onComplete?: () => void },
  ): void;
  /** Play a non-looping one-shot clip and optionally return to `returnTo` on completion. */
  playOneShot(
    clipName: string,
    returnTo?: string | null,
    onComplete?: () => void,
  ): void;
  /** Stop animation playback cleanly. */
  stop(): void;
  /** Adjust global speed multiplier (`> 0` forward, `< 0` reverse). */
  setSpeed(multiplier: number): void;
  /** Advance the `AnimatedSprite` explicitly by `dtSeconds` (`autoUpdate: false`). */
  update(dtSeconds: number): void;
  /** Query the active clip name, or `null` if none has started. */
  getCurrentClip(): string | null;
  /** Check whether a clip name exists in the clip map. */
  hasClip(clipName: string): boolean;
  /** Detach callbacks and stop playback without destroying shared textures. */
  dispose(): void;
}

function isFrameObjectArray(
  frames: readonly Texture[] | readonly FrameObject[],
): frames is readonly FrameObject[] {
  const first = frames[0] as Partial<FrameObject> | undefined;
  return (
    first !== undefined &&
    typeof first === 'object' &&
    'texture' in first &&
    'time' in first
  );
}

function resolveClipFrames(clip: SpriteClip2D): {
  readonly textures: Texture[] | FrameObject[];
  readonly baseSpeed: number;
} {
  if (clip.frames.length === 0) {
    throw new Error(
      '[brought/render] SpriteClip2D requires at least one frame.',
    );
  }

  if (isFrameObjectArray(clip.frames)) {
    return {
      textures: clip.frames.map((f) => ({ texture: f.texture, time: f.time })),
      baseSpeed: 1,
    };
  }

  if (clip.durationsMs !== undefined && clip.durationsMs.length > 0) {
    const texList = clip.frames as readonly Texture[];
    const frames: FrameObject[] = texList.map((texture, idx) => {
      const ms = clip.durationsMs?.[idx] ?? clip.durationsMs?.[clip.durationsMs.length - 1] ?? 100;
      return {
        texture,
        time: Math.max(1, ms),
      };
    });
    return {
      textures: frames,
      baseSpeed: 1,
    };
  }

  const fps = clip.fps ?? 12;
  return {
    textures: [...(clip.frames as readonly Texture[])],
    baseSpeed: fps / 60,
  };
}

/**
 * Create an `autoUpdate: false` 2D `AnimatedSprite` controller with named clips,
 * FPS timing, Aseprite/Ritmo-FX millisecond `duration` support, and automatic
 * `gotoAndPlay(0)` on `.textures` swaps so swapped clips and replayed one-shots
 * never freeze on frame 0 or the final frame.
 */
export function createSpriteAnimator2D(
  sprite: AnimatedSprite,
  clips: Readonly<Record<string, SpriteClip2D>>,
  options: SpriteAnimator2DOptions = {},
): SpriteAnimator2D {
  sprite.autoUpdate = false;
  sprite.stop();

  const resolvedClips = new Map<
    string,
    { readonly textures: Texture[] | FrameObject[]; readonly baseSpeed: number; readonly loop: boolean }
  >();

  for (const [name, clip] of Object.entries(clips)) {
    const resolved = resolveClipFrames(clip);
    resolvedClips.set(name, {
      ...resolved,
      loop: clip.loop ?? true,
    });
  }

  let currentClip: string | null = null;
  let lastLoopingClip: string | null = null;
  let speedMultiplier = options.speed ?? 1;
  let disposed = false;

  const play = (
    clipName: string,
    playOptions?: { readonly forceRestart?: boolean; readonly onComplete?: () => void },
  ): void => {
    if (disposed) {
      return;
    }
    const entry = resolvedClips.get(clipName);
    if (entry === undefined) {
      throw new Error(
        `[brought/render] SpriteAnimator2D: unknown clip "${clipName}".`,
      );
    }

    const switching = currentClip !== clipName;
    const forceRestart = playOptions?.forceRestart ?? false;

    if (!switching && !forceRestart && sprite.playing) {
      return;
    }

    currentClip = clipName;
    if (entry.loop) {
      lastLoopingClip = clipName;
    }
    if (switching) {
      // Assigning `.textures` in PixiJS stops playback and resets to frame 0;
      // we always explicitly call `gotoAndPlay(0)` below so it never freezes.
      sprite.textures = entry.textures;
    }
    sprite.loop = entry.loop;
    sprite.animationSpeed = entry.baseSpeed * speedMultiplier;
    sprite.onComplete = playOptions?.onComplete ?? undefined;
    sprite.gotoAndPlay(0);
  };

  const playOneShot = (
    clipName: string,
    returnTo?: string | null,
    onComplete?: () => void,
  ): void => {
    if (disposed) {
      return;
    }
    const entry = resolvedClips.get(clipName);
    if (entry === undefined) {
      throw new Error(
        `[brought/render] SpriteAnimator2D: unknown clip "${clipName}".`,
      );
    }

    const resolvedReturn =
      returnTo !== undefined ? returnTo : (lastLoopingClip ?? currentClip);
    const fallbackClip = resolvedReturn !== clipName ? resolvedReturn : null;
    currentClip = clipName;
    sprite.textures = entry.textures;
    sprite.loop = false;
    sprite.animationSpeed = entry.baseSpeed * speedMultiplier;
    sprite.onComplete = () => {
      if (disposed) {
        return;
      }
      sprite.onComplete = undefined;
      onComplete?.();
      if (fallbackClip !== null && resolvedClips.has(fallbackClip)) {
        play(fallbackClip, { forceRestart: true });
      }
    };
    sprite.gotoAndPlay(0);
  };

  if (options.initialClip !== undefined) {
    play(options.initialClip, { forceRestart: true });
  }

  return {
    sprite,
    play,
    playOneShot,
    stop(): void {
      sprite.onComplete = undefined;
      sprite.stop();
    },
    setSpeed(multiplier: number): void {
      if (!Number.isFinite(multiplier)) {
        return;
      }
      speedMultiplier = multiplier;
      if (currentClip !== null) {
        const entry = resolvedClips.get(currentClip);
        if (entry !== undefined) {
          sprite.animationSpeed = entry.baseSpeed * speedMultiplier;
        }
      }
    },
    update(dtSeconds: number): void {
      if (disposed || !Number.isFinite(dtSeconds) || dtSeconds <= 0) {
        return;
      }
      if (!sprite.playing) {
        return;
      }
      const ticker = prepareStepTicker(dtSeconds);
      sprite.update(ticker);
    },
    getCurrentClip(): string | null {
      return currentClip;
    },
    hasClip(clipName: string): boolean {
      return resolvedClips.has(clipName);
    },
    dispose(): void {
      if (disposed) {
        return;
      }
      disposed = true;
      sprite.onComplete = undefined;
      sprite.stop();
    },
  };
}

/* -------------------------------------------------------------------------- */
/* View-Only Presentation Tween Runner (NEVER for src/sim/)                   */
/* -------------------------------------------------------------------------- */

/**
 * Pure easing function mapping normalized progress `t` in `[0, 1]` to eased progress.
 */
export type ViewEasingFn = (t: number) => number;

/**
 * Built-in view-layer easing curve names.
 */
export type ViewEasingName =
  | 'linear'
  | 'easeInQuad'
  | 'easeOutQuad'
  | 'easeInOutQuad'
  | 'easeOutCubic'
  | 'easeInOutCubic'
  | 'easeOutBack';

/**
 * Standard view-layer easing curves for UI, camera juice, hit flashes, and squash/stretch.
 *
 * **VIEW-ONLY**: Never use in deterministic `src/sim/` code.
 */
export const VIEW_EASINGS: Readonly<Record<ViewEasingName, ViewEasingFn>> =
  Object.freeze({
    linear: (t: number) => t,
    easeInQuad: (t: number) => t * t,
    easeOutQuad: (t: number) => 1 - (1 - t) * (1 - t),
    easeInOutQuad: (t: number) =>
      t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) * (-2 * t + 2) * 0.5,
    easeOutCubic: (t: number) => 1 - (1 - t) * (1 - t) * (1 - t),
    easeInOutCubic: (t: number) =>
      t < 0.5
        ? 4 * t * t * t
        : 1 - (-2 * t + 2) * (-2 * t + 2) * (-2 * t + 2) * 0.5,
    easeOutBack: (t: number) => {
      const c1 = 1.70158;
      const c3 = c1 + 1;
      const u = t - 1;
      return 1 + c3 * u * u * u + c1 * u * u;
    },
  });

export interface ViewTweenOptions {
  readonly from: number;
  readonly to: number;
  readonly durationSeconds: number;
  readonly delaySeconds?: number;
  readonly ease?: ViewEasingName | ViewEasingFn;
  /** Number of additional repeats (`0` = play once, `Infinity` = loop forever). Defaults to `0`. */
  readonly repeat?: number;
  /** Reverse direction on alternating repeats. Defaults to `false`. */
  readonly yoyo?: boolean;
  readonly onUpdate: (value: number, progress: number) => void;
  readonly onComplete?: () => void;
}

export interface ViewTweenHandle {
  cancel(): void;
  readonly active: boolean;
}

export interface ViewTweenRunner {
  /** Start a scalar presentation tween stepped strictly by `update(dtSeconds)`. */
  to(options: ViewTweenOptions): ViewTweenHandle;
  /** Tween one or more numeric properties on a view object (e.g. sprite `alpha`, `scale.x`). */
  toTarget<TTarget extends Record<string, number>>(
    target: TTarget,
    props: Partial<Record<keyof TTarget, number>>,
    options: {
      readonly durationSeconds: number;
      readonly delaySeconds?: number;
      readonly ease?: ViewEasingName | ViewEasingFn;
      readonly onComplete?: () => void;
    },
  ): ViewTweenHandle;
  /** Advance all active presentation tweens by `dtSeconds`. */
  update(dtSeconds: number): void;
  /** Cancel every active tween without firing `onComplete`. */
  cancelAll(): void;
  /** Count of currently active tweens. */
  readonly activeCount: number;
  /** Cancel all active tweens and release references. */
  dispose(): void;
}

interface ActiveViewTween {
  from: number;
  to: number;
  readonly duration: number;
  delayRemaining: number;
  elapsed: number;
  remainingRepeats: number;
  readonly yoyo: boolean;
  readonly ease: ViewEasingFn;
  readonly onUpdate: (value: number, progress: number) => void;
  readonly onComplete?: () => void;
  active: boolean;
}

function resolveEasing(ease?: ViewEasingName | ViewEasingFn): ViewEasingFn {
  if (typeof ease === 'function') {
    return ease;
  }
  return VIEW_EASINGS[ease ?? 'easeOutCubic'];
}

/**
 * Create a pure view-layer `dtSeconds`-stepped presentation tween runner for UI transitions,
 * squash-and-stretch, floating damage numbers, and hit flashes.
 *
 * **VIEW-ONLY**: Never import or use inside deterministic `src/sim/` modules.
 */
export function createViewTweenRunner(): ViewTweenRunner {
  const activeTweens = new Set<ActiveViewTween>();

  const to = (options: ViewTweenOptions): ViewTweenHandle => {
    const duration = Math.max(0, options.durationSeconds);
    const delay = Math.max(0, options.delaySeconds ?? 0);
    const ease = resolveEasing(options.ease);

    const tween: ActiveViewTween = {
      from: options.from,
      to: options.to,
      duration,
      delayRemaining: delay,
      elapsed: 0,
      remainingRepeats: Math.max(0, options.repeat ?? 0),
      yoyo: options.yoyo ?? false,
      ease,
      onUpdate: options.onUpdate,
      onComplete: options.onComplete,
      active: true,
    };

    if (duration === 0 && delay === 0) {
      tween.active = false;
      tween.onUpdate(tween.to, 1);
      tween.onComplete?.();
    } else {
      activeTweens.add(tween);
    }

    return {
      cancel(): void {
        tween.active = false;
        activeTweens.delete(tween);
      },
      get active(): boolean {
        return tween.active;
      },
    };
  };

  return {
    to,
    toTarget<TTarget extends Record<string, number>>(
      target: TTarget,
      props: Partial<Record<keyof TTarget, number>>,
      options: {
        readonly durationSeconds: number;
        readonly delaySeconds?: number;
        readonly ease?: ViewEasingName | ViewEasingFn;
        readonly onComplete?: () => void;
      },
    ): ViewTweenHandle {
      const entries: Array<{
        readonly key: keyof TTarget;
        readonly start: number;
        readonly end: number;
      }> = [];

      for (const [rawKey, endVal] of Object.entries(props)) {
        if (typeof endVal === 'number') {
          const key = rawKey as keyof TTarget;
          const startVal = target[key];
          if (typeof startVal === 'number') {
            entries.push({ key, start: startVal, end: endVal });
          }
        }
      }

      return to({
        from: 0,
        to: 1,
        durationSeconds: options.durationSeconds,
        delaySeconds: options.delaySeconds,
        ease: options.ease,
        onUpdate: (eased) => {
          for (const entry of entries) {
            target[entry.key] = (entry.start +
              (entry.end - entry.start) * eased) as TTarget[keyof TTarget];
          }
        },
        onComplete: options.onComplete,
      });
    },
    update(dtSeconds: number): void {
      if (!Number.isFinite(dtSeconds) || dtSeconds <= 0 || activeTweens.size === 0) {
        return;
      }

      for (const tween of Array.from(activeTweens)) {
        if (!tween.active) {
          activeTweens.delete(tween);
          continue;
        }

        let step = dtSeconds;
        if (tween.delayRemaining > 0) {
          if (step < tween.delayRemaining) {
            tween.delayRemaining -= step;
            continue;
          }
          step -= tween.delayRemaining;
          tween.delayRemaining = 0;
        }

        if (tween.duration <= 0) {
          tween.active = false;
          activeTweens.delete(tween);
          tween.onUpdate(tween.to, 1);
          tween.onComplete?.();
          continue;
        }

        tween.elapsed += step;
        if (tween.elapsed >= tween.duration) {
          tween.onUpdate(tween.to, 1);
          if (tween.remainingRepeats > 0) {
            if (Number.isFinite(tween.remainingRepeats)) {
              tween.remainingRepeats -= 1;
            }
            tween.elapsed %= tween.duration;
            if (tween.yoyo) {
              const prevFrom = tween.from;
              tween.from = tween.to;
              tween.to = prevFrom;
            }
          } else {
            tween.active = false;
            activeTweens.delete(tween);
            tween.onComplete?.();
          }
        } else {
          const progress = tween.elapsed / tween.duration;
          const eased = tween.ease(progress);
          const value = tween.from + (tween.to - tween.from) * eased;
          tween.onUpdate(value, progress);
        }
      }
    },
    cancelAll(): void {
      for (const tween of activeTweens) {
        tween.active = false;
      }
      activeTweens.clear();
    },
    get activeCount(): number {
      return activeTweens.size;
    },
    dispose(): void {
      for (const tween of activeTweens) {
        tween.active = false;
      }
      activeTweens.clear();
    },
  };
}
