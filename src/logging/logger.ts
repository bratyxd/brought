import { safeStringifyLogData, sanitizeSingleLine } from './format';
import {
  LOG_LEVEL_SEVERITY,
  type ActiveLogLevel,
  type BroughtDesktopBridgeWithLogs,
  type BroughtDesktopLogEntry,
  type BroughtLogger,
  type BroughtLoggerOptions,
  type LogData,
  type LogDataInput,
  type LogLevel,
  type LogQueryOptions,
  type LogRecord,
  type LogSink,
  type LogStats,
  type RedactOptions,
} from './types';
import {
  createWorkerLogFormatter,
  formatAndRedactLogEntrySync,
  isLogWorkerFormatter,
  type LogWorkerFormatter,
  type WorkerLogFormatOptions,
  type WorkerLogInput,
} from './worker';

const DEFAULT_MAX_ENTRIES = 2000;
const DEFAULT_MAX_LINE_BYTES = 4096;
const DEFAULT_AUTO_FLUSH_LEVELS: readonly ActiveLogLevel[] = ['error', 'fatal'];

interface RootLoggerState {
  level: LogLevel;
  readonly maxEntries: number;
  readonly maxLineBytes: number;
  readonly useUtc: boolean;
  readonly padLevel: boolean;
  readonly autoFlushLevels: ReadonlySet<ActiveLogLevel>;
  readonly redactOptions: RedactOptions | null;
  readonly now: () => number;
  readonly onSinkError?: (error: unknown, sink: LogSink) => void;
  readonly workerFormatter: LogWorkerFormatter | null;
  readonly ownsWorkerFormatter: boolean;
  readonly pendingWorkerEntries: WorkerLogInput[];
  workerFlushScheduled: boolean;
  inFlightWorkerCount: number;
  inFlightWorkerChain: Promise<void>;
  readonly sinks: Set<LogSink>;
  readonly buffer: Array<LogRecord | undefined>;
  head: number;
  size: number;
  nextSeq: number;
  totalLogged: number;
  droppedCount: number;
  traceCount: number;
  debugCount: number;
  infoCount: number;
  warnCount: number;
  errorCount: number;
  fatalCount: number;
  sinkErrors: number;
  reentrantDropped: number;
  inEmit: boolean;
  disposed: boolean;
}

function passesLevel(recordLevel: ActiveLogLevel, minLevel: LogLevel): boolean {
  return LOG_LEVEL_SEVERITY[recordLevel] >= LOG_LEVEL_SEVERITY[minLevel];
}

function incrementLevelCounter(
  state: RootLoggerState,
  level: ActiveLogLevel,
): void {
  switch (level) {
    case 'trace':
      state.traceCount += 1;
      break;
    case 'debug':
      state.debugCount += 1;
      break;
    case 'info':
      state.infoCount += 1;
      break;
    case 'warn':
      state.warnCount += 1;
      break;
    case 'error':
      state.errorCount += 1;
      break;
    case 'fatal':
      state.fatalCount += 1;
      break;
  }
}

function pushRingBuffer(state: RootLoggerState, record: LogRecord): void {
  if (state.maxEntries <= 0) {
    state.droppedCount += 1;
    return;
  }
  if (state.size < state.maxEntries) {
    const idx = (state.head + state.size) % state.maxEntries;
    state.buffer[idx] = record;
    state.size += 1;
  } else {
    state.buffer[state.head] = record;
    state.head = (state.head + 1) % state.maxEntries;
    state.droppedCount += 1;
  }
}

function readRingBuffer(
  state: RootLoggerState,
  options?: LogQueryOptions,
): readonly LogRecord[] {
  const result: LogRecord[] = [];
  const minLevel = options?.minLevel ?? 'trace';
  const categoryFilter = options?.category;

  for (let i = 0; i < state.size; i++) {
    const rec = state.buffer[(state.head + i) % state.maxEntries];
    if (rec === undefined) {
      continue;
    }
    if (!passesLevel(rec.level, minLevel)) {
      continue;
    }
    if (
      categoryFilter !== undefined &&
      rec.category !== categoryFilter &&
      !rec.category.startsWith(`${categoryFilter}.`)
    ) {
      continue;
    }
    result.push(rec);
  }

  if (options?.limit !== undefined && options.limit >= 0) {
    if (options.limit === 0) {
      return [];
    }
    if (result.length > options.limit) {
      return result.slice(result.length - options.limit);
    }
  }
  return result;
}

