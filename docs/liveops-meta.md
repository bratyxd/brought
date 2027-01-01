# OOP LiveOps & Meta Layer (`brought/liveops`)

Brought separates **meta-game / LiveOps state** from the deterministic Ritmo ECS gameplay loop. LiveOps services live in **`src/meta/`** using clean, idiomatic TypeScript OOP classes (`brought/liveops`), sitting **ABOVE** `src/sim/` and persisting through `brought/save`.

> **Boundary Rule**: `src/sim/` NEVER imports `brought/liveops` or `src/meta/` (enforced by `ritmo/keep-simulation-headless`). Cross the boundary exclusively via `LiveOpsSimBridge` (`prepareRun` in, `commitRunOutcome` out).

---

## 1. Core Services Inside `LiveOpsHub`

`createLiveOpsHub(config)` composes seven cohesive OOP services with shared clock injection, structured logging, atomic cross-service reward rollbacks, unified persistence, schema migrations, and privacy-redacted diagnostics:

1. **`ProfileService`**: Player identity, customizable XP/level curve + `maxLevel`, unlocks/entitlements, lifetime stats, and player preferences.
2. **`InventoryService`**: Typed item catalog (`catalog`), stackable & non-stackable slots (`maxStack`, `maxTotal`, `maxSlots`), equipment loadouts (`equip`/`unequip`, auto-unequip on consume to 0), idempotent `txId` deduplication, and bounded audit history.
3. **`EconomyService`**: Strict **safe-integer minor units** (rejects floats, `NaN`, `Infinity`, negatives, and overflow), `maxBalance` caps, atomic multi-currency `purchaseOffer` (rolls back inventory + economy + profile if any lane fails), bounded transaction ledger, and `getRedactedLedger()` for diagnostic bundles.
4. **`EventScheduleService`**: Fixed UTC windows and recurring schedules (`daily`, `weekly`, `monthly`), explicit lifecycle state transitions (`upcoming -> active -> grace -> ended`) driven by `hub.tick()`, combinable event modifiers, remote-config overrides, and idempotent milestone reward claims during `active`/`grace`.
5. **`ProgressionService`**: Daily, weekly, seasonal, and lifetime quests with automatic UTC rollover resets, achievements, and battle-pass / reward tracks with entitlement gating and atomic reward claims.
6. **`RemoteConfigService`**: **100% offline-first** with Zod 4 validated static defaults, deterministic FNV-1a `${playerId}:${flagKey}` percentage feature-flag rollouts, allow/deny lists, live-event overrides, and optional HTTP ETag 304 fetching (`createHttpLiveOpsRemoteAdapter`) with stale-cache fallback on network/validation failure.
7. **`LiveOpsSimBridge`**: The strict, immutable bridge into and out of Ritmo ECS `src/sim/`.

---

## 2. Crossing the Simulation Boundary (`LiveOpsSimBridge`)

```ts
import { createLiveOpsHub, runLaunchBaseSchema, type RunOutcomeBase } from 'brought/liveops';
import { createAutoSaveStore, createUnifiedSaveSystem } from 'brought/save';

const saveSystem = createUnifiedSaveSystem({
  store: createAutoSaveStore({ namespace: 'my-game' }),
});
const hub = createLiveOpsHub({
  persistence: saveSystem,
  logger: logger.child('liveops'),
  economy: { currencies: [{ id: 'gold', name: 'Gold', initialBalance: 0 }] },
  /* profile, inventory, events, progression, remoteConfig ... */
});
await hub.load();

// 1. BEFORE a run: freeze plain JSON RunLaunchContext (zero clocks/services)
const launch = hub.simBridge.prepareRun({ runId: 'run-2027-001', seed: 1337 });

// Inject `launch` into Ritmo `Game.Runtime.make({ resources: { LaunchCtx: launch, ... } })`
// Note: `runLaunchBaseSchema` uses finite-depth JSON schemas so it plugs directly into
// `Descriptor.ConstructedResource(runLaunchBaseSchema)` cleanly.
// Because `launch` is frozen & saved inside the Ritmo snapshot, replays remain bit-identical
// forever even weeks later after live events have ended!

// 2. AFTER a run: extract pure plain `RunOutcomeBase` via a Ritmo `Game.Inspector`
const outcome: RunOutcomeBase = Inspector.run(runtime, ExtractRunOutcome);

// Commit idempotently by `runId` (auto-applies XP, currencies, items, quests, event progress,
// rolls back atomically on failure, and auto-persists via `brought/save`):
const receipt = await hub.simBridge.commitRunOutcome(outcome);
```

---

## 3. Deterministic Testing With `FakeLiveOpsClock`

Never depend on wall-clock `Date.now()` in LiveOps tests. Inject `FakeLiveOpsClock` and `createMemoryBackupStore` (or `createMemoryLiveOpsPersistenceAdapter`) to test multi-week event transitions, UTC daily/weekly quest rollovers, idempotent commits, and schema migrations instantaneously in Node Vitest:

```ts
import { FakeLiveOpsClock, createLiveOpsHub } from 'brought/liveops';
import { createMemoryBackupStore, createUnifiedSaveSystem } from 'brought/save';

const clock = new FakeLiveOpsClock('2027-01-01T00:00:00.000Z');
const saveSystem = createUnifiedSaveSystem({ store: createMemoryBackupStore() });
const hub = createLiveOpsHub({ clock, persistence: saveSystem });

// Fast-forward 7 days deterministically to test weekly quest reset & event expiry:
clock.advanceDays(7);
const tickResult = hub.tick();
```

### Scaffolding With `--liveops`
Run `brought create my-game --liveops` to scaffold a ready-to-extend `src/meta/liveops.ts`, wired `src/main.ts` (including `liveops.getDiagnosticSummary()` in `exportDiagnosticBundle`), and deterministic `tests/liveops.test.ts`.
