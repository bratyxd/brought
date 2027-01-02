/**
 * Shared runtime-agnostic contract types for the Brought engine.
 *
 * This module must remain 100% pure TypeScript with ZERO DOM, Electron,
 * PixiJS, or Node.js imports so it can be safely imported by deterministic
 * headless simulation code as well as renderer, audio, Electron, Vite, and CLI subpaths.
 */

/**
 * Desktop window presentation mode.
 *
 * - `'borderless'`: Borderless fullscreen covering the active display (Brought default).
 * - `'windowed'`: Standard OS-framed resizable window (defaults to 1280x720).
 * - `'fullscreen'`: Native exclusive/OS fullscreen.
 */
export type BroughtWindowMode = 'borderless' | 'windowed' | 'fullscreen';

/**
 * Supported hardware-accelerated GPU rendering backends.
 *
 * Brought intentionally excludes `'canvas'` so filters, meshes, and optional 3D
 * views never silently degrade into an unsupported software 2D backend.
 */
export type BroughtRendererBackend = 'webgpu' | 'webgl';

/**
 * Renderer configuration shared across Web and Electron desktop targets.
 *
 * WebGPU is top priority everywhere:
 * - On Web, Brought always tries WebGPU first (`['webgpu', 'webgl']`) and falls
 *   back to WebGL2 only when WebGPU is unavailable.
 * - On Electron desktop, Electron GPU/WebGPU flags and the secure `brought://`
 *   context are always enabled out-of-the-box so WebGPU is active by default.
 */
export interface BroughtRendererConfig {
  /**
   * Ordered backend preference passed to PixiJS `Application.init({ preference })`.
   * Defaults to `['webgpu', 'webgl']` (WebGPU-first, WebGL2 fallback only).
   */
  readonly preference?: readonly BroughtRendererBackend[];
  /**
   * When `true` and running inside the Brought Electron desktop shell, fail fast
   * if renderer initialization does not resolve to `'webgpu'`.
   * When `false` (default), WebGPU is still enabled and tried first, emitting a
   * clear diagnostic warning if an unexpected WebGL2 fallback occurs on desktop.
   */
  readonly webgpuRequiredOnDesktop?: boolean;
  /**
   * When `true`, enforce WebGPU on all platforms (Web + Desktop) with no WebGL2
   * fallback (`preference: ['webgpu']`). Defaults to `false`.
   */
  readonly requireWebGpu?: boolean;
  /** Enable MSAA antialiasing on the primary renderer surface. Defaults to `true`. */
  readonly antialias?: boolean;
  /** Optional explicit device pixel ratio override. */
  readonly resolution?: number;
  /** Automatically scale canvas CSS dimensions by resolution. Defaults to `true`. */
  readonly autoDensity?: boolean;
  /** Default stage/clear background color. Defaults to `'#000000'`. */
  readonly backgroundColor?: string | number;
  /** GPU adapter power preference hint. Defaults to `'high-performance'`. */
  readonly powerPreference?: 'high-performance' | 'low-power';
}

/**
 * Canonical resolved renderer defaults (WebGPU-first everywhere, never `'canvas'`).
 */
export const DEFAULT_BROUGHT_RENDERER_CONFIG = {
  preference: ['webgpu', 'webgl'] as readonly BroughtRendererBackend[],
  webgpuRequiredOnDesktop: false,
  requireWebGpu: false,
  antialias: true,
  autoDensity: true,
  backgroundColor: '#000000',
  powerPreference: 'high-performance',
} as const satisfies Required<Omit<BroughtRendererConfig, 'resolution'>>;

/**
 * Self-hosted Draco decoder URL pair for offline 3D glTF/GLB loading (`brought/render3d`).
 */
export interface BroughtDracoDecoderUrls {
  readonly jsUrl?: string;
  readonly wasmUrl?: string;
}

/**
 * Draco decoder URL configuration for offline / self-hosted Steam & Web 3D builds.
 *
 * Pass either a base directory URL (e.g. `'./draco'` or `'/draco'`, resolving
 * `draco_wasm_wrapper.js` and `draco_decoder.wasm`) or explicit `{ jsUrl, wasmUrl }`
 * overrides.
 */
export type BroughtDracoDecoderPathConfig = string | BroughtDracoDecoderUrls;

/**
 * Callback invoked whenever the renderer canvas resizes.
 */
export type BroughtRendererResizeListener = (
  width: number,
  height: number,
) => void;

/**
 * Diagnostic payload forwarded to renderer context-loss and context-restored listeners.
 */
export interface BroughtRendererContextEvent {
  readonly backend: BroughtRendererBackend;
  readonly reason?: string;
  readonly nativeEvent?: unknown;
}

/**
 * Listener invoked on GPU/WebGL context loss or restoration.
 */
export type BroughtRendererContextListener = (
  event: BroughtRendererContextEvent,
) => void;

/**
 * Runtime-agnostic 2D renderer initialization options shared by `brought/render`
 * (zero `@pixi/3d` imports or 3D fields).
 */
export interface BroughtRenderer2DOptions extends BroughtRendererConfig {
  /** Logical canvas width in CSS pixels (ignored when `resizeTo` is active). */
  readonly width?: number;
  /** Logical canvas height in CSS pixels (ignored when `resizeTo` is active). */
  readonly height?: number;
  /**
   * Whether `app.ticker` should start automatically.
   *
   * Defaults to `false` so Ritmo's fixed-step loop owns frame timing cleanly and calls
   * `renderer.renderFrame()`.
   */
  readonly autoStart?: boolean;
  /**
   * Pass `releaseGlobalResources: true` to `app.destroy(...)` when tearing down and
   * recreating an application in the same tab. Defaults to `false`.
   */
  readonly releaseGlobalResourcesOnDispose?: boolean;
  /**
   * Remove the canvas element from the DOM during `dispose()`. Defaults to `true`.
   */
  readonly removeViewOnDispose?: boolean;
}

/**
 * Runtime-agnostic 3D renderer options extending {@link BroughtRenderer2DOptions}
 * for `brought/render3d` (`@pixi/3d` View3D + Draco configuration).
 */
export interface BroughtRenderer3DOptions<
  TView3DOptions = Readonly<Record<string, unknown>>,
> extends BroughtRenderer2DOptions {
  /**
   * Enable the `@pixi/3d` 3D pipeline by mounting a `View3D` between `background2d`
   * and `world2d`, plus a dedicated `world3d` child container inside `view3d.root`.
   */
  readonly enable3D?: boolean;
  /**
   * Optional overrides forwarded to `new View3D(...)` when 3D is enabled.
   * Defaults `toneMapping` to `'aces'` and `autoResize` to `true` (unless explicit width/height are given).
   */
  readonly view3d?: TView3DOptions;
  /**
   * Configure self-hosted Draco decoder URLs before initialization so desktop/offline
   * builds never fetch decoders from Google's CDN.
   */
  readonly dracoDecoderPath?: BroughtDracoDecoderPathConfig;
}

