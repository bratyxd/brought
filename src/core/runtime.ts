import * as Clock from '@typeonce/ritmo/Clock';
import type { Named } from '@typeonce/ritmo/Descriptor';

import {
  DEFAULT_BROUGHT_DESKTOP_CONFIG,
  DEFAULT_BROUGHT_RENDERER_CONFIG,
  type AudioBusChannel,
  type AudioChannel,
  type AudioChannelFilterOptions,
  type AudioMixState,
  type AudioMixStatePatch,
  type AudioPlayOptions,
  type AudioPlaybackHandle,
  type AudioService,
  type BroughtDesktopBridge,
  type BroughtGameConfig,
  type BroughtLoggingConfig,
  type BroughtRendererBackend,
  type BroughtSaveConfig,
  type BroughtSteamBridge,
  type BroughtSteamConfig,
  type ProceduralNoiseOptions,
  type ProceduralPresetName,
  type ProceduralPresetOptions,
  type ProceduralSequenceStep,
  type ProceduralSfxService,
  type ProceduralToneOptions,
  type ResolvedBroughtGameConfig,
} from '../shared/types';

export type { ResolvedBroughtGameConfig } from '../shared/types';

/**
 * Fixed-timestep Ritmo clock bundle created by {@link createBroughtClock}.
 */
export interface BroughtClock<
  Hz extends number = 60,
  Name extends string = 'Brought/Time',
> {
  /** Fixed simulation step rate in Hz. */
  readonly hz: Hz;
  /** Fixed step duration in seconds (`1 / hz`). */
  readonly dt: number;
  /** Ritmo `Clock.Step<Hz>` shared by `FixedLoop.start`, `Clock.duration`, and `Clock.resource`. */
  readonly step: Clock.Step<Hz>;
  /** Validated Ritmo clock resource descriptor (`Clock.ClockResource<Name, Hz>`). */
  readonly Time: Clock.ClockResource<Name, Hz>;
  /** Alias for {@link Time} for ergonomics when destructuring. */
  readonly resource: Clock.ClockResource<Name, Hz>;
  /** Returns the initial `Clock.Time<Hz>` (`{ step: 0, hz, dt: 0 }`) for `Game.Runtime.make`. */
  readonly start: () => Clock.Time<Hz>;
}

/**
 * Creates a fixed-step Ritmo clock step, validated clock resource descriptor,
 * and initial time factory (defaults to 60 Hz and `"Brought/Time"`).
 */
export function createBroughtClock<
  const Name extends string = 'Brought/Time',
>(): Named<Name, BroughtClock<60, Name>>;
export function createBroughtClock<
  const Hz extends number,
  const Name extends string = 'Brought/Time',
>(
  hz: Clock.ValidHz<Hz>,
  resourceName?: Name,
): Named<Name, BroughtClock<Hz, Name>>;
export function createBroughtClock<
  const Name extends string = 'Brought/Time',
>(hz: number, resourceName?: Name): Named<Name, BroughtClock<number, Name>>;
export function createBroughtClock(
  hz?: number | string,
  resourceName: string = 'Brought/Time',
): any {
  const rate = hz ?? 60;
  if (typeof rate !== 'number') {
    throw new RangeError(
      `createBroughtClock expected a positive whole number Hz, received ${String(rate)}`,
    );
  }
  const parsed = Clock.hzRaw(rate);
  if (!parsed.ok) {
    throw new RangeError(
      `createBroughtClock expected a positive whole number Hz, received ${String(rate)}`,
    );
  }
  const step = parsed.value;
  const Time = Clock.resource(resourceName as 'Brought/Time', step);
  return {
    hz: step.hz,
    dt: step.dt,
    step,
    Time,
    resource: Time,
    start: () => Clock.start(step),
  };
}

function normalizeDesktopScheme(rawScheme: string | undefined): string {
  if (rawScheme === undefined) {
    return DEFAULT_BROUGHT_DESKTOP_CONFIG.scheme;
  }
  const cleaned = rawScheme
    .trim()
    .toLowerCase()
    .replace(/:(?:\/\/)?$/, '')
    .replace(/:+$/, '');
  if (!/^[a-z][a-z0-9+.-]*$/.test(cleaned)) {
    throw new Error(`Invalid desktop protocol scheme "${rawScheme}".`);
  }
  return cleaned;
}

