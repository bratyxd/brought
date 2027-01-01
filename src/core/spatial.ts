import * as Checkpoint from '@typeonce/ritmo/Checkpoint';
import * as Result from '@typeonce/ritmo/Result';
import * as Box2 from '@typeonce/ritmo-math/Box2';

import type { Vec2Like, Vec3Like } from '../shared/types';
import {
  box3ContainsPoint,
  box3Intersects,
  box3OverlapsSphere,
  type Box3,
} from './math3d';

function assertFiniteBox2(bounds: Box2.Box2, context: string): void {
  if (
    !Number.isFinite(bounds.minX) ||
    !Number.isFinite(bounds.minY) ||
    !Number.isFinite(bounds.maxX) ||
    !Number.isFinite(bounds.maxY)
  ) {
    throw new RangeError(
      `${context} requires finite Box2 coordinates, received (${String(bounds.minX)}, ${String(bounds.minY)}, ${String(bounds.maxX)}, ${String(bounds.maxY)}).`,
    );
  }
}

function isFiniteBox2(bounds: Box2.Box2): boolean {
  return (
    Number.isFinite(bounds.minX) &&
    Number.isFinite(bounds.minY) &&
    Number.isFinite(bounds.maxX) &&
    Number.isFinite(bounds.maxY)
  );
}

function assertFiniteBox3(bounds: Box3, context: string): void {
  if (
    !Number.isFinite(bounds.min.x) ||
    !Number.isFinite(bounds.min.y) ||
    !Number.isFinite(bounds.min.z) ||
    !Number.isFinite(bounds.max.x) ||
    !Number.isFinite(bounds.max.y) ||
    !Number.isFinite(bounds.max.z)
  ) {
    throw new RangeError(
      `${context} requires finite Box3 coordinates.`,
    );
  }
}

function isFiniteBox3(bounds: Box3): boolean {
  return (
    Number.isFinite(bounds.min.x) &&
    Number.isFinite(bounds.min.y) &&
    Number.isFinite(bounds.min.z) &&
    Number.isFinite(bounds.max.x) &&
    Number.isFinite(bounds.max.y) &&
    Number.isFinite(bounds.max.z)
  );
}

function assertValidCellSize(cellSize: number, name: string): void {
  if (!Number.isFinite(cellSize) || !(cellSize > 0)) {
    throw new RangeError(
      `${name} requires a positive finite cellSize, received ${String(cellSize)}.`,
    );
  }
}

function compareNumericAsc(a: number, b: number): number {
  return a - b;
}

function box2OverlapsBox2(a: Box2.Box2, b: Box2.Box2): boolean {
  return (
    a.minX <= b.maxX &&
    a.maxX >= b.minX &&
    a.minY <= b.maxY &&
    a.maxY >= b.minY
  );
}

function box2ContainsPoint(box: Box2.Box2, point: Vec2Like): boolean {
  return (
    point.x >= box.minX &&
    point.x <= box.maxX &&
    point.y >= box.minY &&
    point.y <= box.maxY
  );
}

/** Serializable snapshot of a {@link SpatialHash2D} for rollback or inspection. */
export interface SpatialHash2DSnapshot<TId extends number = number> {
  readonly cellSize: number;
  readonly entries: readonly (readonly [TId, Box2.Box2])[];
}

/**
 * Deterministic, ephemeral / rollback-safe 2D spatial hash grid.
 *
 * Clear and repopulate per fixed tick (or wrap with
 * {@link createRewindableSpatialHash2D} if persisted across ticks under rollback
 * netcode). All query methods return deduplicated entity IDs sorted in strictly
 * ascending numeric order.
 */
export class SpatialHash2D<TId extends number = number> {
  readonly cellSize: number;
  private readonly invCellSize: number;
  private readonly cells = new Map<string, Set<TId>>();
  private readonly boundsById = new Map<TId, Box2.Box2>();
  private readonly cellsById = new Map<TId, string[]>();

