import * as Ops from '@typeonce/ritmo/Ops';
import * as Angle from '@typeonce/ritmo-math/Angle';

import type {
  QuatLike,
  Transform2DData,
  Transform3DData,
  Vec3Like,
} from '../shared/types';

/** Frozen zero 3D vector `{ x: 0, y: 0, z: 0 }`. */
export const VEC3_ZERO: Vec3Like = Object.freeze({ x: 0, y: 0, z: 0 });

/** Frozen unit scale 3D vector `{ x: 1, y: 1, z: 1 }`. */
export const VEC3_ONE: Vec3Like = Object.freeze({ x: 1, y: 1, z: 1 });

/** Frozen identity unit quaternion `{ x: 0, y: 0, z: 0, w: 1 }`. */
export const QUAT_IDENTITY: QuatLike = Object.freeze({
  x: 0,
  y: 0,
  z: 0,
  w: 1,
});

/** Frozen identity 2D transform at origin with zero rotation and unit scale. */
export const TRANSFORM_2D_IDENTITY: Transform2DData = Object.freeze({
  x: 0,
  y: 0,
  rotation: 0,
  scaleX: 1,
  scaleY: 1,
});

/** Frozen identity 3D transform at origin with identity quaternion and unit scale. */
export const TRANSFORM_3D_IDENTITY: Transform3DData = Object.freeze({
  position: VEC3_ZERO,
  rotation: QUAT_IDENTITY,
  scale: VEC3_ONE,
});

const SLERP_DOT_THRESHOLD = 0.999995;

/**
 * Normalizes a quaternion to unit length.
 *
 * Returns `QUAT_IDENTITY` for zero-length or non-finite inputs. Uses IEEE 754
 * exact `Math.sqrt` and arithmetic so results replay identically across JS engines.
 */
export function quatNormalize(q: QuatLike): QuatLike {
  const lenSq = q.x * q.x + q.y * q.y + q.z * q.z + q.w * q.w;
  if (!(lenSq > 0) || !Number.isFinite(lenSq)) {
    return QUAT_IDENTITY;
  }
  const invLen = 1 / Math.sqrt(lenSq);
  return {
    x: q.x * invLen,
    y: q.y * invLen,
    z: q.z * invLen,
    w: q.w * invLen,
  };
}

/**
 * Constructs a deterministic unit quaternion representing a rotation of
 * `radians` around `axis` using Ritmo's bit-identical `Ops.sin` and `Ops.cos`.
 *
 * Returns `QUAT_IDENTITY` if `axis` has zero length.
 */
export function quatFromAxisAngle(axis: Vec3Like, radians: number): QuatLike {
  const axisLenSq = axis.x * axis.x + axis.y * axis.y + axis.z * axis.z;
  if (!(axisLenSq > 0) || !Number.isFinite(axisLenSq)) {
    return QUAT_IDENTITY;
  }
  const invLen = 1 / Math.sqrt(axisLenSq);
  const half = radians * 0.5;
  const s = Ops.sin(half) * invLen;
  const c = Ops.cos(half);
  return quatNormalize({
    x: axis.x * s,
    y: axis.y * s,
    z: axis.z * s,
    w: c,
  });
}

/**
 * Constructs a deterministic unit quaternion for a yaw rotation of `radians`
 * around the Y axis (`{ x: 0, y: 1, z: 0 }`) using Ritmo `Ops.sin`/`Ops.cos`.
 */
export function quatFromEulerY(radians: number): QuatLike {
  const half = radians * 0.5;
  return {
    x: 0,
    y: Ops.sin(half),
    z: 0,
    w: Ops.cos(half),
  };
}

/**
 * Deterministic shortest-path spherical linear interpolation (SLERP) between
 * two quaternions at factor `t`, built strictly on Ritmo `Ops.acos` and `Ops.sin`.
 *
 * Automatically flips the target hemisphere when `dot(from, to) < 0` to prevent
 * long-way spins, and smoothly falls back to normalized linear interpolation
 * when the angle is near zero.
 */
export function quatSlerp(from: QuatLike, to: QuatLike, t: number): QuatLike {
  const a = quatNormalize(from);
  const b = quatNormalize(to);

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

  if (dot > SLERP_DOT_THRESHOLD) {
    return quatNormalize({
      x: a.x + (bx - a.x) * t,
      y: a.y + (by - a.y) * t,
      z: a.z + (bz - a.z) * t,
      w: a.w + (bw - a.w) * t,
    });
  }

  const clampedDot = dot > 1 ? 1 : dot;
  const theta = Ops.acos(clampedDot);
  const sinTheta = Ops.sin(theta);
  const s0 = Ops.sin((1 - t) * theta) / sinTheta;
  const s1 = Ops.sin(t * theta) / sinTheta;

  return {
    x: a.x * s0 + bx * s1,
    y: a.y * s0 + by * s1,
    z: a.z * s0 + bz * s1,
    w: a.w * s0 + bw * s1,
  };
}

/**
 * Component-wise linear interpolation between two 3D vectors at factor `t`.
 */
export function vec3Lerp(from: Vec3Like, to: Vec3Like, t: number): Vec3Like {
  return {
    x: from.x + (to.x - from.x) * t,
    y: from.y + (to.y - from.y) * t,
    z: from.z + (to.z - from.z) * t,
  };
}

/**
 * Deterministic interpolation between two 2D transforms at factor `alpha`,
 * interpolating rotation along the shortest angular arc.
 */
export function transform2DLerp(
  from: Transform2DData,
  to: Transform2DData,
  alpha: number,
): Transform2DData {
  const deltaRotation = Angle.wrap(to.rotation - from.rotation);
  return {
    x: from.x + (to.x - from.x) * alpha,
    y: from.y + (to.y - from.y) * alpha,
    rotation: Angle.wrap(from.rotation + deltaRotation * alpha),
    scaleX: from.scaleX + (to.scaleX - from.scaleX) * alpha,
    scaleY: from.scaleY + (to.scaleY - from.scaleY) * alpha,
  };
}

/**
 * Deterministic interpolation between two 3D transforms at factor `alpha`:
 * linear interpolation for `position` and `scale`, and shortest-path
 * deterministic `quatSlerp` for `rotation`.
 */
export function transform3DLerp(
  from: Transform3DData,
  to: Transform3DData,
  alpha: number,
): Transform3DData {
  return {
    position: vec3Lerp(from.position, to.position, alpha),
    rotation: quatSlerp(from.rotation, to.rotation, alpha),
    scale: vec3Lerp(from.scale, to.scale, alpha),
  };
}
