import { describe, expect, it } from 'vitest';

import {
  Box2,
  Checkpoint,
  Descriptor,
  Inspector,
  Schema,
  SpatialHash2D,
  SpatialHash3D,
  createRewindableFlowField,
  createRewindableSpatialHash2D,
  createRewindableSpatialHash3D,
  createSnapshotableFlowField,
  createSpatialHash2D,
  createSpatialHash3D,
  findPathGraph,
  findPathGrid2D,
  z,
} from '../../src/core/index';

describe('deterministic SpatialHash2D/3D, Grid/Graph A*, and rewindable FlowField', () => {
  it('queries SpatialHash2D deterministically in ascending EntityId order regardless of insertion order', () => {
    const hashA = createSpatialHash2D(16);
    const hashB = new SpatialHash2D(16);

    const items = [
      { id: 42, x: 10, y: 10, r: 4 },
      { id: 5, x: 12, y: 12, r: 4 },
      { id: 19, x: 15, y: 15, r: 4 },
      { id: 100, x: 120, y: 120, r: 2 },
    ];
    for (const item of items) {
      hashA.insertPoint(item.id, item.x, item.y, item.r);
    }
    for (const item of [...items].reverse()) {
      hashB.insertPoint(item.id, item.x, item.y, item.r);
    }

    expect(hashA.size).toBe(4);
    expect(hashA.queryBox({ minX: 0, minY: 0, maxX: 20, maxY: 20 })).toEqual([
      5, 19, 42,
    ]);
    expect(hashB.queryBox({ minX: 0, minY: 0, maxX: 20, maxY: 20 })).toEqual([
      5, 19, 42,
    ]);

    expect(hashA.queryRadius({ x: 7, y: 7 }, 2)).toEqual([5, 42]);
    expect(hashA.queryPoint({ x: 12, y: 12 })).toEqual([5, 19, 42]);

    // Update & remove
    hashA.insertPoint(42, 200, 200, 1);
    expect(hashA.queryPoint({ x: 12, y: 12 })).toEqual([5, 19]);
    expect(hashA.remove(19)).toBe(true);
    expect(hashA.remove(999)).toBe(false);
    expect(hashA.size).toBe(3);

    // Snapshot & restore round-trip
    const snap = hashA.snapshot();
    hashA.clear();
    expect(hashA.size).toBe(0);
    hashA.restore(snap);
    expect(hashA.size).toBe(3);
    expect(hashA.queryPoint({ x: 200, y: 200 })).toEqual([42]);

    expect(() => createSpatialHash2D(0)).toThrow(RangeError);
  });

  it('queries SpatialHash3D deterministically in ascending EntityId order and supports snapshot/restore', () => {
    const hashA = createSpatialHash3D(10);
    const hashB = new SpatialHash3D(10);

    hashA.insertPoint(30, 5, 5, 5, 2);
    hashA.insertPoint(7, 6, 5, 5, 2);
    hashA.insertPoint(12, 5, 5, 8, 1);
    hashA.insertPoint(80, 50, 50, 50, 1);

    hashB.insertPoint(80, 50, 50, 50, 1);
    hashB.insertPoint(12, 5, 5, 8, 1);
    hashB.insertPoint(7, 6, 5, 5, 2);
    hashB.insertPoint(30, 5, 5, 5, 2);

    const queryBox = {
      min: { x: 0, y: 0, z: 0 },
      max: { x: 12, y: 12, z: 12 },
    };
    expect(hashA.queryBox(queryBox)).toEqual([7, 12, 30]);
    expect(hashB.queryBox(queryBox)).toEqual([7, 12, 30]);
    expect(hashA.queryRadius({ x: 5.5, y: 5, z: 5 }, 1)).toEqual([7, 30]);
    expect(hashA.queryPoint({ x: 5, y: 5, z: 5 })).toEqual([7, 30]);

    const snap = hashA.snapshot();
    hashA.clear();
    expect(hashA.size).toBe(0);
    hashA.restore(snap);
    expect(hashA.queryBox(queryBox)).toEqual([7, 12, 30]);

    expect(() => createSpatialHash3D(-2)).toThrow(RangeError);
  });

  it('finds shortest 2D grid paths deterministically with 4-way, 8-way, corner blocking, weighted cells, and step budgets', () => {
    // 6x5 grid with vertical wall at x=2 (gap at y=4)
    const wall = new Set(['2,0', '2,1', '2,2', '2,3']);
    const isWalkable = (x: number, y: number): boolean => !wall.has(`${x},${y}`);

    const res4 = findPathGrid2D({
      width: 6,
      height: 5,
      start: { x: 0, y: 0 },
      goal: { x: 5, y: 0 },
      isWalkable,
    });
    expect(res4.found).toBe(true);
    expect(res4.path[0]).toEqual({ x: 0, y: 0 });
    expect(res4.path[res4.path.length - 1]).toEqual({ x: 5, y: 0 });
    // Must pass through (2,4): 4 down + 5 right + 4 up = 13 steps
    expect(res4.cost).toBe(13);
    expect(res4.path).toContainEqual({ x: 2, y: 4 });

    // Deterministic tie-breaking: repeated runs produce identical path
    const res4Repeat = findPathGrid2D({
      width: 6,
      height: 5,
      start: { x: 0, y: 0 },
      goal: { x: 5, y: 0 },
      isWalkable,
    });
    expect(res4Repeat).toEqual(res4);

    // 8-way diagonal respects dontCrossCorners
    const cornerWall = new Set(['1,0', '0,1']);
    const blockedDiag = findPathGrid2D({
      width: 3,
      height: 3,
      start: { x: 0, y: 0 },
      goal: { x: 1, y: 1 },
      isWalkable: (x, y) => !cornerWall.has(`${x},${y}`),
      allowDiagonal: true,
      dontCrossCorners: true,
    });
    expect(blockedDiag.found).toBe(false);

    const allowedDiag = findPathGrid2D({
      width: 3,
      height: 3,
      start: { x: 0, y: 0 },
      goal: { x: 1, y: 1 },
      isWalkable: (x, y) => !cornerWall.has(`${x},${y}`),
      allowDiagonal: true,
      dontCrossCorners: false,
      heuristic: 'euclidean',
    });
    expect(allowedDiag.found).toBe(true);
    expect(allowedDiag.cost).toBeCloseTo(Math.SQRT2, 12);

    // Weighted terrain avoids expensive swamp
    const weighted = findPathGrid2D({
      width: 4,
      height: 3,
      start: { x: 0, y: 1 },
      goal: { x: 3, y: 1 },
      isWalkable: () => true,
      cellCost: (x, y) => (y === 1 && (x === 1 || x === 2) ? 10 : 1),
    });
    expect(weighted.found).toBe(true);
    expect(weighted.cost).toBe(5); // Detour around y=1 costs 5 instead of 21

    // Budget limit aborts gracefully
    const budgeted = findPathGrid2D({
      width: 20,
      height: 20,
      start: { x: 0, y: 0 },
      goal: { x: 19, y: 19 },
      isWalkable: () => true,
      maxSteps: 5,
    });
    expect(budgeted.found).toBe(false);
    expect(budgeted.budgetExhausted).toBe(true);
    expect(budgeted.explored).toBe(5);
  });

  it('finds shortest generic graph A* paths deterministically with string & numeric IDs', () => {
    const graph: Record<string, readonly { to: string; cost: number }[]> = {
      A: [
        { to: 'C', cost: 2 },
        { to: 'B', cost: 2 },
      ],
      B: [{ to: 'D', cost: 2 }],
      C: [{ to: 'D', cost: 2 }],
      D: [],
    };
    const graphReversed: Record<
      string,
      readonly { to: string; cost: number }[]
    > = {
      A: [
        { to: 'B', cost: 2 },
        { to: 'C', cost: 2 },
      ],
      B: [{ to: 'D', cost: 2 }],
      C: [{ to: 'D', cost: 2 }],
      D: [],
    };

    const p1 = findPathGraph({
      start: 'A',
      goal: 'D',
      neighbors: (n) => graph[n] ?? [],
    });
    const p2 = findPathGraph({
      start: 'A',
      goal: 'D',
      neighbors: (n) => graphReversed[n] ?? [],
    });
    expect(p1.found).toBe(true);
    expect(p1.cost).toBe(4);
    // Code-unit tie-breaker picks 'B' before 'C' regardless of edge order
    expect(p1.path).toEqual(['A', 'B', 'D']);
    expect(p2).toEqual(p1);

    // Unreachable goal
    const missing = findPathGraph({
      start: 1,
      goal: 99,
      neighbors: (n) => (n === 1 ? [{ to: 2, cost: 1 }] : []),
    });
    expect(missing.found).toBe(false);
    expect(missing.budgetExhausted).toBe(false);
  });

  it('rewinds SpatialHash and FlowField bit-identically under Ritmo Checkpoint.make', () => {
    const madeField = createRewindableFlowField(10);
    expect(madeField.ok).toBe(true);
    if (!madeField.ok) return;

    const rewindableField = madeField.value;
    const rewindableHash2 = createRewindableSpatialHash2D(10);
    const rewindableHash3 = createRewindableSpatialHash3D(10);

    const FlowService = Descriptor.Service<typeof rewindableField>()(
      'PathTest/Flow',
    );
    const Hash2Service = Descriptor.Service<typeof rewindableHash2>()(
      'PathTest/Hash2',
    );
    const Hash3Service = Descriptor.Service<typeof rewindableHash3>()(
      'PathTest/Hash3',
    );
    const GoalPos = Descriptor.ConstructedResource(
      z.object({ x: z.number(), y: z.number() }),
    )('PathTest/GoalPos');
    const StepCount = Descriptor.ConstructedResource(z.int().min(0))(
      'PathTest/StepCount',
    );

    const Root = Schema.defineRoot('PathTest');
    const Game = Schema.bind(
      Schema.fragment({ resources: { GoalPos, StepCount } }),
      Root,
    );

    const walls = [
      Box2.around(0, 0, 5, 5),
      Box2.around(100, 100, 5, 5),
      Box2.around(50, 50, 10, 5),
    ];

    const UpdateNav = Game.System(
      'PathTest/UpdateNav',
      {
        resources: {
          goal: Game.System.writeResource(GoalPos),
          steps: Game.System.writeResource(StepCount),
        },
        services: {
          flow: Game.System.service(FlowService),
          hash2: Game.System.service(Hash2Service),
          hash3: Game.System.service(Hash3Service),
        },
      },
      ({ resources, services }) => {
        const nextStep = resources.steps.get() + 1;
        resources.steps.set(nextStep);
        const goal = { x: 20 + nextStep * 15, y: 80 };
        resources.goal.set(goal);

        const flow = services.flow.current;
        flow.setWalls(walls, 4);
        flow.setGoal(goal);

        services.hash2.current.insertPoint(nextStep, goal.x, goal.y, 5);
        services.hash3.current.insertPoint(nextStep, goal.x, goal.y, 0, 5);
      },
    );

    const QueryNav = Game.Inspector(
      'PathTest/QueryNav',
      {
        services: {
          flow: Game.System.service(FlowService),
          hash2: Game.System.service(Hash2Service),
          hash3: Game.System.service(Hash3Service),
        },
      },
      ({ services }) => ({
        way: services.flow.current.way({ x: 20, y: 20 }),
        dist: services.flow.current.distance({ x: 20, y: 20 }),
        hash2Size: services.hash2.current.size,
        hash3Size: services.hash3.current.size,
      }),
    );

    const simulate = Game.Schedule(UpdateNav);
    const made = Game.Runtime.make({
      services: Game.Runtime.services(
        Game.Runtime.service(FlowService, rewindableField),
        Game.Runtime.service(Hash2Service, rewindableHash2),
        Game.Runtime.service(Hash3Service, rewindableHash3),
      ),
      resources: {
        GoalPos: { x: 20, y: 80 },
        StepCount: 0,
      },
    });
    expect(made.ok).toBe(true);
    if (!made.ok) return;

    const runtime = made.value;
    const checkpoints = Checkpoint.make(runtime);

    // Tick 1
    expect(runtime.tick(simulate).ok).toBe(true);
    const atTick1 = Inspector.run(runtime, QueryNav);
    expect(atTick1.way).toBeDefined();
    expect(atTick1.dist).toBeDefined();
    expect(atTick1.hash2Size).toBe(1);
    expect(atTick1.hash3Size).toBe(1);

    // Take checkpoint after tick 1, advance to tick 3
    const cp = checkpoints.take(simulate);
    expect(runtime.tick(simulate).ok).toBe(true);
    expect(runtime.tick(simulate).ok).toBe(true);
    const atTick3 = Inspector.run(runtime, QueryNav);
    expect(atTick3.hash2Size).toBe(3);

    // Rewind back to tick 1 -> FlowField & SpatialHashes match tick 1 bit-identically!
    const rewound = checkpoints.rewind(cp);
    expect(rewound.ok).toBe(true);
    const afterRewind = Inspector.run(runtime, QueryNav);
    expect(afterRewind).toEqual(atTick1);

    // Direct SnapshotableFlowField validation
    expect(createSnapshotableFlowField(0).ok).toBe(false);
    expect(createRewindableFlowField(-5).ok).toBe(false);
  });
});
