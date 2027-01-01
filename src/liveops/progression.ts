/**
 * Progression Service covering daily/weekly/seasonal/lifetime quests with
 * automatic clock-driven rollover resets, achievements, idempotent reward
 * claiming, and battle-pass / track tier progression (`brought/liveops`).
 */

import {
  SystemLiveOpsClock,
  getUtcDayBounds,
  getUtcWeekBounds,
  type LiveOpsClock,
} from './clock';
import {
  applyRewardBundleAtomic,
  type AppliedRewardSummary,
  type RewardTargetServices,
} from './rewards';
import {
  achievementDefSchema,
  progressionStateSchema,
  questDefSchema,
  trackDefSchema,
  type AchievementDef,
  type AchievementProgress,
  type ProgressionState,
  type QuestDef,
  type QuestProgress,
  type RewardBundle,
  type TrackDef,
  type TrackProgress,
} from './schemas';
import {
  childLiveOpsLogger,
  type LiveOpsLoggerLike,
} from './types';
import {
  assertNonEmptyId,
  assertSafePositiveInt,
  clonePlainJson,
} from './utils';

export interface RecordProgressResult {
  readonly metric: string;
  readonly delta: number;
  readonly updatedQuestIds: readonly string[];
  readonly newlyCompletedQuestIds: readonly string[];
  readonly updatedAchievementIds: readonly string[];
  readonly newlyUnlockedAchievementIds: readonly string[];
  readonly updatedTrackIds: readonly string[];
  readonly resetQuestIds: readonly string[];
}

export type ClaimProgressionErrorCode =
  | 'NOT_FOUND'
  | 'NOT_COMPLETED'
  | 'TIER_NOT_FOUND'
  | 'TIER_NOT_REACHED'
  | 'PREMIUM_REQUIRED'
  | 'NO_REWARD_DEFINED'
  | 'REWARD_FAILED';

export type ClaimProgressionRewardResult =
  | {
      readonly ok: true;
      readonly kind: 'quest' | 'achievement';
      readonly id: string;
      readonly alreadyClaimed: boolean;
      readonly reward: RewardBundle;
      readonly applied?: AppliedRewardSummary;
    }
  | {
      readonly ok: false;
      readonly code: ClaimProgressionErrorCode;
      readonly message: string;
    };

export interface TrackRuntimeProgress {
  readonly trackId: string;
  readonly name: string;
  readonly xp: number;
  readonly currentTier: number;
  readonly maxTier: number;
  readonly isPremium: boolean;
  readonly claimedFreeTiers: readonly number[];
  readonly claimedPremiumTiers: readonly number[];
  readonly claimableFreeTiers: readonly number[];
  readonly claimablePremiumTiers: readonly number[];
}

export type ClaimTrackTierResult =
  | {
      readonly ok: true;
      readonly trackId: string;
      readonly tier: number;
      readonly alreadyClaimed: boolean;
      readonly claimedLanes: readonly ('free' | 'premium')[];
      readonly applied: readonly AppliedRewardSummary[];
    }
  | {
      readonly ok: false;
      readonly code: ClaimProgressionErrorCode;
      readonly message: string;
    };

export interface ProgressionChangeEvent {
  readonly kind:
    | 'quest_progress'
    | 'quest_reset'
    | 'quest_claimed'
    | 'achievement_unlocked'
    | 'achievement_claimed'
    | 'track_xp'
    | 'track_claimed'
    | 'restored';
  readonly id?: string;
}

export interface ProgressionServiceOptions {
  readonly quests?: readonly QuestDef[];
  readonly achievements?: readonly AchievementDef[];
  readonly tracks?: readonly TrackDef[];
  readonly clock?: LiveOpsClock;
  readonly services?: RewardTargetServices;
  readonly logger?: LiveOpsLoggerLike;
}

function computeQuestPeriodKey(def: QuestDef, nowMs: number): string {
  switch (def.cadence) {
    case 'daily':
      return getUtcDayBounds(nowMs).key;
    case 'weekly':
      return getUtcWeekBounds(nowMs, def.weekStartsOn ?? 1).key;
    case 'seasonal':
      return def.seasonId ?? 'seasonal';
    case 'lifetime':
      return 'lifetime';
  }
}

