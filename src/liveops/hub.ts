/**
 * Unified `LiveOpsHub` facade wiring together Profile, Inventory, Economy,
 * Live Events, Progression, Remote Config, and the Ritmo ECS `LiveOpsSimBridge`
 * with unified persistence, schema migrations, and privacy-redacted diagnostics.
 */

import { z } from 'zod';
import { SystemLiveOpsClock, type LiveOpsClock } from './clock';
import { EconomyService, type EconomyServiceOptions } from './economy';
import {
  EventScheduleService,
  type EventScheduleServiceOptions,
  type LiveEventTransition,
} from './events';
import { InventoryService, type InventoryServiceOptions } from './inventory';
import { ProfileService, type ProfileServiceOptions } from './profile';
import {
  ProgressionService,
  type ProgressionServiceOptions,
} from './progression';
import {
  RemoteConfigService,
  type RemoteConfigServiceOptions,
} from './remote-config';
import {
  CURRENT_LIVEOPS_SCHEMA_VERSION,
  jsonValueSchema,
  migrateLiveOpsStateEnvelope,
  type JsonValue,
  type LiveOpsStateEnvelope,
  type MigrateLiveOpsEnvelopeResult,
} from './schemas';
import { LiveOpsSimBridge } from './sim-bridge';
import {
  childLiveOpsLogger,
  createNoopLiveOpsLogger,
  resolveLiveOpsPersistenceAdapter,
  type LiveOpsDiagnosticSummary,
  type LiveOpsLoggerLike,
  type LiveOpsPersistenceAdapter,
  type LiveOpsPersistenceInput,
  type LiveOpsStateMigration,
} from './types';
import { assertSafePositiveInt, hashIdentifierForDiagnostics } from './utils';

export interface LiveOpsHubConfig<
  TConfig extends Record<string, JsonValue> = Record<string, JsonValue>,
> {
  readonly clock?: LiveOpsClock;
  readonly logger?: LiveOpsLoggerLike;
  /**
   * Optional persistence backend. Accepts a custom `LiveOpsPersistenceAdapter`,
   * a `SaveStorageService` (`brought/core`), or a `UnifiedSaveSystem` (`brought/save`).
   */
  readonly persistence?: LiveOpsPersistenceInput;
  /** Slot key when adapting `SaveStorageService` or `UnifiedSaveSystem`. Defaults to `'liveops-profile'`. */
  readonly persistenceSlotId?: string;
  /** Target persisted envelope schema version. Defaults to `1`. */
  readonly schemaVersion?: number;
  /** Optional ordered migration steps upgrading persisted envelopes to `schemaVersion`. */
  readonly migrations?: readonly LiveOpsStateMigration[];
  readonly profile?: Omit<ProfileServiceOptions, 'clock' | 'logger'>;
  readonly inventory?: Omit<InventoryServiceOptions, 'clock' | 'logger'>;
  readonly economy?: Omit<EconomyServiceOptions, 'clock' | 'logger'>;
  readonly events?: Omit<
    EventScheduleServiceOptions,
    'clock' | 'logger' | 'services'
  >;
  readonly progression?: Omit<
    ProgressionServiceOptions,
    'clock' | 'logger' | 'services'
  >;
  readonly remoteConfig?: Omit<
    RemoteConfigServiceOptions<TConfig>,
    'clock' | 'logger' | 'defaultPlayerId'
  >;
  /** Auto-save after `simBridge.commitRunOutcome()`. Defaults to `true` when `persistence` is provided. */
  readonly autoSaveOnRunCommit?: boolean;
  /** Maximum retained committed run receipts for idempotency. Defaults to `500`. */
  readonly maxCommittedRuns?: number;
}

export interface LiveOpsTickResult {
  readonly eventTransitions: readonly LiveEventTransition[];
  readonly resetQuestIds: readonly string[];
}

export interface LiveOpsSaveResult {
  readonly ok: true;
  readonly persisted: boolean;
  readonly savedAtMs: number;
  readonly schemaVersion: number;
  readonly envelope: LiveOpsStateEnvelope;
}

export interface LiveOpsLoadResult {
  readonly loaded: boolean;
  readonly migrated: boolean;
  readonly fromVersion?: number;
  readonly toVersion: number;
  readonly envelope: LiveOpsStateEnvelope | null;
}

const DEFAULT_CONFIG_SCHEMA = z.record(z.string(), jsonValueSchema);

export class LiveOpsHub<
  TConfig extends Record<string, JsonValue> = Record<string, JsonValue>,
