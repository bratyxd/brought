import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import type {
  BroughtDesktopLogBridge,
  BroughtDesktopLogEntry,
} from '../shared/types.js';
import type { CrashLogEntry } from './crash.js';

const DEFAULT_ENGINE_MAX_LINES = 10_000;
const DEFAULT_CRASH_MAX_LINES = 2_000;
const DEFAULT_MAX_LINE_BYTES = 4096;
const DEFAULT_CRASH_MAX_LINE_BYTES = 16_384;
const DEFAULT_MAX_DIAGNOSTIC_BYTES = 16 * 1024 * 1024;
const TMP_MARKER = '.brought-log-tmp.';
const SYNC_SLEEP_BUFFER = new Int32Array(new SharedArrayBuffer(4));

let logTmpCounter = 0;

function sleepSyncMs(ms: number): void {
  try {
    Atomics.wait(SYNC_SLEEP_BUFFER, 0, 0, ms);
  } catch {
    // Ignore when Atomics.wait is disallowed.
  }
}

function renameSyncWithWindowsRetry(src: string, dest: string): void {
  const maxAttempts = process.platform === 'win32' ? 6 : 1;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      renameSync(src, dest);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (
        attempt + 1 < maxAttempts &&
        (code === 'EPERM' || code === 'EACCES' || code === 'EBUSY')
      ) {
        sleepSyncMs(10 * (attempt + 1));
        continue;
      }
      throw err;
    }
  }
}

