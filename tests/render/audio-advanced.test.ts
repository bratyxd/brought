import { describe, expect, it, vi } from 'vitest';
import type { Filter, IMediaInstance, Sound, SoundChannel } from '@pixi/sound';
import { createNoopAudioService } from '../../src/core/runtime';
import { createMusicController } from '../../src/audio/music';
import {
  createProceduralSfx,
  fillNoiseSamples,
} from '../../src/audio/procedural';
import {
  bindAudioMixPersistence,
  createAudioServiceFromLibrary,
  type PixiSoundLibraryLike,
} from '../../src/audio/service';
import {
  computeDistanceAttenuation,
  createPanner3DFilter,
  createSpatialAudio2D,
  createSpatialAudio3D,
} from '../../src/audio/spatial';
import type {
  AudioBusChannel,
  AudioChannel,
  AudioMixStatePatch,
  AudioPlayOptions,
  AudioPlaybackHandle,
  AudioService,
  ProceduralPresetName,
  SaveStorageService,
} from '../../src/shared/types';

// ---------------------------------------------------------------------------
// Test Doubles
// ---------------------------------------------------------------------------

interface RecordedHandle extends AudioPlaybackHandle {
  currentVolume: number;
  currentPan: number;
  currentSpeed: number;
  volumeHistory: number[];
  panHistory: number[];
  pausedState: boolean;
  stopped: boolean;
  triggerEnd(): void;
}

function createControllableAudioService() {
  const volumes = {
    master: 1,
    music: 0.75,
    sfx: 1,
    ui: 1,
    ambient: 1,
    voice: 1,
  };
  const muted = {
    master: false,
    music: false,
    sfx: false,
    ui: false,
    ambient: false,
    voice: false,
  };
  const paused: Record<AudioBusChannel, boolean> = {
    music: false,
    sfx: false,
    ui: false,
    ambient: false,
    voice: false,
  };
  const loaded = new Set<string>();
  const handles: RecordedHandle[] = [];
  const setVolumeCalls: Array<[string, number]> = [];

  const service: AudioService = {
    isHeadless: false,
    load: vi.fn(async (alias: string) => {
      loaded.add(alias);
    }),
    unload: vi.fn((alias: string) => {
      loaded.delete(alias);
    }),
    play: vi.fn((alias: string, opts?: AudioPlayOptions) => {
      if (!loaded.has(alias)) {
        return null;
      }
      let active = true;
      let isPaused = false;
      let currentVolume = opts?.volume ?? 1;
      let currentPan = opts?.pan ?? 0;
      let currentSpeed = opts?.speed ?? 1;
      const endListeners = new Set<() => void>();
      if (opts?.onEnd) {
        endListeners.add(opts.onEnd);
      }
      let ended = false;
      const notifyEnd = () => {
        if (ended) return;
        ended = true;
        active = false;
        for (const fn of Array.from(endListeners)) {
          fn();
        }
        endListeners.clear();
      };

      const handle: RecordedHandle = {
        alias,
        channel: opts?.channel ?? 'sfx',
        volumeHistory: [currentVolume],
        panHistory: [currentPan],
        get currentVolume() {
          return currentVolume;
        },
        get currentPan() {
          return currentPan;
        },
        get currentSpeed() {
          return currentSpeed;
        },
        get pausedState() {
          return isPaused;
        },
        stopped: false,
        get isPlaying() {
          return active && !isPaused;
        },
        progress: 0,
        stop() {
          handle.stopped = true;
          notifyEnd();
        },
        pause() {
          isPaused = true;
        },
        resume() {
          isPaused = false;
        },
        setVolume(v: number) {
          currentVolume = v;
          handle.volumeHistory.push(v);
        },
        setSpeed(s: number) {
          currentSpeed = s;
        },
        setPan(p: number) {
          currentPan = p;
          handle.panHistory.push(p);
        },
        fadeTo(v: number) {
          currentVolume = v;
          handle.volumeHistory.push(v);
        },
        onEnd(listener: () => void) {
          if (ended) return () => {};
          endListeners.add(listener);
          return () => {
            endListeners.delete(listener);
          };
        },
        triggerEnd: notifyEnd,
      };
      handles.push(handle);
      return handle;
    }),
    playSprite: vi.fn(() => null),
    stop: vi.fn(),
    stopChannel: vi.fn(),
    pauseChannel: vi.fn((ch: AudioBusChannel) => {
      paused[ch] = true;
    }),
    resumeChannel: vi.fn((ch: AudioBusChannel) => {
      paused[ch] = false;
    }),
    isChannelPaused: vi.fn((ch: AudioBusChannel) => paused[ch]),
    setVolume: vi.fn((ch: AudioChannel, vol: number) => {
      setVolumeCalls.push([ch, vol]);
      volumes[ch] = vol;
    }),
    getVolume: vi.fn((ch: AudioChannel) => volumes[ch]),
    setMuted: vi.fn((ch: AudioChannel, m: boolean) => {
      muted[ch] = m;
    }),
    isMuted: vi.fn((ch: AudioChannel) => muted[ch]),
    getMixState: vi.fn(() => ({
      volumes: { ...volumes },
      muted: { ...muted },
    })),
    applyMixState: vi.fn((patch: AudioMixStatePatch) => {
      if (patch.volumes) {
        Object.assign(volumes, patch.volumes);
      }
      if (patch.muted) {
        Object.assign(muted, patch.muted);
      }
    }),
    setChannelFilters: vi.fn(),
    clearChannelFilters: vi.fn(),
    isUnlocked: vi.fn(() => true),
    unlock: vi.fn(async () => true),
    onUnlockChange: vi.fn(() => () => {}),
    pauseAll: vi.fn(),
    resumeAll: vi.fn(),
    dispose: vi.fn(),
  };

  return { service, loaded, handles, volumes, muted, setVolumeCalls };
}

