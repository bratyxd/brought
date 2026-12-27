/**
 * `brought/physics3d` — thin, typed, idempotent-init wrapper around
 * `@dimforge/rapier3d-compat` (base64-inlined WASM; zero bundler plugins,
 * works identically in Vite dev, Electron ASAR, and headless Node Vitest).
 */
import RAPIER from '@dimforge/rapier3d-compat';

import type { Vec3Like } from '../shared/types';

export * from '@dimforge/rapier3d-compat';
export { RAPIER };

/** Type alias for the `@dimforge/rapier3d-compat` module namespace. */
export type Rapier3DModule = typeof RAPIER;

/** Default 3D gravity vector (`{ x: 0, y: -9.81, z: 0 }` m/s²). */
export const DEFAULT_GRAVITY_3D: Vec3Like = Object.freeze({
  x: 0,
  y: -9.81,
  z: 0,
});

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
 * Creates a new Rapier 3D `World` with the supplied gravity (defaults to
 * `{ x: 0, y: -9.81, z: 0 }`).
 *
 * Throws a clear error if {@link initPhysics3D} has not been awaited yet.
 */
export function createWorld3D(
  gravity: Vec3Like = DEFAULT_GRAVITY_3D,
): RAPIER.World {
  if (!initialized) {
    throw new Error(
      'Brought physics3d is not initialized. Call and await initPhysics3D() before createWorld3D().',
    );
  }
  return new RAPIER.World({ x: gravity.x, y: gravity.y, z: gravity.z });
}
