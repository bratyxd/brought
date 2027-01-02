import type { App, IpcMain, WebContents } from 'electron';
import type {
  BroughtGamepadTextInputOptions,
  BroughtSteamBridge,
  BroughtSteamCloudFileInfo,
  BroughtSteamConfig,
  BroughtSteamUserInfo,
} from '../shared/types.js';
import { BROUGHT_IPC_CHANNELS } from './channels.js';

/**
 * Environment-derived Steam Deck & GameScope compositor signals.
 */
export interface SteamDeckEnvInfo {
  readonly isSteamDeckEnv: boolean;
  readonly isGameScope: boolean;
  readonly gamescopeWaylandDisplay: string | null;
  readonly isBigPictureEnv: boolean;
}

/**
 * Options for {@link configureElectronForSteam}.
 */
export interface ConfigureElectronForSteamOptions {
  /** Apply Steam Overlay-compatible presentation flags (e.g. `disable-direct-composition` on Windows). Defaults to `true`. */
  readonly overlaySafe?: boolean;
  /** Explicitly force Steam Deck / SteamOS Linux flags (otherwise auto-detected from `env`). */
  readonly steamDeck?: boolean;
  /** When running inside Linux GameScope, prefer Wayland instead of XWayland (`x11`). Defaults to `false`. */
  readonly preferWayland?: boolean;
  /** Host platform override for testing. Defaults to `process.platform`. */
  readonly platform?: NodeJS.Platform;
  /** Environment override for testing. Defaults to `process.env`. */
  readonly env?: NodeJS.ProcessEnv;
}

/**
 * Diagnostics returned by {@link configureElectronForSteam}.
 */
export interface SteamElectronConfigResult {
  readonly overlaySafe: boolean;
  readonly steamDeck: boolean;
  readonly gameScope: boolean;
  readonly appliedSwitches: readonly string[];
}

/**
 * Options for {@link createSteamMainBridge}.
 */
export interface CreateSteamMainBridgeOptions {
  /**
   * Injectable dynamic loader for optional peer `steamworks.js`.
   * Enables 100% deterministic unit tests without requiring a native Steamworks runtime.
   */
  readonly loader?: () => Promise<unknown>;
  /** Environment override for Steam Deck env fallback detection. Defaults to `process.env`. */
  readonly env?: NodeJS.ProcessEnv;
  /** Optional warning callback invoked when Steamworks is unavailable or fails to initialize. */
  readonly onWarn?: (message: string) => void;
}

/**
 * Electron main-process Steamworks bridge backing `window.broughtDesktop.steam`.
 */
export interface SteamMainBridge extends BroughtSteamBridge {
  /** `true` when `RestartAppIfNecessary(appId)` requested a relaunch through Steam. */
  readonly shouldRestart: boolean;
  /** `true` when Steamworks initialized successfully and is active. */
  readonly available: boolean;
  /** Active Steam user identity when initialized, or `null`. */
  readonly userInfo: BroughtSteamUserInfo | null;
  /** `true` when running on Steam Deck (via Steamworks or Linux `SteamDeck=1` env fallback). */
  readonly steamDeck: boolean;
  /** Strictly alphanumeric Steam ID suitable for `userData/storage/<steamId>/` scoping, or `null`. */
  readonly sanitizedSteamId: string | null;
  /** Diagnostic reason when Steamworks is unavailable (`'disabled'`, `'module_not_found'`, `'restart_required'`, `'init_failed'`), or `null`. */
  readonly unavailableReason: string | null;
  /** Invokes `steamworks.electronEnableSteamOverlay()` if exposed by the loaded SDK. */
  enableElectronOverlay(): boolean;
  /** Marks the bridge disposed and releases SDK references on shutdown. */
  dispose(): void;
}

/** Structural subset of the optional `steamworks.js` peer module. */
interface SteamworksModuleLike {
  readonly init?: (appId?: number) => unknown;
  readonly restartAppIfNecessary?: (appId: number) => boolean;
  readonly electronEnableSteamOverlay?: (disableEachFrameInvalidation?: boolean) => void;
  readonly default?: SteamworksModuleLike;
}

