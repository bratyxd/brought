import { describe, expect, it, vi } from 'vitest';
import type { Filter, IMediaInstance, Sound, SoundChannel } from '@pixi/sound';
import { createProceduralSfx } from '../../src/audio/procedural';
import {
  BROUGHT_AUDIO_BUS_CHANNELS,
  createAudioServiceFromLibrary,
  type PixiSoundLibraryLike,
} from '../../src/audio/service';

function createMockAudioContext(initialState: AudioContextState = 'running') {
  const oscCalls = {
    type: '' as OscillatorType,
    freqSet: [] as Array<[number, number]>,
    freqExp: [] as Array<[number, number]>,
    startedAt: -1,
    stoppedAt: -1,
    disconnected: false,
    onended: null as (() => void) | null,
  };
  const gainCalls = {
    set: [] as Array<[number, number]>,
    linear: [] as Array<[number, number]>,
    exp: [] as Array<[number, number]>,
    disconnected: false,
  };
  const panCalls = {
    set: [] as Array<[number, number]>,
    disconnected: false,
  };

  let state: AudioContextState = initialState;
  const resume = vi.fn(async () => {
    state = 'running';
  });
  const close = vi.fn(async () => {
    state = 'closed';
  });

  const ctx = {
    get state() {
      return state;
    },
    currentTime: 10,
    destination: { kind: 'destination' },
    resume,
    close,
    createOscillator: vi.fn(() => ({
      set type(value: OscillatorType) {
        oscCalls.type = value;
      },
      get type() {
        return oscCalls.type;
      },
      frequency: {
        setValueAtTime: (v: number, t: number) => oscCalls.freqSet.push([v, t]),
        exponentialRampToValueAtTime: (v: number, t: number) =>
          oscCalls.freqExp.push([v, t]),
        linearRampToValueAtTime: vi.fn(),
      },
      connect: vi.fn(),
      disconnect: vi.fn(() => {
        oscCalls.disconnected = true;
      }),
      start: vi.fn((when: number) => {
        oscCalls.startedAt = when;
      }),
      stop: vi.fn((when: number) => {
        oscCalls.stoppedAt = when;
      }),
      set onended(fn: (() => void) | null) {
        oscCalls.onended = fn;
      },
      get onended() {
        return oscCalls.onended;
      },
    })),
    createGain: vi.fn(() => ({
      gain: {
        setValueAtTime: (v: number, t: number) => gainCalls.set.push([v, t]),
        linearRampToValueAtTime: (v: number, t: number) =>
          gainCalls.linear.push([v, t]),
        exponentialRampToValueAtTime: (v: number, t: number) =>
          gainCalls.exp.push([v, t]),
      },
      connect: vi.fn(),
      disconnect: vi.fn(() => {
        gainCalls.disconnected = true;
      }),
    })),
    createStereoPanner: vi.fn(() => ({
      pan: {
        setValueAtTime: (v: number, t: number) => panCalls.set.push([v, t]),
      },
      connect: vi.fn(),
      disconnect: vi.fn(() => {
        panCalls.disconnected = true;
      }),
    })),
  } as unknown as AudioContext;

  return { ctx, oscCalls, gainCalls, panCalls, resume, close };
}

