/**
 * `brought/physics2d` — thin, typed, idempotent-init wrapper around
 * `@dimforge/rapier2d-compat` (base64-inlined WASM; zero bundler plugins,
 * works identically in Vite dev, Electron ASAR, and headless Node Vitest).
 */
import RAPIER from '@dimforge/rapier2d-compat';

import type { Vec2Like } from '../shared/types';

export * from '@dimforge/rapier2d-compat';
export { RAPIER };

/** Type alias for the `@dimforge/rapier2d-compat` module namespace. */
export type Rapier2DModule = typeof RAPIER;

/** Default 2D gravity vector (`{ x: 0, y: -9.81 }` m/s²). */
export const DEFAULT_GRAVITY_2D: Vec2Like = Object.freeze({ x: 0, y: -9.81 });

let initPromise: Promise<Rapier2DModule> | null = null;
let initialized = false;

/**
 * Returns `true` once {@link initPhysics2D} has finished initializing the
 * inlined Rapier 2D WASM module.
 */
export function isPhysics2DInitialized(): boolean {
  return initialized;
}

/**
 * Initializes `@dimforge/rapier2d-compat` once and returns the `RAPIER` module.
 *
 * Safe to call multiple times or concurrently — subsequent calls share the
 * same initialization promise and resolve immediately once ready.
 */
export async function initPhysics2D(): Promise<Rapier2DModule> {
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
 * Creates a new Rapier 2D `World` with the supplied gravity (defaults to
 * `{ x: 0, y: -9.81 }`).
 *
 * Throws a clear error if {@link initPhysics2D} has not been awaited yet.
 */
export function createWorld2D(
  gravity: Vec2Like = DEFAULT_GRAVITY_2D,
): RAPIER.World {
  if (!initialized) {
    throw new Error(
      'Brought physics2d is not initialized. Call and await initPhysics2D() before createWorld2D().',
    );
  }
  return new RAPIER.World({ x: gravity.x, y: gravity.y });
}
