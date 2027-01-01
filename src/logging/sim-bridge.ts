import { z } from 'zod';

import type {
  ActiveLogLevel,
  BroughtLogger,
  LogData,
  LogDataInput,
  LogLevel,
  LogQueryOptions,
  LogRecord,
  LogSink,
  LogStats,
} from './types';

/**
 * Zod 4 schema for active log levels emitted by simulation systems.
 */
export const SimLogLevelSchema = z.enum([
  'trace',
  'debug',
  'info',
  'warn',
  'error',
  'fatal',
]);

/**
 * Zod 4 schema for pure deterministic simulation log events written via
 * `Game.System.writeEvent(...)` inside `src/sim/` and drained in host/view
 * code via {@link drainSimLogEvents}.
 */
export const SimLogEventSchema = z.object({
  level: SimLogLevelSchema,
  category: z.string().min(1),
  message: z.string(),
  data: z.record(z.string(), z.unknown()).optional(),
  tick: z.int().min(0).optional(),
});

/**
 * Typed simulation log event emitted from deterministic `src/sim/` systems.
 */
export type SimLogEvent = z.infer<typeof SimLogEventSchema>;

/**
 * Readonly structural view of a {@link SimLogEvent} matching Ritmo's
 * `ReadonlyValue<SimLogEvent>` returned by `Events.reader` and
 * `@typeonce/ritmo-netcode` `session.events(descriptor).confirmed()`.
 */
export interface SimLogEventLike {
  readonly level: ActiveLogLevel;
  readonly category: string;
  readonly message: string;
  readonly data?: Readonly<Record<string, unknown>> | undefined;
  readonly tick?: number | undefined;
}

/**
 * Structural shape of a Ritmo `EventRecord<T>` emitted by `Events.reader` or
 * `@typeonce/ritmo-netcode` `session.events(descriptor).confirmed()`.
 */
export interface SimEventRecordLike<T = SimLogEventLike> {
  readonly tick: number;
  readonly value: T;
}

/**
 * Structural shape of a Ritmo `EventsLost` report.
 */
export interface SimEventsLostLike {
  readonly _tag: 'EventsLost';
  readonly from: number;
  readonly to: number;
  readonly reason: string;
}

/**
 * Structural Ritmo single-player host `EventReader<SimLogEvent>` (`Events.reader`).
 */
export interface RitmoEventReaderLike<T = SimLogEventLike> {
  take(): readonly SimEventRecordLike<T>[];
  lost?(): SimEventsLostLike | undefined;
}

/**
 * Structural Ritmo Netcode `EventStreams<SimLogEvent>` (`session.events(descriptor)`).
 * Reads ONLY `confirmed()` ticks so rolled-back ticks never double-log!
 */
export interface RitmoNetcodeEventStreamsLike<T = SimLogEventLike> {
  confirmed(): readonly SimEventRecordLike<T>[];
  lost?(): SimEventsLostLike | undefined;
}

/**
 * Supported event sources accepted by {@link drainSimLogEvents}.
 */
export type SimLogEventSource =
  | RitmoEventReaderLike<SimLogEventLike>
  | RitmoNetcodeEventStreamsLike<SimLogEventLike>
  | readonly SimEventRecordLike<SimLogEventLike>[]
  | readonly SimLogEventLike[];

/**
 * Options for {@link drainSimLogEvents}.
 */
export interface DrainSimLogEventsOptions {
  /** Category prefix prepended to each `SimLogEvent.category`. Defaults to `'sim'`. */
  readonly categoryPrefix?: string;
  /** Whether to attach `simTick` to emitted log metadata. Defaults to `true`. */
  readonly includeTick?: boolean;
  /** Whether to log a warning whenever `reader.lost()` reports dropped/resynced events. Defaults to `true`. */
  readonly warnOnLost?: boolean;
}

/**
 * Result returned by {@link drainSimLogEvents}.
 */
export interface DrainSimLogEventsResult {
  /** Number of confirmed simulation log events forwarded to `logger`. */
  readonly drainedCount: number;
  /** Any `EventsLost` reports drained from `reader.lost()` prior to reading events. */
  readonly lostReports: readonly SimEventsLostLike[];
}

const EMPTY_NOOP_STATS: LogStats = Object.freeze({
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
});

/**
 * Creates a zero-DOM, zero-side-effect no-op {@link BroughtLogger} for headless
 * simulation tests and benchmarks. Lazy data thunks are NEVER invoked.
 */
