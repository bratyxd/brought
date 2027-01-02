import { z } from 'zod';

import type { SaveSlotMeta } from '../shared/types';
import { redactDiagnosticData, redactString } from './redact';
import type {
  BroughtDesktopBridgeWithLogs,
  BroughtLogger,
  LogStats,
  RedactOptions,
} from './types';
import {
  createWorkerLogFormatter,
  isLogWorkerFormatter,
  type LogWorkerFormatter,
  type LogWorkerOptions,
} from './worker';

const LogStatsSchema = z.object({
  totalLogged: z.int().min(0),
  droppedCount: z.int().min(0),
  bufferedCount: z.int().min(0),
  maxEntries: z.int().min(0),
  traceCount: z.int().min(0),
  debugCount: z.int().min(0),
  infoCount: z.int().min(0),
  warnCount: z.int().min(0),
  errorCount: z.int().min(0),
  fatalCount: z.int().min(0),
  sinkErrors: z.int().min(0),
  reentrantDropped: z.int().min(0),
});

const SaveSlotMetaSchema = z.object({
  slotId: z.string(),
  savedAt: z.string(),
  schemaVersion: z.number().optional(),
  schemaFingerprint: z.string().optional(),
  playtimeSteps: z.number().optional(),
  playtimeSeconds: z.number().optional(),
  label: z.string().optional(),
  checksum: z.string().optional(),
  extra: z.record(z.string(), z.unknown()).optional(),
});

const DiagnosticLogEntrySchema = z.object({
  seq: z.int().min(1),
  timestampMs: z.number(),
  timestampIso: z.string(),
  level: z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal']),
  category: z.string(),
  message: z.string(),
  data: z.record(z.string(), z.unknown()).optional(),
  formatted: z.string(),
});

/**
 * Zod 4 schema for Brought Engine's v1 privacy-redacted Diagnostic Feedback Bundle.
 */
export const BroughtDiagnosticBundleSchema = z.object({
  schemaVersion: z.literal(1),
  bundleId: z.string().min(1),
  createdAt: z.string().min(1),
  game: z.object({
    id: z.string().min(1),
    name: z.string().min(1),
    version: z.string().min(1),
    targetFps: z.number().positive().optional(),
  }),
  environment: z.object({
    runtime: z.enum(['desktop', 'web', 'node', 'unknown']),
    platform: z.string(),
    userAgent: z.string().optional(),
    language: z.string().optional(),
    timezone: z.string().optional(),
    hardwareConcurrency: z.number().optional(),
    versions: z
      .object({
        electron: z.string().optional(),
        chrome: z.string().optional(),
        node: z.string().optional(),
      })
      .optional(),
    screen: z
      .object({
        width: z.number(),
        height: z.number(),
        devicePixelRatio: z.number().optional(),
      })
      .optional(),
  }),
  renderer: z
    .object({
      backend: z.string(),
      webgpuAdapter: z.string().optional(),
      contextLossCount: z.int().min(0).optional(),
      fps: z.number().optional(),
      viewport: z
        .object({
          width: z.number(),
          height: z.number(),
        })
        .optional(),
      resolution: z.number().optional(),
      antialias: z.boolean().optional(),
      extra: z.record(z.string(), z.unknown()).optional(),
    })
    .optional(),
  simulation: z
    .object({
      tickStep: z.number().optional(),
      hz: z.number().optional(),
      saveSchemaFingerprint: z.string().optional(),
      worldChecksum: z.string().optional(),
      entityCount: z.int().min(0).optional(),
      snapshot: z.unknown().optional(),
      extra: z.record(z.string(), z.unknown()).optional(),
    })
    .optional(),
  steam: z
    .object({
      available: z.boolean(),
      appId: z.number().optional(),
      isSteamDeck: z.boolean().optional(),
      cloudEnabled: z.boolean().optional(),
      extra: z.record(z.string(), z.unknown()).optional(),
    })
    .optional(),
  saves: z
    .object({
      backend: z.string().optional(),
      slots: z.array(SaveSlotMetaSchema).optional(),
      totalSavesCompleted: z.int().min(0).optional(),
      totalLoadsCompleted: z.int().min(0).optional(),
      totalBackupRecoveries: z.int().min(0).optional(),
      corruptSlots: z.array(z.string()).optional(),
      extra: z.record(z.string(), z.unknown()).optional(),
    })
    .optional(),
  logs: z.object({
    stats: LogStatsSchema,
    entries: z.array(DiagnosticLogEntrySchema),
    formattedTail: z.array(z.string()),
    desktopEngineLogTail: z.array(z.string()).optional(),
    desktopCrashLogTail: z.array(z.string()).optional(),
  }),
  userNote: z.string().optional(),
  extra: z.record(z.string(), z.unknown()).optional(),
});

