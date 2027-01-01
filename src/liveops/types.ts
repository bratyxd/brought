/**
 * Structural contracts for logging, persistence, remote config fetching,
 * schema migrations, and diagnostic reporting in `brought/liveops`.
 *
 * Designed to integrate cleanly with `SaveStorageService` (`src/shared/types.ts`),
 * `brought/save` (`UnifiedSaveSystem`), and `brought/logging` (`BroughtLogger`)
 * without tight compile-time coupling.
 */

import type {
  SaveSlotEnvelope,
  SaveSlotMeta,
  SaveStorageService,
} from '../shared/types';
import type { LiveOpsClock } from './clock';
import type { LiveOpsStateEnvelope } from './schemas';

/**
 * Minimal structural logger contract compatible with `brought/logging`
 * (`BroughtLogger`) and custom/noop loggers.
 */
export interface LiveOpsLoggerLike {
  trace?(message: string, data?: unknown): void;
  debug?(message: string, data?: unknown): void;
  info(message: string, data?: unknown): void;
  warn(message: string, data?: unknown): void;
  error(message: string, data?: unknown): void;
  fatal?(message: string, data?: unknown): void;
  child?(category: string, context?: Record<string, unknown>): LiveOpsLoggerLike;
}

/**
 * Creates a silent zero-allocation no-op logger satisfying {@link LiveOpsLoggerLike}.
 */
export function createNoopLiveOpsLogger(): LiveOpsLoggerLike {
  const noop = (): void => {};
  const logger: LiveOpsLoggerLike = {
    trace: noop,
    debug: noop,
    info: noop,
    warn: noop,
    error: noop,
    fatal: noop,
    child: () => logger,
  };
  return logger;
}

/**
 * Resolves a child logger for `category` when supported, or returns `logger`.
 */
export function childLiveOpsLogger(
  logger: LiveOpsLoggerLike | undefined,
  category: string,
): LiveOpsLoggerLike {
  if (logger === undefined) {
    return createNoopLiveOpsLogger();
  }
  return typeof logger.child === 'function' ? logger.child(category) : logger;
}

/**
 * Persistence contract used by {@link LiveOpsHub} to load and store its
 * versioned {@link LiveOpsStateEnvelope}.
 */
export interface LiveOpsPersistenceAdapter {
  /** Load the raw persisted envelope (unvalidated / possibly older schemaVersion), or `null` if absent. */
  load(): Promise<unknown>;
  /** Persist a validated {@link LiveOpsStateEnvelope}. */
  save(envelope: LiveOpsStateEnvelope): Promise<void>;
  /** Optional clear/reset hook. */
  clear?(): Promise<void>;
}

/**
 * Structural subset of `brought/save`'s `UnifiedSaveSystem` (Lane B envelope or
 * Lane A raw) accepted by {@link createUnifiedSaveLiveOpsAdapter} without hard coupling.
 */
export interface UnifiedSaveSystemLike {
  saveEnvelope?<T>(
    slotId: string,
    data: T,
    options?: {
      readonly schemaVersion?: number;
      readonly label?: string;
      readonly meta?: Partial<Omit<SaveSlotMeta, 'slotId' | 'savedAt'>>;
      readonly extra?: Readonly<Record<string, unknown>>;
    },
  ): Promise<unknown>;
  loadEnvelope?<T>(
    slotId: string,
  ): Promise<
    | { readonly ok: true; readonly data: T | SaveSlotEnvelope<T> }
    | { readonly ok: true; readonly envelope: { readonly snapshot: T } }
    | { readonly ok: false; readonly error: unknown; readonly message?: string }
    | null
  >;
  saveRaw?<T>(slotId: string, data: T): Promise<unknown>;
  loadRaw?<T>(
    slotId: string,
  ): Promise<
    | { readonly ok: true; readonly data: T }
    | { readonly ok: false; readonly error: unknown; readonly message?: string }
    | null
  >;
  deleteSlot?(slotId: string): Promise<unknown>;
}

/**
 * Accepted persistence inputs for {@link LiveOpsHub}.
 */
export type LiveOpsPersistenceInput =
  | LiveOpsPersistenceAdapter
  | SaveStorageService
  | UnifiedSaveSystemLike;

/**
 * Wraps a {@link SaveStorageService} (from `brought/core` / `src/shared/types.ts`)
 * as a {@link LiveOpsPersistenceAdapter}.
 */