> {
  readonly clock: LiveOpsClock;
  readonly profile: ProfileService;
  readonly inventory: InventoryService;
  readonly economy: EconomyService;
  readonly events: EventScheduleService;
  readonly progression: ProgressionService;
  readonly remoteConfig: RemoteConfigService<TConfig>;
  readonly simBridge: LiveOpsSimBridge<TConfig>;

  private readonly logger: LiveOpsLoggerLike;
  private readonly persistence: LiveOpsPersistenceAdapter | undefined;
  private readonly schemaVersion: number;
  private readonly migrations: readonly LiveOpsStateMigration[];
  private readonly unsubscribers: (() => void)[] = [];
  private disposed = false;

  constructor(config: LiveOpsHubConfig<TConfig> = {}) {
    this.clock = config.clock ?? new SystemLiveOpsClock();
    this.logger = childLiveOpsLogger(
      config.logger ?? createNoopLiveOpsLogger(),
      'liveops',
    );
    this.schemaVersion = assertSafePositiveInt(
      config.schemaVersion ?? CURRENT_LIVEOPS_SCHEMA_VERSION,
      'schemaVersion',
    );
    this.migrations = [...(config.migrations ?? [])];
    this.persistence =
      config.persistence !== undefined
        ? resolveLiveOpsPersistenceAdapter(config.persistence, {
            ...(config.persistenceSlotId !== undefined
              ? { slotId: config.persistenceSlotId }
              : {}),
            clock: this.clock,
          })
        : undefined;

    this.profile = new ProfileService({
      ...config.profile,
      clock: this.clock,
      logger: this.logger,
    });

    this.inventory = new InventoryService({
      ...config.inventory,
      clock: this.clock,
      logger: this.logger,
    });

    this.economy = new EconomyService({
      currencies: [],
      ...config.economy,
      clock: this.clock,
      logger: this.logger,
    });

    const rewardServices = {
      economy: this.economy,
      inventory: this.inventory,
      profile: this.profile,
    };

    this.events = new EventScheduleService({
      ...config.events,
      clock: this.clock,
      services: rewardServices,
      logger: this.logger,
    });

    this.progression = new ProgressionService({
      ...config.progression,
      clock: this.clock,
      services: rewardServices,
      logger: this.logger,
    });

    const remoteConfigOpts = (config.remoteConfig ?? {
      schema: DEFAULT_CONFIG_SCHEMA as unknown as z.ZodType<TConfig>,
      defaults: {} as TConfig,
    }) as Omit<
      RemoteConfigServiceOptions<TConfig>,
      'clock' | 'logger' | 'defaultPlayerId'
    >;

    this.remoteConfig = new RemoteConfigService<TConfig>({
      ...remoteConfigOpts,
      defaultPlayerId: () => this.profile.getPlayerId(),
      clock: this.clock,
      logger: this.logger,
    });

    this.simBridge = new LiveOpsSimBridge<TConfig>({
      clock: this.clock,
      profile: this.profile,
      inventory: this.inventory,
      economy: this.economy,
      events: this.events,
      progression: this.progression,
      remoteConfig: this.remoteConfig,
      logger: this.logger,
      syncEventOverrides: () => this.syncEventOverrides(),
      ...(this.persistence !== undefined
        ? {
            save: async () => {
              await this.save();
            },
          }
        : {}),
      autoSave: config.autoSaveOnRunCommit ?? this.persistence !== undefined,
      ...(config.maxCommittedRuns !== undefined
        ? { maxCommittedRuns: config.maxCommittedRuns }
        : {}),
    });

    // Synchronize initial active event config/flag overrides and keep in sync on transitions.
    this.syncEventOverrides();
    this.unsubscribers.push(
      this.events.onTransition(() => {
        this.syncEventOverrides();
      }),
    );
  }

  /**
   * Advances time-sensitive LiveOps subsystems: evaluates live event schedule
   * transitions, resets daily/weekly quests on UTC rollover, and refreshes
   * active event overrides on `RemoteConfigService`.
   */
  tick(): LiveOpsTickResult {
    const eventTransitions = this.events.tick();
    const resetQuestIds = this.progression.syncSchedules();
    this.syncEventOverrides();
    return {
      eventTransitions,
      resetQuestIds,
    };
  }

  /**
   * Pushes active live-event config and flag overrides into `RemoteConfigService`.
   */
  syncEventOverrides(): void {
    this.remoteConfig.setEventOverrides(
      this.events.getActiveConfigOverrides(),
      this.events.getActiveFlagOverrides(),
    );
  }

  isDirty(): boolean {
    return (
      this.profile.isDirty() ||
      this.inventory.isDirty() ||
      this.economy.isDirty() ||
      this.events.isDirty() ||
      this.progression.isDirty() ||
      this.remoteConfig.isDirty() ||
      this.simBridge.isDirty()
    );
  }

  markClean(): void {
    this.profile.markClean();
    this.inventory.markClean();
    this.economy.markClean();
    this.events.markClean();
    this.progression.markClean();
    this.remoteConfig.markClean();
    this.simBridge.markClean();
  }

  /**
   * Captures a versioned, Zod-valid {@link LiveOpsStateEnvelope} containing
   * every subsystem's current persisted state.
   */
  snapshot(): LiveOpsStateEnvelope {
    return {
      schemaVersion: this.schemaVersion,
      savedAtMs: this.clock.nowMs(),
      profile: this.profile.snapshot(),
      inventory: this.inventory.snapshot(),
      economy: this.economy.snapshot(),
      events: this.events.snapshot(),
      progression: this.progression.snapshot(),
      remoteConfig: this.remoteConfig.snapshot(),
      committedRuns: [...this.simBridge.snapshotCommittedRuns()],
    };
  }

  /**
   * Migrates (when older `schemaVersion`), validates, and restores a complete
   * {@link LiveOpsStateEnvelope} across all subsystems atomically.
   */
  restore(rawEnvelope: unknown): MigrateLiveOpsEnvelopeResult {
    const migrated = migrateLiveOpsStateEnvelope(rawEnvelope, {
      targetVersion: this.schemaVersion,
      migrations: this.migrations,
    });
    const env = migrated.envelope;

    this.profile.restore(env.profile);
    this.inventory.restore(env.inventory);
    this.economy.restore(env.economy);
    this.events.restore(env.events);
    this.progression.restore(env.progression);
    this.remoteConfig.restore(env.remoteConfig);
    this.simBridge.restoreCommittedRuns(env.committedRuns);

    this.progression.syncSchedules();
    this.syncEventOverrides();
    this.markClean();

    this.logger.info('Restored LiveOps state envelope', {
      fromVersion: migrated.fromVersion,
      toVersion: migrated.toVersion,
      migrated: migrated.migrated,
    });

    return migrated;
  }

  /**
   * Snapshots and persists the current LiveOps state via the configured
   * persistence adapter (if present) and clears dirty flags.
   */
  async save(): Promise<LiveOpsSaveResult> {
    const envelope = this.snapshot();
    let persisted = false;

    if (this.persistence !== undefined) {
      await this.persistence.save(envelope);
      persisted = true;
    }

    this.markClean();
    this.logger.info('Saved LiveOps state', {
      schemaVersion: envelope.schemaVersion,
      persisted,
    });

    return {
      ok: true,
      persisted,
      savedAtMs: envelope.savedAtMs,
      schemaVersion: envelope.schemaVersion,
      envelope,
    };
  }

  /**
   * Loads, migrates, validates, and restores persisted LiveOps state from the
   * configured persistence adapter.
   */
  async load(): Promise<LiveOpsLoadResult> {
    if (this.persistence === undefined) {
      return {
        loaded: false,
        migrated: false,
        toVersion: this.schemaVersion,
        envelope: null,
      };
    }

    const raw = await this.persistence.load();
    if (raw === null || raw === undefined) {
      return {
        loaded: false,
        migrated: false,
        toVersion: this.schemaVersion,
        envelope: null,
      };
    }

    const result = this.restore(raw);
    return {
      loaded: true,
      migrated: result.migrated,
      fromVersion: result.fromVersion,
      toVersion: result.toVersion,
      envelope: result.envelope,
    };
  }

  /**
   * Produces a privacy-redacted plain JSON diagnostic summary ready to attach
   * to `brought/logging`'s `exportDiagnosticBundle` (`liveops` section).
   *
   * Never exposes raw player IDs, display names, preferences, or free-form
   * transaction metadata.
   */
  getDiagnosticSummary(
    options: { readonly ledgerLimit?: number } = {},
  ): LiveOpsDiagnosticSummary {
    const playerId = this.profile.getPlayerId();
    const activeEvents = this.events.getActiveEvents().map((e) => ({
      id: e.eventId,
      status: e.status,
      occurrenceId: e.occurrenceId,
      remainingMs: e.remainingMs,
    }));
    const quests = this.progression.listQuestProgress();
    const achievements = this.progression.listAchievementProgress();
    const activeQuestCount = quests.filter(
      (q) => q.claimedAtMs === null,
    ).length;
    const completedAchievementCount = achievements.filter(
      (a) => a.unlockedAtMs !== null,
    ).length;

    return {
      playerIdHash: hashIdentifierForDiagnostics(playerId),
      level: this.profile.getLevel(),
      schemaVersion: this.schemaVersion,
      dirty: this.isDirty(),
      activeEvents,
      configVersion: this.remoteConfig.getVersion(),
      configEtag: this.remoteConfig.getEtag(),
      flags: this.remoteConfig.getAllFlags(playerId),
      currencyBalances: this.economy.getAllBalances(),
      inventorySlotCount: this.inventory.getSlotCount(),
      activeQuestCount,
      completedAchievementCount,
      committedRunCount: this.simBridge.getCommittedRunCount(),
      redactedLedger: this.economy.getRedactedLedger(options.ledgerLimit ?? 25),
    };
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    for (const unsub of this.unsubscribers.splice(0)) {
      unsub();
    }
    this.profile.dispose();
    this.inventory.dispose();
    this.economy.dispose();
    this.events.dispose();
    this.progression.dispose();
    this.remoteConfig.dispose();
    this.logger.info('Disposed LiveOpsHub');
  }
}

/**
 * Factory creating a fully wired {@link LiveOpsHub}.
 */
export function createLiveOpsHub<
  TConfig extends Record<string, JsonValue> = Record<string, JsonValue>,
>(config: LiveOpsHubConfig<TConfig> = {}): LiveOpsHub<TConfig> {
  return new LiveOpsHub<TConfig>(config);
}