/**
 * Validated v1 Brought Diagnostic Feedback Bundle type.
 */
export type BroughtDiagnosticBundle = z.infer<
  typeof BroughtDiagnosticBundleSchema
>;

/**
 * Input options for {@link exportDiagnosticBundle}.
 */
export interface ExportDiagnosticBundleOptions {
  /** Game metadata embedded in the diagnostic bundle. */
  readonly game: {
    readonly id: string;
    readonly name: string;
    readonly version?: string;
    readonly targetFps?: number;
  };
  /** Optional logger whose ring buffer and counters are captured. */
  readonly logger?: BroughtLogger;
  /** Maximum ring-buffer entries included in the bundle. Defaults to `500`. */
  readonly maxLogEntries?: number;
  /** Maximum lines read from desktop `engine.log` and `crash.log`. Defaults to `400`. */
  readonly maxDesktopLogLines?: number;
  /** Optional desktop bridge for reading `engine.log`/`crash.log` tails and Electron versions. */
  readonly desktopBridge?: BroughtDesktopBridgeWithLogs | null;
  /** Optional renderer diagnostics (backend, adapter, context loss count, FPS). */
  readonly renderer?: BroughtDiagnosticBundle['renderer'];
  /** Optional simulation diagnostics (tickStep, saveSchemaFingerprint, worldChecksum, snapshot). */
  readonly simulation?: BroughtDiagnosticBundle['simulation'];
  /** Optional lightweight Steam runtime diagnostics (availability, AppID, Steam Deck, Cloud status). */
  readonly steam?: {
    readonly available: boolean;
    readonly appId?: number;
    readonly isSteamDeck?: boolean;
    readonly cloudEnabled?: boolean;
    readonly extra?: Readonly<Record<string, unknown>>;
  };
  /** Optional save-system diagnostics (backend, slots, backup recoveries, corrupt slots). */
  readonly saves?: {
    readonly backend?: string;
    readonly slots?: readonly SaveSlotMeta[];
    readonly totalSavesCompleted?: number;
    readonly totalLoadsCompleted?: number;
    readonly totalBackupRecoveries?: number;
    readonly corruptSlots?: readonly string[];
    readonly extra?: Readonly<Record<string, unknown>>;
  };
  /** Optional player-written bug description or feedback note (redacted automatically). */
  readonly userNote?: string;
  /** Optional extra game-specific diagnostics (redacted automatically). */
  readonly extra?: Readonly<Record<string, unknown>>;
  /** Optional privacy redaction overrides. */
  readonly redactOptions?: RedactOptions;
  /** Optional timestamp override for deterministic tests (epoch ms). */
  readonly now?: () => number;
  /** Optional explicit bundle ID override for deterministic tests. */
  readonly bundleId?: string;
  /**
   * Optional inline Blob Web Worker offload for redacting & serializing large
   * diagnostic bundles off the gameplay main thread (`true`, {@link LogWorkerOptions},
   * or an existing {@link LogWorkerFormatter}). Defaults to `false`.
   */
  readonly worker?: boolean | LogWorkerOptions | LogWorkerFormatter;
}

const ZERO_LOG_STATS: LogStats = {
  totalLogged: 0,
  droppedCount: 0,
  bufferedCount: 0,
  maxEntries: 0,
  traceCount: 0,
  debugCount: 0,
  infoCount: 0,
  warnCount: 0,
  errorCount: 0,
  fatalCount: 0,
  sinkErrors: 0,
  reentrantDropped: 0,
};