/**
 * Target display selector for multi-monitor desktop & Steam PC launches.
 *
 * - `'primary'`: OS primary display (default).
 * - `'external'`: First non-primary display (falls back to primary if only one display is attached).
 * - `number`: 0-based index into `screen.getAllDisplays()`, or an Electron display `id`.
 */
export type BroughtDisplaySelector = 'primary' | 'external' | number;

/**
 * Chromium media autoplay policy configured before `app.whenReady()`.
 *
 * - `'no-user-gesture-required'`: Allows desktop/Steam games to play intro/menu audio immediately on launch.
 * - `'default'`: Standard Chromium autoplay behavior.
 */
export type BroughtAutoplayPolicy = 'no-user-gesture-required' | 'default';

/**
 * Serializable monitor descriptor returned by Electron display helpers.
 */
export interface BroughtDisplayInfo {
  readonly id: number;
  readonly index: number;
  readonly label: string;
  readonly primary: boolean;
  readonly bounds: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  };
  readonly workArea: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  };
  readonly scaleFactor: number;
  readonly rotation: number;
  /** Display refresh rate in Hz when reported by the OS/Electron (e.g. `60`, `120`, `144`). */
  readonly displayFrequency?: number;
}

/**
 * Steam / Steamworks SDK desktop integration configuration (`brought.config.json`).
 */
export interface BroughtSteamConfig {
  /** Enable Steamworks SDK initialization in Electron desktop builds. Defaults to `false`. */
  readonly enabled?: boolean;
  /** Numeric Steam App ID (e.g. `480` for Spacewar local dev testing). */
  readonly appId?: number;
  /**
   * Call Steam's `RestartAppIfNecessary(appId)` during Electron startup when launched outside Steam.
   * Defaults to `false` in development; recommended `true` for Steam depot builds.
   */
  readonly restartAppIfNecessary?: boolean;
  /** Enable Steam Cloud (`ISteamRemoteStorage`) save sync integration. Defaults to `false`. */
  readonly cloudSaves?: boolean;
  /** Scope local `userData` save directories by active Steam64 ID on multi-account PCs. Defaults to `true`. */
  readonly steamIdScopedStorage?: boolean;
  /** Apply Steam Overlay-compatible GPU/window presentation flags in Electron. Defaults to `true`. */
  readonly overlaySafe?: boolean;
}

/**
 * Active Steam user identity and runtime metadata returned by {@link BroughtSteamBridge.getUserInfo}.
 */
export interface BroughtSteamUserInfo {
  readonly steamId: string;
  readonly personaName: string;
  readonly isSteamDeck: boolean;
  readonly appId: number;
}

/**
 * Metadata record describing a single file persisted in Steam Cloud.
 */
export interface BroughtSteamCloudFileInfo {
  readonly name: string;
  readonly size: number;
}

/**
 * Options for invoking Steam's gamepad on-screen keyboard (Steam Deck / Big Picture).
 */
export interface BroughtGamepadTextInputOptions {
  readonly description?: string;
  readonly existingText?: string;
  readonly maxLength?: number;
  readonly multiline?: boolean;
  readonly password?: boolean;
}

/**
 * Sandboxed Steamworks IPC bridge exposed on `window.broughtDesktop.steam`
 * inside Steam-enabled Electron desktop shells.
 */
export interface BroughtSteamBridge {
  /** Returns `true` when the Steamworks client is initialized and connected. */
  isAvailable(): Promise<boolean>;
  /** Returns active Steam user info (`steamId`, `personaName`, `isSteamDeck`, `appId`), or `null` when unavailable. */
  getUserInfo(): Promise<BroughtSteamUserInfo | null>;
  /** Returns `true` when running on Steam Deck (SteamOS / handheld Big Picture). */
  isSteamDeck(): Promise<boolean>;
  /** Unlock a Steam achievement by API name. Returns `true` on success. */
  unlockAchievement(name: string): Promise<boolean>;
  /** Clear a Steam achievement by API name. Returns `true` on success. */
  clearAchievement(name: string): Promise<boolean>;
  /** Query whether a Steam achievement is currently unlocked. */
  getAchievement(name: string): Promise<boolean>;
  /** Read an integer Steam stat by API name, or `null` when unavailable. */
  getStatInt(name: string): Promise<number | null>;
  /** Set an integer Steam stat by API name (call `storeStats()` to flush). Returns `true` on success. */
  setStatInt(name: string, value: number): Promise<boolean>;
  /** Persist modified achievements and stats to Steam servers. Returns `true` on success. */
  storeStats(): Promise<boolean>;
  /** Set or clear (`null` / `''`) a Steam Rich Presence key-value pair. Returns `true` on success. */
  setRichPresence(key: string, value: string | null): Promise<boolean>;
  /** Query whether Steam Cloud is enabled for both the user account and this app. */
  cloudIsEnabled(): Promise<boolean>;
  /** Read a UTF-8 file from Steam Cloud, or `null` when absent or unavailable. */
  cloudReadFile(name: string): Promise<string | null>;
  /** Write a UTF-8 file to Steam Cloud. Returns `true` on success. */
  cloudWriteFile(name: string, data: string): Promise<boolean>;
  /** Delete a file from Steam Cloud. Returns `true` on success. */
  cloudDeleteFile(name: string): Promise<boolean>;
  /** List files currently stored in Steam Cloud for this app. */
  cloudListFiles(): Promise<readonly BroughtSteamCloudFileInfo[]>;
  /** Open the Steam / Steam Deck gamepad on-screen keyboard and return submitted text, or `null` if cancelled/unavailable. */
  showGamepadTextInput(
    options?: BroughtGamepadTextInputOptions,
  ): Promise<string | null>;
}

/**
 * Desktop window and Electron runtime configuration.
 */
