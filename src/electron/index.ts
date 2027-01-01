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
  type BroughtRendererBackend,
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
  mountBroughtProtocol,
  normalizeScheme,
  registerBroughtScheme,
  type BroughtProtocolRootResolver,
} from './protocol.js';
import {
  createTuioUdpReceiver,
  createTuioWebSocketRelay,
  type TuioUdpReceiver,
  type TuioWebSocketRelay,
} from './tuio.js';

export {
  BROUGHT_IPC_CHANNELS,
  isBroughtDisplaySelector,
  isBroughtWindowMode,
} from './channels.js';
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

interface SmokeReport {
  readonly ok: boolean;
  readonly url: string;
  readonly isSecureContext: boolean;
  readonly hasNavigatorGpu: boolean;
  readonly hasWebGpuAdapter: boolean;
  readonly adapterInfo: string | null;
  readonly hasBroughtDesktop: boolean;
  readonly desktopPlatform: string | null;
  readonly windowMode: string | null;
  readonly canvasCount: number;
  readonly versions: {
    readonly electron: string;
    readonly chrome: string;
    readonly node: string;
  };
  readonly errors: readonly string[];
}

const HIDE_CURSOR_CSS = 'html, body, * { cursor: none !important; }';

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
 * - Always calls `app.disableDomainBlockingFor3DAPIs()`.
 * - On Linux, enables Vulkan (`enable-features=Vulkan`) and Wayland/X11 auto detection (`ozone-platform-hint=auto`).
 * - When `desktopConfig.webgpuUnsafe` or `BROUGHT_UNSAFE_WEBGPU=1` is set, appends
 *   `enable-unsafe-webgpu` and `ignore-gpu-blocklist`.
 * - When `BROUGHT_SWIFTSHADER=1` is set (headless CI), appends `enable-unsafe-swiftshader`.
 * - When `desktopConfig.autoplayPolicy === 'no-user-gesture-required'`, appends
 *   `autoplay-policy=no-user-gesture-required`.
 * - Appends any custom `desktopConfig.chromiumSwitches` (`--flag` or `--key=value`).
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

/**
 * Normalizes a partial {@link BroughtGameConfig} by merging Brought's canonical
 * WebGPU-first renderer and borderless-fullscreen desktop defaults.
 */
