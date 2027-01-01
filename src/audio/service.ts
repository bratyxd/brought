import type {
  Filter,
  IMediaInstance,
  Options as PixiSoundLoadOptions,
  PlayOptions as PixiSoundPlayOptions,
  Sound,
  SoundChannel,
  SoundLibrary,
} from '@pixi/sound';
import type {
  AudioBusChannel,
  AudioChannel,
  AudioChannelFilterOptions,
  AudioMixState,
  AudioMixStatePatch,
  AudioPlayOptions,
  AudioPlaybackHandle,
  AudioService,
  AudioSpriteRegion,
  SaveStorageService,
} from '../shared/types';

/**
 * Canonical non-master mixer bus channels managed by Brought.
 */
export const BROUGHT_AUDIO_BUS_CHANNELS: readonly AudioBusChannel[] = [
  'music',
  'sfx',
  'ui',
  'ambient',
  'voice',
] as const;

const ALL_AUDIO_CHANNELS: readonly AudioChannel[] = [
  'master',
  ...BROUGHT_AUDIO_BUS_CHANNELS,
] as const;

/**
 * Policy applied when an alias reaches its `maxInstances` polyphony cap.
 *
 * - `'steal-oldest'` (default): stops and releases the oldest active instance of the alias.
 * - `'drop'`: skips starting the new instance and returns `null`.
 */
export type AudioPolyphonyMode = 'steal-oldest' | 'drop';

/**
 * Minimal structural subset of `@pixi/sound`'s `Filter` required at runtime.
 * Allows custom Web Audio node filters (such as 3D `PannerNode` filters) without
 * requiring a DOM-dependent `@pixi/sound` runtime import in headless tests.
 */
export interface AudioFilterLike {
  destination: AudioNode;
  source: AudioNode;
  connect(destination: AudioNode): void;
  disconnect(): void;
  destroy(): void;
}

/**
 * Optional extra loading options accepted by {@link BroughtAudioService.load}.
 */
export interface BroughtAudioLoadOptions {
  /** Bind this sound natively to a `@pixi/sound` channel (cannot change after load). */
  readonly channel?: AudioBusChannel;
  /** Default looping behavior for this sound. */
  readonly loop?: boolean;
  /** Default sound-level gain in `[0, 1]`. */
  readonly volume?: number;
  /** Default playback speed multiplier. */
  readonly speed?: number;
  /** Restrict playback to one active instance at a time. */
  readonly singleInstance?: boolean;
  /** Stream long audio files (such as background music) instead of full decoding upfront. */
  readonly streaming?: boolean;
  /** Optional named sound sprite time slices in seconds. */
  readonly sprites?: Readonly<Record<string, AudioSpriteRegion>>;
  /** Optional default per-alias polyphony cap for `play()` calls. */
  readonly maxInstances?: number;
  /** Optional default per-alias polyphony overflow policy (`'steal-oldest'` | `'drop'`). */
  readonly polyphonyMode?: AudioPolyphonyMode;
  /** Optional default per-alias minimum interval in milliseconds between triggers. */
  readonly minIntervalMs?: number;
  /** Optional default view-side pitch jitter half-range (e.g. `0.05` varies speed by `±5%`). */
  readonly pitchJitter?: number;
  /** Optional default view-side gain jitter half-range (e.g. `0.05` varies volume by `±5%`). */
  readonly volumeJitter?: number;
}

/**
 * Client-side Brought `AudioService` backed by `@pixi/sound`.
 */
export interface BroughtAudioService extends AudioService {
  readonly isHeadless: false;
  /** Preload an audio asset under an alias, with optional `@pixi/sound` load metadata. */
  load(
    alias: string,
    src: string | readonly string[],
    options?: BroughtAudioLoadOptions,
  ): Promise<void>;
  /**
   * Returns the underlying Web Audio `AudioContext` when Web Audio mode is active,
   * or `null` when disposed, unsupported, or running in legacy HTMLAudio mode.
   */
  getAudioContext(): AudioContext | null;
  /**
   * Returns the Web Audio `AudioNode` destination for a mixer bus channel (so
   * procedural SFX or custom graphs can route through channel filters and blur auto-pause),
   * or `null` when unavailable.
   */
  getChannelDestination(channel: AudioBusChannel): AudioNode | null;
  /**
   * Play a loaded audio asset with additional per-instance Web Audio filters
   * (used by `createSpatialAudio3D` for per-source `PannerNode` filters).
   */
  playWithFilters(
    alias: string,
    options?: AudioPlayOptions,
    extraFilters?: readonly AudioFilterLike[],
  ): AudioPlaybackHandle | null;
  /**
   * Subscribe to mixer volume/mute changes (`setVolume`, `setMuted`, `applyMixState`).
   * Returns an unsubscribe callback.
   */
  onMixChange(listener: (state: AudioMixState) => void): () => void;
}

/**
 * Configuration options for {@link createBroughtAudioService}.
 */
export interface CreateBroughtAudioOptions {
  /**
   * Disable `@pixi/sound`'s automatic pause when the window loses focus (`sound.disableAutoPause`).
   * Useful for desktop games, iframes, or DevTools workflows. Defaults to `false`.
   */
  readonly disableAutoPause?: boolean;
  /** Initial channel volumes in `[0, 1]`. */
  readonly volumes?: Partial<Record<AudioChannel, number>>;
  /** Initial muted flags per channel. */
  readonly muted?: Partial<Record<AudioChannel, boolean>>;
  /**
   * Force HTML5 `<audio>` playback instead of Web Audio (`sound.useLegacy = true`).
   * Must be set before loading sounds. Defaults to `false`.
   */
  readonly useLegacy?: boolean;
  /**
   * Call `sound.removeAll()` during `dispose()` (in addition to stopping playback and
   * removing aliases loaded via `load()`). Defaults to `true`.
   */
  readonly removeAllOnDispose?: boolean;
  /**
   * Call `sound.close()` during `dispose()` to release the underlying `AudioContext`.
   * Defaults to `false` so recreating a service in the same window stays safe.
   */
  readonly closeContextOnDispose?: boolean;
  /**
   * Attach a `document` `keydown` listener to resume a suspended Web Audio context
   * (since `@pixi/sound` only unlocks on mouse/touch by default). Defaults to `true`.
   */
  readonly unlockOnKeyDown?: boolean;
  /**
   * Opt-in iOS 17+ Safari silent-switch override (`navigator.audioSession.type = 'playback'`).
   * Only enable when game audio should play even if the hardware silent switch is enabled
   * (may pause audio from other apps on iOS). Defaults to `false`.
   */
  readonly iosAudioSessionPlayback?: boolean;
  /**
   * Default policy applied when an alias exceeds `maxInstances`.
   * Defaults to `'steal-oldest'`.
   */
  readonly polyphonyMode?: AudioPolyphonyMode;
}