export interface BroughtDesktopConfig {
  /** Window title override (falls back to `BroughtGameConfig.name`). */
  readonly title?: string;
  /** Reverse-DNS application ID for Electron and electron-builder (e.g. `com.bratyxd.mygame`). */
  readonly appId?: string;
  /** Initial window mode. Defaults to `'borderless'`. */
  readonly windowMode?: BroughtWindowMode;
  /** Windowed-mode width in CSS pixels. Defaults to `1280`. */
  readonly width?: number;
  /** Windowed-mode height in CSS pixels. Defaults to `720`. */
  readonly height?: number;
  /** Minimum windowed width in CSS pixels. Defaults to `640`. */
  readonly minWidth?: number;
  /** Minimum windowed height in CSS pixels. Defaults to `360`. */
  readonly minHeight?: number;
  /** Whether the window can be resized in `'windowed'` mode. Defaults to `true`. */
  readonly resizable?: boolean;
  /** Background hex color shown before first frame renders. Defaults to `'#000000'`. */
  readonly backgroundColor?: string;
  /**
   * Keyboard accelerator / key name that toggles between `'borderless'` and `'windowed'`.
   * Defaults to `'F11'`. Pass `false` to disable the built-in toggle.
   */
  readonly toggleFullscreenKey?: string | false;
  /** Open Chromium DevTools automatically on launch (recommended dev-only). */
  readonly devTools?: boolean;
  /**
   * Emit `Cross-Origin-Opener-Policy: same-origin` and
   * `Cross-Origin-Embedder-Policy: require-corp` on the custom desktop scheme
   * so `SharedArrayBuffer` is available. Defaults to `false`.
   */
  readonly crossOriginIsolated?: boolean;
  /**
   * When `true`, treat failure to initialize WebGPU on Electron desktop as a fatal
   * error rather than warning and falling back to WebGL2.
   * WebGPU flags and secure `brought://` context are ALWAYS enabled on desktop
   * regardless of this flag. Defaults to `false`.
   */
  readonly webgpuRequiredOnDesktop?: boolean;
  /**
   * Opt-in unsafe WebGPU / GPU blocklist bypass flags for testing, CI SwiftShader,
   * or legacy GPUs. Can also be enabled via `BROUGHT_UNSAFE_WEBGPU=1`. Defaults to `false`.
   */
  readonly webgpuUnsafe?: boolean;
  /** Custom privileged secure protocol scheme serving `dist-web/`. Defaults to `'brought'`. */
  readonly scheme?: string;
  /** Path to the built static web directory relative to the app root. Defaults to `'dist-web'`. */
  readonly distWebDir?: string;
  /** Optional path to the application window icon. */
  readonly icon?: string;
  /**
   * Chromium autoplay policy applied before `app.whenReady()`.
   * Use `'no-user-gesture-required'` to play intro/menu audio immediately on desktop launch.
   * Defaults to `'default'`.
   */
  readonly autoplayPolicy?: BroughtAutoplayPolicy;
  /** Target monitor (`'primary'`, `'external'`, 0-based index, or display ID). Defaults to `'primary'`. */
  readonly display?: BroughtDisplaySelector;
  /** Hide the OS cursor inside the window via injected CSS (e.g. for custom/gamepad cursors). Defaults to `false`. */
  readonly hideCursor?: boolean;
  /** Extra Chromium command-line switches appended before `app.whenReady()`. */
  readonly chromiumSwitches?: readonly string[];
  /**
   * Throttle timers and animations while the window is unfocused/backgrounded.
   * Set to `false` for netcode hosts or desktop games that must keep stepping when unfocused.
   * Defaults to `true`.
   */
  readonly backgroundThrottling?: boolean;
  /**
   * Electron session permissions granted to the game window.
   * Defaults to `['fullscreen', 'pointerLock']`.
   */
  readonly allowedPermissions?: readonly string[];
  /**
   * Persist windowed bounds and presentation mode in `userData` across launches
   * (with multi-monitor visibility clamping). Defaults to `true`.
   */
  readonly persistWindowState?: boolean;
  /**
   * Acquire Electron's single-instance lock and focus the existing window on duplicate launches.
   * Defaults to `true`.
   */
  readonly singleInstance?: boolean;
}

/**
 * Canonical resolved desktop defaults.
 */
export const DEFAULT_BROUGHT_DESKTOP_CONFIG = {
  windowMode: 'borderless',
  width: 1280,
  height: 720,
  minWidth: 640,
  minHeight: 360,
  resizable: true,
  backgroundColor: '#000000',
  toggleFullscreenKey: 'F11',
  devTools: false,
  crossOriginIsolated: false,
  webgpuRequiredOnDesktop: false,
  webgpuUnsafe: false,
  scheme: 'brought',
  distWebDir: 'dist-web',
  autoplayPolicy: 'default' as BroughtAutoplayPolicy,
  display: 'primary' as BroughtDisplaySelector,
  hideCursor: false,
  chromiumSwitches: [] as readonly string[],
  backgroundThrottling: true,
  allowedPermissions: ['fullscreen', 'pointerLock'] as readonly string[],
  persistWindowState: true,
  singleInstance: true,
} as const satisfies Required<
  Omit<BroughtDesktopConfig, 'title' | 'appId' | 'icon'>
>;

/**
 * Optional unified logging defaults in `brought.config.json` (consumed by `brought/logging` and `brought/electron`).
 */
export interface BroughtLoggingConfig {
  /** Minimum severity level. Defaults to `'info'` in production and `'debug'` in dev. */
  readonly level?: 'trace' | 'debug' | 'info' | 'warn' | 'error' | 'fatal' | 'none';
  /** In-memory FIFO ring buffer capacity. Defaults to `2000`. */
  readonly maxEntries?: number;
  /** Desktop `engine.log` FIFO rolling line cap. Defaults to `10000`. */
  readonly maxFileLines?: number;
  /** Desktop `crash.log` FIFO rolling line cap. Defaults to `2000`. */
  readonly crashLogMaxLines?: number;
  /** Redact sensitive fields & OS home paths before writing sinks. Defaults to `true`. */
  readonly redact?: boolean;
}

/**
 * Optional unified 3-lane save defaults in `brought.config.json` (consumed by `brought/save`).
 */
export interface BroughtSaveConfig {
  /** Storage namespace / IndexedDB database prefix. Defaults to the game `id`. */
  readonly namespace?: string;
  /** Default compression codec for envelope/chunked lanes. Defaults to `'gzip'`. */
  readonly defaultCompression?: 'none' | 'gzip' | 'deflate';
  /** Maximum decompressed payload size in bytes (zip-bomb guard). Defaults to `16777216` (16 MiB). */
  readonly maxUncompressedBytes?: number;
  /** Rotate prior primary saves into `.bak` before replacing. Defaults to `true`. */
  readonly backupOnWrite?: boolean;
}

/**
 * Top-level Brought game configuration (consumed by CLI, Vite preset, Electron shell, and runtime).
 */
export interface BroughtGameConfig {
  /** Machine-safe slug / package identifier (e.g. `'star-drifter'`). */
  readonly id: string;
  /** Human-readable game title. */
  readonly name: string;
  /** Semantic game version string (e.g. `'0.1.0'`). */
  readonly version?: string;
  /** Fixed simulation tick rate in Hz. Defaults to `60`. */
  readonly targetFps?: number;
  /**
   * Enable `Cross-Origin-Opener-Policy: same-origin` and
   * `Cross-Origin-Embedder-Policy: require-corp` across both Web (Vite dev/preview)
   * and Electron desktop (`brought://`) targets unless overridden by `web.crossOriginIsolated`
   * or `desktop.crossOriginIsolated`. Defaults to `false`.
   */
  readonly crossOriginIsolated?: boolean;
  /** Renderer settings (WebGPU-first everywhere; WebGL2 fallback only on WebGPU unavailability). */
  readonly renderer?: BroughtRendererConfig;
  /** Optional desktop (Electron) settings. */
  readonly desktop?: BroughtDesktopConfig;
  /** Optional Steam / Steamworks SDK desktop integration settings. */
  readonly steam?: BroughtSteamConfig;
  /** Optional web bundle settings. */
  readonly web?: {
    readonly base?: string;
    readonly outDir?: string;
    readonly crossOriginIsolated?: boolean;
  };
  /** Optional unified logging settings (`brought/logging` + Electron rotating file logger). */
  readonly logging?: BroughtLoggingConfig;
  /** Optional unified 3-lane save settings (`brought/save`). */
  readonly save?: BroughtSaveConfig;
}