export function createSaveStorageLiveOpsAdapter(
  storage: SaveStorageService,
  options: {
    readonly slotId?: string;
    readonly clock?: LiveOpsClock;
    readonly label?: string;
  } = {},
): LiveOpsPersistenceAdapter {
  const slotId = options.slotId ?? 'liveops-profile';
  const label = options.label ?? 'LiveOps State';

  return {
    async load(): Promise<unknown> {
      const slot = await storage.loadSlot<unknown>(slotId);
      if (slot === null) {
        return null;
      }
      return slot.snapshot;
    },
    async save(envelope: LiveOpsStateEnvelope): Promise<void> {
      const savedAtMs = options.clock?.nowMs() ?? envelope.savedAtMs;
      const wrapped: SaveSlotEnvelope<LiveOpsStateEnvelope> = {
        formatVersion: 1,
        meta: {
          slotId,
          savedAt: new Date(savedAtMs).toISOString(),
          schemaVersion: envelope.schemaVersion,
          label,
        },
        snapshot: envelope,
      };
      await storage.saveSlot(slotId, wrapped);
    },
    async clear(): Promise<void> {
      await storage.deleteSlot(slotId);
    },
  };
}

function formatUnknownSaveError(value: unknown): string {
  if (typeof value === 'string' && value.length > 0) {
    return value;
  }
  if (value instanceof Error && value.message.length > 0) {
    return value.message;
  }
  if (
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    typeof value === 'bigint'
  ) {
    return String(value);
  }
  if (value !== null && value !== undefined) {
    try {
      return JSON.stringify(value);
    } catch {
      return 'Save operation failed';
    }
  }
  return 'Save operation failed';
}

function extractUnifiedSaveFailure(
  res: unknown,
): { readonly error: unknown; readonly message: string } | null {
  if (
    typeof res === 'object' &&
    res !== null &&
    'ok' in res &&
    (res as { readonly ok: unknown }).ok === false
  ) {
    const failed = res as { readonly error?: unknown; readonly message?: unknown };
    const message =
      typeof failed.message === 'string' && failed.message.length > 0
        ? failed.message
        : formatUnknownSaveError(failed.error);
    return { error: failed.error, message };
  }
  return null;
}

/**
 * Wraps a structural `UnifiedSaveSystem` (from `brought/save`) as a
 * {@link LiveOpsPersistenceAdapter}.
 */
export function createUnifiedSaveLiveOpsAdapter(
  saveSystem: UnifiedSaveSystemLike,
  options: {
    readonly slotId?: string;
    readonly label?: string;
  } = {},
): LiveOpsPersistenceAdapter {
  const slotId = options.slotId ?? 'liveops-profile';
  const label = options.label ?? 'LiveOps State';

  return {
    async load(): Promise<unknown> {
      if (typeof saveSystem.loadEnvelope === 'function') {
        const res = await saveSystem.loadEnvelope<unknown>(slotId);
        if (res === null) {
          return null;
        }
        if (!res.ok) {
          if (res.error === 'not_found') {
            return null;
          }
          const failed = extractUnifiedSaveFailure(res);
          throw new Error(failed?.message ?? formatUnknownSaveError(res.error));
        }
        if ('data' in res) {
          const payload = res.data;
          if (
            typeof payload === 'object' &&
            payload !== null &&
            'formatVersion' in payload &&
            'meta' in payload &&
            'snapshot' in payload
          ) {
            return (payload as SaveSlotEnvelope<unknown>).snapshot;
          }
          return payload;
        }
        if ('envelope' in res && res.envelope !== null && typeof res.envelope === 'object') {
          return res.envelope.snapshot;
        }
        return null;
      }
      if (typeof saveSystem.loadRaw === 'function') {
        const res = await saveSystem.loadRaw<unknown>(slotId);
        if (res === null) {
          return null;
        }
        if (!res.ok) {
          if (res.error === 'not_found') {
            return null;
          }
          const failed = extractUnifiedSaveFailure(res);
          throw new Error(failed?.message ?? formatUnknownSaveError(res.error));
        }
        return res.data;
      }
      throw new Error(
        'UnifiedSaveSystemLike must implement loadEnvelope() or loadRaw().',
      );
    },
    async save(envelope: LiveOpsStateEnvelope): Promise<void> {
      if (typeof saveSystem.saveEnvelope === 'function') {
        const res = await saveSystem.saveEnvelope(slotId, envelope, {
          schemaVersion: envelope.schemaVersion,
          meta: { label },
        });
        const failed = extractUnifiedSaveFailure(res);
        if (failed !== null) {
          throw new Error(failed.message);
        }
        return;
      }
      if (typeof saveSystem.saveRaw === 'function') {
        const res = await saveSystem.saveRaw(slotId, envelope);
        const failed = extractUnifiedSaveFailure(res);
        if (failed !== null) {
          throw new Error(failed.message);
        }
        return;
      }
      throw new Error(
        'UnifiedSaveSystemLike must implement saveEnvelope() or saveRaw().',
      );
    },
    async clear(): Promise<void> {
      if (typeof saveSystem.deleteSlot === 'function') {
        await saveSystem.deleteSlot(slotId);
      }
    },
  };
}

/**
 * Creates a pure in-memory {@link LiveOpsPersistenceAdapter} storing serialized
 * JSON strings (verifying JSON round-trip fidelity in headless unit tests).
 */
