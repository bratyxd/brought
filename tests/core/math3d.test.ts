import { describe, expect, it } from 'vitest';

import {
  Box3,
  Plane,
  QUAT_IDENTITY,
  Quat,
  Ray3,
  Sphere,
  TRANSFORM_2D_IDENTITY,
  TRANSFORM_3D_IDENTITY,
  VEC3_FORWARD,
  VEC3_ONE,
  VEC3_RIGHT,
  VEC3_UP,
  VEC3_ZERO,
  Vec3,
  box3ContainsPoint,
  box3Intersects,
  quatAngleBetween,
  quatConjugate,
  quatForward,
  quatFromAxisAngle,
  quatFromEuler,
  quatFromEulerY,
  quatFromToRotation,
  quatInverse,
  quatLookRotation,
  quatMultiply,
  quatNormalize,
  quatRight,
  quatRotateToward,
  quatSlerp,
  quatSpring,
  quatToEuler,
  quatUp,
  rayBox3,
  rayPlane,
  raySphere,
  sphereIntersects,
  transform2DLerp,
  transform3DLerp,
  vec3Add,
  vec3ClampLength,
  vec3Cross,
  vec3DecayToward,
  vec3Distance,
  vec3Dot,
  vec3Length,
  vec3LengthSq,
  vec3Lerp,
  vec3MoveToward,
  vec3NormalizeOr,
  vec3ProjectOnPlane,
  vec3Reflect,
  vec3RotateByQuat,
  vec3Scale,
  vec3Spring,
  vec3Sub,
  type EulerOrder,
} from '../../src/core/index';