/**
 * Fully normalized renderer section of {@link ResolvedBroughtGameConfig}.
 */
export interface ResolvedBroughtRendererConfig
  extends Readonly<Required<Omit<BroughtRendererConfig, 'resolution'>>> {
  readonly resolution?: number;
}

/**
 * Fully normalized desktop section of {@link ResolvedBroughtGameConfig}.
 */
export interface ResolvedBroughtDesktopConfig
  extends Readonly<
    Required<Omit<BroughtDesktopConfig, 'title' | 'appId' | 'icon'>>
  > {
  readonly title: string;
  readonly appId: string;
  readonly icon?: string;
}

/**
 * Fully normalized web bundle section of {@link ResolvedBroughtGameConfig}.
 */
export interface ResolvedBroughtWebConfig {
  readonly base: string;
  readonly outDir: string;
  readonly crossOriginIsolated?: boolean;
}

/**
 * Canonical normalized Brought game configuration shared identically across
 * `brought/core` (`defineGameConfig`) and `brought/electron` (`resolveBroughtGameConfig` / `loadBroughtGameConfig`).
 */
export interface ResolvedBroughtGameConfig extends BroughtGameConfig {
  readonly id: string;
  readonly name: string;
  readonly title: string;
  readonly appId: string;
  readonly version: string;
  readonly targetFps: number;
  readonly renderer: ResolvedBroughtRendererConfig;
  readonly desktop: ResolvedBroughtDesktopConfig;
  readonly web: ResolvedBroughtWebConfig;
}

/**
 * System power / lock lifecycle events pushed from Electron's `powerMonitor`.
 */
export type BroughtPowerEvent =
  | 'suspend'
  | 'resume'
  | 'lock-screen'
  | 'unlock-screen';

/**
 * Metadata-enriched read outcome returned by {@link BroughtDesktopStorageBridge.readWithMeta}.
 */
export interface BroughtDesktopStorageReadMeta {
  /** UTF-8 file payload, or `null` when neither primary nor `.bak` exists. */
  readonly data: string | null;
  /** `true` when primary was missing/unreadable and data was recovered from `.bak`. */
  readonly loadedFromBackup: boolean;
  /** UTF-8 byte length of `data` (`0` when `data === null`). */
  readonly bytes: number;
}

/**
 * Sandboxed atomic file storage bridge exposed on `window.broughtDesktop.storage`,
 * rooted inside Electron's `app.getPath('userData')` saves directory.
 *
 * Keys must be relative path-safe identifiers (no traversal, null bytes, or drive prefixes).
 */
export interface BroughtDesktopStorageBridge {
  /** Read a stored UTF-8 payload by key, or `null` when missing. */
  read(key: string): Promise<string | null>;
  /** Read a stored payload with `.bak` fallback metadata (`{ data, loadedFromBackup, bytes }`). */
  readWithMeta?(key: string): Promise<BroughtDesktopStorageReadMeta>;
  /** Read the companion `.bak` backup UTF-8 payload for `key`, or `null` when absent. */
  readBackup?(key: string): Promise<string | null>;
  /** Read raw binary bytes by key, or `null` when missing (zero-Base64 binary fast path). */
  readBytes?(key: string): Promise<Uint8Array | null>;
  /** Read the companion `.bak` backup raw binary bytes for `key`, or `null` when absent. */
  readBackupBytes?(key: string): Promise<Uint8Array | null>;
  /** Atomically write a UTF-8 payload under `key` (temp-file + rename with backup protection). */
  write(key: string, data: string): Promise<void>;
  /** Atomically write raw binary bytes under `key` (temp-file + fsync + `.bak` rotation + rename). */
  writeBytes?(key: string, data: Uint8Array): Promise<void>;
  /** Delete a stored entry by key (resolves cleanly if already absent). */
  remove(key: string): Promise<void>;
  /** List stored keys (optionally filtered by prefix) in deterministic sorted order. */
  list(prefix?: string): Promise<readonly string[]>;
  /** Reveal the game's `userData` storage directory in the OS file explorer. Returns `true` if opened. */
  revealDir(): Promise<boolean>;
}

/**
 * Wire payload sent from renderer code to Electron's rotating file logger (`window.broughtDesktop.logs`).
 */
export interface BroughtDesktopLogEntry {
  readonly timestampMs: number;
  readonly level: 'trace' | 'debug' | 'info' | 'warn' | 'error' | 'fatal';
  readonly category: string;
  readonly message: string;
  readonly formatted: string;
  readonly data?: Readonly<Record<string, unknown>>;
}

/**
 * Sandboxed rotating file-logging and diagnostic-bundle bridge exposed on
 * `window.broughtDesktop.logs` inside Electron desktop shells.
 */
export interface BroughtDesktopLogBridge {
  /** Append a batch of structured entries to `userData/logs/engine.log`. */
  append(entries: readonly BroughtDesktopLogEntry[]): Promise<void> | void;
  /** Flush buffered log file writes and enforce exact line caps on disk. */
  flush(): Promise<void> | void;
  /** Read the last `maxLines` lines from a desktop log file (`'engine.log'`, `'crash.log'`). */
  readTail(
    fileName: string,
    maxLines?: number,
  ): Promise<readonly string[] | string | null>;
  /** Write a privacy-redacted diagnostic bundle JSON file into `userData/diagnostics/` and return its path. */
  writeDiagnosticBundle(fileName: string, jsonContent: string): Promise<string | null>;
  /** Alias for {@link writeDiagnosticBundle} used by `brought/logging` diagnostics helpers. */
  saveDiagnosticBundle?(fileName: string, jsonContent: string): Promise<string | null>;
  /** Reveal `userData/logs/` (default) or `userData/diagnostics/` in the OS file explorer. */
  revealDir(kind?: 'logs' | 'diagnostics'): Promise<boolean>;
  /** Reveal `userData/logs/` in the OS file explorer. */
  revealLogsDir?(): Promise<boolean>;
  /** Reveal `userData/diagnostics/` in the OS file explorer. */
  revealDiagnosticsDir?(): Promise<boolean>;
}

/**
 * Narrow, security-hardened bridge exposed by `brought/electron/preload`
 * onto `window.broughtDesktop` via `contextBridge.exposeInMainWorld`.
 */
