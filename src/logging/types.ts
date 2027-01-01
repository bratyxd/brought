import type { BroughtDesktopBridge } from '../shared/types';

/**
 * Log severity levels matching Bring Engine's `LogLevel` ladder (`Trace..Fatal, None`).
 */
export type LogLevel =
  | 'trace'
  | 'debug'
  | 'info'
  | 'warn'
  | 'error'
  | 'fatal'
  | 'none';

/**
 * Active log severity levels that can be attached to an emitted log record.
 */
export type ActiveLogLevel = Exclude<LogLevel, 'none'>;

/**
 * Numeric severity rank for each {@link LogLevel}. Higher values are more severe.
 */
export const LOG_LEVEL_SEVERITY: Readonly<Record<LogLevel, number>> = {
  trace: 0,
  debug: 1,
  info: 2,
  warn: 3,
  error: 4,
  fatal: 5,
  none: 6,
};

/**
 * Structured key-value metadata attached to a log entry.
 */
export type LogData = Readonly<Record<string, unknown>>;

/**
 * Eager structured metadata or a lazy thunk skipped completely when filtered out.
 */
export type LogDataInput = LogData | (() => LogData | undefined) | undefined;

/**
 * Single structured log entry stored in the bounded ring buffer and delivered to sinks.
 */
export interface LogRecord {
  /** Monotonic 1-based sequence number within the root logger instance. */
  readonly seq: number;
  /** Host epoch timestamp in milliseconds. */
  readonly timestampMs: number;
  /** ISO-8601 UTC timestamp string. */
  readonly timestampIso: string;
  /** Severity level of this entry. */
  readonly level: ActiveLogLevel;
  /** Hierarchical category / subsystem tag (e.g. `'physics'`, `'netcode'`). */
  readonly category: string;
  /** Single-line sanitized message text. */
  readonly message: string;
  /** Optional structured metadata attached to this entry. */
  readonly data?: LogData;
  /** Preformatted single-line Bring-style text representation. */
  readonly formatted: string;
}

/**
 * Aggregate counters and ring buffer utilization metrics for a {@link BroughtLogger}.
 */
export interface LogStats {
  readonly totalLogged: number;
  readonly droppedCount: number;
  readonly bufferedCount: number;
  readonly maxEntries: number;
  readonly traceCount: number;
  readonly debugCount: number;
  readonly infoCount: number;
  readonly warnCount: number;
  readonly errorCount: number;
  readonly fatalCount: number;
  readonly sinkErrors: number;
  readonly reentrantDropped: number;
}

/**
 * Filter options for {@link BroughtLogger.getEntries}.
 */
export interface LogQueryOptions {
  /** Return only records at or above this severity level. */
  readonly minLevel?: LogLevel;
  /** Return only records matching this exact category or `category.*` prefix. */
  readonly category?: string;
  /** Return at most the newest `limit` matching records. */
  readonly limit?: number;
}

/**
 * Pluggable log output target (console, in-memory buffer, desktop IPC, HTTP, etc.).
 */
export interface LogSink {
  /** Optional diagnostic name identifying the sink. */
  readonly name?: string;
  /** Optional per-sink severity floor (defaults to accepting all records emitted by the logger). */
  readonly minLevel?: LogLevel;
  /** Synchronously receive one emitted log record. */
  write(record: LogRecord): void;
  /** Optional flush barrier (called on explicit `logger.flush()` and auto-flush levels). */
  flush?(): Promise<void> | void;
  /** Optional cleanup hook called when the root logger is disposed. */
  dispose?(): Promise<void> | void;
}

/**
 * Wire payload sent from the renderer to an Electron desktop log bridge.
 */
export interface BroughtDesktopLogEntry {
  readonly timestampMs: number;
  readonly level: ActiveLogLevel;
  readonly category: string;
  readonly message: string;
  readonly formatted: string;
  readonly data?: LogData;
}

/**
 * Optional desktop log bridge surface exposed on `window.broughtDesktop.logs`
 * when running inside a Brought Electron desktop shell with rotating file logging.
 */
export interface BroughtDesktopLogBridge {
  /** Append a batch of structured entries (or preformatted single lines) to `engine.log`. */
  append?(entries: readonly BroughtDesktopLogEntry[]): Promise<void> | void;
  /** Flush buffered log file writes to disk. */
  flush?(): Promise<void> | void;
  /** Read the last `maxLines` lines from a desktop log file (`'engine.log'`, `'crash.log'`, etc.). */
  readTail?(
    fileName: string,
    maxLines?: number,
  ): Promise<readonly string[] | string | null>;
  /** Persist a diagnostic bundle JSON file into `userData/diagnostics/` and return its path. */
  saveDiagnosticBundle?(
    fileName: string,
    jsonContent: string,
  ): Promise<string | null>;
  /** Open the OS file explorer at `userData/logs/`. */
  revealLogsDir?(): Promise<boolean>;
  /** Open the OS file explorer at `userData/diagnostics/`. */
  revealDiagnosticsDir?(): Promise<boolean>;
}

