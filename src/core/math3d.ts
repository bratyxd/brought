import * as Ops from '@typeonce/ritmo/Ops';
import * as Angle from '@typeonce/ritmo-math/Angle';
import * as Scalar from '@typeonce/ritmo-math/Scalar';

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

/** Frozen world-up 3D unit vector `{ x: 0, y: 1, z: 0 }` (right-handed Y-up). */
export const VEC3_UP: Vec3Like = Object.freeze({ x: 0, y: 1, z: 0 });

/** Frozen world-right 3D unit vector `{ x: 1, y: 0, z: 0 }` (right-handed Y-up). */
export const VEC3_RIGHT: Vec3Like = Object.freeze({ x: 1, y: 0, z: 0 });

/** Frozen mesh-forward 3D unit vector `{ x: 0, y: 0, z: 1 }` (matches `@pixi/3d` mesh/glTF facing). */
export const VEC3_FORWARD: Vec3Like = Object.freeze({ x: 0, y: 0, z: 1 });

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

/** Intrinsic Euler rotation order matching `@pixi/3d` (`'XYZ'` default). */
export type EulerOrder = 'XYZ' | 'YXZ' | 'ZXY' | 'ZYX' | 'YZX' | 'XZY';

/** State carried by a deterministic 3D damped spring ({@link vec3Spring}). */
export interface Vec3Spring {
  readonly value: Vec3Like;
  readonly velocity: Vec3Like;
}

/** State carried by a deterministic orientation damped spring ({@link quatSpring}). */
export interface QuatSpring {
  readonly value: QuatLike;
  readonly angularVelocity: Vec3Like;
}

/** Axis-aligned 3D bounding box (`min <= max` per axis). */
export interface Box3 {
  readonly min: Vec3Like;
  readonly max: Vec3Like;
}

/** 3D bounding sphere (`radius >= 0`). */
export interface Sphere {
  readonly center: Vec3Like;
  readonly radius: number;
}

/** 3D ray `p(t) = origin + direction * t` for `t >= 0`. */
export interface Ray3 {
  readonly origin: Vec3Like;
  readonly direction: Vec3Like;
}

/** 3D plane satisfying `dot(normal, p) + constant = 0` (matching `@pixi/3d` `Plane`). */
export interface Plane {
  readonly normal: Vec3Like;
  readonly constant: number;
}

/** Result of a 3D ray intersection query. */
export interface Ray3Hit {
  /** Ray parameter `t >= 0` along `origin + direction * t`. */
  readonly t: number;
  /** World-space intersection point. */
  readonly point: Vec3Like;
  /** Unit surface normal at the hit point. */
  readonly normal: Vec3Like;
}

const SLERP_DOT_THRESHOLD = 0.999995;
const EPSILON = 1e-9;

function clampUnitSigned(value: number): number {
  if (value < -1) {
    return -1;
  }
  if (value > 1) {
    return 1;
  }
  return value;
}

function cleanZero(value: number): number {
  return value === 0 ? 0 : value;
}

// ── Deterministic 3D Vector Math ────────────────────────────────────────

/** Component-wise sum `a + b`. */
export function vec3Add(a: Vec3Like, b: Vec3Like): Vec3Like {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}

/** Component-wise difference `a - b`. */
export function vec3Sub(a: Vec3Like, b: Vec3Like): Vec3Like {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

/** Scales vector `v` by scalar `factor`. */
export function vec3Scale(v: Vec3Like, factor: number): Vec3Like {
  return { x: v.x * factor, y: v.y * factor, z: v.z * factor };
}

/** Dot product `a · b`. */
export function vec3Dot(a: Vec3Like, b: Vec3Like): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

/** Right-handed 3D cross product `a × b`. */
export function vec3Cross(a: Vec3Like, b: Vec3Like): Vec3Like {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

/** Squared Euclidean length of `v`. */
export function vec3LengthSq(v: Vec3Like): number {
  return v.x * v.x + v.y * v.y + v.z * v.z;
}

/** Deterministic Euclidean length of `v`. */
export function vec3Length(v: Vec3Like): number {
  const lenSq = v.x * v.x + v.y * v.y + v.z * v.z;
  if (Number.isFinite(lenSq)) {
    return Math.sqrt(lenSq);
  }
  return Ops.hypot(Ops.hypot(v.x, v.y), v.z);
}

/** Squared Euclidean distance between `a` and `b`. */
export function vec3DistanceSq(a: Vec3Like, b: Vec3Like): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = a.z - b.z;
  return dx * dx + dy * dy + dz * dz;
}

/** Deterministic Euclidean distance between `a` and `b`. */
export function vec3Distance(a: Vec3Like, b: Vec3Like): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = a.z - b.z;
  const distSq = dx * dx + dy * dy + dz * dz;
  if (Number.isFinite(distSq)) {
    return Math.sqrt(distSq);
  }
  return Ops.hypot(Ops.hypot(dx, dy), dz);
}

/** Component-wise linear interpolation between two 3D vectors at factor `t`. */
export function vec3Lerp(from: Vec3Like, to: Vec3Like, t: number): Vec3Like {
  return {
    x: from.x + (to.x - from.x) * t,
    y: from.y + (to.y - from.y) * t,
    z: from.z + (to.z - from.z) * t,
  };
}

/**
 * Returns the unit vector along `v`, or `fallback` when `v` is near-zero or non-finite.
 */
export function vec3NormalizeOr(v: Vec3Like, fallback: Vec3Like): Vec3Like {
  const len = vec3Length(v);
  if (!(len >= EPSILON) || !Number.isFinite(len)) {
    return fallback;
  }
  const inv = 1 / len;
  return { x: v.x * inv, y: v.y * inv, z: v.z * inv };
}

