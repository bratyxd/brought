import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  Descriptor,
  InputCapture,
  Inspector,
  Schema,
  z,
} from '../../src/core/index';
import { TuioParser, encodeTuio2DCurBundle } from '../../src/wall/index';
import {
  WallSimInput,
  createIdleWallSnapshot,
  createScriptedWallInput,
  wallToStage,
  type WallSnapshot,
  type WallTimeline,
} from '../../src/wall/sim';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WALL_SIM_PATH = path.resolve(__dirname, '../../src/wall/sim.ts');

describe('brought/wall/sim determinism & purity boundary', () => {
  it('contains zero host I/O, DOM, WebSocket, timer, or wall-clock references in src/wall/sim.ts', () => {
    const source = readFileSync(WALL_SIM_PATH, 'utf8');
    // Strip comments before scanning identifiers so doc comments describing what is excluded never trigger false positives.
    const withoutComments = source
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '');

    expect(withoutComments).not.toMatch(/\bDate\.now\b/);
    expect(withoutComments).not.toMatch(/\bperformance\.now\b/);
    expect(withoutComments).not.toMatch(/\bsetTimeout\b/);
    expect(withoutComments).not.toMatch(/\bsetInterval\b/);
    expect(withoutComments).not.toMatch(/\bWebSocket\b/);
    expect(withoutComments).not.toMatch(/\bwindow\b/);
    expect(withoutComments).not.toMatch(/\bdocument\b/);
    expect(withoutComments).not.toMatch(/\bglobalThis\b/);
    expect(withoutComments).not.toMatch(/\bMath\.random\b/);
  });

  it('replays deterministic scripted timelines bit-identically through Ritmo InputCapture', () => {
    const timeline: WallTimeline = [
      { frame: 0, hits: [{ x: 0.25, y: 0.5, id: 10 }] },
      {
        frame: 1,
        tuioFrames: [
          {
            profile: '/tuio/2Dcur',
            fseq: 7,
            source: 'lidar',
            timestamp: 16,
            cursors: [
              { sessionId: 1, x: 0.5, y: 0.5, vx: 0, vy: 0, accel: 0 },
            ],
            objects: [],
            blobs: [],
          },
        ],
      },
      {
        frame: 2,
        tuioFrames: [
          {
            profile: '/tuio/2Dcur',
            fseq: 8,
            source: 'lidar',
            timestamp: 32,
            cursors: [
              { sessionId: 1, x: 0.75, y: 0.5, vx: 1, vy: 0, accel: 0 },
            ],
            objects: [],
            blobs: [],
          },
        ],
      },
      {
        frame: 3,
        tuioFrames: [
          {
            profile: '/tuio/2Dcur',
            fseq: 9,
            source: 'lidar',
            timestamp: 48,
            cursors: [],
            objects: [],
            blobs: [],
          },
        ],
      },
    ];

    const runSimulation = (): readonly WallSnapshot[] => {
      const WallSvc = Descriptor.Service<
        InputCapture.SourceOf<ReturnType<typeof createScriptedWallInput>>
      >()('SimWall/Source');
      const WallRes = Descriptor.TransientResource<WallSnapshot>()(
        'SimWall/Snap',
      );
      const Hits = Descriptor.ConstructedResource(z.int().min(0))(
        'SimWall/Hits',
      );
      const Root = Schema.defineRoot('SimWall');
      const Game = Schema.bind(
        Schema.fragment({ resources: { WallRes, Hits } }),
        Root,
      );

      const Capture = InputCapture.system(Game, {
        name: 'SimWall/Capture',
        source: WallSvc,
        resource: WallRes,
      });
      const Count = Game.System(
        'SimWall/Count',
        {
          resources: {
            wall: Game.System.readResource(WallRes),
            hits: Game.System.writeResource(Hits),
          },
        },
        ({ resources }) => {
          const snap = resources.wall.get();
          if (snap.pressed.length > 0) {
            resources.hits.update((n) => n + snap.pressed.length);
          }
        },
      );
      const Read = Game.Inspector(
        'SimWall/Read',
        { resources: { wall: Game.System.readResource(WallRes) } },
        ({ resources }) => resources.wall.get(),
      );

      const scripted = WallSimInput.scripted(timeline);
      const made = Game.Runtime.make({
        services: Game.Runtime.services(Game.Runtime.service(WallSvc, scripted)),
        resources: { WallRes: createIdleWallSnapshot(), Hits: 0 },
      });
      expect(made.ok).toBe(true);
      if (!made.ok) throw new Error('make failed');

      const rt = made.value;
      const schedule = Game.Schedule(Capture, Count);
      const snaps: WallSnapshot[] = [];
      for (let i = 0; i < 5; i++) {
        expect(rt.tick(schedule).ok).toBe(true);
        snaps.push(Inspector.run(rt, Read));
      }
      expect(scripted.frames()).toBe(5);
      return snaps;
    };

    const runA = runSimulation();
    const runB = runSimulation();
    expect(runA).toEqual(runB);
    expect(runA[0]!.pressed).toHaveLength(1);
    expect(runA[0]!.released).toHaveLength(1);
    expect(runA[1]!.activeCount).toBe(1);
    expect(runA[2]!.moved).toHaveLength(1);
    expect(runA[3]!.released).toHaveLength(1);
    expect(runA[4]!.used).toBe(false);

    expect(wallToStage({ x: 0.5, y: 0.25 }, 1920, 1080)).toEqual({
      x: 960,
      y: 270,
    });
    expect(WallSimInput.idle()).toBe(createIdleWallSnapshot());
  });

  it('uses injectable deterministic clock in TuioParser without relying on Date.now()', () => {
    let fakeTime = 12_345;
    const parser = new TuioParser({ now: () => fakeTime });
    const bundle = encodeTuio2DCurBundle({
      fseq: 1,
      cursors: [{ sessionId: 4, x: 0.2, y: 0.8, vx: 0, vy: 0, accel: 0 }],
    });
    const frames = parser.feedBuffer(bundle);
    expect(frames).toHaveLength(1);
    expect(frames[0]!.timestamp).toBe(12_345);

    fakeTime += 5000;
    const pruned = parser.pruneStale();
    expect(pruned).toHaveLength(1);
    expect(pruned[0]!.timestamp).toBe(17_345);
  });
});
