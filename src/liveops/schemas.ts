/**
 * Zod 4 schemas and inferred TypeScript types for `brought/liveops`.
 *
 * All persisted LiveOps records and Ritmo simulation bridge payloads are
 * validated with strict Zod 4 schemas (rejecting NaN, Infinity, non-integer
 * currencies/quantities, and malformed envelopes).
 */

import { z } from 'zod';
import type { LiveOpsStateMigration } from './types';

/** Current built-in LiveOps state envelope schema version. */
export const CURRENT_LIVEOPS_SCHEMA_VERSION = 1;

/** Safe non-negative integer schema (counts, timestamps, balances, XP). */
export const safeNonNegativeIntSchema = z.int().min(0);

/** Safe strictly positive integer schema (quantities, transaction amounts, targets). */
export const safePositiveIntSchema = z.int().min(1);

/** Scalar preference/modifier value schema. */
export const scalarValueSchema = z.union([z.string(), z.number(), z.boolean()]);

/** Non-recursive JSON primitive schema safe for Ritmo ECS `ReadonlyValue<T>`. */
export const simJsonPrimitiveSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.null(),
]);

export type SimJsonPrimitive = z.infer<typeof simJsonPrimitiveSchema>;

/**
 * Finite-depth JSON value schema (primitives, primitive arrays, and 1-level
 * records of primitives/arrays) safe for Ritmo ECS `Descriptor.ConstructedResource`
 * and `ReadonlyValue<T>` without circular type instantiation.
 */
export const simJsonValueSchema = z.union([
  simJsonPrimitiveSchema,
  z.array(simJsonPrimitiveSchema),
  z.record(
    z.string(),
    z.union([simJsonPrimitiveSchema, z.array(simJsonPrimitiveSchema)]),
  ),
]);

export type SimJsonValue = z.infer<typeof simJsonValueSchema>;

/** Plain JSON value schema (recursive). */
export type JsonValue =
  | string
  | number
  | boolean
  | null
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

export const jsonValueSchema: z.ZodType<JsonValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(jsonValueSchema),
    z.record(z.string(), jsonValueSchema),
  ]),
);

// ── Profile ──────────────────────────────────────────────────────────────

export const playerProfileSchema = z.object({
  playerId: z.string().min(1),
  displayName: z.string().min(1),
  createdAtMs: safeNonNegativeIntSchema,
  lastSeenAtMs: safeNonNegativeIntSchema,
  level: safePositiveIntSchema,
  xp: safeNonNegativeIntSchema,
  totalXp: safeNonNegativeIntSchema,
  unlocks: z.array(z.string().min(1)),
  entitlements: z.array(z.string().min(1)),
  lifetimeStats: z.record(z.string(), z.number()),
  preferences: z.record(z.string(), scalarValueSchema),
});

export type PlayerProfile = z.infer<typeof playerProfileSchema>;

// ── Inventory ────────────────────────────────────────────────────────────

export const inventoryItemDefSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  category: z.string().min(1).optional(),
  stackable: z.boolean(),
  maxStack: safePositiveIntSchema.optional(),
  maxTotal: safePositiveIntSchema.optional(),
  allowMultipleStacks: z.boolean().optional(),
  equipSlot: z.string().min(1).optional(),
  tags: z.array(z.string().min(1)).optional(),
  metadata: z.record(z.string(), jsonValueSchema).optional(),
});

export type InventoryItemDef = z.infer<typeof inventoryItemDefSchema>;

export const inventorySlotSchema = z.object({
  slotId: z.string().min(1),
  itemId: z.string().min(1),
  quantity: safePositiveIntSchema,
  acquiredAtMs: safeNonNegativeIntSchema,
  metadata: z.record(z.string(), jsonValueSchema).optional(),
});

export type InventorySlot = z.infer<typeof inventorySlotSchema>;

export const inventoryAuditEntrySchema = z.object({
  txId: z.string().min(1),
  timestampMs: safeNonNegativeIntSchema,
  action: z.enum(['grant', 'consume', 'equip', 'unequip']),
  itemId: z.string().min(1),
  quantity: safeNonNegativeIntSchema,
  balanceAfter: safeNonNegativeIntSchema,
  reason: z.string(),
  equipSlot: z.string().min(1).optional(),
});

