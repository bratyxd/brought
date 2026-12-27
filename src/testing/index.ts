/**
 * `brought/testing` — Headless deterministic simulation test helpers and
 * Vitest + Playwright WebGPU/WebGL browser test configuration helpers.
 */
import * as FixedLoop from '@typeonce/ritmo/FixedLoop';
import type * as Result from '@typeonce/ritmo/Result';
import * as Snapshot from '@typeonce/ritmo/Snapshot';

import type { BroughtRendererBackend } from '../shared/types';

// ── Headless Deterministic Simulation Helpers ───────────────────────────

/** Minimal structural runtime contract accepted by {@link stepFixedTicks}. */
export interface TickableRuntime<Failure = unknown> {
  readonly tick: (...schedules: ReadonlyArray<any>) => Result.Result<void, Failure>;
}

/** Options controlling {@link stepFixedTicks} and {@link runFixedTicks}. */
export interface StepFixedTicksOptions<Failure = unknown> {
  /** Invoked after each successful fixed tick (`tickIndex` is 0-based). */
  readonly onTick?: (tickIndex: number) => void;
  /** Stop immediately on the first failed tick Result. Defaults to `true`. */
  readonly stopOnFailure?: boolean;
  /** Invoked when a tick returns a failed Result. */
  readonly onFailure?: (error: Failure, tickIndex: number) => void;
}

/** Outcome returned by {@link stepFixedTicks} and {@link runFixedTicks}. */
export type StepFixedTicksResult<Failure = unknown> =
  | {
      readonly ok: true;
      readonly ticksExecuted: number;
    }
  | {
      readonly ok: false;
      readonly ticksExecuted: number;
      readonly failedAtTick: number;
      readonly error: Failure;
    };

function assertValidTickCount(ticks: number): void {
  if (!Number.isSafeInteger(ticks) || ticks < 0) {
    throw new RangeError(
      `Expected a non-negative whole number of ticks, received ${String(ticks)}.`,
    );
  }
}

/**
 * Runs a custom step callback for `ticks` deterministic fixed iterations.
 *
 * If the callback returns a Ritmo `Result` and `result.ok === false`, execution
 * stops at that tick (unless `stopOnFailure: false`) and returns the failure.
 */
export function runFixedTicks<Failure = never>(
  ticks: number,
  step: (tickIndex: number) => Result.Result<void, Failure> | void,
  options: StepFixedTicksOptions<Failure> = {},
): StepFixedTicksResult<Failure> {
  assertValidTickCount(ticks);
  const stopOnFailure = options.stopOnFailure ?? true;

  let executed = 0;
  let firstFailure: { readonly tick: number; readonly error: Failure } | null =
    null;

  for (let i = 0; i < ticks; i++) {
    const outcome = step(i);
    if (outcome !== undefined && !outcome.ok) {
      options.onFailure?.(outcome.error, i);
      if (firstFailure === null) {
        firstFailure = { tick: i, error: outcome.error };
      }
      if (stopOnFailure) {
        return {
          ok: false,
          ticksExecuted: executed,
          failedAtTick: i,
          error: outcome.error,
        };
      }
      continue;
    }
    executed += 1;
    options.onTick?.(i);
  }

  if (firstFailure !== null) {
    return {
      ok: false,
      ticksExecuted: executed,
      failedAtTick: firstFailure.tick,
      error: firstFailure.error,
    };
  }

  return { ok: true, ticksExecuted: executed };
}

/**
 * Steps a Ritmo runtime for `ticks` fixed ticks using one schedule or an
 * ordered list of schedules, checking the returned `Result` on every tick.
 */
export function stepFixedTicks<
  Schedule,
  Failure = unknown,
>(
  runtime: TickableRuntime<Failure>,
  scheduleOrSchedules: Schedule | readonly Schedule[],
  ticks: number,
  options: StepFixedTicksOptions<Failure> = {},
): StepFixedTicksResult<Failure> {
  const schedules: readonly Schedule[] = Array.isArray(scheduleOrSchedules)
    ? scheduleOrSchedules
    : [scheduleOrSchedules as Schedule];

  return runFixedTicks<Failure>(
    ticks,
    () => runtime.tick(...schedules),
    options,
  );
}

/** Result returned by {@link assertSnapshotRoundTrip}. */
export interface SnapshotRoundTripReport {
  readonly checksumBefore: string;
  readonly checksumAfter: string;
  readonly json: string;
  readonly snapshot: Snapshot.WorldSnapshot;
}

