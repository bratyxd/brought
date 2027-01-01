import type {
  AudioBusChannel,
  AudioPlayOptions,
  AudioPlaybackHandle,
  AudioService,
  Vec3Like,
} from '../shared/types';
import type { AudioFilterLike, BroughtAudioService } from './service';

/**
 * Distance attenuation rolloff models matching W3C Web Audio `DistanceModelType`.
 */
export type SpatialDistanceModel = 'linear' | 'inverse' | 'exponential';

/**
 * 3D panning algorithm matching W3C Web Audio `PanningModelType`.
 */
export type SpatialPanningModel = 'HRTF' | 'equalpower';

/**
 * Parameters for {@link computeDistanceAttenuation}.
 */
export interface DistanceAttenuationParams {
  readonly distanceModel: SpatialDistanceModel;
  readonly refDistance: number;
  readonly maxDistance: number;
  readonly rolloffFactor: number;
  readonly cullBeyondMaxDistance?: boolean;
}

/**
 * Configuration options for {@link createSpatialAudio2D}.
 */
export interface SpatialAudio2DOptions {
  /** Distance rolloff model. Defaults to `'inverse'`. */
  readonly distanceModel?: SpatialDistanceModel;
  /** Distance inside which volume stays at full gain (`1`). Defaults to `100`. */
  readonly refDistance?: number;
  /** Maximum attenuation distance (used by `'linear'` model and default pan range). Defaults to `1000`. */
  readonly maxDistance?: number;
  /** Attenuation steepness factor (`>= 0`). Defaults to `1`. */
  readonly rolloffFactor?: number;
  /** Horizontal distance producing full `±1` stereo pan. Defaults to `maxDistance`. */
  readonly panRange?: number;
  /** Default mixer channel for spatialized 2D sounds. Defaults to `'sfx'`. */
  readonly channel?: AudioBusChannel;
  /** When `true`, mute/cull sources beyond `maxDistance`. Defaults to `false`. */
  readonly cullBeyondMaxDistance?: boolean;
}

/**
 * Per-sound options for {@link SpatialAudio2D.play}.
 */
export interface SpatialPlay2DOptions extends AudioPlayOptions {
  readonly x: number;
  readonly y: number;
  readonly distanceModel?: SpatialDistanceModel;
  readonly refDistance?: number;
  readonly maxDistance?: number;
  readonly rolloffFactor?: number;
  readonly panRange?: number;
}

/**
 * Tracked 2D spatial sound handle returned by {@link SpatialAudio2D.play}.
 */
export interface SpatialSource2DHandle {
  readonly id: number;
  readonly alias: string;
  readonly handle: AudioPlaybackHandle;
  readonly x: number;
  readonly y: number;
  readonly isPlaying: boolean;
  /** Last computed distance attenuation multiplier in `[0, 1]`. */
  readonly attenuation: number;
  /** Last computed stereo pan in `[-1, 1]`. */
  readonly pan: number;
  setPosition(x: number, y: number): void;
  setBaseVolume(volume: number): void;
  stop(): void;
}

/**
 * 2D spatial audio tracker updating distance attenuation and dynamic stereo panning
 * relative to a 2D listener.
 */
export interface SpatialAudio2D {
  /** Update the 2D listener position (and optional rotation in radians, default `0`). */
  setListener(x: number, y: number, rotation?: number): void;
  /** Inspect the current 2D listener pose. */
  getListener(): {
    readonly x: number;
    readonly y: number;
    readonly rotation: number;
  };
  /** Play and track a positioned 2D sound source. */
  play(
    alias: string,
    options: SpatialPlay2DOptions,
  ): SpatialSource2DHandle | null;
  /** Recompute distance attenuation and stereo pan for every active 2D source. */
  update(): void;
  /** Number of currently tracked active 2D sources. */
  readonly activeCount: number;
  /** Stop all tracked 2D sources. */
  stopAll(): void;
  /** Stop and release all tracked 2D sources. */
  dispose(): void;
}

/**
 * Configuration options for {@link createPanner3DFilter}.
 */
export interface Panner3DFilterOptions {
  /** Panning algorithm (`'HRTF'` or `'equalpower'`). Defaults to `'HRTF'`. */
  readonly panningModel?: SpatialPanningModel;
  /** Distance rolloff model. Defaults to `'inverse'`. */
  readonly distanceModel?: SpatialDistanceModel;
  /** Reference distance for full gain. Defaults to `1`. */
  readonly refDistance?: number;
  /** Maximum distance for linear rolloff. Defaults to `100`. */
  readonly maxDistance?: number;
  /** Attenuation steepness factor. Defaults to `1`. */
  readonly rolloffFactor?: number;
  /** Optional directional sound cone inner angle in degrees. */
  readonly coneInnerAngle?: number;
  /** Optional directional sound cone outer angle in degrees. */
  readonly coneOuterAngle?: number;
  /** Optional directional sound cone outer gain in `[0, 1]`. */
  readonly coneOuterGain?: number;
  /** Initial world-space source position. */
  readonly position?: Vec3Like;
  /** Initial world-space source orientation. */
  readonly orientation?: Vec3Like;
}

