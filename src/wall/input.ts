/**
 * Ritmo-native interactive wall input source (`WallInput`).
 *
 * Implements `@typeonce/ritmo-browser`'s `InputCapture.Source<WallSnapshot>` so
 * wall games capture normalized multi-point contacts cleanly into an ECS resource
 * once per 60 Hz fixed tick while preserving strict headless simulation determinism.
 *
 * Critical guarantee:
 * Sub-frame `down` + `up` transitions (such as a fast soft-ball bounce lasting <16.6ms)
 * are buffered until the next `snapshot()` drain so no wall impact is ever dropped.
 */
import type * as InputCapture from '@typeonce/ritmo-browser/InputCapture';
import type { BroughtDesktopTuioBridge, TuioFrame } from '../shared/types.js';
import { TuioParser } from './tuio.js';

/** Contact lifecycle phase within a tick window. */
export type WallPointPhase = 'down' | 'move' | 'up';

/** Provenance of a wall contact point. */
export type WallPointSource = 'tuio' | 'lidar' | 'pointer' | 'touch' | 'sim';

/**
 * Plain, JSON-serializable normalized wall contact point (`x, y` in `[0, 1] x [0, 1]`).
 */
export interface WallPoint {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  readonly vx: number;
  readonly vy: number;
  readonly accel: number;
  readonly phase: WallPointPhase;
  readonly source: WallPointSource;
}

/**
 * Flexible input shape accepted by {@link WallInputDevice.pushPoints} and {@link WallTimelineEntry}.
 */
export interface WallPointInput {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  readonly vx?: number;
  readonly vy?: number;
  readonly accel?: number;
  readonly phase: WallPointPhase;
  readonly source?: WallPointSource;
}

/**
 * Per-tick immutable wall input snapshot captured by `InputCapture.system(...)`.
 *
 * - `points`: Contacts currently active on the wall at the end of the tick window (`points.length === activeCount`).
 * - `pressed`: Every contact that transitioned `down` since the previous snapshot — including fast sub-frame `down`+`up` hits!
 * - `moved`: Every contact that moved since the previous snapshot.
 * - `released`: Every contact that transitioned `up` since the previous snapshot — including fast sub-frame `down`+`up` hits!
 * - `activeCount`: Number of currently active contacts on the wall.
 * - `fseq`: Latest TUIO / wall frame sequence number observed.
 * - `used`: `true` if any contact is active or any edge occurred during this tick window.
 */
export interface WallSnapshot {
  readonly points: readonly WallPoint[];
  readonly pressed: readonly WallPoint[];
  readonly moved: readonly WallPoint[];
  readonly released: readonly WallPoint[];
  readonly activeCount: number;
  readonly fseq: number;
  readonly used: boolean;
}

/** Options for {@link WallInput.create}. */
export interface WallInputOptions {
  /** Clamp incoming `x`/`y` coordinates to `[0, 1]`. Defaults to `true`. */
  readonly clampCoords?: boolean;
  /** Default source tag when `pushPoints` omits `source`. Defaults to `'lidar'`. */
  readonly defaultSource?: WallPointSource;
  /** Minimum coordinate delta required to emit a `'move'` event from TUIO frames. Defaults to `1e-5`. */
  readonly moveEpsilon?: number;
}

/** Structural subset of `WebSocket` needed by {@link WallInputDevice.attachTuioWebSocket}. */
export interface WallWebSocketLike {
  binaryType: string;
  addEventListener(type: 'message', listener: (event: { readonly data: unknown }) => void): void;
  addEventListener(type: 'close' | 'error' | 'open', listener: () => void): void;
  removeEventListener(type: 'message', listener: (event: { readonly data: unknown }) => void): void;
  removeEventListener(type: 'close' | 'error' | 'open', listener: () => void): void;
  close(): void;
}

/** Options for {@link WallInputDevice.attachTuioWebSocket}. */
export interface AttachTuioWebSocketOptions {
  /** Source tag assigned to frames received over this WebSocket. Defaults to `'tuio'`. */
  readonly source?: WallPointSource;
  /** Automatically reconnect on close. Defaults to `true`. */
  readonly reconnect?: boolean;
  /** Delay before reconnecting in milliseconds. Defaults to `1500`. */
  readonly reconnectDelayMs?: number;
  /** Optional custom `WebSocket` constructor (useful for tests). */
  readonly WebSocketCtor?: new (url: string) => WallWebSocketLike;
}

/** Structural subset of `MessageEvent` accepted by {@link WallInputDevice.attachPostMessage}. */
export interface WallMessageEventLike {
  readonly data: unknown;
  readonly origin?: string;
}

/** Structural subset of `Window` accepted by {@link WallInputDevice.attachPostMessage}. */
export interface WallPostMessageTarget {
  addEventListener(type: 'message', listener: (event: WallMessageEventLike) => void): void;
  removeEventListener(type: 'message', listener: (event: WallMessageEventLike) => void): void;
}