interface SteamworksClientLike {
  readonly localplayer?: {
    readonly getSteamId?: () => unknown;
    readonly getName?: () => string;
    readonly setRichPresence?: (key: string, value: string) => boolean | void;
  };
  readonly friends?: {
    readonly setRichPresence?: (key: string, value: string) => boolean | void;
  };
  readonly richPresence?: {
    readonly set?: (key: string, value: string) => boolean | void;
  };
  readonly utils?: {
    readonly getAppId?: () => number;
    readonly isSteamRunningOnSteamDeck?: () => boolean;
    readonly showGamepadTextInput?: (...args: unknown[]) => unknown;
  };
  readonly overlay?: {
    readonly showGamepadTextInput?: (...args: unknown[]) => unknown;
  };
  readonly achievement?: {
    readonly activate?: (name: string) => boolean | void;
    readonly clear?: (name: string) => boolean | void;
    readonly isActivated?: (name: string) => boolean;
  };
  readonly stats?: {
    readonly getInt?: (name: string) => number | null | undefined;
    readonly setInt?: (name: string, value: number) => boolean | void;
    readonly store?: () => boolean | void;
    readonly storeStats?: () => boolean | void;
  };
  readonly cloud?: {
    readonly isEnabledForAccount?: () => boolean;
    readonly isEnabledForApp?: () => boolean;
    readonly fileExists?: (name: string) => boolean;
    readonly readFile?: (name: string) => string | null | undefined;
    readonly writeFile?: (name: string, content: string) => boolean | void;
    readonly deleteFile?: (name: string) => boolean | void;
    readonly listFiles?: () => readonly { readonly name: string; readonly size: number | bigint }[];
  };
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
 * Sanitizes a raw Steam ID into a strictly alphanumeric, filesystem-safe token
 * (up to 64 characters), or returns `null` when empty/invalid.
 */
export function sanitizeSteamId(steamId: string | null | undefined): string | null {
  if (typeof steamId !== 'string') {
    return null;
  }
  const cleaned = steamId.replace(/[^a-zA-Z0-9]/g, '').slice(0, 64);
  return cleaned.length > 0 ? cleaned : null;
}

/**
 * Inspects Linux/SteamOS environment variables (`SteamDeck`, `STEAM_DECK`,
 * `GAMESCOPE_WAYLAND_DISPLAY`, `SteamTenfoot`) to detect Steam Deck & GameScope.
 */
export function detectSteamDeckEnv(env: NodeJS.ProcessEnv = process.env): SteamDeckEnvInfo {
  const isSteamDeckEnv = env.SteamDeck === '1' || env.STEAM_DECK === '1';
  const rawGamescope = env.GAMESCOPE_WAYLAND_DISPLAY?.trim() ?? '';
  const gamescopeWaylandDisplay = rawGamescope.length > 0 ? rawGamescope : null;
  const isBigPictureEnv = env.SteamTenfoot === '1';
  return {
    isSteamDeckEnv,
    isGameScope: gamescopeWaylandDisplay !== null,
    gamescopeWaylandDisplay,
    isBigPictureEnv,
  };
}

/**
 * Applies Steam Overlay-safe and Steam Deck / Linux GameScope Chromium command-line
 * switches BEFORE `app.whenReady()`.
 *
 * Never disables VSync (`--disable-gpu-vsync` / `--disable-frame-rate-limit`).
 */
export function configureElectronForSteam(
  app: Pick<App, 'commandLine'>,
  options: ConfigureElectronForSteamOptions = {},
): SteamElectronConfigResult {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const deckEnv = detectSteamDeckEnv(env);
  const overlaySafe = options.overlaySafe ?? true;
  const steamDeck = options.steamDeck ?? deckEnv.isSteamDeckEnv;
  const gameScope = platform === 'linux' && deckEnv.isGameScope;
  const appliedSwitches: string[] = [];

  // On Windows, DirectComposition flip-model swapchains can prevent Steam Overlay
  // from compositing cleanly over Electron's WebGPU/Chromium surface.
  if (overlaySafe && platform === 'win32') {
    app.commandLine.appendSwitch('disable-direct-composition');
    appliedSwitches.push('disable-direct-composition');
  }

  // On Linux Steam Deck / GameScope, ensure Vulkan is enabled and configure
  // Ozone platform safely (XWayland 'x11' inside GameScope for reliable Overlay
  // injection and fullscreen sizing unless Wayland is explicitly preferred).
  if (platform === 'linux' && (steamDeck || gameScope)) {
    mergeCommandLineFeature(app, 'Vulkan');
    if (gameScope) {
      const ozoneHint = options.preferWayland === true ? 'wayland' : 'x11';
      app.commandLine.appendSwitch('ozone-platform-hint', ozoneHint);
      appliedSwitches.push(`ozone-platform-hint=${ozoneHint}`);
      if (ozoneHint === 'wayland') {
        mergeCommandLineFeature(app, 'WaylandWindowDecorations');
      }
    } else if (!app.commandLine.getSwitchValue('ozone-platform-hint')) {
      app.commandLine.appendSwitch('ozone-platform-hint', 'auto');
      appliedSwitches.push('ozone-platform-hint=auto');
    }
  }

  return {
    overlaySafe,
    steamDeck,
    gameScope,
    appliedSwitches,
  };
}

function validateCloudFileName(name: unknown): string | null {
  if (typeof name !== 'string') {
    return null;
  }
  const trimmed = name.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > 260 ||
    trimmed.includes('\0') ||
    trimmed.includes('\\') ||
    trimmed.startsWith('/') ||
    trimmed.endsWith('/') ||
    trimmed.includes(':')
  ) {
    return null;
  }
  const segments = trimmed.split('/');
  for (const seg of segments) {
    if (seg.length === 0 || seg === '.' || seg === '..') {
      return null;
    }
  }
  return trimmed;
}