  constructor(cellSize: number) {
    assertValidCellSize(cellSize, 'SpatialHash2D');
    this.cellSize = cellSize;
    this.invCellSize = 1 / cellSize;
  }

  /** Number of distinct entities currently stored in the grid. */
  get size(): number {
    return this.boundsById.size;
  }

  /** Removes all entries from the spatial hash (for ephemeral per-tick rebuilds). */
  clear(): void {
    this.cells.clear();
    this.boundsById.clear();
    this.cellsById.clear();
  }

  /** Inserts or replaces `id` with axis-aligned 2D `bounds`. Throws `RangeError` on non-finite coordinates. */
  insert(id: TId, bounds: Box2.Box2): void {
    assertFiniteBox2(bounds, 'SpatialHash2D.insert');
    const minX = Math.min(bounds.minX, bounds.maxX);
    const maxX = Math.max(bounds.minX, bounds.maxX);
    const minY = Math.min(bounds.minY, bounds.maxY);
    const maxY = Math.max(bounds.minY, bounds.maxY);
    const normalized: Box2.Box2 = { minX, minY, maxX, maxY };

    const c0 = Math.floor(minX * this.invCellSize);
    const c1 = Math.floor(maxX * this.invCellSize);
    const r0 = Math.floor(minY * this.invCellSize);
    const r1 = Math.floor(maxY * this.invCellSize);
    if (
      !Number.isFinite(c0) ||
      !Number.isFinite(c1) ||
      !Number.isFinite(r0) ||
      !Number.isFinite(r1)
    ) {
      throw new RangeError(
        'SpatialHash2D.insert bounds overflowed cell index range.',
      );
    }

    if (this.boundsById.has(id)) {
      this.remove(id);
    }

    const occupied: string[] = [];
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const key = `${c},${r}`;
        let bucket = this.cells.get(key);
        if (bucket === undefined) {
          bucket = new Set<TId>();
          this.cells.set(key, bucket);
        }
        bucket.add(id);
        occupied.push(key);
      }
    }

    this.boundsById.set(id, normalized);
    this.cellsById.set(id, occupied);
  }

  /** Convenience helper inserting a point or circle around `(x, y)` with `radius` (default `0`). Throws `RangeError` on non-finite coordinates or radius. */
  insertPoint(id: TId, x: number, y: number, radius: number = 0): void {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(radius)) {
      throw new RangeError(
        `SpatialHash2D.insertPoint requires finite x, y, and radius, received (${String(x)}, ${String(y)}, ${String(radius)}).`,
      );
    }
    const r = Math.max(0, radius);
    this.insert(id, Box2.around(x, y, r, r));
  }

  /** Removes `id` from the grid. Returns `true` if present. */
  remove(id: TId): boolean {
    const occupied = this.cellsById.get(id);
    if (occupied === undefined) {
      return false;
    }
    for (let i = 0; i < occupied.length; i++) {
      const key = occupied[i]!;
      const bucket = this.cells.get(key);
      if (bucket !== undefined) {
        bucket.delete(id);
        if (bucket.size === 0) {
          this.cells.delete(key);
        }
      }
    }
    this.cellsById.delete(id);
    this.boundsById.delete(id);
    return true;
  }

  /** Returns the stored bounds for `id`, or `undefined` if absent. */
  getBounds(id: TId): Box2.Box2 | undefined {
    return this.boundsById.get(id);
  }

  /**
   * Returns every entity ID whose bounds overlap `bounds`, deduplicated and
   * sorted in deterministic ascending numeric order. Returns `[]` on non-finite coordinates.
   */
  queryBox(bounds: Box2.Box2): readonly TId[] {
    if (!isFiniteBox2(bounds)) {
      return [];
    }
    const minX = Math.min(bounds.minX, bounds.maxX);
    const maxX = Math.max(bounds.minX, bounds.maxX);
    const minY = Math.min(bounds.minY, bounds.maxY);
    const maxY = Math.max(bounds.minY, bounds.maxY);
    const query: Box2.Box2 = { minX, minY, maxX, maxY };

    const c0 = Math.floor(minX * this.invCellSize);
    const c1 = Math.floor(maxX * this.invCellSize);
    const r0 = Math.floor(minY * this.invCellSize);
    const r1 = Math.floor(maxY * this.invCellSize);
    if (
      !Number.isFinite(c0) ||
      !Number.isFinite(c1) ||
      !Number.isFinite(r0) ||
      !Number.isFinite(r1)
    ) {
      return [];
    }

    const seen = new Set<TId>();
    const results: TId[] = [];
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const bucket = this.cells.get(`${c},${r}`);
        if (bucket === undefined) {
          continue;
        }
        for (const id of bucket) {
          if (seen.has(id)) {
            continue;
          }
          seen.add(id);
          const stored = this.boundsById.get(id);
          if (stored !== undefined && box2OverlapsBox2(stored, query)) {
            results.push(id);
          }
        }
      }
    }

    results.sort(compareNumericAsc);
    return results;
  }

  /**
   * Returns every entity ID whose bounds overlap the circle `(center, radius)`,
   * deduplicated and sorted in deterministic ascending numeric order.
   */
  queryRadius(center: Vec2Like, radius: number): readonly TId[] {
    if (
      !Number.isFinite(center.x) ||
      !Number.isFinite(center.y) ||
      radius < 0 ||
      !Number.isFinite(radius)
    ) {
      return [];
    }
    const candidates = this.queryBox(
      Box2.around(center.x, center.y, radius, radius),
    );
    const results: TId[] = [];
    for (let i = 0; i < candidates.length; i++) {
      const id = candidates[i]!;
      const stored = this.boundsById.get(id);
      if (stored !== undefined && Box2.overlapsCircle(stored, center, radius)) {
        results.push(id);
      }
    }
    return results;
  }

  /**
   * Returns every entity ID whose bounds contain `point`, sorted in
   * deterministic ascending numeric order. Returns `[]` on non-finite coordinates.
   */
  queryPoint(point: Vec2Like): readonly TId[] {
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) {
      return [];
    }
    const c = Math.floor(point.x * this.invCellSize);
    const r = Math.floor(point.y * this.invCellSize);
    if (!Number.isFinite(c) || !Number.isFinite(r)) {
      return [];
    }
    const bucket = this.cells.get(`${c},${r}`);
    if (bucket === undefined) {
      return [];
    }
    const results: TId[] = [];
    for (const id of bucket) {
      const stored = this.boundsById.get(id);
      if (stored !== undefined && box2ContainsPoint(stored, point)) {
        results.push(id);
      }
    }
    results.sort(compareNumericAsc);
    return results;
  }

  /** Captures a deterministic plain-data snapshot sorted by ascending entity ID. */
  snapshot(): SpatialHash2DSnapshot<TId> {
    const ids = Array.from(this.boundsById.keys()).sort(compareNumericAsc);
    const entries: Array<readonly [TId, Box2.Box2]> = [];
    for (let i = 0; i < ids.length; i++) {
      const id = ids[i]!;
      const bounds = this.boundsById.get(id)!;
      entries.push([id, { ...bounds }]);
    }
    return {
      cellSize: this.cellSize,
      entries,
    };
  }

  /** Replaces grid contents from a previously captured {@link SpatialHash2DSnapshot}. */
  restore(snapshot: SpatialHash2DSnapshot<TId>): void {
    this.clear();
    for (let i = 0; i < snapshot.entries.length; i++) {
      const [id, bounds] = snapshot.entries[i]!;
      this.insert(id, bounds);
    }
  }
}

