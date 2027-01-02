import type {
  BroughtDesktopBridge,
  BroughtDesktopStorageBridge,
  SaveSlotEnvelope,
  SaveSlotMeta,
  SaveStorageBackend,
  SaveStorageService,
} from '../shared/types';
import { base64ToBytes, bytesToBase64 } from './codec';
import {
  filterPrimarySaveKeys,
  getBackupSaveKey,
  sanitizeSaveKey,
} from './paths';

const SLOT_STORAGE_PREFIX = 'slots/';
const BINARY_STRING_PREFIX = 'BSAV_B64:';
const BINARY_STRING_PREFIX_BYTES = new Uint8Array([
  0x42, 0x53, 0x41, 0x56, 0x5f, 0x42, 0x36, 0x34, 0x3a,
]);
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8');

/**
 * Extended {@link SaveStorageService} supporting atomic primary + `.bak` backup
 * operations and optional native binary (`Uint8Array`) fast paths.
 *
 * Every `BackupSaveStore` is a valid `SaveStorageService` (zero duplication
 * with `src/shared/types.ts`).
 */
export interface BackupSaveStore extends SaveStorageService {
  /** Read the companion `.bak` backup UTF-8 string for `key`, or `null` if absent. */
  readBackup(key: string): Promise<string | null>;
  /** Write primary UTF-8 string with `.bak` rotation (preserves prior valid primary first). */
  writeWithBackup(
    key: string,
    data: string,
    createBackup?: boolean,
  ): Promise<void>;
  /** Remove primary key and optionally its `.bak` backup. */
  removeWithBackup(key: string, removeBackup?: boolean): Promise<void>;
  /** Read raw binary bytes for `key`, or `null` if absent. */
  readBytes(key: string): Promise<Uint8Array | null>;
  /** Read companion `.bak` backup binary bytes for `key`, or `null` if absent. */
  readBackupBytes(key: string): Promise<Uint8Array | null>;
  /** Write raw binary bytes directly to `key` (without rotating `.bak`). */
  writeBytesRaw(key: string, data: Uint8Array): Promise<void>;
  /** Write raw binary bytes with `.bak` rotation. */
  writeBytesWithBackup(
    key: string,
    data: Uint8Array,
    createBackup?: boolean,
  ): Promise<void>;
  /** Release any held storage resources (such as an open IndexedDB connection). */
  dispose?(): void;
}

function encodeBytesAsStorageString(bytes: Uint8Array): string {
  return `${BINARY_STRING_PREFIX}${bytesToBase64(bytes)}`;
}

function decodeStorageStringToBytes(raw: string): Uint8Array {
  if (raw.startsWith(BINARY_STRING_PREFIX)) {
    return base64ToBytes(raw.slice(BINARY_STRING_PREFIX.length));
  }
  return textEncoder.encode(raw);
}

