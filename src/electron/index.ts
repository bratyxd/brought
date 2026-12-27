import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { App, BrowserWindow, Input } from 'electron';
import {
  DEFAULT_BROUGHT_DESKTOP_CONFIG,
  DEFAULT_BROUGHT_RENDERER_CONFIG,
  type BroughtDesktopConfig,
  type BroughtGameConfig,
  type BroughtRendererConfig,
  type BroughtWindowMode,
} from '../shared/types.js';
import { BROUGHT_IPC_CHANNELS, isBroughtWindowMode } from './channels.js';
import { mountBroughtProtocol, normalizeScheme, registerBroughtScheme } from './protocol.js';

export { BROUGHT_IPC_CHANNELS, isBroughtWindowMode } from './channels.js';
export {
  getMimeTypeForPath,
  mountBroughtProtocol,
  normalizeScheme,
  registerBroughtScheme,
  resolveSchemeFilePath,
  type MountBroughtProtocolOptions,
} from './protocol.js';

/**
 * Diagnostics returned by {@link configureWebGpuForElectron}.
 */
export interface WebGpuElectronConfigResult {
  readonly webgpuEnabled: true;
  readonly linuxVulkan: boolean;
  readonly unsafeWebGpu: boolean;
  readonly swiftShader: boolean;
}

/**
 * Optional overrides passed to {@link createBroughtDesktopApp}.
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
  /** Platform override for testing. Defaults to `process.platform`. */
  readonly platform?: NodeJS.Platform;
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
}

/**
 * Fully normalized game configuration with merged renderer and desktop defaults.
 */
