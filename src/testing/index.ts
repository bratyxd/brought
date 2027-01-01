/**
 * `brought/testing` — Headless deterministic simulation test helpers,
 * `@typeonce/ritmo-devtools` re-exports, rollback & save-migration assertions,
 * and Vitest + Playwright WebGPU/WebGL browser test configuration helpers.
 */
import type * as Debug from '@typeonce/ritmo/Debug';
import * as FixedLoop from '@typeonce/ritmo/FixedLoop';
import * as HostClock from '@typeonce/ritmo/HostClock';
import type * as Result from '@typeonce/ritmo/Result';
import type { ExecutableScheduleDefinition } from '@typeonce/ritmo/Schedule';
import * as Snapshot from '@typeonce/ritmo/Snapshot';
import * as Desync from '@typeonce/ritmo-devtools/Desync';
import * as Determinism from '@typeonce/ritmo-devtools/Determinism';
import * as Format from '@typeonce/ritmo-devtools/Format';
import * as Fuzz from '@typeonce/ritmo-devtools/Fuzz';
import * as Invariant from '@typeonce/ritmo-devtools/Invariant';
import * as Rendered from '@typeonce/ritmo-devtools/Rendered';
import * as Replay from '@typeonce/ritmo-devtools/Replay';
import * as Session from '@typeonce/ritmo-devtools/Session';
import * as Verify from '@typeonce/ritmo-devtools/Verify';
import * as Netcode from '@typeonce/ritmo-netcode/Netcode';

import type { BroughtRendererBackend } from '../shared/types';

// ── @typeonce/ritmo-devtools Re-exports ─────────────────────────────────

export {
  Desync,
  Determinism,
  Format,
  Fuzz,
  Invariant,
  Rendered,
  Replay,
  Session,
  Verify,
};

// ── Headless Spies & In-Memory Test Adapters ────────────────────────────

export {
  createNoopAudioService,
  createNoopProceduralSfx,
  createRecordingAudioService,
  type RecordedAudioCall,
  type RecordingAudioService,
} from '../core/runtime';

export { createMemorySaveStore } from '../core/persistence';

export { createNoopLogger } from '../logging/sim-bridge';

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
  /**
   * Pure, repeatable factory that builds a fresh, identically seeded Ritmo
   * runtime on every invocation. Must not depend on external mutable counters
   * or shared state because `verifyDeterminism` invokes it at least twice (and
   * may invoke it again for `Determinism.check` or culprit-system tracing on
   * divergence).
   */
  readonly createRuntime: () => R;
  /** Number of fixed ticks to execute on both runtimes. */
  readonly ticks: number;
  /**
   * Runs one fixed tick on the supplied runtime (e.g., to inject scripted
   * per-tick inputs or run multiple schedules).
   *
   * Supply either `step` or `schedule`. When `step` is provided,
   * `Determinism.check(schedule)` is intentionally skipped so `deepCheck` never
   * contradicts a custom scripted `step`; on divergence with debug runtimes,
   * culprit-system tracing replays `step` directly.
   */
  readonly step?: (runtime: R, tickIndex: number) => Result.Result<void, unknown> | void;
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
  /**
   * Enable deep `Desync.compare` + `Determinism.check` (when `step` is omitted)
   * and system-trace diagnostics on divergence. Defaults to `true`.
   */
  readonly deep?: boolean;
  /**
   * Optional single Ritmo schedule to tick (when `step` is omitted) and inspect
   * via `Determinism.check` on debug runtimes, pinpointing exact diverging
   * paths (including transient components) and culprit system names.
   *
   * Use `schedule` without `step` to enable `Determinism.check`; pair with
   * `step` only when custom per-tick scripting is needed (in which case
   * `Determinism.check` is skipped).
   */
  readonly schedule?: ExecutableScheduleDefinition<any, any, any, any, any>;
  /** Optional `HostClock` used when running `Determinism.check`. Defaults to `HostClock.test()`. */
  readonly hostClock?: HostClock.HostClock;
  /** Optional entity labels map forwarded to `Desync.compare` for readable diffs. */
  readonly labels?: Format.Labels;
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
  /** Field-level differences reported by `Desync.compare` when runs diverge. */
  readonly differences?: readonly Desync.Difference[];
  /** Human-readable diff text reported by `Desync.compare` when runs diverge. */
  readonly diffText?: string;
  /** Deep `Determinism.check` result when debug runtimes and `schedule` are inspected. */
  readonly deepCheck?: Determinism.CheckResult;
  /** First diverging world/snapshot path identified by `Determinism.check` or `Desync.compare`. */
  readonly divergingPath?: string;
  /** Name of the first system or schedule marker after which the two worlds diverged. */
  readonly divergingSystem?: string;
}