function unwrapLegacyBase64Bytes(bytes: Uint8Array): Uint8Array {
  if (bytes.byteLength >= BINARY_STRING_PREFIX_BYTES.byteLength) {
    let matches = true;
    for (let i = 0; i < BINARY_STRING_PREFIX_BYTES.byteLength; i++) {
      if (bytes[i] !== BINARY_STRING_PREFIX_BYTES[i]) {
        matches = false;
        break;
      }
    }
    if (matches) {
      return base64ToBytes(
        textDecoder.decode(bytes.subarray(BINARY_STRING_PREFIX_BYTES.byteLength)),
      );
    }
  }
  return bytes;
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

function buildSlotMethods(
  readRaw: (key: string) => Promise<string | null>,
  readBackup: (key: string) => Promise<string | null>,
  writeWithBackup: (key: string, data: string, createBackup?: boolean) => Promise<void>,
  removeWithBackup: (key: string, removeBackup?: boolean) => Promise<void>,
  listKeys: (prefix?: string) => Promise<readonly string[]>,
): Pick<
  SaveStorageService,
  'saveSlot' | 'loadSlot' | 'deleteSlot' | 'listSlots' | 'hasSlot'
> {
  const slotKey = (slotId: string): string =>
    `${SLOT_STORAGE_PREFIX}${sanitizeSaveKey(slotId, 'slot')}`;

  return {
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
  };
}

/**
 * Adapts any existing {@link SaveStorageService} into a {@link BackupSaveStore}
 * (zero duplication with `brought/core` stores).
 */
export function adaptSaveStorageToBackupStore(
  storage: SaveStorageService,
): BackupSaveStore {
  if (
    'readBackup' in storage &&
    'writeWithBackup' in storage &&
    'readBytes' in storage &&
    'writeBytesWithBackup' in storage
  ) {
    return storage as BackupSaveStore;
  }

  const readBackup = (key: string): Promise<string | null> =>
    storage.readRaw(getBackupSaveKey(key));

  const writeWithBackup = async (
    key: string,
    data: string,
    createBackup: boolean = true,
  ): Promise<void> => {
    if (createBackup) {
      const existing = await storage.readRaw(key);
      if (existing !== null) {
        await storage.writeRaw(getBackupSaveKey(key), existing);
      }
    }
    await storage.writeRaw(key, data);
  };

  const removeWithBackup = async (
    key: string,
    removeBackup: boolean = true,
  ): Promise<void> => {
    await storage.removeRaw(key);
    if (removeBackup) {
      await storage.removeRaw(getBackupSaveKey(key));
    }
  };

  return {
    isHeadless: storage.isHeadless,
    backend: storage.backend,
    readRaw: (key) => storage.readRaw(key),
    writeRaw: (key, data) => storage.writeRaw(key, data),
    removeRaw: (key) => storage.removeRaw(key),
    listKeys: async (prefix) =>
      filterPrimarySaveKeys(await storage.listKeys(prefix), prefix),
    saveSlot: (slotId, envelope) => storage.saveSlot(slotId, envelope),
    loadSlot: (slotId) => storage.loadSlot(slotId),
    deleteSlot: (slotId) => storage.deleteSlot(slotId),
    listSlots: () => storage.listSlots(),
    hasSlot: (slotId) => storage.hasSlot(slotId),
    ...(storage.revealStorageDir !== undefined
      ? { revealStorageDir: () => storage.revealStorageDir!() }
      : {}),
    readBackup,
    writeWithBackup,
    removeWithBackup,
    async readBytes(key: string): Promise<Uint8Array | null> {
      const raw = await storage.readRaw(key);
      return raw === null ? null : decodeStorageStringToBytes(raw);
    },
    async readBackupBytes(key: string): Promise<Uint8Array | null> {
      const raw = await readBackup(key);
      return raw === null ? null : decodeStorageStringToBytes(raw);
    },
    async writeBytesRaw(key: string, data: Uint8Array): Promise<void> {
      await storage.writeRaw(key, encodeBytesAsStorageString(data));
    },
    async writeBytesWithBackup(
      key: string,
      data: Uint8Array,
      createBackup: boolean = true,
    ): Promise<void> {
      await writeWithBackup(key, encodeBytesAsStorageString(data), createBackup);
    },
  };
}

// ============================================================================
// 1. Deterministic In-Memory Backup Store (Node Headless Tests)
// ============================================================================

type MemoryEntry =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'bytes'; readonly bytes: Uint8Array };

/**
 * In-memory {@link BackupSaveStore} with direct inspection helpers for deterministic
 * Node simulation & save-recovery unit tests.
 */
export interface MemoryBackupSaveStore extends BackupSaveStore {
  /** Returns all internal keys including `.bak` entries for test assertions. */
  listAllKeysIncludingBackups(): readonly string[];
  /** Clears all primary and backup entries in memory. */
  clear(): void;
}

/**
 * Creates a deterministic in-memory {@link BackupSaveStore} supporting full
 * primary + `.bak` backup rotation and native binary `Uint8Array` storage.
 */