/**
 * Caps the length of `v` at `maxLength` while preserving direction.
 * Returns zero vector when `maxLength <= 0`.
 */
export function vec3ClampLength(v: Vec3Like, maxLength: number): Vec3Like {
  if (!(maxLength > 0)) {
    return {
      x: Number.isNaN(v.x) ? Number.NaN : 0,
      y: Number.isNaN(v.y) ? Number.NaN : 0,
      z: Number.isNaN(v.z) ? Number.NaN : 0,
    };
  }
  const lenSq = vec3LengthSq(v);
  if (lenSq <= maxLength * maxLength) {
    return v;
  }
  const len = vec3Length(v);
  if (!(len > 0) || !Number.isFinite(len)) {
    return VEC3_ZERO;
  }
  const scale = maxLength / len;
  return { x: v.x * scale, y: v.y * scale, z: v.z * scale };
}

/**
 * Moves `current` toward `target` by at most `maxDelta`, never overshooting.
 */
export function vec3MoveToward(
  current: Vec3Like,
  target: Vec3Like,
  maxDelta: number,
): Vec3Like {
  if (!(maxDelta > 0)) {
    return current;
  }
  const dx = target.x - current.x;
  const dy = target.y - current.y;
  const dz = target.z - current.z;
  const dist = vec3Length({ x: dx, y: dy, z: dz });
  if (dist <= maxDelta || dist < EPSILON) {
    return target;
  }
  const factor = maxDelta / dist;
  return {
    x: current.x + dx * factor,
    y: current.y + dy * factor,
    z: current.z + dz * factor,
  };
}

/**
 * Frame-rate-independent exponential decay of `current` toward `target` using `Ops.exp`.
 */
export function vec3DecayToward(
  current: Vec3Like,
  target: Vec3Like,
  rate: number,
  dt: number,
): Vec3Like {
  const k = rate * dt;
  if (!(k > 0)) {
    return current;
  }
  if (!Number.isFinite(k)) {
    return target;
  }
  const factor = Ops.exp(-k);
  return {
    x: target.x + (current.x - target.x) * factor,
    y: target.y + (current.y - target.y) * factor,
    z: target.z + (current.z - target.z) * factor,
  };
}

/**
 * Reflects incident vector `v` across a surface with `normal` (`v - 2 * dot(v, n) * n`).
 * Safely normalizes `normal` and returns `v` unchanged if `normal` is zero.
 */
export function vec3Reflect(v: Vec3Like, normal: Vec3Like): Vec3Like {
  const n = vec3NormalizeOr(normal, VEC3_ZERO);
  if (n === VEC3_ZERO) {
    return v;
  }
  const twoDot = 2 * vec3Dot(v, n);
  return {
    x: v.x - twoDot * n.x,
    y: v.y - twoDot * n.y,
    z: v.z - twoDot * n.z,
  };
}

/**
 * Projects `v` onto the plane perpendicular to `planeNormal`.
 * Safely normalizes `planeNormal` and returns `v` unchanged if `planeNormal` is zero.
 */
export function vec3ProjectOnPlane(v: Vec3Like, planeNormal: Vec3Like): Vec3Like {
  const n = vec3NormalizeOr(planeNormal, VEC3_ZERO);
  if (n === VEC3_ZERO) {
    return v;
  }
  const d = vec3Dot(v, n);
  return {
    x: v.x - d * n.x,
    y: v.y - d * n.y,
    z: v.z - d * n.z,
  };
}

/**
 * Rotates 3D vector `v` by quaternion `q` (normalized automatically).
 */
export function vec3RotateByQuat(v: Vec3Like, q: QuatLike): Vec3Like {
  const nq = quatNormalize(q);
  const tx = 2 * (nq.y * v.z - nq.z * v.y);
  const ty = 2 * (nq.z * v.x - nq.x * v.z);
  const tz = 2 * (nq.x * v.y - nq.y * v.x);
  return {
    x: cleanZero(v.x + nq.w * tx + (nq.y * tz - nq.z * ty)),
    y: cleanZero(v.y + nq.w * ty + (nq.z * tx - nq.x * tz)),
    z: cleanZero(v.z + nq.w * tz + (nq.x * ty - nq.y * tx)),
  };
}

/**
 * Exact analytical 3D damped spring advancing each axis via Ritmo `Scalar.spring`
 * (`Ops`-safe and step-rate independent).
 */
export function vec3Spring(
  current: Vec3Spring,
  target: Vec3Like,
  spec: Scalar.SpringSpec,
  dt: number,
): Vec3Spring {
  const sx = Scalar.spring(
    { value: current.value.x, velocity: current.velocity.x },
    target.x,
    spec,
    dt,
  );
  const sy = Scalar.spring(
    { value: current.value.y, velocity: current.velocity.y },
    target.y,
    spec,
    dt,
  );
  const sz = Scalar.spring(
    { value: current.value.z, velocity: current.velocity.z },
    target.z,
    spec,
    dt,
  );
  return {
    value: { x: sx.value, y: sy.value, z: sz.value },
    velocity: { x: sx.velocity, y: sy.velocity, z: sz.velocity },
  };
}

// ── Deterministic Quaternion Math ───────────────────────────────────────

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
    x: cleanZero(q.x * invLen),
    y: cleanZero(q.y * invLen),
    z: cleanZero(q.z * invLen),
    w: cleanZero(q.w * invLen),
  };
}

/**
 * Hamilton product `a * b` (applies rotation `b` first, then `a`, matching
 * parent * child transform composition and `@pixi/3d` `Quaternion.multiply`).
 */
