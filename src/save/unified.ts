import type { z } from 'zod';

import type {
  SaveSlotEnvelope,
  SaveSlotMeta,
  SaveStorageBackend,
  SaveStorageService,
} from '../shared/types';
import {
  adaptSaveStorageToBackupStore,
  type BackupSaveStore,
} from './backends';
import {
  DEFAULT_MAX_SAVE_BYTES,
  SaveChunkReader,
  SaveChunkWriter,
  SaveCodecError,
  type SaveCompression,
} from './codec';
import { sanitizeSaveKey } from './paths';
import {
  createWorkerSaveCodec,
  type SaveWorkerClient,
  type SaveWorkerOptions,
} from './worker';

/**
 * Brought's 3-lane save decision matrix (Bring Engine parity):
 * - `'raw'`: Lane A — human-editable JSON (`settings.json`), atomic `.bak` backup
 * - `'envelope'`: Lane B — `BSAV` + IEEE CRC32 + compression + `SaveSlotEnvelope`
 * - `'chunked'`: Lane C — `BSAV` + `SaveChunkWriter`/`SaveChunkReader` + CRC32 + compression
 */
export type SaveLane = 'raw' | 'envelope' | 'chunked';

/** Typed error codes returned by {@link UnifiedSaveSystem} operations. */
export type SaveErrorCode =
  | 'not_found'
  | 'corrupted'
  | 'validation_failed'
  | 'size_limit'
  | 'io_error';

/**
 * Structural logger contract accepted by {@link createUnifiedSaveSystem}.
 * Directly satisfied by `BroughtLogger` and `createNoopLogger()` from `brought/logging`.
 */
export interface SaveLoggerLike {
  debug?(message: string, data?: Readonly<Record<string, unknown>>): void;
  info?(message: string, data?: Readonly<Record<string, unknown>>): void;
  warn(message: string, data?: Readonly<Record<string, unknown>>): void;
  error(message: string, data?: Readonly<Record<string, unknown>>): void;
}

/** Result returned by `saveRaw`, `saveEnvelope`, and `saveChunked`. */
export type SaveWriteResult =
  | {
      readonly ok: true;
      readonly key: string;
      readonly lane: SaveLane;
      readonly bytesWritten: number;
      readonly crc32?: string;
      readonly compression?: SaveCompression;
      readonly compressionFallback?: boolean;
      readonly savedAt: string;
    }
  | {
      readonly ok: false;
      readonly key: string;
      readonly lane: SaveLane;
      readonly error: SaveErrorCode;
      readonly message: string;
    };

/** Result returned by `loadRaw`, `loadEnvelope`, and `loadChunked`. */
export type SaveLoadResult<T> =
  | {
      readonly ok: true;
      readonly key: string;
      readonly lane: SaveLane;
      readonly data: T;
      readonly loadedFromBackup: boolean;
      readonly schemaVersion?: number;
      readonly savedAt?: string;
      readonly crc32?: string;
      readonly meta?: SaveSlotMeta;
    }
  | {
      readonly ok: false;
      readonly key: string;
      readonly lane: SaveLane;
      readonly error: SaveErrorCode;
      readonly message: string;
    };

/** Payload returned on successful Lane C (`chunked`) load. */
export interface ChunkedSaveData {
  readonly bytes: Uint8Array;
  readonly reader: SaveChunkReader;
}

/** Lifetime statistics tracked by a {@link UnifiedSaveSystem}. */
export interface UnifiedSaveStats {
  readonly totalSavesCompleted: number;
  readonly totalLoadsCompleted: number;
  readonly totalDeletesCompleted: number;
  readonly totalBackupRecoveries: number;
  readonly totalCorruptions: number;
  readonly corruptSlots: readonly string[];
}

/** Diagnostic snapshot compatible with `exportDiagnosticBundle({ saves })`. */
export interface UnifiedSaveDiagnosticSummary {
  readonly backend: SaveStorageBackend;
  readonly slots: readonly SaveSlotMeta[];
  readonly totalSavesCompleted: number;
  readonly totalLoadsCompleted: number;
  readonly totalBackupRecoveries: number;
  readonly corruptSlots: readonly string[];
}

export interface UnifiedSaveSystemOptions {
  /** Backing storage service (`BackupSaveStore` or plain `SaveStorageService`). */
  readonly store: BackupSaveStore | SaveStorageService;
  /** Optional logger for backup recovery warnings and corruption errors. */
  readonly logger?: SaveLoggerLike;
  /** Default compression mode for Lane B (`envelope`) and Lane C (`chunked`). Defaults to `'gzip'`. */
  readonly defaultCompression?: SaveCompression;
  /** Maximum permitted uncompressed save payload size in bytes. Defaults to 64 MiB. */
  readonly maxSaveBytes?: number;
  /** Create `.bak` backups before overwriting primaries by default. Defaults to `true`. */
  readonly createBackupByDefault?: boolean;
  /** Optional clock override returning epoch ms (defaults to `Date.now`). */
  readonly now?: () => number;
  /**
   * Offload heavy save JSON serialization/parsing, CRC32, compression/decompression,
   * and `BSAV` container framing onto an inline background Web Worker when supported.
   * Defaults to `true` (falls back transparently to main-thread `codec.ts` in Node/Vitest
   * or strict-CSP environments). Pass `false` to disable, or pass {@link SaveWorkerOptions}
   * / an existing {@link SaveWorkerClient}.
   */
  readonly worker?: boolean | SaveWorkerOptions | SaveWorkerClient;
}

