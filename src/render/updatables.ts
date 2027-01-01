import { Ticker } from 'pixi.js';

/**
 * Structural contract for `@pixi/3d` and PixiJS actors configured with `autoUpdate: false`
 * (`Model3D.player` / `AnimationPlayer`, `ParticleSystem3D`, `OrbitCamera`, `FPSCamera`,
 * `AnimatedSprite`, or custom render-phase updatables).
 */
export interface Pixi3DUpdatable {
  update(ticker?: Ticker): unknown;
}

/**
 * Any actor supported by {@link createUpdatableScheduler}:
 * - Standard Pixi/Pixi3D updatables (`AnimationPlayer`, `OrbitCamera`, `FPSCamera`,
 *   `ParticleSystem3D`, `AnimatedSprite`, etc. with `update(ticker?)` and optional `autoUpdate`)
 * - `Model3D` instances with `.player`
 * - `GrassPipe`-like objects exposing a mutable `time: number` property
 * - Custom `dtSeconds`-based objects (`{ updateDt(dtSeconds: number): void }`)
 * - Plain `(dtSeconds: number) => void` callback functions
 */
export type ManagedUpdatable =
  | (Pixi3DUpdatable & { autoUpdate?: boolean })
  | { readonly player?: (Pixi3DUpdatable & { autoUpdate?: boolean }) | undefined }
  | { time: number }
  | { updateDt(dtSeconds: number): unknown }
  | ((dtSeconds: number) => unknown);

let sharedStepTicker: Ticker | null = null;

function getStepTicker(): Ticker {
  if (sharedStepTicker === null) {
    sharedStepTicker = new Ticker();
    sharedStepTicker.autoStart = false;
    sharedStepTicker.stop();
    sharedStepTicker.lastTime = 0;
  }
  return sharedStepTicker;
}

/**
 * Populate and return Brought's shared non-running step `Ticker` for `dtSeconds`.
 * @internal
 */
export function prepareStepTicker(dtSeconds: number): Ticker {
  const ticker = getStepTicker();
  const deltaMS = dtSeconds * 1000;
  ticker.deltaMS = deltaMS;
  ticker.elapsedMS = deltaMS;
  ticker.deltaTime = deltaMS * Ticker.targetFPMS;
  ticker.lastTime += deltaMS;
  return ticker;
}

/**
 * Step a collection of `autoUpdate: false` `@pixi/3d` actors synchronously with
 * Ritmo's render phase using a reusable, non-running Pixi `Ticker`.
 *
 * Safely ignores `null` / `undefined` entries (such as `model.player` on an
 * unanimated glTF) and non-positive or non-finite `dtSeconds`.
 */
export function stepPixi3DUpdatables(
  updatables: Iterable<Pixi3DUpdatable | null | undefined>,
  dtSeconds: number,
): void {
  if (!Number.isFinite(dtSeconds) || dtSeconds <= 0) {
    return;
  }

  const ticker = prepareStepTicker(dtSeconds);

  for (const updatable of updatables) {
    if (updatable != null) {
      updatable.update(ticker);
    }
  }
}

/**
 * Options for {@link createUpdatableScheduler}.
 */
export interface UpdatableSchedulerOptions {
  /** Initial pause state. Defaults to `false`. */
  readonly paused?: boolean;
  /** Initial time scale multiplier (`>= 0`). Defaults to `1`. */
  readonly timeScale?: number;
}

/**
 * Centralized render-phase scheduler managing `autoUpdate: false` PixiJS and `@pixi/3d`
 * actors so nothing ever races on `Ticker.shared`.
 */
export interface UpdatableScheduler {
  /**
   * Register an updatable actor, `Model3D`, `GrassPipe`, or callback.
   * Automatically forces `autoUpdate = false` on registration.
   * Returns an idempotent `unregister` function.
   */
  register(target: ManagedUpdatable | null | undefined): () => void;
  /** Unregister a previously registered target. Returns `true` if removed. */
  unregister(target: ManagedUpdatable | null | undefined): boolean;
  /** Check whether `target` is currently registered. */
  has(target: ManagedUpdatable | null | undefined): boolean;
  /** Advance all registered targets by `dtSeconds * timeScale` (no-op when paused). */
  update(dtSeconds: number): void;
  /** Pause stepping (`update()` becomes a no-op). */
  pause(): void;
  /** Resume stepping. */
  resume(): void;
  /** Current paused flag. */
  paused: boolean;
  /** Current time-scale multiplier (clamped to `>= 0`). */
  timeScale: number;
  /** Number of currently registered targets. */
  readonly size: number;
  /** Remove all registered targets. */
  clear(): void;
}