export type InventoryAuditEntry = z.infer<typeof inventoryAuditEntrySchema>;

export const inventoryStateSchema = z.object({
  slots: z.array(inventorySlotSchema),
  loadout: z.record(z.string(), z.string().min(1)),
  nextSlotSeq: safePositiveIntSchema,
  auditHistory: z.array(inventoryAuditEntrySchema),
  appliedTxIds: z.array(z.string().min(1)),
});

export type InventoryState = z.infer<typeof inventoryStateSchema>;

// ── Economy & Offers ─────────────────────────────────────────────────────

export const currencyDefSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  minorUnitScale: safePositiveIntSchema.optional(),
  initialBalance: safeNonNegativeIntSchema.optional(),
  maxBalance: safePositiveIntSchema.optional(),
});

export type CurrencyDef = z.infer<typeof currencyDefSchema>;

export const economyTransactionSchema = z.object({
  txId: z.string().min(1),
  timestampMs: safeNonNegativeIntSchema,
  type: z.enum(['credit', 'debit', 'offer_purchase']),
  currencyId: z.string().min(1),
  amount: safePositiveIntSchema,
  balanceAfter: safeNonNegativeIntSchema,
  reason: z.string(),
  offerId: z.string().min(1).optional(),
  metadata: z.record(z.string(), jsonValueSchema).optional(),
});

export type EconomyTransaction = z.infer<typeof economyTransactionSchema>;

export const itemGrantSpecSchema = z.object({
  itemId: z.string().min(1),
  quantity: safePositiveIntSchema,
});

export type ItemGrantSpec = z.infer<typeof itemGrantSpecSchema>;

export const rewardBundleSchema = z.object({
  currencies: z.record(z.string(), safePositiveIntSchema).optional(),
  items: z.array(itemGrantSpecSchema).optional(),
  xp: safePositiveIntSchema.optional(),
  unlocks: z.array(z.string().min(1)).optional(),
  entitlements: z.array(z.string().min(1)).optional(),
});

export type RewardBundle = z.infer<typeof rewardBundleSchema>;

export const offerDefSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  costs: z.record(z.string(), safePositiveIntSchema),
  rewards: rewardBundleSchema,
  maxPurchasesPerPlayer: safePositiveIntSchema.optional(),
  tags: z.array(z.string().min(1)).optional(),
});

export type OfferDef = z.infer<typeof offerDefSchema>;

export const economyStateSchema = z.object({
  balances: z.record(z.string(), safeNonNegativeIntSchema),
  ledger: z.array(economyTransactionSchema),
  appliedTxIds: z.array(z.string().min(1)),
  offerPurchaseCounts: z.record(z.string(), safeNonNegativeIntSchema),
});

export type EconomyState = z.infer<typeof economyStateSchema>;

// ── Live Events ──────────────────────────────────────────────────────────

export const liveEventStatusSchema = z.enum([
  'upcoming',
  'active',
  'grace',
  'ended',
]);

export type LiveEventStatus = z.infer<typeof liveEventStatusSchema>;

export const liveEventScheduleSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('fixed'),
    startAtMs: safeNonNegativeIntSchema,
    endAtMs: safeNonNegativeIntSchema,
    graceDurationMs: safeNonNegativeIntSchema.optional(),
  }),
  z.object({
    kind: z.literal('recurring'),
    cadence: z.enum(['daily', 'weekly', 'monthly']),
    /** Offset from start of UTC day/week/month to window open. Defaults to `0`. */
    startOffsetMs: safeNonNegativeIntSchema.optional(),
    /** Active window duration in ms. Defaults to full period minus offset & grace. */
    activeDurationMs: safePositiveIntSchema.optional(),
    /** Grace window after active end in ms (claims remain open). Defaults to `0`. */
    graceDurationMs: safeNonNegativeIntSchema.optional(),
    /** UTC start day for weekly schedules (`0` Sun .. `6` Sat, default `1` Mon). */
    weekStartsOn: z.int().min(0).max(6).optional(),
    /** Optional global start boundary before which recurring event is `'upcoming'`. */
    scheduleStartAtMs: safeNonNegativeIntSchema.optional(),
    /** Optional global end boundary after which recurring event is `'ended'`. */
    scheduleEndAtMs: safeNonNegativeIntSchema.optional(),
  }),
]);

