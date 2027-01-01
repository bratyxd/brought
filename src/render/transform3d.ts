import { Container3D } from '@pixi/3d';
import {
  quatSlerp,
  transform2DLerp,
  transform3DLerp,
} from '../core/math3d';
import type {
  QuatLike,
  Transform2DData,
  Transform3DData,
} from '../shared/types';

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

function normalizeQuatZero(q: QuatLike): QuatLike {
  return {
    x: normalizeZero(q.x),
    y: normalizeZero(q.y),
    z: normalizeZero(q.z),
    w: normalizeZero(q.w),
  };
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

/**
 * Interpolate two 3D transforms for smooth fixed-step rendering (`RenderSync.interpolate`).
 *
 * - Clamps `alpha` to `[0, 1]`.
 * - Delegates linearly interpolated `position` / `scale` and shortest-path unit-quaternion
 *   SLERP to `brought/core`'s `transform3DLerp` / `quatSlerp`.
 */
export function blendTransform3D(
  from: Transform3DData,
  to: Transform3DData,
  alpha: number,
): Transform3DData {
  const t = clampUnit(alpha);
  const blended = transform3DLerp(from, to, t);
  // Explicitly ensure endpoints use canonical unit-normalized quaternion slerp.
  const rotation =
    t <= 0
      ? quatSlerp(from.rotation, from.rotation, 0)
      : t >= 1
        ? quatSlerp(to.rotation, to.rotation, 1)
        : blended.rotation;

  return {
    position: {
      x: normalizeZero(blended.position.x),
      y: normalizeZero(blended.position.y),
      z: normalizeZero(blended.position.z),
    },
    rotation: normalizeQuatZero(rotation),
    scale: {
      x: normalizeZero(blended.scale.x),
      y: normalizeZero(blended.scale.y),
      z: normalizeZero(blended.scale.z),
    },
  };
}

/**
 * Structural target accepted by {@link applyTransform3D}.
 *
 * Every `@pixi/3d` `Container3D` (including `Mesh3D`, `Model3D`, `Sprite3D`,
 * `Camera3D`, and lights) satisfies this interface.
 */
export interface Transform3DTarget {
  readonly position: { set(x: number, y: number, z: number): unknown };
  quaternion: {
    x: number;
    y: number;
    z: number;
    w: number;
    set?(x: number, y: number, z: number, w: number): unknown;
  };
  readonly scale: { set(x: number, y: number, z: number): unknown };
}

/**
 * Apply a {@link Transform3DData} snapshot to a `@pixi/3d` node using
 * `position`, `quaternion`, and `scale` consistently.
 *
 * Never writes Euler `rotation`, avoiding `@pixi/3d`'s unsynced Euler/quaternion
 * last-write-wins conflict. On real `Container3D` instances, assigns `node.quaternion`
 * via its setter so `quaternion` becomes the active rotation even when the components
 * equal the previously cached quaternion after a prior Euler write.
 */
export function applyTransform3D(
  node: Transform3DTarget,
  transform: Transform3DData,
): void {
  const { position, rotation, scale } = transform;
  node.position.set(position.x, position.y, position.z);

  if (node instanceof Container3D) {
    node.quaternion = rotation;
  } else if (typeof node.quaternion.set === 'function') {
    node.quaternion.set(rotation.x, rotation.y, rotation.z, rotation.w);
  } else {
    node.quaternion = {
      x: rotation.x,
      y: rotation.y,
      z: rotation.z,
      w: rotation.w,
    };
  }

  node.scale.set(scale.x, scale.y, scale.z);
}
