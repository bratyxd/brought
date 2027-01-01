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
  type BroughtRendererBackend,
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
  const cleaned = (rawScheme ?? DEFAULT_BROUGHT_DESKTOP_CONFIG.scheme)
    .trim()
    .replace(/:+$/, '')
    .toLowerCase();
  if (!/^[a-z][a-z0-9+.-]*$/.test(cleaned)) {
    return DEFAULT_BROUGHT_DESKTOP_CONFIG.scheme;
  }
  return cleaned;
}

/**
 * Validates and normalizes a `BroughtGameConfig` with Brought's canonical defaults:
 * - Fixed 60 Hz simulation step (`targetFps: 60`)
 * - WebGPU-first renderer preference (`['webgpu', 'webgl']`, or `['webgpu']` when `requireWebGpu: true`; never `'canvas'`)
 * - Borderless fullscreen desktop default (`windowMode: 'borderless'`, `F11` toggle to 1280×720 windowed)
 */
export function defineGameConfig(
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

  return {
    id,
    name,
    title,
    appId,
    version: config.version ?? '0.1.0',
    targetFps,
    renderer,
    desktop,
    web: {
      base: config.web?.base ?? './',
      outDir: config.web?.outDir ?? 'dist-web',
    },
  };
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