/** Options for {@link WallInputDevice.attachPostMessage}. */
export interface AttachPostMessageOptions {
  /** Optional origin allowlist (if set, messages from other origins are ignored). */
  readonly allowedOrigins?: readonly string[];
  /** Default source tag when incoming postMessage frames omit `source`. Defaults to `'lidar'`. */
  readonly defaultSource?: WallPointSource;
}

/** Structural subset of `PointerEvent` accepted by {@link WallInputDevice.attachPointerFallback}. */
export interface WallPointerEventLike {
  readonly clientX: number;
  readonly clientY: number;
  readonly pointerId: number;
  readonly pointerType?: string;
  readonly button?: number;
  readonly timeStamp?: number;
  preventDefault?(): void;
}

/** Structural subset of an HTML/Canvas element accepted by {@link WallInputDevice.attachPointerFallback}. */
export interface WallPointerTarget {
  addEventListener(
    type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel',
    listener: (event: WallPointerEventLike) => void,
  ): void;
  removeEventListener(
    type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel',
    listener: (event: WallPointerEventLike) => void,
  ): void;
  getBoundingClientRect(): {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
  };
  setPointerCapture?(pointerId: number): void;
  releasePointerCapture?(pointerId: number): void;
  focus?(options?: { readonly preventScroll?: boolean }): void;
  readonly ownerDocument?: {
    readonly defaultView?: {
      focus?(): void;
    } | null;
  } | null;
}

/** Structural blur host (usually `window`) releasing active pointer contacts on focus loss. */
export interface WallBlurTarget {
  addEventListener(type: 'blur', listener: () => void): void;
  removeEventListener(type: 'blur', listener: () => void): void;
  focus?(): void;
}

/** Options for {@link WallInputDevice.attachPointerFallback}. */
export interface AttachPointerFallbackOptions {
  /** Initial enabled state (toggleable at runtime via handle or device). Defaults to `true`. */
  readonly enabled?: boolean;
  /** `PointerEvent.pointerType` values to accept. Defaults to `['mouse', 'touch', 'pen']`. */
  readonly pointerTypes?: readonly string[];
  /** Mouse button index to accept (`0` = primary, `null` = any). Defaults to `0`. */
  readonly button?: number | null;
  /** Call `event.preventDefault()` on pointerdown/move. Defaults to `true`. */
  readonly preventDefault?: boolean;
  /** Optional blur target (`window`) to release held pointers on focus loss. */
  readonly blurTarget?: WallBlurTarget;
}

/**
 * Detachable and runtime-toggleable handle returned by {@link WallInputDevice.attachPointerFallback}.
 * Callable directly as `detach()` for ergonomic cleanup.
 */
export interface WallPointerFallbackHandle {
  (): void;
  detach(): void;
  setEnabled(enabled: boolean): void;
  isEnabled(): boolean;
}

/**
 * Live Ritmo-compatible wall input source with attachable TUIO, WebSocket,
 * SensorHub `postMessage`, and mouse/touch fallback drivers.
 */
export interface WallInputDevice extends InputCapture.Source<WallSnapshot> {
  /** Drains buffered edges and returns the immutable {@link WallSnapshot} for the current fixed tick. */
  readonly snapshot: () => WallSnapshot;
  /** Pushes explicit normalized contact phase transitions (`down` / `move` / `up`). */
  pushPoints(points: readonly WallPointInput[], fseq?: number): void;
  /** Converts an atomic TUIO 1.1 frame into diffed `down` / `move` / `up` wall transitions. */
  pushTuioFrame(frame: TuioFrame, source?: WallPointSource): void;
  /** Pushes an instant sub-frame `down` + `up` wall hit (e.g. fast soft-ball impact). Returns the assigned ID. */
  pushHit(x: number, y: number, source?: WallPointSource): number;
  /** Subscribes to the Electron desktop TUIO bridge (`window.broughtDesktop.tuio`). Returns detach callback. */
  attachTuioBridge(tuioBridge: Pick<BroughtDesktopTuioBridge, 'onFrame'>): () => void;
  /** Connects to a TUIO WebSocket relay (JSON `TuioFrame` or raw binary OSC). Returns detach callback. */
  attachTuioWebSocket(url: string, options?: AttachTuioWebSocketOptions): () => void;
  /** Listens for `{ type: 'brought:wall-frame', ... }` messages from a host shell (e.g. SensorHub `<iframe>`). */
  attachPostMessage(
    targetWindow?: WallPostMessageTarget,
    options?: AttachPostMessageOptions,
  ): () => void;
  /** Attaches an optional runtime-toggleable mouse/touch pointer fallback over `element`. */
  attachPointerFallback(
    element: WallPointerTarget,
    options?: AttachPointerFallbackOptions,
  ): WallPointerFallbackHandle;
  /** Enables or disables all attached pointer fallbacks at runtime. */
  setPointerFallbackEnabled(enabled: boolean): void;
  /** Returns whether pointer fallback is currently enabled. */
  isPointerFallbackEnabled(): boolean;
  /** Releases all currently active contacts cleanly. */
  clear(): void;
  /** Detaches all active drivers and resets internal buffers. */
  dispose(): void;
}