function createRichWebAudioMock(options: {
  includePanner?: boolean;
  legacyListener?: boolean;
  legacyPanner?: boolean;
} = {}) {
  const includePanner = options.includePanner ?? true;
  const legacyListener = options.legacyListener ?? false;
  const legacyPanner = options.legacyPanner ?? false;

  const makeParam = (initial = 0) => {
    const param = {
      value: initial,
      history: [] as Array<{ op: string; value: number; time: number }>,
      setValueAtTime: vi.fn((v: number, t: number) => {
        param.value = v;
        param.history.push({ op: 'set', value: v, time: t });
      }),
      linearRampToValueAtTime: vi.fn((v: number, t: number) => {
        param.value = v;
        param.history.push({ op: 'linear', value: v, time: t });
      }),
      exponentialRampToValueAtTime: vi.fn((v: number, t: number) => {
        param.value = v;
        param.history.push({ op: 'exp', value: v, time: t });
      }),
    };
    return param;
  };

  const listener = legacyListener
    ? {
        setPosition: vi.fn(),
        setOrientation: vi.fn(),
      }
    : {
        positionX: makeParam(0),
        positionY: makeParam(0),
        positionZ: makeParam(0),
        forwardX: makeParam(0),
        forwardY: makeParam(0),
        forwardZ: makeParam(-1),
        upX: makeParam(0),
        upY: makeParam(1),
        upZ: makeParam(0),
      };

  const oscillators: Array<{
    type: OscillatorType;
    frequency: ReturnType<typeof makeParam>;
    startedAt: number;
    stoppedAt: number;
    connectedTo: unknown[];
    disconnected: boolean;
    onended: (() => void) | null;
  }> = [];

  const bufferSources: Array<{
    buffer: AudioBuffer | null;
    loop: boolean;
    startedAt: number;
    stoppedAt: number;
    connectedTo: unknown[];
    disconnected: boolean;
    onended: (() => void) | null;
  }> = [];

  const gains: Array<{
    gain: ReturnType<typeof makeParam>;
    connectedTo: unknown[];
    disconnected: boolean;
  }> = [];

  const biquads: Array<{
    type: BiquadFilterType;
    frequency: ReturnType<typeof makeParam>;
    Q: ReturnType<typeof makeParam>;
    connectedTo: unknown[];
    disconnected: boolean;
  }> = [];

  const panners: Array<{
    panningModel: PanningModelType;
    distanceModel: DistanceModelType;
    refDistance: number;
    maxDistance: number;
    rolloffFactor: number;
    coneInnerAngle: number;
    coneOuterAngle: number;
    coneOuterGain: number;
    positionX?: ReturnType<typeof makeParam>;
    positionY?: ReturnType<typeof makeParam>;
    positionZ?: ReturnType<typeof makeParam>;
    orientationX?: ReturnType<typeof makeParam>;
    orientationY?: ReturnType<typeof makeParam>;
    orientationZ?: ReturnType<typeof makeParam>;
    setPosition?: ReturnType<typeof vi.fn>;
    setOrientation?: ReturnType<typeof vi.fn>;
    connect: ReturnType<typeof vi.fn>;
    disconnect: ReturnType<typeof vi.fn>;
  }> = [];

  const stereoPanners: Array<{
    pan: ReturnType<typeof makeParam>;
    connectedTo: unknown[];
    disconnected: boolean;
  }> = [];

  const createdBuffers: Array<{
    channels: number;
    length: number;
    sampleRate: number;
    data: Float32Array;
  }> = [];

  const ctx: Record<string, unknown> = {
    state: 'running' as AudioContextState,
    currentTime: 5,
    sampleRate: 44100,
    destination: { kind: 'ctx-destination' },
    listener,
    resume: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    createBuffer: vi.fn((channels: number, length: number, sampleRate: number) => {
      const data = new Float32Array(length);
      createdBuffers.push({ channels, length, sampleRate, data });
      return {
        numberOfChannels: channels,
        length,
        sampleRate,
        duration: length / sampleRate,
        getChannelData: () => data,
      } as unknown as AudioBuffer;
    }),
    createOscillator: vi.fn(() => {
      const osc = {
        type: 'sine' as OscillatorType,
        frequency: makeParam(440),
        startedAt: -1,
        stoppedAt: -1,
        connectedTo: [] as unknown[],
        disconnected: false,
        onended: null as (() => void) | null,
        connect: vi.fn((dest: unknown) => {
          osc.connectedTo.push(dest);
        }),
        disconnect: vi.fn(() => {
          osc.disconnected = true;
        }),
        start: vi.fn((when: number) => {
          osc.startedAt = when;
        }),
        stop: vi.fn((when: number) => {
          osc.stoppedAt = when;
        }),
      };
      oscillators.push(osc);
      return osc;
    }),
    createBufferSource: vi.fn(() => {
      const src = {
        buffer: null as AudioBuffer | null,
        loop: false,
        startedAt: -1,
        stoppedAt: -1,
        connectedTo: [] as unknown[],
        disconnected: false,
        onended: null as (() => void) | null,
        connect: vi.fn((dest: unknown) => {
          src.connectedTo.push(dest);
        }),
        disconnect: vi.fn(() => {
          src.disconnected = true;
        }),
        start: vi.fn((when: number) => {
          src.startedAt = when;
        }),
        stop: vi.fn((when: number) => {
          src.stoppedAt = when;
        }),
      };
      bufferSources.push(src);
      return src;
    }),
    createGain: vi.fn(() => {
      const g = {
        gain: makeParam(1),
        connectedTo: [] as unknown[],
        disconnected: false,
        connect: vi.fn((dest: unknown) => {
          g.connectedTo.push(dest);
        }),
        disconnect: vi.fn(() => {
          g.disconnected = true;
        }),
      };
      gains.push(g);
      return g;
    }),
    createBiquadFilter: vi.fn(() => {
      const f = {
        type: 'lowpass' as BiquadFilterType,
        frequency: makeParam(350),
        Q: makeParam(1),
        connectedTo: [] as unknown[],
        disconnected: false,
        connect: vi.fn((dest: unknown) => {
          f.connectedTo.push(dest);
        }),
        disconnect: vi.fn(() => {
          f.disconnected = true;
        }),
      };
      biquads.push(f);
      return f;
    }),
    createStereoPanner: vi.fn(() => {
      const sp = {
        pan: makeParam(0),
        connectedTo: [] as unknown[],
        disconnected: false,
        connect: vi.fn((dest: unknown) => {
          sp.connectedTo.push(dest);
        }),
        disconnect: vi.fn(() => {
          sp.disconnected = true;
        }),
      };
      stereoPanners.push(sp);
      return sp;
    }),
  };

  if (includePanner) {
    ctx.createPanner = vi.fn(() => {
      const p = legacyPanner
        ? {
            panningModel: 'HRTF' as PanningModelType,
            distanceModel: 'inverse' as DistanceModelType,
            refDistance: 1,
            maxDistance: 100,
            rolloffFactor: 1,
            coneInnerAngle: 360,
            coneOuterAngle: 360,
            coneOuterGain: 0,
            setPosition: vi.fn(),
            setOrientation: vi.fn(),
            connect: vi.fn(),
            disconnect: vi.fn(),
          }
        : {
            panningModel: 'HRTF' as PanningModelType,
            distanceModel: 'inverse' as DistanceModelType,
            refDistance: 1,
            maxDistance: 100,
            rolloffFactor: 1,
            coneInnerAngle: 360,
            coneOuterAngle: 360,
            coneOuterGain: 0,
            positionX: makeParam(0),
            positionY: makeParam(0),
            positionZ: makeParam(0),
            orientationX: makeParam(1),
            orientationY: makeParam(0),
            orientationZ: makeParam(0),
            connect: vi.fn(),
            disconnect: vi.fn(),
          };
      panners.push(p);
      return p;
    });
  }

  return {
    ctx: ctx as unknown as AudioContext,
    listener,
    oscillators,
    bufferSources,
    gains,
    biquads,
    panners,
    stereoPanners,
    createdBuffers,
  };
}

