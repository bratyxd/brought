/**
 * Player profile, XP/level curve, unlocks, entitlements, lifetime stats,
 * and player preferences service (`brought/liveops`).
 */

import { SystemLiveOpsClock, type LiveOpsClock } from './clock';
import {
  playerProfileSchema,
  type PlayerProfile,
} from './schemas';
import {
  childLiveOpsLogger,
  type LiveOpsLoggerLike,
} from './types';
import {
  assertNonEmptyId,
  assertSafeNonNegativeInt,
  assertSafePositiveInt,
} from './utils';

export type ProfilePreferenceValue = string | number | boolean;

export type ProfileChangeKind =
  | 'displayName'
  | 'lastSeen'
  | 'xp'
  | 'unlock'
  | 'entitlement'
  | 'stat'
  | 'preference'
  | 'restored';

export interface ProfileChangeEvent {
  readonly kind: ProfileChangeKind;
  readonly profile: PlayerProfile;
}

export interface ProfileXpGainResult {
  readonly xpAdded: number;
  readonly previousLevel: number;
  readonly newLevel: number;
  readonly levelsGained: number;
  readonly xp: number;
  readonly totalXp: number;
  readonly xpToNextLevel: number;
}

export interface ProfileServiceOptions {
  readonly playerId?: string;
  readonly displayName?: string;
  readonly clock?: LiveOpsClock;
  /**
   * Returns XP required to advance from `level` to `level + 1`.
   * Defaults to `level * 100`.
   */
  readonly xpForNextLevel?: (level: number) => number;
  /** Optional maximum achievable level (`>= 1`). */
  readonly maxLevel?: number;
  readonly initialUnlocks?: readonly string[];
  readonly initialEntitlements?: readonly string[];
  readonly initialPreferences?: Readonly<Record<string, ProfilePreferenceValue>>;
  readonly logger?: LiveOpsLoggerLike;
}

const DEFAULT_XP_CURVE = (level: number): number => level * 100;

export class ProfileService {
  private readonly clock: LiveOpsClock;
  private readonly xpForNextLevelFn: (level: number) => number;
  private readonly maxLevel: number | undefined;
  private readonly logger: LiveOpsLoggerLike;
  private readonly listeners = new Set<(event: ProfileChangeEvent) => void>();

  private playerId: string;
  private displayName: string;
  private createdAtMs: number;
  private lastSeenAtMs: number;
  private level: number;
  private xp: number;
  private totalXp: number;
  private unlocks: Set<string>;
  private entitlements: Set<string>;
  private lifetimeStats: Record<string, number>;
  private preferences: Record<string, ProfilePreferenceValue>;
  private dirty = false;

  constructor(options: ProfileServiceOptions = {}) {
    this.clock = options.clock ?? new SystemLiveOpsClock();
    this.xpForNextLevelFn = options.xpForNextLevel ?? DEFAULT_XP_CURVE;
    this.maxLevel =
      options.maxLevel !== undefined
        ? assertSafePositiveInt(options.maxLevel, 'maxLevel')
        : undefined;
    this.logger = childLiveOpsLogger(options.logger, 'liveops.profile');

    const now = this.clock.nowMs();
    this.playerId = assertNonEmptyId(
      options.playerId ?? 'local-player',
      'playerId',
    );
    this.displayName = assertNonEmptyId(
      options.displayName ?? 'Player',
      'displayName',
    );
    this.createdAtMs = now;
    this.lastSeenAtMs = now;
    this.level = 1;
    this.xp = 0;
    this.totalXp = 0;
    this.unlocks = new Set(options.initialUnlocks ?? []);
    this.entitlements = new Set(options.initialEntitlements ?? []);
    this.lifetimeStats = {};
    this.preferences = { ...options.initialPreferences };
  }

  getPlayerId(): string {
    return this.playerId;
  }

  getDisplayName(): string {
    return this.displayName;
  }

  setDisplayName(displayName: string): void {
    const trimmed = assertNonEmptyId(displayName, 'displayName').trim();
    if (trimmed === this.displayName) {
      return;
    }
    this.displayName = trimmed;
    this.markDirtyAndEmit('displayName');
  }