function extractSteamIdString(raw: unknown): string {
  if (typeof raw === 'string') {
    return raw.trim();
  }
  if (typeof raw === 'bigint') {
    return raw.toString();
  }
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return String(Math.trunc(raw));
  }
  if (typeof raw === 'object' && raw !== null) {
    const obj = raw as {
      readonly steamId64?: unknown;
      readonly steamId?: unknown;
      readonly raw?: unknown;
    };
    if (obj.steamId64 !== undefined) {
      return extractSteamIdString(obj.steamId64);
    }
    if (obj.steamId !== undefined) {
      return extractSteamIdString(obj.steamId);
    }
    if (obj.raw !== undefined) {
      return extractSteamIdString(obj.raw);
    }
  }
  return '';
}

function toBooleanResult(result: boolean | void | undefined): boolean {
  return result === undefined ? true : Boolean(result);
}

/**
 * Creates a safe no-op {@link SteamMainBridge} returned when Steam integration is
 * disabled, `steamworks.js` is not installed, or Steam is not running.
 */
export function createUnavailableSteamMainBridge(
  reason: string,
  options?: { readonly shouldRestart?: boolean; readonly steamDeck?: boolean },
): SteamMainBridge {
  const shouldRestart = options?.shouldRestart ?? false;
  const steamDeck = options?.steamDeck ?? false;

  return {
    shouldRestart,
    available: false,
    userInfo: null,
    steamDeck,
    sanitizedSteamId: null,
    unavailableReason: reason,
    isAvailable: () => Promise.resolve(false),
    getUserInfo: () => Promise.resolve(null),
    isSteamDeck: () => Promise.resolve(steamDeck),
    unlockAchievement: () => Promise.resolve(false),
    clearAchievement: () => Promise.resolve(false),
    getAchievement: () => Promise.resolve(false),
    getStatInt: () => Promise.resolve(null),
    setStatInt: () => Promise.resolve(false),
    storeStats: () => Promise.resolve(false),
    setRichPresence: () => Promise.resolve(false),
    cloudIsEnabled: () => Promise.resolve(false),
    cloudReadFile: () => Promise.resolve(null),
    cloudWriteFile: () => Promise.resolve(false),
    cloudDeleteFile: () => Promise.resolve(false),
    cloudListFiles: () => Promise.resolve([]),
    showGamepadTextInput: () => Promise.resolve(null),
    enableElectronOverlay: () => false,
    dispose: () => {},
  };
}

async function defaultSteamworksLoader(): Promise<unknown> {
  // Indirect module specifier prevents bundlers from failing when optional peer
  // `steamworks.js` is not installed.
  const specifier = 'steamworks.js';
  return import(specifier);
}

