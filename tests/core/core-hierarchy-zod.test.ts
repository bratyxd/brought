import { describe, expect, it } from 'vitest';

import {
  Clock,
  Command,
  Descriptor,
  Inspector,
  QUAT_IDENTITY,
  Query,
  Schema,
  Snapshot,
  TRANSFORM_2D_IDENTITY,
  TRANSFORM_3D_IDENTITY,
  actionBufferSchema,
  box2Schema,
  box3Schema,
  coyoteWindowSchema,
  createBroughtClock,
  createHierarchyTransform2DFragment,
  createHierarchyTransform3DFragment,
  createSnapshotPreviousTransform2DSystem,
  createSnapshotPreviousTransform3DSystem,
  createTransformHierarchy2DSystem,
  createTransformHierarchy3DSystem,
  easeKindSchema,
  planeSchema,
  quatFromEulerY,
  quatSpringSchema,
  ray3Schema,
  segment2Schema,
  sphereSchema,
  springSchema,
  springSpecSchema,
  tickTweenSchema,
  transform2DCompose,
  transform2DPoint,
  transform3DCompose,
  transform3DPoint,
  unitQuatSchema,
  vec3SpringSchema,
  z,
} from '../../src/core/index';

describe('sim transform hierarchy, previous-transform snapshots, and Zod 4 schemas', () => {
  it('composes 2D and 3D transforms and projects points deterministically', () => {
    const parent2d = {
      x: 10,
      y: 20,
      rotation: Math.PI / 2,
      scaleX: 2,
      scaleY: 2,
    };
    const child2d = {
      x: 3,
      y: 0,
      rotation: Math.PI / 4,
      scaleX: 0.5,
      scaleY: 1,
    };

    const worldPt2 = transform2DPoint(parent2d, { x: 3, y: 0 });
    expect(worldPt2.x).toBeCloseTo(10, 12);
    expect(worldPt2.y).toBeCloseTo(26, 12);

    const composed2 = transform2DCompose(parent2d, child2d);
    expect(composed2.x).toBeCloseTo(10, 12);
    expect(composed2.y).toBeCloseTo(26, 12);
    expect(composed2.rotation).toBeCloseTo((3 * Math.PI) / 4, 12);
    expect(composed2.scaleX).toBeCloseTo(1, 12);
    expect(composed2.scaleY).toBeCloseTo(2, 12);

    const parent3d = {
      position: { x: 5, y: 0, z: 0 },
      rotation: quatFromEulerY(Math.PI / 2),
      scale: { x: 2, y: 2, z: 2 },
    };
    const child3d = {
      position: { x: 0, y: 1, z: 3 },
      rotation: quatFromEulerY(Math.PI / 2),
      scale: { x: 0.5, y: 0.5, z: 0.5 },
    };

    // Local (0, 1, 3) * scale 2 = (0, 2, 6); rotated +90Y => (6, 2, 0); + parent (5,0,0) = (11, 2, 0)
    const worldPt3 = transform3DPoint(parent3d, child3d.position);
    expect(worldPt3.x).toBeCloseTo(11, 12);
    expect(worldPt3.y).toBeCloseTo(2, 12);
    expect(worldPt3.z).toBeCloseTo(0, 12);

    const composed3 = transform3DCompose(parent3d, child3d);
    expect(composed3.position.x).toBeCloseTo(11, 12);
    expect(composed3.position.y).toBeCloseTo(2, 12);
    expect(composed3.position.z).toBeCloseTo(0, 12);
    expect(composed3.scale).toEqual({ x: 1, y: 1, z: 1 });
    // Total rotation = 180 deg Y => y ≈ 1, w ≈ 0
    expect(Math.abs(composed3.rotation.y)).toBeCloseTo(1, 12);
    expect(Math.abs(composed3.rotation.w)).toBeCloseTo(0, 12);
  });

  it('propagates 2D and 3D hierarchies topologically even when child IDs are lower than parent IDs, and snapshots previous transforms', () => {
    const Root = Schema.defineRoot('HierarchyTest');
    const h2d = createHierarchyTransform2DFragment('HierarchyTest');
    const h3d = createHierarchyTransform3DFragment('HierarchyTest');
    const ChildOf = Descriptor.Hierarchy(
      'HierarchyTest/ChildOf',
      'HierarchyTest/Children',
    );
    const Label = Descriptor.ConstructedComponent(z.string())(
      'HierarchyTest/Label',
    );

    const Core = Schema.fragment({
      components: { Label },
      relations: { ChildOf: ChildOf.relation },
    });
    const Game = Schema.bind(h2d, h3d, Core, Root);

    // Spawn child FIRST (entity id 1), then grandchild (id 2), then root LAST (id 3)
    // so entity ID order is strictly reversed from parent->child order!
    const SpawnNodes = Game.System(
      'HierarchyTest/SpawnNodes',
      {
        commands: Command.allow(
          Command.spawns(
            h2d.LocalTransform,
            h2d.WorldTransform,
            h2d.PreviousTransform,
            h3d.LocalTransform,
            h3d.WorldTransform,
            h3d.PreviousTransform,
            Label,
          ),
        ),
      },
      ({ commands }) => {
        commands.spawn(
          Game.Command.spawn(
            [Label, 'child'],
            [h2d.LocalTransform, { ...TRANSFORM_2D_IDENTITY, x: 5, y: 0 }],
            [h2d.WorldTransform, TRANSFORM_2D_IDENTITY],
            [h2d.PreviousTransform, TRANSFORM_2D_IDENTITY],
            [
              h3d.LocalTransform,
              {
                ...TRANSFORM_3D_IDENTITY,
                position: { x: 0, y: 0, z: 4 },
              },
            ],
            [h3d.WorldTransform, TRANSFORM_3D_IDENTITY],
            [h3d.PreviousTransform, TRANSFORM_3D_IDENTITY],
          ),
        );
        commands.spawn(
          Game.Command.spawn(
            [Label, 'grandchild'],
            [h2d.LocalTransform, { ...TRANSFORM_2D_IDENTITY, x: 2, y: 3 }],
            [h2d.WorldTransform, TRANSFORM_2D_IDENTITY],
            [h2d.PreviousTransform, TRANSFORM_2D_IDENTITY],
            [
              h3d.LocalTransform,
              {
                ...TRANSFORM_3D_IDENTITY,
                position: { x: 0, y: 2, z: 0 },
              },
            ],
            [h3d.WorldTransform, TRANSFORM_3D_IDENTITY],
            [h3d.PreviousTransform, TRANSFORM_3D_IDENTITY],
          ),
        );
        commands.spawn(
          Game.Command.spawn(
            [Label, 'root'],
            [
              h2d.LocalTransform,
              {
                x: 100,
                y: 50,
                rotation: Math.PI / 2,
                scaleX: 1,
                scaleY: 1,
              },
            ],
            [h2d.WorldTransform, TRANSFORM_2D_IDENTITY],
            [h2d.PreviousTransform, TRANSFORM_2D_IDENTITY],
            [
              h3d.LocalTransform,
              {
                position: { x: 10, y: 0, z: 0 },
                rotation: quatFromEulerY(Math.PI / 2),
                scale: { x: 1, y: 1, z: 1 },
              },
            ],
            [h3d.WorldTransform, TRANSFORM_3D_IDENTITY],
            [h3d.PreviousTransform, TRANSFORM_3D_IDENTITY],
          ),
        );
      },
    );

    const LinkHierarchy = Game.System(
      'HierarchyTest/LinkHierarchy',
      {
        queries: {
          labeled: Game.Query({ selection: { label: Game.Query.read(Label) } }),
        },
        commands: Command.allow(Command.relates(ChildOf.relation)),
      },
      ({ queries, commands }) => {
        const byLabel = new Map<string, (typeof queries.labeled)['__querySpec'] extends never ? never : any>();
        queries.labeled.eachById((batch, i) => {
          byLabel.set(batch.label[i]!, batch.entities[i]!);
        });
        const rootId = byLabel.get('root');
        const childId = byLabel.get('child');
        const grandchildId = byLabel.get('grandchild');
        if (rootId && childId && grandchildId) {
          commands.relate(childId, ChildOf.relation, rootId);
          commands.relate(grandchildId, ChildOf.relation, childId);
        }
      },
    );

    const SnapPrev2D = createSnapshotPreviousTransform2DSystem(Game, {
      name: 'HierarchyTest/SnapPrev2D',
      current: h2d.WorldTransform,
      previous: h2d.PreviousTransform,
    });
    const SnapPrev3D = createSnapshotPreviousTransform3DSystem(Game, {
      name: 'HierarchyTest/SnapPrev3D',
      current: h3d.WorldTransform,
      previous: h3d.PreviousTransform,
    });
    const Prop2D = createTransformHierarchy2DSystem(Game, {
      name: 'HierarchyTest/Prop2D',
      local: h2d.LocalTransform,
      world: h2d.WorldTransform,
      hierarchy: ChildOf.relation,
    });
    const Prop3D = createTransformHierarchy3DSystem(Game, {
      name: 'HierarchyTest/Prop3D',
      local: h3d.LocalTransform,
      world: h3d.WorldTransform,
      hierarchy: ChildOf.relation,
    });

    const MoveRoot = Game.System(
      'HierarchyTest/MoveRoot',
      {
        queries: {
          nodes: Game.Query({
            selection: {
              label: Game.Query.read(Label),
              local2d: Game.Query.write(h2d.LocalTransform),
              local3d: Game.Query.write(h3d.LocalTransform),
            },
          }),
        },
      },
      ({ queries }) => {
        queries.nodes.eachById((batch, i) => {
          if (batch.label[i] === 'root') {
            const cur2 = batch.local2d[i]!;
            batch.local2d[i] = { ...cur2, x: cur2.x + 10 };
            const cur3 = batch.local3d[i]!;
            batch.local3d[i] = {
              ...cur3,
              position: { ...cur3.position, x: cur3.position.x + 5 },
            };
          }
        });
      },
    );

    const ReadAll = Game.Inspector(
      'HierarchyTest/ReadAll',
      {
        queries: {
          nodes: Game.Query({
            selection: {
              label: Game.Query.read(Label),
              world2d: Game.Query.read(h2d.WorldTransform),
              prev2d: Game.Query.read(h2d.PreviousTransform),
              world3d: Game.Query.read(h3d.WorldTransform),
              prev3d: Game.Query.read(h3d.PreviousTransform),
            },
          }),
        },
      },
      ({ queries }) =>
        Object.fromEntries(
          Query.rows(queries.nodes).map((row) => [row.values.label, row.values]),
        ),
    );

    const setup = Game.Schedule(
      SpawnNodes,
      Game.Schedule.applyDeferred(),
      LinkHierarchy,
      Game.Schedule.applyDeferred(),
      Prop2D,
      Prop3D,
    );
    const step = Game.Schedule(SnapPrev2D, SnapPrev3D, MoveRoot, Prop2D, Prop3D);

    const run = () => {
      const made = Game.Runtime.make({ services: Game.Runtime.services() });
      expect(made.ok).toBe(true);
      if (!made.ok) throw new Error('runtime make failed');
      const runtime = made.value;
      expect(runtime.tick(setup).ok).toBe(true);
      expect(runtime.tick(step).ok).toBe(true);
      return runtime;
    };

    const rt1 = run();
    const rt2 = run();
    expect(Snapshot.checksum(rt1)).toEqual(Snapshot.checksum(rt2));

    const state = Inspector.run(rt1, ReadAll);

    // Root moved from x=100 to x=110 (rot 90 deg)
    // Child local (5,0) rotated +90 deg -> (0, 5) => world (110, 55), prev (100, 55)
    expect(state.child!.prev2d.x).toBeCloseTo(100, 10);
    expect(state.child!.prev2d.y).toBeCloseTo(55, 10);
    expect(state.child!.world2d.x).toBeCloseTo(110, 10);
    expect(state.child!.world2d.y).toBeCloseTo(55, 10);

    // Grandchild local (2,3) under child (world 110,55 rot 90 deg) -> rotated (-3, 2) => (107, 57)
    expect(state.grandchild!.world2d.x).toBeCloseTo(107, 10);
    expect(state.grandchild!.world2d.y).toBeCloseTo(57, 10);
    expect(state.grandchild!.prev2d.x).toBeCloseTo(97, 10);

    // 3D: Root moved from x=10 to x=15 (rot +90Y)
    // Child local (0,0,4) rotated +90Y -> (4,0,0) => world (19,0,0), prev (14,0,0)
    // Grandchild local (0,2,0) => world (19,2,0), prev (14,2,0)
    expect(state.child!.prev3d.position.x).toBeCloseTo(14, 10);
    expect(state.child!.world3d.position.x).toBeCloseTo(19, 10);
    expect(state.grandchild!.world3d.position.x).toBeCloseTo(19, 10);
    expect(state.grandchild!.world3d.position.y).toBeCloseTo(2, 10);
    expect(state.grandchild!.prev3d.position.x).toBeCloseTo(14, 10);
  });

  it('validates all additional Zod 4 schemas cleanly and rejects malformed data', () => {
    const clock = createBroughtClock(60, 'ZodTest/Time');
    const deadline = Clock.deadline(clock.start(), Clock.duration(clock.step, 0.5));

    expect(springSchema.parse({ value: 1, velocity: -2 })).toEqual({
      value: 1,
      velocity: -2,
    });
    expect(
      springSchema.safeParse({ value: Number.NaN, velocity: 0 }).success,
    ).toBe(false);

    expect(
      springSpecSchema.parse({ frequencyHz: 4, dampingRatio: 0.5 }),
    ).toEqual({ frequencyHz: 4, dampingRatio: 0.5 });
    expect(
      springSpecSchema.safeParse({ frequencyHz: 0, dampingRatio: 1 }).success,
    ).toBe(false);

    expect(
      vec3SpringSchema.parse({
        value: { x: 1, y: 2, z: 3 },
        velocity: { x: 0, y: 0, z: 0 },
      }).value.z,
    ).toBe(3);

    expect(
      quatSpringSchema.parse({
        value: QUAT_IDENTITY,
        angularVelocity: { x: 0, y: 1, z: 0 },
      }).value,
    ).toEqual(QUAT_IDENTITY);

    expect(
      box2Schema.parse({ minX: 0, minY: 0, maxX: 10, maxY: 5 }),
    ).toBeTruthy();
    expect(
      box2Schema.safeParse({ minX: 10, minY: 0, maxX: 0, maxY: 5 }).success,
    ).toBe(false);

    expect(
      box3Schema.parse({
        min: { x: -1, y: -1, z: -1 },
        max: { x: 1, y: 1, z: 1 },
      }),
    ).toBeTruthy();
    expect(
      box3Schema.safeParse({
        min: { x: 2, y: 0, z: 0 },
        max: { x: 1, y: 1, z: 1 },
      }).success,
    ).toBe(false);

    expect(
      sphereSchema.parse({ center: { x: 0, y: 1, z: 2 }, radius: 3 }),
    ).toBeTruthy();
    expect(
      sphereSchema.safeParse({ center: { x: 0, y: 0, z: 0 }, radius: -1 })
        .success,
    ).toBe(false);

    expect(
      segment2Schema.parse({ ax: 0, ay: 0, bx: 10, by: 20 }),
    ).toBeTruthy();

    expect(
      ray3Schema.parse({
        origin: { x: 0, y: 0, z: 0 },
        direction: { x: 0, y: 0, z: 1 },
      }),
    ).toBeTruthy();
    expect(
      ray3Schema.safeParse({
        origin: { x: 0, y: 0, z: 0 },
        direction: { x: 0, y: 0, z: 0 },
      }).success,
    ).toBe(false);

    expect(
      planeSchema.parse({ normal: { x: 0, y: 1, z: 0 }, constant: -4 }),
    ).toBeTruthy();
    expect(
      planeSchema.safeParse({ normal: { x: 0, y: 0, z: 0 }, constant: 0 })
        .success,
    ).toBe(false);

    expect(unitQuatSchema.parse(QUAT_IDENTITY)).toEqual(QUAT_IDENTITY);
    expect(unitQuatSchema.parse(quatFromEulerY(0.7))).toBeTruthy();
    expect(
      unitQuatSchema.safeParse({ x: 0, y: 0, z: 0, w: 2 }).success,
    ).toBe(false);

    expect(easeKindSchema.parse('inOutElastic')).toBe('inOutElastic');
    expect(easeKindSchema.safeParse('notAnEase').success).toBe(false);

    const abSchema = actionBufferSchema(clock.step);
    expect(abSchema.parse({ expiresAt: deadline }).expiresAt).toBe(deadline);
    expect(abSchema.parse({ expiresAt: null }).expiresAt).toBeNull();
    expect(abSchema.safeParse({ expiresAt: -1 }).success).toBe(false);

    const cwSchema = coyoteWindowSchema(clock.step);
    expect(cwSchema.parse({ expiresAt: deadline }).expiresAt).toBe(deadline);

    expect(
      tickTweenSchema.parse({
        startStep: 10,
        durationSteps: 30,
        from: 0,
        to: 100,
        ease: 'outBounce',
      }),
    ).toBeTruthy();
    expect(
      tickTweenSchema.safeParse({
        startStep: 0,
        durationSteps: 0,
        from: 0,
        to: 1,
        ease: 'linear',
      }).success,
    ).toBe(false);
  });

  it('terminates deterministically on hierarchy cycles (A<->B and self-parent), handles ancestors lacking LocalTransform, and falls back when a parent is despawned', () => {
    const Root = Schema.defineRoot('HierarchyEdge');
    const h2d = createHierarchyTransform2DFragment('HierarchyEdge');
    const h3d = createHierarchyTransform3DFragment('HierarchyEdge');
    const ChildOf = Descriptor.Hierarchy(
      'HierarchyEdge/ChildOf',
      'HierarchyEdge/Children',
    );
    const Tag = Descriptor.ConstructedComponent(z.string())(
      'HierarchyEdge/Tag',
    );
    const Game = Schema.bind(
      h2d,
      h3d,
      Schema.fragment({
        components: { Tag },
        relations: { ChildOf: ChildOf.relation },
      }),
      Root,
    );

    const SpawnEdgeCases = Game.System(
      'HierarchyEdge/Spawn',
      {
        commands: Command.allow(
          Command.spawns(
            Tag,
            h2d.LocalTransform,
            h2d.WorldTransform,
            h3d.LocalTransform,
            h3d.WorldTransform,
          ),
        ),
      },
      ({ commands }) => {
        // Cycle pair: A <-> B
        commands.spawn(
          Game.Command.spawn(
            [Tag, 'cycleA'],
            [h2d.LocalTransform, { ...TRANSFORM_2D_IDENTITY, x: 10, y: 0 }],
            [h2d.WorldTransform, TRANSFORM_2D_IDENTITY],
            [
              h3d.LocalTransform,
              { ...TRANSFORM_3D_IDENTITY, position: { x: 10, y: 0, z: 0 } },
            ],
            [h3d.WorldTransform, TRANSFORM_3D_IDENTITY],
          ),
        );
        commands.spawn(
          Game.Command.spawn(
            [Tag, 'cycleB'],
            [h2d.LocalTransform, { ...TRANSFORM_2D_IDENTITY, x: 5, y: 0 }],
            [h2d.WorldTransform, TRANSFORM_2D_IDENTITY],
            [
              h3d.LocalTransform,
              { ...TRANSFORM_3D_IDENTITY, position: { x: 5, y: 0, z: 0 } },
            ],
            [h3d.WorldTransform, TRANSFORM_3D_IDENTITY],
          ),
        );
        // Self-parent: C -> C
        commands.spawn(
          Game.Command.spawn(
            [Tag, 'selfC'],
            [h2d.LocalTransform, { ...TRANSFORM_2D_IDENTITY, x: 7, y: 3 }],
            [h2d.WorldTransform, TRANSFORM_2D_IDENTITY],
            [
              h3d.LocalTransform,
              { ...TRANSFORM_3D_IDENTITY, position: { x: 7, y: 3, z: 1 } },
            ],
            [h3d.WorldTransform, TRANSFORM_3D_IDENTITY],
          ),
        );
        // Intermediate ancestor missing LocalTransform: orphanChild -> noTransformMid -> topRoot
        commands.spawn(
          Game.Command.spawn(
            [Tag, 'topRoot'],
            [h2d.LocalTransform, { ...TRANSFORM_2D_IDENTITY, x: 100, y: 0 }],
            [h2d.WorldTransform, TRANSFORM_2D_IDENTITY],
            [
              h3d.LocalTransform,
              { ...TRANSFORM_3D_IDENTITY, position: { x: 100, y: 0, z: 0 } },
            ],
            [h3d.WorldTransform, TRANSFORM_3D_IDENTITY],
          ),
        );
        commands.spawn(Game.Command.spawn([Tag, 'noTransformMid']));
        commands.spawn(
          Game.Command.spawn(
            [Tag, 'underMid'],
            [h2d.LocalTransform, { ...TRANSFORM_2D_IDENTITY, x: 4, y: 2 }],
            [h2d.WorldTransform, TRANSFORM_2D_IDENTITY],
            [
              h3d.LocalTransform,
              { ...TRANSFORM_3D_IDENTITY, position: { x: 4, y: 2, z: 0 } },
            ],
            [h3d.WorldTransform, TRANSFORM_3D_IDENTITY],
          ),
        );
        // Detachable parent + child (to verify stale/removed parent LocalTransform fallback)
        commands.spawn(
          Game.Command.spawn(
            [Tag, 'detachParent'],
            [h2d.LocalTransform, { ...TRANSFORM_2D_IDENTITY, x: 40, y: 0 }],
            [h2d.WorldTransform, TRANSFORM_2D_IDENTITY],
            [
              h3d.LocalTransform,
              { ...TRANSFORM_3D_IDENTITY, position: { x: 40, y: 0, z: 0 } },
            ],
            [h3d.WorldTransform, TRANSFORM_3D_IDENTITY],
          ),
        );
        commands.spawn(
          Game.Command.spawn(
            [Tag, 'detachChild'],
            [h2d.LocalTransform, { ...TRANSFORM_2D_IDENTITY, x: 2, y: 6 }],
            [h2d.WorldTransform, TRANSFORM_2D_IDENTITY],
            [
              h3d.LocalTransform,
              { ...TRANSFORM_3D_IDENTITY, position: { x: 2, y: 6, z: 0 } },
            ],
            [h3d.WorldTransform, TRANSFORM_3D_IDENTITY],
          ),
        );
        // Despawnable parent + child (Descriptor.Hierarchy cascades despawn cleanly)
        commands.spawn(
          Game.Command.spawn(
            [Tag, 'ephemeralParent'],
            [h2d.LocalTransform, { ...TRANSFORM_2D_IDENTITY, x: 50, y: 0 }],
            [h2d.WorldTransform, TRANSFORM_2D_IDENTITY],
            [
              h3d.LocalTransform,
              { ...TRANSFORM_3D_IDENTITY, position: { x: 50, y: 0, z: 0 } },
            ],
            [h3d.WorldTransform, TRANSFORM_3D_IDENTITY],
          ),
        );
        commands.spawn(
          Game.Command.spawn(
            [Tag, 'ephemeralChild'],
            [h2d.LocalTransform, { ...TRANSFORM_2D_IDENTITY, x: 3, y: 1 }],
            [h2d.WorldTransform, TRANSFORM_2D_IDENTITY],
            [
              h3d.LocalTransform,
              { ...TRANSFORM_3D_IDENTITY, position: { x: 3, y: 1, z: 0 } },
            ],
            [h3d.WorldTransform, TRANSFORM_3D_IDENTITY],
          ),
        );
      },
    );

    const LinkEdgeCases = Game.System(
      'HierarchyEdge/Link',
      {
        queries: {
          tagged: Game.Query({ selection: { tag: Game.Query.read(Tag) } }),
        },
        commands: Command.allow(Command.relates(ChildOf.relation)),
      },
      ({ queries, commands }) => {
        const byTag = new Map<string, any>();
        queries.tagged.eachById((batch, i) => {
          byTag.set(batch.tag[i]!, batch.entities[i]!);
        });
        commands.relate(byTag.get('cycleA'), ChildOf.relation, byTag.get('cycleB'));
        commands.relate(byTag.get('cycleB'), ChildOf.relation, byTag.get('cycleA'));
        commands.relate(byTag.get('selfC'), ChildOf.relation, byTag.get('selfC'));
        commands.relate(
          byTag.get('noTransformMid'),
          ChildOf.relation,
          byTag.get('topRoot'),
        );
        commands.relate(
          byTag.get('underMid'),
          ChildOf.relation,
          byTag.get('noTransformMid'),
        );
        commands.relate(
          byTag.get('detachChild'),
          ChildOf.relation,
          byTag.get('detachParent'),
        );
        commands.relate(
          byTag.get('ephemeralChild'),
          ChildOf.relation,
          byTag.get('ephemeralParent'),
        );
      },
    );

    const DespawnAndDetachParents = Game.System(
      'HierarchyEdge/DespawnAndDetachParents',
      {
        queries: {
          tagged: Game.Query({ selection: { tag: Game.Query.read(Tag) } }),
        },
        commands: Command.allow(
          Command.despawns(Tag),
          Command.removes(h2d.LocalTransform, h3d.LocalTransform),
        ),
      },
      ({ queries, commands }) => {
        queries.tagged.eachById((batch, i) => {
          if (batch.tag[i] === 'ephemeralParent') {
            commands.despawn(batch.entities[i]!);
          }
          if (batch.tag[i] === 'detachParent') {
            commands.remove(batch.entities[i]!, h2d.LocalTransform);
            commands.remove(batch.entities[i]!, h3d.LocalTransform);
          }
        });
      },
    );

    const Prop2D = createTransformHierarchy2DSystem(Game, {
      name: 'HierarchyEdge/Prop2D',
      local: h2d.LocalTransform,
      world: h2d.WorldTransform,
      hierarchy: ChildOf.relation,
    });
    const Prop3D = createTransformHierarchy3DSystem(Game, {
      name: 'HierarchyEdge/Prop3D',
      local: h3d.LocalTransform,
      world: h3d.WorldTransform,
      hierarchy: ChildOf.relation,
    });

    const ReadNodes = Game.Inspector(
      'HierarchyEdge/Read',
      {
        queries: {
          nodes: Game.Query({
            selection: {
              tag: Game.Query.read(Tag),
              w2: Game.Query.read(h2d.WorldTransform),
              w3: Game.Query.read(h3d.WorldTransform),
            },
          }),
        },
      },
      ({ queries }) =>
        Object.fromEntries(
          Query.rows(queries.nodes).map((r) => [r.values.tag, r.values]),
        ),
    );

    const made = Game.Runtime.make({ services: Game.Runtime.services() });
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    const runtime = made.value;

    // Must terminate cleanly without infinite recursion/loop despite A<->B and C->C cycles
    expect(
      runtime.tick(
        Game.Schedule(
          SpawnEdgeCases,
          Game.Schedule.applyDeferred(),
          LinkEdgeCases,
          Game.Schedule.applyDeferred(),
          Prop2D,
          Prop3D,
        ),
      ).ok,
    ).toBe(true);

    const beforeDespawn = Inspector.run(runtime, ReadNodes);
    expect(Number.isFinite(beforeDespawn.cycleA!.w2.x)).toBe(true);
    expect(Number.isFinite(beforeDespawn.cycleB!.w2.x)).toBe(true);
    expect(Number.isFinite(beforeDespawn.cycleA!.w3.position.x)).toBe(true);
    expect(beforeDespawn.selfC!.w2).toEqual({
      ...TRANSFORM_2D_IDENTITY,
      x: 7,
      y: 3,
    });
    expect(beforeDespawn.selfC!.w3.position).toEqual({ x: 7, y: 3, z: 1 });
    // Intermediate ancestor without LocalTransform breaks chain cleanly -> child falls back to own local
    expect(beforeDespawn.underMid!.w2).toEqual({
      ...TRANSFORM_2D_IDENTITY,
      x: 4,
      y: 2,
    });
    expect(beforeDespawn.underMid!.w3.position).toEqual({ x: 4, y: 2, z: 0 });
    // Before despawn/detach, children inherit their parent offsets
    expect(beforeDespawn.ephemeralChild!.w2.x).toBeCloseTo(53, 10);
    expect(beforeDespawn.ephemeralChild!.w3.position.x).toBeCloseTo(53, 10);
    expect(beforeDespawn.detachChild!.w2.x).toBeCloseTo(42, 10);
    expect(beforeDespawn.detachChild!.w3.position.x).toBeCloseTo(42, 10);

    // Despawn ephemeralParent (cascades to ephemeralChild via Descriptor.Hierarchy)
    // and strip LocalTransform from detachParent -> detachChild cleanly falls back to own local!
    expect(
      runtime.tick(
        Game.Schedule(
          DespawnAndDetachParents,
          Game.Schedule.applyDeferred(),
          Prop2D,
          Prop3D,
        ),
      ).ok,
    ).toBe(true);

    const afterDespawn = Inspector.run(runtime, ReadNodes);
    expect(afterDespawn.ephemeralParent).toBeUndefined();
    expect(afterDespawn.ephemeralChild).toBeUndefined();
    expect(afterDespawn.detachChild!.w2.x).toBeCloseTo(2, 10);
    expect(afterDespawn.detachChild!.w2.y).toBeCloseTo(6, 10);
    expect(afterDespawn.detachChild!.w3.position).toEqual({
      x: 2,
      y: 6,
      z: 0,
    });
  });
});