export function createMemoryBackupStore(): MemoryBackupSaveStore {
  const entries = new Map<string, MemoryEntry>();

  const readRaw = (key: string): Promise<string | null> => {
    const entry = entries.get(key);
    if (entry === undefined) {
      return Promise.resolve(null);
    }
    return Promise.resolve(
      entry.kind === 'text' ? entry.text : textDecoder.decode(entry.bytes),
    );
  };

  const writeRaw = (key: string, data: string): Promise<void> => {
    entries.set(key, { kind: 'text', text: data });
    return Promise.resolve();
  };

  const removeRaw = (key: string): Promise<void> => {
    entries.delete(key);
    return Promise.resolve();
  };

  const listKeys = (prefix?: string): Promise<readonly string[]> => {
    return Promise.resolve(filterPrimarySaveKeys([...entries.keys()], prefix));
  };

  const readBackup = (key: string): Promise<string | null> =>
    readRaw(getBackupSaveKey(key));

  const writeWithBackup = (
    key: string,
    data: string,
    createBackup: boolean = true,
  ): Promise<void> => {
    if (createBackup) {
      const existing = entries.get(key);
      if (existing !== undefined) {
        entries.set(
          getBackupSaveKey(key),
          existing.kind === 'bytes'
            ? { kind: 'bytes', bytes: new Uint8Array(existing.bytes) }
            : { kind: 'text', text: existing.text },
        );
      }
    }
    entries.set(key, { kind: 'text', text: data });
    return Promise.resolve();
  };

  const removeWithBackup = (
    key: string,
    removeBackup: boolean = true,
  ): Promise<void> => {
    entries.delete(key);
    if (removeBackup) {
      entries.delete(getBackupSaveKey(key));
    }
    return Promise.resolve();
  };

  const readBytes = (key: string): Promise<Uint8Array | null> => {
    const entry = entries.get(key);
    if (entry === undefined) {
      return Promise.resolve(null);
    }
    if (entry.kind === 'bytes') {
      return Promise.resolve(new Uint8Array(entry.bytes));
    }
    return Promise.resolve(decodeStorageStringToBytes(entry.text));
  };

  const readBackupBytes = (key: string): Promise<Uint8Array | null> =>
    readBytes(getBackupSaveKey(key));

  const writeBytesRaw = (key: string, data: Uint8Array): Promise<void> => {
    entries.set(key, { kind: 'bytes', bytes: new Uint8Array(data) });
    return Promise.resolve();
  };

  const writeBytesWithBackup = (
    key: string,
    data: Uint8Array,
    createBackup: boolean = true,
  ): Promise<void> => {
    if (createBackup) {
      const existing = entries.get(key);
      if (existing !== undefined) {
        entries.set(
          getBackupSaveKey(key),
          existing.kind === 'bytes'
            ? { kind: 'bytes', bytes: new Uint8Array(existing.bytes) }
            : { kind: 'text', text: existing.text },
        );
      }
    }
    entries.set(key, { kind: 'bytes', bytes: new Uint8Array(data) });
    return Promise.resolve();
  };

  return {
    isHeadless: true,
    backend: 'memory' as SaveStorageBackend,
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
    ...buildSlotMethods(readRaw, readBackup, writeWithBackup, removeWithBackup, listKeys),
    listAllKeysIncludingBackups(): readonly string[] {
      return [...entries.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    },
    clear(): void {
      entries.clear();
    },
  };
}

// ============================================================================
// 2. Web `localStorage` Save Store
// ============================================================================

/** Minimal structural Web `Storage` contract for dependency injection in tests. */
export interface WebStorageLike {
  readonly length: number;
  key(index: number): string | null;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface LocalStorageSaveStoreOptions {
  /** Key prefix isolating games sharing an origin. Defaults to `'brought'`. */
  readonly namespace?: string;
  /** Optional injected `Storage` implementation (defaults to `globalThis.localStorage`). */
  readonly storage?: WebStorageLike;
}

function getDefaultLocalStorage(): WebStorageLike | null {
  try {
    const candidate = (globalThis as { readonly localStorage?: unknown })
      .localStorage;
    if (
      typeof candidate === 'object' &&
      candidate !== null &&
      typeof (candidate as Partial<WebStorageLike>).getItem === 'function' &&
      typeof (candidate as Partial<WebStorageLike>).setItem === 'function'
    ) {
      return candidate as WebStorageLike;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Creates a Web `localStorage`-backed {@link BackupSaveStore} with namespace
 * isolation and `.bak` rotation. Best suited for small settings/profiles; prefer
 * {@link createIndexedDbSaveStore} or {@link createAutoSaveStore} for multi-MB saves.
 */
export function createLocalStorageSaveStore(
  options: LocalStorageSaveStoreOptions = {},
): BackupSaveStore {
  const namespace = (options.namespace?.trim() || 'brought').replace(/:+$/, '');
  const fullPrefix = `${namespace}:`;

  const getStore = (): WebStorageLike => {
    const store = options.storage ?? getDefaultLocalStorage();
    if (store === null) {
      throw new Error('localStorage is unavailable in this environment.');
    }
    return store;
  };

  const toStorageKey = (key: string): string => `${fullPrefix}${key}`;

  const readRaw = (key: string): Promise<string | null> => {
    return Promise.resolve(getStore().getItem(toStorageKey(key)));
  };

  const writeRaw = (key: string, data: string): Promise<void> => {
    getStore().setItem(toStorageKey(key), data);
    return Promise.resolve();
  };

  const removeRaw = (key: string): Promise<void> => {
    getStore().removeItem(toStorageKey(key));
    return Promise.resolve();
  };

  const listKeys = (prefix?: string): Promise<readonly string[]> => {
    const store = getStore();
    const rawKeys: string[] = [];
    for (let i = 0; i < store.length; i++) {
      const k = store.key(i);
      if (k !== null && k.startsWith(fullPrefix)) {
        rawKeys.push(k.slice(fullPrefix.length));
      }
    }
    return Promise.resolve(filterPrimarySaveKeys(rawKeys, prefix));
  };

  const readBackup = (key: string): Promise<string | null> =>
    readRaw(getBackupSaveKey(key));

  const writeWithBackup = async (
    key: string,
    data: string,
    createBackup: boolean = true,
  ): Promise<void> => {
    const store = getStore();
    if (createBackup) {
      const existing = store.getItem(toStorageKey(key));
      if (existing !== null) {
        store.setItem(toStorageKey(getBackupSaveKey(key)), existing);
      }
    }
    store.setItem(toStorageKey(key), data);
  };

  const removeWithBackup = async (
    key: string,
    removeBackup: boolean = true,
  ): Promise<void> => {
    const store = getStore();
    store.removeItem(toStorageKey(key));
    if (removeBackup) {
      store.removeItem(toStorageKey(getBackupSaveKey(key)));
    }
  };

  return {
    isHeadless: false,
    backend: 'web',
    readRaw,
    writeRaw,
    removeRaw,
    listKeys,
    readBackup,
    writeWithBackup,
    removeWithBackup,
    async readBytes(key: string): Promise<Uint8Array | null> {
      const raw = await readRaw(key);
      return raw === null ? null : decodeStorageStringToBytes(raw);
    },
    async readBackupBytes(key: string): Promise<Uint8Array | null> {
      const raw = await readBackup(key);
      return raw === null ? null : decodeStorageStringToBytes(raw);
    },
    async writeBytesRaw(key: string, data: Uint8Array): Promise<void> {
      await writeRaw(key, encodeBytesAsStorageString(data));
    },
    async writeBytesWithBackup(
      key: string,
      data: Uint8Array,
      createBackup: boolean = true,
    ): Promise<void> {
      await writeWithBackup(key, encodeBytesAsStorageString(data), createBackup);
    },
    ...buildSlotMethods(readRaw, readBackup, writeWithBackup, removeWithBackup, listKeys),
  };
}

// ============================================================================
// 3. IndexedDB Save Store (Multi-MB Web Saves + Atomic Single-Transaction .bak)
// ============================================================================

export interface IndexedDbSaveStoreOptions {
  /** IndexedDB database name. Defaults to `'brought-saves'`. */
  readonly dbName?: string;
  /** Object store name inside the database. Defaults to `'saves'`. */
  readonly storeName?: string;
  /** Optional injected `IDBFactory` for testing. Defaults to `globalThis.indexedDB`. */
  readonly indexedDB?: IDBFactory;
}

function getDefaultIndexedDb(): IDBFactory | null {
  try {
    const candidate = (globalThis as { readonly indexedDB?: unknown })
      .indexedDB;
    if (
      typeof candidate === 'object' &&
      candidate !== null &&
      typeof (candidate as Partial<IDBFactory>).open === 'function'
    ) {
      return candidate as IDBFactory;
    }
    return null;
  } catch {
    return null;
  }
}

function idbRequestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error('IndexedDB request failed.'));
  });
}

function idbTransactionToPromise(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () =>
      reject(tx.error ?? new Error('IndexedDB transaction failed.'));
    tx.onabort = () =>
      reject(tx.error ?? new Error('IndexedDB transaction aborted.'));
  });
}

