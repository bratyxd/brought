import * as Result from '@typeonce/ritmo/Result';
import type { Runtime } from '@typeonce/ritmo/Runtime';
import * as Snapshot from '@typeonce/ritmo/Snapshot';
import type { z } from 'zod';

import type {
  BroughtDesktopBridge,
  BroughtDesktopStorageBridge,
  SaveSlotEnvelope,
  SaveSlotMeta,
  SaveStorageService,
} from '../shared/types';
import { getDesktopBridge } from './runtime';

const SLOT_PREFIX = 'slots/';
const SLOT_SUFFIX = '.json';

function compareCodeUnit(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function validateStorageKey(key: string): string {
  const trimmed = key.trim();
  if (
    trimmed.length === 0 ||
    trimmed.includes('\0') ||
    trimmed.startsWith('/') ||
    trimmed.startsWith('\\') ||
    trimmed.includes('..') ||
    /^[a-zA-Z]:/.test(trimmed)
  ) {
    throw new Error(`Invalid storage key "${key}".`);
  }
  return trimmed;
}

function slotIdToKey(slotId: string): string {
  const trimmed = slotId.trim();
  if (
    trimmed.length === 0 ||
    !/^[a-zA-Z0-9._-]+$/.test(trimmed) ||
    trimmed === '.' ||
    trimmed === '..'
  ) {
    throw new Error(
      `Invalid save slotId "${slotId}": use only letters, digits, ".", "_", or "-".`,
    );
  }
  return `${SLOT_PREFIX}${trimmed}${SLOT_SUFFIX}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseSlotEnvelope<TSnapshot = unknown>(
  raw: string,
): SaveSlotEnvelope<TSnapshot> | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) {
      return null;
    }
    if (
      typeof parsed.formatVersion !== 'number' ||
      !Number.isSafeInteger(parsed.formatVersion) ||
      parsed.formatVersion < 1 ||
      !isRecord(parsed.meta) ||
      typeof parsed.meta.slotId !== 'string' ||
      parsed.meta.slotId.length === 0 ||
      typeof parsed.meta.savedAt !== 'string'
    ) {
      return null;
    }
    if (!Object.prototype.hasOwnProperty.call(parsed, 'snapshot')) {
      return null;
    }
    return parsed as unknown as SaveSlotEnvelope<TSnapshot>;
  } catch {
    return null;
  }
}

interface RawStorageAdapter {
  readonly isHeadless: boolean;
  readonly backend: SaveStorageService['backend'];
  readRaw(key: string): Promise<string | null>;
  writeRaw(key: string, data: string): Promise<void>;
  removeRaw(key: string): Promise<void>;
  listKeys(prefix?: string): Promise<readonly string[]>;
  revealStorageDir?(): Promise<boolean>;
}

function buildSaveStorageService(
  adapter: RawStorageAdapter,
): SaveStorageService {
  const readRaw = (key: string): Promise<string | null> =>
    adapter.readRaw(validateStorageKey(key));
  const writeRaw = (key: string, data: string): Promise<void> =>
    adapter.writeRaw(validateStorageKey(key), data);
  const removeRaw = (key: string): Promise<void> =>
    adapter.removeRaw(validateStorageKey(key));
  const listKeys = async (prefix?: string): Promise<readonly string[]> => {
    const keys = await adapter.listKeys(prefix);
    return [...keys].sort(compareCodeUnit);
  };

  return {
    isHeadless: adapter.isHeadless,
    backend: adapter.backend,
    readRaw,
    writeRaw,
    removeRaw,
    listKeys,
    async saveSlot<TSnapshot = unknown>(
      slotId: string,
      envelope: SaveSlotEnvelope<TSnapshot>,
    ): Promise<void> {
      const key = slotIdToKey(slotId);
      await adapter.writeRaw(key, JSON.stringify(envelope));
    },
    async loadSlot<TSnapshot = unknown>(
      slotId: string,
    ): Promise<SaveSlotEnvelope<TSnapshot> | null> {
      const key = slotIdToKey(slotId);
      const raw = await adapter.readRaw(key);
      if (raw === null) {
        return null;
      }
      return parseSlotEnvelope<TSnapshot>(raw);
    },
    async deleteSlot(slotId: string): Promise<void> {
      const key = slotIdToKey(slotId);
      await adapter.removeRaw(key);
    },
    async listSlots(): Promise<readonly SaveSlotMeta[]> {
      const keys = await listKeys(SLOT_PREFIX);
      const metas: SaveSlotMeta[] = [];
      for (let i = 0; i < keys.length; i++) {
        const key = keys[i]!;
        if (!key.endsWith(SLOT_SUFFIX)) {
          continue;
        }
        const raw = await adapter.readRaw(key);
        if (raw === null) {
          continue;
        }
        const envelope = parseSlotEnvelope(raw);
        if (envelope !== null) {
          metas.push(envelope.meta);
        }
      }
      metas.sort((a, b) => compareCodeUnit(a.slotId, b.slotId));
      return metas;
    },
    async hasSlot(slotId: string): Promise<boolean> {
      const key = slotIdToKey(slotId);
      const raw = await adapter.readRaw(key);
      return raw !== null;
    },
    ...(adapter.revealStorageDir !== undefined
      ? { revealStorageDir: () => adapter.revealStorageDir!() }
      : {}),
  };
}

// ── Memory, Web, Desktop & Auto Save Stores ─────────────────────────────

/**
 * Creates a zero-DOM, in-memory {@link SaveStorageService} for headless Node
 * Vitest suites, deterministic bots, and preview sandboxes.
 */
export function createMemorySaveStore(
  initial?: Readonly<Record<string, string>>,
): SaveStorageService {
  const store = new Map<string, string>();
  if (initial !== undefined) {
    for (const [key, value] of Object.entries(initial)) {
      store.set(validateStorageKey(key), value);
    }
  }

  return buildSaveStorageService({
    isHeadless: true,
    backend: 'memory',
    readRaw(key): Promise<string | null> {
      return Promise.resolve(store.get(key) ?? null);
    },
    writeRaw(key, data): Promise<void> {
      store.set(key, data);
      return Promise.resolve();
    },
    removeRaw(key): Promise<void> {
      store.delete(key);
      return Promise.resolve();
    },
    listKeys(prefix): Promise<readonly string[]> {
      const keys: string[] = [];
      for (const key of store.keys()) {
        if (prefix === undefined || key.startsWith(prefix)) {
          keys.push(key);
        }
      }
      keys.sort(compareCodeUnit);
      return Promise.resolve(keys);
    },
  });
}

/** Structural subset of Web `Storage` (`localStorage`) accepted by {@link createWebSaveStore}. */
export interface WebStorageLike {
  readonly length: number;
  key(index: number): string | null;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** Options for {@link createWebSaveStore}. */
export interface WebSaveStoreOptions {
  /** Key prefix namespace isolating saves per game (defaults to `'brought'`). */
  readonly namespace?: string;
  /** Optional injected Web `Storage` implementation (defaults to `globalThis.localStorage` looked up safely at call time). */
  readonly storage?: WebStorageLike | null;
}

function getGlobalLocalStorage(): WebStorageLike | null {
  try {
    const candidate = (globalThis as { readonly localStorage?: unknown })
      .localStorage;
    if (
      typeof candidate === 'object' &&
      candidate !== null &&
      typeof (candidate as Partial<WebStorageLike>).getItem === 'function' &&
      typeof (candidate as Partial<WebStorageLike>).setItem === 'function' &&
      typeof (candidate as Partial<WebStorageLike>).removeItem === 'function' &&
      typeof (candidate as Partial<WebStorageLike>).key === 'function'
    ) {
      return candidate as WebStorageLike;
    }
  } catch {
    // Accessing localStorage can throw SecurityError in restricted iframes.
  }
  return null;
}

/**
 * Creates a browser {@link SaveStorageService} backed by `localStorage`,
 * guarding `globalThis.localStorage` strictly at call time with ZERO top-level
 * DOM references.
 */
export function createWebSaveStore(
  options: WebSaveStoreOptions = {},
): SaveStorageService {
  const namespace = (options.namespace ?? 'brought').trim() || 'brought';
  const keyPrefix = `${namespace}:`;

  const resolveStorage = (): WebStorageLike | null => {
    if (options.storage !== undefined) {
      return options.storage;
    }
    return getGlobalLocalStorage();
  };

  return buildSaveStorageService({
    isHeadless: false,
    backend: 'web',
    readRaw(key): Promise<string | null> {
      const storage = resolveStorage();
      if (storage === null) {
        return Promise.resolve(null);
      }
      return Promise.resolve(storage.getItem(`${keyPrefix}${key}`));
    },
    writeRaw(key, data): Promise<void> {
      const storage = resolveStorage();
      if (storage === null) {
        return Promise.reject(
          new Error('Web localStorage is unavailable in this environment.'),
        );
      }
      storage.setItem(`${keyPrefix}${key}`, data);
      return Promise.resolve();
    },
    removeRaw(key): Promise<void> {
      const storage = resolveStorage();
      if (storage === null) {
        return Promise.resolve();
      }
      storage.removeItem(`${keyPrefix}${key}`);
      return Promise.resolve();
    },
    listKeys(prefix): Promise<readonly string[]> {
      const storage = resolveStorage();
      if (storage === null) {
        return Promise.resolve([]);
      }
      const keys: string[] = [];
      for (let i = 0; i < storage.length; i++) {
        const fullKey = storage.key(i);
        if (fullKey === null || !fullKey.startsWith(keyPrefix)) {
          continue;
        }
        const stripped = fullKey.slice(keyPrefix.length);
        if (prefix === undefined || stripped.startsWith(prefix)) {
          keys.push(stripped);
        }
      }
      keys.sort(compareCodeUnit);
      return Promise.resolve(keys);
    },
  });
}

function isDesktopStorageBridge(
  value: Pick<BroughtDesktopBridge, 'storage'> | BroughtDesktopStorageBridge,
): value is BroughtDesktopStorageBridge {
  return (
    typeof (value as Partial<BroughtDesktopStorageBridge>).read === 'function' &&
    typeof (value as Partial<BroughtDesktopStorageBridge>).write === 'function'
  );
}

/**
 * Adapts the Electron desktop `window.broughtDesktop.storage` bridge (atomic
 * `userData` file storage) into a standard {@link SaveStorageService}.
 */
export function createDesktopSaveStore(
  bridge: Pick<BroughtDesktopBridge, 'storage'> | BroughtDesktopStorageBridge,
): SaveStorageService {
  const storageBridge = isDesktopStorageBridge(bridge) ? bridge : bridge.storage;
  if (storageBridge === undefined) {
    throw new Error(
      'BroughtDesktopBridge.storage is unavailable on the supplied desktop bridge.',
    );
  }

  return buildSaveStorageService({
    isHeadless: false,
    backend: 'desktop',
    readRaw(key): Promise<string | null> {
      return storageBridge.read(key);
    },
    writeRaw(key, data): Promise<void> {
      return storageBridge.write(key, data);
    },
    removeRaw(key): Promise<void> {
      return storageBridge.remove(key);
    },
    listKeys(prefix): Promise<readonly string[]> {
      return storageBridge.list(prefix);
    },
    revealStorageDir(): Promise<boolean> {
      return storageBridge.revealDir();
    },
  });
}

/**
 * Automatically selects the best available {@link SaveStorageService} for the
 * current host environment: Desktop `userData` -> Web `localStorage` -> Memory.
 */
export function createAutoSaveStore(
  options: {
    readonly namespace?: string;
    readonly bridge?: BroughtDesktopBridge | null;
  } = {},
): SaveStorageService {
  const bridge =
    options.bridge !== undefined ? options.bridge : getDesktopBridge();
  if (bridge?.storage !== undefined) {
    return createDesktopSaveStore(bridge.storage);
  }
  if (getGlobalLocalStorage() !== null) {
    return createWebSaveStore({ namespace: options.namespace });
  }
  return createMemorySaveStore();
}

// ── Save Slot Manager (Envelopes, Snapshot Save/Restore, Settings/Keybinds) ─

/** Optional game-level metadata attached when saving a runtime slot. */
export interface SaveSlotWriteMeta {
  readonly label?: string;
  readonly playtimeSteps?: number;
  readonly playtimeSeconds?: number;
  readonly extra?: Readonly<Record<string, unknown>>;
}

/** Options for {@link createSaveSlotManager}. */
export interface SaveSlotManagerOptions {
  /** Envelope container format version (defaults to `1`). */
  readonly formatVersion?: number;
  /** Default schema version stamped onto slot metadata when runtime has no migrations. */
  readonly schemaVersion?: number;
  /** Default Ritmo schema fingerprint stamped when runtime snapshot has none. */
  readonly schemaFingerprint?: string;
  /** Raw storage key for user settings JSON (defaults to `'settings.json'`). */
  readonly settingsKey?: string;
  /** Raw storage key for keybind overrides JSON (defaults to `'keybinds.json'`). */
  readonly keybindsKey?: string;
  /** Injectable ISO-8601 clock for deterministic tests (defaults to `() => new Date().toISOString()`). */
  readonly nowIso?: () => string;
}

/** Structured error union returned by {@link SaveSlotManager} operations. */
export type SaveSlotError =
  | {
      readonly _tag: 'SnapshotSaveFailed';
      readonly slotId: string;
      readonly error: Snapshot.SnapshotError;
    }
  | { readonly _tag: 'SlotNotFound'; readonly slotId: string }
  | {
      readonly _tag: 'CorruptSlot';
      readonly slotId: string;
      readonly message: string;
    }
  | {
      readonly _tag: 'RestoreFailed';
      readonly slotId: string;
      readonly error: Snapshot.RestoreError;
    }
  | {
      readonly _tag: 'ValidationFailed';
      readonly key: string;
      readonly issues: readonly z.core.$ZodIssue[];
    }
  | {
      readonly _tag: 'StorageIoFailed';
      readonly key: string;
      readonly message: string;
    };

/** High-level persistence manager built atop {@link SaveStorageService}. */
export interface SaveSlotManager {
  readonly storage: SaveStorageService;
  /** Captures `Snapshot.save(runtime)` + checksum and writes a versioned {@link SaveSlotEnvelope}. */
  saveRuntime(
    slotId: string,
    runtime: Runtime<any, any, any, any, any>,
    meta?: SaveSlotWriteMeta,
  ): Promise<Result.Result<SaveSlotMeta, SaveSlotError>>;
  /** Loads a save slot envelope and restores it into `runtime` via `Snapshot.restore` (running any configured `Snapshot.migrations`). */
  loadRuntime(
    slotId: string,
    runtime: Runtime<any, any, any, any, any>,
  ): Promise<
    Result.Result<SaveSlotEnvelope<Snapshot.WorldSnapshot>, SaveSlotError>
  >;
  /** Lists all persisted save slot metadata entries in deterministic sorted order. */
  listSlots(): Promise<readonly SaveSlotMeta[]>;
  /** Checks whether `slotId` exists in storage. */
  hasSlot(slotId: string): Promise<boolean>;
  /** Deletes a persisted save slot. */
  deleteSlot(slotId: string): Promise<void>;
  /** Persists validated JSON settings (e.g. audio mix, graphics, accessibility). */
  saveSettings<T>(
    settings: T,
    schema?: z.ZodType<T>,
  ): Promise<Result.Result<void, SaveSlotError>>;
  /** Loads and validates persisted settings, returning `fallback` when absent. */
  loadSettings<T>(
    schema: z.ZodType<T>,
    fallback: T,
  ): Promise<Result.Result<T, SaveSlotError>>;
  /** Persists validated JSON keybind / controller rebind mappings. */
  saveKeybinds<T>(
    keybinds: T,
    schema?: z.ZodType<T>,
  ): Promise<Result.Result<void, SaveSlotError>>;
  /** Loads and validates persisted keybind mappings, returning `fallback` when absent. */
  loadKeybinds<T>(
    schema: z.ZodType<T>,
    fallback: T,
  ): Promise<Result.Result<T, SaveSlotError>>;
}

/**
 * Creates a high-level {@link SaveSlotManager} coordinating Ritmo
 * `Snapshot.save` / `Snapshot.restore` (with schema migrations), versioned
 * slot envelopes, settings JSON, and keybind JSON over any {@link SaveStorageService}.
 */
export function createSaveSlotManager(
  storage: SaveStorageService,
  options: SaveSlotManagerOptions = {},
): SaveSlotManager {
  const formatVersion = options.formatVersion ?? 1;
  const settingsKey = options.settingsKey ?? 'settings.json';
  const keybindsKey = options.keybindsKey ?? 'keybinds.json';
  const nowIso = options.nowIso ?? (() => new Date().toISOString());

  const saveJsonDoc = async <T>(
    key: string,
    value: T,
    schema?: z.ZodType<T>,
  ): Promise<Result.Result<void, SaveSlotError>> => {
    let payload: unknown = value;
    if (schema !== undefined) {
      const parsed = schema.safeParse(value);
      if (!parsed.success) {
        return Result.failure({
          _tag: 'ValidationFailed',
          key,
          issues: parsed.error.issues,
        });
      }
      payload = parsed.data;
    }
    try {
      await storage.writeRaw(key, JSON.stringify(payload));
      return Result.success(undefined);
    } catch (err) {
      return Result.failure({
        _tag: 'StorageIoFailed',
        key,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const loadJsonDoc = async <T>(
    key: string,
    schema: z.ZodType<T>,
    fallback: T,
  ): Promise<Result.Result<T, SaveSlotError>> => {
    let raw: string | null;
    try {
      raw = await storage.readRaw(key);
    } catch (err) {
      return Result.failure({
        _tag: 'StorageIoFailed',
        key,
        message: err instanceof Error ? err.message : String(err),
      });
    }
    if (raw === null) {
      return Result.success(fallback);
    }
    let decoded: unknown;
    try {
      decoded = JSON.parse(raw);
    } catch (err) {
      return Result.failure({
        _tag: 'StorageIoFailed',
        key,
        message: `Invalid JSON in "${key}": ${err instanceof Error ? err.message : String(err)}`,
      });
    }
    const parsed = schema.safeParse(decoded);
    if (!parsed.success) {
      return Result.failure({
        _tag: 'ValidationFailed',
        key,
        issues: parsed.error.issues,
      });
    }
    return Result.success(parsed.data);
  };

  return {
    storage,
    async saveRuntime(
      slotId: string,
      runtime: Runtime<any, any, any, any, any>,
      metaOptions: SaveSlotWriteMeta = {},
    ): Promise<Result.Result<SaveSlotMeta, SaveSlotError>> {
      const saved = Snapshot.save(runtime);
      if (!saved.ok) {
        return Result.failure({
          _tag: 'SnapshotSaveFailed',
          slotId,
          error: saved.error,
        });
      }
      const checksumResult = Snapshot.checksum(runtime);
      const checksum = checksumResult.ok ? checksumResult.value : undefined;
      const schemaFingerprint =
        saved.value.schema ?? options.schemaFingerprint;
      const schemaVersion =
        saved.value.gameVersion > 0
          ? saved.value.gameVersion
          : (options.schemaVersion ?? saved.value.gameVersion);

      const meta: SaveSlotMeta = {
        slotId,
        savedAt: nowIso(),
        schemaVersion,
        ...(schemaFingerprint !== undefined ? { schemaFingerprint } : {}),
        ...(checksum !== undefined ? { checksum } : {}),
        ...(metaOptions.label !== undefined ? { label: metaOptions.label } : {}),
        ...(metaOptions.playtimeSteps !== undefined
          ? { playtimeSteps: metaOptions.playtimeSteps }
          : {}),
        ...(metaOptions.playtimeSeconds !== undefined
          ? { playtimeSeconds: metaOptions.playtimeSeconds }
          : {}),
        ...(metaOptions.extra !== undefined ? { extra: metaOptions.extra } : {}),
      };

      const envelope: SaveSlotEnvelope<Snapshot.WorldSnapshot> = {
        formatVersion,
        meta,
        snapshot: saved.value,
      };

      try {
        await storage.saveSlot(slotId, envelope);
      } catch (err) {
        return Result.failure({
          _tag: 'StorageIoFailed',
          key: slotId,
          message: err instanceof Error ? err.message : String(err),
        });
      }

      return Result.success(meta);
    },
    async loadRuntime(
      slotId: string,
      runtime: Runtime<any, any, any, any, any>,
    ): Promise<
      Result.Result<SaveSlotEnvelope<Snapshot.WorldSnapshot>, SaveSlotError>
    > {
      let exists: boolean;
      try {
        exists = await storage.hasSlot(slotId);
      } catch (err) {
        return Result.failure({
          _tag: 'StorageIoFailed',
          key: slotId,
          message: err instanceof Error ? err.message : String(err),
        });
      }
      if (!exists) {
        return Result.failure({ _tag: 'SlotNotFound', slotId });
      }

      let envelope: SaveSlotEnvelope<Snapshot.WorldSnapshot> | null;
      try {
        envelope = await storage.loadSlot<Snapshot.WorldSnapshot>(slotId);
      } catch (err) {
        return Result.failure({
          _tag: 'StorageIoFailed',
          key: slotId,
          message: err instanceof Error ? err.message : String(err),
        });
      }
      if (envelope === null) {
        return Result.failure({
          _tag: 'CorruptSlot',
          slotId,
          message: `Save slot "${slotId}" could not be parsed as a valid SaveSlotEnvelope.`,
        });
      }

      const restored = Snapshot.restore(runtime, envelope.snapshot);
      if (!restored.ok) {
        return Result.failure({
          _tag: 'RestoreFailed',
          slotId,
          error: restored.error,
        });
      }

      return Result.success(envelope);
    },
    listSlots(): Promise<readonly SaveSlotMeta[]> {
      return storage.listSlots();
    },
    hasSlot(slotId: string): Promise<boolean> {
      return storage.hasSlot(slotId);
    },
    deleteSlot(slotId: string): Promise<void> {
      return storage.deleteSlot(slotId);
    },
    saveSettings<T>(
      settings: T,
      schema?: z.ZodType<T>,
    ): Promise<Result.Result<void, SaveSlotError>> {
      return saveJsonDoc(settingsKey, settings, schema);
    },
    loadSettings<T>(
      schema: z.ZodType<T>,
      fallback: T,
    ): Promise<Result.Result<T, SaveSlotError>> {
      return loadJsonDoc(settingsKey, schema, fallback);
    },
    saveKeybinds<T>(
      keybinds: T,
      schema?: z.ZodType<T>,
    ): Promise<Result.Result<void, SaveSlotError>> {
      return saveJsonDoc(keybindsKey, keybinds, schema);
    },
    loadKeybinds<T>(
      schema: z.ZodType<T>,
      fallback: T,
    ): Promise<Result.Result<T, SaveSlotError>> {
      return loadJsonDoc(keybindsKey, schema, fallback);
    },
  };
}
