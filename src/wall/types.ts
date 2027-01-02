/**
 * Isolated TUIO 1.1 & interactive-wall contract types (`brought/wall`,
 * `brought/wall/sim`, `brought/electron/tuio`).
 *
 * Pure TypeScript with ZERO DOM, Electron, PixiJS, or Node.js imports so
 * deterministic simulation code (`brought/wall/sim`), browser wall drivers
 * (`brought/wall`), and optional Node/Electron TUIO relays (`brought/electron/tuio`)
 * can share these contracts while keeping `src/shared/types.ts`, `brought/core`,
 * `brought/electron`, and `preload.cjs` 100% free of TUIO/Wall coupling.
 */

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
 * Optional TUIO 1.1 UDP receiver & WebSocket relay configuration for custom wall shells.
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
 * Optional TUIO 1.1 bridge surface duck-typed on custom desktop hosts (`window.broughtDesktop?.tuio`).
 */
export interface BroughtDesktopTuioBridge {
  /** Subscribe to atomic TUIO 1.1 frames forwarded from the host process. Returns an unsubscribe callback. */
  onFrame(listener: (frame: TuioFrame) => void): () => void;
  /** Query the current status of the host TUIO UDP receiver / WS relay. */
  getStatus(): Promise<TuioBridgeStatus>;
}

/**
 * Optional multi-game host shell (hub) IPC configuration for custom wall shells.
 */
export interface BroughtHubConfig {
  /** Enable the hub IPC bridge. Defaults to `false`. */
  readonly enabled?: boolean;
  /** Optional allowlist of hub IPC channels permitted from the renderer. */
  readonly allowedChannels?: readonly string[];
}

/**
 * Envelope delivered over a custom multi-game host hub bridge (`onMessage`).
 */
export interface BroughtHubMessage {
  readonly channel: string;
  readonly payload?: unknown;
}

/**
 * Generic IPC bridge contract for multi-game wall host shells (e.g. SensorHub).
 */
export interface BroughtDesktopHubBridge {
  /** Invoke a host-defined hub action and await its response. */
  invoke<T = unknown>(channel: string, payload?: unknown): Promise<T>;
  /** Send a fire-and-forget message to the host hub shell. */
  send(channel: string, payload?: unknown): void;
  /** Subscribe to hub messages sent from the host shell. Returns an unsubscribe callback. */
  onMessage(listener: (message: BroughtHubMessage) => void): () => void;
}