export class ProgressionService {
  private readonly clock: LiveOpsClock;
  private readonly defaultServices: RewardTargetServices;
  private readonly logger: LiveOpsLoggerLike;
  private readonly questDefs = new Map<string, QuestDef>();
  private readonly achievementDefs = new Map<string, AchievementDef>();
  private readonly trackDefs = new Map<string, TrackDef>();
  private readonly listeners = new Set<
    (event: ProgressionChangeEvent) => void
  >();

  private quests: Record<string, QuestProgress> = {};
  private achievements: Record<string, AchievementProgress> = {};
  private tracks: Record<string, TrackProgress> = {};
  private dirty = false;

  constructor(options: ProgressionServiceOptions = {}) {
    this.clock = options.clock ?? new SystemLiveOpsClock();
    this.defaultServices = options.services ?? {};
    this.logger = childLiveOpsLogger(options.logger, 'liveops.progression');

    for (const def of options.quests ?? []) {
      this.registerQuest(def);
    }
    for (const def of options.achievements ?? []) {
      this.registerAchievement(def);
    }
    for (const def of options.tracks ?? []) {
      this.registerTrack(def);
    }
  }

  registerQuest(def: QuestDef): void {
    const parsed = questDefSchema.parse(def);
    this.questDefs.set(parsed.id, clonePlainJson(parsed, 'questDef'));
    if (!(parsed.id in this.quests)) {
      this.quests[parsed.id] = {
        questId: parsed.id,
        periodKey: computeQuestPeriodKey(parsed, this.clock.nowMs()),
        progress: 0,
        completedAtMs: null,
        claimedAtMs: null,
      };
    }
  }

  registerAchievement(def: AchievementDef): void {
    const parsed = achievementDefSchema.parse(def);
    this.achievementDefs.set(
      parsed.id,
      clonePlainJson(parsed, 'achievementDef'),
    );
    if (!(parsed.id in this.achievements)) {
      this.achievements[parsed.id] = {
        achievementId: parsed.id,
        progress: 0,
        unlockedAtMs: null,
        claimedAtMs: null,
      };
    }
  }

  registerTrack(def: TrackDef): void {
    const parsed = trackDefSchema.parse(def);
    const sortedTiers = [...parsed.tiers].sort((a, b) => a.tier - b.tier);
    this.trackDefs.set(
      parsed.id,
      clonePlainJson({ ...parsed, tiers: sortedTiers }, 'trackDef'),
    );
    if (!(parsed.id in this.tracks)) {
      this.tracks[parsed.id] = {
        trackId: parsed.id,
        xp: 0,
        premiumUnlocked: false,
        claimedFreeTiers: [],
        claimedPremiumTiers: [],
      };
    }
  }

  /**
   * Checks daily and weekly quests against `clock.nowMs()` and resets any
   * quest whose UTC period rolled over. Returns IDs of reset quests.
   */
  syncSchedules(): readonly string[] {
    const now = this.clock.nowMs();
    const resetIds: string[] = [];

    for (const def of this.questDefs.values()) {
      const currentPeriod = computeQuestPeriodKey(def, now);
      const existing = this.quests[def.id];
      if (existing === undefined) {
        this.quests[def.id] = {
          questId: def.id,
          periodKey: currentPeriod,
          progress: 0,
          completedAtMs: null,
          claimedAtMs: null,
        };
        continue;
      }
      if (existing.periodKey !== currentPeriod) {
        this.quests[def.id] = {
          questId: def.id,
          periodKey: currentPeriod,
          progress: 0,
          completedAtMs: null,
          claimedAtMs: null,
        };
        resetIds.push(def.id);
        this.dirty = true;
        this.emit({ kind: 'quest_reset', id: def.id });
      }
    }

    if (resetIds.length > 0) {
      this.logger.info('Quests reset on schedule rollover', {
        resetQuestIds: resetIds,
      });
    }

    return resetIds;
  }