export function quatMultiply(a: QuatLike, b: QuatLike): QuatLike {
  return {
    x: cleanZero(a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y),
    y: cleanZero(a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x),
    z: cleanZero(a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w),
    w: cleanZero(a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z),
  };
}

/** Quaternion conjugate `{ x: -q.x, y: -q.y, z: -q.z, w: q.w }`. */
export function quatConjugate(q: QuatLike): QuatLike {
  return {
    x: cleanZero(-q.x),
    y: cleanZero(-q.y),
    z: cleanZero(-q.z),
    w: cleanZero(q.w),
  };
}

/**
 * Quaternion multiplicative inverse `conjugate(q) / |q|²`.
 * Returns `QUAT_IDENTITY` for zero-length or non-finite inputs.
 */
export function quatInverse(q: QuatLike): QuatLike {
  const lenSq = q.x * q.x + q.y * q.y + q.z * q.z + q.w * q.w;
  if (!(lenSq > 0) || !Number.isFinite(lenSq)) {
    return QUAT_IDENTITY;
  }
  const invLenSq = 1 / lenSq;
  return {
    x: cleanZero(-q.x * invLenSq),
    y: cleanZero(-q.y * invLenSq),
    z: cleanZero(-q.z * invLenSq),
    w: cleanZero(q.w * invLenSq),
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
    y: cleanZero(Ops.sin(half)),
    z: 0,
    w: cleanZero(Ops.cos(half)),
  };
}

/**
 * Constructs a deterministic unit quaternion from Euler angles in radians
 * (defaults to intrinsic `'XYZ'` order matching `@pixi/3d`).
 */
export function quatFromEuler(euler: Vec3Like, order?: EulerOrder): QuatLike;
export function quatFromEuler(
  x: number,
  y: number,
  z: number,
  order?: EulerOrder,
): QuatLike;
export function quatFromEuler(
  xOrEuler: number | Vec3Like,
  yOrOrder?: number | EulerOrder,
  zArg?: number,
  orderArg?: EulerOrder,
): QuatLike {
  let x: number;
  let y: number;
  let z: number;
  let order: EulerOrder;
  if (typeof xOrEuler === 'object') {
    x = xOrEuler.x;
    y = xOrEuler.y;
    z = xOrEuler.z;
    order = (yOrOrder as EulerOrder | undefined) ?? 'XYZ';
  } else {
    x = xOrEuler;
    y = typeof yOrOrder === 'number' ? yOrOrder : 0;
    z = zArg ?? 0;
    order = orderArg ?? 'XYZ';
  }

  const c1 = Ops.cos(x * 0.5);
  const s1 = Ops.sin(x * 0.5);
  const c2 = Ops.cos(y * 0.5);
  const s2 = Ops.sin(y * 0.5);
  const c3 = Ops.cos(z * 0.5);
  const s3 = Ops.sin(z * 0.5);

  let qx: number;
  let qy: number;
  let qz: number;
  let qw: number;

  switch (order) {
    case 'XYZ':
      qx = s1 * c2 * c3 + c1 * s2 * s3;
      qy = c1 * s2 * c3 - s1 * c2 * s3;
      qz = c1 * c2 * s3 + s1 * s2 * c3;
      qw = c1 * c2 * c3 - s1 * s2 * s3;
      break;
    case 'YXZ':
      qx = s1 * c2 * c3 + c1 * s2 * s3;
      qy = c1 * s2 * c3 - s1 * c2 * s3;
      qz = c1 * c2 * s3 - s1 * s2 * c3;
      qw = c1 * c2 * c3 + s1 * s2 * s3;
      break;
    case 'ZXY':
      qx = s1 * c2 * c3 - c1 * s2 * s3;
      qy = c1 * s2 * c3 + s1 * c2 * s3;
      qz = c1 * c2 * s3 + s1 * s2 * c3;
      qw = c1 * c2 * c3 - s1 * s2 * s3;
      break;
    case 'ZYX':
      qx = s1 * c2 * c3 - c1 * s2 * s3;
      qy = c1 * s2 * c3 + s1 * c2 * s3;
      qz = c1 * c2 * s3 - s1 * s2 * c3;
      qw = c1 * c2 * c3 + s1 * s2 * s3;
      break;
    case 'YZX':
      qx = s1 * c2 * c3 + c1 * s2 * s3;
      qy = c1 * s2 * c3 + s1 * c2 * s3;
      qz = c1 * c2 * s3 - s1 * s2 * c3;
      qw = c1 * c2 * c3 - s1 * s2 * s3;
      break;
    case 'XZY':
      qx = s1 * c2 * c3 - c1 * s2 * s3;
      qy = c1 * s2 * c3 - s1 * c2 * s3;
      qz = c1 * c2 * s3 + s1 * s2 * c3;
      qw = c1 * c2 * c3 + s1 * s2 * s3;
      break;
  }

  return quatNormalize({ x: qx, y: qy, z: qz, w: qw });
}

/**
 * Extracts deterministic Euler angles `{ x, y, z }` in radians from quaternion `q`
 * (defaults to intrinsic `'XYZ'` order matching `@pixi/3d`), using `Ops.asin` and `Ops.atan2`.
 */