export function resolveBroughtGameConfig(gameConfig: BroughtGameConfig): ResolvedBroughtGameConfig {
  const id = gameConfig.id?.trim() || 'brought-game';
  const name = gameConfig.name?.trim() || id;
  const webgpuRequiredOnDesktop =
    gameConfig.renderer?.webgpuRequiredOnDesktop ??
    gameConfig.desktop?.webgpuRequiredOnDesktop ??
    DEFAULT_BROUGHT_RENDERER_CONFIG.webgpuRequiredOnDesktop;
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
  const renderer: ResolvedBroughtGameConfig['renderer'] = {
    ...DEFAULT_BROUGHT_RENDERER_CONFIG,
    ...gameConfig.renderer,
    requireWebGpu,
    webgpuRequiredOnDesktop,
    preference,
  };
  const title = gameConfig.desktop?.title ?? name;
  const appId =
    gameConfig.desktop?.appId ?? `com.brought.${id.replace(/[^a-zA-Z0-9.-]/g, '-')}`;
  const desktop: ResolvedBroughtGameConfig['desktop'] = {
    ...DEFAULT_BROUGHT_DESKTOP_CONFIG,
    ...gameConfig.desktop,
    webgpuRequiredOnDesktop,
    title,
    appId,
    scheme: normalizeScheme(gameConfig.desktop?.scheme ?? DEFAULT_BROUGHT_DESKTOP_CONFIG.scheme),
    chromiumSwitches: [
      ...(gameConfig.desktop?.chromiumSwitches ??
        DEFAULT_BROUGHT_DESKTOP_CONFIG.chromiumSwitches),
    ],
    allowedPermissions: [
      ...(gameConfig.desktop?.allowedPermissions ??
        DEFAULT_BROUGHT_DESKTOP_CONFIG.allowedPermissions),
    ],
  };

  return {
    ...gameConfig,
    id,
    name,
    title,
    appId,
    version: gameConfig.version ?? '0.1.0',
    targetFps: gameConfig.targetFps ?? 60,
    renderer,
    desktop,
    web: {
      base: gameConfig.web?.base ?? './',
      outDir: gameConfig.web?.outDir ?? 'dist-web',
    },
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
 *   via {@link configureWebGpuForElectron}.
 * - Privileged secure `${scheme}://` protocol registered via {@link registerBroughtScheme}
 *   (supports single-game `distWebDir` OR multi-game `protocolResolver`).
 * - Borderless fullscreen by default (`windowMode: 'borderless'`) with reliable `F11`
 *   toggle to/from a centered resizable `1280x720` framed window, plus optional kiosk mode,
 *   multi-display targeting (`resolveTargetDisplay`), cursor hiding, and built-in TUIO 1.1 UDP/WS bridge.
 * - Strict Electron 45 security (`contextIsolation: true`, `nodeIntegration: false`,
 *   `sandbox: true`, `webSecurity: true`, restricted navigation & denied popups).
 * - Lifecycle hooks (`onBeforeReady`, `onReady`, `onWillQuit`) for custom host shells like SensorHub.
 */
export function createBroughtDesktopApp(
  gameConfig: BroughtGameConfig,
  opts: CreateBroughtDesktopAppOptions = {},
): BroughtDesktopAppHandle {
  const electron = loadElectronModule();
  const { app, BrowserWindow: ElectronBrowserWindow, ipcMain, screen, session } = electron;

  const config = resolveBroughtGameConfig(gameConfig);
  const { desktop } = config;
  const scheme = desktop.scheme;
  const platform = opts.platform ?? process.platform;
  const devUrl = opts.devUrl ?? process.env.BROUGHT_DEV_URL;
  const smokeMs = parseSmokeDelayMs();

  // 1. Always enable WebGPU, autoplay/custom switches & register secure scheme BEFORE app.whenReady().
  const webgpu = configureWebGpuForElectron(app, desktop, platform);
  registerBroughtScheme(scheme, electron.protocol);

  let mainWindow: BrowserWindow | null = null;
  let tuioReceiver: TuioUdpReceiver | null = null;
  let tuioWsRelay: TuioWebSocketRelay | null = null;
  let currentMode: BroughtWindowMode = desktop.windowMode;
  let cursorVisible = !desktop.hideCursor;
  let cursorCssKey: string | null = null;

  const preferredFullscreenMode: BroughtWindowMode =
    desktop.windowMode === 'fullscreen' ? 'fullscreen' : 'borderless';
  let windowedBounds: { width: number; height: number; x?: number; y?: number } = {
    width: desktop.width,
    height: desktop.height,
  };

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
        win.setBounds({
          x: windowedBounds.x,
          y: windowedBounds.y,
          width: windowedBounds.width,
          height: windowedBounds.height,
        });
      } else {
        win.setSize(windowedBounds.width, windowedBounds.height);
        win.center();
      }
      currentMode = 'windowed';
    }

    notifyWindowMode(win, currentMode);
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
    ipcMain.removeHandler(BROUGHT_IPC_CHANNELS.setCursorVisible);
    ipcMain.removeHandler(BROUGHT_IPC_CHANNELS.getDisplays);
    ipcMain.removeHandler(BROUGHT_IPC_CHANNELS.moveToDisplay);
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

  const attachSmokeHarness = (win: BrowserWindow, delayMs: number): void => {
    const errors: string[] = [];
    let finished = false;

    const finishSmoke = (report: SmokeReport): void => {
      if (finished) {
        return;
      }
      finished = true;
      console.log(`[BROUGHT_SMOKE] ${JSON.stringify(report)}`);
      app.exit(report.ok ? 0 : 1);
    };

    const failOnUncaught = (label: string, err: unknown): void => {
      const message = err instanceof Error ? err.message : String(err);
      errors.push(`${label}: ${message}`);
    };

    process.on('uncaughtException', (err) => failOnUncaught('uncaughtException', err));
    process.on('unhandledRejection', (reason) => failOnUncaught('unhandledRejection', reason));

    win.webContents.on('console-message', (details) => {
      if (details.level === 'error') {
        errors.push(`console.error (${details.sourceId}:${details.lineNumber}): ${details.message}`);
      }
    });

    win.webContents.on('render-process-gone', (_event, details) => {
      errors.push(`render-process-gone: ${details.reason} (exitCode=${details.exitCode})`);
    });

    win.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL) => {
      errors.push(`did-fail-load (${errorCode}): ${errorDescription} [${validatedURL}]`);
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
          )) as Omit<SmokeReport, 'ok' | 'versions' | 'errors'>;

          const ok = errors.length === 0 && probe.hasBroughtDesktop && probe.hasNavigatorGpu;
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
          errors.push(`smoke evaluation failed: ${err instanceof Error ? err.message : String(err)}`);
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

    const allowedPermissions = new Set(['fullscreen', 'pointerLock']);
    session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
      callback(allowedPermissions.has(permission));
    });
    session.defaultSession.setPermissionCheckHandler((_webContents, permission) => {
      return allowedPermissions.has(permission);
    });

    const targetDisplay = resolveTargetDisplay(screen, desktop.display);
    const startKiosk = desktop.kiosk === true;
    const startBorderless = !startKiosk && desktop.windowMode === 'borderless';
    const startFullscreen = !startKiosk && desktop.windowMode === 'fullscreen';
    const iconPath = desktop.icon ? path.resolve(projectDir, desktop.icon) : undefined;

    const initialX =
      startKiosk || startBorderless || startFullscreen
        ? targetDisplay.bounds.x
        : targetDisplay.workArea.x +
          Math.max(0, Math.floor((targetDisplay.workArea.width - desktop.width) / 2));
    const initialY =
      startKiosk || startBorderless || startFullscreen
        ? targetDisplay.bounds.y
        : targetDisplay.workArea.y +
          Math.max(0, Math.floor((targetDisplay.workArea.height - desktop.height) / 2));

    const win = new ElectronBrowserWindow({
      title: desktop.title,
      x: initialX,
      y: initialY,
      width: desktop.width,
      height: desktop.height,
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
      }
    };
    win.on('resize', captureWindowedBounds);
    win.on('move', captureWindowedBounds);

    win.on('enter-full-screen', () => {
      if (currentMode === 'windowed') {
        currentMode = preferredFullscreenMode;
        notifyWindowMode(win, currentMode);
      }
    });
    win.on('leave-full-screen', () => {
      if (currentMode !== 'windowed' && !(platform === 'darwin' && win.isSimpleFullScreen())) {
        currentMode = 'windowed';
        notifyWindowMode(win, currentMode);
      }
    });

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
      }
    });

    win.once('ready-to-show', () => {
      if (!win.isDestroyed()) {
        win.show();
        if (desktop.devTools && smokeMs === null) {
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
    void stopTuioServices();
    void opts.onWillQuit?.(lifecycleContext);
  });

  const ready = app.whenReady().then(async () => {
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
