import { describe, expect, it } from 'vitest';

import {
  ActionBuffer,
  Clock,
  Command,
  Condition,
  CoyoteWindow,
  Descriptor,
  EASE_KINDS,
  EntityScope,
  Events,
  HostClock,
  InputCapture,
  Inspector,
  Machine,
  MemoryNetworkLink,
  Netcode,
  Query,
  Schema,
  Snapshot,
  actionBufferSchema,
  bufferAction,
  consumeActionBuffer,
  consumeCoyoteWindow,
  coyoteWindowSchema,
  createActionBuffer,
  createBroughtClock,
  createBroughtMultiClock,
  createCoyoteWindow,
  createHostEventConsumer,
  createLevelSpawner,
  createTickTween,
  ease,
  evalTickTween,
  fbm2D,
  fbm3D,
  isActionBuffered,
  isCoyoteActive,
  isTickTweenDone,
  refreshCoyoteWindow,
  steerArrive,
  steerFlee,
  steerSeek,
  steerSeparate,
  tickTweenProgress,
  tickTweenSchema,
  valueNoise2D,
  valueNoise3D,
  z,
} from '../../src/core/index';

describe('deterministic gameplay utilities (easings, tweens, buffers, multi-clock, level spawner, noise, steering, host events)', () => {
  it('evaluates all 25 Ops-based easing curves cleanly at boundaries, midpoints, and clamped inputs', () => {
    expect(EASE_KINDS).toHaveLength(25);
    for (const kind of EASE_KINDS) {
      expect(ease(kind, 0), `${kind}(0)`).toBe(0);
      expect(ease(kind, 1), `${kind}(1)`).toBe(1);
      expect(ease(kind, -0.5), `${kind}(-0.5)`).toBe(0);
      expect(ease(kind, 1.5), `${kind}(1.5)`).toBe(1);
      expect(ease(kind, Number.NaN), `${kind}(NaN)`).toBe(0);

      const mid = ease(kind, 0.5);
      expect(Number.isFinite(mid)).toBe(true);
      // Bit-identical repeat check
      expect(ease(kind, 0.37)).toBe(ease(kind, 0.37));
    }

    expect(ease('linear', 0.25)).toBe(0.25);
    expect(ease('inQuad', 0.5)).toBeCloseTo(0.25, 12);
    expect(ease('outQuad', 0.5)).toBeCloseTo(0.75, 12);
    expect(ease('inOutSine', 0.5)).toBeCloseTo(0.5, 12);
    // Overshoot curves go past [0, 1] mid-way
    expect(ease('outBack', 0.5)).toBeGreaterThan(0.5);
    expect(ease('inBack', 0.2)).toBeLessThan(0);
  });

  it('runs TickTween, ActionBuffer, and CoyoteWindow on Clock steps and round-trips through JSON snapshots', () => {
    const clock = createBroughtClock(60, 'GameplayTest/Time');
    const JumpState = Descriptor.ConstructedComponent(
      z.object({
        buffer: actionBufferSchema(clock.step),
        coyote: coyoteWindowSchema(clock.step),
        fade: tickTweenSchema,
        jumps: z.int().min(0),
      }),
    )('GameplayTest/JumpState');

    const Root = Schema.defineRoot('GameplayTest');
    const Game = Schema.bind(
      Schema.fragment({
        components: { JumpState },
        resources: { Time: clock.Time },
      }),
      Root,
    );

    const bufferWindow = Clock.durationOfSteps(clock.step, 5);
    const coyoteGrace = Clock.durationOfSteps(clock.step, 4);
    const fadeDuration = Clock.durationOfSteps(clock.step, 10);

    const Spawn = Game.System(
      'GameplayTest/Spawn',
      {
        resources: { time: Game.System.readResource(clock.Time) },
        commands: Command.allow(Command.spawns(JumpState)),
      },
      ({ resources, commands }) => {
        const t = resources.time.get();
        commands.spawn(
          Game.Command.spawn([
            JumpState,
            {
              buffer: createActionBuffer(),
              coyote: createCoyoteWindow(),
              fade: createTickTween(t, fadeDuration, 0, 100, 'inOutQuad'),
              jumps: 0,
            },
          ]),
        );
      },
    );

    const StepPlayer = Game.System(
      'GameplayTest/StepPlayer',
      {
        queries: {
          players: Game.Query({
            selection: { state: Game.Query.write(JumpState) },
          }),
        },
        resources: { time: Game.System.readResource(clock.Time) },
      },
      ({ queries, resources }) => {
        const t = resources.time.get();
        queries.players.eachById((batch, i) => {
          let state = batch.state[i]!;
          // Grounded on ticks 1..2, then walks off ledge at tick 3
          const grounded = t.step <= 2;
          let coyote = refreshCoyoteWindow(state.coyote, grounded, t, coyoteGrace);
          // Player presses jump at tick 5 (within coyote grace: deadline was 2 + 4 = 6!)
          let buffer =
            t.step === 5 ? bufferAction(t, bufferWindow) : state.buffer;
          let jumps = state.jumps;

          if (isActionBuffered(buffer, t) && isCoyoteActive(coyote, t)) {
            const consumedBuf = consumeActionBuffer(buffer, t);
            const consumedCoy = consumeCoyoteWindow(coyote, t);
            buffer = consumedBuf.next;
            coyote = consumedCoy.next;
            jumps += 1;
          }

          batch.state[i] = { ...state, buffer, coyote, jumps };
        });
      },
    );

    const Read = Game.Inspector(
      'GameplayTest/Read',
      {
        queries: {
          players: Game.Query({
            selection: { state: Game.Query.read(JumpState) },
          }),
        },
        resources: { time: Game.System.readResource(clock.Time) },
      },
      ({ queries, resources }) => ({
        time: resources.time.get(),
        player: Query.rows(queries.players)[0]!.values.state,
      }),
    );

    const made = Game.Runtime.make({
      services: Game.Runtime.services(),
      resources: { Time: clock.start() },
    });
    expect(made.ok).toBe(true);
    if (!made.ok) return;

    const runtime = made.value;
    expect(runtime.tick(Game.Schedule(Spawn, Game.Schedule.applyDeferred())).ok).toBe(true);

    const tick = Game.Schedule(
      Clock.system(Game, { name: 'GameplayTest/Advance', resource: clock.Time }),
      StepPlayer,
    );

    for (let i = 0; i < 5; i++) {
      expect(runtime.tick(tick).ok).toBe(true);
    }

    const mid = Inspector.run(runtime, Read);
    expect(mid.time.step).toBe(5);
    expect(mid.player.jumps).toBe(1);
    expect(isTickTweenDone(mid.player.fade, mid.time)).toBe(false);
    expect(evalTickTween(mid.player.fade, mid.time)).toBeCloseTo(50, 10);

    // JSON snapshot round-trip preserves TickTween, ActionBuffer, and CoyoteWindow
    const saved = Snapshot.save(runtime);
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    const restored = Snapshot.restore(runtime, JSON.parse(JSON.stringify(saved.value)));
    expect(restored.ok).toBe(true);

    for (let i = 0; i < 5; i++) {
      expect(runtime.tick(tick).ok).toBe(true);
    }
    const end = Inspector.run(runtime, Read);
    expect(isTickTweenDone(end.player.fade, end.time)).toBe(true);
    expect(evalTickTween(end.player.fade, end.time)).toBe(100);

    // Verify namespace companions
    const buf = ActionBuffer.trigger(end.time, bufferWindow);
    expect(ActionBuffer.isBuffered(buf, end.time)).toBe(true);
    expect(ActionBuffer.consume(buf, end.time).consumed).toBe(true);
    const coy = CoyoteWindow.refresh(
      CoyoteWindow.empty(),
      true,
      end.time,
      coyoteGrace,
    );
    expect(CoyoteWindow.isActive(coy, end.time)).toBe(true);
    expect(CoyoteWindow.consume(coy, end.time).consumed).toBe(true);
  });

  it('orchestrates gameplay, hitStop, and ui clocks cleanly with createBroughtMultiClock', () => {
    const clocks = createBroughtMultiClock(60, 'MultiTest');
    const Root = Schema.defineRoot('MultiTest');
    const Game = Schema.bind(clocks.fragment, Root);

    const Pause = Machine.make(Game, 'MultiTest/Pause', {
      Running: {},
      Paused: {},
    });
    const HitStop = Machine.make(Game, 'MultiTest/HitStop', {
      Normal: {},
      Frozen: {},
    });

    const PauseCtrl = Descriptor.Service<{
      pause: boolean;
      freeze: boolean;
    }>()('MultiTest/Ctrl');

    const ApplyMode = Game.System(
      'MultiTest/ApplyMode',
      {
        services: { ctrl: Game.System.service(PauseCtrl) },
        nextMachines: {
          pause: Game.System.nextState(Pause),
          hitStop: Game.System.nextState(HitStop),
        },
      },
      ({ services, nextMachines }) => {
        nextMachines.pause.setIfChanged({
          _tag: services.ctrl.pause ? 'Paused' : 'Running',
        });
        nextMachines.hitStop.setIfChanged({
          _tag: services.ctrl.freeze ? 'Frozen' : 'Normal',
        });
      },
    );

    const advanceClocks = clocks.createSchedule(Game, {
      pause: [Condition.inState(Pause, 'Paused')],
      hitStop: [Condition.inState(HitStop, 'Frozen')],
    });

    const ReadClocks = Game.Inspector(
      'MultiTest/ReadClocks',
      {
        resources: {
          gameplay: Game.System.readResource(clocks.gameplay.Time),
          hitStop: Game.System.readResource(clocks.hitStop.Time),
          ui: Game.System.readResource(clocks.ui.Time),
        },
      },
      ({ resources }) => ({
        gameplay: resources.gameplay.get(),
        hitStop: resources.hitStop.get(),
        ui: resources.ui.get(),
      }),
    );

    const ctrl = { pause: false, freeze: false };
    const made = Game.Runtime.make({
      services: Game.Runtime.services(Game.Runtime.service(PauseCtrl, ctrl)),
      resources: clocks.start(),
      machines: Game.Runtime.machines(
        Game.Runtime.machine(Pause, { _tag: 'Running' }),
        Game.Runtime.machine(HitStop, { _tag: 'Normal' }),
      ),
    });
    expect(made.ok).toBe(true);
    if (!made.ok) return;

    const runtime = made.value;
    const tick = Game.Schedule(
      ApplyMode,
      Game.Schedule.applyStateTransitions(),
      advanceClocks,
    );

    // 2 normal ticks -> all 3 clocks advance
    expect(runtime.tick(tick).ok).toBe(true);
    expect(runtime.tick(tick).ok).toBe(true);
    let snap = Inspector.run(runtime, ReadClocks);
    expect(snap.gameplay.step).toBe(2);
    expect(snap.hitStop.step).toBe(2);
    expect(snap.ui.step).toBe(2);

    // 2 hit-stop ticks -> gameplay holds (dt=0), hitStop & ui advance
    ctrl.freeze = true;
    expect(runtime.tick(tick).ok).toBe(true);
    expect(runtime.tick(tick).ok).toBe(true);
    snap = Inspector.run(runtime, ReadClocks);
    expect(snap.gameplay.step).toBe(2);
    expect(snap.gameplay.dt).toBe(0);
    expect(snap.hitStop.step).toBe(4);
    expect(snap.ui.step).toBe(4);

    // 2 paused ticks -> gameplay & hitStop hold, ui keeps advancing
    ctrl.pause = true;
    ctrl.freeze = false;
    expect(runtime.tick(tick).ok).toBe(true);
    expect(runtime.tick(tick).ok).toBe(true);
    snap = Inspector.run(runtime, ReadClocks);
    expect(snap.gameplay.step).toBe(2);
    expect(snap.hitStop.step).toBe(4);
    expect(snap.hitStop.dt).toBe(0);
    expect(snap.ui.step).toBe(6);
    expect(snap.ui.dt).toBeCloseTo(1 / 60, 12);
  });

  it('spawns Zod-validated level blueprints deterministically into an EntityScope and rejects invalid blueprints atomically', () => {
    const Pos = Descriptor.ConstructedComponent(
      z.object({ x: z.number(), y: z.number() }),
    )('Lvl/Pos');
    const Kind = Descriptor.ConstructedComponent(z.string())('Lvl/Kind');

    const Root = Schema.defineRoot('Lvl');
    const BlueprintService = Descriptor.Service<{ current: unknown }>()(
      'Lvl/Blueprint',
    );
    const LastResult = Descriptor.TransientResource<string>()('Lvl/LastResult');
    const GameWithRes = Schema.bind(
      Schema.fragment({
        components: { Pos, Kind },
        resources: { LastResult },
      }),
      Root,
    );
    const ScopedLevel = EntityScope.make(GameWithRes, 'Lvl/Scope');

    const spawner = createLevelSpawner({
      prefabs: {
        Hero: {
          schema: z.object({ x: z.number(), y: z.number() }),
          build: (p) =>
            GameWithRes.Command.spawn(
              [Pos, { x: p.x, y: p.y }],
              [Kind, 'Hero'],
            ),
        },
        Coin: {
          schema: z.object({
            x: z.number(),
            y: z.number(),
            value: z.int().min(1).default(1),
          }),
          build: (p) =>
            GameWithRes.Command.spawn(
              [Pos, { x: p.x, y: p.y }],
              [Kind, `Coin:${p.value}`],
            ),
        },
      },
    });

    const LoadLevel = GameWithRes.System(
      'Lvl/LoadLevel',
      {
        services: { bp: GameWithRes.System.service(BlueprintService) },
        resources: { res: GameWithRes.System.writeResource(LastResult) },
        commands: Command.allow(Command.spawns(Pos, Kind)),
      },
      ({ services, resources, commands }) => {
        const result = spawner.spawn(
          services.bp.current,
          commands,
          ScopedLevel,
        );
        resources.res.set(
          result.ok ? `ok:${result.value.draftCount}` : `err:${result.error._tag}`,
        );
      },
    );

    const UnloadLevel = GameWithRes.System(
      'Lvl/UnloadLevel',
      {
        commands: Command.allow(Command.despawnsScope(ScopedLevel)),
      },
      ({ commands }) => {
        commands.despawnScope(ScopedLevel);
      },
    );

    const ReadEntities = GameWithRes.Inspector(
      'Lvl/ReadEntities',
      {
        queries: {
          all: GameWithRes.Query({
            selection: {
              pos: GameWithRes.Query.read(Pos),
              kind: GameWithRes.Query.read(Kind),
            },
          }),
        },
        resources: { res: GameWithRes.System.readResource(LastResult) },
      },
      ({ queries, resources }) => ({
        status: resources.res.get(),
        entities: Query.rows(queries.all).map((r) => r.values),
      }),
    );

    const bpBox: { current: unknown } = {
      current: {
        id: 'bad-level',
        entities: [
          { prefab: 'Hero', params: { x: 1, y: 2 } },
          { prefab: 'Coin', params: { x: 3, y: 4, value: -5 } },
        ],
      },
    };
    const made = GameWithRes.Runtime.make({
      services: GameWithRes.Runtime.services(
        GameWithRes.Runtime.service(BlueprintService, bpBox),
      ),
      resources: { LastResult: '' },
    });
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    const runtime = made.value;

    // Invalid params on entity #2 must fail atomically with 0 spawned entities
    expect(
      runtime.tick(GameWithRes.Schedule(LoadLevel, GameWithRes.Schedule.applyDeferred()))
        .ok,
    ).toBe(true);
    let snap = Inspector.run(runtime, ReadEntities);
    expect(snap.status).toBe('err:InvalidPrefabParams');
    expect(snap.entities).toHaveLength(0);

    // Unknown prefab fails cleanly
    expect(
      spawner.parse({
        id: 'unknown',
        entities: [{ prefab: 'Boss', params: {} }],
      }).ok,
    ).toBe(false);

    // Valid blueprint built from tilemap objects spawns into EntityScope
    bpBox.current = spawner.fromTilemapObjects('stage-1', [
      {
        id: 1,
        name: 'hero',
        type: 'Hero',
        x: 16,
        y: 32,
        width: 16,
        height: 16,
        rotation: 0,
        visible: true,
      },
      {
        id: 2,
        name: 'gold',
        type: 'Coin',
        x: 64,
        y: 32,
        width: 8,
        height: 8,
        rotation: 0,
        visible: true,
        properties: { value: 5 },
      },
    ]);
    expect(
      runtime.tick(GameWithRes.Schedule(LoadLevel, GameWithRes.Schedule.applyDeferred()))
        .ok,
    ).toBe(true);
    snap = Inspector.run(runtime, ReadEntities);
    expect(snap.status).toBe('ok:2');
    expect(snap.entities).toEqual([
      { pos: { x: 16, y: 32 }, kind: 'Hero' },
      { pos: { x: 64, y: 32 }, kind: 'Coin:5' },
    ]);

    // despawnScope removes all level entities cleanly
    expect(
      runtime.tick(
        GameWithRes.Schedule(UnloadLevel, GameWithRes.Schedule.applyDeferred()),
      ).ok,
    ).toBe(true);
    expect(Inspector.run(runtime, ReadEntities).entities).toHaveLength(0);
  });

  it('produces deterministic seeded valueNoise2D/3D, fbm2D/3D, and 2D/3D steering vectors', () => {
    for (let i = 0; i < 20; i++) {
      const n2 = valueNoise2D(i * 0.37, i * -0.53, 12345);
      const n3 = valueNoise3D(i * 0.37, i * -0.53, i * 0.21, 12345);
      expect(n2).toBeGreaterThanOrEqual(0);
      expect(n2).toBeLessThanOrEqual(1);
      expect(n3).toBeGreaterThanOrEqual(0);
      expect(n3).toBeLessThanOrEqual(1);
      expect(n2).toBe(valueNoise2D(i * 0.37, i * -0.53, 12345));
      expect(n3).toBe(valueNoise3D(i * 0.37, i * -0.53, i * 0.21, 12345));
    }
    expect(valueNoise2D(1.25, 2.75, 1)).not.toBe(valueNoise2D(1.25, 2.75, 2));
    expect(fbm2D(0.4, 0.9, 77, { octaves: 4 })).toBe(
      fbm2D(0.4, 0.9, 77, { octaves: 4 }),
    );
    expect(fbm3D(0.4, 0.9, 1.3, 77, { octaves: 3 })).toBeGreaterThanOrEqual(0);
    expect(fbm3D(0.4, 0.9, 1.3, 77, { octaves: 3 })).toBeLessThanOrEqual(1);

    // 2D steering
    const seek2 = steerSeek({ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 10, y: 0 }, 5, 2);
    expect(seek2).toEqual({ x: 2, y: 0 });

    const arrive2 = steerArrive(
      { x: 0, y: 0 },
      { x: 0, y: 0 },
      { x: 2, y: 0 },
      10,
      4,
    );
    expect(arrive2.x).toBeCloseTo(5, 12);

    const flee2Far = steerFlee(
      { x: 10, y: 0 },
      { x: 0, y: 0 },
      { x: 0, y: 0 },
      5,
      8,
    );
    expect(flee2Far).toEqual({ x: 0, y: 0 });
    const flee2Near = steerFlee(
      { x: 2, y: 0 },
      { x: 0, y: 0 },
      { x: 0, y: 0 },
      5,
      8,
    );
    expect(flee2Near.x).toBeCloseTo(5, 12);

    const sep2 = steerSeparate(
      { x: 0, y: 0 },
      [
        { x: 1, y: 0 },
        { x: 0, y: 1 },
      ],
      3,
    );
    expect(sep2.x).toBeLessThan(0);
    expect(sep2.y).toBeLessThan(0);

    // 3D steering
    const seek3 = steerSeek(
      { x: 0, y: 0, z: 0 },
      { x: 0, y: 0, z: 0 },
      { x: 0, y: 0, z: 20 },
      6,
      3,
    );
    expect(seek3).toEqual({ x: 0, y: 0, z: 3 });

    const arrive3 = steerArrive(
      { x: 0, y: 0, z: 0 },
      { x: 0, y: 0, z: 0 },
      { x: 0, y: 5, z: 0 },
      10,
      10,
    );
    expect(arrive3.y).toBeCloseTo(5, 12);

    const flee3 = steerFlee(
      { x: 0, y: 0, z: 3 },
      { x: 0, y: 0, z: 0 },
      { x: 0, y: 0, z: 0 },
      4,
      10,
    );
    expect(flee3.z).toBeCloseTo(4, 12);

    const sep3 = steerSeparate(
      { x: 0, y: 0, z: 0 },
      [{ x: 0, y: 0, z: -1 }],
      5,
      2,
    );
    expect(sep3.z).toBeGreaterThan(0);
  });

  it('consumes host events uniformly across single-player Events.reader and @typeonce/ritmo-netcode sessions', () => {
    const SfxEvent = Descriptor.Event<{ readonly cue: string }>()(
      'EventTest/Sfx',
    );
    const PlayerInput = z.object({ fire: z.boolean() });
    type PlayerInput = z.infer<typeof PlayerInput>;

    const Seats = Descriptor.Service<Netcode.Source<PlayerInput>>()(
      'EventTest/Seats',
    );
    const Inputs = Descriptor.TransientResource<
      InputCapture.SnapshotOf<typeof Seats>
    >()('EventTest/Inputs');

    const Root = Schema.defineRoot('EventTest');
    const Game = Schema.bind(
      Schema.fragment({
        resources: { Inputs },
        events: { SfxEvent },
      }),
      Root,
    );

    const Capture = InputCapture.system(Game, {
      name: 'EventTest/Capture',
      source: Seats,
      resource: Inputs,
    });

    const EmitSfx = Game.System(
      'EventTest/EmitSfx',
      {
        resources: { inputs: Game.System.readResource(Inputs) },
        events: { sfx: Game.System.writeEvent(SfxEvent) },
      },
      ({ resources, events }) => {
        const snap = resources.inputs.get();
        for (let i = 0; i < snap.length; i++) {
          if (snap[i]?.fire) {
            events.sfx.emit({ cue: `shot:${i}` });
          }
        }
      },
    );

    const simulate = Game.Schedule(Capture, EmitSfx);

    // 1. Single-player Runtime via createHostEventConsumer({ runtime, descriptor })
    let fireNext = true;
    const spMade = Game.Runtime.make({
      services: Game.Runtime.services(
        Game.Runtime.service(Seats, {
          snapshot: () => [{ fire: fireNext }],
        }),
      ),
      resources: { Inputs: [] },
    });
    expect(spMade.ok).toBe(true);
    if (!spMade.ok) return;

    const spRuntime = spMade.value;
    const spConsumer = createHostEventConsumer({
      runtime: spRuntime,
      descriptor: SfxEvent,
    });
    expect(spConsumer.source).toBe('runtime');

    expect(spRuntime.tick(simulate).ok).toBe(true);
    fireNext = false;
    expect(spRuntime.tick(simulate).ok).toBe(true);

    const spCues: string[] = [];
    const spCount = spConsumer.drain((ev) => spCues.push(ev.cue));
    expect(spCount).toBe(1);
    expect(spCues).toEqual(['shot:0']);
    expect(spConsumer.takeWithdrawn()).toEqual([]);
    spConsumer.close();

    // Direct Events.reader overload
    const directConsumer = createHostEventConsumer(
      Events.reader(spRuntime, SfxEvent),
    );
    fireNext = true;
    expect(spRuntime.tick(simulate).ok).toBe(true);
    expect(directConsumer.take().map((r) => r.value.cue)).toEqual(['shot:0']);
    directConsumer.close();

    // 2. Real 2-peer @typeonce/ritmo-netcode rollback session with MemoryNetworkLink
    const seats = Netcode.seats(PlayerInput, {
      count: 2,
      idle: { fire: false },
    });
    expect(seats.ok).toBe(true);
    if (!seats.ok) return;

    const hostClock = HostClock.test();
    const links = MemoryNetworkLink.make({
      peers: 2,
      hostClock,
      seed: 1,
      latencyMS: 0,
    });
    expect(links.ok).toBe(true);
    if (!links.ok) return;
    const [link0, link1] = links.value;
    const step = Clock.hz(60);

    const makePeerRuntime = (source: Netcode.Source<PlayerInput>) =>
      Game.Runtime.make({
        services: Game.Runtime.services(Game.Runtime.service(Seats, source)),
        resources: { Inputs: [] },
      });

    const s0 = Netcode.rollback(makePeerRuntime, {
      simulate,
      seats: seats.value,
      seat: 0,
      links: [link0!],
      hostClock,
      step,
      hidden: 'none',
    });
    const s1 = Netcode.rollback(makePeerRuntime, {
      simulate,
      seats: seats.value,
      seat: 1,
      links: [link1!],
      hostClock,
      step,
      hidden: 'none',
    });
    expect(s0.ok && s1.ok).toBe(true);
    if (!s0.ok || !s1.ok) return;

    const netConsumer0 = createHostEventConsumer({
      session: s0.value,
      descriptor: SfxEvent,
    });
    expect(netConsumer0.source).toBe('netcode');

    // Step handshake & several frames with seat 0 firing once and seat 1 firing once
    const confirmedCues: string[] = [];
    for (let frame = 0; frame < 8; frame++) {
      hostClock.adjust(20);
      const r0 = s0.value.advance({ fire: frame === 2 });
      const r1 = s1.value.advance({ fire: frame === 3 });
      expect(r0.ok && r1.ok).toBe(true);
      netConsumer0.drain((ev) => confirmedCues.push(ev.cue));
    }

    expect(confirmedCues).toContain('shot:0');
    expect(confirmedCues).toContain('shot:1');
    // Each confirmed event fires strictly once (no rollback duplicates)
    expect(confirmedCues.filter((c) => c === 'shot:0')).toHaveLength(1);
    expect(confirmedCues.filter((c) => c === 'shot:1')).toHaveLength(1);
    netConsumer0.close();
  });

  it('keeps tickTweenProgress consistent on durationSteps <= 0, rejects scoped spawn without spawnIn, and guards NaN octaves in fbm2D/fbm3D', () => {
    const step = Clock.hz(60);
    const tBefore: Clock.Time<60> = { step: 4, hz: 60, dt: step.dt };
    const tAt: Clock.Time<60> = { step: 5, hz: 60, dt: step.dt };
    const zeroDurTween = {
      startStep: 5,
      durationSteps: 0,
      from: 10,
      to: 100,
      ease: 'linear' as const,
    };
    expect(isTickTweenDone(zeroDurTween, tBefore)).toBe(false);
    expect(tickTweenProgress(zeroDurTween, tBefore)).toBe(0);
    expect(evalTickTween(zeroDurTween, tBefore)).toBe(10);

    expect(isTickTweenDone(zeroDurTween, tAt)).toBe(true);
    expect(tickTweenProgress(zeroDurTween, tAt)).toBe(1);
    expect(evalTickTween(zeroDurTween, tAt)).toBe(100);

    const spawner = createLevelSpawner({
      prefabs: {
        Item: {
          schema: z.object({ x: z.number() }),
          build: (p) => ({ kind: 'item', x: p.x }),
        },
      },
    });
    const spawned: unknown[] = [];
    expect(() =>
      spawner.spawn(
        { id: 'lvl', entities: [{ prefab: 'Item', params: { x: 1 } }] },
        { spawn: (d) => spawned.push(d) },
        'my-scope',
      ),
    ).toThrow(/spawnIn/i);
    expect(spawned).toHaveLength(0);

    // fbm2D / fbm3D guard NaN octaves by falling back to 4 octaves instead of returning 0
    expect(fbm2D(0.4, 0.9, 77, { octaves: Number.NaN })).toBe(
      fbm2D(0.4, 0.9, 77, { octaves: 4 }),
    );
    expect(fbm3D(0.4, 0.9, 1.3, 77, { octaves: Number.NaN })).toBe(
      fbm3D(0.4, 0.9, 1.3, 77, { octaves: 4 }),
    );
  });
});