  getCreatedAtMs(): number {
    return this.createdAtMs;
  }

  getLastSeenAtMs(): number {
    return this.lastSeenAtMs;
  }

  touchLastSeen(): number {
    const now = this.clock.nowMs();
    if (now !== this.lastSeenAtMs) {
      this.lastSeenAtMs = now;
      this.markDirtyAndEmit('lastSeen');
    }
    return this.lastSeenAtMs;
  }

  getLevel(): number {
    return this.level;
  }

  getXp(): number {
    return this.xp;
  }

  getTotalXp(): number {
    return this.totalXp;
  }

  getXpRequiredForNextLevel(level: number = this.level): number {
    assertSafePositiveInt(level, 'level');
    const required = this.xpForNextLevelFn(level);
    return assertSafePositiveInt(required, 'xpForNextLevel');
  }

  addXp(amount: number): ProfileXpGainResult {
    assertSafeNonNegativeInt(amount, 'xp amount');
    const previousLevel = this.level;

    if (amount === 0) {
      return {
        xpAdded: 0,
        previousLevel,
        newLevel: this.level,
        levelsGained: 0,
        xp: this.xp,
        totalXp: this.totalXp,
        xpToNextLevel: this.getXpRequiredForNextLevel(this.level),
      };
    }

    if (this.totalXp > Number.MAX_SAFE_INTEGER - amount) {
      throw new RangeError('Profile totalXp overflow.');
    }

    this.totalXp += amount;
    this.xp += amount;

    while (this.maxLevel === undefined || this.level < this.maxLevel) {
      const needed = this.getXpRequiredForNextLevel(this.level);
      if (this.xp < needed) {
        break;
      }
      this.xp -= needed;
      this.level += 1;
    }

    if (this.maxLevel !== undefined && this.level >= this.maxLevel) {
      this.level = this.maxLevel;
      this.xp = 0;
    }

    const levelsGained = this.level - previousLevel;
    if (levelsGained > 0) {
      this.logger.info('Player leveled up', {
        previousLevel,
        newLevel: this.level,
        levelsGained,
      });
    }

    this.markDirtyAndEmit('xp');

    return {
      xpAdded: amount,
      previousLevel,
      newLevel: this.level,
      levelsGained,
      xp: this.xp,
      totalXp: this.totalXp,
      xpToNextLevel: this.getXpRequiredForNextLevel(this.level),
    };
  }

  grantUnlock(unlockId: string): boolean {
    assertNonEmptyId(unlockId, 'unlockId');
    if (this.unlocks.has(unlockId)) {
      return false;
    }
    this.unlocks.add(unlockId);
    this.markDirtyAndEmit('unlock');
    return true;
  }

  revokeUnlock(unlockId: string): boolean {
    assertNonEmptyId(unlockId, 'unlockId');
    if (!this.unlocks.delete(unlockId)) {
      return false;
    }
    this.markDirtyAndEmit('unlock');
    return true;
  }

  hasUnlock(unlockId: string): boolean {
    return this.unlocks.has(unlockId);
  }

  getUnlocks(): readonly string[] {
    return [...this.unlocks].sort();
  }

  grantEntitlement(entitlementId: string): boolean {
    assertNonEmptyId(entitlementId, 'entitlementId');
    if (this.entitlements.has(entitlementId)) {
      return false;
    }
    this.entitlements.add(entitlementId);
    this.markDirtyAndEmit('entitlement');
    return true;
  }

  revokeEntitlement(entitlementId: string): boolean {
    assertNonEmptyId(entitlementId, 'entitlementId');
    if (!this.entitlements.delete(entitlementId)) {
      return false;
    }
    this.markDirtyAndEmit('entitlement');
    return true;
  }

  hasEntitlement(entitlementId: string): boolean {
    return this.entitlements.has(entitlementId);
  }

  getEntitlements(): readonly string[] {
    return [...this.entitlements].sort();
  }