/**
 * Creates a browser IndexedDB-backed {@link BackupSaveStore} for multi-megabyte
 * saves (`Uint8Array` and UTF-8 `string` values stored natively without Base64
 * inflation, with atomic single-transaction `.bak` rotation).
 */
export function createIndexedDbSaveStore(
  options: IndexedDbSaveStoreOptions = {},
): BackupSaveStore {
  const dbName = options.dbName?.trim() || 'brought-saves';
  const storeName = options.storeName?.trim() || 'saves';
  let dbPromise: Promise<IDBDatabase> | null = null;
  let openDb: IDBDatabase | null = null;

  const getDb = (): Promise<IDBDatabase> => {
    if (dbPromise !== null) {
      return dbPromise;
    }
    const factory = options.indexedDB ?? getDefaultIndexedDb();
    if (factory === null) {
      return Promise.reject(
        new Error('IndexedDB is unavailable in this environment.'),
      );
    }

    dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      const req = factory.open(dbName, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(storeName)) {
          db.createObjectStore(storeName);
        }
      };
      req.onsuccess = () => {
        openDb = req.result;
        resolve(req.result);
      };
      req.onerror = () => {
        dbPromise = null;
        reject(req.error ?? new Error(`Failed to open IndexedDB '${dbName}'.`));
      };
    });
    return dbPromise;
  };

  const getValue = async (key: string): Promise<unknown> => {
    const db = await getDb();
    const tx = db.transaction(storeName, 'readonly');
    const store = tx.objectStore(storeName);
    const val = await idbRequestToPromise(store.get(key));
    return val;
  };

  const putValue = async (key: string, value: string | Uint8Array): Promise<void> => {
    const db = await getDb();
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    store.put(value, key);
    await idbTransactionToPromise(tx);
  };

  const putValueWithBackup = async (
    key: string,
    value: string | Uint8Array,
    createBackup: boolean,
  ): Promise<void> => {
    const db = await getDb();
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    if (createBackup) {
      const existing = await idbRequestToPromise(store.get(key));
      if (existing !== undefined) {
        store.put(existing, getBackupSaveKey(key));
      }
    }
    store.put(value, key);
    await idbTransactionToPromise(tx);
  };

  const readRaw = async (key: string): Promise<string | null> => {
    const val = await getValue(key);
    if (val === undefined || val === null) {
      return null;
    }
    if (typeof val === 'string') {
      return val;
    }
    if (val instanceof Uint8Array) {
      return textDecoder.decode(val);
    }
    if (val instanceof ArrayBuffer) {
      return textDecoder.decode(new Uint8Array(val));
    }
    return JSON.stringify(val);
  };

  const writeRaw = (key: string, data: string): Promise<void> =>
    putValue(key, data);

  const removeRaw = async (key: string): Promise<void> => {
    const db = await getDb();
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).delete(key);
    await idbTransactionToPromise(tx);
  };

  const listKeys = async (prefix?: string): Promise<readonly string[]> => {
    const db = await getDb();
    const tx = db.transaction(storeName, 'readonly');
    const keys = await idbRequestToPromise(tx.objectStore(storeName).getAllKeys());
    const stringKeys = keys
      .filter((k): k is string => typeof k === 'string');
    return filterPrimarySaveKeys(stringKeys, prefix);
  };

  const readBackup = (key: string): Promise<string | null> =>
    readRaw(getBackupSaveKey(key));

  const writeWithBackup = (
    key: string,
    data: string,
    createBackup: boolean = true,
  ): Promise<void> => putValueWithBackup(key, data, createBackup);

  const removeWithBackup = async (
    key: string,
    removeBackup: boolean = true,
  ): Promise<void> => {
    const db = await getDb();
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    store.delete(key);
    if (removeBackup) {
      store.delete(getBackupSaveKey(key));
    }
    await idbTransactionToPromise(tx);
  };

  const valueToBytes = (val: unknown): Uint8Array | null => {
    if (val === undefined || val === null) {
      return null;
    }
    if (val instanceof Uint8Array) {
      return new Uint8Array(val);
    }
    if (val instanceof ArrayBuffer) {
      return new Uint8Array(val.slice(0));
    }
    if (typeof val === 'string') {
      return decodeStorageStringToBytes(val);
    }
    return null;
  };

  const readBytes = async (key: string): Promise<Uint8Array | null> =>
    valueToBytes(await getValue(key));

  const readBackupBytes = async (key: string): Promise<Uint8Array | null> =>
    valueToBytes(await getValue(getBackupSaveKey(key)));

  const writeBytesRaw = (key: string, data: Uint8Array): Promise<void> =>
    putValue(key, new Uint8Array(data));

  const writeBytesWithBackup = (
    key: string,
    data: Uint8Array,
    createBackup: boolean = true,
  ): Promise<void> => putValueWithBackup(key, new Uint8Array(data), createBackup);

  return {
    isHeadless: false,
    backend: 'web',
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
    ...buildSlotMethods(readRaw, readBackup, writeWithBackup, removeWithBackup, listKeys),
    dispose(): void {
      if (openDb !== null) {
        openDb.close();
        openDb = null;
      }
      dbPromise = null;
    },
  };
}

