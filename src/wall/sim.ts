/**
 * `brought/wall/sim` — 100% pure, deterministic simulation-safe interactive wall
 * input types, coordinate helpers, and scripted timeline source.
 *
 * Contains ZERO `Date.now()`, `setTimeout`, `WebSocket`, `window`, `document`,
 * or `globalThis` host I/O references so `src/sim/` modules can import it safely
 * and pass `ritmo-devtools scan` cleanly.
 */
import type * as InputCapture from '@typeonce/ritmo-browser/InputCapture';
import type { TuioFrame } from '../shared/types.js';

export type {
  TuioBlob,
  TuioCursor,
  TuioFrame,
  TuioObject,
  TuioProfile,
} from '../shared/types.js';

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
 * Flexible input shape accepted by {@link WallTimelineEntry}.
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

/** Options for {@link createScriptedWallInput}. */
export interface WallInputOptions {
  /** Clamp incoming `x`/`y` coordinates to `[0, 1]`. Defaults to `true`. */
  readonly clampCoords?: boolean;
  /** Default source tag when entries omit `source`. Defaults to `'sim'`. */
  readonly defaultSource?: WallPointSource;
  /** Minimum coordinate delta required to emit a `'move'` event from TUIO frames. Defaults to `1e-5`. */
  readonly moveEpsilon?: number;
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

/** Deterministic scripted timeline for {@link WallSimInput.scripted}. */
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

/**
 * Converts a normalized wall coordinate (`[0, 1] x [0, 1]`) into stage/world pixel coordinates.
 */
export function wallToStage(
  point: { readonly x: number; readonly y: number },
  width: number,
  height: number,
): { readonly x: number; readonly y: number } {
  const x =
    Number.isFinite(point.x) && Number.isFinite(width) ? point.x * width : 0;
  const y =
    Number.isFinite(point.y) && Number.isFinite(height) ? point.y * height : 0;
  return { x, y };
}

/**
 * Returns the canonical empty idle {@link WallSnapshot} for initializing an ECS resource.
 */
export function createIdleWallSnapshot(): WallSnapshot {
  return IDLE_WALL_SNAPSHOT;
}

/**
 * Plays a deterministic {@link WallTimeline} indexed by 0-based `snapshot()` frame count.
 * 100% pure & zero host I/O — safe in `src/sim/` and headless Node Vitest suites.
 */
export function createScriptedWallInput(
  timeline: WallTimeline,
  options: WallInputOptions = {},
): ScriptedWallInput {
  const clampCoords = options.clampCoords ?? true;
  const defaultSource: WallPointSource = options.defaultSource ?? 'sim';
  const moveEpsilon = options.moveEpsilon ?? 1e-5;

  const byFrame = new Map<number, WallTimelineEntry[]>();
  for (const entry of timeline) {
    const existing = byFrame.get(entry.frame);
    if (existing) {
      existing.push(entry);
    } else {
      byFrame.set(entry.frame, [entry]);
    }
  }

  const active = new Map<number, WallPoint>();
  const pressedThisTick = new Set<number>();
  const tuioActiveBySource = new Map<string, Map<number, WallPoint>>();

  let pendingPressed: WallPoint[] = [];
  let pendingMoved: WallPoint[] = [];
  let pendingReleased: WallPoint[] = [];
  let latestFseq = 0;
  let nextSyntheticId = 2_000_000;
  let frame = 0;

  const applyPoint = (
    input: WallPointInput,
    fallbackSource: WallPointSource,
  ): void => {
    const pt: WallPoint = {
      id: input.id,
      x: sanitizeCoord(input.x, clampCoords),
      y: sanitizeCoord(input.y, clampCoords),
      vx: sanitizeFinite(input.vx),
      vy: sanitizeFinite(input.vy),
      accel: sanitizeFinite(input.accel),
      phase: input.phase,
      source: input.source ?? fallbackSource,
    };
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

  const pushTuioFrame = (
    tuioFrame: TuioFrame,
    source: WallPointSource,
  ): void => {
    if (Number.isFinite(tuioFrame.fseq)) {
      latestFseq = tuioFrame.fseq;
    }

    const sourceKey = `${tuioFrame.profile}:${tuioFrame.source ?? ''}`;
    let prevMap = tuioActiveBySource.get(sourceKey);
    if (!prevMap) {
      prevMap = new Map<number, WallPoint>();
      tuioActiveBySource.set(sourceKey, prevMap);
    }

    const incoming = new Map<number, Omit<WallPoint, 'phase'>>();
    if (tuioFrame.profile === '/tuio/2Dcur') {
      for (const cursor of tuioFrame.cursors) {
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
    } else if (tuioFrame.profile === '/tuio/2Dblb') {
      for (const blob of tuioFrame.blobs) {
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
    } else if (tuioFrame.profile === '/tuio/2Dobj') {
      for (const obj of tuioFrame.objects) {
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

  return {
    snapshot(): WallSnapshot {
      const entries = byFrame.get(frame);
      if (entries) {
        for (const entry of entries) {
          if (entry.tuioFrames) {
            for (const tuioFrame of entry.tuioFrames) {
              pushTuioFrame(tuioFrame, 'sim');
            }
          }
          if (entry.fseq !== undefined && Number.isFinite(entry.fseq)) {
            latestFseq = entry.fseq;
          }
          if (entry.points) {
            for (const pt of entry.points) {
              applyPoint(pt, defaultSource);
            }
          }
          if (entry.hits) {
            for (const hit of entry.hits) {
              const id = hit.id ?? nextSyntheticId++;
              const nx = sanitizeCoord(hit.x, clampCoords);
              const ny = sanitizeCoord(hit.y, clampCoords);
              const source = hit.source ?? 'sim';
              pendingPressed.push({
                id,
                x: nx,
                y: ny,
                vx: 0,
                vy: 0,
                accel: 0,
                phase: 'down',
                source,
              });
              pendingReleased.push({
                id,
                x: nx,
                y: ny,
                vx: 0,
                vy: 0,
                accel: 0,
                phase: 'up',
                source,
              });
            }
          }
        }
      }
      frame += 1;

      const activeCount = active.size;
      const hasEdges =
        pendingPressed.length > 0 ||
        pendingMoved.length > 0 ||
        pendingReleased.length > 0;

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
    },
    frames: () => frame,
    dispose: () => {},
  };
}

/**
 * Pure simulation-safe interactive wall input helpers (`idle`, `scripted`).
 */
export const WallSimInput = Object.freeze({
  idle: createIdleWallSnapshot,
  scripted: createScriptedWallInput,
});
