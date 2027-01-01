import * as Checkpoint from '@typeonce/ritmo/Checkpoint';
import * as Ops from '@typeonce/ritmo/Ops';
import * as Result from '@typeonce/ritmo/Result';
import type * as Box2 from '@typeonce/ritmo-math/Box2';
import * as FlowField from '@typeonce/ritmo-math/FlowField';

import type { Vec2Like } from '../shared/types';

/** Integer 2D grid coordinate. */
export interface GridCoord {
  readonly x: number;
  readonly y: number;
}

/** Admissible `Ops`-safe heuristics supported by {@link findPathGrid2D}. */
export type GridHeuristic = 'manhattan' | 'octile' | 'euclidean' | 'chebyshev';

/** Configuration for deterministic 2D grid A* ({@link findPathGrid2D}). */
export interface Grid2DPathOptions {
  /** Grid width in cells (must be a positive integer). */
  readonly width: number;
  /** Grid height in cells (must be a positive integer). */
  readonly height: number;
  /** Start cell coordinate. */
  readonly start: GridCoord;
  /** Goal cell coordinate. */
  readonly goal: GridCoord;
  /** Predicate returning `true` when cell `(x, y)` is traversable. */
  readonly isWalkable: (x: number, y: number) => boolean;
  /** Optional positive traversal cost multiplier when entering `(x, y)`. Defaults to `1`. */
  readonly cellCost?: (x: number, y: number) => number;
  /** Allow 8-way diagonal steps. Defaults to `false` (4-way orthogonal). */
  readonly allowDiagonal?: boolean;
  /** Prevent diagonal steps from cutting across blocked orthogonal corners. Defaults to `true`. */
  readonly dontCrossCorners?: boolean;
  /** Heuristic function (`'octile'` when `allowDiagonal`, `'manhattan'` otherwise). */
  readonly heuristic?: GridHeuristic;
  /** Maximum expanded nodes before aborting (`budgetExhausted: true`). Defaults to `width * height`. */
  readonly maxSteps?: number;
}

/** Output of {@link findPathGrid2D}. */
export interface Grid2DPathResult {
  readonly found: boolean;
  readonly path: readonly GridCoord[];
  readonly cost: number;
  readonly explored: number;
  readonly budgetExhausted: boolean;
}

/** Directed weighted edge for deterministic graph A* ({@link findPathGraph}). */
export interface GraphEdge<TNode extends string | number = number> {
  readonly to: TNode;
  readonly cost: number;
}

/** Configuration for deterministic graph A* ({@link findPathGraph}). */
export interface GraphPathOptions<TNode extends string | number = number> {
  readonly start: TNode;
  readonly goal: TNode;
  /** Returns outgoing weighted edges from `node`. */
  readonly neighbors: (node: TNode) => readonly GraphEdge<TNode>[];
  /** Optional admissible heuristic from `node` to `goal` (defaults to `0` -> Dijkstra). */
  readonly heuristic?: (node: TNode, goal: TNode) => number;
  /** Maximum expanded nodes before aborting (`budgetExhausted: true`). Defaults to `10000`. */
  readonly maxSteps?: number;
}

/** Output of {@link findPathGraph}. */
export interface GraphPathResult<TNode extends string | number = number> {
  readonly found: boolean;
  readonly path: readonly TNode[];
  readonly cost: number;
  readonly explored: number;
  readonly budgetExhausted: boolean;
}

interface HeapItem<TKey> {
  readonly id: TKey;
  readonly f: number;
  readonly h: number;
}

class DeterministicMinHeap<TKey> {
  private readonly items: HeapItem<TKey>[] = [];
  private readonly compareId: (a: TKey, b: TKey) => number;

  constructor(compareId: (a: TKey, b: TKey) => number) {
    this.compareId = compareId;
  }

  get size(): number {
    return this.items.length;
  }

