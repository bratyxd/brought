import type { ActiveLogLevel, LogData } from './types';

const utf8Encoder = new TextEncoder();

const PADDED_LEVEL_TAGS: Readonly<Record<ActiveLogLevel, string>> = {
  trace: 'TRACE',
  debug: 'DEBUG',
  info: 'INFO ',
  warn: 'WARN ',
  error: 'ERROR',
  fatal: 'FATAL',
};

const COMPACT_LEVEL_TAGS: Readonly<Record<ActiveLogLevel, string>> = {
  trace: 'TRACE',
  debug: 'DEBUG',
  info: 'INFO',
  warn: 'WARN',
  error: 'ERROR',
  fatal: 'FATAL',
};

/**
 * Returns the exact UTF-8 byte length of a string without allocating when pure ASCII
 * or using `TextEncoder` for general Unicode strings.
 */
export function getUtf8ByteLength(input: string): number {
  let bytes = 0;
  for (let i = 0; i < input.length; ) {
    const cp = input.codePointAt(i);
    if (cp === undefined) {
      break;
    }
    if (cp <= 0x7f) {
      bytes += 1;
      i += 1;
    } else if (cp <= 0x7ff) {
      bytes += 2;
      i += 1;
    } else if (cp <= 0xffff) {
      bytes += 3;
      i += 1;
    } else {
      bytes += 4;
      i += 2;
    }
  }
  return bytes;
}

/**
 * Truncates `input` to at most `maxBytes` UTF-8 bytes at a whole Unicode scalar
 * (rune) boundary so neither multi-byte UTF-8 sequences nor UTF-16 surrogate pairs
 * are ever split. Appends `ellipsis` (`'...'` by default) when truncation occurs.
 */
export function truncateUtf8(
  input: string,
  maxBytes: number,
  ellipsis: string = '...',
): string {
  const limit = Math.floor(maxBytes);
  if (limit <= 0 || input.length === 0) {
    return '';
  }

  const totalBytes = getUtf8ByteLength(input);
  if (totalBytes <= limit) {
    return input;
  }

  const ellipsisBytes = getUtf8ByteLength(ellipsis);
  if (ellipsisBytes >= limit) {
    return truncateUtf8Raw(ellipsis, limit);
  }

  const contentBudget = limit - ellipsisBytes;
  return `${truncateUtf8Raw(input, contentBudget)}${ellipsis}`;
}

function truncateUtf8Raw(input: string, maxBytes: number): string {
  let usedBytes = 0;
  let endIndex = 0;

  for (let i = 0; i < input.length; ) {
    const cp = input.codePointAt(i);
    if (cp === undefined) {
      break;
    }
    const charBytes =
      cp <= 0x7f ? 1 : cp <= 0x7ff ? 2 : cp <= 0xffff ? 3 : 4;
    if (usedBytes + charBytes > maxBytes) {
      break;
    }
    usedBytes += charBytes;
    const step = cp > 0xffff ? 2 : 1;
    i += step;
    endIndex = i;
  }

  return input.slice(0, endIndex);
}

/**
 * Sanitizes text for strict 1-entry-1-line log output: replaces `\r`, `\n`,
 * Unicode line/paragraph separators (`\u2028`, `\u2029`), and raw ASCII control
 * characters with spaces so a log entry can never inject extra lines.
 */
export function sanitizeSingleLine(input: string): string {
  let out = '';
  let changed = false;

  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    const isLineBreakOrControl =
      code === 0x0a ||
      code === 0x0d ||
      code === 0x2028 ||
      code === 0x2029 ||
      code < 0x20 ||
      code === 0x7f;

    if (isLineBreakOrControl) {
      if (!changed) {
        out = input.slice(0, i);
        changed = true;
      }
      out += ' ';
    } else if (changed) {
      out += input[i]!;
    }
  }

  return changed ? out : input;
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : `${n}`;
}

function pad3(n: number): string {
  if (n < 10) return `00${n}`;
  if (n < 100) return `0${n}`;
  return `${n}`;
}

function pad4(n: number): string {
  if (n < 10) return `000${n}`;
  if (n < 100) return `00${n}`;
  if (n < 1000) return `0${n}`;
  return `${n}`;
}

/**
 * Formats an epoch millisecond timestamp into Bring Engine's canonical
 * `YYYY-MM-DD HH:MM:SS.mmm` timestamp format.
 */
export function formatLogTimestamp(
  timestampMs: number,
  useUtc: boolean = true,
): string {
  const safeMs = Number.isFinite(timestampMs) ? timestampMs : 0;
  const date = new Date(safeMs);
  if (useUtc) {
    return `${pad4(date.getUTCFullYear())}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())} ${pad2(date.getUTCHours())}:${pad2(date.getUTCMinutes())}:${pad2(date.getUTCSeconds())}.${pad3(date.getUTCMilliseconds())}`;
  }
  return `${pad4(date.getFullYear())}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}.${pad3(date.getMilliseconds())}`;
}

/**
 * Formats a {@link ActiveLogLevel} into its uppercase bracket tag.
 */
export function formatLogLevelTag(
  level: ActiveLogLevel,
  padLevel: boolean = true,
): string {
  return padLevel ? PADDED_LEVEL_TAGS[level] : COMPACT_LEVEL_TAGS[level];
}

/**
 * Safely converts an unknown structured value into JSON-compatible data without
 * throwing on circular references, `BigInt`, `Error`, `Map`, `Set`, or deep graphs.
 */