export function quatToEuler(q: QuatLike, order: EulerOrder = 'XYZ'): Vec3Like {
  const n = quatNormalize(q);
  const xx = n.x * n.x;
  const yy = n.y * n.y;
  const zz = n.z * n.z;
  const xy = n.x * n.y;
  const xz = n.x * n.z;
  const yz = n.y * n.z;
  const wx = n.w * n.x;
  const wy = n.w * n.y;
  const wz = n.w * n.z;

  const m11 = 1 - 2 * (yy + zz);
  const m12 = 2 * (xy - wz);
  const m13 = 2 * (xz + wy);
  const m21 = 2 * (xy + wz);
  const m22 = 1 - 2 * (xx + zz);
  const m23 = 2 * (yz - wx);
  const m31 = 2 * (xz - wy);
  const m32 = 2 * (yz + wx);
  const m33 = 1 - 2 * (xx + yy);

  const GIMBAL_LIMIT = 0.9999999;
  let x = 0;
  let y = 0;
  let z = 0;

  switch (order) {
    case 'XYZ':
      y = Ops.asin(clampUnitSigned(m13));
      if (Math.abs(m13) < GIMBAL_LIMIT) {
        x = Ops.atan2(-m23, m33);
        z = Ops.atan2(-m12, m11);
      } else {
        x = Ops.atan2(m32, m22);
        z = 0;
      }
      break;
    case 'YXZ':
      x = Ops.asin(-clampUnitSigned(m23));
      if (Math.abs(m23) < GIMBAL_LIMIT) {
        y = Ops.atan2(m13, m33);
        z = Ops.atan2(m21, m22);
      } else {
        y = Ops.atan2(-m31, m11);
        z = 0;
      }
      break;
    case 'ZXY':
      x = Ops.asin(clampUnitSigned(m32));
      if (Math.abs(m32) < GIMBAL_LIMIT) {
        y = Ops.atan2(-m31, m33);
        z = Ops.atan2(-m12, m22);
      } else {
        y = 0;
        z = Ops.atan2(m21, m11);
      }
      break;
    case 'ZYX':
      y = Ops.asin(-clampUnitSigned(m31));
      if (Math.abs(m31) < GIMBAL_LIMIT) {
        x = Ops.atan2(m32, m33);
        z = Ops.atan2(m21, m11);
      } else {
        x = 0;
        z = Ops.atan2(-m12, m22);
      }
      break;
    case 'YZX':
      z = Ops.asin(clampUnitSigned(m21));
      if (Math.abs(m21) < GIMBAL_LIMIT) {
        x = Ops.atan2(-m23, m22);
        y = Ops.atan2(-m31, m11);
      } else {
        x = 0;
        y = Ops.atan2(m13, m33);
      }
      break;
    case 'XZY':
      z = Ops.asin(-clampUnitSigned(m12));
      if (Math.abs(m12) < GIMBAL_LIMIT) {
        x = Ops.atan2(m32, m22);
        y = Ops.atan2(m13, m11);
      } else {
        x = Ops.atan2(-m23, m33);
        y = 0;
      }
      break;
  }

  return { x: cleanZero(x), y: cleanZero(y), z: cleanZero(z) };
}

/**
 * Builds a deterministic right-handed unit quaternion whose local `+Z`
 * (`quatForward`) aligns with `forward` and whose local `+Y` aligns as closely
 * as possible with `up` (defaults to `VEC3_UP`).
 *
 * Returns `QUAT_IDENTITY` when `forward` is zero. Handles `forward` parallel to
 * `up` cleanly via a deterministic orthogonal fallback axis.
 */
export function quatLookRotation(
  forward: Vec3Like,
  up: Vec3Like = VEC3_UP,
): QuatLike {
  const zAxis = vec3NormalizeOr(forward, VEC3_ZERO);
  if (zAxis === VEC3_ZERO) {
    return QUAT_IDENTITY;
  }

  let xAxis = vec3NormalizeOr(vec3Cross(up, zAxis), VEC3_ZERO);
  if (xAxis === VEC3_ZERO) {
    const fallbackUp = Math.abs(zAxis.y) < 0.99 ? VEC3_UP : VEC3_RIGHT;
    xAxis = vec3NormalizeOr(vec3Cross(fallbackUp, zAxis), VEC3_RIGHT);
  }
  const yAxis = vec3Cross(zAxis, xAxis);

  // Rotation matrix columns: [xAxis, yAxis, zAxis]
  const m00 = xAxis.x;
  const m01 = yAxis.x;
  const m02 = zAxis.x;
  const m10 = xAxis.y;
  const m11 = yAxis.y;
  const m12 = zAxis.y;
  const m20 = xAxis.z;
  const m21 = yAxis.z;
  const m22 = zAxis.z;

  const trace = m00 + m11 + m22;
  if (trace > 0) {
    const s = Math.sqrt(trace + 1) * 2;
    return quatNormalize({
      x: (m21 - m12) / s,
      y: (m02 - m20) / s,
      z: (m10 - m01) / s,
      w: 0.25 * s,
    });
  }
  if (m00 > m11 && m00 > m22) {
    const s = Math.sqrt(1 + m00 - m11 - m22) * 2;
    return quatNormalize({
      x: 0.25 * s,
      y: (m01 + m10) / s,
      z: (m02 + m20) / s,
      w: (m21 - m12) / s,
    });
  }
  if (m11 > m22) {
    const s = Math.sqrt(1 + m11 - m00 - m22) * 2;
    return quatNormalize({
      x: (m01 + m10) / s,
      y: 0.25 * s,
      z: (m12 + m21) / s,
      w: (m02 - m20) / s,
    });
  }
  const s = Math.sqrt(1 + m22 - m00 - m11) * 2;
  return quatNormalize({
    x: (m02 + m20) / s,
    y: (m12 + m21) / s,
    z: 0.25 * s,
    w: (m10 - m01) / s,
  });
}

