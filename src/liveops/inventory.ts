/**
 * Typed item catalog, stackable/non-stackable slots, equip loadouts,
 * idempotent txId deduplication, and bounded audit history (`brought/liveops`).
 */

import { SystemLiveOpsClock, type LiveOpsClock } from './clock';
import {
  inventoryItemDefSchema,
  inventoryStateSchema,
  type InventoryAuditEntry,
  type InventoryItemDef,
  type InventorySlot,
  type InventoryState,
  type JsonValue,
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

export type InventoryErrorCode =
  | 'UNKNOWN_ITEM'
  | 'ITEM_LIMIT_EXCEEDED'
  | 'INVENTORY_FULL'
  | 'INSUFFICIENT_QUANTITY'
  | 'SLOT_NOT_FOUND'
  | 'NOT_EQUIPPABLE'
  | 'EQUIP_SLOT_MISMATCH'
  | 'QUANTITY_OVERFLOW';

export interface InventoryFailure {
  readonly ok: false;
  readonly code: InventoryErrorCode;
  readonly message: string;
}

export interface InventoryGrantSuccess {
  readonly ok: true;
  readonly itemId: string;
  readonly quantity: number;
  readonly balanceAfter: number;
  readonly affectedSlotIds: readonly string[];
  readonly txId: string;
  readonly idempotentReplay: boolean;
}

export type InventoryGrantResult = InventoryGrantSuccess | InventoryFailure;

export interface InventoryConsumeSuccess {
  readonly ok: true;
  readonly itemId: string;
  readonly quantity: number;
  readonly balanceAfter: number;
  readonly affectedSlotIds: readonly string[];
  readonly unequippedSlots: readonly string[];
  readonly txId: string;
  readonly idempotentReplay: boolean;
}

export type InventoryConsumeResult = InventoryConsumeSuccess | InventoryFailure;

export interface InventoryEquipSuccess {
  readonly ok: true;
  readonly equipSlot: string;
  readonly itemId: string;
  readonly previousItemId: string | null;
}

export type InventoryEquipResult = InventoryEquipSuccess | InventoryFailure;

export interface InventoryGrantOptions {
  readonly txId?: string;
  readonly reason?: string;
  readonly metadata?: Record<string, JsonValue>;
}

export interface InventoryConsumeOptions {
  readonly txId?: string;
  readonly reason?: string;
  readonly slotId?: string;
}

export interface InventoryChangeEvent {
  readonly action: 'grant' | 'consume' | 'equip' | 'unequip' | 'restored';
  readonly itemId?: string;
  readonly equipSlot?: string;
}

export interface InventoryServiceOptions {
  readonly catalog?: readonly InventoryItemDef[];
  readonly clock?: LiveOpsClock;
  /** Optional maximum total slot count across all items. */
  readonly maxSlots?: number;
  /** Maximum retained audit history entries (FIFO eviction). Defaults to `500`. */
  readonly maxAuditEntries?: number;
  /** Maximum retained idempotency txIds (FIFO eviction). Defaults to `1000`. */
  readonly maxIdempotencyEntries?: number;
  readonly logger?: LiveOpsLoggerLike;
}

export class InventoryService {
  private readonly clock: LiveOpsClock;
  private readonly maxSlots: number | undefined;
  private readonly maxAuditEntries: number;
  private readonly maxIdempotencyEntries: number;
  private readonly logger: LiveOpsLoggerLike;
  private readonly catalog = new Map<string, InventoryItemDef>();
  private readonly listeners = new Set<(event: InventoryChangeEvent) => void>();

  private slots: InventorySlot[] = [];
  private loadout: Record<string, string> = {};
  private nextSlotSeq = 1;
  private auditHistory: InventoryAuditEntry[] = [];
  private appliedTxIds: string[] = [];
  private appliedTxIdSet = new Set<string>();
  private txAutoSeq = 1;
  private dirty = false;

  constructor(options: InventoryServiceOptions = {}) {
    this.clock = options.clock ?? new SystemLiveOpsClock();
    this.maxSlots =
      options.maxSlots !== undefined
        ? assertSafePositiveInt(options.maxSlots, 'maxSlots')
        : undefined;
    this.maxAuditEntries = assertSafePositiveInt(
      options.maxAuditEntries ?? 500,
      'maxAuditEntries',
    );
    this.maxIdempotencyEntries = assertSafePositiveInt(
      options.maxIdempotencyEntries ?? 1000,
      'maxIdempotencyEntries',
    );
    this.logger = childLiveOpsLogger(options.logger, 'liveops.inventory');

    for (const item of options.catalog ?? []) {
      this.registerItem(item);
    }
  }

  registerItem(def: InventoryItemDef): void {
    const parsed = inventoryItemDefSchema.parse(def);
    this.catalog.set(parsed.id, clonePlainJson(parsed, 'inventoryItemDef'));
  }

  getItemDef(itemId: string): InventoryItemDef | undefined {
    const def = this.catalog.get(itemId);
    return def !== undefined ? clonePlainJson(def, 'inventoryItemDef') : undefined;
  }

  listCatalog(): readonly InventoryItemDef[] {
    return [...this.catalog.values()].map((def) =>
      clonePlainJson(def, 'inventoryItemDef'),
    );
  }

  getCount(itemId: string): number {
    let total = 0;
    for (const slot of this.slots) {
      if (slot.itemId === itemId) {
        total += slot.quantity;
      }
    }
    return total;
  }

  has(itemId: string, quantity = 1): boolean {
    assertSafePositiveInt(quantity, 'quantity');
    return this.getCount(itemId) >= quantity;
  }

  getSlots(itemId?: string): readonly InventorySlot[] {
    const list =
      itemId === undefined
        ? this.slots
        : this.slots.filter((slot) => slot.itemId === itemId);
    return list.map((slot) => clonePlainJson(slot, 'inventorySlot'));
  }

  getSlotCount(): number {
    return this.slots.length;
  }

  canGrant(
    itemId: string,
    quantity: number,
  ): { readonly ok: true } | InventoryFailure {
    assertNonEmptyId(itemId, 'itemId');
    assertSafePositiveInt(quantity, 'quantity');

    const def = this.catalog.get(itemId);
    if (def === undefined) {
      return {
        ok: false,
        code: 'UNKNOWN_ITEM',
        message: `Unknown inventory item "${itemId}".`,
      };
    }

    const current = this.getCount(itemId);
    if (current > Number.MAX_SAFE_INTEGER - quantity) {
      return {
        ok: false,
        code: 'QUANTITY_OVERFLOW',
        message: `Granting ${String(quantity)} of "${itemId}" exceeds MAX_SAFE_INTEGER.`,
      };
    }

    const nextTotal = current + quantity;

    if (def.stackable) {
      const maxStack = def.maxStack ?? Number.MAX_SAFE_INTEGER;
      const allowMultipleStacks = def.allowMultipleStacks ?? false;
      const effectiveMaxTotal =
        def.maxTotal !== undefined
          ? allowMultipleStacks
            ? def.maxTotal
            : Math.min(def.maxTotal, maxStack)
          : allowMultipleStacks
            ? Number.MAX_SAFE_INTEGER
            : maxStack;

      if (nextTotal > effectiveMaxTotal) {
        return {
          ok: false,
          code: 'ITEM_LIMIT_EXCEEDED',
          message: `Item "${itemId}" exceeds limit (${String(nextTotal)} > ${String(effectiveMaxTotal)}).`,
        };
      }

      if (this.maxSlots !== undefined) {
        let freeCapacityInExisting = 0;
        for (const slot of this.slots) {
          if (slot.itemId === itemId && slot.quantity < maxStack) {
            freeCapacityInExisting += maxStack - slot.quantity;
          }
        }
        const remainder = Math.max(0, quantity - freeCapacityInExisting);
        const newSlotsNeeded =
          remainder === 0 ? 0 : Math.ceil(remainder / maxStack);
        if (this.slots.length + newSlotsNeeded > this.maxSlots) {
          return {
            ok: false,
            code: 'INVENTORY_FULL',
            message: `Inventory slot capacity (${String(this.maxSlots)}) exceeded for "${itemId}".`,
          };
        }
      }
      return { ok: true };
    }

    // Non-stackable: each unit occupies its own slot.
    const nonStackableCap = def.maxTotal ?? def.maxStack;
    if (nonStackableCap !== undefined && nextTotal > nonStackableCap) {
      return {
        ok: false,
        code: 'ITEM_LIMIT_EXCEEDED',
        message: `Item "${itemId}" exceeds limit (${String(nextTotal)} > ${String(nonStackableCap)}).`,
      };
    }
    if (this.maxSlots !== undefined && this.slots.length + quantity > this.maxSlots) {
      return {
        ok: false,
        code: 'INVENTORY_FULL',
        message: `Inventory slot capacity (${String(this.maxSlots)}) exceeded for "${itemId}".`,
      };
    }
    return { ok: true };
  }

  grant(
    itemId: string,
    quantity: number,
    options: InventoryGrantOptions = {},
  ): InventoryGrantResult {
    assertNonEmptyId(itemId, 'itemId');
    assertSafePositiveInt(quantity, 'quantity');

    const txId =
      options.txId !== undefined
        ? assertNonEmptyId(options.txId, 'txId')
        : this.generateTxId('grant');

    if (options.txId !== undefined && this.appliedTxIdSet.has(txId)) {
      return {
        ok: true,
        itemId,
        quantity,
        balanceAfter: this.getCount(itemId),
        affectedSlotIds: [],
        txId,
        idempotentReplay: true,
      };
    }

    const check = this.canGrant(itemId, quantity);
    if (!check.ok) {
      return check;
    }

    const def = this.catalog.get(itemId)!;
    const now = this.clock.nowMs();
    const affectedSlotIds: string[] = [];
    const instanceMeta =
      options.metadata !== undefined
        ? clonePlainJson(options.metadata, 'slot metadata')
        : undefined;

    if (def.stackable) {
      const maxStack = def.maxStack ?? Number.MAX_SAFE_INTEGER;
      let remaining = quantity;

      for (let i = 0; i < this.slots.length && remaining > 0; i++) {
        const slot = this.slots[i]!;
        if (slot.itemId !== itemId || slot.quantity >= maxStack) {
          continue;
        }
        const add = Math.min(remaining, maxStack - slot.quantity);
        this.slots[i] = {
          ...slot,
          quantity: slot.quantity + add,
        };
        affectedSlotIds.push(slot.slotId);
        remaining -= add;
      }

      while (remaining > 0) {
        const stackQty = Math.min(remaining, maxStack);
        const slotId = this.allocateSlotId();
        this.slots.push({
          slotId,
          itemId,
          quantity: stackQty,
          acquiredAtMs: now,
          ...(instanceMeta !== undefined ? { metadata: instanceMeta } : {}),
        });
        affectedSlotIds.push(slotId);
        remaining -= stackQty;
      }
    } else {
      for (let i = 0; i < quantity; i++) {
        const slotId = this.allocateSlotId();
        this.slots.push({
          slotId,
          itemId,
          quantity: 1,
          acquiredAtMs: now,
          ...(instanceMeta !== undefined ? { metadata: instanceMeta } : {}),
        });
        affectedSlotIds.push(slotId);
      }
    }

    const balanceAfter = this.getCount(itemId);
    if (options.txId !== undefined) {
      this.recordAppliedTxId(txId);
    }
    this.appendAudit({
      txId,
      timestampMs: now,
      action: 'grant',
      itemId,
      quantity,
      balanceAfter,
      reason: options.reason ?? 'grant',
    });

    this.dirty = true;
    this.emit({ action: 'grant', itemId });

    return {
      ok: true,
      itemId,
      quantity,
      balanceAfter,
      affectedSlotIds,
      txId,
      idempotentReplay: false,
    };
  }

  consume(
    itemId: string,
    quantity: number,
    options: InventoryConsumeOptions = {},
  ): InventoryConsumeResult {
    assertNonEmptyId(itemId, 'itemId');
    assertSafePositiveInt(quantity, 'quantity');

    const txId =
      options.txId !== undefined
        ? assertNonEmptyId(options.txId, 'txId')
        : this.generateTxId('consume');

    if (options.txId !== undefined && this.appliedTxIdSet.has(txId)) {
      return {
        ok: true,
        itemId,
        quantity,
        balanceAfter: this.getCount(itemId),
        affectedSlotIds: [],
        unequippedSlots: [],
        txId,
        idempotentReplay: true,
      };
    }

    if (!this.catalog.has(itemId)) {
      return {
        ok: false,
        code: 'UNKNOWN_ITEM',
        message: `Unknown inventory item "${itemId}".`,
      };
    }

    const affectedSlotIds: string[] = [];

    if (options.slotId !== undefined) {
      const idx = this.slots.findIndex(
        (slot) => slot.slotId === options.slotId && slot.itemId === itemId,
      );
      if (idx === -1) {
        return {
          ok: false,
          code: 'SLOT_NOT_FOUND',
          message: `Slot "${options.slotId}" for item "${itemId}" was not found.`,
        };
      }
      const slot = this.slots[idx]!;
      if (slot.quantity < quantity) {
        return {
          ok: false,
          code: 'INSUFFICIENT_QUANTITY',
          message: `Insufficient quantity in slot "${options.slotId}": have ${String(slot.quantity)}, need ${String(quantity)}.`,
        };
      }
      affectedSlotIds.push(slot.slotId);
      if (slot.quantity === quantity) {
        this.slots.splice(idx, 1);
      } else {
        this.slots[idx] = { ...slot, quantity: slot.quantity - quantity };
      }
    } else {
      const available = this.getCount(itemId);
      if (available < quantity) {
        return {
          ok: false,
          code: 'INSUFFICIENT_QUANTITY',
          message: `Insufficient "${itemId}": have ${String(available)}, need ${String(quantity)}.`,
        };
      }
      let remaining = quantity;
      const nextSlots: InventorySlot[] = [];
      for (const slot of this.slots) {
        if (slot.itemId !== itemId || remaining <= 0) {
          nextSlots.push(slot);
          continue;
        }
        affectedSlotIds.push(slot.slotId);
        if (slot.quantity <= remaining) {
          remaining -= slot.quantity;
        } else {
          nextSlots.push({
            ...slot,
            quantity: slot.quantity - remaining,
          });
          remaining = 0;
        }
      }
      this.slots = nextSlots;
    }

    const balanceAfter = this.getCount(itemId);
    const unequippedSlots: string[] = [];
    if (balanceAfter === 0) {
      for (const [equipSlot, equippedItemId] of Object.entries(this.loadout)) {
        if (equippedItemId === itemId) {
          delete this.loadout[equipSlot];
          unequippedSlots.push(equipSlot);
        }
      }
    }

    const now = this.clock.nowMs();
    if (options.txId !== undefined) {
      this.recordAppliedTxId(txId);
    }
    this.appendAudit({
      txId,
      timestampMs: now,
      action: 'consume',
      itemId,
      quantity,
      balanceAfter,
      reason: options.reason ?? 'consume',
    });

    this.dirty = true;
    this.emit({ action: 'consume', itemId });

    return {
      ok: true,
      itemId,
      quantity,
      balanceAfter,
      affectedSlotIds,
      unequippedSlots,
      txId,
      idempotentReplay: false,
    };
  }

  equip(itemId: string, equipSlot?: string): InventoryEquipResult {
    assertNonEmptyId(itemId, 'itemId');
    const def = this.catalog.get(itemId);
    if (def === undefined) {
      return {
        ok: false,
        code: 'UNKNOWN_ITEM',
        message: `Unknown inventory item "${itemId}".`,
      };
    }
    if (def.equipSlot === undefined) {
      return {
        ok: false,
        code: 'NOT_EQUIPPABLE',
        message: `Item "${itemId}" cannot be equipped (no equipSlot defined).`,
      };
    }
    if (equipSlot !== undefined && equipSlot !== def.equipSlot) {
      return {
        ok: false,
        code: 'EQUIP_SLOT_MISMATCH',
        message: `Item "${itemId}" belongs to slot "${def.equipSlot}", not "${equipSlot}".`,
      };
    }
    if (!this.has(itemId, 1)) {
      return {
        ok: false,
        code: 'INSUFFICIENT_QUANTITY',
        message: `Cannot equip "${itemId}": player does not own this item.`,
      };
    }

    const targetSlot = def.equipSlot;
    const previousItemId = this.loadout[targetSlot] ?? null;
    if (previousItemId === itemId) {
      return {
        ok: true,
        equipSlot: targetSlot,
        itemId,
        previousItemId,
      };
    }

    this.loadout[targetSlot] = itemId;
    this.appendAudit({
      txId: this.generateTxId('equip'),
      timestampMs: this.clock.nowMs(),
      action: 'equip',
      itemId,
      quantity: 0,
      balanceAfter: this.getCount(itemId),
      reason: 'equip',
      equipSlot: targetSlot,
    });
    this.dirty = true;
    this.emit({ action: 'equip', itemId, equipSlot: targetSlot });

    return {
      ok: true,
      equipSlot: targetSlot,
      itemId,
      previousItemId,
    };
  }

  unequip(equipSlot: string): string | null {
    assertNonEmptyId(equipSlot, 'equipSlot');
    const previous = this.loadout[equipSlot] ?? null;
    if (previous === null) {
      return null;
    }
    delete this.loadout[equipSlot];
    this.appendAudit({
      txId: this.generateTxId('unequip'),
      timestampMs: this.clock.nowMs(),
      action: 'unequip',
      itemId: previous,
      quantity: 0,
      balanceAfter: this.getCount(previous),
      reason: 'unequip',
      equipSlot,
    });
    this.dirty = true;
    this.emit({ action: 'unequip', itemId: previous, equipSlot });
    return previous;
  }

  getEquippedItem(equipSlot: string): string | null {
    return this.loadout[equipSlot] ?? null;
  }

  getLoadout(): Readonly<Record<string, string>> {
    const out: Record<string, string> = {};
    for (const key of Object.keys(this.loadout).sort()) {
      out[key] = this.loadout[key]!;
    }
    return out;
  }

  hasTransaction(txId: string): boolean {
    return this.appliedTxIdSet.has(txId);
  }

  getHistory(): readonly InventoryAuditEntry[] {
    return this.auditHistory.map((entry) =>
      clonePlainJson(entry, 'inventoryAuditEntry'),
    );
  }

  isDirty(): boolean {
    return this.dirty;
  }

  markClean(): void {
    this.dirty = false;
  }

  onChange(listener: (event: InventoryChangeEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  snapshot(): InventoryState {
    return {
      slots: this.slots.map((slot) => clonePlainJson(slot, 'inventorySlot')),
      loadout: { ...this.loadout },
      nextSlotSeq: this.nextSlotSeq,
      auditHistory: this.auditHistory.map((entry) =>
        clonePlainJson(entry, 'inventoryAuditEntry'),
      ),
      appliedTxIds: [...this.appliedTxIds],
    };
  }

  restore(
    rawState: InventoryState,
    options: { readonly preserveDirty?: boolean; readonly silent?: boolean } = {},
  ): void {
    const parsed = inventoryStateSchema.parse(rawState);
    this.slots = parsed.slots.map((slot) => clonePlainJson(slot, 'inventorySlot'));
    this.loadout = { ...parsed.loadout };
    this.nextSlotSeq = parsed.nextSlotSeq;
    this.auditHistory = parsed.auditHistory
      .slice(-this.maxAuditEntries)
      .map((entry) => clonePlainJson(entry, 'inventoryAuditEntry'));
    this.appliedTxIds = parsed.appliedTxIds.slice(-this.maxIdempotencyEntries);
    this.appliedTxIdSet = new Set(this.appliedTxIds);

    if (!options.preserveDirty) {
      this.dirty = false;
    }
    if (!options.silent) {
      this.emit({ action: 'restored' });
    }
  }

  dispose(): void {
    this.listeners.clear();
  }

  private allocateSlotId(): string {
    const id = `slot-${String(this.nextSlotSeq)}`;
    this.nextSlotSeq += 1;
    return id;
  }

  private generateTxId(prefix: string): string {
    const id = `inv:${prefix}:${String(this.clock.nowMs())}:${String(this.txAutoSeq)}`;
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
      }
    }
  }

  private appendAudit(entry: InventoryAuditEntry): void {
    this.auditHistory.push(entry);
    while (this.auditHistory.length > this.maxAuditEntries) {
      this.auditHistory.shift();
    }
    this.logger.debug?.('Inventory mutation', {
      action: entry.action,
      itemId: entry.itemId,
      quantity: entry.quantity,
      balanceAfter: entry.balanceAfter,
    });
  }

  private emit(event: InventoryChangeEvent): void {
    for (const listener of Array.from(this.listeners)) {
      listener(event);
    }
  }
}