function createLibraryBackedService(audioCtx: AudioContext | null) {
  let nextId = 1;
  const channels = new Map<string, SoundChannel>();
  const sounds = new Map<string, Sound>();
  const lastPlayFilters: Filter[][] = [];
  const listenersById = new Map<number, Record<string, Array<() => void>>>();

  const getOrCreateChannel = (name: string): SoundChannel => {
    let ch = channels.get(name);
    if (!ch) {
      ch = {
        volume: 1,
        muted: false,
        paused: false,
        isPlaying: false,
        sounds: new Set<Sound>(),
        filters: [],
        destination: { kind: 'bus-dest', channel: name } as unknown as AudioNode,
        stop: () => ch!,
      } as unknown as SoundChannel;
      channels.set(name, ch);
    }
    return ch;
  };

  const contextState = {
    muted: false,
    paused: false,
    volume: 1,
    speed: 1,
    audioContext: audioCtx,
  };

  const emitEnd = (id: number) => {
    const list = listenersById.get(id)?.end;
    if (!list) return;
    delete listenersById.get(id)!.end;
    for (const fn of list) fn();
  };

  const instances: Array<IMediaInstance & { filters: Filter[] }> = [];

  const library: PixiSoundLibraryLike = {
    init: vi.fn(() => library as never),
    channel: vi.fn((name: string) => getOrCreateChannel(name)),
    get context() {
      return contextState as never;
    },
    supported: true,
    useLegacy: false,
    disableAutoPause: false,
    get volumeAll() {
      return contextState.volume;
    },
    set volumeAll(v: number) {
      contextState.volume = v;
    },
    add: vi.fn((alias: string, opts: unknown) => {
      const o = opts as { channel?: string; loop?: boolean; loaded?: (err: null) => void };
      const s = {
        isLoaded: true,
        loop: o.loop ?? false,
        singleInstance: false,
        channel: o.channel ? getOrCreateChannel(o.channel) : undefined,
        sprites: {},
      } as unknown as Sound;
      sounds.set(alias, s);
      o.loaded?.(null);
      return s;
    }) as unknown as PixiSoundLibraryLike['add'],
    remove: vi.fn((alias: string) => {
      sounds.delete(alias);
      return library as never;
    }),
    removeAll: vi.fn(() => {
      sounds.clear();
      return library as never;
    }),
    stopAll: vi.fn(() => library as never),
    pauseAll: vi.fn(() => library as never),
    resumeAll: vi.fn(() => library as never),
    muteAll: vi.fn(() => {
      contextState.muted = true;
      return library as never;
    }),
    unmuteAll: vi.fn(() => {
      contextState.muted = false;
      return library as never;
    }),
    exists: vi.fn((alias: string) => sounds.has(alias)),
    find: vi.fn((alias: string) => sounds.get(alias)!),
    play: vi.fn((_alias: string, playOpts?: unknown) => {
      const opts = playOpts as { volume?: number; filters?: Filter[] } | undefined;
      const id = nextId++;
      const map: Record<string, Array<() => void>> = {};
      listenersById.set(id, map);
      const passedFilters = opts?.filters ? [...opts.filters] : [];
      lastPlayFilters.push(passedFilters);
      const inst = {
        id,
        progress: 0,
        paused: false,
        volume: opts?.volume ?? 1,
        speed: 1,
        loop: false,
        muted: false,
        filters: passedFilters,
        stop: vi.fn(() => {
          const stopList = map.stop;
          if (stopList) {
            delete map.stop;
            for (const fn of stopList) fn();
          }
        }),
        once: vi.fn((event: string, fn: () => void) => {
          (map[event] ??= []).push(fn);
          return inst;
        }),
      } as unknown as IMediaInstance & { filters: Filter[] };
      instances.push(inst);
      return inst;
    }),
    stop: vi.fn((alias: string) => sounds.get(alias)!),
    close: vi.fn(() => library as never),
  };

  const service = createAudioServiceFromLibrary(
    library,
    {},
    {
      createStereoFilter: (pan) => ({
        pan,
        destination: {} as AudioNode,
        source: {} as AudioNode,
        connect: vi.fn(),
        disconnect: vi.fn(),
        destroy: vi.fn(),
      }),
    },
  );

  return { service, library, instances, lastPlayFilters, emitEnd };
}

// ---------------------------------------------------------------------------
// 1. Mix State & Persistence Tests
// ---------------------------------------------------------------------------