  incrementStat(statKey: string, delta = 1): number {
    assertNonEmptyId(statKey, 'statKey');
    if (typeof delta !== 'number' || !Number.isFinite(delta)) {
      throw new RangeError(
        `stat delta must be a finite number, received ${String(delta)}.`,
      );
    }
    const next = (this.lifetimeStats[statKey] ?? 0) + delta;
    if (!Number.isFinite(next)) {
      throw new RangeError(`stat "${statKey}" overflow.`);
    }
    this.lifetimeStats[statKey] = next;
    if (delta !== 0) {
      this.markDirtyAndEmit('stat');
    }
    return next;
  }

  setStat(statKey: string, value: number): number {
    assertNonEmptyId(statKey, 'statKey');
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new RangeError(
        `stat value must be a finite number, received ${String(value)}.`,
      );
    }
    if (this.lifetimeStats[statKey] === value) {
      return value;
    }
    this.lifetimeStats[statKey] = value;
    this.markDirtyAndEmit('stat');
    return value;
  }

  getStat(statKey: string): number {
    return this.lifetimeStats[statKey] ?? 0;
  }

  getLifetimeStats(): Readonly<Record<string, number>> {
    return { ...this.lifetimeStats };
  }

  setPreference(key: string, value: ProfilePreferenceValue): void {
    assertNonEmptyId(key, 'preference key');
    if (typeof value === 'number' && !Number.isFinite(value)) {
      throw new RangeError(
        `preference "${key}" must be a finite number, received ${String(value)}.`,
      );
    }
    if (this.preferences[key] === value) {
      return;
    }
    this.preferences[key] = value;
    this.markDirtyAndEmit('preference');
  }

  getPreference<T extends ProfilePreferenceValue = ProfilePreferenceValue>(
    key: string,
  ): T | undefined {
    return this.preferences[key] as T | undefined;
  }

  removePreference(key: string): boolean {
    if (!(key in this.preferences)) {
      return false;
    }
    delete this.preferences[key];
    this.markDirtyAndEmit('preference');
    return true;
  }

  getPreferences(): Readonly<Record<string, ProfilePreferenceValue>> {
    return { ...this.preferences };
  }

  getProfile(): PlayerProfile {
    return this.snapshot();
  }

  isDirty(): boolean {
    return this.dirty;
  }

  markClean(): void {
    this.dirty = false;
  }

  onChange(listener: (event: ProfileChangeEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  snapshot(): PlayerProfile {
    return {
      playerId: this.playerId,
      displayName: this.displayName,
      createdAtMs: this.createdAtMs,
      lastSeenAtMs: this.lastSeenAtMs,
      level: this.level,
      xp: this.xp,
      totalXp: this.totalXp,
      unlocks: this.getUnlocks() as string[],
      entitlements: this.getEntitlements() as string[],
      lifetimeStats: { ...this.lifetimeStats },
      preferences: { ...this.preferences },
    };
  }

  restore(
    rawProfile: PlayerProfile,
    options: { readonly preserveDirty?: boolean; readonly silent?: boolean } = {},
  ): void {
    const parsed = playerProfileSchema.parse(rawProfile);
    this.playerId = parsed.playerId;
    this.displayName = parsed.displayName;
    this.createdAtMs = parsed.createdAtMs;
    this.lastSeenAtMs = parsed.lastSeenAtMs;
    this.level = parsed.level;
    this.xp = parsed.xp;
    this.totalXp = parsed.totalXp;
    this.unlocks = new Set(parsed.unlocks);
    this.entitlements = new Set(parsed.entitlements);
    this.lifetimeStats = { ...parsed.lifetimeStats };
    this.preferences = { ...parsed.preferences };
    if (!options.preserveDirty) {
      this.dirty = false;
    }
    if (!options.silent) {
      this.emit('restored');
    }
  }

  dispose(): void {
    this.listeners.clear();
  }

  private markDirtyAndEmit(kind: ProfileChangeKind): void {
    this.dirty = true;
    this.emit(kind);
  }

  private emit(kind: ProfileChangeKind): void {
    if (this.listeners.size === 0) {
      return;
    }
    const profile = this.snapshot();
    const event: ProfileChangeEvent = { kind, profile };
    for (const listener of Array.from(this.listeners)) {
      listener(event);
    }
  }
}
