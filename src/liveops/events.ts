/**
 * Live Event Schedule Service supporting fixed UTC windows and recurring
 * (`daily` / `weekly` / `monthly`) schedules with `upcoming -> active -> grace -> ended`
 * lifecycle transitions, active gameplay/economy modifiers, config/flag
 * overrides, and idempotent milestone reward claiming (`brought/liveops`).
 */

import {
  SystemLiveOpsClock,
  getUtcDayBounds,
  getUtcMonthBounds,
  getUtcWeekBounds,
  type LiveOpsClock,
  type UtcPeriodBounds,
} from './clock';
import {
  applyRewardBundleAtomic,
  type AppliedRewardSummary,
  type RewardTargetServices,
} from './rewards';
import {
  eventScheduleStateSchema,
  liveEventDefSchema,
  type EventScheduleState,
  type JsonValue,
  type LiveEventDef,
  type LiveEventOccurrenceState,
  type LiveEventSchedule,
  type LiveEventStatus,
  type RewardBundle,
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

export type LiveEventModifierValue = string | number | boolean;

export interface LiveEventRuntimeState {
  readonly eventId: string;
  readonly name: string;
  readonly status: LiveEventStatus;
  readonly occurrenceId: string;
  readonly windowStartAtMs: number;
  readonly windowEndAtMs: number;
  readonly graceEndAtMs: number;
  readonly remainingMs: number;
  readonly progress: number;
  readonly claimedMilestones: readonly string[];
  readonly modifiers: Readonly<Record<string, LiveEventModifierValue>>;
}

export interface LiveEventTransition {
  readonly eventId: string;
  readonly previousStatus: LiveEventStatus;
  readonly currentStatus: LiveEventStatus;
  readonly previousOccurrenceId: string;
  readonly currentOccurrenceId: string;
  readonly occurrenceChanged: boolean;
  readonly atMs: number;
  readonly state: LiveEventRuntimeState;
}

export type ClaimMilestoneErrorCode =
  | 'UNKNOWN_EVENT'
  | 'MILESTONE_NOT_FOUND'
  | 'EVENT_NOT_CLAIMABLE'
  | 'MILESTONE_NOT_REACHED'
  | 'REWARD_FAILED';

export type ClaimMilestoneResult =
  | {
      readonly ok: true;
      readonly eventId: string;
      readonly milestoneId: string;
      readonly occurrenceId: string;
      readonly alreadyClaimed: boolean;
      readonly reward: RewardBundle;
      readonly applied?: AppliedRewardSummary;
    }
  | {
      readonly ok: false;
      readonly code: ClaimMilestoneErrorCode;
      readonly message: string;
    };

export interface RecordEventProgressResult {
  readonly ok: boolean;
  readonly eventId: string;
  readonly occurrenceId?: string;
  readonly progress?: number;
  readonly reason?: string;
}

export interface EventScheduleServiceOptions {
  readonly events?: readonly LiveEventDef[];
  readonly clock?: LiveOpsClock;
  readonly services?: RewardTargetServices;
  readonly logger?: LiveOpsLoggerLike;
}

interface EvaluatedWindow {
  readonly status: LiveEventStatus;
  readonly occurrenceId: string;
  readonly windowStartAtMs: number;
  readonly windowEndAtMs: number;
  readonly graceEndAtMs: number;
  readonly remainingMs: number;
}

function getRecurringPeriodBounds(
  schedule: Extract<LiveEventSchedule, { kind: 'recurring' }>,
  atMs: number,
): UtcPeriodBounds {
  switch (schedule.cadence) {
    case 'daily':
      return getUtcDayBounds(atMs);
    case 'weekly':
      return getUtcWeekBounds(atMs, schedule.weekStartsOn ?? 1);
    case 'monthly':
      return getUtcMonthBounds(atMs);
  }
}

function computeRecurringWindow(
  schedule: Extract<LiveEventSchedule, { kind: 'recurring' }>,
  bounds: UtcPeriodBounds,
): {
  readonly occurrenceId: string;
  readonly windowStartAtMs: number;
  readonly windowEndAtMs: number;
  readonly graceEndAtMs: number;
} {
  const startOffsetMs = schedule.startOffsetMs ?? 0;
  const graceDurationMs = schedule.graceDurationMs ?? 0;
  const windowStartAtMs = bounds.startMs + startOffsetMs;

  let windowEndAtMs: number;
  if (schedule.activeDurationMs !== undefined) {
    windowEndAtMs = windowStartAtMs + schedule.activeDurationMs;
  } else {
    windowEndAtMs = Math.max(windowStartAtMs, bounds.endMs - graceDurationMs);
  }

  if (
    schedule.scheduleEndAtMs !== undefined &&
    windowEndAtMs > schedule.scheduleEndAtMs
  ) {
    windowEndAtMs = Math.max(windowStartAtMs, schedule.scheduleEndAtMs);
  }

  const graceEndAtMs = windowEndAtMs + graceDurationMs;
  return {
    occurrenceId: bounds.key,
    windowStartAtMs,
    windowEndAtMs,
    graceEndAtMs,
  };
}

function evaluateEventSchedule(
  schedule: LiveEventSchedule,
  nowMs: number,
): EvaluatedWindow {
  if (schedule.kind === 'fixed') {
    const graceDurationMs = schedule.graceDurationMs ?? 0;
    const graceEndAtMs = schedule.endAtMs + graceDurationMs;

    if (nowMs < schedule.startAtMs) {
      return {
        status: 'upcoming',
        occurrenceId: 'fixed',
        windowStartAtMs: schedule.startAtMs,
        windowEndAtMs: schedule.endAtMs,
        graceEndAtMs,
        remainingMs: schedule.startAtMs - nowMs,
      };
    }
    if (nowMs < schedule.endAtMs) {
      return {
        status: 'active',
        occurrenceId: 'fixed',
        windowStartAtMs: schedule.startAtMs,
        windowEndAtMs: schedule.endAtMs,
        graceEndAtMs,
        remainingMs: schedule.endAtMs - nowMs,
      };
    }
    if (nowMs < graceEndAtMs) {
      return {
        status: 'grace',
        occurrenceId: 'fixed',
        windowStartAtMs: schedule.startAtMs,
        windowEndAtMs: schedule.endAtMs,
        graceEndAtMs,
        remainingMs: graceEndAtMs - nowMs,
      };
    }
    return {
      status: 'ended',
      occurrenceId: 'fixed',
      windowStartAtMs: schedule.startAtMs,
      windowEndAtMs: schedule.endAtMs,
      graceEndAtMs,
      remainingMs: 0,
    };
  }

  // Recurring UTC schedule
  if (
    schedule.scheduleStartAtMs !== undefined &&
    nowMs < schedule.scheduleStartAtMs
  ) {
    const firstBounds = getRecurringPeriodBounds(
      schedule,
      schedule.scheduleStartAtMs,
    );
    const firstWin = computeRecurringWindow(schedule, firstBounds);
    const effectiveStart = Math.max(
      firstWin.windowStartAtMs,
      schedule.scheduleStartAtMs,
    );
    return {
      status: 'upcoming',
      occurrenceId: firstWin.occurrenceId,
      windowStartAtMs: effectiveStart,
      windowEndAtMs: firstWin.windowEndAtMs,
      graceEndAtMs: firstWin.graceEndAtMs,
      remainingMs: Math.max(0, effectiveStart - nowMs),
    };
  }

  const graceDurationMs = schedule.graceDurationMs ?? 0;
  if (
    schedule.scheduleEndAtMs !== undefined &&
    nowMs >= schedule.scheduleEndAtMs + graceDurationMs
  ) {
    const lastBounds = getRecurringPeriodBounds(
      schedule,
      Math.max(0, schedule.scheduleEndAtMs - 1),
    );
    const lastWin = computeRecurringWindow(schedule, lastBounds);
    return {
      status: 'ended',
      occurrenceId: lastWin.occurrenceId,
      windowStartAtMs: lastWin.windowStartAtMs,
      windowEndAtMs: lastWin.windowEndAtMs,
      graceEndAtMs: lastWin.graceEndAtMs,
      remainingMs: 0,
    };
  }

  const currentBounds = getRecurringPeriodBounds(schedule, nowMs);

  // If scheduleEndAtMs fell at or before the start of this period, evaluate the
  // final occurrence prior to scheduleEndAtMs so its grace period retains the
  // right occurrenceId and progress.
  if (
    schedule.scheduleEndAtMs !== undefined &&
    currentBounds.startMs >= schedule.scheduleEndAtMs
  ) {
    const finalBounds = getRecurringPeriodBounds(
      schedule,
      Math.max(0, schedule.scheduleEndAtMs - 1),
    );
    const finalWin = computeRecurringWindow(schedule, finalBounds);
    if (nowMs < finalWin.graceEndAtMs) {
      return {
        status: 'grace',
        occurrenceId: finalWin.occurrenceId,
        windowStartAtMs: finalWin.windowStartAtMs,
        windowEndAtMs: finalWin.windowEndAtMs,
        graceEndAtMs: finalWin.graceEndAtMs,
        remainingMs: finalWin.graceEndAtMs - nowMs,
      };
    }
    return {
      status: 'ended',
      occurrenceId: finalWin.occurrenceId,
      windowStartAtMs: finalWin.windowStartAtMs,
      windowEndAtMs: finalWin.windowEndAtMs,
      graceEndAtMs: finalWin.graceEndAtMs,
      remainingMs: 0,
    };
  }

  const currentWin = computeRecurringWindow(schedule, currentBounds);

  // If current period hasn't opened yet, check whether the previous period is still in active/grace.
  if (nowMs < currentWin.windowStartAtMs && currentBounds.startMs > 0) {
    const prevBounds = getRecurringPeriodBounds(
      schedule,
      currentBounds.startMs - 1,
    );
    const prevWin = computeRecurringWindow(schedule, prevBounds);
    const prevAllowed =
      schedule.scheduleStartAtMs === undefined ||
      prevWin.windowEndAtMs > schedule.scheduleStartAtMs;
    if (prevAllowed && nowMs >= prevWin.windowStartAtMs && nowMs < prevWin.windowEndAtMs) {
      return {
        status: 'active',
        occurrenceId: prevWin.occurrenceId,
        windowStartAtMs: prevWin.windowStartAtMs,
        windowEndAtMs: prevWin.windowEndAtMs,
        graceEndAtMs: prevWin.graceEndAtMs,
        remainingMs: prevWin.windowEndAtMs - nowMs,
      };
    }
    if (prevAllowed && nowMs >= prevWin.windowEndAtMs && nowMs < prevWin.graceEndAtMs) {
      return {
        status: 'grace',
        occurrenceId: prevWin.occurrenceId,
        windowStartAtMs: prevWin.windowStartAtMs,
        windowEndAtMs: prevWin.windowEndAtMs,
        graceEndAtMs: prevWin.graceEndAtMs,
        remainingMs: prevWin.graceEndAtMs - nowMs,
      };
    }
  }

  if (nowMs < currentWin.windowStartAtMs) {
    return {
      status: 'upcoming',
      occurrenceId: currentWin.occurrenceId,
      windowStartAtMs: currentWin.windowStartAtMs,
      windowEndAtMs: currentWin.windowEndAtMs,
      graceEndAtMs: currentWin.graceEndAtMs,
      remainingMs: currentWin.windowStartAtMs - nowMs,
    };
  }

  if (nowMs < currentWin.windowEndAtMs) {
    return {
      status: 'active',
      occurrenceId: currentWin.occurrenceId,
      windowStartAtMs: currentWin.windowStartAtMs,
      windowEndAtMs: currentWin.windowEndAtMs,
      graceEndAtMs: currentWin.graceEndAtMs,
      remainingMs: currentWin.windowEndAtMs - nowMs,
    };
  }

  if (nowMs < currentWin.graceEndAtMs) {
    return {
      status: 'grace',
      occurrenceId: currentWin.occurrenceId,
      windowStartAtMs: currentWin.windowStartAtMs,
      windowEndAtMs: currentWin.windowEndAtMs,
      graceEndAtMs: currentWin.graceEndAtMs,
      remainingMs: currentWin.graceEndAtMs - nowMs,
    };
  }

  return {
    status: 'ended',
    occurrenceId: currentWin.occurrenceId,
    windowStartAtMs: currentWin.windowStartAtMs,
    windowEndAtMs: currentWin.windowEndAtMs,
    graceEndAtMs: currentWin.graceEndAtMs,
    remainingMs: 0,
  };
}

export class EventScheduleService {
  private readonly clock: LiveOpsClock;
  private readonly defaultServices: RewardTargetServices;
  private readonly logger: LiveOpsLoggerLike;
  private readonly definitions = new Map<string, LiveEventDef>();
  private readonly transitionListeners = new Set<
    (transition: LiveEventTransition) => void
  >();

  private occurrenceStates: Record<string, LiveEventOccurrenceState> = {};
  private dirty = false;

  constructor(options: EventScheduleServiceOptions = {}) {
    this.clock = options.clock ?? new SystemLiveOpsClock();
    this.defaultServices = options.services ?? {};
    this.logger = childLiveOpsLogger(options.logger, 'liveops.events');

    for (const def of options.events ?? []) {
      this.registerEvent(def);
    }
  }

  registerEvent(def: LiveEventDef): void {
    const parsed = liveEventDefSchema.parse(def);
    if (
      parsed.schedule.kind === 'fixed' &&
      parsed.schedule.endAtMs <= parsed.schedule.startAtMs
    ) {
      throw new RangeError(
        `Fixed event "${parsed.id}" must have endAtMs > startAtMs.`,
      );
    }
    this.definitions.set(parsed.id, clonePlainJson(parsed, 'liveEventDef'));

    if (!(parsed.id in this.occurrenceStates)) {
      const evaluated = evaluateEventSchedule(
        parsed.schedule,
        this.clock.nowMs(),
      );
      this.occurrenceStates[parsed.id] = {
        occurrenceId: evaluated.occurrenceId,
        progress: 0,
        claimedMilestones: [],
        lastKnownStatus: evaluated.status,
      };
    }
  }

  getEventDef(eventId: string): LiveEventDef | undefined {
    const def = this.definitions.get(eventId);
    return def !== undefined ? clonePlainJson(def, 'liveEventDef') : undefined;
  }

  listEventDefs(): readonly LiveEventDef[] {
    return this.getSortedDefinitions().map((def) =>
      clonePlainJson(def, 'liveEventDef'),
    );
  }

  getEventState(eventId: string): LiveEventRuntimeState {
    assertNonEmptyId(eventId, 'eventId');
    const def = this.definitions.get(eventId);
    if (def === undefined) {
      throw new Error(`Unknown live event "${eventId}".`);
    }
    const evaluated = evaluateEventSchedule(def.schedule, this.clock.nowMs());
    const stored = this.occurrenceStates[eventId];
    const matchesOccurrence =
      stored !== undefined && stored.occurrenceId === evaluated.occurrenceId;

    return {
      eventId: def.id,
      name: def.name,
      status: evaluated.status,
      occurrenceId: evaluated.occurrenceId,
      windowStartAtMs: evaluated.windowStartAtMs,
      windowEndAtMs: evaluated.windowEndAtMs,
      graceEndAtMs: evaluated.graceEndAtMs,
      remainingMs: evaluated.remainingMs,
      progress: matchesOccurrence ? stored.progress : 0,
      claimedMilestones: matchesOccurrence ? [...stored.claimedMilestones] : [],
      modifiers: { ...def.modifiers },
    };
  }

  getEventsInStatus(status: LiveEventStatus): readonly LiveEventRuntimeState[] {
    const states: LiveEventRuntimeState[] = [];
    for (const def of this.getSortedDefinitions()) {
      const state = this.getEventState(def.id);
      if (state.status === status) {
        states.push(state);
      }
    }
    return states;
  }

  getActiveEvents(): readonly LiveEventRuntimeState[] {
    return this.getEventsInStatus('active');
  }

  /**
   * Returns merged gameplay/economy modifiers across all currently `'active'`
   * events in deterministic `(priority ascending, id ascending)` order.
   */
  getActiveModifiers(): Readonly<Record<string, LiveEventModifierValue>> {
    const merged: Record<string, LiveEventModifierValue> = {};
    for (const def of this.getSortedDefinitions()) {
      const state = this.getEventState(def.id);
      if (state.status !== 'active' || def.modifiers === undefined) {
        continue;
      }
      for (const [key, value] of Object.entries(def.modifiers)) {
        const mode = def.modifierCombine?.[key] ?? 'override';
        const existing = merged[key];
        if (
          mode === 'add' &&
          typeof existing === 'number' &&
          typeof value === 'number'
        ) {
          merged[key] = existing + value;
        } else if (
          mode === 'multiply' &&
          typeof existing === 'number' &&
          typeof value === 'number'
        ) {
          merged[key] = existing * value;
        } else {
          merged[key] = value;
        }
      }
    }
    return merged;
  }

  /**
   * Returns merged remote-config value overrides across all currently `'active'`
   * events in priority order.
   */
  getActiveConfigOverrides(): Readonly<Record<string, JsonValue>> {
    const merged: Record<string, JsonValue> = {};
    for (const def of this.getSortedDefinitions()) {
      const state = this.getEventState(def.id);
      if (state.status !== 'active' || def.configOverrides === undefined) {
        continue;
      }
      for (const [key, value] of Object.entries(def.configOverrides)) {
        merged[key] = clonePlainJson(value, `eventConfigOverride.${key}`);
      }
    }
    return merged;
  }

  /**
   * Returns merged feature-flag overrides across all currently `'active'`
   * events in priority order.
   */
  getActiveFlagOverrides(): Readonly<Record<string, boolean>> {
    const merged: Record<string, boolean> = {};
    for (const def of this.getSortedDefinitions()) {
      const state = this.getEventState(def.id);
      if (state.status !== 'active' || def.flagOverrides === undefined) {
        continue;
      }
      for (const [key, value] of Object.entries(def.flagOverrides)) {
        merged[key] = value;
      }
    }
    return merged;
  }

  getEventProgress(eventId: string): number {
    return this.getEventState(eventId).progress;
  }

  recordEventProgress(
    eventId: string,
    delta: number,
  ): RecordEventProgressResult {
    assertNonEmptyId(eventId, 'eventId');
    assertSafePositiveInt(delta, 'event progress delta');

    const def = this.definitions.get(eventId);
    if (def === undefined) {
      return { ok: false, eventId, reason: `Unknown live event "${eventId}".` };
    }
    const evaluated = evaluateEventSchedule(def.schedule, this.clock.nowMs());
    if (evaluated.status !== 'active') {
      return {
        ok: false,
        eventId,
        occurrenceId: evaluated.occurrenceId,
        reason: `Event "${eventId}" is "${evaluated.status}", not "active".`,
      };
    }

    const current = this.ensureOccurrenceState(eventId, evaluated);
    const nextProgress =
      current.progress > Number.MAX_SAFE_INTEGER - delta
        ? Number.MAX_SAFE_INTEGER
        : current.progress + delta;

    this.occurrenceStates[eventId] = {
      ...current,
      progress: nextProgress,
      lastKnownStatus: evaluated.status,
    };
    this.dirty = true;

    return {
      ok: true,
      eventId,
      occurrenceId: evaluated.occurrenceId,
      progress: nextProgress,
    };
  }

  /**
   * Idempotently claims a milestone reward for an event.
   * Claims are permitted during both `'active'` and `'grace'` windows.
   */
  claimMilestone(
    eventId: string,
    milestoneId: string,
    services?: RewardTargetServices,
  ): ClaimMilestoneResult {
    assertNonEmptyId(eventId, 'eventId');
    assertNonEmptyId(milestoneId, 'milestoneId');

    const def = this.definitions.get(eventId);
    if (def === undefined) {
      return {
        ok: false,
        code: 'UNKNOWN_EVENT',
        message: `Unknown live event "${eventId}".`,
      };
    }

    const milestone = def.milestones?.find((m) => m.id === milestoneId);
    if (milestone === undefined) {
      return {
        ok: false,
        code: 'MILESTONE_NOT_FOUND',
        message: `Milestone "${milestoneId}" not found on event "${eventId}".`,
      };
    }

    const evaluated = evaluateEventSchedule(def.schedule, this.clock.nowMs());
    if (evaluated.status !== 'active' && evaluated.status !== 'grace') {
      return {
        ok: false,
        code: 'EVENT_NOT_CLAIMABLE',
        message: `Event "${eventId}" is "${evaluated.status}"; milestones can only be claimed while "active" or "grace".`,
      };
    }

    const state = this.ensureOccurrenceState(eventId, evaluated);
    if (state.claimedMilestones.includes(milestoneId)) {
      return {
        ok: true,
        eventId,
        milestoneId,
        occurrenceId: evaluated.occurrenceId,
        alreadyClaimed: true,
        reward: clonePlainJson(milestone.reward, 'milestoneReward'),
      };
    }

    if (state.progress < milestone.threshold) {
      return {
        ok: false,
        code: 'MILESTONE_NOT_REACHED',
        message: `Event "${eventId}" progress ${String(state.progress)} < milestone threshold ${String(milestone.threshold)}.`,
      };
    }

    const targetServices: RewardTargetServices = {
      economy: services?.economy ?? this.defaultServices.economy,
      inventory: services?.inventory ?? this.defaultServices.inventory,
      profile: services?.profile ?? this.defaultServices.profile,
    };

    const applied = applyRewardBundleAtomic(milestone.reward, {
      ...targetServices,
      txId: `event:${eventId}:${evaluated.occurrenceId}:milestone:${milestoneId}`,
      reason: `event_milestone:${eventId}:${milestoneId}`,
    });

    if (!applied.ok) {
      return {
        ok: false,
        code: 'REWARD_FAILED',
        message: applied.message,
      };
    }

    this.occurrenceStates[eventId] = {
      ...state,
      claimedMilestones: [...state.claimedMilestones, milestoneId],
      lastKnownStatus: evaluated.status,
    };
    this.dirty = true;

    this.logger.info('Live event milestone claimed', {
      eventId,
      milestoneId,
      occurrenceId: evaluated.occurrenceId,
    });

    return {
      ok: true,
      eventId,
      milestoneId,
      occurrenceId: evaluated.occurrenceId,
      alreadyClaimed: false,
      reward: clonePlainJson(milestone.reward, 'milestoneReward'),
      applied: applied.applied,
    };
  }

  /**
   * Evaluates all event schedules against `clock.nowMs()`, resets recurring
   * occurrences on rollover, and emits lifecycle transition callbacks.
   */
  tick(): readonly LiveEventTransition[] {
    const now = this.clock.nowMs();
    const transitions: LiveEventTransition[] = [];

    for (const def of this.getSortedDefinitions()) {
      const evaluated = evaluateEventSchedule(def.schedule, now);
      const prev = this.occurrenceStates[def.id];
      const previousOccurrenceId = prev?.occurrenceId ?? evaluated.occurrenceId;
      const previousStatus = prev?.lastKnownStatus ?? evaluated.status;
      const occurrenceChanged = previousOccurrenceId !== evaluated.occurrenceId;
      const statusChanged = previousStatus !== evaluated.status;

      if (occurrenceChanged) {
        this.occurrenceStates[def.id] = {
          occurrenceId: evaluated.occurrenceId,
          progress: 0,
          claimedMilestones: [],
          lastKnownStatus: evaluated.status,
        };
        this.dirty = true;
      } else if (prev === undefined || statusChanged) {
        this.occurrenceStates[def.id] = {
          occurrenceId: evaluated.occurrenceId,
          progress: prev?.progress ?? 0,
          claimedMilestones: prev ? [...prev.claimedMilestones] : [],
          lastKnownStatus: evaluated.status,
        };
        if (statusChanged) {
          this.dirty = true;
        }
      }

      if (statusChanged || occurrenceChanged) {
        const runtimeState = this.getEventState(def.id);
        const transition: LiveEventTransition = {
          eventId: def.id,
          previousStatus,
          currentStatus: evaluated.status,
          previousOccurrenceId,
          currentOccurrenceId: evaluated.occurrenceId,
          occurrenceChanged,
          atMs: now,
          state: runtimeState,
        };
        transitions.push(transition);
        this.logger.info('Live event transition', {
          eventId: def.id,
          from: previousStatus,
          to: evaluated.status,
          occurrenceId: evaluated.occurrenceId,
        });
        for (const listener of Array.from(this.transitionListeners)) {
          listener(transition);
        }
      }
    }

    return transitions;
  }

  onTransition(
    listener: (transition: LiveEventTransition) => void,
  ): () => void {
    this.transitionListeners.add(listener);
    return () => {
      this.transitionListeners.delete(listener);
    };
  }

  isDirty(): boolean {
    return this.dirty;
  }

  markClean(): void {
    this.dirty = false;
  }

  snapshot(): EventScheduleState {
    const events: Record<string, LiveEventOccurrenceState> = {};
    for (const [id, state] of Object.entries(this.occurrenceStates)) {
      events[id] = {
        occurrenceId: state.occurrenceId,
        progress: state.progress,
        claimedMilestones: [...state.claimedMilestones],
        ...(state.lastKnownStatus !== undefined
          ? { lastKnownStatus: state.lastKnownStatus }
          : {}),
      };
    }
    return { events };
  }

  restore(
    rawState: EventScheduleState,
    options: { readonly preserveDirty?: boolean } = {},
  ): void {
    const parsed = eventScheduleStateSchema.parse(rawState);
    const next: Record<string, LiveEventOccurrenceState> = {};
    for (const [id, state] of Object.entries(parsed.events)) {
      next[id] = {
        occurrenceId: state.occurrenceId,
        progress: state.progress,
        claimedMilestones: [...state.claimedMilestones],
        ...(state.lastKnownStatus !== undefined
          ? { lastKnownStatus: state.lastKnownStatus }
          : {}),
      };
    }
    for (const def of this.definitions.values()) {
      if (!(def.id in next)) {
        const evaluated = evaluateEventSchedule(
          def.schedule,
          this.clock.nowMs(),
        );
        next[def.id] = {
          occurrenceId: evaluated.occurrenceId,
          progress: 0,
          claimedMilestones: [],
          lastKnownStatus: evaluated.status,
        };
      }
    }
    this.occurrenceStates = next;
    if (!options.preserveDirty) {
      this.dirty = false;
    }
  }

  dispose(): void {
    this.transitionListeners.clear();
  }

  private ensureOccurrenceState(
    eventId: string,
    evaluated: EvaluatedWindow,
  ): LiveEventOccurrenceState {
    const existing = this.occurrenceStates[eventId];
    if (existing !== undefined && existing.occurrenceId === evaluated.occurrenceId) {
      return existing;
    }
    const fresh: LiveEventOccurrenceState = {
      occurrenceId: evaluated.occurrenceId,
      progress: 0,
      claimedMilestones: [],
      lastKnownStatus: evaluated.status,
    };
    this.occurrenceStates[eventId] = fresh;
    return fresh;
  }

  private getSortedDefinitions(): LiveEventDef[] {
    return [...this.definitions.values()].sort((a, b) => {
      const pa = a.priority ?? 0;
      const pb = b.priority ?? 0;
      if (pa !== pb) {
        return pa - pb;
      }
      return a.id.localeCompare(b.id);
    });
  }
}
