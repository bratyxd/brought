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
 * Brought intentionally excludes `'canvas'` so filters, meshes, and `@pixi/3d`
 * never silently degrade into an unsupported software 2D backend.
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
 * Target display selector for multi-monitor & wall-projector Electron launches.
 *
 * - `'primary'`: OS primary display (default).
 * - `'external'`: First non-primary display (falls back to primary if only one display is attached).
 * - `number`: 0-based index into `screen.getAllDisplays()`, or an Electron display `id`.
 */
export type BroughtDisplaySelector = 'primary' | 'external' | number;

/**
 * Chromium media autoplay policy configured before `app.whenReady()`.
 *
 * - `'no-user-gesture-required'`: Allows unattended kiosk/wall audio without a click.
 * - `'default'`: Standard Chromium autoplay behavior.
 */
export type BroughtAutoplayPolicy = 'no-user-gesture-required' | 'default';

/**
 * TUIO 1.1 OSC profile address supported by Brought wall input.
 */
export type TuioProfile = '/tuio/2Dcur' | '/tuio/2Dobj' | '/tuio/2Dblb';

/**
 * Normalized 2D TUIO 1.1 cursor contact (`/tuio/2Dcur`).
 */
export interface TuioCursor {
  readonly sessionId: number;
  readonly x: number;
  readonly y: number;
  readonly vx: number;
  readonly vy: number;
  readonly accel: number;
}

/**
 * Normalized 2D TUIO 1.1 fiducial object (`/tuio/2Dobj`).
 */
export interface TuioObject {
  readonly sessionId: number;
  readonly classId: number;
  readonly x: number;
  readonly y: number;
  readonly angle: number;
  readonly vx: number;
  readonly vy: number;
  readonly vAngle: number;
  readonly accel: number;
  readonly rotAccel: number;
}

/**
 * Normalized 2D TUIO 1.1 blob contact (`/tuio/2Dblb`).
 */
export interface TuioBlob {
  readonly sessionId: number;
  readonly x: number;
  readonly y: number;
  readonly angle: number;
  readonly width: number;
  readonly height: number;
  readonly area: number;
  readonly vx: number;
  readonly vy: number;
  readonly vAngle: number;
  readonly accel: number;
  readonly rotAccel: number;
}

/**
 * Atomic TUIO 1.1 frame committed on `fseq`.
 * Plain JSON-serializable so it crosses Electron IPC, `postMessage`, and WebSocket cleanly.
 */
export interface TuioFrame {
  readonly profile: TuioProfile;
  readonly fseq: number;
  readonly source: string | null;
  readonly timestamp: number;
  readonly cursors: readonly TuioCursor[];
  readonly objects: readonly TuioObject[];
  readonly blobs: readonly TuioBlob[];
}

/**
 * Diagnostic status reported by the main-process TUIO UDP/WebSocket bridge.
 */
export interface TuioBridgeStatus {
  readonly enabled: boolean;
  readonly listening: boolean;
  readonly udpPort: number | null;
  readonly udpHost: string | null;
  readonly wsPort: number | null;
  readonly packetsReceived: number;
  readonly framesEmitted: number;
  readonly activeCursors: number;
  readonly lastFrameAt: number | null;
}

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
}

/**
 * Optional built-in TUIO 1.1 UDP receiver & WebSocket relay configuration for Electron shells.
 */
export interface BroughtTuioConfig {
  /** Enable the main-process TUIO 1.1 UDP receiver. Defaults to `false`. */
  readonly enabled?: boolean;
  /** UDP listen port. Defaults to `3333`. */
  readonly udpPort?: number;
  /** UDP bind address. Defaults to `'0.0.0.0'`. */
  readonly udpHost?: string;
  /** Optional local WebSocket relay port for browser dev/Playwright clients. */
  readonly wsPort?: number;
  /** Optional WebSocket relay bind address. Defaults to `'127.0.0.1'`. */
  readonly wsHost?: string;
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
   * Use `'no-user-gesture-required'` for unattended kiosk / interactive wall installations.
   * Defaults to `'default'`.
   */
  readonly autoplayPolicy?: BroughtAutoplayPolicy;
  /** Launch the window in locked OS kiosk mode. Defaults to `false`. */
  readonly kiosk?: boolean;
  /** Target monitor (`'primary'`, `'external'`, 0-based index, or display ID). Defaults to `'primary'`. */
  readonly display?: BroughtDisplaySelector;
  /** Hide the OS cursor inside the window via injected CSS. Defaults to `false`. */
  readonly hideCursor?: boolean;
  /** Extra Chromium command-line switches appended before `app.whenReady()`. */
  readonly chromiumSwitches?: readonly string[];
  /** Optional main-process TUIO 1.1 UDP receiver & WebSocket relay configuration. */
  readonly tuio?: BroughtTuioConfig;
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
  kiosk: false,
  display: 'primary' as BroughtDisplaySelector,
  hideCursor: false,
  chromiumSwitches: [] as readonly string[],
} as const satisfies Required<
  Omit<BroughtDesktopConfig, 'title' | 'appId' | 'icon' | 'tuio'>
