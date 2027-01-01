import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  Clock,
  Descriptor,
  Inspector,
  Random,
  Schema,
  Snapshot,
  createBroughtClock,
  type SaveSlotEnvelope,
  type SaveStorageService,
} from '../../src/core/index';
import {
  FakeLiveOpsClock,
  createLiveOpsHub,
  createMemoryLiveOpsPersistenceAdapter,
  runLaunchBaseSchema,
  type LiveOpsStateMigration,
  type RunLaunchBase,
  type RunOutcomeBase,
  type UnifiedSaveSystemLike,
} from '../../src/liveops/index';
import {
  createMemoryBackupStore,
  createUnifiedSaveSystem,
  type BackupSaveStore,
} from '../../src/save/index';
import {
  assertDeterministicRun,
  stepFixedTicks,
} from '../../src/testing/index';

const simConfigSchema = z.object({
  baseEnemyGold: z.int().min(1),
  bonusDropChancePercent: z.int().min(0).max(100),
});

/**
 * Builds a real headless deterministic Ritmo ECS game that consumes a frozen
 * `RunLaunchBase` resource and exports a pure plain `RunOutcomeBase` via a
 * Ritmo `Game.Inspector`.
 */
function createHeadlessArcadeSim() {
  const Root = Schema.defineRoot('LiveOpsSimTest');
  const clock = createBroughtClock(60, 'LiveOpsSimTest/Time');

  const LaunchCtx = Descriptor.ConstructedResource(runLaunchBaseSchema)(
    'LiveOpsSimTest/LaunchCtx',
  );
  const Rng = Descriptor.ConstructedResource(Random.codec)('LiveOpsSimTest/Rng');
  const RunStats = Descriptor.ConstructedResource(
    z.object({
      score: z.int().min(0),
      goldEarned: z.int().min(0),
      kills: z.int().min(0),
      bonusGems: z.int().min(0),
    }),
  )('LiveOpsSimTest/RunStats');

  const Game = Schema.bind(
    Schema.fragment({
      resources: {
        Time: clock.Time,
        LaunchCtx,
        Rng,
        RunStats,
      },
    }),
    Root,
  );

  const StepArcade = Game.System(
    'LiveOpsSimTest/StepArcade',
    {
      resources: {
        launch: Game.System.readResource(LaunchCtx),
        rng: Game.System.writeResource(Rng),
        stats: Game.System.writeResource(RunStats),
      },
    },
    ({ resources }) => {
      const launch = resources.launch.get();
      const cur = resources.stats.get();
      const rng = Random.draw(resources.rng);

      const scoreMult =
        typeof launch.eventModifiers.scoreMultiplier === 'number'
          ? launch.eventModifiers.scoreMultiplier
          : 1;
      const weaponBonus = launch.loadout.weapon === 'sword-epic' ? 10 : 0;
      const baseGold =
        typeof launch.configValues.baseEnemyGold === 'number'
          ? launch.configValues.baseEnemyGold
          : 5;
      const doubleLoot = launch.enabledFlags.double_loot === true;

      const hit = rng.integer(1, 5);
      const killed = hit >= 3 ? 1 : 0;
      const gainedScore = Math.trunc((hit * 10 + weaponBonus) * scoreMult);
      const gainedGold = killed * baseGold * (doubleLoot ? 2 : 1);
      const gainedGem = killed === 1 && rng.integer(0, 100) < 20 ? 1 : 0;

      resources.stats.set({
        score: cur.score + gainedScore,
        goldEarned: cur.goldEarned + gainedGold,
        kills: cur.kills + killed,
        bonusGems: cur.bonusGems + gainedGem,
      });
    },
  );

  const ExtractOutcome = Game.Inspector(
    'LiveOpsSimTest/ExtractOutcome',
    {
      resources: {
        time: Game.System.readResource(clock.Time),
        launch: Game.System.readResource(LaunchCtx),
        stats: Game.System.readResource(RunStats),
      },
    },
    ({ resources }): RunOutcomeBase => {
      const time = resources.time.get();
      const launch = resources.launch.get();
      const stats = resources.stats.get();
      return {
        runId: launch.runId,
        completed: true,
        durationTicks: time.step,
        score: stats.score,
        xpEarned: Math.max(10, Math.trunc(stats.score / 50)),
        currencyDeltas: {
          gold: Math.max(1, stats.goldEarned),
          ...(stats.bonusGems > 0 ? { gems: stats.bonusGems } : {}),
        },
        itemGrants: [{ itemId: 'relic-shard', quantity: 2 }],
        itemConsumptions: [{ itemId: 'energy-cell', quantity: 1 }],
        questMetrics: {
          enemies_defeated: Math.max(1, stats.kills),
        },
        eventProgress:
          launch.activeEventIds.length > 0
            ? { [launch.activeEventIds[0]!]: Math.max(1, stats.kills) }
            : {},
        statIncrements: {
          total_kills: stats.kills,
          runs_completed: 1,
        },
        unlocksEarned: stats.score >= 500 ? ['badge-high-scorer'] : [],
      };
    },
  );

  const update = Game.Schedule(
    Clock.system(Game, {
      name: 'LiveOpsSimTest/AdvanceClock',
      resource: clock.Time,
    }),
    StepArcade,
  );

  const createRuntime = (launch: RunLaunchBase) => {
    const made = Game.Runtime.make({
      services: Game.Runtime.services(),
      resources: {
        Time: clock.start(),
        LaunchCtx: launch,
        Rng: Random.seed(launch.seed),
        RunStats: { score: 0, goldEarned: 0, kills: 0, bonusGems: 0 },
      },
    });
    if (!made.ok) {
      throw new Error(`Runtime.make failed: ${JSON.stringify(made.error)}`);
    }
    return made.value;
  };

  return { createRuntime, update, ExtractOutcome };
}