  getQuestDef(questId: string): QuestDef | undefined {
    const def = this.questDefs.get(questId);
    return def !== undefined ? clonePlainJson(def, 'questDef') : undefined;
  }

  getQuestProgress(questId: string): QuestProgress {
    assertNonEmptyId(questId, 'questId');
    this.syncSchedules();
    const progress = this.quests[questId];
    if (progress === undefined) {
      throw new Error(`Unknown quest "${questId}".`);
    }
    return { ...progress };
  }

  listQuestProgress(): readonly QuestProgress[] {
    this.syncSchedules();
    return Object.keys(this.quests)
      .sort()
      .map((id) => ({ ...this.quests[id]! }));
  }

  getAchievementDef(achievementId: string): AchievementDef | undefined {
    const def = this.achievementDefs.get(achievementId);
    return def !== undefined
      ? clonePlainJson(def, 'achievementDef')
      : undefined;
  }

  getAchievementProgress(achievementId: string): AchievementProgress {
    assertNonEmptyId(achievementId, 'achievementId');
    const progress = this.achievements[achievementId];
    if (progress === undefined) {
      throw new Error(`Unknown achievement "${achievementId}".`);
    }
    return { ...progress };
  }

  listAchievementProgress(): readonly AchievementProgress[] {
    return Object.keys(this.achievements)
      .sort()
      .map((id) => ({ ...this.achievements[id]! }));
  }

  recordProgress(metric: string, delta: number): RecordProgressResult {
    assertNonEmptyId(metric, 'metric');
    assertSafePositiveInt(delta, 'progress delta');

    const resetQuestIds = this.syncSchedules();
    const now = this.clock.nowMs();

    const updatedQuestIds: string[] = [];
    const newlyCompletedQuestIds: string[] = [];
    const updatedAchievementIds: string[] = [];
    const newlyUnlockedAchievementIds: string[] = [];
    const updatedTrackIds: string[] = [];

    for (const def of this.questDefs.values()) {
      if (def.metric !== metric) {
        continue;
      }
      const state = this.quests[def.id]!;
      const rawNext =
        def.mode === 'max'
          ? Math.max(state.progress, delta)
          : state.progress + delta;
      const clampedNext = Math.min(def.target, rawNext);

      if (clampedNext !== state.progress) {
        const newlyCompleted =
          state.completedAtMs === null && clampedNext >= def.target;
        this.quests[def.id] = {
          ...state,
          progress: clampedNext,
          completedAtMs: newlyCompleted ? now : state.completedAtMs,
        };
        updatedQuestIds.push(def.id);
        if (newlyCompleted) {
          newlyCompletedQuestIds.push(def.id);
        }
        this.dirty = true;
        this.emit({ kind: 'quest_progress', id: def.id });
      }
    }

    for (const def of this.achievementDefs.values()) {
      if (def.metric !== metric) {
        continue;
      }
      const state = this.achievements[def.id]!;
      const rawNext =
        def.mode === 'max'
          ? Math.max(state.progress, delta)
          : state.progress + delta;
      const clampedNext = Math.min(def.target, rawNext);

      if (clampedNext !== state.progress) {
        const newlyUnlocked =
          state.unlockedAtMs === null && clampedNext >= def.target;
        this.achievements[def.id] = {
          ...state,
          progress: clampedNext,
          unlockedAtMs: newlyUnlocked ? now : state.unlockedAtMs,
        };
        updatedAchievementIds.push(def.id);
        if (newlyUnlocked) {
          newlyUnlockedAchievementIds.push(def.id);
          this.logger.info('Achievement unlocked', {
            achievementId: def.id,
          });
          this.emit({ kind: 'achievement_unlocked', id: def.id });
        }
        this.dirty = true;
      }
    }

    for (const def of this.trackDefs.values()) {
      if (def.xpMetric !== metric) {
        continue;
      }
      this.addTrackXp(def.id, delta);
      updatedTrackIds.push(def.id);
    }

    return {
      metric,
      delta,
      updatedQuestIds,
      newlyCompletedQuestIds,
      updatedAchievementIds,
      newlyUnlockedAchievementIds,
      updatedTrackIds,
      resetQuestIds,
    };
  }