describe('getMixState / applyMixState / bindAudioMixPersistence', () => {
  it('persists and restores mix state with synchronous localStorage-like Storage', async () => {
    const store = new Map<string, string>();
    const fakeLocalStorage: Pick<Storage, 'getItem' | 'setItem'> = {
      getItem: (key) => store.get(key) ?? null,
      setItem: (key, value) => {
        store.set(key, value);
      },
    };

    const { service } = createLibraryBackedService(null);
    const binding1 = bindAudioMixPersistence(service, fakeLocalStorage, 'game:mix');
    expect(await binding1.ready).toBeNull();

    service.setVolume('music', 0.35);
    service.setMuted('voice', true);
    service.applyMixState({
      volumes: { master: 0.85, ui: 0.6 },
      muted: { ambient: true },
    });

    expect(store.has('game:mix')).toBe(true);
    binding1.dispose();

    // Post-dispose mutations do not overwrite persisted storage.
    service.setVolume('music', 0.99);
    const saved = JSON.parse(store.get('game:mix')!);
    expect(saved.volumes.music).toBeCloseTo(0.35, 5);
    expect(saved.muted.voice).toBe(true);

    // Binding a fresh service restores immediately (synchronously for Storage!).
    const { service: service2 } = createLibraryBackedService(null);
    const binding2 = bindAudioMixPersistence(service2, fakeLocalStorage, 'game:mix');
    expect(service2.getVolume('master')).toBeCloseTo(0.85, 5);
    expect(service2.getVolume('music')).toBeCloseTo(0.35, 5);
    expect(service2.getVolume('ui')).toBeCloseTo(0.6, 5);
    expect(service2.isMuted('voice')).toBe(true);
    expect(service2.isMuted('ambient')).toBe(true);
    await binding2.ready;

    binding2.dispose();
    service.dispose();
    service2.dispose();
  });

  it('persists and restores mix state with async SaveStorageService and ignores corrupt JSON', async () => {
    const rawStore = new Map<string, string>();
    const saveStorage: Pick<SaveStorageService, 'readRaw' | 'writeRaw'> = {
      readRaw: vi.fn(async (key: string) => rawStore.get(key) ?? null),
      writeRaw: vi.fn(async (key: string, data: string) => {
        rawStore.set(key, data);
      }),
    };

    // Works even with plain headless createNoopAudioService() (no onMixChange method)!
    const noopAudio = createNoopAudioService();
    const binding = bindAudioMixPersistence(noopAudio, saveStorage, 'settings/audio');
    await binding.ready;

    noopAudio.setVolume('sfx', 0.4);
    noopAudio.setMuted('music', true);
    await binding.save();

    expect(saveStorage.writeRaw).toHaveBeenCalled();

    // Restore into a second service
    const noopAudio2 = createNoopAudioService();
    const binding2 = bindAudioMixPersistence(noopAudio2, saveStorage, 'settings/audio');
    const restored = await binding2.ready;
    expect(restored?.volumes.sfx).toBeCloseTo(0.4, 5);
    expect(restored?.muted.music).toBe(true);
    expect(noopAudio2.getVolume('sfx')).toBeCloseTo(0.4, 5);
    expect(noopAudio2.isMuted('music')).toBe(true);

    // Corrupted JSON does not throw or corrupt state.
    rawStore.set('settings/audio', '{not-valid-json');
    expect(await binding2.load()).toBeNull();
    expect(noopAudio2.getVolume('sfx')).toBeCloseTo(0.4, 5);

    binding.dispose();
    binding2.dispose();
  });
});

// ---------------------------------------------------------------------------
// 2. Music Controller Tests
// ---------------------------------------------------------------------------

describe('createMusicController', () => {
  it('performs equal-power crossfades via explicit update(dt) without ever clobbering user music bus volume', async () => {
    const mock = createControllableAudioService();
    await mock.service.load('town', 'town.ogg');
    await mock.service.load('battle', 'battle.ogg');

    // User's music volume setting starts at 0.75.
    expect(mock.service.getVolume('music')).toBe(0.75);

    const music = createMusicController(mock.service, {
      defaultCrossfadeSeconds: 2,
    });

    expect(music.play('town')).toBe(true);
    expect(music.currentTrack).toBe('town');
    expect(music.currentPhase).toBe('loop');
    expect(music.isPlaying).toBe(true);
    const townHandle = mock.handles[0]!;
    expect(townHandle.currentVolume).toBeCloseTo(1, 5);

    // Start 2-second equal-power crossfade to 'battle'.
    expect(music.crossfadeTo('battle', 2)).toBe(true);
    expect(music.currentTrack).toBe('battle');
    expect(music.isCrossfading).toBe(true);
    const battleHandle = mock.handles[1]!;
    expect(battleHandle.currentVolume).toBeCloseTo(0, 5);

    // Advance to midpoint (t = 0.5 -> 1.0s): both gains are sqrt(2)/2 (~0.7071), sum of squares == 1.
    music.update(1.0);
    const expectedMid = Math.SQRT1_2;
    expect(townHandle.currentVolume).toBeCloseTo(expectedMid, 4);
    expect(battleHandle.currentVolume).toBeCloseTo(expectedMid, 4);
    expect(
      townHandle.currentVolume ** 2 + battleHandle.currentVolume ** 2,
    ).toBeCloseTo(1, 4);

    // Complete crossfade (t = 1.0 -> 2.0s): outgoing stopped, incoming at full 1.0.
    music.update(1.0);
    expect(townHandle.stopped).toBe(true);
    expect(battleHandle.currentVolume).toBeCloseTo(1, 5);
    expect(music.isCrossfading).toBe(false);

    // User's 'music' bus volume was NEVER mutated!
    expect(mock.service.getVolume('music')).toBe(0.75);
    expect(mock.setVolumeCalls).toEqual([]);

    music.dispose();
  });

  it('hands off seamlessly from intro to loop and cancels handoff if stopped or replaced during intro', async () => {
    const mock = createControllableAudioService();
    await mock.service.load('boss-intro', 'boss-intro.ogg');
    await mock.service.load('boss-loop', 'boss-loop.ogg');
    await mock.service.load('victory', 'victory.ogg');

    const music = createMusicController(mock.service);

    expect(
      music.play({ alias: 'boss-loop', intro: 'boss-intro', volume: 0.8 }),
    ).toBe(true);
    expect(music.currentTrack).toBe('boss-loop');
    expect(music.currentPhase).toBe('intro');
    const introHandle = mock.handles[0]!;
    expect(introHandle.alias).toBe('boss-intro');

    // Intro ends naturally -> immediately spawns 'boss-loop' at matching volume!
    introHandle.triggerEnd();
    expect(music.currentPhase).toBe('loop');
    expect(mock.handles).toHaveLength(2);
    const loopHandle = mock.handles[1]!;
    expect(loopHandle.alias).toBe('boss-loop');
    expect(loopHandle.currentVolume).toBeCloseTo(0.8, 5);

    // Start a new intro->loop track and stop BEFORE intro finishes -> loop must NOT start.
    expect(
      music.play('boss-loop', {
        intro: 'boss-intro',
        restartIfSame: true,
      }),
    ).toBe(true);
    expect(music.currentPhase).toBe('intro');
    const introHandle2 = mock.handles[2]!;
    music.stop();
    introHandle2.triggerEnd();
    expect(mock.handles).toHaveLength(3); // no phantom loop created!
    expect(music.currentTrack).toBeNull();
    expect(music.currentPhase).toBe('idle');

    music.dispose();
  });

  it('supports smooth bus ducking/unducking and pause/resume without altering user bus volume', async () => {
    const mock = createControllableAudioService();
    await mock.service.load('bgm', 'bgm.ogg');

    const music = createMusicController(mock.service);
    music.play('bgm', { volume: 1 });
    const bgmHandle = mock.handles[0]!;

    // Duck to 0.2 over 0.2s.
    music.duck(0.2, 0.2);
    expect(music.isDucked).toBe(true);
    music.update(0.1);
    expect(music.duckGain).toBeCloseTo(0.6, 5);
    expect(bgmHandle.currentVolume).toBeCloseTo(0.6, 5);

    music.update(0.1);
    expect(music.duckGain).toBeCloseTo(0.2, 5);
    expect(bgmHandle.currentVolume).toBeCloseTo(0.2, 5);

    // Pause freezes duck ramp & pauses handle.
    music.pause();
    expect(music.isPaused).toBe(true);
    expect(music.isPlaying).toBe(false);
    expect(bgmHandle.pausedState).toBe(true);

    music.unduck(0.4);
    music.update(0.2); // ignored while paused
    expect(music.duckGain).toBeCloseTo(0.2, 5);

    // Resume resumes handle and completes unduck smoothly.
    music.resume();
    expect(music.isPaused).toBe(false);
    expect(bgmHandle.pausedState).toBe(false);
    music.update(0.2);
    expect(music.duckGain).toBeCloseTo(0.6, 5);
    music.update(0.2);
    expect(music.duckGain).toBeCloseTo(1, 5);
    expect(music.isDucked).toBe(false);
    expect(bgmHandle.currentVolume).toBeCloseTo(1, 5);

    // User's 'music' bus volume remained untouched!
    expect(mock.setVolumeCalls).toEqual([]);

    music.dispose();
  });

  it('preserves active BGM when play/crossfadeTo receives a missing alias and supports concurrent keyed ducking', async () => {
    const mock = createControllableAudioService();
    await mock.service.load('town', 'town.ogg');

    const music = createMusicController(mock.service);
    expect(music.play('town')).toBe(true);
    const townHandle = mock.handles[0]!;
    expect(music.currentTrack).toBe('town');
    expect(music.isPlaying).toBe(true);

    // Missing alias must NOT stop or fade out the currently active BGM.
    expect(music.play('does-not-exist')).toBe(false);
    expect(music.currentTrack).toBe('town');
    expect(music.isPlaying).toBe(true);
    expect(townHandle.stopped).toBe(false);

    expect(music.crossfadeTo('also-missing', 1)).toBe(false);
    expect(music.currentTrack).toBe('town');
    expect(music.isCrossfading).toBe(false);
    expect(townHandle.stopped).toBe(false);

    // Concurrent keyed ducking: lowest active factor wins and releasing one token restores to the other.
    music.duck(0.4, 0, 'dialogue');
    expect(music.duckGain).toBeCloseTo(0.4, 5);
    expect(music.isDucked).toBe(true);

    music.duck(0.2, 0, 'pause');
    expect(music.duckGain).toBeCloseTo(0.2, 5);

    // Releasing 'pause' restores smoothly to 'dialogue' (0.4), NOT 1.0!
    music.unduck(0, 'pause');
    expect(music.duckGain).toBeCloseTo(0.4, 5);
    expect(music.isDucked).toBe(true);

    // Releasing 'dialogue' restores to 1.0.
    music.unduck(0, 'dialogue');
    expect(music.duckGain).toBeCloseTo(1, 5);
    expect(music.isDucked).toBe(false);

    music.dispose();
  });
});