export interface SaveRawOptions<T> {
  readonly schema?: z.ZodType<T>;
  readonly createBackup?: boolean;
  /** Pretty-print JSON with 2-space indentation for human editing. Defaults to `true`. */
  readonly pretty?: boolean;
}

export interface LoadRawOptions<T> {
  readonly schema?: z.ZodType<T>;
}

export interface SaveEnvelopeOptions<TSnapshot> {
  readonly schema?: z.ZodType<TSnapshot>;
  readonly schemaVersion?: number;
  readonly schemaFingerprint?: string;
  readonly compression?: SaveCompression;
  readonly createBackup?: boolean;
  readonly meta?: Partial<Omit<SaveSlotMeta, 'slotId' | 'savedAt'>>;
}

export interface LoadEnvelopeOptions<TSnapshot> {
  readonly schema?: z.ZodType<TSnapshot>;
  /** Optional envelope migration hook applied before Zod schema validation. */
  readonly migrate?: (
    envelope: SaveSlotEnvelope<unknown>,
    fromSchemaVersion: number,
  ) => SaveSlotEnvelope<unknown>;
}

export interface SaveChunkedOptions {
  readonly schemaVersion?: number;
  readonly compression?: SaveCompression;
  readonly createBackup?: boolean;
}

/**
 * Bring-inspired 3-lane crash-safe Unified Save System with per-slot FIFO
 * serialization, IEEE CRC32 + Web Streams compression, and automatic `.bak`
 * corruption recovery.
 */
export interface UnifiedSaveSystem {
  readonly backend: SaveStorageBackend;
  readonly isHeadless: boolean;
  /** `true` when heavy save serialization/compression/CRC32 runs on an inline background Web Worker. */
  readonly isUsingWorker: boolean;
  readonly store: BackupSaveStore;

  /** Lane A: Save human-editable JSON (`settings.json`) with optional Zod validation and `.bak` backup. */
  saveRaw<T>(
    key: string,
    data: T,
    options?: SaveRawOptions<T>,
  ): Promise<SaveWriteResult>;

  /** Lane A: Load human-editable JSON with automatic `.bak` recovery on missing/corrupt primary. */
  loadRaw<T = unknown>(
    key: string,
    options?: LoadRawOptions<T>,
  ): Promise<SaveLoadResult<T>>;

  /** Lane B: Save a `SaveSlotEnvelope` inside a CRC32-verified, optionally compressed `BSAV` container. */
  saveEnvelope<TSnapshot>(
    key: string,
    snapshot: TSnapshot,
    options?: SaveEnvelopeOptions<TSnapshot>,
  ): Promise<SaveWriteResult>;

  /** Lane B: Load a `SaveSlotEnvelope` verifying BSAV header, decompression, CRC32, and `.bak` recovery. */
  loadEnvelope<TSnapshot = unknown>(
    key: string,
    options?: LoadEnvelopeOptions<TSnapshot>,
  ): Promise<SaveLoadResult<SaveSlotEnvelope<TSnapshot>>>;

  /** Lane C: Save tagged versioned binary chunks (`SaveChunkWriter`) inside a CRC32-verified `BSAV` container. */
  saveChunked(
    key: string,
    payload: Uint8Array | SaveChunkWriter | ((writer: SaveChunkWriter) => void),
    options?: SaveChunkedOptions,
  ): Promise<SaveWriteResult>;

  /** Lane C: Load a chunked binary `BSAV` save, validating header, CRC32, and chunk framing with `.bak` recovery. */
  loadChunked(key: string): Promise<SaveLoadResult<ChunkedSaveData>>;

  /** Delete a save slot (primary + optional `.bak`) serialized through the slot's FIFO queue. */
  deleteSlot(
    key: string,
    options?: { readonly deleteBackup?: boolean },
  ): Promise<void>;

  /** Check whether a save key exists in primary or `.bak` storage. */
  hasSlot(key: string): Promise<boolean>;

  /** List primary save keys (excluding `*.tmp` and `*.bak`) in deterministic sorted order. */
  listKeys(prefix?: string): Promise<readonly string[]>;

  /** Inspect metadata for all loadable Lane B envelope slots (optionally filtered by prefix). */
  listSlots(prefix?: string): Promise<readonly SaveSlotMeta[]>;

  /** Return lifetime save/load/recovery/corruption statistics. */
  getStats(): UnifiedSaveStats;