export type LiveEventSchedule = z.infer<typeof liveEventScheduleSchema>;

export const liveEventMilestoneSchema = z.object({
  id: z.string().min(1),
  threshold: safePositiveIntSchema,
  reward: rewardBundleSchema,
});

export type LiveEventMilestone = z.infer<typeof liveEventMilestoneSchema>;

export const liveEventDefSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  priority: z.int().optional(),
  schedule: liveEventScheduleSchema,
  modifiers: z.record(z.string(), scalarValueSchema).optional(),
  modifierCombine: z
    .record(z.string(), z.enum(['override', 'add', 'multiply']))
    .optional(),
  configOverrides: z.record(z.string(), jsonValueSchema).optional(),
  flagOverrides: z.record(z.string(), z.boolean()).optional(),
  milestones: z.array(liveEventMilestoneSchema).optional(),
  tags: z.array(z.string().min(1)).optional(),
});

export type LiveEventDef = z.infer<typeof liveEventDefSchema>;

export const liveEventOccurrenceStateSchema = z.object({
  occurrenceId: z.string().min(1),
  progress: safeNonNegativeIntSchema,
  claimedMilestones: z.array(z.string().min(1)),
  lastKnownStatus: liveEventStatusSchema.optional(),
});

export type LiveEventOccurrenceState = z.infer<
  typeof liveEventOccurrenceStateSchema
>;

export const eventScheduleStateSchema = z.object({
  events: z.record(z.string(), liveEventOccurrenceStateSchema),
});

export type EventScheduleState = z.infer<typeof eventScheduleStateSchema>;

// ── Progression (Quests, Achievements, Battle-Pass Tracks) ───────────────

export const questCadenceSchema = z.enum([
  'daily',
  'weekly',
  'seasonal',
  'lifetime',
]);

export type QuestCadence = z.infer<typeof questCadenceSchema>;

export const questDefSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  cadence: questCadenceSchema,
  metric: z.string().min(1),
  target: safePositiveIntSchema,
  mode: z.enum(['increment', 'max']).optional(),
  reward: rewardBundleSchema,
  seasonId: z.string().min(1).optional(),
  weekStartsOn: z.int().min(0).max(6).optional(),
  tags: z.array(z.string().min(1)).optional(),
});

export type QuestDef = z.infer<typeof questDefSchema>;

export const questProgressSchema = z.object({
  questId: z.string().min(1),
  periodKey: z.string().min(1),
  progress: safeNonNegativeIntSchema,
  completedAtMs: safeNonNegativeIntSchema.nullable(),
  claimedAtMs: safeNonNegativeIntSchema.nullable(),
});

export type QuestProgress = z.infer<typeof questProgressSchema>;

export const achievementDefSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  metric: z.string().min(1),
  target: safePositiveIntSchema,
  mode: z.enum(['increment', 'max']).optional(),
  reward: rewardBundleSchema,
  hidden: z.boolean().optional(),
  tags: z.array(z.string().min(1)).optional(),
});

export type AchievementDef = z.infer<typeof achievementDefSchema>;

export const achievementProgressSchema = z.object({
  achievementId: z.string().min(1),
  progress: safeNonNegativeIntSchema,
  unlockedAtMs: safeNonNegativeIntSchema.nullable(),
  claimedAtMs: safeNonNegativeIntSchema.nullable(),
});

export type AchievementProgress = z.infer<typeof achievementProgressSchema>;

export const trackTierDefSchema = z.object({
  tier: safePositiveIntSchema,
  requiredXp: safeNonNegativeIntSchema,
  freeReward: rewardBundleSchema.optional(),
  premiumReward: rewardBundleSchema.optional(),
});

export type TrackTierDef = z.infer<typeof trackTierDefSchema>;