/**
 * Custom `@pixi/sound`-compatible Web Audio filter wrapping a `PannerNode`.
 */
export interface Panner3DFilter extends AudioFilterLike {
  readonly panner: PannerNode;
  setPosition(x: number, y: number, z: number): void;
  setOrientation(x: number, y: number, z: number): void;
}

/**
 * Configuration options for {@link createSpatialAudio3D}.
 */
export interface SpatialAudio3DOptions {
  /** Panning algorithm used when Web Audio `PannerNode` is available. Defaults to `'HRTF'`. */
  readonly panningModel?: SpatialPanningModel;
  /** Distance rolloff model. Defaults to `'inverse'`. */
  readonly distanceModel?: SpatialDistanceModel;
  /** Reference distance for full gain. Defaults to `1`. */
  readonly refDistance?: number;
  /** Maximum distance for linear rolloff (and optional culling). Defaults to `100`. */
  readonly maxDistance?: number;
  /** Attenuation steepness factor. Defaults to `1`. */
  readonly rolloffFactor?: number;
  /** Default mixer channel for spatialized 3D sounds. Defaults to `'sfx'`. */
  readonly channel?: AudioBusChannel;
  /**
   * Optional Web Audio `AudioContext` (or lazy getter).
   * When omitted, resolved automatically from `BroughtAudioService.getAudioContext()`.
   */
  readonly audioContext?:
    | AudioContext
    | (() => AudioContext | null | undefined);
  /** When `true`, mute/cull sources beyond `maxDistance`. Defaults to `false`. */
  readonly cullBeyondMaxDistance?: boolean;
  /** Force stereo-pan + distance-attenuation fallback even when `PannerNode` exists. Defaults to `false`. */
  readonly forceFallback?: boolean;
}

/**
 * Per-sound options for {@link SpatialAudio3D.play}.
 */
export interface SpatialPlay3DOptions extends AudioPlayOptions {
  readonly position: Vec3Like;
  readonly orientation?: Vec3Like;
  readonly panningModel?: SpatialPanningModel;
  readonly distanceModel?: SpatialDistanceModel;
  readonly refDistance?: number;
  readonly maxDistance?: number;
  readonly rolloffFactor?: number;
  readonly coneInnerAngle?: number;
  readonly coneOuterAngle?: number;
  readonly coneOuterGain?: number;
}

/**
 * Tracked 3D spatial sound handle returned by {@link SpatialAudio3D.play}.
 */
export interface SpatialSource3DHandle {
  readonly id: number;
  readonly alias: string;
  readonly handle: AudioPlaybackHandle;
  readonly position: Vec3Like;
  readonly isPlaying: boolean;
  /** `true` when backed by a Web Audio `PannerNode` filter; `false` in stereo-pan fallback mode. */
  readonly usingPanner: boolean;
  /** Underlying `Panner3DFilter` when `usingPanner` is `true`, otherwise `null`. */
  readonly pannerFilter: Panner3DFilter | null;
  /** Last computed distance attenuation in `[0, 1]`. */
  readonly attenuation: number;
  /** Last computed stereo pan in `[-1, 1]` (applied directly in fallback mode). */
  readonly pan: number;
  setPosition(position: Vec3Like): void;
  setPosition(x: number, y: number, z: number): void;
  setOrientation(orientation: Vec3Like): void;
  setBaseVolume(volume: number): void;
  stop(): void;
}

/**
 * 3D spatial audio controller combining Web Audio `PannerNode` filters +
 * `AudioContext.listener` syncing with automatic stereo-pan + distance-attenuation
 * fallback when `PannerNode` is unavailable.
 */
export interface SpatialAudio3D {
  /** Active spatialization mode (`'panner'` when `PannerNode` is available, else `'fallback'`). */
  readonly mode: 'panner' | 'fallback';
  /** Number of currently tracked active 3D sources. */
  readonly activeCount: number;
  /**
   * Sync the 3D listener pose (and `AudioContext.listener` when present) from a
   * 3D camera's world position, forward vector, and up vector.
   */
  syncListenerFromCamera3D(
    pos: Vec3Like,
    forward: Vec3Like,
    up?: Vec3Like,
  ): void;
  /** Inspect the current 3D listener pose. */
  getListener(): {
    readonly position: Vec3Like;
    readonly forward: Vec3Like;
    readonly up: Vec3Like;
  };
  /** Play and track a positioned 3D sound source. */
  play(
    alias: string,
    options: SpatialPlay3DOptions,
  ): SpatialSource3DHandle | null;
  /** Push updated source positions / fallback attenuation & panning for all active 3D sources. */
  update(): void;
  /** Stop all tracked 3D sources. */
  stopAll(): void;
  /** Stop and release all tracked 3D sources and any owned `PannerNode` filters. */
  dispose(): void;
}