/**
 * Verifies that a Ritmo runtime cleanly round-trips through
 * `Snapshot.save` -> `JSON.stringify` -> `JSON.parse` -> `Snapshot.restore`
 * and produces the exact same `Snapshot.checksum` before and after restore.
 */
export function assertSnapshotRoundTrip(
  runtime: Parameters<typeof Snapshot.save>[0],
): SnapshotRoundTripReport {
  const beforeChecksum = Snapshot.checksum(runtime);
  if (!beforeChecksum.ok) {
    throw new Error(
      `Snapshot.checksum failed before save: ${JSON.stringify(beforeChecksum.error)}`,
    );
  }

  const saved = Snapshot.save(runtime);
  if (!saved.ok) {
    throw new Error(
      `Snapshot.save failed: ${JSON.stringify(saved.error)}`,
    );
  }

  const json = JSON.stringify(saved.value);
  const parsed: unknown = JSON.parse(json);

  const restored = Snapshot.restore(runtime, parsed);
  if (!restored.ok) {
    throw new Error(
      `Snapshot.restore failed after JSON round-trip: ${JSON.stringify(restored.error)}`,
    );
  }

  const afterChecksum = Snapshot.checksum(runtime);
  if (!afterChecksum.ok) {
    throw new Error(
      `Snapshot.checksum failed after restore: ${JSON.stringify(afterChecksum.error)}`,
    );
  }

  if (beforeChecksum.value !== afterChecksum.value) {
    throw new Error(
      `Snapshot round-trip checksum mismatch: before=${beforeChecksum.value}, after=${afterChecksum.value}`,
    );
  }

  return {
    checksumBefore: beforeChecksum.value,
    checksumAfter: afterChecksum.value,
    json,
    snapshot: saved.value,
  };
}

/** Options for {@link verifyDeterminism} and {@link assertDeterministicRun}. */
export interface VerifyDeterminismOptions<
  R extends Parameters<typeof Snapshot.save>[0],
> {
  /** Factory that builds a fresh, identically seeded Ritmo runtime. */
  readonly createRuntime: () => R;
  /** Number of fixed ticks to execute on both runtimes. */
  readonly ticks: number;
  /** Runs one fixed tick on the supplied runtime. */
  readonly step: (runtime: R, tickIndex: number) => Result.Result<void, unknown> | void;
  /**
   * When `true` (default), compares `Snapshot.checksum` after every single tick
   * to pinpoint the exact first tick of divergence. Set `false` to compare only
   * at the final tick.
   */
  readonly checkEveryTick?: boolean;
  /**
   * When `true` (default), also verifies a `JSON.stringify`/`JSON.parse`
   * snapshot round-trip on runtime A at the end of the run.
   */
  readonly verifySnapshotRoundTrip?: boolean;
}

/** Report returned by {@link verifyDeterminism}. */
export interface DeterminismReport {
  readonly deterministic: boolean;
  readonly ticksExecuted: number;
  readonly divergedAtTick: number | null;
  readonly checksumA: string;
  readonly checksumB: string;
  readonly snapshotA: Snapshot.WorldSnapshot;
  readonly snapshotB: Snapshot.WorldSnapshot;
}

/**
 * Runs two independently constructed Ritmo runtimes for `ticks` steps and
 * compares their canonical `Snapshot.checksum` values (and final snapshots).
 */
export function verifyDeterminism<
  R extends Parameters<typeof Snapshot.save>[0],
>(options: VerifyDeterminismOptions<R>): DeterminismReport {
  assertValidTickCount(options.ticks);
  const checkEveryTick = options.checkEveryTick ?? true;
  const verifyRoundTrip = options.verifySnapshotRoundTrip ?? true;

  const runtimeA = options.createRuntime();
  const runtimeB = options.createRuntime();

  let divergedAtTick: number | null = null;
  let lastChecksumA = '';
  let lastChecksumB = '';

  const readChecksum = (runtime: R, label: string): string => {
    const res = Snapshot.checksum(runtime);
    if (!res.ok) {
      throw new Error(
        `Snapshot.checksum failed on runtime ${label}: ${JSON.stringify(res.error)}`,
      );
    }
    return res.value;
  };

  for (let i = 0; i < options.ticks; i++) {
    const resA = options.step(runtimeA, i);
    if (resA !== undefined && !resA.ok) {
      throw new Error(
        `Runtime A failed at tick ${i}: ${JSON.stringify(resA.error)}`,
      );
    }
    const resB = options.step(runtimeB, i);
    if (resB !== undefined && !resB.ok) {
      throw new Error(
        `Runtime B failed at tick ${i}: ${JSON.stringify(resB.error)}`,
      );
    }

    if (checkEveryTick && divergedAtTick === null) {
      lastChecksumA = readChecksum(runtimeA, 'A');
      lastChecksumB = readChecksum(runtimeB, 'B');
      if (lastChecksumA !== lastChecksumB) {
        divergedAtTick = i;
      }
    }
  }

  const checksumA = readChecksum(runtimeA, 'A');
  const checksumB = readChecksum(runtimeB, 'B');
  if (divergedAtTick === null && checksumA !== checksumB) {
    divergedAtTick = Math.max(0, options.ticks - 1);
  }

  const snapA = Snapshot.save(runtimeA);
  if (!snapA.ok) {
    throw new Error(
      `Snapshot.save failed on runtime A: ${JSON.stringify(snapA.error)}`,
    );
  }
  const snapB = Snapshot.save(runtimeB);
  if (!snapB.ok) {
    throw new Error(
      `Snapshot.save failed on runtime B: ${JSON.stringify(snapB.error)}`,
    );
  }

  if (verifyRoundTrip) {
    assertSnapshotRoundTrip(runtimeA);
  }

  return {
    deterministic: divergedAtTick === null && checksumA === checksumB,
    ticksExecuted: options.ticks,
    divergedAtTick,
    checksumA,
    checksumB,
    snapshotA: snapA.value,
    snapshotB: snapB.value,
  };
}

