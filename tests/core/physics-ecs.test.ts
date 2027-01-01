import { beforeAll, describe, expect, it, vi } from 'vitest';

import {
  Checkpoint,
  Clock,
  Command,
  Descriptor,
  Events,
  Inspector,
  QUAT_IDENTITY,
  Query,
  Schema,
  Snapshot,
  TRANSFORM_2D_IDENTITY,
  TRANSFORM_3D_IDENTITY,
  createBroughtClock,
  createTransform2DFragment,
  createTransform3DFragment,
  quatAngleBetween,
  quatFromAxisAngle,
  quatFromEulerY,
  type Transform2DData,
  type Transform3DData,
} from '../../src/core/index';
import {
  DEFAULT_GRAVITY_2D,
  VELOCITY_2D_ZERO,
  collider2DSchema,
  createPhysics2DFragment,
  createPhysics2DSyncSystems,
  createPhysicsWorld2DService,
  createRewindablePhysics2D,
  defineCollisionLayers as defineCollisionLayers2D,
  initPhysics2D,
  moveCharacter2D,
  overlapEntities2D,
  raycastAllEntities2D,
  raycastEntity2D,
  rebuildPhysicsWorld2D,
  rigidBody2DSchema,
  velocity2DSchema,
  type PhysicsWorld2DService,
  type RewindablePhysics2D,
} from '../../src/physics2d/index';
import {
  DEFAULT_GRAVITY_3D,
  VELOCITY_3D_ZERO,
  collider3DSchema,
  createHeightfieldCollider3D,
  createPhysics3DFragment,
  createPhysics3DSyncSystems,
  createPhysicsWorld3DService,
  createRewindablePhysics3D,
  defineCollisionLayers as defineCollisionLayers3D,
  initPhysics3D,
  moveCharacter3D,
  overlapEntities3D,
  raycastAllEntities3D,
  raycastEntity3D,
  rebuildPhysicsWorld3D,
  rigidBody3DSchema,
  velocity3DSchema,
  type PhysicsWorld3DService,
  type RewindablePhysics3D,
} from '../../src/physics3d/index';
import { assertDeterministicRun } from '../../src/testing/index';

beforeAll(async () => {
  await Promise.all([initPhysics2D(), initPhysics3D()]);
});