/**
 * Minimal structural subset of `@pixi/sound`'s `SoundLibrary` required by the adapter.
 * Enables deterministic headless unit tests without DOM globals.
 */
export type PixiSoundLibraryLike = Pick<
  SoundLibrary,
  | 'init'
  | 'channel'
  | 'context'
  | 'supported'
  | 'useLegacy'
  | 'disableAutoPause'
  | 'volumeAll'
  | 'add'
  | 'remove'
  | 'removeAll'
  | 'stopAll'
  | 'pauseAll'
  | 'resumeAll'
  | 'muteAll'
  | 'unmuteAll'
  | 'exists'
  | 'find'
  | 'play'
  | 'stop'
  | 'close'
>;

export interface AudioServiceAdapterDependencies {
  readonly createStereoFilter?: (pan: number) => AudioFilterLike;
  readonly createChannelFilter?: (
    spec: AudioChannelFilterOptions,
    audioContext: AudioContext | null,
  ) => AudioFilterLike | null;
  readonly nowMs?: () => number;
  readonly random?: () => number;
}

/**
 * Storage backend accepted by {@link bindAudioMixPersistence}.
 * Supports both Brought's async {@link SaveStorageService} and browser `Storage` (`localStorage`).
 */
export type AudioMixStorageLike =
  | Pick<SaveStorageService, 'readRaw' | 'writeRaw'>
  | Pick<Storage, 'getItem' | 'setItem'>;

/**
 * Handle returned by {@link bindAudioMixPersistence}.
 */
export interface AudioMixPersistenceBinding {
  /** Resolves once the initial load & apply from storage finishes. */
  readonly ready: Promise<AudioMixState | null>;
  /** Reload mix state from storage and apply valid fields to the audio service. */
  load(): Promise<AudioMixState | null>;
  /** Immediately serialize and write the audio service's current mix state to storage. */
  save(): Promise<void>;
  /** Detach automatic save listeners and restore any wrapped methods. */
  dispose(): void;
}

type MediaInstanceWithFilters = IMediaInstance & {
  filters?: Filter[] | null;
};

type StereoFilterLike = AudioFilterLike & {
  pan?: number;
};

type NavigatorWithAudioSession = {
  audioSession?: {
    type?: string;
  };
};

interface TrackedHandle extends AudioPlaybackHandle {
  readonly boundToChannel: boolean;
  syncBusGain(): void;
  setChannelPaused(paused: boolean): void;
  release(stopUnderlying: boolean): void;
}

const FADE_TICK_MS = 16;

// Track per-instance playback generation because `@pixi/sound`'s `WebAudioInstance`
// preserves `this.id` across pool reuses (`_pool.pop()` -> `init()`).
const instancePlayGenerations = new WeakMap<object, number>();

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

function isPromiseLike<T>(value: unknown): value is Promise<T> {
  return (
    typeof value === 'object' &&
    value !== null &&
    'then' in value &&
    typeof (value as { then?: unknown }).then === 'function'
  );
}

function createFinishedHandle(
  alias: string,
  channel: AudioBusChannel,
): AudioPlaybackHandle {
  return {
    alias,
    channel,
    isPlaying: false,
    progress: 0,
    stop() {},
    pause() {},
    resume() {},
    setVolume() {},
    setSpeed() {},
    setPan() {},
    fadeTo() {},
    onEnd() {
      return () => {};
    },
  };
}

function applyIosAudioSessionPlayback(): void {
  const nav = (globalThis as { navigator?: NavigatorWithAudioSession })
    .navigator;
  if (nav?.audioSession && typeof nav.audioSession === 'object') {
    try {
      nav.audioSession.type = 'playback';
    } catch {
      // Ignore platforms where navigator.audioSession.type is read-only or unsupported.
    }
  }
}

function createFallbackBiquadFilter(
  spec: Extract<
    AudioChannelFilterOptions,
    { readonly type: 'lowpass' | 'highpass' | 'bandpass' }
  >,
  audioContext: AudioContext | null,
): AudioFilterLike | null {
  if (
    audioContext === null ||
    typeof audioContext.createBiquadFilter !== 'function'
  ) {
    return null;
  }
  const node = audioContext.createBiquadFilter();
  node.type = spec.type;
  const freq = Math.max(1, Number.isFinite(spec.frequency) ? spec.frequency : 1000);
  if (typeof node.frequency?.setValueAtTime === 'function') {
    node.frequency.setValueAtTime(freq, audioContext.currentTime ?? 0);
  } else if (node.frequency) {
    node.frequency.value = freq;
  }
  if (spec.q !== undefined && Number.isFinite(spec.q) && spec.q > 0) {
    if (typeof node.Q?.setValueAtTime === 'function') {
      node.Q.setValueAtTime(spec.q, audioContext.currentTime ?? 0);
    } else if (node.Q) {
      node.Q.value = spec.q;
    }
  }
  return {
    destination: node,
    source: node,
    connect(destination: AudioNode) {
      node.connect(destination);
    },
    disconnect() {
      try {
        node.disconnect();
      } catch {
        // Ignore already disconnected node.
      }
    },
    destroy() {
      try {
        node.disconnect();
      } catch {
        // Ignore already disconnected node.
      }
    },
  };
}

/**
 * Internal factory that wires a `PixiSoundLibraryLike` instance into Brought's
 * {@link BroughtAudioService} contract.
 */