  push(item: HeapItem<TKey>): void {
    const items = this.items;
    let index = items.length;
    items.push(item);
    while (index > 0) {
      const parent = (index - 1) >> 1;
      if (this.lessThan(items[parent]!, item)) {
        break;
      }
      items[index] = items[parent]!;
      index = parent;
    }
    items[index] = item;
  }

  pop(): HeapItem<TKey> | undefined {
    const items = this.items;
    const len = items.length;
    if (len === 0) {
      return undefined;
    }
    const top = items[0]!;
    const last = items.pop()!;
    if (len > 1) {
      let index = 0;
      const half = (len - 1) >> 1;
      while (index < half) {
        let child = (index << 1) + 1;
        const right = child + 1;
        if (right < len - 1 && this.lessThan(items[right]!, items[child]!)) {
          child = right;
        }
        if (this.lessThan(last, items[child]!)) {
          break;
        }
        items[index] = items[child]!;
        index = child;
      }
      items[index] = last;
    }
    return top;
  }

  private lessThan(a: HeapItem<TKey>, b: HeapItem<TKey>): boolean {
    if (a.f !== b.f) {
      return a.f < b.f;
    }
    if (a.h !== b.h) {
      return a.h < b.h;
    }
    return this.compareId(a.id, b.id) < 0;
  }
}

