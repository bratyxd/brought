import { describe, expect, it } from 'vitest';

import {
  QUAT_IDENTITY,
  TRANSFORM_2D_IDENTITY,
  TRANSFORM_3D_IDENTITY,
  quatFromAxisAngle,
  quatFromEulerY,
  quatNormalize,
  quatSlerp,
  transform2DLerp,
  transform3DLerp,
  vec3Lerp,
} from '../../src/core/index';

describe('brought deterministic 3D & quaternion math helpers', () => {
  it('normalizes quaternions and falls back to identity for zero or non-finite values', () => {
    const n = quatNormalize({ x: 0, y: 3, z: 0, w: 4 });
    expect(n.x).toBe(0);
    expect(n.y).toBeCloseTo(0.6, 12);
    expect(n.z).toBe(0);
    expect(n.w).toBeCloseTo(0.8, 12);

    expect(quatNormalize({ x: 0, y: 0, z: 0, w: 0 })).toEqual(QUAT_IDENTITY);
    expect(quatNormalize({ x: Number.NaN, y: 0, z: 0, w: 1 })).toEqual(
      QUAT_IDENTITY,
    );
  });

  it('builds deterministic unit quaternions from axis-angle and Euler Y', () => {
    const q90 = quatFromEulerY(Math.PI / 2);
    expect(q90.x).toBe(0);
    expect(q90.y).toBeCloseTo(Math.SQRT1_2, 12);
    expect(q90.z).toBe(0);
    expect(q90.w).toBeCloseTo(Math.SQRT1_2, 12);

    // Non-unit axis should still produce exact unit quaternion
    const qAxis = quatFromAxisAngle({ x: 0, y: 5, z: 0 }, Math.PI / 2);
    expect(qAxis.x).toBe(0);
    expect(qAxis.y).toBeCloseTo(q90.y, 12);
    expect(qAxis.z).toBe(0);
    expect(qAxis.w).toBeCloseTo(q90.w, 12);

    // Zero axis safely returns identity
    expect(quatFromAxisAngle({ x: 0, y: 0, z: 0 }, 1.23)).toEqual(QUAT_IDENTITY);
  });

  it('interpolates shortest-path with quatSlerp and handles antipodal hemispheres', () => {
    const q0 = QUAT_IDENTITY;
    const q90 = quatFromEulerY(Math.PI / 2);

    const mid = quatSlerp(q0, q90, 0.5);
    const expected45 = quatFromEulerY(Math.PI / 4);
    expect(mid.x).toBeCloseTo(expected45.x, 12);
    expect(mid.y).toBeCloseTo(expected45.y, 12);
    expect(mid.z).toBeCloseTo(expected45.z, 12);
    expect(mid.w).toBeCloseTo(expected45.w, 12);

    // Antipodal equivalent quaternion (-q90) must take the same shortest 45° arc
    const negQ90 = { x: -q90.x, y: -q90.y, z: -q90.z, w: -q90.w };
    const midNeg = quatSlerp(q0, negQ90, 0.5);
    expect(midNeg.y).toBeCloseTo(expected45.y, 12);
    expect(midNeg.w).toBeCloseTo(expected45.w, 12);

    // Very small angle falls back cleanly to NLERP without NaN
    const tiny = quatFromEulerY(1e-6);
    const midTiny = quatSlerp(q0, tiny, 0.5);
    expect(Number.isFinite(midTiny.y)).toBe(true);
    expect(midTiny.y).toBeCloseTo(quatFromEulerY(5e-7).y, 12);

    // Bit-identical repeat calls
    const run1 = quatSlerp(quatFromEulerY(0.25), quatFromEulerY(2.1), 0.37);
    const run2 = quatSlerp(quatFromEulerY(0.25), quatFromEulerY(2.1), 0.37);
    expect(run1).toEqual(run2);
  });

  it('interpolates 3D vectors and 2D/3D transforms cleanly', () => {
    expect(vec3Lerp({ x: 0, y: 10, z: -4 }, { x: 4, y: 20, z: 4 }, 0.25)).toEqual({
      x: 1,
      y: 12.5,
      z: -2,
    });

    const from3 = TRANSFORM_3D_IDENTITY;
    const to3 = {
      position: { x: 10, y: 20, z: -30 },
      rotation: quatFromEulerY(Math.PI / 2),
      scale: { x: 2, y: 3, z: 4 },
    };
    const mid3 = transform3DLerp(from3, to3, 0.5);
    expect(mid3.position).toEqual({ x: 5, y: 10, z: -15 });
    expect(mid3.scale).toEqual({ x: 1.5, y: 2, z: 2.5 });
    expect(mid3.rotation.y).toBeCloseTo(quatFromEulerY(Math.PI / 4).y, 12);
    expect(mid3.rotation.w).toBeCloseTo(quatFromEulerY(Math.PI / 4).w, 12);

    // 2D rotation interpolation crosses -PI / +PI boundary via shortest arc
    const mid2 = transform2DLerp(
      { ...TRANSFORM_2D_IDENTITY, rotation: Math.PI - 0.1 },
      { ...TRANSFORM_2D_IDENTITY, x: 10, y: 4, rotation: -Math.PI + 0.1, scaleX: 3, scaleY: 3 },
      0.5,
    );
    expect(mid2.x).toBe(5);
    expect(mid2.y).toBe(2);
    expect(mid2.scaleX).toBe(2);
    expect(mid2.scaleY).toBe(2);
    expect(Math.abs(mid2.rotation)).toBeCloseTo(Math.PI, 6);
  });
});