export const trackDefSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  seasonId: z.string().min(1).optional(),
  xpMetric: z.string().min(1).optional(),
  premiumEntitlementId: z.string().min(1).optional(),
  tiers: z.array(trackTierDefSchema).min(1),
});

export type TrackDef = z.infer<typeof trackDefSchema>;

export const trackProgressSchema = z.object({
  trackId: z.string().min(1),
  xp: safeNonNegativeIntSchema,
  premiumUnlocked: z.boolean(),
  claimedFreeTiers: z.array(safePositiveIntSchema),
  claimedPremiumTiers: z.array(safePositiveIntSchema),
});

export type TrackProgress = z.infer<typeof trackProgressSchema>;

export const progressionStateSchema = z.object({
  quests: z.record(z.string(), questProgressSchema),
  achievements: z.record(z.string(), achievementProgressSchema),
  tracks: z.record(z.string(), trackProgressSchema),
});

export type ProgressionState = z.infer<typeof progressionStateSchema>;

// ── Remote Config & Feature Flags ────────────────────────────────────────

export const remoteFlagRuleSchema = z.object({
  enabled: z.boolean().optional(),
  rolloutPercent: z.number().min(0).max(100).optional(),
  allowPlayerIds: z.array(z.string().min(1)).optional(),
  denyPlayerIds: z.array(z.string().min(1)).optional(),
});

export type RemoteFlagRule = z.infer<typeof remoteFlagRuleSchema>;

export const remoteConfigSnapshotSchema = z.object({
  version: z.string().min(1),
  fetchedAtMs: safeNonNegativeIntSchema,
  etag: z.string().min(1).nullable(),
  values: z.record(z.string(), jsonValueSchema),
  flags: z.record(z.string(), remoteFlagRuleSchema),
});

export type RemoteConfigSnapshot = z.infer<typeof remoteConfigSnapshotSchema>;

// ── Ritmo ECS Simulation Bridge Contracts ────────────────────────────────

export const runLaunchBaseSchema = z.object({
  runId: z.string().min(1),
  seed: z.int().min(0).max(0xffffffff),
  preparedAtMs: safeNonNegativeIntSchema,
  playerId: z.string().min(1),
  playerLevel: safePositiveIntSchema,
  loadout: z.record(z.string(), z.string().min(1)),
  unlockedIds: z.array(z.string().min(1)),
  entitlements: z.array(z.string().min(1)),
  activeEventIds: z.array(z.string().min(1)),
  eventModifiers: z.record(z.string(), scalarValueSchema),
  enabledFlags: z.record(z.string(), z.boolean()),
  configValues: z.record(z.string(), simJsonValueSchema),
  configVersion: z.string().min(1),
  mode: z.string().min(1).optional(),
  extra: z.record(z.string(), simJsonValueSchema).optional(),
});

export type RunLaunchBase = z.infer<typeof runLaunchBaseSchema>;

export const runOutcomeBaseSchema = z.object({
  runId: z.string().min(1),
  completed: z.boolean(),
  durationTicks: safeNonNegativeIntSchema,
  score: safeNonNegativeIntSchema.optional(),
  xpEarned: safeNonNegativeIntSchema.optional(),
  currencyDeltas: z.record(z.string(), safePositiveIntSchema).optional(),
  itemGrants: z.array(itemGrantSpecSchema).optional(),
  itemConsumptions: z.array(itemGrantSpecSchema).optional(),
  questMetrics: z.record(z.string(), safePositiveIntSchema).optional(),
  eventProgress: z.record(z.string(), safePositiveIntSchema).optional(),
  statIncrements: z.record(z.string(), z.number()).optional(),
  unlocksEarned: z.array(z.string().min(1)).optional(),
  worldChecksum: z.string().min(1).optional(),
  extra: z.record(z.string(), simJsonValueSchema).optional(),
});

export type RunOutcomeBase = z.infer<typeof runOutcomeBaseSchema>;