function getStatsSnapshot(state: RootLoggerState): LogStats {
  return {
    totalLogged: state.totalLogged,
    droppedCount: state.droppedCount,
    bufferedCount: state.size,
    maxEntries: state.maxEntries,
    traceCount: state.traceCount,
    debugCount: state.debugCount,
    infoCount: state.infoCount,
    warnCount: state.warnCount,
    errorCount: state.errorCount,
    fatalCount: state.fatalCount,
    sinkErrors: state.sinkErrors,
    reentrantDropped: state.reentrantDropped,
  };
}

function getFormatOptions(state: RootLoggerState): WorkerLogFormatOptions {
  return {
    maxLineBytes: state.maxLineBytes,
    useUtc: state.useUtc,
    padLevel: state.padLevel,
    redactOptions: state.redactOptions,
  };
}

function deliverFormattedRecord(
  state: RootLoggerState,
  record: LogRecord,
): void {
  pushRingBuffer(state, record);

  const prevInEmit = state.inEmit;
  state.inEmit = true;
  try {
    for (const sink of state.sinks) {
      if (sink.minLevel !== undefined && !passesLevel(record.level, sink.minLevel)) {
        continue;
      }
      try {
        sink.write(record);
      } catch (err) {
        state.sinkErrors += 1;
        state.onSinkError?.(err, sink);
      }
    }
  } finally {
    state.inEmit = prevInEmit;
  }
}

function drainPendingWorkerEntriesSync(state: RootLoggerState): void {
  if (state.pendingWorkerEntries.length === 0) {
    return;
  }
  const batch = state.pendingWorkerEntries.splice(0, state.pendingWorkerEntries.length);
  state.workerFlushScheduled = false;
  const formatOpts = getFormatOptions(state);
  for (const item of batch) {
    deliverFormattedRecord(state, formatAndRedactLogEntrySync(item, formatOpts));
  }
}

function dispatchWorkerBatch(state: RootLoggerState): Promise<void> {
  state.workerFlushScheduled = false;
  if (state.pendingWorkerEntries.length === 0) {
    return state.inFlightWorkerChain;
  }

  const batch = state.pendingWorkerEntries.splice(0, state.pendingWorkerEntries.length);
  const formatOpts = getFormatOptions(state);
  const formatter = state.workerFormatter;

  if (formatter === null || !formatter.isUsingWorker) {
    for (const item of batch) {
      deliverFormattedRecord(state, formatAndRedactLogEntrySync(item, formatOpts));
    }
    return state.inFlightWorkerChain;
  }

  state.inFlightWorkerCount += 1;
  const next = state.inFlightWorkerChain.then(async () => {
    try {
      let records: readonly LogRecord[];
      try {
        records = await formatter.formatAndRedactBatch(batch, formatOpts);
      } catch {
        records = batch.map((item) => formatAndRedactLogEntrySync(item, formatOpts));
      }
      for (const rec of records) {
        deliverFormattedRecord(state, rec);
      }
    } finally {
      state.inFlightWorkerCount -= 1;
    }
  });
  state.inFlightWorkerChain = next.catch(() => {});
  return next;
}

function scheduleWorkerBatch(state: RootLoggerState): void {
  if (state.workerFlushScheduled) {
    return;
  }
  state.workerFlushScheduled = true;
  queueMicrotask(() => {
    if (state.workerFlushScheduled) {
      void dispatchWorkerBatch(state);
    }
  });
}

async function flushWorkerQueue(state: RootLoggerState): Promise<void> {
  while (state.pendingWorkerEntries.length > 0) {
    await dispatchWorkerBatch(state);
  }
  await state.inFlightWorkerChain;
}

