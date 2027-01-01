import { describe, expect, it } from 'vitest';

import {
  Clock,
  Debug,
  Descriptor,
  FixedLoop,
  HostClock,
  InputCapture,
  Inspector,
  Netcode,
  Random,
  Result,
  Schema,
  Snapshot,
  createBroughtClock,
  z,
} from '../../src/core/index';
import {
  BROUGHT_WEBGPU_CHROMIUM_ARGS,
  Desync,
  Determinism,
  Fuzz,
  Invariant,
  Replay,
  Session,
  Verify,
  assertDeterministicRun,
  assertRollbackDeterminism,
  assertSaveMigrations,
  assertSnapshotRoundTrip,
  createBroughtBrowserTestOptions,
  createDeterministicTickSource,
  createMemorySaveStore,
  createNoopLogger,
  createRecordingAudioService,
  getBroughtChromiumArgs,
  stepFixedTicks,
  verifyDeterminism,
} from '../../src/testing/index';

describe('brought/testing helpers', () => {
  const Root = Schema.defineRoot('TestingWorld');
  const clock = createBroughtClock(60, 'TestingWorld/Time');
  const Score = Descriptor.ConstructedResource(z.int().min(0))(
    'TestingWorld/Score',
  );
  const Rng = Descriptor.ConstructedResource(Random.codec)('TestingWorld/Rng');

  const Game = Schema.bind(
    Schema.fragment({
      resources: { Time: clock.Time, Score, Rng },
    }),
    Root,
  );

  const AddPoints = Game.System(
    'TestingWorld/AddPoints',
    {
      resources: {
        score: Game.System.writeResource(Score),
        rng: Game.System.writeResource(Rng),
      },
    },
    ({ resources }) => {
      const roll = Random.draw(resources.rng).integer(1, 7);
      resources.score.set(resources.score.get() + roll);
    },
  );

  const ReadScore = Game.Inspector(
    'TestingWorld/ReadScore',
    {
      resources: {
        time: Game.System.readResource(clock.Time),
        score: Game.System.readResource(Score),
      },
    },
    ({ resources }) => ({
      step: resources.time.get().step,
      score: resources.score.get(),
    }),
  );

  const update = Game.Schedule(
    Clock.system(Game, {
      name: 'TestingWorld/AdvanceTime',
      resource: clock.Time,
    }),
    AddPoints,
  );

  const makeRuntime = (seed: number, withDebug: boolean = false) => {
    const made = Game.Runtime.make({
      services: Game.Runtime.services(),
      resources: {
        Time: clock.start(),
        Score: 0,
        Rng: Random.seed(seed),
      },
      debug: withDebug
        ? Debug.enable({ hostClock: HostClock.test() })
        : undefined,
    });
    if (!made.ok) {
      throw new Error('Failed to create test runtime');
    }
    return made.value;
  };

  it('re-exports @typeonce/ritmo-devtools primitives and headless test adapters', async () => {
    expect(Session.make).toBeTypeOf('function');
    expect(Invariant.fromInspector).toBeTypeOf('function');
    expect(Fuzz.run).toBeTypeOf('function');
    expect(Replay.parse).toBeTypeOf('function');
    expect(Desync.compare).toBeTypeOf('function');
    expect(Determinism.check).toBeTypeOf('function');
    expect(Verify.acrossEngines).toBeTypeOf('function');

    // Headless spies & in-memory adapters re-exported from brought/testing
    const store = createMemorySaveStore();
    expect(store.backend).toBe('memory');
    await store.writeRaw('probe', 'ok');
    expect(await store.readRaw('probe')).toBe('ok');

    const audio = createRecordingAudioService();
    expect(audio.isHeadless).toBe(true);
    audio.play('laser', { channel: 'sfx' });
    expect(audio.getPlayedAliases()).toEqual(['laser']);
    audio.dispose();

    const logger = createNoopLogger();
    expect(logger.isNoop).toBe(true);
    expect(() => logger.info('noop message')).not.toThrow();
    expect(logger.getEntries()).toEqual([]);
  });

  it('steps fixed ticks and verifies snapshot round-trip', () => {
    const runtime = makeRuntime(1337);
    const seenTicks: number[] = [];

    const stepped = stepFixedTicks(runtime, update, 25, {
      onTick: (tickIndex) => seenTicks.push(tickIndex),
    });

    expect(stepped).toEqual({ ok: true, ticksExecuted: 25 });
    expect(seenTicks).toHaveLength(25);
    expect(Inspector.run(runtime, ReadScore).step).toBe(25);

    const roundTrip = assertSnapshotRoundTrip(runtime);
    expect(roundTrip.checksumBefore).toBe(roundTrip.checksumAfter);
    expect(() => stepFixedTicks(runtime, update, -1)).toThrow(RangeError);
  });

  it('stops stepFixedTicks early when a system returns Result.failure', () => {
    const FailOnTickThree = Game.System(
      'TestingWorld/FailOnTickThree',
      {
        resources: { time: Game.System.readResource(clock.Time) },
      },
      ({ resources }) => {
        if (resources.time.get().step === 3) {
          return Result.failure({ _tag: 'TestBoom' as const });
        }
        return Result.success(undefined);
      },
    );

    const failingSchedule = Game.Schedule(
      Clock.system(Game, {
        name: 'TestingWorld/AdvanceBeforeFail',
        resource: clock.Time,
      }),
      FailOnTickThree,
    );

    const runtime = makeRuntime(55);
    const failures: unknown[] = [];
    const result = stepFixedTicks(runtime, failingSchedule, 10, {
      onFailure: (error) => failures.push(error),
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.ticksExecuted).toBe(2);
      expect(result.failedAtTick).toBe(2);
    }
    expect(failures).toHaveLength(1);
  });

  it('verifies identical seeded runs and emits deep Desync.compare + culprit system diagnostics on divergence', () => {
    // Schedule-only mode (no custom step) runs Determinism.check cleanly
    const identical = assertDeterministicRun({
      createRuntime: () => makeRuntime(2026, true),
      ticks: 40,
      schedule: update,
    });
    expect(identical.deterministic).toBe(true);
    expect(identical.ticksExecuted).toBe(40);
    expect(identical.divergedAtTick).toBeNull();
    expect(identical.checksumA).toBe(identical.checksumB);
    expect(identical.deepCheck?.ok).toBe(true);

    // Divergent seeds fail at tick 0 with Desync.compare diffs.
    let count = 0;
    const divergent = verifyDeterminism({
      createRuntime: () => makeRuntime(++count === 1 ? 100 : 200),
      ticks: 10,
      step: (runtime) => runtime.tick(update),
      verifySnapshotRoundTrip: false,
    });
    expect(divergent.deterministic).toBe(false);
    expect(divergent.divergedAtTick).toBe(0);
    expect(divergent.checksumA).not.toBe(divergent.checksumB);
    expect(divergent.differences && divergent.differences.length).toBeGreaterThan(0);
    expect(divergent.diffText).toContain('TestingWorld/Rng');
    expect(divergent.divergingPath).toContain('TestingWorld/');

    // Non-deterministic system inside a debug runtime reports the exact culprit system name.
    let nondetCounter = 0;
    const CulpritSystem = Game.System(
      'TestingWorld/CulpritDrift',
      {
        resources: {
          score: Game.System.writeResource(Score),
          time: Game.System.readResource(clock.Time),
        },
      },
      ({ resources }) => {
        if (resources.time.get().step === 3) {
          resources.score.set(resources.score.get() + (++nondetCounter));
        }
      },
    );
    const driftSchedule = Game.Schedule(
      Clock.system(Game, {
        name: 'TestingWorld/AdvanceDrift',
        resource: clock.Time,
      }),
      CulpritSystem,
    );

    const deepDivergent = verifyDeterminism({
      createRuntime: () => makeRuntime(42, true),
      ticks: 6,
      schedule: driftSchedule,
      verifySnapshotRoundTrip: false,
    });
    expect(deepDivergent.deterministic).toBe(false);
    expect(deepDivergent.deepCheck?.ok).toBe(false);
    expect(deepDivergent.divergingSystem).toBe('TestingWorld/CulpritDrift');
    expect(deepDivergent.divergingPath).toBeDefined();
    expect(deepDivergent.diffText).toContain('TestingWorld/Score');

    expect(() =>
      assertDeterministicRun({
        createRuntime: () => makeRuntime(42, true),
        ticks: 6,
        schedule: driftSchedule,
        verifySnapshotRoundTrip: false,
      }),
    ).toThrow(/TestingWorld\/CulpritDrift/);

    // Scripted custom `step` + `schedule` on debug runtime:
    // Must NOT run conflicting Determinism.check(schedule) (no contradictory deepCheck.ok === true!),
    // while still detecting the exact culprit system via step-trace replay.
    let scriptedTrigger = false;
    const ScriptedCulprit = Game.System(
      'TestingWorld/ScriptedCulprit',
      {
        resources: {
          score: Game.System.writeResource(Score),
        },
      },
      ({ resources }) => {
        if (scriptedTrigger) {
          resources.score.set(resources.score.get() + 1);
        }
      },
    );
    const scriptedSchedule = Game.Schedule(
      Clock.system(Game, {
        name: 'TestingWorld/AdvanceScripted',
        resource: clock.Time,
      }),
      ScriptedCulprit,
    );

    let stepCallFlip = false;
    const scriptedDivergent = verifyDeterminism({
      createRuntime: () => makeRuntime(99, true),
      ticks: 4,
      schedule: scriptedSchedule,
      step: (runtime, tickIndex) => {
        // Diverges ONLY when driven by this custom scripted step (schedule alone is deterministic!)
        stepCallFlip = !stepCallFlip;
        scriptedTrigger = tickIndex === 2 && stepCallFlip;
        return runtime.tick(scriptedSchedule);
      },
      verifySnapshotRoundTrip: false,
    });
    expect(scriptedDivergent.deterministic).toBe(false);
    expect(scriptedDivergent.divergedAtTick).toBe(2);
    expect(scriptedDivergent.deepCheck).toBeUndefined();
    expect(scriptedDivergent.divergingSystem).toBe(
      'TestingWorld/ScriptedCulprit',
    );
    expect(scriptedDivergent.diffText).toContain('TestingWorld/Score');
  });

  it('verifies rollback determinism via assertRollbackDeterminism and catches RewindDiffers', () => {
    const NetInputSchema = z.object({ dx: z.number() });
    type NetInput = z.infer<typeof NetInputSchema>;

    const seatsResult = Netcode.seats(NetInputSchema, {
      count: 2,
      idle: { dx: 0 },
    });
    expect(seatsResult.ok).toBe(true);
    if (!seatsResult.ok) return;

    const NetRoot = Schema.defineRoot('RollbackTest');
    const NetInputSvc = Descriptor.Service<Netcode.Source<NetInput>>()('RollbackTest/InputSvc');
    const NetInputsRes = Descriptor.TransientResource<
      InputCapture.SnapshotOf<typeof NetInputSvc>
    >()('RollbackTest/Inputs');
    const NetPos = Descriptor.ConstructedResource(z.int())('RollbackTest/Pos');
    const NetClock = createBroughtClock(60, 'RollbackTest/Time');

    const NetGame = Schema.bind(
      Schema.fragment({
        resources: { Time: NetClock.Time, Inputs: NetInputsRes, Pos: NetPos },
      }),
      NetRoot,
    );

    const Capture = InputCapture.system(NetGame, {
      name: 'RollbackTest/Capture',
      source: NetInputSvc,
      resource: NetInputsRes,
    });
    const Advance = Clock.system(NetGame, {
      name: 'RollbackTest/Advance',
      resource: NetClock.Time,
    });
    const MoveClean = NetGame.System(
      'RollbackTest/MoveClean',
      {
        resources: {
          inputs: NetGame.System.readResource(NetInputsRes),
          pos: NetGame.System.writeResource(NetPos),
        },
      },
      ({ resources }) => {
        const p0 = resources.inputs.get()[0]?.dx ?? 0;
        resources.pos.set(resources.pos.get() + Math.trunc(p0));
      },
    );
    const cleanSchedule = NetGame.Schedule(Capture, Advance, MoveClean);

    const report = assertRollbackDeterminism({
      makeRuntime: (source) =>
        NetGame.Runtime.make({
          services: NetGame.Runtime.services(NetGame.Runtime.service(NetInputSvc, source)),
          resources: { Time: NetClock.start(), Inputs: [], Pos: 0 },
        }),
      seats: seatsResult.value,
      simulate: cleanSchedule,
      rewind: 4,
      ticks: 24,
      inputForTick: (tick) => ({ dx: tick % 3 === 0 ? 1 : 0 }),
    });
    expect(report.ticksExecuted).toBe(24);
    expect(report.status.rollbacks).toBeGreaterThan(0);
    expect(report.checksum.length).toBeGreaterThan(0);

    // Leaked external counter breaks rollback re-simulation and surfaces a RewindDiffers diff.
    let leakedExternalCounter = 0;
    const MoveLeaky = NetGame.System(
      'RollbackTest/MoveLeaky',
      {
        resources: { pos: NetGame.System.writeResource(NetPos) },
      },
      ({ resources }) => {
        leakedExternalCounter += 1;
        resources.pos.set(resources.pos.get() + leakedExternalCounter);
      },
    );
    const leakySchedule = NetGame.Schedule(Capture, Advance, MoveLeaky);

    expect(() =>
      assertRollbackDeterminism({
        makeRuntime: (source) =>
          NetGame.Runtime.make({
            services: NetGame.Runtime.services(NetGame.Runtime.service(NetInputSvc, source)),
            resources: { Time: NetClock.start(), Inputs: [], Pos: 0 },
          }),
        seats: seatsResult.value,
        simulate: leakySchedule,
        rewind: 2,
        ticks: 10,
        inputForTick: () => ({ dx: 1 }),
      }),
    ).toThrow(/Rollback determinism violation[\s\S]*RollbackTest\/Pos/);
  });

  it('migrates historical saved JSON fixtures and steps post-restore ticks via assertSaveMigrations', () => {
    const MigRoot = Schema.defineRoot('MigWorld');
    const migClock = createBroughtClock(60, 'MigWorld/Time');
    const Gold = Descriptor.ConstructedResource(z.int().min(0))('MigWorld/Gold');
    const Level = Descriptor.ConstructedResource(z.int().min(1))('MigWorld/Level');

    // v0 runtime (only Time + Gold).
    const GameV0 = Schema.bind(
      Schema.fragment({
        resources: { Time: migClock.Time, Gold },
      }),
      MigRoot,
    );
    const rtV0 = GameV0.Runtime.make({
      services: GameV0.Runtime.services(),
      resources: { Time: migClock.start(), Gold: 250 },
    });
    expect(rtV0.ok).toBe(true);
    if (!rtV0.ok) return;
    const savedV0 = Snapshot.save(rtV0.value);
    expect(savedV0.ok).toBe(true);
    if (!savedV0.ok) return;
    const fixtureV0Json = JSON.stringify(savedV0.value);

    // v1 runtime adds Level resource with a migration from v0 -> v1.
    const GameV1 = Schema.bind(
      Schema.fragment({
        resources: { Time: migClock.Time, Gold, Level },
      }),
      MigRoot,
    );
    const EarnGold = GameV1.System(
      'MigWorld/EarnGold',
      {
        resources: {
          gold: GameV1.System.writeResource(Gold),
          level: GameV1.System.readResource(Level),
        },
      },
      ({ resources }) => {
        resources.gold.set(resources.gold.get() + resources.level.get() * 10);
      },
    );
    const migUpdate = GameV1.Schedule(
      Clock.system(GameV1, {
        name: 'MigWorld/AdvanceTime',
        resource: migClock.Time,
      }),
      EarnGold,
    );
    const ReadMigState = GameV1.Inspector(
      'MigWorld/ReadState',
      {
        resources: {
          gold: GameV1.System.readResource(Gold),
          level: GameV1.System.readResource(Level),
        },
      },
      ({ resources }) => ({
        gold: resources.gold.get(),
        level: resources.level.get(),
      }),
    );

    const migrations = Snapshot.migrations(
      '0000000000000001',
      Snapshot.migration(1, (save) => ({
        ...save,
        resources: {
          ...save.resources,
          'MigWorld/Level': 2,
        },
      })),
    );

    const makeV1Runtime = () => {
      const made = GameV1.Runtime.make({
        services: GameV1.Runtime.services(),
        resources: { Time: migClock.start(), Gold: 0, Level: 1 },
        saves: migrations,
      });
      if (!made.ok) {
        throw new Error('Failed to build v1 runtime');
      }
      return made.value;
    };

    const report = assertSaveMigrations({
      createRuntime: makeV1Runtime,
      step: (runtime) => runtime.tick(migUpdate),
      ticksAfterRestore: 5,
      fixtures: [
        {
          name: 'v0-legacy-save',
          json: fixtureV0Json,
          expectGameVersion: 1,
          assert: (runtime) => {
            const state = Inspector.run(runtime, ReadMigState);
            expect(state.level).toBe(2);
            // 250 initial gold + 5 ticks * (level 2 * 10) = 350
            expect(state.gold).toBe(350);
          },
        },
      ],
    });

    expect(report.results).toHaveLength(1);
    expect(report.results[0]!.ticksExecuted).toBe(5);
    expect(report.results[0]!.checksumAfterTicks).not.toBe(
      report.results[0]!.checksumAfterRestore,
    );

    // Invalid fixture fails cleanly naming the fixture.
    expect(() =>
      assertSaveMigrations({
        createRuntime: makeV1Runtime,
        fixtures: [{ name: 'corrupt-save', json: '{"broken":true}' }],
      }),
    ).toThrow(/corrupt-save/);
  });

  it('drives FixedLoop headlessly with createDeterministicTickSource', () => {
    const runtime = makeRuntime(7);
    const tickSource = createDeterministicTickSource(1000 / 60);
    let renderedFrames = 0;

    const loop = FixedLoop.start({
      source: tickSource.source,
      step: clock.step,
      maxFrameSeconds: 0.25,
      maxStepsPerFrame: 5,
      update: () => runtime.tick(update),
      render: () => {
        renderedFrames += 1;
      },
      onFailure: (failure) => {
        throw new Error(`Unexpected loop failure: ${JSON.stringify(failure)}`);
      },
    });
    expect(loop.ok).toBe(true);
    if (!loop.ok) return;

    tickSource.advanceFrames(10);
    loop.value.stop();

    expect(renderedFrames).toBe(10);
    expect(Inspector.run(runtime, ReadScore).step).toBe(10);
  });

  it('builds WebGPU-first Vitest/Playwright browser test options matching Brought defaults', () => {
    expect(BROUGHT_WEBGPU_CHROMIUM_ARGS).toEqual([
      '--enable-gpu',
      '--enable-unsafe-webgpu',
    ]);

    const localOpts = createBroughtBrowserTestOptions();
    expect(localOpts.isolate).toBe(false);
    expect(localOpts.browser.enabled).toBe(true);
    expect(localOpts.browser.viewport).toEqual({ width: 800, height: 600 });
    expect(localOpts.browser.instances).toEqual([{ browser: 'chromium' }]);
    expect(localOpts.chromiumArgs).toEqual([
      '--enable-gpu',
      '--enable-unsafe-webgpu',
    ]);
    expect(localOpts.playwrightLaunchOptions.args).toEqual([
      '--enable-gpu',
      '--enable-unsafe-webgpu',
    ]);
    expect(localOpts.backends).toEqual(['webgpu', 'webgl']);

    const ciArgs = getBroughtChromiumArgs({
      ci: true,
      linuxVulkan: true,
      extraArgs: ['--enable-gpu', '--custom-flag'],
    });
    expect(ciArgs).toEqual([
      '--enable-gpu',
      '--enable-unsafe-webgpu',
      '--headless=new',
      '--enable-unsafe-swiftshader',
      '--use-angle=vulkan',
      '--ignore-gpu-blocklist',
      '--custom-flag',
    ]);

    const withProvider = createBroughtBrowserTestOptions({
      ci: true,
      providerFactory: (opts) => ({ kind: 'mock-playwright', ...opts }),
    });
    expect(withProvider.browser.provider).toEqual({
      kind: 'mock-playwright',
      launchOptions: {
        args: [
          '--enable-gpu',
          '--enable-unsafe-webgpu',
          '--headless=new',
          '--enable-unsafe-swiftshader',
        ],
      },
    });
  });
});