function isWithinDir(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

/**
 * Sanitizes a log line to strict 1-entry-1-line format (`\r`/`\n`/`\u2028`/`\u2029` -> spaces)
 * and truncates cleanly at a UTF-8 code-point boundary under `maxBytes`.
 */
export function sanitizeSingleLogLine(
  raw: string,
  maxBytes: number = DEFAULT_MAX_LINE_BYTES,
): string {
  const singleLine = raw.replace(/[\r\n\u2028\u2029]+/g, ' ').replace(/\0/g, '');
  const cap = Math.max(64, Math.floor(maxBytes));
  if (Buffer.byteLength(singleLine, 'utf8') <= cap) {
    return singleLine;
  }

  const suffix = '…';
  const suffixBytes = Buffer.byteLength(suffix, 'utf8');
  const limit = Math.max(1, cap - suffixBytes);
  let bytes = 0;
  let endIndex = 0;
  for (let i = 0; i < singleLine.length; ) {
    const cp = singleLine.codePointAt(i)!;
    const charLen = cp > 0xffff ? 2 : 1;
    const utf8Len = cp <= 0x7f ? 1 : cp <= 0x7ff ? 2 : cp <= 0xffff ? 3 : 4;
    if (bytes + utf8Len > limit) {
      break;
    }
    bytes += utf8Len;
    i += charLen;
    endIndex = i;
  }
  return `${singleLine.slice(0, endIndex)}${suffix}`;
}

function splitNonEmptyLines(content: string): string[] {
  if (content.length === 0) {
    return [];
  }
  const raw = content.split(/\r?\n/);
  if (raw.length > 0 && raw[raw.length - 1] === '') {
    raw.pop();
  }
  return raw;
}

function writeAtomicUtf8Sync(filePath: string, content: string): void {
  const tmpPath = `${filePath}${TMP_MARKER}${process.pid}.${++logTmpCounter}`;
  try {
    writeFileSync(tmpPath, content, 'utf8');
    renameSyncWithWindowsRetry(tmpPath, filePath);
  } catch (err) {
    try {
      rmSync(tmpPath, { force: true });
    } catch {
      // Ignore cleanup failure.
    }
    throw err;
  }
}

/**
 * Options for {@link createRotatingLineFileLogWriter}.
 */
export interface RotatingLineFileLogWriterOptions {
  /** Maximum retained FIFO lines on disk. Defaults to `10_000`. */
  readonly maxLines?: number;
  /** Extra lines allowed before amortized compaction triggers. Defaults to ~10% of `maxLines`. */
  readonly slackLines?: number;
  /** Maximum UTF-8 byte length per log line. Defaults to `4096`. */
  readonly maxLineBytes?: number;
}

/**
 * Bring-inspired single-file FIFO line-capped log writer.
 *
 * Maintains an exact line cap across restarts via startup line scan,
 * amortized compaction during appends (`maxLines + slackLines`), and exact
 * trim on `flush()` / `close()`.
 */
export interface RotatingLineFileLogWriter {
  readonly filePath: string;
  readonly maxLines: number;
  /** Append one or more sanitized single-line log entries. */
  appendLines(lines: readonly string[]): void;
  /** Enforce exact `maxLines` cap on disk immediately. */
  flush(): void;
  /** Read up to the newest `maxLines` lines from disk. */
  readTail(maxLines?: number): readonly string[];
  /** Return the current tracked line count on disk. */
  getLineCount(): number;
  /** Flush and trim cleanly on shutdown. */
  close(): void;
}

/**
 * Creates a Bring-style FIFO rolling line-capped file log writer.
 */
export function createRotatingLineFileLogWriter(
  filePath: string,
  options: RotatingLineFileLogWriterOptions = {},
): RotatingLineFileLogWriter {
  const resolvedPath = path.resolve(filePath);
  const maxLines = Math.max(1, Math.floor(options.maxLines ?? DEFAULT_ENGINE_MAX_LINES));
  const slackLines = Math.max(
    0,
    Math.floor(options.slackLines ?? Math.min(1000, Math.max(32, Math.floor(maxLines * 0.1)))),
  );
  const maxLineBytes = Math.max(64, Math.floor(options.maxLineBytes ?? DEFAULT_MAX_LINE_BYTES));

  let lineCount = 0;
  let initialized = false;

  const ensureInitialized = (): void => {
    if (initialized) {
      return;
    }
    initialized = true;
    mkdirSync(path.dirname(resolvedPath), { recursive: true });
    if (existsSync(resolvedPath)) {
      try {
        const existing = readFileSync(resolvedPath, 'utf8');
        lineCount = splitNonEmptyLines(existing).length;
      } catch {
        lineCount = 0;
      }
    }
  };

  const compactToExactCap = (): void => {
    ensureInitialized();
    if (!existsSync(resolvedPath) || lineCount <= maxLines) {
      return;
    }
    try {
      const content = readFileSync(resolvedPath, 'utf8');
      const lines = splitNonEmptyLines(content);
      const kept = lines.length > maxLines ? lines.slice(lines.length - maxLines) : lines;
      const payload = kept.length > 0 ? `${kept.join('\n')}\n` : '';
      writeAtomicUtf8Sync(resolvedPath, payload);
      lineCount = kept.length;
    } catch {
      // Never throw from log compaction.
    }
  };

  const appendLines = (lines: readonly string[]): void => {
    if (lines.length === 0) {
      return;
    }
    ensureInitialized();
    const sanitized = lines.map((line) => sanitizeSingleLogLine(line, maxLineBytes));
    try {
      appendFileSync(resolvedPath, `${sanitized.join('\n')}\n`, 'utf8');
      lineCount += sanitized.length;
      if (lineCount > maxLines + slackLines) {
        compactToExactCap();
      }
    } catch {
      // Never throw from log append.
    }
  };

  const flush = (): void => {
    compactToExactCap();
  };

  const readTail = (limit: number = maxLines): readonly string[] => {
    ensureInitialized();
    const cap = Math.max(0, Math.floor(limit));
    if (cap === 0 || !existsSync(resolvedPath)) {
      return [];
    }
    try {
      const content = readFileSync(resolvedPath, 'utf8');
      const lines = splitNonEmptyLines(content);
      lineCount = lines.length;
      return lines.length > cap ? lines.slice(lines.length - cap) : lines;
    } catch {
      return [];
    }
  };

  const getLineCount = (): number => {
    ensureInitialized();
    return lineCount;
  };

  const close = (): void => {
    compactToExactCap();
  };

  return {
    filePath: resolvedPath,
    maxLines,
    appendLines,
    flush,
    readTail,
    getLineCount,
    close,
  };
}

function validateLogFileName(fileName: unknown): string {
  if (typeof fileName !== 'string') {
    throw new Error('Log file name must be a string.');
  }
  const trimmed = fileName.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > 128 ||
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    trimmed.includes('..') ||
    trimmed.includes('\0') ||
    !/^[a-zA-Z0-9._-]+\.log$/.test(trimmed)
  ) {
    throw new Error(`Invalid log file name "${fileName}".`);
  }
  return trimmed;
}

function validateDiagnosticFileName(fileName: unknown): string {
  if (typeof fileName !== 'string') {
    throw new Error('Diagnostic bundle file name must be a string.');
  }
  const trimmed = fileName.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > 160 ||
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    trimmed.includes('..') ||
    trimmed.includes('\0') ||
    !/^[a-zA-Z0-9._-]+\.json$/.test(trimmed)
  ) {
    throw new Error(`Invalid diagnostic bundle file name "${fileName}".`);
  }
  return trimmed;
}

function formatBridgeEntry(entry: BroughtDesktopLogEntry | string): {
  readonly line: string;
  readonly urgent: boolean;
} {
  if (typeof entry === 'string') {
    return { line: entry, urgent: false };
  }
  const line =
    typeof entry.formatted === 'string' && entry.formatted.length > 0
      ? entry.formatted
      : `[${new Date(entry.timestampMs).toISOString()}] [${entry.level.toUpperCase()}] [${entry.category}] ${entry.message}`;
  const urgent = entry.level === 'error' || entry.level === 'fatal';
  return { line, urgent };
}