/** Factory creating a deterministic {@link SpatialHash2D}. */
export function createSpatialHash2D<TId extends number = number>(
  cellSize: number,
): SpatialHash2D<TId> {
  return new SpatialHash2D<TId>(cellSize);
}

/** Wraps a {@link SpatialHash2D} in Ritmo `Checkpoint.rewindable` for rollback netcode. */
export function createRewindableSpatialHash2D<TId extends number = number>(
  cellSize: number,
): Checkpoint.Rewindable<
  SpatialHash2D<TId>,
  SpatialHash2DSnapshot<TId>,
  never
> {
  const hash = new SpatialHash2D<TId>(cellSize);
  return Checkpoint.rewindable(hash, {
    save: (current) => current.snapshot(),
    restore: (saved) => {
      const next = new SpatialHash2D<TId>(saved.cellSize);
      next.restore(saved);
      return Result.success(next);
    },
  });
}

/** Serializable snapshot of a {@link SpatialHash3D} for rollback or inspection. */
export interface SpatialHash3DSnapshot<TId extends number = number> {
  readonly cellSize: number;
  readonly entries: readonly (readonly [TId, Box3])[];
}

/**
 * Deterministic, ephemeral / rollback-safe 3D spatial hash grid.
 *
 * Clear and repopulate per fixed tick (or wrap with
 * {@link createRewindableSpatialHash3D} if persisted across ticks under rollback
 * netcode). All query methods return deduplicated entity IDs sorted in strictly
 * ascending numeric order.
 */