>;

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
  /** Renderer settings (WebGPU-first everywhere; WebGL2 fallback only on WebGPU unavailability). */
  readonly renderer?: BroughtRendererConfig;
  /** Optional desktop (Electron) settings. */
  readonly desktop?: BroughtDesktopConfig;
  /** Optional web bundle settings. */
  readonly web?: {
    readonly base?: string;
    readonly outDir?: string;
  };
}

/**
 * Sandboxed TUIO 1.1 bridge surface exposed on `window.broughtDesktop.tuio`.
 */
export interface BroughtDesktopTuioBridge {
  /** Subscribe to atomic TUIO 1.1 frames forwarded from the Electron main process. Returns an unsubscribe callback. */
  onFrame(listener: (frame: TuioFrame) => void): () => void;
  /** Query the current status of the main-process TUIO UDP receiver / WS relay. */
  getStatus(): Promise<TuioBridgeStatus>;
}

/**
 * Envelope delivered over `window.broughtDesktop.hub.onMessage`.
 */
export interface BroughtHubMessage {
  readonly channel: string;
  readonly payload?: unknown;
}

/**
 * Generic IPC bridge exposed on `window.broughtDesktop.hub` for multi-game host shells (e.g. SensorHub).
 */
export interface BroughtDesktopHubBridge {
  /** Invoke a host-defined hub action and await its response. */
  invoke<T = unknown>(channel: string, payload?: unknown): Promise<T>;
  /** Send a fire-and-forget message to the host hub shell. */
  send(channel: string, payload?: unknown): void;
  /** Subscribe to hub messages sent from the Electron main process. Returns an unsubscribe callback. */
  onMessage(listener: (message: BroughtHubMessage) => void): () => void;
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
  /** Toggle OS cursor visibility inside the window (`false` hides the cursor for wall/kiosk play). */
  setCursorVisible?(visible: boolean): Promise<boolean>;
  /** List all connected OS displays in deterministic order. */
  getDisplays?(): Promise<readonly BroughtDisplayInfo[]>;
  /** Move the window to the display matching the selector (`'primary'`, `'external'`, 0-based index, or display ID). */
  moveToDisplay?(selector: BroughtDisplaySelector): Promise<BroughtDisplayInfo | null>;
  /** Optional TUIO 1.1 frame & status bridge forwarded from the main-process UDP receiver. */
  readonly tuio?: BroughtDesktopTuioBridge;
  /** Optional generic hub IPC bridge for multi-game shells (such as SensorHub). */
  readonly hub?: BroughtDesktopHubBridge;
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
 * Options for playing a sound asset through `AudioService`.
 */
export interface AudioPlayOptions {
  /** Mixer bus channel. Defaults to `'sfx'`. */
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
  /** Stop any prior instance of the same alias before playing. Defaults to `false`. */
  readonly singleInstance?: boolean;
}

/**
 * Active playback handle returned by `AudioService.play`.
 */
export interface AudioPlaybackHandle {
  /** Alias of the playing audio asset. */
  readonly alias: string;
  /** Channel assigned to this playback instance. */
  readonly channel: AudioBusChannel;
  /** Whether the instance is currently playing. */
  readonly isPlaying: boolean;
  /** Stop playback and release the handle. */
  stop(): void;
  /** Pause playback. */
  pause(): void;
  /** Resume paused playback. */
  resume(): void;
  /** Adjust per-instance volume in `[0, 1]`. */
  setVolume(volume: number): void;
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
  /** Play a loaded audio asset. Returns `null` when headless or when alias is missing. */
  play(alias: string, options?: AudioPlayOptions): AudioPlaybackHandle | null;
  /** Stop a specific alias, or all playing sounds when omitted. */
  stop(alias?: string): void;
  /** Stop all sounds currently playing on a bus channel. */
  stopChannel(channel: AudioBusChannel): void;
  /** Set channel gain in `[0, 1]`. */
  setVolume(channel: AudioChannel, volume: number): void;
  /** Get current channel gain in `[0, 1]`. */
  getVolume(channel: AudioChannel): number;
  /** Mute or unmute a channel. */
  setMuted(channel: AudioChannel, muted: boolean): void;
  /** Query whether a channel is muted. */
  isMuted(channel: AudioChannel): boolean;
  /** Pause all active audio playback. */
  pauseAll(): void;
  /** Resume all paused audio playback. */
  resumeAll(): void;
  /** Release all loaded sounds and underlying audio context resources. */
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