/**
 * Structural extension of {@link BroughtDesktopBridge} accepting an optional
 * `logs` IPC bridge without modifying `src/shared/types.ts`.
 */
export interface BroughtDesktopBridgeWithLogs
  extends Partial<BroughtDesktopBridge> {
  readonly logs?: BroughtDesktopLogBridge;
}

/**
 * Options for privacy redaction in {@link redactDiagnosticData}.
 */
export interface RedactOptions {
  /** Maximum object/array recursion depth before emitting `'[MaxDepth]'`. Defaults to `10`. */
  readonly maxDepth?: number;
  /** Maximum string UTF-8 byte length before UTF-8-safe truncation. Defaults to `8192`. */
  readonly maxStringBytes?: number;
  /** Maximum number of keys preserved per object. Defaults to `200`. */
  readonly maxKeys?: number;
  /** Maximum number of elements preserved per array/set. Defaults to `500`. */
  readonly maxArrayLength?: number;
  /** Additional case-insensitive key names or substrings to redact. */
  readonly extraSensitiveKeys?: readonly string[];
}

/**
 * Configuration options for {@link createBroughtLogger}.
 */
export interface BroughtLoggerOptions {
  /** Initial minimum log level. Defaults to `'info'`. */
  readonly level?: LogLevel;
  /** Root category tag. Defaults to `'engine'`. */
  readonly category?: string;
  /** Bounded FIFO ring buffer capacity. Defaults to `2000`. */
  readonly maxEntries?: number;
  /** Maximum UTF-8 byte length of a single formatted log line. Defaults to `4096`. */
  readonly maxLineBytes?: number;
  /** Format timestamps in UTC (`true`, default) or local time (`false`). */
  readonly useUtc?: boolean;
  /** Pad level tags to 5 characters (`'INFO '`, `'WARN '`). Defaults to `true`. */
  readonly padLevel?: boolean;
  /** Initial pluggable sinks attached to this logger. */
  readonly sinks?: readonly LogSink[];
  /** Levels that automatically trigger an async sink flush. Defaults to `['error', 'fatal']`. */
  readonly autoFlushLevels?: readonly ActiveLogLevel[];
  /** Optional privacy redaction applied to every emitted record before formatting/sinks. */
  readonly redact?: boolean | RedactOptions;
  /** Injectable host clock returning epoch ms (defaults to `Date.now`). */
  readonly now?: () => number;
  /** Optional callback notified when a sink throws during `write`/`flush`/`dispose`. */
  readonly onSinkError?: (error: unknown, sink: LogSink) => void;
}

/**
 * Structured host/view logger with category child scopes, lazy data thunks,
 * bounded FIFO ring buffer, re-entrancy protection, and pluggable sinks.
 *
 * Never import or invoke inside deterministic `src/sim/` — emit typed
 * `SimLogEvent`s from simulation systems and drain them in host/view code via
 * `drainSimLogEvents()`.
 */
export interface BroughtLogger {
  /** Effective category name for this logger instance. */
  readonly category: string;
  /** `true` for the zero-side-effect no-op logger returned by `createNoopLogger()`. */
  readonly isNoop: boolean;
  /** Current minimum severity level. */
  getLevel(): LogLevel;
  /** Update the minimum severity level on the shared root logger. */
  setLevel(level: LogLevel): void;
  /** Return `true` when `level` passes the current severity threshold. */
  isEnabled(level: ActiveLogLevel): boolean;
  /** Emit a structured log entry at `level`. Lazy thunk `data` is skipped if filtered out. */
  log(level: ActiveLogLevel, message: string, data?: LogDataInput): void;
  trace(message: string, data?: LogDataInput): void;
  debug(message: string, data?: LogDataInput): void;
  info(message: string, data?: LogDataInput): void;
  warn(message: string, data?: LogDataInput): void;
  error(message: string, data?: LogDataInput): void;
  fatal(message: string, data?: LogDataInput): void;
  /** Create a category-scoped child logger with optional bound context fields. */
  child(category: string, defaultContext?: LogData): BroughtLogger;
  /** Attach an additional sink at runtime. Returns an unsubscribe callback. */
  addSink(sink: LogSink): () => void;
  /** Snapshot entries from the bounded FIFO ring buffer (oldest to newest). */
  getEntries(options?: LogQueryOptions): readonly LogRecord[];
  /** Return the last `count` formatted single-line entries (all buffered entries if omitted). */
  getFormattedTail(count?: number): readonly string[];
  /** Return current buffer utilization and counter statistics. */
  getStats(): LogStats;
  /** Clear all entries currently held in the ring buffer (keeps lifetime counters). */
  clearBuffer(): void;
  /** Flush all attached sinks. */
  flush(): Promise<void>;
  /** Flush and dispose all sinks (no-op on child loggers). */
  dispose(): Promise<void>;
}