function flushSinks(state: RootLoggerState): Promise<void> {
  const runSinkFlushes = (): Promise<void> => {
    const sinks = [...state.sinks];
    return Promise.all(
      sinks.map((sink) => {
        if (typeof sink.flush !== 'function') {
          return Promise.resolve();
        }
        try {
          return Promise.resolve(sink.flush()).catch((err) => {
            state.sinkErrors += 1;
            state.onSinkError?.(err, sink);
          });
        } catch (err) {
          state.sinkErrors += 1;
          state.onSinkError?.(err, sink);
          return Promise.resolve();
        }
      }),
    ).then(() => undefined);
  };

  if (state.pendingWorkerEntries.length === 0 && state.inFlightWorkerCount === 0) {
    return runSinkFlushes();
  }
  return flushWorkerQueue(state).then(runSinkFlushes);
}

async function disposeRoot(state: RootLoggerState): Promise<void> {
  if (state.disposed) {
    return;
  }
  state.disposed = true;
  // Drain every queued and in-flight worker log before flushing/disposing sinks so zero logs drop!
  await flushWorkerQueue(state);
  await flushSinks(state);
  const sinks = [...state.sinks];
  await Promise.all(
    sinks.map(async (sink) => {
      if (typeof sink.dispose !== 'function') {
        return;
      }
      try {
        await sink.dispose();
      } catch (err) {
        state.sinkErrors += 1;
        state.onSinkError?.(err, sink);
      }
    }),
  );
  state.sinks.clear();
  if (state.ownsWorkerFormatter) {
    state.workerFormatter?.dispose();
  }
}

function resolveLogData(
  defaultContext: LogData | undefined,
  dataInput: LogDataInput,
): LogData | undefined {
  let callData: LogData | undefined;
  if (typeof dataInput === 'function') {
    try {
      callData = dataInput();
    } catch (err) {
      callData = {
        _thunkError:
          err instanceof Error ? err.message : String(err),
      };
    }
  } else {
    callData = dataInput;
  }

  if (defaultContext === undefined) {
    return callData;
  }
  if (callData === undefined) {
    return { ...defaultContext };
  }
  return { ...defaultContext, ...callData };
}

function emitRecord(
  state: RootLoggerState,
  category: string,
  defaultContext: LogData | undefined,
  level: ActiveLogLevel,
  message: string,
  dataInput?: LogDataInput,
): void {
  if (state.disposed || !passesLevel(level, state.level)) {
    return;
  }
  if (state.inEmit) {
    state.reentrantDropped += 1;
    return;
  }

  state.inEmit = true;
  let shouldAutoFlush = false;
  try {
    const timestampMs = state.now();
    const safeMs = Number.isFinite(timestampMs) ? timestampMs : 0;
    const timestampIso = new Date(safeMs).toISOString();
    const resolvedData = resolveLogData(defaultContext, dataInput);
    const rawInput: WorkerLogInput = {
      seq: state.nextSeq++,
      timestampMs: safeMs,
      timestampIso,
      level,
      category,
      message,
      ...(resolvedData !== undefined ? { data: resolvedData } : {}),
    };

    state.totalLogged += 1;
    incrementLevelCounter(state, level);
    shouldAutoFlush = state.autoFlushLevels.has(level);

    // Offload non-urgent logs onto the background Web Worker when active;
    // keep error/fatal (autoFlushLevels) synchronous so crash logs survive abrupt exit.
    if (
      !shouldAutoFlush &&
      state.workerFormatter !== null &&
      state.workerFormatter.isUsingWorker
    ) {
      state.pendingWorkerEntries.push(rawInput);
      scheduleWorkerBatch(state);
    } else {
      if (shouldAutoFlush && state.pendingWorkerEntries.length > 0) {
        drainPendingWorkerEntriesSync(state);
      }
      const record = formatAndRedactLogEntrySync(rawInput, getFormatOptions(state));
      deliverFormattedRecord(state, record);
    }
  } finally {
    state.inEmit = false;
  }

  if (shouldAutoFlush) {
    void flushSinks(state);
  }
}