// ============================================================================
// 4. Desktop Electron Backup Store (Adapts `BroughtDesktopStorageBridge`)
// ============================================================================

export interface DesktopBackupSaveStoreOptions {
  /**
   * When `true` (default), rotates existing primary into `<key>.bak` explicitly
   * via `bridge.write` before replacing primary so `.bak` recovery works with
   * any {@link BroughtDesktopStorageBridge} implementation.
   */
  readonly manageBackupKeys?: boolean;
}

/**
 * Adapts Electron's sandboxed {@link BroughtDesktopStorageBridge} into a
 * {@link BackupSaveStore} with `.bak` rotation, binary container encoding,
 * and `*.tmp`/`*.bak` filtering.
 */
export function createDesktopBackupSaveStore(
  bridge: BroughtDesktopStorageBridge,
  options: DesktopBackupSaveStoreOptions = {},
): BackupSaveStore {
  // When the Electron bridge natively manages `.bak` rotation (indicated by `readBackup`,
  // `readBackupBytes`, or `readWithMeta`), rely on Electron's atomic fsync `.bak` rotation
  // rather than writing synthetic `.bak` keys (which Electron's path jail intentionally reserves).
  const hasNativeBackup =
    typeof bridge.readBackup === 'function' ||
    typeof bridge.readBackupBytes === 'function' ||
    typeof bridge.readWithMeta === 'function';
  const manageBackupKeys = options.manageBackupKeys ?? !hasNativeBackup;
  const hasNativeReadBytes = typeof bridge.readBytes === 'function';
  const hasNativeReadBackupBytes = typeof bridge.readBackupBytes === 'function';
  const hasNativeWriteBytes = typeof bridge.writeBytes === 'function';

  const readRaw = (key: string): Promise<string | null> => bridge.read(key);
  const writeRaw = (key: string, data: string): Promise<void> =>
    bridge.write(key, data);
  const removeRaw = (key: string): Promise<void> => bridge.remove(key);
  const listKeys = async (prefix?: string): Promise<readonly string[]> => {
    const keys = await bridge.list(prefix);
    return filterPrimarySaveKeys(keys, prefix);
  };

  const readBackup = async (key: string): Promise<string | null> => {
    if (typeof bridge.readBackup === 'function') {
      return bridge.readBackup(key);
    }
    if (typeof bridge.readWithMeta === 'function') {
      const meta = await bridge.readWithMeta(key);
      return meta.loadedFromBackup ? meta.data : null;
    }
    return bridge.read(getBackupSaveKey(key));
  };

  const writeWithBackup = async (
    key: string,
    data: string,
    createBackup: boolean = true,
  ): Promise<void> => {
    if (createBackup && manageBackupKeys) {
      const existing = await bridge.read(key);
      if (existing !== null) {
        await bridge.write(getBackupSaveKey(key), existing);
      }
    }
    await bridge.write(key, data);
  };

  const removeWithBackup = async (
    key: string,
    removeBackup: boolean = true,
  ): Promise<void> => {
    await bridge.remove(key);
    if (removeBackup && manageBackupKeys) {
      await bridge.remove(getBackupSaveKey(key));
    }
  };

  const readBytes = async (key: string): Promise<Uint8Array | null> => {
    if (hasNativeReadBytes) {
      const rawBytes = await bridge.readBytes!(key);
      return rawBytes === null ? null : unwrapLegacyBase64Bytes(rawBytes);
    }
    const raw = await readRaw(key);
    return raw === null ? null : decodeStorageStringToBytes(raw);
  };

  const readBackupBytes = async (key: string): Promise<Uint8Array | null> => {
    if (hasNativeReadBackupBytes) {
      const rawBytes = await bridge.readBackupBytes!(key);
      return rawBytes === null ? null : unwrapLegacyBase64Bytes(rawBytes);
    }
    if (manageBackupKeys && hasNativeReadBytes) {
      const rawBytes = await bridge.readBytes!(getBackupSaveKey(key));
      return rawBytes === null ? null : unwrapLegacyBase64Bytes(rawBytes);
    }
    const raw = await readBackup(key);
    return raw === null ? null : decodeStorageStringToBytes(raw);
  };

  const writeBytesRaw = async (key: string, data: Uint8Array): Promise<void> => {
    if (hasNativeWriteBytes) {
      await bridge.writeBytes!(key, data);
      return;
    }
    await writeRaw(key, encodeBytesAsStorageString(data));
  };

  const writeBytesWithBackup = async (
    key: string,
    data: Uint8Array,
    createBackup: boolean = true,
  ): Promise<void> => {
    if (hasNativeWriteBytes) {
      if (createBackup && manageBackupKeys) {
        const existing = await readBytes(key);
        if (existing !== null) {
          await bridge.writeBytes!(getBackupSaveKey(key), existing);
        }
      }
      await bridge.writeBytes!(key, data);
      return;
    }
    await writeWithBackup(key, encodeBytesAsStorageString(data), createBackup);
  };

  return {
    isHeadless: false,
    backend: 'desktop',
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
    revealStorageDir: () => bridge.revealDir(),
    ...buildSlotMethods(readRaw, readBackup, writeWithBackup, removeWithBackup, listKeys),
  };
}

