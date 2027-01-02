import { transform2DLerp } from '../core/math3d';
import type { Transform2DData } from '../shared/types';

function clampUnit(value: number): number {
  if (value <= 0) {
    return 0;
  }
  if (value >= 1) {
    return 1;
  }
  return value;
}

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

/**
 * Interpolate two 2D transforms for smooth fixed-step rendering (`RenderSync.interpolate`).
 *
 * - Clamps `alpha` to `[0, 1]`.
 * - Linearly interpolates `x`, `y`, `scaleX`, `scaleY`.
 * - Interpolates `rotation` along the shortest angular arc via `transform2DLerp`.
 */
export function blendTransform2D(
  from: Transform2DData,
  to: Transform2DData,
  alpha: number,
): Transform2DData {
  const t = clampUnit(alpha);
  const blended = transform2DLerp(from, to, t);
  return {
    x: normalizeZero(blended.x),
    y: normalizeZero(blended.y),
    rotation: normalizeZero(blended.rotation),
    scaleX: normalizeZero(blended.scaleX),
    scaleY: normalizeZero(blended.scaleY),
  };
}

/**
 * Structural target accepted by {@link applyTransform2D}.
 *
 * Every PixiJS v8 `Container` (including `Sprite`, `Graphics`, `BitmapText`,
 * `AnimatedSprite`, and `NineSliceSprite`) satisfies this interface.
 */
export interface Transform2DTarget {
  readonly position: { set(x: number, y: number): unknown };
  rotation: number;
  readonly scale: { set(x: number, y: number): unknown };
}

/**
 * Apply a {@link Transform2DData} snapshot to a PixiJS 2D display object.
 */
export function applyTransform2D(
  node: Transform2DTarget,
  transform: Transform2DData,
): void {
  node.position.set(transform.x, transform.y);
  node.rotation = transform.rotation;
  node.scale.set(transform.scaleX, transform.scaleY);
}