export function createAudioServiceFromLibrary(
  library: PixiSoundLibraryLike,
  options: CreateBroughtAudioOptions = {},
  deps: AudioServiceAdapterDependencies = {},
): BroughtAudioService {
  if (!library.context) {
    library.init();
  }

  if (options.useLegacy !== undefined) {
    library.useLegacy = options.useLegacy;
  }

  if (options.disableAutoPause !== undefined) {
    library.disableAutoPause = options.disableAutoPause;
  }

  if (options.iosAudioSessionPlayback === true) {
    applyIosAudioSessionPlayback();
  }

  const nowMs = deps.nowMs ?? (() => Date.now());
  const random = deps.random ?? Math.random;
  const defaultPolyphonyMode: AudioPolyphonyMode =
    options.polyphonyMode ?? 'steal-oldest';

  // Ensure all canonical Brought bus channels exist up front.
  const busChannels = new Map<AudioBusChannel, SoundChannel>();
  for (const name of BROUGHT_AUDIO_BUS_CHANNELS) {
    busChannels.set(name, library.channel(name));
  }

  const getBusChannel = (channel: AudioBusChannel): SoundChannel => {
    let resolved = busChannels.get(channel);
    if (resolved === undefined) {
      resolved = library.channel(channel);
      busChannels.set(channel, resolved);
    }
    return resolved;
  };

  const resolveBoundBusChannel = (
    soundChannel: SoundChannel | undefined,
  ): AudioBusChannel | undefined => {
    if (soundChannel === undefined) {
      return undefined;
    }
    for (const [name, bus] of busChannels) {
      if (bus === soundChannel) {
        return name;
      }
    }
    return undefined;
  };

  if (options.volumes !== undefined) {
    if (options.volumes.master !== undefined) {
      library.volumeAll = clamp01(options.volumes.master);
    }
    for (const name of BROUGHT_AUDIO_BUS_CHANNELS) {
      const vol = options.volumes[name];
      if (vol !== undefined) {
        getBusChannel(name).volume = clamp01(vol);
      }
    }
  }

  if (options.muted !== undefined) {
    if (options.muted.master !== undefined) {
      if (options.muted.master) {
        library.muteAll();
      } else {
        library.unmuteAll();
      }
    }
    for (const name of BROUGHT_AUDIO_BUS_CHANNELS) {
      const isChannelMuted = options.muted[name];
      if (isChannelMuted !== undefined) {
        getBusChannel(name).muted = isChannelMuted;
      }
    }
  }

  const ownedAliases = new Set<string>();
  const aliasMetadata = new Map<string, BroughtAudioLoadOptions>();
  const lastPlayTimeByAlias = new Map<string, number>();
  const activeHandles = new Set<TrackedHandle>();
  const pausedChannels = new Set<AudioBusChannel>();
  const ownedChannelFilters = new Map<AudioBusChannel, AudioFilterLike[]>();
  const unlockListeners = new Set<(unlocked: boolean) => void>();
  const mixChangeListeners = new Set<(state: AudioMixState) => void>();
  let disposed = false;

  const getActiveAudioContext = (): AudioContext | null => {
    if (disposed || library.useLegacy || !library.supported) {
      return null;
    }
    return library.context?.audioContext ?? null;
  };

  const isContextUnlocked = (): boolean => {
    if (disposed) {
      return false;
    }
    if (library.useLegacy || !library.supported) {
      return true;
    }
    const audioCtx = library.context?.audioContext;
    if (audioCtx === null || audioCtx === undefined) {
      return true;
    }
    return audioCtx.state === 'running';
  };

  let lastUnlockedState = isContextUnlocked();
  const notifyUnlockIfChanged = (): void => {
    const next = isContextUnlocked();
    if (next !== lastUnlockedState) {
      lastUnlockedState = next;
      for (const listener of Array.from(unlockListeners)) {
        try {
          listener(next);
        } catch {
          // Isolate listener errors.
        }
      }
    }
  };

  // Subscribe to native AudioContext statechange transitions if available.
  const initialAudioCtx = library.context?.audioContext;
  const onAudioContextStateChange = (): void => {
    if (!disposed) {
      notifyUnlockIfChanged();
    }
  };
  const attachedStateChangeCtx =
    initialAudioCtx &&
    typeof initialAudioCtx.addEventListener === 'function' &&
    typeof initialAudioCtx.removeEventListener === 'function'
      ? initialAudioCtx
      : null;
  if (attachedStateChangeCtx !== null) {
    attachedStateChangeCtx.addEventListener(
      'statechange',
      onAudioContextStateChange,
    );
  }

  const onKeyDownUnlock = (): void => {
    if (disposed || library.useLegacy || !library.supported) {
      return;
    }
    const ctx = library.context;
    if (!ctx || ctx.paused) {
      return;
    }
    if (options.iosAudioSessionPlayback === true) {
      applyIosAudioSessionPlayback();
    }
    const audioCtx = ctx.audioContext;
    if (audioCtx && audioCtx.state !== 'running' && audioCtx.state !== 'closed') {
      try {
        void audioCtx.resume().then(
          () => notifyUnlockIfChanged(),
          () => {},
        );
      } catch {
        // Ignore resume failure.
      }
    }
  };

  const unlockOnKeyDown = options.unlockOnKeyDown ?? true;
  const hasDocument =
    typeof document !== 'undefined' &&
    typeof document.addEventListener === 'function';
  if (unlockOnKeyDown && hasDocument) {
    document.addEventListener('keydown', onKeyDownUnlock);
  }

  const releaseHandles = (
    predicate: (handle: TrackedHandle) => boolean,
    stopUnderlying: boolean,
  ): void => {
    for (const handle of Array.from(activeHandles)) {
      if (predicate(handle)) {
        handle.release(stopUnderlying);
      }
    }
  };

  const getVolume = (channel: AudioChannel): number => {
    if (disposed) {
      return 0;
    }
    if (channel === 'master') {
      return library.volumeAll;
    }
    return getBusChannel(channel).volume;
  };

  const isMuted = (channel: AudioChannel): boolean => {
    if (disposed) {
      return true;
    }
    if (channel === 'master') {
      return Boolean(library.context?.muted);
    }
    return getBusChannel(channel).muted;
  };

  const getMixState = (): AudioMixState => ({
    volumes: {
      master: getVolume('master'),
      music: getVolume('music'),
      sfx: getVolume('sfx'),
      ui: getVolume('ui'),
      ambient: getVolume('ambient'),
      voice: getVolume('voice'),
    },
    muted: {
      master: isMuted('master'),
      music: isMuted('music'),
      sfx: isMuted('sfx'),
      ui: isMuted('ui'),
      ambient: isMuted('ambient'),
      voice: isMuted('voice'),
    },
  });

  const notifyMixChange = (): void => {
    if (disposed || mixChangeListeners.size === 0) {
      return;
    }
    const snapshot = getMixState();
    for (const listener of Array.from(mixChangeListeners)) {
      try {
        listener(snapshot);
      } catch {
        // Isolate listener errors.
      }
    }
  };

  const isChannelPaused = (channel: AudioBusChannel): boolean => {
    if (disposed) {
      return true;
    }
    return pausedChannels.has(channel) || Boolean(getBusChannel(channel).paused);
  };

  const load = (
    alias: string,
    src: string | readonly string[],
    loadOptions?: BroughtAudioLoadOptions,
  ): Promise<void> => {
    if (disposed) {
      return Promise.reject(
        new Error(
          `[brought/audio] Cannot load alias "${alias}" after AudioService was disposed.`,
        ),
      );
    }

    // Per @pixi/sound: replacing an existing alias does not stop the old sound unless removed first.
    if (library.exists(alias)) {
      releaseHandles((h) => h.alias === alias, false);
      library.remove(alias);
    }
    lastPlayTimeByAlias.delete(alias);

    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const finish = (err?: Error | null): void => {
        if (settled) {
          return;
        }
        settled = true;
        if (err) {
          ownedAliases.delete(alias);
          aliasMetadata.delete(alias);
          reject(err);
        } else {
          resolve();
        }
      };

      const soundOptions: PixiSoundLoadOptions = {
        url: typeof src === 'string' ? src : [...src],
        preload: true,
        channel: loadOptions?.channel,
        loop: loadOptions?.loop,
        volume: loadOptions?.volume,
        speed: loadOptions?.speed,
        singleInstance: loadOptions?.singleInstance,
        streaming: loadOptions?.streaming,
        ...(loadOptions?.sprites !== undefined
          ? {
              sprites: Object.fromEntries(
                Object.entries(loadOptions.sprites).map(([key, region]) => [
                  key,
                  {
                    start: region.start,
                    end: region.end,
                    ...(region.speed !== undefined
                      ? { speed: region.speed }
                      : {}),
                  },
                ]),
              ),
            }
          : {}),
        loaded: (err) => {
          finish(err ?? null);
        },
      };

      try {
        ownedAliases.add(alias);
        if (loadOptions !== undefined) {
          aliasMetadata.set(alias, loadOptions);
        } else {
          aliasMetadata.delete(alias);
        }
        const added: Sound = library.add(alias, soundOptions);
        if (added.isLoaded) {
          finish(null);
        }
      } catch (err) {
        finish(err instanceof Error ? err : new Error(String(err)));
      }
    });
  };

  const unload = (alias: string): void => {
    releaseHandles((h) => h.alias === alias, false);
    ownedAliases.delete(alias);
    aliasMetadata.delete(alias);
    lastPlayTimeByAlias.delete(alias);
    if (!disposed && library.exists(alias)) {
      library.remove(alias);
    }
  };

  const playInternal = (
    alias: string,
    playOptions?: AudioPlayOptions,
    extraFilters?: readonly AudioFilterLike[],
  ): AudioPlaybackHandle | null => {
    if (disposed || !library.exists(alias)) {
      return null;
    }

    const soundObj = library.find(alias);
    if (!soundObj) {
      return null;
    }

    const meta = aliasMetadata.get(alias);

    // Resolve bound channel BEFORE playOptions/default 'sfx' to guarantee zero double-attenuation & misrouting.
    const boundBusChannel = resolveBoundBusChannel(soundObj.channel);
    const busChannel: AudioBusChannel =
      boundBusChannel ?? playOptions?.channel ?? 'sfx';
    const targetChannel = getBusChannel(busChannel);
    const boundToChannel = soundObj.channel === targetChannel;

    // Validate requested sprite if sprite definitions are known.
    let spriteDefaultSpeed: number | undefined;
    if (playOptions?.sprite !== undefined) {
      if (playOptions.sprite.length === 0) {
        return null;
      }
      const soundSprites = soundObj.sprites as
        | Record<string, { readonly speed?: number }>
        | undefined;
      const metaSprites = meta?.sprites;
      if (soundSprites && Object.keys(soundSprites).length > 0) {
        const entry = soundSprites[playOptions.sprite];
        if (!entry) {
          return null;
        }
        spriteDefaultSpeed = entry.speed;
      } else if (metaSprites !== undefined) {
        const entry = metaSprites[playOptions.sprite];
        if (!entry) {
          return null;
        }
        spriteDefaultSpeed = entry.speed;
      }
    }

    // Prevent pre-unlock SFX pile-up: drop non-looping one-shots while AudioContext is locked.
    const isLooping = Boolean(playOptions?.loop || soundObj.loop || meta?.loop);
    if (
      !isContextUnlocked() &&
      !isLooping &&
      playOptions?.allowWhileLocked !== true
    ) {
      return createFinishedHandle(alias, busChannel);
    }

    // Per-alias trigger cooldown (`minIntervalMs`).
    const effectiveMinIntervalMs =
      playOptions?.minIntervalMs ?? meta?.minIntervalMs;
    const triggerTimeMs = nowMs();
    if (
      effectiveMinIntervalMs !== undefined &&
      Number.isFinite(effectiveMinIntervalMs) &&
      effectiveMinIntervalMs > 0
    ) {
      const previousTriggerMs = lastPlayTimeByAlias.get(alias);
      if (
        previousTriggerMs !== undefined &&
        triggerTimeMs - previousTriggerMs < effectiveMinIntervalMs
      ) {
        return null;
      }
    }

    // @pixi/sound stops previous instances silently when singleInstance is set.
    if (playOptions?.singleInstance === true || soundObj.singleInstance) {
      releaseHandles((h) => h.alias === alias, false);
    }

    // Per-alias voice polyphony cap (`maxInstances`).
    const effectiveMaxInstances =
      playOptions?.maxInstances ?? meta?.maxInstances;
    if (
      effectiveMaxInstances !== undefined &&
      Number.isFinite(effectiveMaxInstances)
    ) {
      const cap = Math.floor(effectiveMaxInstances);
      if (cap <= 0) {
        return null;
      }
      const activeForAlias: TrackedHandle[] = [];
      for (const h of activeHandles) {
        if (h.alias === alias) {
          activeForAlias.push(h);
        }
      }
      if (activeForAlias.length >= cap) {
        const policy = meta?.polyphonyMode ?? defaultPolyphonyMode;
        if (policy === 'drop') {
          return null;
        }
        const stealCount = activeForAlias.length - cap + 1;
        for (let i = 0; i < stealCount; i++) {
          activeForAlias[i]?.release(true);
        }
      }
    }

    // Strictly view-side volume & pitch jitter.
    let baseVolume = clamp01(playOptions?.volume ?? 1);
    const effectiveVolumeJitter =
      playOptions?.volumeJitter ?? meta?.volumeJitter;
    if (
      effectiveVolumeJitter !== undefined &&
      Number.isFinite(effectiveVolumeJitter) &&
      effectiveVolumeJitter > 0
    ) {
      const offset = random() * 2 - 1;
      baseVolume = clamp01(baseVolume * (1 + offset * effectiveVolumeJitter));
    }

    let resolvedSpeed = playOptions?.speed;
    const effectivePitchJitter = playOptions?.pitchJitter ?? meta?.pitchJitter;
    if (
      effectivePitchJitter !== undefined &&
      Number.isFinite(effectivePitchJitter) &&
      effectivePitchJitter > 0
    ) {
      const baseSpeed = resolvedSpeed ?? spriteDefaultSpeed ?? 1;
      const offset = random() * 2 - 1;
      resolvedSpeed = Math.max(0.05, baseSpeed * (1 + offset * effectivePitchJitter));
    }

    const computeEffectiveVolume = (): number => {
      if (boundToChannel) {
        return baseVolume;
      }
      if (targetChannel.muted) {
        return 0;
      }
      return baseVolume * clamp01(targetChannel.volume);
    };

    const pixiPlayOptions: PixiSoundPlayOptions = {
      volume: computeEffectiveVolume(),
    };

    if (playOptions?.loop !== undefined) {
      pixiPlayOptions.loop = playOptions.loop;
    }
    if (resolvedSpeed !== undefined && Number.isFinite(resolvedSpeed) && resolvedSpeed > 0) {
      pixiPlayOptions.speed = resolvedSpeed;
    }
    if (playOptions?.start !== undefined) {
      pixiPlayOptions.start = playOptions.start;
    }
    if (playOptions?.end !== undefined) {
      pixiPlayOptions.end = playOptions.end;
    }
    if (playOptions?.sprite !== undefined) {
      pixiPlayOptions.sprite = playOptions.sprite;
    }
    if (playOptions?.singleInstance !== undefined) {
      pixiPlayOptions.singleInstance = playOptions.singleInstance;
    }

    const preservedExtraFilters: AudioFilterLike[] =
      !library.useLegacy && extraFilters && extraFilters.length > 0
        ? [...extraFilters]
        : [];
    let stereoFilter: StereoFilterLike | null = null;
    let currentPan = clamp(playOptions?.pan ?? 0, -1, 1);

    if (
      currentPan !== 0 &&
      !library.useLegacy &&
      deps.createStereoFilter !== undefined
    ) {
      stereoFilter = deps.createStereoFilter(currentPan) as StereoFilterLike;
    }

    const initialFilters: AudioFilterLike[] = [
      ...preservedExtraFilters,
      ...(stereoFilter !== null ? [stereoFilter] : []),
    ];
    if (initialFilters.length > 0) {
      pixiPlayOptions.filters = initialFilters as unknown as Filter[];
    }

    let rawResult: IMediaInstance | Promise<IMediaInstance> | null;
    try {
      rawResult = library.play(alias, pixiPlayOptions) ?? null;
    } catch {
      if (stereoFilter !== null) {
        try {
          stereoFilter.destroy();
        } catch {
          // Ignore filter cleanup errors.
        }
        stereoFilter = null;
      }
      return null;
    }

    if (rawResult === null) {
      if (stereoFilter !== null) {
        try {
          stereoFilter.destroy();
        } catch {
          // Ignore filter cleanup errors.
        }
        stereoFilter = null;
      }
      return null;
    }

    lastPlayTimeByAlias.set(alias, triggerTimeMs);

    let active = true;
    let instancePaused = false;
    let channelPaused = !boundToChannel && isChannelPaused(busChannel);
    let currentSpeed: number | undefined = resolvedSpeed;
    let endedNotified = false;
    let instanceRef: MediaInstanceWithFilters | null = null;
    let instanceId: number | null = null;
    let instanceGeneration: number | null = null;
    let fadeTimer: ReturnType<typeof setTimeout> | null = null;
    const endListeners = new Set<() => void>();
    if (typeof playOptions?.onEnd === 'function') {
      endListeners.add(playOptions.onEnd);
    }

    const cancelFade = (): void => {
      if (fadeTimer !== null) {
        clearTimeout(fadeTimer);
        fadeTimer = null;
      }
    };

    const destroyOwnedStereoFilter = (): void => {
      if (stereoFilter !== null) {
        const filterToDestroy = stereoFilter;
        stereoFilter = null;
        try {
          filterToDestroy.destroy();
        } catch {
          // Ignore filter cleanup errors.
        }
      }
    };

    const notifyEnded = (): void => {
      if (endedNotified) {
        return;
      }
      endedNotified = true;
      for (const listener of Array.from(endListeners)) {
        try {
          listener();
        } catch {
          // Isolate listener errors.
        }
      }
      endListeners.clear();
    };

    const getValidInstance = (): MediaInstanceWithFilters | null => {
      if (!active || instanceRef === null) {
        return null;
      }
      // Guard against @pixi/sound instance pooling / recycling using both our
      // WeakMap play generation counter (catches recycled WebAudioInstance reuse
      // with unchanged `id`) and `instanceRef.id`.
      const currentGen = instancePlayGenerations.get(instanceRef);
      if (
        (instanceGeneration !== null && currentGen !== instanceGeneration) ||
        (instanceId !== null && instanceRef.id !== instanceId)
      ) {
        active = false;
        instanceRef = null;
        instanceId = null;
        instanceGeneration = null;
        cancelFade();
        activeHandles.delete(handle);
        destroyOwnedStereoFilter();
        notifyEnded();
        return null;
      }
      return instanceRef;
    };

    const applyInstanceFilters = (inst: MediaInstanceWithFilters): void => {
      if (library.useLegacy) {
        return;
      }
      const combined: AudioFilterLike[] = [
        ...preservedExtraFilters,
        ...(stereoFilter !== null ? [stereoFilter] : []),
      ];
      if ('filters' in inst) {
        inst.filters = combined as unknown as Filter[];
      }
    };

    const syncPauseToInstance = (): void => {
      const inst = getValidInstance();
      if (inst !== null) {
        inst.paused = instancePaused || channelPaused;
      }
    };

    const detachRef = (stopUnderlying: boolean): void => {
      cancelFade();
      const inst = getValidInstance();
      active = false;
      instanceRef = null;
      instanceId = null;
      instanceGeneration = null;
      activeHandles.delete(handle);
      if (stopUnderlying && inst !== null) {
        try {
          inst.stop();
        } catch {
          // Ignore already stopped/recycled instance errors.
        }
      }
      destroyOwnedStereoFilter();
      notifyEnded();
    };

    const attachInstance = (inst: IMediaInstance | null | undefined): void => {
      if (!inst) {
        detachRef(false);
        return;
      }
      if (!active || disposed) {
        try {
          inst.stop();
        } catch {
          // Ignore stop errors during late async cancellation.
        }
        return;
      }

      const typedInst = inst as MediaInstanceWithFilters;
      const nextGeneration = (instancePlayGenerations.get(typedInst) ?? 0) + 1;
      instancePlayGenerations.set(typedInst, nextGeneration);
      instanceRef = typedInst;
      instanceId = typedInst.id;
      instanceGeneration = nextGeneration;
      typedInst.volume = computeEffectiveVolume();
      if (currentSpeed !== undefined && Number.isFinite(currentSpeed) && currentSpeed > 0) {
        typedInst.speed = currentSpeed;
      }
      if (stereoFilter !== null) {
        applyInstanceFilters(typedInst);
      }
      if (instancePaused || channelPaused) {
        typedInst.paused = true;
      }

      const onEnded = (): void => {
        if (
          instanceRef === typedInst &&
          instancePlayGenerations.get(typedInst) === nextGeneration
        ) {
          cancelFade();
          active = false;
          instanceRef = null;
          instanceId = null;
          instanceGeneration = null;
          activeHandles.delete(handle);
          destroyOwnedStereoFilter();
          notifyEnded();
        }
      };

      typedInst.once('end', onEnded);
      typedInst.once('stop', onEnded);
    };

    const isHandleEffectivelyPaused = (): boolean =>
      instancePaused ||
      channelPaused ||
      (boundToChannel && isChannelPaused(busChannel));

    const handle: TrackedHandle = {
      alias,
      channel: busChannel,
      boundToChannel,
      get isPlaying() {
        return active && !isHandleEffectivelyPaused() && !disposed;
      },
      get progress() {
        const inst = getValidInstance();
        return inst !== null && Number.isFinite(inst.progress)
          ? clamp01(inst.progress)
          : 0;
      },
      stop() {
        detachRef(true);
      },
      pause() {
        if (!active || disposed) {
          return;
        }
        instancePaused = true;
        syncPauseToInstance();
      },
      resume() {
        if (!active || disposed) {
          return;
        }
        instancePaused = false;
        syncPauseToInstance();
      },
      setVolume(volume: number) {
        cancelFade();
        baseVolume = clamp01(volume);
        const inst = getValidInstance();
        if (inst !== null) {
          inst.volume = computeEffectiveVolume();
        }
      },
      setSpeed(speed: number) {
        if (!Number.isFinite(speed) || speed <= 0) {
          return;
        }
        currentSpeed = speed;
        const inst = getValidInstance();
        if (inst !== null) {
          inst.speed = speed;
        }
      },
      setPan(pan: number) {
        if (!active || disposed || !Number.isFinite(pan)) {
          return;
        }
        currentPan = clamp(pan, -1, 1);
        if (library.useLegacy) {
          return;
        }
        if (stereoFilter !== null) {
          stereoFilter.pan = currentPan;
          return;
        }
        if (deps.createStereoFilter !== undefined) {
          stereoFilter = deps.createStereoFilter(currentPan) as StereoFilterLike;
          const inst = getValidInstance();
          if (inst !== null) {
            applyInstanceFilters(inst);
          }
        }
      },
      fadeTo(volume: number, durationSeconds: number) {
        if (!active || disposed) {
          return;
        }
        const target = clamp01(volume);
        cancelFade();

        if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) {
          baseVolume = target;
          const inst = getValidInstance();
          if (inst !== null) {
            inst.volume = computeEffectiveVolume();
          }
          return;
        }

        const startVolume = baseVolume;
        const durationMs = durationSeconds * 1000;
        let elapsedMs = 0;
        let lastMs = nowMs();

        const stepFade = (): void => {
          fadeTimer = null;
          if (!active || disposed) {
            return;
          }
          const now = nowMs();
          const deltaMs = Math.max(0, now - lastMs);
          lastMs = now;

          if (!isHandleEffectivelyPaused()) {
            elapsedMs += deltaMs;
          }

          const t = clamp01(elapsedMs / durationMs);
          baseVolume = startVolume + (target - startVolume) * t;
          const inst = getValidInstance();
          if (inst !== null) {
            inst.volume = computeEffectiveVolume();
          }

          if (t < 1 && active && !disposed) {
            fadeTimer = setTimeout(stepFade, FADE_TICK_MS);
          }
        };

        fadeTimer = setTimeout(stepFade, FADE_TICK_MS);
      },
      onEnd(listener: () => void): () => void {
        if (endedNotified) {
          return () => {};
        }
        endListeners.add(listener);
        return () => {
          endListeners.delete(listener);
        };
      },
      syncBusGain() {
        if (boundToChannel) {
          return;
        }
        const inst = getValidInstance();
        if (inst !== null) {
          inst.volume = computeEffectiveVolume();
        }
      },
      setChannelPaused(pausedState: boolean) {
        if (boundToChannel || !active || disposed) {
          return;
        }
        channelPaused = pausedState;
        syncPauseToInstance();
      },
      release(stopUnderlying: boolean) {
        detachRef(stopUnderlying);
      },
    };

    activeHandles.add(handle);

    if (isPromiseLike<IMediaInstance>(rawResult)) {
      rawResult.then(
        (resolved) => attachInstance(resolved),
        () => detachRef(false),
      );
    } else {
      attachInstance(rawResult);
    }

    return handle;
  };

  const play = (
    alias: string,
    playOptions?: AudioPlayOptions,
  ): AudioPlaybackHandle | null => playInternal(alias, playOptions);

  const playWithFilters = (
    alias: string,
    playOptions?: AudioPlayOptions,
    extraFilters?: readonly AudioFilterLike[],
  ): AudioPlaybackHandle | null =>
    playInternal(alias, playOptions, extraFilters);

  const playSprite = (
    alias: string,
    sprite: string,
    playOptions?: AudioPlayOptions,
  ): AudioPlaybackHandle | null => {
    return playInternal(alias, {
      ...playOptions,
      sprite,
    });
  };

  const stop = (alias?: string): void => {
    if (disposed) {
      return;
    }
    if (alias === undefined) {
      releaseHandles(() => true, false);
      library.stopAll();
      return;
    }

    releaseHandles((h) => h.alias === alias, false);
    if (library.exists(alias)) {
      library.stop(alias);
    }
  };

  const stopChannel = (channel: AudioBusChannel): void => {
    if (disposed) {
      return;
    }
    getBusChannel(channel).stop();
    releaseHandles((h) => h.channel === channel, true);
  };

  const pauseChannel = (channel: AudioBusChannel): void => {
    if (disposed) {
      return;
    }
    pausedChannels.add(channel);
    const bus = getBusChannel(channel) as SoundChannel & {
      pause?: () => void;
    };
    if (typeof bus.pause === 'function') {
      bus.pause();
    }
    bus.paused = true;
    for (const handle of activeHandles) {
      if (handle.channel === channel && !handle.boundToChannel) {
        handle.setChannelPaused(true);
      }
    }
  };

  const resumeChannel = (channel: AudioBusChannel): void => {
    if (disposed) {
      return;
    }
    pausedChannels.delete(channel);
    const bus = getBusChannel(channel) as SoundChannel & {
      resume?: () => void;
    };
    if (typeof bus.resume === 'function') {
      bus.resume();
    }
    bus.paused = false;
    for (const handle of activeHandles) {
      if (handle.channel === channel && !handle.boundToChannel) {
        handle.setChannelPaused(false);
      }
    }
  };

  const setVolumeInternal = (channel: AudioChannel, volume: number): void => {
    const clamped = clamp01(volume);
    if (channel === 'master') {
      library.volumeAll = clamped;
      return;
    }

    getBusChannel(channel).volume = clamped;
    for (const handle of activeHandles) {
      if (handle.channel === channel && !handle.boundToChannel) {
        handle.syncBusGain();
      }
    }
  };

  const setVolume = (channel: AudioChannel, volume: number): void => {
    if (disposed) {
      return;
    }
    setVolumeInternal(channel, volume);
    notifyMixChange();
  };

  const setMutedInternal = (channel: AudioChannel, muted: boolean): void => {
    if (channel === 'master') {
      if (muted) {
        library.muteAll();
      } else {
        library.unmuteAll();
      }
      return;
    }

    getBusChannel(channel).muted = muted;
    for (const handle of activeHandles) {
      if (handle.channel === channel && !handle.boundToChannel) {
        handle.syncBusGain();
      }
    }
  };

  const setMuted = (channel: AudioChannel, muted: boolean): void => {
    if (disposed) {
      return;
    }
    setMutedInternal(channel, muted);
    notifyMixChange();
  };

  const applyMixState = (state: AudioMixStatePatch): void => {
    if (disposed) {
      return;
    }
    let changed = false;
    if (state.volumes !== undefined) {
      for (const ch of ALL_AUDIO_CHANNELS) {
        const vol = state.volumes[ch];
        if (vol !== undefined && Number.isFinite(vol)) {
          setVolumeInternal(ch, vol);
          changed = true;
        }
      }
    }
    if (state.muted !== undefined) {
      for (const ch of ALL_AUDIO_CHANNELS) {
        const m = state.muted[ch];
        if (m !== undefined) {
          setMutedInternal(ch, Boolean(m));
          changed = true;
        }
      }
    }
    if (changed) {
      notifyMixChange();
    }
  };

  const destroyChannelFilterList = (filtersToDestroy: AudioFilterLike[]): void => {
    for (const f of filtersToDestroy) {
      try {
        f.destroy();
      } catch {
        // Ignore already destroyed filters.
      }
    }
  };

  const instantiateChannelFilter = (
    spec: AudioChannelFilterOptions,
    audioCtx: AudioContext | null,
  ): AudioFilterLike | null => {
    if (deps.createChannelFilter !== undefined) {
      return deps.createChannelFilter(spec, audioCtx);
    }
    if (spec.type === 'stereo' && deps.createStereoFilter !== undefined) {
      return deps.createStereoFilter(clamp(spec.pan, -1, 1));
    }
    if (
      spec.type === 'lowpass' ||
      spec.type === 'highpass' ||
      spec.type === 'bandpass'
    ) {
      return createFallbackBiquadFilter(spec, audioCtx);
    }
    return null;
  };

  const setChannelFilters = (
    channel: AudioBusChannel,
    filterSpecs: readonly AudioChannelFilterOptions[],
  ): void => {
    if (disposed || library.useLegacy) {
      return;
    }
    const audioCtx = getActiveAudioContext();
    const created: AudioFilterLike[] = [];
    for (const spec of filterSpecs) {
      try {
        const built = instantiateChannelFilter(spec, audioCtx);
        if (built !== null) {
          created.push(built);
        }
      } catch {
        // Skip unsupported or invalid filter specs cleanly.
      }
    }

    const previous = ownedChannelFilters.get(channel);
    getBusChannel(channel).filters = created as unknown as Filter[];
    if (previous !== undefined) {
      destroyChannelFilterList(previous);
    }
    if (created.length > 0) {
      ownedChannelFilters.set(channel, created);
    } else {
      ownedChannelFilters.delete(channel);
    }
  };

  const clearChannelFilters = (channel: AudioBusChannel): void => {
    if (disposed || library.useLegacy) {
      return;
    }
    const previous = ownedChannelFilters.get(channel);
    ownedChannelFilters.delete(channel);
    getBusChannel(channel).filters = [];
    if (previous !== undefined) {
      destroyChannelFilterList(previous);
    }
  };

  const isUnlocked = (): boolean => isContextUnlocked();

  const unlock = async (): Promise<boolean> => {
    if (disposed) {
      return false;
    }
    if (options.iosAudioSessionPlayback === true) {
      applyIosAudioSessionPlayback();
    }
    if (library.useLegacy || !library.supported) {
      return true;
    }
    const audioCtx = library.context?.audioContext;
    if (audioCtx === null || audioCtx === undefined) {
      return true;
    }
    if (audioCtx.state === 'closed') {
      notifyUnlockIfChanged();
      return false;
    }
    if (audioCtx.state === 'running') {
      notifyUnlockIfChanged();
      return true;
    }
    try {
      await audioCtx.resume();
      notifyUnlockIfChanged();
      return (audioCtx.state as AudioContextState) === 'running';
    } catch {
      notifyUnlockIfChanged();
      return false;
    }
  };

  const onUnlockChange = (listener: (unlocked: boolean) => void): () => void => {
    if (disposed) {
      return () => {};
    }
    unlockListeners.add(listener);
    return () => {
      unlockListeners.delete(listener);
    };
  };

  const onMixChange = (
    listener: (state: AudioMixState) => void,
  ): () => void => {
    if (disposed) {
      return () => {};
    }
    mixChangeListeners.add(listener);
    return () => {
      mixChangeListeners.delete(listener);
    };
  };

  const getChannelDestination = (
    channel: AudioBusChannel,
  ): AudioNode | null => {
    if (disposed || library.useLegacy || !library.supported) {
      return null;
    }
    const bus = getBusChannel(channel);
    return bus.destination ?? library.context?.audioContext?.destination ?? null;
  };

  const pauseAll = (): void => {
    if (!disposed) {
      library.pauseAll();
    }
  };

  const resumeAll = (): void => {
    if (!disposed) {
      library.resumeAll();
    }
  };

  const dispose = (): void => {
    if (disposed) {
      return;
    }
    disposed = true;
    unlockListeners.clear();
    mixChangeListeners.clear();
    pausedChannels.clear();
    aliasMetadata.clear();
    lastPlayTimeByAlias.clear();

    if (attachedStateChangeCtx !== null) {
      attachedStateChangeCtx.removeEventListener(
        'statechange',
        onAudioContextStateChange,
      );
    }

    if (unlockOnKeyDown && hasDocument) {
      document.removeEventListener('keydown', onKeyDownUnlock);
    }

    releaseHandles(() => true, true);

    if (!library.useLegacy) {
      for (const [channel, filtersToDestroy] of ownedChannelFilters) {
        try {
          getBusChannel(channel).filters = [];
        } catch {
          // Ignore channel cleanup errors.
        }
        destroyChannelFilterList(filtersToDestroy);
      }
    }
    ownedChannelFilters.clear();

    library.stopAll();

    if (options.removeAllOnDispose ?? true) {
      library.removeAll();
    } else {
      for (const alias of ownedAliases) {
        if (library.exists(alias)) {
          library.remove(alias);
        }
      }
    }
    ownedAliases.clear();

    if (options.closeContextOnDispose === true) {
      library.close();
    }
  };

  return {
    isHeadless: false,
    load,
    unload,
    play,
    playWithFilters,
    playSprite,
    stop,
    stopChannel,
    pauseChannel,
    resumeChannel,
    isChannelPaused,
    setVolume,
    getVolume,
    setMuted,
    isMuted,
    getMixState,
    applyMixState,
    setChannelFilters,
    clearChannelFilters,
    isUnlocked,
    unlock,
    onUnlockChange,
    onMixChange,
    getAudioContext: getActiveAudioContext,
    getChannelDestination,
    pauseAll,
    resumeAll,
    dispose,
  };
}

