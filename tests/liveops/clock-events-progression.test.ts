import { describe, expect, it } from 'vitest';

import {
  EconomyService,
  EventScheduleService,
  FakeLiveOpsClock,
  InventoryService,
  MS_PER_DAY,
  MS_PER_HOUR,
  ProfileService,
  ProgressionService,
  SystemLiveOpsClock,
  getUtcDayBounds,
  getUtcMonthBounds,
  getUtcWeekBounds,
  type LiveEventTransition,
} from '../../src/liveops/index';

describe('FakeLiveOpsClock & UTC schedule boundaries', () => {
  it('advances deterministically and rejects invalid deltas', () => {
    const clock = new FakeLiveOpsClock('2026-03-01T00:00:00.000Z');
    expect(clock.nowIso()).toBe('2026-03-01T00:00:00.000Z');

    clock.advanceMs(500);
    expect(clock.nowIso()).toBe('2026-03-01T00:00:00.500Z');
    clock.advanceSeconds(59.5);
    expect(clock.nowIso()).toBe('2026-03-01T00:01:00.000Z');
    clock.advanceMinutes(59);
    expect(clock.nowIso()).toBe('2026-03-01T01:00:00.000Z');
    clock.advanceHours(23);
    expect(clock.nowIso()).toBe('2026-03-02T00:00:00.000Z');
    clock.advanceDays(6);
    expect(clock.nowIso()).toBe('2026-03-08T00:00:00.000Z');

    clock.setNowMs(Date.UTC(2026, 5, 15, 12, 30, 0));
    expect(clock.nowIso()).toBe('2026-06-15T12:30:00.000Z');

    expect(() => clock.advanceMs(-1)).toThrow(RangeError);
    expect(() => clock.advanceHours(Number.NaN)).toThrow(RangeError);
    expect(() => clock.advanceDays(Number.POSITIVE_INFINITY)).toThrow(RangeError);
    expect(() => clock.setNowMs(1.5)).toThrow(RangeError);

    const sys = new SystemLiveOpsClock();
    expect(Number.isSafeInteger(sys.nowMs())).toBe(true);
    expect(sys.nowMs()).toBeGreaterThan(0);
  });

  it('computes accurate UTC day, ISO week, and leap-year month boundaries', () => {
    const day = getUtcDayBounds(Date.UTC(2026, 0, 15, 23, 59, 59));
    expect(day.key).toBe('2026-01-15');
    expect(day.endMs - day.startMs).toBe(MS_PER_DAY);

    // 2026-12-31 is Thursday of ISO week 2026-W53; 2027-01-01 is Friday of 2026-W53; 2027-01-04 is Monday of 2027-W01.
    expect(getUtcWeekBounds(Date.UTC(2026, 11, 31, 12, 0, 0)).key).toBe('2026-W53');
    expect(getUtcWeekBounds(Date.UTC(2027, 0, 1, 12, 0, 0)).key).toBe('2026-W53');
    expect(getUtcWeekBounds(Date.UTC(2027, 0, 4, 0, 0, 0)).key).toBe('2027-W01');

    // Leap year February (29 days) vs non-leap February (28 days)
    const leapFeb = getUtcMonthBounds(Date.UTC(2024, 1, 15));
    expect(leapFeb.key).toBe('2024-02');
    expect((leapFeb.endMs - leapFeb.startMs) / MS_PER_DAY).toBe(29);

    const normalFeb = getUtcMonthBounds(Date.UTC(2026, 1, 15));
    expect(normalFeb.key).toBe('2026-02');
    expect((normalFeb.endMs - normalFeb.startMs) / MS_PER_DAY).toBe(28);
  });
});