// ---------------------------------------------------------------------------
// 3. Spatial 2D & 3D Audio Tests
// ---------------------------------------------------------------------------

describe('createSpatialAudio2D', () => {
  it('computes linear, inverse, and exponential distance attenuation accurately', () => {
    // Within refDistance -> always 1.
    expect(
      computeDistanceAttenuation(50, {
        distanceModel: 'linear',
        refDistance: 100,
        maxDistance: 500,
        rolloffFactor: 1,
      }),
    ).toBe(1);

    // Linear midpoint (300 between 100 and 500) -> 0.5; at maxDistance -> 0.
    expect(
      computeDistanceAttenuation(300, {
        distanceModel: 'linear',
        refDistance: 100,
        maxDistance: 500,
        rolloffFactor: 1,
      }),
    ).toBeCloseTo(0.5, 5);
    expect(
      computeDistanceAttenuation(500, {
        distanceModel: 'linear',
        refDistance: 100,
        maxDistance: 500,
        rolloffFactor: 1,
      }),
    ).toBeCloseTo(0, 5);

    // Inverse: ref / (ref + rolloff * (d - ref)) = 100 / (100 + 1 * 100) = 0.5.
    expect(
      computeDistanceAttenuation(200, {
        distanceModel: 'inverse',
        refDistance: 100,
        maxDistance: 1000,
        rolloffFactor: 1,
      }),
    ).toBeCloseTo(0.5, 5);

    // Exponential: (d / ref)^(-rolloff) = (200 / 100)^(-2) = 0.25.
    expect(
      computeDistanceAttenuation(200, {
        distanceModel: 'exponential',
        refDistance: 100,
        maxDistance: 1000,
        rolloffFactor: 2,
      }),
    ).toBeCloseTo(0.25, 5);
  });

  it('tracks positioned 2D sources and updates rolloff + dynamic stereo pan on update()', async () => {
    const mock = createControllableAudioService();
    await mock.service.load('engine', 'engine.ogg');

    const spatial = createSpatialAudio2D(mock.service, {
      distanceModel: 'linear',
      refDistance: 100,
      maxDistance: 500,
      panRange: 400,
      rolloffFactor: 1,
    });

    spatial.setListener(0, 0);
    const src = spatial.play('engine', { x: 300, y: 0, loop: true })!;
    expect(spatial.activeCount).toBe(1);
    expect(src.attenuation).toBeCloseTo(0.5, 5);
    expect(src.pan).toBeCloseTo(0.75, 5);

    const handle = mock.handles[0]!;
    expect(handle.currentVolume).toBeCloseTo(0.5, 5);
    expect(handle.currentPan).toBeCloseTo(0.75, 5);

    // Move source to the far left of listener and update().
    src.setPosition(-400, 0);
    spatial.update();
    expect(src.pan).toBeCloseTo(-1, 5);
    expect(src.attenuation).toBeCloseTo(0.25, 5);
    expect(handle.currentPan).toBeCloseTo(-1, 5);
    expect(handle.currentVolume).toBeCloseTo(0.25, 5);

    // Move listener right on top of source -> full volume, centered pan.
    spatial.setListener(-400, 0);
    spatial.update();
    expect(src.pan).toBeCloseTo(0, 5);
    expect(src.attenuation).toBeCloseTo(1, 5);

    // Ending sound auto-removes source from active tracking.
    handle.triggerEnd();
    expect(spatial.activeCount).toBe(0);

    spatial.dispose();
  });
});

