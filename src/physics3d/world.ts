/**
 * Idempotent Rapier 3D initialization and deterministic `World` construction.
 *
 * @remarks
 * **Determinism & Cross-Architecture Caveat**:
 * Standard npm `@dimforge/rapier3d-compat` is compiled without Rust's
 * `enhanced-determinism` Cargo feature. Within the same browser/CPU
 * architecture and WASM runtime, stepping with identical inputs, entity
 * insertion order, and fixed `timestep` produces bit-identical results.
 * However, strict cross-architecture (e.g. x86 vs ARM) rollback determinism
 * is NOT guaranteed by stock npm Rapier builds — verify cross-engine runs
 * with `@typeonce/ritmo-devtools` (`Verify.acrossEngines`) or use a custom
 * `enhanced-determinism` WASM build if cross-platform rollback is required.
 */
import RAPIER from '@dimforge/rapier3d-compat';
import type * as Clock from '@typeonce/ritmo/Clock';

import type { Vec3Like } from '../shared/types';

/** Type alias for the `@dimforge/rapier3d-compat` module namespace. */
export type Rapier3DModule = typeof RAPIER;

/** Default 3D gravity vector (`{ x: 0, y: -9.81, z: 0 }` m/s²). */
export const DEFAULT_GRAVITY_3D: Vec3Like = Object.freeze({
  x: 0,
  y: -9.81,
  z: 0,
});

/**
 * Configuration options for {@link createWorld3D}.
 */
export interface CreateWorld3DOptions {
  /** Gravity vector in world units / s². Defaults to {@link DEFAULT_GRAVITY_3D}. */
  readonly gravity?: Vec3Like;
  /**
   * Fixed simulation timestep in seconds (positive finite number) or a Ritmo
   * `Clock.Step` (uses `step.dt`). Sets `world.timestep`.
   */
  readonly timestep?: number | Clock.Step;
  /**
   * Approximate world units per meter (defaults to Rapier's `1.0`).
   * Sets `world.lengthUnit`.
   */
  readonly lengthUnit?: number;
  /** Optional Rapier constraint solver iteration count (`world.numSolverIterations`). */
  readonly numSolverIterations?: number;
  /** Optional Rapier internal PGS iteration count (`world.numInternalPgsIterations`). */
  readonly numInternalPgsIterations?: number;
  /** Optional maximum CCD substeps (`world.maxCcdSubsteps`). */
  readonly maxCcdSubsteps?: number;
}

let initPromise: Promise<Rapier3DModule> | null = null;
let initialized = false;

/**
 * Returns `true` once {@link initPhysics3D} has finished initializing the
 * inlined Rapier 3D WASM module.
 */
export function isPhysics3DInitialized(): boolean {
  return initialized;
}

/**
 * Initializes `@dimforge/rapier3d-compat` once and returns the `RAPIER` module.
 *
 * Safe to call multiple times or concurrently — subsequent calls share the
 * same initialization promise and resolve immediately once ready.
 */
export async function initPhysics3D(): Promise<Rapier3DModule> {
  if (initialized) {
    return RAPIER;
  }
  if (initPromise === null) {
    initPromise = RAPIER.init()
      .then(() => {
        initialized = true;
        return RAPIER;
      })
      .catch((error: unknown) => {
        initPromise = null;
        throw error;
      });
  }
  return initPromise;
}

/**
 * Resolves a numeric timestep or Ritmo `Clock.Step` into a validated positive
 * finite delta-time in seconds.
 */
export function resolveTimestepSeconds3D(timestep: number | Clock.Step): number {
  const dt = typeof timestep === 'number' ? timestep : timestep.dt;
  if (!Number.isFinite(dt) || dt <= 0) {
    throw new RangeError(
      `Physics timestep must be a positive finite number of seconds, received ${String(dt)}.`,
    );
  }
  return dt;
}

function isVec3Like(value: unknown): value is Vec3Like {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.x === 'number' &&
    typeof candidate.y === 'number' &&
    typeof candidate.z === 'number'
  );
}

function assertPositiveFinite(name: string, value: number): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(
      `${name} must be a positive finite number, received ${String(value)}.`,
    );
  }
}