function detectEnvironment(
  desktopBridge: BroughtDesktopBridgeWithLogs | null,
): BroughtDiagnosticBundle['environment'] {
  const g = globalThis as {
    readonly navigator?: {
      readonly userAgent?: string;
      readonly language?: string;
      readonly hardwareConcurrency?: number;
      readonly platform?: string;
    };
    readonly screen?: { readonly width?: number; readonly height?: number };
    readonly devicePixelRatio?: number;
    readonly process?: {
      readonly platform?: string;
      readonly versions?: {
        readonly node?: string;
        readonly electron?: string;
        readonly chrome?: string;
      };
    };
  };

  let runtime: 'desktop' | 'web' | 'node' | 'unknown' = 'unknown';
  if (desktopBridge?.isDesktop === true) {
    runtime = 'desktop';
  } else if (typeof g.navigator?.userAgent === 'string') {
    runtime = 'web';
  } else if (typeof g.process?.versions?.node === 'string') {
    runtime = 'node';
  }

  const platform =
    desktopBridge?.platform ??
    g.process?.platform ??
    g.navigator?.platform ??
    'unknown';

  const versionsSource = desktopBridge?.versions ?? g.process?.versions;
  const versions =
    versionsSource !== undefined
      ? {
          ...(versionsSource.electron !== undefined
            ? { electron: versionsSource.electron }
            : {}),
          ...(versionsSource.chrome !== undefined
            ? { chrome: versionsSource.chrome }
            : {}),
          ...(versionsSource.node !== undefined
            ? { node: versionsSource.node }
            : {}),
        }
      : undefined;

  let timezone: string | undefined;
  try {
    timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    timezone = undefined;
  }

  const screen =
    typeof g.screen?.width === 'number' && typeof g.screen?.height === 'number'
      ? {
          width: g.screen.width,
          height: g.screen.height,
          ...(typeof g.devicePixelRatio === 'number'
            ? { devicePixelRatio: g.devicePixelRatio }
            : {}),
        }
      : undefined;

  return {
    runtime,
    platform,
    ...(typeof g.navigator?.userAgent === 'string'
      ? { userAgent: g.navigator.userAgent }
      : {}),
    ...(typeof g.navigator?.language === 'string'
      ? { language: g.navigator.language }
      : {}),
    ...(timezone !== undefined ? { timezone } : {}),
    ...(typeof g.navigator?.hardwareConcurrency === 'number'
      ? { hardwareConcurrency: g.navigator.hardwareConcurrency }
      : {}),
    ...(versions !== undefined && Object.keys(versions).length > 0
      ? { versions }
      : {}),
    ...(screen !== undefined ? { screen } : {}),
  };
}

function normalizeTail(raw: readonly string[] | string | null | undefined): string[] | undefined {
  if (raw === null || raw === undefined) {
    return undefined;
  }
  if (typeof raw === 'string') {
    return raw
      .split(/\r?\n/)
      .map((line) => line.trimEnd())
      .filter((line) => line.length > 0);
  }
  return [...raw];
}

function resolveDefaultDesktopBridge(): BroughtDesktopBridgeWithLogs | null {
  const candidate = (globalThis as { readonly broughtDesktop?: unknown })
    .broughtDesktop;
  if (typeof candidate === 'object' && candidate !== null) {
    return candidate as BroughtDesktopBridgeWithLogs;
  }
  return null;
}

function generateBundleId(gameId: string, nowMs: number): string {
  const cleanGame = gameId.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 32) || 'game';
  const ts = new Date(nowMs)
    .toISOString()
    .replace(/[-:T.Z]/g, '')
    .slice(0, 14);
  const rand = Math.floor((nowMs % 0xffff) ^ (Math.random() * 0xffff))
    .toString(16)
    .padStart(4, '0');
  return `${cleanGame}-${ts}-${rand}`;
}

function redactRecordField(
  value: Readonly<Record<string, unknown>>,
  options: RedactOptions,
): Record<string, unknown> {
  const redacted = redactDiagnosticData(value, options);
  return typeof redacted === 'object' && redacted !== null && !Array.isArray(redacted)
    ? (redacted as Record<string, unknown>)
    : {};
}

/**
 * Exports a Zod-validated, privacy-redacted v1 {@link BroughtDiagnosticBundle}
 * combining game metadata, runtime environment, renderer/sim/steam/save state,
 * logger ring buffer, optional desktop `engine.log`/`crash.log` tails, and player note.
 */