describe('createSpatialAudio3D', () => {
  it('uses Web Audio PannerNode filter and syncs AudioContext.listener from 3D camera pose', async () => {
    const webAudio = createRichWebAudioMock({ includePanner: true });
    const { service, lastPlayFilters, emitEnd } = createLibraryBackedService(
      webAudio.ctx,
    );
    await service.load('beacon', 'beacon.ogg', { channel: 'sfx', loop: true });

    const spatial3d = createSpatialAudio3D(service, {
      panningModel: 'HRTF',
      distanceModel: 'inverse',
      refDistance: 2,
      maxDistance: 80,
      rolloffFactor: 1.5,
    });

    expect(spatial3d.mode).toBe('panner');

    // Sync listener from camera looking down -Z at (1, 2, 3).
    spatial3d.syncListenerFromCamera3D(
      { x: 1, y: 2, z: 3 },
      { x: 0, y: 0, z: -2 },
      { x: 0, y: 3, z: 0 },
    );

    const listener = webAudio.listener as {
      positionX: { value: number };
      positionY: { value: number };
      positionZ: { value: number };
      forwardX: { value: number };
      forwardY: { value: number };
      forwardZ: { value: number };
      upX: { value: number };
      upY: { value: number };
      upZ: { value: number };
    };
    expect(listener.positionX.value).toBe(1);
    expect(listener.positionY.value).toBe(2);
    expect(listener.positionZ.value).toBe(3);
    expect(listener.forwardZ.value).toBeCloseTo(-1, 5);
    expect(listener.upY.value).toBeCloseTo(1, 5);

    // Play a 3D source -> creates PannerNode filter passed into @pixi/sound play filters.
    const src = spatial3d.play('beacon', {
      position: { x: 10, y: 2, z: -5 },
      loop: true,
    })!;
    expect(src.usingPanner).toBe(true);
    expect(src.pannerFilter).not.toBeNull();
    expect(webAudio.panners).toHaveLength(1);
    expect(lastPlayFilters[0]).toHaveLength(1);
    expect(lastPlayFilters[0]![0]).toBe(src.pannerFilter);

    const panner = webAudio.panners[0]!;
    expect(panner.panningModel).toBe('HRTF');
    expect(panner.distanceModel).toBe('inverse');
    expect(panner.refDistance).toBe(2);
    expect(panner.maxDistance).toBe(80);
    expect(panner.rolloffFactor).toBe(1.5);
    expect(panner.positionX?.value).toBe(10);
    expect(panner.positionY?.value).toBe(2);
    expect(panner.positionZ?.value).toBe(-5);

    // Updating position updates the PannerNode position immediately.
    src.setPosition(4, 5, 6);
    expect(panner.positionX?.value).toBe(4);
    expect(panner.positionY?.value).toBe(5);
    expect(panner.positionZ?.value).toBe(6);

    // Ending instance cleans up and disconnects the PannerNode filter.
    emitEnd(1);
    expect(spatial3d.activeCount).toBe(0);
    expect(panner.disconnect).toHaveBeenCalled();

    spatial3d.dispose();
    service.dispose();
  });

  it('preserves PannerNode filter when playing while bus channel is paused and enforces cullBeyondMaxDistance in setBaseVolume', async () => {
    const webAudio = createRichWebAudioMock({ includePanner: true });
    const { service, instances } = createLibraryBackedService(webAudio.ctx);
    await service.load('alarm', 'alarm.ogg', { channel: 'sfx', loop: false });
    await service.load('hum', 'hum.ogg', { channel: 'sfx', loop: true });

    const spatial3d = createSpatialAudio3D(service, {
      refDistance: 2,
      maxDistance: 20,
      cullBeyondMaxDistance: true,
    });

    // Pause 'sfx' channel before starting a one-shot 3D sound -> must NOT destroy PannerNode!
    service.pauseChannel('sfx');
    const pausedSrc = spatial3d.play('alarm', {
      position: { x: 5, y: 0, z: 0 },
      loop: false,
    })!;
    expect(pausedSrc).not.toBeNull();
    expect(spatial3d.activeCount).toBe(1);
    expect(webAudio.panners[0]!.disconnect).not.toHaveBeenCalled();

    service.resumeChannel('sfx');
    expect(pausedSrc.isPlaying).toBe(true);

    // Beyond maxDistance in panner mode: setBaseVolume must keep handle culled at 0 until back in range.
    const farSrc = spatial3d.play('hum', {
      position: { x: 50, y: 0, z: 0 },
      loop: true,
      volume: 0.6,
    })!;
    const farInst = instances[instances.length - 1]!;
    expect(farInst.volume).toBe(0);

    farSrc.setBaseVolume(0.9);
    expect(farInst.volume).toBe(0);

    farSrc.setPosition(5, 0, 0);
    spatial3d.update();
    expect(farInst.volume).toBeCloseTo(0.9, 5);

    spatial3d.dispose();
    service.dispose();
  });

  it('supports legacy AudioListener.setPosition/setOrientation and legacy PannerNode.setPosition', () => {
    const legacyWebAudio = createRichWebAudioMock({
      includePanner: true,
      legacyListener: true,
      legacyPanner: true,
    });

    const filter = createPanner3DFilter(legacyWebAudio.ctx, {
      panningModel: 'equalpower',
      position: { x: 3, y: 4, z: 5 },
      orientation: { x: 0, y: 0, z: -1 },
    });
    const panner = legacyWebAudio.panners[0]!;
    expect(panner.panningModel).toBe('equalpower');
    expect(panner.setPosition).toHaveBeenCalledWith(3, 4, 5);
    expect(panner.setOrientation).toHaveBeenCalledWith(0, 0, -1);
    filter.destroy();

    const { service } = createLibraryBackedService(legacyWebAudio.ctx);
    const spatial = createSpatialAudio3D(service);
    spatial.syncListenerFromCamera3D(
      { x: 2, y: 3, z: 4 },
      { x: 0, y: 0, z: -1 },
      { x: 0, y: 1, z: 0 },
    );
    const legacyListener = legacyWebAudio.listener as {
      setPosition: ReturnType<typeof vi.fn>;
      setOrientation: ReturnType<typeof vi.fn>;
    };
    expect(legacyListener.setPosition).toHaveBeenCalledWith(2, 3, 4);
    expect(legacyListener.setOrientation).toHaveBeenCalledWith(
      0,
      0,
      -1,
      0,
      1,
      0,
    );

    spatial.dispose();
    service.dispose();
  });

  it('automatically falls back to stereo pan + distance attenuation when PannerNode is unavailable', async () => {
    const mock = createControllableAudioService();
    await mock.service.load('drone', 'drone.ogg');

    // No Web Audio PannerNode available -> automatic fallback mode.
    const spatial3d = createSpatialAudio3D(mock.service, {
      distanceModel: 'linear',
      refDistance: 2,
      maxDistance: 22,
      rolloffFactor: 1,
    });
    expect(spatial3d.mode).toBe('fallback');

    // Camera at origin looking down -Z (so +X is right).
    spatial3d.syncListenerFromCamera3D(
      { x: 0, y: 0, z: 0 },
      { x: 0, y: 0, z: -1 },
      { x: 0, y: 1, z: 0 },
    );

    // Source 12 units to the right: linear attenuation = 1 - (12-2)/(22-2) = 0.5, pan = +1.
    const src = spatial3d.play('drone', {
      position: { x: 12, y: 0, z: 0 },
      loop: true,
    })!;
    expect(src.usingPanner).toBe(false);
    expect(src.pannerFilter).toBeNull();
    expect(src.attenuation).toBeCloseTo(0.5, 5);
    expect(src.pan).toBeCloseTo(1, 5);
    expect(mock.handles[0]!.currentVolume).toBeCloseTo(0.5, 5);
    expect(mock.handles[0]!.currentPan).toBeCloseTo(1, 5);

    // Rotate camera 180° to look down +Z -> same source is now on the LEFT (pan = -1).
    spatial3d.syncListenerFromCamera3D(
      { x: 0, y: 0, z: 0 },
      { x: 0, y: 0, z: 1 },
      { x: 0, y: 1, z: 0 },
    );
    spatial3d.update();
    expect(src.pan).toBeCloseTo(-1, 5);
    expect(mock.handles[0]!.currentPan).toBeCloseTo(-1, 5);

    spatial3d.dispose();
  });
});