/**
 * Initializes the optional `steamworks.js` SDK inside the Electron main process
 * and wraps it in a safe, IPC-ready {@link SteamMainBridge}.
 *
 * Gracefully returns an unavailable no-op bridge (never throws) when:
 * - `config?.enabled` is not `true`
 * - `steamworks.js` is not installed
 * - Steam is not running or `init()` fails
 * - `restartAppIfNecessary(appId)` returns `true` (sets `shouldRestart = true`)
 */
export async function createSteamMainBridge(
  config?: BroughtSteamConfig,
  options: CreateSteamMainBridgeOptions = {},
): Promise<SteamMainBridge> {
  const deckEnv = detectSteamDeckEnv(options.env ?? process.env);

  if (!config?.enabled) {
    return createUnavailableSteamMainBridge('disabled', {
      steamDeck: deckEnv.isSteamDeckEnv,
    });
  }

  let loaded: unknown;
  try {
    const loader = options.loader ?? defaultSteamworksLoader;
    loaded = await loader();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    options.onWarn?.(`Steamworks SDK unavailable (steamworks.js not loaded): ${msg}`);
    return createUnavailableSteamMainBridge('module_not_found', {
      steamDeck: deckEnv.isSteamDeckEnv,
    });
  }

  const rawMod = loaded as SteamworksModuleLike | null | undefined;
  const steamworks: SteamworksModuleLike | undefined =
    rawMod && typeof rawMod.init === 'function'
      ? rawMod
      : rawMod?.default && typeof rawMod.default.init === 'function'
        ? rawMod.default
        : undefined;

  if (!steamworks || typeof steamworks.init !== 'function') {
    options.onWarn?.('Loaded steamworks.js module does not export init().');
    return createUnavailableSteamMainBridge('invalid_module', {
      steamDeck: deckEnv.isSteamDeckEnv,
    });
  }

  if (
    config.restartAppIfNecessary === true &&
    config.appId !== undefined &&
    typeof steamworks.restartAppIfNecessary === 'function'
  ) {
    try {
      const mustRestart = Boolean(steamworks.restartAppIfNecessary(config.appId));
      if (mustRestart) {
        return createUnavailableSteamMainBridge('restart_required', {
          shouldRestart: true,
          steamDeck: deckEnv.isSteamDeckEnv,
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      options.onWarn?.(`Steamworks restartAppIfNecessary failed: ${msg}`);
    }
  }

  let client: SteamworksClientLike;
  try {
    const initialized =
      config.appId !== undefined ? steamworks.init(config.appId) : steamworks.init();
    if (typeof initialized !== 'object' || initialized === null) {
      throw new Error('steamworks.init() returned an empty client.');
    }
    client = initialized as SteamworksClientLike;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    options.onWarn?.(`Steamworks init() failed: ${msg}`);
    return createUnavailableSteamMainBridge('init_failed', {
      steamDeck: deckEnv.isSteamDeckEnv,
    });
  }

  let steamId = '';
  let personaName = '';
  let appId = config.appId ?? 0;
  let isDeck = deckEnv.isSteamDeckEnv;

  try {
    steamId = extractSteamIdString(client.localplayer?.getSteamId?.());
  } catch {
    steamId = '';
  }
  try {
    const rawName = client.localplayer?.getName?.();
    if (typeof rawName === 'string') {
      personaName = rawName;
    }
  } catch {
    personaName = '';
  }
  try {
    const detectedAppId = client.utils?.getAppId?.();
    if (typeof detectedAppId === 'number' && Number.isFinite(detectedAppId) && detectedAppId > 0) {
      appId = Math.trunc(detectedAppId);
    }
  } catch {
    // Keep config.appId fallback.
  }
  try {
    if (client.utils?.isSteamRunningOnSteamDeck?.() === true) {
      isDeck = true;
    }
  } catch {
    // Keep env fallback.
  }

  const userInfo: BroughtSteamUserInfo = Object.freeze({
    steamId,
    personaName,
    isSteamDeck: isDeck,
    appId,
  });
  const sanitizedSteamId = sanitizeSteamId(steamId);
  const cloudAllowedByConfig = config.cloudSaves !== false;
  let disposed = false;

  const isCloudReady = (): boolean => {
    if (disposed || !cloudAllowedByConfig || !client.cloud) {
      return false;
    }
    try {
      const appEnabled =
        typeof client.cloud.isEnabledForApp === 'function'
          ? Boolean(client.cloud.isEnabledForApp())
          : true;
      const accountEnabled =
        typeof client.cloud.isEnabledForAccount === 'function'
          ? Boolean(client.cloud.isEnabledForAccount())
          : true;
      return appEnabled && accountEnabled;
    } catch {
      return false;
    }
  };

  return {
    shouldRestart: false,
    get available(): boolean {
      return !disposed;
    },
    get userInfo(): BroughtSteamUserInfo | null {
      return disposed ? null : userInfo;
    },
    steamDeck: isDeck,
    sanitizedSteamId,
    unavailableReason: null,

    isAvailable(): Promise<boolean> {
      return Promise.resolve(!disposed);
    },

    getUserInfo(): Promise<BroughtSteamUserInfo | null> {
      return Promise.resolve(disposed ? null : userInfo);
    },

    isSteamDeck(): Promise<boolean> {
      if (disposed) {
        return Promise.resolve(deckEnv.isSteamDeckEnv);
      }
      try {
        return Promise.resolve(
          Boolean(client.utils?.isSteamRunningOnSteamDeck?.()) || isDeck,
        );
      } catch {
        return Promise.resolve(isDeck);
      }
    },

    unlockAchievement(name: string): Promise<boolean> {
      if (disposed || typeof name !== 'string' || name.trim().length === 0) {
        return Promise.resolve(false);
      }
      try {
        if (typeof client.achievement?.activate !== 'function') {
          return Promise.resolve(false);
        }
        return Promise.resolve(toBooleanResult(client.achievement.activate(name)));
      } catch {
        return Promise.resolve(false);
      }
    },

    clearAchievement(name: string): Promise<boolean> {
      if (disposed || typeof name !== 'string' || name.trim().length === 0) {
        return Promise.resolve(false);
      }
      try {
        if (typeof client.achievement?.clear !== 'function') {
          return Promise.resolve(false);
        }
        return Promise.resolve(toBooleanResult(client.achievement.clear(name)));
      } catch {
        return Promise.resolve(false);
      }
    },

    getAchievement(name: string): Promise<boolean> {
      if (disposed || typeof name !== 'string' || name.trim().length === 0) {
        return Promise.resolve(false);
      }
      try {
        if (typeof client.achievement?.isActivated !== 'function') {
          return Promise.resolve(false);
        }
        return Promise.resolve(Boolean(client.achievement.isActivated(name)));
      } catch {
        return Promise.resolve(false);
      }
    },

    getStatInt(name: string): Promise<number | null> {
      if (disposed || typeof name !== 'string' || name.trim().length === 0) {
        return Promise.resolve(null);
      }
      try {
        if (typeof client.stats?.getInt !== 'function') {
          return Promise.resolve(null);
        }
        const value = client.stats.getInt(name);
        return Promise.resolve(
          typeof value === 'number' && Number.isFinite(value)
            ? Math.trunc(value)
            : null,
        );
      } catch {
        return Promise.resolve(null);
      }
    },

    setStatInt(name: string, value: number): Promise<boolean> {
      if (
        disposed ||
        typeof name !== 'string' ||
        name.trim().length === 0 ||
        typeof value !== 'number' ||
        !Number.isFinite(value)
      ) {
        return Promise.resolve(false);
      }
      try {
        if (typeof client.stats?.setInt !== 'function') {
          return Promise.resolve(false);
        }
        return Promise.resolve(
          toBooleanResult(client.stats.setInt(name, Math.trunc(value))),
        );
      } catch {
        return Promise.resolve(false);
      }
    },

    storeStats(): Promise<boolean> {
      if (disposed) {
        return Promise.resolve(false);
      }
      try {
        const storeFn = client.stats?.store ?? client.stats?.storeStats;
        if (typeof storeFn !== 'function') {
          return Promise.resolve(false);
        }
        return Promise.resolve(toBooleanResult(storeFn.call(client.stats)));
      } catch {
        return Promise.resolve(false);
      }
    },

    setRichPresence(key: string, value: string | null): Promise<boolean> {
      if (disposed || typeof key !== 'string' || key.trim().length === 0) {
        return Promise.resolve(false);
      }
      const nextValue = value ?? '';
      try {
        if (typeof client.localplayer?.setRichPresence === 'function') {
          return Promise.resolve(
            toBooleanResult(client.localplayer.setRichPresence(key, nextValue)),
          );
        }
        if (typeof client.friends?.setRichPresence === 'function') {
          return Promise.resolve(
            toBooleanResult(client.friends.setRichPresence(key, nextValue)),
          );
        }
        if (typeof client.richPresence?.set === 'function') {
          return Promise.resolve(
            toBooleanResult(client.richPresence.set(key, nextValue)),
          );
        }
        return Promise.resolve(false);
      } catch {
        return Promise.resolve(false);
      }
    },

    cloudIsEnabled(): Promise<boolean> {
      return Promise.resolve(isCloudReady());
    },

    cloudReadFile(name: string): Promise<string | null> {
      const safeName = validateCloudFileName(name);
      if (safeName === null || !isCloudReady()) {
        return Promise.resolve(null);
      }
      try {
        if (
          typeof client.cloud?.fileExists === 'function' &&
          !client.cloud.fileExists(safeName)
        ) {
          return Promise.resolve(null);
        }
        if (typeof client.cloud?.readFile !== 'function') {
          return Promise.resolve(null);
        }
        const content = client.cloud.readFile(safeName);
        return Promise.resolve(typeof content === 'string' ? content : null);
      } catch {
        return Promise.resolve(null);
      }
    },

    cloudWriteFile(name: string, data: string): Promise<boolean> {
      const safeName = validateCloudFileName(name);
      if (safeName === null || typeof data !== 'string' || !isCloudReady()) {
        return Promise.resolve(false);
      }
      try {
        if (typeof client.cloud?.writeFile !== 'function') {
          return Promise.resolve(false);
        }
        return Promise.resolve(
          toBooleanResult(client.cloud.writeFile(safeName, data)),
        );
      } catch {
        return Promise.resolve(false);
      }
    },

    cloudDeleteFile(name: string): Promise<boolean> {
      const safeName = validateCloudFileName(name);
      if (safeName === null || !isCloudReady()) {
        return Promise.resolve(false);
      }
      try {
        if (typeof client.cloud?.deleteFile !== 'function') {
          return Promise.resolve(false);
        }
        return Promise.resolve(
          toBooleanResult(client.cloud.deleteFile(safeName)),
        );
      } catch {
        return Promise.resolve(false);
      }
    },

    cloudListFiles(): Promise<readonly BroughtSteamCloudFileInfo[]> {
      if (!isCloudReady()) {
        return Promise.resolve([]);
      }
      try {
        if (typeof client.cloud?.listFiles !== 'function') {
          return Promise.resolve([]);
        }
        const rawFiles = client.cloud.listFiles();
        if (!Array.isArray(rawFiles)) {
          return Promise.resolve([]);
        }
        const normalized: BroughtSteamCloudFileInfo[] = rawFiles
          .filter(
            (entry): entry is { readonly name: string; readonly size: number | bigint } =>
              typeof entry === 'object' &&
              entry !== null &&
              typeof entry.name === 'string',
          )
          .map((entry) => ({
            name: entry.name,
            size: Number(entry.size ?? 0),
          }));
        normalized.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
        return Promise.resolve(normalized);
      } catch {
        return Promise.resolve([]);
      }
    },

    async showGamepadTextInput(
      inputOptions?: BroughtGamepadTextInputOptions,
    ): Promise<string | null> {
      if (disposed) {
        return null;
      }
      const fn =
        client.utils?.showGamepadTextInput ??
        client.overlay?.showGamepadTextInput;
      if (typeof fn !== 'function') {
        return null;
      }
      try {
        const target = client.utils?.showGamepadTextInput
          ? client.utils
          : client.overlay;
        const rawResult = await fn.call(target, {
          description: inputOptions?.description ?? '',
          existingText: inputOptions?.existingText ?? '',
          maxLength:
            inputOptions?.maxLength !== undefined &&
            Number.isFinite(inputOptions.maxLength)
              ? Math.max(1, Math.trunc(inputOptions.maxLength))
              : 256,
          multiline: Boolean(inputOptions?.multiline),
          password: Boolean(inputOptions?.password),
        });
        if (typeof rawResult === 'string') {
          return rawResult;
        }
        if (typeof rawResult === 'object' && rawResult !== null) {
          const obj = rawResult as {
            readonly submitted?: unknown;
            readonly text?: unknown;
          };
          if (obj.submitted === false) {
            return null;
          }
          if (typeof obj.text === 'string') {
            return obj.text;
          }
        }
        return null;
      } catch {
        return null;
      }
    },

    enableElectronOverlay(): boolean {
      if (disposed || typeof steamworks.electronEnableSteamOverlay !== 'function') {
        return false;
      }
      try {
        steamworks.electronEnableSteamOverlay();
        return true;
      } catch {
        return false;
      }
    },

    dispose(): void {
      disposed = true;
    },
  };
}

/**
 * Registers all 16 Steam IPC handlers on Electron's `ipcMain` with strict sender
 * verification and argument type validation.
 */
export function registerSteamIpcHandlers(
  ipcMain: Pick<IpcMain, 'handle' | 'removeHandler'>,
  getSteamBridge: () => BroughtSteamBridge,
  ensureSender: (sender: WebContents) => unknown,
): void {
  const steamChannels = [
    BROUGHT_IPC_CHANNELS.steamIsAvailable,
    BROUGHT_IPC_CHANNELS.steamGetUserInfo,
    BROUGHT_IPC_CHANNELS.steamIsSteamDeck,
    BROUGHT_IPC_CHANNELS.steamUnlockAchievement,
    BROUGHT_IPC_CHANNELS.steamClearAchievement,
    BROUGHT_IPC_CHANNELS.steamGetAchievement,
    BROUGHT_IPC_CHANNELS.steamGetStatInt,
    BROUGHT_IPC_CHANNELS.steamSetStatInt,
    BROUGHT_IPC_CHANNELS.steamStoreStats,
    BROUGHT_IPC_CHANNELS.steamSetRichPresence,
    BROUGHT_IPC_CHANNELS.steamCloudIsEnabled,
    BROUGHT_IPC_CHANNELS.steamCloudReadFile,
    BROUGHT_IPC_CHANNELS.steamCloudWriteFile,
    BROUGHT_IPC_CHANNELS.steamCloudDeleteFile,
    BROUGHT_IPC_CHANNELS.steamCloudListFiles,
    BROUGHT_IPC_CHANNELS.steamShowGamepadTextInput,
  ] as const;

  for (const channel of steamChannels) {
    ipcMain.removeHandler(channel);
  }

  ipcMain.handle(BROUGHT_IPC_CHANNELS.steamIsAvailable, (event) => {
    ensureSender(event.sender);
    return getSteamBridge().isAvailable();
  });

  ipcMain.handle(BROUGHT_IPC_CHANNELS.steamGetUserInfo, (event) => {
    ensureSender(event.sender);
    return getSteamBridge().getUserInfo();
  });

  ipcMain.handle(BROUGHT_IPC_CHANNELS.steamIsSteamDeck, (event) => {
    ensureSender(event.sender);
    return getSteamBridge().isSteamDeck();
  });

  ipcMain.handle(BROUGHT_IPC_CHANNELS.steamUnlockAchievement, (event, name: unknown) => {
    ensureSender(event.sender);
    if (typeof name !== 'string') {
      throw new Error('Steam achievement name must be a string.');
    }
    return getSteamBridge().unlockAchievement(name);
  });

  ipcMain.handle(BROUGHT_IPC_CHANNELS.steamClearAchievement, (event, name: unknown) => {
    ensureSender(event.sender);
    if (typeof name !== 'string') {
      throw new Error('Steam achievement name must be a string.');
    }
    return getSteamBridge().clearAchievement(name);
  });

  ipcMain.handle(BROUGHT_IPC_CHANNELS.steamGetAchievement, (event, name: unknown) => {
    ensureSender(event.sender);
    if (typeof name !== 'string') {
      throw new Error('Steam achievement name must be a string.');
    }
    return getSteamBridge().getAchievement(name);
  });

  ipcMain.handle(BROUGHT_IPC_CHANNELS.steamGetStatInt, (event, name: unknown) => {
    ensureSender(event.sender);
    if (typeof name !== 'string') {
      throw new Error('Steam stat name must be a string.');
    }
    return getSteamBridge().getStatInt(name);
  });

  ipcMain.handle(
    BROUGHT_IPC_CHANNELS.steamSetStatInt,
    (event, name: unknown, value: unknown) => {
      ensureSender(event.sender);
      if (typeof name !== 'string') {
        throw new Error('Steam stat name must be a string.');
      }
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new Error('Steam stat value must be a finite number.');
      }
      return getSteamBridge().setStatInt(name, value);
    },
  );

  ipcMain.handle(BROUGHT_IPC_CHANNELS.steamStoreStats, (event) => {
    ensureSender(event.sender);
    return getSteamBridge().storeStats();
  });

  ipcMain.handle(
    BROUGHT_IPC_CHANNELS.steamSetRichPresence,
    (event, key: unknown, value: unknown) => {
      ensureSender(event.sender);
      if (typeof key !== 'string') {
        throw new Error('Steam Rich Presence key must be a string.');
      }
      if (value !== null && typeof value !== 'string') {
        throw new Error('Steam Rich Presence value must be a string or null.');
      }
      return getSteamBridge().setRichPresence(key, value);
    },
  );

  ipcMain.handle(BROUGHT_IPC_CHANNELS.steamCloudIsEnabled, (event) => {
    ensureSender(event.sender);
    return getSteamBridge().cloudIsEnabled();
  });

  ipcMain.handle(BROUGHT_IPC_CHANNELS.steamCloudReadFile, (event, name: unknown) => {
    ensureSender(event.sender);
    if (typeof name !== 'string') {
      throw new Error('Steam Cloud file name must be a string.');
    }
    return getSteamBridge().cloudReadFile(name);
  });

  ipcMain.handle(
    BROUGHT_IPC_CHANNELS.steamCloudWriteFile,
    (event, name: unknown, data: unknown) => {
      ensureSender(event.sender);
      if (typeof name !== 'string') {
        throw new Error('Steam Cloud file name must be a string.');
      }
      if (typeof data !== 'string') {
        throw new Error('Steam Cloud file data must be a string.');
      }
      return getSteamBridge().cloudWriteFile(name, data);
    },
  );

  ipcMain.handle(BROUGHT_IPC_CHANNELS.steamCloudDeleteFile, (event, name: unknown) => {
    ensureSender(event.sender);
    if (typeof name !== 'string') {
      throw new Error('Steam Cloud file name must be a string.');
    }
    return getSteamBridge().cloudDeleteFile(name);
  });

  ipcMain.handle(BROUGHT_IPC_CHANNELS.steamCloudListFiles, (event) => {
    ensureSender(event.sender);
    return getSteamBridge().cloudListFiles();
  });

  ipcMain.handle(
    BROUGHT_IPC_CHANNELS.steamShowGamepadTextInput,
    (event, rawOptions: unknown) => {
      ensureSender(event.sender);
      if (
        rawOptions !== undefined &&
        (typeof rawOptions !== 'object' || rawOptions === null || Array.isArray(rawOptions))
      ) {
        throw new Error('Steam gamepad text input options must be an object.');
      }
      const opts = rawOptions as Record<string, unknown> | undefined;
      const sanitized: BroughtGamepadTextInputOptions | undefined =
        opts === undefined
          ? undefined
          : {
              ...(typeof opts.description === 'string'
                ? { description: opts.description }
                : {}),
              ...(typeof opts.existingText === 'string'
                ? { existingText: opts.existingText }
                : {}),
              ...(typeof opts.maxLength === 'number' && Number.isFinite(opts.maxLength)
                ? { maxLength: Math.trunc(opts.maxLength) }
                : {}),
              ...(opts.multiline !== undefined ? { multiline: Boolean(opts.multiline) } : {}),
              ...(opts.password !== undefined ? { password: Boolean(opts.password) } : {}),
            };
      return getSteamBridge().showGamepadTextInput(sanitized);
    },
  );
}