function isSaveStorageLike(
  storage: AudioMixStorageLike,
): storage is Pick<SaveStorageService, 'readRaw' | 'writeRaw'> {
  return (
    typeof (storage as Partial<SaveStorageService>).readRaw === 'function' &&
    typeof (storage as Partial<SaveStorageService>).writeRaw === 'function'
  );
}

function parseSavedAudioMixState(raw: string | null): AudioMixStatePatch | null {
  if (raw === null || raw.trim().length === 0) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) {
    return null;
  }
  const record = parsed as Record<string, unknown>;
  const volumes: Partial<Record<AudioChannel, number>> = {};
  const muted: Partial<Record<AudioChannel, boolean>> = {};
  let hasValidField = false;

  if (typeof record.volumes === 'object' && record.volumes !== null) {
    const rawVolumes = record.volumes as Record<string, unknown>;
    for (const ch of ALL_AUDIO_CHANNELS) {
      const value = rawVolumes[ch];
      if (typeof value === 'number' && Number.isFinite(value)) {
        volumes[ch] = clamp01(value);
        hasValidField = true;
      }
    }
  }

  if (typeof record.muted === 'object' && record.muted !== null) {
    const rawMuted = record.muted as Record<string, unknown>;
    for (const ch of ALL_AUDIO_CHANNELS) {
      const value = rawMuted[ch];
      if (typeof value === 'boolean') {
        muted[ch] = value;
        hasValidField = true;
      }
    }
  }

  return hasValidField ? { volumes, muted } : null;
}

