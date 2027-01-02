/**
 * `brought/steam` — Universal Steamworks service, Steam Cloud save store,
 * Steam-ID namespace scoping, and stateful headless mock bridge.
 *
 * 100% browser / Electron renderer / Node / Vitest safe (ZERO Node.js or
 * Electron imports). Degrades gracefully to safe no-ops on Web and non-Steam
 * desktop runtimes so games need zero platform branching.
 *
 * Host/view/meta layer only — NEVER import inside deterministic `src/sim/`.
 */

import { getSteamBridge, isSteamRuntime } from '../core/runtime';
import {
  adaptSaveStorageToBackupStore,
  createAutoSaveStore,
  type BackupSaveStore,
} from '../save/backends';
import { base64ToBytes, bytesToBase64 } from '../save/codec';
import {
  filterPrimarySaveKeys,
  getBackupSaveKey,
  sanitizeSaveKey,
} from '../save/paths';
import type {
  BroughtGamepadTextInputOptions,
  BroughtSteamBridge,
  BroughtSteamCloudFileInfo,
  BroughtSteamConfig,
  BroughtSteamUserInfo,
  SaveSlotEnvelope,
  SaveSlotMeta,
  SaveStorageBackend,
  SaveStorageService,
} from '../shared/types';

export { getSteamBridge, isSteamRuntime };
export type {
  BroughtGamepadTextInputOptions,
  BroughtSteamBridge,
  BroughtSteamCloudFileInfo,
  BroughtSteamConfig,
  BroughtSteamUserInfo,
};

const SLOT_STORAGE_PREFIX = 'slots/';
const BINARY_STRING_PREFIX = 'BSAV_B64:';
const textEncoder = new TextEncoder();

// ============================================================================
// 1. Steam-ID Sanitization & Storage Namespace Scoping
// ============================================================================

/**
 * Normalizes a raw Steam ID into a strictly alphanumeric, filesystem-safe token
 * (up to 64 characters), or returns `null` when empty or invalid.
 */
export function sanitizeSteamId(steamId?: string | null): string | null {
  if (typeof steamId !== 'string') {
    return null;
  }
  const cleaned = steamId.replace(/[^a-zA-Z0-9]/g, '').slice(0, 64);
  return cleaned.length > 0 ? cleaned : null;
}

/**
 * Scopes a storage namespace (IndexedDB database name, `localStorage` prefix, or
 * save folder name) by a filesystem-normalized Steam ID so multi-account PCs never
 * collide. Falls back cleanly to the normalized `baseNamespace` when `steamId` is
 * absent or produces no alphanumeric characters.
 */