function cloneLoggingConfig(
  logging: BroughtLoggingConfig | undefined,
): BroughtLoggingConfig | undefined {
  if (logging === undefined) {
    return undefined;
  }
  return {
    ...(logging.level !== undefined ? { level: logging.level } : {}),
    ...(logging.maxEntries !== undefined
      ? { maxEntries: logging.maxEntries }
      : {}),
    ...(logging.maxFileLines !== undefined
      ? { maxFileLines: logging.maxFileLines }
      : {}),
    ...(logging.crashLogMaxLines !== undefined
      ? { crashLogMaxLines: logging.crashLogMaxLines }
      : {}),
    ...(logging.redact !== undefined ? { redact: logging.redact } : {}),
  };
}

function cloneSaveConfig(
  save: BroughtSaveConfig | undefined,
): BroughtSaveConfig | undefined {
  if (save === undefined) {
    return undefined;
  }
  return {
    ...(save.namespace !== undefined ? { namespace: save.namespace } : {}),
    ...(save.defaultCompression !== undefined
      ? { defaultCompression: save.defaultCompression }
      : {}),
    ...(save.maxUncompressedBytes !== undefined
      ? { maxUncompressedBytes: save.maxUncompressedBytes }
      : {}),
    ...(save.backupOnWrite !== undefined
      ? { backupOnWrite: save.backupOnWrite }
      : {}),
  };
}

function cloneSteamConfig(
  steam: BroughtSteamConfig | undefined,
): BroughtSteamConfig | undefined {
  if (steam === undefined) {
    return undefined;
  }
  if (
    steam.appId !== undefined &&
    (!Number.isSafeInteger(steam.appId) || steam.appId <= 0)
  ) {
    throw new RangeError(
      `BroughtSteamConfig.appId must be a positive whole number, received ${String(steam.appId)}.`,
    );
  }
  return {
    ...(steam.enabled !== undefined ? { enabled: steam.enabled } : {}),
    ...(steam.appId !== undefined ? { appId: steam.appId } : {}),
    ...(steam.restartAppIfNecessary !== undefined
      ? { restartAppIfNecessary: steam.restartAppIfNecessary }
      : {}),
    ...(steam.cloudSaves !== undefined
      ? { cloudSaves: steam.cloudSaves }
      : {}),
    ...(steam.steamIdScopedStorage !== undefined
      ? { steamIdScopedStorage: steam.steamIdScopedStorage }
      : {}),
    ...(steam.overlaySafe !== undefined
      ? { overlaySafe: steam.overlaySafe }
      : {}),
  };
}

/**
 * Canonical Brought game configuration resolver shared across runtime, CLI,
 * Vite, and Electron desktop entrypoints.
 *
 * Normalizes and validates:
 * - Non-empty `id` and `name`, plus derived `title`, `appId`, and `version`
 * - Fixed-step `targetFps` (defaults to `60` Hz, must be a positive safe integer)
 * - WebGPU-first renderer `preference` (`['webgpu', 'webgl']`, or `['webgpu']` when
 *   `requireWebGpu: true`; `'canvas'` is strictly filtered out)
 * - Cross-synced `webgpuRequiredOnDesktop` between `renderer` and `desktop`
 * - Normalized `desktop` defaults (`scheme`, `distWebDir`, switches, permissions)
 * - Optional `steam` Steamworks integration settings (validating `appId` when set)
 * - Normalized `web` bundle defaults (`base: './'`, `outDir: 'dist-web'`)
 */