interface DebugCapableRuntime {
  readonly debug?: {
    readonly dump: () => unknown;
    readonly observe: (listener: (event: Debug.TraceEvent) => void) => () => void;
  };
  readonly tryTick?: (schedule: ExecutableScheduleDefinition<any, any, any, any, any>) => Result.Result<void, unknown>;
}

function hasDebugHandle(runtime: unknown): runtime is DebugCapableRuntime & {
  readonly debug: NonNullable<DebugCapableRuntime['debug']>;
} {
  if (typeof runtime !== 'object' || runtime === null) {
    return false;
  }
  const candidate = (runtime as DebugCapableRuntime).debug;
  return (
    typeof candidate === 'object' &&
    candidate !== null &&
    typeof candidate.dump === 'function' &&
    typeof candidate.observe === 'function'
  );
}

function stableSerialize(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function locateDivergingSystemWithStep<R extends Parameters<typeof Snapshot.save>[0]>(
  createRuntime: () => R,
  runStep: (runtime: R, tickIndex: number) => Result.Result<void, unknown> | void,
  divergedAtTick: number,
): string | undefined {
  const stops: Array<() => void> = [];
  try {
    const a = createRuntime();
    const b = createRuntime();
    if (!hasDebugHandle(a) || !hasDebugHandle(b) || a === b) {
      return undefined;
    }

    const traces: [
      Array<{ readonly after: string; readonly dump: string }>,
      Array<{ readonly after: string; readonly dump: string }>,
    ] = [[], []];

    for (let tick = 0; tick <= divergedAtTick; tick++) {
      if (tick === divergedAtTick) {
        for (const [idx, rt] of [a, b].entries()) {
          stops.push(
            rt.debug.observe((event: Debug.TraceEvent) => {
              const after =
                event.type === 'system'
                  ? event.system
                  : event.type === 'deferred'
                    ? 'applyDeferred()'
                    : event.type === 'transition'
                      ? 'applyStateTransitions()'
                      : undefined;
              if (after !== undefined) {
                traces[idx as 0 | 1].push({
                  after,
                  dump: stableSerialize(rt.debug.dump()),
                });
              }
            }),
          );
        }
      }

      const rA = runStep(a, tick);
      if (rA !== undefined && !rA.ok) {
        return undefined;
      }
      const rB = runStep(b, tick);
      if (rB !== undefined && !rB.ok) {
        return undefined;
      }
    }

    const maxLen = Math.max(traces[0].length, traces[1].length);
    for (let i = 0; i < maxLen; i++) {
      const left = traces[0][i];
      const right = traces[1][i];
      if (!left || !right || left.after !== right.after) {
        return left?.after ?? right?.after;
      }
      if (left.dump !== right.dump) {
        return left.after;
      }
    }
    return undefined;
  } catch {
    return undefined;
  } finally {
    for (const stop of stops) {
      stop();
    }
  }
}

/**
 * Runs two independently constructed Ritmo runtimes for `ticks` steps and
 * compares their canonical `Snapshot.checksum` values (and final snapshots).
 *
 * `options.createRuntime` must be pure and repeatable (invoked at least twice,
 * and re-invoked on divergence or when running `Determinism.check`).
 *
 * When `step` is omitted and `schedule` is supplied on debug runtimes, runs
 * `Determinism.check` to inspect transient components and culprit systems.
 * When a custom `step` is supplied, `Determinism.check(schedule)` is skipped so
 * `deepCheck` never contradicts scripted inputs; on divergence with debug
 * runtimes, `Desync.compare` + system-trace replay over `step` pinpoint the
 * exact diverging path and culprit system.
 */
export function verifyDeterminism<
  R extends Parameters<typeof Snapshot.save>[0],
>(options: VerifyDeterminismOptions<R>): DeterminismReport {
  assertValidTickCount(options.ticks);
  const hasCustomStep = options.step !== undefined;
  if (!hasCustomStep && options.schedule === undefined) {
    throw new Error('verifyDeterminism requires either `step` or `schedule`.');
  }
  const runStep: (
    runtime: R,
    tickIndex: number,
  ) => Result.Result<void, unknown> | void =
    options.step ??
    ((runtime: R) =>
      (runtime as unknown as TickableRuntime<unknown>).tick(options.schedule!));

  const checkEveryTick = options.checkEveryTick ?? true;
  const verifyRoundTrip = options.verifySnapshotRoundTrip ?? true;
  const deep = options.deep ?? true;

  const runtimeA = options.createRuntime();
  const runtimeB = options.createRuntime();

  let divergedAtTick: number | null = null;
  let firstDivergentSnapA: Snapshot.WorldSnapshot | null = null;
  let firstDivergentSnapB: Snapshot.WorldSnapshot | null = null;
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
    const resA = runStep(runtimeA, i);
    if (resA !== undefined && !resA.ok) {
      throw new Error(
        `Runtime A failed at tick ${i}: ${JSON.stringify(resA.error)}`,
      );
    }
    const resB = runStep(runtimeB, i);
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
        if (deep) {
          const sA = Snapshot.save(runtimeA);
          const sB = Snapshot.save(runtimeB);
          if (sA.ok && sB.ok) {
            firstDivergentSnapA = sA.value;
            firstDivergentSnapB = sB.value;
          }
        }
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

  let deterministic = divergedAtTick === null && checksumA === checksumB;
  let differences: readonly Desync.Difference[] | undefined;
  let diffText: string | undefined;
  let deepCheck: Determinism.CheckResult | undefined;
  let divergingPath: string | undefined;
  let divergingSystem: string | undefined;

  if (
    !hasCustomStep &&
    deep &&
    options.schedule !== undefined &&
    hasDebugHandle(runtimeA) &&
    typeof runtimeA.tryTick === 'function'
  ) {
    const schedule = options.schedule;
    const hostClock = options.hostClock ?? HostClock.test();
    deepCheck = Determinism.check(
      () => ({
        runtime: options.createRuntime() as unknown as Session.Target<any, any>,
        schedules: { step: schedule },
      }),
      {
        schedule: 'step',
        frames: options.ticks,
        hostClock,
      },
    );

    if (!deepCheck.ok && deepCheck.reason === 'difference') {
      deterministic = false;
      if (divergedAtTick === null) {
        divergedAtTick = Math.max(0, deepCheck.frame - 1);
      }
      divergingPath = deepCheck.difference;
      divergingSystem = deepCheck.after;
    }
  }

  if (!deterministic && deep) {
    const compareA = firstDivergentSnapA ?? snapA.value;
    const compareB = firstDivergentSnapB ?? snapB.value;
    const compared = Desync.compare(compareA, compareB, { labels: options.labels });
    if (compared.data.length > 0) {
      differences = compared.data;
      diffText = compared.text;
      if (divergingPath === undefined) {
        divergingPath = compared.data[0]?.path;
      }
    }

    if (divergingSystem === undefined && divergedAtTick !== null && hasDebugHandle(runtimeA)) {
      divergingSystem = locateDivergingSystemWithStep(
        options.createRuntime,
        runStep,
        divergedAtTick,
      );
    }
  }

  return {
    deterministic,
    ticksExecuted: options.ticks,
    divergedAtTick,
    checksumA,
    checksumB,
    snapshotA: snapA.value,
    snapshotB: snapB.value,
    ...(differences !== undefined ? { differences } : {}),
    ...(diffText !== undefined ? { diffText } : {}),
    ...(deepCheck !== undefined ? { deepCheck } : {}),
    ...(divergingPath !== undefined ? { divergingPath } : {}),
    ...(divergingSystem !== undefined ? { divergingSystem } : {}),
  };
}

/**
 * Convenience assertion wrapper around {@link verifyDeterminism} that throws
 * an informative error (including diverging path, culprit system, and `Desync.compare`
 * diff text when available) if the two runs diverge.
 */
export function assertDeterministicRun<
  R extends Parameters<typeof Snapshot.save>[0],
>(options: VerifyDeterminismOptions<R>): DeterminismReport {
  const report = verifyDeterminism(options);
  if (!report.deterministic) {
    const details: string[] = [
      `Simulation determinism violation at tick ${String(report.divergedAtTick)}: checksumA=${report.checksumA}, checksumB=${report.checksumB}`,
    ];
    if (report.divergingSystem !== undefined) {
      details.push(`culprit system: ${report.divergingSystem}`);
    }
    if (report.divergingPath !== undefined) {
      details.push(`first diverging path: ${report.divergingPath}`);
    }
    if (report.diffText !== undefined) {
      details.push(report.diffText);
    }
    throw new Error(details.join('\n'));
  }
  return report;
}

// ── Rollback Determinism Assertion (Netcode.syncTest) ───────────────────

/**
 * Options for {@link assertRollbackDeterminism}.
 */
export interface AssertRollbackDeterminismOptions<Input, R, Simulate, MakeError = never> {
  /** Factory building the runtime with the supplied rollback input source. */
  readonly makeRuntime: (source: Netcode.Source<Input>) => R | Result.Result<R, MakeError>;
  /** Seat configuration declared via `Netcode.seats(...)`. */
  readonly seats: Netcode.Seats<Input>;
  /** Rewindable simulation schedule ticked by every rollback peer. */
  readonly simulate: Simulate;
  /** Number of ticks each forced rollback rewinds (`>= 1`). */
  readonly rewind: number;
  /** Explicit per-tick local input sequence (alternative to `ticks` + `inputForTick`). */
  readonly inputs?: readonly Input[];
  /** Number of ticks to advance when using `inputForTick`. */
  readonly ticks?: number;
  /** Per-tick local input generator (`tickIndex` is 0-based). */
  readonly inputForTick?: (tickIndex: number) => Input;
  /** Optional input predictor for remote seats (defaults to repeating previous input). */
  readonly predict?: (previous: Input) => Input;
  /** Keep snapshots per tick so `RewindDiffers` emits exact `Desync.compare` diffs. Defaults to `true`. */
  readonly keepSnapshots?: boolean;
  /** Optional entity labels forwarded to `Desync.compare` on mismatch. */
  readonly labels?: Format.Labels;
}

/** Report returned by {@link assertRollbackDeterminism}. */
export interface RollbackDeterminismReport {
  readonly status: Netcode.SyncTestStatus;
  readonly ticksExecuted: number;
  readonly checksum: string;
  readonly snapshot: Snapshot.WorldSnapshot;
}

/**
 * Wraps `@typeonce/ritmo-netcode`'s `Netcode.syncTest` to force a rollback of
 * `rewind` ticks after every frame and verify that re-simulation reproduces
 * identical world checksums.
 *
 * On `RewindDiffers`, automatically runs `Desync.compare` on the expected vs.
 * actual snapshots and includes the exact field-level diff in the thrown error.
 */
export function assertRollbackDeterminism<
  Input,
  R extends Parameters<typeof Netcode.syncTest>[0] extends (source: any) => infer Ret
    ? Ret extends Result.Result<infer Inner, any>
      ? Inner
      : Ret
    : any,
  Simulate extends ExecutableScheduleDefinition<any, any, any, any, any>,
  MakeError = never,
>(
  options: AssertRollbackDeterminismOptions<Input, R, Simulate, MakeError>,
): RollbackDeterminismReport {
  const inputList: readonly Input[] =
    options.inputs !== undefined
      ? options.inputs
      : (() => {
          if (options.ticks === undefined || options.inputForTick === undefined) {
            throw new Error(
              'assertRollbackDeterminism requires either `inputs` or both `ticks` and `inputForTick`.',
            );
          }
          assertValidTickCount(options.ticks);
          const generated: Input[] = [];
          for (let i = 0; i < options.ticks; i++) {
            generated.push(options.inputForTick(i));
          }
          return generated;
        })();

  const created = Netcode.syncTest(options.makeRuntime as never, {
    seats: options.seats,
    rewind: options.rewind,
    predict: options.predict,
    keepSnapshots: options.keepSnapshots ?? true,
    simulate: options.simulate as never,
  });

  if (!created.ok) {
    throw new Error(
      `Netcode.syncTest setup failed: ${JSON.stringify(created.error)}`,
    );
  }

  const test = created.value;
  for (let i = 0; i < inputList.length; i++) {
    const advanced = test.advance(inputList[i]!);
    if (!advanced.ok) {
      const error = advanced.error;
      if (error._tag === 'RewindDiffers') {
        const lines = [
          `Rollback determinism violation at tick ${error.tick}: expected=${error.expected}, actual=${error.actual}`,
        ];
        if (error.snapshots !== undefined) {
          const diff = Desync.compare(error.snapshots.expected, error.snapshots.actual, {
            labels: options.labels,
          });
          lines.push(diff.text);
        }
        throw new Error(lines.join('\n'));
      }
      throw new Error(
        `Netcode.syncTest failed at tick ${i}: ${JSON.stringify(error)}`,
      );
    }
  }

  const checksum = test.checksum();
  if (!checksum.ok) {
    throw new Error(
      `Netcode.syncTest checksum failed: ${JSON.stringify(checksum.error)}`,
    );
  }
  const snapshot = test.snapshot();
  if (!snapshot.ok) {
    throw new Error(
      `Netcode.syncTest snapshot failed: ${JSON.stringify(snapshot.error)}`,
    );
  }

  return {
    status: test.status(),
    ticksExecuted: inputList.length,
    checksum: checksum.value,
    snapshot: snapshot.value,
  };
}

// ── Save-Schema Migration Assertion ─────────────────────────────────────

/** Single historical save fixture verified by {@link assertSaveMigrations}. */
export interface SaveMigrationFixture<
  R extends Parameters<typeof Snapshot.save>[0],
> {
  /** Human-readable fixture label (e.g. `'v0-initial-save'`, `'v1-pre-inventory'`). */
  readonly name: string;
  /** Raw JSON string or plain parsed save object to restore and migrate. */
  readonly json: unknown;
  /** Optional expected `gameVersion` on the re-saved snapshot after migration. */
  readonly expectGameVersion?: number;
  /** Number of ticks to execute after restore (defaults to top-level `ticksAfterRestore` or `10` when `step` is provided). */
  readonly ticksAfterRestore?: number;
  /** Optional per-fixture tick step override. */
  readonly step?: (runtime: R, tickIndex: number) => Result.Result<void, unknown> | void;
  /** Optional post-migration assertions against the live runtime and migrated snapshot. */
  readonly assert?: (runtime: R, migratedSnapshot: Snapshot.WorldSnapshot) => void;
}

/** Options for {@link assertSaveMigrations}. */
export interface AssertSaveMigrationsOptions<
  R extends Parameters<typeof Snapshot.save>[0],
> {
  /** Factory creating a fresh runtime configured with `saves: Snapshot.migrations(...)`. */
  readonly createRuntime: () => R;
  /** Historical save fixtures to restore, migrate, round-trip, and tick. */
  readonly fixtures: readonly SaveMigrationFixture<R>[];
  /** Default step callback run after restoring each fixture. */
  readonly step?: (runtime: R, tickIndex: number) => Result.Result<void, unknown> | void;
  /** Default number of ticks executed after restore when `step` is supplied. Defaults to `10`. */
  readonly ticksAfterRestore?: number;
}

/** Per-fixture result returned by {@link assertSaveMigrations}. */
export interface SaveMigrationFixtureResult {
  readonly name: string;
  readonly ticksExecuted: number;
  readonly checksumAfterRestore: string;
  readonly checksumAfterTicks: string;
  readonly snapshot: Snapshot.WorldSnapshot;
}

/** Aggregate report returned by {@link assertSaveMigrations}. */
export interface SaveMigrationReport {
  readonly results: readonly SaveMigrationFixtureResult[];
}

/**
 * Verifies that historical saved JSON fixtures cleanly migrate via `Snapshot.restore`,
 * round-trip through JSON with stable checksums, execute post-restore deterministic
 * ticks without error, and satisfy optional game-specific assertions.
 */
export function assertSaveMigrations<
  R extends Parameters<typeof Snapshot.save>[0],
>(options: AssertSaveMigrationsOptions<R>): SaveMigrationReport {
  if (options.fixtures.length === 0) {
    throw new Error('assertSaveMigrations requires at least one fixture.');
  }

  const results: SaveMigrationFixtureResult[] = [];

  for (const fixture of options.fixtures) {
    const runtime = options.createRuntime();
    let parsed: unknown;
    try {
      parsed =
        typeof fixture.json === 'string'
          ? JSON.parse(fixture.json)
          : JSON.parse(JSON.stringify(fixture.json));
    } catch (err) {
      throw new Error(
        `Save migration fixture "${fixture.name}" is not valid JSON: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    const restored = Snapshot.restore(runtime, parsed);
    if (!restored.ok) {
      throw new Error(
        `Save migration fixture "${fixture.name}" failed Snapshot.restore: ${JSON.stringify(restored.error)}`,
      );
    }

    const afterRestore = assertSnapshotRoundTrip(runtime);
    if (
      fixture.expectGameVersion !== undefined &&
      afterRestore.snapshot.gameVersion !== fixture.expectGameVersion
    ) {
      throw new Error(
        `Save migration fixture "${fixture.name}" expected gameVersion=${fixture.expectGameVersion}, received ${String(afterRestore.snapshot.gameVersion)}`,
      );
    }

    const stepFn = fixture.step ?? options.step;
    const ticks =
      fixture.ticksAfterRestore ??
      options.ticksAfterRestore ??
      (stepFn !== undefined ? 10 : 0);
    assertValidTickCount(ticks);

    let ticksExecuted = 0;
    let checksumAfterTicks = afterRestore.checksumAfter;
    let finalSnapshot = afterRestore.snapshot;

    if (ticks > 0) {
      if (stepFn === undefined) {
        throw new Error(
          `Save migration fixture "${fixture.name}" requested ${ticks} post-restore ticks but no \`step\` callback was provided.`,
        );
      }
      const stepped = runFixedTicks(ticks, (tickIndex) => stepFn(runtime, tickIndex));
      if (!stepped.ok) {
        throw new Error(
          `Save migration fixture "${fixture.name}" failed at post-restore tick ${stepped.failedAtTick}: ${JSON.stringify(stepped.error)}`,
        );
      }
      ticksExecuted = stepped.ticksExecuted;
      const afterTicks = assertSnapshotRoundTrip(runtime);
      checksumAfterTicks = afterTicks.checksumAfter;
      finalSnapshot = afterTicks.snapshot;
    }

    fixture.assert?.(runtime, finalSnapshot);

    results.push({
      name: fixture.name,
      ticksExecuted,
      checksumAfterRestore: afterRestore.checksumAfter,
      checksumAfterTicks,
      snapshot: finalSnapshot,
    });
  }

  return { results };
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
