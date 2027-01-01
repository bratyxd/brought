import * as Result from '@typeonce/ritmo/Result';
import type { Runtime } from '@typeonce/ritmo/Runtime';
import * as Snapshot from '@typeonce/ritmo/Snapshot';
import type { z } from 'zod';

import type {
  SaveSlotEnvelope,
  SaveSlotMeta,
  SaveStorageService,
} from '../shared/types';

const SLOT_PREFIX = 'slots/';
const SLOT_SUFFIX = '.json';
const DEFAULT_EPOCH_ISO = '1970-01-01T00:00:00.000Z';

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

// ── Pure Headless Memory Save Store ─────────────────────────────────────

/**
 * Creates a zero-DOM, in-memory {@link SaveStorageService} for headless Node
 * Vitest suites, deterministic bots, and preview sandboxes.
 *
 * For browser/desktop host persistence (`createAutoSaveStore`, IndexedDB,
 * `localStorage`, Electron `userData`, and 3-lane CRC32/gzip/chunked `.bak`
 * recovery), import from `brought/save`.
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
  /**
   * Injectable ISO-8601 timestamp provider. Defaults to the pure deterministic
   * epoch `'1970-01-01T00:00:00.000Z'` so `brought/core` stays 100% free of
   * wall-clock calls; pass a host clock in view/meta code or use `brought/save`.
   */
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
  const nowIso = options.nowIso ?? (() => DEFAULT_EPOCH_ISO);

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