// ---------------------------------------------------------------------------
// 4. Upgraded Procedural SFX + Node Importability Tests
// ---------------------------------------------------------------------------

describe('createProceduralSfx (upgraded synthesis & Node purity)', () => {
  it('imports cleanly in headless Node without window or document globals', () => {
    expect(typeof globalThis.document).toBe('undefined');
    expect(typeof globalThis.window).toBe('undefined');

    // Noise generator is 100% pure and fills bounded samples in [-1, 1].
    const white = fillNoiseSamples(new Float32Array(128), 'white', () => 0.75);
    expect(white[0]).toBeCloseTo(0.5, 5);

    const pink = fillNoiseSamples(new Float32Array(256), 'pink', () => 0.9);
    const brown = fillNoiseSamples(new Float32Array(256), 'brown', () => 0.9);
    for (let i = 0; i < 256; i++) {
      expect(pink[i]!).toBeGreaterThanOrEqual(-1);
      expect(pink[i]!).toBeLessThanOrEqual(1);
      expect(brown[i]!).toBeGreaterThanOrEqual(-1);
      expect(brown[i]!).toBeLessThanOrEqual(1);
    }
  });

  it('synthesizes white/pink/brown noise with BiquadFilterNode, caches buffers, and applies full ADSR envelopes', () => {
    const webAudio = createRichWebAudioMock();
    const sfx = createProceduralSfx({
      audioContext: webAudio.ctx,
      random: () => 0.6,
    });

    // Play brown noise through a sweeping lowpass filter with full ADSR envelope.
    const played = sfx.playNoise({
      color: 'brown',
      duration: 0.3,
      gain: 0.4,
      delay: 0.05,
      envelope: {
        attack: 0.02,
        decay: 0.08,
        sustain: 0.5,
        release: 0.15,
      },
      filter: {
        type: 'lowpass',
        frequency: 1200,
        endFrequency: 180,
        q: 1.4,
      },
      pan: -0.3,
    });

    expect(played).toBe(true);
    expect(webAudio.createdBuffers).toHaveLength(1);
    expect(webAudio.bufferSources).toHaveLength(1);
    expect(webAudio.biquads).toHaveLength(1);
    expect(webAudio.gains).toHaveLength(1);
    expect(webAudio.stereoPanners).toHaveLength(1);

    const src = webAudio.bufferSources[0]!;
    const filter = webAudio.biquads[0]!;
    const gain = webAudio.gains[0]!;
    // startTime = currentTime (5) + delay (0.05) = 5.05
    expect(src.startedAt).toBeCloseTo(5.05, 5);
    // endTime = 5.05 + 0.3 + release 0.15 = 5.50; stop at +0.01 = 5.51
    expect(src.stoppedAt).toBeCloseTo(5.51, 5);
    expect(filter.type).toBe('lowpass');
    expect(filter.frequency.history[0]?.value).toBe(1200);
    expect(filter.frequency.history[1]?.value).toBe(180);
    expect(filter.Q.value).toBeCloseTo(1.4, 5);

    // ADSR check: peak 0.4 at attackEnd, sustain 0.2 at decayEnd, hold 0.2 at releaseStart, release to MIN_GAIN.
    expect(gain.gain.history.some((h) => h.op === 'linear' && Math.abs(h.value - 0.4) < 1e-4)).toBe(true);
    expect(gain.gain.history.some((h) => h.op === 'linear' && Math.abs(h.value - 0.2) < 1e-4)).toBe(true);
    expect(gain.gain.history.some((h) => h.op === 'exp' && h.value <= 0.001)).toBe(true);

    // Playing brown noise again reuses the cached AudioBuffer!
    expect(sfx.playNoise({ color: 'brown', duration: 0.1 })).toBe(true);
    expect(webAudio.createdBuffers).toHaveLength(1);

    // Playing pink and white allocate distinct cached buffers.
    expect(sfx.playNoise({ color: 'pink', duration: 0.1 })).toBe(true);
    expect(sfx.playNoise({ color: 'white', duration: 0.1 })).toBe(true);
    expect(webAudio.createdBuffers).toHaveLength(3);

    // Node cleanup onended disconnects source, filter, gain, and panner.
    src.onended?.();
    expect(src.disconnected).toBe(true);
    expect(filter.disconnected).toBe(true);
    expect(gain.disconnected).toBe(true);
    expect(webAudio.stereoPanners[0]!.disconnected).toBe(true);

    sfx.dispose();
  });

  it('plays multi-step/multi-layer sequences, all built-in game-feel presets, and routes to custom outputNode / channel destinations', () => {
    const webAudio = createRichWebAudioMock();
    const customBusNodes: Record<AudioBusChannel, AudioNode> = {
      music: { kind: 'bus-music' } as unknown as AudioNode,
      sfx: { kind: 'bus-sfx' } as unknown as AudioNode,
      ui: { kind: 'bus-ui' } as unknown as AudioNode,
      ambient: { kind: 'bus-ambient' } as unknown as AudioNode,
      voice: { kind: 'bus-voice' } as unknown as AudioNode,
    };

    const sfx = createProceduralSfx({
      audioContext: webAudio.ctx,
      outputNode: (channel) => customBusNodes[channel],
    });

    // Multi-layer + delayed sequence
    expect(
      sfx.playSequence([
        { kind: 'tone', freq: 440, duration: 0.08, delay: 0, channel: 'ui' },
        { kind: 'tone', freq: 660, duration: 0.1, delay: 0.07, channel: 'ui' },
        { kind: 'noise', color: 'white', duration: 0.05, delay: 0.07, channel: 'sfx' },
      ]),
    ).toBe(true);

    expect(webAudio.oscillators).toHaveLength(2);
    expect(webAudio.oscillators[0]!.startedAt).toBeCloseTo(5.0, 5);
    expect(webAudio.oscillators[1]!.startedAt).toBeCloseTo(5.07, 5);
    expect(webAudio.bufferSources).toHaveLength(1);
    expect(webAudio.bufferSources[0]!.startedAt).toBeCloseTo(5.07, 5);

    // Output routing connected to channel-specific bus nodes instead of raw ctx.destination!
    expect(webAudio.gains[0]!.connectedTo).toContain(customBusNodes.ui);
    expect(webAudio.gains[2]!.connectedTo).toContain(customBusNodes.sfx);

    // All canonical built-in presets + runtime 'error' alias schedule cleanly!
    const allPresets: readonly ProceduralPresetName[] = [
      'click',
      'hover',
      'confirm',
      'cancel',
      'jump',
      'land',
      'coin',
      'powerup',
      'hit',
      'explosion',
      'laser',
      'hurt',
    ];
    for (const preset of allPresets) {
      expect(sfx.playPreset(preset, { gain: 0.8, pitch: 1.1 })).toBe(true);
    }
    expect(sfx.playPreset('error' as ProceduralPresetName)).toBe(true);

    // Also routes automatically via BroughtAudioService.getChannelDestination when outputNode is omitted.
    const { service } = createLibraryBackedService(webAudio.ctx);
    const sfxLinked = createProceduralSfx({
      audioContext: webAudio.ctx,
      audioService: service,
    });
    const prevGainCount = webAudio.gains.length;
    expect(sfxLinked.playPreset('click')).toBe(true);
    const clickGain = webAudio.gains[prevGainCount]!;
    expect(clickGain.connectedTo).toContain(service.getChannelDestination('ui'));

    sfx.dispose();
    sfxLinked.dispose();
    service.dispose();
  });

  it('guards sound.context == null (after sound.close()) and useLegacy in brought/audio createProceduralSfx', async () => {
    const webAudio = createRichWebAudioMock();
    const channelSpy = vi.fn(() => ({
      destination: { kind: 'pixi-channel-dest' } as unknown as AudioNode,
    }));
    const fakePixiSound: {
      context: { audioContext: AudioContext } | null;
      useLegacy: boolean;
      supported: boolean;
      channel: typeof channelSpy;
    } = {
      context: null,
      useLegacy: false,
      supported: true,
      channel: channelSpy,
    };

    vi.resetModules();
    vi.doMock('@pixi/sound', () => ({
      Sound: class {},
      SoundChannel: class {},
      filters: {},
      htmlaudio: {},
      utils: {},
      webaudio: {},
      sound: fakePixiSound,
    }));

    try {
      const audioIndex = await import('../../src/audio/index');
      const sfx = audioIndex.createProceduralSfx();

      // After sound.close() (`sound.context === null`), playTone safely returns false and NEVER touches sound.channel().
      expect(sfx.playTone({ freq: 440, duration: 0.1 })).toBe(false);
      expect(channelSpy).not.toHaveBeenCalled();

      // Under useLegacy = true, playTone safely returns false and NEVER touches sound.channel().
      fakePixiSound.context = { audioContext: webAudio.ctx };
      fakePixiSound.useLegacy = true;
      expect(sfx.playTone({ freq: 440, duration: 0.1 })).toBe(false);
      expect(channelSpy).not.toHaveBeenCalled();

      // With active Web Audio context and useLegacy = false, routes cleanly into sound.channel('sfx').destination.
      fakePixiSound.useLegacy = false;
      expect(sfx.playTone({ freq: 440, duration: 0.1, channel: 'sfx' })).toBe(true);
      expect(channelSpy).toHaveBeenCalledWith('sfx');

      sfx.dispose();
    } finally {
      vi.doUnmock('@pixi/sound');
      vi.resetModules();
    }
  });

  it('guards recycled @pixi/sound WebAudioInstance with unchanged id via WeakMap play generation', async () => {
    const webAudio = createRichWebAudioMock();
    const { service, library } = createLibraryBackedService(webAudio.ctx);
    await service.load('ping', 'ping.ogg', { channel: 'sfx' });

    // Simulate real @pixi/sound pooling: same object reference & SAME id reused without emitting 'stop'.
    const pooledStopSpy = vi.fn();
    const pooledInst = {
      id: 77,
      progress: 0,
      paused: false,
      volume: 1,
      speed: 1,
      loop: false,
      muted: false,
      filters: [] as Filter[],
      stop: pooledStopSpy,
      once: vi.fn(() => pooledInst),
    } as unknown as IMediaInstance;

    vi.spyOn(library, 'play').mockImplementation(() => pooledInst);

    const handle1 = service.play('ping', { volume: 0.5 })!;
    expect(handle1.isPlaying).toBe(true);

    // Second play reuses the exact same pooledInst with unchanged id=77!
    const handle2 = service.play('ping', { volume: 0.9 })!;
    expect(handle2.isPlaying).toBe(true);
    expect(pooledInst.volume).toBeCloseTo(0.9, 5);

    // Stale handle1 must NOT mutate or stop handle2's live voice!
    handle1.setVolume(0.1);
    handle1.stop();
    expect(pooledStopSpy).not.toHaveBeenCalled();
    expect(pooledInst.volume).toBeCloseTo(0.9, 5);
    expect(handle2.isPlaying).toBe(true);

    // Live handle2 still controls the voice cleanly.
    handle2.stop();
    expect(pooledStopSpy).toHaveBeenCalledTimes(1);

    service.dispose();
  });
});