/**
 * Constructs the shortest-arc unit quaternion rotating direction `from` onto `to`.
 * Returns `QUAT_IDENTITY` if either vector is zero.
 */
export function quatFromToRotation(from: Vec3Like, to: Vec3Like): QuatLike {
  const f = vec3NormalizeOr(from, VEC3_ZERO);
  const t = vec3NormalizeOr(to, VEC3_ZERO);
  if (f === VEC3_ZERO || t === VEC3_ZERO) {
    return QUAT_IDENTITY;
  }

  const dot = clampUnitSigned(vec3Dot(f, t));
  if (dot >= 1 - 1e-12) {
    return QUAT_IDENTITY;
  }
  if (dot <= -1 + 1e-12) {
    // 180-degree rotation around a deterministic orthogonal axis
    let ortho = vec3Cross(VEC3_RIGHT, f);
    if (vec3LengthSq(ortho) < 1e-12) {
      ortho = vec3Cross(VEC3_UP, f);
    }
    return quatFromAxisAngle(ortho, Math.PI);
  }

  const c = vec3Cross(f, t);
  return quatNormalize({
    x: c.x,
    y: c.y,
    z: c.z,
    w: 1 + dot,
  });
}

/**
 * Returns the shortest unsigned angle in radians (`[0, π]`) between two
 * orientations using Kahan's full-precision formula via `Ops.atan2`.
 */
export function quatAngleBetween(a: QuatLike, b: QuatLike): number {
  const na = quatNormalize(a);
  const nb = quatNormalize(b);
  const dot = na.x * nb.x + na.y * nb.y + na.z * nb.z + na.w * nb.w;
  const sign = dot < 0 ? -1 : 1;
  const bx = nb.x * sign;
  const by = nb.y * sign;
  const bz = nb.z * sign;
  const bw = nb.w * sign;
  const dx = na.x - bx;
  const dy = na.y - by;
  const dz = na.z - bz;
  const dw = na.w - bw;
  const sx = na.x + bx;
  const sy = na.y + by;
  const sz = na.z + bz;
  const sw = na.w + bw;
  const diffLen = Math.sqrt(dx * dx + dy * dy + dz * dz + dw * dw);
  const sumLen = Math.sqrt(sx * sx + sy * sy + sz * sz + sw * sw);
  return 4 * Ops.atan2(diffLen, sumLen);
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
    x: cleanZero(a.x * s0 + bx * s1),
    y: cleanZero(a.y * s0 + by * s1),
    z: cleanZero(a.z * s0 + bz * s1),
    w: cleanZero(a.w * s0 + bw * s1),
  };
}

/**
 * Rotates `from` toward `to` along the shortest arc by at most `maxRadians`.
 */
export function quatRotateToward(
  from: QuatLike,
  to: QuatLike,
  maxRadians: number,
): QuatLike {
  const na = quatNormalize(from);
  if (!(maxRadians > 0)) {
    return na;
  }
  const nb = quatNormalize(to);
  const angle = quatAngleBetween(na, nb);
  if (angle <= maxRadians || angle < EPSILON) {
    return nb;
  }
  return quatSlerp(na, nb, maxRadians / angle);
}

/** Local `+Z` forward direction rotated by `q` (matches `@pixi/3d` mesh facing). */
export function quatForward(q: QuatLike): Vec3Like {
  return vec3RotateByQuat(VEC3_FORWARD, q);
}

/** Local `+X` right direction rotated by `q`. */
export function quatRight(q: QuatLike): Vec3Like {
  return vec3RotateByQuat(VEC3_RIGHT, q);
}

/** Local `+Y` up direction rotated by `q`. */
export function quatUp(q: QuatLike): Vec3Like {
  return vec3RotateByQuat(VEC3_UP, q);
}

/**
 * Deterministic damped orientation spring advancing `current` toward `target`
 * via tangent-space SO(3) log/exp mapping and exact analytical `Scalar.spring`.
 */
export function quatSpring(
  current: QuatSpring,
  target: QuatLike,
  spec: Scalar.SpringSpec,
  dt: number,
): QuatSpring {
  if (!(dt > 0) || !(spec.frequencyHz > 0)) {
    return current;
  }
  const curNorm = quatNormalize(current.value);
  const tgtNorm = quatNormalize(target);

  // Relative rotation error: cur = err * tgt  =>  err = cur * inverse(tgt)
  let err = quatMultiply(curNorm, quatConjugate(tgtNorm));
  if (err.w < 0) {
    err = { x: -err.x, y: -err.y, z: -err.z, w: -err.w };
  }

  // Log map: err -> rotation vector (axis * angle)
  const sinHalf = Math.sqrt(err.x * err.x + err.y * err.y + err.z * err.z);
  let rx = 0;
  let ry = 0;
  let rz = 0;
  if (sinHalf > 1e-12) {
    const angle = 2 * Ops.atan2(sinHalf, err.w);
    const scale = angle / sinHalf;
    rx = err.x * scale;
    ry = err.y * scale;
    rz = err.z * scale;
  } else {
    rx = 2 * err.x;
    ry = 2 * err.y;
    rz = 2 * err.z;
  }

  const sx = Scalar.spring(
    { value: rx, velocity: current.angularVelocity.x },
    0,
    spec,
    dt,
  );
  const sy = Scalar.spring(
    { value: ry, velocity: current.angularVelocity.y },
    0,
    spec,
    dt,
  );
  const sz = Scalar.spring(
    { value: rz, velocity: current.angularVelocity.z },
    0,
    spec,
    dt,
  );

  // Exp map: next rotation vector -> unit quaternion
  const nextRot = { x: sx.value, y: sy.value, z: sz.value };
  const nextAngle = vec3Length(nextRot);
  const nextErr =
    nextAngle > 1e-12
      ? quatFromAxisAngle(nextRot, nextAngle)
      : QUAT_IDENTITY;

  return {
    value: quatNormalize(quatMultiply(nextErr, tgtNorm)),
    angularVelocity: {
      x: cleanZero(sx.velocity),
      y: cleanZero(sy.velocity),
      z: cleanZero(sz.velocity),
    },
  };
}