/** One frame entry in a deterministic {@link WallTimeline} for headless replay & tests. */
export interface WallTimelineEntry {
  /** 0-based fixed-tick snapshot index. */
  readonly frame: number;
  /** Optional explicit frame sequence number. */
  readonly fseq?: number;
  /** Instant sub-frame `down` + `up` hits applied before this tick's snapshot. */
  readonly hits?: readonly {
    readonly x: number;
    readonly y: number;
    readonly id?: number;
    readonly source?: WallPointSource;
  }[];
  /** Explicit point transitions (`down` / `move` / `up`) applied in order. */
  readonly points?: readonly WallPointInput[];
  /** Raw TUIO 1.1 frames applied in order before this tick's snapshot. */
  readonly tuioFrames?: readonly TuioFrame[];
}

/** Deterministic scripted timeline for {@link WallInput.scripted}. */
export type WallTimeline = readonly WallTimelineEntry[];

/** Scripted headless wall input source implementing `InputCapture.Source<WallSnapshot>`. */
export interface ScriptedWallInput extends InputCapture.Source<WallSnapshot> {
  readonly snapshot: () => WallSnapshot;
  /** Number of snapshots taken so far (the next frame index). */
  readonly frames: () => number;
  /** No-op disposal matching live devices. */
  readonly dispose: () => void;
}

const EMPTY_POINTS: readonly WallPoint[] = Object.freeze([]);

const IDLE_WALL_SNAPSHOT: WallSnapshot = Object.freeze({
  points: EMPTY_POINTS,
  pressed: EMPTY_POINTS,
  moved: EMPTY_POINTS,
  released: EMPTY_POINTS,
  activeCount: 0,
  fseq: 0,
  used: false,
});

function sanitizeCoord(value: number, clamp: boolean): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  if (!clamp) {
    return value;
  }
  if (value < 0) {
    return 0;
  }
  if (value > 1) {
    return 1;
  }
  return value;
}

function sanitizeFinite(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) {
    return 0;
  }
  return value;
}

function isValidWallPointSource(value: unknown): value is WallPointSource {
  return (
    value === 'tuio' ||
    value === 'lidar' ||
    value === 'pointer' ||
    value === 'touch' ||
    value === 'sim'
  );
}

function isTuioFrameLike(value: unknown): value is TuioFrame {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return (
    (candidate.profile === '/tuio/2Dcur' ||
      candidate.profile === '/tuio/2Dobj' ||
      candidate.profile === '/tuio/2Dblb') &&
    typeof candidate.fseq === 'number' &&
    Array.isArray(candidate.cursors)
  );
}

function isWallPointInputLike(value: unknown): value is WallPointInput {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.id === 'number' &&
    typeof candidate.x === 'number' &&
    typeof candidate.y === 'number' &&
    (candidate.phase === 'down' || candidate.phase === 'move' || candidate.phase === 'up')
  );
}

/**
 * Converts a normalized wall coordinate (`[0, 1] x [0, 1]`) into stage/world pixel coordinates.
 */
export function wallToStage(
  point: { readonly x: number; readonly y: number },
  width: number,
  height: number,
): { readonly x: number; readonly y: number } {
  const x = Number.isFinite(point.x) && Number.isFinite(width) ? point.x * width : 0;
  const y = Number.isFinite(point.y) && Number.isFinite(height) ? point.y * height : 0;
  return { x, y };
}

/**
 * Returns the canonical empty idle {@link WallSnapshot} for initializing an ECS resource.
 */
export function createIdleWallSnapshot(): WallSnapshot {
  return IDLE_WALL_SNAPSHOT;
}

interface InternalWallTracker {
  readonly pushPoints: (points: readonly WallPointInput[], fseq?: number) => void;
  readonly pushTuioFrame: (frame: TuioFrame, source?: WallPointSource) => void;
  readonly pushHit: (x: number, y: number, source?: WallPointSource, explicitId?: number) => number;
  readonly clear: () => void;
  readonly snapshot: () => WallSnapshot;
}