describe('brought/physics2d & brought/physics3d — Rapier <-> ECS integration', () => {
  it('validates 2D & 3D Zod 4 physics schemas and binds both fragments together without key/name collision', () => {
    expect(
      rigidBody2DSchema.parse({
        type: 'dynamic',
        linearDamping: 0.2,
        angularDamping: 0.1,
        gravityScale: 1.5,
        lockRotations: true,
        ccd: true,
      }),
    ).toMatchObject({ type: 'dynamic', lockRotations: true, ccd: true });
    expect(
      rigidBody2DSchema.safeParse({ type: 'dynamic', linearDamping: -1 })
        .success,
    ).toBe(false);

    expect(
      collider2DSchema.parse({
        shape: { kind: 'capsule', halfHeight: 0.5, radius: 0.25 },
        friction: 0.4,
        restitution: 0.1,
        density: 1.0,
        sensor: false,
        activeEvents: 'all',
        offset: { x: 0, y: 0.1 },
      }),
    ).toBeDefined();
    expect(
      collider2DSchema.safeParse({
        shape: { kind: 'ball', radius: 0 },
      }).success,
    ).toBe(false);
    expect(velocity2DSchema.parse(VELOCITY_2D_ZERO)).toEqual(VELOCITY_2D_ZERO);

    expect(
      rigidBody3DSchema.parse({
        type: 'kinematicPosition',
        ccd: true,
        enabledRotations: { x: false, y: true, z: false },
      }),
    ).toBeDefined();
    expect(
      collider3DSchema.parse({
        shape: { kind: 'cylinder', halfHeight: 1, radius: 0.4 },
        sensor: true,
        offset: { x: 0, y: 1, z: 0 },
      }),
    ).toBeDefined();
    expect(velocity3DSchema.parse(VELOCITY_3D_ZERO)).toEqual(VELOCITY_3D_ZERO);

    // Mixed 2D + 3D binding compiles & binds with zero collisions
    const Root = Schema.defineRoot('MixedPhysics');
    const t2d = createTransform2DFragment('MixedPhysics');
    const t3d = createTransform3DFragment('MixedPhysics');
    const p2d = createPhysics2DFragment(Root, 'MixedPhysics');
    const p3d = createPhysics3DFragment(Root, 'MixedPhysics');
    const MixedGame = Schema.bind(t2d, t3d, p2d, p3d, Root);

    expect(MixedGame.schema.components.RigidBody2D.name).toBe(
      'MixedPhysics/RigidBody2D',
    );
    expect(MixedGame.schema.components.RigidBody3D.name).toBe(
      'MixedPhysics/RigidBody3D',
    );
    expect(MixedGame.schema.events.CollisionStarted2D.name).toBe(
      'MixedPhysics/CollisionStarted2D',
    );
    expect(MixedGame.schema.events.CollisionStarted3D.name).toBe(
      'MixedPhysics/CollisionStarted3D',
    );
  });

  it('2D ECS: spawns, steps, tracks PreviousTransform, emits Collision/Sensor/ContactForce events with Entity.Handle, and despawns cleanly with zero WASM leaks', () => {
    const Root = Schema.defineRoot('Phys2DTest');
    const clock = createBroughtClock(60, 'Phys2DTest/Time');
    const t2d = createTransform2DFragment('Phys2DTest');
    const phys = createPhysics2DFragment(Root, 'Phys2DTest');
    const Kind = Descriptor.TransientComponent<string>()('Phys2DTest/Kind');
    const DespawnMe = Descriptor.Tag('Phys2DTest/DespawnMe');

    const Extra = Schema.fragment({
      components: { Kind, DespawnMe },
      resources: { Time: clock.Time },
    });

    const Game = Schema.bind(t2d, phys, Extra, Root);
    const PhysicsSvc = Descriptor.Service<PhysicsWorld2DService>()(
      'Phys2DTest/Physics',
    );

    const physicsSystems = createPhysics2DSyncSystems(Game, {
      prefix: 'Phys2DTest/Physics',
      physics: PhysicsSvc,
      transform: t2d.Transform,
      previousTransform: t2d.PreviousTransform,
      fragment: phys,
    });

    const SpawnScene = Game.System(
      'Phys2DTest/SpawnScene',
      {
        commands: Command.allow(
          Command.spawns(
            t2d.Transform,
            t2d.PreviousTransform,
            phys.RigidBody,
            phys.Collider,
            phys.Velocity,
            Kind,
          ),
        ),
      },
      ({ commands }) => {
        // Entity 1: Fixed floor at y = 0 (top at y = 0.5)
        commands.spawn(
          Game.Command.spawn(
            [t2d.Transform, { ...TRANSFORM_2D_IDENTITY, x: 0, y: 0 }],
            [t2d.PreviousTransform, { ...TRANSFORM_2D_IDENTITY, x: 0, y: 0 }],
            [phys.RigidBody, { type: 'fixed' }],
            [
              phys.Collider,
              {
                shape: { kind: 'cuboid', hx: 20, hy: 0.5 },
                restitution: 0.2,
                activeEvents: 'all',
                contactForceEventThreshold: 0,
              },
            ],
            [Kind, 'floor'],
          ),
        );

        // Entity 2: Fixed mid-air sensor trigger at y = 3.5 (height 1.0)
        commands.spawn(
          Game.Command.spawn(
            [t2d.Transform, { ...TRANSFORM_2D_IDENTITY, x: 0, y: 3.5 }],
            [t2d.PreviousTransform, { ...TRANSFORM_2D_IDENTITY, x: 0, y: 3.5 }],
            [phys.RigidBody, { type: 'fixed' }],
            [
              phys.Collider,
              {
                shape: { kind: 'cuboid', hx: 5, hy: 0.5 },
                sensor: true,
              },
            ],
            [Kind, 'sensor'],
          ),
        );

        // Entity 3: Dynamic ball starting above sensor at y = 6.0
        commands.spawn(
          Game.Command.spawn(
            [t2d.Transform, { ...TRANSFORM_2D_IDENTITY, x: 0, y: 6.0 }],
            [t2d.PreviousTransform, { ...TRANSFORM_2D_IDENTITY, x: 0, y: 6.0 }],
            [phys.RigidBody, { type: 'dynamic', linearDamping: 0.05 }],
            [
              phys.Collider,
              {
                shape: { kind: 'ball', radius: 0.5 },
                restitution: 0.1,
                activeEvents: 'all',
                contactForceEventThreshold: 0,
              },
            ],
            [phys.Velocity, { x: 0, y: 0, angular: 0 }],
            [Kind, 'ball'],
          ),
        );

        // Entity 4: KinematicPosition platform moving horizontally
        commands.spawn(
          Game.Command.spawn(
            [t2d.Transform, { ...TRANSFORM_2D_IDENTITY, x: 10, y: 10 }],
            [
              t2d.PreviousTransform,
              { ...TRANSFORM_2D_IDENTITY, x: 10, y: 10 },
            ],
            [phys.RigidBody, { type: 'kinematicPosition' }],
            [
              phys.Collider,
              { shape: { kind: 'cuboid', hx: 1, hy: 0.25 } },
            ],
            [Kind, 'platform'],
          ),
        );
      },
    );

    const MoveKinematic = Game.System(
      'Phys2DTest/MoveKinematic',
      {
        queries: {
          platforms: Game.Query({
            selection: {
              transform: Game.Query.write(t2d.Transform),
              kind: Game.Query.read(Kind),
            },
          }),
        },
      },
      ({ queries }) => {
        queries.platforms.eachById((batch, i) => {
          if (batch.kind[i] !== 'platform') {
            return;
          }
          const cur = batch.transform[i]!;
          batch.transform[i] = { ...cur, x: cur.x + 0.1 };
        });
      },
    );

    // System resolving Entity.Handle directly through a Ritmo query!
    const resolvedCollisionKinds: string[] = [];
    const ReadCollisionHandles = Game.System(
      'Phys2DTest/ReadCollisionHandles',
      {
        queries: {
          kinds: Game.Query({
            selection: { kind: Game.Query.read(Kind) },
          }),
        },
        events: {
          started: Game.System.readEvent(phys.CollisionStarted),
        },
      },
      ({ queries, events }) => {
        for (const ev of events.started.all()) {
          const a = queries.kinds.get(ev.entityA);
          const b = queries.kinds.get(ev.entityB);
          if (a.ok && b.ok) {
            resolvedCollisionKinds.push(
              `${queries.kinds.read(a.value, 'kind')}:${queries.kinds.read(b.value, 'kind')}`,
            );
          }
        }
      },
    );

    const DespawnAll = Game.System(
      'Phys2DTest/DespawnAll',
      {
        queries: {
          all: Game.Query({
            selection: { transform: Game.Query.read(t2d.Transform) },
          }),
        },
        commands: Command.allow(Command.despawns(t2d.Transform)),
      },
      ({ queries, commands }) => {
        queries.all.eachById((batch, i) => {
          commands.despawn(batch.entities[i]!);
        });
      },
    );

    const ReadState = Game.Inspector(
      'Phys2DTest/ReadState',
      {
        queries: {
          items: Game.Query({
            selection: {
              transform: Game.Query.read(t2d.Transform),
              prev: Game.Query.read(t2d.PreviousTransform),
              kind: Game.Query.read(Kind),
              velocity: Game.Query.optional(phys.Velocity),
            },
          }),
        },
      },
      ({ queries }) => Query.rows(queries.items),
    );

    const physicsService = createPhysicsWorld2DService({
      gravity: DEFAULT_GRAVITY_2D,
      timestep: clock.step,
    });

    try {
      const made = Game.Runtime.make({
        services: Game.Runtime.services(
          Game.Runtime.service(PhysicsSvc, physicsService),
        ),
        resources: { Time: clock.start() },
      });
      expect(made.ok).toBe(true);
      if (!made.ok) return;
      const runtime = made.value;

      const collisionStartedReader = Events.reader(
        runtime,
        phys.CollisionStarted,
      );
      const sensorEnteredReader = Events.reader(runtime, phys.SensorEntered);
      const sensorExitedReader = Events.reader(runtime, phys.SensorExited);
      const contactForceReader = Events.reader(runtime, phys.ContactForce);

      const setup = Game.Schedule(SpawnScene, Game.Schedule.applyDeferred());
      const tickSchedule = Game.Schedule(
        Clock.system(Game, {
          name: 'Phys2DTest/AdvanceClock',
          resource: clock.Time,
        }),
        MoveKinematic,
        physicsSystems.schedule,
        ReadCollisionHandles,
      );

      expect(runtime.tick(setup).ok).toBe(true);

      const allCollisionStarted: unknown[] = [];
      const allSensorEntered: { sensorId: number; otherId: number }[] = [];
      const allSensorExited: { sensorId: number; otherId: number }[] = [];
      const allContactForces: { totalForceMagnitude: number }[] = [];

      for (let i = 0; i < 90; i++) {
        expect(runtime.tick(tickSchedule).ok).toBe(true);
        for (const rec of collisionStartedReader.take()) {
          allCollisionStarted.push(rec.value);
        }
        for (const rec of sensorEnteredReader.take()) {
          allSensorEntered.push({
            sensorId: rec.value.sensorId,
            otherId: rec.value.otherId,
          });
        }
        for (const rec of sensorExitedReader.take()) {
          allSensorExited.push({
            sensorId: rec.value.sensorId,
            otherId: rec.value.otherId,
          });
        }
        for (const rec of contactForceReader.take()) {
          allContactForces.push({
            totalForceMagnitude: rec.value.totalForceMagnitude,
          });
        }
      }

      // Check spawned Rapier counts
      expect(physicsService.world.bodies.len()).toBe(4);
      expect(physicsService.world.colliders.len()).toBe(4);

      // Ball fell through the sensor (entered & exited) and landed on the floor
      const rows = Inspector.run(runtime, ReadState);
      const ball = rows.find((r) => r.values.kind === 'ball')!;
      const platform = rows.find((r) => r.values.kind === 'platform')!;
      const sensor = rows.find((r) => r.values.kind === 'sensor')!;
      const floor = rows.find((r) => r.values.kind === 'floor')!;

      expect(ball.values.transform.y).toBeGreaterThan(0.8);
      expect(ball.values.transform.y).toBeLessThan(1.3);
      expect(ball.values.velocity).toBeDefined();

      // Kinematic platform moved steadily across 90 ticks (10 + 90 * 0.1 = 19)
      expect(platform.values.transform.x).toBeCloseTo(19, 2);
      expect(platform.values.prev.x).toBeCloseTo(18.9, 2);

      // Verify sensor entered & exited fired with sensorId === sensor.id and otherId === ball.id
      expect(allSensorEntered.length).toBeGreaterThanOrEqual(1);
      expect(allSensorEntered[0]).toEqual({
        sensorId: sensor.id,
        otherId: ball.id,
      });
      expect(allSensorExited.length).toBeGreaterThanOrEqual(1);
      expect(allSensorExited[0]).toEqual({
        sensorId: sensor.id,
        otherId: ball.id,
      });

      // Verify solid collision started + Entity.Handle lookup via queries.kinds.get(...)
      expect(allCollisionStarted.length).toBeGreaterThanOrEqual(1);
      expect(resolvedCollisionKinds).toContain('floor:ball');
      expect(floor.id).toBeLessThan(ball.id);

      // Verify contact force event fired with positive force magnitude
      expect(allContactForces.length).toBeGreaterThanOrEqual(1);
      expect(allContactForces[0]!.totalForceMagnitude).toBeGreaterThan(0);

      // Now despawn all entities and tick cleanup -> Rapier bodies & colliders drop cleanly to 0!
      const teardown = Game.Schedule(
        DespawnAll,
        Game.Schedule.applyDeferred(),
        physicsSystems.schedule,
      );
      expect(runtime.tick(teardown).ok).toBe(true);
      expect(physicsService.world.bodies.len()).toBe(0);
      expect(physicsService.world.colliders.len()).toBe(0);
      expect(physicsService.entityToBody.size).toBe(0);
      expect(physicsService.bodyToEntity.size).toBe(0);
      expect(physicsService.entityToCollider.size).toBe(0);
      expect(physicsService.colliderToEntity.size).toBe(0);
    } finally {
      physicsService.dispose();
    }
    expect(physicsService.isDisposed).toBe(true);
  });

  it('2D ECS queries & character controller: raycastEntity2D, raycastAllEntities2D (toi then entityId sort), overlapEntities2D (entityId sort), and moveCharacter2D', () => {
    const layers = defineCollisionLayers2D(['world', 'target', 'player']);
    const Root = Schema.defineRoot('Query2D');
    const t2d = createTransform2DFragment('Query2D');
    const phys = createPhysics2DFragment(Root, 'Query2D');
    const Game = Schema.bind(t2d, phys, Root);
    const PhysicsSvc = Descriptor.Service<PhysicsWorld2DService>()(
      'Query2D/Physics',
    );
    const physicsSystems = createPhysics2DSyncSystems(Game, {
      physics: PhysicsSvc,
      transform: t2d.Transform,
      fragment: phys,
    });

    const Spawn = Game.System(
      'Query2D/Spawn',
      {
        commands: Command.allow(
          Command.spawns(t2d.Transform, phys.RigidBody, phys.Collider),
        ),
      },
      ({ commands }) => {
        // Entity 1: overlapping target A at x=5, y=0 (same TOI as Entity 2!)
        commands.spawn(
          Game.Command.spawn(
            [t2d.Transform, { ...TRANSFORM_2D_IDENTITY, x: 5, y: 0 }],
            [phys.RigidBody, { type: 'fixed' }],
            [
              phys.Collider,
              {
                shape: { kind: 'cuboid', hx: 1, hy: 1 },
                collisionGroups: layers.group('target', 'all'),
              },
            ],
          ),
        );
        // Entity 2: overlapping target B at x=5, y=0 (exact same position -> tie on toi)
        commands.spawn(
          Game.Command.spawn(
            [t2d.Transform, { ...TRANSFORM_2D_IDENTITY, x: 5, y: 0 }],
            [phys.RigidBody, { type: 'fixed' }],
            [
              phys.Collider,
              {
                shape: { kind: 'cuboid', hx: 1, hy: 1 },
                collisionGroups: layers.group('target', 'all'),
              },
            ],
          ),
        );
        // Entity 3: farther target C at x=10, y=0
        commands.spawn(
          Game.Command.spawn(
            [t2d.Transform, { ...TRANSFORM_2D_IDENTITY, x: 10, y: 0 }],
            [phys.RigidBody, { type: 'fixed' }],
            [
              phys.Collider,
              {
                shape: { kind: 'cuboid', hx: 1, hy: 1 },
                collisionGroups: layers.group('target', 'all'),
              },
            ],
          ),
        );
        // Entity 4: floor for character controller at y = -10
        commands.spawn(
          Game.Command.spawn(
            [t2d.Transform, { ...TRANSFORM_2D_IDENTITY, x: 0, y: -10 }],
            [phys.RigidBody, { type: 'fixed' }],
            [
              phys.Collider,
              {
                shape: { kind: 'cuboid', hx: 20, hy: 0.5 },
                collisionGroups: layers.group('world', 'all'),
              },
            ],
          ),
        );
        // Entity 5: wall blocking character at x = 2, y = -8.5
        commands.spawn(
          Game.Command.spawn(
            [t2d.Transform, { ...TRANSFORM_2D_IDENTITY, x: 2, y: -8.5 }],
            [phys.RigidBody, { type: 'fixed' }],
            [
              phys.Collider,
              {
                shape: { kind: 'cuboid', hx: 0.5, hy: 2 },
                collisionGroups: layers.group('world', 'all'),
              },
            ],
          ),
        );
        // Entity 6: kinematic player character standing on floor at x = 0, y = -8.9
        commands.spawn(
          Game.Command.spawn(
            [t2d.Transform, { ...TRANSFORM_2D_IDENTITY, x: 0, y: -8.9 }],
            [phys.RigidBody, { type: 'kinematicPosition' }],
            [
              phys.Collider,
              {
                shape: { kind: 'cuboid', hx: 0.5, hy: 0.5 },
                collisionGroups: layers.group('player', 'world'),
              },
            ],
          ),
        );
      },
    );

    const physicsService = createPhysicsWorld2DService({
      gravity: { x: 0, y: 0 },
    });

    try {
      const made = Game.Runtime.make({
        services: Game.Runtime.services(
          Game.Runtime.service(PhysicsSvc, physicsService),
        ),
      });
      expect(made.ok).toBe(true);
      if (!made.ok) return;
      const runtime = made.value;

      expect(
        runtime.tick(
          Game.Schedule(
            Spawn,
            Game.Schedule.applyDeferred(),
            physicsSystems.schedule,
          ),
        ).ok,
      ).toBe(true);

      // Raycast from (0, 0) along +X hits Entity 1 & 2 at toi=4 (sorted by entityId: 1 then 2), then Entity 3 at toi=9
      const allHits = raycastAllEntities2D(physicsService, {
        origin: { x: 0, y: 0 },
        dir: { x: 1, y: 0 },
        maxToi: 20,
        filterGroups: layers.group('player', 'target'),
      });
      expect(allHits.map((h) => h.entityId)).toEqual([1, 2, 3]);
      expect(allHits[0]!.toi).toBeCloseTo(4, 3);
      expect(allHits[1]!.toi).toBeCloseTo(4, 3);
      expect(allHits[2]!.toi).toBeCloseTo(9, 3);

      // Closest hit breaks ties deterministically to Entity 1
      const firstHit = raycastEntity2D(physicsService, {
        origin: { x: 0, y: 0 },
        dir: { x: 1, y: 0 },
        maxToi: 20,
        filterGroups: layers.group('player', 'target'),
      });
      expect(firstHit?.entityId).toBe(1);

      // Excluding Entity 1 returns Entity 2 first
      const excluding1 = raycastEntity2D(physicsService, {
        origin: { x: 0, y: 0 },
        dir: { x: 1, y: 0 },
        maxToi: 20,
        excludeEntityId: 1,
      });
      expect(excluding1?.entityId).toBe(2);

      // Overlap shape at (6, 0) radius 5 hits entities 1, 2, 3 in strictly ascending entityId order
      const overlapped = overlapEntities2D(physicsService, {
        position: { x: 6, y: 0 },
        shape: { kind: 'ball', radius: 5 },
      });
      expect(overlapped).toEqual([1, 2, 3]);

      // Move character (Entity 6) right and slightly down -> blocked by wall at x=2 (left face at x=1.5) and grounded on floor!
      const move = moveCharacter2D(physicsService, 6, {
        desiredTranslation: { x: 5, y: -0.2 },
        config: {
          offset: 0.01,
          up: { x: 0, y: 1 },
          slideEnabled: true,
        },
        filterGroups: layers.group('player', 'world'),
      });
      expect(move.grounded).toBe(true);
      // Character half-width is 0.5, wall left face is at x=1.5 -> character center stops <= ~1.0
      expect(move.nextPosition.x).toBeGreaterThan(0.5);
      expect(move.nextPosition.x).toBeLessThan(1.05);
      expect(move.collisions.length).toBeGreaterThanOrEqual(1);
      expect(move.collisions.some((c) => c.entityId === 5 || c.entityId === 4)).toBe(true);
    } finally {
      physicsService.dispose();
    }
  });

  it('2D rollback & post-Snapshot.restore: frees replaced WASM World on rewind, preserves handle maps & character controllers, and rebuilds cleanly after Snapshot.restore', () => {
    const Root = Schema.defineRoot('Rollback2D');
    const clock = createBroughtClock(60, 'Rollback2D/Time');
    const t2d = createTransform2DFragment('Rollback2D');
    const phys = createPhysics2DFragment(Root, 'Rollback2D');
    const Core = Schema.fragment({ resources: { Time: clock.Time } });
    const Game = Schema.bind(t2d, phys, Core, Root);

    const PhysicsSvc = Descriptor.Service<RewindablePhysics2D>()(
      'Rollback2D/Physics',
    );
    const physicsSystems = createPhysics2DSyncSystems(Game, {
      prefix: 'Rollback2D/Phys',
      physics: PhysicsSvc,
      transform: t2d.Transform,
      previousTransform: t2d.PreviousTransform,
      fragment: phys,
    });

    const Spawn = Game.System(
      'Rollback2D/Spawn',
      {
        commands: Command.allow(
          Command.spawns(
            t2d.Transform,
            t2d.PreviousTransform,
            phys.RigidBody,
            phys.Collider,
            phys.Velocity,
          ),
        ),
      },
      ({ commands }) => {
        // Entity 1: fixed floor
        commands.spawn(
          Game.Command.spawn(
            [t2d.Transform, { ...TRANSFORM_2D_IDENTITY, x: 0, y: 0 }],
            [t2d.PreviousTransform, { ...TRANSFORM_2D_IDENTITY, x: 0, y: 0 }],
            [phys.RigidBody, { type: 'fixed' }],
            [phys.Collider, { shape: { kind: 'cuboid', hx: 30, hy: 0.5 } }],
          ),
        );
        // Entity 2: dynamic ball
        commands.spawn(
          Game.Command.spawn(
            [t2d.Transform, { ...TRANSFORM_2D_IDENTITY, x: 0, y: 10 }],
            [t2d.PreviousTransform, { ...TRANSFORM_2D_IDENTITY, x: 0, y: 10 }],
            [phys.RigidBody, { type: 'dynamic' }],
            [
              phys.Collider,
              { shape: { kind: 'ball', radius: 0.5 }, restitution: 0.3 },
            ],
            [phys.Velocity, { x: 1.5, y: 0, angular: 0 }],
          ),
        );
        // Entity 3: kinematic character
        commands.spawn(
          Game.Command.spawn(
            [t2d.Transform, { ...TRANSFORM_2D_IDENTITY, x: -5, y: 1.1 }],
            [
              t2d.PreviousTransform,
              { ...TRANSFORM_2D_IDENTITY, x: -5, y: 1.1 },
            ],
            [phys.RigidBody, { type: 'kinematicPosition' }],
            [phys.Collider, { shape: { kind: 'cuboid', hx: 0.4, hy: 0.5 } }],
          ),
        );
      },
    );

    const simulate = Game.Schedule(
      Clock.system(Game, {
        name: 'Rollback2D/AdvanceClock',
        resource: clock.Time,
      }),
      physicsSystems.schedule,
    );

    const service = createPhysicsWorld2DService({
      gravity: DEFAULT_GRAVITY_2D,
      timestep: clock.step,
    });
    const rewindable = createRewindablePhysics2D(service);

    try {
      const made = Game.Runtime.make({
        services: Game.Runtime.services(
          Game.Runtime.service(PhysicsSvc, rewindable),
        ),
        resources: { Time: clock.start() },
      });
      expect(made.ok).toBe(true);
      if (!made.ok) return;
      const runtime = made.value;

      const checkpoints = Checkpoint.make(runtime, { window: 32 });

      expect(
        runtime.tick(Game.Schedule(Spawn, Game.Schedule.applyDeferred())).ok,
      ).toBe(true);
      // Run 10 ticks so entities exist in Rapier
      for (let i = 0; i < 10; i++) {
        expect(runtime.tick(simulate).ok).toBe(true);
      }

      // Attach a tracked character controller to Entity 3 before checkpointing
      const moveBefore = moveCharacter2D(rewindable, 3, {
        desiredTranslation: { x: 0.2, y: -0.2 },
        config: {
          offset: 0.02,
          slideEnabled: true,
          snapToGroundDistance: 0.3,
        },
        applyToBody: false,
      });
      expect(moveBefore.grounded).toBe(true);
      expect(service.world.characterControllers.size).toBe(1);

      // Take checkpoint at tick 10 AND JSON save snapshot at tick 10
      const cp10 = checkpoints.take(simulate);
      const savedAt10 = Snapshot.save(runtime);
      expect(savedAt10.ok).toBe(true);
      if (!savedAt10.ok) return;
      const savedJsonAt10 = JSON.stringify(savedAt10.value);

      // Advance 20 more ticks (to tick 30)
      for (let i = 0; i < 20; i++) {
        expect(runtime.tick(simulate).ok).toBe(true);
      }
      const checksumAt30First = Snapshot.checksum(runtime);
      expect(checksumAt30First.ok).toBe(true);
      if (!checksumAt30First.ok) return;

      // Spy on old World.free() before rewinding!
      const worldBeforeRewind = service.world;
      const freeSpy = vi.spyOn(worldBeforeRewind, 'free');

      const rewound1 = checkpoints.rewind(cp10);
      expect(rewound1.ok).toBe(true);
      // Verify old WASM World was explicitly freed (zero WASM memory leak!)
      expect(freeSpy).toHaveBeenCalledTimes(1);
      expect(service.world).not.toBe(worldBeforeRewind);
      // Verify handle maps & character controller were preserved/reconstructed!
      expect(service.entityToBody.size).toBe(3);
      expect(service.entityToCollider.size).toBe(3);
      expect(service.world.characterControllers.size).toBe(1);
      expect(service.characterControllerConfigs.get(3)?.snapToGroundDistance).toBe(
        0.3,
      );

      // Re-simulate ticks 10..30 -> must match bit-for-bit!
      for (let i = 0; i < 20; i++) {
        expect(runtime.tick(simulate).ok).toBe(true);
      }
      const checksumAt30Second = Snapshot.checksum(runtime);
      expect(checksumAt30Second.ok).toBe(true);
      if (!checksumAt30Second.ok) return;
      expect(checksumAt30Second.value).toBe(checksumAt30First.value);

      // Rewind to the SAME checkpoint a SECOND time (verifying saved snapshot was not mutated!)
      const worldBeforeRewind2 = service.world;
      const freeSpy2 = vi.spyOn(worldBeforeRewind2, 'free');
      const rewound2 = checkpoints.rewind(cp10);
      expect(rewound2.ok).toBe(true);
      expect(freeSpy2).toHaveBeenCalledTimes(1);

      for (let i = 0; i < 20; i++) {
        expect(runtime.tick(simulate).ok).toBe(true);
      }
      const checksumAt30Third = Snapshot.checksum(runtime);
      expect(checksumAt30Third.ok).toBe(true);
      if (!checksumAt30Third.ok) return;
      expect(checksumAt30Third.value).toBe(checksumAt30First.value);

      // Verify corrupt snapshot fails safely without breaking the live world
      const corrupt = service.restoreSnapshot({
        worldBytes: new Uint8Array([9, 8, 7, 6]),
        entityToBody: [],
        entityToCollider: [],
        colliderSensors: [],
        characterControllerConfigs: [],
      });
      expect(corrupt.ok).toBe(false);
      if (!corrupt.ok) {
        expect(corrupt.error._tag).toBe('CorruptPhysicsSnapshot');
      }
      expect(service.world.bodies.len()).toBe(3);

      // Now test Snapshot.restore (JSON save load) + rebuildPhysicsWorld2D!
      const restoredSave = Snapshot.restore(runtime, JSON.parse(savedJsonAt10));
      expect(restoredSave.ok).toBe(true);

      const worldBeforeRebuild = service.world;
      const rebuildFreeSpy = vi.spyOn(worldBeforeRebuild, 'free');
      const rebuilt = rebuildPhysicsWorld2D({
        game: Game,
        runtime,
        physics: rewindable,
        transform: t2d.Transform,
        fragment: phys,
      });

      expect(rebuildFreeSpy).toHaveBeenCalledTimes(1);
      expect(rebuilt).toEqual({
        bodiesCreated: 3,
        collidersCreated: 3,
        controllersRestored: 1,
      });
      expect(service.world.bodies.len()).toBe(3);
      expect(service.world.colliders.len()).toBe(3);
      expect(service.world.characterControllers.size).toBe(1);

      // Raycast works immediately after rebuildPhysicsWorld2D (broadphase synced!)
      const hitAfterRebuild = raycastEntity2D(rewindable, {
        origin: { x: 0, y: 20 },
        dir: { x: 0, y: -1 },
        maxToi: 40,
      });
      expect(hitAfterRebuild?.entityId).toBe(2);

      // Stepping forward 20 ticks from JSON-rebuilt physics matches the tick-30 world closely
      for (let i = 0; i < 20; i++) {
        expect(runtime.tick(simulate).ok).toBe(true);
      }
      const ballBody = service.getBodyForEntity(2);
      expect(ballBody).not.toBeNull();
      expect(ballBody!.translation().y).toBeLessThan(10);
      expect(ballBody!.translation().x).toBeGreaterThan(0);
    } finally {
      service.dispose();
    }
  });

  it('3D ECS: full lifecycle, heightfield + dynamic drop, sensor & collision events, raycast/overlap, character controller, leak-free rollback, and post-Snapshot.restore rebuild', () => {
    const layers = defineCollisionLayers3D(['terrain', 'actor', 'sensor']);
    const Root = Schema.defineRoot('Phys3DTest');
    const clock = createBroughtClock(60, 'Phys3DTest/Time');
    const t3d = createTransform3DFragment('Phys3DTest');
    const phys = createPhysics3DFragment(Root, 'Phys3DTest');
    const Kind = Descriptor.TransientComponent<string>()('Phys3DTest/Kind');
    const Extra = Schema.fragment({
      components: { Kind },
      resources: { Time: clock.Time },
    });
    const Game = Schema.bind(t3d, phys, Extra, Root);
    const PhysicsSvc = Descriptor.Service<RewindablePhysics3D>()(
      'Phys3DTest/Physics',
    );
    const physicsSystems = createPhysics3DSyncSystems(Game, {
      prefix: 'Phys3DTest/Phys',
      physics: PhysicsSvc,
      transform: t3d.Transform,
      previousTransform: t3d.PreviousTransform,
      fragment: phys,
    });

    const Spawn = Game.System(
      'Phys3DTest/Spawn',
      {
        commands: Command.allow(
          Command.spawns(
            t3d.Transform,
            t3d.PreviousTransform,
            phys.RigidBody,
            phys.Collider,
            phys.Velocity,
            Kind,
          ),
        ),
      },
      ({ commands }) => {
        // Entity 1: Fixed floor slab at y = 0
        commands.spawn(
          Game.Command.spawn(
            [t3d.Transform, TRANSFORM_3D_IDENTITY],
            [t3d.PreviousTransform, TRANSFORM_3D_IDENTITY],
            [phys.RigidBody, { type: 'fixed' }],
            [
              phys.Collider,
              {
                shape: { kind: 'cuboid', hx: 20, hy: 0.5, hz: 20 },
                collisionGroups: layers.group('terrain', 'all'),
                activeEvents: 'all',
                contactForceEventThreshold: 0,
              },
            ],
            [Kind, 'floor'],
          ),
        );

        // Entity 2: Sensor box at (0, 3, 0)
        commands.spawn(
          Game.Command.spawn(
            [
              t3d.Transform,
              {
                position: { x: 0, y: 3, z: 0 },
                rotation: QUAT_IDENTITY,
                scale: { x: 1, y: 1, z: 1 },
              },
            ],
            [
              t3d.PreviousTransform,
              {
                position: { x: 0, y: 3, z: 0 },
                rotation: QUAT_IDENTITY,
                scale: { x: 1, y: 1, z: 1 },
              },
            ],
            [phys.RigidBody, { type: 'fixed' }],
            [
              phys.Collider,
              {
                shape: { kind: 'cuboid', hx: 4, hy: 0.5, hz: 4 },
                sensor: true,
                collisionGroups: layers.group('sensor', 'all'),
              },
            ],
            [Kind, 'sensor'],
          ),
        );

        // Entity 3: Dynamic cylinder falling from (0, 6, 0)
        commands.spawn(
          Game.Command.spawn(
            [
              t3d.Transform,
              {
                position: { x: 0, y: 6, z: 0 },
                rotation: QUAT_IDENTITY,
                scale: { x: 1, y: 1, z: 1 },
              },
            ],
            [
              t3d.PreviousTransform,
              {
                position: { x: 0, y: 6, z: 0 },
                rotation: QUAT_IDENTITY,
                scale: { x: 1, y: 1, z: 1 },
              },
            ],
            [phys.RigidBody, { type: 'dynamic', ccd: true }],
            [
              phys.Collider,
              {
                shape: { kind: 'cylinder', halfHeight: 0.5, radius: 0.4 },
                collisionGroups: layers.group('actor', 'all'),
                activeEvents: 'all',
                contactForceEventThreshold: 0,
              },
            ],
            [phys.Velocity, { linear: { x: 0, y: 0, z: 0 } }],
            [Kind, 'cylinder'],
          ),
        );

        // Entity 4: Kinematic character at (6, 1.5, 0)
        commands.spawn(
          Game.Command.spawn(
            [
              t3d.Transform,
              {
                position: { x: 6, y: 1.5, z: 0 },
                rotation: QUAT_IDENTITY,
                scale: { x: 1, y: 1, z: 1 },
              },
            ],
            [
              t3d.PreviousTransform,
              {
                position: { x: 6, y: 1.5, z: 0 },
                rotation: QUAT_IDENTITY,
                scale: { x: 1, y: 1, z: 1 },
              },
            ],
            [phys.RigidBody, { type: 'kinematicPosition' }],
            [
              phys.Collider,
              {
                shape: { kind: 'capsule', halfHeight: 0.5, radius: 0.35 },
                collisionGroups: layers.group('actor', 'terrain'),
              },
            ],
            [Kind, 'character'],
          ),
        );

        // Entity 5: Blocking wall in front of character at (8, 1.5, 0)
        commands.spawn(
          Game.Command.spawn(
            [
              t3d.Transform,
              {
                position: { x: 8, y: 1.5, z: 0 },
                rotation: QUAT_IDENTITY,
                scale: { x: 1, y: 1, z: 1 },
              },
            ],
            [
              t3d.PreviousTransform,
              {
                position: { x: 8, y: 1.5, z: 0 },
                rotation: QUAT_IDENTITY,
                scale: { x: 1, y: 1, z: 1 },
              },
            ],
            [phys.RigidBody, { type: 'fixed' }],
            [
              phys.Collider,
              {
                shape: { kind: 'cuboid', hx: 0.5, hy: 2, hz: 3 },
                collisionGroups: layers.group('terrain', 'all'),
              },
            ],
            [Kind, 'wall'],
          ),
        );
      },
    );

    const simulate = Game.Schedule(
      Clock.system(Game, {
        name: 'Phys3DTest/AdvanceClock',
        resource: clock.Time,
      }),
      physicsSystems.schedule,
    );

    const service = createPhysicsWorld3DService({
      gravity: DEFAULT_GRAVITY_3D,
      timestep: clock.step,
    });
    const rewindable = createRewindablePhysics3D(service);

    try {
      const made = Game.Runtime.make({
        services: Game.Runtime.services(
          Game.Runtime.service(PhysicsSvc, rewindable),
        ),
        resources: { Time: clock.start() },
      });
      expect(made.ok).toBe(true);
      if (!made.ok) return;
      const runtime = made.value;

      const checkpoints = Checkpoint.make(runtime, { window: 32 });
      const startedReader = Events.reader(runtime, phys.CollisionStarted);
      const sensorEnterReader = Events.reader(runtime, phys.SensorEntered);
      const sensorExitReader = Events.reader(runtime, phys.SensorExited);
      const forceReader = Events.reader(runtime, phys.ContactForce);

      expect(
        runtime.tick(Game.Schedule(Spawn, Game.Schedule.applyDeferred())).ok,
      ).toBe(true);

      // Step 10 ticks, attach 3D character controller & heightfield, then checkpoint!
      for (let i = 0; i < 10; i++) {
        expect(runtime.tick(simulate).ok).toBe(true);
      }

      // 3D character controller slides & grounds on floor while blocked by wall at x=8 (left face x=7.5)
      const move3d = moveCharacter3D(rewindable, 4, {
        desiredTranslation: { x: 4, y: -0.5, z: 0 },
        config: {
          offset: 0.02,
          up: { x: 0, y: 1, z: 0 },
          slideEnabled: true,
        },
        filterGroups: layers.group('actor', 'terrain'),
        applyToBody: false,
      });
      expect(move3d.grounded).toBe(true);
      expect(move3d.nextPosition.x).toBeLessThan(7.25);
      expect(move3d.collisions.some((c) => c.entityId === 5)).toBe(true);

      // Attach a heightfield terrain patch nearby at origin (30, 0, 0)
      createHeightfieldCollider3D(
        rewindable,
        {
          rows: 3,
          cols: 3,
          heights: [0, 0, 0, 0, 2, 0, 0, 0, 0],
          scale: { x: 10, y: 1, z: 10 },
          origin: { x: 30, y: 0, z: 0 },
        },
        { entityId: 500 },
      );
      service.syncBroadPhase();

      const hfRay = raycastEntity3D(rewindable, {
        origin: { x: 30, y: 10, z: 0 },
        dir: { x: 0, y: -1, z: 0 },
        maxToi: 20,
      });
      expect(hfRay?.entityId).toBe(500);
      expect(hfRay?.point.y).toBeCloseTo(2.0, 2);

      // Checkpoint at tick 10
      const cp10 = checkpoints.take(simulate);
      const savedAt10 = Snapshot.save(runtime);
      expect(savedAt10.ok).toBe(true);
      if (!savedAt10.ok) return;
      const savedJson = JSON.stringify(savedAt10.value);

      let startedCount = 0;
      let sensorEnterCount = 0;
      let sensorExitCount = 0;
      let forceCount = 0;

      for (let i = 0; i < 80; i++) {
        expect(runtime.tick(simulate).ok).toBe(true);
        startedCount += startedReader.take().length;
        sensorEnterCount += sensorEnterReader.take().length;
        sensorExitCount += sensorExitReader.take().length;
        forceCount += forceReader.take().length;
      }

      expect(startedCount).toBeGreaterThanOrEqual(1);
      expect(sensorEnterCount).toBeGreaterThanOrEqual(1);
      expect(sensorExitCount).toBeGreaterThanOrEqual(1);
      expect(forceCount).toBeGreaterThanOrEqual(1);

      // Raycast all downward at (0, 20, 0) hits sensor (Entity 2), cylinder (Entity 3), floor (Entity 1) sorted by toi!
      const rayHits3D = raycastAllEntities3D(rewindable, {
        origin: { x: 0, y: 20, z: 0 },
        dir: { x: 0, y: -1, z: 0 },
        maxToi: 30,
      });
      expect(rayHits3D.map((h) => h.entityId)).toEqual([2, 3, 1]);

      // Overlap sphere at (0, 1, 0) radius 4 hits floor (1), sensor (2), cylinder (3) sorted by entityId!
      const overlap3D = overlapEntities3D(rewindable, {
        position: { x: 0, y: 1, z: 0 },
        shape: { kind: 'ball', radius: 4 },
      });
      expect(overlap3D).toEqual([1, 2, 3]);

      const checksumAt90A = Snapshot.checksum(runtime);
      expect(checksumAt90A.ok).toBe(true);
      if (!checksumAt90A.ok) return;

      // Leak-free 3D rollback!
      const oldWorld3D = service.world;
      const freeSpy3D = vi.spyOn(oldWorld3D, 'free');
      const rewound = checkpoints.rewind(cp10);
      expect(rewound.ok).toBe(true);
      expect(freeSpy3D).toHaveBeenCalledTimes(1);
      expect(service.world).not.toBe(oldWorld3D);
      expect(service.world.characterControllers.size).toBe(1);

      for (let i = 0; i < 80; i++) {
        expect(runtime.tick(simulate).ok).toBe(true);
      }
      const checksumAt90B = Snapshot.checksum(runtime);
      expect(checksumAt90B.ok).toBe(true);
      if (!checksumAt90B.ok) return;
      expect(checksumAt90B.value).toBe(checksumAt90A.value);

      // Post-Snapshot.restore rebuild in 3D
      const restored = Snapshot.restore(runtime, JSON.parse(savedJson));
      expect(restored.ok).toBe(true);
      const rebuilt = rebuildPhysicsWorld3D({
        game: Game,
        runtime,
        physics: rewindable,
        transform: t3d.Transform,
        fragment: phys,
      });
      expect(rebuilt).toEqual({
        bodiesCreated: 5,
        collidersCreated: 5,
        controllersRestored: 1,
      });
      expect(service.world.bodies.len()).toBe(5);
      expect(service.world.colliders.len()).toBe(5);
    } finally {
      service.dispose();
    }
  });

  it('produces bit-identical multi-run checksums via assertDeterministicRun for both 2D and 3D ECS physics simulations', () => {
    // 2D Deterministic Multi-Run Verification
    const Root2D = Schema.defineRoot('Det2D');
    const clock2D = createBroughtClock(60, 'Det2D/Time');
    const t2d = createTransform2DFragment('Det2D');
    const phys2D = createPhysics2DFragment(Root2D, 'Det2D');
    const Core2D = Schema.fragment({ resources: { Time: clock2D.Time } });
    const Game2D = Schema.bind(t2d, phys2D, Core2D, Root2D);
    const PhysSvc2D = Descriptor.Service<PhysicsWorld2DService>()(
      'Det2D/Physics',
    );
    const sync2D = createPhysics2DSyncSystems(Game2D, {
      physics: PhysSvc2D,
      transform: t2d.Transform,
      previousTransform: t2d.PreviousTransform,
      fragment: phys2D,
    });
    const Spawn2D = Game2D.System(
      'Det2D/Spawn',
      {
        commands: Command.allow(
          Command.spawns(
            t2d.Transform,
            t2d.PreviousTransform,
            phys2D.RigidBody,
            phys2D.Collider,
            phys2D.Velocity,
          ),
        ),
      },
      ({ commands }) => {
        commands.spawn(
          Game2D.Command.spawn(
            [t2d.Transform, TRANSFORM_2D_IDENTITY],
            [t2d.PreviousTransform, TRANSFORM_2D_IDENTITY],
            [phys2D.RigidBody, { type: 'fixed' }],
            [phys2D.Collider, { shape: { kind: 'cuboid', hx: 20, hy: 0.5 } }],
          ),
        );
        for (let k = 0; k < 5; k++) {
          const initial: Transform2DData = {
            x: (k - 2) * 1.4,
            y: 4 + k * 1.5,
            rotation: k * 0.2,
            scaleX: 1,
            scaleY: 1,
          };
          commands.spawn(
            Game2D.Command.spawn(
              [t2d.Transform, initial],
              [t2d.PreviousTransform, initial],
              [phys2D.RigidBody, { type: 'dynamic', linearDamping: 0.05 }],
              [
                phys2D.Collider,
                { shape: { kind: 'ball', radius: 0.5 }, restitution: 0.4 },
              ],
              [phys2D.Velocity, { x: (k - 2) * 0.5, y: 0, angular: 0.2 }],
            ),
          );
        }
      },
    );
    const setup2D = Game2D.Schedule(Spawn2D, Game2D.Schedule.applyDeferred());
    const step2D = Game2D.Schedule(
      Clock.system(Game2D, { name: 'Det2D/Clock', resource: clock2D.Time }),
      sync2D.schedule,
    );

    const servicesToDispose2D: PhysicsWorld2DService[] = [];
    try {
      const report2D = assertDeterministicRun({
        createRuntime: () => {
          const svc = createPhysicsWorld2DService({
            gravity: DEFAULT_GRAVITY_2D,
            timestep: clock2D.step,
          });
          servicesToDispose2D.push(svc);
          const rt = Game2D.Runtime.make({
            services: Game2D.Runtime.services(
              Game2D.Runtime.service(PhysSvc2D, svc),
            ),
            resources: { Time: clock2D.start() },
          });
          if (!rt.ok) throw new Error('Runtime2D failed');
          rt.value.tick(setup2D);
          return rt.value;
        },
        ticks: 60,
        step: (rt) => rt.tick(step2D),
      });
      expect(report2D.deterministic).toBe(true);
      expect(report2D.checksumA).toBe(report2D.checksumB);
    } finally {
      for (const s of servicesToDispose2D) {
        s.dispose();
      }
    }

    // 3D Deterministic Multi-Run Verification
    const Root3D = Schema.defineRoot('Det3D');
    const clock3D = createBroughtClock(60, 'Det3D/Time');
    const t3d = createTransform3DFragment('Det3D');
    const phys3D = createPhysics3DFragment(Root3D, 'Det3D');
    const Core3D = Schema.fragment({ resources: { Time: clock3D.Time } });
    const Game3D = Schema.bind(t3d, phys3D, Core3D, Root3D);
    const PhysSvc3D = Descriptor.Service<PhysicsWorld3DService>()(
      'Det3D/Physics',
    );
    const sync3D = createPhysics3DSyncSystems(Game3D, {
      physics: PhysSvc3D,
      transform: t3d.Transform,
      previousTransform: t3d.PreviousTransform,
      fragment: phys3D,
    });
    const Spawn3D = Game3D.System(
      'Det3D/Spawn',
      {
        commands: Command.allow(
          Command.spawns(
            t3d.Transform,
            t3d.PreviousTransform,
            phys3D.RigidBody,
            phys3D.Collider,
            phys3D.Velocity,
          ),
        ),
      },
      ({ commands }) => {
        commands.spawn(
          Game3D.Command.spawn(
            [t3d.Transform, TRANSFORM_3D_IDENTITY],
            [t3d.PreviousTransform, TRANSFORM_3D_IDENTITY],
            [phys3D.RigidBody, { type: 'fixed' }],
            [
              phys3D.Collider,
              { shape: { kind: 'cuboid', hx: 20, hy: 0.5, hz: 20 } },
            ],
          ),
        );
        for (let k = 0; k < 5; k++) {
          const initial: Transform3DData = {
            position: { x: (k - 2) * 1.4, y: 4 + k * 1.5, z: (k % 2) * 0.8 },
            rotation: QUAT_IDENTITY,
            scale: { x: 1, y: 1, z: 1 },
          };
          commands.spawn(
            Game3D.Command.spawn(
              [t3d.Transform, initial],
              [t3d.PreviousTransform, initial],
              [phys3D.RigidBody, { type: 'dynamic' }],
              [
                phys3D.Collider,
                { shape: { kind: 'ball', radius: 0.5 }, restitution: 0.3 },
              ],
              [
                phys3D.Velocity,
                { linear: { x: (k - 2) * 0.4, y: 0, z: -0.2 } },
              ],
            ),
          );
        }
      },
    );
    const setup3D = Game3D.Schedule(Spawn3D, Game3D.Schedule.applyDeferred());
    const step3D = Game3D.Schedule(
      Clock.system(Game3D, { name: 'Det3D/Clock', resource: clock3D.Time }),
      sync3D.schedule,
    );

    const servicesToDispose3D: PhysicsWorld3DService[] = [];
    try {
      const report3D = assertDeterministicRun({
        createRuntime: () => {
          const svc = createPhysicsWorld3DService({
            gravity: DEFAULT_GRAVITY_3D,
            timestep: clock3D.step,
          });
          servicesToDispose3D.push(svc);
          const rt = Game3D.Runtime.make({
            services: Game3D.Runtime.services(
              Game3D.Runtime.service(PhysSvc3D, svc),
            ),
            resources: { Time: clock3D.start() },
          });
          if (!rt.ok) throw new Error('Runtime3D failed');
          rt.value.tick(setup3D);
          return rt.value;
        },
        ticks: 60,
        step: (rt) => rt.tick(step3D),
      });
      expect(report3D.deterministic).toBe(true);
      expect(report3D.checksumA).toBe(report3D.checksumB);
    } finally {
      for (const s of servicesToDispose3D) {
        s.dispose();
      }
    }
  });

  it('handles kinematicVelocity push, CollisionEnded on separation, component-only Collider removal, and lagged removal stream reconciliation', () => {
    const Root = Schema.defineRoot('Edge2D');
    const clock = createBroughtClock(60, 'Edge2D/Time');
    const t2d = createTransform2DFragment('Edge2D');
    const phys = createPhysics2DFragment(Root, 'Edge2D');
    const Core = Schema.fragment({ resources: { Time: clock.Time } });
    const Game = Schema.bind(t2d, phys, Core, Root);

    const PhysicsSvc = Descriptor.Service<PhysicsWorld2DService>()(
      'Edge2D/Physics',
    );
    const sync = createPhysics2DSyncSystems(Game, {
      prefix: 'Edge2D/Phys',
      physics: PhysicsSvc,
      transform: t2d.Transform,
      fragment: phys,
    });

    const SpawnInitial = Game.System(
      'Edge2D/SpawnInitial',
      {
        commands: Command.allow(
          Command.spawns(
            t2d.Transform,
            phys.RigidBody,
            phys.Collider,
            phys.Velocity,
          ),
        ),
      },
      ({ commands }) => {
        // Entity 1: fixed floor
        commands.spawn(
          Game.Command.spawn(
            [t2d.Transform, { ...TRANSFORM_2D_IDENTITY, x: 0, y: 0 }],
            [phys.RigidBody, { type: 'fixed' }],
            [
              phys.Collider,
              {
                shape: { kind: 'cuboid', hx: 10, hy: 0.5 },
                restitution: 0.9,
              },
            ],
          ),
        );
        // Entity 2: bouncy ball that collides and then separates (triggers CollisionStarted + CollisionEnded!)
        commands.spawn(
          Game.Command.spawn(
            [t2d.Transform, { ...TRANSFORM_2D_IDENTITY, x: 0, y: 2.5 }],
            [phys.RigidBody, { type: 'dynamic' }],
            [
              phys.Collider,
              { shape: { kind: 'ball', radius: 0.5 }, restitution: 0.9 },
            ],
            [phys.Velocity, { x: 0, y: -3, angular: 0 }],
          ),
        );
        // Entity 3: kinematicVelocity mover
        commands.spawn(
          Game.Command.spawn(
            [t2d.Transform, { ...TRANSFORM_2D_IDENTITY, x: -5, y: 5 }],
            [phys.RigidBody, { type: 'kinematicVelocity' }],
            [phys.Collider, { shape: { kind: 'ball', radius: 0.4 } }],
            [phys.Velocity, { x: 6, y: 0, angular: 0 }],
          ),
        );
      },
    );

    const SpawnExtra = Game.System(
      'Edge2D/SpawnExtra',
      {
        commands: Command.allow(
          Command.spawns(t2d.Transform, phys.RigidBody, phys.Collider),
        ),
      },
      ({ commands }) => {
        // Entity 4: standalone static collider (no RigidBody!)
        commands.spawn(
          Game.Command.spawn(
            [t2d.Transform, { ...TRANSFORM_2D_IDENTITY, x: 20, y: 0 }],
            [phys.Collider, { shape: { kind: 'cuboid', hx: 1, hy: 1 } }],
          ),
        );
        // Entity 5: dynamic box
        commands.spawn(
          Game.Command.spawn(
            [t2d.Transform, { ...TRANSFORM_2D_IDENTITY, x: 25, y: 5 }],
            [phys.RigidBody, { type: 'dynamic' }],
            [phys.Collider, { shape: { kind: 'cuboid', hx: 0.5, hy: 0.5 } }],
          ),
        );
      },
    );

    const RemoveColliderFromEntity3 = Game.System(
      'Edge2D/RemoveCollider3',
      {
        queries: {
          cols: Game.Query({
            selection: { collider: Game.Query.read(phys.Collider) },
          }),
        },
        commands: Command.allow(Command.removes(phys.Collider)),
      },
      ({ queries, commands }) => {
        queries.cols.eachById((batch, i) => {
          if ((batch.entities[i] as unknown as number) === 3) {
            commands.remove(batch.entities[i]!, phys.Collider);
          }
        });
      },
    );

    const service = createPhysicsWorld2DService({
      gravity: DEFAULT_GRAVITY_2D,
      timestep: clock.step,
    });

    try {
      const made = Game.Runtime.make({
        services: Game.Runtime.services(
          Game.Runtime.service(PhysicsSvc, service),
        ),
        resources: { Time: clock.start() },
      });
      expect(made.ok).toBe(true);
      if (!made.ok) return;
      const runtime = made.value;

      const startedReader = Events.reader(runtime, phys.CollisionStarted);
      const endedReader = Events.reader(runtime, phys.CollisionEnded);

      expect(
        runtime.tick(Game.Schedule(SpawnInitial, Game.Schedule.applyDeferred()))
          .ok,
      ).toBe(true);

      let startedCount = 0;
      let endedCount = 0;
      for (let i = 0; i < 45; i++) {
        expect(runtime.tick(sync.schedule).ok).toBe(true);
        startedCount += startedReader.take().length;
        endedCount += endedReader.take().length;
      }

      // Bouncy ball collided and separated!
      expect(startedCount).toBeGreaterThanOrEqual(1);
      expect(endedCount).toBeGreaterThanOrEqual(1);

      // kinematicVelocity entity moved rightward from x=-5 by ~6 * (45/60) = +4.5 => ~-0.5
      const kvBody = service.getBodyForEntity(3);
      expect(kvBody).not.toBeNull();
      expect(kvBody!.translation().x).toBeGreaterThan(-1.0);
      expect(kvBody!.translation().x).toBeLessThan(0.5);

      // Save snapshot with 3 entities
      const snap3 = Snapshot.save(runtime);
      expect(snap3.ok).toBe(true);
      if (!snap3.ok) return;
      const json3 = JSON.stringify(snap3.value);

      // Remove ONLY Collider from Entity 3 -> body stays, collider removed!
      expect(
        runtime.tick(
          Game.Schedule(
            RemoveColliderFromEntity3,
            Game.Schedule.applyDeferred(),
            sync.schedule,
          ),
        ).ok,
      ).toBe(true);
      expect(service.entityToBody.has(3)).toBe(true);
      expect(service.entityToCollider.has(3)).toBe(false);
      expect(service.world.bodies.len()).toBe(3);
      expect(service.world.colliders.len()).toBe(2);

      // Spawn standalone collider (4) and dynamic box (5)
      expect(
        runtime.tick(
          Game.Schedule(
            SpawnExtra,
            Game.Schedule.applyDeferred(),
            sync.schedule,
          ),
        ).ok,
      ).toBe(true);
      expect(service.world.bodies.len()).toBe(4);
      expect(service.world.colliders.len()).toBe(4);

      // Restore 3-entity snapshot WITHOUT rebuildPhysicsWorld2D -> Cleanup sees .lagged() === true
      // and reconciles stale entities 4 & 5 out of Rapier cleanly!
      const restored = Snapshot.restore(runtime, JSON.parse(json3));
      expect(restored.ok).toBe(true);
      expect(runtime.tick(sync.schedule).ok).toBe(true);

      expect(service.entityToBody.has(5)).toBe(false);
      expect(service.entityToCollider.has(4)).toBe(false);
      expect(service.entityToCollider.has(5)).toBe(false);
      expect(service.entityToCollider.has(3)).toBe(true);
      expect(service.world.bodies.len()).toBe(3);
      expect(service.world.colliders.len()).toBe(3);
    } finally {
      service.dispose();
    }
  });

  it('matches standalone rotated Collider2D & Collider3D offset/rotation 1:1 with fixed RigidBody colliders', () => {
    // 2D parity: transform rotated π/2 at (10, -4) with local offset (2, 1) and rotationOffset 0.25
    const Root2D = Schema.defineRoot('Standalone2D');
    const t2d = createTransform2DFragment('Standalone2D');
    const phys2 = createPhysics2DFragment(Root2D, 'Standalone2D');
    const Game2D = Schema.bind(t2d, phys2, Root2D);
    const Svc2D = Descriptor.Service<PhysicsWorld2DService>()(
      'Standalone2D/Physics',
    );
    const sync2D = createPhysics2DSyncSystems(Game2D, {
      physics: Svc2D,
      transform: t2d.Transform,
      fragment: phys2,
    });

    const transform2: Transform2DData = {
      x: 10,
      y: -4,
      rotation: Math.PI / 2,
      scaleX: 1,
      scaleY: 1,
    };
    const collider2 = {
      shape: { kind: 'cuboid' as const, hx: 0.5, hy: 0.25 },
      offset: { x: 2, y: 1 },
      rotationOffset: 0.25,
    };

    const Spawn2 = Game2D.System(
      'Standalone2D/Spawn',
      {
        commands: Command.allow(
          Command.spawns(t2d.Transform, phys2.RigidBody, phys2.Collider),
        ),
      },
      ({ commands }) => {
        // Entity 1: with fixed RigidBody2D
        commands.spawn(
          Game2D.Command.spawn(
            [t2d.Transform, transform2],
            [phys2.RigidBody, { type: 'fixed' }],
            [phys2.Collider, collider2],
          ),
        );
        // Entity 2: standalone Collider2D (no RigidBody2D)
        commands.spawn(
          Game2D.Command.spawn(
            [t2d.Transform, transform2],
            [phys2.Collider, collider2],
          ),
        );
      },
    );

    const svc2 = createPhysicsWorld2DService({ gravity: { x: 0, y: 0 } });
    try {
      const made2 = Game2D.Runtime.make({
        services: Game2D.Runtime.services(Game2D.Runtime.service(Svc2D, svc2)),
      });
      expect(made2.ok).toBe(true);
      if (!made2.ok) return;
      expect(
        made2.value.tick(
          Game2D.Schedule(
            Spawn2,
            Game2D.Schedule.applyDeferred(),
            sync2D.schedule,
          ),
        ).ok,
      ).toBe(true);

      const attachedCol2 = svc2.getColliderForEntity(1)!;
      const standaloneCol2 = svc2.getColliderForEntity(2)!;
      expect(attachedCol2).not.toBeNull();
      expect(standaloneCol2).not.toBeNull();
      // Local offset (2, 1) rotated +90° -> (-1, 2) => world (9, -2)
      expect(standaloneCol2.translation().x).toBeCloseTo(
        attachedCol2.translation().x,
        5,
      );
      expect(standaloneCol2.translation().y).toBeCloseTo(
        attachedCol2.translation().y,
        5,
      );
      expect(standaloneCol2.translation().x).toBeCloseTo(9, 5);
      expect(standaloneCol2.translation().y).toBeCloseTo(-2, 5);
      expect(standaloneCol2.rotation()).toBeCloseTo(attachedCol2.rotation(), 5);
    } finally {
      svc2.dispose();
    }

    // 3D parity: transform rotated +90° Y at (10, 2, -5) with offset (0, 1, 3) and rotationOffset
    const Root3D = Schema.defineRoot('Standalone3D');
    const t3d = createTransform3DFragment('Standalone3D');
    const phys3 = createPhysics3DFragment(Root3D, 'Standalone3D');
    const Game3D = Schema.bind(t3d, phys3, Root3D);
    const Svc3D = Descriptor.Service<PhysicsWorld3DService>()(
      'Standalone3D/Physics',
    );
    const sync3D = createPhysics3DSyncSystems(Game3D, {
      physics: Svc3D,
      transform: t3d.Transform,
      fragment: phys3,
    });

    const transform3: Transform3DData = {
      position: { x: 10, y: 2, z: -5 },
      rotation: quatFromEulerY(Math.PI / 2),
      scale: { x: 1, y: 1, z: 1 },
    };
    const collider3 = {
      shape: { kind: 'cuboid' as const, hx: 0.5, hy: 0.5, hz: 0.5 },
      offset: { x: 0, y: 1, z: 3 },
      rotationOffset: quatFromAxisAngle({ x: 1, y: 0, z: 0 }, 0.4),
    };

    const Spawn3 = Game3D.System(
      'Standalone3D/Spawn',
      {
        commands: Command.allow(
          Command.spawns(t3d.Transform, phys3.RigidBody, phys3.Collider),
        ),
      },
      ({ commands }) => {
        // Entity 1: with fixed RigidBody3D
        commands.spawn(
          Game3D.Command.spawn(
            [t3d.Transform, transform3],
            [phys3.RigidBody, { type: 'fixed' }],
            [phys3.Collider, collider3],
          ),
        );
        // Entity 2: standalone Collider3D (no RigidBody3D)
        commands.spawn(
          Game3D.Command.spawn(
            [t3d.Transform, transform3],
            [phys3.Collider, collider3],
          ),
        );
      },
    );

    const svc3 = createPhysicsWorld3DService({
      gravity: { x: 0, y: 0, z: 0 },
    });
    try {
      const made3 = Game3D.Runtime.make({
        services: Game3D.Runtime.services(Game3D.Runtime.service(Svc3D, svc3)),
      });
      expect(made3.ok).toBe(true);
      if (!made3.ok) return;
      expect(
        made3.value.tick(
          Game3D.Schedule(
            Spawn3,
            Game3D.Schedule.applyDeferred(),
            sync3D.schedule,
          ),
        ).ok,
      ).toBe(true);

      const attachedCol3 = svc3.getColliderForEntity(1)!;
      const standaloneCol3 = svc3.getColliderForEntity(2)!;
      expect(attachedCol3).not.toBeNull();
      expect(standaloneCol3).not.toBeNull();
      // Offset (0, 1, 3) rotated +90° Y -> (3, 1, 0) => world (13, 3, -5)
      expect(standaloneCol3.translation().x).toBeCloseTo(
        attachedCol3.translation().x,
        5,
      );
      expect(standaloneCol3.translation().y).toBeCloseTo(
        attachedCol3.translation().y,
        5,
      );
      expect(standaloneCol3.translation().z).toBeCloseTo(
        attachedCol3.translation().z,
        5,
      );
      expect(standaloneCol3.translation().x).toBeCloseTo(13, 5);
      expect(standaloneCol3.translation().y).toBeCloseTo(3, 5);
      expect(standaloneCol3.translation().z).toBeCloseTo(-5, 5);
      expect(
        quatAngleBetween(standaloneCol3.rotation(), attachedCol3.rotation()),
      ).toBeLessThan(1e-5);
    } finally {
      svc3.dispose();
    }
  });

  it('preserves initial CollisionStarted events when syncBroadPhase(eventQueue) is called with eventQueue (2D & 3D)', async () => {
    const r2d = await initPhysics2D();
    const r3d = await initPhysics3D();

    // 2D: without eventQueue -> suppresses initial overlap event; with eventQueue -> preserves it!
    const run2D = (passQueue: boolean): number => {
      const svc = createPhysicsWorld2DService({ gravity: { x: 0, y: 0 } });
      try {
        const floor = svc.world.createRigidBody(
          r2d.RigidBodyDesc.fixed().setTranslation(0, 0),
        );
        svc.world.createCollider(
          r2d.ColliderDesc.cuboid(5, 0.5).setActiveEvents(
            r2d.ActiveEvents.COLLISION_EVENTS,
          ),
          floor,
        );
        const ball = svc.world.createRigidBody(
          r2d.RigidBodyDesc.dynamic().setTranslation(0, 0.2),
        );
        svc.world.createCollider(
          r2d.ColliderDesc.ball(0.5).setActiveEvents(
            r2d.ActiveEvents.COLLISION_EVENTS,
          ),
          ball,
        );

        if (passQueue) {
          svc.syncBroadPhase(svc.eventQueue);
        } else {
          svc.syncBroadPhase();
          svc.world.step(svc.eventQueue);
        }

        let started = 0;
        svc.eventQueue.drainCollisionEvents((_h1, _h2, isStarted) => {
          if (isStarted) started += 1;
        });
        return started;
      } finally {
        svc.dispose();
      }
    };
    expect(run2D(false)).toBe(0);
    expect(run2D(true)).toBe(1);

    // 3D: same contract
    const run3D = (passQueue: boolean): number => {
      const svc = createPhysicsWorld3DService({
        gravity: { x: 0, y: 0, z: 0 },
      });
      try {
        const floor = svc.world.createRigidBody(
          r3d.RigidBodyDesc.fixed().setTranslation(0, 0, 0),
        );
        svc.world.createCollider(
          r3d.ColliderDesc.cuboid(5, 0.5, 5).setActiveEvents(
            r3d.ActiveEvents.COLLISION_EVENTS,
          ),
          floor,
        );
        const ball = svc.world.createRigidBody(
          r3d.RigidBodyDesc.dynamic().setTranslation(0, 0.2, 0),
        );
        svc.world.createCollider(
          r3d.ColliderDesc.ball(0.5).setActiveEvents(
            r3d.ActiveEvents.COLLISION_EVENTS,
          ),
          ball,
        );

        if (passQueue) {
          svc.syncBroadPhase(svc.eventQueue);
        } else {
          svc.syncBroadPhase();
          svc.world.step(svc.eventQueue);
        }

        let started = 0;
        svc.eventQueue.drainCollisionEvents((_h1, _h2, isStarted) => {
          if (isStarted) started += 1;
        });
        return started;
      } finally {
        svc.dispose();
      }
    };
    expect(run3D(false)).toBe(0);
    expect(run3D(true)).toBe(1);
  });
});
