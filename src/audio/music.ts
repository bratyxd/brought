import type {
  AudioBusChannel,
  AudioPlaybackHandle,
  AudioService,
} from '../shared/types';

/**
 * Playback phase of the active track managed by {@link MusicController}.
 */
export type MusicPhase = 'idle' | 'intro' | 'loop';

/**
 * Declarative music track descriptor supporting seamless `intro -> loop` handoff.
 */
export interface MusicTrackSpec {
  /** Primary looping track alias (or one-shot track alias when `loop: false`). */
  readonly alias: string;
  /** Optional intro alias played once before seamlessly starting `alias`. */
  readonly intro?: string;
  /** Track-level target volume in `[0, 1]` (never modifies the user's `'music'` bus volume). Defaults to `1`. */
  readonly volume?: number;
  /** Whether the main track loops continuously. Defaults to `true`. */
  readonly loop?: boolean;
  /** Optional playback speed multiplier. Defaults to `1`. */
  readonly speed?: number;
}

/**
 * Options for {@link MusicController.play} and {@link MusicController.crossfadeTo}.
 */
export interface MusicPlayOptions {
  /** Optional one-shot intro alias that hands off cleanly to the main loop on completion. */
  readonly intro?: string;
  /** Equal-power crossfade duration in seconds. */
  readonly crossfadeSeconds?: number;
  /** Track-level target volume in `[0, 1]`. Defaults to `1`. */
  readonly volume?: number;
  /** Whether the main track loops. Defaults to `true`. */
  readonly loop?: boolean;
  /** Optional playback speed multiplier. Defaults to `1`. */
  readonly speed?: number;
  /** When `true`, restart playback even if the requested track alias is already active. Defaults to `false`. */
  readonly restartIfSame?: boolean;
}

/**
 * Configuration options for {@link createMusicController}.
 */
export interface CreateMusicControllerOptions {
  /** Mixer bus channel used for music playback. Defaults to `'music'`. */
  readonly channel?: AudioBusChannel;
  /** Default equal-power crossfade duration in seconds for `crossfadeTo()`. Defaults to `1`. */
  readonly defaultCrossfadeSeconds?: number;
  /** Controller-level volume multiplier in `[0, 1]` (separate from the user's `'music'` bus volume). Defaults to `1`. */
  readonly volume?: number;
  /** Default duck attack ramp duration in seconds. Defaults to `0.15`. */
  readonly defaultDuckAttackSeconds?: number;
  /** Default unduck release ramp duration in seconds. Defaults to `0.35`. */
  readonly defaultUnduckReleaseSeconds?: number;
}

/**
 * Background music controller managing equal-power crossfading, seamless
 * `intro -> loop` handoffs, pause/resume, and smooth bus ducking without ever
 * mutating the user's `'music'` bus volume or relying on `Ticker.shared`.
 */