  /**
   * Idempotently claims a completed quest or unlocked achievement reward by ID.
   */
  claimReward(
    id: string,
    services?: RewardTargetServices,
  ): ClaimProgressionRewardResult {
    assertNonEmptyId(id, 'reward id');
    if (this.questDefs.has(id)) {
      return this.claimQuestReward(id, services);
    }
    if (this.achievementDefs.has(id)) {
      return this.claimAchievementReward(id, services);
    }
    return {
      ok: false,
      code: 'NOT_FOUND',
      message: `No quest or achievement found with id "${id}".`,
    };
  }

  claimQuestReward(
    questId: string,
    services?: RewardTargetServices,
  ): ClaimProgressionRewardResult {
    assertNonEmptyId(questId, 'questId');
    this.syncSchedules();

    const def = this.questDefs.get(questId);
    if (def === undefined) {
      return {
        ok: false,
        code: 'NOT_FOUND',
        message: `Unknown quest "${questId}".`,
      };
    }

    const state = this.quests[questId]!;
    if (state.claimedAtMs !== null) {
      return {
        ok: true,
        kind: 'quest',
        id: questId,
        alreadyClaimed: true,
        reward: clonePlainJson(def.reward, 'questReward'),
      };
    }
    if (state.completedAtMs === null || state.progress < def.target) {
      return {
        ok: false,
        code: 'NOT_COMPLETED',
        message: `Quest "${questId}" is not completed (${String(state.progress)}/${String(def.target)}).`,
      };
    }

    const applied = applyRewardBundleAtomic(def.reward, {
      ...this.resolveServices(services),
      txId: `quest:${questId}:${state.periodKey}`,
      reason: `quest_reward:${questId}`,
    });
    if (!applied.ok) {
      return { ok: false, code: 'REWARD_FAILED', message: applied.message };
    }

    this.quests[questId] = {
      ...state,
      claimedAtMs: this.clock.nowMs(),
    };
    this.dirty = true;
    this.emit({ kind: 'quest_claimed', id: questId });

    return {
      ok: true,
      kind: 'quest',
      id: questId,
      alreadyClaimed: false,
      reward: clonePlainJson(def.reward, 'questReward'),
      applied: applied.applied,
    };
  }

  claimAchievementReward(
    achievementId: string,
    services?: RewardTargetServices,
  ): ClaimProgressionRewardResult {
    assertNonEmptyId(achievementId, 'achievementId');
    const def = this.achievementDefs.get(achievementId);
    if (def === undefined) {
      return {
        ok: false,
        code: 'NOT_FOUND',
        message: `Unknown achievement "${achievementId}".`,
      };
    }

    const state = this.achievements[achievementId]!;
    if (state.claimedAtMs !== null) {
      return {
        ok: true,
        kind: 'achievement',
        id: achievementId,
        alreadyClaimed: true,
        reward: clonePlainJson(def.reward, 'achievementReward'),
      };
    }
    if (state.unlockedAtMs === null || state.progress < def.target) {
      return {
        ok: false,
        code: 'NOT_COMPLETED',
        message: `Achievement "${achievementId}" is not unlocked (${String(state.progress)}/${String(def.target)}).`,
      };
    }

    const applied = applyRewardBundleAtomic(def.reward, {
      ...this.resolveServices(services),
      txId: `achievement:${achievementId}`,
      reason: `achievement_reward:${achievementId}`,
    });
    if (!applied.ok) {
      return { ok: false, code: 'REWARD_FAILED', message: applied.message };
    }

    this.achievements[achievementId] = {
      ...state,
      claimedAtMs: this.clock.nowMs(),
    };
    this.dirty = true;
    this.emit({ kind: 'achievement_claimed', id: achievementId });

    return {
      ok: true,
      kind: 'achievement',
      id: achievementId,
      alreadyClaimed: false,
      reward: clonePlainJson(def.reward, 'achievementReward'),
      applied: applied.applied,
    };
  }

  // ── Battle-Pass / Track Tier Progression ───────────────────────────────

