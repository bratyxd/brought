import { existsSync } from 'node:fs';
import {
  copyFile,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  unlink,
} from 'node:fs/promises';
import path from 'node:path';
import type {
  BroughtDesktopStorageBridge,
  BroughtDesktopStorageReadMeta,
} from '../shared/types.js';

const RESERVED_WINDOWS_NAMES = new Set([
  'con',
  'prn',
  'aux',
  'nul',
  'com1',
  'com2',
  'com3',
  'com4',
  'com5',
  'com6',
  'com7',
  'com8',
  'com9',
  'lpt1',
  'lpt2',
  'lpt3',
  'lpt4',
  'lpt5',
  'lpt6',
  'lpt7',
  'lpt8',
  'lpt9',
]);

const INTERNAL_BACKUP_SUFFIX = '.bak';
const INTERNAL_TEMP_SUFFIX = '.tmp';
const INTERNAL_TMP_MARKER = '.brought-tmp.';
const MAX_KEY_UTF8_BYTES = 512;
const MAX_SEGMENT_UTF8_BYTES = 240;
const WINDOWS_ILLEGAL_CHARS_REGEX = /[<>:"\\|?*]/;
const DEFAULT_MAX_PAYLOAD_BYTES = 32 * 1024 * 1024;

let tmpCounter = 0;

/**
 * Options for {@link createUserDataStorageManager}.
 */
export interface UserDataStorageManagerOptions {
  /** Maximum UTF-8 byte length permitted per write. Defaults to 32 MiB. */
  readonly maxBytes?: number;
  /** Optional OS directory-opener callback for {@link BroughtDesktopStorageBridge.revealDir}. */
  readonly openDir?: (dirPath: string) => Promise<boolean> | boolean;
}

/**
 * Pure Node storage manager backing `window.broughtDesktop.storage` inside Electron's
 * `userData` directory.
 */
export interface UserDataStorageManager extends BroughtDesktopStorageBridge {
  readonly rootDir: string;
  readWithMeta(key: string): Promise<BroughtDesktopStorageReadMeta>;
  readBackup(key: string): Promise<string | null>;
  readBytes(key: string): Promise<Uint8Array | null>;
  readBackupBytes(key: string): Promise<Uint8Array | null>;
  writeBytes(key: string, data: Uint8Array): Promise<void>;
}

function isWithinDir(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  if (rel === '' || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    return false;
  }
  return true;
}

function isWithinOrEqualDir(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  if (rel === '') {
    return true;
  }
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

function isInternalSidecarName(fileName: string): boolean {
  const lower = fileName.toLowerCase();
  return (
    lower.endsWith(INTERNAL_BACKUP_SUFFIX) ||
    lower.endsWith(INTERNAL_TEMP_SUFFIX) ||
    lower.includes(INTERNAL_TMP_MARKER)
  );
}

/**
 * Validates and normalizes a storage key for sandboxed `userData` file storage.
 *
 * Allows safe printable UTF-8 segment characters (matching Bring's Unicode parity in
 * `src/save/paths.ts`, including interior spaces and non-ASCII characters) up to 240
 * UTF-8 bytes per segment (leaving headroom under Linux's 255-byte `NAME_MAX` for
 * `.bak` / `.brought-tmp.*` sidecars).
 *
 * Rejects empty keys, leading/trailing slashes, empty segments (`//`), backslashes,
 * null bytes, control chars (`\x00-\x1f`, `\x7f`), `.` / `..` traversal, Windows
 * illegal filename chars (`<>:"\\|?*`), leading/trailing spaces or trailing dots,
 * reserved Windows device names, and internal `.bak` / `.tmp` / `.brought-tmp.` names.
 */
export function validateStorageKey(key: unknown): string {
  if (typeof key !== 'string') {
    throw new Error('Storage key must be a string.');
  }
  const keyBytes = Buffer.byteLength(key, 'utf8');
  if (key.length === 0 || keyBytes > MAX_KEY_UTF8_BYTES) {
    throw new Error(`Storage key length must be between 1 and ${MAX_KEY_UTF8_BYTES} UTF-8 bytes.`);
  }
  if (key.includes('\\') || key.includes(':') || key.startsWith('/') || key.endsWith('/')) {
    throw new Error(`Invalid storage key "${key}".`);
  }
  for (let i = 0; i < key.length; i++) {
    const code = key.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      throw new Error(`Storage key "${key}" contains forbidden control characters.`);
    }
  }

  const segments = key.split('/');
  for (const segment of segments) {
    if (segment.length === 0) {
      throw new Error(`Storage key "${key}" contains an empty path segment.`);
    }
    if (Buffer.byteLength(segment, 'utf8') > MAX_SEGMENT_UTF8_BYTES) {
      throw new Error(
        `Storage key segment "${segment}" exceeds ${MAX_SEGMENT_UTF8_BYTES} UTF-8 bytes.`,
      );
    }
    if (segment === '.' || segment === '..' || segment.includes('..')) {
      throw new Error(`Storage key "${key}" cannot contain relative path segments.`);
    }
    if (segment.endsWith('.') || segment.trim() !== segment) {
      throw new Error(
        `Storage key "${key}" has a leading/trailing space or trailing dot in segment "${segment}".`,
      );
    }
    if (WINDOWS_ILLEGAL_CHARS_REGEX.test(segment)) {
      throw new Error(`Storage key "${key}" contains unsupported characters in "${segment}".`);
    }
    if (isInternalSidecarName(segment)) {
      throw new Error(`Storage key "${key}" uses a reserved internal suffix.`);
    }
    const baseName = segment.split('.')[0]!.trimEnd().toLowerCase();
    if (RESERVED_WINDOWS_NAMES.has(baseName)) {
      throw new Error(`Storage key "${key}" uses reserved OS device name "${segment}".`);
    }
  }

  return segments.join('/');
}

function validateListPrefix(prefix: unknown): string {
  if (prefix === undefined || prefix === '') {
    return '';
  }
  if (typeof prefix !== 'string') {
    throw new Error('Storage list prefix must be a string.');
  }
  if (prefix.includes('\\') || prefix.includes(':') || prefix.startsWith('/')) {
    throw new Error(`Invalid storage prefix "${prefix}".`);
  }
  for (let i = 0; i < prefix.length; i++) {
    const code = prefix.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      throw new Error('Storage list prefix contains forbidden control characters.');
    }
  }
  const parts = prefix.split('/');
  for (const part of parts) {
    if (part === '.' || part === '..') {
      throw new Error(`Storage list prefix "${prefix}" cannot contain relative traversal.`);
    }
  }
  return prefix;
}

