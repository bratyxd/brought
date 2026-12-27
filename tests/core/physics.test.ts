import { describe, expect, it } from 'vitest';

import {
  DEFAULT_GRAVITY_2D,
  createWorld2D,
  initPhysics2D,
  isPhysics2DInitialized,
} from '../../src/physics2d/index';
import {
  DEFAULT_GRAVITY_3D,
  createWorld3D,
  initPhysics3D,
  isPhysics3DInitialized,
} from '../../src/physics3d/index';

describe('brought/physics2d & brought/physics3d (Rapier -compat headless)', () => {
  it('throws clear error before init, initializes idempotently, and steps real 2D rigid bodies deterministically', async () => {
    if (!isPhysics2DInitialized()) {
      expect(() => createWorld2D()).toThrow(/initPhysics2D/);
    }

    // Concurrent + repeated init calls resolve to the same Rapier module
    const [r1, r2] = await Promise.all([initPhysics2D(), initPhysics2D()]);
    const r3 = await initPhysics2D();
    expect(r1).toBe(r2);
    expect(r2).toBe(r3);
    expect(isPhysics2DInitialized()).toBe(true);
    expect(r1.version()).toMatch(/^\d+\.\d+\.\d+/);

    const simulate2D = () => {
      const world = createWorld2D(DEFAULT_GRAVITY_2D);
      try {
        // Static ground slab at y = 0
        const ground = world.createRigidBody(r1.RigidBodyDesc.fixed().setTranslation(0, 0));
        world.createCollider(r1.ColliderDesc.cuboid(50, 0.5), ground);

        // Dynamic falling ball at y = 10
        const ball = world.createRigidBody(
          r1.RigidBodyDesc.dynamic().setTranslation(0, 10),
        );
        world.createCollider(
          r1.ColliderDesc.ball(0.5).setRestitution(0.2),
          ball,
        );

        const yBefore = ball.translation().y;
        for (let i = 0; i < 120; i++) {
          world.step();
        }
        const pos = ball.translation();
        return { yBefore, x: pos.x, y: pos.y };
      } finally {
        world.free();
      }
    };

    const runA = simulate2D();
    const runB = simulate2D();

    expect(runA.yBefore).toBeCloseTo(10, 5);
    // Ball fell under gravity and stopped on top of the ground slab (top y=0.5 + radius 0.5 => ~1.0)
    expect(runA.y).toBeLessThan(runA.yBefore);
    expect(runA.y).toBeGreaterThan(0.8);
    expect(runA.y).toBeLessThan(1.3);
    // Bit-identical across two fresh worlds
    expect(runA).toEqual(runB);
  });

  it('throws clear error before init, initializes idempotently, and steps real 3D rigid bodies deterministically', async () => {
    if (!isPhysics3DInitialized()) {
      expect(() => createWorld3D()).toThrow(/initPhysics3D/);
    }

    const [r1, r2] = await Promise.all([initPhysics3D(), initPhysics3D()]);
    const r3 = await initPhysics3D();
    expect(r1).toBe(r2);
    expect(r2).toBe(r3);
    expect(isPhysics3DInitialized()).toBe(true);
    expect(r1.version()).toMatch(/^\d+\.\d+\.\d+/);

    const simulate3D = () => {
      const world = createWorld3D(DEFAULT_GRAVITY_3D);
      try {
        // Static 3D floor at y = 0
        const floor = world.createRigidBody(
          r1.RigidBodyDesc.fixed().setTranslation(0, 0, 0),
        );
        world.createCollider(r1.ColliderDesc.cuboid(50, 0.5, 50), floor);

        // Dynamic 3D sphere at y = 10
        const sphere = world.createRigidBody(
          r1.RigidBodyDesc.dynamic().setTranslation(1, 10, -2),
        );
        world.createCollider(
          r1.ColliderDesc.ball(0.5).setRestitution(0.1),
          sphere,
        );

        const yBefore = sphere.translation().y;
        for (let i = 0; i < 120; i++) {
          world.step();
        }
        const pos = sphere.translation();
        return { yBefore, x: pos.x, y: pos.y, z: pos.z };
      } finally {
        world.free();
      }
    };

    const runA = simulate3D();
    const runB = simulate3D();

    expect(runA.yBefore).toBeCloseTo(10, 5);
    expect(runA.x).toBeCloseTo(1, 4);
    expect(runA.z).toBeCloseTo(-2, 4);
    expect(runA.y).toBeLessThan(runA.yBefore);
    expect(runA.y).toBeGreaterThan(0.8);
    expect(runA.y).toBeLessThan(1.3);
    expect(runA).toEqual(runB);
  });
});