export function createMemoryLiveOpsPersistenceAdapter(): LiveOpsPersistenceAdapter & {
  getRawJson(): string | null;
  setRawJson(json: string): void;
} {
  let rawJson: string | null = null;
  return {
    load(): Promise<unknown> {
      if (rawJson === null) {
        return Promise.resolve(null);
      }
      return Promise.resolve(JSON.parse(rawJson) as unknown);
    },
    save(envelope: LiveOpsStateEnvelope): Promise<void> {
      rawJson = JSON.stringify(envelope);
      return Promise.resolve();
    },
    clear(): Promise<void> {
      rawJson = null;
      return Promise.resolve();
    },
    getRawJson(): string | null {
      return rawJson;
    },
    setRawJson(json: string): void {
      rawJson = json;
    },
  };
}

function isLiveOpsPersistenceAdapter(
  value: LiveOpsPersistenceInput,
): value is LiveOpsPersistenceAdapter {
  return (
    typeof (value as Partial<LiveOpsPersistenceAdapter>).load === 'function' &&
    typeof (value as Partial<LiveOpsPersistenceAdapter>).save === 'function'
  );
}

function isSaveStorageService(
  value: LiveOpsPersistenceInput,
): value is SaveStorageService {
  return (
    typeof (value as Partial<SaveStorageService>).saveSlot === 'function' &&
    typeof (value as Partial<SaveStorageService>).loadSlot === 'function'
  );
}

/**
 * Normalizes any supported persistence input (`LiveOpsPersistenceAdapter`,
 * `SaveStorageService`, or `UnifiedSaveSystemLike`) into a
 * {@link LiveOpsPersistenceAdapter}.
 */
export function resolveLiveOpsPersistenceAdapter(
  input: LiveOpsPersistenceInput,
  options: {
    readonly slotId?: string;
    readonly clock?: LiveOpsClock;
    readonly label?: string;
  } = {},
): LiveOpsPersistenceAdapter {
  if (isLiveOpsPersistenceAdapter(input)) {
    return input;
  }
  if (isSaveStorageService(input)) {
    return createSaveStorageLiveOpsAdapter(input, options);
  }
  return createUnifiedSaveLiveOpsAdapter(input, options);
}

/**
 * Request metadata passed to {@link LiveOpsRemoteAdapter.fetchConfig}.
 */
export interface LiveOpsRemoteFetchRequest {
  readonly etag: string | null;
  readonly playerId?: string;
  readonly appVersion?: string;
  readonly environment?: string;
}

/**
 * Result returned by {@link LiveOpsRemoteAdapter.fetchConfig}.
 */
export type LiveOpsRemoteFetchResult =
  | {
      readonly status: 'ok';
      readonly snapshot: unknown;
      readonly etag: string | null;
    }
  | {
      readonly status: 'not_modified';
      readonly etag: string | null;
    }
  | {
      readonly status: 'offline';
    }
  | {
      readonly status: 'error';
      readonly message: string;
      readonly httpStatus?: number;
    };

/**
 * Pluggable transport contract for fetching remote config & feature flag snapshots.
 */
export interface LiveOpsRemoteAdapter {
  fetchConfig(
    request: LiveOpsRemoteFetchRequest,
  ): Promise<LiveOpsRemoteFetchResult>;
}

/**
 * Schema migration step upgrading a persisted `LiveOpsStateEnvelope` from
 * `fromVersion` to `toVersion`.
 */
export interface LiveOpsStateMigration {
  readonly fromVersion: number;
  readonly toVersion: number;
  readonly migrate: (
    rawEnvelope: Record<string, unknown>,
  ) => Record<string, unknown>;
}

/**
 * Privacy-redacted LiveOps summary ready to embed inside `brought/logging`'s
 * `exportDiagnosticBundle` (`BroughtDiagnosticBundle.liveops`).
 */
export interface LiveOpsDiagnosticSummary {
  /** Deterministic one-way FNV-1a hash of the player's ID (never raw PII). */
  readonly playerIdHash: string;
  readonly level: number;
  readonly schemaVersion: number;
  readonly dirty: boolean;
  readonly activeEvents: readonly {
    readonly id: string;
    readonly status: 'upcoming' | 'active' | 'grace' | 'ended';
    readonly occurrenceId: string;
    readonly remainingMs: number;
  }[];
  readonly configVersion: string;
  readonly configEtag: string | null;
  readonly flags: Readonly<Record<string, boolean>>;
  readonly currencyBalances: Readonly<Record<string, number>>;
  readonly inventorySlotCount: number;
  readonly activeQuestCount: number;
  readonly completedAchievementCount: number;
  readonly committedRunCount: number;
  /** Recent economy transactions stripped of arbitrary free-form metadata. */
  readonly redactedLedger: readonly {
    readonly txId: string;
    readonly timestampMs: number;
    readonly type: 'credit' | 'debit' | 'offer_purchase';
    readonly currencyId: string;
    readonly amount: number;
    readonly balanceAfter: number;
    readonly reason: string;
  }[];
}