/**
 * Options for {@link createElectronLogManager}.
 */
export interface ElectronLogManagerOptions {
  /** FIFO rolling line cap for `userData/logs/engine.log`. Defaults to `10_000`. */
  readonly engineMaxLines?: number;
  /** FIFO rolling line cap for `userData/logs/crash.log`. Defaults to `2_000`. */
  readonly crashMaxLines?: number;
  /**
   * When `true` (default), this log manager is the sole owner of `userData/logs/crash.log`
   * (writing via {@link ElectronLogManager.recordCrash} and enforcing `crashMaxLines`).
   * Set `false` when an external byte-rotating crash logger owns `crash.log` so
   * `readTail('crash.log')` remains strictly read-only without competing compaction.
   */
  readonly manageCrashLog?: boolean;
  /** Maximum UTF-8 byte length per log line. Defaults to `4096`. */
  readonly maxLineBytes?: number;
  /** Maximum UTF-8 byte length per diagnostic bundle file. Defaults to `16 MiB`. */
  readonly maxDiagnosticBytes?: number;
  /** Optional ISO timestamp factory for crash records (useful for deterministic testing). */
  readonly now?: () => string;
  /** Optional OS file-explorer opener callback for `revealDir`. */
  readonly openDir?: (dirPath: string) => Promise<boolean> | boolean;
}

/**
 * Node/Electron main-process log & diagnostics manager backing `window.broughtDesktop.logs`.
 */
export interface ElectronLogManager extends BroughtDesktopLogBridge {
  readonly logsDir: string;
  readonly diagnosticsDir: string;
  readonly engineLog: RotatingLineFileLogWriter;
  readonly crashLog: RotatingLineFileLogWriter;
  /**
   * Appends a structured single-line NDJSON crash record to `userData/logs/crash.log`
   * and immediately enforces `crashMaxLines`. Never throws.
   */
  recordCrash(entry: CrashLogEntry): string | null;
  readTail(fileName: string, maxLines?: number): Promise<readonly string[]>;
  /** Flush and trim all log files cleanly on shutdown. */
  dispose(): void;
}

/**
 * Creates a Bring-style Electron main-process log & diagnostic bundle manager rooted at
 * `userDataDir` (`logs/engine.log`, `logs/crash.log`, and `diagnostics/*.json`).
 */