export interface BroughtDesktopBridge {
  /** Always `true` when running inside the Brought Electron desktop shell. */
  readonly isDesktop: true;
  /** Host operating system platform (`'win32'`, `'darwin'`, `'linux'`, etc.). */
  readonly platform: string;
  /** Embedded runtime versions provided by Electron. */
  readonly versions: {
    readonly electron: string;
    readonly chrome: string;
    readonly node: string;
  };
  /** Query the current desktop window mode. */
  getWindowMode(): Promise<BroughtWindowMode>;
  /** Switch the desktop window to the requested mode (`'borderless'`, `'windowed'`, or `'fullscreen'`). */
  setWindowMode(mode: BroughtWindowMode): Promise<BroughtWindowMode>;
  /** Toggle between `'borderless'` (or `'fullscreen'`) and `'windowed'` (1280x720 resizable). */
  toggleWindowMode(): Promise<BroughtWindowMode>;
  /** Query whether the main game window currently has OS focus. */
  isFocused(): Promise<boolean>;
  /** Request a clean application shutdown. */
  quit(): Promise<void>;
  /** Subscribe to window mode changes initiated by OS shortcuts (such as `F11`). Returns an unsubscribe callback. */
  onWindowModeChange(listener: (mode: BroughtWindowMode) => void): () => void;
  /** Subscribe to OS focus/blur changes (`true` when focused, `false` on blur). Returns an unsubscribe callback. */
  onFocusChange?(listener: (focused: boolean) => void): () => void;
  /** Subscribe to OS power/lock lifecycle events (`'suspend'`, `'resume'`, `'lock-screen'`, `'unlock-screen'`). Returns an unsubscribe callback. */
  onPowerEvent?(listener: (event: BroughtPowerEvent) => void): () => void;
  /** Open an allowlisted external `https:` or `mailto:` URL in the user's default browser/client. Returns `true` if opened. */
  openExternal?(url: string): Promise<boolean>;
  /** Toggle OS cursor visibility inside the window (`false` hides the OS cursor when rendering a custom or gamepad cursor). */
  setCursorVisible?(visible: boolean): Promise<boolean>;
  /** List all connected OS displays in deterministic order. */
  getDisplays?(): Promise<readonly BroughtDisplayInfo[]>;
  /** Move the window to the display matching the selector (`'primary'`, `'external'`, 0-based index, or display ID). */
  moveToDisplay?(selector: BroughtDisplaySelector): Promise<BroughtDisplayInfo | null>;
  /** Sandboxed `userData` save/settings file storage bridge. */
  readonly storage?: BroughtDesktopStorageBridge;
  /** Sandboxed `userData` rotating file logger & diagnostic bundle bridge. */
  readonly logs?: BroughtDesktopLogBridge;
  /** Optional Steamworks SDK IPC bridge for Steam achievements, stats, rich presence, Cloud saves, and Steam Deck OSK. */
  readonly steam?: BroughtSteamBridge;
}

/**
 * Storage backend identifier for {@link SaveStorageService}.
 */
export type SaveStorageBackend =
  | 'memory'
  | 'web'
  | 'desktop'
  | 'steam-cloud'
  | 'custom';

/**
 * Metadata record describing a persisted save slot.
 */
export interface SaveSlotMeta {
  /** Unique slot identifier (e.g. `'slot-1'`, `'autosave'`). */
  readonly slotId: string;
  /** Host-generated ISO-8601 timestamp when the slot was saved. */
  readonly savedAt: string;
  /** Optional game save schema version number. */
  readonly schemaVersion?: number;
  /** Optional Ritmo snapshot schema fingerprint. */
  readonly schemaFingerprint?: string;
  /** Optional deterministic simulation step counter (`Clock.Time.step`). */
  readonly playtimeSteps?: number;
  /** Optional elapsed playtime in seconds. */
  readonly playtimeSeconds?: number;
  /** Optional player-facing label (chapter, location, profile name). */
  readonly label?: string;
  /** Optional integrity / snapshot checksum string. */
  readonly checksum?: string;
  /** Optional game-specific JSON-serializable metadata fields. */
  readonly extra?: Readonly<Record<string, unknown>>;
}

/**
 * Versioned persistence envelope wrapping a save slot's metadata and payload.
 */
export interface SaveSlotEnvelope<TSnapshot = unknown> {
  /** Envelope container format version (starts at `1`). */
  readonly formatVersion: number;
  /** Save slot metadata summary. */
  readonly meta: SaveSlotMeta;
  /** JSON-serializable simulation snapshot payload. */
  readonly snapshot: TSnapshot;
}

/**
 * Runtime-agnostic host/view persistence service contract bridging Electron
 * `userData` storage, Web `localStorage`/IndexedDB, and headless memory stores.
 *
 * Register via `Descriptor.Service<SaveStorageService>()('Game/SaveStorage')`
 * and keep all actual I/O strictly outside `src/sim/`.
 */
export interface SaveStorageService {
  /** `true` for in-memory headless stores used in Node tests. */
  readonly isHeadless: boolean;
  /** Active storage backend kind. */
  readonly backend: SaveStorageBackend;
  /** Read a raw UTF-8 string entry by key, or `null` if absent. */
  readRaw(key: string): Promise<string | null>;
  /** Write a raw UTF-8 string entry under `key`. */
  writeRaw(key: string, data: string): Promise<void>;
  /** Remove a raw entry by key (no-op if absent). */
  removeRaw(key: string): Promise<void>;
  /** List raw keys (optionally filtered by prefix) in deterministic sorted order. */
  listKeys(prefix?: string): Promise<readonly string[]>;
  /** Persist a save slot envelope under `slotId`. */
  saveSlot<TSnapshot = unknown>(
    slotId: string,
    envelope: SaveSlotEnvelope<TSnapshot>,
  ): Promise<void>;
  /** Load and parse a save slot envelope by `slotId`, or `null` if absent. */
  loadSlot<TSnapshot = unknown>(
    slotId: string,
  ): Promise<SaveSlotEnvelope<TSnapshot> | null>;
  /** Delete a save slot by `slotId` (no-op if absent). */
  deleteSlot(slotId: string): Promise<void>;
  /** List metadata for all available save slots in deterministic order. */
  listSlots(): Promise<readonly SaveSlotMeta[]>;
  /** Check whether a save slot exists. */
  hasSlot(slotId: string): Promise<boolean>;
  /** Optional helper to open the OS storage directory on desktop builds. */
  revealStorageDir?(): Promise<boolean>;
}

/**
 * Named mixer channels supported by `AudioService`.
 */
export type AudioChannel = 'master' | 'music' | 'sfx' | 'ui' | 'ambient' | 'voice';

/**
 * Sub-channels assignable to individual sound playback calls.
 */
export type AudioBusChannel = Exclude<AudioChannel, 'master'>;

/**
 * Named sound sprite time slice in seconds.
 */
export interface AudioSpriteRegion {
  /** Sprite start offset in seconds. */
  readonly start: number;
  /** Sprite end offset in seconds. */
  readonly end: number;
  /** Optional default playback speed multiplier for this sprite. */
  readonly speed?: number;
}

/**
 * Serializable mixer volume & mute snapshot for settings persistence.
 */
export interface AudioMixState {
  readonly volumes: Readonly<Record<AudioChannel, number>>;
  readonly muted: Readonly<Record<AudioChannel, boolean>>;
}

/**
 * Partial mixer state patch accepted by {@link AudioService.applyMixState}.
 */
export interface AudioMixStatePatch {
  readonly volumes?: Partial<Record<AudioChannel, number>>;
  readonly muted?: Partial<Record<AudioChannel, boolean>>;
}

/**
 * Pure-data DSP filter descriptor applicable to an audio mixer bus channel.
 */
