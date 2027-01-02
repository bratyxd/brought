import type {
  SaveSlotEnvelope,
  SaveSlotMeta,
  SaveStorageBackend,
  SaveStorageService,
} from '../shared/types';

export type {
  SaveSlotEnvelope,
  SaveSlotMeta,
  SaveStorageBackend,
  SaveStorageService,
} from '../shared/types';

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
  readonly backend: SaveStorageBackend;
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
 * For browser/desktop/Steam host persistence (`createAutoSaveStore`, IndexedDB,
 * `localStorage`, Electron `userData`, Steam Cloud, and 3-lane CRC32/gzip/chunked
 * `.bak` recovery with `createGameSaveCoordinator`), import from `brought/save`.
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