  /** Build a summary ready to pass into `exportDiagnosticBundle({ saves })`. */
  getDiagnosticSummary(prefix?: string): Promise<UnifiedSaveDiagnosticSummary>;

  /** Wait until all currently queued per-slot operations settle. */
  flush(): Promise<void>;

  /** Flush pending operations and dispose the underlying store if supported. */
  dispose(): Promise<void>;
}

type SingleDecodeResult<T> =
  | {
      readonly ok: true;
      readonly data: T;
      readonly schemaVersion?: number;
      readonly savedAt?: string;
      readonly crc32?: string;
      readonly meta?: SaveSlotMeta;
    }
  | {
      readonly ok: false;
      readonly error: SaveErrorCode;
      readonly message: string;
    };

function isBsavHeaderBytes(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 4 &&
    bytes[0] === 0x42 &&
    bytes[1] === 0x53 &&
    bytes[2] === 0x41 &&
    bytes[3] === 0x56
  );
}

function isSaveSlotEnvelopeShape(
  value: unknown,
): value is SaveSlotEnvelope<unknown> {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const obj = value as Partial<SaveSlotEnvelope<unknown>>;
  return (
    typeof obj.formatVersion === 'number' &&
    typeof obj.meta === 'object' &&
    obj.meta !== null &&
    typeof obj.meta.slotId === 'string' &&
    typeof obj.meta.savedAt === 'string' &&
    'snapshot' in obj
  );
}

function isSaveWorkerClient(value: unknown): value is SaveWorkerClient {
  return (
    typeof value === 'object' &&
    value !== null &&
    'encodeBsav' in value &&
    'decodeBsav' in value &&
    'encodeBsavJson' in value &&
    'decodeBsavJson' in value &&
    'dispose' in value
  );
}

/**
 * Creates a crash-safe 3-lane {@link UnifiedSaveSystem} built directly on top of
 * {@link SaveStorageService} / {@link BackupSaveStore}.
 */