export async function exportDiagnosticBundle(
  options: ExportDiagnosticBundleOptions,
): Promise<BroughtDiagnosticBundle> {
  const nowMs = options.now ? options.now() : Date.now();
  const createdAt = new Date(nowMs).toISOString();
  const desktopBridge =
    options.desktopBridge !== undefined
      ? options.desktopBridge
      : resolveDefaultDesktopBridge();

  const maxLogEntries = Math.max(0, Math.floor(options.maxLogEntries ?? 500));
  const maxDesktopLogLines = Math.max(
    0,
    Math.floor(options.maxDesktopLogLines ?? 400),
  );

  if (options.logger?.isUsingWorker) {
    await options.logger.flush();
  }

  const stats = options.logger ? options.logger.getStats() : ZERO_LOG_STATS;
  const rawEntries = options.logger
    ? options.logger.getEntries({ limit: maxLogEntries })
    : [];
  const rawTail = options.logger
    ? options.logger.getFormattedTail(maxLogEntries)
    : [];

  let desktopEngineLogTail: string[] | undefined;
  let desktopCrashLogTail: string[] | undefined;
  if (typeof desktopBridge?.logs?.readTail === 'function' && maxDesktopLogLines > 0) {
    try {
      const normalized = normalizeTail(
        await desktopBridge.logs.readTail('engine.log', maxDesktopLogLines),
      );
      desktopEngineLogTail =
        normalized !== undefined && normalized.length > maxDesktopLogLines
          ? normalized.slice(normalized.length - maxDesktopLogLines)
          : normalized;
    } catch {
      desktopEngineLogTail = undefined;
    }
    try {
      const normalized = normalizeTail(
        await desktopBridge.logs.readTail('crash.log', maxDesktopLogLines),
      );
      desktopCrashLogTail =
        normalized !== undefined && normalized.length > maxDesktopLogLines
          ? normalized.slice(normalized.length - maxDesktopLogLines)
          : normalized;
    } catch {
      desktopCrashLogTail = undefined;
    }
  }

  const baseRedactOptions: RedactOptions = {
    ...options.redactOptions,
    maxArrayLength: Math.max(
      options.redactOptions?.maxArrayLength ?? 500,
      maxLogEntries,
      maxDesktopLogLines,
      options.saves?.slots?.length ?? 0,
    ),
  };

  const resolvedBundleId = options.bundleId ?? generateBundleId(options.game.id, nowMs);
  const detectedEnv = detectEnvironment(desktopBridge) as unknown as Record<string, unknown>;

  if (options.worker !== undefined && options.worker !== false) {
    const ownsWorker = !isLogWorkerFormatter(options.worker);
    const formatter: LogWorkerFormatter = isLogWorkerFormatter(options.worker)
      ? options.worker
      : options.worker === true
        ? createWorkerLogFormatter({ enabled: true })
        : createWorkerLogFormatter(options.worker);
    try {
      if (formatter.isUsingWorker) {
        const workerRes = await formatter.formatDiagnosticBundle({
          rawBundle: {
            schemaVersion: 1,
            bundleId: resolvedBundleId,
            createdAt,
            game: {
              id: options.game.id,
              name: options.game.name,
              version: options.game.version ?? '0.1.0',
              ...(options.game.targetFps !== undefined
                ? { targetFps: options.game.targetFps }
                : {}),
            },
            environment: detectedEnv,
            ...(options.renderer !== undefined
              ? { renderer: options.renderer as unknown as Record<string, unknown> }
              : {}),
            ...(options.simulation !== undefined
              ? { simulation: options.simulation as unknown as Record<string, unknown> }
              : {}),
            ...(options.steam !== undefined ? { steam: options.steam } : {}),
            ...(options.saves !== undefined
              ? {
                  saves: {
                    ...(options.saves.backend !== undefined
                      ? { backend: options.saves.backend }
                      : {}),
                    ...(options.saves.slots !== undefined
                      ? {
                          slots: options.saves.slots.map(
                            (slot) => slot as unknown as Record<string, unknown>,
                          ),
                        }
                      : {}),
                    ...(options.saves.totalSavesCompleted !== undefined
                      ? { totalSavesCompleted: options.saves.totalSavesCompleted }
                      : {}),
                    ...(options.saves.totalLoadsCompleted !== undefined
                      ? { totalLoadsCompleted: options.saves.totalLoadsCompleted }
                      : {}),
                    ...(options.saves.totalBackupRecoveries !== undefined
                      ? {
                          totalBackupRecoveries:
                            options.saves.totalBackupRecoveries,
                        }
                      : {}),
                    ...(options.saves.corruptSlots !== undefined
                      ? { corruptSlots: options.saves.corruptSlots }
                      : {}),
                    ...(options.saves.extra !== undefined
                      ? { extra: options.saves.extra }
                      : {}),
                  },
                }
              : {}),
            logs: {
              stats: stats as unknown as Record<string, unknown>,
              entries: rawEntries,
              formattedTail: rawTail,
              ...(desktopEngineLogTail !== undefined
                ? { desktopEngineLogTail }
                : {}),
              ...(desktopCrashLogTail !== undefined
                ? { desktopCrashLogTail }
                : {}),
            },
            ...(options.userNote !== undefined
              ? { userNote: options.userNote }
              : {}),
            ...(options.extra !== undefined ? { extra: options.extra } : {}),
          },
          redactOptions: baseRedactOptions,
        });
        return BroughtDiagnosticBundleSchema.parse(workerRes.bundle);
      }
    } finally {
      if (ownsWorker) {
        formatter.dispose();
      }
    }
  }

  let normalizedSteam: Record<string, unknown> | undefined;
  if (options.steam !== undefined) {
    const steam = options.steam;
    normalizedSteam = {
      available: Boolean(steam.available),
      ...(steam.appId !== undefined ? { appId: steam.appId } : {}),
      ...(steam.isSteamDeck !== undefined
        ? { isSteamDeck: Boolean(steam.isSteamDeck) }
        : {}),
      ...(steam.cloudEnabled !== undefined
        ? { cloudEnabled: Boolean(steam.cloudEnabled) }
        : {}),
      ...(steam.extra !== undefined
        ? { extra: redactRecordField(steam.extra, baseRedactOptions) }
        : {}),
    };
  }

  let normalizedSaves: Record<string, unknown> | undefined;
  if (options.saves !== undefined) {
    const saves = options.saves;
    normalizedSaves = {
      ...(saves.backend !== undefined
        ? { backend: redactString(saves.backend, baseRedactOptions) }
        : {}),
      ...(saves.slots !== undefined
        ? {
            slots: saves.slots.map((slot) =>
              redactRecordField(slot as unknown as Record<string, unknown>, baseRedactOptions),
            ),
          }
        : {}),
      ...(saves.totalSavesCompleted !== undefined
        ? { totalSavesCompleted: saves.totalSavesCompleted }
        : {}),
      ...(saves.totalLoadsCompleted !== undefined
        ? { totalLoadsCompleted: saves.totalLoadsCompleted }
        : {}),
      ...(saves.totalBackupRecoveries !== undefined
        ? { totalBackupRecoveries: saves.totalBackupRecoveries }
        : {}),
      ...(saves.corruptSlots !== undefined
        ? {
            corruptSlots: saves.corruptSlots.map((slot) =>
              redactString(slot, baseRedactOptions),
            ),
          }
        : {}),
      ...(saves.extra !== undefined
        ? { extra: redactRecordField(saves.extra, baseRedactOptions) }
        : {}),
    };
  }

  // Redact individual sections & typed array elements directly so redactDiagnosticData
  // never injects "[...N truncated]" string sentinels into typed bundle arrays.
  const redactedBundle: Record<string, unknown> = {
    schemaVersion: 1 as const,
    bundleId: redactString(resolvedBundleId, baseRedactOptions),
    createdAt,
    game: {
      id: redactString(options.game.id, baseRedactOptions),
      name: redactString(options.game.name, baseRedactOptions),
      version: redactString(options.game.version ?? '0.1.0', baseRedactOptions),
      ...(options.game.targetFps !== undefined
        ? { targetFps: options.game.targetFps }
        : {}),
    },
    environment: redactRecordField(detectedEnv, baseRedactOptions),
    ...(options.renderer !== undefined
      ? {
          renderer: redactRecordField(
            options.renderer as unknown as Record<string, unknown>,
            baseRedactOptions,
          ),
        }
      : {}),
    ...(options.simulation !== undefined
      ? {
          simulation: redactRecordField(
            options.simulation as unknown as Record<string, unknown>,
            baseRedactOptions,
          ),
        }
      : {}),
    ...(normalizedSteam !== undefined ? { steam: normalizedSteam } : {}),
    ...(normalizedSaves !== undefined ? { saves: normalizedSaves } : {}),
    logs: {
      stats,
      entries: rawEntries.map((entry) => ({
        seq: entry.seq,
        timestampMs: entry.timestampMs,
        timestampIso: entry.timestampIso,
        level: entry.level,
        category: redactString(entry.category, baseRedactOptions),
        message: redactString(entry.message, baseRedactOptions),
        ...(entry.data !== undefined
          ? { data: redactRecordField(entry.data, baseRedactOptions) }
          : {}),
        formatted: redactString(entry.formatted, baseRedactOptions),
      })),
      formattedTail: rawTail.map((line) => redactString(line, baseRedactOptions)),
      ...(desktopEngineLogTail !== undefined
        ? {
            desktopEngineLogTail: desktopEngineLogTail.map((line) =>
              redactString(line, baseRedactOptions),
            ),
          }
        : {}),
      ...(desktopCrashLogTail !== undefined
        ? {
            desktopCrashLogTail: desktopCrashLogTail.map((line) =>
              redactString(line, baseRedactOptions),
            ),
          }
        : {}),
    },
    ...(options.userNote !== undefined
      ? { userNote: redactString(options.userNote, baseRedactOptions) }
      : {}),
    ...(options.extra !== undefined
      ? { extra: redactRecordField(options.extra, baseRedactOptions) }
      : {}),
  };

  return BroughtDiagnosticBundleSchema.parse(redactedBundle);
}