function createScopedLogger(
  state: RootLoggerState,
  category: string,
  hasExplicitCategory: boolean,
  isRoot: boolean,
  defaultContext?: LogData,
): BroughtLogger {
  const logger: BroughtLogger = {
    category,
    isNoop: false,
    get isUsingWorker(): boolean {
      return state.workerFormatter?.isUsingWorker === true;
    },
    getLevel(): LogLevel {
      return state.level;
    },
    setLevel(level: LogLevel): void {
      state.level = level;
    },
    isEnabled(level: ActiveLogLevel): boolean {
      return !state.disposed && passesLevel(level, state.level);
    },
    log(level: ActiveLogLevel, message: string, data?: LogDataInput): void {
      emitRecord(state, category, defaultContext, level, message, data);
    },
    trace(message: string, data?: LogDataInput): void {
      emitRecord(state, category, defaultContext, 'trace', message, data);
    },
    debug(message: string, data?: LogDataInput): void {
      emitRecord(state, category, defaultContext, 'debug', message, data);
    },
    info(message: string, data?: LogDataInput): void {
      emitRecord(state, category, defaultContext, 'info', message, data);
    },
    warn(message: string, data?: LogDataInput): void {
      emitRecord(state, category, defaultContext, 'warn', message, data);
    },
    error(message: string, data?: LogDataInput): void {
      emitRecord(state, category, defaultContext, 'error', message, data);
    },
    fatal(message: string, data?: LogDataInput): void {
      emitRecord(state, category, defaultContext, 'fatal', message, data);
    },
    child(subCategory: string, childContext?: LogData): BroughtLogger {
      const cleanedSub = sanitizeSingleLine(subCategory).trim();
      const nextCategory =
        cleanedSub.length === 0
          ? category
          : hasExplicitCategory
            ? `${category}.${cleanedSub}`
            : cleanedSub;
      const mergedContext: LogData | undefined =
        defaultContext !== undefined && childContext !== undefined
          ? { ...defaultContext, ...childContext }
          : childContext !== undefined
            ? { ...childContext }
            : defaultContext;
      return createScopedLogger(
        state,
        nextCategory,
        true,
        false,
        mergedContext,
      );
    },
    addSink(sink: LogSink): () => void {
      if (!state.disposed) {
        state.sinks.add(sink);
      }
      return () => {
        state.sinks.delete(sink);
      };
    },
    getEntries(options?: LogQueryOptions): readonly LogRecord[] {
      return readRingBuffer(state, options);
    },
    getFormattedTail(count?: number): readonly string[] {
      const entries =
        count === undefined
          ? readRingBuffer(state)
          : readRingBuffer(state, { limit: Math.max(0, Math.floor(count)) });
      return entries.map((entry) => entry.formatted);
    },
    getStats(): LogStats {
      return getStatsSnapshot(state);
    },
    clearBuffer(): void {
      state.buffer.fill(undefined);
      state.head = 0;
      state.size = 0;
    },
    flush(): Promise<void> {
      return flushSinks(state);
    },
    dispose(): Promise<void> {
      if (!isRoot) {
        return Promise.resolve();
      }
      return disposeRoot(state);
    },
  };

  return logger;
}

/**
 * Creates a Bring-inspired structured {@link BroughtLogger} with bounded FIFO
 * ring buffer, lazy data thunks, child category scopes, re-entrancy guard, and
 * pluggable sinks.
 */