export function createUnifiedSaveSystem(
  options: UnifiedSaveSystemOptions,
): UnifiedSaveSystem {
  const store = adaptSaveStorageToBackupStore(options.store);
  const logger = options.logger;
  const defaultCompression: SaveCompression =
    options.defaultCompression ?? 'gzip';
  const maxSaveBytes = Math.max(
    4096,
    Math.floor(options.maxSaveBytes ?? DEFAULT_MAX_SAVE_BYTES),
  );
  const createBackupByDefault = options.createBackupByDefault ?? true;
  const now = options.now ?? (() => Date.now());

  const ownsWorkerCodec = !isSaveWorkerClient(options.worker);
  const workerCodec: SaveWorkerClient = isSaveWorkerClient(options.worker)
    ? options.worker
    : options.worker === false
      ? createWorkerSaveCodec({ enabled: false })
      : typeof options.worker === 'object' && options.worker !== null
        ? createWorkerSaveCodec(options.worker)
        : createWorkerSaveCodec({ enabled: true });

  const slotQueues = new Map<string, Promise<unknown>>();
  const corruptSlots = new Set<string>();

  let totalSavesCompleted = 0;
  let totalLoadsCompleted = 0;
  let totalDeletesCompleted = 0;
  let totalBackupRecoveries = 0;
  let totalCorruptions = 0;

  /**
   * Serializes all operations targeting `safeKey` strictly in FIFO order so
   * concurrent autosaves and loads for the same slot can never race.
   */
  const enqueueForSlot = <T>(
    safeKey: string,
    task: () => Promise<T>,
  ): Promise<T> => {
    const previous = slotQueues.get(safeKey) ?? Promise.resolve();
    const next = previous.then(task, task);
    const cleanup = next.then(
      () => {
        if (slotQueues.get(safeKey) === cleanup) {
          slotQueues.delete(safeKey);
        }
      },
      () => {
        if (slotQueues.get(safeKey) === cleanup) {
          slotQueues.delete(safeKey);
        }
      },
    );
    slotQueues.set(safeKey, cleanup);
    return next;
  };

  /**
   * Shared Bring-style primary + `.bak` load & recovery pipeline:
   * - Missing primary + missing `.bak` -> `'not_found'`
   * - Valid primary -> `{ ok: true, loadedFromBackup: false }`
   * - Missing or corrupt primary + valid `.bak` -> `{ ok: true, loadedFromBackup: true }`,
   *   `stats.totalBackupRecoveries++`, logs `warn`
   * - Missing primary + corrupt `.bak` -> `{ ok: false, error: 'corrupted' }` (NEVER `'not_found'`)
   */
  async function loadWithBackupRecovery<TRaw, TOut>(
    safeKey: string,
    lane: SaveLane,
    readPrimary: () => Promise<TRaw | null>,
    readBackup: () => Promise<TRaw | null>,
    decode: (raw: TRaw) => Promise<SingleDecodeResult<TOut>>,
  ): Promise<SaveLoadResult<TOut>> {
    let primaryRaw: TRaw | null = null;
    let backupRaw: TRaw | null = null;
    let primaryIoError: string | null = null;

    try {
      primaryRaw = await readPrimary();
    } catch (err) {
      primaryIoError = err instanceof Error ? err.message : String(err);
    }

    if (primaryRaw !== null) {
      const primaryResult = await decode(primaryRaw);
      if (primaryResult.ok) {
        totalLoadsCompleted += 1;
        corruptSlots.delete(safeKey);
        return {
          ok: true,
          key: safeKey,
          lane,
          data: primaryResult.data,
          loadedFromBackup: false,
          ...(primaryResult.schemaVersion !== undefined
            ? { schemaVersion: primaryResult.schemaVersion }
            : {}),
          ...(primaryResult.savedAt !== undefined
            ? { savedAt: primaryResult.savedAt }
            : {}),
          ...(primaryResult.crc32 !== undefined
            ? { crc32: primaryResult.crc32 }
            : {}),
          ...(primaryResult.meta !== undefined
            ? { meta: primaryResult.meta }
            : {}),
        };
      }

      // Primary existed but failed verification -> try .bak
      try {
        backupRaw = await readBackup();
      } catch {
        backupRaw = null;
      }

      if (backupRaw !== null) {
        const backupResult = await decode(backupRaw);
        if (backupResult.ok) {
          totalLoadsCompleted += 1;
          totalBackupRecoveries += 1;
          corruptSlots.delete(safeKey);
          logger?.warn(
            `SaveSystem recovered '${safeKey}' from .bak backup after primary failure`,
            {
              key: safeKey,
              lane,
              primaryError: primaryResult.error,
              primaryMessage: primaryResult.message,
              schemaVersion: backupResult.schemaVersion,
            },
          );
          return {
            ok: true,
            key: safeKey,
            lane,
            data: backupResult.data,
            loadedFromBackup: true,
            ...(backupResult.schemaVersion !== undefined
              ? { schemaVersion: backupResult.schemaVersion }
              : {}),
            ...(backupResult.savedAt !== undefined
              ? { savedAt: backupResult.savedAt }
              : {}),
            ...(backupResult.crc32 !== undefined
              ? { crc32: backupResult.crc32 }
              : {}),
            ...(backupResult.meta !== undefined
              ? { meta: backupResult.meta }
              : {}),
          };
        }
      }

      totalCorruptions += 1;
      corruptSlots.add(safeKey);
      logger?.error(`SaveSystem failed loading '${safeKey}'`, {
        key: safeKey,
        lane,
        error: primaryResult.error,
        message: primaryResult.message,
        backupAttempted: backupRaw !== null,
      });
      return {
        ok: false,
        key: safeKey,
        lane,
        error: primaryResult.error,
        message: primaryResult.message,
      };
    }

    // Primary is missing (or had I/O read error) -> check .bak
    try {
      backupRaw = await readBackup();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logger?.error(`SaveSystem I/O error reading backup for '${safeKey}'`, {
        key: safeKey,
        lane,
        message: msg,
      });
      return {
        ok: false,
        key: safeKey,
        lane,
        error: 'io_error',
        message: msg,
      };
    }

    if (backupRaw === null) {
      if (primaryIoError !== null) {
        return {
          ok: false,
          key: safeKey,
          lane,
          error: 'io_error',
          message: primaryIoError,
        };
      }
      return {
        ok: false,
        key: safeKey,
        lane,
        error: 'not_found',
        message: `Save slot '${safeKey}' not found.`,
      };
    }

    const backupResult = await decode(backupRaw);
    if (backupResult.ok) {
      totalLoadsCompleted += 1;
      totalBackupRecoveries += 1;
      corruptSlots.delete(safeKey);
      logger?.warn(
        `SaveSystem recovered missing primary '${safeKey}' from .bak backup`,
        {
          key: safeKey,
          lane,
          schemaVersion: backupResult.schemaVersion,
        },
      );
      return {
        ok: true,
        key: safeKey,
        lane,
        data: backupResult.data,
        loadedFromBackup: true,
        ...(backupResult.schemaVersion !== undefined
          ? { schemaVersion: backupResult.schemaVersion }
          : {}),
        ...(backupResult.savedAt !== undefined
          ? { savedAt: backupResult.savedAt }
          : {}),
        ...(backupResult.crc32 !== undefined
          ? { crc32: backupResult.crc32 }
          : {}),
        ...(backupResult.meta !== undefined ? { meta: backupResult.meta } : {}),
      };
    }

    // CRITICAL Bring invariant: primary missing + .bak corrupt MUST return 'corrupted' (NOT 'not_found')!
    const effectiveError: SaveErrorCode =
      backupResult.error === 'not_found' ? 'corrupted' : backupResult.error;
    totalCorruptions += 1;
    corruptSlots.add(safeKey);
    logger?.error(
      `SaveSystem failed loading '${safeKey}': primary missing and .bak is ${effectiveError}`,
      {
        key: safeKey,
        lane,
        error: effectiveError,
        message: backupResult.message,
      },
    );
    return {
      ok: false,
      key: safeKey,
      lane,
      error: effectiveError,
      message: `Primary missing and backup invalid: ${backupResult.message}`,
    };
  }

  // ---- Lane A: Raw Human-Editable JSON ----

  const saveRaw = <T>(
    key: string,
    data: T,
    opts: SaveRawOptions<T> = {},
  ): Promise<SaveWriteResult> => {
    const safeKey = sanitizeSaveKey(key);
    return enqueueForSlot(safeKey, async () => {
      let validated: unknown = data;
      if (opts.schema !== undefined) {
        const parsed = opts.schema.safeParse(data);
        if (!parsed.success) {
          return {
            ok: false,
            key: safeKey,
            lane: 'raw',
            error: 'validation_failed',
            message: parsed.error.message,
          };
        }
        validated = parsed.data;
      }

      let encodedJson: { readonly json: string; readonly byteLength: number };
      try {
        encodedJson = await workerCodec.encodeJson(validated, {
          pretty: opts.pretty,
          maxSaveBytes,
        });
      } catch (err) {
        if (err instanceof SaveCodecError && err.code === 'size_limit') {
          return {
            ok: false,
            key: safeKey,
            lane: 'raw',
            error: 'size_limit',
            message: `Raw save '${safeKey}' exceeds maxSaveBytes (${maxSaveBytes}): ${err.message}`,
          };
        }
        return {
          ok: false,
          key: safeKey,
          lane: 'raw',
          error: 'validation_failed',
          message: err instanceof Error ? err.message : String(err),
        };
      }

      try {
        await store.writeWithBackup(
          safeKey,
          encodedJson.json,
          opts.createBackup ?? createBackupByDefault,
        );
        totalSavesCompleted += 1;
        corruptSlots.delete(safeKey);
        return {
          ok: true,
          key: safeKey,
          lane: 'raw',
          bytesWritten: encodedJson.byteLength,
          savedAt: new Date(now()).toISOString(),
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        logger?.error(`SaveSystem failed writing raw slot '${safeKey}'`, {
          key: safeKey,
          message: msg,
        });
        return {
          ok: false,
          key: safeKey,
          lane: 'raw',
          error: 'io_error',
          message: msg,
        };
      }
    });
  };

  const loadRaw = <T = unknown>(
    key: string,
    opts: LoadRawOptions<T> = {},
  ): Promise<SaveLoadResult<T>> => {
    const safeKey = sanitizeSaveKey(key);
    return enqueueForSlot(safeKey, () =>
      loadWithBackupRecovery<string, T>(
        safeKey,
        'raw',
        () => store.readRaw(safeKey),
        () => store.readBackup(safeKey),
        async (rawText) => {
          let parsedJson: unknown;
          try {
            const decoded = await workerCodec.decodeJson(rawText, { maxSaveBytes });
            parsedJson = decoded.value;
          } catch (err) {
            if (err instanceof SaveCodecError && err.code === 'size_limit') {
              return {
                ok: false,
                error: 'size_limit',
                message: `Raw save '${safeKey}' exceeded maxSaveBytes (${maxSaveBytes}).`,
              };
            }
            return {
              ok: false,
              error: 'corrupted',
              message: `Invalid JSON in '${safeKey}': ${err instanceof Error ? err.message : String(err)}`,
            };
          }
          if (opts.schema !== undefined) {
            const validated = opts.schema.safeParse(parsedJson);
            if (!validated.success) {
              return {
                ok: false,
                error: 'corrupted',
                message: `Schema validation failed for '${safeKey}': ${validated.error.message}`,
              };
            }
            return { ok: true, data: validated.data };
          }
          return { ok: true, data: parsedJson as T };
        },
      ),
    );
  };

  // ---- Lane B: BSAV + CRC32 + Compression + SaveSlotEnvelope ----

  const saveEnvelope = <TSnapshot>(
    key: string,
    snapshot: TSnapshot,
    opts: SaveEnvelopeOptions<TSnapshot> = {},
  ): Promise<SaveWriteResult> => {
    const safeKey = sanitizeSaveKey(key);
    return enqueueForSlot(safeKey, async () => {
      let validatedSnapshot: TSnapshot = snapshot;
      if (opts.schema !== undefined) {
        const parsed = opts.schema.safeParse(snapshot);
        if (!parsed.success) {
          return {
            ok: false,
            key: safeKey,
            lane: 'envelope',
            error: 'validation_failed',
            message: parsed.error.message,
          };
        }
        validatedSnapshot = parsed.data;
      }

      const savedAtMs = now();
      const savedAt = new Date(savedAtMs).toISOString();
      const schemaVersion = opts.schemaVersion ?? opts.meta?.schemaVersion ?? 1;
      const schemaFingerprint =
        opts.schemaFingerprint ?? opts.meta?.schemaFingerprint;

      const meta: SaveSlotMeta = {
        ...opts.meta,
        slotId: safeKey,
        savedAt,
        schemaVersion,
        ...(schemaFingerprint !== undefined ? { schemaFingerprint } : {}),
      };

      const envelope: SaveSlotEnvelope<TSnapshot> = {
        formatVersion: 1,
        meta,
        snapshot: validatedSnapshot,
      };

      const requestedCompression = opts.compression ?? defaultCompression;
      try {
        const encoded = await workerCodec.encodeBsavJson(envelope, {
          compression: requestedCompression,
          fallbackToNoneOnUnsupported: true,
          schemaVersion,
          savedAtMs,
          maxSaveBytes,
        });

        if (encoded.compressionFallback) {
          logger?.warn(
            `SaveSystem falling back to uncompressed BSAV for '${safeKey}' because CompressionStream is unavailable for '${requestedCompression}'`,
            {
              key: safeKey,
              lane: 'envelope',
              requestedCompression,
              effectiveCompression: encoded.compression,
            },
          );
        }

        await store.writeBytesWithBackup(
          safeKey,
          encoded.bytes,
          opts.createBackup ?? createBackupByDefault,
        );

        totalSavesCompleted += 1;
        corruptSlots.delete(safeKey);
        return {
          ok: true,
          key: safeKey,
          lane: 'envelope',
          bytesWritten: encoded.bytes.byteLength,
          crc32: encoded.crc32Hex,
          compression: encoded.compression,
          ...(encoded.compressionFallback ? { compressionFallback: true } : {}),
          savedAt,
        };
      } catch (err) {
        if (err instanceof SaveCodecError) {
          return {
            ok: false,
            key: safeKey,
            lane: 'envelope',
            error: err.code === 'size_limit' ? 'size_limit' : 'io_error',
            message: err.message,
          };
        }
        if (
          err instanceof Error &&
          (err as { readonly code?: unknown }).code === 'validation_failed'
        ) {
          return {
            ok: false,
            key: safeKey,
            lane: 'envelope',
            error: 'validation_failed',
            message: err.message,
          };
        }
        const msg = err instanceof Error ? err.message : String(err);
        logger?.error(`SaveSystem failed writing envelope slot '${safeKey}'`, {
          key: safeKey,
          message: msg,
        });
        return {
          ok: false,
          key: safeKey,
          lane: 'envelope',
          error: 'io_error',
          message: msg,
        };
      }
    });
  };

  const loadEnvelope = <TSnapshot = unknown>(
    key: string,
    opts: LoadEnvelopeOptions<TSnapshot> = {},
  ): Promise<SaveLoadResult<SaveSlotEnvelope<TSnapshot>>> => {
    const safeKey = sanitizeSaveKey(key);
    return enqueueForSlot(safeKey, () =>
      loadWithBackupRecovery<Uint8Array, SaveSlotEnvelope<TSnapshot>>(
        safeKey,
        'envelope',
        () => store.readBytes(safeKey),
        () => store.readBackupBytes(safeKey),
        async (rawBytes) => {
          let parsed: unknown;
          let containerSchemaVersion: number | undefined;
          let containerSavedAt: string | undefined;
          let containerCrcHex: string | undefined;

          if (isBsavHeaderBytes(rawBytes)) {
            try {
              const decoded = await workerCodec.decodeBsavJson(rawBytes, {
                maxSaveBytes,
                transferInput: true,
              });
              parsed = decoded.value;
              containerSchemaVersion = decoded.schemaVersion;
              containerSavedAt = new Date(decoded.savedAtMs).toISOString();
              containerCrcHex = decoded.crc32Hex;
            } catch (err) {
              if (err instanceof SaveCodecError) {
                return {
                  ok: false,
                  error:
                    err.code === 'size_limit' ? 'size_limit' : 'corrupted',
                  message: err.message,
                };
              }
              return {
                ok: false,
                error: 'corrupted',
                message: err instanceof Error ? err.message : String(err),
              };
            }
          } else {
            // Interop fallback: accept plain JSON SaveSlotEnvelope written by legacy SaveStorageService
            try {
              const decoded = await workerCodec.decodeUtf8Json(rawBytes, {
                maxSaveBytes,
                transferInput: true,
              });
              parsed = decoded.value;
            } catch (err) {
              if (err instanceof SaveCodecError) {
                return {
                  ok: false,
                  error:
                    err.code === 'size_limit' ? 'size_limit' : 'corrupted',
                  message: err.message,
                };
              }
              return {
                ok: false,
                error: 'corrupted',
                message: err instanceof Error ? err.message : String(err),
              };
            }
          }

          if (!isSaveSlotEnvelopeShape(parsed)) {
            return {
              ok: false,
              error: 'corrupted',
              message: `Payload in '${safeKey}' is not a valid SaveSlotEnvelope.`,
            };
          }

          let envelope: SaveSlotEnvelope<unknown> = parsed;
          const detectedVersion =
            envelope.meta.schemaVersion ?? containerSchemaVersion ?? 1;
          if (opts.migrate !== undefined) {
            try {
              envelope = opts.migrate(envelope, detectedVersion);
            } catch (err) {
              return {
                ok: false,
                error: 'corrupted',
                message: `Envelope migration failed for '${safeKey}': ${err instanceof Error ? err.message : String(err)}`,
              };
            }
          }

          if (opts.schema !== undefined) {
            const validated = opts.schema.safeParse(envelope.snapshot);
            if (!validated.success) {
              return {
                ok: false,
                error: 'corrupted',
                message: `Envelope snapshot validation failed for '${safeKey}': ${validated.error.message}`,
              };
            }
            envelope = {
              ...envelope,
              snapshot: validated.data,
            };
          }

          const finalMeta: SaveSlotMeta = {
            ...envelope.meta,
            ...(containerCrcHex !== undefined &&
            envelope.meta.checksum === undefined
              ? { checksum: containerCrcHex }
              : {}),
          };

          return {
            ok: true,
            data: {
              ...envelope,
              meta: finalMeta,
            } as SaveSlotEnvelope<TSnapshot>,
            schemaVersion: finalMeta.schemaVersion ?? containerSchemaVersion,
            savedAt: finalMeta.savedAt ?? containerSavedAt,
            ...(containerCrcHex !== undefined ? { crc32: containerCrcHex } : {}),
            meta: finalMeta,
          };
        },
      ),
    );
  };

  // ---- Lane C: BSAV + SaveChunkWriter / SaveChunkReader + CRC32 + Compression ----

  const saveChunked = (
    key: string,
    payload: Uint8Array | SaveChunkWriter | ((writer: SaveChunkWriter) => void),
    opts: SaveChunkedOptions = {},
  ): Promise<SaveWriteResult> => {
    const safeKey = sanitizeSaveKey(key);
    return enqueueForSlot(safeKey, async () => {
      let chunkBytes: Uint8Array;
      let ownsChunkBytes = false;
      try {
        if (payload instanceof Uint8Array) {
          chunkBytes = payload;
        } else if (payload instanceof SaveChunkWriter) {
          chunkBytes = payload.toUint8Array();
          ownsChunkBytes = true;
        } else {
          const writer = new SaveChunkWriter();
          payload(writer);
          chunkBytes = writer.toUint8Array();
          ownsChunkBytes = true;
        }
      } catch (err) {
        return {
          ok: false,
          key: safeKey,
          lane: 'chunked',
          error: 'validation_failed',
          message: err instanceof Error ? err.message : String(err),
        };
      }

      const savedAtMs = now();
      const savedAt = new Date(savedAtMs).toISOString();
      const schemaVersion = opts.schemaVersion ?? 1;

      const requestedCompression = opts.compression ?? defaultCompression;
      try {
        const encoded = await workerCodec.encodeBsav({
          payload: chunkBytes,
          payloadKind: 'chunked',
          compression: requestedCompression,
          fallbackToNoneOnUnsupported: true,
          schemaVersion,
          savedAtMs,
          maxSaveBytes,
          transferInput: ownsChunkBytes,
        });

        if (encoded.compressionFallback) {
          logger?.warn(
            `SaveSystem falling back to uncompressed BSAV for '${safeKey}' because CompressionStream is unavailable for '${requestedCompression}'`,
            {
              key: safeKey,
              lane: 'chunked',
              requestedCompression,
              effectiveCompression: encoded.compression,
            },
          );
        }

        await store.writeBytesWithBackup(
          safeKey,
          encoded.bytes,
          opts.createBackup ?? createBackupByDefault,
        );

        totalSavesCompleted += 1;
        corruptSlots.delete(safeKey);
        return {
          ok: true,
          key: safeKey,
          lane: 'chunked',
          bytesWritten: encoded.bytes.byteLength,
          crc32: encoded.crc32Hex,
          compression: encoded.compression,
          ...(encoded.compressionFallback ? { compressionFallback: true } : {}),
          savedAt,
        };
      } catch (err) {
        if (err instanceof SaveCodecError) {
          return {
            ok: false,
            key: safeKey,
            lane: 'chunked',
            error: err.code === 'size_limit' ? 'size_limit' : 'io_error',
            message: err.message,
          };
        }
        const msg = err instanceof Error ? err.message : String(err);
        logger?.error(`SaveSystem failed writing chunked slot '${safeKey}'`, {
          key: safeKey,
          message: msg,
        });
        return {
          ok: false,
          key: safeKey,
          lane: 'chunked',
          error: 'io_error',
          message: msg,
        };
      }
    });
  };

  const loadChunked = (key: string): Promise<SaveLoadResult<ChunkedSaveData>> => {
    const safeKey = sanitizeSaveKey(key);
    return enqueueForSlot(safeKey, () =>
      loadWithBackupRecovery<Uint8Array, ChunkedSaveData>(
        safeKey,
        'chunked',
        () => store.readBytes(safeKey),
        () => store.readBackupBytes(safeKey),
        async (rawBytes) => {
          try {
            const decoded = await workerCodec.decodeBsav(rawBytes, {
              maxSaveBytes,
              expectedKind: 'chunked',
              transferInput: true,
            });
            const reader = SaveChunkReader.from(decoded.payload);
            if (!reader.validateAll()) {
              return {
                ok: false,
                error: 'corrupted',
                message: `Malformed chunk framing inside '${safeKey}'.`,
              };
            }
            reader.reset();
            return {
              ok: true,
              data: {
                bytes: decoded.payload,
                reader,
              },
              schemaVersion: decoded.schemaVersion,
              savedAt: new Date(decoded.savedAtMs).toISOString(),
              crc32: decoded.crc32Hex,
            };
          } catch (err) {
            if (err instanceof SaveCodecError) {
              return {
                ok: false,
                error: err.code === 'size_limit' ? 'size_limit' : 'corrupted',
                message: err.message,
              };
            }
            return {
              ok: false,
              error: 'corrupted',
              message: err instanceof Error ? err.message : String(err),
            };
          }
        },
      ),
    );
  };

  const deleteSlot = (
    key: string,
    opts?: { readonly deleteBackup?: boolean },
  ): Promise<void> => {
    const safeKey = sanitizeSaveKey(key);
    return enqueueForSlot(safeKey, async () => {
      await store.removeWithBackup(safeKey, opts?.deleteBackup ?? true);
      totalDeletesCompleted += 1;
      corruptSlots.delete(safeKey);
    });
  };

  const hasSlot = async (key: string): Promise<boolean> => {
    const safeKey = sanitizeSaveKey(key);
    const primary = await store.readBytes(safeKey);
    if (primary !== null) {
      return true;
    }
    const backup = await store.readBackupBytes(safeKey);
    return backup !== null;
  };

  const listKeys = (prefix?: string): Promise<readonly string[]> =>
    store.listKeys(prefix);

  const parseSlotMetaFromBytes = async (
    bytes: Uint8Array,
  ): Promise<SaveSlotMeta | null> => {
    try {
      let parsed: unknown;
      let fallbackCrc: string | undefined;
      if (isBsavHeaderBytes(bytes)) {
        const decoded = await workerCodec.decodeBsavJson(bytes, {
          maxSaveBytes,
          transferInput: true,
        });
        parsed = decoded.value;
        fallbackCrc = decoded.crc32Hex;
      } else {
        const decoded = await workerCodec.decodeUtf8Json(bytes, {
          maxSaveBytes,
          transferInput: true,
        });
        parsed = decoded.value;
      }
      if (isSaveSlotEnvelopeShape(parsed)) {
        return {
          ...parsed.meta,
          ...(fallbackCrc !== undefined && parsed.meta.checksum === undefined
            ? { checksum: fallbackCrc }
            : {}),
        };
      }
      return null;
    } catch {
      return null;
    }
  };

  const listSlots = async (prefix?: string): Promise<readonly SaveSlotMeta[]> => {
    const keys = await store.listKeys(prefix);
    const metas: SaveSlotMeta[] = [];
    for (const key of keys) {
      const primaryBytes = await store.readBytes(key);
      let meta =
        primaryBytes !== null ? await parseSlotMetaFromBytes(primaryBytes) : null;
      if (meta === null) {
        const backupBytes = await store.readBackupBytes(key);
        if (backupBytes !== null) {
          meta = await parseSlotMetaFromBytes(backupBytes);
        }
      }
      if (meta !== null) {
        metas.push(meta);
      }
    }
    return metas;
  };

  const getStats = (): UnifiedSaveStats => ({
    totalSavesCompleted,
    totalLoadsCompleted,
    totalDeletesCompleted,
    totalBackupRecoveries,
    totalCorruptions,
    corruptSlots: [...corruptSlots].sort(),
  });

  const getDiagnosticSummary = async (
    prefix?: string,
  ): Promise<UnifiedSaveDiagnosticSummary> => ({
    backend: store.backend,
    slots: await listSlots(prefix),
    totalSavesCompleted,
    totalLoadsCompleted,
    totalBackupRecoveries,
    corruptSlots: [...corruptSlots].sort(),
  });

  const flush = async (): Promise<void> => {
    while (slotQueues.size > 0) {
      await Promise.all(slotQueues.values());
    }
  };

  const dispose = async (): Promise<void> => {
    await flush();
    if (ownsWorkerCodec) {
      workerCodec.dispose();
    }
    store.dispose?.();
  };

  return {
    backend: store.backend,
    isHeadless: store.isHeadless,
    get isUsingWorker(): boolean {
      return workerCodec.isUsingWorker;
    },
    store,
    saveRaw,
    loadRaw,
    saveEnvelope,
    loadEnvelope,
    saveChunked,
    loadChunked,
    deleteSlot,
    hasSlot,
    listKeys,
    listSlots,
    getStats,
    getDiagnosticSummary,
    flush,
    dispose,
  };
}