/**
 * Convenience assertion wrapper around {@link verifyDeterminism} that throws
 * an informative error if the two runs diverge.
 */
export function assertDeterministicRun<
  R extends Parameters<typeof Snapshot.save>[0],
>(options: VerifyDeterminismOptions<R>): DeterminismReport {
  const report = verifyDeterminism(options);
  if (!report.deterministic) {
    throw new Error(
      `Simulation determinism violation at tick ${String(report.divergedAtTick)}: checksumA=${report.checksumA}, checksumB=${report.checksumB}`,
    );
  }
  return report;
}

/** Headless manual tick-source controller for deterministic `FixedLoop.start` tests. */
export interface DeterministicTickSource {
  readonly source: FixedLoop.TickSource;
  /** Emits a single host frame delta (defaults to the configured `defaultDeltaMS`). */
  readonly emit: (deltaMS?: number) => void;
  /** Emits `frames` consecutive host ticks with `deltaMS`. */
  readonly advanceFrames: (frames: number, deltaMS?: number) => void;
}

/**
 * Creates a deterministic, timer-free `FixedLoop.TickSource` for headless tests.
 */
export function createDeterministicTickSource(
  defaultDeltaMS: number = 1000 / 60,
): DeterministicTickSource {
  const listeners = new Set<(tick: FixedLoop.Tick) => void>();

  const source = FixedLoop.source((onTick) => {
    listeners.add(onTick);
    return {
      stop() {
        listeners.delete(onTick);
      },
    };
  });

  const emit = (deltaMS: number = defaultDeltaMS): void => {
    for (const listener of Array.from(listeners)) {
      listener({ deltaMS });
    }
  };

  const advanceFrames = (
    frames: number,
    deltaMS: number = defaultDeltaMS,
  ): void => {
    assertValidTickCount(frames);
    for (let i = 0; i < frames; i++) {
      emit(deltaMS);
    }
  };

  return { source, emit, advanceFrames };
}

// ── Vitest + Playwright Browser / WebGPU Config Helpers ─────────────────

/**
 * Canonical Chromium arguments enabling hardware WebGPU in Playwright/Vitest
 * browser tests.
 */
export const BROUGHT_WEBGPU_CHROMIUM_ARGS = [
  '--enable-gpu',
  '--enable-unsafe-webgpu',
] as const;

/**
 * Additional Chromium arguments for GPU-less CI runners using headless
 * SwiftShader software WebGPU/WebGL fallback.
 */
export const BROUGHT_CI_SWIFTSHADER_ARGS = [
  '--headless=new',
  '--enable-unsafe-swiftshader',
] as const;

/**
 * Additional Chromium arguments recommended on Linux hardware GPUs for Vulkan
 * WebGPU support.
 */
export const BROUGHT_LINUX_VULKAN_ARGS = [
  '--use-angle=vulkan',
  '--ignore-gpu-blocklist',
] as const;

/**
 * Default pinned browser test viewport (`800×600`, height <= 720 prevents
 * Vitest browser iframe CSS scaling from introducing 1px screenshot drift).
 */
export const DEFAULT_BROUGHT_BROWSER_VIEWPORT = Object.freeze({
  width: 800,
  height: 600,
});

