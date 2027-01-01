/**
 * Atomic cross-service reward bundle applicator shared by LiveOps events,
 * quests, achievements, and battle-pass tracks.
 */

import type { EconomyService } from './economy';
import type { InventoryService } from './inventory';
import type { ProfileService } from './profile';
import {
  rewardBundleSchema,
  type ItemGrantSpec,
  type RewardBundle,
} from './schemas';

export interface RewardTargetServices {
  readonly economy?: EconomyService;
  readonly inventory?: InventoryService;
  readonly profile?: ProfileService;
}

export interface ApplyRewardBundleOptions extends RewardTargetServices {
  readonly txId: string;
  readonly reason: string;
}

export interface AppliedRewardSummary {
  readonly currenciesCredited: Readonly<Record<string, number>>;
  readonly itemsGranted: readonly ItemGrantSpec[];
  readonly xpAdded: number;
  readonly unlocksGranted: readonly string[];
  readonly entitlementsGranted: readonly string[];
}

export type ApplyRewardBundleResult =
  | {
      readonly ok: true;
      readonly applied: AppliedRewardSummary;
    }
  | {
      readonly ok: false;
      readonly code: string;
      readonly message: string;
    };

/**
 * Applies a {@link RewardBundle} atomically across economy, inventory, and
 * profile services. If any currency credit or item grant fails (e.g.
 * `MAX_BALANCE_EXCEEDED` or `ITEM_LIMIT_EXCEEDED`), all services are cleanly
 * restored to their exact pre-transaction snapshots.
 */
export function applyRewardBundleAtomic(
  rawBundle: RewardBundle,
  options: ApplyRewardBundleOptions,
): ApplyRewardBundleResult {
  const parsed = rewardBundleSchema.safeParse(rawBundle);
  if (!parsed.success) {
    return {
      ok: false,
      code: 'INVALID_REWARD_BUNDLE',
      message: `Invalid reward bundle: ${parsed.error.message}`,
    };
  }
  const bundle = parsed.data;
  const currencyEntries = Object.entries(bundle.currencies ?? {}).sort(
    ([a], [b]) => a.localeCompare(b),
  );
  const itemEntries = bundle.items ?? [];

  if (currencyEntries.length > 0 && options.economy === undefined) {
    return {
      ok: false,
      code: 'ECONOMY_REQUIRED',
      message: 'Reward bundle contains currencies but no EconomyService was provided.',
    };
  }
  if (itemEntries.length > 0 && options.inventory === undefined) {
    return {
      ok: false,
      code: 'INVENTORY_REQUIRED',
      message: 'Reward bundle contains items but no InventoryService was provided.',
    };
  }
  if (
    (bundle.xp !== undefined ||
      (bundle.unlocks?.length ?? 0) > 0 ||
      (bundle.entitlements?.length ?? 0) > 0) &&
    options.profile === undefined
  ) {
    return {
      ok: false,
      code: 'PROFILE_REQUIRED',
      message:
        'Reward bundle contains XP, unlocks, or entitlements but no ProfileService was provided.',
    };
  }

  const economySnap = options.economy?.snapshot();
  const economyDirtyBefore = options.economy?.isDirty() ?? false;
  const inventorySnap = options.inventory?.snapshot();
  const inventoryDirtyBefore = options.inventory?.isDirty() ?? false;
  const profileSnap = options.profile?.snapshot();
  const profileDirtyBefore = options.profile?.isDirty() ?? false;

  const rollback = (): void => {
    if (options.economy !== undefined && economySnap !== undefined) {
      options.economy.restore(economySnap, { preserveDirty: true, silent: true });
      if (!economyDirtyBefore) {
        options.economy.markClean();
      }
    }
    if (options.inventory !== undefined && inventorySnap !== undefined) {
      options.inventory.restore(inventorySnap, {
        preserveDirty: true,
        silent: true,
      });
      if (!inventoryDirtyBefore) {
        options.inventory.markClean();
      }
    }
    if (options.profile !== undefined && profileSnap !== undefined) {
      options.profile.restore(profileSnap, { preserveDirty: true, silent: true });
      if (!profileDirtyBefore) {
        options.profile.markClean();
      }
    }
  };

  try {
    const currenciesCredited: Record<string, number> = {};
    for (const [currencyId, amount] of currencyEntries) {
      const res = options.economy!.credit(currencyId, amount, {
        txId: `${options.txId}:currency:${currencyId}`,
        reason: options.reason,
      });
      if (!res.ok) {
        rollback();
        return { ok: false, code: res.code, message: res.message };
      }
      currenciesCredited[currencyId] = amount;
    }

    const itemsGranted: ItemGrantSpec[] = [];
    for (let i = 0; i < itemEntries.length; i++) {
      const spec = itemEntries[i]!;
      const res = options.inventory!.grant(spec.itemId, spec.quantity, {
        txId: `${options.txId}:item:${String(i)}:${spec.itemId}`,
        reason: options.reason,
      });
      if (!res.ok) {
        rollback();
        return { ok: false, code: res.code, message: res.message };
      }
      itemsGranted.push({ itemId: spec.itemId, quantity: spec.quantity });
    }

    let xpAdded = 0;
    const unlocksGranted: string[] = [];
    const entitlementsGranted: string[] = [];
    if (options.profile !== undefined) {
      if (bundle.xp !== undefined) {
        xpAdded = options.profile.addXp(bundle.xp).xpAdded;
      }
      for (const unlockId of bundle.unlocks ?? []) {
        if (options.profile.grantUnlock(unlockId)) {
          unlocksGranted.push(unlockId);
        }
      }
      for (const entitlementId of bundle.entitlements ?? []) {
        if (options.profile.grantEntitlement(entitlementId)) {
          entitlementsGranted.push(entitlementId);
        }
      }
    }

    return {
      ok: true,
      applied: {
        currenciesCredited,
        itemsGranted,
        xpAdded,
        unlocksGranted,
        entitlementsGranted,
      },
    };
  } catch (error) {
    rollback();
    return {
      ok: false,
      code: 'REWARD_APPLY_ERROR',
      message:
        error instanceof Error
          ? error.message
          : 'Unexpected error applying reward bundle.',
    };
  }
}
