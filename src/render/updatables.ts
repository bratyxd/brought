import { Ticker } from 'pixi.js';

/**
 * Structural contract for `@pixi/3d` and PixiJS actors configured with `autoUpdate: false`
 * (`Model3D.player` / `AnimationPlayer`, `ParticleSystem3D`, `OrbitCamera`, `FPSCamera`,
 * `AnimatedSprite`, or custom render-phase updatables).
 */
export interface Pixi3DUpdatable {
  update(ticker?: Ticker): unknown;
}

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

  const ticker = getStepTicker();
  const deltaMS = dtSeconds * 1000;
  ticker.deltaMS = deltaMS;
  ticker.elapsedMS = deltaMS;
  ticker.deltaTime = deltaMS * Ticker.targetFPMS;
  ticker.lastTime += deltaMS;

  for (const updatable of updatables) {
    if (updatable != null) {
      updatable.update(ticker);
    }
  }
}
