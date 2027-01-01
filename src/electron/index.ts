import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { App, BrowserWindow, Display, Input, Screen } from 'electron';
import {
  DEFAULT_BROUGHT_DESKTOP_CONFIG,
  DEFAULT_BROUGHT_RENDERER_CONFIG,
  type BroughtDesktopConfig,
  type BroughtDisplayInfo,
  type BroughtDisplaySelector,
  type BroughtGameConfig,
  type BroughtHubConfig,
  type BroughtLiveOpsConfig,
  type BroughtLoggingConfig,
  type BroughtPowerEvent,
  type BroughtRendererBackend,
  type BroughtSaveConfig,
  type BroughtTuioConfig,
  type BroughtWindowMode,
  type ResolvedBroughtGameConfig,
  type TuioBridgeStatus,
} from '../shared/types.js';

export type { ResolvedBroughtGameConfig } from '../shared/types.js';
import {
  BROUGHT_IPC_CHANNELS,
  isBroughtDisplaySelector,
  isBroughtWindowMode,
} from './channels.js';
import {
  createCrashLogger,
  formatCrashError,
  type CrashLogEntry,
  type CrashLogger,
} from './crash.js';
import {
  createElectronLogManager,
  type ElectronLogManager,
} from './logging.js';
import {
  mountBroughtProtocol,
  normalizeScheme,
  registerBroughtScheme,
  type BroughtProtocolRootResolver,
} from './protocol.js';
import {
  createUserDataStorageManager,
  type UserDataStorageManager,
} from './storage.js';
import {
  createTuioUdpReceiver,
  createTuioWebSocketRelay,
  type TuioUdpReceiver,
  type TuioWebSocketRelay,
} from './tuio.js';
import {
  buildMacOsProductionMenuTemplate,
  clampWindowBoundsToDisplays,
  evaluateBroughtSmokeReport,
  loadPersistedWindowState,
  openExternalIfAllowed,
  savePersistedWindowState,
  type BroughtSmokeProbe,
  type BroughtSmokeReport,
  type BroughtWindowBounds,
} from './window-state.js';

export {
  BROUGHT_IPC_CHANNELS,
  isAllowedExternalUrl,
  isBroughtDisplaySelector,
  isBroughtPowerEvent,
  isBroughtWindowMode,
} from './channels.js';
export {
  createCrashLogger,
  formatCrashError,
  type CrashLogEntry,
  type CrashLogger,
  type CrashLoggerOptions,
} from './crash.js';
export {
  createElectronLogManager,
  createRotatingLineFileLogWriter,
  sanitizeSingleLogLine,
  type ElectronLogManager,
  type ElectronLogManagerOptions,
  type RotatingLineFileLogWriter,
  type RotatingLineFileLogWriterOptions,
} from './logging.js';
export {
  extractSchemeHostname,
  getMimeTypeForPath,
  mountBroughtProtocol,
  normalizeScheme,
  registerBroughtScheme,
  resolveSchemeFilePath,
  type BroughtProtocolRootResolver,
  type MountBroughtProtocolOptions,
} from './protocol.js';
export {
  createUserDataStorageManager,
  validateStorageKey,
  type UserDataStorageManager,
  type UserDataStorageManagerOptions,
} from './storage.js';
export {
  createTuioUdpReceiver,
  createTuioUdpSender,
  createTuioWebSocketRelay,
  type SendTuio2DCurOptions,
  type TuioUdpBindInfo,
  type TuioUdpReceiver,
  type TuioUdpReceiverOptions,
  type TuioUdpSender,
  type TuioUdpSenderOptions,
  type TuioWebSocketRelay,
  type TuioWebSocketRelayInfo,
  type TuioWebSocketRelayOptions,
} from './tuio.js';
export {
  buildMacOsProductionMenuTemplate,
  clampWindowBoundsToDisplays,
  evaluateBroughtSmokeReport,
  loadPersistedWindowState,
  openExternalIfAllowed,
  savePersistedWindowState,
  type BroughtSmokeProbe,
  type BroughtSmokeReport,
  type BroughtWindowBounds,
  type ClampWindowBoundsOptions,
  type DisplayBoundsLike,
  type PersistedWindowState,
} from './window-state.js';

/**
 * Diagnostics returned by {@link configureWebGpuForElectron}.
 */
export interface WebGpuElectronConfigResult {
  readonly webgpuEnabled: true;
  readonly linuxVulkan: boolean;
  readonly unsafeWebGpu: boolean;
  readonly swiftShader: boolean;
  readonly autoplayNoUserGesture: boolean;
  readonly appliedSwitches: readonly string[];
}

/**
 * Optional Electron `crashReporter.start(...)` configuration.
 */
export interface BroughtCrashReporterOptions {
  readonly submitURL?: string;
  readonly uploadToServer?: boolean;
  readonly productName?: string;
  readonly companyName?: string;
  readonly extra?: Readonly<Record<string, string>>;
}

/**
 * Lifecycle context passed to {@link CreateBroughtDesktopAppOptions} hooks.
 */
export interface BroughtDesktopLifecycleContext {
  readonly app: App;
  readonly config: ResolvedBroughtGameConfig;
  readonly scheme: string;
  readonly webgpu: WebGpuElectronConfigResult;
  getWindow(): BrowserWindow | null;
  getTuioReceiver(): TuioUdpReceiver | null;
  getTuioWebSocketRelay(): TuioWebSocketRelay | null;
  sendHubMessage(channel: string, payload?: unknown): void;
}

/**
 * Optional overrides and composition hooks passed to {@link createBroughtDesktopApp}.
 */
export interface CreateBroughtDesktopAppOptions {
  /** Project root directory (used to resolve `dist-web/` and relative icon paths). */
  readonly projectDir?: string;
  /** Explicit absolute path to the built static web bundle (`dist-web/`). */
  readonly distWebDir?: string;
  /** Explicit path to the sandboxed preload bundle (`preload.cjs`). */
  readonly preloadPath?: string;
  /** Override dev server URL (defaults to `process.env.BROUGHT_DEV_URL`). */
  readonly devUrl?: string;
  /** Initial URL override (defaults to `devUrl ?? '${scheme}://app/index.html'`). */
  readonly startUrl?: string;
  /** Platform override for testing. Defaults to `process.platform`. */
  readonly platform?: NodeJS.Platform;
  /**
   * Optional multi-host resolver for `brought://<host>/...` routing
   * (overrides single-directory `distWebDir` hosting with per-host path jailing).
   */
  readonly protocolResolver?: BroughtProtocolRootResolver;
  /** Optional Electron `crashReporter.start(...)` configuration. */
  readonly crashReporter?: BroughtCrashReporterOptions;
  /** Optional callback invoked whenever a structured crash/GPU-loss event is recorded. */
  readonly onCrash?: (entry: CrashLogEntry) => void;
  /** Maximum crash log file size in bytes before rotation. Defaults to 512 KiB. */
  readonly maxCrashLogBytes?: number;
  /** Maximum rotated crash log files retained under `userData/logs/`. Defaults to 5. */
  readonly maxCrashLogFiles?: number;
  /**
   * Synchronous hook invoked BEFORE `app.whenReady()` (right after WebGPU switches
   * and privileged scheme registration). Ideal for extra Chromium switches or custom schemes.
   */
  readonly onBeforeReady?: (context: BroughtDesktopLifecycleContext) => void;
  /**
   * Hook invoked AFTER `app.whenReady()` and window creation/loading.
   * Ideal for registering custom IPC handlers, sidecars, or multi-game hub controllers.
   */
  readonly onReady?: (
    win: BrowserWindow,
    context: BroughtDesktopLifecycleContext,
  ) => Promise<void> | void;
  /**
   * Hook invoked during `app.on('will-quit')` for clean teardown of child processes or sensors.
   */
  readonly onWillQuit?: (context: BroughtDesktopLifecycleContext) => Promise<void> | void;
  /**
   * Optional handler for renderer `window.broughtDesktop.hub.invoke(channel, payload)` calls.
   */
  readonly onHubInvoke?: (
    channel: string,
    payload: unknown,
    context: BroughtDesktopLifecycleContext,
  ) => unknown;
  /**
   * Optional listener for renderer `window.broughtDesktop.hub.send(channel, payload)` calls.
   */
  readonly onHubMessage?: (
    channel: string,
    payload: unknown,
    context: BroughtDesktopLifecycleContext,
  ) => void;
}

/**
 * Handle returned by {@link createBroughtDesktopApp}.
 */
