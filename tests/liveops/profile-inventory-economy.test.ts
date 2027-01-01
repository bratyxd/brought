import { describe, expect, it } from 'vitest';

import {
  EconomyService,
  FakeLiveOpsClock,
  InventoryService,
  ProfileService,
  type OfferDef,
} from '../../src/liveops/index';

describe('ProfileService', () => {
  it('manages identity, XP curves with multi-level-ups, unlocks, entitlements, stats, preferences, dirty state & listeners', () => {
    const clock = new FakeLiveOpsClock('2026-01-10T08:00:00.000Z');
    const profile = new ProfileService({
      playerId: 'player-42',
      displayName: 'Nova',
      clock,
      xpForNextLevel: (level) => level * 100, // L1->2: 100, L2->3: 200, L3->4: 300
      maxLevel: 4,
    });

    const events: string[] = [];
    const unsub = profile.onChange((ev) => events.push(ev.kind));

    expect(profile.isDirty()).toBe(false);
    expect(profile.getLevel()).toBe(1);

    // Multi-level gain: 350 XP -> L1->L2 (100), L2->L3 (200), remainder 50 at L3
    const gain1 = profile.addXp(350);
    expect(gain1).toMatchObject({
      xpAdded: 350,
      previousLevel: 1,
      newLevel: 3,
      levelsGained: 2,
      xp: 50,
      totalXp: 350,
      xpToNextLevel: 300,
    });
    expect(profile.isDirty()).toBe(true);

    // Max level cap clamps xp to 0
    const gain2 = profile.addXp(500);
    expect(gain2.newLevel).toBe(4);
    expect(profile.getXp()).toBe(0);

    // Unlocks, entitlements, stats, preferences
    expect(profile.grantUnlock('hero-aria')).toBe(true);
    expect(profile.grantUnlock('hero-aria')).toBe(false);
    expect(profile.hasUnlock('hero-aria')).toBe(true);
    expect(profile.revokeUnlock('hero-aria')).toBe(true);
    expect(profile.hasUnlock('hero-aria')).toBe(false);

    expect(profile.grantEntitlement('founder-pack')).toBe(true);
    expect(profile.hasEntitlement('founder-pack')).toBe(true);

    expect(profile.incrementStat('bosses_slain', 3)).toBe(3);
    expect(profile.incrementStat('bosses_slain', 2)).toBe(5);
    expect(profile.getStat('bosses_slain')).toBe(5);

    profile.setPreference('musicVolume', 0.8);
    profile.setPreference('colorblindMode', true);
    expect(profile.getPreference('musicVolume')).toBe(0.8);
    expect(profile.removePreference('musicVolume')).toBe(true);
    expect(profile.getPreference('musicVolume')).toBeUndefined();

    clock.advanceHours(2);
    profile.touchLastSeen();
    expect(profile.getLastSeenAtMs()).toBe(clock.nowMs());

    // Snapshot & restore resets dirty state cleanly
    const snap = profile.snapshot();
    profile.markClean();
    expect(profile.isDirty()).toBe(false);

    const restored = new ProfileService({ clock });
    restored.restore(snap);
    expect(restored.snapshot()).toEqual(snap);
    expect(restored.isDirty()).toBe(false);

    unsub();
    expect(events).toContain('xp');
    expect(events).toContain('unlock');
    expect(events).toContain('entitlement');
    expect(events).toContain('stat');
    expect(events).toContain('preference');
  });
});