export const runCommitReceiptSchema = z.object({
  runId: z.string().min(1),
  alreadyCommitted: z.boolean(),
  committedAtMs: safeNonNegativeIntSchema,
  currenciesCredited: z.record(z.string(), safeNonNegativeIntSchema),
  itemsGranted: z.array(itemGrantSpecSchema),
  itemsConsumed: z.array(itemGrantSpecSchema),
  xpAdded: safeNonNegativeIntSchema,
  levelBefore: safePositiveIntSchema,
  levelAfter: safePositiveIntSchema,
  unlocksGranted: z.array(z.string().min(1)),
  questsUpdated: z.array(z.string().min(1)),
  achievementsUnlocked: z.array(z.string().min(1)),
  eventsUpdated: z.array(z.string().min(1)),
  persisted: z.boolean(),
  saveError: z.string().optional(),
});

export type RunCommitReceipt = z.infer<typeof runCommitReceiptSchema>;

// ── Versioned LiveOps State Envelope & Migration Runner ──────────────────

export const liveOpsStateEnvelopeSchema = z.object({
  schemaVersion: safePositiveIntSchema,
  savedAtMs: safeNonNegativeIntSchema,
  profile: playerProfileSchema,
  inventory: inventoryStateSchema,
  economy: economyStateSchema,
  events: eventScheduleStateSchema,
  progression: progressionStateSchema,
  remoteConfig: remoteConfigSnapshotSchema.nullable(),
  committedRuns: z.array(runCommitReceiptSchema),
});

export type LiveOpsStateEnvelope = z.infer<typeof liveOpsStateEnvelopeSchema>;

export interface MigrateLiveOpsEnvelopeResult {
  readonly envelope: LiveOpsStateEnvelope;
  readonly migrated: boolean;
  readonly fromVersion: number;
  readonly toVersion: number;
}

/**
 * Migrates a persisted raw LiveOps state envelope from an older `schemaVersion`
 * to `targetVersion` using the supplied migration chain, then validates the
 * result against {@link liveOpsStateEnvelopeSchema}.
 */
export function migrateLiveOpsStateEnvelope(
  raw: unknown,
  options: {
    readonly targetVersion?: number;
    readonly migrations?: readonly LiveOpsStateMigration[];
  } = {},
): MigrateLiveOpsEnvelopeResult {
  const targetVersion = options.targetVersion ?? CURRENT_LIVEOPS_SCHEMA_VERSION;
  const migrations = options.migrations ?? [];

  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('LiveOps state envelope must be a plain JSON object.');
  }

  let current: Record<string, unknown> = { ...(raw as Record<string, unknown>) };
  const initialVersion = current.schemaVersion;
  if (
    typeof initialVersion !== 'number' ||
    !Number.isSafeInteger(initialVersion) ||
    initialVersion < 1
  ) {
    throw new Error(
      `Invalid LiveOps envelope schemaVersion: ${String(initialVersion)}.`,
    );
  }
  if (initialVersion > targetVersion) {
    throw new Error(
      `LiveOps envelope schemaVersion ${String(initialVersion)} is newer than supported version ${String(targetVersion)}.`,
    );
  }

  let version = initialVersion;
  const visitedVersions = new Set<number>([version]);

  while (version < targetVersion) {
    const step = migrations.find((m) => m.fromVersion === version);
    if (step === undefined) {
      throw new Error(
        `Missing LiveOps schema migration from version ${String(version)} toward ${String(targetVersion)}.`,
      );
    }
    if (
      !Number.isSafeInteger(step.toVersion) ||
      step.toVersion <= version ||
      step.toVersion > targetVersion ||
      visitedVersions.has(step.toVersion)
    ) {
      throw new Error(
        `Invalid LiveOps migration target ${String(step.toVersion)} from version ${String(version)}.`,
      );
    }
    const migratedRecord = step.migrate(current);
    current = { ...migratedRecord, schemaVersion: step.toVersion };
    version = step.toVersion;
    visitedVersions.add(version);
  }

  const parsed = liveOpsStateEnvelopeSchema.parse(current);
  return {
    envelope: parsed,
    migrated: initialVersion !== targetVersion,
    fromVersion: initialVersion,
    toVersion: targetVersion,
  };
}