export type AudioChannelFilterOptions =
  | {
      readonly type: 'lowpass' | 'highpass' | 'bandpass';
      /** Cutoff / center frequency in Hz. */
      readonly frequency: number;
      /** Optional resonance / Q factor. */
      readonly q?: number;
    }
  | {
      readonly type: 'reverb';
      /** Impulse response duration in seconds. */
      readonly seconds?: number;
      /** Exponential decay factor. */
      readonly decay?: number;
      /** Reverse impulse response. */
      readonly reverse?: boolean;
    }
  | {
      readonly type: 'distortion';
      /** Distortion amount. */
      readonly amount?: number;
    }
  | {
      readonly type: 'stereo';
      /** Stereo pan in `[-1, 1]`. */
      readonly pan: number;
    }
  | {
      readonly type: 'telephone';
    }
  | {
      readonly type: 'equalizer';
      /** Ten-band gain values in dB (`[-40, 40]`) from 32 Hz to 16 kHz. */
      readonly bands: readonly number[];
    };

/**
 * Options for playing a sound asset through `AudioService`.
 */
export interface AudioPlayOptions {
  /** Mixer bus channel. Defaults to the sound's bound channel or `'sfx'`. */
  readonly channel?: AudioBusChannel;
  /** Per-instance gain in `[0, 1]`. Defaults to `1`. */
  readonly volume?: number;
  /** Whether playback loops until stopped. Defaults to `false`. */
  readonly loop?: boolean;
  /** Playback rate / pitch multiplier. Defaults to `1`. */
  readonly speed?: number;
  /** Stereo pan in `[-1, 1]` (`-1` left, `0` center, `1` right). Defaults to `0`. */
  readonly pan?: number;
  /** Start offset in seconds. */
  readonly start?: number;
  /** Optional end offset in seconds. */
  readonly end?: number;
  /** Optional named sound sprite region to play. */
  readonly sprite?: string;
  /** Stop any prior instance of the same alias before playing. Defaults to `false`. */
  readonly singleInstance?: boolean;
  /** Optional per-alias polyphony cap (drops or steals excess instances). */
  readonly maxInstances?: number;
  /** Optional per-alias minimum interval in milliseconds between triggers. */
  readonly minIntervalMs?: number;
  /** Optional view-side pitch jitter half-range (e.g. `0.05` varies speed by `±5%`). */
  readonly pitchJitter?: number;
  /** Optional view-side gain jitter half-range (e.g. `0.05` varies volume by `±5%`). */
  readonly volumeJitter?: number;
  /** Allow scheduling even while Web Audio is suspended (e.g. looping music). */
  readonly allowWhileLocked?: boolean;
  /** Optional callback fired when playback finishes or is stopped. */
  readonly onEnd?: () => void;
}

/**
 * Active playback handle returned by `AudioService.play` and `AudioService.playSprite`.
 */
export interface AudioPlaybackHandle {
  /** Alias of the playing audio asset. */
  readonly alias: string;
  /** Channel assigned to this playback instance. */
  readonly channel: AudioBusChannel;
  /** Whether the instance is currently playing. */
  readonly isPlaying: boolean;
  /** Normalized playback progress in `[0, 1]`. */
  readonly progress: number;
  /** Stop playback and release the handle. */
  stop(): void;
  /** Pause playback. */
  pause(): void;
  /** Resume paused playback. */
  resume(): void;
  /** Adjust per-instance volume in `[0, 1]`. */
  setVolume(volume: number): void;
  /** Adjust per-instance playback rate / pitch multiplier (`> 0`). */
  setSpeed(speed: number): void;
  /** Adjust per-instance stereo pan in `[-1, 1]`. */
  setPan(pan: number): void;
  /** Smoothly ramp per-instance volume toward `volume` over `durationSeconds`. */
  fadeTo(volume: number, durationSeconds: number): void;
  /** Subscribe to playback completion/stop. Returns an unsubscribe callback. */
  onEnd(listener: () => void): () => void;
}

/**
 * Runtime-agnostic audio facade.
 *
 * Simulation/headless tests use the zero-DOM no-op implementation; browser and
 * Electron views back this interface with `@pixi/sound`.
 */
export interface AudioService {
  /** `true` for the no-op headless implementation used in Node simulation tests. */
  readonly isHeadless: boolean;
  /** Preload an audio asset under an alias. */
  load(alias: string, src: string | readonly string[]): Promise<void>;
  /** Unload a previously loaded audio asset. */
  unload(alias: string): void;
  /** Play a loaded audio asset. Returns `null` when headless, locked one-shot, or alias missing. */
  play(alias: string, options?: AudioPlayOptions): AudioPlaybackHandle | null;
  /** Play a named sprite region of a loaded audio asset. */
  playSprite(
    alias: string,
    sprite: string,
    options?: AudioPlayOptions,
  ): AudioPlaybackHandle | null;
  /** Stop a specific alias, or all playing sounds when omitted. */
  stop(alias?: string): void;
  /** Stop all sounds currently playing on a bus channel. */
  stopChannel(channel: AudioBusChannel): void;
  /** Pause all active playback on a single bus channel. */
  pauseChannel(channel: AudioBusChannel): void;
  /** Resume paused playback on a single bus channel. */
  resumeChannel(channel: AudioBusChannel): void;
  /** Query whether a bus channel is currently paused. */
  isChannelPaused(channel: AudioBusChannel): boolean;
  /** Set channel gain in `[0, 1]`. */
  setVolume(channel: AudioChannel, volume: number): void;
  /** Get current channel gain in `[0, 1]`. */
  getVolume(channel: AudioChannel): number;
  /** Mute or unmute a channel. */
  setMuted(channel: AudioChannel, muted: boolean): void;
  /** Query whether a channel is muted. */
  isMuted(channel: AudioChannel): boolean;
  /** Capture all channel volumes and mute flags for settings persistence. */
  getMixState(): AudioMixState;
  /** Restore channel volumes and mute flags from a saved mix state or partial patch. */
  applyMixState(state: AudioMixStatePatch): void;
  /** Apply DSP filters to a bus channel (no-op in headless/legacy modes). */
  setChannelFilters(
    channel: AudioBusChannel,
    filters: readonly AudioChannelFilterOptions[],
  ): void;
  /** Remove all DSP filters from a bus channel. */
  clearChannelFilters(channel: AudioBusChannel): void;
  /** Query whether the underlying audio backend is unlocked and ready for playback. */
  isUnlocked(): boolean;
  /** Attempt to unlock/resume audio playback (typically inside a user gesture). */
  unlock(): Promise<boolean>;
  /** Subscribe to audio unlock state transitions. Returns an unsubscribe callback. */
  onUnlockChange(listener: (unlocked: boolean) => void): () => void;
  /** Pause all active audio playback. */
  pauseAll(): void;
  /** Resume all paused audio playback. */
  resumeAll(): void;
  /** Release all loaded sounds and underlying audio context resources. */
  dispose(): void;
}

/**
 * Oscillator waveforms supported by {@link ProceduralSfxService}.
 */
export type ProceduralWaveType = 'sine' | 'square' | 'sawtooth' | 'triangle';

/**
 * Noise color spectra supported by {@link ProceduralSfxService.playNoise}.
 */
export type ProceduralNoiseColor = 'white' | 'pink' | 'brown';

