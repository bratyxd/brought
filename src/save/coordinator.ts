import * as Snapshot from '@typeonce/ritmo/Snapshot';
import type { Runtime } from '@typeonce/ritmo/Runtime';
import { z } from 'zod';

import type { SaveSlotEnvelope, SaveSlotMeta } from '../shared/types';
import { crc32Hex, type SaveCompression } from './codec';
import { sanitizeSaveKey } from './paths';
import type {
  LoadEnvelopeOptions,
  SaveErrorCode,
  SaveLoadResult,
  SaveLoggerLike,
  SaveWriteResult,
  UnifiedSaveSystem,
} from './unified';

const textEncoder = new TextEncoder();

/**
 * Zod 4 schema for a checksum-verified portable save transfer bundle
 * (export/import between devices, cloud backups, or bug-repro fixtures).
 */
export const PortableSaveBundleSchema = z.object({
  format: z.literal('brought-save-transfer'),
  formatVersion: z.literal(1),
  gameId: z.string().min(1),
  gameVersion: z.string().min(1),
  exportedAt: z.string().min(1),
  payload: z.object({
    settings: z.unknown().optional(),
    liveops: z.unknown().optional(),
    slots: z
      .record(
        z.string(),
        z.object({
          formatVersion: z.number(),
          meta: z.object({
            slotId: z.string(),
            savedAt: z.string(),
            schemaVersion: z.number().optional(),
            schemaFingerprint: z.string().optional(),
            playtimeSteps: z.number().optional(),
            playtimeSeconds: z.number().optional(),
            label: z.string().optional(),
            checksum: z.string().optional(),
            extra: z.record(z.string(), z.unknown()).optional(),
          }),
          snapshot: z.unknown(),
        }),
      )
      .optional(),
  }),
  crc32: z.string().regex(/^[0-9a-f]{8}$/i),
});

/** Validated portable save transfer bundle. */
export type PortableSaveBundle = z.infer<typeof PortableSaveBundleSchema>;

/** Configuration for {@link createGameSaveCoordinator}. */
export interface GameSaveCoordinatorOptions<
  TSettings = Record<string, unknown>,
  TLiveOps = Record<string, unknown>,
> {
  /** Underlying 3-lane {@link UnifiedSaveSystem}. */
  readonly saveSystem: UnifiedSaveSystem;
  /** Optional logger for save/load/migration/transfer milestones. */
  readonly logger?: SaveLoggerLike;
  /** Game identifier embedded in transfer bundles. */
  readonly gameId: string;
  /** Game version string. Defaults to `'0.1.0'`. */
  readonly gameVersion?: string;
  /** Lane A key for user settings. Defaults to `'settings.json'`. */
  readonly settingsKey?: string;
  /** Optional Zod 4 schema validating settings on save/load. */
  readonly settingsSchema?: z.ZodType<TSettings>;
  /** Optional fallback settings returned by `loadSettingsOrDefault()`. */
  readonly defaultSettings?: TSettings;
  /** Lane B key for LiveOps / meta profile state. Defaults to `'liveops.bsav'`. */
  readonly liveOpsKey?: string;
  /** Optional Zod 4 schema validating LiveOps state on save/load. */
  readonly liveOpsSchema?: z.ZodType<TLiveOps>;
  /** Key prefix for Ritmo world snapshot slots. Defaults to `'slot_'`. */
  readonly slotPrefix?: string;
  /** Key extension for Ritmo world snapshot slots. Defaults to `'.bsav'`. */
  readonly slotExtension?: string;
  /** Compression mode for Ritmo & LiveOps envelopes. Defaults to `'gzip'`. */
  readonly compression?: SaveCompression;
  /**
   * Default `includeChecksum` policy for {@link GameSaveCoordinator.saveRuntimeSlot}.
   * Defaults to `true`. Set to `false` for fast autosaves to skip Ritmo's second
   * ECS world traversal (`Snapshot.checksum`) while keeping BSAV IEEE CRC32 integrity.
   */
  readonly includeChecksum?: boolean;
  /** Optional clock override returning epoch ms (defaults to `Date.now`). */
  readonly now?: () => number;
}