export function toJsonSafeValue(
  value: unknown,
  maxDepth: number = 8,
  ancestors: Set<object> = new Set(),
  depth: number = 0,
): unknown {
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'boolean'
  ) {
    return value;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : String(value);
  }
  if (typeof value === 'undefined') {
    return undefined;
  }
  if (typeof value === 'bigint') {
    return value.toString();
  }
  if (typeof value === 'symbol') {
    return value.toString();
  }
  if (typeof value === 'function') {
    return `[Function${value.name ? ` ${value.name}` : ''}]`;
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? 'Invalid Date' : value.toISOString();
  }
  if (value instanceof RegExp) {
    return value.toString();
  }
  if (ArrayBuffer.isView(value)) {
    return `[${value.constructor.name}(${value.byteLength} bytes)]`;
  }
  if (value instanceof ArrayBuffer) {
    return `[ArrayBuffer(${value.byteLength} bytes)]`;
  }

  if (typeof value !== 'object') {
    return '[UnsupportedValue]';
  }

  if (depth >= maxDepth) {
    return '[MaxDepth]';
  }
  if (ancestors.has(value)) {
    return '[Circular]';
  }

  ancestors.add(value);
  try {
    if (value instanceof Error) {
      const errObj: Record<string, unknown> = {
        name: value.name,
        message: value.message,
      };
      if (typeof value.stack === 'string') {
        errObj.stack = sanitizeSingleLine(value.stack);
      }
      if ('cause' in value && value.cause !== undefined) {
        errObj.cause = toJsonSafeValue(value.cause, maxDepth, ancestors, depth + 1);
      }
      return errObj;
    }

    if (Array.isArray(value)) {
      const out: unknown[] = [];
      const limit = Math.min(value.length, 256);
      for (let i = 0; i < limit; i++) {
        out.push(toJsonSafeValue(value[i], maxDepth, ancestors, depth + 1));
      }
      if (value.length > limit) {
        out.push(`[...${value.length - limit} more]`);
      }
      return out;
    }

    if (value instanceof Map) {
      const out: Record<string, unknown> = {};
      let count = 0;
      for (const [k, v] of value.entries()) {
        if (count >= 128) {
          out._truncated = `${value.size - count} more entries`;
          break;
        }
        out[String(k)] = toJsonSafeValue(v, maxDepth, ancestors, depth + 1);
        count++;
      }
      return out;
    }

    if (value instanceof Set) {
      const out: unknown[] = [];
      let count = 0;
      for (const item of value.values()) {
        if (count >= 128) {
          out.push(`[...${value.size - count} more]`);
          break;
        }
        out.push(toJsonSafeValue(item, maxDepth, ancestors, depth + 1));
        count++;
      }
      return out;
    }

    const out: Record<string, unknown> = {};
    let keys: string[];
    try {
      keys = Object.keys(value);
    } catch {
      return '[Unserializable]';
    }
    const limit = Math.min(keys.length, 128);
    for (let i = 0; i < limit; i++) {
      const key = keys[i]!;
      let propVal: unknown;
      try {
        propVal = (value as Record<string, unknown>)[key];
      } catch {
        propVal = '[GetterError]';
      }
      const safe = toJsonSafeValue(propVal, maxDepth, ancestors, depth + 1);
      if (safe !== undefined) {
        out[key] = safe;
      }
    }
    if (keys.length > limit) {
      out._truncatedKeys = keys.length - limit;
    }
    return out;
  } finally {
    ancestors.delete(value);
  }
}

/**
 * Safely serializes structured log metadata to single-line compact JSON.
 * Returns `''` when `data` is undefined or has no serializable properties.
 */
export function safeStringifyLogData(data: LogData | undefined): string {
  if (data === undefined) {
    return '';
  }
  const safe = toJsonSafeValue(data);
  if (
    typeof safe === 'object' &&
    safe !== null &&
    !Array.isArray(safe) &&
    Object.keys(safe).length === 0
  ) {
    return '';
  }
  try {
    return sanitizeSingleLine(JSON.stringify(safe));
  } catch {
    return '{"_serializationError":true}';
  }
}

/**
 * Options for {@link formatLogLine}.
 */
export interface FormatLogLineOptions {
  readonly timestampMs: number;
  readonly level: ActiveLogLevel;
  readonly category: string;
  readonly message: string;
  readonly data?: LogData;
  readonly maxLineBytes?: number;
  readonly useUtc?: boolean;
  readonly padLevel?: boolean;
}

/**
 * Formats a single Bring-style log line:
 * `[YYYY-MM-DD HH:MM:SS.mmm] [LEVEL] [category] <msg> <json>`
 *
 * Guarantees strictly one line (zero `\r`/`\n`) and UTF-8-safe truncation
 * within `maxLineBytes` (defaults to `4096`).
 */
export function formatLogLine(options: FormatLogLineOptions): string {
  const ts = formatLogTimestamp(options.timestampMs, options.useUtc ?? true);
  const tag = formatLogLevelTag(options.level, options.padLevel ?? true);
  const safeCategory = sanitizeSingleLine(options.category).trim() || 'engine';
  const safeMessage = sanitizeSingleLine(options.message);
  const jsonSuffix = safeStringifyLogData(options.data);

  const line =
    jsonSuffix.length > 0
      ? `[${ts}] [${tag}] [${safeCategory}] ${safeMessage} ${jsonSuffix}`
      : `[${ts}] [${tag}] [${safeCategory}] ${safeMessage}`;

  const maxLineBytes = options.maxLineBytes ?? 4096;
  if (maxLineBytes > 0 && utf8Encoder.encode(line).byteLength > maxLineBytes) {
    return truncateUtf8(line, maxLineBytes, '...');
  }
  return line;
}