describe('EventScheduleService lifecycle, recurring schedules, modifiers & milestones', () => {
  it('transitions a fixed UTC event through upcoming -> active -> grace -> ended and claims milestones idempotently', () => {
    const clock = new FakeLiveOpsClock('2026-05-01T00:00:00.000Z');
    const profile = new ProfileService({ clock });
    const economy = new EconomyService({
      clock,
      currencies: [{ id: 'gold', name: 'Gold' }],
    });
    const inventory = new InventoryService({
      clock,
      catalog: [{ id: 'event-badge', name: 'Badge', stackable: true, maxStack: 5 }],
    });

    const startAtMs = Date.parse('2026-05-01T12:00:00.000Z');
    const endAtMs = Date.parse('2026-05-02T12:00:00.000Z');

    const events = new EventScheduleService({
      clock,
      services: { economy, inventory, profile },
      events: [
        {
          id: 'spring-fest',
          name: 'Spring Festival',
          priority: 10,
          schedule: {
            kind: 'fixed',
            startAtMs,
            endAtMs,
            graceDurationMs: 6 * MS_PER_HOUR,
          },
          modifiers: {
            xpMultiplier: 2,
            dropRateBonus: 0.25,
          },
          milestones: [
            {
              id: 'm1',
              threshold: 100,
              reward: {
                currencies: { gold: 250 },
                items: [{ itemId: 'event-badge', quantity: 1 }],
                xp: 50,
              },
            },
            {
              id: 'm2',
              threshold: 500,
              reward: {
                currencies: { gold: 1000 },
              },
            },
          ],
        },
      ],
    });

    const observed: LiveEventTransition[] = [];
    events.onTransition((t) => observed.push(t));

    // Initially upcoming
    expect(events.getEventState('spring-fest').status).toBe('upcoming');
    expect(events.getActiveEvents()).toHaveLength(0);
    expect(events.getActiveModifiers()).toEqual({});
    expect(events.recordEventProgress('spring-fest', 100).ok).toBe(false);
    expect(events.claimMilestone('spring-fest', 'm1').ok).toBe(false);

    // Advance into active window
    clock.advanceHours(12);
    const t1 = events.tick();
    expect(t1).toHaveLength(1);
    expect(t1[0]!.previousStatus).toBe('upcoming');
    expect(t1[0]!.currentStatus).toBe('active');
    expect(events.getActiveEvents()).toHaveLength(1);
    expect(events.getActiveModifiers()).toEqual({
      xpMultiplier: 2,
      dropRateBonus: 0.25,
    });

    // Record progress during active
    expect(events.recordEventProgress('spring-fest', 60)).toMatchObject({
      ok: true,
      progress: 60,
    });
    expect(events.claimMilestone('spring-fest', 'm1')).toMatchObject({
      ok: false,
      code: 'MILESTONE_NOT_REACHED',
    });
    expect(events.recordEventProgress('spring-fest', 80)).toMatchObject({
      ok: true,
      progress: 140,
    });

    // Advance into grace window (24h later): modifiers stop, progress blocked, claiming still allowed!
    clock.advanceHours(24);
    const t2 = events.tick();
    expect(t2[0]!.previousStatus).toBe('active');
    expect(t2[0]!.currentStatus).toBe('grace');
    expect(events.getActiveEvents()).toHaveLength(0);
    expect(events.getActiveModifiers()).toEqual({});
    expect(events.recordEventProgress('spring-fest', 10).ok).toBe(false);

    const claim1 = events.claimMilestone('spring-fest', 'm1');
    expect(claim1.ok).toBe(true);
    if (claim1.ok) {
      expect(claim1.alreadyClaimed).toBe(false);
    }
    expect(economy.getBalance('gold')).toBe(250);
    expect(inventory.getCount('event-badge')).toBe(1);
    expect(profile.getTotalXp()).toBe(50);

    // Idempotent second claim does not double-grant
    const claimDup = events.claimMilestone('spring-fest', 'm1');
    expect(claimDup.ok).toBe(true);
    if (claimDup.ok) {
      expect(claimDup.alreadyClaimed).toBe(true);
    }
    expect(economy.getBalance('gold')).toBe(250);
    expect(inventory.getCount('event-badge')).toBe(1);

    // Advance past grace into ended: claiming is now closed
    clock.advanceHours(6);
    const t3 = events.tick();
    expect(t3[0]!.previousStatus).toBe('grace');
    expect(t3[0]!.currentStatus).toBe('ended');
    expect(events.claimMilestone('spring-fest', 'm2')).toMatchObject({
      ok: false,
      code: 'EVENT_NOT_CLAIMABLE',
    });

    expect(observed.map((t) => `${t.previousStatus}->${t.currentStatus}`)).toEqual([
      'upcoming->active',
      'active->grace',
      'grace->ended',
    ]);
  });

  it('supports recurring daily, weekly, and monthly schedules with occurrence rollovers and modifier combining', () => {
    // 2026-06-01 is a Monday
    const clock = new FakeLiveOpsClock('2026-06-01T09:00:00.000Z');
    const economy = new EconomyService({
      clock,
      currencies: [{ id: 'gems', name: 'Gems' }],
    });

    const events = new EventScheduleService({
      clock,
      services: { economy },
      events: [
        {
          id: 'daily-rush',
          name: 'Daily Rush',
          priority: 1,
          schedule: {
            kind: 'recurring',
            cadence: 'daily',
            startOffsetMs: 8 * MS_PER_HOUR,
            activeDurationMs: 12 * MS_PER_HOUR,
            graceDurationMs: 2 * MS_PER_HOUR,
          },
          modifiers: { scoreMultiplier: 2, bonusCoins: 10 },
          milestones: [
            {
              id: 'daily-m1',
              threshold: 5,
              reward: { currencies: { gems: 10 } },
            },
          ],
        },
        {
          id: 'weekly-arena',
          name: 'Weekly Arena',
          priority: 2,
          schedule: {
            kind: 'recurring',
            cadence: 'weekly',
            activeDurationMs: 5 * MS_PER_DAY,
            graceDurationMs: 1 * MS_PER_DAY,
          },
          modifiers: { scoreMultiplier: 1.5, bonusCoins: 25 },
          modifierCombine: {
            scoreMultiplier: 'multiply',
            bonusCoins: 'add',
          },
        },
        {
          id: 'monthly-harvest',
          name: 'Monthly Harvest',
          priority: 3,
          schedule: {
            kind: 'recurring',
            cadence: 'monthly',
          },
          modifiers: { theme: 'summer' },
        },
      ],
    });

    // At 09:00 Monday: all three are active
    expect(events.getEventState('daily-rush').status).toBe('active');
    expect(events.getEventState('daily-rush').occurrenceId).toBe('2026-06-01');
    expect(events.getEventState('weekly-arena').status).toBe('active');
    expect(events.getEventState('weekly-arena').occurrenceId).toBe('2026-W23');
    expect(events.getEventState('monthly-harvest').status).toBe('active');
    expect(events.getEventState('monthly-harvest').occurrenceId).toBe('2026-06');

    expect(events.getActiveModifiers()).toEqual({
      scoreMultiplier: 3, // 2 * 1.5
      bonusCoins: 35, // 10 + 25
      theme: 'summer',
    });

    // Claim daily milestone on Day 1
    events.recordEventProgress('daily-rush', 5);
    const day1Claim = events.claimMilestone('daily-rush', 'daily-m1');
    expect(day1Claim.ok).toBe(true);
    expect(economy.getBalance('gems')).toBe(10);

    // Move to 20:30 same day -> daily-rush enters grace
    clock.setNowIso('2026-06-01T20:30:00.000Z');
    events.tick();
    expect(events.getEventState('daily-rush').status).toBe('grace');

    // Move to next day 09:00 -> daily-rush rolls over to 2026-06-02 with reset progress & claims!
    clock.setNowIso('2026-06-02T09:00:00.000Z');
    const rollover = events.tick();
    const dailyTransition = rollover.find((t) => t.eventId === 'daily-rush');
    expect(dailyTransition?.occurrenceChanged).toBe(true);
    expect(dailyTransition?.currentOccurrenceId).toBe('2026-06-02');
    expect(events.getEventProgress('daily-rush')).toBe(0);

    // Can earn and claim Day 2 milestone freshly
    events.recordEventProgress('daily-rush', 5);
    const day2Claim = events.claimMilestone('daily-rush', 'daily-m1');
    expect(day2Claim.ok).toBe(true);
    if (day2Claim.ok) {
      expect(day2Claim.alreadyClaimed).toBe(false);
    }
    expect(economy.getBalance('gems')).toBe(20);

    // Move to Saturday (day 5 of week) -> weekly-arena in grace; Sunday -> ended; next Monday -> 2026-W24 active
    clock.setNowIso('2026-06-06T12:00:00.000Z');
    expect(events.getEventState('weekly-arena').status).toBe('grace');
    clock.setNowIso('2026-06-07T12:00:00.000Z');
    expect(events.getEventState('weekly-arena').status).toBe('ended');
    clock.setNowIso('2026-06-08T01:00:00.000Z');
    expect(events.getEventState('weekly-arena').status).toBe('active');
    expect(events.getEventState('weekly-arena').occurrenceId).toBe('2026-W24');

    // Move to July -> monthly-harvest rolls to 2026-07
    clock.setNowIso('2026-07-01T00:00:00.000Z');
    expect(events.getEventState('monthly-harvest').occurrenceId).toBe('2026-07');
  });

  it('preserves final occurrenceId during grace period after recurring scheduleEndAtMs', () => {
    const clock = new FakeLiveOpsClock('2026-06-04T12:00:00.000Z');
    const economy = new EconomyService({
      clock,
      currencies: [{ id: 'gold', name: 'Gold' }],
    });
    const events = new EventScheduleService({
      clock,
      services: { economy },
      events: [
        {
          id: 'limited-daily',
          name: 'Limited Daily',
          schedule: {
            kind: 'recurring',
            cadence: 'daily',
            activeDurationMs: 24 * MS_PER_HOUR,
            graceDurationMs: 2 * MS_PER_HOUR,
            scheduleStartAtMs: Date.parse('2026-06-05T00:00:00.000Z'),
            scheduleEndAtMs: Date.parse('2026-06-07T00:00:00.000Z'),
          },
          milestones: [
            { id: 'm1', threshold: 10, reward: { currencies: { gold: 50 } } },
          ],
        },
      ],
    });

    expect(events.getEventState('limited-daily').status).toBe('upcoming');

    // Final active day 2026-06-06
    clock.setNowIso('2026-06-06T12:00:00.000Z');
    expect(events.getEventState('limited-daily')).toMatchObject({
      status: 'active',
      occurrenceId: '2026-06-06',
    });
    events.recordEventProgress('limited-daily', 10);

    // 1 hour past scheduleEndAtMs -> still in grace for 2026-06-06 and claimable!
    clock.setNowIso('2026-06-07T01:00:00.000Z');
    expect(events.getEventState('limited-daily')).toMatchObject({
      status: 'grace',
      occurrenceId: '2026-06-06',
      progress: 10,
    });
    expect(events.claimMilestone('limited-daily', 'm1')).toMatchObject({
      ok: true,
      occurrenceId: '2026-06-06',
      alreadyClaimed: false,
    });
    expect(economy.getBalance('gold')).toBe(50);

    // 2 hours past scheduleEndAtMs -> ended
    clock.setNowIso('2026-06-07T02:00:00.000Z');
    expect(events.getEventState('limited-daily').status).toBe('ended');
  });
});