export interface BroughtDesktopAppHandle {
  readonly config: ResolvedBroughtGameConfig;
  readonly scheme: string;
  readonly webgpu: WebGpuElectronConfigResult;
  readonly ready: Promise<BrowserWindow>;
  getWindow(): BrowserWindow | null;
  getWindowMode(): BroughtWindowMode;
  setWindowMode(mode: BroughtWindowMode): BroughtWindowMode;
  toggleWindowMode(): BroughtWindowMode;
  setCursorVisible(visible: boolean): Promise<boolean>;
  getDisplays(): readonly BroughtDisplayInfo[];
  moveToDisplay(selector: BroughtDisplaySelector): Promise<BroughtDisplayInfo | null>;
  getTuioReceiver(): TuioUdpReceiver | null;
  getTuioWebSocketRelay(): TuioWebSocketRelay | null;
  sendHubMessage(channel: string, payload?: unknown): void;
}

/** Minimal Electron `Display` shape used by {@link resolveTargetDisplay} and {@link listBroughtDisplays}. */
export type BroughtElectronDisplayLike = Pick<
  Display,
  'id' | 'bounds' | 'workArea' | 'scaleFactor' | 'rotation'
> & {
  readonly label?: string;
  readonly displayFrequency?: number;
};

/** Minimal Electron `Screen` shape accepted by {@link resolveTargetDisplay} and {@link listBroughtDisplays}. */
export interface BroughtElectronScreenLike {
  getPrimaryDisplay(): BroughtElectronDisplayLike;
  getAllDisplays(): readonly BroughtElectronDisplayLike[];
}

const HIDE_CURSOR_CSS = 'html, body, * { cursor: none !important; }';

const POWER_EVENTS: readonly BroughtPowerEvent[] = [
  'suspend',
  'resume',
  'lock-screen',
  'unlock-screen',
];

function loadElectronModule(): typeof import('electron') {
  const require = createRequire(import.meta.url);
  return require('electron') as typeof import('electron');
}

function mergeCommandLineFeature(app: Pick<App, 'commandLine'>, feature: string): void {
  const existing = app.commandLine.getSwitchValue('enable-features');
  if (!existing) {
    app.commandLine.appendSwitch('enable-features', feature);
    return;
  }
  const parts = existing
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (!parts.includes(feature)) {
    parts.push(feature);
    app.commandLine.appendSwitch('enable-features', parts.join(','));
  }
}

function appendParsedChromiumSwitch(
  app: Pick<App, 'commandLine'>,
  rawSwitch: string,
): string | null {
  const trimmed = rawSwitch.trim().replace(/^--+/, '');
  if (trimmed.length === 0) {
    return null;
  }
  const eqIndex = trimmed.indexOf('=');
  if (eqIndex !== -1) {
    const name = trimmed.slice(0, eqIndex).trim();
    const value = trimmed.slice(eqIndex + 1).trim();
    if (name.length === 0) {
      return null;
    }
    app.commandLine.appendSwitch(name, value);
    return `${name}=${value}`;
  }
  app.commandLine.appendSwitch(trimmed);
  return trimmed;
}

/**
 * Resolves the target Electron `Display` for a given {@link BroughtDisplaySelector}:
 * - `'primary'` (or omitted): OS primary display.
 * - `'external'`: First non-primary display (falls back to primary if only one monitor is attached).
 * - Non-negative integer `< displays.length`: 0-based index into `screen.getAllDisplays()`.
 * - Any other integer: matches `display.id` (falling back to primary if unmatched).
 */
export function resolveTargetDisplay<D extends BroughtElectronDisplayLike = Display>(
  screen: Pick<Screen, 'getPrimaryDisplay' | 'getAllDisplays'> | BroughtElectronScreenLike,
  selector: BroughtDisplaySelector = 'primary',
): D {
  const primary = screen.getPrimaryDisplay() as D;
  const displays = screen.getAllDisplays() as readonly D[];

  if (selector === 'primary') {
    return primary;
  }

  if (selector === 'external') {
    const external = displays.find((display) => display.id !== primary.id);
    return external ?? primary;
  }

  if (typeof selector === 'number' && Number.isSafeInteger(selector)) {
    if (selector >= 0 && selector < displays.length) {
      return displays[selector]!;
    }
    const byId = displays.find((display) => display.id === selector);
    if (byId) {
      return byId;
    }
  }

  return primary;
}

/**
 * Converts Electron's `screen.getAllDisplays()` into plain serializable {@link BroughtDisplayInfo} entries.
 */
export function listBroughtDisplays(
  screen: Pick<Screen, 'getPrimaryDisplay' | 'getAllDisplays'> | BroughtElectronScreenLike,
): readonly BroughtDisplayInfo[] {
  const primaryId = screen.getPrimaryDisplay().id;
  return screen.getAllDisplays().map((display, index) => ({
    id: display.id,
    index,
    label: typeof display.label === 'string' ? display.label : '',
    primary: display.id === primaryId,
    bounds: {
      x: display.bounds.x,
      y: display.bounds.y,
      width: display.bounds.width,
      height: display.bounds.height,
    },
    workArea: {
      x: display.workArea.x,
      y: display.workArea.y,
      width: display.workArea.width,
      height: display.workArea.height,
    },
    scaleFactor: display.scaleFactor,
    rotation: display.rotation,
    ...(typeof display.displayFrequency === 'number' && Number.isFinite(display.displayFrequency)
      ? { displayFrequency: display.displayFrequency }
      : {}),
  }));
}

/**
 * Always enables WebGPU (and configured autoplay/kiosk Chromium switches) on Electron
 * before `app.whenReady()`.
 *
 * VSync stays enabled by default (never appends `--disable-gpu-vsync` or
 * `--disable-frame-rate-limit`).
 */
export function configureWebGpuForElectron(
  app: Pick<App, 'disableDomainBlockingFor3DAPIs' | 'commandLine'>,
  desktopConfig?: BroughtDesktopConfig,
  platform: NodeJS.Platform = process.platform,
): WebGpuElectronConfigResult {
  app.disableDomainBlockingFor3DAPIs();

  let linuxVulkan = false;
  if (platform === 'linux') {
    mergeCommandLineFeature(app, 'Vulkan');
    app.commandLine.appendSwitch('ozone-platform-hint', 'auto');
    linuxVulkan = true;
  }

  const unsafeWebGpu =
    desktopConfig?.webgpuUnsafe === true || process.env.BROUGHT_UNSAFE_WEBGPU === '1';
  if (unsafeWebGpu) {
    app.commandLine.appendSwitch('enable-unsafe-webgpu');
    app.commandLine.appendSwitch('ignore-gpu-blocklist');
  }

  const swiftShader = process.env.BROUGHT_SWIFTSHADER === '1';
  if (swiftShader) {
    app.commandLine.appendSwitch('enable-unsafe-swiftshader');
  }

  const autoplayNoUserGesture = desktopConfig?.autoplayPolicy === 'no-user-gesture-required';
  if (autoplayNoUserGesture) {
    app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
  }

  const appliedSwitches: string[] = [];
  if (desktopConfig?.chromiumSwitches) {
    for (const rawSwitch of desktopConfig.chromiumSwitches) {
      const applied = appendParsedChromiumSwitch(app, rawSwitch);
      if (applied !== null) {
        appliedSwitches.push(applied);
      }
    }
  }

  return {
    webgpuEnabled: true,
    linuxVulkan,
    unsafeWebGpu,
    swiftShader,
    autoplayNoUserGesture,
    appliedSwitches,
  };
}

function normalizeTuioConfig(
  tuio: BroughtTuioConfig | undefined,
): BroughtTuioConfig | undefined {
  if (tuio === undefined) {
    return undefined;
  }
  return {
    enabled: tuio.enabled ?? false,
    udpPort: tuio.udpPort ?? 3333,
    udpHost: tuio.udpHost ?? '0.0.0.0',
    ...(tuio.wsPort !== undefined ? { wsPort: tuio.wsPort } : {}),
    ...(tuio.wsHost !== undefined ? { wsHost: tuio.wsHost } : {}),
  };
}

function normalizeHubConfig(
  hub: BroughtHubConfig | undefined,
): BroughtHubConfig | undefined {
  if (hub === undefined) {
    return undefined;
  }
  return {
    enabled: hub.enabled ?? false,
    ...(hub.allowedChannels !== undefined
      ? { allowedChannels: [...hub.allowedChannels] }
      : {}),
  };
}