/** Options when saving a Ritmo ECS runtime snapshot slot. */
export interface SaveRuntimeSlotOptions {
  readonly label?: string;
  readonly playtimeSteps?: number;
  readonly playtimeSeconds?: number;
  readonly compression?: SaveCompression;
  /**
   * Whether to compute Ritmo's full `Snapshot.checksum(runtime)` alongside `Snapshot.save(runtime)`.
   * Defaults to the coordinator's `includeChecksum` setting (`true`). Set `false` on frequent
   * autosaves to avoid traversing the ECS world twice (BSAV container CRC32 still protects integrity).
   */
  readonly includeChecksum?: boolean;
  readonly extra?: Readonly<Record<string, unknown>>;
}

/** Result returned by `saveRuntimeSlot`. */
export type SaveRuntimeSlotResult =
  | {
      readonly ok: true;
      readonly slotId: string;
      readonly storageKey: string;
      readonly bytesWritten: number;
      readonly crc32?: string;
      readonly worldChecksum?: string;
      readonly gameVersion: number;
      readonly schemaFingerprint?: string;
      readonly savedAt: string;
    }
  | {
      readonly ok: false;
      readonly slotId: string;
      readonly error: SaveErrorCode | 'snapshot_failed';
      readonly snapshotError?: Snapshot.SnapshotError;
      readonly message: string;
    };

/** Result returned by `loadRuntimeSlot`. */
export type LoadRuntimeSlotResult =
  | {
      readonly ok: true;
      readonly slotId: string;
      readonly storageKey: string;
      readonly meta: SaveSlotMeta;
      readonly loadedFromBackup: boolean;
      readonly worldChecksum?: string;
    }
  | {
      readonly ok: false;
      readonly slotId: string;
      readonly error: SaveErrorCode | 'restore_failed';
      readonly restoreError?: Snapshot.RestoreError;
      readonly message: string;
    };

/** Options for {@link GameSaveCoordinator.exportTransferBundle}. */
export interface ExportTransferBundleOptions {
  readonly includeSettings?: boolean;
  readonly includeLiveOps?: boolean;
  readonly slotIds?: readonly string[];
}

/** Options for {@link GameSaveCoordinator.importTransferBundle}. */
export interface ImportTransferBundleOptions {
  readonly allowDifferentGameId?: boolean;
  readonly importSettings?: boolean;
  readonly importLiveOps?: boolean;
  readonly importSlots?: boolean;
}

/** Result returned by {@link GameSaveCoordinator.importTransferBundle}. */
export type ImportTransferBundleResult =
  | {
      readonly ok: true;
      readonly importedSettings: boolean;
      readonly importedLiveOps: boolean;
      readonly importedSlots: readonly string[];
    }
  | {
      readonly ok: false;
      readonly error: 'corrupted' | 'validation_failed' | 'game_mismatch' | 'io_error';
      readonly message: string;
    };

/**
 * High-level game save orchestrator coordinating:
 * - Lane A user settings (`settings.json`)
 * - Lane B LiveOps / profile state (`liveops.bsav`)
 * - Lane B Ritmo ECS `Snapshot.save` / `Snapshot.restore` / `Snapshot.migrations` slots
 * - Checksum-verified portable export / import transfer bundles
 */
export interface GameSaveCoordinator<
  TSettings = Record<string, unknown>,
  TLiveOps = Record<string, unknown>,
> {
  readonly saveSystem: UnifiedSaveSystem;

  // Lane A — Settings
  saveSettings(settings: TSettings): Promise<SaveWriteResult>;
  loadSettings(): Promise<SaveLoadResult<TSettings>>;
  loadSettingsOrDefault(): Promise<{
    readonly settings: TSettings;
    readonly loadedFromBackup: boolean;
    readonly usedDefault: boolean;
  }>;

  // Lane B — LiveOps / Profile
  saveLiveOps(
    state: TLiveOps,
    options?: {
      readonly schemaVersion?: number;
      readonly compression?: SaveCompression;
      readonly extra?: Readonly<Record<string, unknown>>;
    },
  ): Promise<SaveWriteResult>;
  loadLiveOps(
    options?: Pick<LoadEnvelopeOptions<TLiveOps>, 'migrate'>,
  ): Promise<SaveLoadResult<SaveSlotEnvelope<TLiveOps>>>;

  // Lane B — Ritmo ECS Runtime Snapshot Slots (with Snapshot.migrations)
  resolveSlotKey(slotId: string): string;
  saveRuntimeSlot(
    slotId: string,
    runtime: Runtime<any, any, any, any, any>,
    options?: SaveRuntimeSlotOptions,
  ): Promise<SaveRuntimeSlotResult>;
  loadRuntimeSlot(
    slotId: string,
    runtime: Runtime<any, any, any, any, any>,
  ): Promise<LoadRuntimeSlotResult>;
  deleteRuntimeSlot(slotId: string): Promise<void>;
  listRuntimeSlots(): Promise<readonly SaveSlotMeta[]>;

  // Portable Export / Import Transfer
  exportTransferBundle(
    options?: ExportTransferBundleOptions,
  ): Promise<{ readonly bundle: PortableSaveBundle; readonly json: string }>;
  importTransferBundle(
    input: unknown,
    options?: ImportTransferBundleOptions,
  ): Promise<ImportTransferBundleResult>;
}