// ── Deterministic 3D Bounds & Intersections ─────────────────────────────

/** Returns `true` when axis-aligned 3D boxes `a` and `b` overlap (inclusive of faces). */
export function box3Intersects(a: Box3, b: Box3): boolean {
  return (
    a.min.x <= b.max.x &&
    a.max.x >= b.min.x &&
    a.min.y <= b.max.y &&
    a.max.y >= b.min.y &&
    a.min.z <= b.max.z &&
    a.max.z >= b.min.z
  );
}

/** Returns `true` when `point` lies inside or on the boundary of `box`. */
export function box3ContainsPoint(box: Box3, point: Vec3Like): boolean {
  return (
    point.x >= box.min.x &&
    point.x <= box.max.x &&
    point.y >= box.min.y &&
    point.y <= box.max.y &&
    point.z >= box.min.z &&
    point.z <= box.max.z
  );
}

/** Returns the point on or inside `box` closest to `point` (mirrors `Box2.closestPoint`). */
export function box3ClosestPoint(box: Box3, point: Vec3Like): Vec3Like {
  return {
    x: Math.max(box.min.x, Math.min(point.x, box.max.x)),
    y: Math.max(box.min.y, Math.min(point.y, box.max.y)),
    z: Math.max(box.min.z, Math.min(point.z, box.max.z)),
  };
}

/** Returns `true` when `box` overlaps or touches `sphere` (mirrors `Box2.overlapsCircle`). */
export function box3OverlapsSphere(box: Box3, sphere: Sphere): boolean {
  if (sphere.radius < 0 || !Number.isFinite(sphere.radius)) {
    return false;
  }
  const nearest = box3ClosestPoint(box, sphere.center);
  return vec3DistanceSq(nearest, sphere.center) <= sphere.radius * sphere.radius;
}

/** Returns `true` when spheres `a` and `b` overlap or touch. */
export function sphereIntersects(a: Sphere, b: Sphere): boolean {
  if (a.radius < 0 || b.radius < 0) {
    return false;
  }
  const sum = a.radius + b.radius;
  return vec3DistanceSq(a.center, b.center) <= sum * sum;
}

/** Returns `true` when `point` lies inside or on the boundary of `sphere`. */
export function sphereContainsPoint(sphere: Sphere, point: Vec3Like): boolean {
  if (sphere.radius < 0 || !Number.isFinite(sphere.radius)) {
    return false;
  }
  return vec3DistanceSq(sphere.center, point) <= sphere.radius * sphere.radius;
}

/**
 * Ray vs. axis-aligned {@link Box3} slab intersection (`t >= 0`).
 *
 * Returns the nearest entry hit when starting outside `box`, the exit hit when
 * starting inside `box`, or `null` on a miss.
 */
export function rayBox3(ray: Ray3, box: Box3): Ray3Hit | null {
  const ox = ray.origin.x;
  const oy = ray.origin.y;
  const oz = ray.origin.z;
  const dx = ray.direction.x;
  const dy = ray.direction.y;
  const dz = ray.direction.z;
  const minX = box.min.x;
  const minY = box.min.y;
  const minZ = box.min.z;
  const maxX = box.max.x;
  const maxY = box.max.y;
  const maxZ = box.max.z;

  if (
    !Number.isFinite(ox) ||
    !Number.isFinite(oy) ||
    !Number.isFinite(oz) ||
    !Number.isFinite(dx) ||
    !Number.isFinite(dy) ||
    !Number.isFinite(dz) ||
    !Number.isFinite(minX) ||
    !Number.isFinite(minY) ||
    !Number.isFinite(minZ) ||
    !Number.isFinite(maxX) ||
    !Number.isFinite(maxY) ||
    !Number.isFinite(maxZ)
  ) {
    return null;
  }

  if (minX > maxX || minY > maxY || minZ > maxZ) {
    return null;
  }

  if (dx === 0 && dy === 0 && dz === 0) {
    return null;
  }

  let hasBounds = false;
  let tMin = 0;
  let tMax = 0;
  let enterAxis: 0 | 1 | 2 = 0;
  let enterSign = -1;
  let exitAxis: 0 | 1 | 2 = 0;
  let exitSign = 1;

  const updateSlab = (
    origin: number,
    dir: number,
    minVal: number,
    maxVal: number,
    axis: 0 | 1 | 2,
  ): boolean => {
    if (Math.abs(dir) <= 1e-15) {
      return origin >= minVal && origin <= maxVal;
    }
    const inv = 1 / dir;
    let t0 = (minVal - origin) * inv;
    let t1 = (maxVal - origin) * inv;
    let nearSign = -1;
    let farSign = 1;
    if (t0 > t1) {
      const tmp = t0;
      t0 = t1;
      t1 = tmp;
      nearSign = 1;
      farSign = -1;
    }

    if (!hasBounds) {
      hasBounds = true;
      tMin = t0;
      tMax = t1;
      enterAxis = axis;
      enterSign = nearSign;
      exitAxis = axis;
      exitSign = farSign;
    } else {
      if (t0 > tMin) {
        tMin = t0;
        enterAxis = axis;
        enterSign = nearSign;
      }
      if (t1 < tMax) {
        tMax = t1;
        exitAxis = axis;
        exitSign = farSign;
      }
    }
    return tMin <= tMax;
  };

  if (
    !updateSlab(ox, dx, minX, maxX, 0) ||
    !updateSlab(oy, dy, minY, maxY, 1) ||
    !updateSlab(oz, dz, minZ, maxZ, 2) ||
    !hasBounds ||
    tMax < 0
  ) {
    return null;
  }

  const fromOutside = tMin >= 0;
  const t = fromOutside ? tMin : tMax;
  if (!Number.isFinite(t)) {
    return null;
  }
  const hitAxis = fromOutside ? enterAxis : exitAxis;
  const hitSign = fromOutside ? enterSign : exitSign;
  const normal: Vec3Like =
    hitAxis === 0
      ? { x: hitSign, y: 0, z: 0 }
      : hitAxis === 1
        ? { x: 0, y: hitSign, z: 0 }
        : { x: 0, y: 0, z: hitSign };

  return {
    t,
    point: {
      x: ox + dx * t,
      y: oy + dy * t,
      z: oz + dz * t,
    },
    normal,
  };
}