function cloneLoggingConfig(
  logging: BroughtLoggingConfig | undefined,
): BroughtLoggingConfig | undefined {
  if (logging === undefined) {
    return undefined;
  }
  return {
    ...(logging.level !== undefined ? { level: logging.level } : {}),
    ...(logging.maxEntries !== undefined ? { maxEntries: logging.maxEntries } : {}),
    ...(logging.maxFileLines !== undefined ? { maxFileLines: logging.maxFileLines } : {}),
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
    ...(save.backupOnWrite !== undefined ? { backupOnWrite: save.backupOnWrite } : {}),
  };
}

function cloneLiveOpsConfig(
  liveops: BroughtLiveOpsConfig | undefined,
): BroughtLiveOpsConfig | undefined {
  if (liveops === undefined) {
    return undefined;
  }
  return {
    ...(liveops.enabled !== undefined ? { enabled: liveops.enabled } : {}),
    ...(liveops.storageKey !== undefined ? { storageKey: liveops.storageKey } : {}),
    ...(liveops.remoteConfigUrl !== undefined
      ? { remoteConfigUrl: liveops.remoteConfigUrl }
      : {}),
    ...(liveops.syncIntervalMs !== undefined
      ? { syncIntervalMs: liveops.syncIntervalMs }
      : {}),
  };
}

/**
 * Normalizes a partial {@link BroughtGameConfig} by merging Brought's canonical
 * WebGPU-first renderer and borderless-fullscreen desktop defaults.
 *
 * Produces the exact same {@link ResolvedBroughtGameConfig} shape and normalized
 * semantics as `defineGameConfig` in `brought/core` (filtering `'canvas'`,
 * deduplicating `preference`, normalizing `scheme`, syncing `webgpuRequiredOnDesktop`,
 * and populating `web`).
 */
export function resolveBroughtGameConfig(gameConfig: BroughtGameConfig): ResolvedBroughtGameConfig {
  const id = gameConfig.id?.trim() || 'brought-game';
  const name = gameConfig.name?.trim() || id;
  const targetFps = gameConfig.targetFps ?? 60;
  if (!Number.isSafeInteger(targetFps) || targetFps <= 0) {
    throw new RangeError(
      `BroughtGameConfig.targetFps must be a positive whole number, received ${String(targetFps)}.`,
    );
  }

  const requireWebGpu =
    gameConfig.renderer?.requireWebGpu ?? DEFAULT_BROUGHT_RENDERER_CONFIG.requireWebGpu;
  const filteredPreference: readonly BroughtRendererBackend[] = requireWebGpu
    ? ['webgpu']
    : gameConfig.renderer?.preference !== undefined
      ? gameConfig.renderer.preference.filter(
          (backend, index, list): backend is BroughtRendererBackend =>
            (backend === 'webgpu' || backend === 'webgl') && list.indexOf(backend) === index,
        )
      : [...DEFAULT_BROUGHT_RENDERER_CONFIG.preference];
  const preference =
    filteredPreference.length > 0
      ? filteredPreference
      : [...DEFAULT_BROUGHT_RENDERER_CONFIG.preference];

  const webgpuRequiredOnDesktop =
    gameConfig.renderer?.webgpuRequiredOnDesktop ??
    gameConfig.desktop?.webgpuRequiredOnDesktop ??
    DEFAULT_BROUGHT_RENDERER_CONFIG.webgpuRequiredOnDesktop;

  const renderer: ResolvedBroughtGameConfig['renderer'] = {
    preference,
    webgpuRequiredOnDesktop,
    requireWebGpu,
    antialias: gameConfig.renderer?.antialias ?? DEFAULT_BROUGHT_RENDERER_CONFIG.antialias,
    autoDensity: gameConfig.renderer?.autoDensity ?? DEFAULT_BROUGHT_RENDERER_CONFIG.autoDensity,
    backgroundColor:
      gameConfig.renderer?.backgroundColor ?? DEFAULT_BROUGHT_RENDERER_CONFIG.backgroundColor,
    powerPreference:
      gameConfig.renderer?.powerPreference ?? DEFAULT_BROUGHT_RENDERER_CONFIG.powerPreference,
    ...(gameConfig.renderer?.resolution !== undefined
      ? { resolution: gameConfig.renderer.resolution }
      : {}),
  };

  const title = gameConfig.desktop?.title ?? name;
  const appId =
    gameConfig.desktop?.appId ?? `com.brought.${id.replace(/[^a-zA-Z0-9.-]/g, '-')}`;
  const tuio = normalizeTuioConfig(gameConfig.desktop?.tuio);
  const hub = normalizeHubConfig(gameConfig.desktop?.hub);

  const desktop: ResolvedBroughtGameConfig['desktop'] = {
    ...DEFAULT_BROUGHT_DESKTOP_CONFIG,
    ...gameConfig.desktop,
    title,
    appId,
    scheme: normalizeScheme(gameConfig.desktop?.scheme ?? DEFAULT_BROUGHT_DESKTOP_CONFIG.scheme),
    webgpuRequiredOnDesktop,
    chromiumSwitches: [
      ...(gameConfig.desktop?.chromiumSwitches ??
        DEFAULT_BROUGHT_DESKTOP_CONFIG.chromiumSwitches),
    ],
    allowedPermissions: [
      ...(gameConfig.desktop?.allowedPermissions ??
        DEFAULT_BROUGHT_DESKTOP_CONFIG.allowedPermissions),
    ],
    ...(tuio !== undefined ? { tuio } : {}),
    ...(hub !== undefined ? { hub } : {}),
  };

  const logging = cloneLoggingConfig(gameConfig.logging);
  const save = cloneSaveConfig(gameConfig.save);
  const liveops = cloneLiveOpsConfig(gameConfig.liveops);

  return {
    id,
    name,
    title,
    appId,
    version: gameConfig.version ?? '0.1.0',
    targetFps,
    renderer,
    desktop,
    web: {
      base: gameConfig.web?.base ?? './',
      outDir: gameConfig.web?.outDir ?? 'dist-web',
    },
    ...(logging !== undefined ? { logging } : {}),
    ...(save !== undefined ? { save } : {}),
    ...(liveops !== undefined ? { liveops } : {}),
  };
}

/**
 * Loads `brought.config.json` from `projectDir` (falling back to `package.json` metadata
 * when absent) and merges it with Brought's canonical renderer & desktop defaults.
 */
export function loadBroughtGameConfig(projectDir: string): ResolvedBroughtGameConfig {
  const resolvedDir = path.resolve(projectDir);
  const configPath = path.join(resolvedDir, 'brought.config.json');

  let rawConfig: Partial<BroughtGameConfig> = {};
  if (existsSync(configPath)) {
    const parsed = JSON.parse(readFileSync(configPath, 'utf8')) as unknown;
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new Error(`Invalid brought.config.json at ${configPath}: expected a JSON object.`);
    }
    rawConfig = parsed as Partial<BroughtGameConfig>;
  }

  let pkgName: string | undefined;
  let pkgVersion: string | undefined;
  const pkgPath = path.join(resolvedDir, 'package.json');
  if (existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as Record<string, unknown>;
      if (typeof pkg.name === 'string') {
        pkgName = pkg.name;
      }
      if (typeof pkg.version === 'string') {
        pkgVersion = pkg.version;
      }
    } catch {
      // Ignore unreadable package.json fallback.
    }
  }

  const fallbackId = (pkgName ?? path.basename(resolvedDir)).replace(/^@[^/]+\//, '');

  return resolveBroughtGameConfig({
    ...rawConfig,
    id: rawConfig.id ?? fallbackId,
    name: rawConfig.name ?? rawConfig.desktop?.title ?? fallbackId,
    version: rawConfig.version ?? pkgVersion ?? '0.1.0',
  });
}

function resolveDefaultPreloadPath(): string {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const siblingPreload = path.resolve(currentDir, 'preload.cjs');
  if (existsSync(siblingPreload)) {
    return siblingPreload;
  }
  const distPreload = path.resolve(currentDir, '../../dist/electron/preload.cjs');
  if (existsSync(distPreload)) {
    return distPreload;
  }
  return siblingPreload;
}

function matchesToggleShortcut(input: Input, shortcut: string | false): boolean {
  if (shortcut === false || !shortcut.trim()) {
    return false;
  }
  if (input.type !== 'keyDown' || input.isAutoRepeat) {
    return false;
  }
  const parts = shortcut
    .split('+')
    .map((part) => part.trim().toLowerCase())
    .filter((part) => part.length > 0);
  if (parts.length === 0) {
    return false;
  }

  const expectedKey = parts[parts.length - 1]!;
  const wantAlt = parts.includes('alt');
  const wantCtrl = parts.includes('ctrl') || parts.includes('control');
  const wantShift = parts.includes('shift');
  const wantMeta = parts.includes('meta') || parts.includes('cmd') || parts.includes('command');

  return (
    input.key.toLowerCase() === expectedKey &&
    input.alt === wantAlt &&
    input.control === wantCtrl &&
    input.shift === wantShift &&
    input.meta === wantMeta
  );
}

