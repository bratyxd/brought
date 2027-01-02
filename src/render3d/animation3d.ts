import type { AnimationPlayer, AnimationState, Model3D } from '@pixi/3d';
import { prepareStepTicker } from '../render/updatables';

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
      '[brought/render3d] createModelAnimator3D requires a Model3D with an AnimationPlayer (model.player is undefined).',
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
      currentState !== null &&
      currentState !== player.getState(clip) &&
      fadeIn > 0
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
