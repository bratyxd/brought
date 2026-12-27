import { describe, expect, it } from 'vitest';

import {
  Clock,
  Descriptor,
  FixedLoop,
  Inspector,
  Random,
  Result,
  Schema,
  createBroughtClock,
  z,
} from '../../src/core/index';
import {
  BROUGHT_WEBGPU_CHROMIUM_ARGS,
  assertDeterministicRun,
  assertSnapshotRoundTrip,
  createBroughtBrowserTestOptions,
  createDeterministicTickSource,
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

  const makeRuntime = (seed: number) => {
    const made = Game.Runtime.make({
      services: Game.Runtime.services(),
      resources: {
        Time: clock.start(),
        Score: 0,
        Rng: Random.seed(seed),
      },
    });
    if (!made.ok) {
      throw new Error('Failed to create test runtime');
    }
    return made.value;
  };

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

  it('verifies identical seeded runs are deterministic and catches divergence', () => {
    const identical = assertDeterministicRun({
      createRuntime: () => makeRuntime(2026),
      ticks: 40,
      step: (runtime) => runtime.tick(update),
    });
    expect(identical.deterministic).toBe(true);
    expect(identical.ticksExecuted).toBe(40);
    expect(identical.divergedAtTick).toBeNull();
    expect(identical.checksumA).toBe(identical.checksumB);

    // Divergent seeds fail at tick 0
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