export function createElectronLogManager(
  userDataDir: string,
  options: ElectronLogManagerOptions = {},
): ElectronLogManager {
  const resolvedRoot = path.resolve(userDataDir);
  const logsDir = path.join(resolvedRoot, 'logs');
  const diagnosticsDir = path.join(resolvedRoot, 'diagnostics');
  const maxDiagnosticBytes = options.maxDiagnosticBytes ?? DEFAULT_MAX_DIAGNOSTIC_BYTES;
  const manageCrashLog = options.manageCrashLog ?? true;
  const crashMaxLineBytes = Math.max(
    options.maxLineBytes ?? DEFAULT_MAX_LINE_BYTES,
    DEFAULT_CRASH_MAX_LINE_BYTES,
  );
  const now = options.now ?? (() => new Date().toISOString());

  const engineLog = createRotatingLineFileLogWriter(path.join(logsDir, 'engine.log'), {
    maxLines: options.engineMaxLines ?? DEFAULT_ENGINE_MAX_LINES,
    maxLineBytes: options.maxLineBytes,
  });
  const crashLog = createRotatingLineFileLogWriter(path.join(logsDir, 'crash.log'), {
    maxLines: options.crashMaxLines ?? DEFAULT_CRASH_MAX_LINES,
    maxLineBytes: crashMaxLineBytes,
  });

  const recordCrash = (entry: CrashLogEntry): string | null => {
    try {
      const record = {
        timestamp: entry.timestamp ?? now(),
        kind: entry.kind,
        message: sanitizeSingleLogLine(entry.message, 2048),
        ...(entry.stack !== undefined
          ? {
              stack:
                entry.stack.length > 8192 ? `${entry.stack.slice(0, 8192)}…` : entry.stack,
            }
          : {}),
        ...(entry.details !== undefined ? { details: entry.details } : {}),
      };
      let jsonLine = JSON.stringify(record).replace(/[\u2028\u2029]/g, ' ');
      if (Buffer.byteLength(jsonLine, 'utf8') > crashMaxLineBytes) {
        const compact = {
          timestamp: record.timestamp,
          kind: record.kind,
          message: record.message,
          ...(record.stack !== undefined
            ? { stack: record.stack.slice(0, 2048) }
            : {}),
          detailsTruncated: true,
        };
        jsonLine = JSON.stringify(compact).replace(/[\u2028\u2029]/g, ' ');
      }
      crashLog.appendLines([jsonLine]);
      crashLog.flush();
      return `${jsonLine}\n`;
    } catch {
      return null;
    }
  };

  const append = async (
    entries: readonly (BroughtDesktopLogEntry | string)[],
  ): Promise<void> => {
    if (!Array.isArray(entries) || entries.length === 0) {
      return;
    }
    const lines: string[] = [];
    let hasUrgent = false;
    for (const entry of entries) {
      const formatted = formatBridgeEntry(entry);
      lines.push(formatted.line);
      if (formatted.urgent) {
        hasUrgent = true;
      }
    }
    engineLog.appendLines(lines);
    if (hasUrgent) {
      engineLog.flush();
    }
  };

  const flush = async (): Promise<void> => {
    engineLog.flush();
    if (manageCrashLog) {
      crashLog.flush();
    }
  };

  const readTail = async (
    fileName: string,
    maxLines: number = 400,
  ): Promise<readonly string[]> => {
    const safeName = validateLogFileName(fileName);
    const cap = Math.max(0, Math.min(50_000, Math.floor(maxLines)));
    if (cap === 0) {
      return [];
    }
    if (safeName === 'engine.log') {
      engineLog.flush();
      return engineLog.readTail(cap);
    }
    if (safeName === 'crash.log') {
      if (manageCrashLog) {
        crashLog.flush();
        return crashLog.readTail(cap);
      }
      const crashPath = path.join(logsDir, 'crash.log');
      if (!existsSync(crashPath)) {
        return [];
      }
      const lines = splitNonEmptyLines(readFileSync(crashPath, 'utf8'));
      return lines.length > cap ? lines.slice(lines.length - cap) : lines;
    }

    if (!existsSync(logsDir)) {
      return [];
    }
    const realLogsDir = realpathSync(logsDir);
    const candidate = path.resolve(realLogsDir, safeName);
    if (!isWithinDir(realLogsDir, candidate) || !existsSync(candidate)) {
      return [];
    }
    const realCandidate = realpathSync(candidate);
    if (!isWithinDir(realLogsDir, realCandidate)) {
      throw new Error('Log file path escapes userData/logs directory.');
    }
    const lines = splitNonEmptyLines(readFileSync(realCandidate, 'utf8'));
    return lines.length > cap ? lines.slice(lines.length - cap) : lines;
  };

  const writeDiagnosticBundle = async (
    fileName: string,
    jsonContent: string,
  ): Promise<string | null> => {
    const safeName = validateDiagnosticFileName(fileName);
    if (typeof jsonContent !== 'string') {
      throw new Error('Diagnostic bundle payload must be a UTF-8 JSON string.');
    }
    const byteLength = Buffer.byteLength(jsonContent, 'utf8');
    if (byteLength > maxDiagnosticBytes) {
      throw new Error(
        `Diagnostic bundle (${byteLength} bytes) exceeds maximum (${maxDiagnosticBytes} bytes).`,
      );
    }

    mkdirSync(diagnosticsDir, { recursive: true });
    const realDiagnosticsDir = realpathSync(diagnosticsDir);
    const targetPath = path.resolve(realDiagnosticsDir, safeName);
    if (!isWithinDir(realDiagnosticsDir, targetPath)) {
      throw new Error('Diagnostic bundle path escapes userData/diagnostics directory.');
    }
    writeAtomicUtf8Sync(targetPath, jsonContent);
    return targetPath;
  };

  const revealDir = async (kind: 'logs' | 'diagnostics' = 'logs'): Promise<boolean> => {
    const targetDir = kind === 'diagnostics' ? diagnosticsDir : logsDir;
    mkdirSync(targetDir, { recursive: true });
    if (!options.openDir) {
      return false;
    }
    return Boolean(await options.openDir(realpathSync(targetDir)));
  };

  const revealLogsDir = (): Promise<boolean> => revealDir('logs');
  const revealDiagnosticsDir = (): Promise<boolean> => revealDir('diagnostics');

  const dispose = (): void => {
    engineLog.close();
    if (manageCrashLog) {
      crashLog.close();
    }
  };

  return {
    logsDir,
    diagnosticsDir,
    engineLog,
    crashLog,
    recordCrash,
    append,
    flush,
    readTail,
    writeDiagnosticBundle,
    saveDiagnosticBundle: writeDiagnosticBundle,
    revealDir,
    revealLogsDir,
    revealDiagnosticsDir,
    dispose,
  };
}