/**
 * Biquad filter modes supported by procedural SFX recipes.
 */
export type ProceduralFilterType = 'lowpass' | 'highpass' | 'bandpass' | 'notch';

/**
 * Pure-data Biquad filter specification for procedural SFX tones and noise.
 */
export interface ProceduralFilterOptions {
  readonly type: ProceduralFilterType;
  /** Starting cutoff or center frequency in Hz (> 0). */
  readonly frequency: number;
  /** Optional ending frequency in Hz ramped across duration. */
  readonly endFrequency?: number;
  /** Resonance / Q factor (> 0). Defaults to `1`. */
  readonly q?: number;
}

/**
 * Optional ADSR amplitude envelope specification (times in seconds).
 */
export interface ProceduralEnvelopeOptions {
  readonly attack?: number;
  readonly decay?: number;
  /** Sustain level ratio in `[0, 1]` relative to peak gain. */
  readonly sustain?: number;
  readonly release?: number;
}

/**
 * Parameters for a single procedural Web Audio tone.
 */
export interface ProceduralToneOptions {
  /** Starting oscillator frequency in Hz (must be finite and > 0). */
  readonly freq: number;
  /** Optional ending frequency in Hz to ramp toward across `duration`. */
  readonly endFreq?: number;
  /** Tone duration in seconds (must be finite and > 0). */
  readonly duration: number;
  /** Oscillator waveform. Defaults to `'sine'`. */
  readonly type?: ProceduralWaveType;
  /** Peak output gain in `[0, 1]`. Defaults to `0.2`. */
  readonly gain?: number;
  /** Logical mixer bus channel. Defaults to `'sfx'`. */
  readonly channel?: AudioBusChannel;
  /** Envelope attack ramp in seconds to avoid audible clicks. Defaults to `0.004`. */
  readonly attack?: number;
  /** Optional full ADSR amplitude envelope. */
  readonly envelope?: ProceduralEnvelopeOptions;
  /** Optional stereo pan in `[-1, 1]`. Defaults to `0`. */
  readonly pan?: number;
  /** Optional start delay in seconds relative to now. Defaults to `0`. */
  readonly delay?: number;
  /** Optional filter stage shaping the oscillator output. */
  readonly filter?: ProceduralFilterOptions;
}

/**
 * Parameters for a filtered procedural noise burst (impacts, explosions, footsteps, percussion).
 */
export interface ProceduralNoiseOptions {
  /** Noise color spectrum. Defaults to `'white'`. */
  readonly color?: ProceduralNoiseColor;
  /** Burst duration in seconds (must be finite and > 0). */
  readonly duration: number;
  /** Peak output gain in `[0, 1]`. Defaults to `0.2`. */
  readonly gain?: number;
  /** Logical mixer bus channel. Defaults to `'sfx'`. */
  readonly channel?: AudioBusChannel;
  /** Envelope attack ramp in seconds. Defaults to `0.004`. */
  readonly attack?: number;
  /** Optional full ADSR amplitude envelope. */
  readonly envelope?: ProceduralEnvelopeOptions;
  /** Optional stereo pan in `[-1, 1]`. Defaults to `0`. */
  readonly pan?: number;
  /** Optional start delay in seconds relative to now. Defaults to `0`. */
  readonly delay?: number;
  /** Optional Biquad filter shaping the noise spectrum. */
  readonly filter?: ProceduralFilterOptions;
}

/**
 * Single step in a multi-layer or arpeggio procedural sound sequence.
 */
export type ProceduralSequenceStep =
  | ({ readonly kind: 'tone' } & ProceduralToneOptions)
  | ({ readonly kind: 'noise' } & ProceduralNoiseOptions);

/**
 * Built-in procedural game-feel sound presets.
 */
export type ProceduralPresetName =
  | 'click'
  | 'hover'
  | 'confirm'
  | 'cancel'
  | 'jump'
  | 'land'
  | 'coin'
  | 'powerup'
  | 'hit'
  | 'explosion'
  | 'laser'
  | 'hurt';

/**
 * Optional overrides applied when playing a built-in {@link ProceduralPresetName}.
 */
export interface ProceduralPresetOptions {
  /** Output gain multiplier in `[0, 1]`. */
  readonly gain?: number;
  /** Pitch multiplier (`> 0`). Defaults to `1`. */
  readonly pitch?: number;
  /** Mixer bus channel override. */
  readonly channel?: AudioBusChannel;
  /** Stereo pan in `[-1, 1]`. */
  readonly pan?: number;
}

/**
 * Runtime-agnostic procedural SFX synthesizer contract.
 *
 * Headless tests use `createNoopProceduralSfx()` from `brought/core`;
 * browser and Electron views use `createProceduralSfx()` from `brought/audio`
 * or `brought/audio/procedural`.
 */
export interface ProceduralSfxService {
  /** `true` for the zero-DOM no-op headless implementation. */
  readonly isHeadless: boolean;
  /** `true` when an `AudioContext` is available in the current environment. */
  readonly isSupported: boolean;
  /** Attempt to resume a suspended `AudioContext` (typically inside a user gesture). */
  unlock(): Promise<boolean>;
  /** Synthesize and play a short tone. Returns `true` if scheduled. */
  playTone(options: ProceduralToneOptions): boolean;
  /** Synthesize and play a filtered noise burst. Returns `true` if scheduled. */
  playNoise(options: ProceduralNoiseOptions): boolean;
  /** Play a multi-layer / arpeggio sequence of tones and/or noise bursts. */
  playSequence(steps: readonly ProceduralSequenceStep[]): boolean;
  /** Play a built-in game-feel procedural SFX preset. */
  playPreset(
    name: ProceduralPresetName,
    options?: ProceduralPresetOptions,
  ): boolean;
  /** Close any owned `AudioContext` (never closes caller-supplied contexts). */
  dispose(): void;
}

/**
 * Structural 2D vector shape.
 */
export interface Vec2Like {
  readonly x: number;
  readonly y: number;
}

/**
 * Structural 3D vector shape.
 */