export function scopeStorageNamespaceForSteam(
  baseNamespace: string,
  steamId?: string | null,
): string {
  const normalizedBase =
    baseNamespace
      .trim()
      .replace(/[^a-zA-Z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'brought';
  const safeSteamId = sanitizeSteamId(steamId);
  if (safeSteamId === null) {
    return normalizedBase;
  }
  return `${normalizedBase}-steam-${safeSteamId}`;
}

// ============================================================================
// 2. Ergonomic Client Service (`createSteamService`)
// ============================================================================

/** Options for {@link createSteamService}. */
export interface SteamServiceOptions {
  /**
   * Explicit Steamworks bridge (e.g. from {@link createMockSteamBridge}).
   * Omit to auto-resolve `getSteamBridge()` from `window.broughtDesktop.steam`.
   * Pass `null` to force Web / non-Steam no-op mode.
   */
  readonly bridge?: BroughtSteamBridge | null;
}

/**
 * High-level Steamworks client wrapper extending {@link BroughtSteamBridge}.
 *
 * Every method catches bridge/IPC failures and degrades cleanly to safe no-op
 * defaults (`false`, `null`, `[]`) on Web and non-Steam runtimes — NEVER throws.
 */
export interface SteamService extends BroughtSteamBridge {
  /** `true` when an underlying Steamworks bridge is currently attached. */
  readonly hasBridge: boolean;
  /** Unlocks `name` and flushes via `storeStats()`. Returns `true` only when both succeed. */
  unlockAchievementAndStore(name: string): Promise<boolean>;
  /**
   * Increments integer stat `name` by `delta` (default `1`), optionally calling
   * `storeStats()` (`autoStore` defaults to `true`), and returns the new value or `null`.
   */
  incrementStatInt(
    name: string,
    delta?: number,
    autoStore?: boolean,
  ): Promise<number | null>;
  /** Clears a Steam Rich Presence key (`setRichPresence(key, null)`). */
  clearRichPresence(key: string): Promise<boolean>;
  /**
   * Resolves a Steam-ID-scoped storage namespace for the currently signed-in
   * Steam user, falling back to `baseNamespace` when Steam is unavailable.
   */
  getScopedStorageNamespace(baseNamespace: string): Promise<string>;
}

/**
 * Creates a safe, universal {@link SteamService} wrapping `window.broughtDesktop.steam`
 * (or an injected {@link BroughtSteamBridge}). Safe to call on Web, Electron, and Node.
 */
export function createSteamService(
  options: SteamServiceOptions = {},
): SteamService {
  const resolveBridge = (): BroughtSteamBridge | undefined =>
    options.bridge === undefined
      ? getSteamBridge()
      : (options.bridge ?? undefined);

  const isAvailable = async (): Promise<boolean> => {
    const bridge = resolveBridge();
    if (bridge === undefined) {
      return false;
    }
    try {
      return Boolean(await bridge.isAvailable());
    } catch {
      return false;
    }
  };

  const getUserInfo = async (): Promise<BroughtSteamUserInfo | null> => {
    const bridge = resolveBridge();
    if (bridge === undefined) {
      return null;
    }
    try {
      return (await bridge.getUserInfo()) ?? null;
    } catch {
      return null;
    }
  };

  const isSteamDeck = async (): Promise<boolean> => {
    const bridge = resolveBridge();
    if (bridge === undefined) {
      return false;
    }
    try {
      return Boolean(await bridge.isSteamDeck());
    } catch {
      return false;
    }
  };

  const unlockAchievement = async (name: string): Promise<boolean> => {
    if (typeof name !== 'string' || name.trim().length === 0) {
      return false;
    }
    const bridge = resolveBridge();
    if (bridge === undefined) {
      return false;
    }
    try {
      return Boolean(await bridge.unlockAchievement(name));
    } catch {
      return false;
    }
  };

  const clearAchievement = async (name: string): Promise<boolean> => {
    if (typeof name !== 'string' || name.trim().length === 0) {
      return false;
    }
    const bridge = resolveBridge();
    if (bridge === undefined) {
      return false;
    }
    try {
      return Boolean(await bridge.clearAchievement(name));
    } catch {
      return false;
    }
  };

  const getAchievement = async (name: string): Promise<boolean> => {
    if (typeof name !== 'string' || name.trim().length === 0) {
      return false;
    }
    const bridge = resolveBridge();
    if (bridge === undefined) {
      return false;
    }
    try {
      return Boolean(await bridge.getAchievement(name));
    } catch {
      return false;
    }
  };

  const getStatInt = async (name: string): Promise<number | null> => {
    if (typeof name !== 'string' || name.trim().length === 0) {
      return null;
    }
    const bridge = resolveBridge();
    if (bridge === undefined) {
      return null;
    }
    try {
      const value = await bridge.getStatInt(name);
      return typeof value === 'number' && Number.isFinite(value)
        ? Math.trunc(value)
        : null;
    } catch {
      return null;
    }
  };

  const setStatInt = async (name: string, value: number): Promise<boolean> => {
    if (
      typeof name !== 'string' ||
      name.trim().length === 0 ||
      typeof value !== 'number' ||
      !Number.isFinite(value)
    ) {
      return false;
    }
    const bridge = resolveBridge();
    if (bridge === undefined) {
      return false;
    }
    try {
      return Boolean(await bridge.setStatInt(name, Math.trunc(value)));
    } catch {
      return false;
    }
  };

  const storeStats = async (): Promise<boolean> => {
    const bridge = resolveBridge();
    if (bridge === undefined) {
      return false;
    }
    try {
      return Boolean(await bridge.storeStats());
    } catch {
      return false;
    }
  };

  const setRichPresence = async (
    key: string,
    value: string | null,
  ): Promise<boolean> => {
    if (typeof key !== 'string' || key.trim().length === 0) {
      return false;
    }
    const bridge = resolveBridge();
    if (bridge === undefined) {
      return false;
    }
    try {
      return Boolean(await bridge.setRichPresence(key, value));
    } catch {
      return false;
    }
  };

  const cloudIsEnabled = async (): Promise<boolean> => {
    const bridge = resolveBridge();
    if (bridge === undefined) {
      return false;
    }
    try {
      return Boolean(await bridge.cloudIsEnabled());
    } catch {
      return false;
    }
  };

  const cloudReadFile = async (name: string): Promise<string | null> => {
    if (typeof name !== 'string' || name.length === 0) {
      return null;
    }
    const bridge = resolveBridge();
    if (bridge === undefined) {
      return null;
    }
    try {
      const content = await bridge.cloudReadFile(name);
      return typeof content === 'string' ? content : null;
    } catch {
      return null;
    }
  };

  const cloudWriteFile = async (
    name: string,
    data: string,
  ): Promise<boolean> => {
    if (
      typeof name !== 'string' ||
      name.length === 0 ||
      typeof data !== 'string'
    ) {
      return false;
    }
    const bridge = resolveBridge();
    if (bridge === undefined) {
      return false;
    }
    try {
      return Boolean(await bridge.cloudWriteFile(name, data));
    } catch {
      return false;
    }
  };

  const cloudDeleteFile = async (name: string): Promise<boolean> => {
    if (typeof name !== 'string' || name.length === 0) {
      return false;
    }
    const bridge = resolveBridge();
    if (bridge === undefined) {
      return false;
    }
    try {
      return Boolean(await bridge.cloudDeleteFile(name));
    } catch {
      return false;
    }
  };

  const cloudListFiles = async (): Promise<
    readonly BroughtSteamCloudFileInfo[]
  > => {
    const bridge = resolveBridge();
    if (bridge === undefined) {
      return [];
    }
    try {
      const files = await bridge.cloudListFiles();
      return Array.isArray(files) ? files : [];
    } catch {
      return [];
    }
  };

  const showGamepadTextInput = async (
    inputOptions?: BroughtGamepadTextInputOptions,
  ): Promise<string | null> => {
    const bridge = resolveBridge();
    if (bridge === undefined) {
      return null;
    }
    try {
      const result = await bridge.showGamepadTextInput(inputOptions);
      return typeof result === 'string' ? result : null;
    } catch {
      return null;
    }
  };

  const unlockAchievementAndStore = async (name: string): Promise<boolean> => {
    const unlocked = await unlockAchievement(name);
    if (!unlocked) {
      return false;
    }
    return storeStats();
  };

  const incrementStatInt = async (
    name: string,
    delta: number = 1,
    autoStore: boolean = true,
  ): Promise<number | null> => {
    if (!Number.isFinite(delta)) {
      return null;
    }
    if (!(await isAvailable())) {
      return null;
    }
    const current = (await getStatInt(name)) ?? 0;
    const next = Math.trunc(current + Math.trunc(delta));
    const wrote = await setStatInt(name, next);
    if (!wrote) {
      return null;
    }
    if (autoStore) {
      await storeStats();
    }
    return next;
  };

  const clearRichPresence = (key: string): Promise<boolean> =>
    setRichPresence(key, null);

  const getScopedStorageNamespace = async (
    baseNamespace: string,
  ): Promise<string> => {
    const info = await getUserInfo();
    return scopeStorageNamespaceForSteam(baseNamespace, info?.steamId);
  };

  return {
    get hasBridge(): boolean {
      return resolveBridge() !== undefined;
    },
    isAvailable,
    getUserInfo,
    isSteamDeck,
    unlockAchievement,
    clearAchievement,
    getAchievement,
    getStatInt,
    setStatInt,
    storeStats,
    setRichPresence,
    cloudIsEnabled,
    cloudReadFile,
    cloudWriteFile,
    cloudDeleteFile,
    cloudListFiles,
    showGamepadTextInput,
    unlockAchievementAndStore,
    incrementStatInt,
    clearRichPresence,
    getScopedStorageNamespace,
  };
}

// ============================================================================
// 3. Stateful In-Memory Mock Steam Bridge (Headless Vitest & Non-Steam Dev)
// ============================================================================

/** Configuration options for {@link createMockSteamBridge}. */
export interface MockSteamBridgeOptions {
  /** Initial Steam availability state. Defaults to `true`. */
  readonly available?: boolean;
  /** Mock Steam64 ID string. Defaults to `'76561198000000001'`. */
  readonly steamId?: string;
  /** Mock Steam display name. Defaults to `'SteamPlayer'`. */
  readonly personaName?: string;
  /** Simulate running on Steam Deck hardware. Defaults to `false`. */
  readonly isSteamDeck?: boolean;
  /** Numeric Steam App ID. Defaults to `480` (Spacewar). */
  readonly appId?: number;
  /** Initial Steam Cloud enabled state. Defaults to `true`. */
  readonly cloudEnabled?: boolean;
  /** Pre-populated achievement states (`name -> unlocked`). */
  readonly initialAchievements?: Readonly<Record<string, boolean>>;
  /** Pre-populated integer stats (`name -> value`). */
  readonly initialStats?: Readonly<Record<string, number>>;
  /** Pre-populated Rich Presence keys (`key -> value`). */
  readonly initialRichPresence?: Readonly<Record<string, string>>;
  /** Pre-populated Steam Cloud files (`fileName -> utf8Data`). */
  readonly initialCloudFiles?: Readonly<Record<string, string>>;
  /** Optional handler simulating Steam Deck / Big Picture on-screen keyboard input. */
  readonly gamepadTextInputHandler?: (
    options?: BroughtGamepadTextInputOptions,
  ) => string | null | Promise<string | null>;
}

/**
 * Stateful in-memory {@link BroughtSteamBridge} with inspection and fault-injection
 * controls for headless Vitest suites and non-Steam local development.
 */
export interface MockSteamBridge extends BroughtSteamBridge {
  /** Toggle whether the mock Steam client is connected/available. */
  setAvailable(available: boolean): void;
  /** Toggle whether Steam Cloud is enabled for this mock session. */
  setCloudEnabled(enabled: boolean): void;
  /** Toggle whether the mock session reports running on Steam Deck. */
  setSteamDeck(isDeck: boolean): void;
  /** Snapshot of all tracked achievement flags. */
  getAchievementsSnapshot(): Readonly<Record<string, boolean>>;
  /** Snapshot of all tracked integer stats. */
  getStatsSnapshot(): Readonly<Record<string, number>>;
  /** Snapshot of all active Rich Presence entries. */
  getRichPresenceSnapshot(): Readonly<Record<string, string>>;
  /** Snapshot of all stored Steam Cloud files (`name -> content`). */
  getCloudFilesSnapshot(): Readonly<Record<string, string>>;
  /** Number of successful `storeStats()` calls recorded. */
  getStoreStatsCallCount(): number;
  /** Restores all mutable state back to the initial options. */
  reset(): void;
}

/**
 * Creates a full stateful in-memory {@link MockSteamBridge} for headless Vitest
 * tests and local non-Steam development.
 */
export function createMockSteamBridge(
  options: MockSteamBridgeOptions = {},
): MockSteamBridge {
  const defaultAvailable = options.available ?? true;
  const steamId = options.steamId ?? '76561198000000001';
  const personaName = options.personaName ?? 'SteamPlayer';
  const defaultIsSteamDeck = options.isSteamDeck ?? false;
  const appId = options.appId ?? 480;
  const defaultCloudEnabled = options.cloudEnabled ?? true;

  let available = defaultAvailable;
  let isDeck = defaultIsSteamDeck;
  let cloudEnabled = defaultCloudEnabled;
  let storeStatsCalls = 0;

  const achievements = new Map<string, boolean>();
  const stats = new Map<string, number>();
  const richPresence = new Map<string, string>();
  const cloudFiles = new Map<string, string>();

  const seedInitialState = (): void => {
    available = defaultAvailable;
    isDeck = defaultIsSteamDeck;
    cloudEnabled = defaultCloudEnabled;
    storeStatsCalls = 0;
    achievements.clear();
    stats.clear();
    richPresence.clear();
    cloudFiles.clear();

    if (options.initialAchievements !== undefined) {
      for (const [k, v] of Object.entries(options.initialAchievements)) {
        achievements.set(k, Boolean(v));
      }
    }
    if (options.initialStats !== undefined) {
      for (const [k, v] of Object.entries(options.initialStats)) {
        if (Number.isFinite(v)) {
          stats.set(k, Math.trunc(v));
        }
      }
    }
    if (options.initialRichPresence !== undefined) {
      for (const [k, v] of Object.entries(options.initialRichPresence)) {
        if (v.length > 0) {
          richPresence.set(k, v);
        }
      }
    }
    if (options.initialCloudFiles !== undefined) {
      for (const [k, v] of Object.entries(options.initialCloudFiles)) {
        cloudFiles.set(k, v);
      }
    }
  };

  seedInitialState();

  return {
    isAvailable(): Promise<boolean> {
      return Promise.resolve(available);
    },
    getUserInfo(): Promise<BroughtSteamUserInfo | null> {
      if (!available) {
        return Promise.resolve(null);
      }
      return Promise.resolve({
        steamId,
        personaName,
        isSteamDeck: isDeck,
        appId,
      });
    },
    isSteamDeck(): Promise<boolean> {
      return Promise.resolve(available ? isDeck : false);
    },
    unlockAchievement(name: string): Promise<boolean> {
      if (!available || typeof name !== 'string' || name.trim().length === 0) {
        return Promise.resolve(false);
      }
      achievements.set(name, true);
      return Promise.resolve(true);
    },
    clearAchievement(name: string): Promise<boolean> {
      if (!available || typeof name !== 'string' || name.trim().length === 0) {
        return Promise.resolve(false);
      }
      achievements.set(name, false);
      return Promise.resolve(true);
    },
    getAchievement(name: string): Promise<boolean> {
      if (!available || typeof name !== 'string' || name.trim().length === 0) {
        return Promise.resolve(false);
      }
      return Promise.resolve(achievements.get(name) === true);
    },
    getStatInt(name: string): Promise<number | null> {
      if (!available || typeof name !== 'string' || name.trim().length === 0) {
        return Promise.resolve(null);
      }
      const value = stats.get(name);
      return Promise.resolve(value === undefined ? null : value);
    },
    setStatInt(name: string, value: number): Promise<boolean> {
      if (
        !available ||
        typeof name !== 'string' ||
        name.trim().length === 0 ||
        typeof value !== 'number' ||
        !Number.isFinite(value)
      ) {
        return Promise.resolve(false);
      }
      stats.set(name, Math.trunc(value));
      return Promise.resolve(true);
    },
    storeStats(): Promise<boolean> {
      if (!available) {
        return Promise.resolve(false);
      }
      storeStatsCalls += 1;
      return Promise.resolve(true);
    },
    setRichPresence(key: string, value: string | null): Promise<boolean> {
      if (!available || typeof key !== 'string' || key.trim().length === 0) {
        return Promise.resolve(false);
      }
      if (value === null || value === '') {
        richPresence.delete(key);
      } else {
        richPresence.set(key, value);
      }
      return Promise.resolve(true);
    },
    cloudIsEnabled(): Promise<boolean> {
      return Promise.resolve(available && cloudEnabled);
    },
    cloudReadFile(name: string): Promise<string | null> {
      if (!available || !cloudEnabled || typeof name !== 'string' || name.length === 0) {
        return Promise.resolve(null);
      }
      return Promise.resolve(cloudFiles.get(name) ?? null);
    },
    cloudWriteFile(name: string, data: string): Promise<boolean> {
      if (
        !available ||
        !cloudEnabled ||
        typeof name !== 'string' ||
        name.length === 0 ||
        typeof data !== 'string'
      ) {
        return Promise.resolve(false);
      }
      cloudFiles.set(name, data);
      return Promise.resolve(true);
    },
    cloudDeleteFile(name: string): Promise<boolean> {
      if (!available || !cloudEnabled || typeof name !== 'string' || name.length === 0) {
        return Promise.resolve(false);
      }
      return Promise.resolve(cloudFiles.delete(name));
    },
    cloudListFiles(): Promise<readonly BroughtSteamCloudFileInfo[]> {
      if (!available || !cloudEnabled) {
        return Promise.resolve([]);
      }
      const list: BroughtSteamCloudFileInfo[] = [];
      for (const [name, content] of cloudFiles.entries()) {
        list.push({
          name,
          size: textEncoder.encode(content).byteLength,
        });
      }
      list.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      return Promise.resolve(list);
    },
    async showGamepadTextInput(
      inputOptions?: BroughtGamepadTextInputOptions,
    ): Promise<string | null> {
      if (!available) {
        return null;
      }
      if (options.gamepadTextInputHandler !== undefined) {
        return (await options.gamepadTextInputHandler(inputOptions)) ?? null;
      }
      return inputOptions?.existingText ?? null;
    },
    setAvailable(next: boolean): void {
      available = Boolean(next);
    },
    setCloudEnabled(next: boolean): void {
      cloudEnabled = Boolean(next);
    },
    setSteamDeck(next: boolean): void {
      isDeck = Boolean(next);
    },
    getAchievementsSnapshot(): Readonly<Record<string, boolean>> {
      return Object.fromEntries(achievements.entries());
    },
    getStatsSnapshot(): Readonly<Record<string, number>> {
      return Object.fromEntries(stats.entries());
    },
    getRichPresenceSnapshot(): Readonly<Record<string, string>> {
      return Object.fromEntries(richPresence.entries());
    },
    getCloudFilesSnapshot(): Readonly<Record<string, string>> {
      return Object.fromEntries(cloudFiles.entries());
    },
    getStoreStatsCallCount(): number {
      return storeStatsCalls;
    },
    reset(): void {
      seedInitialState();
    },
  };
}

// ============================================================================
// 4. Steam Cloud Save Store (`BackupSaveStore` with Seamless Local/Web Fallback)
// ============================================================================

/** Configuration options for {@link createSteamCloudSaveStore}. */
export interface SteamCloudSaveStoreOptions {
  /**
   * Explicit Steamworks bridge (defaults to auto-detecting `getSteamBridge()`).
   * Pass `null` to force fallback-only mode.
   */
  readonly bridge?: BroughtSteamBridge | null;
  /**
   * Fallback {@link BackupSaveStore} / {@link SaveStorageService} used whenever
   * Steam Cloud is unavailable, disabled, or running on Web.
   * Defaults to `createAutoSaveStore({ namespace })`.
   */
  readonly fallback?: BackupSaveStore | SaveStorageService;
  /** Optional storage namespace forwarded to default `createAutoSaveStore()`. */
  readonly namespace?: string;
  /** Optional filename prefix prepended to keys stored in Steam Cloud (e.g. `'saves/'`). */
  readonly prefix?: string;
  /**
   * When `true` (default), mirror writes and deletes to `fallback` alongside Steam Cloud
   * so offline launches retain the latest local copy and `.bak` backups.
   */
  readonly writeThroughLocal?: boolean;
}

function normalizeCloudPrefix(rawPrefix: string | undefined): string {
  if (rawPrefix === undefined) {
    return '';
  }
  const cleaned = rawPrefix
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .split('/')
    .filter((seg) => seg.length > 0 && seg !== '.' && seg !== '..')
    .join('/');
  if (cleaned.length === 0) {
    return '';
  }
  if (rawPrefix.endsWith('/')) {
    return `${cleaned}/`;
  }
  const hasTrailingSep =
    rawPrefix.endsWith('_') ||
    rawPrefix.endsWith('-') ||
    rawPrefix.endsWith('.');
  return hasTrailingSep ? cleaned : `${cleaned}/`;
}

function encodeBytesAsCloudString(bytes: Uint8Array): string {
  return `${BINARY_STRING_PREFIX}${bytesToBase64(bytes)}`;
}

function decodeCloudStringToBytes(raw: string): Uint8Array {
  if (raw.startsWith(BINARY_STRING_PREFIX)) {
    return base64ToBytes(raw.slice(BINARY_STRING_PREFIX.length));
  }
  return textEncoder.encode(raw);
}

function parseSlotEnvelope<TSnapshot>(
  raw: string | null,
): SaveSlotEnvelope<TSnapshot> | null {
  if (raw === null) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as Partial<SaveSlotEnvelope<TSnapshot>>;
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      typeof parsed.formatVersion === 'number' &&
      typeof parsed.meta === 'object' &&
      parsed.meta !== null &&
      typeof parsed.meta.slotId === 'string' &&
      typeof parsed.meta.savedAt === 'string'
    ) {
      return parsed as SaveSlotEnvelope<TSnapshot>;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Creates a {@link BackupSaveStore} backed by Steam Cloud (`ISteamRemoteStorage`)
 * that plugs directly into `createUnifiedSaveSystem` from `brought/save`.
 *
 * Capabilities:
 * - Stores binary `Uint8Array` BSAV containers cleanly via prefixed Base64 (`BSAV_B64:`)
 *   and plain UTF-8 text (e.g. `settings.json`) verbatim in Steam Cloud.
 * - Full primary + `.bak` rotation on Steam Cloud for crash-safe corruption recovery.
 * - Optional local write-through mirroring (`writeThroughLocal: true` by default).
 * - Seamless automatic fallback to Electron `userData` / IndexedDB / `localStorage` /
 *   Memory whenever Steam Cloud is unavailable, disabled, or running on Web.
 */
export function createSteamCloudSaveStore(
  options: SteamCloudSaveStoreOptions = {},
): BackupSaveStore {
  const cloudPrefix = normalizeCloudPrefix(options.prefix);
  const writeThroughLocal = options.writeThroughLocal ?? true;
  let resolvedFallback: BackupSaveStore | null =
    options.fallback !== undefined
      ? adaptSaveStorageToBackupStore(options.fallback)
      : null;

  const getFallback = (): BackupSaveStore => {
    if (resolvedFallback === null) {
      resolvedFallback = createAutoSaveStore(
        options.namespace !== undefined ? { namespace: options.namespace } : {},
      );
    }
    return resolvedFallback;
  };

  const resolveBridge = (): BroughtSteamBridge | undefined =>
    options.bridge === undefined
      ? getSteamBridge()
      : (options.bridge ?? undefined);

  const getActiveCloudBridge = async (): Promise<BroughtSteamBridge | null> => {
    const bridge = resolveBridge();
    if (bridge === undefined) {
      return null;
    }
    try {
      const available = await bridge.isAvailable();
      if (!available) {
        return null;
      }
      const enabled = await bridge.cloudIsEnabled();
      return enabled ? bridge : null;
    } catch {
      return null;
    }
  };

  const toCloudKey = (key: string): string => `${cloudPrefix}${key}`;

  const writeCloudString = async (
    bridge: BroughtSteamBridge,
    cloudKey: string,
    payload: string,
  ): Promise<boolean> => {
    try {
      return Boolean(await bridge.cloudWriteFile(cloudKey, payload));
    } catch {
      return false;
    }
  };

  const readRaw = async (key: string): Promise<string | null> => {
    const bridge = await getActiveCloudBridge();
    if (bridge === null) {
      return getFallback().readRaw(key);
    }
    try {
      return await bridge.cloudReadFile(toCloudKey(key));
    } catch {
      return null;
    }
  };

  const readBackup = async (key: string): Promise<string | null> => {
    const bridge = await getActiveCloudBridge();
    if (bridge === null) {
      return getFallback().readBackup(key);
    }
    try {
      return await bridge.cloudReadFile(toCloudKey(getBackupSaveKey(key)));
    } catch {
      return null;
    }
  };

  const writeRaw = async (key: string, data: string): Promise<void> => {
    const bridge = await getActiveCloudBridge();
    if (bridge === null) {
      await getFallback().writeRaw(key, data);
      return;
    }
    const wrote = await writeCloudString(bridge, toCloudKey(key), data);
    if (writeThroughLocal) {
      await getFallback().writeRaw(key, data);
    } else if (!wrote) {
      throw new Error(`Steam Cloud write failed for '${key}'.`);
    }
  };

  const writeWithBackup = async (
    key: string,
    data: string,
    createBackup: boolean = true,
  ): Promise<void> => {
    const bridge = await getActiveCloudBridge();
    if (bridge === null) {
      await getFallback().writeWithBackup(key, data, createBackup);
      return;
    }
    const primaryCloudKey = toCloudKey(key);
    if (createBackup) {
      try {
        const existing = await bridge.cloudReadFile(primaryCloudKey);
        if (existing !== null) {
          await writeCloudString(
            bridge,
            toCloudKey(getBackupSaveKey(key)),
            existing,
          );
        }
      } catch {
        // Proceed with primary write even if backup read fails.
      }
    }
    const wrote = await writeCloudString(bridge, primaryCloudKey, data);
    if (writeThroughLocal) {
      await getFallback().writeWithBackup(key, data, createBackup);
    } else if (!wrote) {
      throw new Error(`Steam Cloud write failed for '${key}'.`);
    }
  };

  const removeRaw = async (key: string): Promise<void> => {
    const bridge = await getActiveCloudBridge();
    if (bridge === null) {
      await getFallback().removeRaw(key);
      return;
    }
    try {
      await bridge.cloudDeleteFile(toCloudKey(key));
    } catch {
      // Ignore missing cloud file deletion errors.
    }
    if (writeThroughLocal) {
      await getFallback().removeRaw(key);
    }
  };

  const removeWithBackup = async (
    key: string,
    removeBackup: boolean = true,
  ): Promise<void> => {
    const bridge = await getActiveCloudBridge();
    if (bridge === null) {
      await getFallback().removeWithBackup(key, removeBackup);
      return;
    }
    try {
      await bridge.cloudDeleteFile(toCloudKey(key));
    } catch {
      // Ignore missing cloud file deletion errors.
    }
    if (removeBackup) {
      try {
        await bridge.cloudDeleteFile(toCloudKey(getBackupSaveKey(key)));
      } catch {
        // Ignore missing backup deletion errors.
      }
    }
    if (writeThroughLocal) {
      await getFallback().removeWithBackup(key, removeBackup);
    }
  };

  const listKeys = async (prefix?: string): Promise<readonly string[]> => {
    const bridge = await getActiveCloudBridge();
    if (bridge === null) {
      return getFallback().listKeys(prefix);
    }
    try {
      const files = await bridge.cloudListFiles();
      const stripped: string[] = [];
      for (const file of files) {
        if (cloudPrefix.length === 0) {
          stripped.push(file.name);
        } else if (file.name.startsWith(cloudPrefix)) {
          stripped.push(file.name.slice(cloudPrefix.length));
        }
      }
      return filterPrimarySaveKeys(stripped, prefix);
    } catch {
      return [];
    }
  };

  const readBytes = async (key: string): Promise<Uint8Array | null> => {
    const bridge = await getActiveCloudBridge();
    if (bridge === null) {
      return getFallback().readBytes(key);
    }
    try {
      const raw = await bridge.cloudReadFile(toCloudKey(key));
      return raw === null ? null : decodeCloudStringToBytes(raw);
    } catch {
      return null;
    }
  };

  const readBackupBytes = async (key: string): Promise<Uint8Array | null> => {
    const bridge = await getActiveCloudBridge();
    if (bridge === null) {
      return getFallback().readBackupBytes(key);
    }
    try {
      const raw = await bridge.cloudReadFile(toCloudKey(getBackupSaveKey(key)));
      return raw === null ? null : decodeCloudStringToBytes(raw);
    } catch {
      return null;
    }
  };

  const writeBytesRaw = async (
    key: string,
    data: Uint8Array,
  ): Promise<void> => {
    const bridge = await getActiveCloudBridge();
    if (bridge === null) {
      await getFallback().writeBytesRaw(key, data);
      return;
    }
    // Steam Cloud IPC is UTF-8 string-based (`BSAV_B64:`), whereas write-through
    // passes raw `Uint8Array` bytes directly to binary-capable local fallbacks
    // (Electron `writeBytes`, IndexedDB, Memory) with zero redundant Base64 encoding.
    const encoded = encodeBytesAsCloudString(data);
    const wrote = await writeCloudString(bridge, toCloudKey(key), encoded);
    if (writeThroughLocal) {
      await getFallback().writeBytesRaw(key, data);
    } else if (!wrote) {
      throw new Error(`Steam Cloud binary write failed for '${key}'.`);
    }
  };

  const writeBytesWithBackup = async (
    key: string,
    data: Uint8Array,
    createBackup: boolean = true,
  ): Promise<void> => {
    const bridge = await getActiveCloudBridge();
    if (bridge === null) {
      await getFallback().writeBytesWithBackup(key, data, createBackup);
      return;
    }
    const primaryCloudKey = toCloudKey(key);
    if (createBackup) {
      try {
        const existing = await bridge.cloudReadFile(primaryCloudKey);
        if (existing !== null) {
          await writeCloudString(
            bridge,
            toCloudKey(getBackupSaveKey(key)),
            existing,
          );
        }
      } catch {
        // Proceed with primary write even if backup read fails.
      }
    }
    const encoded = encodeBytesAsCloudString(data);
    const wrote = await writeCloudString(bridge, primaryCloudKey, encoded);
    if (writeThroughLocal) {
      // Mirror raw binary bytes directly to local fallback (zero double Base64 on Electron/IDB).
      await getFallback().writeBytesWithBackup(key, data, createBackup);
    } else if (!wrote) {
      throw new Error(`Steam Cloud binary write failed for '${key}'.`);
    }
  };

  const slotKey = (slotId: string): string =>
    `${SLOT_STORAGE_PREFIX}${sanitizeSaveKey(slotId, 'slot')}`;

  return {
    isHeadless: false,
    backend: 'steam-cloud' as SaveStorageBackend,
    readRaw,
    writeRaw,
    removeRaw,
    listKeys,
    readBackup,
    writeWithBackup,
    removeWithBackup,
    readBytes,
    readBackupBytes,
    writeBytesRaw,
    writeBytesWithBackup,
    async saveSlot<TSnapshot = unknown>(
      slotId: string,
      envelope: SaveSlotEnvelope<TSnapshot>,
    ): Promise<void> {
      await writeWithBackup(slotKey(slotId), JSON.stringify(envelope), true);
    },
    async loadSlot<TSnapshot = unknown>(
      slotId: string,
    ): Promise<SaveSlotEnvelope<TSnapshot> | null> {
      const key = slotKey(slotId);
      const primary = parseSlotEnvelope<TSnapshot>(await readRaw(key));
      if (primary !== null) {
        return primary;
      }
      return parseSlotEnvelope<TSnapshot>(await readBackup(key));
    },
    async deleteSlot(slotId: string): Promise<void> {
      await removeWithBackup(slotKey(slotId), true);
    },
    async listSlots(): Promise<readonly SaveSlotMeta[]> {
      const keys = await listKeys(SLOT_STORAGE_PREFIX);
      const metas: SaveSlotMeta[] = [];
      for (const key of keys) {
        const env =
          parseSlotEnvelope(await readRaw(key)) ??
          parseSlotEnvelope(await readBackup(key));
        if (env !== null) {
          metas.push(env.meta);
        }
      }
      return metas;
    },
    async hasSlot(slotId: string): Promise<boolean> {
      const key = slotKey(slotId);
      const primary = await readRaw(key);
      if (primary !== null) {
        return true;
      }
      const backup = await readBackup(key);
      return backup !== null;
    },
    revealStorageDir(): Promise<boolean> {
      const fb = getFallback();
      return fb.revealStorageDir ? fb.revealStorageDir() : Promise.resolve(false);
    },
    dispose(): void {
      resolvedFallback?.dispose?.();
    },
  };
}