export function createNoopLogger(category: string = 'noop'): BroughtLogger {
  let currentLevel: LogLevel = 'none';
  const noopUnsub = (): void => {};

  const logger: BroughtLogger = {
    category,
    isNoop: true,
    getLevel(): LogLevel {
      return currentLevel;
    },
    setLevel(level: LogLevel): void {
      currentLevel = level;
    },
    isEnabled(_level: ActiveLogLevel): boolean {
      return false;
    },
    log(_level: ActiveLogLevel, _message: string, _data?: LogDataInput): void {
      // Intentionally no-op: never invokes lazy data thunks.
    },
    trace(_message: string, _data?: LogDataInput): void {},
    debug(_message: string, _data?: LogDataInput): void {},
    info(_message: string, _data?: LogDataInput): void {},
    warn(_message: string, _data?: LogDataInput): void {},
    error(_message: string, _data?: LogDataInput): void {},
    fatal(_message: string, _data?: LogDataInput): void {},
    child(subCategory: string, _defaultContext?: LogData): BroughtLogger {
      const cleaned = subCategory.trim();
      return createNoopLogger(cleaned.length > 0 ? cleaned : category);
    },
    addSink(_sink: LogSink): () => void {
      return noopUnsub;
    },
    getEntries(_options?: LogQueryOptions): readonly LogRecord[] {
      return [];
    },
    getFormattedTail(_count?: number): readonly string[] {
      return [];
    },
    getStats(): LogStats {
      return EMPTY_NOOP_STATS;
    },
    clearBuffer(): void {},
    flush(): Promise<void> {
      return Promise.resolve();
    },
    dispose(): Promise<void> {
      return Promise.resolve();
    },
  };

  return logger;
}

function isEventRecord(
  item: SimEventRecordLike<SimLogEventLike> | SimLogEventLike,
): item is SimEventRecordLike<SimLogEventLike> {
  return (
    typeof item === 'object' &&
    item !== null &&
    'tick' in item &&
    'value' in item &&
    typeof (item as { readonly value?: unknown }).value === 'object' &&
    (item as { readonly value?: unknown }).value !== null
  );
}

/**
 * Drains deterministic `SimLogEvent`s from a Ritmo `Events.reader`, a
 * `@typeonce/ritmo-netcode` `session.events(descriptor)` stream (strictly reading
 * `.confirmed()` so rolled-back ticks never double-log), or an array of records,
 * and emits them into a host/view {@link BroughtLogger}.
 */
export function drainSimLogEvents(
  source: SimLogEventSource,
  logger: BroughtLogger,
  options: DrainSimLogEventsOptions = {},
): DrainSimLogEventsResult {
  const categoryPrefix = options.categoryPrefix ?? 'sim';
  const includeTick = options.includeTick ?? true;
  const warnOnLost = options.warnOnLost ?? true;

  const lostReports: SimEventsLostLike[] = [];
  if (
    !Array.isArray(source) &&
    'lost' in source &&
    typeof source.lost === 'function'
  ) {
    let report = source.lost();
    let guard = 0;
    while (report !== undefined && guard < 16) {
      lostReports.push(report);
      if (warnOnLost) {
        logger.child(categoryPrefix).warn('SimLogEvent stream lost events', {
          from: report.from,
          to: report.to,
          reason: report.reason,
        });
      }
      report = source.lost();
      guard += 1;
    }
  }

  let rawItems: readonly (SimEventRecordLike<SimLogEventLike> | SimLogEventLike)[];
  if (Array.isArray(source)) {
    rawItems = source;
  } else if ('confirmed' in source && typeof source.confirmed === 'function') {
    rawItems = source.confirmed();
  } else if ('take' in source && typeof source.take === 'function') {
    rawItems = source.take();
  } else {
    rawItems = [];
  }

  const childCache = new Map<string, BroughtLogger>();
  const getCategoryLogger = (rawCategory: string): BroughtLogger => {
    const cleanCat = rawCategory.trim() || 'general';
    const fullCat =
      categoryPrefix.length > 0 ? `${categoryPrefix}.${cleanCat}` : cleanCat;
    let cached = childCache.get(fullCat);
    if (cached === undefined) {
      cached = logger.child(fullCat);
      childCache.set(fullCat, cached);
    }
    return cached;
  };

  let drainedCount = 0;
  for (const item of rawItems) {
    const recordTick = isEventRecord(item) ? item.tick : undefined;
    const candidate = isEventRecord(item) ? item.value : item;
    const parsed = SimLogEventSchema.safeParse(candidate);
    if (!parsed.success) {
      continue;
    }
    const ev = parsed.data;
    const effectiveTick = ev.tick ?? recordTick;
    const mergedData: LogData | undefined =
      includeTick && effectiveTick !== undefined
        ? { ...ev.data, simTick: effectiveTick }
        : ev.data;

    getCategoryLogger(ev.category).log(ev.level, ev.message, mergedData);
    drainedCount += 1;
  }

  return {
    drainedCount,
    lostReports,
  };
}