function createWallTracker(options: WallInputOptions = {}): InternalWallTracker {
  const clampCoords = options.clampCoords ?? true;
  const defaultSource: WallPointSource = options.defaultSource ?? 'lidar';
  const moveEpsilon = options.moveEpsilon ?? 1e-5;

  // Currently active contacts on the wall, keyed by point ID.
  const active = new Map<number, WallPoint>();
  // IDs that transitioned down in the current tick window (so `points` reports phase='down' on their first tick).
  const pressedThisTick = new Set<number>();

  // Per-source TUIO active session map (`sourceKey -> Map<sessionId, WallPoint>`).
  const tuioActiveBySource = new Map<string, Map<number, WallPoint>>();

  // Buffered edge arrays drained once per `snapshot()` call (never drops sub-frame down+up hits!).
  let pendingPressed: WallPoint[] = [];
  let pendingMoved: WallPoint[] = [];
  let pendingReleased: WallPoint[] = [];

  let latestFseq = 0;
  let nextSyntheticId = 2_000_000;

  const normalizePoint = (input: WallPointInput, fallbackSource: WallPointSource): WallPoint => ({
    id: input.id,
    x: sanitizeCoord(input.x, clampCoords),
    y: sanitizeCoord(input.y, clampCoords),
    vx: sanitizeFinite(input.vx),
    vy: sanitizeFinite(input.vy),
    accel: sanitizeFinite(input.accel),
    phase: input.phase,
    source: input.source ?? fallbackSource,
  });

  const applyPoint = (input: WallPointInput, fallbackSource: WallPointSource): void => {
    const pt = normalizePoint(input, fallbackSource);
    if (pt.phase === 'down') {
      active.set(pt.id, pt);
      pressedThisTick.add(pt.id);
      pendingPressed.push(pt);
    } else if (pt.phase === 'move') {
      active.set(pt.id, pt);
      pendingMoved.push(pt);
    } else {
      active.delete(pt.id);
      pressedThisTick.delete(pt.id);
      pendingReleased.push(pt);
    }
  };

  const pushPoints = (points: readonly WallPointInput[], fseq?: number): void => {
    if (fseq !== undefined && Number.isFinite(fseq)) {
      latestFseq = fseq;
    }
    for (const pt of points) {
      applyPoint(pt, defaultSource);
    }
  };

  const pushTuioFrame = (frame: TuioFrame, source: WallPointSource = 'tuio'): void => {
    if (Number.isFinite(frame.fseq)) {
      latestFseq = frame.fseq;
    }

    const sourceKey = `${frame.profile}:${frame.source ?? ''}`;
    let prevMap = tuioActiveBySource.get(sourceKey);
    if (!prevMap) {
      prevMap = new Map<number, WallPoint>();
      tuioActiveBySource.set(sourceKey, prevMap);
    }

    // Build normalized contact records from `/tuio/2Dcur` (or `/tuio/2Dblb` / `/tuio/2Dobj` fallback).
    const incoming = new Map<number, Omit<WallPoint, 'phase'>>();
    if (frame.profile === '/tuio/2Dcur') {
      for (const cursor of frame.cursors) {
        incoming.set(cursor.sessionId, {
          id: cursor.sessionId,
          x: sanitizeCoord(cursor.x, clampCoords),
          y: sanitizeCoord(cursor.y, clampCoords),
          vx: sanitizeFinite(cursor.vx),
          vy: sanitizeFinite(cursor.vy),
          accel: sanitizeFinite(cursor.accel),
          source,
        });
      }
    } else if (frame.profile === '/tuio/2Dblb') {
      for (const blob of frame.blobs) {
        incoming.set(blob.sessionId, {
          id: blob.sessionId,
          x: sanitizeCoord(blob.x, clampCoords),
          y: sanitizeCoord(blob.y, clampCoords),
          vx: sanitizeFinite(blob.vx),
          vy: sanitizeFinite(blob.vy),
          accel: sanitizeFinite(blob.accel),
          source,
        });
      }
    } else if (frame.profile === '/tuio/2Dobj') {
      for (const obj of frame.objects) {
        incoming.set(obj.sessionId, {
          id: obj.sessionId,
          x: sanitizeCoord(obj.x, clampCoords),
          y: sanitizeCoord(obj.y, clampCoords),
          vx: sanitizeFinite(obj.vx),
          vy: sanitizeFinite(obj.vy),
          accel: sanitizeFinite(obj.accel),
          source,
        });
      }
    }

    // Detect `down` and `move` transitions.
    for (const [id, data] of incoming) {
      const prev = prevMap.get(id);
      if (!prev) {
        const downPt: WallPoint = { ...data, phase: 'down' };
        prevMap.set(id, downPt);
        active.set(id, downPt);
        pressedThisTick.add(id);
        pendingPressed.push(downPt);
      } else {
        const moved =
          Math.abs(data.x - prev.x) > moveEpsilon ||
          Math.abs(data.y - prev.y) > moveEpsilon ||
          Math.abs(data.vx - prev.vx) > moveEpsilon ||
          Math.abs(data.vy - prev.vy) > moveEpsilon;
        const movePt: WallPoint = { ...data, phase: 'move' };
        prevMap.set(id, movePt);
        active.set(id, movePt);
        if (moved) {
          pendingMoved.push(movePt);
        }
      }
    }

    // Detect `up` transitions for contacts absent from the new frame.
    for (const [id, prev] of Array.from(prevMap.entries())) {
      if (!incoming.has(id)) {
        prevMap.delete(id);
        active.delete(id);
        pressedThisTick.delete(id);
        pendingReleased.push({
          ...prev,
          vx: 0,
          vy: 0,
          accel: 0,
          phase: 'up',
        });
      }
    }
  };

  const pushHit = (
    x: number,
    y: number,
    source: WallPointSource = defaultSource,
    explicitId?: number,
  ): number => {
    const id = explicitId ?? nextSyntheticId++;
    const nx = sanitizeCoord(x, clampCoords);
    const ny = sanitizeCoord(y, clampCoords);
    const downPt: WallPoint = {
      id,
      x: nx,
      y: ny,
      vx: 0,
      vy: 0,
      accel: 0,
      phase: 'down',
      source,
    };
    const upPt: WallPoint = {
      id,
      x: nx,
      y: ny,
      vx: 0,
      vy: 0,
      accel: 0,
      phase: 'up',
      source,
    };
    pendingPressed.push(downPt);
    pendingReleased.push(upPt);
    return id;
  };

  const clear = (): void => {
    for (const [, pt] of active) {
      pendingReleased.push({
        ...pt,
        vx: 0,
        vy: 0,
        accel: 0,
        phase: 'up',
      });
    }
    active.clear();
    pressedThisTick.clear();
    tuioActiveBySource.clear();
  };

  const snapshot = (): WallSnapshot => {
    const activeCount = active.size;
    const hasEdges =
      pendingPressed.length > 0 || pendingMoved.length > 0 || pendingReleased.length > 0;

    if (activeCount === 0 && !hasEdges) {
      if (latestFseq === 0) {
        return IDLE_WALL_SNAPSHOT;
      }
      return {
        points: EMPTY_POINTS,
        pressed: EMPTY_POINTS,
        moved: EMPTY_POINTS,
        released: EMPTY_POINTS,
        activeCount: 0,
        fseq: latestFseq,
        used: false,
      };
    }

    const points: WallPoint[] = [];
    for (const [id, pt] of active) {
      const phase: WallPointPhase = pressedThisTick.has(id) ? 'down' : 'move';
      points.push(pt.phase === phase ? pt : { ...pt, phase });
    }

    const pressed = pendingPressed;
    const moved = pendingMoved;
    const released = pendingReleased;

    pendingPressed = [];
    pendingMoved = [];
    pendingReleased = [];
    pressedThisTick.clear();

    return {
      points,
      pressed,
      moved,
      released,
      activeCount,
      fseq: latestFseq,
      used: true,
    };
  };

  return {
    pushPoints,
    pushTuioFrame,
    pushHit,
    clear,
    snapshot,
  };
}