export function resolveBroughtGameConfig(
  config: BroughtGameConfig,
): ResolvedBroughtGameConfig {
  const id = config.id.trim();
  const name = config.name.trim();
  if (id.length === 0) {
    throw new Error('BroughtGameConfig.id must be a non-empty string.');
  }
  if (name.length === 0) {
    throw new Error('BroughtGameConfig.name must be a non-empty string.');
  }

  const targetFps = config.targetFps ?? 60;
  if (!Number.isSafeInteger(targetFps) || targetFps <= 0) {
    throw new RangeError(
      `BroughtGameConfig.targetFps must be a positive whole number, received ${String(targetFps)}.`,
    );
  }

  const requireWebGpu =
    config.renderer?.requireWebGpu ??
    DEFAULT_BROUGHT_RENDERER_CONFIG.requireWebGpu;

  const preference: readonly BroughtRendererBackend[] = requireWebGpu
    ? ['webgpu']
    : config.renderer?.preference !== undefined
      ? config.renderer.preference.filter(
          (backend, index, list): backend is BroughtRendererBackend =>
            (backend === 'webgpu' || backend === 'webgl') &&
            list.indexOf(backend) === index,
        )
      : [...DEFAULT_BROUGHT_RENDERER_CONFIG.preference];

  if (preference.length === 0) {
    throw new Error(
      'BroughtRendererConfig.preference must include at least one supported GPU backend ("webgpu" or "webgl").',
    );
  }

  const webgpuRequiredOnDesktop =
    config.renderer?.webgpuRequiredOnDesktop ??
    config.desktop?.webgpuRequiredOnDesktop ??
    DEFAULT_BROUGHT_RENDERER_CONFIG.webgpuRequiredOnDesktop;

  const renderer: ResolvedBroughtGameConfig['renderer'] = {
    preference,
    webgpuRequiredOnDesktop,
    requireWebGpu,
    antialias:
      config.renderer?.antialias ?? DEFAULT_BROUGHT_RENDERER_CONFIG.antialias,
    autoDensity:
      config.renderer?.autoDensity ??
      DEFAULT_BROUGHT_RENDERER_CONFIG.autoDensity,
    backgroundColor:
      config.renderer?.backgroundColor ??
      DEFAULT_BROUGHT_RENDERER_CONFIG.backgroundColor,
    powerPreference:
      config.renderer?.powerPreference ??
      DEFAULT_BROUGHT_RENDERER_CONFIG.powerPreference,
    ...(config.renderer?.resolution !== undefined
      ? { resolution: config.renderer.resolution }
      : {}),
  };

  const title = config.desktop?.title ?? name;
  const appId =
    config.desktop?.appId ??
    `com.brought.${id.replace(/[^a-zA-Z0-9.-]/g, '-')}`;

  const desktop: ResolvedBroughtGameConfig['desktop'] = {
    ...DEFAULT_BROUGHT_DESKTOP_CONFIG,
    ...config.desktop,
    title,
    appId,
    scheme: normalizeDesktopScheme(config.desktop?.scheme),
    crossOriginIsolated:
      config.desktop?.crossOriginIsolated ??
      config.crossOriginIsolated ??
      DEFAULT_BROUGHT_DESKTOP_CONFIG.crossOriginIsolated,
    webgpuRequiredOnDesktop,
    chromiumSwitches: [
      ...(config.desktop?.chromiumSwitches ??
        DEFAULT_BROUGHT_DESKTOP_CONFIG.chromiumSwitches),
    ],
    allowedPermissions: [
      ...(config.desktop?.allowedPermissions ??
        DEFAULT_BROUGHT_DESKTOP_CONFIG.allowedPermissions),
    ],
  };

  const webCrossOriginIsolated =
    config.web?.crossOriginIsolated ?? config.crossOriginIsolated;

  const steam = cloneSteamConfig(config.steam);
  const logging = cloneLoggingConfig(config.logging);
  const save = cloneSaveConfig(config.save);

  return {
    id,
    name,
    title,
    appId,
    version: config.version ?? '0.1.0',
    targetFps,
    ...(config.crossOriginIsolated !== undefined
      ? { crossOriginIsolated: config.crossOriginIsolated }
      : {}),
    renderer,
    desktop,
    web: {
      base: config.web?.base ?? './',
      outDir: config.web?.outDir ?? 'dist-web',
      ...(webCrossOriginIsolated !== undefined
        ? { crossOriginIsolated: webCrossOriginIsolated }
        : {}),
    },
    ...(steam !== undefined ? { steam } : {}),
    ...(logging !== undefined ? { logging } : {}),
    ...(save !== undefined ? { save } : {}),
  };
}

/**
 * Validates and normalizes a `BroughtGameConfig` via {@link resolveBroughtGameConfig}.
 */
export function defineGameConfig(
  config: BroughtGameConfig,
): ResolvedBroughtGameConfig {
  return resolveBroughtGameConfig(config);
}

const ALL_AUDIO_CHANNELS: readonly AudioChannel[] = [
  'master',
  'music',
  'sfx',
  'ui',
  'ambient',
  'voice',
];

const ALL_AUDIO_BUS_CHANNELS: readonly AudioBusChannel[] = [
  'music',
  'sfx',
  'ui',
  'ambient',
  'voice',
];

function clampUnit(value: number): number {
  if (!Number.isFinite(value)) {
    return 1;
  }
  if (value < 0) {
    return 0;
  }
  if (value > 1) {
    return 1;
  }
  return value;
}

/**
 * Creates a zero-DOM, headless-safe no-op `AudioService` for Node simulation
 * tests, bots, and headless environments.
 *
 * Tracks loaded aliases, per-channel volumes (`[0, 1]`), mute flags, and pause
 * flags deterministically while returning `null` from `play()` / `playSprite()`.
 */
