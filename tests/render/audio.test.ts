import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Filter, IMediaInstance, Sound, SoundChannel } from '@pixi/sound';
import { createProceduralSfx } from '../../src/audio/procedural';
import {
  BROUGHT_AUDIO_BUS_CHANNELS,
  createAudioServiceFromLibrary,
  type AudioFilterLike,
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
    connectedTo: [] as unknown[],
  };
  const panCalls = {
    set: [] as Array<[number, number]>,
    disconnected: false,
    connectedTo: [] as unknown[],
  };

  let state: AudioContextState = initialState;
  const stateListeners = new Set<() => void>();
  const setState = (next: AudioContextState) => {
    state = next;
    for (const fn of Array.from(stateListeners)) {
      fn();
    }
  };
  const resume = vi.fn(async () => {
    setState('running');
  });
  const close = vi.fn(async () => {
    setState('closed');
  });

  const ctx = {
    get state() {
      return state;
    },
    currentTime: 10,
    sampleRate: 44100,
    destination: { kind: 'destination' },
    resume,
    close,
    addEventListener: vi.fn((event: string, fn: () => void) => {
      if (event === 'statechange') {
        stateListeners.add(fn);
      }
    }),
    removeEventListener: vi.fn((event: string, fn: () => void) => {
      if (event === 'statechange') {
        stateListeners.delete(fn);
      }
    }),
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
      connect: vi.fn((dest: unknown) => {
        gainCalls.connectedTo.push(dest);
      }),
      disconnect: vi.fn(() => {
        gainCalls.disconnected = true;
      }),
    })),
    createStereoPanner: vi.fn(() => ({
      pan: {
        setValueAtTime: (v: number, t: number) => panCalls.set.push([v, t]),
      },
      connect: vi.fn((dest: unknown) => {
        panCalls.connectedTo.push(dest);
      }),
      disconnect: vi.fn(() => {
        panCalls.disconnected = true;
      }),
    })),
    createBiquadFilter: vi.fn(() => ({
      type: 'lowpass' as BiquadFilterType,
      frequency: {
        value: 350,
        setValueAtTime: vi.fn(),
        exponentialRampToValueAtTime: vi.fn(),
      },
      Q: {
        value: 1,
        setValueAtTime: vi.fn(),
      },
      connect: vi.fn(),
      disconnect: vi.fn(),
    })),
  } as unknown as AudioContext;

  return { ctx, oscCalls, gainCalls, panCalls, resume, close, setState };
}

interface MockInstance extends IMediaInstance {
  stopSpy: ReturnType<typeof vi.fn>;
  filters: Filter[];
  progress: number;
}

function createMockSoundLibrary(initialAudioState: AudioContextState = 'running') {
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

  const mockAudioCtx = createMockAudioContext(initialAudioState);

  const contextState = {
    muted: false,
    paused: false,
    volume: 1,
    speed: 1,
    audioContext: mockAudioCtx.ctx,
  };

  const makeChannel = (name: string): SoundChannel => {
    const stopSpy = vi.fn();
    channelStopSpies.set(name, stopSpy);
    const destNode = { kind: 'channel-destination', channel: name } as unknown as AudioNode;
    const ch = {
      volume: 1,
      muted: false,
      paused: false,
      isPlaying: false,
      sounds: new Set<Sound>(),
      filters: [] as Filter[],
      destination: destNode,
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

  const instances: MockInstance[] = [];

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
        loop?: boolean;
        singleInstance?: boolean;
        sprites?: Record<string, { start: number; end: number; speed?: number }>;
        loaded?: (err: Error | null, s?: Sound) => void;
      };
      const fakeSound = {
        isLoaded: true,
        loop: options.loop ?? false,
        singleInstance: options.singleInstance ?? false,
        channel: options.channel ? getOrCreateChannel(options.channel) : undefined,
        sprites: options.sprites ?? {},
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
      const typedOpts = playOpts as
        | {
            volume?: number;
            speed?: number;
            loop?: boolean;
            filters?: Filter[];
            sprite?: string;
          }
        | undefined;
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
        volume: typedOpts?.volume ?? 1,
        speed: typedOpts?.speed ?? 1,
        loop: typedOpts?.loop ?? false,
        muted: false,
        filters: typedOpts?.filters ? [...typedOpts.filters] : [],
        stop: stopSpy,
        stopSpy,
        once: vi.fn((event: string, fn: () => void) => {
          (eventMap[event] ??= []).push(fn);
          return instance;
        }),
      } as unknown as MockInstance;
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
    mockAudioCtx,
  };
}

