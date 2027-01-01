/**
 * Strict Zone-2 <-> Zone-1 Simulation Bridge (`LiveOpsSimBridge`) connecting
 * traditional OOP LiveOps services to deterministic Ritmo ECS simulations.
 *
 * - `prepareRun()` snapshots profile, loadout, active events, modifiers,
 *   flags, and config into a deeply frozen, Zod-validated plain JSON
 *   `RunLaunchContext` (ZERO clocks, services, or closures) so Ritmo replays
 *   stay bit-identical forever even after live events expire.
 * - `commitRunOutcome()` accepts a pure plain `RunOutcome` extracted via a
 *   Ritmo `Game.Inspector`, enforces `runId` idempotency, applies currencies,
 *   items, XP, unlocks, stats, quests, and event progress atomically, logs an
 *   audit summary, persists via `save()`, and returns a `RunCommitReceipt`.
 */

import type { z } from 'zod';
import { SystemLiveOpsClock, type LiveOpsClock } from './clock';
import type { EconomyService } from './economy';
import type { EventScheduleService } from './events';
import type { InventoryService } from './inventory';
import type { ProfileService } from './profile';
import type { ProgressionService } from './progression';
import type { RemoteConfigService } from './remote-config';
import {
  runCommitReceiptSchema,
  runLaunchBaseSchema,
  runOutcomeBaseSchema,
  simJsonValueSchema,
  type ItemGrantSpec,
  type JsonValue,
  type RunCommitReceipt,
  type RunLaunchBase,
  type RunOutcomeBase,
  type SimJsonValue,
} from './schemas';
import {
  childLiveOpsLogger,
  type LiveOpsLoggerLike,
} from './types';
import {
  assertNonEmptyId,
  assertSafePositiveInt,
  clonePlainJson,
  deepFreeze,
  type DeepReadonly,
} from './utils';

export type RunLaunchContext<
  TExtra extends Record<string, SimJsonValue> = Record<string, SimJsonValue>,
> = DeepReadonly<
  Omit<RunLaunchBase, 'extra'> & {
    readonly extra?: TExtra;
  }
>;

export interface PrepareRunOptions<
  TExtra extends Record<string, SimJsonValue> = Record<string, SimJsonValue>,
> {
  /** Optional explicit run ID; auto-generated if omitted. */
  readonly runId?: string;
  /** Deterministic uint32 simulation RNG seed (`0 .. 0xffffffff`). */
  readonly seed: number;
  /** Optional game mode identifier (e.g. `'campaign'`, `'daily-challenge'`). */
  readonly mode?: string;
  /** Optional player ID override (defaults to `ProfileService.getPlayerId()`). */
  readonly playerId?: string;
  /** Optional allowlist of remote config keys to embed (defaults to all keys). */
  readonly configKeys?: readonly string[];
  /** Optional allowlist of feature flag keys to embed (defaults to all flags). */
  readonly flagKeys?: readonly string[];
  /** Optional plain JSON game-specific launch data. Must contain zero closures/classes. */
  readonly extra?: TExtra;
  /** Optional Zod 4 schema to validate `extra`. */
  readonly extraSchema?: z.ZodType<TExtra>;
}

export interface CommitRunOutcomeOptions {
  /** Override whether committing automatically triggers persistence save. */
  readonly autoSave?: boolean;
}

export interface LiveOpsSimBridgeOptions<
  TConfig extends Record<string, JsonValue> = Record<string, JsonValue>,
> {
  readonly clock?: LiveOpsClock;
  readonly profile: ProfileService;
  readonly inventory: InventoryService;
  readonly economy: EconomyService;
  readonly events: EventScheduleService;
  readonly progression: ProgressionService;
  readonly remoteConfig: RemoteConfigService<TConfig>;
  readonly logger?: LiveOpsLoggerLike;
  /** Optional hook synchronizing active event overrides into RemoteConfig before `prepareRun`. */
  readonly syncEventOverrides?: () => void;
  /** Optional persistence save callback invoked after committing a run outcome. */
  readonly save?: () => Promise<unknown>;
  /** Automatically call `save()` after `commitRunOutcome()`. Defaults to `true` when `save` is provided. */
  readonly autoSave?: boolean;
  /** Maximum retained committed run receipts for idempotency (FIFO eviction). Defaults to `500`. */
  readonly maxCommittedRuns?: number;
}

