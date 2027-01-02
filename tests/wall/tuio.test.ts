import { describe, expect, it } from 'vitest';
import {
  TuioParser,
  encodeOscBundle,
  encodeTuio2DBlbBundle,
  encodeTuio2DCurBundle,
  encodeTuio2DObjBundle,
  isNewerTuioFseq,
  oscFloat,
  oscInt,
  oscMessage,
  oscString,
  type TuioFrame,
} from '../../src/wall/index.js';

describe('TUIO 1.1 stateful frame assembler (brought/wall)', () => {
  it('assembles /tuio/2Dcur frames atomically on fseq, preserves stationary cursors, and prunes removed IDs', () => {
    const emitted: TuioFrame[] = [];
    let now = 1000;
    const parser = new TuioParser({
      now: () => now,
      cursorTimeoutMs: 3000,
      onFrame: (frame) => emitted.push(frame),
    });

    // Feed alive + set WITHOUT fseq -> nothing emitted yet
    const partial = encodeOscBundle([
      oscMessage('/tuio/2Dcur', [oscString('source'), oscString('wallpulse@127.0.0.1')]),
      oscMessage('/tuio/2Dcur', [oscString('alive'), oscInt(10), oscInt(11)]),
      oscMessage('/tuio/2Dcur', [
        oscString('set'),
        oscInt(10),
        oscFloat(0.25),
        oscFloat(0.5),
        oscFloat(0.1),
        oscFloat(-0.2),
        oscFloat(0.05),
      ]),
    ]);
    expect(parser.feedBuffer(partial)).toHaveLength(0);
    expect(emitted).toHaveLength(0);

    // Complete cursor 11 + commit fseq 1
    const commit1 = encodeOscBundle([
      oscMessage('/tuio/2Dcur', [
        oscString('set'),
        oscInt(11),
        oscFloat(0.8),
        oscFloat(0.2),
        oscFloat(0),
        oscFloat(0),
        oscFloat(0),
      ]),
      oscMessage('/tuio/2Dcur', [oscString('fseq'), oscInt(1)]),
    ]);
    const frames1 = parser.feedBuffer(commit1);
    expect(frames1).toHaveLength(1);
    expect(frames1[0]!.profile).toBe('/tuio/2Dcur');
    expect(frames1[0]!.fseq).toBe(1);
    expect(frames1[0]!.source).toBe('wallpulse@127.0.0.1');
    expect(frames1[0]!.cursors).toHaveLength(2);
    expect(frames1[0]!.cursors[0]!.sessionId).toBe(10);
    expect(frames1[0]!.cursors[0]!.x).toBeCloseTo(0.25, 5);
    expect(frames1[0]!.cursors[1]!.sessionId).toBe(11);

    // Frame 2: only cursor 11 moves, cursor 10 is still in alive (stationary, no set)
    now += 16;
    const bundle2 = encodeTuio2DCurBundle({
      fseq: 2,
      aliveIds: [10, 11],
      cursors: [
        { sessionId: 11, x: 0.85, y: 0.25, vx: 0.5, vy: 0.5, accel: 0.1 },
      ],
    });
    const frames2 = parser.feedBuffer(bundle2);
    expect(frames2).toHaveLength(1);
    expect(frames2[0]!.cursors).toHaveLength(2);
    const c10 = frames2[0]!.cursors.find((c) => c.sessionId === 10)!;
    const c11 = frames2[0]!.cursors.find((c) => c.sessionId === 11)!;
    expect(c10.x).toBeCloseTo(0.25, 5);
    expect(c11.x).toBeCloseTo(0.85, 5);

    // Frame 3: empty alive removes both cursors
    now += 16;
    const bundle3 = encodeTuio2DCurBundle({ fseq: 3, cursors: [] });
    const frames3 = parser.feedBuffer(bundle3);
    expect(frames3).toHaveLength(1);
    expect(frames3[0]!.cursors).toHaveLength(0);
    expect(parser.getActiveCursors()).toHaveLength(0);
    expect(emitted).toHaveLength(3);
  });

  it('drops out-of-order and duplicate fseq packets, accepts keepalive -1, and handles 31-bit wraparound', () => {
    expect(isNewerTuioFseq(2, 1)).toBe(true);
    expect(isNewerTuioFseq(1, 2)).toBe(false);
    expect(isNewerTuioFseq(2, 2)).toBe(false);
    expect(isNewerTuioFseq(-1, 500)).toBe(true);
    expect(isNewerTuioFseq(0, 0x7fffffff)).toBe(true);
    expect(isNewerTuioFseq(5, 0x7ffffffe)).toBe(true);

    let now = 5000;
    const parser = new TuioParser({ now: () => now, staleSenderResetMs: 2000 });

    const f10 = parser.feedBuffer(
      encodeTuio2DCurBundle({
        fseq: 10,
        cursors: [{ sessionId: 1, x: 0.5, y: 0.5, vx: 0, vy: 0, accel: 0 }],
      }),
    );
    expect(f10).toHaveLength(1);

    // Out-of-order fseq 9 must be ignored without overwriting active cursor 1
    now += 10;
    const f9 = parser.feedBuffer(
      encodeTuio2DCurBundle({
        fseq: 9,
        cursors: [{ sessionId: 1, x: 0.1, y: 0.1, vx: 0, vy: 0, accel: 0 }],
      }),
    );
    expect(f9).toHaveLength(0);
    expect(parser.getActiveCursors()[0]!.x).toBeCloseTo(0.5, 5);

    // Duplicate fseq 10 ignored
    now += 10;
    expect(
      parser.feedBuffer(encodeTuio2DCurBundle({ fseq: 10, cursors: [] })),
    ).toHaveLength(0);
    expect(parser.getActiveCursors()).toHaveLength(1);

    // Keepalive -1 accepted without disturbing lastFseq=10
    now += 10;
    const keepalive = parser.feedBuffer(
      encodeTuio2DCurBundle({
        fseq: -1,
        cursors: [{ sessionId: 1, x: 0.5, y: 0.5, vx: 0, vy: 0, accel: 0 }],
      }),
    );
    expect(keepalive).toHaveLength(1);
    expect(keepalive[0]!.fseq).toBe(-1);

    // Duplicate 10 is STILL rejected after keepalive, while 11 is accepted
    now += 10;
    expect(parser.feedBuffer(encodeTuio2DCurBundle({ fseq: 10, cursors: [] }))).toHaveLength(0);
    expect(parser.feedBuffer(encodeTuio2DCurBundle({ fseq: 11, cursors: [] }))).toHaveLength(1);

    // Wraparound at 0x7fffffff -> 0 -> 1
    const wrapParser = new TuioParser({ now: () => now });
    expect(
      wrapParser.feedBuffer(encodeTuio2DCurBundle({ fseq: 0x7fffffff, cursors: [] })),
    ).toHaveLength(1);
    expect(
      wrapParser.feedBuffer(encodeTuio2DCurBundle({ fseq: 0, cursors: [] })),
    ).toHaveLength(1);
    expect(
      wrapParser.feedBuffer(encodeTuio2DCurBundle({ fseq: 1, cursors: [] })),
    ).toHaveLength(1);

    // Sender restart recovery after silence (> staleSenderResetMs)
    now += 3000;
    const restarted = parser.feedBuffer(
      encodeTuio2DCurBundle({
        fseq: 1,
        cursors: [{ sessionId: 99, x: 0.3, y: 0.7, vx: 0, vy: 0, accel: 0 }],
      }),
    );
    expect(restarted).toHaveLength(1);
    expect(restarted[0]!.cursors[0]!.sessionId).toBe(99);
  });

  it('expires stale cursors cleanly via pruneStale after cursorTimeoutMs', () => {
    let now = 10_000;
    const emitted: TuioFrame[] = [];
    const parser = new TuioParser({
      now: () => now,
      cursorTimeoutMs: 1000,
      onFrame: (f) => emitted.push(f),
    });

    parser.feedBuffer(
      encodeTuio2DCurBundle({
        fseq: 1,
        cursors: [{ sessionId: 7, x: 0.4, y: 0.6, vx: 0, vy: 0, accel: 0 }],
      }),
    );
    expect(parser.getActiveCursors()).toHaveLength(1);

    // Within timeout -> stays active
    now += 500;
    expect(parser.pruneStale()).toHaveLength(0);
    expect(parser.getActiveCursors()).toHaveLength(1);

    // Past timeout -> expires and emits clean empty frame
    now += 600;
    const expired = parser.pruneStale();
    expect(expired).toHaveLength(1);
    expect(expired[0]!.fseq).toBe(-1);
    expect(expired[0]!.cursors).toHaveLength(0);
    expect(parser.getActiveCursors()).toHaveLength(0);
    expect(emitted).toHaveLength(2);
  });

  it('supports extensible /tuio/2Dobj and /tuio/2Dblb profiles', () => {
    const parser = new TuioParser();

    const objFrames = parser.feedBuffer(
      encodeTuio2DObjBundle({
        fseq: 1,
        source: 'fiducial@wall',
        objects: [
          {
            sessionId: 5,
            classId: 12,
            x: 0.5,
            y: 0.5,
            angle: 1.57,
            vx: 0.1,
            vy: -0.1,
            vAngle: 0.2,
            accel: 0.01,
            rotAccel: 0.02,
          },
        ],
      }),
    );
    expect(objFrames).toHaveLength(1);
    expect(objFrames[0]!.profile).toBe('/tuio/2Dobj');
    expect(objFrames[0]!.objects[0]!.classId).toBe(12);
    expect(objFrames[0]!.objects[0]!.angle).toBeCloseTo(1.57, 4);

    const blbFrames = parser.feedBuffer(
      encodeTuio2DBlbBundle({
        fseq: 1,
        source: 'lidar-blob@wall',
        blobs: [
          {
            sessionId: 9,
            x: 0.3,
            y: 0.4,
            angle: 0.5,
            width: 0.08,
            height: 0.08,
            area: 0.0064,
            vx: 0,
            vy: 0,
            vAngle: 0,
            accel: 0,
            rotAccel: 0,
          },
        ],
      }),
    );
    expect(blbFrames).toHaveLength(1);
    expect(blbFrames[0]!.profile).toBe('/tuio/2Dblb');
    expect(blbFrames[0]!.blobs[0]!.width).toBeCloseTo(0.08, 4);
    expect(blbFrames[0]!.blobs[0]!.area).toBeCloseTo(0.0064, 5);
  });
});