/**
 * Creates a live Ritmo-compatible {@link WallInputDevice} with attachable drivers
 * for Electron TUIO IPC, TUIO WebSocket relay, SensorHub `postMessage`, and
 * runtime-toggleable mouse/touch fallback.
 */
export function createWallInput(options: WallInputOptions = {}): WallInputDevice {
  const tracker = createWallTracker(options);
  const cleanups = new Set<() => void>();
  const pointerFallbacks = new Set<{
    setEnabled(enabled: boolean): void;
    isEnabled(): boolean;
  }>();
  let pointerFallbackEnabled = true;

  const registerCleanup = (fn: () => void): (() => void) => {
    let called = false;
    const wrapped = (): void => {
      if (called) {
        return;
      }
      called = true;
      cleanups.delete(wrapped);
      fn();
    };
    cleanups.add(wrapped);
    return wrapped;
  };

  const attachTuioBridge = (
    tuioBridge: Pick<BroughtDesktopTuioBridge, 'onFrame'>,
  ): (() => void) => {
    const unsubscribe = tuioBridge.onFrame((frame) => {
      tracker.pushTuioFrame(frame, 'tuio');
    });
    return registerCleanup(unsubscribe);
  };

  const attachTuioWebSocket = (
    url: string,
    wsOptions: AttachTuioWebSocketOptions = {},
  ): (() => void) => {
    const source: WallPointSource = wsOptions.source ?? 'tuio';
    const reconnect = wsOptions.reconnect ?? true;
    const reconnectDelayMs = Math.max(100, wsOptions.reconnectDelayMs ?? 1500);
    const WsCtor =
      wsOptions.WebSocketCtor ??
      ((globalThis as { readonly WebSocket?: new (u: string) => WallWebSocketLike }).WebSocket);

    if (typeof WsCtor !== 'function') {
      return () => {};
    }

    const parser = new TuioParser();
    let socket: WallWebSocketLike | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let disposed = false;

    const handleMessage = (event: { readonly data: unknown }): void => {
      const data = event.data;
      if (typeof data === 'string') {
        try {
          const parsed: unknown = JSON.parse(data);
          if (isTuioFrameLike(parsed)) {
            tracker.pushTuioFrame(parsed, source);
            return;
          }
          if (typeof parsed === 'object' && parsed !== null) {
            const obj = parsed as Record<string, unknown>;
            if (isTuioFrameLike(obj.frame)) {
              tracker.pushTuioFrame(obj.frame, isValidWallPointSource(obj.source) ? obj.source : source);
              return;
            }
            if (Array.isArray(obj.points)) {
              const pts = obj.points.filter(isWallPointInputLike);
              if (pts.length > 0) {
                tracker.pushPoints(pts, typeof obj.fseq === 'number' ? obj.fseq : undefined);
              }
            }
          }
        } catch {
          // Ignore non-JSON frames.
        }
        return;
      }

      if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
        try {
          const frames = parser.feedBuffer(data);
          for (const frame of frames) {
            tracker.pushTuioFrame(frame, source);
          }
        } catch {
          // Ignore malformed OSC binary frames.
        }
      }
    };

    const scheduleReconnect = (): void => {
      if (disposed || !reconnect || reconnectTimer !== null) {
        return;
      }
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        if (!disposed) {
          connect();
        }
      }, reconnectDelayMs);
    };

    const connect = (): void => {
      if (disposed) {
        return;
      }
      try {
        const ws = new WsCtor(url);
        ws.binaryType = 'arraybuffer';
        socket = ws;

        const onClose = (): void => {
          ws.removeEventListener('message', handleMessage);
          ws.removeEventListener('close', onClose);
          ws.removeEventListener('error', onError);
          if (socket === ws) {
            socket = null;
          }
          scheduleReconnect();
        };

        const onError = (): void => {
          // Error is followed by close in standard WebSocket lifecycle.
        };

        ws.addEventListener('message', handleMessage);
        ws.addEventListener('close', onClose);
        ws.addEventListener('error', onError);
      } catch {
        scheduleReconnect();
      }
    };

    connect();

    return registerCleanup(() => {
      disposed = true;
      if (reconnectTimer !== null) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (socket !== null) {
        const current = socket;
        socket = null;
        try {
          current.close();
        } catch {
          // Ignore close errors during teardown.
        }
      }
    });
  };

  const attachPostMessage = (
    targetWindow?: WallPostMessageTarget,
    pmOptions: AttachPostMessageOptions = {},
  ): (() => void) => {
    const target =
      targetWindow ??
      (typeof (globalThis as { readonly addEventListener?: unknown }).addEventListener ===
        'function' &&
      typeof (globalThis as { readonly removeEventListener?: unknown }).removeEventListener ===
        'function'
        ? (globalThis as unknown as WallPostMessageTarget)
        : null);

    if (target === null) {
      return () => {};
    }

    const allowedOrigins = pmOptions.allowedOrigins ? new Set(pmOptions.allowedOrigins) : null;
    const defaultSource: WallPointSource = pmOptions.defaultSource ?? 'lidar';

    const onMessage = (event: WallMessageEventLike): void => {
      if (allowedOrigins !== null && (event.origin === undefined || !allowedOrigins.has(event.origin))) {
        return;
      }
      const data = event.data;
      if (typeof data !== 'object' || data === null) {
        return;
      }
      const msg = data as Record<string, unknown>;
      if (msg.type !== 'brought:wall-frame' && msg.type !== 'brought:tuio-frame') {
        return;
      }

      const msgSource: WallPointSource = isValidWallPointSource(msg.source)
        ? msg.source
        : defaultSource;

      if (isTuioFrameLike(msg.frame)) {
        tracker.pushTuioFrame(msg.frame, isValidWallPointSource(msg.source) ? msg.source : 'tuio');
      }

      if (Array.isArray(msg.points)) {
        const points: WallPointInput[] = [];
        for (const item of msg.points) {
          if (isWallPointInputLike(item)) {
            points.push({
              ...item,
              source: item.source ?? msgSource,
            });
          }
        }
        if (points.length > 0 || typeof msg.fseq === 'number') {
          tracker.pushPoints(points, typeof msg.fseq === 'number' ? msg.fseq : undefined);
        }
      }

      if (typeof msg.hit === 'object' && msg.hit !== null) {
        const hit = msg.hit as Record<string, unknown>;
        if (typeof hit.x === 'number' && typeof hit.y === 'number') {
          tracker.pushHit(
            hit.x,
            hit.y,
            isValidWallPointSource(hit.source) ? hit.source : msgSource,
          );
        }
      }

      if (Array.isArray(msg.hits)) {
        for (const item of msg.hits) {
          if (typeof item === 'object' && item !== null) {
            const hit = item as Record<string, unknown>;
            if (typeof hit.x === 'number' && typeof hit.y === 'number') {
              tracker.pushHit(
                hit.x,
                hit.y,
                isValidWallPointSource(hit.source) ? hit.source : msgSource,
              );
            }
          }
        }
      }
    };

    target.addEventListener('message', onMessage);
    return registerCleanup(() => {
      target.removeEventListener('message', onMessage);
    });
  };

  const attachPointerFallback = (
    element: WallPointerTarget,
    pfOptions: AttachPointerFallbackOptions = {},
  ): WallPointerFallbackHandle => {
    const pointerTypes = pfOptions.pointerTypes ?? ['mouse', 'touch', 'pen'];
    const acceptedButton = pfOptions.button === undefined ? 0 : pfOptions.button;
    const preventDefault = pfOptions.preventDefault ?? true;
    const blurTarget = pfOptions.blurTarget;

    let enabled = pfOptions.enabled ?? pointerFallbackEnabled;
    const activePointers = new Map<
      number,
      {
        readonly wallId: number;
        x: number;
        y: number;
        timeStamp: number;
        readonly source: WallPointSource;
      }
    >();

    const pointerIdToWallId = (pointerId: number): number => 1_000_000 + pointerId;

    const toNormalized = (event: WallPointerEventLike): { readonly x: number; readonly y: number } => {
      const rect = element.getBoundingClientRect();
      const nx = rect.width > 0 ? (event.clientX - rect.left) / rect.width : 0;
      const ny = rect.height > 0 ? (event.clientY - rect.top) / rect.height : 0;
      return {
        x: sanitizeCoord(nx, options.clampCoords ?? true),
        y: sanitizeCoord(ny, options.clampCoords ?? true),
      };
    };

    const isTrackedType = (event: WallPointerEventLike): boolean =>
      pointerTypes.includes(event.pointerType ?? 'mouse');

    const releaseAllPointers = (): void => {
      for (const [pointerId, state] of activePointers) {
        tracker.pushPoints([
          {
            id: state.wallId,
            x: state.x,
            y: state.y,
            vx: 0,
            vy: 0,
            accel: 0,
            phase: 'up',
            source: state.source,
          },
        ]);
        try {
          element.releasePointerCapture?.(pointerId);
        } catch {
          // Capture may already have been released.
        }
      }
      activePointers.clear();
    };

    const focusPointerHost = (): void => {
      // Calling event.preventDefault() on pointerdown suppresses compatibility mousedown
      // and blocks Chromium/Electron from transferring focus into cross-origin iframes (OOPIFs).
      // Focus the owning frame/window (and focusable target element) beforehand while the
      // pointerdown user gesture is active.
      const focused = new Set<unknown>();
      const tryFocusView = (candidate: unknown): void => {
        if (candidate === null || candidate === undefined || focused.has(candidate)) {
          return;
        }
        if (
          (typeof candidate === 'object' || typeof candidate === 'function') &&
          typeof (candidate as { readonly focus?: unknown }).focus === 'function'
        ) {
          focused.add(candidate);
          try {
            (candidate as { focus(): void }).focus();
          } catch {
            // Ignore focus failures in headless or restricted contexts.
          }
        }
      };

      const ownerView = element.ownerDocument?.defaultView ?? null;
      tryFocusView(ownerView);
      tryFocusView(blurTarget);
      if (typeof window !== 'undefined') {
        tryFocusView(window);
      }

      if (!focused.has(element) && typeof element.focus === 'function') {
        try {
          element.focus({ preventScroll: true });
        } catch {
          // Ignore focus failures on non-focusable or mock targets.
        }
      }
    };

    const onDown = (event: WallPointerEventLike): void => {
      if (!enabled || !isTrackedType(event)) {
        return;
      }
      const pointerType = event.pointerType ?? 'mouse';
      if (
        pointerType === 'mouse' &&
        acceptedButton !== null &&
        event.button !== undefined &&
        event.button !== acceptedButton
      ) {
        return;
      }
      focusPointerHost();
      if (preventDefault) {
        event.preventDefault?.();
      }
      const pos = toNormalized(event);
      const source: WallPointSource = pointerType === 'touch' ? 'touch' : 'pointer';
      const wallId = pointerIdToWallId(event.pointerId);
      activePointers.set(event.pointerId, {
        wallId,
        x: pos.x,
        y: pos.y,
        timeStamp: event.timeStamp ?? 0,
        source,
      });
      try {
        element.setPointerCapture?.(event.pointerId);
      } catch {
        // Ignore capture failures on synthetic events.
      }
      tracker.pushPoints([
        {
          id: wallId,
          x: pos.x,
          y: pos.y,
          vx: 0,
          vy: 0,
          accel: 0,
          phase: 'down',
          source,
        },
      ]);
    };

    const onMove = (event: WallPointerEventLike): void => {
      if (!enabled || !isTrackedType(event)) {
        return;
      }
      const existing = activePointers.get(event.pointerId);
      if (!existing) {
        return;
      }
      if (preventDefault) {
        event.preventDefault?.();
      }
      const pos = toNormalized(event);
      const ts = event.timeStamp ?? existing.timeStamp;
      const dtSec = ts > existing.timeStamp ? (ts - existing.timeStamp) / 1000 : 0;
      const vx = dtSec > 0 ? (pos.x - existing.x) / dtSec : 0;
      const vy = dtSec > 0 ? (pos.y - existing.y) / dtSec : 0;
      existing.x = pos.x;
      existing.y = pos.y;
      existing.timeStamp = ts;

      tracker.pushPoints([
        {
          id: existing.wallId,
          x: pos.x,
          y: pos.y,
          vx,
          vy,
          accel: 0,
          phase: 'move',
          source: existing.source,
        },
      ]);
    };

    const onUpOrCancel = (event: WallPointerEventLike): void => {
      const existing = activePointers.get(event.pointerId);
      if (!existing) {
        return;
      }
      activePointers.delete(event.pointerId);
      const pos = toNormalized(event);
      try {
        element.releasePointerCapture?.(event.pointerId);
      } catch {
        // Ignore capture failures.
      }
      tracker.pushPoints([
        {
          id: existing.wallId,
          x: pos.x,
          y: pos.y,
          vx: 0,
          vy: 0,
          accel: 0,
          phase: 'up',
          source: existing.source,
        },
      ]);
    };

    element.addEventListener('pointerdown', onDown);
    element.addEventListener('pointermove', onMove);
    element.addEventListener('pointerup', onUpOrCancel);
    element.addEventListener('pointercancel', onUpOrCancel);
    blurTarget?.addEventListener('blur', releaseAllPointers);

    const controller = {
      setEnabled(next: boolean): void {
        const flag = Boolean(next);
        if (enabled && !flag) {
          releaseAllPointers();
        }
        enabled = flag;
      },
      isEnabled(): boolean {
        return enabled;
      },
    };
    pointerFallbacks.add(controller);

    const detach = registerCleanup(() => {
      pointerFallbacks.delete(controller);
      releaseAllPointers();
      element.removeEventListener('pointerdown', onDown);
      element.removeEventListener('pointermove', onMove);
      element.removeEventListener('pointerup', onUpOrCancel);
      element.removeEventListener('pointercancel', onUpOrCancel);
      blurTarget?.removeEventListener('blur', releaseAllPointers);
    });

    const handle = Object.assign(() => detach(), {
      detach,
      setEnabled: (next: boolean) => controller.setEnabled(next),
      isEnabled: () => controller.isEnabled(),
    });
    return handle;
  };

  const setPointerFallbackEnabled = (enabled: boolean): void => {
    pointerFallbackEnabled = Boolean(enabled);
    for (const fallback of pointerFallbacks) {
      fallback.setEnabled(pointerFallbackEnabled);
    }
  };

  const isPointerFallbackEnabled = (): boolean => pointerFallbackEnabled;

  const dispose = (): void => {
    for (const cleanup of Array.from(cleanups)) {
      cleanup();
    }
    cleanups.clear();
    tracker.clear();
  };

  return {
    snapshot: tracker.snapshot,
    pushPoints: tracker.pushPoints,
    pushTuioFrame: tracker.pushTuioFrame,
    pushHit: (x, y, source) => tracker.pushHit(x, y, source),
    attachTuioBridge,
    attachTuioWebSocket,
    attachPostMessage,
    attachPointerFallback,
    setPointerFallbackEnabled,
    isPointerFallbackEnabled,
    clear: tracker.clear,
    dispose,
  };
}