export interface MusicController {
  /** Alias of the active logical track, or `null` when idle. */
  readonly currentTrack: string | null;
  /** Current playback phase (`'idle'`, `'intro'`, or `'loop'`). */
  readonly currentPhase: MusicPhase;
  /** `true` when an active track is currently playing and not paused. */
  readonly isPlaying: boolean;
  /** `true` when the music controller is paused. */
  readonly isPaused: boolean;
  /** `true` while a fade-in or equal-power crossfade is in progress. */
  readonly isCrossfading: boolean;
  /** `true` when ducking is active (`targetDuckGain < 1`). */
  readonly isDucked: boolean;
  /** Current ducking gain multiplier in `[0, 1]`. */
  readonly duckGain: number;
  /** Controller-level volume multiplier in `[0, 1]`. */
  readonly volume: number;
  /**
   * Start playing a track (optionally with an intro and/or crossfade).
   * Returns `true` if playback started (or if the same track is already active).
   */
  play(track: string | MusicTrackSpec, options?: MusicPlayOptions): boolean;
  /**
   * Crossfade smoothly from the current track to `track` using an equal-power curve
   * (`cos(t * π/2)` outgoing, `sin(t * π/2)` incoming).
   */
  crossfadeTo(
    track: string | MusicTrackSpec,
    durationSeconds?: number,
    options?: Omit<MusicPlayOptions, 'crossfadeSeconds'>,
  ): boolean;
  /** Stop the active track immediately or fade it out over `fadeOutSeconds`. */
  stop(fadeOutSeconds?: number): void;
  /** Pause the active track and any crossfading tracks. */
  pause(): void;
  /** Resume paused music tracks. */
  resume(): void;
  /** Set controller-level music volume multiplier in `[0, 1]` (does not alter `audio.getVolume('music')`). */
  setVolume(volume: number): void;
  /**
   * Smoothly duck music gain to `factor` in `[0, 1]` over `attackSeconds`.
   * Applied per-instance so user `'music'` bus volume is never clobbered.
   * Supply an optional `token` when multiple concurrent systems duck music simultaneously
   * (the lowest active factor wins, and releasing one token restores to the next active token).
   */
  duck(factor: number, attackSeconds?: number, token?: string): void;
  /**
   * Smoothly restore music ducking back toward `1` (or the next active duck token)
   * over `releaseSeconds`.
   */
  unduck(releaseSeconds?: number, token?: string): void;
  /**
   * Advance active crossfades, fade-outs, and ducking ramps by `dtSeconds`.
   * Call once per frame from your game/view loop (never uses `Ticker.shared`).
   */
  update(dtSeconds: number): void;
  /** Immediately stop all managed handles and cancel pending intro handoffs. */
  dispose(): void;
}

interface ActiveMusicTrack {
  readonly alias: string;
  readonly introAlias?: string;
  readonly loop: boolean;
  readonly speed?: number;
  trackVolume: number;
  phase: 'intro' | 'loop';
  handle: AudioPlaybackHandle;
  unsubEnd: (() => void) | null;
  fadeElapsed: number;
  fadeDuration: number;
  cancelled: boolean;
}

interface FadingOutTrack {
  readonly handle: AudioPlaybackHandle;
  /** Pre-duck track gain captured when fade-out started. */
  readonly startGain: number;
  fadeElapsed: number;
  readonly fadeDuration: number;
}

const HALF_PI = Math.PI / 2;

function clamp01(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  if (value < 0) {
    return 0;
  }
  if (value > 1) {
    return 1;
  }
  return value;
}

function normalizeNonNegative(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value) || value < 0) {
    return fallback;
  }
  return value;
}

function computeEqualPowerIn(elapsed: number, duration: number): number {
  if (duration <= 0 || elapsed >= duration) {
    return 1;
  }
  const t = clamp01(elapsed / duration);
  return Math.sin(t * HALF_PI);
}

function computeEqualPowerOut(elapsed: number, duration: number): number {
  if (duration <= 0 || elapsed >= duration) {
    return 0;
  }
  const t = clamp01(elapsed / duration);
  return Math.cos(t * HALF_PI);
}

/**
 * Create a view-layer {@link MusicController} backed by any Brought {@link AudioService}.
 *
 * Uses explicit `update(dtSeconds)` stepping (never `Ticker.shared`) and applies
 * equal-power crossfading and ducking strictly via per-instance handle volume so the
 * player's `'music'` bus volume setting is never overwritten.
 */