function compareNodeIds<TNode extends string | number>(
  a: TNode,
  b: TNode,
): number {
  if (typeof a === 'number' && typeof b === 'number') {
    return a - b;
  }
  const sa = String(a);
  const sb = String(b);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

function evalGridHeuristic(
  kind: GridHeuristic,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = Math.abs(bx - ax);
  const dy = Math.abs(by - ay);
  switch (kind) {
    case 'manhattan':
      return dx + dy;
    case 'chebyshev':
      return Math.max(dx, dy);
    case 'octile': {
      const shorter = Math.min(dx, dy);
      const longer = Math.max(dx, dy);
      return longer - shorter + shorter * Math.SQRT2;
    }
    case 'euclidean':
      return Ops.hypot(dx, dy);
  }
}

const DIRS_4: readonly (readonly [number, number, number])[] = [
  [1, 0, 1],
  [-1, 0, 1],
  [0, 1, 1],
  [0, -1, 1],
];

const DIRS_8: readonly (readonly [number, number, number])[] = [
  [1, 0, 1],
  [-1, 0, 1],
  [0, 1, 1],
  [0, -1, 1],
  [1, 1, Math.SQRT2],
  [1, -1, Math.SQRT2],
  [-1, 1, Math.SQRT2],
  [-1, -1, Math.SQRT2],
];

/**
 * Deterministic 2D grid A* pathfinder with `Ops`-safe heuristics, strict
 * canonical `(f, h, y * width + x)` tie-breaking, and a configurable node
 * expansion budget.
 */
export function findPathGrid2D(options: Grid2DPathOptions): Grid2DPathResult {
  const { width, height, start, goal, isWalkable } = options;
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width <= 0 ||
    height <= 0
  ) {
    return {
      found: false,
      path: [],
      cost: 0,
      explored: 0,
      budgetExhausted: false,
    };
  }

  const inBounds = (x: number, y: number): boolean =>
    Number.isSafeInteger(x) &&
    Number.isSafeInteger(y) &&
    x >= 0 &&
    y >= 0 &&
    x < width &&
    y < height;

  if (
    !inBounds(start.x, start.y) ||
    !inBounds(goal.x, goal.y) ||
    !isWalkable(start.x, start.y) ||
    !isWalkable(goal.x, goal.y)
  ) {
    return {
      found: false,
      path: [],
      cost: 0,
      explored: 0,
      budgetExhausted: false,
    };
  }

  const totalCells = width * height;
  const maxSteps =
    options.maxSteps !== undefined && Number.isFinite(options.maxSteps)
      ? Math.max(0, Math.floor(options.maxSteps))
      : totalCells;

  if (maxSteps === 0) {
    return {
      found: false,
      path: [],
      cost: 0,
      explored: 0,
      budgetExhausted: true,
    };
  }

  const startIdx = start.y * width + start.x;
  const goalIdx = goal.y * width + goal.x;
  if (startIdx === goalIdx) {
    return {
      found: true,
      path: [{ x: start.x, y: start.y }],
      cost: 0,
      explored: 1,
      budgetExhausted: false,
    };
  }

  const allowDiagonal = options.allowDiagonal ?? false;
  const dontCrossCorners = options.dontCrossCorners ?? true;
  const heuristic: GridHeuristic =
    options.heuristic ?? (allowDiagonal ? 'octile' : 'manhattan');

  const dirs = allowDiagonal ? DIRS_8 : DIRS_4;
  const gScore = new Float64Array(totalCells);
  const visited = new Uint8Array(totalCells);
  const closed = new Uint8Array(totalCells);
  const cameFrom = new Int32Array(totalCells).fill(-1);

  const open = new DeterministicMinHeap<number>((a, b) => a - b);
  const startH = evalGridHeuristic(heuristic, start.x, start.y, goal.x, goal.y);
  visited[startIdx] = 1;
  gScore[startIdx] = 0;
  open.push({ id: startIdx, f: startH, h: startH });

  let explored = 0;

  while (open.size > 0) {
    if (explored >= maxSteps) {
      return {
        found: false,
        path: [],
        cost: 0,
        explored,
        budgetExhausted: true,
      };
    }

    const current = open.pop()!;
    const idx = current.id;
    if (closed[idx] === 1) {
      continue;
    }
    closed[idx] = 1;
    explored += 1;

    if (idx === goalIdx) {
      const reversed: GridCoord[] = [];
      let cursor = goalIdx;
      while (cursor !== -1) {
        const cx = cursor % width;
        const cy = (cursor - cx) / width;
        reversed.push({ x: cx, y: cy });
        cursor = cameFrom[cursor]!;
      }
      reversed.reverse();
      return {
        found: true,
        path: reversed,
        cost: gScore[goalIdx]!,
        explored,
        budgetExhausted: false,
      };
    }

    const cx = idx % width;
    const cy = (idx - cx) / width;
    const curG = gScore[idx]!;

    for (let d = 0; d < dirs.length; d++) {
      const [dx, dy, baseStep] = dirs[d]!;
      const nx = cx + dx;
      const ny = cy + dy;
      if (nx < 0 || ny < 0 || nx >= width || ny >= height) {
        continue;
      }
      if (!isWalkable(nx, ny)) {
        continue;
      }
      if (allowDiagonal && dontCrossCorners && dx !== 0 && dy !== 0) {
        if (!isWalkable(cx + dx, cy) || !isWalkable(cx, cy + dy)) {
          continue;
        }
      }

      const nextIdx = ny * width + nx;
      if (closed[nextIdx] === 1) {
        continue;
      }

      const rawMultiplier = options.cellCost ? options.cellCost(nx, ny) : 1;
      if (!Number.isFinite(rawMultiplier) || rawMultiplier < 0) {
        continue;
      }

      const tentativeG = curG + baseStep * rawMultiplier;
      if (visited[nextIdx] === 0 || tentativeG < gScore[nextIdx]!) {
        visited[nextIdx] = 1;
        gScore[nextIdx] = tentativeG;
        cameFrom[nextIdx] = idx;
        const h = evalGridHeuristic(heuristic, nx, ny, goal.x, goal.y);
        open.push({ id: nextIdx, f: tentativeG + h, h });
      }
    }
  }

  return {
    found: false,
    path: [],
    cost: 0,
    explored,
    budgetExhausted: false,
  };
}

/**
 * Deterministic generic graph A* / Dijkstra pathfinder with deterministic
 * `(f, h, nodeId)` tie-breaking (code-unit order for strings, ascending numeric
 * order for numbers; never locale-dependent) and configurable step budget.
 */