describe('LiveOpsSimBridge end-to-end with headless Ritmo Game.Runtime', () => {
  it('freezes RunLaunchContext, commits RunOutcome idempotently, and replays bit-identically after live events expire', async () => {
    const clock = new FakeLiveOpsClock('2026-08-10T12:00:00.000Z');
    const persistence = createMemoryLiveOpsPersistenceAdapter();
    const logMessages: string[] = [];

    const hub = createLiveOpsHub({
      clock,
      persistence,
      logger: {
        info: (msg) => logMessages.push(msg),
        warn: () => {},
        error: () => {},
      },
      profile: {
        playerId: 'player-hero-01',
        displayName: 'Astra',
        initialUnlocks: ['zone-1'],
      },
      inventory: {
        catalog: [
          {
            id: 'sword-epic',
            name: 'Epic Blade',
            stackable: false,
            maxStack: 1,
            equipSlot: 'weapon',
          },
          {
            id: 'energy-cell',
            name: 'Energy Cell',
            stackable: true,
            maxStack: 10,
          },
          {
            id: 'relic-shard',
            name: 'Relic Shard',
            stackable: true,
            maxStack: 5,
          },
        ],
      },
      economy: {
        currencies: [
          { id: 'gold', name: 'Gold', initialBalance: 100 },
          { id: 'gems', name: 'Gems', initialBalance: 0 },
        ],
      },
      events: {
        events: [
          {
            id: 'summer-blitz',
            name: 'Summer Blitz',
            schedule: {
              kind: 'fixed',
              startAtMs: Date.parse('2026-08-10T00:00:00.000Z'),
              endAtMs: Date.parse('2026-08-11T00:00:00.000Z'),
            },
            modifiers: { scoreMultiplier: 2 },
            flagOverrides: { double_loot: true },
          },
        ],
      },
      progression: {
        quests: [
          {
            id: 'daily-hunt',
            title: 'Defeat 10 enemies',
            cadence: 'daily',
            metric: 'enemies_defeated',
            target: 10,
            reward: { currencies: { gold: 200 } },
          },
        ],
        achievements: [
          {
            id: 'ach-first-blood',
            title: 'First Blood',
            metric: 'enemies_defeated',
            target: 1,
            reward: { currencies: { gems: 5 } },
          },
        ],
      },
      remoteConfig: {
        schema: simConfigSchema,
        defaults: { baseEnemyGold: 10, bonusDropChancePercent: 20 },
        defaultFlags: { double_loot: false },
      },
    });

    hub.inventory.grant('sword-epic', 1);
    hub.inventory.equip('sword-epic');
    hub.inventory.grant('energy-cell', 3);

    // Rejects non-JSON objects in prepareRun extra (clocks, functions)
    expect(() =>
      hub.simBridge.prepareRun({
        seed: 1234,
        extra: { badClock: clock as unknown as never },
      }),
    ).toThrow(TypeError);

    // Prepare deeply frozen launch context while 'summer-blitz' is active
    const launchContext = hub.simBridge.prepareRun({
      runId: 'run-alpha-1',
      seed: 0x00c0ffee,
      mode: 'arcade',
      extra: { difficulty: 'hard' },
    });

    // Verify deep immutability (frozen at every nested level)
    expect(Object.isFrozen(launchContext)).toBe(true);
    expect(Object.isFrozen(launchContext.loadout)).toBe(true);
    expect(Object.isFrozen(launchContext.eventModifiers)).toBe(true);
    expect(Object.isFrozen(launchContext.enabledFlags)).toBe(true);
    expect(Object.isFrozen(launchContext.unlockedIds)).toBe(true);
    expect(Object.isFrozen(launchContext.extra)).toBe(true);
    expect(() => {
      (launchContext.eventModifiers as Record<string, unknown>).scoreMultiplier = 999;
    }).toThrow(TypeError);

    expect(launchContext.loadout).toEqual({ weapon: 'sword-epic' });
    expect(launchContext.activeEventIds).toEqual(['summer-blitz']);
    expect(launchContext.eventModifiers).toEqual({ scoreMultiplier: 2 });
    expect(launchContext.enabledFlags.double_loot).toBe(true);

    // Run an actual headless Ritmo Game.Runtime with the frozen context
    const sim = createHeadlessArcadeSim();
    const runtime = sim.createRuntime(launchContext as RunLaunchBase);
    const stepRes = stepFixedTicks(runtime, sim.update, 60);
    expect(stepRes).toEqual({ ok: true, ticksExecuted: 60 });

    const originalChecksumRes = Snapshot.checksum(runtime);
    expect(originalChecksumRes.ok).toBe(true);
    if (!originalChecksumRes.ok) return;
    const originalChecksum = originalChecksumRes.value;

    const extractedOutcome: RunOutcomeBase = {
      ...Inspector.run(runtime, sim.ExtractOutcome),
      worldChecksum: originalChecksum,
    };
    expect(extractedOutcome.runId).toBe('run-alpha-1');
    expect(extractedOutcome.durationTicks).toBe(60);

    // Commit outcome into LiveOpsHub
    const receipt1 = await hub.simBridge.commitRunOutcome(extractedOutcome);
    expect(receipt1.alreadyCommitted).toBe(false);
    expect(receipt1.persisted).toBe(true);
    expect(receipt1.currenciesCredited.gold).toBe(extractedOutcome.currencyDeltas!.gold);
    expect(receipt1.itemsConsumed).toEqual([{ itemId: 'energy-cell', quantity: 1 }]);
    expect(receipt1.itemsGranted).toEqual([{ itemId: 'relic-shard', quantity: 2 }]);
    expect(receipt1.achievementsUnlocked).toContain('ach-first-blood');
    expect(receipt1.questsUpdated).toContain('daily-hunt');
    expect(receipt1.eventsUpdated).toEqual(['summer-blitz']);

    const goldAfterFirst = hub.economy.getBalance('gold');
    const xpAfterFirst = hub.profile.getTotalXp();
    const cellsAfterFirst = hub.inventory.getCount('energy-cell');
    const shardsAfterFirst = hub.inventory.getCount('relic-shard');
    expect(cellsAfterFirst).toBe(2);
    expect(shardsAfterFirst).toBe(2);
    expect(hub.profile.getStat('runs_completed')).toBe(1);
    expect(persistence.getRawJson()).not.toBeNull();
    expect(logMessages.some((m) => m.includes('Committed simulation run outcome'))).toBe(true);

    // Duplicate commit with identical runId MUST be a pure idempotent no-op!
    const receiptDup = await hub.simBridge.commitRunOutcome(extractedOutcome);
    expect(receiptDup.alreadyCommitted).toBe(true);
    expect(hub.economy.getBalance('gold')).toBe(goldAfterFirst);
    expect(hub.profile.getTotalXp()).toBe(xpAfterFirst);
    expect(hub.inventory.getCount('energy-cell')).toBe(cellsAfterFirst);
    expect(hub.inventory.getCount('relic-shard')).toBe(shardsAfterFirst);
    expect(hub.profile.getStat('runs_completed')).toBe(1);

    // Atomic rollback if a subsequent run commit fails (relic-shard maxStack=5; have 2, granting 10 fails)
    await expect(
      hub.simBridge.commitRunOutcome({
        runId: 'run-fail-rollback',
        completed: true,
        durationTicks: 10,
        currencyDeltas: { gold: 999 },
        xpEarned: 500,
        itemGrants: [{ itemId: 'relic-shard', quantity: 10 }],
      }),
    ).rejects.toThrow(/ITEM_LIMIT_EXCEEDED/);
    expect(hub.economy.getBalance('gold')).toBe(goldAfterFirst);
    expect(hub.profile.getTotalXp()).toBe(xpAfterFirst);
    expect(hub.simBridge.hasCommittedRun('run-fail-rollback')).toBe(false);

    // Advance FakeLiveOpsClock 30 days past event expiration & mutate player loadout:
    // Replaying the saved frozen RunLaunchContext MUST stay bit-identical forever!
    clock.advanceDays(30);
    hub.tick();
    expect(hub.events.getEventState('summer-blitz').status).toBe('ended');
    expect(hub.remoteConfig.getFlag('double_loot')).toBe(false);
    hub.inventory.unequip('weapon');

    const replayJson = JSON.stringify(launchContext);
    const replayedContext = JSON.parse(replayJson) as RunLaunchBase;
    const detReport = assertDeterministicRun({
      createRuntime: () => sim.createRuntime(replayedContext),
      ticks: 60,
      step: (rt) => rt.tick(sim.update),
    });
    expect(detReport.checksumA).toBe(originalChecksum);
    expect(detReport.checksumB).toBe(originalChecksum);

    const replayRuntime = sim.createRuntime(replayedContext);
    stepFixedTicks(replayRuntime, sim.update, 60);
    const replayOutcome = Inspector.run(replayRuntime, sim.ExtractOutcome);
    expect({ ...replayOutcome, worldChecksum: originalChecksum }).toEqual(
      extractedOutcome,
    );

    hub.dispose();
  });
});