/**
 * Automatically loads and persists an {@link AudioService}'s mixer volumes and mute
 * flags to either a Brought {@link SaveStorageService} or Web `localStorage`.
 *
 * - For synchronous `Storage` backends (`localStorage`), restores any saved mix state
 *   immediately on bind before returning.
 * - For async {@link SaveStorageService} backends, restores on `ready` without
 *   overwriting changes the user made before loading completed.
 * - Persists automatically whenever `setVolume`, `setMuted`, or `applyMixState` is called.
 */
export function bindAudioMixPersistence(
  audio: AudioService,
  storage: AudioMixStorageLike,
  key: string = 'brought:audio-mix',
): AudioMixPersistenceBinding {
  let disposed = false;
  let applyingFromStorage = false;
  let userMutationVersion = 0;

  const writeSerialized = async (serialized: string): Promise<void> => {
    try {
      if (isSaveStorageLike(storage)) {
        await storage.writeRaw(key, serialized);
      } else {
        storage.setItem(key, serialized);
      }
    } catch {
      // Ignore storage quota / private-mode write errors.
    }
  };

  const save = async (): Promise<void> => {
    if (disposed) {
      return;
    }
    const serialized = JSON.stringify(audio.getMixState());
    await writeSerialized(serialized);
  };

  const triggerAutoSave = (): void => {
    if (disposed || applyingFromStorage) {
      return;
    }
    userMutationVersion++;
    const serialized = JSON.stringify(audio.getMixState());
    void writeSerialized(serialized);
  };

  const applyPatchIfValid = (
    raw: string | null,
    expectedVersion?: number,
  ): AudioMixState | null => {
    if (disposed) {
      return null;
    }
    if (
      expectedVersion !== undefined &&
      userMutationVersion !== expectedVersion
    ) {
      return null;
    }
    const patch = parseSavedAudioMixState(raw);
    if (patch === null) {
      return null;
    }
    applyingFromStorage = true;
    try {
      audio.applyMixState(patch);
    } finally {
      applyingFromStorage = false;
    }
    return audio.getMixState();
  };

  const load = async (): Promise<AudioMixState | null> => {
    if (disposed) {
      return null;
    }
    const versionAtStart = userMutationVersion;
    try {
      const raw = isSaveStorageLike(storage)
        ? await storage.readRaw(key)
        : storage.getItem(key);
      return applyPatchIfValid(raw, versionAtStart);
    } catch {
      return null;
    }
  };

  // Subscribe to mix state changes (use native onMixChange when available, else wrap safely).
  const candidate = audio as AudioService & {
    onMixChange?: (listener: (state: AudioMixState) => void) => () => void;
  };
  let unsubscribe: () => void;

  if (typeof candidate.onMixChange === 'function') {
    unsubscribe = candidate.onMixChange(() => {
      triggerAutoSave();
    });
  } else {
    const origSetVolume = audio.setVolume.bind(audio);
    const origSetMuted = audio.setMuted.bind(audio);
    const origApplyMixState = audio.applyMixState.bind(audio);
    const mutableAudio = audio as {
      setVolume: AudioService['setVolume'];
      setMuted: AudioService['setMuted'];
      applyMixState: AudioService['applyMixState'];
    };

    try {
      mutableAudio.setVolume = (channel, volume) => {
        origSetVolume(channel, volume);
        triggerAutoSave();
      };
      mutableAudio.setMuted = (channel, muted) => {
        origSetMuted(channel, muted);
        triggerAutoSave();
      };
      mutableAudio.applyMixState = (state) => {
        origApplyMixState(state);
        triggerAutoSave();
      };
      unsubscribe = () => {
        mutableAudio.setVolume = origSetVolume;
        mutableAudio.setMuted = origSetMuted;
        mutableAudio.applyMixState = origApplyMixState;
      };
    } catch {
      unsubscribe = () => {};
    }
  }

  // Synchronously restore localStorage immediately; asynchronously restore SaveStorageService.
  let ready: Promise<AudioMixState | null>;
  if (isSaveStorageLike(storage)) {
    ready = load();
  } else {
    let initial: AudioMixState | null = null;
    try {
      initial = applyPatchIfValid(storage.getItem(key));
    } catch {
      initial = null;
    }
    ready = Promise.resolve(initial);
  }

  const dispose = (): void => {
    if (disposed) {
      return;
    }
    disposed = true;
    unsubscribe();
  };

  return {
    ready,
    load,
    save,
    dispose,
  };
}
