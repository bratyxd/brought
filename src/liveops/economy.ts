/**
 * Strict safe-integer minor-unit currency economy, atomic multi-currency
 * offer purchasing with rollback, bounded audit ledger, and idempotent txId
 * deduplication (`brought/liveops`).
 */

import { SystemLiveOpsClock, type LiveOpsClock } from './clock';
import type { InventoryService } from './inventory';
import type { ProfileService } from './profile';
import {
  currencyDefSchema,
  economyStateSchema,
  offerDefSchema,
  type CurrencyDef,
  type EconomyState,
  type EconomyTransaction,
  type ItemGrantSpec,
  type JsonValue,
  type OfferDef,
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

export type EconomyErrorCode =
  | 'UNKNOWN_CURRENCY'
  | 'INSUFFICIENT_FUNDS'
  | 'MAX_BALANCE_EXCEEDED'
  | 'BALANCE_OVERFLOW'
  | 'INVALID_OFFER'
  | 'PURCHASE_LIMIT_REACHED'
  | 'INVENTORY_REQUIRED'
  | 'PROFILE_REQUIRED'
  | 'ITEM_LIMIT_EXCEEDED'
  | 'INVENTORY_FULL'
  | 'UNKNOWN_ITEM'
  | 'ROLLBACK_ERROR';

export interface EconomyFailure {
  readonly ok: false;
  readonly code: EconomyErrorCode;
  readonly message: string;
}

export interface EconomyTransactionSuccess {
  readonly ok: true;
  readonly transaction: EconomyTransaction | null;
  readonly currencyId: string;
  readonly amount: number;
  readonly balanceAfter: number;
  readonly txId: string;
  readonly idempotentReplay: boolean;
}

export type EconomyTransactionResult =
  | EconomyTransactionSuccess
  | EconomyFailure;

export interface EconomyMutationOptions {
  readonly txId?: string;
  readonly reason?: string;
  readonly offerId?: string;
  readonly metadata?: Record<string, JsonValue>;
}

export interface PurchaseOfferOptions {
  readonly txId: string;
  readonly inventory?: InventoryService;
  readonly profile?: ProfileService;
  readonly reason?: string;
  readonly metadata?: Record<string, JsonValue>;
}

export interface OfferPurchaseSuccess {
  readonly ok: true;
  readonly offerId: string;
  readonly txId: string;
  readonly idempotentReplay: boolean;
  readonly debited: Readonly<Record<string, number>>;
  readonly creditedCurrencies: Readonly<Record<string, number>>;
  readonly grantedItems: readonly ItemGrantSpec[];
  readonly xpAdded: number;
  readonly unlocksGranted: readonly string[];
  readonly entitlementsGranted: readonly string[];
  readonly purchaseCount: number;
}

export type OfferPurchaseResult = OfferPurchaseSuccess | EconomyFailure;

export interface EconomyChangeEvent {
  readonly type: 'credit' | 'debit' | 'offer_purchase' | 'restored';
  readonly currencyId?: string;
  readonly offerId?: string;
}

export interface EconomyServiceOptions {
  readonly currencies: readonly CurrencyDef[];
  readonly clock?: LiveOpsClock;
  /** Maximum retained ledger entries (FIFO eviction). Defaults to `500`. */
  readonly maxLedgerEntries?: number;
  /** Maximum retained idempotency txIds (FIFO eviction). Defaults to `1000`. */
  readonly maxIdempotencyEntries?: number;
  readonly logger?: LiveOpsLoggerLike;
}

export class EconomyService {
  private readonly clock: LiveOpsClock;
  private readonly maxLedgerEntries: number;
  private readonly maxIdempotencyEntries: number;
  private readonly logger: LiveOpsLoggerLike;
  private readonly currencies = new Map<string, CurrencyDef>();
  private readonly listeners = new Set<(event: EconomyChangeEvent) => void>();
  private readonly offerReceipts = new Map<string, OfferPurchaseSuccess>();

  private balances: Record<string, number> = {};
  private ledger: EconomyTransaction[] = [];
  private appliedTxIds: string[] = [];
  private appliedTxIdSet = new Set<string>();
  private offerPurchaseCounts: Record<string, number> = {};
  private txAutoSeq = 1;
  private dirty = false;

  constructor(options: EconomyServiceOptions) {
    this.clock = options.clock ?? new SystemLiveOpsClock();
    this.maxLedgerEntries = assertSafePositiveInt(
      options.maxLedgerEntries ?? 500,
      'maxLedgerEntries',
    );
    this.maxIdempotencyEntries = assertSafePositiveInt(
      options.maxIdempotencyEntries ?? 1000,
      'maxIdempotencyEntries',
    );
    this.logger = childLiveOpsLogger(options.logger, 'liveops.economy');

    for (const def of options.currencies) {
      this.registerCurrency(def);
    }
  }

  registerCurrency(def: CurrencyDef): void {
    const parsed = currencyDefSchema.parse(def);
    if (
      parsed.maxBalance !== undefined &&
      parsed.initialBalance !== undefined &&
      parsed.initialBalance > parsed.maxBalance
    ) {
      throw new RangeError(
        `Currency "${parsed.id}" initialBalance (${String(parsed.initialBalance)}) exceeds maxBalance (${String(parsed.maxBalance)}).`,
      );
    }
    this.currencies.set(parsed.id, clonePlainJson(parsed, 'currencyDef'));
    if (!(parsed.id in this.balances)) {
      this.balances[parsed.id] = parsed.initialBalance ?? 0;
    }
  }

  getCurrencyDef(currencyId: string): CurrencyDef | undefined {
    const def = this.currencies.get(currencyId);
    return def !== undefined ? clonePlainJson(def, 'currencyDef') : undefined;
  }

  listCurrencies(): readonly CurrencyDef[] {
    return [...this.currencies.values()].map((def) =>
      clonePlainJson(def, 'currencyDef'),
    );
  }

  getBalance(currencyId: string): number {
    if (!this.currencies.has(currencyId)) {
      throw new Error(`Unknown currency "${currencyId}".`);
    }
    return this.balances[currencyId] ?? 0;
  }

  getAllBalances(): Readonly<Record<string, number>> {
    const out: Record<string, number> = {};
    for (const key of Object.keys(this.balances).sort()) {
      out[key] = this.balances[key]!;
    }
    return out;
  }

  hasBalance(currencyId: string, amount: number): boolean {
    assertSafePositiveInt(amount, 'amount');
    if (!this.currencies.has(currencyId)) {
      return false;
    }
    return (this.balances[currencyId] ?? 0) >= amount;
  }

  canAfford(costs: Readonly<Record<string, number>>): boolean {
    for (const [currencyId, amount] of Object.entries(costs)) {
      if (
        typeof amount !== 'number' ||
        !Number.isSafeInteger(amount) ||
        amount <= 0
      ) {
        return false;
      }
      if (!this.hasBalance(currencyId, amount)) {
        return false;
      }
    }
    return true;
  }

  getOfferPurchaseCount(offerId: string): number {
    return this.offerPurchaseCounts[offerId] ?? 0;
  }

  credit(
    currencyId: string,
    amount: number,
    options: EconomyMutationOptions = {},
  ): EconomyTransactionResult {
    assertNonEmptyId(currencyId, 'currencyId');
    assertSafePositiveInt(amount, 'credit amount');

    const def = this.currencies.get(currencyId);
    if (def === undefined) {
      return {
        ok: false,
        code: 'UNKNOWN_CURRENCY',
        message: `Unknown currency "${currencyId}".`,
      };
    }

    const txId =
      options.txId !== undefined
        ? assertNonEmptyId(options.txId, 'txId')
        : this.generateTxId('credit');

    if (options.txId !== undefined && this.appliedTxIdSet.has(txId)) {
      const existing = this.getTransaction(txId) ?? null;
      return {
        ok: true,
        transaction: existing,
        currencyId,
        amount,
        balanceAfter: this.balances[currencyId] ?? 0,
        txId,
        idempotentReplay: true,
      };
    }

    const current = this.balances[currencyId] ?? 0;
    if (current > Number.MAX_SAFE_INTEGER - amount) {
      return {
        ok: false,
        code: 'BALANCE_OVERFLOW',
        message: `Crediting ${String(amount)} to "${currencyId}" overflows MAX_SAFE_INTEGER.`,
      };
    }
    const nextBalance = current + amount;
    if (def.maxBalance !== undefined && nextBalance > def.maxBalance) {
      return {
        ok: false,
        code: 'MAX_BALANCE_EXCEEDED',
        message: `Currency "${currencyId}" balance ${String(nextBalance)} exceeds maxBalance ${String(def.maxBalance)}.`,
      };
    }

    this.balances[currencyId] = nextBalance;
    const tx = this.appendLedgerEntry({
      txId,
      timestampMs: this.clock.nowMs(),
      type: 'credit',
      currencyId,
      amount,
      balanceAfter: nextBalance,
      reason: options.reason ?? 'credit',
      ...(options.offerId !== undefined ? { offerId: options.offerId } : {}),
      ...(options.metadata !== undefined
        ? { metadata: clonePlainJson(options.metadata, 'tx metadata') }
        : {}),
    });

    if (options.txId !== undefined) {
      this.recordAppliedTxId(txId);
    }

    this.dirty = true;
    this.emit({ type: 'credit', currencyId });

    return {
      ok: true,
      transaction: tx,
      currencyId,
      amount,
      balanceAfter: nextBalance,
      txId,
      idempotentReplay: false,
    };
  }

  debit(
    currencyId: string,
    amount: number,
    options: EconomyMutationOptions = {},
  ): EconomyTransactionResult {
    assertNonEmptyId(currencyId, 'currencyId');
    assertSafePositiveInt(amount, 'debit amount');

    if (!this.currencies.has(currencyId)) {
      return {
        ok: false,
        code: 'UNKNOWN_CURRENCY',
        message: `Unknown currency "${currencyId}".`,
      };
    }

    const txId =
      options.txId !== undefined
        ? assertNonEmptyId(options.txId, 'txId')
        : this.generateTxId('debit');

    if (options.txId !== undefined && this.appliedTxIdSet.has(txId)) {
      const existing = this.getTransaction(txId) ?? null;
      return {
        ok: true,
        transaction: existing,
        currencyId,
        amount,
        balanceAfter: this.balances[currencyId] ?? 0,
        txId,
        idempotentReplay: true,
      };
    }

    const current = this.balances[currencyId] ?? 0;
    if (current < amount) {
      return {
        ok: false,
        code: 'INSUFFICIENT_FUNDS',
        message: `Insufficient "${currencyId}": have ${String(current)}, need ${String(amount)}.`,
      };
    }

    const nextBalance = current - amount;
    this.balances[currencyId] = nextBalance;
    const tx = this.appendLedgerEntry({
      txId,
      timestampMs: this.clock.nowMs(),
      type: 'debit',
      currencyId,
      amount,
      balanceAfter: nextBalance,
      reason: options.reason ?? 'debit',
      ...(options.offerId !== undefined ? { offerId: options.offerId } : {}),
      ...(options.metadata !== undefined
        ? { metadata: clonePlainJson(options.metadata, 'tx metadata') }
        : {}),
    });

    if (options.txId !== undefined) {
      this.recordAppliedTxId(txId);
    }

    this.dirty = true;
    this.emit({ type: 'debit', currencyId });

    return {
      ok: true,
      transaction: tx,
      currencyId,
      amount,
      balanceAfter: nextBalance,
      txId,
      idempotentReplay: false,
    };
  }

  /**
   * Atomically executes a multi-currency offer purchase (debiting all cost
   * currencies and granting reward currencies, inventory items, XP, unlocks,
   * and entitlements). If ANY currency is insufficient, balance overflows,
   * purchase limit is reached, or any item grant fails (e.g. `maxStack`),
   * all state mutations across economy, inventory, and profile are rolled back.
   */
  purchaseOffer(
    rawOffer: OfferDef,
    options: PurchaseOfferOptions,
  ): OfferPurchaseResult {
    const txId = assertNonEmptyId(options.txId, 'purchaseOffer txId');

    if (this.appliedTxIdSet.has(txId)) {
      const cached = this.offerReceipts.get(txId);
      if (cached !== undefined) {
        return { ...cached, idempotentReplay: true };
      }
      const offerId =
        typeof rawOffer?.id === 'string' && rawOffer.id.length > 0
          ? rawOffer.id
          : 'unknown';
      return {
        ok: true,
        offerId,
        txId,
        idempotentReplay: true,
        debited: {},
        creditedCurrencies: {},
        grantedItems: [],
        xpAdded: 0,
        unlocksGranted: [],
        entitlementsGranted: [],
        purchaseCount: this.getOfferPurchaseCount(offerId),
      };
    }

    const parsedOffer = offerDefSchema.safeParse(rawOffer);
    if (!parsedOffer.success) {
      return {
        ok: false,
        code: 'INVALID_OFFER',
        message: `Invalid offer definition: ${parsedOffer.error.message}`,
      };
    }
    const offer = parsedOffer.data;

    const currentPurchases = this.getOfferPurchaseCount(offer.id);
    if (
      offer.maxPurchasesPerPlayer !== undefined &&
      currentPurchases >= offer.maxPurchasesPerPlayer
    ) {
      return {
        ok: false,
        code: 'PURCHASE_LIMIT_REACHED',
        message: `Offer "${offer.id}" purchase limit (${String(offer.maxPurchasesPerPlayer)}) reached.`,
      };
    }

    const rewardItems = offer.rewards.items ?? [];
    if (rewardItems.length > 0 && options.inventory === undefined) {
      return {
        ok: false,
        code: 'INVENTORY_REQUIRED',
        message: `Offer "${offer.id}" grants items and requires an InventoryService.`,
      };
    }

    const hasProfileRewards =
      (offer.rewards.xp !== undefined && offer.rewards.xp > 0) ||
      (offer.rewards.unlocks?.length ?? 0) > 0 ||
      (offer.rewards.entitlements?.length ?? 0) > 0;
    if (hasProfileRewards && options.profile === undefined) {
      return {
        ok: false,
        code: 'PROFILE_REQUIRED',
        message: `Offer "${offer.id}" grants XP, unlocks, or entitlements and requires a ProfileService.`,
      };
    }

    // Capture full pre-transaction snapshots for guaranteed atomic rollback.
    const economySnap = this.snapshot();
    const economyDirtyBefore = this.dirty;
    const inventorySnap = options.inventory?.snapshot();
    const inventoryDirtyBefore = options.inventory?.isDirty() ?? false;
    const profileSnap = options.profile?.snapshot();
    const profileDirtyBefore = options.profile?.isDirty() ?? false;

    const rollback = (): void => {
      this.restore(economySnap, { preserveDirty: true, silent: true });
      this.dirty = economyDirtyBefore;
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
        options.profile.restore(profileSnap, {
          preserveDirty: true,
          silent: true,
        });
        if (!profileDirtyBefore) {
          options.profile.markClean();
        }
      }
    };

    try {
      const now = this.clock.nowMs();
      const reason = options.reason ?? `offer:${offer.id}`;
      const meta =
        options.metadata !== undefined
          ? clonePlainJson(options.metadata, 'offer metadata')
          : undefined;

      // 1. Debit all cost currencies atomically.
      const debited: Record<string, number> = {};
      for (const currencyId of Object.keys(offer.costs).sort()) {
        const cost = offer.costs[currencyId]!;
        if (!this.currencies.has(currencyId)) {
          rollback();
          return {
            ok: false,
            code: 'UNKNOWN_CURRENCY',
            message: `Unknown cost currency "${currencyId}" on offer "${offer.id}".`,
          };
        }
        const current = this.balances[currencyId] ?? 0;
        if (current < cost) {
          rollback();
          return {
            ok: false,
            code: 'INSUFFICIENT_FUNDS',
            message: `Insufficient "${currencyId}" for offer "${offer.id}": have ${String(current)}, need ${String(cost)}.`,
          };
        }
        const nextBalance = current - cost;
        this.balances[currencyId] = nextBalance;
        debited[currencyId] = cost;
        this.appendLedgerEntry({
          txId: `${txId}:debit:${currencyId}`,
          timestampMs: now,
          type: 'offer_purchase',
          currencyId,
          amount: cost,
          balanceAfter: nextBalance,
          reason,
          offerId: offer.id,
          ...(meta !== undefined ? { metadata: meta } : {}),
        });
      }

      // 2. Credit any reward currencies.
      const creditedCurrencies: Record<string, number> = {};
      const rewardCurrencies = offer.rewards.currencies ?? {};
      for (const currencyId of Object.keys(rewardCurrencies).sort()) {
        const gain = rewardCurrencies[currencyId]!;
        const def = this.currencies.get(currencyId);
        if (def === undefined) {
          rollback();
          return {
            ok: false,
            code: 'UNKNOWN_CURRENCY',
            message: `Unknown reward currency "${currencyId}" on offer "${offer.id}".`,
          };
        }
        const current = this.balances[currencyId] ?? 0;
        if (current > Number.MAX_SAFE_INTEGER - gain) {
          rollback();
          return {
            ok: false,
            code: 'BALANCE_OVERFLOW',
            message: `Reward currency "${currencyId}" overflows MAX_SAFE_INTEGER.`,
          };
        }
        const nextBalance = current + gain;
        if (def.maxBalance !== undefined && nextBalance > def.maxBalance) {
          rollback();
          return {
            ok: false,
            code: 'MAX_BALANCE_EXCEEDED',
            message: `Reward currency "${currencyId}" exceeds maxBalance ${String(def.maxBalance)}.`,
          };
        }
        this.balances[currencyId] = nextBalance;
        creditedCurrencies[currencyId] = gain;
        this.appendLedgerEntry({
          txId: `${txId}:credit:${currencyId}`,
          timestampMs: now,
          type: 'credit',
          currencyId,
          amount: gain,
          balanceAfter: nextBalance,
          reason,
          offerId: offer.id,
          ...(meta !== undefined ? { metadata: meta } : {}),
        });
      }

      // 3. Grant all reward items.
      const grantedItems: ItemGrantSpec[] = [];
      for (let i = 0; i < rewardItems.length; i++) {
        const spec = rewardItems[i]!;
        const grantResult = options.inventory!.grant(
          spec.itemId,
          spec.quantity,
          {
            txId: `${txId}:item:${String(i)}:${spec.itemId}`,
            reason,
          },
        );
        if (!grantResult.ok) {
          rollback();
          const mappedCode: EconomyErrorCode =
            grantResult.code === 'ITEM_LIMIT_EXCEEDED'
              ? 'ITEM_LIMIT_EXCEEDED'
              : grantResult.code === 'INVENTORY_FULL'
                ? 'INVENTORY_FULL'
                : grantResult.code === 'UNKNOWN_ITEM'
                  ? 'UNKNOWN_ITEM'
                  : 'ROLLBACK_ERROR';
          return {
            ok: false,
            code: mappedCode,
            message: grantResult.message,
          };
        }
        grantedItems.push({ itemId: spec.itemId, quantity: spec.quantity });
      }

      // 4. Apply profile rewards if provided.
      let xpAdded = 0;
      const unlocksGranted: string[] = [];
      const entitlementsGranted: string[] = [];
      if (options.profile !== undefined) {
        if (offer.rewards.xp !== undefined) {
          const xpRes = options.profile.addXp(offer.rewards.xp);
          xpAdded = xpRes.xpAdded;
        }
        for (const unlockId of offer.rewards.unlocks ?? []) {
          if (options.profile.grantUnlock(unlockId)) {
            unlocksGranted.push(unlockId);
          }
        }
        for (const entitlementId of offer.rewards.entitlements ?? []) {
          if (options.profile.grantEntitlement(entitlementId)) {
            entitlementsGranted.push(entitlementId);
          }
        }
      }

      const nextPurchaseCount = currentPurchases + 1;
      this.offerPurchaseCounts[offer.id] = nextPurchaseCount;
      this.recordAppliedTxId(txId);
      this.dirty = true;

      const receipt: OfferPurchaseSuccess = {
        ok: true,
        offerId: offer.id,
        txId,
        idempotentReplay: false,
        debited,
        creditedCurrencies,
        grantedItems,
        xpAdded,
        unlocksGranted,
        entitlementsGranted,
        purchaseCount: nextPurchaseCount,
      };
      this.offerReceipts.set(txId, receipt);
      this.pruneReceiptCache();

      this.logger.info('Offer purchased', {
        offerId: offer.id,
        txId,
        debited,
      });
      this.emit({ type: 'offer_purchase', offerId: offer.id });

      return receipt;
    } catch (error) {
      rollback();
      return {
        ok: false,
        code: 'ROLLBACK_ERROR',
        message:
          error instanceof Error
            ? `Offer purchase rolled back: ${error.message}`
            : 'Offer purchase rolled back due to unexpected error.',
      };
    }
  }

  hasTransaction(txId: string): boolean {
    return this.appliedTxIdSet.has(txId);
  }

  getTransaction(txId: string): EconomyTransaction | undefined {
    const found = this.ledger.find((tx) => tx.txId === txId);
    return found !== undefined
      ? clonePlainJson(found, 'economyTransaction')
      : undefined;
  }

  getLedger(): readonly EconomyTransaction[] {
    return this.ledger.map((tx) => clonePlainJson(tx, 'economyTransaction'));
  }

  getRedactedLedger(limit = 25): readonly {
    readonly txId: string;
    readonly timestampMs: number;
    readonly type: 'credit' | 'debit' | 'offer_purchase';
    readonly currencyId: string;
    readonly amount: number;
    readonly balanceAfter: number;
    readonly reason: string;
  }[] {
    const slice = this.ledger.slice(-Math.max(0, limit));
    return slice.map((tx) => ({
      txId: tx.txId,
      timestampMs: tx.timestampMs,
      type: tx.type,
      currencyId: tx.currencyId,
      amount: tx.amount,
      balanceAfter: tx.balanceAfter,
      reason: tx.reason,
    }));
  }

  isDirty(): boolean {
    return this.dirty;
  }

  markClean(): void {
    this.dirty = false;
  }

  onChange(listener: (event: EconomyChangeEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  snapshot(): EconomyState {
    return {
      balances: { ...this.balances },
      ledger: this.ledger.map((tx) => clonePlainJson(tx, 'economyTransaction')),
      appliedTxIds: [...this.appliedTxIds],
      offerPurchaseCounts: { ...this.offerPurchaseCounts },
    };
  }

  restore(
    rawState: EconomyState,
    options: { readonly preserveDirty?: boolean; readonly silent?: boolean } = {},
  ): void {
    const parsed = economyStateSchema.parse(rawState);
    const nextBalances: Record<string, number> = {};
    for (const def of this.currencies.values()) {
      nextBalances[def.id] = parsed.balances[def.id] ?? def.initialBalance ?? 0;
    }
    for (const [currencyId, bal] of Object.entries(parsed.balances)) {
      if (!(currencyId in nextBalances)) {
        nextBalances[currencyId] = bal;
      }
    }
    this.balances = nextBalances;
    this.ledger = parsed.ledger
      .slice(-this.maxLedgerEntries)
      .map((tx) => clonePlainJson(tx, 'economyTransaction'));
    this.appliedTxIds = parsed.appliedTxIds.slice(-this.maxIdempotencyEntries);
    this.appliedTxIdSet = new Set(this.appliedTxIds);
    this.offerPurchaseCounts = { ...parsed.offerPurchaseCounts };
    this.offerReceipts.clear();

    if (!options.preserveDirty) {
      this.dirty = false;
    }
    if (!options.silent) {
      this.emit({ type: 'restored' });
    }
  }

  dispose(): void {
    this.listeners.clear();
    this.offerReceipts.clear();
  }

  private generateTxId(prefix: string): string {
    const id = `eco:${prefix}:${String(this.clock.nowMs())}:${String(this.txAutoSeq)}`;
    this.txAutoSeq += 1;
    return id;
  }

  private recordAppliedTxId(txId: string): void {
    if (this.appliedTxIdSet.has(txId)) {
      return;
    }
    this.appliedTxIds.push(txId);
    this.appliedTxIdSet.add(txId);
    while (this.appliedTxIds.length > this.maxIdempotencyEntries) {
      const evicted = this.appliedTxIds.shift();
      if (evicted !== undefined) {
        this.appliedTxIdSet.delete(evicted);
        this.offerReceipts.delete(evicted);
      }
    }
  }

  private pruneReceiptCache(): void {
    while (this.offerReceipts.size > this.maxIdempotencyEntries) {
      const firstKey = this.offerReceipts.keys().next().value;
      if (firstKey === undefined) {
        break;
      }
      this.offerReceipts.delete(firstKey);
    }
  }

  private appendLedgerEntry(entry: EconomyTransaction): EconomyTransaction {
    this.ledger.push(entry);
    while (this.ledger.length > this.maxLedgerEntries) {
      this.ledger.shift();
    }
    return clonePlainJson(entry, 'economyTransaction');
  }

  private emit(event: EconomyChangeEvent): void {
    for (const listener of Array.from(this.listeners)) {
      listener(event);
    }
  }
}