/**
 * Formats a compact, copy-pasteable plain-text diagnostic summary suitable for
 * Discord/GitHub bug reports and in-game "Copy Debug Info" buttons.
 */
export function formatDiagnosticSummaryText(
  bundle: BroughtDiagnosticBundle,
  options?: { readonly maxTailLines?: number },
): string {
  const maxTailLines = Math.max(0, Math.floor(options?.maxTailLines ?? 30));
  const lines: string[] = [];

  lines.push(`=== Brought Diagnostic Report (v${bundle.schemaVersion}) ===`);
  lines.push(`Bundle ID: ${bundle.bundleId}`);
  lines.push(`Created At: ${bundle.createdAt}`);
  lines.push(
    `Game: ${bundle.game.name} (${bundle.game.id}) v${bundle.game.version}${
      bundle.game.targetFps !== undefined ? ` @ ${bundle.game.targetFps}Hz` : ''
    }`,
  );
  lines.push(
    `Environment: ${bundle.environment.runtime} / ${bundle.environment.platform}${
      bundle.environment.versions?.electron
        ? ` (Electron ${bundle.environment.versions.electron}, Chrome ${bundle.environment.versions.chrome ?? '?'})`
        : ''
    }`,
  );

  if (bundle.renderer !== undefined) {
    const parts = [`backend=${bundle.renderer.backend}`];
    if (bundle.renderer.webgpuAdapter) {
      parts.push(`adapter=${bundle.renderer.webgpuAdapter}`);
    }
    if (bundle.renderer.fps !== undefined) {
      parts.push(`fps=${bundle.renderer.fps.toFixed(1)}`);
    }
    if (bundle.renderer.contextLossCount !== undefined) {
      parts.push(`contextLosses=${bundle.renderer.contextLossCount}`);
    }
    lines.push(`Renderer: ${parts.join(', ')}`);
  }

  if (bundle.simulation !== undefined) {
    const parts: string[] = [];
    if (bundle.simulation.tickStep !== undefined) {
      parts.push(`step=${bundle.simulation.tickStep}`);
    }
    if (bundle.simulation.saveSchemaFingerprint) {
      parts.push(`schema=${bundle.simulation.saveSchemaFingerprint}`);
    }
    if (bundle.simulation.worldChecksum) {
      parts.push(`checksum=${bundle.simulation.worldChecksum}`);
    }
    if (bundle.simulation.entityCount !== undefined) {
      parts.push(`entities=${bundle.simulation.entityCount}`);
    }
    if (parts.length > 0) {
      lines.push(`Simulation: ${parts.join(', ')}`);
    }
  }

  if (bundle.steam !== undefined) {
    const parts = [`available=${bundle.steam.available}`];
    if (bundle.steam.appId !== undefined) {
      parts.push(`appId=${bundle.steam.appId}`);
    }
    if (bundle.steam.isSteamDeck !== undefined) {
      parts.push(`steamDeck=${bundle.steam.isSteamDeck}`);
    }
    if (bundle.steam.cloudEnabled !== undefined) {
      parts.push(`cloud=${bundle.steam.cloudEnabled}`);
    }
    lines.push(`Steam: ${parts.join(', ')}`);
  }

  if (bundle.saves !== undefined) {
    const parts: string[] = [];
    if (bundle.saves.backend) {
      parts.push(`backend=${bundle.saves.backend}`);
    }
    if (bundle.saves.slots !== undefined) {
      parts.push(`slots=${bundle.saves.slots.length}`);
    }
    if (bundle.saves.totalBackupRecoveries !== undefined) {
      parts.push(`backupRecoveries=${bundle.saves.totalBackupRecoveries}`);
    }
    if (bundle.saves.corruptSlots !== undefined && bundle.saves.corruptSlots.length > 0) {
      parts.push(`corrupt=[${bundle.saves.corruptSlots.join(', ')}]`);
    }
    if (parts.length > 0) {
      lines.push(`Saves: ${parts.join(', ')}`);
    }
  }

  const s = bundle.logs.stats;
  lines.push(
    `Logs: total=${s.totalLogged}, buffered=${s.bufferedCount}/${s.maxEntries}, dropped=${s.droppedCount}, warns=${s.warnCount}, errors=${s.errorCount}, fatals=${s.fatalCount}`,
  );

  if (bundle.userNote && bundle.userNote.trim().length > 0) {
    lines.push('');
    lines.push('--- Player Note ---');
    lines.push(bundle.userNote.trim());
  }

  if (maxTailLines > 0 && bundle.logs.formattedTail.length > 0) {
    const tail = bundle.logs.formattedTail.slice(-maxTailLines);
    lines.push('');
    lines.push(`--- Recent Logs (${tail.length}) ---`);
    for (const line of tail) {
      lines.push(line);
    }
  }

  return lines.join('\n');
}