describe('LiveOpsHub persistence adapters, schema migration & diagnostic summary', () => {
  it('round-trips full state through SaveStorageService, UnifiedSaveSystemLike, and schema migrations', async () => {
    const clock = new FakeLiveOpsClock('2026-09-01T00:00:00.000Z');

    // Mock SaveStorageService (matching src/shared/types.ts contract)
    const slotMap = new Map<string, SaveSlotEnvelope<unknown>>();
    const mockSaveStorage: SaveStorageService = {
      isHeadless: true,
      backend: 'memory',
      readRaw: () => Promise.resolve(null),
      writeRaw: () => Promise.resolve(),
      removeRaw: () => Promise.resolve(),
      listKeys: () => Promise.resolve([]),
      saveSlot<T>(slotId: string, envelope: SaveSlotEnvelope<T>) {
        slotMap.set(slotId, JSON.parse(JSON.stringify(envelope)) as SaveSlotEnvelope<unknown>);
        return Promise.resolve();
      },
      loadSlot<T>(slotId: string) {
        const found = slotMap.get(slotId);
        return Promise.resolve(
          found !== undefined ? (found as SaveSlotEnvelope<T>) : null,
        );
      },
      deleteSlot(slotId: string) {
        slotMap.delete(slotId);
        return Promise.resolve();
      },
      listSlots: () => Promise.resolve([...slotMap.values()].map((s) => s.meta)),
      hasSlot: (slotId: string) => Promise.resolve(slotMap.has(slotId)),
    };

    const hubV1 = createLiveOpsHub({
      clock,
      persistence: mockSaveStorage,
      persistenceSlotId: 'meta-slot',
      schemaVersion: 1,
      profile: { playerId: 'secret-user-email@example.com', displayName: 'RealName' },
      economy: {
        currencies: [{ id: 'gold', name: 'Gold', initialBalance: 50 }],
      },
      inventory: {
        catalog: [{ id: 'key', name: 'Key', stackable: true, maxStack: 10 }],
      },
    });

    hubV1.profile.addXp(250);
    hubV1.economy.credit('gold', 75, {
      txId: 'tx-secret',
      reason: 'chest',
      metadata: { authToken: 'Bearer super-secret-jwt' },
    });
    hubV1.inventory.grant('key', 3);

    const saveRes = await hubV1.save();
    expect(saveRes.persisted).toBe(true);
    expect(hubV1.isDirty()).toBe(false);
    expect(await mockSaveStorage.hasSlot('meta-slot')).toBe(true);

    // Diagnostic summary MUST redact playerId, displayName, and tx metadata!
    const diag = hubV1.getDiagnosticSummary();
    const diagJson = JSON.stringify(diag);
    expect(diag.playerIdHash).toMatch(/^fnv1a64:[0-9a-f]{16}$/);
    expect(diagJson).not.toContain('secret-user-email@example.com');
    expect(diagJson).not.toContain('RealName');
    expect(diagJson).not.toContain('super-secret-jwt');
    expect(diag.currencyBalances).toEqual({ gold: 125 });
    expect(diag.redactedLedger).toHaveLength(1);
    expect(diag.redactedLedger[0]!.txId).toBe('tx-secret');

    // Migrate v1 -> v2 -> v3 when loading into upgraded LiveOpsHub
    const migrations: LiveOpsStateMigration[] = [
      {
        fromVersion: 1,
        toVersion: 2,
        migrate: (raw) => {
          const profile = raw.profile as Record<string, unknown>;
          const unlocks = [...(profile.unlocks as string[]), 'migrated-v2'];
          return {
            ...raw,
            profile: { ...profile, unlocks },
          };
        },
      },
      {
        fromVersion: 2,
        toVersion: 3,
        migrate: (raw) => {
          const economy = raw.economy as { balances: Record<string, number> };
          return {
            ...raw,
            economy: {
              ...economy,
              balances: {
                ...economy.balances,
                gold: (economy.balances.gold ?? 0) + 1000, // migration gift
              },
            },
          };
        },
      },
    ];

    const hubV3 = createLiveOpsHub({
      clock,
      persistence: mockSaveStorage,
      persistenceSlotId: 'meta-slot',
      schemaVersion: 3,
      migrations,
      economy: {
        currencies: [{ id: 'gold', name: 'Gold' }],
      },
      inventory: {
        catalog: [{ id: 'key', name: 'Key', stackable: true, maxStack: 10 }],
      },
    });

    const loadRes = await hubV3.load();
    expect(loadRes.loaded).toBe(true);
    expect(loadRes.migrated).toBe(true);
    expect(loadRes.fromVersion).toBe(1);
    expect(loadRes.toVersion).toBe(3);
    expect(hubV3.profile.getPlayerId()).toBe('secret-user-email@example.com');
    expect(hubV3.profile.hasUnlock('migrated-v2')).toBe(true);
    expect(hubV3.economy.getBalance('gold')).toBe(1125);
    expect(hubV3.inventory.getCount('key')).toBe(3);

    // Rejects future schema versions and missing migration chains cleanly
    expect(() =>
      hubV3.restore({ ...hubV3.snapshot(), schemaVersion: 99 }),
    ).toThrow(/newer than supported version/);
    const hubMissingMig = createLiveOpsHub({
      clock,
      schemaVersion: 3,
      migrations: [],
    });
    expect(() =>
      hubMissingMig.restore({ ...hubV1.snapshot(), schemaVersion: 1 }),
    ).toThrow(/Missing LiveOps schema migration/);

    // Committed run idempotency persists across save/load & tolerates save failures + ended events
    let failSave = true;
    const flakyPersistence = {
      data: null as unknown,
      load() {
        return Promise.resolve(this.data);
      },
      save(env: unknown) {
        if (failSave) {
          return Promise.reject(new Error('Disk temporarily locked'));
        }
        this.data = JSON.parse(JSON.stringify(env));
        return Promise.resolve();
      },
    };
    const hubFlaky = createLiveOpsHub({
      clock,
      persistence: flakyPersistence,
      economy: { currencies: [{ id: 'gold', name: 'Gold' }] },
      events: {
        events: [
          {
            id: 'expired-event',
            name: 'Expired',
            schedule: {
              kind: 'fixed',
              startAtMs: Date.parse('2025-01-01T00:00:00.000Z'),
              endAtMs: Date.parse('2025-01-02T00:00:00.000Z'),
            },
          },
        ],
      },
    });
    const flakyReceipt = await hubFlaky.simBridge.commitRunOutcome({
      runId: 'run-flaky-1',
      completed: true,
      durationTicks: 120,
      currencyDeltas: { gold: 42 },
      eventProgress: { 'expired-event': 5 }, // ended event skipped gracefully
    });
    expect(flakyReceipt.alreadyCommitted).toBe(false);
    expect(flakyReceipt.persisted).toBe(false);
    expect(flakyReceipt.saveError).toContain('Disk temporarily locked');
    expect(flakyReceipt.eventsUpdated).toEqual([]);
    expect(hubFlaky.economy.getBalance('gold')).toBe(42);

    // Retry persistence cleanly, then restore into fresh hub and verify runId stays idempotent!
    failSave = false;
    await hubFlaky.save();
    const hubFlakyRestored = createLiveOpsHub({
      clock,
      persistence: flakyPersistence,
      economy: { currencies: [{ id: 'gold', name: 'Gold' }] },
    });
    await hubFlakyRestored.load();
    const replayCommit = await hubFlakyRestored.simBridge.commitRunOutcome({
      runId: 'run-flaky-1',
      completed: true,
      durationTicks: 120,
      currencyDeltas: { gold: 42 },
    });
    expect(replayCommit.alreadyCommitted).toBe(true);
    expect(hubFlakyRestored.economy.getBalance('gold')).toBe(42);

    // Also verifies structural UnifiedSaveSystemLike compatibility (envelope AND raw lanes)
    let unifiedStored: unknown = null;
    const mockUnified: UnifiedSaveSystemLike = {
      saveEnvelope(_slotId, data) {
        unifiedStored = JSON.parse(JSON.stringify(data));
        return Promise.resolve({ ok: true });
      },
      loadEnvelope<T>() {
        return Promise.resolve(
          unifiedStored !== null ? { ok: true as const, data: unifiedStored as T } : null,
        );
      },
    };
    const hubUnified = createLiveOpsHub({
      clock,
      persistence: mockUnified,
      economy: { currencies: [{ id: 'gold', name: 'Gold', initialBalance: 77 }] },
    });
    await hubUnified.save();
    const hubUnified2 = createLiveOpsHub({
      clock,
      persistence: mockUnified,
      economy: { currencies: [{ id: 'gold', name: 'Gold' }] },
    });
    const uLoad = await hubUnified2.load();
    expect(uLoad.loaded).toBe(true);
    expect(hubUnified2.economy.getBalance('gold')).toBe(77);

    let rawStored: unknown = null;
    const mockUnifiedRaw: UnifiedSaveSystemLike = {
      saveRaw(_slotId, data) {
        rawStored = JSON.parse(JSON.stringify(data));
        return Promise.resolve({ ok: true });
      },
      loadRaw<T>() {
        return Promise.resolve(
          rawStored !== null ? { ok: true as const, data: rawStored as T } : null,
        );
      },
    };
    const hubRaw = createLiveOpsHub({
      clock,
      persistence: mockUnifiedRaw,
      economy: { currencies: [{ id: 'gold', name: 'Gold', initialBalance: 88 }] },
    });
    await hubRaw.save();
    const hubRaw2 = createLiveOpsHub({
      clock,
      persistence: mockUnifiedRaw,
      economy: { currencies: [{ id: 'gold', name: 'Gold' }] },
    });
    await hubRaw2.load();
    expect(hubRaw2.economy.getBalance('gold')).toBe(88);

    hubV1.dispose();
    hubV3.dispose();
    hubMissingMig.dispose();
    hubFlaky.dispose();
    hubFlakyRestored.dispose();
    hubUnified.dispose();
    hubUnified2.dispose();
    hubRaw.dispose();
    hubRaw2.dispose();
  });

  it('propagates real UnifiedSaveSystem io_error write failures and corrupted load failures without clearing dirty or wiping profiles', async () => {
    const clock = new FakeLiveOpsClock('2027-01-05T00:00:00.000Z');
    const baseStore = createMemoryBackupStore();
    let simulateDiskFull = false;

    const flakyStore: BackupSaveStore = {
      ...baseStore,
      async writeBytesWithBackup(key, data, createBackup) {
        if (simulateDiskFull) {
          throw new Error('ENOSPC: no space left on device');
        }
        await baseStore.writeBytesWithBackup(key, data, createBackup);
      },
      async writeWithBackup(key, data, createBackup) {
        if (simulateDiskFull) {
          throw new Error('ENOSPC: no space left on device');
        }
        await baseStore.writeWithBackup(key, data, createBackup);
      },
    };

    const saveSystem = createUnifiedSaveSystem({ store: flakyStore });
    const hub = createLiveOpsHub({
      clock,
      persistence: saveSystem,
      persistenceSlotId: 'liveops-profile',
      economy: { currencies: [{ id: 'gold', name: 'Gold', initialBalance: 10 }] },
    });

    // Brand-new missing slot (`not_found`) cleanly returns { loaded: false, envelope: null }.
    const initialLoad = await hub.load();
    expect(initialLoad.loaded).toBe(false);
    expect(initialLoad.envelope).toBeNull();

    // Mutate state, then simulate ENOSPC write failure -> hub.save() MUST throw AND keep isDirty() === true!
    hub.economy.credit('gold', 90, { txId: 'tx-enospc-1' });
    expect(hub.isDirty()).toBe(true);
    simulateDiskFull = true;

    await expect(hub.save()).rejects.toThrow(/ENOSPC/);
    expect(hub.isDirty()).toBe(true);

    // commitRunOutcome records saveError and keeps dirty when disk is full.
    const failedRun = await hub.simBridge.commitRunOutcome({
      runId: 'run-disk-full',
      completed: true,
      durationTicks: 30,
      currencyDeltas: { gold: 5 },
    });
    expect(failedRun.persisted).toBe(false);
    expect(failedRun.saveError).toContain('ENOSPC');
    expect(hub.isDirty()).toBe(true);

    // Recover disk space -> save succeeds and clears dirty.
    simulateDiskFull = false;
    const okSave = await hub.save();
    expect(okSave.ok).toBe(true);
    expect(okSave.persisted).toBe(true);
    expect(hub.isDirty()).toBe(false);

    // Corrupt primary (with no valid backup) -> fresh hub.load() MUST reject instead of silently resetting to a new profile!
    await baseStore.removeWithBackup('liveops-profile', true);
    await baseStore.writeBytesRaw('liveops-profile', new Uint8Array([0xde, 0xad, 0xbe, 0xef]));

    const corruptedHub = createLiveOpsHub({
      clock,
      persistence: saveSystem,
      persistenceSlotId: 'liveops-profile',
      economy: { currencies: [{ id: 'gold', name: 'Gold', initialBalance: 10 }] },
    });
    await expect(corruptedHub.load()).rejects.toThrow();

    hub.dispose();
    corruptedHub.dispose();
  });
});