async function renameWithWindowsRetry(src: string, dest: string): Promise<void> {
  const maxAttempts = process.platform === 'win32' ? 6 : 1;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      await rename(src, dest);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (
        attempt + 1 < maxAttempts &&
        (code === 'EPERM' || code === 'EACCES' || code === 'EBUSY')
      ) {
        await new Promise((resolve) => setTimeout(resolve, 15 * (attempt + 1)));
        continue;
      }
      throw err;
    }
  }
}

async function writeAndSyncFile(
  filePath: string,
  payload: string | Uint8Array,
): Promise<void> {
  const handle = await open(filePath, 'w');
  try {
    if (typeof payload === 'string') {
      await handle.writeFile(payload, 'utf8');
    } else {
      await handle.writeFile(payload);
    }
    await handle.sync();
  } finally {
    await handle.close();
  }
}

function bufferToStandaloneUint8Array(buf: Buffer): Uint8Array {
  return new Uint8Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
}

/**
 * Options for {@link resolveUserDataStorageRoot}.
 */
export interface ResolveUserDataStorageRootOptions {
  /** Active Steam user ID (sanitized strictly to alphanumeric chars before scoping). */
  readonly steamId?: string | null;
  /** When `true` (default) and `steamId` is valid, scope saves under `userData/storage/<steamId>/`. */
  readonly steamIdScopedStorage?: boolean;
}

/**
 * Resolves the sandboxed `userData` storage directory, optionally scoped to
 * `userData/storage/<steamId>/` on Steam multi-account PCs when `steamIdScopedStorage`
 * is enabled and an active Steam ID is available.
 */
export function resolveUserDataStorageRoot(
  userDataDir: string,
  options: ResolveUserDataStorageRootOptions = {},
): string {
  const baseRoot = path.resolve(userDataDir, 'storage');
  if (options.steamIdScopedStorage === false || typeof options.steamId !== 'string') {
    return baseRoot;
  }
  const safeSteamId = options.steamId.replace(/[^a-zA-Z0-9]/g, '').slice(0, 64);
  if (safeSteamId.length === 0) {
    return baseRoot;
  }
  const scopedRoot = path.resolve(baseRoot, safeSteamId);
  return isWithinDir(baseRoot, scopedRoot) ? scopedRoot : baseRoot;
}

/**
 * Creates a sandboxed, atomic file storage manager rooted inside `rootDir`
 * (typically `path.join(app.getPath('userData'), 'storage')`, or
 * `userData/storage/<steamId>/` when Steam-ID scoping is active).
 *
 * Durability & safety guarantees:
 * - Strict key validation preventing path traversal, backslash/drive escapes, and symlink escapes.
 * - Atomic writes: writes to a sibling `.brought-tmp.<pid>.<n>` file, `fsync`s, rotates
 *   any previous file into `<file>.bak`, and atomically renames the temp file into place.
 * - Per-key async write serialization so concurrent writes never race.
 */