export function createBroughtLogger(
  options: BroughtLoggerOptions = {},
): BroughtLogger {
  const maxEntries =
    options.maxEntries !== undefined && Number.isFinite(options.maxEntries)
      ? Math.max(0, Math.floor(options.maxEntries))
      : DEFAULT_MAX_ENTRIES;
  const maxLineBytes =
    options.maxLineBytes !== undefined && Number.isFinite(options.maxLineBytes)
      ? Math.max(64, Math.floor(options.maxLineBytes))
      : DEFAULT_MAX_LINE_BYTES;

  const hasExplicitCategory =
    typeof options.category === 'string' && options.category.trim().length > 0;
  const rootCategory = hasExplicitCategory
    ? sanitizeSingleLine(options.category!).trim()
    : 'engine';

  const redactOptions: RedactOptions | null =
    options.redact === true
      ? {}
      : typeof options.redact === 'object' && options.redact !== null
        ? options.redact
        : null;

  let workerFormatter: LogWorkerFormatter | null = null;
  let ownsWorkerFormatter = false;
  if (isLogWorkerFormatter(options.worker)) {
    workerFormatter = options.worker;
    ownsWorkerFormatter = false;
  } else if (options.worker === true) {
    workerFormatter = createWorkerLogFormatter({ enabled: true });
    ownsWorkerFormatter = true;
  } else if (typeof options.worker === 'object' && options.worker !== null) {
    workerFormatter = createWorkerLogFormatter(options.worker);
    ownsWorkerFormatter = true;
  }

  const state: RootLoggerState = {
    level: options.level ?? 'info',
    maxEntries,
    maxLineBytes,
    useUtc: options.useUtc ?? true,
    padLevel: options.padLevel ?? true,
    autoFlushLevels: new Set(
      options.autoFlushLevels ?? DEFAULT_AUTO_FLUSH_LEVELS,
    ),
    redactOptions,
    now: options.now ?? (() => Date.now()),
    ...(options.onSinkError !== undefined
      ? { onSinkError: options.onSinkError }
      : {}),
    workerFormatter,
    ownsWorkerFormatter,
    pendingWorkerEntries: [],
    workerFlushScheduled: false,
    inFlightWorkerCount: 0,
    inFlightWorkerChain: Promise.resolve(),
    sinks: new Set(options.sinks ?? []),
    buffer: Array.from<LogRecord | undefined>({ length: maxEntries }),
    head: 0,
    size: 0,
    nextSeq: 1,
    totalLogged: 0,
    droppedCount: 0,
    traceCount: 0,
    debugCount: 0,
    infoCount: 0,
    warnCount: 0,
    errorCount: 0,
    fatalCount: 0,
    sinkErrors: 0,
    reentrantDropped: 0,
    inEmit: false,
    disposed: false,
  };

  return createScopedLogger(state, rootCategory, hasExplicitCategory, true);
}

/**
 * Options for {@link createConsoleSink}.
 */
export interface ConsoleSinkOptions {
  readonly minLevel?: LogLevel;
  readonly target?: Pick<
    Console,
    'debug' | 'info' | 'warn' | 'error' | 'log'
  >;
}

/**
 * Creates a pluggable sink writing formatted 1-line records to `console`.
 */
export function createConsoleSink(options: ConsoleSinkOptions = {}): LogSink {
  const target = options.target ?? globalThis.console;
  return {
    name: 'console',
    ...(options.minLevel !== undefined ? { minLevel: options.minLevel } : {}),
    write(record: LogRecord): void {
      if (target === undefined) {
        return;
      }
      switch (record.level) {
        case 'trace':
        case 'debug':
          (target.debug ?? target.log)?.call(target, record.formatted);
          break;
        case 'info':
          (target.info ?? target.log)?.call(target, record.formatted);
          break;
        case 'warn':
          (target.warn ?? target.log)?.call(target, record.formatted);
          break;
        case 'error':
        case 'fatal':
          (target.error ?? target.log)?.call(target, record.formatted);
          break;
      }
    },
  };
}

/**
 * Options for {@link createMemorySink}.
 */
export interface MemorySinkOptions {
  readonly minLevel?: LogLevel;
  /** Maximum records kept in memory (`undefined` = unbounded). */
  readonly maxEntries?: number;
}

/**
 * In-memory {@link LogSink} with inspection helpers for tests and overlays.
 */
export interface MemoryLogSink extends LogSink {
  getRecords(): readonly LogRecord[];
  getFormattedLines(): readonly string[];
  readonly droppedCount: number;
  clear(): void;
}

/**
 * Creates an in-memory sink collecting emitted {@link LogRecord}s.
 */
export function createMemorySink(
  options: MemorySinkOptions = {},
): MemoryLogSink {
  const records: LogRecord[] = [];
  const maxEntries =
    options.maxEntries !== undefined && Number.isFinite(options.maxEntries)
      ? Math.max(0, Math.floor(options.maxEntries))
      : undefined;
  let dropped = 0;

  return {
    name: 'memory',
    ...(options.minLevel !== undefined ? { minLevel: options.minLevel } : {}),
    get droppedCount(): number {
      return dropped;
    },
    write(record: LogRecord): void {
      if (maxEntries === 0) {
        dropped += 1;
        return;
      }
      if (maxEntries !== undefined && records.length >= maxEntries) {
        records.shift();
        dropped += 1;
      }
      records.push(record);
    },
    getRecords(): readonly LogRecord[] {
      return [...records];
    },
    getFormattedLines(): readonly string[] {
      return records.map((r) => r.formatted);
    },
    clear(): void {
      records.length = 0;
    },
  };
}

