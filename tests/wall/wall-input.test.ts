import { describe, expect, expectTypeOf, it, vi } from 'vitest';
import {
  Descriptor,
  InputCapture,
  Inspector,
  Schema,
  Snapshot,
  z,
} from '../../src/core/index.js';
import {
  WallInput,
  getDesktopTuioBridge,
  wallToStage,
  type TuioFrame,
  type WallBlurTarget,
  type WallInputDevice,
  type WallMessageEventLike,
  type WallPointerEventLike,
  type WallPointerTarget,
  type WallPostMessageTarget,
} from '../../src/wall/index.js';

function makeTuioCurFrame(
  fseq: number,
  cursors: readonly { id: number; x: number; y: number; vx?: number; vy?: number }[],
): TuioFrame {
  return {
    profile: '/tuio/2Dcur',
    fseq,
    source: 'test@wall',
    timestamp: fseq * 10,
    cursors: cursors.map((c) => ({
      sessionId: c.id,
      x: c.x,
      y: c.y,
      vx: c.vx ?? 0,
      vy: c.vy ?? 0,
      accel: 0,
    })),
    objects: [],
    blobs: [],
  };
}

describe('WallInput Ritmo source & drivers (brought/wall)', () => {
  it('buffers sub-frame down+up soft-ball impacts so fast hits (<16.6ms) are never dropped', () => {
    const wall = WallInput.create();

    // Idle snapshot initially
    const s0 = wall.snapshot();
    expect(s0).toEqual(WallInput.idle());
    expect(s0.used).toBe(false);

    // Ball arrives at t=2ms (fseq 10) AND bounces off wall at t=9ms (fseq 11) BEFORE the 60 Hz tick!
    wall.pushTuioFrame(makeTuioCurFrame(10, [{ id: 7, x: 0.42, y: 0.68 }]));
    wall.pushTuioFrame(makeTuioCurFrame(11, []));

    const s1 = wall.snapshot();
    expect(s1.used).toBe(true);
    expect(s1.fseq).toBe(11);
    expect(s1.activeCount).toBe(0);
    expect(s1.points).toHaveLength(0);
    expect(s1.pressed).toHaveLength(1);
    expect(s1.pressed[0]).toMatchObject({
      id: 7,
      x: 0.42,
      y: 0.68,
      phase: 'down',
      source: 'tuio',
    });
    expect(s1.released).toHaveLength(1);
    expect(s1.released[0]).toMatchObject({
      id: 7,
      x: 0.42,
      y: 0.68,
      phase: 'up',
      source: 'tuio',
    });

    // Next tick drains cleanly with no ghost contacts
    const s2 = wall.snapshot();
    expect(s2.used).toBe(false);
    expect(s2.pressed).toHaveLength(0);
    expect(s2.released).toHaveLength(0);
    expect(s2.activeCount).toBe(0);
  });

  it('captures simultaneous multi-ball hits and continuous multi-frame drags accurately', () => {
    const wall = WallInput.create();

    // 4 simultaneous soft balls hit the wall in the same tick
    const hitIds = [
      wall.pushHit(0.1, 0.2, 'lidar'),
      wall.pushHit(0.9, 0.2, 'lidar'),
      wall.pushHit(0.5, 0.5, 'lidar'),
      wall.pushHit(0.3, 0.8, 'tuio'),
    ];
    expect(new Set(hitIds).size).toBe(4);

    // Plus a hand pressing down and holding
    wall.pushTuioFrame(makeTuioCurFrame(20, [{ id: 50, x: 0.2, y: 0.3 }]));

    const snap1 = wall.snapshot();
    expect(snap1.pressed).toHaveLength(5);
    expect(snap1.released).toHaveLength(4);
    expect(snap1.activeCount).toBe(1);
    expect(snap1.points).toHaveLength(1);
    expect(snap1.points[0]!.id).toBe(50);
    expect(snap1.points[0]!.phase).toBe('down');

    // Hand drags on tick 2
    wall.pushTuioFrame(makeTuioCurFrame(21, [{ id: 50, x: 0.35, y: 0.45, vx: 1.5, vy: 1.5 }]));
    const snap2 = wall.snapshot();
    expect(snap2.pressed).toHaveLength(0);
    expect(snap2.moved).toHaveLength(1);
    expect(snap2.moved[0]).toMatchObject({ id: 50, x: 0.35, y: 0.45, phase: 'move' });
    expect(snap2.points[0]!.phase).toBe('move');

    // Hand lifts on tick 3
    wall.pushTuioFrame(makeTuioCurFrame(22, []));
    const snap3 = wall.snapshot();
    expect(snap3.activeCount).toBe(0);
    expect(snap3.released).toHaveLength(1);
    expect(snap3.released[0]).toMatchObject({ id: 50, x: 0.35, y: 0.45, phase: 'up' });
  });

  it('plays deterministic timelines via WallInput.scripted and integrates directly with Ritmo InputCapture.system', () => {
    const WallService = Descriptor.Service<InputCapture.SourceOf<WallInputDevice>>()('WallTest/Wall');
    const WallRes = Descriptor.TransientResource<InputCapture.SnapshotOf<typeof WallService>>()(
      'WallTest/WallInput',
    );
    const Score = Descriptor.ConstructedResource(
      z.object({ hits: z.int(), lastX: z.number(), lastY: z.number() }),
    )('WallTest/Score');
    const Root = Schema.defineRoot('WallTest');
    const Game = Schema.bind(Schema.fragment({ resources: { WallRes, Score } }), Root);

    const CaptureWall = InputCapture.system(Game, {
      name: 'WallTest/CaptureWall',
      source: WallService,
      resource: WallRes,
    });

    const ProcessHits = Game.System(
      'WallTest/ProcessHits',
      {
        resources: {
          wall: Game.System.readResource(WallRes),
          score: Game.System.writeResource(Score),
        },
      },
      ({ resources }) => {
        const snap = resources.wall.get();
        if (snap.pressed.length === 0) {
          return;
        }
        const current = resources.score.get();
        const last = snap.pressed[snap.pressed.length - 1]!;
        const stagePos = wallToStage(last, 1920, 1080);
        resources.score.set({
          hits: current.hits + snap.pressed.length,
          lastX: stagePos.x,
          lastY: stagePos.y,
        });
      },
    );

    const ReadScore = Game.Inspector(
      'WallTest/ReadScore',
      { resources: { score: Game.System.readResource(Score) } },
      ({ resources }) => resources.score.get(),
    );

    const update = Game.Schedule(CaptureWall, ProcessHits);

    const scripted = WallInput.scripted([
      { frame: 0, hits: [{ x: 0.25, y: 0.5 }] },
      { frame: 1, hits: [{ x: 0.5, y: 0.5 }, { x: 0.75, y: 0.25 }] },
      {
        frame: 2,
        fseq: 42,
        points: [
          { id: 9, x: 0.5, y: 1.0, phase: 'down' },
          { id: 9, x: 0.5, y: 1.0, phase: 'up' },
        ],
      },
    ]);

    const made = Game.Runtime.make({
      services: Game.Runtime.services(Game.Runtime.service(WallService, scripted)),
      resources: {
        WallRes: WallInput.idle(),
        Score: { hits: 0, lastX: 0, lastY: 0 },
      },
    });
    expect(made.ok).toBe(true);
    if (!made.ok) return;

    const runtime = made.value;
    expect(runtime.tick(update).ok).toBe(true); // frame 0 -> 1 hit
    expect(runtime.tick(update).ok).toBe(true); // frame 1 -> +2 hits
    expect(runtime.tick(update).ok).toBe(true); // frame 2 -> +1 hit at (960, 1080)
    expect(runtime.tick(update).ok).toBe(true); // frame 3 -> idle
    expect(scripted.frames()).toBe(4);

    const finalScore = Inspector.run(runtime, ReadScore);
    expect(finalScore).toEqual({ hits: 4, lastX: 960, lastY: 1080 });

    // Verify world snapshot serializes cleanly (WallRes is TransientResource, Score is plain data)
    const saved = Snapshot.save(runtime);
    expect(saved.ok).toBe(true);
  });

  it('receives SensorHub iframe frames via attachPostMessage with origin filtering', () => {
    const listeners = new Set<(event: WallMessageEventLike) => void>();
    const fakeWindow: WallPostMessageTarget = {
      addEventListener(_type, listener) {
        listeners.add(listener);
      },
      removeEventListener(_type, listener) {
        listeners.delete(listener);
      },
    };
    const dispatch = (event: WallMessageEventLike): void => {
      for (const listener of listeners) {
        listener(event);
      }
    };

    const wall = WallInput.create();
    const detach = wall.attachPostMessage(fakeWindow, {
      allowedOrigins: ['brought://hub'],
    });

    // Disallowed origin ignored
    dispatch({
      origin: 'https://evil.example',
      data: { type: 'brought:wall-frame', hit: { x: 0.5, y: 0.5 } },
    });
    expect(wall.snapshot().used).toBe(false);

    // Allowed origin delivers TUIO frame, explicit points, and hits
    dispatch({
      origin: 'brought://hub',
      data: {
        type: 'brought:wall-frame',
        frame: makeTuioCurFrame(100, [{ id: 3, x: 0.2, y: 0.8 }]),
        hits: [{ x: 0.6, y: 0.4, source: 'lidar' }],
      },
    });

    const snap = wall.snapshot();
    expect(snap.fseq).toBe(100);
    expect(snap.pressed).toHaveLength(2);
    expect(snap.activeCount).toBe(1);
    expect(snap.released).toHaveLength(1);

    detach();
    expect(listeners.size).toBe(0);
  });

  it('supports runtime-toggleable attachPointerFallback normalizing mouse & multi-touch events', () => {
    const listeners = new Map<string, Set<(event: WallPointerEventLike) => void>>();
    const fakeCanvas: WallPointerTarget = {
      addEventListener(type, listener) {
        let set = listeners.get(type);
        if (!set) {
          set = new Set();
          listeners.set(type, set);
        }
        set.add(listener);
      },
      removeEventListener(type, listener) {
        listeners.get(type)?.delete(listener);
      },
      getBoundingClientRect() {
        return { left: 100, top: 50, width: 1000, height: 500 };
      },
    };

    const fire = (type: string, event: WallPointerEventLike): void => {
      for (const listener of listeners.get(type) ?? []) {
        listener(event);
      }
    };

    const wall = WallInput.create();
    const fallback = wall.attachPointerFallback(fakeCanvas);
    expect(fallback.isEnabled()).toBe(true);

    // Mouse down at (600, 300) -> normalized (0.5, 0.5)
    fire('pointerdown', {
      clientX: 600,
      clientY: 300,
      pointerId: 1,
      pointerType: 'mouse',
      button: 0,
      timeStamp: 100,
    });
    // Touch down simultaneously at (350, 175) -> normalized (0.25, 0.25)
    fire('pointerdown', {
      clientX: 350,
      clientY: 175,
      pointerId: 2,
      pointerType: 'touch',
      timeStamp: 100,
    });

    const snap1 = wall.snapshot();
    expect(snap1.activeCount).toBe(2);
    expect(snap1.pressed).toHaveLength(2);
    expect(snap1.pressed[0]).toMatchObject({ x: 0.5, y: 0.5, source: 'pointer', phase: 'down' });
    expect(snap1.pressed[1]).toMatchObject({ x: 0.25, y: 0.25, source: 'touch', phase: 'down' });

    // Disable pointer fallback at runtime -> automatically releases active pointers & ignores new clicks
    fallback.setEnabled(false);
    expect(fallback.isEnabled()).toBe(false);
    const snapRelease = wall.snapshot();
    expect(snapRelease.activeCount).toBe(0);
    expect(snapRelease.released).toHaveLength(2);

    fire('pointerdown', {
      clientX: 600,
      clientY: 300,
      pointerId: 3,
      pointerType: 'mouse',
      button: 0,
    });
    expect(wall.snapshot().used).toBe(false);

    // Re-enable via device toggle
    wall.setPointerFallbackEnabled(true);
    expect(fallback.isEnabled()).toBe(true);

    fire('pointerdown', {
      clientX: 1100,
      clientY: 550,
      pointerId: 4,
      pointerType: 'mouse',
      button: 0,
    });
    fire('pointerup', {
      clientX: 1100,
      clientY: 550,
      pointerId: 4,
      pointerType: 'mouse',
      button: 0,
    });
    const snapClick = wall.snapshot();
    expect(snapClick.pressed).toHaveLength(1);
    expect(snapClick.pressed[0]).toMatchObject({ x: 1, y: 1, source: 'pointer' });
    expect(snapClick.released).toHaveLength(1);
    expect(snapClick.activeCount).toBe(0);

    // Callable detach cleans up all listeners
    fallback();
    expect(listeners.get('pointerdown')?.size ?? 0).toBe(0);
  });

  it('focuses the owning window/frame before calling preventDefault on pointerdown (OOPIF keyboard focus)', () => {
    expectTypeOf<HTMLCanvasElement>().toExtend<WallPointerTarget>();
    expectTypeOf<Window>().toExtend<WallBlurTarget>();

    const calls: string[] = [];
    const listeners = new Map<string, Set<(event: WallPointerEventLike) => void>>();

    const ownerView = {
      focus() {
        calls.push('ownerView.focus');
      },
    };
    const fakeBlurTarget = {
      addEventListener() {},
      removeEventListener() {},
      focus() {
        calls.push('blurTarget.focus');
      },
    };
    const fakeCanvas: WallPointerTarget = {
      addEventListener(type, listener) {
        let set = listeners.get(type);
        if (!set) {
          set = new Set();
          listeners.set(type, set);
        }
        set.add(listener);
      },
      removeEventListener(type, listener) {
        listeners.get(type)?.delete(listener);
      },
      getBoundingClientRect() {
        return { left: 0, top: 0, width: 1000, height: 500 };
      },
      ownerDocument: { defaultView: ownerView },
      focus(options) {
        calls.push(`element.focus:${String(options?.preventScroll)}`);
      },
    };

    const windowFocus = vi.fn(() => {
      calls.push('window.focus');
    });
    vi.stubGlobal('window', { focus: windowFocus });

    try {
      const wall = WallInput.create();
      const fallback = wall.attachPointerFallback(fakeCanvas, {
        blurTarget: fakeBlurTarget,
      });

      const preventDefault = vi.fn(() => {
        calls.push('event.preventDefault');
      });

      for (const listener of listeners.get('pointerdown') ?? []) {
        listener({
          clientX: 500,
          clientY: 250,
          pointerId: 1,
          pointerType: 'mouse',
          button: 0,
          preventDefault,
        });
      }

      expect(preventDefault).toHaveBeenCalledTimes(1);
      expect(windowFocus).toHaveBeenCalledTimes(1);
      expect(calls).toEqual([
        'ownerView.focus',
        'blurTarget.focus',
        'window.focus',
        'element.focus:true',
        'event.preventDefault',
      ]);

      // Deduplicates when ownerView === blurTarget === window (standard browser canvas)
      fallback();
      calls.length = 0;
      const sharedWindow = {
        addEventListener() {},
        removeEventListener() {},
        focus() {
          calls.push('sharedWindow.focus');
        },
      };
      vi.stubGlobal('window', sharedWindow);
      const sharedCanvas: WallPointerTarget = {
        ...fakeCanvas,
        ownerDocument: { defaultView: sharedWindow },
      };
      const fallback2 = wall.attachPointerFallback(sharedCanvas, {
        blurTarget: sharedWindow,
      });

      for (const listener of listeners.get('pointerdown') ?? []) {
        listener({
          clientX: 250,
          clientY: 250,
          pointerId: 2,
          pointerType: 'mouse',
          button: 0,
          preventDefault,
        });
      }
      expect(calls).toEqual([
        'sharedWindow.focus',
        'element.focus:true',
        'event.preventDefault',
      ]);

      // Guards safely when focus() throws on restricted/mock targets
      fallback2();
      const throwingCanvas: WallPointerTarget = {
        ...fakeCanvas,
        ownerDocument: {
          defaultView: {
            focus() {
              throw new Error('blocked');
            },
          },
        },
        focus() {
          throw new Error('blocked');
        },
      };
      const fallback3 = wall.attachPointerFallback(throwingCanvas);
      const preventDefaultAfterThrow = vi.fn();
      for (const listener of listeners.get('pointerdown') ?? []) {
        listener({
          clientX: 500,
          clientY: 250,
          pointerId: 3,
          pointerType: 'mouse',
          button: 0,
          preventDefault: preventDefaultAfterThrow,
        });
      }
      expect(preventDefaultAfterThrow).toHaveBeenCalledTimes(1);
      expect(wall.snapshot().pressed.some((pt) => pt.x === 0.5 && pt.y === 0.5)).toBe(true);

      fallback3();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('subscribes to explicit or duck-typed window.broughtDesktop.tuio bridges via attachTuioBridge and cleans up on dispose', () => {
    const callbacks = new Set<(frame: TuioFrame) => void>();
    const wall = WallInput.create();
    wall.attachTuioBridge({
      onFrame(listener) {
        callbacks.add(listener);
        return () => callbacks.delete(listener);
      },
    });

    expect(callbacks.size).toBe(1);
    for (const cb of callbacks) {
      cb(makeTuioCurFrame(5, [{ id: 1, x: 0.75, y: 0.25 }]));
    }
    const snap = wall.snapshot();
    expect(snap.pressed).toHaveLength(1);
    expect(snap.pressed[0]!.x).toBe(0.75);

    wall.dispose();
    expect(callbacks.size).toBe(0);

    // Duck-typed auto-discovery of optional `globalThis.broughtDesktop.tuio`
    const duckCallbacks = new Set<(frame: TuioFrame) => void>();
    vi.stubGlobal('broughtDesktop', {
      isDesktop: true,
      tuio: {
        onFrame(listener: (frame: TuioFrame) => void) {
          duckCallbacks.add(listener);
          return () => duckCallbacks.delete(listener);
        },
        getStatus: async () => ({
          enabled: true,
          listening: true,
          udpPort: 3333,
          udpHost: '127.0.0.1',
          wsPort: null,
          packetsReceived: 0,
          framesEmitted: 0,
          activeCursors: 0,
          lastFrameAt: null,
        }),
      },
    });
    try {
      expect(getDesktopTuioBridge()).toBeDefined();
      const autoWall = WallInput.create();
      const detachAuto = autoWall.attachTuioBridge();
      expect(duckCallbacks.size).toBe(1);
      for (const cb of duckCallbacks) {
        cb(makeTuioCurFrame(9, [{ id: 2, x: 0.3, y: 0.7 }]));
      }
      expect(autoWall.snapshot().pressed[0]?.x).toBe(0.3);
      detachAuto();
      expect(duckCallbacks.size).toBe(0);
      autoWall.dispose();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('converts normalized wall points to stage pixels via wallToStage', () => {
    expect(wallToStage({ x: 0.5, y: 0.25 }, 1920, 1080)).toEqual({ x: 960, y: 270 });
    expect(wallToStage({ x: Number.NaN, y: 1 }, 1920, 1080)).toEqual({ x: 0, y: 1080 });
  });
});