type SchedulerEntry =
  | { readonly kind: 'ticker'; readonly key: ManagedUpdatable; readonly target: Pixi3DUpdatable }
  | { readonly kind: 'grass'; readonly key: ManagedUpdatable; readonly target: { time: number } }
  | { readonly kind: 'dtObject'; readonly key: ManagedUpdatable; readonly target: { updateDt(dtSeconds: number): unknown } }
  | { readonly kind: 'fn'; readonly key: ManagedUpdatable; readonly fn: (dtSeconds: number) => unknown };

function disableAutoUpdate(obj: unknown): void {
  if (typeof obj !== 'object' || obj === null) {
    return;
  }
  const candidate = obj as { autoUpdate?: boolean };
  if ('autoUpdate' in candidate && candidate.autoUpdate !== false) {
    try {
      candidate.autoUpdate = false;
    } catch {
      // Ignore read-only autoUpdate getters.
    }
  }
}

function classifyUpdatable(target: ManagedUpdatable): SchedulerEntry | null {
  if (typeof target === 'function') {
    return { kind: 'fn', key: target, fn: target };
  }
  if (typeof target !== 'object' || target === null) {
    return null;
  }

  // Model3D or holder with `.player` (extract player and force autoUpdate = false).
  if ('player' in target) {
    const player = target.player;
    if (player != null && typeof player.update === 'function') {
      disableAutoUpdate(player);
      return { kind: 'ticker', key: target, target: player };
    }
    return null;
  }

  if (
    'updateDt' in target &&
    typeof target.updateDt === 'function'
  ) {
    disableAutoUpdate(target);
    return { kind: 'dtObject', key: target, target };
  }

  if ('update' in target && typeof target.update === 'function') {
    disableAutoUpdate(target);
    return { kind: 'ticker', key: target, target };
  }

  if ('time' in target && typeof target.time === 'number') {
    return { kind: 'grass', key: target, target };
  }

  return null;
}

/**
 * Create a managed `autoUpdate: false` scheduler for render-phase actors
 * (`Model3D`, `AnimationPlayer`, `OrbitCamera`, `FPSCamera`, `ParticleSystem3D`,
 * `AnimatedSprite`, `GrassPipe`, or custom view-side updatables).
 */
export function createUpdatableScheduler(
  options: UpdatableSchedulerOptions = {},
): UpdatableScheduler {
  const entries = new Map<ManagedUpdatable, SchedulerEntry>();
  let paused = options.paused ?? false;
  let timeScale = Math.max(0, options.timeScale ?? 1);

  const unregister = (target: ManagedUpdatable | null | undefined): boolean => {
    if (target == null) {
      return false;
    }
    return entries.delete(target);
  };

  return {
    register(target: ManagedUpdatable | null | undefined): () => void {
      if (target == null) {
        return () => {};
      }
      const entry = classifyUpdatable(target);
      if (entry === null) {
        return () => {};
      }
      entries.set(target, entry);
      return () => {
        entries.delete(target);
      };
    },
    unregister,
    has(target: ManagedUpdatable | null | undefined): boolean {
      if (target == null) {
        return false;
      }
      return entries.has(target);
    },
    update(dtSeconds: number): void {
      if (
        paused ||
        !Number.isFinite(dtSeconds) ||
        dtSeconds <= 0 ||
        timeScale <= 0 ||
        entries.size === 0
      ) {
        return;
      }

      const scaledDt = dtSeconds * timeScale;
      let ticker: Ticker | null = null;
      const snapshot = [...entries.values()];

      for (const entry of snapshot) {
        if (!entries.has(entry.key)) {
          continue;
        }
        switch (entry.kind) {
          case 'ticker': {
            if (ticker === null) {
              ticker = prepareStepTicker(scaledDt);
            }
            entry.target.update(ticker);
            break;
          }
          case 'grass': {
            entry.target.time += scaledDt;
            break;
          }
          case 'dtObject': {
            entry.target.updateDt(scaledDt);
            break;
          }
          case 'fn': {
            entry.fn(scaledDt);
            break;
          }
        }
      }
    },
    pause(): void {
      paused = true;
    },
    resume(): void {
      paused = false;
    },
    get paused(): boolean {
      return paused;
    },
    set paused(value: boolean) {
      paused = Boolean(value);
    },
    get timeScale(): number {
      return timeScale;
    },
    set timeScale(value: number) {
      if (Number.isFinite(value)) {
        timeScale = Math.max(0, value);
      }
    },
    get size(): number {
      return entries.size;
    },
    clear(): void {
      entries.clear();
    },
  };
}
