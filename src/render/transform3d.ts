import { Container3D } from '@pixi/3d';
import type { QuatLike, Transform3DData } from '../shared/types';

const QUAT_EPSILON = 1e-12;
const SLERP_LINEAR_THRESHOLD = 0.999995;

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

function normalizeQuat(q: QuatLike): QuatLike {
  const lenSq = q.x * q.x + q.y * q.y + q.z * q.z + q.w * q.w;
  if (lenSq <= QUAT_EPSILON) {
    return { x: 0, y: 0, z: 0, w: 1 };
  }
  if (Math.abs(lenSq - 1) <= QUAT_EPSILON) {
    return {
      x: normalizeZero(q.x),
      y: normalizeZero(q.y),
      z: normalizeZero(q.z),
      w: normalizeZero(q.w),
    };
  }
  const invLen = 1 / Math.sqrt(lenSq);
  return {
    x: normalizeZero(q.x * invLen),
    y: normalizeZero(q.y * invLen),
    z: normalizeZero(q.z * invLen),
    w: normalizeZero(q.w * invLen),
  };
}

function slerpShortestPath(from: QuatLike, to: QuatLike, t: number): QuatLike {
  const a = normalizeQuat(from);
  const b = normalizeQuat(to);

  if (t <= 0) {
    return a;
  }
  if (t >= 1) {
    return b;
  }

  let bx = b.x;
  let by = b.y;
  let bz = b.z;
  let bw = b.w;

  let dot = a.x * bx + a.y * by + a.z * bz + a.w * bw;
  if (dot < 0) {
    dot = -dot;
    bx = -bx;
    by = -by;
    bz = -bz;
    bw = -bw;
  }

  if (dot > SLERP_LINEAR_THRESHOLD) {
    return normalizeQuat({
      x: a.x + (bx - a.x) * t,
      y: a.y + (by - a.y) * t,
      z: a.z + (bz - a.z) * t,
      w: a.w + (bw - a.w) * t,
    });
  }

  const clampedDot = dot > 1 ? 1 : dot;
  const theta = Math.acos(clampedDot);
  const sinTheta = Math.sin(theta);
  const w0 = Math.sin((1 - t) * theta) / sinTheta;
  const w1 = Math.sin(t * theta) / sinTheta;

  return normalizeQuat({
    x: a.x * w0 + bx * w1,
    y: a.y * w0 + by * w1,
    z: a.z * w0 + bz * w1,
    w: a.w * w0 + bw * w1,
  });
}

/**
 * Interpolate two 3D transforms for smooth fixed-step rendering (`RenderSync.interpolate`).
 *
 * - Linearly interpolates `position` and `scale`.
 * - Performs shortest-path unit-quaternion SLERP for `rotation`.
 */
export function blendTransform3D(
  from: Transform3DData,
  to: Transform3DData,
  alpha: number,
): Transform3DData {
  const t = clampUnit(alpha);

  return {
    position: {
      x: normalizeZero(from.position.x + (to.position.x - from.position.x) * t),
      y: normalizeZero(from.position.y + (to.position.y - from.position.y) * t),
      z: normalizeZero(from.position.z + (to.position.z - from.position.z) * t),
    },
    rotation: slerpShortestPath(from.rotation, to.rotation, t),
    scale: {
      x: normalizeZero(from.scale.x + (to.scale.x - from.scale.x) * t),
      y: normalizeZero(from.scale.y + (to.scale.y - from.scale.y) * t),
      z: normalizeZero(from.scale.z + (to.scale.z - from.scale.z) * t),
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