/**
 * Options for {@link createDesktopIpcSink}.
 */
export interface DesktopIpcSinkOptions {
  /** Desktop bridge exposing `logs?.append(...)`. Falls back to `globalThis.broughtDesktop` if omitted. */
  readonly desktopBridge?: BroughtDesktopBridgeWithLogs | null;
  readonly minLevel?: LogLevel;
  /** Maximum entries per IPC batch before an immediate flush. Defaults to `32`. */
  readonly batchSize?: number;
  /** Maximum queued entries kept in memory if IPC stalls. Defaults to `500`. */
  readonly maxQueueSize?: number;
  /** Periodic flush interval in milliseconds (`0` disables timer). Defaults to `250`. */
  readonly flushIntervalMs?: number;
}

function resolveGlobalDesktopBridgeWithLogs(): BroughtDesktopBridgeWithLogs | null {
  const candidate = (globalThis as { readonly broughtDesktop?: unknown })
    .broughtDesktop;
  if (typeof candidate === 'object' && candidate !== null) {
    return candidate as BroughtDesktopBridgeWithLogs;
  }
  return null;
}

/**
 * Creates a batched desktop IPC sink forwarding structured entries to
 * `desktopBridge.logs.append(...)` when available, or gracefully operating as a
 * clean no-op when running on Web/Node without a desktop log bridge.
 */
export function createDesktopIpcSink(
  options: DesktopIpcSinkOptions = {},
): LogSink {
  const batchSize = Math.max(1, Math.floor(options.batchSize ?? 32));
  const maxQueueSize = Math.max(batchSize, Math.floor(options.maxQueueSize ?? 500));
  const flushIntervalMs = Math.max(0, Math.floor(options.flushIntervalMs ?? 250));

  const queue: BroughtDesktopLogEntry[] = [];
  let timer: ReturnType<typeof setInterval> | null = null;
  let flushing: Promise<void> | null = null;
  let pendingDiskFlush = false;
  let hasUnflushedAppends = false;

  const getBridge = (): BroughtDesktopBridgeWithLogs | null =>
    options.desktopBridge !== undefined
      ? options.desktopBridge
      : resolveGlobalDesktopBridgeWithLogs();

  const flushBatch = async (forceDiskFlush: boolean): Promise<void> => {
    if (forceDiskFlush) {
      pendingDiskFlush = true;
    }
    if (flushing !== null) {
      await flushing;
      if (queue.length === 0 && !pendingDiskFlush) {
        return;
      }
    }

    const run = async (): Promise<void> => {
      const bridge = getBridge();
      const logs = bridge?.logs;
      if (logs === undefined || typeof logs.append !== 'function') {
        queue.length = 0;
        pendingDiskFlush = false;
        hasUnflushedAppends = false;
        return;
      }
      while (queue.length > 0) {
        const batch = queue.splice(0, batchSize);
        await logs.append(batch);
        hasUnflushedAppends = true;
      }
      if (pendingDiskFlush) {
        pendingDiskFlush = false;
        hasUnflushedAppends = false;
        if (typeof logs.flush === 'function') {
          await logs.flush();
        }
      }
    };

    flushing = run();
    try {
      await flushing;
    } finally {
      flushing = null;
    }
  };

  if (flushIntervalMs > 0 && typeof globalThis.setInterval === 'function') {
    timer = globalThis.setInterval(() => {
      if (queue.length > 0) {
        void flushBatch(false).catch(() => {});
      }
    }, flushIntervalMs);
    if (
      typeof timer === 'object' &&
      timer !== null &&
      'unref' in timer &&
      typeof (timer as { unref?: () => void }).unref === 'function'
    ) {
      (timer as { unref: () => void }).unref();
    }
  }

  return {
    name: 'desktop-ipc',
    ...(options.minLevel !== undefined ? { minLevel: options.minLevel } : {}),
    write(record: LogRecord): void {
      const bridge = getBridge();
      if (typeof bridge?.logs?.append !== 'function') {
        return;
      }
      if (queue.length >= maxQueueSize) {
        queue.shift();
      }
      // Omit redundant `data` over IPC when `formatted` is already built so nested
      // metadata objects are not structured-cloned twice across the Electron IPC boundary.
      const hasFormatted =
        typeof record.formatted === 'string' && record.formatted.length > 0;
      queue.push({
        timestampMs: record.timestampMs,
        level: record.level,
        category: record.category,
        message: record.message,
        formatted: record.formatted,
        ...(!hasFormatted && record.data !== undefined ? { data: record.data } : {}),
      });
      const isUrgent = record.level === 'error' || record.level === 'fatal';
      if (isUrgent) {
        void flushBatch(true).catch(() => {});
      } else if (queue.length >= batchSize) {
        void flushBatch(false).catch(() => {});
      }
    },
    flush(): Promise<void> {
      return flushBatch(true);
    },
    async dispose(): Promise<void> {
      if (timer !== null) {
        globalThis.clearInterval(timer);
        timer = null;
      }
      if (queue.length > 0 || hasUnflushedAppends || flushing !== null) {
        await flushBatch(true);
      }
    },
  };
}