// ============================================================================
// 5. Auto-Selecting Store (Desktop -> IndexedDB -> LocalStorage -> Memory)
// ============================================================================

export interface AutoSaveStoreOptions {
  /** Optional Electron desktop bridge (defaults to auto-detecting `globalThis.broughtDesktop`). */
  readonly desktopBridge?: Partial<BroughtDesktopBridge> | null;
  /** Namespace used for IndexedDB DB name / localStorage key prefix. Defaults to `'brought'`. */
  readonly namespace?: string;
  /** Optional explicit IndexedDB database name override. */
  readonly dbName?: string;
  /** Prefer IndexedDB over `localStorage` in browsers. Defaults to `true`. */
  readonly preferIndexedDb?: boolean;
  /** Optional injected `IDBFactory` override for tests. */
  readonly indexedDB?: IDBFactory | null;
  /** Optional injected `Storage` override for tests. */
  readonly localStorage?: WebStorageLike | null;
}

function detectGlobalDesktopBridge(): Partial<BroughtDesktopBridge> | null {
  const candidate = (globalThis as { readonly broughtDesktop?: unknown })
    .broughtDesktop;
  if (typeof candidate === 'object' && candidate !== null) {
    return candidate as Partial<BroughtDesktopBridge>;
  }
  return null;
}