  addTrackXp(trackId: string, amount: number): TrackRuntimeProgress {
    assertNonEmptyId(trackId, 'trackId');
    assertSafePositiveInt(amount, 'track xp amount');

    const def = this.trackDefs.get(trackId);
    if (def === undefined) {
      throw new Error(`Unknown progression track "${trackId}".`);
    }
    const state = this.tracks[trackId]!;
    const nextXp =
      state.xp > Number.MAX_SAFE_INTEGER - amount
        ? Number.MAX_SAFE_INTEGER
        : state.xp + amount;
    this.tracks[trackId] = {
      ...state,
      xp: nextXp,
    };
    this.dirty = true;
    this.emit({ kind: 'track_xp', id: trackId });
    return this.getTrackProgress(trackId);
  }

  unlockPremiumTrack(trackId: string): boolean {
    assertNonEmptyId(trackId, 'trackId');
    const state = this.tracks[trackId];
    if (state === undefined) {
      throw new Error(`Unknown progression track "${trackId}".`);
    }
    if (state.premiumUnlocked) {
      return false;
    }
    this.tracks[trackId] = {
      ...state,
      premiumUnlocked: true,
    };
    this.dirty = true;
    return true;
  }

  getTrackProgress(
    trackId: string,
    services?: RewardTargetServices,
  ): TrackRuntimeProgress {
    assertNonEmptyId(trackId, 'trackId');
    const def = this.trackDefs.get(trackId);
    const state = this.tracks[trackId];
    if (def === undefined || state === undefined) {
      throw new Error(`Unknown progression track "${trackId}".`);
    }
    const profile = services?.profile ?? this.defaultServices.profile;
    const hasEntitlement =
      def.premiumEntitlementId !== undefined &&
      profile !== undefined &&
      profile.hasEntitlement(def.premiumEntitlementId);
    const isPremium = state.premiumUnlocked || hasEntitlement;

    let currentTier = 0;
    const maxTier = def.tiers[def.tiers.length - 1]!.tier;
    const claimableFreeTiers: number[] = [];
    const claimablePremiumTiers: number[] = [];

    for (const t of def.tiers) {
      if (state.xp >= t.requiredXp) {
        currentTier = Math.max(currentTier, t.tier);
        if (
          t.freeReward !== undefined &&
          !state.claimedFreeTiers.includes(t.tier)
        ) {
          claimableFreeTiers.push(t.tier);
        }
        if (
          isPremium &&
          t.premiumReward !== undefined &&
          !state.claimedPremiumTiers.includes(t.tier)
        ) {
          claimablePremiumTiers.push(t.tier);
        }
      }
    }

    return {
      trackId: def.id,
      name: def.name,
      xp: state.xp,
      currentTier,
      maxTier,
      isPremium,
      claimedFreeTiers: [...state.claimedFreeTiers],
      claimedPremiumTiers: [...state.claimedPremiumTiers],
      claimableFreeTiers,
      claimablePremiumTiers,
    };
  }