type LegacyPannerNode = PannerNode & {
  setPosition?: (x: number, y: number, z: number) => void;
  setOrientation?: (x: number, y: number, z: number) => void;
};

type LegacyAudioListener = AudioListener & {
  setPosition?: (x: number, y: number, z: number) => void;
  setOrientation?: (
    fx: number,
    fy: number,
    fz: number,
    ux: number,
    uy: number,
    uz: number,
  ) => void;
};

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) {
    return min;
  }
  if (value < min) {
    return min;
  }
  if (value > max) {
    return max;
  }
  return value;
}

function clamp01(value: number): number {
  return clamp(value, 0, 1);
}

function safePositive(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value) || value <= 0) {
    return fallback;
  }
  return value;
}

function safeNonNegative(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value) || value < 0) {
    return fallback;
  }
  return value;
}

function setParamAtTime(
  param: AudioParam | undefined,
  value: number,
  time: number,
): void {
  if (!param) {
    return;
  }
  if (typeof param.setValueAtTime === 'function') {
    param.setValueAtTime(value, time);
  } else {
    param.value = value;
  }
}

function normalizeVec3(vec: Vec3Like, fallback: Vec3Like): Vec3Like {
  const x = Number.isFinite(vec.x) ? vec.x : 0;
  const y = Number.isFinite(vec.y) ? vec.y : 0;
  const z = Number.isFinite(vec.z) ? vec.z : 0;
  const len = Math.hypot(x, y, z);
  if (len <= 1e-6) {
    return fallback;
  }
  return { x: x / len, y: y / len, z: z / len };
}