/**
 * Automatically selects the best available persistent {@link BackupSaveStore}
 * for the current runtime in priority order:
 * 1. **Desktop** (`desktopBridge.storage` inside Electron)
 * 2. **IndexedDB** (multi-MB binary-safe browser storage)
 * 3. **LocalStorage** (fallback browser storage)
 * 4. **Memory** (headless Node tests & restricted environments)
 */
export function createAutoSaveStore(
  options: AutoSaveStoreOptions = {},
): BackupSaveStore {
  const namespace = options.namespace?.trim() || 'brought';
  const bridge =
    options.desktopBridge !== undefined
      ? options.desktopBridge
      : detectGlobalDesktopBridge();

  if (bridge?.storage !== undefined) {
    return createDesktopBackupSaveStore(bridge.storage);
  }

  const preferIndexedDb = options.preferIndexedDb ?? true;
  const idbFactory =
    options.indexedDB !== undefined ? options.indexedDB : getDefaultIndexedDb();
  if (preferIndexedDb && idbFactory !== null) {
    return createIndexedDbSaveStore({
      dbName: options.dbName ?? `${namespace}-saves`,
      indexedDB: idbFactory,
    });
  }

  const webStorage =
    options.localStorage !== undefined
      ? options.localStorage
      : getDefaultLocalStorage();
  if (webStorage !== null) {
    return createLocalStorageSaveStore({
      namespace,
      storage: webStorage,
    });
  }

  return createMemoryBackupStore();
}