export interface Vec3Like {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/**
 * Structural unit quaternion shape (`x, y, z, w`, identity = `{ x: 0, y: 0, z: 0, w: 1 }`).
 */
export interface QuatLike {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly w: number;
}

/**
 * Plain serializable 2D transform record.
 */
export interface Transform2DData {
  readonly x: number;
  readonly y: number;
  readonly rotation: number;
  readonly scaleX: number;
  readonly scaleY: number;
}

/**
 * Plain serializable 3D transform record.
 *
 * Uses quaternions (`QuatLike`) consistently to avoid Euler/quaternion override
 * conflicts in `@pixi/3d`.
 */
export interface Transform3DData {
  readonly position: Vec3Like;
  readonly rotation: QuatLike;
  readonly scale: Vec3Like;
}

/**
 * Canonical input device family used for controller, Steam Deck, keyboard, and touch prompt glyphs.
 */
export type InputPromptDevice =
  | 'keyboard'
  | 'xbox'
  | 'playstation'
  | 'switch'
  | 'steamdeck'
  | 'touch';

/**
 * Serializable custom property value on tilemap maps, layers, tiles, or objects.
 */
export type TilemapPropertyValue = string | number | boolean;

/**
 * Normalized tileset metadata inside a {@link TilemapData} document.
 */
export interface TilemapTileset {
  /** Unique tileset name or identifier. */
  readonly name: string;
  /** First global tile ID (1-based; `0` denotes an empty tile). */
  readonly firstGid: number;
  /** Tile width in pixels. */
  readonly tileWidth: number;
  /** Tile height in pixels. */
  readonly tileHeight: number;
  /** Total number of tiles in this tileset. */
  readonly tileCount: number;
  /** Number of tile columns in the source atlas image. */
  readonly columns: number;
  /** Optional source image path or asset alias. */
  readonly image?: string;
  /** Optional atlas image width in pixels. */
  readonly imageWidth?: number;
  /** Optional atlas image height in pixels. */
  readonly imageHeight?: number;
  /** Optional pixel spacing between tiles in the atlas. Defaults to `0`. */
  readonly spacing?: number;
  /** Optional pixel margin around the atlas border. Defaults to `0`. */
  readonly margin?: number;
  /** Optional per-local-tile-id custom properties (e.g. `{ solid: true }`). */
  readonly tileProperties?: Readonly<
    Record<number, Readonly<Record<string, TilemapPropertyValue>>>
  >;
}

/**
 * Normalized point, rectangle, ellipse, or polygon object from a tilemap object layer.
 */
export interface TilemapObject {
  /** Unique numeric object ID within the map. */
  readonly id: number;
  /** Author-assigned object name (may be empty). */
  readonly name: string;
  /** Object type / class / entity blueprint name (e.g. `'PlayerSpawn'`, `'Door'`). */
  readonly type: string;
  /** Map X coordinate in pixels. */
  readonly x: number;
  /** Map Y coordinate in pixels. */
  readonly y: number;
  /** Width in pixels (`0` for points). */
  readonly width: number;
  /** Height in pixels (`0` for points). */
  readonly height: number;
  /** Clockwise rotation in degrees. */
  readonly rotation: number;
  /** Whether the object is visible. */
  readonly visible: boolean;
  /** Optional global tile ID when this object references a tile. */
  readonly gid?: number;
  /** Optional geometric shape hint. */
  readonly shape?: 'rect' | 'point' | 'ellipse' | 'polygon' | 'polyline';
  /** Optional local vertices for polygon/polyline objects. */
  readonly vertices?: readonly Vec2Like[];
  /** Optional custom key-value properties. */
  readonly properties?: Readonly<Record<string, TilemapPropertyValue>>;
}

/**
 * Discriminated union of normalized 2D tilemap layers.
 */
export type TilemapLayer =
  | {
      readonly kind: 'tile';
      readonly id: number;
      readonly name: string;
      readonly width: number;
      readonly height: number;
      /** Row-major flat array of masked global tile IDs (`width * height`; `0` = empty). */
      readonly data: readonly number[];
      /** Optional per-layer tile width override in pixels (e.g. LDtk layers with mixed `__gridSize`). */
      readonly tileWidth?: number;
      /** Optional per-layer tile height override in pixels (e.g. LDtk layers with mixed `__gridSize`). */
      readonly tileHeight?: number;
      /**
       * Optional row-major array of raw Tiled flip bitflags (`0xe0000000`: horizontal `0x80000000`,
       * vertical `0x40000000`, diagonal `0x20000000`) aligned with `data` while keeping `data` masked (`0x0fffffff`).
       */
      readonly flips?: readonly number[];
      readonly visible: boolean;
      readonly opacity: number;
      readonly offsetX?: number;
      readonly offsetY?: number;
      readonly properties?: Readonly<Record<string, TilemapPropertyValue>>;
    }
  | {
      readonly kind: 'object';
      readonly id: number;
      readonly name: string;
      readonly objects: readonly TilemapObject[];
      readonly visible: boolean;
      readonly opacity: number;
      readonly offsetX?: number;
      readonly offsetY?: number;
      readonly properties?: Readonly<Record<string, TilemapPropertyValue>>;
    }
  | {
      readonly kind: 'collision';
      readonly id: number;
      readonly name: string;
      readonly width: number;
      readonly height: number;
      /** Row-major flat grid (`width * height`; `0` = passable, non-zero = solid/material). */
      readonly data: readonly number[];
      /** Optional per-layer cell width override in pixels (e.g. LDtk layers with mixed `__gridSize`). */
      readonly tileWidth?: number;
      /** Optional per-layer cell height override in pixels (e.g. LDtk layers with mixed `__gridSize`). */
      readonly tileHeight?: number;
      readonly visible: boolean;
      readonly opacity: number;
      readonly offsetX?: number;
      readonly offsetY?: number;
      readonly properties?: Readonly<Record<string, TilemapPropertyValue>>;
    };

/**
 * Runtime-agnostic 2D tilemap document shared between deterministic
 * simulation/physics loaders (`brought/core`, `brought/physics2d`) and
 * chunked PixiJS 2D renderers (`brought/render`).
 */
export interface TilemapData {
  /** Map width in tiles. */
  readonly width: number;
  /** Map height in tiles. */
  readonly height: number;
  /** Default tile width in pixels. */
  readonly tileWidth: number;
  /** Default tile height in pixels. */
  readonly tileHeight: number;
  /** Map grid orientation (defaults to `'orthogonal'`). */
  readonly orientation?: 'orthogonal' | 'isometric';
  /** Tileset definitions sorted by ascending `firstGid`. */
  readonly tilesets: readonly TilemapTileset[];
  /** Ordered bottom-to-top tile, object, and collision layers. */
  readonly layers: readonly TilemapLayer[];
  /** Optional map-level custom properties. */
  readonly properties?: Readonly<Record<string, TilemapPropertyValue>>;
}

/**
 * Runtime-agnostic 3D terrain heightfield shared between Rapier 3D heightfield
 * colliders (`brought/physics3d`) and `@pixi/3d` terrain mesh builders (`brought/render3d`).
 *
 * Grid layout:
 * - `rows`: number of vertex samples along the Z axis (`>= 2`, i.e. `rows - 1` cells).
 * - `cols`: number of vertex samples along the X axis (`>= 2`, i.e. `cols - 1` cells).
 * - `heights`: row-major sample heights of length `rows * cols` (`index = row * cols + col`).
 * - `scale`: total world-space `{ x: totalWidth, y: heightMultiplier, z: totalDepth }`.
 */
export interface HeightfieldData {
  /** Number of vertex samples along the Z axis (`>= 2`). */
  readonly rows: number;
  /** Number of vertex samples along the X axis (`>= 2`). */
  readonly cols: number;
  /** Row-major height samples of length `rows * cols` (`heights[row * cols + col]`). */
  readonly heights: readonly number[] | Float32Array;
  /** World-space extent & vertical scale (`{ x: totalWidth, y: heightMultiplier, z: totalDepth }`). */
  readonly scale: Vec3Like;
  /** Optional world-space origin offset (defaults to centered at `{ x: 0, y: 0, z: 0 }`). */
  readonly origin?: Vec3Like;
}