/** Options for {@link getBroughtChromiumArgs}. */
export interface BroughtChromiumArgsOptions {
  /** Append CI SwiftShader flags (`--headless=new`, `--enable-unsafe-swiftshader`). Defaults to `false`. */
  readonly ci?: boolean;
  /** Append Linux Vulkan GPU flags (`--use-angle=vulkan`, `--ignore-gpu-blocklist`). Defaults to `false`. */
  readonly linuxVulkan?: boolean;
  /** Additional Chromium CLI flags appended in order (deduplicated). */
  readonly extraArgs?: readonly string[];
}

/**
 * Builds the deduplicated Chromium launch argument list for Playwright/Vitest
 * WebGPU + WebGL2 visual regression tests.
 */
export function getBroughtChromiumArgs(
  options: BroughtChromiumArgsOptions = {},
): string[] {
  const args: string[] = [...BROUGHT_WEBGPU_CHROMIUM_ARGS];

  if (options.ci) {
    args.push(...BROUGHT_CI_SWIFTSHADER_ARGS);
  }
  if (options.linuxVulkan) {
    args.push(...BROUGHT_LINUX_VULKAN_ARGS);
  }
  if (options.extraArgs) {
    args.push(...options.extraArgs);
  }

  return [...new Set(args)];
}

/** Input options for {@link createBroughtBrowserTestOptions}. */
export interface BroughtBrowserTestOptionsInput<Provider = unknown>
  extends BroughtChromiumArgsOptions {
  /** Run Chromium headlessly. Defaults to `true`. */
  readonly headless?: boolean;
  /** Pinned viewport size. Defaults to `{ width: 800, height: 600 }`. */
  readonly viewport?: { readonly width: number; readonly height: number };
  /**
   * Vitest test file isolation flag. Defaults to `false` to prevent Chromium
   * GPU process crashes across WebGPU browser test suites.
   */
  readonly isolate?: boolean;
  /**
   * Ordered render backends to exercise in visual tests. Defaults to
   * `['webgpu', 'webgl']` so both WebGPU and WebGL2 fallback are verified.
   */
  readonly backends?: readonly BroughtRendererBackend[];
  /**
   * Optional `@vitest/browser-playwright` `playwright` provider factory.
   * When supplied, `browser.provider` is configured with `launchOptions.args`.
   */
  readonly providerFactory?: (options: {
    readonly launchOptions: { readonly args: string[] };
  }) => Provider;
}

/**
 * Vitest 5 + Playwright browser test configuration slice produced by
 * {@link createBroughtBrowserTestOptions}.
 */
export interface BroughtBrowserTestOptions<Provider = unknown> {
  readonly isolate: boolean;
  readonly browser: {
    readonly enabled: true;
    readonly headless: boolean;
    readonly viewport: { readonly width: number; readonly height: number };
    readonly instances: readonly [{ readonly browser: 'chromium' }];
    readonly provider?: Provider;
  };
  readonly playwrightLaunchOptions: {
    readonly args: string[];
  };
  readonly chromiumArgs: readonly string[];
  readonly backends: readonly BroughtRendererBackend[];
}

/**
 * Builds Brought's recommended Vitest 5 + Playwright Chromium browser test
 * configuration for WebGPU & WebGL2 GPU tests:
 * - Always passes `--enable-gpu` and `--enable-unsafe-webgpu`
 * - Appends `--headless=new` and `--enable-unsafe-swiftshader` when `ci: true`
 * - Pins `viewport: { width: 800, height: 600 }` (prevents iframe CSS scaling drift)
 * - Sets `isolate: false` (prevents Chromium GPU process crashes)
 */
export function createBroughtBrowserTestOptions<Provider = unknown>(
  options: BroughtBrowserTestOptionsInput<Provider> = {},
): BroughtBrowserTestOptions<Provider> {
  const args = getBroughtChromiumArgs(options);
  const viewport = options.viewport ?? { ...DEFAULT_BROUGHT_BROWSER_VIEWPORT };
  const headless = options.headless ?? true;
  const isolate = options.isolate ?? false;
  const backends: readonly BroughtRendererBackend[] = options.backends
    ? [...options.backends]
    : ['webgpu', 'webgl'];

  const provider =
    options.providerFactory !== undefined
      ? options.providerFactory({
          launchOptions: { args: [...args] },
        })
      : undefined;

  return {
    isolate,
    browser: {
      enabled: true,
      headless,
      viewport: { width: viewport.width, height: viewport.height },
      instances: [{ browser: 'chromium' }],
      ...(provider !== undefined ? { provider } : {}),
    },
    playwrightLaunchOptions: {
      args: [...args],
    },
    chromiumArgs: [...args],
    backends,
  };
}