describe('ProgressionService quests, rollover resets, achievements & battle-pass tracks', () => {
  it('tracks metrics, resets daily/weekly quests on UTC rollover, claims rewards idempotently, and progresses tracks', () => {
    // Monday 2026-06-01
    const clock = new FakeLiveOpsClock('2026-06-01T10:00:00.000Z');
    const profile = new ProfileService({ clock });
    const economy = new EconomyService({
      clock,
      currencies: [{ id: 'gold', name: 'Gold' }],
    });
    const inventory = new InventoryService({
      clock,
      catalog: [
        { id: 'crate', name: 'Supply Crate', stackable: true, maxStack: 20 },
        { id: 'crown', name: 'Season Crown', stackable: false, maxStack: 1 },
      ],
    });

    const progression = new ProgressionService({
      clock,
      services: { profile, economy, inventory },
      quests: [
        {
          id: 'daily-kills',
          title: 'Defeat 10 enemies',
          cadence: 'daily',
          metric: 'enemies_defeated',
          target: 10,
          reward: { currencies: { gold: 100 }, xp: 50 },
        },
        {
          id: 'weekly-runs',
          title: 'Complete 3 runs',
          cadence: 'weekly',
          metric: 'runs_completed',
          target: 3,
          reward: { items: [{ itemId: 'crate', quantity: 2 }] },
        },
        {
          id: 'lifetime-combo',
          title: 'Reach 50 combo',
          cadence: 'lifetime',
          metric: 'best_combo',
          target: 50,
          mode: 'max',
          reward: { currencies: { gold: 500 } },
        },
      ],
      achievements: [
        {
          id: 'ach-slayer',
          title: 'Slayer',
          metric: 'enemies_defeated',
          target: 20,
          reward: { unlocks: ['title-slayer'], currencies: { gold: 300 } },
        },
      ],
      tracks: [
        {
          id: 'season-1',
          name: 'Season 1 Pass',
          seasonId: 's1',
          xpMetric: 'pass_xp',
          premiumEntitlementId: 'ent-season-1-premium',
          tiers: [
            {
              tier: 1,
              requiredXp: 100,
              freeReward: { currencies: { gold: 150 } },
              premiumReward: { items: [{ itemId: 'crate', quantity: 1 }] },
            },
            {
              tier: 2,
              requiredXp: 300,
              freeReward: { xp: 100 },
              premiumReward: { items: [{ itemId: 'crown', quantity: 1 }] },
            },
          ],
        },
      ],
    });

    // Progress daily quest & achievement
    const r1 = progression.recordProgress('enemies_defeated', 12);
    expect(r1.newlyCompletedQuestIds).toEqual(['daily-kills']);
    expect(progression.getQuestProgress('daily-kills').progress).toBe(10); // clamped at target
    expect(progression.getAchievementProgress('ach-slayer').progress).toBe(12);

    // Claim daily quest reward idempotently
    const qClaim1 = progression.claimReward('daily-kills');
    expect(qClaim1.ok).toBe(true);
    if (qClaim1.ok) {
      expect(qClaim1.alreadyClaimed).toBe(false);
    }
    expect(economy.getBalance('gold')).toBe(100);
    expect(profile.getTotalXp()).toBe(50);

    const qClaimDup = progression.claimReward('daily-kills');
    expect(qClaimDup.ok).toBe(true);
    if (qClaimDup.ok) {
      expect(qClaimDup.alreadyClaimed).toBe(true);
    }
    expect(economy.getBalance('gold')).toBe(100);

    // High-watermark 'max' mode quest
    progression.recordProgress('best_combo', 30);
    progression.recordProgress('best_combo', 20); // lower than 30 -> stays 30
    expect(progression.getQuestProgress('lifetime-combo').progress).toBe(30);
    progression.recordProgress('best_combo', 55);
    expect(progression.getQuestProgress('lifetime-combo').progress).toBe(50);
    expect(progression.claimReward('lifetime-combo').ok).toBe(true);
    expect(economy.getBalance('gold')).toBe(600);

    // Weekly quest progress on Day 1
    progression.recordProgress('runs_completed', 2);

    // Advance 1 day (Tuesday): daily resets, weekly & lifetime & achievements remain!
    clock.advanceDays(1);
    const resetRes = progression.recordProgress('enemies_defeated', 10);
    expect(resetRes.resetQuestIds).toEqual(['daily-kills']);
    expect(resetRes.newlyCompletedQuestIds).toEqual(['daily-kills']);
    expect(resetRes.newlyUnlockedAchievementIds).toEqual(['ach-slayer']);
    expect(progression.getQuestProgress('weekly-runs').progress).toBe(2);
    expect(progression.getQuestProgress('lifetime-combo').claimedAtMs).not.toBeNull();

    // Claim Day 2 daily quest & newly unlocked achievement
    expect(progression.claimReward('daily-kills').ok).toBe(true);
    expect(progression.claimReward('ach-slayer').ok).toBe(true);
    expect(economy.getBalance('gold')).toBe(1000); // 600 + 100 + 300
    expect(profile.hasUnlock('title-slayer')).toBe(true);

    // Advance to next Monday -> weekly quest resets too!
    clock.advanceDays(6);
    const weeklyResetIds = progression.syncSchedules();
    expect(weeklyResetIds).toContain('weekly-runs');
    expect(progression.getQuestProgress('weekly-runs').progress).toBe(0);

    // Battle-pass track progression & entitlement-gated premium lane
    progression.recordProgress('pass_xp', 350);
    const trackBefore = progression.getTrackProgress('season-1');
    expect(trackBefore.currentTier).toBe(2);
    expect(trackBefore.isPremium).toBe(false);
    expect(trackBefore.claimableFreeTiers).toEqual([1, 2]);
    expect(trackBefore.claimablePremiumTiers).toEqual([]);

    // Premium claim rejected before entitlement
    expect(progression.claimTrackTier('season-1', 1, 'premium')).toMatchObject({
      ok: false,
      code: 'PREMIUM_REQUIRED',
    });

    // Claim free tier 1
    const freeT1 = progression.claimTrackTier('season-1', 1, 'free');
    expect(freeT1.ok).toBe(true);
    expect(economy.getBalance('gold')).toBe(1150);

    // Grant premium entitlement on profile -> unlocks premium lane automatically!
    profile.grantEntitlement('ent-season-1-premium');
    expect(progression.getTrackProgress('season-1').isPremium).toBe(true);

    // Claiming 'all' on tier 1 now claims ONLY the unclaimed premium reward (no double free reward!)
    const premT1 = progression.claimTrackTier('season-1', 1, 'all');
    expect(premT1.ok).toBe(true);
    if (premT1.ok) {
      expect(premT1.claimedLanes).toEqual(['premium']);
    }
    expect(economy.getBalance('gold')).toBe(1150); // unchanged
    expect(inventory.getCount('crate')).toBe(1);

    // Claiming tier 2 'all' claims both free and premium
    const bothT2 = progression.claimTrackTier('season-1', 2, 'all');
    expect(bothT2.ok).toBe(true);
    if (bothT2.ok) {
      expect(bothT2.claimedLanes).toEqual(['free', 'premium']);
    }
    expect(inventory.getCount('crown')).toBe(1);

    // Re-claiming tier 2 is idempotent
    const dupT2 = progression.claimTrackTier('season-1', 2, 'all');
    expect(dupT2.ok).toBe(true);
    if (dupT2.ok) {
      expect(dupT2.alreadyClaimed).toBe(true);
    }
  });

  it('rolls back free lane atomically if premium lane fails during claimTrackTier(..., "all")', () => {
    const clock = new FakeLiveOpsClock('2026-06-01T00:00:00.000Z');
    const economy = new EconomyService({
      clock,
      currencies: [{ id: 'gold', name: 'Gold' }],
    });
    const inventory = new InventoryService({
      clock,
      catalog: [{ id: 'crown', name: 'Crown', stackable: false, maxStack: 1 }],
    });
    // Pre-fill crown so premium reward fails ITEM_LIMIT_EXCEEDED
    inventory.grant('crown', 1);

    const progression = new ProgressionService({
      clock,
      services: { economy, inventory },
      tracks: [
        {
          id: 'pass',
          name: 'Pass',
          tiers: [
            {
              tier: 1,
              requiredXp: 100,
              freeReward: { currencies: { gold: 500 } },
              premiumReward: { items: [{ itemId: 'crown', quantity: 1 }] },
            },
          ],
        },
      ],
    });
    progression.unlockPremiumTrack('pass');
    progression.addTrackXp('pass', 100);

    const failed = progression.claimTrackTier('pass', 1, 'all');
    expect(failed).toMatchObject({ ok: false, code: 'REWARD_FAILED' });
    // Free lane gold was rolled back completely!
    expect(economy.getBalance('gold')).toBe(0);
    expect(progression.getTrackProgress('pass').claimedFreeTiers).toEqual([]);
  });
});