export function createNoopAudioService(): AudioService {
  const loadedAliases = new Set<string>();
  const volumes: Record<AudioChannel, number> = {
    master: 1,
    music: 1,
    sfx: 1,
    ui: 1,
    ambient: 1,
    voice: 1,
  };
  const muted: Record<AudioChannel, boolean> = {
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
  const unlockListeners = new Set<(unlocked: boolean) => void>();

  return {
    isHeadless: true,
    load(alias: string, _src: string | readonly string[]): Promise<void> {
      loadedAliases.add(alias);
      return Promise.resolve();
    },
    unload(alias: string): void {
      loadedAliases.delete(alias);
    },
    play(
      _alias: string,
      _options?: AudioPlayOptions,
    ): AudioPlaybackHandle | null {
      return null;
    },
    playSprite(
      _alias: string,
      _sprite: string,
      _options?: AudioPlayOptions,
    ): AudioPlaybackHandle | null {
      return null;
    },
    stop(_alias?: string): void {
      // No active playback in headless mode.
    },
    stopChannel(_channel: AudioBusChannel): void {
      // No active playback in headless mode.
    },
    pauseChannel(channel: AudioBusChannel): void {
      paused[channel] = true;
    },
    resumeChannel(channel: AudioBusChannel): void {
      paused[channel] = false;
    },
    isChannelPaused(channel: AudioBusChannel): boolean {
      return paused[channel];
    },
    setVolume(channel: AudioChannel, volume: number): void {
      if (Number.isFinite(volume)) {
        volumes[channel] = clampUnit(volume);
      }
    },
    getVolume(channel: AudioChannel): number {
      return volumes[channel];
    },
    setMuted(channel: AudioChannel, isChannelMuted: boolean): void {
      muted[channel] = Boolean(isChannelMuted);
    },
    isMuted(channel: AudioChannel): boolean {
      return muted[channel];
    },
    getMixState(): AudioMixState {
      return {
        volumes: { ...volumes },
        muted: { ...muted },
      };
    },
    applyMixState(state: AudioMixStatePatch): void {
      if (state.volumes !== undefined) {
        for (const channel of ALL_AUDIO_CHANNELS) {
          const vol = state.volumes[channel];
          if (vol !== undefined && Number.isFinite(vol)) {
            volumes[channel] = clampUnit(vol);
          }
        }
      }
      if (state.muted !== undefined) {
        for (const channel of ALL_AUDIO_CHANNELS) {
          const isChannelMuted = state.muted[channel];
          if (isChannelMuted !== undefined) {
            muted[channel] = Boolean(isChannelMuted);
          }
        }
      }
    },
    setChannelFilters(
      _channel: AudioBusChannel,
      _filters: readonly AudioChannelFilterOptions[],
    ): void {
      // No DSP filter graph in headless mode.
    },
    clearChannelFilters(_channel: AudioBusChannel): void {
      // No DSP filter graph in headless mode.
    },
    isUnlocked(): boolean {
      return true;
    },
    unlock(): Promise<boolean> {
      return Promise.resolve(true);
    },
    onUnlockChange(listener: (unlocked: boolean) => void): () => void {
      unlockListeners.add(listener);
      return () => {
        unlockListeners.delete(listener);
      };
    },
    pauseAll(): void {
      for (const channel of ALL_AUDIO_BUS_CHANNELS) {
        paused[channel] = true;
      }
    },
    resumeAll(): void {
      for (const channel of ALL_AUDIO_BUS_CHANNELS) {
        paused[channel] = false;
      }
    },
    dispose(): void {
      loadedAliases.clear();
      unlockListeners.clear();
      for (const channel of ALL_AUDIO_CHANNELS) {
        volumes[channel] = 1;
        muted[channel] = false;
      }
      for (const channel of ALL_AUDIO_BUS_CHANNELS) {
        paused[channel] = false;
      }
    },
  };
}

/**
 * Recorded call entry captured by {@link createRecordingAudioService}.
 */
export type RecordedAudioCall =
  | {
      readonly type: 'load';
      readonly alias: string;
      readonly src: string | readonly string[];
    }
  | { readonly type: 'unload'; readonly alias: string }
  | {
      readonly type: 'play';
      readonly alias: string;
      readonly channel: AudioBusChannel;
      readonly options?: AudioPlayOptions;
    }
  | {
      readonly type: 'playSprite';
      readonly alias: string;
      readonly sprite: string;
      readonly channel: AudioBusChannel;
      readonly options?: AudioPlayOptions;
    }
  | { readonly type: 'stop'; readonly alias?: string }
  | { readonly type: 'stopChannel'; readonly channel: AudioBusChannel }
  | { readonly type: 'pauseChannel'; readonly channel: AudioBusChannel }
  | { readonly type: 'resumeChannel'; readonly channel: AudioBusChannel }
  | {
      readonly type: 'setVolume';
      readonly channel: AudioChannel;
      readonly volume: number;
    }
  | {
      readonly type: 'setMuted';
      readonly channel: AudioChannel;
      readonly muted: boolean;
    }
  | { readonly type: 'applyMixState'; readonly state: AudioMixStatePatch }
  | {
      readonly type: 'setChannelFilters';
      readonly channel: AudioBusChannel;
      readonly filters: readonly AudioChannelFilterOptions[];
    }
  | { readonly type: 'clearChannelFilters'; readonly channel: AudioBusChannel }
  | { readonly type: 'unlock' }
  | { readonly type: 'pauseAll' }
  | { readonly type: 'resumeAll' }
  | { readonly type: 'dispose' };

/**
 * Controllable headless playback handle returned by {@link RecordingAudioService}.
 */
export interface RecordedAudioPlaybackHandle extends AudioPlaybackHandle {
  readonly volume: number;
  readonly speed: number;
  readonly pan: number;
  readonly isPaused: boolean;
  readonly lastFadeTo?: { readonly volume: number; readonly durationSeconds: number };
  /** Simulate natural playback completion (fires `onEnd` listeners and removes from active handles). */
  finish(): void;
}

/**
 * Headless test spy implementing {@link AudioService} while recording every
 * audio call, mixer mutation, DSP filter update, and active playback handle
 * for deterministic Vitest assertions.
 */
export interface RecordingAudioService extends AudioService {
  /** Chronological log of all recorded audio calls. */
  readonly calls: readonly RecordedAudioCall[];
  /** Returns recorded calls, optionally narrowed to a single call type. */
  getCalls<T extends RecordedAudioCall['type']>(
    type: T,
  ): readonly Extract<RecordedAudioCall, { readonly type: T }>[];
  getCalls(): readonly RecordedAudioCall[];
  /** Returns aliases passed to `play()` and `playSprite()` in chronological order. */
  getPlayedAliases(): readonly string[];
  /** Returns currently loaded sound aliases in deterministic sorted order. */
  getLoadedAliases(): readonly string[];
  /** Returns currently active (not yet stopped/finished) playback handles. */
  getActiveHandles(): readonly RecordedAudioPlaybackHandle[];
  /** Returns the active DSP filters currently bound to `channel`. */
  getChannelFilters(channel: AudioBusChannel): readonly AudioChannelFilterOptions[];
  /** Clears the recorded call log without modifying mixer or playback state. */
  clearCalls(): void;
  /** Manually toggles unlock state and notifies `onUnlockChange` subscribers. */
  setUnlocked(unlocked: boolean): void;
  /** Completes all currently active playback handles (firing `onEnd` callbacks). */
  completeAll(): void;
}

/** Options for {@link createRecordingAudioService}. */
export interface RecordingAudioServiceOptions {
  /** Initial unlock state (defaults to `true`). */
  readonly initialUnlocked?: boolean;
}

/**
 * Creates a zero-DOM headless {@link RecordingAudioService} spy for Vitest
 * suites and deterministic simulation/view integration tests.
 */
export function createRecordingAudioService(
  options: RecordingAudioServiceOptions = {},
): RecordingAudioService {
  const calls: RecordedAudioCall[] = [];
  const loadedAliases = new Set<string>();
  const activeHandles = new Set<RecordedAudioPlaybackHandle>();
  const volumes: Record<AudioChannel, number> = {
    master: 1,
    music: 1,
    sfx: 1,
    ui: 1,
    ambient: 1,
    voice: 1,
  };
  const muted: Record<AudioChannel, boolean> = {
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
  const channelFilters: Record<AudioBusChannel, readonly AudioChannelFilterOptions[]> = {
    music: [],
    sfx: [],
    ui: [],
    ambient: [],
    voice: [],
  };
  const unlockListeners = new Set<(unlocked: boolean) => void>();
  let unlocked = options.initialUnlocked ?? true;

  const createHandle = (
    alias: string,
    channel: AudioBusChannel,
    playOptions?: AudioPlayOptions,
  ): RecordedAudioPlaybackHandle => {
    let playing = !paused[channel];
    let isPausedState = paused[channel];
    let progress = 0;
    let ended = false;
    let volume = clampUnit(playOptions?.volume ?? 1);
    let speed =
      playOptions?.speed !== undefined &&
      Number.isFinite(playOptions.speed) &&
      playOptions.speed > 0
        ? playOptions.speed
        : 1;
    let pan =
      playOptions?.pan !== undefined && Number.isFinite(playOptions.pan)
        ? Math.max(-1, Math.min(1, playOptions.pan))
        : 0;
    let lastFadeTo:
      | { readonly volume: number; readonly durationSeconds: number }
      | undefined;
    const endListeners = new Set<() => void>();
    if (playOptions?.onEnd) {
      endListeners.add(playOptions.onEnd);
    }

    const terminate = (finalProgress: number): void => {
      if (ended) {
        return;
      }
      ended = true;
      playing = false;
      isPausedState = false;
      progress = finalProgress;
      activeHandles.delete(handle);
      for (const listener of Array.from(endListeners)) {
        listener();
      }
      endListeners.clear();
    };

    const handle: RecordedAudioPlaybackHandle = {
      alias,
      channel,
      get isPlaying(): boolean {
        return playing;
      },
      get progress(): number {
        return progress;
      },
      get volume(): number {
        return volume;
      },
      get speed(): number {
        return speed;
      },
      get pan(): number {
        return pan;
      },
      get isPaused(): boolean {
        return isPausedState;
      },
      get lastFadeTo() {
        return lastFadeTo;
      },
      stop(): void {
        terminate(progress);
      },
      pause(): void {
        if (!ended) {
          playing = false;
          isPausedState = true;
        }
      },
      resume(): void {
        if (!ended) {
          playing = true;
          isPausedState = false;
        }
      },
      setVolume(nextVolume: number): void {
        if (Number.isFinite(nextVolume)) {
          volume = clampUnit(nextVolume);
        }
      },
      setSpeed(nextSpeed: number): void {
        if (Number.isFinite(nextSpeed) && nextSpeed > 0) {
          speed = nextSpeed;
        }
      },
      setPan(nextPan: number): void {
        if (Number.isFinite(nextPan)) {
          pan = Math.max(-1, Math.min(1, nextPan));
        }
      },
      fadeTo(targetVolume: number, durationSeconds: number): void {
        if (Number.isFinite(targetVolume) && Number.isFinite(durationSeconds)) {
          const clamped = clampUnit(targetVolume);
          volume = clamped;
          lastFadeTo = {
            volume: clamped,
            durationSeconds: Math.max(0, durationSeconds),
          };
        }
      },
      onEnd(listener: () => void): () => void {
        if (ended) {
          return () => {};
        }
        endListeners.add(listener);
        return () => {
          endListeners.delete(listener);
        };
      },
      finish(): void {
        terminate(1);
      },
    };

    if (playOptions?.singleInstance) {
      for (const existing of Array.from(activeHandles)) {
        if (existing.alias === alias) {
          existing.stop();
        }
      }
    }

    activeHandles.add(handle);
    return handle;
  };

  function getCalls<T extends RecordedAudioCall['type']>(
    type: T,
  ): readonly Extract<RecordedAudioCall, { readonly type: T }>[];
  function getCalls(): readonly RecordedAudioCall[];
  function getCalls(
    type?: RecordedAudioCall['type'],
  ): readonly RecordedAudioCall[] {
    if (type === undefined) {
      return [...calls];
    }
    return calls.filter((call) => call.type === type);
  }

  return {
    isHeadless: true,
    calls,
    getCalls,
    getPlayedAliases(): readonly string[] {
      const aliases: string[] = [];
      for (const call of calls) {
        if (call.type === 'play' || call.type === 'playSprite') {
          aliases.push(call.alias);
        }
      }
      return aliases;
    },
    getLoadedAliases(): readonly string[] {
      return Array.from(loadedAliases).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    },
    getActiveHandles(): readonly RecordedAudioPlaybackHandle[] {
      return Array.from(activeHandles);
    },
    getChannelFilters(channel: AudioBusChannel): readonly AudioChannelFilterOptions[] {
      return [...channelFilters[channel]];
    },
    clearCalls(): void {
      calls.length = 0;
    },
    setUnlocked(nextUnlocked: boolean): void {
      const flag = Boolean(nextUnlocked);
      if (unlocked === flag) {
        return;
      }
      unlocked = flag;
      for (const listener of Array.from(unlockListeners)) {
        listener(unlocked);
      }
    },
    completeAll(): void {
      for (const handle of Array.from(activeHandles)) {
        handle.finish();
      }
    },
    load(alias: string, src: string | readonly string[]): Promise<void> {
      loadedAliases.add(alias);
      calls.push({ type: 'load', alias, src });
      return Promise.resolve();
    },
    unload(alias: string): void {
      loadedAliases.delete(alias);
      for (const handle of Array.from(activeHandles)) {
        if (handle.alias === alias) {
          handle.stop();
        }
      }
      calls.push({ type: 'unload', alias });
    },
    play(alias: string, playOptions?: AudioPlayOptions): AudioPlaybackHandle | null {
      const channel: AudioBusChannel = playOptions?.channel ?? 'sfx';
      calls.push({
        type: 'play',
        alias,
        channel,
        ...(playOptions !== undefined ? { options: playOptions } : {}),
      });
      if (!unlocked && !playOptions?.allowWhileLocked) {
        return null;
      }
      return createHandle(alias, channel, playOptions);
    },
    playSprite(
      alias: string,
      sprite: string,
      playOptions?: AudioPlayOptions,
    ): AudioPlaybackHandle | null {
      const channel: AudioBusChannel = playOptions?.channel ?? 'sfx';
      calls.push({
        type: 'playSprite',
        alias,
        sprite,
        channel,
        ...(playOptions !== undefined ? { options: playOptions } : {}),
      });
      if (!unlocked && !playOptions?.allowWhileLocked) {
        return null;
      }
      return createHandle(alias, channel, playOptions);
    },
    stop(alias?: string): void {
      calls.push(alias !== undefined ? { type: 'stop', alias } : { type: 'stop' });
      for (const handle of Array.from(activeHandles)) {
        if (alias === undefined || handle.alias === alias) {
          handle.stop();
        }
      }
    },
    stopChannel(channel: AudioBusChannel): void {
      calls.push({ type: 'stopChannel', channel });
      for (const handle of Array.from(activeHandles)) {
        if (handle.channel === channel) {
          handle.stop();
        }
      }
    },
    pauseChannel(channel: AudioBusChannel): void {
      paused[channel] = true;
      for (const handle of activeHandles) {
        if (handle.channel === channel) {
          handle.pause();
        }
      }
      calls.push({ type: 'pauseChannel', channel });
    },
    resumeChannel(channel: AudioBusChannel): void {
      paused[channel] = false;
      for (const handle of activeHandles) {
        if (handle.channel === channel) {
          handle.resume();
        }
      }
      calls.push({ type: 'resumeChannel', channel });
    },
    isChannelPaused(channel: AudioBusChannel): boolean {
      return paused[channel];
    },
    setVolume(channel: AudioChannel, volume: number): void {
      const clamped = Number.isFinite(volume) ? clampUnit(volume) : volumes[channel];
      volumes[channel] = clamped;
      calls.push({ type: 'setVolume', channel, volume: clamped });
    },
    getVolume(channel: AudioChannel): number {
      return volumes[channel];
    },
    setMuted(channel: AudioChannel, isChannelMuted: boolean): void {
      const flag = Boolean(isChannelMuted);
      muted[channel] = flag;
      calls.push({ type: 'setMuted', channel, muted: flag });
    },
    isMuted(channel: AudioChannel): boolean {
      return muted[channel];
    },
    getMixState(): AudioMixState {
      return {
        volumes: { ...volumes },
        muted: { ...muted },
      };
    },
    applyMixState(state: AudioMixStatePatch): void {
      calls.push({ type: 'applyMixState', state });
      if (state.volumes !== undefined) {
        for (const channel of ALL_AUDIO_CHANNELS) {
          const vol = state.volumes[channel];
          if (vol !== undefined && Number.isFinite(vol)) {
            volumes[channel] = clampUnit(vol);
          }
        }
      }
      if (state.muted !== undefined) {
        for (const channel of ALL_AUDIO_CHANNELS) {
          const isChannelMuted = state.muted[channel];
          if (isChannelMuted !== undefined) {
            muted[channel] = Boolean(isChannelMuted);
          }
        }
      }
    },
    setChannelFilters(
      channel: AudioBusChannel,
      filters: readonly AudioChannelFilterOptions[],
    ): void {
      const copy = [...filters];
      channelFilters[channel] = copy;
      calls.push({ type: 'setChannelFilters', channel, filters: copy });
    },
    clearChannelFilters(channel: AudioBusChannel): void {
      channelFilters[channel] = [];
      calls.push({ type: 'clearChannelFilters', channel });
    },
    isUnlocked(): boolean {
      return unlocked;
    },
    unlock(): Promise<boolean> {
      calls.push({ type: 'unlock' });
      if (!unlocked) {
        unlocked = true;
        for (const listener of Array.from(unlockListeners)) {
          listener(true);
        }
      }
      return Promise.resolve(true);
    },
    onUnlockChange(listener: (isAudioUnlocked: boolean) => void): () => void {
      unlockListeners.add(listener);
      return () => {
        unlockListeners.delete(listener);
      };
    },
    pauseAll(): void {
      calls.push({ type: 'pauseAll' });
      for (const channel of ALL_AUDIO_BUS_CHANNELS) {
        paused[channel] = true;
      }
      for (const handle of activeHandles) {
        handle.pause();
      }
    },
    resumeAll(): void {
      calls.push({ type: 'resumeAll' });
      for (const channel of ALL_AUDIO_BUS_CHANNELS) {
        paused[channel] = false;
      }
      for (const handle of activeHandles) {
        handle.resume();
      }
    },
    dispose(): void {
      calls.push({ type: 'dispose' });
      for (const handle of Array.from(activeHandles)) {
        handle.stop();
      }
      activeHandles.clear();
      loadedAliases.clear();
      unlockListeners.clear();
      for (const channel of ALL_AUDIO_CHANNELS) {
        volumes[channel] = 1;
        muted[channel] = false;
      }
      for (const channel of ALL_AUDIO_BUS_CHANNELS) {
        paused[channel] = false;
        channelFilters[channel] = [];
      }
    },
  };
}

/**
 * Creates a zero-DOM, headless-safe no-op {@link ProceduralSfxService} for
 * Node simulation tests and headless servers.
 */
export function createNoopProceduralSfx(): ProceduralSfxService {
  return {
    isHeadless: true,
    isSupported: false,
    unlock(): Promise<boolean> {
      return Promise.resolve(false);
    },
    playTone(_options: ProceduralToneOptions): boolean {
      return false;
    },
    playNoise(_options: ProceduralNoiseOptions): boolean {
      return false;
    },
    playSequence(_steps: readonly ProceduralSequenceStep[]): boolean {
      return false;
    },
    playPreset(
      _name: ProceduralPresetName,
      _options?: ProceduralPresetOptions,
    ): boolean {
      return false;
    },
    dispose(): void {
      // No owned Web Audio resources in headless mode.
    },
  };
}

interface GlobalWithDesktopBridge {
  readonly broughtDesktop?: unknown;
}

/**
 * Returns the Electron desktop bridge exposed by `brought/electron/preload`
 * when running inside the Brought desktop shell, or `null` in Node/browser
 * environments.
 *
 * Inspects `globalThis` safely without referencing `window` or DOM globals.
 */
export function getDesktopBridge(): BroughtDesktopBridge | null {
  const candidate = (globalThis as GlobalWithDesktopBridge).broughtDesktop;
  if (typeof candidate !== 'object' || candidate === null) {
    return null;
  }
  const bridge = candidate as Partial<BroughtDesktopBridge>;
  if (
    bridge.isDesktop === true &&
    typeof bridge.getWindowMode === 'function' &&
    typeof bridge.setWindowMode === 'function' &&
    typeof bridge.toggleWindowMode === 'function' &&
    typeof bridge.isFocused === 'function' &&
    typeof bridge.quit === 'function' &&
    typeof bridge.onWindowModeChange === 'function'
  ) {
    return bridge as BroughtDesktopBridge;
  }
  return null;
}

/**
 * Returns `true` when running inside the Brought Electron desktop shell,
 * `false` in standalone web browsers or headless Node runtimes.
 */
export function isDesktopRuntime(): boolean {
  return getDesktopBridge() !== null;
}

/**
 * Returns the Steamworks IPC bridge exposed on `window.broughtDesktop.steam`
 * when running inside a Steam-enabled Brought desktop shell, or `undefined`
 * in non-Steam desktop, web browser, or headless Node runtimes.
 *
 * Inspects `globalThis` safely without referencing `window` or DOM globals.
 */
export function getSteamBridge(): BroughtSteamBridge | undefined {
  const desktop = getDesktopBridge();
  const candidate = desktop?.steam;
  if (typeof candidate !== 'object' || candidate === null) {
    return undefined;
  }
  const steam = candidate as Partial<BroughtSteamBridge>;
  if (
    typeof steam.isAvailable === 'function' &&
    typeof steam.getUserInfo === 'function' &&
    typeof steam.isSteamDeck === 'function' &&
    typeof steam.unlockAchievement === 'function' &&
    typeof steam.clearAchievement === 'function' &&
    typeof steam.getAchievement === 'function' &&
    typeof steam.getStatInt === 'function' &&
    typeof steam.setStatInt === 'function' &&
    typeof steam.storeStats === 'function' &&
    typeof steam.setRichPresence === 'function' &&
    typeof steam.cloudIsEnabled === 'function' &&
    typeof steam.cloudReadFile === 'function' &&
    typeof steam.cloudWriteFile === 'function' &&
    typeof steam.cloudDeleteFile === 'function' &&
    typeof steam.cloudListFiles === 'function' &&
    typeof steam.showGamepadTextInput === 'function'
  ) {
    return steam as BroughtSteamBridge;
  }
  return undefined;
}

/**
 * Returns `true` when a valid Steamworks bridge is exposed on the Brought
 * desktop bridge (`getSteamBridge() !== undefined`).
 */
export function isSteamRuntime(): boolean {
  return getSteamBridge() !== undefined;
}