function crossVec3(a: Vec3Like, b: Vec3Like): Vec3Like {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

/**
 * Compute W3C Web Audio distance attenuation in `[0, 1]` for `'linear'`,
 * `'inverse'`, or `'exponential'` rolloff curves.
 */
export function computeDistanceAttenuation(
  distance: number,
  params: DistanceAttenuationParams,
): number {
  const dRaw = Number.isFinite(distance) && distance >= 0 ? distance : 0;
  const refDistance = Math.max(1e-4, safePositive(params.refDistance, 1));
  const maxDistance = Math.max(
    refDistance,
    safePositive(params.maxDistance, refDistance),
  );
  const rolloff = safeNonNegative(params.rolloffFactor, 1);

  if (params.cullBeyondMaxDistance === true && dRaw > maxDistance) {
    return 0;
  }

  if (dRaw <= refDistance || rolloff === 0) {
    return 1;
  }

  switch (params.distanceModel) {
    case 'linear': {
      const clampedDist = clamp(dRaw, refDistance, maxDistance);
      const span = Math.max(1e-6, maxDistance - refDistance);
      return clamp01(1 - rolloff * ((clampedDist - refDistance) / span));
    }
    case 'exponential': {
      return clamp01(Math.pow(dRaw / refDistance, -rolloff));
    }
    case 'inverse':
    default: {
      const denom = refDistance + rolloff * (dRaw - refDistance);
      return denom > 0 ? clamp01(refDistance / denom) : 1;
    }
  }
}

/**
 * Create a 2D spatial audio tracker that computes distance rolloff
 * (`'linear' | 'inverse' | 'exponential'`) and dynamic stereo pan relative to a
 * 2D listener on every `update()` call.
 */
export function createSpatialAudio2D(
  audio: AudioService,
  options: SpatialAudio2DOptions = {},
): SpatialAudio2D {
  const defaultModel: SpatialDistanceModel = options.distanceModel ?? 'inverse';
  const defaultRefDistance = safePositive(options.refDistance, 100);
  const defaultMaxDistance = Math.max(
    defaultRefDistance,
    safePositive(options.maxDistance, 1000),
  );
  const defaultRolloff = safeNonNegative(options.rolloffFactor, 1);
  const defaultPanRange = safePositive(options.panRange, defaultMaxDistance);
  const defaultChannel: AudioBusChannel = options.channel ?? 'sfx';
  const cullBeyondMaxDistance = options.cullBeyondMaxDistance ?? false;

  let listenerX = 0;
  let listenerY = 0;
  let listenerRotation = 0;
  let nextSourceId = 1;
  let disposed = false;

  interface TrackedSource2D {
    readonly id: number;
    readonly alias: string;
    readonly handle: AudioPlaybackHandle;
    x: number;
    y: number;
    baseVolume: number;
    readonly distanceModel: SpatialDistanceModel;
    readonly refDistance: number;
    readonly maxDistance: number;
    readonly rolloffFactor: number;
    readonly panRange: number;
    attenuation: number;
    pan: number;
    active: boolean;
    readonly unsubEnd: () => void;
  }

  const sources = new Set<TrackedSource2D>();

  const evaluate2D = (
    sx: number,
    sy: number,
    distanceModel: SpatialDistanceModel,
    refDistance: number,
    maxDistance: number,
    rolloffFactor: number,
    panRange: number,
  ): { distance: number; attenuation: number; pan: number } => {
    const dx = sx - listenerX;
    const dy = sy - listenerY;
    const distance = Math.hypot(dx, dy);
    const attenuation = computeDistanceAttenuation(distance, {
      distanceModel,
      refDistance,
      maxDistance,
      rolloffFactor,
      cullBeyondMaxDistance,
    });

    // Project displacement onto listener's right axis (default +X when rotation === 0).
    const rightX = Math.cos(listenerRotation);
    const rightY = Math.sin(listenerRotation);
    const lateral = dx * rightX + dy * rightY;
    const pan = clamp(lateral / Math.max(1e-6, panRange), -1, 1);

    return { distance, attenuation, pan };
  };

  const syncSource = (source: TrackedSource2D): void => {
    const metrics = evaluate2D(
      source.x,
      source.y,
      source.distanceModel,
      source.refDistance,
      source.maxDistance,
      source.rolloffFactor,
      source.panRange,
    );
    source.attenuation = metrics.attenuation;
    source.pan = metrics.pan;
    source.handle.setVolume(clamp01(source.baseVolume * metrics.attenuation));
    source.handle.setPan(metrics.pan);
  };

  const setListener = (x: number, y: number, rotation: number = 0): void => {
    if (Number.isFinite(x)) {
      listenerX = x;
    }
    if (Number.isFinite(y)) {
      listenerY = y;
    }
    if (Number.isFinite(rotation)) {
      listenerRotation = rotation;
    }
  };

  const play = (
    alias: string,
    playOptions: SpatialPlay2DOptions,
  ): SpatialSource2DHandle | null => {
    if (disposed) {
      return null;
    }

    const x = Number.isFinite(playOptions.x) ? playOptions.x : 0;
    const y = Number.isFinite(playOptions.y) ? playOptions.y : 0;
    const baseVolume = clamp01(playOptions.volume ?? 1);
    const distanceModel = playOptions.distanceModel ?? defaultModel;
    const refDistance = safePositive(playOptions.refDistance, defaultRefDistance);
    const maxDistance = Math.max(
      refDistance,
      safePositive(playOptions.maxDistance, defaultMaxDistance),
    );
    const rolloffFactor = safeNonNegative(
      playOptions.rolloffFactor,
      defaultRolloff,
    );
    const panRange = safePositive(playOptions.panRange, defaultPanRange);

    const initial = evaluate2D(
      x,
      y,
      distanceModel,
      refDistance,
      maxDistance,
      rolloffFactor,
      panRange,
    );

    if (
      cullBeyondMaxDistance &&
      playOptions.loop !== true &&
      initial.distance > maxDistance
    ) {
      return null;
    }

    const {
      x: _x,
      y: _y,
      distanceModel: _dm,
      refDistance: _ref,
      maxDistance: _max,
      rolloffFactor: _rolloff,
      panRange: _panRange,
      ...audioOpts
    } = playOptions;

    const handle = audio.play(alias, {
      ...audioOpts,
      channel: playOptions.channel ?? defaultChannel,
      volume: clamp01(baseVolume * initial.attenuation),
      pan: initial.pan,
    });

    if (handle === null) {
      return null;
    }

    const source: TrackedSource2D = {
      id: nextSourceId++,
      alias,
      handle,
      x,
      y,
      baseVolume,
      distanceModel,
      refDistance,
      maxDistance,
      rolloffFactor,
      panRange,
      attenuation: initial.attenuation,
      pan: initial.pan,
      active: true,
      unsubEnd: () => {},
    };

    const cleanup = (): void => {
      source.active = false;
      sources.delete(source);
    };

    if (
      !handle.isPlaying &&
      playOptions.loop !== true &&
      !audio.isChannelPaused(handle.channel)
    ) {
      // Dropped locked one-shot handle: do not retain in active sources.
      source.active = false;
    } else {
      sources.add(source);
      (source as { unsubEnd: () => void }).unsubEnd = handle.onEnd(cleanup);
    }

    return {
      id: source.id,
      alias,
      handle,
      get x() {
        return source.x;
      },
      get y() {
        return source.y;
      },
      get isPlaying() {
        return source.active && handle.isPlaying;
      },
      get attenuation() {
        return source.attenuation;
      },
      get pan() {
        return source.pan;
      },
      setPosition(nx: number, ny: number) {
        if (Number.isFinite(nx)) {
          source.x = nx;
        }
        if (Number.isFinite(ny)) {
          source.y = ny;
        }
      },
      setBaseVolume(volume: number) {
        source.baseVolume = clamp01(volume);
        if (source.active) {
          handle.setVolume(clamp01(source.baseVolume * source.attenuation));
        }
      },
      stop() {
        cleanup();
        handle.stop();
      },
    };
  };

  const update = (): void => {
    if (disposed) {
      return;
    }
    for (const source of Array.from(sources)) {
      if (!source.active) {
        sources.delete(source);
        continue;
      }
      syncSource(source);
    }
  };

  const stopAll = (): void => {
    for (const source of Array.from(sources)) {
      source.active = false;
      source.unsubEnd();
      sources.delete(source);
      source.handle.stop();
    }
  };

  const dispose = (): void => {
    if (disposed) {
      return;
    }
    disposed = true;
    stopAll();
  };

  return {
    setListener,
    getListener: () => ({
      x: listenerX,
      y: listenerY,
      rotation: listenerRotation,
    }),
    play,
    update,
    get activeCount() {
      return sources.size;
    },
    stopAll,
    dispose,
  };
}

/**
 * Create a custom `@pixi/sound`-compatible Web Audio filter wrapping a `PannerNode`
 * configured with HRTF or equalpower panning and 3D distance rolloff.
 */
export function createPanner3DFilter(
  audioContext: AudioContext,
  options: Panner3DFilterOptions = {},
): Panner3DFilter {
  const panner = audioContext.createPanner() as LegacyPannerNode;
  panner.panningModel = options.panningModel ?? 'HRTF';
  panner.distanceModel = options.distanceModel ?? 'inverse';
  panner.refDistance = safePositive(options.refDistance, 1);
  panner.maxDistance = Math.max(
    panner.refDistance,
    safePositive(options.maxDistance, 100),
  );
  panner.rolloffFactor = safeNonNegative(options.rolloffFactor, 1);

  if (
    options.coneInnerAngle !== undefined &&
    Number.isFinite(options.coneInnerAngle)
  ) {
    panner.coneInnerAngle = options.coneInnerAngle;
  }
  if (
    options.coneOuterAngle !== undefined &&
    Number.isFinite(options.coneOuterAngle)
  ) {
    panner.coneOuterAngle = options.coneOuterAngle;
  }
  if (
    options.coneOuterGain !== undefined &&
    Number.isFinite(options.coneOuterGain)
  ) {
    panner.coneOuterGain = clamp01(options.coneOuterGain);
  }

  const setPosition = (x: number, y: number, z: number): void => {
    const px = Number.isFinite(x) ? x : 0;
    const py = Number.isFinite(y) ? y : 0;
    const pz = Number.isFinite(z) ? z : 0;
    const now = Number.isFinite(audioContext.currentTime)
      ? audioContext.currentTime
      : 0;

    if (panner.positionX && panner.positionY && panner.positionZ) {
      setParamAtTime(panner.positionX, px, now);
      setParamAtTime(panner.positionY, py, now);
      setParamAtTime(panner.positionZ, pz, now);
    } else if (typeof panner.setPosition === 'function') {
      panner.setPosition(px, py, pz);
    }
  };

  const setOrientation = (x: number, y: number, z: number): void => {
    const dir = normalizeVec3({ x, y, z }, { x: 0, y: 0, z: -1 });
    const now = Number.isFinite(audioContext.currentTime)
      ? audioContext.currentTime
      : 0;

    if (panner.orientationX && panner.orientationY && panner.orientationZ) {
      setParamAtTime(panner.orientationX, dir.x, now);
      setParamAtTime(panner.orientationY, dir.y, now);
      setParamAtTime(panner.orientationZ, dir.z, now);
    } else if (typeof panner.setOrientation === 'function') {
      panner.setOrientation(dir.x, dir.y, dir.z);
    }
  };

  if (options.position !== undefined) {
    setPosition(options.position.x, options.position.y, options.position.z);
  }
  if (options.orientation !== undefined) {
    setOrientation(
      options.orientation.x,
      options.orientation.y,
      options.orientation.z,
    );
  }

  return {
    destination: panner,
    source: panner,
    panner,
    setPosition,
    setOrientation,
    connect(destination: AudioNode) {
      panner.connect(destination);
    },
    disconnect() {
      try {
        panner.disconnect();
      } catch {
        // Ignore already disconnected node.
      }
    },
    destroy() {
      try {
        panner.disconnect();
      } catch {
        // Ignore already disconnected node.
      }
    },
  };
}

/**
 * Create a 3D spatial audio controller supporting Web Audio `PannerNode` filters
 * (HRTF/equalpower) and `AudioContext.listener` camera syncing, with automatic
 * stereo-pan + distance-attenuation fallback whenever Web Audio `PannerNode` is
 * unavailable (e.g. legacy HTMLAudio mode or headless environments).
 */
export function createSpatialAudio3D(
  audio: AudioService,
  options: SpatialAudio3DOptions = {},
): SpatialAudio3D {
  const defaultPanningModel: SpatialPanningModel =
    options.panningModel ?? 'HRTF';
  const defaultDistanceModel: SpatialDistanceModel =
    options.distanceModel ?? 'inverse';
  const defaultRefDistance = safePositive(options.refDistance, 1);
  const defaultMaxDistance = Math.max(
    defaultRefDistance,
    safePositive(options.maxDistance, 100),
  );
  const defaultRolloff = safeNonNegative(options.rolloffFactor, 1);
  const defaultChannel: AudioBusChannel = options.channel ?? 'sfx';
  const cullBeyondMaxDistance = options.cullBeyondMaxDistance ?? false;
  const forceFallback = options.forceFallback ?? false;

  const broughtAudio = audio as AudioService &
    Partial<Pick<BroughtAudioService, 'getAudioContext' | 'playWithFilters'>>;

  const resolveAudioContext = (): AudioContext | null => {
    if (options.audioContext !== undefined) {
      const provided =
        typeof options.audioContext === 'function'
          ? options.audioContext()
          : options.audioContext;
      return provided ?? null;
    }
    if (typeof broughtAudio.getAudioContext === 'function') {
      return broughtAudio.getAudioContext();
    }
    return null;
  };

  const canUsePanner = (): boolean => {
    if (forceFallback) {
      return false;
    }
    const ctx = resolveAudioContext();
    return (
      ctx !== null &&
      typeof ctx.createPanner === 'function' &&
      typeof broughtAudio.playWithFilters === 'function'
    );
  };

  let listenerPos: Vec3Like = { x: 0, y: 0, z: 0 };
  let listenerForward: Vec3Like = { x: 0, y: 0, z: -1 };
  let listenerUp: Vec3Like = { x: 0, y: 1, z: 0 };
  let listenerRight: Vec3Like = { x: 1, y: 0, z: 0 };
  let nextSourceId = 1;
  let disposed = false;

  interface TrackedSource3D {
    readonly id: number;
    readonly alias: string;
    readonly handle: AudioPlaybackHandle;
    readonly pannerFilter: Panner3DFilter | null;
    position: Vec3Like;
    orientation: Vec3Like | null;
    baseVolume: number;
    readonly distanceModel: SpatialDistanceModel;
    readonly refDistance: number;
    readonly maxDistance: number;
    readonly rolloffFactor: number;
    attenuation: number;
    pan: number;
    active: boolean;
    readonly unsubEnd: () => void;
  }

  const sources = new Set<TrackedSource3D>();

  const evaluate3D = (
    pos: Vec3Like,
    distanceModel: SpatialDistanceModel,
    refDistance: number,
    maxDistance: number,
    rolloffFactor: number,
  ): { distance: number; attenuation: number; pan: number } => {
    const dx = pos.x - listenerPos.x;
    const dy = pos.y - listenerPos.y;
    const dz = pos.z - listenerPos.z;
    const distance = Math.hypot(dx, dy, dz);
    const attenuation = computeDistanceAttenuation(distance, {
      distanceModel,
      refDistance,
      maxDistance,
      rolloffFactor,
      cullBeyondMaxDistance,
    });

    let pan = 0;
    if (distance > 1e-6) {
      const nx = dx / distance;
      const ny = dy / distance;
      const nz = dz / distance;
      const rightProjection =
        nx * listenerRight.x + ny * listenerRight.y + nz * listenerRight.z;
      const proximityScale = Math.min(1, distance / Math.max(1e-4, refDistance));
      pan = clamp(rightProjection * proximityScale, -1, 1);
    }

    return { distance, attenuation, pan };
  };

  const syncSource = (source: TrackedSource3D): void => {
    const metrics = evaluate3D(
      source.position,
      source.distanceModel,
      source.refDistance,
      source.maxDistance,
      source.rolloffFactor,
    );
    source.attenuation = metrics.attenuation;
    source.pan = metrics.pan;

    if (source.pannerFilter !== null) {
      source.pannerFilter.setPosition(
        source.position.x,
        source.position.y,
        source.position.z,
      );
      if (source.orientation !== null) {
        source.pannerFilter.setOrientation(
          source.orientation.x,
          source.orientation.y,
          source.orientation.z,
        );
      }
      if (cullBeyondMaxDistance) {
        const gain = metrics.distance > source.maxDistance ? 0 : source.baseVolume;
        source.handle.setVolume(gain);
      }
    } else {
      source.handle.setVolume(clamp01(source.baseVolume * metrics.attenuation));
      source.handle.setPan(metrics.pan);
    }
  };

  const syncListenerFromCamera3D = (
    pos: Vec3Like,
    forward: Vec3Like,
    up: Vec3Like = { x: 0, y: 1, z: 0 },
  ): void => {
    listenerPos = {
      x: Number.isFinite(pos.x) ? pos.x : 0,
      y: Number.isFinite(pos.y) ? pos.y : 0,
      z: Number.isFinite(pos.z) ? pos.z : 0,
    };
    listenerForward = normalizeVec3(forward, { x: 0, y: 0, z: -1 });
    listenerUp = normalizeVec3(up, { x: 0, y: 1, z: 0 });
    listenerRight = normalizeVec3(
      crossVec3(listenerForward, listenerUp),
      { x: 1, y: 0, z: 0 },
    );

    const ctx = resolveAudioContext();
    const listener = ctx?.listener as LegacyAudioListener | undefined;
    if (!ctx || !listener) {
      return;
    }

    const now = Number.isFinite(ctx.currentTime) ? ctx.currentTime : 0;
    if (
      listener.positionX &&
      listener.positionY &&
      listener.positionZ &&
      listener.forwardX &&
      listener.forwardY &&
      listener.forwardZ &&
      listener.upX &&
      listener.upY &&
      listener.upZ
    ) {
      setParamAtTime(listener.positionX, listenerPos.x, now);
      setParamAtTime(listener.positionY, listenerPos.y, now);
      setParamAtTime(listener.positionZ, listenerPos.z, now);
      setParamAtTime(listener.forwardX, listenerForward.x, now);
      setParamAtTime(listener.forwardY, listenerForward.y, now);
      setParamAtTime(listener.forwardZ, listenerForward.z, now);
      setParamAtTime(listener.upX, listenerUp.x, now);
      setParamAtTime(listener.upY, listenerUp.y, now);
      setParamAtTime(listener.upZ, listenerUp.z, now);
    } else {
      if (typeof listener.setPosition === 'function') {
        listener.setPosition(listenerPos.x, listenerPos.y, listenerPos.z);
      }
      if (typeof listener.setOrientation === 'function') {
        listener.setOrientation(
          listenerForward.x,
          listenerForward.y,
          listenerForward.z,
          listenerUp.x,
          listenerUp.y,
          listenerUp.z,
        );
      }
    }
  };

  const play = (
    alias: string,
    playOptions: SpatialPlay3DOptions,
  ): SpatialSource3DHandle | null => {
    if (disposed) {
      return null;
    }

    const position: Vec3Like = {
      x: Number.isFinite(playOptions.position.x) ? playOptions.position.x : 0,
      y: Number.isFinite(playOptions.position.y) ? playOptions.position.y : 0,
      z: Number.isFinite(playOptions.position.z) ? playOptions.position.z : 0,
    };
    const orientation: Vec3Like | null =
      playOptions.orientation !== undefined
        ? normalizeVec3(playOptions.orientation, { x: 0, y: 0, z: -1 })
        : null;

    const baseVolume = clamp01(playOptions.volume ?? 1);
    const panningModel = playOptions.panningModel ?? defaultPanningModel;
    const distanceModel = playOptions.distanceModel ?? defaultDistanceModel;
    const refDistance = safePositive(playOptions.refDistance, defaultRefDistance);
    const maxDistance = Math.max(
      refDistance,
      safePositive(playOptions.maxDistance, defaultMaxDistance),
    );
    const rolloffFactor = safeNonNegative(
      playOptions.rolloffFactor,
      defaultRolloff,
    );

    const initial = evaluate3D(
      position,
      distanceModel,
      refDistance,
      maxDistance,
      rolloffFactor,
    );

    if (
      cullBeyondMaxDistance &&
      playOptions.loop !== true &&
      initial.distance > maxDistance
    ) {
      return null;
    }

    const {
      position: _pos,
      orientation: _ori,
      panningModel: _pm,
      distanceModel: _dm,
      refDistance: _ref,
      maxDistance: _max,
      rolloffFactor: _rolloff,
      coneInnerAngle,
      coneOuterAngle,
      coneOuterGain,
      ...audioOpts
    } = playOptions;

    let pannerFilter: Panner3DFilter | null = null;
    let handle: AudioPlaybackHandle | null = null;

    if (canUsePanner()) {
      const ctx = resolveAudioContext()!;
      try {
        pannerFilter = createPanner3DFilter(ctx, {
          panningModel,
          distanceModel,
          refDistance,
          maxDistance,
          rolloffFactor,
          coneInnerAngle,
          coneOuterAngle,
          coneOuterGain,
          position,
          orientation: orientation ?? undefined,
        });
        handle = broughtAudio.playWithFilters!(
          alias,
          {
            ...audioOpts,
            channel: playOptions.channel ?? defaultChannel,
            volume:
              cullBeyondMaxDistance && initial.distance > maxDistance
                ? 0
                : baseVolume,
            pan: 0,
          },
          [pannerFilter],
        );
      } catch {
        pannerFilter?.destroy();
        pannerFilter = null;
      }
    }

    // Automatic stereo-pan + distance-attenuation fallback when PannerNode is unavailable.
    if (handle === null && pannerFilter === null) {
      handle = audio.play(alias, {
        ...audioOpts,
        channel: playOptions.channel ?? defaultChannel,
        volume: clamp01(baseVolume * initial.attenuation),
        pan: initial.pan,
      });
    }

    if (handle === null) {
      pannerFilter?.destroy();
      return null;
    }

    const source: TrackedSource3D = {
      id: nextSourceId++,
      alias,
      handle,
      pannerFilter,
      position,
      orientation,
      baseVolume,
      distanceModel,
      refDistance,
      maxDistance,
      rolloffFactor,
      attenuation: initial.attenuation,
      pan: initial.pan,
      active: true,
      unsubEnd: () => {},
    };

    const cleanup = (): void => {
      if (!source.active) {
        return;
      }
      source.active = false;
      sources.delete(source);
      source.pannerFilter?.destroy();
    };

    if (
      !handle.isPlaying &&
      playOptions.loop !== true &&
      !audio.isChannelPaused(handle.channel)
    ) {
      source.active = false;
      source.pannerFilter?.destroy();
    } else {
      sources.add(source);
      (source as { unsubEnd: () => void }).unsubEnd = handle.onEnd(cleanup);
    }

    function setPosition(posOrX: Vec3Like | number, y?: number, z?: number): void {
      if (typeof posOrX === 'number') {
        source.position = {
          x: Number.isFinite(posOrX) ? posOrX : source.position.x,
          y: y !== undefined && Number.isFinite(y) ? y : source.position.y,
          z: z !== undefined && Number.isFinite(z) ? z : source.position.z,
        };
      } else {
        source.position = {
          x: Number.isFinite(posOrX.x) ? posOrX.x : source.position.x,
          y: Number.isFinite(posOrX.y) ? posOrX.y : source.position.y,
          z: Number.isFinite(posOrX.z) ? posOrX.z : source.position.z,
        };
      }
      if (source.active && source.pannerFilter !== null) {
        source.pannerFilter.setPosition(
          source.position.x,
          source.position.y,
          source.position.z,
        );
      }
    }

    return {
      id: source.id,
      alias,
      handle,
      get position() {
        return source.position;
      },
      get isPlaying() {
        return source.active && handle.isPlaying;
      },
      get usingPanner() {
        return source.pannerFilter !== null;
      },
      get pannerFilter() {
        return source.pannerFilter;
      },
      get attenuation() {
        return source.attenuation;
      },
      get pan() {
        return source.pan;
      },
      setPosition,
      setOrientation(ori: Vec3Like) {
        source.orientation = normalizeVec3(ori, { x: 0, y: 0, z: -1 });
        if (source.active && source.pannerFilter !== null) {
          source.pannerFilter.setOrientation(
            source.orientation.x,
            source.orientation.y,
            source.orientation.z,
          );
        }
      },
      setBaseVolume(volume: number) {
        source.baseVolume = clamp01(volume);
        if (!source.active) {
          return;
        }
        if (source.pannerFilter !== null) {
          if (cullBeyondMaxDistance) {
            const distance = Math.hypot(
              source.position.x - listenerPos.x,
              source.position.y - listenerPos.y,
              source.position.z - listenerPos.z,
            );
            handle.setVolume(
              distance > source.maxDistance ? 0 : source.baseVolume,
            );
          } else {
            handle.setVolume(source.baseVolume);
          }
        } else {
          handle.setVolume(clamp01(source.baseVolume * source.attenuation));
        }
      },
      stop() {
        cleanup();
        handle.stop();
      },
    };
  };

  const update = (): void => {
    if (disposed) {
      return;
    }
    for (const source of Array.from(sources)) {
      if (!source.active) {
        sources.delete(source);
        continue;
      }
      syncSource(source);
    }
  };

  const stopAll = (): void => {
    for (const source of Array.from(sources)) {
      source.active = false;
      source.unsubEnd();
      sources.delete(source);
      source.pannerFilter?.destroy();
      source.handle.stop();
    }
  };

  const dispose = (): void => {
    if (disposed) {
      return;
    }
    disposed = true;
    stopAll();
  };

  return {
    get mode() {
      return canUsePanner() ? 'panner' : 'fallback';
    },
    get activeCount() {
      return sources.size;
    },
    syncListenerFromCamera3D,
    getListener: () => ({
      position: listenerPos,
      forward: listenerForward,
      up: listenerUp,
    }),
    play,
    update,
    stopAll,
    dispose,
  };
}