afterEach(() => {
  vi.useRealTimers();
});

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
    const createdFilters: Array<{ pan: number; destroy: ReturnType<typeof vi.fn> }> = [];
    const audio = createAudioServiceFromLibrary(
      mock.library,
      {},
      {
        createStereoFilter: (pan) => {
          const f = {
            pan,
            destination: {} as AudioNode,
            source: {} as AudioNode,
            connect: vi.fn(),
            disconnect: vi.fn(),
            destroy: vi.fn(),
          };
          createdFilters.push(f);
          return f;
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
    expect(createdFilters.map((f) => f.pan)).toEqual([0.4]);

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
    expect(createdFilters[0]!.destroy).toHaveBeenCalledTimes(1);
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

  it('regression: channel-bound sound played without repeating channel never double-attenuates or misroutes to sfx', async () => {
    const mock = createMockSoundLibrary();
    const audio = createAudioServiceFromLibrary(mock.library);

    await audio.load('bgm', 'audio/bgm.mp3', { channel: 'music', loop: true });
    audio.setVolume('sfx', 0.2);
    audio.setVolume('music', 0.5);

    // Call play('bgm') WITHOUT passing { channel: 'music' }!
    const bgmHandle = audio.play('bgm', { volume: 0.9 });
    expect(bgmHandle).not.toBeNull();
    expect(bgmHandle?.channel).toBe('music');
    expect(bgmHandle?.isPlaying).toBe(true);

    // Instance volume stays at 0.9 (not multiplied by sfx 0.2 or music 0.5 since bound to 'music').
    const bgmInst = mock.instances[0]!;
    expect(bgmInst.volume).toBeCloseTo(0.9, 5);

    // Muting sfx must NEVER silence music!
    audio.setMuted('sfx', true);
    expect(bgmInst.volume).toBeCloseTo(0.9, 5);
    expect(bgmHandle?.isPlaying).toBe(true);

    // Stopping sfx must NEVER kill music!
    audio.stopChannel('sfx');
    expect(bgmHandle?.isPlaying).toBe(true);
    expect(bgmInst.stopSpy).not.toHaveBeenCalled();

    // Even changing sfx volume must NEVER touch music instance volume!
    audio.setVolume('sfx', 0);
    expect(bgmInst.volume).toBeCloseTo(0.9, 5);

    // Stopping music DOES stop bgm cleanly.
    audio.stopChannel('music');
    expect(bgmHandle?.isPlaying).toBe(false);
    expect(mock.channelStopSpies.get('music')).toHaveBeenCalledTimes(1);

    audio.dispose();
  });

  it('drops non-looping one-shots while AudioContext is locked, allows loops/allowWhileLocked, and emits unlock transitions', async () => {
    const mock = createMockSoundLibrary('suspended');
    const audio = createAudioServiceFromLibrary(mock.library);

    await audio.load('hit', 'audio/hit.mp3', { channel: 'sfx' });
    await audio.load('bgm', 'audio/bgm.mp3', { channel: 'music', loop: true });

    expect(audio.isUnlocked()).toBe(false);

    const transitions: boolean[] = [];
    const unsub = audio.onUnlockChange((unlocked) => transitions.push(unlocked));

    // Locked one-shot is dropped without calling library.play(), returning a clean finished handle.
    const droppedHandle = audio.play('hit');
    expect(droppedHandle).not.toBeNull();
    expect(droppedHandle?.isPlaying).toBe(false);
    expect(droppedHandle?.alias).toBe('hit');
    expect(droppedHandle?.channel).toBe('sfx');
    expect(droppedHandle?.progress).toBe(0);
    expect(() => {
      droppedHandle?.setVolume(0.5);
      droppedHandle?.setSpeed(1.2);
      droppedHandle?.setPan(-0.5);
      droppedHandle?.fadeTo(0, 0.2);
      droppedHandle?.pause();
      droppedHandle?.resume();
      droppedHandle?.stop();
      droppedHandle?.onEnd(() => {})();
    }).not.toThrow();
    expect(mock.library.play).not.toHaveBeenCalled();

    // Explicit allowWhileLocked: true passes through while locked.
    const allowedHandle = audio.play('hit', { allowWhileLocked: true });
    expect(allowedHandle?.isPlaying).toBe(true);
    expect(mock.library.play).toHaveBeenCalledTimes(1);

    // Looping sound (either via load option or play option) passes through while locked.
    const bgmHandle = audio.play('bgm');
    expect(bgmHandle?.isPlaying).toBe(true);
    expect(mock.library.play).toHaveBeenCalledTimes(2);

    // Explicit unlock() resumes AudioContext and notifies subscribers.
    expect(await audio.unlock()).toBe(true);
    expect(audio.isUnlocked()).toBe(true);
    expect(transitions).toEqual([true]);

    // After unlock, one-shots play normally.
    const postUnlockHandle = audio.play('hit');
    expect(postUnlockHandle?.isPlaying).toBe(true);
    expect(mock.library.play).toHaveBeenCalledTimes(3);

    // Native AudioContext statechange transitions (e.g. OS interruption -> resume) propagate.
    mock.mockAudioCtx.setState('suspended');
    expect(audio.isUnlocked()).toBe(false);
    expect(transitions).toEqual([true, false]);

    mock.mockAudioCtx.setState('running');
    expect(audio.isUnlocked()).toBe(true);
    expect(transitions).toEqual([true, false, true]);

    unsub();
    mock.mockAudioCtx.setState('suspended');
    expect(transitions).toEqual([true, false, true]);

    audio.dispose();
  });

  it('supports opt-in iOS 17+ navigator.audioSession.type = "playback" without touching it by default', async () => {
    const originalDescriptor = Object.getOwnPropertyDescriptor(
      globalThis,
      'navigator',
    );
    const audioSession = { type: 'auto' };
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { audioSession },
    });

    try {
      const mockDefault = createMockSoundLibrary('suspended');
      const audioDefault = createAudioServiceFromLibrary(mockDefault.library);
      expect(audioSession.type).toBe('auto');
      await audioDefault.unlock();
      expect(audioSession.type).toBe('auto');
      audioDefault.dispose();

      const mockOptIn = createMockSoundLibrary('suspended');
      const audioOptIn = createAudioServiceFromLibrary(mockOptIn.library, {
        iosAudioSessionPlayback: true,
      });
      expect(audioSession.type).toBe('playback');
      audioOptIn.dispose();
    } finally {
      if (originalDescriptor) {
        Object.defineProperty(globalThis, 'navigator', originalDescriptor);
      } else {
        delete (globalThis as { navigator?: unknown }).navigator;
      }
    }
  });

  it('supports pauseChannel/resumeChannel, channel DSP filters, sprites, handle controls, fadeTo, polyphony, cooldown, and jitter', async () => {
    vi.useFakeTimers();
    let clockMs = 1000;
    let nextRand = 1; // yields offset = (1 * 2 - 1) = +1
    const mock = createMockSoundLibrary('running');

    const createdStereo: Array<AudioFilterLike & { pan: number; destroy: ReturnType<typeof vi.fn> }> = [];
    const createdChannelFilters: Array<{ spec: unknown; destroy: ReturnType<typeof vi.fn> }> = [];

    const audio = createAudioServiceFromLibrary(
      mock.library,
      {},
      {
        nowMs: () => clockMs,
        random: () => nextRand,
        createStereoFilter: (pan) => {
          const filter = {
            pan,
            destination: {} as AudioNode,
            source: {} as AudioNode,
            connect: vi.fn(),
            disconnect: vi.fn(),
            destroy: vi.fn(),
          };
          createdStereo.push(filter);
          return filter;
        },
        createChannelFilter: (spec) => {
          const destroy = vi.fn();
          createdChannelFilters.push({ spec, destroy });
          return {
            destination: {} as AudioNode,
            source: {} as AudioNode,
            connect: vi.fn(),
            disconnect: vi.fn(),
            destroy,
          };
        },
      },
    );

    // 1. pauseChannel / resumeChannel (bound AND unbound)
    await audio.load('sfx-unbound', 'audio/step.mp3');
    await audio.load('music-bound', 'audio/theme.mp3', { channel: 'music', loop: true });

    const stepHandle = audio.play('sfx-unbound', { channel: 'sfx' })!;
    const themeHandle = audio.play('music-bound')!;
    expect(audio.isChannelPaused('sfx')).toBe(false);

    audio.pauseChannel('sfx');
    expect(audio.isChannelPaused('sfx')).toBe(true);
    expect(mock.channels.get('sfx')!.paused).toBe(true);
    expect(stepHandle.isPlaying).toBe(false);
    expect(mock.instances[0]!.paused).toBe(true);
    // Music channel remains unaffected.
    expect(audio.isChannelPaused('music')).toBe(false);
    expect(themeHandle.isPlaying).toBe(true);

    audio.resumeChannel('sfx');
    expect(audio.isChannelPaused('sfx')).toBe(false);
    expect(stepHandle.isPlaying).toBe(true);
    expect(mock.instances[0]!.paused).toBe(false);

    // 2. Channel DSP filters set & clear
    audio.setChannelFilters('music', [
      { type: 'lowpass', frequency: 800, q: 1.5 },
      { type: 'reverb', seconds: 2, decay: 3 },
    ]);
    expect(mock.channels.get('music')!.filters).toHaveLength(2);
    expect(createdChannelFilters).toHaveLength(2);

    audio.clearChannelFilters('music');
    expect(mock.channels.get('music')!.filters).toEqual([]);
    expect(createdChannelFilters[0]!.destroy).toHaveBeenCalledTimes(1);
    expect(createdChannelFilters[1]!.destroy).toHaveBeenCalledTimes(1);

    // 3. Sound sprites
    await audio.load('ui-atlas', 'audio/ui.mp3', {
      channel: 'ui',
      sprites: {
        click: { start: 0, end: 0.1 },
        confirm: { start: 0.2, end: 0.5, speed: 1.25 },
      },
    });
    const spriteHandle = audio.playSprite('ui-atlas', 'confirm');
    expect(spriteHandle).not.toBeNull();
    expect(spriteHandle?.channel).toBe('ui');
    expect(mock.sounds.get('ui-atlas')?.lastPlayOpts?.sprite).toBe('confirm');
    expect(audio.playSprite('ui-atlas', 'missing-sprite')).toBeNull();

    // 4. Handle progress, setSpeed, dynamic setPan, onEnd, and fadeTo (without fighting channel mute/volume)
    const fxHandle = audio.play('sfx-unbound', { channel: 'sfx', volume: 1 })!;
    const fxInst = mock.instances[mock.instances.length - 1]!;
    fxInst.progress = 0.42;
    expect(fxHandle.progress).toBeCloseTo(0.42, 5);

    fxHandle.setSpeed(1.5);
    expect(fxInst.speed).toBe(1.5);

    // Dynamic setPan attaches a StereoFilter lazily, then mutates it in-place on subsequent calls.
    fxHandle.setPan(-0.75);
    expect(createdStereo).toHaveLength(1);
    expect(createdStereo[0]!.pan).toBe(-0.75);
    expect(fxInst.filters).toHaveLength(1);
    fxHandle.setPan(0.6);
    expect(createdStereo).toHaveLength(1);
    expect(createdStereo[0]!.pan).toBe(0.6);

    // fadeTo ramps baseVolume smoothly without overwriting channel volume or mute.
    audio.setVolume('sfx', 0.5);
    expect(fxInst.volume).toBeCloseTo(0.5, 5);
    fxHandle.fadeTo(0.2, 0.2); // 200ms from base 1.0 -> 0.2

    // Advance 100ms (midpoint -> baseVolume ~0.6, effective = 0.6 * 0.5 = 0.3)
    for (let i = 0; i < 6; i++) {
      clockMs += 16;
      vi.advanceTimersByTime(16);
    }
    expect(fxInst.volume).toBeGreaterThan(0.25);
    expect(fxInst.volume).toBeLessThan(0.4);

    // Muting sfx mid-fade silences instance immediately without breaking the fade.
    audio.setMuted('sfx', true);
    expect(fxInst.volume).toBe(0);
    for (let i = 0; i < 8; i++) {
      clockMs += 16;
      vi.advanceTimersByTime(16);
    }
    expect(fxInst.volume).toBe(0);
    // Unmuting after fade completed reveals final faded baseVolume (0.2) * channelVolume (0.5) = 0.1.
    audio.setMuted('sfx', false);
    expect(fxInst.volume).toBeCloseTo(0.1, 5);

    let endCalls = 0;
    const unsubEnd = fxHandle.onEnd(() => {
      endCalls++;
    });
    unsubEnd();
    let endCalls2 = 0;
    fxHandle.onEnd(() => {
      endCalls2++;
    });
    fxHandle.stop();
    expect(endCalls).toBe(0);
    expect(endCalls2).toBe(1);

    // 5. Polyphony cap (`maxInstances`: steal-oldest) + `minIntervalMs` cooldown
    await audio.load('shot', 'audio/shot.mp3', { channel: 'sfx' });
    const s1 = audio.play('shot', { maxInstances: 2 })!;
    const s2 = audio.play('shot', { maxInstances: 2 })!;
    expect(s1.isPlaying).toBe(true);
    expect(s2.isPlaying).toBe(true);
    const s3 = audio.play('shot', { maxInstances: 2 })!;
    expect(s1.isPlaying).toBe(false); // oldest stolen cleanly
    expect(s2.isPlaying).toBe(true);
    expect(s3.isPlaying).toBe(true);

    // Drop policy variant
    await audio.load('drop-shot', 'audio/drop.mp3', {
      channel: 'sfx',
      maxInstances: 1,
      polyphonyMode: 'drop',
    });
    const d1 = audio.play('drop-shot');
    const d2 = audio.play('drop-shot');
    expect(d1?.isPlaying).toBe(true);
    expect(d2).toBeNull();

    // Cooldown (`minIntervalMs`)
    await audio.load('footstep', 'audio/foot.mp3', { channel: 'sfx' });
    clockMs = 5000;
    expect(audio.play('footstep', { minIntervalMs: 120 })).not.toBeNull();
    clockMs = 5060;
    expect(audio.play('footstep', { minIntervalMs: 120 })).toBeNull();
    clockMs = 5120;
    expect(audio.play('footstep', { minIntervalMs: 120 })).not.toBeNull();

    // 6. View-side pitchJitter & volumeJitter
    await audio.load('spark', 'audio/spark.mp3', { channel: 'sfx' });
    nextRand = 1; // offset = +1
    audio.play('spark', { volume: 0.8, speed: 1, pitchJitter: 0.1, volumeJitter: 0.1 });
    const sparkPlus = mock.instances[mock.instances.length - 1]!;
    expect(sparkPlus.speed).toBeCloseTo(1.1, 5);
    expect(sparkPlus.volume).toBeCloseTo(0.88, 5);

    nextRand = 0; // offset = -1
    audio.play('spark', { volume: 0.8, speed: 1, pitchJitter: 0.1, volumeJitter: 0.1 });
    const sparkMinus = mock.instances[mock.instances.length - 1]!;
    expect(sparkMinus.speed).toBeCloseTo(0.9, 5);
    expect(sparkMinus.volume).toBeCloseTo(0.72, 5);

    audio.dispose();
  });
});