/**
 * Returns `true` when `error` represents an expected cancellation / `AbortError`
 * that should be ignored by global error capture by default.
 */
export function isAbortError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false;
  }
  const err = error as { readonly name?: unknown; readonly code?: unknown };
  if (err.name === 'AbortError') {
    return true;
  }
  if (err.code === 'ABORT_ERR' || err.code === 20) {
    return true;
  }
  return false;
}

/**
 * Structural browser-style event target accepted by {@link installGlobalErrorCapture}.
 */
export interface BrowserErrorTargetLike {
  addEventListener(type: string, listener: (event: unknown) => void): void;
  removeEventListener(type: string, listener: (event: unknown) => void): void;
}

/**
 * Structural Node `process`-style event emitter accepted by {@link installGlobalErrorCapture}.
 */
export interface NodeProcessTargetLike {
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  off?(event: string, listener: (...args: unknown[]) => void): unknown;
  removeListener?(event: string, listener: (...args: unknown[]) => void): unknown;
}

/**
 * Options for {@link installGlobalErrorCapture}.
 */
export interface GlobalErrorCaptureOptions {
  /** Also capture expected `AbortError` exceptions/rejections. Defaults to `false`. */
  readonly includeAbortErrors?: boolean;
  /** Severity level for uncaught errors. Defaults to `'fatal'`. */
  readonly errorLevel?: ActiveLogLevel;
  /** Severity level for unhandled promise rejections. Defaults to `'error'`. */
  readonly rejectionLevel?: ActiveLogLevel;
  /** Optional browser-like target override (defaults to `globalThis` when `addEventListener` exists). */
  readonly browserTarget?: BrowserErrorTargetLike | null;
  /** Optional Node `process`-like target override (defaults to `globalThis.process` when present). */
  readonly processTarget?: NodeProcessTargetLike | null;
}

function extractErrorDetails(value: unknown): {
  readonly name: string;
  readonly message: string;
  readonly stack?: string;
} {
  if (value instanceof Error) {
    return {
      name: value.name || 'Error',
      message: value.message || String(value),
      ...(typeof value.stack === 'string' ? { stack: value.stack } : {}),
    };
  }
  if (typeof value === 'object' && value !== null) {
    const obj = value as {
      readonly name?: unknown;
      readonly message?: unknown;
      readonly stack?: unknown;
    };
    return {
      name: typeof obj.name === 'string' ? obj.name : 'UnknownError',
      message:
        typeof obj.message === 'string'
          ? obj.message
          : safeStringifyLogData(value as LogData) || 'UnknownError',
      ...(typeof obj.stack === 'string' ? { stack: obj.stack } : {}),
    };
  }
  return {
    name: typeof value,
    message: String(value),
  };
}

/**
 * Installs automatic global error & unhandled rejection capture for browser
 * (`window` / `globalThis` `error` & `unhandledrejection`) and Node
 * (`process` `uncaughtException` & `unhandledRejection`).
 *
 * Skips expected `AbortError`s by default, guards against re-entrancy, and
 * auto-flushes the logger immediately on capture. Returns an idempotent
 * unsubscribe callback that removes all listeners cleanly.
 */