/**
 * Result returned by {@link saveDiagnosticBundleToDesktop}.
 */
export type SaveDiagnosticBundleResult =
  | {
      readonly ok: true;
      readonly fileName: string;
      readonly path: string;
      readonly revealed: boolean;
    }
  | {
      readonly ok: false;
      readonly reason: string;
    };

/**
 * Persists a diagnostic bundle JSON file to the Electron desktop shell via
 * `desktopBridge.logs.saveDiagnosticBundle` (or falls back to
 * `desktopBridge.storage.write('diagnostics/<fileName>', json)`).
 */
export async function saveDiagnosticBundleToDesktop(
  bundle: BroughtDiagnosticBundle,
  desktopBridge?: BroughtDesktopBridgeWithLogs | null,
  options?: { readonly fileName?: string; readonly reveal?: boolean },
): Promise<SaveDiagnosticBundleResult> {
  const bridge =
    desktopBridge !== undefined ? desktopBridge : resolveDefaultDesktopBridge();
  if (bridge === null) {
    return { ok: false, reason: 'Desktop bridge unavailable.' };
  }

  const safeId = bundle.bundleId.replace(/[^a-zA-Z0-9._-]/g, '-');
  const fileName = options?.fileName ?? `diagnostic-${safeId}.json`;
  const jsonContent = JSON.stringify(bundle, null, 2);

  try {
    const writeBundleFn =
      typeof bridge.logs?.writeDiagnosticBundle === 'function'
        ? bridge.logs.writeDiagnosticBundle.bind(bridge.logs)
        : typeof bridge.logs?.saveDiagnosticBundle === 'function'
          ? bridge.logs.saveDiagnosticBundle.bind(bridge.logs)
          : null;

    if (writeBundleFn !== null) {
      const savedPath = await writeBundleFn(fileName, jsonContent);
      if (savedPath === null) {
        return { ok: false, reason: 'Desktop log bridge declined bundle write.' };
      }
      let revealed = false;
      if (options?.reveal) {
        if (typeof bridge.logs?.revealDiagnosticsDir === 'function') {
          revealed = await bridge.logs.revealDiagnosticsDir();
        } else if (typeof bridge.logs?.revealDir === 'function') {
          revealed = await bridge.logs.revealDir('diagnostics');
        }
      }
      return { ok: true, fileName, path: savedPath, revealed };
    }

    if (typeof bridge.storage?.write === 'function') {
      const storageKey = `diagnostics-${fileName}`;
      await bridge.storage.write(storageKey, jsonContent);
      let revealed = false;
      if (options?.reveal && typeof bridge.storage.revealDir === 'function') {
        revealed = await bridge.storage.revealDir();
      }
      return { ok: true, fileName, path: storageKey, revealed };
    }

    return {
      ok: false,
      reason: 'Desktop bridge exposes neither logs nor storage write APIs.',
    };
  } catch (err) {
    return {
      ok: false,
      reason: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Triggers a browser file download of the redacted diagnostic bundle JSON.
 * Returns `true` when the download was initiated, or `false` in headless/non-DOM environments.
 */
export function downloadDiagnosticBundleInBrowser(
  bundle: BroughtDiagnosticBundle,
  filename?: string,
): boolean {
  const g = globalThis as {
    readonly document?: {
      createElement?(tag: string): {
        href: string;
        download: string;
        style: { display: string };
        click(): void;
        remove?(): void;
      };
      readonly body?: {
        appendChild(node: unknown): void;
        removeChild(node: unknown): void;
      };
    };
    readonly Blob?: typeof Blob;
    readonly URL?: {
      createObjectURL?(blob: Blob): string;
      revokeObjectURL?(url: string): void;
    };
  };

  if (
    typeof g.document?.createElement !== 'function' ||
    typeof g.Blob !== 'function' ||
    typeof g.URL?.createObjectURL !== 'function'
  ) {
    return false;
  }

  const safeId = bundle.bundleId.replace(/[^a-zA-Z0-9._-]/g, '-');
  const downloadName = filename ?? `diagnostic-${safeId}.json`;
  const json = JSON.stringify(bundle, null, 2);
  const blob = new g.Blob([json], { type: 'application/json;charset=utf-8' });
  const objectUrl = g.URL.createObjectURL(blob);

  try {
    const anchor = g.document.createElement('a');
    anchor.href = objectUrl;
    anchor.download = downloadName;
    anchor.style.display = 'none';
    if (g.document.body) {
      g.document.body.appendChild(anchor);
      anchor.click();
      g.document.body.removeChild(anchor);
    } else {
      anchor.click();
    }
    return true;
  } finally {
    g.URL.revokeObjectURL?.(objectUrl);
  }
}

/**
 * Options for {@link uploadDiagnosticBundle}.
 */
export interface UploadDiagnosticBundleOptions {
  readonly headers?: Readonly<Record<string, string>>;
  /** Request timeout in milliseconds. Defaults to `15_000`. */
  readonly timeoutMs?: number;
  /** Optional `fetch` override for deterministic testing. */
  readonly fetch?: typeof globalThis.fetch;
}

/**
 * Result returned by {@link uploadDiagnosticBundle}.
 */
export type UploadDiagnosticBundleResult =
  | {
      readonly ok: true;
      readonly status: number;
      readonly responseText: string;
    }
  | {
      readonly ok: false;
      readonly status?: number;
      readonly error: string;
    };

/**
 * Uploads a redacted diagnostic bundle JSON payload via HTTP POST to a player
 * feedback / crash-collection endpoint. Never throws on network errors.
 */
export async function uploadDiagnosticBundle(
  bundle: BroughtDiagnosticBundle,
  url: string,
  options: UploadDiagnosticBundleOptions = {},
): Promise<UploadDiagnosticBundleResult> {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(url);
  } catch {
    return { ok: false, error: `Invalid diagnostic upload URL: ${url}` };
  }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    return {
      ok: false,
      error: `Unsupported URL protocol '${parsedUrl.protocol}': only http/https allowed.`,
    };
  }

  const fetchFn = options.fetch ?? globalThis.fetch;
  if (typeof fetchFn !== 'function') {
    return { ok: false, error: 'Fetch API unavailable in this runtime.' };
  }

  const timeoutMs = Math.max(100, Math.floor(options.timeoutMs ?? 15_000));
  const controller =
    typeof AbortController === 'function' ? new AbortController() : null;
  const timer =
    controller !== null && typeof globalThis.setTimeout === 'function'
      ? globalThis.setTimeout(() => controller.abort(), timeoutMs)
      : null;

  try {
    const response = await fetchFn(parsedUrl.toString(), {
      method: 'POST',
      headers: {
        'content-type': 'application/json;charset=utf-8',
        ...options.headers,
      },
      body: JSON.stringify(bundle),
      ...(controller !== null ? { signal: controller.signal } : {}),
    });

    const responseText = await response.text().catch(() => '');
    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        error: `Upload failed with HTTP ${response.status}${
          responseText ? `: ${responseText.slice(0, 200)}` : ''
        }`,
      };
    }

    return {
      ok: true,
      status: response.status,
      responseText,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    if (timer !== null) {
      globalThis.clearTimeout(timer);
    }
  }
}