export function createUserDataStorageManager(
  rootDir: string,
  options: UserDataStorageManagerOptions = {},
): UserDataStorageManager {
  const resolvedRoot = path.resolve(rootDir);
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_PAYLOAD_BYTES;
  const keyLocks = new Map<string, Promise<void>>();

  const ensureRootRealPath = async (): Promise<string> => {
    await mkdir(resolvedRoot, { recursive: true });
    return realpath(resolvedRoot);
  };

  const resolveKeyPath = (rawKey: string): { readonly key: string; readonly fullPath: string } => {
    const key = validateStorageKey(rawKey);
    const fullPath = path.resolve(resolvedRoot, ...key.split('/'));
    if (!isWithinDir(resolvedRoot, fullPath)) {
      throw new Error(`Storage key "${rawKey}" escapes storage root.`);
    }
    return { key, fullPath };
  };

  const assertNoSymlinkEscape = async (targetPath: string, realRoot: string): Promise<void> => {
    let cursor = path.dirname(targetPath);
    while (isWithinOrEqualDir(resolvedRoot, cursor)) {
      if (existsSync(cursor)) {
        const realCursor = await realpath(cursor);
        if (!isWithinOrEqualDir(realRoot, realCursor)) {
          throw new Error('Storage path resolves outside sandboxed userData root.');
        }
        break;
      }
      const parent = path.dirname(cursor);
      if (parent === cursor) {
        break;
      }
      cursor = parent;
    }

    if (existsSync(targetPath)) {
      const stat = await lstat(targetPath);
      if (stat.isSymbolicLink()) {
        const realTarget = await realpath(targetPath);
        if (!isWithinDir(realRoot, realTarget)) {
          throw new Error('Storage symlink escapes sandboxed userData root.');
        }
      }
    }
  };

  const withKeyLock = async <T>(key: string, fn: () => Promise<T>): Promise<T> => {
    const previous = keyLocks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.then(() => current);
    keyLocks.set(key, tail);
    await previous;
    try {
      return await fn();
    } finally {
      release();
      if (keyLocks.get(key) === tail) {
        keyLocks.delete(key);
      }
    }
  };

  const read = async (rawKey: string): Promise<string | null> => {
    const { fullPath } = resolveKeyPath(rawKey);
    if (!existsSync(resolvedRoot)) {
      return null;
    }
    const realRoot = await realpath(resolvedRoot);
    await assertNoSymlinkEscape(fullPath, realRoot);

    try {
      return await readFile(fullPath, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        return null;
      }
      throw err;
    }
  };

  const readBackup = async (rawKey: string): Promise<string | null> => {
    const { fullPath } = resolveKeyPath(rawKey);
    if (!existsSync(resolvedRoot)) {
      return null;
    }
    const realRoot = await realpath(resolvedRoot);
    const bakPath = `${fullPath}${INTERNAL_BACKUP_SUFFIX}`;
    await assertNoSymlinkEscape(bakPath, realRoot);

    try {
      return await readFile(bakPath, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        return null;
      }
      throw err;
    }
  };

  const readBytes = async (rawKey: string): Promise<Uint8Array | null> => {
    const { fullPath } = resolveKeyPath(rawKey);
    if (!existsSync(resolvedRoot)) {
      return null;
    }
    const realRoot = await realpath(resolvedRoot);
    await assertNoSymlinkEscape(fullPath, realRoot);

    try {
      return bufferToStandaloneUint8Array(await readFile(fullPath));
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        return null;
      }
      throw err;
    }
  };

  const readBackupBytes = async (rawKey: string): Promise<Uint8Array | null> => {
    const { fullPath } = resolveKeyPath(rawKey);
    if (!existsSync(resolvedRoot)) {
      return null;
    }
    const realRoot = await realpath(resolvedRoot);
    const bakPath = `${fullPath}${INTERNAL_BACKUP_SUFFIX}`;
    await assertNoSymlinkEscape(bakPath, realRoot);

    try {
      return bufferToStandaloneUint8Array(await readFile(bakPath));
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        return null;
      }
      throw err;
    }
  };

  const readWithMeta = async (rawKey: string): Promise<BroughtDesktopStorageReadMeta> => {
    const { fullPath } = resolveKeyPath(rawKey);
    if (!existsSync(resolvedRoot)) {
      return { data: null, loadedFromBackup: false, bytes: 0 };
    }
    const realRoot = await realpath(resolvedRoot);
    await assertNoSymlinkEscape(fullPath, realRoot);

    try {
      const primary = await readFile(fullPath, 'utf8');
      return {
        data: primary,
        loadedFromBackup: false,
        bytes: Buffer.byteLength(primary, 'utf8'),
      };
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
        // Primary read failed; attempt recovery from companion `.bak`.
      }
    }

    const bakPath = `${fullPath}${INTERNAL_BACKUP_SUFFIX}`;
    await assertNoSymlinkEscape(bakPath, realRoot);
    try {
      const backup = await readFile(bakPath, 'utf8');
      return {
        data: backup,
        loadedFromBackup: true,
        bytes: Buffer.byteLength(backup, 'utf8'),
      };
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        return { data: null, loadedFromBackup: false, bytes: 0 };
      }
      throw err;
    }
  };

  const writeAtomicPayload = async (
    rawKey: string,
    payload: string | Uint8Array,
    byteLength: number,
  ): Promise<void> => {
    if (byteLength > maxBytes) {
      throw new Error(`Storage payload (${byteLength} bytes) exceeds maximum (${maxBytes} bytes).`);
    }

    const { key, fullPath } = resolveKeyPath(rawKey);
    await withKeyLock(key, async () => {
      const realRoot = await ensureRootRealPath();
      const parentDir = path.dirname(fullPath);
      await mkdir(parentDir, { recursive: true });
      await assertNoSymlinkEscape(fullPath, realRoot);

      const nonce = `${process.pid}.${++tmpCounter}`;
      const tmpPath = `${fullPath}${INTERNAL_TMP_MARKER}${nonce}`;
      const bakPath = `${fullPath}${INTERNAL_BACKUP_SUFFIX}`;
      const bakTmpPath = `${bakPath}${INTERNAL_TMP_MARKER}${nonce}`;

      try {
        // 1. Write and fsync new payload into sibling temp file first.
        await writeAndSyncFile(tmpPath, payload);

        // 2. Rotate existing valid file into `.bak` atomically before replacing target.
        if (existsSync(fullPath)) {
          await copyFile(fullPath, bakTmpPath);
          await renameWithWindowsRetry(bakTmpPath, bakPath);
        }

        // 3. Atomically replace target with the fsync'd temp file.
        await renameWithWindowsRetry(tmpPath, fullPath);
      } catch (err) {
        await rm(tmpPath, { force: true }).catch(() => {});
        await rm(bakTmpPath, { force: true }).catch(() => {});
        throw err;
      }
    });
  };

  const write = async (rawKey: string, data: string): Promise<void> => {
    if (typeof data !== 'string') {
      throw new Error('Storage payload must be a UTF-8 string.');
    }
    await writeAtomicPayload(rawKey, data, Buffer.byteLength(data, 'utf8'));
  };

  const writeBytes = async (rawKey: string, data: Uint8Array): Promise<void> => {
    if (!(data instanceof Uint8Array)) {
      throw new Error('Storage binary payload must be a Uint8Array.');
    }
    await writeAtomicPayload(rawKey, data, data.byteLength);
  };

  const remove = async (rawKey: string): Promise<void> => {
    const { key, fullPath } = resolveKeyPath(rawKey);
    await withKeyLock(key, async () => {
      if (!existsSync(resolvedRoot)) {
        return;
      }
      const realRoot = await realpath(resolvedRoot);
      await assertNoSymlinkEscape(fullPath, realRoot);

      const bakPath = `${fullPath}${INTERNAL_BACKUP_SUFFIX}`;
      await unlink(fullPath).catch((err) => {
        if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
          throw err;
        }
      });
      await unlink(bakPath).catch((err) => {
        if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
          throw err;
        }
      });
    });
  };

  const list = async (prefix?: string): Promise<readonly string[]> => {
    const validPrefix = validateListPrefix(prefix);
    if (!existsSync(resolvedRoot)) {
      return [];
    }

    const realRoot = await realpath(resolvedRoot);
    const results: string[] = [];

    const walk = async (dir: string, relPrefix: string): Promise<void> => {
      const entries = await readdir(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (isInternalSidecarName(entry.name)) {
          continue;
        }
        const entryPath = path.join(dir, entry.name);
        if (entry.isSymbolicLink()) {
          continue;
        }
        const relKey = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          const realEntry = await realpath(entryPath);
          if (isWithinDir(realRoot, realEntry)) {
            await walk(entryPath, relKey);
          }
        } else if (entry.isFile()) {
          if (validPrefix === '' || relKey.startsWith(validPrefix)) {
            results.push(relKey);
          }
        }
      }
    };

    await walk(realRoot, '');
    results.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    return results;
  };

  const revealDir = async (): Promise<boolean> => {
    const realRoot = await ensureRootRealPath();
    if (!options.openDir) {
      return false;
    }
    return Boolean(await options.openDir(realRoot));
  };

  return {
    rootDir: resolvedRoot,
    read,
    readWithMeta,
    readBackup,
    readBytes,
    readBackupBytes,
    write,
    writeBytes,
    remove,
    list,
    revealDir,
  };
}