describe('brought deterministic 3D & quaternion math helpers', () => {
  it('supports complete Vec3 operations and namespace immutably', () => {
    const a = { x: 1, y: 2, z: 3 };
    const b = { x: 4, y: -2, z: 1 };

    expect(vec3Add(a, b)).toEqual({ x: 5, y: 0, z: 4 });
    expect(vec3Sub(a, b)).toEqual({ x: -3, y: 4, z: 2 });
    expect(vec3Scale(a, 2)).toEqual({ x: 2, y: 4, z: 6 });
    expect(vec3Dot(a, b)).toBe(3);
    expect(vec3Cross(VEC3_RIGHT, VEC3_UP)).toEqual(VEC3_FORWARD);
    expect(vec3Cross(VEC3_UP, VEC3_FORWARD)).toEqual(VEC3_RIGHT);

    expect(vec3LengthSq({ x: 3, y: 4, z: 12 })).toBe(169);
    expect(vec3Length({ x: 3, y: 4, z: 12 })).toBe(13);
    expect(vec3Distance({ x: 1, y: 2, z: 3 }, { x: 4, y: 6, z: 3 })).toBe(5);

    expect(vec3NormalizeOr({ x: 0, y: 5, z: 0 }, VEC3_UP)).toEqual(VEC3_UP);
    expect(vec3NormalizeOr(VEC3_ZERO, VEC3_FORWARD)).toEqual(VEC3_FORWARD);

    expect(vec3ClampLength({ x: 6, y: 8, z: 0 }, 5)).toEqual({
      x: 3,
      y: 4,
      z: 0,
    });
    expect(vec3ClampLength({ x: 1, y: 2, z: 0 }, 10)).toEqual({
      x: 1,
      y: 2,
      z: 0,
    });
    expect(vec3ClampLength({ x: 3, y: 4, z: 5 }, 0)).toEqual(VEC3_ZERO);

    expect(vec3MoveToward(VEC3_ZERO, { x: 10, y: 0, z: 0 }, 3)).toEqual({
      x: 3,
      y: 0,
      z: 0,
    });
    expect(vec3MoveToward(VEC3_ZERO, { x: 2, y: 0, z: 0 }, 5)).toEqual({
      x: 2,
      y: 0,
      z: 0,
    });

    // Exponential decay is step-rate independent
    const oneStep = vec3DecayToward(VEC3_ZERO, { x: 10, y: -20, z: 30 }, 4, 0.5);
    const halfStep1 = vec3DecayToward(
      VEC3_ZERO,
      { x: 10, y: -20, z: 30 },
      4,
      0.25,
    );
    const halfStep2 = vec3DecayToward(
      halfStep1,
      { x: 10, y: -20, z: 30 },
      4,
      0.25,
    );
    expect(halfStep2.x).toBeCloseTo(oneStep.x, 12);
    expect(halfStep2.y).toBeCloseTo(oneStep.y, 12);
    expect(halfStep2.z).toBeCloseTo(oneStep.z, 12);

    // Reflect & project on plane
    const reflected = vec3Reflect({ x: 1, y: -1, z: 0 }, { x: 0, y: 2, z: 0 });
    expect(reflected.x).toBeCloseTo(1, 12);
    expect(reflected.y).toBeCloseTo(1, 12);
    expect(reflected.z).toBeCloseTo(0, 12);

    const projected = vec3ProjectOnPlane({ x: 3, y: 7, z: -2 }, VEC3_UP);
    expect(projected).toEqual({ x: 3, y: 0, z: -2 });

    // Namespace matches top-level exports
    expect(Vec3.zero).toBe(VEC3_ZERO);
    expect(Vec3.one).toBe(VEC3_ONE);
    expect(Vec3.add(a, b)).toEqual(vec3Add(a, b));
    expect(Vec3.sub(a, b)).toEqual(vec3Sub(a, b));
  });

  it('normalizes quaternions, computes multiply/conjugate/inverse, and rotates vectors accurately', () => {
    const n = quatNormalize({ x: 0, y: 3, z: 0, w: 4 });
    expect(n.x).toBe(0);
    expect(n.y).toBeCloseTo(0.6, 12);
    expect(n.z).toBe(0);
    expect(n.w).toBeCloseTo(0.8, 12);

    expect(quatNormalize({ x: 0, y: 0, z: 0, w: 0 })).toEqual(QUAT_IDENTITY);
    expect(quatNormalize({ x: Number.NaN, y: 0, z: 0, w: 1 })).toEqual(
      QUAT_IDENTITY,
    );

    const q90Y = quatFromEulerY(Math.PI / 2);
    expect(quatMultiply(q90Y, quatInverse(q90Y))).toMatchObject({
      x: expect.closeTo(0, 12),
      y: expect.closeTo(0, 12),
      z: expect.closeTo(0, 12),
      w: expect.closeTo(1, 12),
    });
    expect(quatConjugate(q90Y)).toEqual({
      x: 0,
      y: -q90Y.y,
      z: 0,
      w: q90Y.w,
    });

    // +Z rotated +90 deg around Y lands on +X (matches @pixi/3d)
    const rotated = vec3RotateByQuat(VEC3_FORWARD, q90Y);
    expect(rotated.x).toBeCloseTo(1, 12);
    expect(rotated.y).toBeCloseTo(0, 12);
    expect(rotated.z).toBeCloseTo(0, 12);

    expect(quatForward(q90Y).x).toBeCloseTo(1, 12);
    expect(quatRight(q90Y).z).toBeCloseTo(-1, 12);
    expect(quatUp(q90Y).y).toBeCloseTo(1, 12);
  });

  it('builds deterministic unit quaternions from axis-angle, Euler orders, lookRotation, and fromToRotation', () => {
    const q90 = quatFromEulerY(Math.PI / 2);
    const qAxis = quatFromAxisAngle({ x: 0, y: 5, z: 0 }, Math.PI / 2);
    expect(qAxis.y).toBeCloseTo(q90.y, 12);
    expect(qAxis.w).toBeCloseTo(q90.w, 12);
    expect(quatFromAxisAngle(VEC3_ZERO, 1.23)).toEqual(QUAT_IDENTITY);

    // Euler round-trip across all 6 orders
    const orders: readonly EulerOrder[] = [
      'XYZ',
      'YXZ',
      'ZXY',
      'ZYX',
      'YZX',
      'XZY',
    ];
    const sampleEuler = { x: 0.35, y: -0.62, z: 0.48 };
    for (const order of orders) {
      const q = quatFromEuler(sampleEuler, order);
      const qArgs = quatFromEuler(
        sampleEuler.x,
        sampleEuler.y,
        sampleEuler.z,
        order,
      );
      expect(q).toEqual(qArgs);

      const roundTripped = quatToEuler(q, order);
      const q2 = quatFromEuler(roundTripped, order);
      expect(quatAngleBetween(q, q2)).toBeLessThan(1e-10);
    }

    // LookRotation aligns +Z with target direction
    const targetDir = vec3NormalizeOr({ x: 3, y: 1, z: -2 }, VEC3_FORWARD);
    const lookQ = quatLookRotation(targetDir, VEC3_UP);
    const fwd = quatForward(lookQ);
    expect(fwd.x).toBeCloseTo(targetDir.x, 12);
    expect(fwd.y).toBeCloseTo(targetDir.y, 12);
    expect(fwd.z).toBeCloseTo(targetDir.z, 12);

    // LookRotation parallel to up produces a valid unit quaternion without NaN
    const lookUp = quatLookRotation(VEC3_UP, VEC3_UP);
    expect(quatForward(lookUp).y).toBeCloseTo(1, 12);

    // FromToRotation handles general, identical, and antipodal vectors
    const fromTo = quatFromToRotation(VEC3_FORWARD, VEC3_RIGHT);
    expect(vec3RotateByQuat(VEC3_FORWARD, fromTo).x).toBeCloseTo(1, 12);
    expect(quatFromToRotation(VEC3_UP, VEC3_UP)).toEqual(QUAT_IDENTITY);

    const flip = quatFromToRotation(VEC3_FORWARD, { x: 0, y: 0, z: -1 });
    const flipped = vec3RotateByQuat(VEC3_FORWARD, flip);
    expect(flipped.z).toBeCloseTo(-1, 12);
    expect(quatAngleBetween(QUAT_IDENTITY, flip)).toBeCloseTo(Math.PI, 10);

    // RotateToward clamps angular step cleanly
    const partial = quatRotateToward(QUAT_IDENTITY, q90, Math.PI / 6);
    expect(quatAngleBetween(QUAT_IDENTITY, partial)).toBeCloseTo(
      Math.PI / 6,
      10,
    );
    const full = quatRotateToward(QUAT_IDENTITY, q90, Math.PI);
    expect(quatAngleBetween(full, q90)).toBeLessThan(1e-12);

    expect(Quat.identity).toBe(QUAT_IDENTITY);
    expect(Quat.angleBetween(QUAT_IDENTITY, q90)).toBeCloseTo(Math.PI / 2, 12);
  });

  it('interpolates shortest-path with quatSlerp and converges deterministically with vec3Spring & quatSpring', () => {
    const q0 = QUAT_IDENTITY;
    const q90 = quatFromEulerY(Math.PI / 2);

    const mid = quatSlerp(q0, q90, 0.5);
    const expected45 = quatFromEulerY(Math.PI / 4);
    expect(mid.y).toBeCloseTo(expected45.y, 12);
    expect(mid.w).toBeCloseTo(expected45.w, 12);

    const negQ90 = { x: -q90.x, y: -q90.y, z: -q90.z, w: -q90.w };
    const midNeg = quatSlerp(q0, negQ90, 0.5);
    expect(midNeg.y).toBeCloseTo(expected45.y, 12);
    expect(midNeg.w).toBeCloseTo(expected45.w, 12);

    // Vec3Spring analytical convergence & bit-identical repeatability
    const spec = { frequencyHz: 4, dampingRatio: 1 };
    let vSpring = { value: VEC3_ZERO, velocity: VEC3_ZERO };
    const vTarget = { x: 10, y: -5, z: 2 };
    for (let i = 0; i < 120; i++) {
      vSpring = vec3Spring(vSpring, vTarget, spec, 1 / 60);
    }
    expect(vec3Distance(vSpring.value, vTarget)).toBeLessThan(1e-4);

    // QuatSpring settles smoothly toward target orientation
    let qSpringState = { value: QUAT_IDENTITY, angularVelocity: VEC3_ZERO };
    const qTarget = quatFromEuler({ x: 0.4, y: 1.1, z: -0.3 });
    for (let i = 0; i < 120; i++) {
      qSpringState = quatSpring(qSpringState, qTarget, spec, 1 / 60);
    }
    expect(quatAngleBetween(qSpringState.value, qTarget)).toBeLessThan(1e-4);

    // Bit-identical repeat check
    const r1 = quatSpring(
      { value: QUAT_IDENTITY, angularVelocity: { x: 1, y: -2, z: 0.5 } },
      qTarget,
      { frequencyHz: 3, dampingRatio: 0.4 },
      1 / 60,
    );
    const r2 = quatSpring(
      { value: QUAT_IDENTITY, angularVelocity: { x: 1, y: -2, z: 0.5 } },
      qTarget,
      { frequencyHz: 3, dampingRatio: 0.4 },
      1 / 60,
    );
    expect(r1).toEqual(r2);
  });

  it('computes 3D Box3, Sphere, Ray3, and Plane overlaps & ray intersections accurately', () => {
    const boxA: Box3 = {
      min: { x: -1, y: -1, z: -1 },
      max: { x: 1, y: 1, z: 1 },
    };
    const boxB: Box3 = {
      min: { x: 0.5, y: 0.5, z: 0.5 },
      max: { x: 3, y: 3, z: 3 },
    };
    const boxFar: Box3 = {
      min: { x: 5, y: 5, z: 5 },
      max: { x: 6, y: 6, z: 6 },
    };

    expect(box3Intersects(boxA, boxB)).toBe(true);
    expect(box3Intersects(boxA, boxFar)).toBe(false);
    expect(box3ContainsPoint(boxA, { x: 0, y: 1, z: -1 })).toBe(true);
    expect(box3ContainsPoint(boxA, { x: 1.01, y: 0, z: 0 })).toBe(false);

    const sphereA: Sphere = { center: { x: 0, y: 0, z: 0 }, radius: 2 };
    const sphereB: Sphere = { center: { x: 3, y: 0, z: 0 }, radius: 1.5 };
    const sphereFar: Sphere = { center: { x: 10, y: 0, z: 0 }, radius: 1 };
    expect(sphereIntersects(sphereA, sphereB)).toBe(true);
    expect(sphereIntersects(sphereA, sphereFar)).toBe(false);

    // Ray vs Box3: external hit
    const boxHit = rayBox3(
      { origin: { x: -5, y: 0, z: 0 }, direction: { x: 1, y: 0, z: 0 } },
      boxA,
    );
    expect(boxHit).not.toBeNull();
    expect(boxHit!.t).toBeCloseTo(4, 12);
    expect(boxHit!.point).toEqual({ x: -1, y: 0, z: 0 });
    expect(boxHit!.normal).toEqual({ x: -1, y: 0, z: 0 });

    // Ray vs Box3: starting inside returns exit face
    const insideHit = rayBox3(
      { origin: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: 1, z: 0 } },
      boxA,
    );
    expect(insideHit).not.toBeNull();
    expect(insideHit!.t).toBeCloseTo(1, 12);
    expect(insideHit!.normal).toEqual({ x: 0, y: 1, z: 0 });

    // Ray vs Box3: miss
    expect(
      rayBox3(
        { origin: { x: -5, y: 5, z: 0 }, direction: { x: 1, y: 0, z: 0 } },
        boxA,
      ),
    ).toBeNull();

    // Ray vs Sphere
    const sphereHit = raySphere(
      { origin: { x: 0, y: 0, z: -5 }, direction: { x: 0, y: 0, z: 1 } },
      sphereA,
    );
    expect(sphereHit).not.toBeNull();
    expect(sphereHit!.t).toBeCloseTo(3, 12);
    expect(sphereHit!.point).toEqual({ x: 0, y: 0, z: -2 });
    expect(sphereHit!.normal).toEqual({ x: 0, y: 0, z: -1 });
    expect(
      raySphere(
        { origin: { x: 0, y: 5, z: -5 }, direction: { x: 0, y: 0, z: 1 } },
        sphereA,
      ),
    ).toBeNull();

    // Ray vs Plane (y = 2 => normal=(0,1,0), constant=-2)
    const floor: Plane = { normal: VEC3_UP, constant: -2 };
    const planeHit = rayPlane(
      { origin: { x: 3, y: 10, z: -1 }, direction: { x: 0, y: -1, z: 0 } },
      floor,
    );
    expect(planeHit).not.toBeNull();
    expect(planeHit!.t).toBeCloseTo(8, 12);
    expect(planeHit!.point).toEqual({ x: 3, y: 2, z: -1 });
    expect(planeHit!.normal).toEqual(VEC3_UP);

    // Parallel / pointing away misses
    expect(
      rayPlane(
        { origin: { x: 0, y: 10, z: 0 }, direction: { x: 1, y: 0, z: 0 } },
        floor,
      ),
    ).toBeNull();
    expect(
      rayPlane(
        { origin: { x: 0, y: 10, z: 0 }, direction: { x: 0, y: 1, z: 0 } },
        floor,
      ),
    ).toBeNull();

    // Unified Ritmo-style namespace objects (Vec3, Quat, Box3, Sphere, Ray3, Plane)
    expect(Vec3.make(1, 2, 3)).toEqual({ x: 1, y: 2, z: 3 });
    expect(Quat.make(0, 0, 0, 1)).toEqual(QUAT_IDENTITY);

    const nsBox = Box3.around(Vec3.zero, Vec3.one);
    expect(nsBox).toEqual(boxA);
    expect(Box3.center(nsBox)).toEqual(VEC3_ZERO);
    expect(Box3.size(nsBox)).toEqual({ x: 2, y: 2, z: 2 });
    expect(Box3.closestPoint(nsBox, { x: 5, y: 0, z: -3 })).toEqual({
      x: 1,
      y: 0,
      z: -1,
    });
    expect(Box3.overlapsSphere(nsBox, Sphere.make({ x: 2, y: 0, z: 0 }, 1))).toBe(
      true,
    );
    expect(Sphere.containsPoint(sphereA, { x: 0, y: 2, z: 0 })).toBe(true);
    expect(
      Sphere.overlapsBox(Sphere.make({ x: 5, y: 0, z: 0 }, 1), nsBox),
    ).toBe(false);

    const nsRay = Ray3.make({ x: -5, y: 0, z: 0 }, { x: 1, y: 0, z: 0 });
    expect(Ray3.at(nsRay, 4)).toEqual({ x: -1, y: 0, z: 0 });
    expect(Ray3.intersectBox(nsRay, nsBox)?.t).toBeCloseTo(4, 12);

    const nsPlane = Plane.fromNormalAndPoint(VEC3_UP, { x: 0, y: 2, z: 0 });
    expect(Plane.distanceToPoint(nsPlane, { x: 3, y: 5, z: -1 })).toBeCloseTo(
      3,
      12,
    );
    expect(Plane.projectPoint(nsPlane, { x: 3, y: 5, z: -1 })).toEqual({
      x: 3,
      y: 2,
      z: -1,
    });
  });

  it('interpolates 3D vectors and 2D/3D transforms cleanly', () => {
    expect(
      vec3Lerp({ x: 0, y: 10, z: -4 }, { x: 4, y: 20, z: 4 }, 0.25),
    ).toEqual({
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

    const mid2 = transform2DLerp(
      { ...TRANSFORM_2D_IDENTITY, rotation: Math.PI - 0.1 },
      {
        ...TRANSFORM_2D_IDENTITY,
        x: 10,
        y: 4,
        rotation: -Math.PI + 0.1,
        scaleX: 3,
        scaleY: 3,
      },
      0.5,
    );
    expect(mid2.x).toBe(5);
    expect(mid2.y).toBe(2);
    expect(mid2.scaleX).toBe(2);
    expect(mid2.scaleY).toBe(2);
    expect(Math.abs(mid2.rotation)).toBeCloseTo(Math.PI, 6);
  });

  it('handles Euler gimbal locks across all 6 orders, quatLookRotation matrix branches, 180-deg rotations, antipodal slerp, and quatSpring edge cases', () => {
    const orders: readonly EulerOrder[] = [
      'XYZ',
      'YXZ',
      'ZXY',
      'ZYX',
      'YZX',
      'XZY',
    ];
    for (const order of orders) {
      for (const sign of [1, -1] as const) {
        const lockAngle = sign * (Math.PI / 2);
        const middleAxis = order[1];
        const sample =
          middleAxis === 'Y'
            ? { x: 0.4, y: lockAngle, z: -0.7 }
            : middleAxis === 'X'
              ? { x: lockAngle, y: 0.4, z: -0.7 }
              : { x: 0.4, y: -0.7, z: lockAngle };
        const q = quatFromEuler(sample, order);
        const extracted = quatToEuler(q, order);
        expect(Number.isFinite(extracted.x)).toBe(true);
        expect(Number.isFinite(extracted.y)).toBe(true);
        expect(Number.isFinite(extracted.z)).toBe(true);
        const reconstructed = quatFromEuler(extracted, order);
        expect(quatAngleBetween(q, reconstructed)).toBeLessThan(1e-6);
      }
    }

    // quatLookRotation: all 4 matrix trace branches + antiparallel -up + zero up + zero forward
    const lookCases: readonly {
      readonly forward: { readonly x: number; readonly y: number; readonly z: number };
      readonly up: { readonly x: number; readonly y: number; readonly z: number };
    }[] = [
      // trace > 0 (identity)
      { forward: { x: 0, y: 0, z: 1 }, up: { x: 0, y: 1, z: 0 } },
      // trace <= 0, m00 largest: xAxis=(1,0,0), yAxis=(0,-1,0), zAxis=(0,0,-1)
      { forward: { x: 0, y: 0, z: -1 }, up: { x: 0, y: -1, z: 0 } },
      // trace <= 0, m11 largest: xAxis=(-1,0,0), yAxis=(0,1,0), zAxis=(0,0,-1)
      { forward: { x: 0, y: 0, z: -1 }, up: { x: 0, y: 1, z: 0 } },
      // trace <= 0, m22 largest: xAxis=(-1,0,0), yAxis=(0,-1,0), zAxis=(0,0,1)
      { forward: { x: 0, y: 0, z: 1 }, up: { x: 0, y: -1, z: 0 } },
      // antiparallel -up
      { forward: { x: 0, y: -1, z: 0 }, up: { x: 0, y: 1, z: 0 } },
      { forward: { x: 0, y: 1, z: 0 }, up: { x: 0, y: -1, z: 0 } },
      // zero up vector fallback
      { forward: { x: 1, y: 2, z: -3 }, up: VEC3_ZERO },
    ];
    for (const c of lookCases) {
      const q = quatLookRotation(c.forward, c.up);
      expect(Number.isFinite(q.x)).toBe(true);
      expect(Number.isFinite(q.y)).toBe(true);
      expect(Number.isFinite(q.z)).toBe(true);
      expect(Number.isFinite(q.w)).toBe(true);
      const lenSq = q.x * q.x + q.y * q.y + q.z * q.z + q.w * q.w;
      expect(lenSq).toBeCloseTo(1, 10);
      const expectedFwd = vec3NormalizeOr(c.forward, VEC3_FORWARD);
      const actualFwd = quatForward(q);
      expect(actualFwd.x).toBeCloseTo(expectedFwd.x, 10);
      expect(actualFwd.y).toBeCloseTo(expectedFwd.y, 10);
      expect(actualFwd.z).toBeCloseTo(expectedFwd.z, 10);
    }
    expect(quatLookRotation(VEC3_ZERO, VEC3_UP)).toEqual(QUAT_IDENTITY);

    // quatFromToRotation: 180° along X, Y, Z, and arbitrary diagonal axes
    const flipAxes = [
      { x: 1, y: 0, z: 0 },
      { x: 0, y: 1, z: 0 },
      { x: 0, y: 0, z: 1 },
      { x: 1, y: 2, z: -3 },
    ];
    for (const axis of flipAxes) {
      const from = vec3NormalizeOr(axis, VEC3_RIGHT);
      const to = { x: -from.x, y: -from.y, z: -from.z };
      const q = quatFromToRotation(from, to);
      const rotated = vec3RotateByQuat(from, q);
      expect(rotated.x).toBeCloseTo(to.x, 10);
      expect(rotated.y).toBeCloseTo(to.y, 10);
      expect(rotated.z).toBeCloseTo(to.z, 10);
      expect(quatAngleBetween(QUAT_IDENTITY, q)).toBeCloseTo(Math.PI, 9);
    }
    expect(quatFromToRotation(VEC3_ZERO, VEC3_UP)).toEqual(QUAT_IDENTITY);

    // quatSlerp: antipodal (q, -q) and 180° separation
    const sampleQ = quatFromEuler({ x: 0.3, y: -0.5, z: 0.2 });
    const negSampleQ = {
      x: -sampleQ.x,
      y: -sampleQ.y,
      z: -sampleQ.z,
      w: -sampleQ.w,
    };
    const slerpAntipodal = quatSlerp(sampleQ, negSampleQ, 0.5);
    expect(quatAngleBetween(sampleQ, slerpAntipodal)).toBeLessThan(1e-10);

    const q180 = quatFromAxisAngle(VEC3_UP, Math.PI);
    const slerpHalf180 = quatSlerp(QUAT_IDENTITY, q180, 0.5);
    expect(Number.isFinite(slerpHalf180.w)).toBe(true);
    expect(quatAngleBetween(QUAT_IDENTITY, slerpHalf180)).toBeCloseTo(
      Math.PI / 2,
      10,
    );

    // quatSpring at angle = π, dt = 0, dt = 1000, dampingRatio = 0
    const piStart = { value: QUAT_IDENTITY, angularVelocity: VEC3_ZERO };
    const springZeroDt = quatSpring(
      piStart,
      q180,
      { frequencyHz: 4, dampingRatio: 1 },
      0,
    );
    expect(springZeroDt).toEqual(piStart);

    const springPiStep = quatSpring(
      piStart,
      q180,
      { frequencyHz: 4, dampingRatio: 1 },
      1 / 60,
    );
    expect(Number.isFinite(springPiStep.value.w)).toBe(true);
    expect(Number.isFinite(springPiStep.angularVelocity.y)).toBe(true);

    const springHugeDt = quatSpring(
      piStart,
      q180,
      { frequencyHz: 4, dampingRatio: 1 },
      1000,
    );
    expect(Number.isFinite(springHugeDt.value.w)).toBe(true);
    expect(quatAngleBetween(springHugeDt.value, q180)).toBeLessThan(1e-6);

    const springUndamped = quatSpring(
      piStart,
      quatFromEulerY(Math.PI / 2),
      { frequencyHz: 2, dampingRatio: 0 },
      1 / 60,
    );
    expect(Number.isFinite(springUndamped.value.w)).toBe(true);
    expect(
      springUndamped.value.x * springUndamped.value.x +
        springUndamped.value.y * springUndamped.value.y +
        springUndamped.value.z * springUndamped.value.z +
        springUndamped.value.w * springUndamped.value.w,
    ).toBeCloseTo(1, 10);
  });

  it('scales Plane.make constant for unnormalized normals and rejects inverted boxes and non-finite ray inputs', () => {
    // 2y - 10 = 0  <=>  y - 5 = 0  (plane at y = 5)
    const scaledPlane = Plane.make({ x: 0, y: 2, z: 0 }, -10);
    expect(scaledPlane.normal).toEqual({ x: 0, y: 1, z: 0 });
    expect(scaledPlane.constant).toBe(-5);
    expect(Plane.distanceToPoint(scaledPlane, { x: 0, y: 5, z: 0 })).toBe(0);
    expect(Plane.distanceToPoint(scaledPlane, { x: 0, y: 8, z: 0 })).toBe(3);

    // 3x + 4y - 25 = 0  (|n| = 5 => (0.6, 0.8, 0), constant = -5)
    const diagPlane = Plane.make({ x: 3, y: 4, z: 0 }, -25);
    expect(diagPlane.normal.x).toBeCloseTo(0.6, 12);
    expect(diagPlane.normal.y).toBeCloseTo(0.8, 12);
    expect(diagPlane.constant).toBeCloseTo(-5, 12);
    expect(Plane.distanceToPoint(diagPlane, { x: 3, y: 4, z: 0 })).toBeCloseTo(
      0,
      12,
    );

    // Inverted Box3 (min > max) MUST return null even for oblique rays
    const invertedBox: Box3 = {
      min: { x: 1, y: 1, z: 1 },
      max: { x: -1, y: -1, z: -1 },
    };
    expect(
      rayBox3(
        { origin: { x: -5, y: -5, z: -5 }, direction: { x: 1, y: 1, z: 1 } },
        invertedBox,
      ),
    ).toBeNull();
    expect(
      rayBox3(
        { origin: { x: -5, y: 0, z: 0 }, direction: { x: 1, y: 0, z: 0 } },
        { min: { x: 2, y: -1, z: -1 }, max: { x: -2, y: 1, z: 1 } },
      ),
    ).toBeNull();

    // Non-finite ray/box/plane inputs return null (never NaN hit points)
    const unitBox: Box3 = {
      min: { x: -1, y: -1, z: -1 },
      max: { x: 1, y: 1, z: 1 },
    };
    expect(
      rayBox3(
        {
          origin: { x: 0, y: 0, z: -5 },
          direction: { x: 0, y: 0, z: Number.POSITIVE_INFINITY },
        },
        unitBox,
      ),
    ).toBeNull();
    expect(
      rayBox3(
        {
          origin: { x: Number.NaN, y: 0, z: -5 },
          direction: { x: 0, y: 0, z: 1 },
        },
        unitBox,
      ),
    ).toBeNull();
    expect(
      rayBox3(
        { origin: { x: 0, y: 0, z: -5 }, direction: { x: 0, y: 0, z: 1 } },
        {
          min: { x: Number.NEGATIVE_INFINITY, y: -1, z: -1 },
          max: { x: 1, y: 1, z: 1 },
        },
      ),
    ).toBeNull();

    const yPlane: Plane = { normal: VEC3_UP, constant: 0 };
    expect(
      rayPlane(
        {
          origin: { x: 0, y: 10, z: 0 },
          direction: { x: 0, y: Number.NEGATIVE_INFINITY, z: 0 },
        },
        yPlane,
      ),
    ).toBeNull();
    expect(
      rayPlane(
        {
          origin: { x: 0, y: 10, z: 0 },
          direction: { x: 0, y: Number.NaN, z: 0 },
        },
        yPlane,
      ),
    ).toBeNull();
    expect(
      rayPlane(
        { origin: { x: 0, y: 10, z: 0 }, direction: { x: 0, y: -1, z: 0 } },
        { normal: VEC3_UP, constant: Number.POSITIVE_INFINITY },
      ),
    ).toBeNull();
  });
});