export function findPathGraph(
  options: GraphPathOptions<string>,
): GraphPathResult<string>;
export function findPathGraph(
  options: GraphPathOptions<number>,
): GraphPathResult<number>;
export function findPathGraph<TNode extends string | number = number>(
  options: GraphPathOptions<TNode>,
): GraphPathResult<TNode>;
export function findPathGraph<TNode extends string | number = number>(
  options: GraphPathOptions<TNode>,
): GraphPathResult<TNode> {
  const { start, goal, neighbors } = options;
  const maxSteps =
    options.maxSteps !== undefined && Number.isFinite(options.maxSteps)
      ? Math.max(0, Math.floor(options.maxSteps))
      : 10_000;
  if (maxSteps === 0) {
    return {
      found: false,
      path: [],
      cost: 0,
      explored: 0,
      budgetExhausted: true,
    };
  }

  if (start === goal) {
    return {
      found: true,
      path: [start],
      cost: 0,
      explored: 1,
      budgetExhausted: false,
    };
  }

  const heuristic = options.heuristic ?? (() => 0);

  const gScore = new Map<TNode, number>();
  const cameFrom = new Map<TNode, TNode>();
  const closed = new Set<TNode>();
  const open = new DeterministicMinHeap<TNode>(compareNodeIds);

  const startH = Math.max(0, heuristic(start, goal));
  gScore.set(start, 0);
  open.push({ id: start, f: startH, h: startH });

  let explored = 0;

  while (open.size > 0) {
    if (explored >= maxSteps) {
      return {
        found: false,
        path: [],
        cost: 0,
        explored,
        budgetExhausted: true,
      };
    }

    const current = open.pop()!;
    const node = current.id;
    if (closed.has(node)) {
      continue;
    }
    closed.add(node);
    explored += 1;

    if (node === goal) {
      const reversed: TNode[] = [];
      let cursor: TNode | undefined = goal;
      while (cursor !== undefined) {
        reversed.push(cursor);
        cursor = cameFrom.get(cursor);
      }
      reversed.reverse();
      return {
        found: true,
        path: reversed,
        cost: gScore.get(goal) ?? 0,
        explored,
        budgetExhausted: false,
      };
    }

    const curG = gScore.get(node) ?? 0;
    const edges = neighbors(node);

    // Sort outgoing edges deterministically by destination ID so duplicate-cost
    // relaxation never depends on caller map/set iteration order.
    const sortedEdges =
      edges.length > 1
        ? [...edges].sort((a, b) => compareNodeIds(a.to, b.to))
        : edges;

    for (let i = 0; i < sortedEdges.length; i++) {
      const edge = sortedEdges[i]!;
      if (closed.has(edge.to)) {
        continue;
      }
      if (!Number.isFinite(edge.cost) || edge.cost < 0) {
        continue;
      }
      const tentativeG = curG + edge.cost;
      const prevG = gScore.get(edge.to);
      if (prevG === undefined || tentativeG < prevG) {
        gScore.set(edge.to, tentativeG);
        cameFrom.set(edge.to, node);
        const rawH = heuristic(edge.to, goal);
        const h = Number.isFinite(rawH) && rawH > 0 ? rawH : 0;
        open.push({ id: edge.to, f: tentativeG + h, h });
      }
    }
  }

  return {
    found: false,
    path: [],
    cost: 0,
    explored,
    budgetExhausted: false,
  };
}

// ── Rollback-Safe FlowField Wrapper ─────────────────────────────────────

/** Plain serializable snapshot capturing a Ritmo `FlowField`'s inputs for rollback/restore. */
export interface FlowFieldSnapshot {
  readonly cellSize: number;
  readonly hasWalls: boolean;
  readonly clearance: number;
  readonly walls: readonly Box2.Box2[];
  readonly goal: Vec2Like | null;
}

/**
 * Stateful Ritmo `FlowField` wrapper that tracks its wall geometry & goal so it
 * can be snapshotted and restored identically across rollback checkpoints or
 * `Snapshot.restore`.
 */