describe('InventoryService stacking, limits, loadouts, consumption & idempotency', () => {
  it('handles stackable maxStack, multi-stack, non-stackable slots, equip/unequip, auto-unequip on consume & txId dedupe', () => {
    const clock = new FakeLiveOpsClock('2026-02-01T00:00:00.000Z');
    const inventory = new InventoryService({
      clock,
      maxSlots: 6,
      maxAuditEntries: 5,
      catalog: [
        { id: 'potion', name: 'Health Potion', stackable: true, maxStack: 10 },
        {
          id: 'arrow',
          name: 'Iron Arrow',
          stackable: true,
          maxStack: 5,
          allowMultipleStacks: true,
          maxTotal: 12,
        },
        {
          id: 'sword-iron',
          name: 'Iron Sword',
          stackable: false,
          maxStack: 2,
          equipSlot: 'weapon',
        },
        {
          id: 'sword-flame',
          name: 'Flame Sword',
          stackable: false,
          maxStack: 1,
          equipSlot: 'weapon',
        },
      ],
    });

    // Reject invalid quantities
    expect(() => inventory.grant('potion', 0)).toThrow(RangeError);
    expect(() => inventory.grant('potion', -3)).toThrow(RangeError);
    expect(() => inventory.grant('potion', 1.5)).toThrow(RangeError);
    expect(() => inventory.grant('potion', Number.NaN)).toThrow(RangeError);
    expect(() => inventory.grant('potion', Number.POSITIVE_INFINITY)).toThrow(RangeError);

    // Single-stack item enforces maxStack=10
    expect(inventory.grant('potion', 6, { txId: 'tx-pot-1' })).toMatchObject({
      ok: true,
      balanceAfter: 6,
      idempotentReplay: false,
    });
    // Replaying same txId is a no-op
    expect(inventory.grant('potion', 6, { txId: 'tx-pot-1' })).toMatchObject({
      ok: true,
      balanceAfter: 6,
      idempotentReplay: true,
    });
    expect(inventory.grant('potion', 5)).toMatchObject({
      ok: false,
      code: 'ITEM_LIMIT_EXCEEDED',
    });
    expect(inventory.getCount('potion')).toBe(6);

    // Multi-stack item splits cleanly into stacks of 5 (5 + 5 + 2 = 12)
    expect(inventory.grant('arrow', 12)).toMatchObject({ ok: true, balanceAfter: 12 });
    expect(inventory.getSlots('arrow').map((s) => s.quantity)).toEqual([5, 5, 2]);
    expect(inventory.grant('arrow', 1)).toMatchObject({
      ok: false,
      code: 'ITEM_LIMIT_EXCEEDED',
    });

    // Non-stackable items occupy separate slots
    expect(inventory.grant('sword-iron', 1)).toMatchObject({ ok: true, balanceAfter: 1 });
    expect(inventory.grant('sword-flame', 1)).toMatchObject({ ok: true, balanceAfter: 1 });
    expect(inventory.getSlotCount()).toBe(6); // 1 potion + 3 arrow + 1 iron + 1 flame = maxSlots 6
    expect(inventory.grant('sword-iron', 1)).toMatchObject({
      ok: false,
      code: 'INVENTORY_FULL',
    });

    // Equipping & slot validation
    expect(inventory.equip('potion')).toMatchObject({
      ok: false,
      code: 'NOT_EQUIPPABLE',
    });
    expect(inventory.equip('sword-iron', 'armor')).toMatchObject({
      ok: false,
      code: 'EQUIP_SLOT_MISMATCH',
    });
    expect(inventory.equip('sword-iron')).toMatchObject({
      ok: true,
      equipSlot: 'weapon',
      itemId: 'sword-iron',
      previousItemId: null,
    });
    expect(inventory.equip('sword-flame')).toMatchObject({
      ok: true,
      equipSlot: 'weapon',
      itemId: 'sword-flame',
      previousItemId: 'sword-iron',
    });
    expect(inventory.getLoadout()).toEqual({ weapon: 'sword-flame' });

    // Consume validation: insufficient fails cleanly without partial mutation
    expect(inventory.consume('potion', 10)).toMatchObject({
      ok: false,
      code: 'INSUFFICIENT_QUANTITY',
    });
    expect(inventory.getCount('potion')).toBe(6);

    // Consuming last copy of equipped item auto-unequips it!
    const consumeSword = inventory.consume('sword-flame', 1, { txId: 'tx-c-1' });
    expect(consumeSword).toMatchObject({
      ok: true,
      balanceAfter: 0,
      unequippedSlots: ['weapon'],
    });
    expect(inventory.getLoadout()).toEqual({});

    // Idempotent consume replay
    expect(inventory.consume('sword-flame', 1, { txId: 'tx-c-1' })).toMatchObject({
      ok: true,
      idempotentReplay: true,
    });

    // Unequip explicit
    inventory.equip('sword-iron');
    expect(inventory.unequip('weapon')).toBe('sword-iron');
    expect(inventory.unequip('weapon')).toBeNull();

    // Bounded audit history respects maxAuditEntries=5
    expect(inventory.getHistory().length).toBeLessThanOrEqual(5);

    // Slot-targeted consume & idempotency preserved across snapshot/restore
    const arrowSlots = inventory.getSlots('arrow');
    expect(inventory.consume('arrow', 2, { slotId: arrowSlots[0]!.slotId })).toMatchObject({
      ok: true,
      balanceAfter: 10,
    });
    expect(inventory.consume('arrow', 1, { slotId: 'slot-nonexistent' })).toMatchObject({
      ok: false,
      code: 'SLOT_NOT_FOUND',
    });

    const invSnap = inventory.snapshot();
    const restoredInv = new InventoryService({
      clock,
      catalog: inventory.listCatalog(),
    });
    restoredInv.restore(invSnap);
    expect(restoredInv.grant('potion', 2, { txId: 'tx-pot-1' })).toMatchObject({
      ok: true,
      idempotentReplay: true,
      balanceAfter: 6,
    });
  });
});