function isAllowedNavigationUrl(targetUrl: string, scheme: string, devUrl?: string): boolean {
  try {
    const parsed = new URL(targetUrl);
    if (parsed.protocol === `${scheme}:`) {
      return true;
    }
    if (devUrl) {
      const devParsed = new URL(devUrl);
      if (parsed.origin === devParsed.origin) {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

function parseSmokeDelayMs(): number | null {
  const raw = process.env.BROUGHT_SMOKE_MS;
  if (raw === undefined || raw.trim() === '') {
    return null;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return null;
  }
  return Math.floor(parsed);
}

function createDisabledTuioStatus(): TuioBridgeStatus {
  return {
    enabled: false,
    listening: false,
    udpPort: null,
    udpHost: null,
    wsPort: null,
    packetsReceived: 0,
    framesEmitted: 0,
    activeCursors: 0,
    lastFrameAt: null,
  };
}

/**
 * Bootstraps the security-hardened, WebGPU-first Brought Electron desktop shell.
 *
 * Defaults & capabilities:
 * - WebGPU & configured Chromium/autoplay switches always enabled before `app.whenReady()`
 *   via {@link configureWebGpuForElectron} (VSync stays on by default).
 * - Privileged secure `${scheme}://` protocol registered via {@link registerBroughtScheme}
 *   (supports single-game `distWebDir` OR multi-game `protocolResolver`).
 * - Production crash & GPU-loss handling (`uncaughtException`, `unhandledRejection`,
 *   `render-process-gone`, `child-process-gone`, `did-fail-load`, optional `crashReporter`)
 *   with rotating NDJSON logs under `userData/logs/crash.log`.
 * - Sandboxed atomic `userData` storage IPC (`window.broughtDesktop.storage`),
 *   persisted window state with multi-monitor clamping, single-instance lock,
 *   Windows AppUserModelId, minimal production macOS menu, focus/powerMonitor push
 *   events, allowlisted `openExternal`, configurable `backgroundThrottling` &
 *   `allowedPermissions`, dev-only `F12` DevTools toggle, multi-display targeting,
 *   cursor visibility, TUIO 1.1 UDP/WS bridge, and generic hub IPC.
 */
export function createBroughtDesktopApp(
  gameConfig: BroughtGameConfig,
  opts: CreateBroughtDesktopAppOptions = {},
): BroughtDesktopAppHandle {
  const electron = loadElectronModule();
  const {
    app,
    BrowserWindow: ElectronBrowserWindow,
    crashReporter,
    ipcMain,
    Menu,
    powerMonitor,
    screen,
    session,
    shell,
  } = electron;

  const config = resolveBroughtGameConfig(gameConfig);
  const { desktop } = config;
  const scheme = desktop.scheme;
  const platform = opts.platform ?? process.platform;
  const devUrl = opts.devUrl ?? process.env.BROUGHT_DEV_URL;
  const smokeMs = parseSmokeDelayMs();
  const envDevTools = process.env.BROUGHT_DEVTOOLS === '1';
  const isDevMode = Boolean(devUrl) || desktop.devTools || envDevTools;

  // 1. Optional crash reporter & Windows taskbar AppUserModelId before ready.
  if (opts.crashReporter && crashReporter && typeof crashReporter.start === 'function') {
    crashReporter.start({
      productName: opts.crashReporter.productName ?? desktop.title,
      companyName: opts.crashReporter.companyName ?? desktop.appId,
      submitURL: opts.crashReporter.submitURL ?? '',
      uploadToServer: opts.crashReporter.uploadToServer ?? Boolean(opts.crashReporter.submitURL),
      ...(opts.crashReporter.extra ? { extra: { ...opts.crashReporter.extra } } : {}),
    });
  }

  if (platform === 'win32' && typeof app.setAppUserModelId === 'function') {
    app.setAppUserModelId(desktop.appId);
  }

  // 2. Always enable WebGPU, autoplay/custom switches & register secure scheme BEFORE app.whenReady().
  const webgpu = configureWebGpuForElectron(app, desktop, platform);
  registerBroughtScheme(scheme, electron.protocol);

  let mainWindow: BrowserWindow | null = null;
  let tuioReceiver: TuioUdpReceiver | null = null;
  let tuioWsRelay: TuioWebSocketRelay | null = null;
  let currentMode: BroughtWindowMode = desktop.windowMode;
  let cursorVisible = !desktop.hideCursor;
  let cursorCssKey: string | null = null;
  let crashLogger: CrashLogger | null = null;
  let logManager: ElectronLogManager | null = null;
  let storageManager: UserDataStorageManager | null = null;
  let activeSmokeErrors: string[] | null = null;
  let windowStateSaveTimer: ReturnType<typeof setTimeout> | null = null;

  const preferredFullscreenMode: BroughtWindowMode =
    desktop.windowMode === 'fullscreen' ? 'fullscreen' : 'borderless';
  let windowedBounds: { width: number; height: number; x?: number; y?: number } = {
    width: desktop.width,
    height: desktop.height,
  };

  const getUserDataDir = (): string => {
    try {
      return app.getPath('userData');
    } catch {
      return path.resolve(opts.projectDir ?? process.cwd(), '.brought-userdata');
    }
  };

  const useExternalCrashRotation =
    opts.maxCrashLogBytes !== undefined || opts.maxCrashLogFiles !== undefined;

  const getCrashLogger = (): CrashLogger => {
    if (crashLogger === null) {
      crashLogger = createCrashLogger(path.join(getUserDataDir(), 'logs'), {
        maxBytes: opts.maxCrashLogBytes,
        maxFiles: opts.maxCrashLogFiles,
      });
    }
    return crashLogger;
  };

  const getLogManager = (): ElectronLogManager => {
    if (logManager === null) {
      logManager = createElectronLogManager(getUserDataDir(), {
        engineMaxLines: config.logging?.maxFileLines,
        crashMaxLines: config.logging?.crashLogMaxLines,
        manageCrashLog: !useExternalCrashRotation,
        openDir: async (dirPath) => {
          const result = await shell.openPath(dirPath);
          return result === '';
        },
      });
    }
    return logManager;
  };

  const getStorageManager = (): UserDataStorageManager => {
    if (storageManager === null) {
      storageManager = createUserDataStorageManager(path.join(getUserDataDir(), 'storage'), {
        openDir: async (dirPath) => {
          const result = await shell.openPath(dirPath);
          return result === '';
        },
      });
    }
    return storageManager;
  };

  const getWindowStatePath = (): string => path.join(getUserDataDir(), 'window-state.json');

  const persistWindowStateNow = (): void => {
    if (!desktop.persistWindowState || smokeMs !== null || desktop.kiosk) {
      return;
    }
    if (windowStateSaveTimer !== null) {
      clearTimeout(windowStateSaveTimer);
      windowStateSaveTimer = null;
    }
    const bounds: BroughtWindowBounds = {
      x: windowedBounds.x ?? 0,
      y: windowedBounds.y ?? 0,
      width: windowedBounds.width,
      height: windowedBounds.height,
    };
    savePersistedWindowState(getWindowStatePath(), {
      mode: currentMode,
      bounds,
    });
  };

  const schedulePersistWindowState = (): void => {
    if (!desktop.persistWindowState || smokeMs !== null || desktop.kiosk) {
      return;
    }
    if (windowStateSaveTimer !== null) {
      clearTimeout(windowStateSaveTimer);
    }
    windowStateSaveTimer = setTimeout(() => {
      windowStateSaveTimer = null;
      persistWindowStateNow();
    }, 250);
  };

  const recordCrash = (entry: CrashLogEntry, smokeLabel?: string): void => {
    if (useExternalCrashRotation) {
      getCrashLogger().log(entry);
    } else {
      getLogManager().recordCrash(entry);
    }
    try {
      opts.onCrash?.(entry);
    } catch {
      // Never let user crash hook throw recursively.
    }
    if (activeSmokeErrors !== null && smokeLabel !== undefined) {
      activeSmokeErrors.push(smokeLabel);
    }
  };

  // 3. Wire production process-level crash & GPU-loss handlers ALWAYS (not only in smoke mode).
  const onUncaughtException = (err: Error): void => {
    const formatted = formatCrashError(err);
    recordCrash(
      { kind: 'uncaughtException', ...formatted },
      `uncaughtException: ${formatted.message}`,
    );
  };
  const onUnhandledRejection = (reason: unknown): void => {
    const formatted = formatCrashError(reason);
    recordCrash(
      { kind: 'unhandledRejection', ...formatted },
      `unhandledRejection: ${formatted.message}`,
    );
  };
  process.on('uncaughtException', onUncaughtException);
  process.on('unhandledRejection', onUnhandledRejection);

  app.on('child-process-gone', (_event, details) => {
    const message = `${details.type} process gone: ${details.reason} (exitCode=${details.exitCode})`;
    recordCrash(
      {
        kind: 'child-process-gone',
        message,
        details: {
          type: details.type,
          reason: details.reason,
          exitCode: details.exitCode,
          serviceName: details.serviceName ?? null,
          name: details.name ?? null,
        },
      },
      details.reason !== 'clean-exit' ? `child-process-gone: ${message}` : undefined,
    );
  });

  // 4. Single-instance lock (guarded by desktop.singleInstance; skipped in smoke mode).
  if (desktop.singleInstance && smokeMs === null && typeof app.requestSingleInstanceLock === 'function') {
    const hasLock = app.requestSingleInstanceLock();
    if (!hasLock) {
      app.quit();
      return {
        config,
        scheme,
        webgpu,
        ready: new Promise<BrowserWindow>(() => {
          // Secondary instance exits immediately.
        }),
        getWindow: () => null,
        getWindowMode: () => currentMode,
        setWindowMode: () => currentMode,
        toggleWindowMode: () => currentMode,
        setCursorVisible: async () => cursorVisible,
        getDisplays: () => [],
        moveToDisplay: async () => null,
        getTuioReceiver: () => null,
        getTuioWebSocketRelay: () => null,
        sendHubMessage: () => {},
      };
    }

    app.on('second-instance', () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        if (mainWindow.isMinimized()) {
          mainWindow.restore();
        }
        mainWindow.show();
        mainWindow.focus();
      }
    });
  }

  const sendHubMessage = (channel: string, payload?: unknown): void => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send(BROUGHT_IPC_CHANNELS.hubMessage, {
        channel,
        payload,
      });
    }
  };

  const lifecycleContext: BroughtDesktopLifecycleContext = {
    app,
    config,
    scheme,
    webgpu,
    getWindow: () => mainWindow,
    getTuioReceiver: () => tuioReceiver,
    getTuioWebSocketRelay: () => tuioWsRelay,
    sendHubMessage,
  };

  opts.onBeforeReady?.(lifecycleContext);

  const notifyWindowMode = (win: BrowserWindow, mode: BroughtWindowMode): void => {
    if (!win.isDestroyed()) {
      win.webContents.send(BROUGHT_IPC_CHANNELS.windowModeChanged, mode);
    }
  };

  const notifyFocusChange = (win: BrowserWindow, focused: boolean): void => {
    if (!win.isDestroyed()) {
      win.webContents.send(BROUGHT_IPC_CHANNELS.focusChanged, focused);
    }
  };

  const applyCursorVisibility = async (
    win: BrowserWindow | null,
    visible: boolean,
  ): Promise<boolean> => {
    cursorVisible = Boolean(visible);
    if (!win || win.isDestroyed()) {
      return cursorVisible;
    }

    if (!cursorVisible) {
      if (cursorCssKey === null) {
        cursorCssKey = await win.webContents.insertCSS(HIDE_CURSOR_CSS);
      }
    } else if (cursorCssKey !== null) {
      const key = cursorCssKey;
      cursorCssKey = null;
      try {
        await win.webContents.removeInsertedCSS(key);
      } catch {
        // Ignore if page navigated away and invalidated the CSS key.
      }
    }
    return cursorVisible;
  };

  const applyWindowMode = (win: BrowserWindow, mode: BroughtWindowMode): BroughtWindowMode => {
    if (win.isDestroyed()) {
      return currentMode;
    }

    if (mode === 'borderless') {
      if (platform === 'darwin') {
        if (win.isFullScreen()) {
          win.setFullScreen(false);
        }
        win.setSimpleFullScreen(true);
      } else {
        win.setMenuBarVisibility(false);
        win.setFullScreen(true);
      }
      currentMode = 'borderless';
    } else if (mode === 'fullscreen') {
      if (platform === 'darwin' && win.isSimpleFullScreen()) {
        win.setSimpleFullScreen(false);
      }
      if (platform !== 'darwin') {
        win.setMenuBarVisibility(false);
      }
      win.setFullScreen(true);
      currentMode = 'fullscreen';
    } else {
      if (win.isKiosk()) {
        win.setKiosk(false);
      }
      if (platform === 'darwin' && win.isSimpleFullScreen()) {
        win.setSimpleFullScreen(false);
      }
      if (win.isFullScreen()) {
        win.setFullScreen(false);
      }
      win.setResizable(desktop.resizable);
      if (windowedBounds.x !== undefined && windowedBounds.y !== undefined) {
        const clamped = clampWindowBoundsToDisplays(
          {
            x: windowedBounds.x,
            y: windowedBounds.y,
            width: windowedBounds.width,
            height: windowedBounds.height,
          },
          listBroughtDisplays(screen),
          {
            minWidth: desktop.minWidth,
            minHeight: desktop.minHeight,
            fallbackDisplay: resolveTargetDisplay(screen, desktop.display),
          },
        );
        windowedBounds = clamped;
        win.setBounds(clamped);
      } else {
        win.setSize(windowedBounds.width, windowedBounds.height);
        win.center();
      }
      currentMode = 'windowed';
    }

    notifyWindowMode(win, currentMode);
    schedulePersistWindowState();
    return currentMode;
  };

  const toggleWindowMode = (): BroughtWindowMode => {
    if (!mainWindow) {
      return currentMode;
    }
    const nextMode: BroughtWindowMode =
      currentMode === 'windowed' ? preferredFullscreenMode : 'windowed';
    return applyWindowMode(mainWindow, nextMode);
  };

  const setWindowMode = (mode: BroughtWindowMode): BroughtWindowMode => {
    if (!mainWindow) {
      currentMode = mode;
      return currentMode;
    }
    return applyWindowMode(mainWindow, mode);
  };

  const moveWindowToDisplay = async (
    win: BrowserWindow | null,
    selector: BroughtDisplaySelector,
  ): Promise<BroughtDisplayInfo | null> => {
    const displays = listBroughtDisplays(screen);
    if (displays.length === 0) {
      return null;
    }
    const target = resolveTargetDisplay(screen, selector);
    const info = displays.find((d) => d.id === target.id) ?? displays[0] ?? null;
    if (!win || win.isDestroyed() || !info) {
      return info;
    }

    const wasKiosk = win.isKiosk();
    const wasFullscreen = win.isFullScreen();
    const wasSimpleFullscreen = platform === 'darwin' && win.isSimpleFullScreen();

    if (wasKiosk) {
      win.setKiosk(false);
    }
    if (wasSimpleFullscreen) {
      win.setSimpleFullScreen(false);
    }
    if (wasFullscreen) {
      win.setFullScreen(false);
    }

    const targetWidth =
      currentMode === 'windowed'
        ? Math.min(windowedBounds.width, target.workArea.width)
        : target.bounds.width;
    const targetHeight =
      currentMode === 'windowed'
        ? Math.min(windowedBounds.height, target.workArea.height)
        : target.bounds.height;
    const targetX =
      currentMode === 'windowed'
        ? target.workArea.x + Math.max(0, Math.floor((target.workArea.width - targetWidth) / 2))
        : target.bounds.x;
    const targetY =
      currentMode === 'windowed'
        ? target.workArea.y + Math.max(0, Math.floor((target.workArea.height - targetHeight) / 2))
        : target.bounds.y;

    win.setBounds({
      x: targetX,
      y: targetY,
      width: targetWidth,
      height: targetHeight,
    });

    if (wasKiosk) {
      win.setKiosk(true);
    } else if (wasSimpleFullscreen) {
      win.setSimpleFullScreen(true);
    } else if (wasFullscreen) {
      win.setFullScreen(true);
    }

    schedulePersistWindowState();
    return info;
  };

  const getTuioStatus = (): TuioBridgeStatus => {
    if (!tuioReceiver) {
      return {
        ...createDisabledTuioStatus(),
        wsPort: tuioWsRelay?.getPort() ?? null,
      };
    }
    return {
      ...tuioReceiver.getStatus(),
      wsPort: tuioWsRelay?.getPort() ?? null,
    };
  };

  const isHubChannelAllowed = (channel: string): boolean => {
    const allowed = desktop.hub?.allowedChannels;
    if (!allowed || allowed.length === 0) {
      return true;
    }
    return allowed.includes(channel);
  };

  const registerIpcHandlers = (): void => {
    const ensureSender = (sender: Electron.WebContents): BrowserWindow => {
      if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents !== sender) {
        throw new Error('Unauthorized IPC sender.');
      }
      return mainWindow;
    };

    ipcMain.removeHandler(BROUGHT_IPC_CHANNELS.getWindowMode);
    ipcMain.removeHandler(BROUGHT_IPC_CHANNELS.setWindowMode);
    ipcMain.removeHandler(BROUGHT_IPC_CHANNELS.toggleWindowMode);
    ipcMain.removeHandler(BROUGHT_IPC_CHANNELS.isFocused);
    ipcMain.removeHandler(BROUGHT_IPC_CHANNELS.quit);
    ipcMain.removeHandler(BROUGHT_IPC_CHANNELS.openExternal);
    ipcMain.removeHandler(BROUGHT_IPC_CHANNELS.setCursorVisible);
    ipcMain.removeHandler(BROUGHT_IPC_CHANNELS.getDisplays);
    ipcMain.removeHandler(BROUGHT_IPC_CHANNELS.moveToDisplay);
    ipcMain.removeHandler(BROUGHT_IPC_CHANNELS.storageRead);
    ipcMain.removeHandler(BROUGHT_IPC_CHANNELS.storageReadWithMeta);
    ipcMain.removeHandler(BROUGHT_IPC_CHANNELS.storageReadBackup);
    ipcMain.removeHandler(BROUGHT_IPC_CHANNELS.storageWrite);
    ipcMain.removeHandler(BROUGHT_IPC_CHANNELS.storageRemove);
    ipcMain.removeHandler(BROUGHT_IPC_CHANNELS.storageList);
    ipcMain.removeHandler(BROUGHT_IPC_CHANNELS.storageRevealDir);
    ipcMain.removeHandler(BROUGHT_IPC_CHANNELS.logsAppend);
    ipcMain.removeHandler(BROUGHT_IPC_CHANNELS.logsFlush);
    ipcMain.removeHandler(BROUGHT_IPC_CHANNELS.logsReadTail);
    ipcMain.removeHandler(BROUGHT_IPC_CHANNELS.logsWriteDiagnosticBundle);
    ipcMain.removeHandler(BROUGHT_IPC_CHANNELS.logsRevealDir);
    ipcMain.removeHandler(BROUGHT_IPC_CHANNELS.tuioGetStatus);
    ipcMain.removeHandler(BROUGHT_IPC_CHANNELS.hubInvoke);
    ipcMain.removeAllListeners(BROUGHT_IPC_CHANNELS.hubSend);

    ipcMain.handle(BROUGHT_IPC_CHANNELS.getWindowMode, (event) => {
      ensureSender(event.sender);
      return currentMode;
    });

    ipcMain.handle(BROUGHT_IPC_CHANNELS.setWindowMode, (event, mode: unknown) => {
      const win = ensureSender(event.sender);
      if (!isBroughtWindowMode(mode)) {
        throw new Error(`Invalid window mode: ${String(mode)}`);
      }
      return applyWindowMode(win, mode);
    });

    ipcMain.handle(BROUGHT_IPC_CHANNELS.toggleWindowMode, (event) => {
      ensureSender(event.sender);
      return toggleWindowMode();
    });

    ipcMain.handle(BROUGHT_IPC_CHANNELS.isFocused, (event) => {
      const win = ensureSender(event.sender);
      return win.isFocused();
    });

    ipcMain.handle(BROUGHT_IPC_CHANNELS.quit, (event) => {
      ensureSender(event.sender);
      app.quit();
    });

    ipcMain.handle(BROUGHT_IPC_CHANNELS.openExternal, async (event, url: unknown) => {
      ensureSender(event.sender);
      return openExternalIfAllowed(url, async (validatedUrl) => {
        await shell.openExternal(validatedUrl);
      });
    });

    ipcMain.handle(BROUGHT_IPC_CHANNELS.setCursorVisible, (event, visible: unknown) => {
      const win = ensureSender(event.sender);
      return applyCursorVisibility(win, Boolean(visible));
    });

    ipcMain.handle(BROUGHT_IPC_CHANNELS.getDisplays, (event) => {
      ensureSender(event.sender);
      return listBroughtDisplays(screen);
    });

    ipcMain.handle(BROUGHT_IPC_CHANNELS.moveToDisplay, (event, selector: unknown) => {
      const win = ensureSender(event.sender);
      if (!isBroughtDisplaySelector(selector)) {
        throw new Error(`Invalid display selector: ${String(selector)}`);
      }
      return moveWindowToDisplay(win, selector);
    });

    ipcMain.handle(BROUGHT_IPC_CHANNELS.storageRead, async (event, key: unknown) => {
      ensureSender(event.sender);
      if (typeof key !== 'string') {
        throw new Error('Storage key must be a string.');
      }
      return getStorageManager().read(key);
    });

    ipcMain.handle(BROUGHT_IPC_CHANNELS.storageReadWithMeta, async (event, key: unknown) => {
      ensureSender(event.sender);
      if (typeof key !== 'string') {
        throw new Error('Storage key must be a string.');
      }
      return getStorageManager().readWithMeta(key);
    });

    ipcMain.handle(BROUGHT_IPC_CHANNELS.storageReadBackup, async (event, key: unknown) => {
      ensureSender(event.sender);
      if (typeof key !== 'string') {
        throw new Error('Storage key must be a string.');
      }
      return getStorageManager().readBackup(key);
    });

    ipcMain.handle(BROUGHT_IPC_CHANNELS.storageWrite, async (event, key: unknown, data: unknown) => {
      ensureSender(event.sender);
      if (typeof key !== 'string') {
        throw new Error('Storage key must be a string.');
      }
      if (typeof data !== 'string') {
        throw new Error('Storage write payload must be a string.');
      }
      await getStorageManager().write(key, data);
    });

    ipcMain.handle(BROUGHT_IPC_CHANNELS.storageRemove, async (event, key: unknown) => {
      ensureSender(event.sender);
      if (typeof key !== 'string') {
        throw new Error('Storage key must be a string.');
      }
      await getStorageManager().remove(key);
    });

    ipcMain.handle(BROUGHT_IPC_CHANNELS.storageList, async (event, prefix: unknown) => {
      ensureSender(event.sender);
      if (prefix !== undefined && typeof prefix !== 'string') {
        throw new Error('Storage list prefix must be a string.');
      }
      return getStorageManager().list(prefix);
    });

    ipcMain.handle(BROUGHT_IPC_CHANNELS.storageRevealDir, async (event) => {
      ensureSender(event.sender);
      return getStorageManager().revealDir();
    });

    ipcMain.handle(BROUGHT_IPC_CHANNELS.logsAppend, async (event, entries: unknown) => {
      ensureSender(event.sender);
      if (!Array.isArray(entries)) {
        throw new Error('Log entries must be an array.');
      }
      await getLogManager().append(entries);
    });

    ipcMain.handle(BROUGHT_IPC_CHANNELS.logsFlush, async (event) => {
      ensureSender(event.sender);
      await getLogManager().flush();
    });

    ipcMain.handle(
      BROUGHT_IPC_CHANNELS.logsReadTail,
      async (event, fileName: unknown, maxLines: unknown) => {
        ensureSender(event.sender);
        if (typeof fileName !== 'string') {
          throw new Error('Log fileName must be a string.');
        }
        const limit = typeof maxLines === 'number' && Number.isFinite(maxLines) ? maxLines : 400;
        return getLogManager().readTail(fileName, limit);
      },
    );

    ipcMain.handle(
      BROUGHT_IPC_CHANNELS.logsWriteDiagnosticBundle,
      async (event, fileName: unknown, jsonContent: unknown) => {
        ensureSender(event.sender);
        if (typeof fileName !== 'string') {
          throw new Error('Diagnostic bundle fileName must be a string.');
        }
        if (typeof jsonContent !== 'string') {
          throw new Error('Diagnostic bundle content must be a UTF-8 string.');
        }
        return getLogManager().writeDiagnosticBundle(fileName, jsonContent);
      },
    );

    ipcMain.handle(BROUGHT_IPC_CHANNELS.logsRevealDir, async (event, kind: unknown) => {
      ensureSender(event.sender);
      return getLogManager().revealDir(kind === 'diagnostics' ? 'diagnostics' : 'logs');
    });

    ipcMain.handle(BROUGHT_IPC_CHANNELS.tuioGetStatus, (event) => {
      ensureSender(event.sender);
      return getTuioStatus();
    });

    ipcMain.handle(
      BROUGHT_IPC_CHANNELS.hubInvoke,
      async (event, channel: unknown, payload: unknown) => {
        ensureSender(event.sender);
        if (typeof channel !== 'string' || channel.length === 0) {
          throw new Error('Invalid hub channel.');
        }
        if (!isHubChannelAllowed(channel)) {
          throw new Error(`Hub channel "${channel}" is not allowlisted.`);
        }
        if (!opts.onHubInvoke) {
          throw new Error(`No hub handler registered for channel "${channel}".`);
        }
        return opts.onHubInvoke(channel, payload, lifecycleContext);
      },
    );

    ipcMain.on(BROUGHT_IPC_CHANNELS.hubSend, (event, channel: unknown, payload: unknown) => {
      if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents !== event.sender) {
        return;
      }
      if (typeof channel !== 'string' || channel.length === 0) {
        return;
      }
      if (!isHubChannelAllowed(channel)) {
        return;
      }
      opts.onHubMessage?.(channel, payload, lifecycleContext);
    });
  };

  const startTuioServices = async (): Promise<void> => {
    const tuioConfig = desktop.tuio;
    if (!tuioConfig?.enabled) {
      return;
    }

    if (tuioConfig.wsPort !== undefined) {
      tuioWsRelay = createTuioWebSocketRelay({
        port: tuioConfig.wsPort,
        host: tuioConfig.wsHost ?? '127.0.0.1',
      });
      await tuioWsRelay.start();
    }

    tuioReceiver = createTuioUdpReceiver({
      port: tuioConfig.udpPort ?? 3333,
      host: tuioConfig.udpHost ?? '0.0.0.0',
      onFrame: (frame) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send(BROUGHT_IPC_CHANNELS.tuioFrame, frame);
        }
        tuioWsRelay?.broadcastFrame(frame);
      },
    });
    await tuioReceiver.start();
  };

  const stopTuioServices = async (): Promise<void> => {
    const receiver = tuioReceiver;
    const relay = tuioWsRelay;
    tuioReceiver = null;
    tuioWsRelay = null;
    await Promise.all([receiver?.stop(), relay?.stop()]);
  };

  const powerMonitorCleanup: Array<() => void> = [];

  const attachPowerMonitorListeners = (): void => {
    if (!powerMonitor || powerMonitorCleanup.length > 0) {
      return;
    }
    for (const eventName of POWER_EVENTS) {
      const handler = (): void => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send(BROUGHT_IPC_CHANNELS.powerEvent, eventName);
        }
      };
      powerMonitor.on(eventName as 'suspend', handler);
      powerMonitorCleanup.push(() => {
        powerMonitor.removeListener(eventName as 'suspend', handler);
      });
    }
  };

  const attachSmokeHarness = (win: BrowserWindow, delayMs: number): void => {
    const errors: string[] = [];
    activeSmokeErrors = errors;
    let finished = false;

    const finishSmoke = (report: BroughtSmokeReport): void => {
      if (finished) {
        return;
      }
      finished = true;
      console.log(`[BROUGHT_SMOKE] ${JSON.stringify(report)}`);
      app.exit(report.ok ? 0 : 1);
    };

    win.webContents.on('console-message', (details) => {
      if (details.level === 'error') {
        errors.push(`console.error (${details.sourceId}:${details.lineNumber}): ${details.message}`);
      }
    });

    const safetyTimeout = setTimeout(() => {
      finishSmoke({
        ok: false,
        url: win.isDestroyed() ? '' : win.webContents.getURL(),
        isSecureContext: false,
        hasNavigatorGpu: false,
        hasWebGpuAdapter: false,
        adapterInfo: null,
        hasBroughtDesktop: false,
        desktopPlatform: null,
        windowMode: currentMode,
        canvasCount: 0,
        versions: {
          electron: process.versions.electron ?? '',
          chrome: process.versions.chrome ?? '',
          node: process.versions.node ?? '',
        },
        errors: [...errors, 'smoke timeout waiting for did-finish-load'],
      });
    }, Math.max(delayMs + 15000, 20000));

    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        clearTimeout(safetyTimeout);
        try {
          const probe = (await win.webContents.executeJavaScript(
            `(async () => {
              const gpu = typeof navigator !== 'undefined' ? navigator.gpu : undefined;
              let hasWebGpuAdapter = false;
              let adapterInfo = null;
              if (gpu && typeof gpu.requestAdapter === 'function') {
                try {
                  const adapter = await gpu.requestAdapter();
                  if (adapter) {
                    hasWebGpuAdapter = true;
                    const info = adapter.info;
                    if (info) {
                      adapterInfo = [info.vendor, info.architecture, info.description].filter(Boolean).join(' / ') || 'webgpu-adapter';
                    } else {
                      adapterInfo = 'webgpu-adapter';
                    }
                  }
                } catch (err) {
                  adapterInfo = 'error:' + String(err);
                }
              }
              const bridge = typeof window !== 'undefined' ? window.broughtDesktop : undefined;
              const mode = bridge && typeof bridge.getWindowMode === 'function'
                ? await bridge.getWindowMode()
                : null;
              return {
                url: typeof window !== 'undefined' ? window.location.href : '',
                isSecureContext: typeof window !== 'undefined' ? Boolean(window.isSecureContext) : false,
                hasNavigatorGpu: Boolean(gpu),
                hasWebGpuAdapter,
                adapterInfo,
                hasBroughtDesktop: Boolean(bridge && bridge.isDesktop === true),
                desktopPlatform: bridge && typeof bridge.platform === 'string' ? bridge.platform : null,
                windowMode: mode,
                canvasCount: typeof document !== 'undefined' ? document.querySelectorAll('canvas').length : 0,
              };
            })()`,
            true,
          )) as BroughtSmokeProbe;

          const ok = evaluateBroughtSmokeReport(probe, errors, {
            webgpuRequiredOnDesktop: desktop.webgpuRequiredOnDesktop,
          });
          finishSmoke({
            ok,
            ...probe,
            versions: {
              electron: process.versions.electron ?? '',
              chrome: process.versions.chrome ?? '',
              node: process.versions.node ?? '',
            },
            errors,
          });
        } catch (err) {
          errors.push(
            `smoke evaluation failed: ${err instanceof Error ? err.message : String(err)}`,
          );
          finishSmoke({
            ok: false,
            url: win.isDestroyed() ? '' : win.webContents.getURL(),
            isSecureContext: false,
            hasNavigatorGpu: false,
            hasWebGpuAdapter: false,
            adapterInfo: null,
            hasBroughtDesktop: false,
            desktopPlatform: null,
            windowMode: currentMode,
            canvasCount: 0,
            versions: {
              electron: process.versions.electron ?? '',
              chrome: process.versions.chrome ?? '',
              node: process.versions.node ?? '',
            },
            errors,
          });
        }
      }, delayMs);
    });
  };

  let protocolMounted = false;
  let macMenuConfigured = false;
  let restoredPersistedState = false;

  const createMainWindow = async (): Promise<BrowserWindow> => {
    const projectDir = path.resolve(
      opts.projectDir ?? process.env.BROUGHT_PROJECT_DIR ?? app.getAppPath(),
    );
    const distWebDir = path.resolve(opts.distWebDir ?? path.join(projectDir, desktop.distWebDir));
    const preloadPath = path.resolve(opts.preloadPath ?? resolveDefaultPreloadPath());

    if (!protocolMounted && (opts.protocolResolver !== undefined || !devUrl)) {
      mountBroughtProtocol(scheme, opts.protocolResolver ?? distWebDir, {
        crossOriginIsolated: desktop.crossOriginIsolated,
        protocol: electron.protocol,
        net: electron.net,
      });
      protocolMounted = true;
    }

    if (platform === 'darwin' && !macMenuConfigured && Menu) {
      Menu.setApplicationMenu(
        Menu.buildFromTemplate(buildMacOsProductionMenuTemplate(desktop.title)),
      );
      macMenuConfigured = true;
    }

    const allowedPermissions = new Set(desktop.allowedPermissions);
    session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
      callback(allowedPermissions.has(permission));
    });
    session.defaultSession.setPermissionCheckHandler((_webContents, permission) => {
      return allowedPermissions.has(permission);
    });

    const displays = listBroughtDisplays(screen);
    const targetDisplay = resolveTargetDisplay(screen, desktop.display);

    if (!restoredPersistedState && desktop.persistWindowState && smokeMs === null && !desktop.kiosk) {
      restoredPersistedState = true;
      const saved = loadPersistedWindowState(getWindowStatePath());
      if (saved !== null) {
        const clamped = clampWindowBoundsToDisplays(saved.bounds, displays, {
          minWidth: desktop.minWidth,
          minHeight: desktop.minHeight,
          fallbackDisplay: targetDisplay,
        });
        windowedBounds = clamped;
        currentMode = saved.mode;
      }
    }

    const startKiosk = desktop.kiosk === true;
    const startBorderless = !startKiosk && currentMode === 'borderless';
    const startFullscreen = !startKiosk && currentMode === 'fullscreen';
    const iconPath = desktop.icon ? path.resolve(projectDir, desktop.icon) : undefined;

    const initialWidth = windowedBounds.width;
    const initialHeight = windowedBounds.height;
    const initialX =
      startKiosk || startBorderless || startFullscreen
        ? targetDisplay.bounds.x
        : windowedBounds.x ??
          targetDisplay.workArea.x +
            Math.max(0, Math.floor((targetDisplay.workArea.width - initialWidth) / 2));
    const initialY =
      startKiosk || startBorderless || startFullscreen
        ? targetDisplay.bounds.y
        : windowedBounds.y ??
          targetDisplay.workArea.y +
            Math.max(0, Math.floor((targetDisplay.workArea.height - initialHeight) / 2));

    const win = new ElectronBrowserWindow({
      title: desktop.title,
      x: initialX,
      y: initialY,
      width: initialWidth,
      height: initialHeight,
      minWidth: desktop.minWidth,
      minHeight: desktop.minHeight,
      resizable: desktop.resizable,
      frame: true,
      fullscreenable: true,
      kiosk: startKiosk,
      fullscreen:
        startKiosk
          ? true
          : platform === 'darwin'
            ? startFullscreen
            : startBorderless || startFullscreen,
      simpleFullscreen: platform === 'darwin' ? startBorderless : false,
      autoHideMenuBar: true,
      backgroundColor: desktop.backgroundColor,
      icon: iconPath && existsSync(iconPath) ? iconPath : undefined,
      show: false,
      webPreferences: {
        preload: preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
        allowRunningInsecureContent: false,
        spellcheck: false,
        backgroundThrottling: desktop.backgroundThrottling,
      },
    });

    mainWindow = win;
    cursorCssKey = null;
    if (platform !== 'darwin') {
      win.setMenu(null);
      win.setMenuBarVisibility(false);
    }

    registerIpcHandlers();

    const captureWindowedBounds = (): void => {
      if (currentMode === 'windowed' && !win.isFullScreen() && !win.isMaximized()) {
        const bounds = win.getBounds();
        windowedBounds = {
          x: bounds.x,
          y: bounds.y,
          width: bounds.width,
          height: bounds.height,
        };
        schedulePersistWindowState();
      }
    };
    win.on('resize', captureWindowedBounds);
    win.on('move', captureWindowedBounds);
    win.on('close', () => {
      persistWindowStateNow();
    });

    win.on('focus', () => notifyFocusChange(win, true));
    win.on('blur', () => notifyFocusChange(win, false));

    win.on('enter-full-screen', () => {
      if (currentMode === 'windowed') {
        currentMode = preferredFullscreenMode;
        notifyWindowMode(win, currentMode);
        schedulePersistWindowState();
      }
    });
    win.on('leave-full-screen', () => {
      if (currentMode !== 'windowed' && !(platform === 'darwin' && win.isSimpleFullScreen())) {
        currentMode = 'windowed';
        notifyWindowMode(win, currentMode);
        schedulePersistWindowState();
      }
    });

    // Always-on production crash & load-failure handlers on the renderer process.
    win.webContents.on('render-process-gone', (_event, details) => {
      const msg = `render-process-gone: ${details.reason} (exitCode=${details.exitCode})`;
      recordCrash(
        {
          kind: 'render-process-gone',
          message: msg,
          details: {
            reason: details.reason,
            exitCode: details.exitCode,
          },
        },
        msg,
      );
      if (smokeMs === null && details.reason !== 'clean-exit' && !win.isDestroyed()) {
        // Release exclusive/kiosk lock so players are never stranded on a frozen fullscreen shell.
        if (win.isKiosk()) {
          win.setKiosk(false);
        }
        if (platform === 'darwin' && win.isSimpleFullScreen()) {
          win.setSimpleFullScreen(false);
        }
        if (win.isFullScreen()) {
          win.setFullScreen(false);
        }
      }
    });

    win.webContents.on(
      'did-fail-load',
      (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
        const msg = `did-fail-load (${errorCode}): ${errorDescription} [${validatedURL}]`;
        // Ignore Chromium ERR_ABORTED (-3) in production crash logs (normal interrupted navigation),
        // but always report load failures to the smoke harness if active.
        if (errorCode !== -3) {
          recordCrash(
            {
              kind: 'did-fail-load',
              message: msg,
              details: { errorCode, errorDescription, validatedURL, isMainFrame },
            },
            msg,
          );
        } else if (activeSmokeErrors !== null) {
          activeSmokeErrors.push(msg);
        }
      },
    );

    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (event, targetUrl) => {
      if (!isAllowedNavigationUrl(targetUrl, scheme, devUrl)) {
        event.preventDefault();
      }
    });

    win.webContents.on('did-start-navigation', (_event, _url, _isInPlace, isMainFrame) => {
      if (isMainFrame) {
        cursorCssKey = null;
      }
    });
    win.webContents.on('did-finish-load', () => {
      if (!cursorVisible) {
        void applyCursorVisibility(win, false);
      }
    });

    win.webContents.on('before-input-event', (event, input) => {
      if (matchesToggleShortcut(input, desktop.toggleFullscreenKey)) {
        event.preventDefault();
        toggleWindowMode();
        return;
      }
      if (
        isDevMode &&
        input.type === 'keyDown' &&
        !input.isAutoRepeat &&
        input.key.toLowerCase() === 'f12'
      ) {
        event.preventDefault();
        if (win.webContents.isDevToolsOpened()) {
          win.webContents.closeDevTools();
        } else {
          win.webContents.openDevTools({ mode: 'detach' });
        }
      }
    });

    win.once('ready-to-show', () => {
      if (!win.isDestroyed()) {
        win.show();
        if ((desktop.devTools || envDevTools) && smokeMs === null) {
          win.webContents.openDevTools({ mode: 'detach' });
        }
      }
    });

    win.on('closed', () => {
      if (mainWindow === win) {
        mainWindow = null;
        cursorCssKey = null;
      }
    });

    if (smokeMs !== null) {
      attachSmokeHarness(win, smokeMs);
    }

    const startUrl = opts.startUrl ?? devUrl ?? `${scheme}://app/index.html`;
    await win.loadURL(startUrl);
    await opts.onReady?.(win, lifecycleContext);
    return win;
  };

  app.on('window-all-closed', () => {
    if (platform !== 'darwin' || smokeMs !== null) {
      app.quit();
    }
  });

  app.on('will-quit', () => {
    persistWindowStateNow();
    for (const cleanup of powerMonitorCleanup.splice(0)) {
      cleanup();
    }
    process.off('uncaughtException', onUncaughtException);
    process.off('unhandledRejection', onUnhandledRejection);
    void stopTuioServices();
    void opts.onWillQuit?.(lifecycleContext);
    // Stop and flush rotating file logs LAST (Bring Engine shutdown discipline).
    logManager?.dispose();
  });

  const ready = app.whenReady().then(async () => {
    attachPowerMonitorListeners();
    await startTuioServices();
    app.on('activate', () => {
      if (ElectronBrowserWindow.getAllWindows().length === 0) {
        void createMainWindow();
      }
    });
    return createMainWindow();
  });

  return {
    config,
    scheme,
    webgpu,
    ready,
    getWindow: () => mainWindow,
    getWindowMode: () => currentMode,
    setWindowMode,
    toggleWindowMode,
    setCursorVisible: (visible) => applyCursorVisibility(mainWindow, visible),
    getDisplays: () => listBroughtDisplays(screen),
    moveToDisplay: (selector) => moveWindowToDisplay(mainWindow, selector),
    getTuioReceiver: () => tuioReceiver,
    getTuioWebSocketRelay: () => tuioWsRelay,
    sendHubMessage,
  };
}