export interface SnapshotableFlowField extends FlowField.FlowField {
  /** Captures an immutable plain-data snapshot of the active walls, clearance, and goal. */
  snapshot(): FlowFieldSnapshot;
  /** Rebuilds the inner `FlowField` to match `snapshot` identically. */
  restore(
    snapshot: FlowFieldSnapshot,
  ): Result.Result<void, FlowField.InvalidCellSize>;
}

/**
 * Creates a {@link SnapshotableFlowField} backed by `@typeonce/ritmo-math/FlowField`.
 */
export function createSnapshotableFlowField(
  cellSize: number,
): Result.Result<SnapshotableFlowField, FlowField.InvalidCellSize> {
  const initial = FlowField.make(cellSize);
  if (!initial.ok) {
    return initial;
  }

  let inner = initial.value;
  let currentCellSize = cellSize;
  let hasWalls = false;
  let currentClearance = 0;
  let currentWalls: readonly Box2.Box2[] = [];
  let currentGoal: Vec2Like | null = null;

  const wrapper: SnapshotableFlowField = {
    get cellSize(): number {
      return currentCellSize;
    },
    setWalls(boxes: readonly Box2.Box2[], clearance: number): void {
      hasWalls = true;
      currentClearance = clearance;
      currentWalls = boxes.map((b) => ({
        minX: b.minX,
        minY: b.minY,
        maxX: b.maxX,
        maxY: b.maxY,
      }));
      inner.setWalls(currentWalls, clearance);
    },
    setGoal(goal: Vec2Like): void {
      currentGoal = { x: goal.x, y: goal.y };
      inner.setGoal(currentGoal);
    },
    way(at: Vec2Like): Vec2Like | undefined {
      return inner.way(at);
    },
    distance(at: Vec2Like): number | undefined {
      return inner.distance(at);
    },
    snapshot(): FlowFieldSnapshot {
      return {
        cellSize: currentCellSize,
        hasWalls,
        clearance: currentClearance,
        walls: currentWalls.map((b) => ({ ...b })),
        goal: currentGoal !== null ? { ...currentGoal } : null,
      };
    },
    restore(
      saved: FlowFieldSnapshot,
    ): Result.Result<void, FlowField.InvalidCellSize> {
      const rebuilt = FlowField.make(saved.cellSize);
      if (!rebuilt.ok) {
        return rebuilt;
      }
      inner = rebuilt.value;
      currentCellSize = saved.cellSize;
      hasWalls = saved.hasWalls;
      currentClearance = saved.clearance;
      currentWalls = saved.walls.map((b) => ({ ...b }));
      currentGoal = saved.goal !== null ? { ...saved.goal } : null;

      if (hasWalls) {
        inner.setWalls(currentWalls, currentClearance);
      }
      if (currentGoal !== null) {
        inner.setGoal(currentGoal);
      }
      return Result.success(undefined);
    },
  };

  return Result.success(wrapper);
}

/**
 * Wraps a Ritmo `FlowField` in `Checkpoint.rewindable(...)` so rollback
 * netcode checkpoints and rewinds restore walls & goal bit-identically and
 * satisfy `Checkpoint.ValidateRewindable` at compile time.
 */
export function createRewindableFlowField(
  cellSize: number,
): Result.Result<
  Checkpoint.Rewindable<
    SnapshotableFlowField,
    FlowFieldSnapshot,
    FlowField.InvalidCellSize
  >,
  FlowField.InvalidCellSize
> {
  const created = createSnapshotableFlowField(cellSize);
  if (!created.ok) {
    return created;
  }
  return Result.success(
    Checkpoint.rewindable(created.value, {
      save: (field) => field.snapshot(),
      restore: (saved) => {
        const next = createSnapshotableFlowField(saved.cellSize);
        if (!next.ok) {
          return next;
        }
        const restored = next.value.restore(saved);
        return restored.ok ? Result.success(next.value) : restored;
      },
    }),
  );
}