describe('EconomyService integer-only guard, atomic offer rollback, idempotency & bounded ledger', () => {
  it('enforces safe-integer minor units and maxBalance limits', () => {
    const clock = new FakeLiveOpsClock('2026-03-01T00:00:00.000Z');
    const economy = new EconomyService({
      clock,
      maxLedgerEntries: 4,
      currencies: [
        { id: 'gold', name: 'Gold', initialBalance: 100, maxBalance: 1000 },
        { id: 'gems', name: 'Gems', initialBalance: 0 },
      ],
    });

    // Rejects NaN, Infinity, floats, 0, negatives
    for (const bad of [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      1.5,
      0.1 + 0.2,
      0,
      -50,
    ]) {
      expect(() => economy.credit('gold', bad)).toThrow(RangeError);
      expect(() => economy.debit('gold', bad)).toThrow(RangeError);
    }

    expect(economy.getBalance('gold')).toBe(100);
    expect(economy.credit('gold', 901)).toMatchObject({
      ok: false,
      code: 'MAX_BALANCE_EXCEEDED',
    });
    expect(economy.credit('gold', 400, { txId: 'c1', reason: 'quest' })).toMatchObject({
      ok: true,
      balanceAfter: 500,
      idempotentReplay: false,
    });
    // Idempotent txId deduplication
    expect(economy.credit('gold', 400, { txId: 'c1', reason: 'quest' })).toMatchObject({
      ok: true,
      balanceAfter: 500,
      idempotentReplay: true,
    });

    // Insufficient funds debit fails cleanly
    expect(economy.debit('gold', 501)).toMatchObject({
      ok: false,
      code: 'INSUFFICIENT_FUNDS',
    });
    expect(economy.getBalance('gold')).toBe(500);

    // Bounded ledger (maxLedgerEntries=4)
    economy.credit('gems', 10, { reason: 'r1', metadata: { secretToken: 'abc' } });
    economy.credit('gems', 20, { reason: 'r2' });
    economy.credit('gems', 30, { reason: 'r3' });
    economy.credit('gems', 40, { reason: 'r4' });
    economy.credit('gems', 50, { reason: 'r5' });
    expect(economy.getLedger()).toHaveLength(4);
    expect(economy.getLedger().map((tx) => tx.reason)).toEqual([
      'r2',
      'r3',
      'r4',
      'r5',
    ]);
    // Redacted ledger omits metadata
    const redacted = economy.getRedactedLedger(4);
    expect(redacted).toHaveLength(4);
    expect('metadata' in redacted[0]!).toBe(false);
  });

  it('rolls back multi-currency purchaseOffer atomically on insufficient funds OR item limit overflow', () => {
    const clock = new FakeLiveOpsClock('2026-03-01T00:00:00.000Z');
    const profile = new ProfileService({ clock });
    const economy = new EconomyService({
      clock,
      currencies: [
        { id: 'gold', name: 'Gold', initialBalance: 500 },
        { id: 'gems', name: 'Gems', initialBalance: 20 },
      ],
    });
    const inventory = new InventoryService({
      clock,
      catalog: [
        { id: 'potion', name: 'Potion', stackable: true, maxStack: 5 },
        { id: 'elixir', name: 'Elixir', stackable: true, maxStack: 2 },
      ],
    });
    inventory.grant('elixir', 2); // Elixir stack is already FULL (2/2)
    inventory.markClean();
    economy.markClean();

    // Case 1: Second currency (gems) insufficient -> gold must NOT be debited!
    const expensiveOffer: OfferDef = {
      id: 'bundle-rich',
      name: 'Rich Bundle',
      costs: { gold: 200, gems: 50 },
      rewards: { items: [{ itemId: 'potion', quantity: 2 }] },
    };
    const ledgerBefore = economy.getLedger().length;
    const failFunds = economy.purchaseOffer(expensiveOffer, {
      txId: 'buy-1',
      inventory,
      profile,
    });
    expect(failFunds).toMatchObject({ ok: false, code: 'INSUFFICIENT_FUNDS' });
    expect(economy.getBalance('gold')).toBe(500);
    expect(economy.getBalance('gems')).toBe(20);
    expect(inventory.getCount('potion')).toBe(0);
    expect(economy.getLedger()).toHaveLength(ledgerBefore);
    expect(economy.isDirty()).toBe(false);

    // Case 2: Both currencies sufficient, first item ('potion') succeeds, second item ('elixir') exceeds maxStack -> FULL rollback!
    const overflowOffer: OfferDef = {
      id: 'bundle-overflow',
      name: 'Overflow Bundle',
      costs: { gold: 200, gems: 10 },
      rewards: {
        items: [
          { itemId: 'potion', quantity: 3 },
          { itemId: 'elixir', quantity: 1 }, // fails!
        ],
        xp: 100,
      },
    };
    const failItem = economy.purchaseOffer(overflowOffer, {
      txId: 'buy-2',
      inventory,
      profile,
    });
    expect(failItem).toMatchObject({ ok: false, code: 'ITEM_LIMIT_EXCEEDED' });
    expect(economy.getBalance('gold')).toBe(500);
    expect(economy.getBalance('gems')).toBe(20);
    expect(inventory.getCount('potion')).toBe(0);
    expect(inventory.getCount('elixir')).toBe(2);
    expect(profile.getTotalXp()).toBe(0);
    expect(economy.getLedger()).toHaveLength(ledgerBefore);
    expect(economy.hasTransaction('buy-2')).toBe(false);

    // Case 3: Valid multi-currency purchase succeeds, enforces maxPurchasesPerPlayer, and deduplicates txId
    const validOffer: OfferDef = {
      id: 'starter-pack',
      name: 'Starter Pack',
      costs: { gold: 200, gems: 10 },
      rewards: {
        items: [{ itemId: 'potion', quantity: 3 }],
        xp: 150,
        unlocks: ['skin-gold'],
      },
      maxPurchasesPerPlayer: 1,
    };
    const okBuy = economy.purchaseOffer(validOffer, {
      txId: 'buy-3',
      inventory,
      profile,
    });
    expect(okBuy).toMatchObject({
      ok: true,
      offerId: 'starter-pack',
      idempotentReplay: false,
      debited: { gold: 200, gems: 10 },
      purchaseCount: 1,
    });
    expect(economy.getBalance('gold')).toBe(300);
    expect(economy.getBalance('gems')).toBe(10);
    expect(inventory.getCount('potion')).toBe(3);
    expect(profile.hasUnlock('skin-gold')).toBe(true);

    // Same txId returns idempotent replay
    const dupBuy = economy.purchaseOffer(validOffer, {
      txId: 'buy-3',
      inventory,
      profile,
    });
    expect(dupBuy).toMatchObject({
      ok: true,
      idempotentReplay: true,
      purchaseCount: 1,
    });
    expect(economy.getBalance('gold')).toBe(300);

    // Different txId hits maxPurchasesPerPlayer=1
    const secondBuy = economy.purchaseOffer(validOffer, {
      txId: 'buy-4',
      inventory,
      profile,
    });
    expect(secondBuy).toMatchObject({
      ok: false,
      code: 'PURCHASE_LIMIT_REACHED',
    });

    // Idempotency survives snapshot -> restore across sessions
    const ecoSnap = economy.snapshot();
    const restoredEco = new EconomyService({
      clock,
      currencies: economy.listCurrencies(),
    });
    restoredEco.restore(ecoSnap);
    expect(
      restoredEco.purchaseOffer(validOffer, {
        txId: 'buy-3',
        inventory,
        profile,
      }),
    ).toMatchObject({
      ok: true,
      idempotentReplay: true,
    });
    expect(restoredEco.getBalance('gold')).toBe(300);

    // Reward currency exceeding maxBalance rolls back debits cleanly
    const cappedEco = new EconomyService({
      clock,
      currencies: [
        { id: 'gems', name: 'Gems', initialBalance: 50 },
        { id: 'gold', name: 'Gold', initialBalance: 90, maxBalance: 100 },
      ],
    });
    const capOverflow = cappedEco.purchaseOffer(
      {
        id: 'gems-to-gold',
        name: 'Gold Pack',
        costs: { gems: 10 },
        rewards: { currencies: { gold: 50 } },
      },
      { txId: 'buy-cap-1' },
    );
    expect(capOverflow).toMatchObject({ ok: false, code: 'MAX_BALANCE_EXCEEDED' });
    expect(cappedEco.getBalance('gems')).toBe(50);
    expect(cappedEco.getBalance('gold')).toBe(90);
    expect(cappedEco.getLedger()).toHaveLength(0);

    // Offer with profile rewards (xp / unlocks / entitlements) fails fast with PROFILE_REQUIRED BEFORE debiting currency!
    const profileCheckEco = new EconomyService({
      clock,
      currencies: [{ id: 'gold', name: 'Gold', initialBalance: 500 }],
    });
    for (const [idx, rewards] of [
      { xp: 500 },
      { unlocks: ['vip-skin'] },
      { entitlements: ['vip-pass'] },
    ].entries()) {
      const res = profileCheckEco.purchaseOffer(
        {
          id: `vip-offer-${idx}`,
          name: `VIP Offer ${idx}`,
          costs: { gold: 200 },
          rewards,
        },
        { txId: `buy-no-profile-${idx}` },
      );
      expect(res).toMatchObject({ ok: false, code: 'PROFILE_REQUIRED' });
      expect(profileCheckEco.getBalance('gold')).toBe(500);
      expect(profileCheckEco.getLedger()).toHaveLength(0);
      expect(profileCheckEco.getOfferPurchaseCount(`vip-offer-${idx}`)).toBe(0);
      expect(profileCheckEco.isDirty()).toBe(false);
    }
  });
});