export class SpatialHash3D<TId extends number = number> {
  readonly cellSize: number;
  private readonly invCellSize: number;
  private readonly cells = new Map<string, Set<TId>>();
  private readonly boundsById = new Map<TId, Box3>();
  private readonly cellsById = new Map<TId, string[]>();

  constructor(cellSize: number) {
    assertValidCellSize(cellSize, 'SpatialHash3D');
    this.cellSize = cellSize;
    this.invCellSize = 1 / cellSize;
  }

  /** Number of distinct entities currently stored in the grid. */
  get size(): number {
    return this.boundsById.size;
  }

  /** Removes all entries from the spatial hash. */
  clear(): void {
    this.cells.clear();
    this.boundsById.clear();
    this.cellsById.clear();
  }

  /** Inserts or replaces `id` with axis-aligned 3D `bounds`. Throws `RangeError` on non-finite coordinates. */
  insert(id: TId, bounds: Box3): void {
    assertFiniteBox3(bounds, 'SpatialHash3D.insert');
    const normalized: Box3 = {
      min: {
        x: Math.min(bounds.min.x, bounds.max.x),
        y: Math.min(bounds.min.y, bounds.max.y),
        z: Math.min(bounds.min.z, bounds.max.z),
      },
      max: {
        x: Math.max(bounds.min.x, bounds.max.x),
        y: Math.max(bounds.min.y, bounds.max.y),
        z: Math.max(bounds.min.z, bounds.max.z),
      },
    };

    const x0 = Math.floor(normalized.min.x * this.invCellSize);
    const x1 = Math.floor(normalized.max.x * this.invCellSize);
    const y0 = Math.floor(normalized.min.y * this.invCellSize);
    const y1 = Math.floor(normalized.max.y * this.invCellSize);
    const z0 = Math.floor(normalized.min.z * this.invCellSize);
    const z1 = Math.floor(normalized.max.z * this.invCellSize);
    if (
      !Number.isFinite(x0) ||
      !Number.isFinite(x1) ||
      !Number.isFinite(y0) ||
      !Number.isFinite(y1) ||
      !Number.isFinite(z0) ||
      !Number.isFinite(z1)
    ) {
      throw new RangeError(
        'SpatialHash3D.insert bounds overflowed cell index range.',
      );
    }

    if (this.boundsById.has(id)) {
      this.remove(id);
    }

    const occupied: string[] = [];
    for (let z = z0; z <= z1; z++) {
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const key = `${x},${y},${z}`;
          let bucket = this.cells.get(key);
          if (bucket === undefined) {
            bucket = new Set<TId>();
            this.cells.set(key, bucket);
          }
          bucket.add(id);
          occupied.push(key);
        }
      }
    }

    this.boundsById.set(id, normalized);
    this.cellsById.set(id, occupied);
  }

  /** Convenience helper inserting a point or sphere around `(x, y, z)` with `radius` (default `0`). Throws `RangeError` on non-finite coordinates or radius. */
  insertPoint(
    id: TId,
    x: number,
    y: number,
    z: number,
    radius: number = 0,
  ): void {
    if (
      !Number.isFinite(x) ||
      !Number.isFinite(y) ||
      !Number.isFinite(z) ||
      !Number.isFinite(radius)
    ) {
      throw new RangeError(
        `SpatialHash3D.insertPoint requires finite x, y, z, and radius, received (${String(x)}, ${String(y)}, ${String(z)}, ${String(radius)}).`,
      );
    }
    const r = Math.max(0, radius);
    this.insert(id, {
      min: { x: x - r, y: y - r, z: z - r },
      max: { x: x + r, y: y + r, z: z + r },
    });
  }

  /** Removes `id` from the grid. Returns `true` if present. */
  remove(id: TId): boolean {
    const occupied = this.cellsById.get(id);
    if (occupied === undefined) {
      return false;
    }
    for (let i = 0; i < occupied.length; i++) {
      const key = occupied[i]!;
      const bucket = this.cells.get(key);
      if (bucket !== undefined) {
        bucket.delete(id);
        if (bucket.size === 0) {
          this.cells.delete(key);
        }
      }
    }
    this.cellsById.delete(id);
    this.boundsById.delete(id);
    return true;
  }

  /** Returns the stored 3D bounds for `id`, or `undefined` if absent. */
  getBounds(id: TId): Box3 | undefined {
    return this.boundsById.get(id);
  }

  /**
   * Returns every entity ID whose 3D bounds overlap `bounds`, deduplicated and
   * sorted in deterministic ascending numeric order. Returns `[]` on non-finite coordinates.
   */
  queryBox(bounds: Box3): readonly TId[] {
    if (!isFiniteBox3(bounds)) {
      return [];
    }
    const query: Box3 = {
      min: {
        x: Math.min(bounds.min.x, bounds.max.x),
        y: Math.min(bounds.min.y, bounds.max.y),
        z: Math.min(bounds.min.z, bounds.max.z),
      },
      max: {
        x: Math.max(bounds.min.x, bounds.max.x),
        y: Math.max(bounds.min.y, bounds.max.y),
        z: Math.max(bounds.min.z, bounds.max.z),
      },
    };

    const x0 = Math.floor(query.min.x * this.invCellSize);
    const x1 = Math.floor(query.max.x * this.invCellSize);
    const y0 = Math.floor(query.min.y * this.invCellSize);
    const y1 = Math.floor(query.max.y * this.invCellSize);
    const z0 = Math.floor(query.min.z * this.invCellSize);
    const z1 = Math.floor(query.max.z * this.invCellSize);
    if (
      !Number.isFinite(x0) ||
      !Number.isFinite(x1) ||
      !Number.isFinite(y0) ||
      !Number.isFinite(y1) ||
      !Number.isFinite(z0) ||
      !Number.isFinite(z1)
    ) {
      return [];
    }

    const seen = new Set<TId>();
    const results: TId[] = [];
    for (let z = z0; z <= z1; z++) {
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const bucket = this.cells.get(`${x},${y},${z}`);
          if (bucket === undefined) {
            continue;
          }
          for (const id of bucket) {
            if (seen.has(id)) {
              continue;
            }
            seen.add(id);
            const stored = this.boundsById.get(id);
            if (stored !== undefined && box3Intersects(stored, query)) {
              results.push(id);
            }
          }
        }
      }
    }

    results.sort(compareNumericAsc);
    return results;
  }

  /**
   * Returns every entity ID whose bounds overlap the sphere `(center, radius)`,
   * deduplicated and sorted in deterministic ascending numeric order.
   */
  queryRadius(center: Vec3Like, radius: number): readonly TId[] {
    if (
      !Number.isFinite(center.x) ||
      !Number.isFinite(center.y) ||
      !Number.isFinite(center.z) ||
      radius < 0 ||
      !Number.isFinite(radius)
    ) {
      return [];
    }
    const candidates = this.queryBox({
      min: {
        x: center.x - radius,
        y: center.y - radius,
        z: center.z - radius,
      },
      max: {
        x: center.x + radius,
        y: center.y + radius,
        z: center.z + radius,
      },
    });
    const results: TId[] = [];
    for (let i = 0; i < candidates.length; i++) {
      const id = candidates[i]!;
      const stored = this.boundsById.get(id);
      if (
        stored !== undefined &&
        box3OverlapsSphere(stored, { center, radius })
      ) {
        results.push(id);
      }
    }
    return results;
  }

  /**
   * Returns every entity ID whose bounds contain `point`, sorted in
   * deterministic ascending numeric order. Returns `[]` on non-finite coordinates.
   */
  queryPoint(point: Vec3Like): readonly TId[] {
    if (
      !Number.isFinite(point.x) ||
      !Number.isFinite(point.y) ||
      !Number.isFinite(point.z)
    ) {
      return [];
    }
    const x = Math.floor(point.x * this.invCellSize);
    const y = Math.floor(point.y * this.invCellSize);
    const z = Math.floor(point.z * this.invCellSize);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      return [];
    }
    const bucket = this.cells.get(`${x},${y},${z}`);
    if (bucket === undefined) {
      return [];
    }
    const results: TId[] = [];
    for (const id of bucket) {
      const stored = this.boundsById.get(id);
      if (stored !== undefined && box3ContainsPoint(stored, point)) {
        results.push(id);
      }
    }
    results.sort(compareNumericAsc);
    return results;
  }

  /** Captures a deterministic plain-data snapshot sorted by ascending entity ID. */
  snapshot(): SpatialHash3DSnapshot<TId> {
    const ids = Array.from(this.boundsById.keys()).sort(compareNumericAsc);
    const entries: Array<readonly [TId, Box3]> = [];
    for (let i = 0; i < ids.length; i++) {
      const id = ids[i]!;
      const bounds = this.boundsById.get(id)!;
      entries.push([id, { min: { ...bounds.min }, max: { ...bounds.max } }]);
    }
    return {
      cellSize: this.cellSize,
      entries,
    };
  }

  /** Replaces grid contents from a previously captured {@link SpatialHash3DSnapshot}. */
  restore(snapshot: SpatialHash3DSnapshot<TId>): void {
    this.clear();
    for (let i = 0; i < snapshot.entries.length; i++) {
      const [id, bounds] = snapshot.entries[i]!;
      this.insert(id, bounds);
    }
  }
}

/** Factory creating a deterministic {@link SpatialHash3D}. */
export function createSpatialHash3D<TId extends number = number>(
  cellSize: number,
): SpatialHash3D<TId> {
  return new SpatialHash3D<TId>(cellSize);
}

/** Wraps a {@link SpatialHash3D} in Ritmo `Checkpoint.rewindable` for rollback netcode. */
export function createRewindableSpatialHash3D<TId extends number = number>(
  cellSize: number,
): Checkpoint.Rewindable<
  SpatialHash3D<TId>,
  SpatialHash3DSnapshot<TId>,
  never
> {
  const hash = new SpatialHash3D<TId>(cellSize);
  return Checkpoint.rewindable(hash, {
    save: (current) => current.snapshot(),
    restore: (saved) => {
      const next = new SpatialHash3D<TId>(saved.cellSize);
      next.restore(saved);
      return Result.success(next);
    },
  });
}