export function installGlobalErrorCapture(
  logger: BroughtLogger,
  options: GlobalErrorCaptureOptions = {},
): () => void {
  const includeAbortErrors = options.includeAbortErrors ?? false;
  const errorLevel = options.errorLevel ?? 'fatal';
  const rejectionLevel = options.rejectionLevel ?? 'error';
  const captureLogger = logger.child('global-error');

  let active = true;
  let inHandler = false;
  const unsubscribers: Array<() => void> = [];

  const handleCaptured = (
    level: ActiveLogLevel,
    source: string,
    err: unknown,
    extra?: LogData,
  ): void => {
    if (!active || inHandler) {
      return;
    }
    if (!includeAbortErrors && isAbortError(err)) {
      return;
    }
    inHandler = true;
    try {
      const details = extractErrorDetails(err);
      captureLogger.log(
        level,
        `[${source}] ${details.name}: ${details.message}`,
        {
          source,
          errorName: details.name,
          ...(details.stack !== undefined ? { stack: details.stack } : {}),
          ...extra,
        },
      );
      void captureLogger.flush().catch(() => {});
    } finally {
      inHandler = false;
    }
  };

  // Browser / Electron renderer / Worker events
  const defaultBrowserTarget =
    typeof (globalThis as Partial<BrowserErrorTargetLike>).addEventListener ===
      'function' &&
    typeof (globalThis as Partial<BrowserErrorTargetLike>)
      .removeEventListener === 'function'
      ? (globalThis as unknown as BrowserErrorTargetLike)
      : null;
  const browserTarget =
    options.browserTarget !== undefined
      ? options.browserTarget
      : defaultBrowserTarget;

  if (browserTarget !== null) {
    const onBrowserError = (event: unknown): void => {
      const ev = event as {
        readonly error?: unknown;
        readonly message?: unknown;
        readonly filename?: unknown;
        readonly lineno?: unknown;
        readonly colno?: unknown;
      };
      const err =
        ev?.error !== undefined && ev.error !== null
          ? ev.error
          : new Error(
              typeof ev?.message === 'string' ? ev.message : 'Uncaught error',
            );
      handleCaptured(errorLevel, 'window.error', err, {
        ...(typeof ev?.filename === 'string' ? { filename: ev.filename } : {}),
        ...(typeof ev?.lineno === 'number' ? { lineno: ev.lineno } : {}),
        ...(typeof ev?.colno === 'number' ? { colno: ev.colno } : {}),
      });
    };

    const onBrowserRejection = (event: unknown): void => {
      const ev = event as { readonly reason?: unknown };
      handleCaptured(
        rejectionLevel,
        'window.unhandledrejection',
        ev?.reason ?? 'Unhandled rejection',
      );
    };

    browserTarget.addEventListener('error', onBrowserError);
    browserTarget.addEventListener('unhandledrejection', onBrowserRejection);
    unsubscribers.push(() => {
      browserTarget.removeEventListener('error', onBrowserError);
      browserTarget.removeEventListener(
        'unhandledrejection',
        onBrowserRejection,
      );
    });
  }

  // Node.js process events
  const globalProc = (globalThis as { readonly process?: unknown }).process;
  const defaultProcessTarget =
    typeof globalProc === 'object' &&
    globalProc !== null &&
    typeof (globalProc as Partial<NodeProcessTargetLike>).on === 'function'
      ? (globalProc as NodeProcessTargetLike)
      : null;
  const processTarget =
    options.processTarget !== undefined
      ? options.processTarget
      : defaultProcessTarget;

  if (processTarget !== null) {
    const onUncaughtException = (err: unknown): void => {
      handleCaptured(errorLevel, 'process.uncaughtException', err);
    };
    const onUnhandledRejection = (reason: unknown): void => {
      handleCaptured(rejectionLevel, 'process.unhandledRejection', reason);
    };

    processTarget.on('uncaughtException', onUncaughtException);
    processTarget.on('unhandledRejection', onUnhandledRejection);
    unsubscribers.push(() => {
      const remove =
        processTarget.off?.bind(processTarget) ??
        processTarget.removeListener?.bind(processTarget);
      if (remove !== undefined) {
        remove('uncaughtException', onUncaughtException);
        remove('unhandledRejection', onUnhandledRejection);
      }
    });
  }

  return () => {
    if (!active) {
      return;
    }
    active = false;
    for (const unsub of unsubscribers.splice(0, unsubscribers.length)) {
      unsub();
    }
  };
}
