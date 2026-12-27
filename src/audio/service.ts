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
  AudioPlayOptions,
  AudioPlaybackHandle,
  AudioService,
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
  readonly createStereoFilter?: (pan: number) => Filter;
}

interface TrackedHandle extends AudioPlaybackHandle {
  readonly boundToChannel: boolean;
  syncBusGain(): void;
  release(stopUnderlying: boolean): void;
}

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
      const isMuted = options.muted[name];
      if (isMuted !== undefined) {
        getBusChannel(name).muted = isMuted;
      }
    }
  }

  const ownedAliases = new Set<string>();
  const activeHandles = new Set<TrackedHandle>();
  let disposed = false;

  const onKeyDownUnlock = (): void => {
    if (disposed || library.useLegacy || !library.supported) {
      return;
    }
    const ctx = library.context;
    if (!ctx || ctx.paused) {
      return;
    }
    const audioCtx = ctx.audioContext;
    if (audioCtx && audioCtx.state === 'suspended') {
      try {
        void audioCtx.resume().catch(() => {});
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

    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const finish = (err?: Error | null): void => {
        if (settled) {
          return;
        }
        settled = true;
        if (err) {
          ownedAliases.delete(alias);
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
        loaded: (err) => {
          finish(err ?? null);
        },
      };

      try {
        ownedAliases.add(alias);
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
    if (!disposed && library.exists(alias)) {
      library.remove(alias);
    }
  };

  const play = (
    alias: string,
    playOptions?: AudioPlayOptions,
  ): AudioPlaybackHandle | null => {
    if (disposed || !library.exists(alias)) {
      return null;
    }

    const soundObj = library.find(alias);
    if (!soundObj) {
      return null;
    }

    const busChannel: AudioBusChannel = playOptions?.channel ?? 'sfx';
    const targetChannel = getBusChannel(busChannel);
    const boundToChannel = soundObj.channel === targetChannel;

    // @pixi/sound stops previous instances silently when singleInstance is set.
    if (playOptions?.singleInstance === true || soundObj.singleInstance) {
      releaseHandles((h) => h.alias === alias, false);
    }

    let baseVolume = clamp01(playOptions?.volume ?? 1);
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
    if (playOptions?.speed !== undefined) {
      pixiPlayOptions.speed = playOptions.speed;
    }
    if (playOptions?.start !== undefined) {
      pixiPlayOptions.start = playOptions.start;
    }
    if (playOptions?.singleInstance !== undefined) {
      pixiPlayOptions.singleInstance = playOptions.singleInstance;
    }
    if (
      playOptions?.pan !== undefined &&
      playOptions.pan !== 0 &&
      !library.useLegacy &&
      deps.createStereoFilter !== undefined
    ) {
      pixiPlayOptions.filters = [
        deps.createStereoFilter(clamp(playOptions.pan, -1, 1)),
      ];
    }

    let rawResult: IMediaInstance | Promise<IMediaInstance> | null;
    try {
      rawResult = library.play(alias, pixiPlayOptions) ?? null;
    } catch {
      return null;
    }

    if (rawResult === null) {
      return null;
    }

    let active = true;
    let paused = false;
    let instanceRef: IMediaInstance | null = null;
    let instanceId: number | null = null;

    const getValidInstance = (): IMediaInstance | null => {
      if (!active || instanceRef === null) {
        return null;
      }
      // Guard against @pixi/sound instance pooling / recycling.
      if (instanceId !== null && instanceRef.id !== instanceId) {
        active = false;
        instanceRef = null;
        activeHandles.delete(handle);
        return null;
      }
      return instanceRef;
    };

    const detachRef = (stopUnderlying: boolean): void => {
      const inst = getValidInstance();
      active = false;
      instanceRef = null;
      instanceId = null;
      activeHandles.delete(handle);
      if (stopUnderlying && inst !== null) {
        try {
          inst.stop();
        } catch {
          // Ignore already stopped/recycled instance errors.
        }
      }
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

      instanceRef = inst;
      instanceId = inst.id;
      inst.volume = computeEffectiveVolume();
      if (paused) {
        inst.paused = true;
      }

      const onEnded = (): void => {
        if (instanceRef === inst) {
          active = false;
          instanceRef = null;
          instanceId = null;
          activeHandles.delete(handle);
        }
      };

      inst.once('end', onEnded);
      inst.once('stop', onEnded);
    };

    const handle: TrackedHandle = {
      alias,
      channel: busChannel,
      boundToChannel,
      get isPlaying() {
        return active && !paused && !disposed;
      },
      stop() {
        detachRef(true);
      },
      pause() {
        if (!active || disposed) {
          return;
        }
        paused = true;
        const inst = getValidInstance();
        if (inst !== null) {
          inst.paused = true;
        }
      },
      resume() {
        if (!active || disposed) {
          return;
        }
        paused = false;
        const inst = getValidInstance();
        if (inst !== null) {
          inst.paused = false;
        }
      },
      setVolume(volume: number) {
        baseVolume = clamp01(volume);
        const inst = getValidInstance();
        if (inst !== null) {
          inst.volume = computeEffectiveVolume();
        }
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

  const setVolume = (channel: AudioChannel, volume: number): void => {
    if (disposed) {
      return;
    }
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

  const getVolume = (channel: AudioChannel): number => {
    if (disposed) {
      return 0;
    }
    if (channel === 'master') {
      return library.volumeAll;
    }
    return getBusChannel(channel).volume;
  };

  const setMuted = (channel: AudioChannel, muted: boolean): void => {
    if (disposed) {
      return;
    }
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

  const isMuted = (channel: AudioChannel): boolean => {
    if (disposed) {
      return true;
    }
    if (channel === 'master') {
      return Boolean(library.context?.muted);
    }
    return getBusChannel(channel).muted;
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

    if (unlockOnKeyDown && hasDocument) {
      document.removeEventListener('keydown', onKeyDownUnlock);
    }

    releaseHandles(() => true, true);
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
    stop,
    stopChannel,
    setVolume,
    getVolume,
    setMuted,
    isMuted,
    pauseAll,
    resumeAll,
    dispose,
  };
}