function assertNonNegativeSafeInt(name: string, value: number): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(
      `${name} must be a non-negative integer, received ${String(value)}.`,
    );
  }
}

/**
 * Normalizes the overloaded arguments of {@link createWorld3D} into a plain
 * options object.
 */
export function normalizeCreateWorld3DOptions(
  gravityOrOptions?: Vec3Like | CreateWorld3DOptions,
  extraOptions?: Omit<CreateWorld3DOptions, 'gravity'>,
): CreateWorld3DOptions {
  if (gravityOrOptions === undefined) {
    return extraOptions ? { ...extraOptions } : {};
  }
  if (isVec3Like(gravityOrOptions)) {
    return {
      ...extraOptions,
      gravity: {
        x: gravityOrOptions.x,
        y: gravityOrOptions.y,
        z: gravityOrOptions.z,
      },
    };
  }
  return { ...gravityOrOptions };
}

/**
 * Creates a new Rapier 3D `World` configured with optional gravity, fixed
 * `timestep` (`number | Clock.Step`), `lengthUnit`, and solver parameters.
 *
 * Preserves full backward compatibility with `createWorld3D()`,
 * `createWorld3D({ x, y, z })`, `createWorld3D({ x, y, z }, options)`, and
 * `createWorld3D({ gravity, timestep, lengthUnit })`.
 *
 * Throws a clear error if {@link initPhysics3D} has not been awaited yet.
 *
 * @remarks
 * Standard npm `@dimforge/rapier3d-compat` is NOT built with Rust's
 * `enhanced-determinism` feature. Same-architecture runs are bit-identical
 * when driven with fixed ticks and deterministic entity ordering, while
 * cross-architecture rollback requires a custom `enhanced-determinism` WASM
 * build verified with `@typeonce/ritmo-devtools` (`Verify.acrossEngines`).
 */
export function createWorld3D(): RAPIER.World;
export function createWorld3D(
  gravity: Vec3Like,
  options?: Omit<CreateWorld3DOptions, 'gravity'>,
): RAPIER.World;
export function createWorld3D(options: CreateWorld3DOptions): RAPIER.World;
export function createWorld3D(
  gravityOrOptions?: Vec3Like | CreateWorld3DOptions,
  extraOptions?: Omit<CreateWorld3DOptions, 'gravity'>,
): RAPIER.World {
  if (!initialized) {
    throw new Error(
      'Brought physics3d is not initialized. Call and await initPhysics3D() before createWorld3D().',
    );
  }

  const options = normalizeCreateWorld3DOptions(gravityOrOptions, extraOptions);
  const gravity = options.gravity ?? DEFAULT_GRAVITY_3D;
  if (
    !Number.isFinite(gravity.x) ||
    !Number.isFinite(gravity.y) ||
    !Number.isFinite(gravity.z)
  ) {
    throw new RangeError(
      `createWorld3D gravity components must be finite numbers, received (${String(gravity.x)}, ${String(gravity.y)}, ${String(gravity.z)}).`,
    );
  }

  const world = new RAPIER.World({
    x: gravity.x,
    y: gravity.y,
    z: gravity.z,
  });

  try {
    if (options.timestep !== undefined) {
      world.timestep = resolveTimestepSeconds3D(options.timestep);
    }
    if (options.lengthUnit !== undefined) {
      assertPositiveFinite('lengthUnit', options.lengthUnit);
      world.lengthUnit = options.lengthUnit;
    }
    if (options.numSolverIterations !== undefined) {
      assertNonNegativeSafeInt(
        'numSolverIterations',
        options.numSolverIterations,
      );
      world.numSolverIterations = options.numSolverIterations;
    }
    if (options.numInternalPgsIterations !== undefined) {
      assertNonNegativeSafeInt(
        'numInternalPgsIterations',
        options.numInternalPgsIterations,
      );
      world.numInternalPgsIterations = options.numInternalPgsIterations;
    }
    if (options.maxCcdSubsteps !== undefined) {
      assertNonNegativeSafeInt('maxCcdSubsteps', options.maxCcdSubsteps);
      world.maxCcdSubsteps = options.maxCcdSubsteps;
    }
  } catch (error) {
    world.free();
    throw error;
  }

  return world;
}