function createMockSoundLibrary() {
  let nextId = 1;
  const channels = new Map<string, SoundChannel>();
  const channelStopSpies = new Map<string, ReturnType<typeof vi.fn>>();
  const sounds = new Map<
    string,
    { sound: Sound; lastPlayOpts?: Record<string, unknown> }
  >();
  const listenersByInstance = new Map<
    number,
    Record<string, Array<() => void>>
  >();

  const contextState = {
    muted: false,
    paused: false,
    volume: 1,
    speed: 1,
    audioContext: null as unknown as AudioContext,
  };

  const makeChannel = (name: string): SoundChannel => {
    const stopSpy = vi.fn();
    channelStopSpies.set(name, stopSpy);
    const ch = {
      volume: 1,
      muted: false,
      paused: false,
      isPlaying: false,
      sounds: new Set<Sound>(),
      filters: [],
      stop: () => {
        stopSpy();
        return ch;
      },
      name,
    } as unknown as SoundChannel;
    return ch;
  };

  const getOrCreateChannel = (name: string): SoundChannel => {
    let ch = channels.get(name);
    if (!ch) {
      ch = makeChannel(name);
      channels.set(name, ch);
    }
    return ch;
  };

  const emitInstanceEvent = (id: number, event: 'end' | 'stop') => {
    const map = listenersByInstance.get(id);
    const list = map?.[event];
    if (!list) {
      return;
    }
    delete map[event];
    for (const fn of list) {
      fn();
    }
  };

  const instances: Array<IMediaInstance & { stopSpy: ReturnType<typeof vi.fn> }> =
    [];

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
    set volumeAll(value: number) {
      contextState.volume = value;
    },
    add: vi.fn((alias: string, opts: unknown) => {
      const options = opts as {
        channel?: string;
        singleInstance?: boolean;
        loaded?: (err: Error | null, s?: Sound) => void;
      };
      const fakeSound = {
        isLoaded: true,
        singleInstance: options.singleInstance ?? false,
        channel: options.channel ? getOrCreateChannel(options.channel) : undefined,
      } as unknown as Sound;
      sounds.set(alias, { sound: fakeSound });
      options.loaded?.(null, fakeSound);
      return fakeSound;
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
    pauseAll: vi.fn(() => {
      contextState.paused = true;
      return library as never;
    }),
    resumeAll: vi.fn(() => {
      contextState.paused = false;
      return library as never;
    }),
    muteAll: vi.fn(() => {
      contextState.muted = true;
      return library as never;
    }),
    unmuteAll: vi.fn(() => {
      contextState.muted = false;
      return library as never;
    }),
    exists: vi.fn((alias: string) => sounds.has(alias)),
    find: vi.fn((alias: string) => sounds.get(alias)?.sound as Sound),
    play: vi.fn((alias: string, playOpts?: unknown) => {
      const entry = sounds.get(alias);
      if (!entry) {
        return null as unknown as IMediaInstance;
      }
      entry.lastPlayOpts = playOpts as Record<string, unknown>;
      const id = nextId++;
      const eventMap: Record<string, Array<() => void>> = {};
      listenersByInstance.set(id, eventMap);
      const stopSpy = vi.fn(() => {
        emitInstanceEvent(id, 'stop');
      });
      const instance = {
        id,
        progress: 0,
        paused: false,
        volume: (playOpts as { volume?: number } | undefined)?.volume ?? 1,
        speed: (playOpts as { speed?: number } | undefined)?.speed ?? 1,
        loop: (playOpts as { loop?: boolean } | undefined)?.loop ?? false,
        muted: false,
        stop: stopSpy,
        stopSpy,
        once: vi.fn((event: string, fn: () => void) => {
          (eventMap[event] ??= []).push(fn);
          return instance;
        }),
      } as unknown as IMediaInstance & { stopSpy: ReturnType<typeof vi.fn> };
      instances.push(instance);
      return instance;
    }),
    stop: vi.fn((alias: string) => sounds.get(alias)?.sound as Sound),
    close: vi.fn(() => library as never),
  };

  return {
    library,
    channels,
    channelStopSpies,
    sounds,
    instances,
    emitInstanceEvent,
  };
}

describe('createProceduralSfx', () => {
  it('safely no-ops when AudioContext is unavailable in headless Node', async () => {
    const sfx = createProceduralSfx();
    expect(sfx.isSupported).toBe(false);
    expect(sfx.playTone({ freq: 440, duration: 0.1 })).toBe(false);
    expect(await sfx.unlock()).toBe(false);
    expect(() => sfx.dispose()).not.toThrow();
  });

  it('no-ops while AudioContext is suspended and plays cleanly once running', async () => {
    const mock = createMockAudioContext('suspended');
    const sfx = createProceduralSfx({ audioContext: mock.ctx });

    expect(sfx.isSupported).toBe(true);
    expect(sfx.playTone({ freq: 440, duration: 0.12 })).toBe(false);
    expect(mock.resume).toHaveBeenCalledTimes(1);

    // After resume transitions state to running, tones schedule cleanly.
    const played = sfx.playTone({
      freq: 660,
      endFreq: 220,
      duration: 0.15,
      type: 'triangle',
      gain: 0.3,
      pan: -0.5,
    });
    expect(played).toBe(true);
    expect(mock.oscCalls.type).toBe('triangle');
    expect(mock.oscCalls.freqSet).toEqual([[660, 10]]);
    expect(mock.oscCalls.freqExp).toEqual([[220, 10.15]]);
    expect(mock.panCalls.set).toEqual([[-0.5, 10]]);
    expect(mock.oscCalls.startedAt).toBe(10);

    // Ending oscillator disconnects nodes cleanly.
    mock.oscCalls.onended?.();
    expect(mock.oscCalls.disconnected).toBe(true);
    expect(mock.gainCalls.disconnected).toBe(true);
    expect(mock.panCalls.disconnected).toBe(true);

    // Caller-provided context must NOT be closed by dispose().
    sfx.dispose();
    expect(mock.close).not.toHaveBeenCalled();
    expect(sfx.playTone({ freq: 440, duration: 0.1 })).toBe(false);
  });

  it('respects linked AudioService channel mute and volume scaling', () => {
    const mock = createMockAudioContext('running');
    let sfxMuted = true;
    const sfx = createProceduralSfx({
      audioContext: mock.ctx,
      audioService: {
        getVolume: (ch) => (ch === 'master' ? 0.5 : 0.5),
        isMuted: (ch) => (ch === 'sfx' ? sfxMuted : false),
      },
    });

    expect(sfx.playTone({ freq: 440, duration: 0.1, channel: 'sfx' })).toBe(
      false,
    );

    sfxMuted = false;
    expect(
      sfx.playTone({ freq: 440, duration: 0.1, gain: 0.8, channel: 'sfx' }),
    ).toBe(true);
    // Effective peak gain = 0.8 * 0.5 * 0.5 = 0.2
    expect(mock.gainCalls.linear[0]?.[0]).toBeCloseTo(0.2, 5);
  });
});

describe('createAudioServiceFromLibrary (@pixi/sound adapter)', () => {
  it('initializes all channels, applies disableAutoPause, and returns null for missing aliases', () => {
    const mock = createMockSoundLibrary();
    const audio = createAudioServiceFromLibrary(mock.library, {
      disableAutoPause: true,
      volumes: { master: 0.8, music: 0.5, sfx: 0.9 },
      muted: { voice: true },
    });

    expect(audio.isHeadless).toBe(false);
    expect(mock.library.disableAutoPause).toBe(true);
    for (const ch of BROUGHT_AUDIO_BUS_CHANNELS) {
      expect(mock.channels.has(ch)).toBe(true);
    }

    expect(audio.getVolume('master')).toBe(0.8);
    expect(audio.getVolume('music')).toBe(0.5);
    expect(audio.getVolume('sfx')).toBe(0.9);
    expect(audio.isMuted('voice')).toBe(true);

    // Missing alias returns null safely without invoking find().
    expect(audio.play('does-not-exist')).toBeNull();
    expect(mock.library.find).not.toHaveBeenCalled();

    audio.dispose();
  });

  it('loads, plays with pan/channel controls, guards against recycled instances, and disposes cleanly', async () => {
    const mock = createMockSoundLibrary();
    const createdFilters: number[] = [];
    const audio = createAudioServiceFromLibrary(
      mock.library,
      {},
      {
        createStereoFilter: (pan) => {
          createdFilters.push(pan);
          return { pan } as unknown as Filter;
        },
      },
    );

    await audio.load('laser', ['audio/laser.ogg', 'audio/laser.mp3']);
    await audio.load('bgm', 'audio/bgm.mp3', { channel: 'music', loop: true });

    audio.setVolume('sfx', 0.5);
    const laserHandle = audio.play('laser', {
      channel: 'sfx',
      volume: 0.8,
      speed: 1.1,
      pan: 0.4,
    });
    expect(laserHandle).not.toBeNull();
    expect(laserHandle?.isPlaying).toBe(true);
    expect(createdFilters).toEqual([0.4]);

    // Unbound sound gets channel gain applied (0.8 * 0.5 = 0.4).
    const laserInst = mock.instances[0]!;
    expect(laserInst.volume).toBeCloseTo(0.4, 5);

    // Dynamically muting sfx scales active unbound instance down to 0.
    audio.setMuted('sfx', true);
    expect(laserInst.volume).toBe(0);
    audio.setMuted('sfx', false);
    expect(laserInst.volume).toBeCloseTo(0.4, 5);

    // Once 'end' fires, handle drops its reference so recycled instance is never stopped.
    mock.emitInstanceEvent(laserInst.id, 'end');
    expect(laserHandle?.isPlaying).toBe(false);
    laserHandle?.stop();
    expect(laserInst.stopSpy).not.toHaveBeenCalled();

    // Channel-bound sound does not double-multiply channel volume.
    audio.setVolume('music', 0.25);
    const bgmHandle = audio.play('bgm', { channel: 'music', volume: 0.8 });
    const bgmInst = mock.instances[1]!;
    expect(bgmInst.volume).toBeCloseTo(0.8, 5);

    bgmHandle?.pause();
    expect(bgmHandle?.isPlaying).toBe(false);
    expect(bgmInst.paused).toBe(true);
    bgmHandle?.resume();
    expect(bgmHandle?.isPlaying).toBe(true);
    expect(bgmInst.paused).toBe(false);

    audio.stopChannel('music');
    expect(mock.channelStopSpies.get('music')).toHaveBeenCalledTimes(1);
    expect(bgmHandle?.isPlaying).toBe(false);

    audio.dispose();
    expect(mock.library.stopAll).toHaveBeenCalledTimes(1);
    expect(mock.library.removeAll).toHaveBeenCalledTimes(1);
    expect(audio.play('laser')).toBeNull();
  });
});
