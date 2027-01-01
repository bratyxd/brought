import {
  appendFileSync,
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs';
import path from 'node:path';

/**
 * Structured crash/error event recorded to `userData/logs/crash.log`.
 */
export interface CrashLogEntry {
  readonly timestamp?: string;
  readonly kind: string;
  readonly message: string;
  readonly stack?: string;
  readonly details?: Readonly<Record<string, unknown>>;
}

/**
 * Configuration options for {@link createCrashLogger}.
 */
export interface CrashLoggerOptions {
  /** Log file basename inside `logDir`. Defaults to `'crash.log'`. */
  readonly fileName?: string;
  /** Maximum log file size in bytes before rotating. Defaults to `512 * 1024` (512 KiB). */
  readonly maxBytes?: number;
  /** Maximum number of rotated log files kept (including active file). Defaults to `5`. */
  readonly maxFiles?: number;
  /** Optional ISO timestamp factory (for deterministic testing). */
  readonly now?: () => string;
}

/**
 * Handle returned by {@link createCrashLogger}.
 */
export interface CrashLogger {
  readonly logDir: string;
  readonly logPath: string;
  /** Appends a structured JSON-line entry, rotating when `maxBytes` would be exceeded. Never throws. */
  log(entry: CrashLogEntry): string | null;
  /** Manually rotates the active log file if its size + `incomingBytes` exceeds `maxBytes`. */
  rotateIfNeeded(incomingBytes?: number): boolean;
}

/**
 * Safely converts an unknown error/rejection reason into a message and optional stack string.
 */
export function formatCrashError(error: unknown): {
  readonly message: string;
  readonly stack?: string;
} {
  if (error instanceof Error) {
    return {
      message: error.message || error.name,
      ...(error.stack ? { stack: error.stack } : {}),
    };
  }
  return {
    message: typeof error === 'string' ? error : String(error),
  };
}

/**
 * Creates a safe, synchronous, size-rotating structured NDJSON crash logger
 * (typically writing to `path.join(app.getPath('userData'), 'logs', 'crash.log')`).
 *
 * All I/O is wrapped so logging inside `uncaughtException` / `render-process-gone`
 * handlers can never throw a secondary crash.
 */
export function createCrashLogger(
  logDir: string,
  options: CrashLoggerOptions = {},
): CrashLogger {
  const resolvedDir = path.resolve(logDir);
  const fileName = options.fileName ?? 'crash.log';
  const maxBytes = Math.max(256, options.maxBytes ?? 512 * 1024);
  const maxFiles = Math.max(1, options.maxFiles ?? 5);
  const now = options.now ?? (() => new Date().toISOString());
  const logPath = path.join(resolvedDir, fileName);

  const rotateIfNeeded = (incomingBytes: number = 0): boolean => {
    try {
      if (!existsSync(logPath)) {
        return false;
      }
      const size = statSync(logPath).size;
      if (size === 0 || size + incomingBytes <= maxBytes) {
        return false;
      }

      if (maxFiles === 1) {
        rmSync(logPath, { force: true });
        return true;
      }

      // Remove oldest rotated log if present.
      const oldestPath = `${logPath}.${maxFiles - 1}`;
      if (existsSync(oldestPath)) {
        rmSync(oldestPath, { force: true });
      }

      // Shift crash.log.(n-1) -> crash.log.n
      for (let i = maxFiles - 2; i >= 1; i--) {
        const src = `${logPath}.${i}`;
        const dst = `${logPath}.${i + 1}`;
        if (existsSync(src)) {
          renameSync(src, dst);
        }
      }

      renameSync(logPath, `${logPath}.1`);
      return true;
    } catch {
      return false;
    }
  };

  const log = (entry: CrashLogEntry): string | null => {
    try {
      mkdirSync(resolvedDir, { recursive: true });
      const record = {
        timestamp: entry.timestamp ?? now(),
        kind: entry.kind,
        message: entry.message,
        ...(entry.stack !== undefined ? { stack: entry.stack } : {}),
        ...(entry.details !== undefined ? { details: entry.details } : {}),
      };
      const line = `${JSON.stringify(record)}\n`;
      const bytes = Buffer.byteLength(line, 'utf8');
      rotateIfNeeded(bytes);
      appendFileSync(logPath, line, 'utf8');
      return line;
    } catch {
      return null;
    }
  };

  return {
    logDir: resolvedDir,
    logPath,
    log,
    rotateIfNeeded,
  };
}