export interface ResolvedBroughtGameConfig extends BroughtGameConfig {
  readonly renderer: Required<Omit<BroughtRendererConfig, 'resolution'>> & {
    readonly resolution?: number;
  };
  readonly desktop: Required<Omit<BroughtDesktopConfig, 'title' | 'appId' | 'icon'>> & {
    readonly title: string;
    readonly appId: string;
    readonly icon?: string;
  };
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

/**
 * Always enables WebGPU on Electron before `app.whenReady()`.
 *
 * - Always calls `app.disableDomainBlockingFor3DAPIs()`.
 * - On Linux, enables Vulkan (`enable-features=Vulkan`) and Wayland/X11 auto detection (`ozone-platform-hint=auto`).
 * - When `desktopConfig.webgpuUnsafe` or `BROUGHT_UNSAFE_WEBGPU=1` is set, appends
 *   `enable-unsafe-webgpu` and `ignore-gpu-blocklist`.
 * - When `BROUGHT_SWIFTSHADER=1` is set (headless CI), appends `enable-unsafe-swiftshader`.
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

  return {
    webgpuEnabled: true,
    linuxVulkan,
    unsafeWebGpu,
    swiftShader,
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
  const renderer: ResolvedBroughtGameConfig['renderer'] = {
    ...DEFAULT_BROUGHT_RENDERER_CONFIG,
    ...gameConfig.renderer,
    webgpuRequiredOnDesktop,
    preference:
      gameConfig.renderer?.requireWebGpu === true
        ? (['webgpu'] as const)
        : (gameConfig.renderer?.preference ?? DEFAULT_BROUGHT_RENDERER_CONFIG.preference),
  };
  const desktop: ResolvedBroughtGameConfig['desktop'] = {
    ...DEFAULT_BROUGHT_DESKTOP_CONFIG,
    ...gameConfig.desktop,
    webgpuRequiredOnDesktop,
    title: gameConfig.desktop?.title ?? name,
    appId: gameConfig.desktop?.appId ?? `com.brought.${id.replace(/[^a-zA-Z0-9.-]/g, '-')}`,
    scheme: normalizeScheme(gameConfig.desktop?.scheme ?? DEFAULT_BROUGHT_DESKTOP_CONFIG.scheme),
  };

  return {
    ...gameConfig,
    id,
    name,
    version: gameConfig.version ?? '0.1.0',
    targetFps: gameConfig.targetFps ?? 60,
    renderer,
    desktop,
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

/**
 * Bootstraps the security-hardened, WebGPU-first Brought Electron desktop shell.
 *
 * Defaults:
 * - WebGPU always enabled before `app.whenReady()` via {@link configureWebGpuForElectron}.
 * - Privileged secure `${scheme}://` protocol registered via {@link registerBroughtScheme}.
 * - Borderless fullscreen by default (`windowMode: 'borderless'`) with reliable `F11`
 *   toggle to/from a centered resizable `1280x720` framed window.
 * - Strict Electron 45 security (`contextIsolation: true`, `nodeIntegration: false`,
 *   `sandbox: true`, `webSecurity: true`, restricted navigation & denied popups).
 * - Optional automated smoke-test mode via `BROUGHT_SMOKE_MS=<ms>` printing one
 *   `[BROUGHT_SMOKE] <json>` line and exiting cleanly with 0 or 1.
 */
export function createBroughtDesktopApp(
  gameConfig: BroughtGameConfig,
  opts: CreateBroughtDesktopAppOptions = {},
): BroughtDesktopAppHandle {
  const electron = loadElectronModule();
  const { app, BrowserWindow: ElectronBrowserWindow, ipcMain, session } = electron;

  const config = resolveBroughtGameConfig(gameConfig);
  const { desktop } = config;
  const scheme = desktop.scheme;
  const platform = opts.platform ?? process.platform;
  const devUrl = opts.devUrl ?? process.env.BROUGHT_DEV_URL;
  const smokeMs = parseSmokeDelayMs();

  // 1. Always enable WebGPU & register secure scheme BEFORE app.whenReady().
  const webgpu = configureWebGpuForElectron(app, desktop, platform);
  registerBroughtScheme(scheme, electron.protocol);

  let mainWindow: BrowserWindow | null = null;
  let currentMode: BroughtWindowMode = desktop.windowMode;
  const preferredFullscreenMode: BroughtWindowMode =
    desktop.windowMode === 'fullscreen' ? 'fullscreen' : 'borderless';
  let windowedBounds: { width: number; height: number; x?: number; y?: number } = {
    width: desktop.width,
    height: desktop.height,
  };

  const notifyWindowMode = (win: BrowserWindow, mode: BroughtWindowMode): void => {
    if (!win.isDestroyed()) {
      win.webContents.send(BROUGHT_IPC_CHANNELS.windowModeChanged, mode);
    }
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

  const createMainWindow = async (): Promise<BrowserWindow> => {
    const projectDir = path.resolve(opts.projectDir ?? process.env.BROUGHT_PROJECT_DIR ?? app.getAppPath());
    const distWebDir = path.resolve(opts.distWebDir ?? path.join(projectDir, desktop.distWebDir));
    const preloadPath = path.resolve(opts.preloadPath ?? resolveDefaultPreloadPath());

    if (!devUrl) {
      mountBroughtProtocol(scheme, distWebDir, {
        crossOriginIsolated: desktop.crossOriginIsolated,
        protocol: electron.protocol,
        net: electron.net,
      });
    }

    const allowedPermissions = new Set(['fullscreen', 'pointerLock']);
    session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
      callback(allowedPermissions.has(permission));
    });
    session.defaultSession.setPermissionCheckHandler((_webContents, permission) => {
      return allowedPermissions.has(permission);
    });

    const startBorderless = desktop.windowMode === 'borderless';
    const startFullscreen = desktop.windowMode === 'fullscreen';
    const iconPath = desktop.icon ? path.resolve(projectDir, desktop.icon) : undefined;

    const win = new ElectronBrowserWindow({
      title: desktop.title,
      width: desktop.width,
      height: desktop.height,
      minWidth: desktop.minWidth,
      minHeight: desktop.minHeight,
      resizable: desktop.resizable,
      frame: true,
      fullscreenable: true,
      fullscreen: platform === 'darwin' ? startFullscreen : startBorderless || startFullscreen,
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
      }
    });

    if (smokeMs !== null) {
      attachSmokeHarness(win, smokeMs);
    }

    const startUrl = devUrl ?? `${scheme}://app/index.html`;
    await win.loadURL(startUrl);
    return win;
  };

  app.on('window-all-closed', () => {
    if (platform !== 'darwin' || smokeMs !== null) {
      app.quit();
    }
  });

  const ready = app.whenReady().then(async () => {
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
  };
}
