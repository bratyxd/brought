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

  it('handles SpatialHash2D/3D negative coordinates, multi-cell update/remove ghost checks, snapshot isolation, and rejects NaN/Infinity', () => {
    // 2D negative coordinates + multi-cell update/remove ghost check
    const sh2 = createSpatialHash2D(10);
    sh2.insert(1, { minX: -25, minY: -15, maxX: 5, maxY: 15 });
    sh2.insert(2, { minX: -40, minY: -40, maxX: -30, maxY: -30 });
    expect(sh2.queryPoint({ x: -20, y: -10 })).toEqual([1]);
    expect(sh2.queryPoint({ x: -35, y: -35 })).toEqual([2]);
    expect(sh2.queryBox({ minX: -50, minY: -50, maxX: 10, maxY: 20 })).toEqual([
      1, 2,
    ]);

    // Move multi-cell entity 1 to positive quadrant -> zero ghost entries left in negative cells
    sh2.insert(1, { minX: 100, minY: 100, maxX: 120, maxY: 120 });
    expect(sh2.queryBox({ minX: -25, minY: -15, maxX: 5, maxY: 15 })).toEqual([]);
    expect(sh2.queryPoint({ x: 110, y: 110 })).toEqual([1]);

    // Snapshot isolation: mutating snapshot or live hash does not cross-contaminate
    const snap2 = sh2.snapshot();
    (snap2.entries[0]![1] as { minX: number }).minX = -9999;
    expect(sh2.getBounds(1)?.minX).toBe(100);
    sh2.remove(1);
    sh2.remove(2);
    expect(sh2.size).toBe(0);
    expect(sh2.queryBox({ minX: -100, minY: -100, maxX: 200, maxY: 200 })).toEqual(
      [],
    );

    // NaN / Infinity rejection on 2D insert/insertPoint without corrupting existing entry
    sh2.insert(7, { minX: 0, minY: 0, maxX: 5, maxY: 5 });
    expect(() =>
      sh2.insert(7, { minX: Number.NaN, minY: 0, maxX: 10, maxY: 10 }),
    ).toThrow(RangeError);
    expect(() =>
      sh2.insert(8, {
        minX: Number.NEGATIVE_INFINITY,
        minY: 0,
        maxX: Number.POSITIVE_INFINITY,
        maxY: 10,
      }),
    ).toThrow(RangeError);
    expect(() => sh2.insertPoint(9, Number.NaN, 0, 1)).toThrow(RangeError);
    expect(() =>
      sh2.insertPoint(9, 0, 0, Number.POSITIVE_INFINITY),
    ).toThrow(RangeError);
    // Entity 7 survived failed update untouched, and failed inserts created 0 ghost entries
    expect(sh2.size).toBe(1);
    expect(sh2.queryPoint({ x: 2, y: 2 })).toEqual([7]);
    // Queries with NaN / Infinity return [] without hanging
    expect(
      sh2.queryBox({
        minX: Number.NEGATIVE_INFINITY,
        minY: 0,
        maxX: Number.POSITIVE_INFINITY,
        maxY: 10,
      }),
    ).toEqual([]);
    expect(
      sh2.queryBox({ minX: Number.NaN, minY: 0, maxX: 10, maxY: 10 }),
    ).toEqual([]);
    expect(sh2.queryPoint({ x: Number.NaN, y: 0 })).toEqual([]);
    expect(sh2.queryPoint({ x: Number.POSITIVE_INFINITY, y: 0 })).toEqual([]);
    expect(sh2.queryRadius({ x: Number.NaN, y: 0 }, 5)).toEqual([]);
    expect(
      sh2.queryRadius({ x: 0, y: 0 }, Number.POSITIVE_INFINITY),
    ).toEqual([]);

    // 3D negative coordinates, multi-cell move/remove, snapshot isolation, NaN/Infinity guards
    const sh3 = createSpatialHash3D(10);
    sh3.insert(1, {
      min: { x: -25, y: -15, z: -30 },
      max: { x: 5, y: 15, z: 5 },
    });
    expect(sh3.queryPoint({ x: -20, y: -10, z: -20 })).toEqual([1]);

    sh3.insert(1, {
      min: { x: 50, y: 50, z: 50 },
      max: { x: 60, y: 60, z: 60 },
    });
    expect(
      sh3.queryBox({
        min: { x: -25, y: -15, z: -30 },
        max: { x: 5, y: 15, z: 5 },
      }),
    ).toEqual([]);
    expect(sh3.queryPoint({ x: 55, y: 55, z: 55 })).toEqual([1]);

    const snap3 = sh3.snapshot();
    (snap3.entries[0]![1].min as { x: number }).x = -8888;
    expect(sh3.getBounds(1)?.min.x).toBe(50);

    expect(() =>
      sh3.insert(1, {
        min: { x: Number.NaN, y: 0, z: 0 },
        max: { x: 1, y: 1, z: 1 },
      }),
    ).toThrow(RangeError);
    expect(() =>
      sh3.insert(2, {
        min: { x: Number.NEGATIVE_INFINITY, y: 0, z: 0 },
        max: { x: Number.POSITIVE_INFINITY, y: 1, z: 1 },
      }),
    ).toThrow(RangeError);
    expect(() => sh3.insertPoint(2, 0, Number.NaN, 0, 1)).toThrow(RangeError);
    expect(sh3.size).toBe(1);
    expect(sh3.queryPoint({ x: 55, y: 55, z: 55 })).toEqual([1]);

    expect(
      sh3.queryBox({
        min: { x: Number.NEGATIVE_INFINITY, y: 0, z: 0 },
        max: { x: Number.POSITIVE_INFINITY, y: 100, z: 100 },
      }),
    ).toEqual([]);
    expect(sh3.queryPoint({ x: 0, y: Number.NaN, z: 0 })).toEqual([]);
    expect(sh3.queryRadius({ x: 0, y: 0, z: Number.NaN }, 10)).toEqual([]);
    expect(
      sh3.queryRadius({ x: 0, y: 0, z: 0 }, Number.POSITIVE_INFINITY),
    ).toEqual([]);
  });

  it('guards findPathGrid2D & findPathGraph against NaN/0 maxSteps, zero-weight cycles, and negative-weight edges', () => {
    // Grid: maxSteps: NaN falls back to default grid budget (does not disable budget!)
    const nanGrid = findPathGrid2D({
      width: 4,
      height: 4,
      start: { x: 0, y: 0 },
      goal: { x: 3, y: 3 },
      isWalkable: () => true,
      maxSteps: Number.NaN,
    });
    expect(nanGrid.found).toBe(true);
    expect(nanGrid.budgetExhausted).toBe(false);

    // Grid: maxSteps: 0 returns budgetExhausted: true cleanly (even on start === goal)
    const zeroBudgetGridSame = findPathGrid2D({
      width: 4,
      height: 4,
      start: { x: 1, y: 1 },
      goal: { x: 1, y: 1 },
      isWalkable: () => true,
      maxSteps: 0,
    });
    expect(zeroBudgetGridSame).toEqual({
      found: false,
      path: [],
      cost: 0,
      explored: 0,
      budgetExhausted: true,
    });
    const zeroBudgetGridDiff = findPathGrid2D({
      width: 4,
      height: 4,
      start: { x: 0, y: 0 },
      goal: { x: 3, y: 3 },
      isWalkable: () => true,
      maxSteps: 0,
    });
    expect(zeroBudgetGridDiff.budgetExhausted).toBe(true);
    expect(zeroBudgetGridDiff.explored).toBe(0);

    // Grid: zero-weight cells terminate cleanly, negative-weight cells are skipped
    const zeroWeightGrid = findPathGrid2D({
      width: 3,
      height: 3,
      start: { x: 0, y: 0 },
      goal: { x: 2, y: 2 },
      isWalkable: () => true,
      cellCost: () => 0,
    });
    expect(zeroWeightGrid.found).toBe(true);
    expect(zeroWeightGrid.cost).toBe(0);

    const negWeightGrid = findPathGrid2D({
      width: 3,
      height: 1,
      start: { x: 0, y: 0 },
      goal: { x: 2, y: 0 },
      isWalkable: () => true,
      cellCost: (x) => (x === 1 ? -5 : 1),
    });
    expect(negWeightGrid.found).toBe(false);

    // Graph: maxSteps: NaN falls back to default budget (10_000) instead of infinite expansion
    const nanGraph = findPathGraph({
      start: 0,
      goal: -1, // unreachable on infinite positive chain 0 -> 1 -> 2 -> ...
      neighbors: (n) => [{ to: n + 1, cost: 1 }],
      maxSteps: Number.NaN,
    });
    expect(nanGraph.found).toBe(false);
    expect(nanGraph.budgetExhausted).toBe(true);
    expect(nanGraph.explored).toBe(10_000);

    // Graph: maxSteps: 0 returns budgetExhausted: true cleanly
    const zeroBudgetGraph = findPathGraph({
      start: 'A',
      goal: 'A',
      neighbors: () => [],
      maxSteps: 0,
    });
    expect(zeroBudgetGraph).toEqual({
      found: false,
      path: [],
      cost: 0,
      explored: 0,
      budgetExhausted: true,
    });

    // Graph: zero-weight cycles terminate cleanly and negative-weight edges are ignored
    const zeroCycleGraph: Record<string, readonly { to: string; cost: number }[]> = {
      A: [
        { to: 'B', cost: 0 },
        { to: 'C', cost: -10 }, // invalid negative edge must be ignored
      ],
      B: [
        { to: 'A', cost: 0 }, // zero-cost cycle back to A
        { to: 'C', cost: 0 },
      ],
      C: [],
    };
    const zeroCycleRes = findPathGraph({
      start: 'A',
      goal: 'C',
      neighbors: (n) => zeroCycleGraph[n] ?? [],
    });
    expect(zeroCycleRes.found).toBe(true);
    expect(zeroCycleRes.path).toEqual(['A', 'B', 'C']);
    expect(zeroCycleRes.cost).toBe(0);
  });
});