/**
 * Plays a deterministic {@link WallTimeline} indexed by 0-based `snapshot()` frame count.
 * Zero DOM/Node dependencies — ideal for headless Vitest simulation tests and replays.
 */
export function createScriptedWallInput(
  timeline: WallTimeline,
  options: WallInputOptions = {},
): ScriptedWallInput {
  const byFrame = new Map<number, WallTimelineEntry[]>();
  for (const entry of timeline) {
    const existing = byFrame.get(entry.frame);
    if (existing) {
      existing.push(entry);
    } else {
      byFrame.set(entry.frame, [entry]);
    }
  }

  const tracker = createWallTracker({
    ...options,
    defaultSource: options.defaultSource ?? 'sim',
  });
  let frame = 0;

  return {
    snapshot(): WallSnapshot {
      const entries = byFrame.get(frame);
      if (entries) {
        for (const entry of entries) {
          if (entry.tuioFrames) {
            for (const tuioFrame of entry.tuioFrames) {
              tracker.pushTuioFrame(tuioFrame, 'sim');
            }
          }
          if (entry.points) {
            tracker.pushPoints(entry.points, entry.fseq);
          } else if (entry.fseq !== undefined) {
            tracker.pushPoints([], entry.fseq);
          }
          if (entry.hits) {
            for (const hit of entry.hits) {
              tracker.pushHit(hit.x, hit.y, hit.source ?? 'sim', hit.id);
            }
          }
        }
      }
      frame += 1;
      return tracker.snapshot();
    },
    frames: () => frame,
    dispose: () => {},
  };
}

/**
 * Ritmo-native interactive wall input namespace (`WallInput.idle`, `WallInput.scripted`, `WallInput.create`).
 */
export const WallInput = Object.freeze({
  idle: createIdleWallSnapshot,
  scripted: createScriptedWallInput,
  create: createWallInput,
});