/**
 * Ray vs. {@link Sphere} intersection (`t >= 0`).
 *
 * Returns the nearest hit point along `ray.origin + ray.direction * t`, or
 * `null` on a miss.
 */
export function raySphere(ray: Ray3, sphere: Sphere): Ray3Hit | null {
  if (
    !Number.isFinite(ray.origin.x) ||
    !Number.isFinite(ray.origin.y) ||
    !Number.isFinite(ray.origin.z) ||
    !Number.isFinite(ray.direction.x) ||
    !Number.isFinite(ray.direction.y) ||
    !Number.isFinite(ray.direction.z) ||
    !Number.isFinite(sphere.center.x) ||
    !Number.isFinite(sphere.center.y) ||
    !Number.isFinite(sphere.center.z) ||
    !Number.isFinite(sphere.radius) ||
    sphere.radius < 0
  ) {
    return null;
  }
  const a = vec3LengthSq(ray.direction);
  if (!(a > 1e-18) || !Number.isFinite(a)) {
    return null;
  }
  const oc = vec3Sub(ray.origin, sphere.center);
  const b = vec3Dot(oc, ray.direction);
  const c = vec3LengthSq(oc) - sphere.radius * sphere.radius;
  const disc = b * b - a * c;
  if (disc < 0) {
    return null;
  }
  const sqrtDisc = Math.sqrt(disc);
  const t0 = (-b - sqrtDisc) / a;
  const t1 = (-b + sqrtDisc) / a;
  const t = t0 >= 0 ? t0 : t1 >= 0 ? t1 : -1;
  if (t < 0 || !Number.isFinite(t)) {
    return null;
  }
  const point = vec3Add(ray.origin, vec3Scale(ray.direction, t));
  const normal = vec3NormalizeOr(vec3Sub(point, sphere.center), VEC3_UP);
  return { t, point, normal };
}

/**
 * Ray vs. {@link Plane} (`dot(normal, p) + constant = 0`) intersection (`t >= 0`).
 *
 * Returns `null` when the ray is parallel to the plane, points away from it,
 * or any ray/plane component is non-finite.
 */
export function rayPlane(ray: Ray3, plane: Plane): Ray3Hit | null {
  if (
    !Number.isFinite(ray.origin.x) ||
    !Number.isFinite(ray.origin.y) ||
    !Number.isFinite(ray.origin.z) ||
    !Number.isFinite(ray.direction.x) ||
    !Number.isFinite(ray.direction.y) ||
    !Number.isFinite(ray.direction.z) ||
    !Number.isFinite(plane.normal.x) ||
    !Number.isFinite(plane.normal.y) ||
    !Number.isFinite(plane.normal.z) ||
    !Number.isFinite(plane.constant)
  ) {
    return null;
  }
  const denom = vec3Dot(plane.normal, ray.direction);
  if (Math.abs(denom) <= 1e-12 || !Number.isFinite(denom)) {
    return null;
  }
  const t = -(vec3Dot(plane.normal, ray.origin) + plane.constant) / denom;
  if (t < 0 || !Number.isFinite(t)) {
    return null;
  }
  const point = vec3Add(ray.origin, vec3Scale(ray.direction, t));
  const normal = vec3NormalizeOr(plane.normal, VEC3_UP);
  return { t, point, normal };
}

// ── Transform Interpolation Helpers ─────────────────────────────────────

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

// ── Ergonomic Namespaces (mirroring `@typeonce/ritmo-math` conventions) ─

/** Deterministic 3D vector math namespace mirroring `@typeonce/ritmo-math/Vec2` (`Ops`-safe, immutable). */
export const Vec3 = Object.freeze({
  zero: VEC3_ZERO,
  one: VEC3_ONE,
  up: VEC3_UP,
  right: VEC3_RIGHT,
  forward: VEC3_FORWARD,
  make: (x: number, y: number, z: number): Vec3Like => ({ x, y, z }),
  add: vec3Add,
  sub: vec3Sub,
  subtract: vec3Sub,
  scale: vec3Scale,
  dot: vec3Dot,
  cross: vec3Cross,
  length: vec3Length,
  lengthSq: vec3LengthSq,
  lengthSquared: vec3LengthSq,
  distance: vec3Distance,
  distanceSq: vec3DistanceSq,
  distanceSquared: vec3DistanceSq,
  lerp: vec3Lerp,
  normalizeOr: vec3NormalizeOr,
  clampLength: vec3ClampLength,
  moveToward: vec3MoveToward,
  decayToward: vec3DecayToward,
  reflect: vec3Reflect,
  projectOnPlane: vec3ProjectOnPlane,
  rotateByQuat: vec3RotateByQuat,
  spring: vec3Spring,
});