export function createMusicController(
  audio: AudioService,
  options: CreateMusicControllerOptions = {},
): MusicController {
  const channel: AudioBusChannel = options.channel ?? 'music';
  const defaultCrossfadeSeconds = normalizeNonNegative(
    options.defaultCrossfadeSeconds,
    1,
  );
  const defaultDuckAttackSeconds = normalizeNonNegative(
    options.defaultDuckAttackSeconds,
    0.15,
  );
  const defaultUnduckReleaseSeconds = normalizeNonNegative(
    options.defaultUnduckReleaseSeconds,
    0.35,
  );

  let controllerVolume = clamp01(options.volume ?? 1);
  let paused = false;
  let disposed = false;

  // Ducking ramp state (strictly independent of audio.getVolume('music')).
  // Keyed duck stack prevents concurrent duck callers from clobbering each other.
  const activeDucks = new Map<string, number>();
  let duckGain = 1;
  let duckStartGain = 1;
  let duckTargetGain = 1;
  let duckElapsed = 0;
  let duckDuration = 0;

  const computeEffectiveDuckTarget = (): number => {
    let target = 1;
    for (const factor of activeDucks.values()) {
      if (factor < target) {
        target = factor;
      }
    }
    return target;
  };

  let activeTrack: ActiveMusicTrack | null = null;
  const fadingOut: FadingOutTrack[] = [];

  const getActivePreDuckGain = (track: ActiveMusicTrack): number => {
    const inGain = computeEqualPowerIn(track.fadeElapsed, track.fadeDuration);
    return clamp01(track.trackVolume * controllerVolume * inGain);
  };

  const applyAllGains = (): void => {
    if (activeTrack !== null) {
      activeTrack.handle.setVolume(
        clamp01(getActivePreDuckGain(activeTrack) * duckGain),
      );
    }
    for (const entry of fadingOut) {
      const outGain = computeEqualPowerOut(entry.fadeElapsed, entry.fadeDuration);
      entry.handle.setVolume(clamp01(entry.startGain * outGain * duckGain));
    }
  };

  const cancelTrackCallbacks = (track: ActiveMusicTrack): void => {
    track.cancelled = true;
    if (track.unsubEnd !== null) {
      track.unsubEnd();
      track.unsubEnd = null;
    }
  };

  const moveActiveToFadeOut = (fadeOutSeconds: number): void => {
    if (activeTrack === null) {
      return;
    }
    const outgoing = activeTrack;
    activeTrack = null;
    cancelTrackCallbacks(outgoing);

    if (fadeOutSeconds <= 0) {
      outgoing.handle.stop();
      return;
    }

    const startGain = getActivePreDuckGain(outgoing);
    if (startGain <= 0) {
      outgoing.handle.stop();
      return;
    }

    fadingOut.push({
      handle: outgoing.handle,
      startGain,
      fadeElapsed: 0,
      fadeDuration: fadeOutSeconds,
    });
  };

  const stopAllFadingOut = (): void => {
    for (const entry of fadingOut.splice(0, fadingOut.length)) {
      entry.handle.stop();
    }
  };

  const startLoopHandleForTrack = (track: ActiveMusicTrack): boolean => {
    if (disposed || track.cancelled || activeTrack !== track) {
      return false;
    }
    const gain = clamp01(getActivePreDuckGain(track) * duckGain);
    const loopHandle = audio.play(track.alias, {
      channel,
      loop: track.loop,
      volume: gain,
      speed: track.speed,
      allowWhileLocked: true,
    });

    if (loopHandle === null) {
      if (activeTrack === track) {
        activeTrack = null;
      }
      return false;
    }

    track.phase = 'loop';
    track.handle = loopHandle;
    if (paused) {
      loopHandle.pause();
    }
    track.unsubEnd = loopHandle.onEnd(() => {
      if (!track.cancelled && activeTrack === track) {
        activeTrack = null;
      }
    });
    return true;
  };

  const playInternal = (
    trackInput: string | MusicTrackSpec,
    playOptions: MusicPlayOptions | undefined,
    fallbackCrossfadeSeconds: number,
  ): boolean => {
    if (disposed) {
      return false;
    }

    const spec: MusicTrackSpec =
      typeof trackInput === 'string' ? { alias: trackInput } : trackInput;
    const alias = spec.alias;
    const introAlias = playOptions?.intro ?? spec.intro;
    const loop = playOptions?.loop ?? spec.loop ?? true;
    const trackVolume = clamp01(playOptions?.volume ?? spec.volume ?? 1);
    const speed = playOptions?.speed ?? spec.speed;
    const restartIfSame = playOptions?.restartIfSame ?? false;
    const crossfadeSeconds = normalizeNonNegative(
      playOptions?.crossfadeSeconds,
      fallbackCrossfadeSeconds,
    );

    if (
      !restartIfSame &&
      activeTrack !== null &&
      activeTrack.alias === alias &&
      activeTrack.handle.isPlaying
    ) {
      activeTrack.trackVolume = trackVolume;
      applyAllGains();
      return true;
    }

    const fadeDuration = crossfadeSeconds;
    const initialInGain = fadeDuration > 0 ? 0 : 1;
    const initialVolume = clamp01(
      trackVolume * controllerVolume * initialInGain * duckGain,
    );

    let initialPhase: 'intro' | 'loop' = 'loop';
    let handle: AudioPlaybackHandle | null = null;

    // Start the incoming track BEFORE stopping or fading out the active track so
    // a missing alias (`audio.play() === null`) preserves current BGM uninterrupted.
    if (introAlias !== undefined && introAlias.length > 0) {
      handle = audio.play(introAlias, {
        channel,
        loop: false,
        volume: initialVolume,
        speed,
        allowWhileLocked: true,
      });
      if (handle !== null) {
        initialPhase = 'intro';
      }
    }

    // Fall back directly to main loop if no intro was supplied or intro alias was missing.
    if (handle === null) {
      handle = audio.play(alias, {
        channel,
        loop,
        volume: initialVolume,
        speed,
        allowWhileLocked: true,
      });
      initialPhase = 'loop';
    }

    if (handle === null) {
      return false;
    }

    // Now that the incoming track started cleanly, transition the outgoing track.
    if (crossfadeSeconds <= 0) {
      stopAllFadingOut();
    }
    moveActiveToFadeOut(crossfadeSeconds);

    const nextTrack: ActiveMusicTrack = {
      alias,
      introAlias,
      loop,
      speed,
      trackVolume,
      phase: initialPhase,
      handle,
      unsubEnd: null,
      fadeElapsed: 0,
      fadeDuration,
      cancelled: false,
    };

    activeTrack = nextTrack;
    if (paused) {
      handle.pause();
    }

    if (initialPhase === 'intro') {
      nextTrack.unsubEnd = handle.onEnd(() => {
        if (nextTrack.cancelled || disposed || activeTrack !== nextTrack) {
          return;
        }
        nextTrack.unsubEnd = null;
        startLoopHandleForTrack(nextTrack);
      });
    } else {
      nextTrack.unsubEnd = handle.onEnd(() => {
        if (!nextTrack.cancelled && activeTrack === nextTrack) {
          activeTrack = null;
        }
      });
    }

    applyAllGains();
    return true;
  };

  const play = (
    track: string | MusicTrackSpec,
    playOptions?: MusicPlayOptions,
  ): boolean => playInternal(track, playOptions, 0);

  const crossfadeTo = (
    track: string | MusicTrackSpec,
    durationSeconds?: number,
    playOptions?: Omit<MusicPlayOptions, 'crossfadeSeconds'>,
  ): boolean =>
    playInternal(
      track,
      {
        ...playOptions,
        ...(durationSeconds !== undefined
          ? { crossfadeSeconds: durationSeconds }
          : {}),
      },
      defaultCrossfadeSeconds,
    );

  const stop = (fadeOutSeconds: number = 0): void => {
    if (disposed) {
      return;
    }
    const duration = normalizeNonNegative(fadeOutSeconds, 0);
    if (duration <= 0) {
      moveActiveToFadeOut(0);
      stopAllFadingOut();
      return;
    }
    moveActiveToFadeOut(duration);
  };

  const pause = (): void => {
    if (disposed || paused) {
      return;
    }
    paused = true;
    activeTrack?.handle.pause();
    for (const entry of fadingOut) {
      entry.handle.pause();
    }
  };

  const resume = (): void => {
    if (disposed || !paused) {
      return;
    }
    paused = false;
    activeTrack?.handle.resume();
    for (const entry of fadingOut) {
      entry.handle.resume();
    }
    applyAllGains();
  };

  const setVolume = (volume: number): void => {
    if (disposed) {
      return;
    }
    controllerVolume = clamp01(volume);
    applyAllGains();
  };

  const startDuckRamp = (target: number, durationSeconds: number): void => {
    if (disposed) {
      return;
    }
    const clampedTarget = clamp01(target);
    const duration = normalizeNonNegative(durationSeconds, 0);
    duckStartGain = duckGain;
    duckTargetGain = clampedTarget;
    duckElapsed = 0;
    duckDuration = duration;

    if (duration <= 0) {
      duckGain = clampedTarget;
      applyAllGains();
    }
  };

  const duck = (
    factor: number,
    attackSeconds?: number,
    token = 'default',
  ): void => {
    if (disposed) {
      return;
    }
    const clampedFactor = clamp01(factor);
    if (clampedFactor >= 1) {
      activeDucks.delete(token);
    } else {
      activeDucks.set(token, clampedFactor);
    }
    startDuckRamp(
      computeEffectiveDuckTarget(),
      attackSeconds !== undefined ? attackSeconds : defaultDuckAttackSeconds,
    );
  };

  const unduck = (releaseSeconds?: number, token = 'default'): void => {
    if (disposed) {
      return;
    }
    activeDucks.delete(token);
    startDuckRamp(
      computeEffectiveDuckTarget(),
      releaseSeconds !== undefined
        ? releaseSeconds
        : defaultUnduckReleaseSeconds,
    );
  };

  const update = (dtSeconds: number): void => {
    if (disposed || paused || !Number.isFinite(dtSeconds) || dtSeconds <= 0) {
      return;
    }

    let needsGainSync = false;

    // 1. Advance ducking ramp.
    if (duckDuration > 0 && duckGain !== duckTargetGain) {
      duckElapsed += dtSeconds;
      const t = clamp01(duckElapsed / duckDuration);
      duckGain = duckStartGain + (duckTargetGain - duckStartGain) * t;
      if (t >= 1) {
        duckGain = duckTargetGain;
        duckDuration = 0;
      }
      needsGainSync = true;
    }

    // 2. Advance active track equal-power fade-in.
    if (
      activeTrack !== null &&
      activeTrack.fadeDuration > 0 &&
      activeTrack.fadeElapsed < activeTrack.fadeDuration
    ) {
      activeTrack.fadeElapsed = Math.min(
        activeTrack.fadeDuration,
        activeTrack.fadeElapsed + dtSeconds,
      );
      needsGainSync = true;
    }

    // 3. Advance outgoing tracks equal-power fade-out & stop finished entries.
    for (let i = fadingOut.length - 1; i >= 0; i--) {
      const entry = fadingOut[i]!;
      entry.fadeElapsed += dtSeconds;
      if (entry.fadeElapsed >= entry.fadeDuration) {
        fadingOut.splice(i, 1);
        entry.handle.stop();
      } else {
        needsGainSync = true;
      }
    }

    if (needsGainSync) {
      applyAllGains();
    }
  };

  const dispose = (): void => {
    if (disposed) {
      return;
    }
    disposed = true;
    paused = false;
    activeDucks.clear();
    moveActiveToFadeOut(0);
    stopAllFadingOut();
  };

  return {
    get currentTrack() {
      return activeTrack !== null ? activeTrack.alias : null;
    },
    get currentPhase(): MusicPhase {
      return activeTrack !== null ? activeTrack.phase : 'idle';
    },
    get isPlaying() {
      return (
        !disposed &&
        !paused &&
        activeTrack !== null &&
        activeTrack.handle.isPlaying
      );
    },
    get isPaused() {
      return paused;
    },
    get isCrossfading() {
      return (
        fadingOut.length > 0 ||
        (activeTrack !== null &&
          activeTrack.fadeDuration > 0 &&
          activeTrack.fadeElapsed < activeTrack.fadeDuration)
      );
    },
    get isDucked() {
      return duckTargetGain < 1;
    },
    get duckGain() {
      return duckGain;
    },
    get volume() {
      return controllerVolume;
    },
    play,
    crossfadeTo,
    stop,
    pause,
    resume,
    setVolume,
    duck,
    unduck,
    update,
    dispose,
  };
}