function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizeValue);
  }
  if (typeof value === 'object' && value !== null) {
    const out: Record<string, unknown> = {};
    const keys = Object.keys(value).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    for (const key of keys) {
      const val = (value as Record<string, unknown>)[key];
      if (val !== undefined) {
        out[key] = canonicalizeValue(val);
      }
    }
    return out;
  }
  return value;
}

function computeTransferCrc32(payload: PortableSaveBundle['payload']): string {
  const canonicalJson = JSON.stringify(canonicalizeValue(payload));
  return crc32Hex(textEncoder.encode(canonicalJson));
}

/**
 * Creates a {@link GameSaveCoordinator} unifying settings, LiveOps persistence,
 * Ritmo `Snapshot.save`/`restore`/`migrations` slots, and CRC32-verified
 * portable export/import transfers.
 */
export function createGameSaveCoordinator<
  TSettings = Record<string, unknown>,
  TLiveOps = Record<string, unknown>,
>(
  options: GameSaveCoordinatorOptions<TSettings, TLiveOps>,
): GameSaveCoordinator<TSettings, TLiveOps> {
  const { saveSystem, logger, gameId } = options;
  const gameVersion = options.gameVersion ?? '0.1.0';
  const settingsKey = sanitizeSaveKey(options.settingsKey ?? 'settings.json');
  const liveOpsKey = sanitizeSaveKey(options.liveOpsKey ?? 'liveops.bsav');
  const slotPrefix = options.slotPrefix ?? 'slot_';
  const slotExtension = options.slotExtension ?? '.bsav';
  const compression = options.compression ?? 'gzip';
  const defaultIncludeChecksum = options.includeChecksum ?? true;
  const now = options.now ?? (() => Date.now());

  const resolveSlotKey = (slotId: string): string => {
    const cleanId = sanitizeSaveKey(slotId, 'default');
    const prefixed = cleanId.startsWith(slotPrefix)
      ? cleanId
      : `${slotPrefix}${cleanId}`;
    const full =
      slotExtension.length > 0 && !prefixed.endsWith(slotExtension)
        ? `${prefixed}${slotExtension}`
        : prefixed;
    return sanitizeSaveKey(full);
  };

  const extractSlotIdFromKey = (storageKey: string): string => {
    let id = storageKey;
    if (slotPrefix.length > 0 && id.startsWith(slotPrefix)) {
      id = id.slice(slotPrefix.length);
    }
    if (slotExtension.length > 0 && id.endsWith(slotExtension)) {
      id = id.slice(0, -slotExtension.length);
    }
    return id;
  };

  // ---- Settings (Lane A) ----

  const saveSettings = (settings: TSettings): Promise<SaveWriteResult> =>
    saveSystem.saveRaw(settingsKey, settings, {
      ...(options.settingsSchema !== undefined
        ? { schema: options.settingsSchema }
        : {}),
      pretty: true,
    });

  const loadSettings = (): Promise<SaveLoadResult<TSettings>> =>
    saveSystem.loadRaw<TSettings>(
      settingsKey,
      options.settingsSchema !== undefined
        ? { schema: options.settingsSchema }
        : undefined,
    );

  const loadSettingsOrDefault = async (): Promise<{
    readonly settings: TSettings;
    readonly loadedFromBackup: boolean;
    readonly usedDefault: boolean;
  }> => {
    const loaded = await loadSettings();
    if (loaded.ok) {
      return {
        settings: loaded.data,
        loadedFromBackup: loaded.loadedFromBackup,
        usedDefault: false,
      };
    }
    if (options.defaultSettings === undefined) {
      throw new Error(
        `Failed to load settings '${settingsKey}' and no defaultSettings provided: ${loaded.message}`,
      );
    }
    return {
      settings: structuredClone(options.defaultSettings),
      loadedFromBackup: false,
      usedDefault: true,
    };
  };

  // ---- LiveOps (Lane B) ----

  const saveLiveOps = (
    state: TLiveOps,
    opts?: {
      readonly schemaVersion?: number;
      readonly compression?: SaveCompression;
      readonly extra?: Readonly<Record<string, unknown>>;
    },
  ): Promise<SaveWriteResult> =>
    saveSystem.saveEnvelope(liveOpsKey, state, {
      ...(options.liveOpsSchema !== undefined
        ? { schema: options.liveOpsSchema }
        : {}),
      schemaVersion: opts?.schemaVersion ?? 1,
      compression: opts?.compression ?? compression,
      ...(opts?.extra !== undefined ? { meta: { extra: opts.extra } } : {}),
    });

  const loadLiveOps = (
    opts?: Pick<LoadEnvelopeOptions<TLiveOps>, 'migrate'>,
  ): Promise<SaveLoadResult<SaveSlotEnvelope<TLiveOps>>> =>
    saveSystem.loadEnvelope<TLiveOps>(liveOpsKey, {
      ...(options.liveOpsSchema !== undefined
        ? { schema: options.liveOpsSchema }
        : {}),
      ...(opts?.migrate !== undefined ? { migrate: opts.migrate } : {}),
    });

  // ---- Ritmo Snapshot Slots (Lane B) ----

  const saveRuntimeSlot = async (
    slotId: string,
    runtime: Runtime<any, any, any, any, any>,
    opts: SaveRuntimeSlotOptions = {},
  ): Promise<SaveRuntimeSlotResult> => {
    const saved = Snapshot.save(runtime);
    if (!saved.ok) {
      const msg = `Ritmo Snapshot.save failed (${saved.error._tag})`;
      logger?.error(msg, { slotId, error: saved.error });
      return {
        ok: false,
        slotId,
        error: 'snapshot_failed',
        snapshotError: saved.error,
        message: msg,
      };
    }

    const shouldIncludeChecksum =
      opts.includeChecksum ?? defaultIncludeChecksum;
    let worldChecksum: string | undefined;
    if (shouldIncludeChecksum) {
      const checksumRes = Snapshot.checksum(runtime);
      if (!checksumRes.ok) {
        const msg = `Ritmo Snapshot.checksum failed (${checksumRes.error._tag})`;
        logger?.error(msg, { slotId, error: checksumRes.error });
        return {
          ok: false,
          slotId,
          error: 'snapshot_failed',
          snapshotError: checksumRes.error,
          message: msg,
        };
      }
      worldChecksum = checksumRes.value;
    }

    const storageKey = resolveSlotKey(slotId);
    const snapshot = saved.value;
    const writeRes = await saveSystem.saveEnvelope(storageKey, snapshot, {
      schemaVersion: snapshot.gameVersion,
      ...(snapshot.schema !== undefined
        ? { schemaFingerprint: snapshot.schema }
        : {}),
      compression: opts.compression ?? compression,
      meta: {
        schemaVersion: snapshot.gameVersion,
        ...(snapshot.schema !== undefined
          ? { schemaFingerprint: snapshot.schema }
          : {}),
        ...(worldChecksum !== undefined ? { checksum: worldChecksum } : {}),
        ...(opts.label !== undefined ? { label: opts.label } : {}),
        ...(opts.playtimeSteps !== undefined
          ? { playtimeSteps: opts.playtimeSteps }
          : {}),
        ...(opts.playtimeSeconds !== undefined
          ? { playtimeSeconds: opts.playtimeSeconds }
          : {}),
        ...(opts.extra !== undefined ? { extra: opts.extra } : {}),
      },
    });

    if (!writeRes.ok) {
      return {
        ok: false,
        slotId,
        error: writeRes.error,
        message: writeRes.message,
      };
    }

    logger?.info?.(`Saved Ritmo runtime slot '${slotId}'`, {
      slotId,
      storageKey,
      bytesWritten: writeRes.bytesWritten,
      gameVersion: snapshot.gameVersion,
      ...(worldChecksum !== undefined ? { worldChecksum } : {}),
    });

    return {
      ok: true,
      slotId,
      storageKey,
      bytesWritten: writeRes.bytesWritten,
      ...(writeRes.crc32 !== undefined ? { crc32: writeRes.crc32 } : {}),
      ...(worldChecksum !== undefined ? { worldChecksum } : {}),
      gameVersion: snapshot.gameVersion,
      ...(snapshot.schema !== undefined
        ? { schemaFingerprint: snapshot.schema }
        : {}),
      savedAt: writeRes.savedAt,
    };
  };

  const loadRuntimeSlot = async (
    slotId: string,
    runtime: Runtime<any, any, any, any, any>,
  ): Promise<LoadRuntimeSlotResult> => {
    const storageKey = resolveSlotKey(slotId);
    const loaded =
      await saveSystem.loadEnvelope<Snapshot.WorldSnapshot>(storageKey);

    if (!loaded.ok) {
      return {
        ok: false,
        slotId,
        error: loaded.error,
        message: loaded.message,
      };
    }

    const restored = Snapshot.restore(runtime, loaded.data.snapshot);
    if (!restored.ok) {
      const msg = `Ritmo Snapshot.restore failed (${restored.error._tag})`;
      logger?.error(msg, {
        slotId,
        storageKey,
        error: restored.error,
      });
      return {
        ok: false,
        slotId,
        error: 'restore_failed',
        restoreError: restored.error,
        message: msg,
      };
    }

    const checksumAfter = Snapshot.checksum(runtime);
    const worldChecksum = checksumAfter.ok ? checksumAfter.value : undefined;

    if (loaded.loadedFromBackup) {
      logger?.warn(
        `Restored Ritmo runtime slot '${slotId}' from .bak backup`,
        {
          slotId,
          storageKey,
          worldChecksum,
        },
      );
    } else {
      logger?.info?.(`Restored Ritmo runtime slot '${slotId}'`, {
        slotId,
        storageKey,
        worldChecksum,
      });
    }

    return {
      ok: true,
      slotId,
      storageKey,
      meta: loaded.data.meta,
      loadedFromBackup: loaded.loadedFromBackup,
      ...(worldChecksum !== undefined ? { worldChecksum } : {}),
    };
  };

  const deleteRuntimeSlot = (slotId: string): Promise<void> =>
    saveSystem.deleteSlot(resolveSlotKey(slotId), { deleteBackup: true });

  const listRuntimeSlots = (): Promise<readonly SaveSlotMeta[]> =>
    saveSystem.listSlots(slotPrefix);

  // ---- Portable Export / Import Transfer ----

  const exportTransferBundle = async (
    opts: ExportTransferBundleOptions = {},
  ): Promise<{ readonly bundle: PortableSaveBundle; readonly json: string }> => {
    const includeSettings = opts.includeSettings ?? true;
    const includeLiveOps = opts.includeLiveOps ?? true;

    let settingsData: unknown;
    if (includeSettings) {
      const res = await loadSettings();
      if (res.ok) {
        settingsData = res.data;
      }
    }

    let liveOpsData: unknown;
    if (includeLiveOps) {
      const res = await loadLiveOps();
      if (res.ok) {
        liveOpsData = res.data.snapshot;
      }
    }

    const targetSlotIds =
      opts.slotIds !== undefined
        ? [...opts.slotIds]
        : (await saveSystem.listKeys(slotPrefix)).map(extractSlotIdFromKey);

    const exportedSlots: Record<string, SaveSlotEnvelope<unknown>> = {};
    for (const slotId of targetSlotIds) {
      const res = await saveSystem.loadEnvelope(resolveSlotKey(slotId));
      if (res.ok) {
        exportedSlots[slotId] = res.data;
      }
    }

    const payload: PortableSaveBundle['payload'] = {
      ...(settingsData !== undefined ? { settings: settingsData } : {}),
      ...(liveOpsData !== undefined ? { liveops: liveOpsData } : {}),
      ...(Object.keys(exportedSlots).length > 0
        ? { slots: exportedSlots }
        : {}),
    };

    const bundle = PortableSaveBundleSchema.parse({
      format: 'brought-save-transfer',
      formatVersion: 1,
      gameId,
      gameVersion,
      exportedAt: new Date(now()).toISOString(),
      payload,
      crc32: computeTransferCrc32(payload),
    });

    return {
      bundle,
      json: JSON.stringify(bundle, null, 2),
    };
  };

  const importTransferBundle = async (
    input: unknown,
    opts: ImportTransferBundleOptions = {},
  ): Promise<ImportTransferBundleResult> => {
    let rawObj: unknown = input;
    if (typeof input === 'string') {
      try {
        rawObj = JSON.parse(input);
      } catch (err) {
        return {
          ok: false,
          error: 'corrupted',
          message: `Invalid transfer JSON: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
    }

    const parsed = PortableSaveBundleSchema.safeParse(rawObj);
    if (!parsed.success) {
      return {
        ok: false,
        error: 'validation_failed',
        message: parsed.error.message,
      };
    }

    const bundle = parsed.data;
    if (!opts.allowDifferentGameId && bundle.gameId !== gameId) {
      return {
        ok: false,
        error: 'game_mismatch',
        message: `Transfer bundle is for game '${bundle.gameId}', expected '${gameId}'.`,
      };
    }

    // Verify IEEE CRC32 checksum BEFORE touching any persisted slot
    const actualCrc = computeTransferCrc32(bundle.payload);
    if (actualCrc.toLowerCase() !== bundle.crc32.toLowerCase()) {
      logger?.error('Rejected save transfer bundle due to CRC32 mismatch', {
        expected: bundle.crc32,
        actual: actualCrc,
      });
      return {
        ok: false,
        error: 'corrupted',
        message: `Transfer bundle checksum mismatch (expected ${bundle.crc32}, got ${actualCrc}).`,
      };
    }

    let importedSettings = false;
    if (
      (opts.importSettings ?? true) &&
      bundle.payload.settings !== undefined
    ) {
      const res = await saveSettings(bundle.payload.settings as TSettings);
      if (!res.ok) {
        return {
          ok: false,
          error: res.error === 'validation_failed' ? 'validation_failed' : 'io_error',
          message: `Failed importing settings: ${res.message}`,
        };
      }
      importedSettings = true;
    }

    let importedLiveOps = false;
    if ((opts.importLiveOps ?? true) && bundle.payload.liveops !== undefined) {
      const res = await saveLiveOps(bundle.payload.liveops as TLiveOps);
      if (!res.ok) {
        return {
          ok: false,
          error: res.error === 'validation_failed' ? 'validation_failed' : 'io_error',
          message: `Failed importing liveops state: ${res.message}`,
        };
      }
      importedLiveOps = true;
    }

    const importedSlots: string[] = [];
    if ((opts.importSlots ?? true) && bundle.payload.slots !== undefined) {
      for (const [slotId, env] of Object.entries(bundle.payload.slots)) {
        const res = await saveSystem.saveEnvelope(
          resolveSlotKey(slotId),
          env.snapshot,
          {
            schemaVersion: env.meta.schemaVersion ?? 1,
            ...(env.meta.schemaFingerprint !== undefined
              ? { schemaFingerprint: env.meta.schemaFingerprint }
              : {}),
            compression,
            meta: env.meta,
          },
        );
        if (!res.ok) {
          return {
            ok: false,
            error: 'io_error',
            message: `Failed importing slot '${slotId}': ${res.message}`,
          };
        }
        importedSlots.push(slotId);
      }
    }

    logger?.info?.('Imported portable save transfer bundle', {
      importedSettings,
      importedLiveOps,
      importedSlots,
    });

    return {
      ok: true,
      importedSettings,
      importedLiveOps,
      importedSlots,
    };
  };

  return {
    saveSystem,
    saveSettings,
    loadSettings,
    loadSettingsOrDefault,
    saveLiveOps,
    loadLiveOps,
    resolveSlotKey,
    saveRuntimeSlot,
    loadRuntimeSlot,
    deleteRuntimeSlot,
    listRuntimeSlots,
    exportTransferBundle,
    importTransferBundle,
  };
}