export class LiveOpsSimBridge<
  TConfig extends Record<string, JsonValue> = Record<string, JsonValue>,
> {
  private readonly clock: LiveOpsClock;
  private readonly profile: ProfileService;
  private readonly inventory: InventoryService;
  private readonly economy: EconomyService;
  private readonly events: EventScheduleService;
  private readonly progression: ProgressionService;
  private readonly remoteConfig: RemoteConfigService<TConfig>;
  private readonly logger: LiveOpsLoggerLike;
  private readonly syncEventOverrides: (() => void) | undefined;
  private readonly saveFn: (() => Promise<unknown>) | undefined;
  private readonly autoSave: boolean;
  private readonly maxCommittedRuns: number;

  private committedRunsOrder: string[] = [];
  private committedRunsMap = new Map<string, RunCommitReceipt>();
  private runAutoSeq = 1;
  private dirty = false;

  constructor(options: LiveOpsSimBridgeOptions<TConfig>) {
    this.clock = options.clock ?? new SystemLiveOpsClock();
    this.profile = options.profile;
    this.inventory = options.inventory;
    this.economy = options.economy;
    this.events = options.events;
    this.progression = options.progression;
    this.remoteConfig = options.remoteConfig;
    this.logger = childLiveOpsLogger(options.logger, 'liveops.simBridge');
    this.syncEventOverrides = options.syncEventOverrides;
    this.saveFn = options.save;
    this.autoSave = options.autoSave ?? options.save !== undefined;
    this.maxCommittedRuns = assertSafePositiveInt(
      options.maxCommittedRuns ?? 500,
      'maxCommittedRuns',
    );
  }

  /**
   * Produces a deeply frozen, Zod-validated plain JSON-serializable
   * {@link RunLaunchContext} capturing the player's current loadout, unlocks,
   * active live-event modifiers, feature flags, and config values.
   *
   * Contains ZERO clocks, services, or closures so Ritmo `Game.Runtime.make`
   * runs and saved replays remain bit-identical forever even after events expire.
   */
  prepareRun<
    TExtra extends Record<string, SimJsonValue> = Record<string, SimJsonValue>,
  >(options: PrepareRunOptions<TExtra>): RunLaunchContext<TExtra> {
    this.syncEventOverrides?.();

    const now = this.clock.nowMs();
    const runId =
      options.runId !== undefined
        ? assertNonEmptyId(options.runId, 'runId')
        : this.generateRunId(now);
    const playerId =
      options.playerId !== undefined
        ? assertNonEmptyId(options.playerId, 'playerId')
        : this.profile.getPlayerId();

    const activeEvents = this.events.getActiveEvents();
    const activeEventIds = activeEvents.map((e) => e.eventId);
    const eventModifiers = { ...this.events.getActiveModifiers() };

    const allFlags = this.remoteConfig.getAllFlags(playerId);
    const enabledFlags: Record<string, boolean> = {};
    if (options.flagKeys !== undefined) {
      for (const key of [...options.flagKeys].sort()) {
        enabledFlags[key] = this.remoteConfig.getFlag(key, playerId);
      }
    } else {
      for (const key of Object.keys(allFlags).sort()) {
        enabledFlags[key] = allFlags[key]!;
      }
    }

    const fullConfig = this.remoteConfig.getConfig();
    const configValues: Record<string, SimJsonValue> = {};
    const selectedConfigKeys =
      options.configKeys !== undefined
        ? [...options.configKeys].sort()
        : Object.keys(fullConfig).sort();
    for (const key of selectedConfigKeys) {
      if (key in fullConfig) {
        const cloned = clonePlainJson(fullConfig[key]!, `configValues.${key}`);
        configValues[key] = simJsonValueSchema.parse(cloned);
      }
    }

    let validatedExtra: TExtra | undefined;
    if (options.extra !== undefined) {
      const clonedExtra = clonePlainJson(options.extra, 'runLaunch.extra');
      validatedExtra =
        options.extraSchema !== undefined
          ? clonePlainJson(
              options.extraSchema.parse(clonedExtra),
              'runLaunch.extra',
            )
          : clonedExtra;
    }

    const candidate: RunLaunchBase = {
      runId,
      seed: options.seed,
      preparedAtMs: now,
      playerId,
      playerLevel: this.profile.getLevel(),
      loadout: { ...this.inventory.getLoadout() },
      unlockedIds: [...this.profile.getUnlocks()],
      entitlements: [...this.profile.getEntitlements()],
      activeEventIds,
      eventModifiers,
      enabledFlags,
      configValues,
      configVersion: this.remoteConfig.getVersion(),
      ...(options.mode !== undefined ? { mode: options.mode } : {}),
      ...(validatedExtra !== undefined ? { extra: validatedExtra } : {}),
    };

    const parsed = runLaunchBaseSchema.parse(candidate);
    const plainClone = clonePlainJson(parsed, 'runLaunchContext');

    this.logger.info('Prepared frozen simulation run launch context', {
      runId: plainClone.runId,
      seed: plainClone.seed,
      activeEvents: plainClone.activeEventIds.length,
      configVersion: plainClone.configVersion,
    });

    return deepFreeze(plainClone) as RunLaunchContext<TExtra>;
  }

  /**
   * Commits a pure plain {@link RunOutcomeBase} (typically extracted via a
   * Ritmo `Game.Inspector`) idempotently by `runId`.
   *
   * - Re-committing an already committed `runId` returns the cached receipt
   *   with `alreadyCommitted: true` and performs zero duplicate mutations.
   * - Any validation, currency, or inventory failure rolls back every service
   *   to its exact pre-commit snapshot before throwing.
   */
  async commitRunOutcome(
    rawOutcome: RunOutcomeBase,
    options: CommitRunOutcomeOptions = {},
  ): Promise<RunCommitReceipt> {
    const plainOutcome = clonePlainJson(rawOutcome, 'runOutcome');
    const outcome = runOutcomeBaseSchema.parse(plainOutcome);

    const existing = this.committedRunsMap.get(outcome.runId);
    if (existing !== undefined) {
      return clonePlainJson(
        {
          ...existing,
          alreadyCommitted: true,
        },
        'runCommitReceipt',
      );
    }

    // Snapshot all services for guaranteed atomic rollback on failure.
    const profileSnap = this.profile.snapshot();
    const profileDirtyBefore = this.profile.isDirty();
    const inventorySnap = this.inventory.snapshot();
    const inventoryDirtyBefore = this.inventory.isDirty();
    const economySnap = this.economy.snapshot();
    const economyDirtyBefore = this.economy.isDirty();
    const eventsSnap = this.events.snapshot();
    const eventsDirtyBefore = this.events.isDirty();
    const progressionSnap = this.progression.snapshot();
    const progressionDirtyBefore = this.progression.isDirty();

    const rollback = (): void => {
      this.profile.restore(profileSnap, { preserveDirty: true, silent: true });
      if (!profileDirtyBefore) this.profile.markClean();

      this.inventory.restore(inventorySnap, {
        preserveDirty: true,
        silent: true,
      });
      if (!inventoryDirtyBefore) this.inventory.markClean();

      this.economy.restore(economySnap, { preserveDirty: true, silent: true });
      if (!economyDirtyBefore) this.economy.markClean();

      this.events.restore(eventsSnap, { preserveDirty: true });
      if (!eventsDirtyBefore) this.events.markClean();

      this.progression.restore(progressionSnap, {
        preserveDirty: true,
        silent: true,
      });
      if (!progressionDirtyBefore) this.progression.markClean();
    };

    const now = this.clock.nowMs();
    const levelBefore = this.profile.getLevel();
    const currenciesCredited: Record<string, number> = {};
    const itemsConsumed: ItemGrantSpec[] = [];
    const itemsGranted: ItemGrantSpec[] = [];
    let xpAdded = 0;
    const unlocksGranted: string[] = [];
    const questsUpdatedSet = new Set<string>();
    const achievementsUnlockedSet = new Set<string>();
    const eventsUpdated: string[] = [];

    try {
      // 1. Credit earned currencies.
      for (const currencyId of Object.keys(outcome.currencyDeltas ?? {}).sort()) {
        const amount = outcome.currencyDeltas![currencyId]!;
        const res = this.economy.credit(currencyId, amount, {
          txId: `run:${outcome.runId}:currency:${currencyId}`,
          reason: 'run_outcome',
          metadata: { runId: outcome.runId },
        });
        if (!res.ok) {
          throw new Error(
            `Run "${outcome.runId}" currency credit failed (${res.code}): ${res.message}`,
          );
        }
        currenciesCredited[currencyId] = amount;
      }

      // 2. Consume used consumables / items.
      const consumptions = outcome.itemConsumptions ?? [];
      for (let i = 0; i < consumptions.length; i++) {
        const spec = consumptions[i]!;
        const res = this.inventory.consume(spec.itemId, spec.quantity, {
          txId: `run:${outcome.runId}:consume:${String(i)}:${spec.itemId}`,
          reason: 'run_outcome',
        });
        if (!res.ok) {
          throw new Error(
            `Run "${outcome.runId}" item consumption failed (${res.code}): ${res.message}`,
          );
        }
        itemsConsumed.push({ itemId: spec.itemId, quantity: spec.quantity });
      }

      // 3. Grant looted / rewarded items.
      const grants = outcome.itemGrants ?? [];
      for (let i = 0; i < grants.length; i++) {
        const spec = grants[i]!;
        const res = this.inventory.grant(spec.itemId, spec.quantity, {
          txId: `run:${outcome.runId}:grant:${String(i)}:${spec.itemId}`,
          reason: 'run_outcome',
        });
        if (!res.ok) {
          throw new Error(
            `Run "${outcome.runId}" item grant failed (${res.code}): ${res.message}`,
          );
        }
        itemsGranted.push({ itemId: spec.itemId, quantity: spec.quantity });
      }

      // 4. Profile XP, unlocks, stats, last-seen.
      if (outcome.xpEarned !== undefined && outcome.xpEarned > 0) {
        xpAdded = this.profile.addXp(outcome.xpEarned).xpAdded;
      }
      for (const unlockId of outcome.unlocksEarned ?? []) {
        if (this.profile.grantUnlock(unlockId)) {
          unlocksGranted.push(unlockId);
        }
      }
      for (const statKey of Object.keys(outcome.statIncrements ?? {}).sort()) {
        this.profile.incrementStat(statKey, outcome.statIncrements![statKey]!);
      }
      this.profile.touchLastSeen();

      // 5. Progression quests / achievements / tracks.
      for (const metric of Object.keys(outcome.questMetrics ?? {}).sort()) {
        const delta = outcome.questMetrics![metric]!;
        const progRes = this.progression.recordProgress(metric, delta);
        for (const qId of progRes.updatedQuestIds) {
          questsUpdatedSet.add(qId);
        }
        for (const aId of progRes.newlyUnlockedAchievementIds) {
          achievementsUnlockedSet.add(aId);
        }
      }

      // 6. Live event progress (gracefully skips events that ended mid-run).
      for (const eventId of Object.keys(outcome.eventProgress ?? {}).sort()) {
        const delta = outcome.eventProgress![eventId]!;
        const evRes = this.events.recordEventProgress(eventId, delta);
        if (evRes.ok) {
          eventsUpdated.push(eventId);
        }
      }
    } catch (error) {
      rollback();
      throw error;
    }

    const levelAfter = this.profile.getLevel();
    const baseReceipt: RunCommitReceipt = {
      runId: outcome.runId,
      alreadyCommitted: false,
      committedAtMs: now,
      currenciesCredited,
      itemsGranted,
      itemsConsumed,
      xpAdded,
      levelBefore,
      levelAfter,
      unlocksGranted,
      questsUpdated: [...questsUpdatedSet].sort(),
      achievementsUnlocked: [...achievementsUnlockedSet].sort(),
      eventsUpdated,
      persisted: false,
    };

    this.recordCommittedReceipt(baseReceipt);
    this.dirty = true;

    let persisted = false;
    let saveError: string | undefined;
    const shouldSave =
      this.saveFn !== undefined && (options.autoSave ?? this.autoSave);

    if (shouldSave) {
      try {
        await this.saveFn!();
        persisted = true;
      } catch (error) {
        persisted = false;
        saveError =
          error instanceof Error
            ? error.message
            : 'Failed to persist LiveOps state after run commit.';
        this.logger.error('Failed to persist LiveOps state after run commit', {
          runId: outcome.runId,
          error: saveError,
        });
      }
    }

    const finalReceipt: RunCommitReceipt = {
      ...baseReceipt,
      persisted,
      ...(saveError !== undefined ? { saveError } : {}),
    };
    this.committedRunsMap.set(outcome.runId, finalReceipt);

    this.logger.info('Committed simulation run outcome', {
      runId: outcome.runId,
      completed: outcome.completed,
      durationTicks: outcome.durationTicks,
      xpAdded,
      currenciesCredited,
      itemsGranted: itemsGranted.length,
      persisted,
      ...(outcome.worldChecksum !== undefined
        ? { worldChecksum: outcome.worldChecksum }
        : {}),
    });

    return clonePlainJson(finalReceipt, 'runCommitReceipt');
  }

  hasCommittedRun(runId: string): boolean {
    return this.committedRunsMap.has(runId);
  }

  getCommittedRunReceipt(runId: string): RunCommitReceipt | undefined {
    const found = this.committedRunsMap.get(runId);
    return found !== undefined
      ? clonePlainJson(found, 'runCommitReceipt')
      : undefined;
  }

  getCommittedRunCount(): number {
    return this.committedRunsMap.size;
  }

  isDirty(): boolean {
    return this.dirty;
  }

  markClean(): void {
    this.dirty = false;
  }

  snapshotCommittedRuns(): readonly RunCommitReceipt[] {
    return this.committedRunsOrder
      .map((id) => this.committedRunsMap.get(id))
      .filter((r): r is RunCommitReceipt => r !== undefined)
      .map((r) => clonePlainJson(r, 'runCommitReceipt'));
  }

  restoreCommittedRuns(
    rawReceipts: readonly RunCommitReceipt[],
    options: { readonly preserveDirty?: boolean } = {},
  ): void {
    this.committedRunsOrder = [];
    this.committedRunsMap.clear();
    const bounded = rawReceipts.slice(-this.maxCommittedRuns);
    for (const raw of bounded) {
      const parsed = runCommitReceiptSchema.parse(raw);
      this.recordCommittedReceipt(clonePlainJson(parsed, 'runCommitReceipt'));
    }
    if (!options.preserveDirty) {
      this.dirty = false;
    }
  }

  private generateRunId(nowMs: number): string {
    const id = `run-${String(nowMs)}-${String(this.runAutoSeq)}`;
    this.runAutoSeq += 1;
    return id;
  }

  private recordCommittedReceipt(receipt: RunCommitReceipt): void {
    if (!this.committedRunsMap.has(receipt.runId)) {
      this.committedRunsOrder.push(receipt.runId);
    }
    this.committedRunsMap.set(receipt.runId, receipt);
    while (this.committedRunsOrder.length > this.maxCommittedRuns) {
      const evicted = this.committedRunsOrder.shift();
      if (evicted !== undefined) {
        this.committedRunsMap.delete(evicted);
      }
    }
  }
}
