import { describe, expect, it } from 'vitest';

import { Clock, createBroughtClock, type HeightfieldData } from '../../src/core/index';
import {
  DEFAULT_GRAVITY_2D,
  FULL_COLLISION_MASK,
  MAX_COLLISION_LAYERS,
  createPhysicsWorld2DService,
  createWorld2D,
  defineCollisionLayers as defineCollisionLayers2D,
  initPhysics2D,
  isPhysics2DInitialized,
} from '../../src/physics2d/index';
import {
  DEFAULT_GRAVITY_3D,
  createHeightfieldCollider3D,
  createPhysicsWorld3DService,
  createWorld3D,
  defineCollisionLayers as defineCollisionLayers3D,
  initPhysics3D,
  isPhysics3DInitialized,
  raycastEntity3D,
} from '../../src/physics3d/index';
import { createHeightfieldMesh3D } from '../../src/render3d/index';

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
        const ground = world.createRigidBody(
          r1.RigidBodyDesc.fixed().setTranslation(0, 0),
        );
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

  it('binds Clock.Step / numeric timestep, lengthUnit, and solver options in createWorld2D & createWorld3D', async () => {
    await Promise.all([initPhysics2D(), initPhysics3D()]);

    const clock120 = createBroughtClock(120, 'PhysicsTest/Time120');
    const step30 = Clock.hz(30);

    // Options-object form (2D)
    const w2dOptions = createWorld2D({
      gravity: { x: 0, y: -20 },
      timestep: clock120.step,
      lengthUnit: 64,
      numSolverIterations: 8,
      numInternalPgsIterations: 2,
      maxCcdSubsteps: 3,
    });
    try {
      expect(w2dOptions.gravity.y).toBeCloseTo(-20, 5);
      expect(w2dOptions.timestep).toBeCloseTo(1 / 120, 6);
      expect(w2dOptions.lengthUnit).toBeCloseTo(64, 5);
      expect(w2dOptions.numSolverIterations).toBe(8);
      expect(w2dOptions.numInternalPgsIterations).toBe(2);
      expect(w2dOptions.maxCcdSubsteps).toBe(3);
    } finally {
      w2dOptions.free();
    }

    // Backward-compatible gravity + extra options form (2D)
    const w2dCompat = createWorld2D(
      { x: 0, y: -5 },
      { timestep: 1 / 50, lengthUnit: 10 },
    );
    try {
      expect(w2dCompat.gravity.y).toBeCloseTo(-5, 5);
      expect(w2dCompat.timestep).toBeCloseTo(0.02, 6);
      expect(w2dCompat.lengthUnit).toBeCloseTo(10, 5);
    } finally {
      w2dCompat.free();
    }

    // Options-object form (3D)
    const w3dOptions = createWorld3D({
      gravity: { x: 0, y: -12, z: 0 },
      timestep: step30,
      lengthUnit: 2,
      numSolverIterations: 6,
      maxCcdSubsteps: 2,
    });
    try {
      expect(w3dOptions.gravity.y).toBeCloseTo(-12, 5);
      expect(w3dOptions.timestep).toBeCloseTo(1 / 30, 6);
      expect(w3dOptions.lengthUnit).toBeCloseTo(2, 5);
      expect(w3dOptions.numSolverIterations).toBe(6);
      expect(w3dOptions.maxCcdSubsteps).toBe(2);
    } finally {
      w3dOptions.free();
    }

    // Backward-compatible gravity + extra options form (3D)
    const w3dCompat = createWorld3D(
      { x: 1, y: -9.81, z: -1 },
      { timestep: 1 / 90, lengthUnit: 4 },
    );
    try {
      expect(w3dCompat.gravity.x).toBeCloseTo(1, 5);
      expect(w3dCompat.gravity.z).toBeCloseTo(-1, 5);
      expect(w3dCompat.timestep).toBeCloseTo(1 / 90, 6);
      expect(w3dCompat.lengthUnit).toBeCloseTo(4, 5);
    } finally {
      w3dCompat.free();
    }

    // Validation errors on invalid timestep / lengthUnit
    expect(() => createWorld2D({ timestep: 0 })).toThrow(RangeError);
    expect(() => createWorld2D({ timestep: -0.01 })).toThrow(RangeError);
    expect(() => createWorld2D({ lengthUnit: 0 })).toThrow(RangeError);
    expect(() => createWorld3D({ timestep: Number.NaN })).toThrow(RangeError);
    expect(() => createWorld3D({ lengthUnit: -2 })).toThrow(RangeError);
  });

  it('defines up to 16 typed collision layers mapping cleanly onto unsigned 32-bit Rapier InteractionGroups', async () => {
    const r2d = await initPhysics2D();
    await initPhysics3D();

    const layers2D = defineCollisionLayers2D([
      'world',
      'player',
      'enemy',
      'projectile',
      'sensor',
    ]);
    const layers3D = defineCollisionLayers3D([
      'terrain',
      'hero',
      'npc',
      'trigger',
    ]);

    expect(layers2D.names).toEqual([
      'world',
      'player',
      'enemy',
      'projectile',
      'sensor',
    ]);
    expect(layers2D.bits).toEqual({
      world: 1,
      player: 2,
      enemy: 4,
      projectile: 8,
      sensor: 16,
    });
    expect(layers2D.allMask).toBe(0b11111);
    expect(layers2D.fullMask).toBe(FULL_COLLISION_MASK);
    expect(layers2D.mask('all')).toBe(0xffff);
    expect(layers2D.mask('none')).toBe(0);
    expect(layers2D.mask(['player', 'enemy'])).toBe(0b00110);

    const playerGroup = layers2D.group('player', ['world', 'enemy']);
    const enemyGroup = layers2D.group('enemy', ['world', 'player']);
    const projectileGroup = layers2D.group('projectile', ['world', 'enemy']);
    const ghostGroup = layers2D.group('sensor', 'none');

    expect(layers2D.membershipOf(playerGroup)).toBe(layers2D.bits.player);
    expect(layers2D.filterOf(playerGroup)).toBe(
      layers2D.bits.world | layers2D.bits.enemy,
    );
    expect(layers2D.interacts(playerGroup, enemyGroup)).toBe(true);
    expect(layers2D.interacts(playerGroup, projectileGroup)).toBe(false);
    expect(layers2D.interacts(enemyGroup, projectileGroup)).toBe(false);
    expect(layers2D.interacts(playerGroup, ghostGroup)).toBe(false);

    // Verify layer 16 (bit 15 -> 0x8000) stays unsigned 32-bit positive integer!
    const sixteenNames = Array.from(
      { length: MAX_COLLISION_LAYERS },
      (_, i) => `layer${i}`,
    ) as [string, ...string[]];
    const maxLayers = defineCollisionLayers3D(sixteenNames);
    const highGroup = maxLayers.group('layer15', 'all');
    expect(highGroup).toBe(0x8000ffff);
    expect(highGroup).toBeGreaterThan(0);
    expect(maxLayers.membershipOf(highGroup)).toBe(0x8000);
    expect(maxLayers.filterOf(highGroup)).toBe(0xffff);
    expect(layers3D.interacts(layers3D.group('hero', 'terrain'), layers3D.group('terrain', 'hero'))).toBe(true);

    // Verify real Rapier 2D physics obeys collision layer filtering:
    // projectile passes straight through player, while enemy collides with world
    const world = createWorld2D({ gravity: { x: 0, y: -10 } });
    try {
      const floor = world.createRigidBody(
        r2d.RigidBodyDesc.fixed().setTranslation(0, 0),
      );
      world.createCollider(
        r2d.ColliderDesc.cuboid(20, 0.5).setCollisionGroups(
          layers2D.group('world', 'all'),
        ),
        floor,
      );

      // Platform belonging to 'enemy' layer only, filtering only 'enemy'
      const enemyOnlyPlatform = world.createRigidBody(
        r2d.RigidBodyDesc.fixed().setTranslation(0, 5),
      );
      world.createCollider(
        r2d.ColliderDesc.cuboid(20, 0.5).setCollisionGroups(
          layers2D.group('enemy', 'enemy'),
        ),
        enemyOnlyPlatform,
      );

      // Player ball falls right through the enemy-only platform down to world floor
      const playerBall = world.createRigidBody(
        r2d.RigidBodyDesc.dynamic().setTranslation(-2, 8),
      );
      world.createCollider(
        r2d.ColliderDesc.ball(0.5).setCollisionGroups(
          layers2D.group('player', 'world'),
        ),
        playerBall,
      );

      // Enemy ball lands on the enemy-only platform at y ~ 6
      const enemyBall = world.createRigidBody(
        r2d.RigidBodyDesc.dynamic().setTranslation(2, 8),
      );
      world.createCollider(
        r2d.ColliderDesc.ball(0.5).setCollisionGroups(
          layers2D.group('enemy', ['world', 'enemy']),
        ),
        enemyBall,
      );

      for (let i = 0; i < 120; i++) {
        world.step();
      }

      expect(playerBall.translation().y).toBeLessThan(2.0);
      expect(enemyBall.translation().y).toBeGreaterThan(5.5);
    } finally {
      world.free();
    }

    // Validation errors
    expect(() => defineCollisionLayers2D([] as unknown as [string])).toThrow(
      RangeError,
    );
    expect(() =>
      defineCollisionLayers2D(
        Array.from({ length: 17 }, (_, i) => `l${i}`) as [string, ...string[]],
      ),
    ).toThrow(RangeError);
    expect(() => defineCollisionLayers2D(['world', 'world'])).toThrow(
      /duplicate/i,
    );
    expect(() => defineCollisionLayers2D(['all'])).toThrow(/reserved/i);
    expect(() => defineCollisionLayers2D(['none'])).toThrow(/reserved/i);
    expect(() => layers2D.mask('nonexistent' as never)).toThrow(/Unknown/);
  });

  it('builds accurate 3D terrain heightfield colliders from shared HeightfieldData (including non-square grids)', async () => {
    const r3d = await initPhysics3D();

    // Non-square grid: rows=3 (along Z: -10, 0, +10), cols=5 (along X: -20, -10, 0, 10, 20)
    // Put a raised peak of height 6.0 at (row=2, col=1) => world (x=-10, z=+10, y=6.0)
    const rows = 3;
    const cols = 5;
    const heights = new Float32Array(rows * cols);
    heights[2 * cols + 1] = 6.0;

    const terrainData: HeightfieldData = {
      rows,
      cols,
      heights,
      scale: { x: 40, y: 1, z: 20 },
      origin: { x: 0, y: 0, z: 0 },
    };

    const physics = createPhysicsWorld3DService({
      gravity: DEFAULT_GRAVITY_3D,
      timestep: 1 / 60,
    });
    try {
      const hf = createHeightfieldCollider3D(physics, terrainData, {
        friction: 0.8,
        restitution: 0.0,
        entityId: 99,
      });

      expect(hf.body).not.toBeNull();
      expect(hf.bodyHandle).not.toBeNull();
      expect(hf.collider.heightfieldNRows()).toBe(rows - 1);
      expect(hf.collider.heightfieldNCols()).toBe(cols - 1);
      expect(hf.columnMajorHeights[1 * rows + 2]).toBe(6.0);

      physics.syncBroadPhase();

      // Raycast straight down over (row=2, col=1) => (x=-10, z=+10) hits peak at y = 6.0!
      const peakHit = raycastEntity3D(physics, {
        origin: { x: -10, y: 20, z: 10 },
        dir: { x: 0, y: -1, z: 0 },
        maxToi: 40,
      });
      expect(peakHit).not.toBeNull();
      expect(peakHit!.entityId).toBe(99);
      expect(peakHit!.point.y).toBeCloseTo(6.0, 2);

      // Raycast over flat area (row=0, col=3) => (x=+10, z=-10) hits y = 0.0!
      const flatHit = raycastEntity3D(physics, {
        origin: { x: 10, y: 20, z: -10 },
        dir: { x: 0, y: -1, z: 0 },
        maxToi: 40,
      });
      expect(flatHit).not.toBeNull();
      expect(flatHit!.entityId).toBe(99);
      expect(flatHit!.point.y).toBeCloseTo(0.0, 2);

      // Drop a dynamic sphere onto the flat plateau at (10, 5, -10) -> settles on heightfield around y ~ 0.5
      const ball = physics.world.createRigidBody(
        r3d.RigidBodyDesc.dynamic().setTranslation(10, 5, -10),
      );
      physics.world.createCollider(r3d.ColliderDesc.ball(0.5), ball);

      for (let i = 0; i < 120; i++) {
        physics.world.step();
      }
      expect(ball.translation().y).toBeGreaterThan(0.3);
      expect(ball.translation().y).toBeLessThan(0.8);
    } finally {
      physics.dispose();
    }

    // Standalone heightfield (attachFixedBody: false) with non-zero origin
    const rawWorld = createWorld3D();
    try {
      const standalone = createHeightfieldCollider3D(
        rawWorld,
        {
          rows: 2,
          cols: 2,
          heights: [2, 2, 2, 2],
          scale: { x: 10, y: 1, z: 10 },
          origin: { x: 0, y: 3, z: 0 },
        },
        { attachFixedBody: false },
      );
      expect(standalone.body).toBeNull();
      expect(standalone.bodyHandle).toBeNull();
      expect(standalone.collider.translation().y).toBeCloseTo(3, 4);
    } finally {
      rawWorld.free();
    }

    // Validation errors on bad heightfield dimensions
    const badWorld = createWorld3D();
    try {
      expect(() =>
        createHeightfieldCollider3D(badWorld, {
          rows: 1,
          cols: 2,
          heights: [0, 0],
          scale: { x: 10, y: 1, z: 10 },
        }),
      ).toThrow(RangeError);
      expect(() =>
        createHeightfieldCollider3D(badWorld, {
          rows: 2,
          cols: 2,
          heights: [0, 0, 0],
          scale: { x: 10, y: 1, z: 10 },
        }),
      ).toThrow(RangeError);
    } finally {
      badWorld.free();
    }
  });

  it('matches createHeightfieldCollider3D Rapier raycasts 1:1 with createHeightfieldMesh3D.sampleHeight on non-square asymmetric saddle quads', async () => {
    await initPhysics3D();

    // Non-square asymmetric saddle-quad terrain: rows=3 (Z), cols=5 (X), unequal scale, non-zero origin
    const rows = 3;
    const cols = 5;
    const heights = new Float32Array([
      // Strongly non-planar saddle quads so any wrong diagonal split or row/col transpose fails immediately
      0.0, 4.0, 1.0, 5.0, 0.5,
      3.5, 0.2, 6.0, 0.8, 4.2,
      0.4, 5.5, 1.2, 4.8, 0.0,
    ]);
    const scale = { x: 40, y: 1.5, z: 20 };
    const origin = { x: 10, y: 5, z: -7 };

    const terrainData: HeightfieldData = {
      rows,
      cols,
      heights,
      scale,
      origin,
    };

    const meshBuilt = createHeightfieldMesh3D(terrainData);
    const physics = createPhysicsWorld3DService({
      gravity: DEFAULT_GRAVITY_3D,
      timestep: 1 / 60,
    });
    try {
      createHeightfieldCollider3D(physics, terrainData, { entityId: 77 });
      physics.syncBroadPhase();

      const minX = origin.x - scale.x * 0.5;
      const minZ = origin.z - scale.z * 0.5;
      const cellW = scale.x / (cols - 1);
      const cellD = scale.z / (rows - 1);

      // 1. Check all 15 vertices (inset tiny epsilon on outer edges so rays never miss boundary)
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const epsX = c === 0 ? 1e-4 : c === cols - 1 ? -1e-4 : 0;
          const epsZ = r === 0 ? 1e-4 : r === rows - 1 ? -1e-4 : 0;
          const wx = minX + c * cellW + epsX;
          const wz = minZ + r * cellD + epsZ;

          const meshY = meshBuilt.sampleHeight(wx, wz);
          expect(meshY).not.toBeNull();
          const hit = raycastEntity3D(physics, {
            origin: { x: wx, y: 100, z: wz },
            dir: { x: 0, y: -1, z: 0 },
            maxToi: 200,
          });
          expect(hit).not.toBeNull();
          expect(Math.abs(hit!.point.y - meshY!)).toBeLessThan(1e-3);
        }
      }

      // 2. Check all 4 quadrant interior points per cell (tests BOTH triangles of every saddle quad: 32 points)
      const offsets: readonly (readonly [number, number])[] = [
        [0.25, 0.25], // lower triangle (fu + fv = 0.5 <= 1)
        [0.7, 0.15], // lower triangle (fu + fv = 0.85 <= 1)
        [0.75, 0.75], // upper triangle (fu + fv = 1.5 > 1)
        [0.85, 0.3], // upper triangle (fu + fv = 1.15 > 1)
      ];
      for (let r = 0; r < rows - 1; r++) {
        for (let c = 0; c < cols - 1; c++) {
          for (const [fu, fv] of offsets) {
            const wx = minX + (c + fu) * cellW;
            const wz = minZ + (r + fv) * cellD;
            const meshY = meshBuilt.sampleHeight(wx, wz);
            expect(meshY).not.toBeNull();
            const hit = raycastEntity3D(physics, {
              origin: { x: wx, y: 100, z: wz },
              dir: { x: 0, y: -1, z: 0 },
              maxToi: 200,
            });
            expect(hit).not.toBeNull();
            expect(Math.abs(hit!.point.y - meshY!)).toBeLessThan(1e-3);
          }
        }
      }
    } finally {
      physics.dispose();
      meshBuilt.mesh.destroy({ children: true, geometry: true, material: true });
    }
  });

  it('preserves timestep, lengthUnit, and numSolverIterations across PhysicsWorld2D & 3D restoreSnapshot', async () => {
    await Promise.all([initPhysics2D(), initPhysics3D()]);

    const svc2 = createPhysicsWorld2DService({
      gravity: { x: 0, y: -15 },
      timestep: 1 / 120,
      lengthUnit: 32,
      numSolverIterations: 9,
      numInternalPgsIterations: 3,
      maxCcdSubsteps: 4,
    });
    const svc3 = createPhysicsWorld3DService({
      gravity: { x: 0, y: -15, z: 0 },
      timestep: 1 / 90,
      lengthUnit: 4,
      numSolverIterations: 7,
      numInternalPgsIterations: 2,
      maxCcdSubsteps: 3,
    });

    try {
      const snap2 = svc2.captureSnapshot();
      svc2.world.step();
      const restored2 = svc2.restoreSnapshot(snap2);
      expect(restored2.ok).toBe(true);
      expect(svc2.world.timestep).toBeCloseTo(1 / 120, 6);
      expect(svc2.world.lengthUnit).toBeCloseTo(32, 5);
      expect(svc2.world.numSolverIterations).toBe(9);
      expect(svc2.world.numInternalPgsIterations).toBe(3);
      expect(svc2.world.maxCcdSubsteps).toBe(4);

      const snap3 = svc3.captureSnapshot();
      svc3.world.step();
      const restored3 = svc3.restoreSnapshot(snap3);
      expect(restored3.ok).toBe(true);
      expect(svc3.world.timestep).toBeCloseTo(1 / 90, 6);
      expect(svc3.world.lengthUnit).toBeCloseTo(4, 5);
      expect(svc3.world.numSolverIterations).toBe(7);
      expect(svc3.world.numInternalPgsIterations).toBe(2);
      expect(svc3.world.maxCcdSubsteps).toBe(3);
    } finally {
      svc2.dispose();
      svc3.dispose();
    }
  });
});