  claimTrackTier(
    trackId: string,
    tier: number,
    lane: 'free' | 'premium' | 'all' = 'all',
    services?: RewardTargetServices,
  ): ClaimTrackTierResult {
    assertNonEmptyId(trackId, 'trackId');
    assertSafePositiveInt(tier, 'tier');

    const def = this.trackDefs.get(trackId);
    const state = this.tracks[trackId];
    if (def === undefined || state === undefined) {
      return {
        ok: false,
        code: 'NOT_FOUND',
        message: `Unknown progression track "${trackId}".`,
      };
    }

    const tierDef = def.tiers.find((t) => t.tier === tier);
    if (tierDef === undefined) {
      return {
        ok: false,
        code: 'TIER_NOT_FOUND',
        message: `Tier ${String(tier)} not found on track "${trackId}".`,
      };
    }

    if (state.xp < tierDef.requiredXp) {
      return {
        ok: false,
        code: 'TIER_NOT_REACHED',
        message: `Track "${trackId}" XP ${String(state.xp)} < tier ${String(tier)} requirement ${String(tierDef.requiredXp)}.`,
      };
    }

    const resolvedServices = this.resolveServices(services);
    const isPremium =
      state.premiumUnlocked ||
      (def.premiumEntitlementId !== undefined &&
        resolvedServices.profile !== undefined &&
        resolvedServices.profile.hasEntitlement(def.premiumEntitlementId));

    if (lane === 'premium' && !isPremium) {
      return {
        ok: false,
        code: 'PREMIUM_REQUIRED',
        message: `Premium access is required to claim premium tier ${String(tier)} on "${trackId}".`,
      };
    }

    const wantFree =
      (lane === 'free' || lane === 'all') && tierDef.freeReward !== undefined;
    const wantPremium =
      (lane === 'premium' || (lane === 'all' && isPremium)) &&
      tierDef.premiumReward !== undefined;

    if (!wantFree && !wantPremium) {
      return {
        ok: false,
        code: 'NO_REWARD_DEFINED',
        message: `No claimable reward defined for lane "${lane}" on track "${trackId}" tier ${String(tier)}.`,
      };
    }

    const freeAlreadyClaimed = state.claimedFreeTiers.includes(tier);
    const premiumAlreadyClaimed = state.claimedPremiumTiers.includes(tier);
    const needFree = wantFree && !freeAlreadyClaimed;
    const needPremium = wantPremium && !premiumAlreadyClaimed;

    if (!needFree && !needPremium) {
      return {
        ok: true,
        trackId,
        tier,
        alreadyClaimed: true,
        claimedLanes: [],
        applied: [],
      };
    }

    const economySnap = resolvedServices.economy?.snapshot();
    const economyDirtyBefore = resolvedServices.economy?.isDirty() ?? false;
    const inventorySnap = resolvedServices.inventory?.snapshot();
    const inventoryDirtyBefore = resolvedServices.inventory?.isDirty() ?? false;
    const profileSnap = resolvedServices.profile?.snapshot();
    const profileDirtyBefore = resolvedServices.profile?.isDirty() ?? false;

    const rollbackLanes = (): void => {
      if (resolvedServices.economy !== undefined && economySnap !== undefined) {
        resolvedServices.economy.restore(economySnap, {
          preserveDirty: true,
          silent: true,
        });
        if (!economyDirtyBefore) {
          resolvedServices.economy.markClean();
        }
      }
      if (
        resolvedServices.inventory !== undefined &&
        inventorySnap !== undefined
      ) {
        resolvedServices.inventory.restore(inventorySnap, {
          preserveDirty: true,
          silent: true,
        });
        if (!inventoryDirtyBefore) {
          resolvedServices.inventory.markClean();
        }
      }
      if (resolvedServices.profile !== undefined && profileSnap !== undefined) {
        resolvedServices.profile.restore(profileSnap, {
          preserveDirty: true,
          silent: true,
        });
        if (!profileDirtyBefore) {
          resolvedServices.profile.markClean();
        }
      }
    };

    const appliedList: AppliedRewardSummary[] = [];
    const claimedLanes: ('free' | 'premium')[] = [];
    const nextClaimedFree = [...state.claimedFreeTiers];
    const nextClaimedPremium = [...state.claimedPremiumTiers];

    if (needFree && tierDef.freeReward !== undefined) {
      const res = applyRewardBundleAtomic(tierDef.freeReward, {
        ...resolvedServices,
        txId: `track:${trackId}:tier:${String(tier)}:free`,
        reason: `track_tier_free:${trackId}:${String(tier)}`,
      });
      if (!res.ok) {
        rollbackLanes();
        return { ok: false, code: 'REWARD_FAILED', message: res.message };
      }
      appliedList.push(res.applied);
      claimedLanes.push('free');
      nextClaimedFree.push(tier);
    }

    if (needPremium && tierDef.premiumReward !== undefined) {
      const res = applyRewardBundleAtomic(tierDef.premiumReward, {
        ...resolvedServices,
        txId: `track:${trackId}:tier:${String(tier)}:premium`,
        reason: `track_tier_premium:${trackId}:${String(tier)}`,
      });
      if (!res.ok) {
        rollbackLanes();
        return { ok: false, code: 'REWARD_FAILED', message: res.message };
      }
      appliedList.push(res.applied);
      claimedLanes.push('premium');
      nextClaimedPremium.push(tier);
    }

    nextClaimedFree.sort((a, b) => a - b);
    nextClaimedPremium.sort((a, b) => a - b);

    this.tracks[trackId] = {
      ...state,
      claimedFreeTiers: nextClaimedFree,
      claimedPremiumTiers: nextClaimedPremium,
    };
    this.dirty = true;
    this.emit({ kind: 'track_claimed', id: trackId });

    return {
      ok: true,
      trackId,
      tier,
      alreadyClaimed: false,
      claimedLanes,
      applied: appliedList,
    };
  }