/** Deterministic unit-quaternion math namespace mirroring `@typeonce/ritmo-math` (`Ops`-safe, immutable). */
export const Quat = Object.freeze({
  identity: QUAT_IDENTITY,
  make: (x: number, y: number, z: number, w: number): QuatLike => ({
    x,
    y,
    z,
    w,
  }),
  normalize: quatNormalize,
  multiply: quatMultiply,
  conjugate: quatConjugate,
  inverse: quatInverse,
  fromAxisAngle: quatFromAxisAngle,
  fromEulerY: quatFromEulerY,
  fromEuler: quatFromEuler,
  toEuler: quatToEuler,
  lookRotation: quatLookRotation,
  fromToRotation: quatFromToRotation,
  angleBetween: quatAngleBetween,
  slerp: quatSlerp,
  rotateToward: quatRotateToward,
  forward: quatForward,
  right: quatRight,
  up: quatUp,
  spring: quatSpring,
});

/** Deterministic 3D axis-aligned box namespace mirroring `@typeonce/ritmo-math/Box2`. */
export const Box3 = Object.freeze({
  make: (min: Vec3Like, max: Vec3Like): Box3 => ({
    min: {
      x: Math.min(min.x, max.x),
      y: Math.min(min.y, max.y),
      z: Math.min(min.z, max.z),
    },
    max: {
      x: Math.max(min.x, max.x),
      y: Math.max(min.y, max.y),
      z: Math.max(min.z, max.z),
    },
  }),
  around: (center: Vec3Like, halfExtents: Vec3Like): Box3 => {
    const hx = Math.abs(halfExtents.x);
    const hy = Math.abs(halfExtents.y);
    const hz = Math.abs(halfExtents.z);
    return {
      min: { x: center.x - hx, y: center.y - hy, z: center.z - hz },
      max: { x: center.x + hx, y: center.y + hy, z: center.z + hz },
    };
  },
  fromCenterSize: (center: Vec3Like, size: Vec3Like): Box3 => {
    const hx = Math.abs(size.x) * 0.5;
    const hy = Math.abs(size.y) * 0.5;
    const hz = Math.abs(size.z) * 0.5;
    return {
      min: { x: center.x - hx, y: center.y - hy, z: center.z - hz },
      max: { x: center.x + hx, y: center.y + hy, z: center.z + hz },
    };
  },
  center: (box: Box3): Vec3Like => ({
    x: (box.min.x + box.max.x) * 0.5,
    y: (box.min.y + box.max.y) * 0.5,
    z: (box.min.z + box.max.z) * 0.5,
  }),
  size: (box: Box3): Vec3Like => ({
    x: box.max.x - box.min.x,
    y: box.max.y - box.min.y,
    z: box.max.z - box.min.z,
  }),
  containsPoint: box3ContainsPoint,
  intersects: box3Intersects,
  closestPoint: box3ClosestPoint,
  overlapsSphere: box3OverlapsSphere,
});

/** Deterministic 3D bounding sphere namespace mirroring `@typeonce/ritmo-math`. */
export const Sphere = Object.freeze({
  make: (center: Vec3Like, radius: number): Sphere => ({
    center: { x: center.x, y: center.y, z: center.z },
    radius,
  }),
  containsPoint: sphereContainsPoint,
  intersects: sphereIntersects,
  overlapsBox: (sphere: Sphere, box: Box3): boolean =>
    box3OverlapsSphere(box, sphere),
});

/** Deterministic 3D ray namespace mirroring `@typeonce/ritmo-math`. */
export const Ray3 = Object.freeze({
  make: (origin: Vec3Like, direction: Vec3Like): Ray3 => ({
    origin: { x: origin.x, y: origin.y, z: origin.z },
    direction: { x: direction.x, y: direction.y, z: direction.z },
  }),
  at: (ray: Ray3, t: number): Vec3Like =>
    vec3Add(ray.origin, vec3Scale(ray.direction, t)),
  intersectBox: rayBox3,
  intersectSphere: raySphere,
  intersectPlane: rayPlane,
});

/** Deterministic 3D plane namespace (`dot(normal, p) + constant = 0`) mirroring `@typeonce/ritmo-math`. */
export const Plane = Object.freeze({
  make: (normal: Vec3Like, constant: number): Plane => {
    const len = vec3Length(normal);
    if (len >= EPSILON && Number.isFinite(len)) {
      const inv = 1 / len;
      return {
        normal: {
          x: cleanZero(normal.x * inv),
          y: cleanZero(normal.y * inv),
          z: cleanZero(normal.z * inv),
        },
        constant: cleanZero(constant / len),
      };
    }
    return {
      normal: VEC3_UP,
      constant,
    };
  },
  fromNormalAndPoint: (normal: Vec3Like, point: Vec3Like): Plane => {
    const unit = vec3NormalizeOr(normal, VEC3_UP);
    return {
      normal: unit,
      constant: cleanZero(-vec3Dot(unit, point)),
    };
  },
  distanceToPoint: (plane: Plane, point: Vec3Like): number =>
    vec3Dot(plane.normal, point) + plane.constant,
  projectPoint: (plane: Plane, point: Vec3Like): Vec3Like => {
    const dist = vec3Dot(plane.normal, point) + plane.constant;
    return vec3Sub(point, vec3Scale(plane.normal, dist));
  },
});