  isDirty(): boolean {
    return this.dirty;
  }

  markClean(): void {
    this.dirty = false;
  }

  onChange(listener: (event: ProgressionChangeEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  snapshot(): ProgressionState {
    const quests: Record<string, QuestProgress> = {};
    for (const [id, q] of Object.entries(this.quests)) {
      quests[id] = { ...q };
    }
    const achievements: Record<string, AchievementProgress> = {};
    for (const [id, a] of Object.entries(this.achievements)) {
      achievements[id] = { ...a };
    }
    const tracks: Record<string, TrackProgress> = {};
    for (const [id, t] of Object.entries(this.tracks)) {
      tracks[id] = {
        ...t,
        claimedFreeTiers: [...t.claimedFreeTiers],
        claimedPremiumTiers: [...t.claimedPremiumTiers],
      };
    }
    return { quests, achievements, tracks };
  }

  restore(
    rawState: ProgressionState,
    options: { readonly preserveDirty?: boolean; readonly silent?: boolean } = {},
  ): void {
    const parsed = progressionStateSchema.parse(rawState);
    const nextQuests: Record<string, QuestProgress> = {};
    for (const [id, q] of Object.entries(parsed.quests)) {
      nextQuests[id] = { ...q };
    }
    for (const def of this.questDefs.values()) {
      if (!(def.id in nextQuests)) {
        nextQuests[def.id] = {
          questId: def.id,
          periodKey: computeQuestPeriodKey(def, this.clock.nowMs()),
          progress: 0,
          completedAtMs: null,
          claimedAtMs: null,
        };
      }
    }

    const nextAchievements: Record<string, AchievementProgress> = {};
    for (const [id, a] of Object.entries(parsed.achievements)) {
      nextAchievements[id] = { ...a };
    }
    for (const def of this.achievementDefs.values()) {
      if (!(def.id in nextAchievements)) {
        nextAchievements[def.id] = {
          achievementId: def.id,
          progress: 0,
          unlockedAtMs: null,
          claimedAtMs: null,
        };
      }
    }

    const nextTracks: Record<string, TrackProgress> = {};
    for (const [id, t] of Object.entries(parsed.tracks)) {
      nextTracks[id] = {
        ...t,
        claimedFreeTiers: [...t.claimedFreeTiers],
        claimedPremiumTiers: [...t.claimedPremiumTiers],
      };
    }
    for (const def of this.trackDefs.values()) {
      if (!(def.id in nextTracks)) {
        nextTracks[def.id] = {
          trackId: def.id,
          xp: 0,
          premiumUnlocked: false,
          claimedFreeTiers: [],
          claimedPremiumTiers: [],
        };
      }
    }

    this.quests = nextQuests;
    this.achievements = nextAchievements;
    this.tracks = nextTracks;

    if (!options.preserveDirty) {
      this.dirty = false;
    }
    if (!options.silent) {
      this.emit({ kind: 'restored' });
    }
  }

  dispose(): void {
    this.listeners.clear();
  }

  private resolveServices(
    override?: RewardTargetServices,
  ): RewardTargetServices {
    return {
      economy: override?.economy ?? this.defaultServices.economy,
      inventory: override?.inventory ?? this.defaultServices.inventory,
      profile: override?.profile ?? this.defaultServices.profile,
    };
  }

  private emit(event: ProgressionChangeEvent): void {
    for (const listener of Array.from(this.listeners)) {
      listener(event);
    }
  }
}
