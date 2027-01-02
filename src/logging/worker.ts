import { formatLogLine, sanitizeSingleLine } from './format';
import { redactDiagnosticData, redactString } from './redact';
import type {
  ActiveLogLevel,
  LogData,
  LogRecord,
  RedactOptions,
} from './types';

/**
 * Minimal structural Web Worker contract accepted by {@link LogWorkerOptions.workerFactory}.
 */
export interface LogWorkerLike {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  terminate(): void;
  onmessage: ((event: { readonly data: unknown }) => void) | null;
  onerror: ((event: { readonly message?: string; readonly error?: unknown }) => void) | null;
}

/** Factory creating a background worker from an inline Blob URL (injectable for Vitest). */
export type LogWorkerFactory = (blobUrl: string) => LogWorkerLike;

/** Configuration options for {@link createWorkerLogFormatter}. */
export interface LogWorkerOptions {
  /**
   * Enable inline Blob Web Worker offloading when supported by the runtime.
   * Defaults to `true` (automatically falls back to main-thread formatting/redaction
   * in Node/Vitest or strict-CSP environments).
   */
  readonly enabled?: boolean;
  /** Optional injectable worker constructor for deterministic Vitest testing. */
  readonly workerFactory?: LogWorkerFactory;
}

/** Raw unformatted log entry sent to the background logging worker. */
export interface WorkerLogInput {
  readonly seq: number;
  readonly timestampMs: number;
  readonly timestampIso: string;
  readonly level: ActiveLogLevel;
  readonly category: string;
  readonly message: string;
  readonly data?: LogData;
}

/** Formatting and redaction options forwarded to {@link LogWorkerFormatter.formatAndRedactBatch}. */
export interface WorkerLogFormatOptions {
  readonly maxLineBytes: number;
  readonly useUtc: boolean;
  readonly padLevel: boolean;
  readonly redactOptions: RedactOptions | null;
}

/** Raw diagnostic bundle sections passed to {@link LogWorkerFormatter.formatDiagnosticBundle}. */
export interface WorkerDiagnosticBundleInput {
  readonly rawBundle: {
    readonly schemaVersion: 1;
    readonly bundleId: string;
    readonly createdAt: string;
    readonly game: {
      readonly id: string;
      readonly name: string;
      readonly version: string;
      readonly targetFps?: number;
    };
    readonly environment: Record<string, unknown>;
    readonly renderer?: Record<string, unknown>;
    readonly simulation?: Record<string, unknown>;
    readonly steam?: {
      readonly available: boolean;
      readonly appId?: number;
      readonly isSteamDeck?: boolean;
      readonly cloudEnabled?: boolean;
      readonly extra?: Readonly<Record<string, unknown>>;
    };
    readonly saves?: {
      readonly backend?: string;
      readonly slots?: readonly Record<string, unknown>[];
      readonly totalSavesCompleted?: number;
      readonly totalLoadsCompleted?: number;
      readonly totalBackupRecoveries?: number;
      readonly corruptSlots?: readonly string[];
      readonly extra?: Readonly<Record<string, unknown>>;
    };
    readonly logs: {
      readonly stats: Record<string, unknown>;
      readonly entries: readonly {
        readonly seq: number;
        readonly timestampMs: number;
        readonly timestampIso: string;
        readonly level: ActiveLogLevel;
        readonly category: string;
        readonly message: string;
        readonly data?: LogData;
        readonly formatted: string;
      }[];
      readonly formattedTail: readonly string[];
      readonly desktopEngineLogTail?: readonly string[];
      readonly desktopCrashLogTail?: readonly string[];
    };
    readonly userNote?: string;
    readonly extra?: Readonly<Record<string, unknown>>;
  };
  readonly redactOptions: RedactOptions;
}

/** Redacted bundle + pretty-printed JSON produced off-thread by {@link LogWorkerFormatter.formatDiagnosticBundle}. */
export interface WorkerDiagnosticBundleResult {
  readonly bundle: Record<string, unknown>;
  readonly json: string;
}

/**
 * Off-main-thread log formatter, privacy redactor, and diagnostic bundle
 * serializer running inside a zero-dependency inline Blob Web Worker
 * (with automatic, lossless main-thread fallback).
 */
export interface LogWorkerFormatter {
  /** `true` when requests are currently offloaded to a live background Web Worker. */
  readonly isUsingWorker: boolean;
  /** `true` after `dispose()` has been called. */
  readonly isDisposed: boolean;

  /** Sanitize, privacy-redact, and Bring-format a batch of raw log entries off-thread. */
  formatAndRedactBatch(
    entries: readonly WorkerLogInput[],
    options: WorkerLogFormatOptions,
  ): Promise<readonly LogRecord[]>;

  /** Redact all diagnostic bundle sections and pretty-print JSON off-thread. */
  formatDiagnosticBundle(
    input: WorkerDiagnosticBundleInput,
  ): Promise<WorkerDiagnosticBundleResult>;

  /** Terminate the background Web Worker and revoke its Blob URL cleanly. */
  dispose(): void;
}

/**
 * Self-contained zero-dependency inline Blob Web Worker script for `brought/logging`.
 *
 * Mirrors `format.ts` and `redact.ts` verbatim so main-thread and worker outputs are
 * byte-for-byte identical under both Electron `brought://` and static Web hosts.
 */
export const LOG_WORKER_SCRIPT = `'use strict';
(function () {
  var utf8Encoder = new TextEncoder();

  var PADDED_LEVEL_TAGS = {
    trace: 'TRACE',
    debug: 'DEBUG',
    info: 'INFO ',
    warn: 'WARN ',
    error: 'ERROR',
    fatal: 'FATAL',
  };

  var COMPACT_LEVEL_TAGS = {
    trace: 'TRACE',
    debug: 'DEBUG',
    info: 'INFO',
    warn: 'WARN',
    error: 'ERROR',
    fatal: 'FATAL',
  };

  var DEFAULT_SENSITIVE_KEY_PATTERNS = [
    'password', 'passwd', 'pwd', 'secret', 'token', 'auth', 'authorization',
    'cookie', 'apikey', 'api_key', 'api-key', 'access_key', 'accesskey',
    'private_key', 'privatekey', 'client_secret', 'clientsecret', 'session_id',
    'sessionid', 'jwt', 'bearer', 'credential', 'email', 'e-mail', 'ssn',
    'credit_card', 'creditcard', 'card_number', 'cardnumber', 'cvv',
  ];

  var JWT_REGEX = /\\beyJ[A-Za-z0-9_-]{4,}\\.eyJ[A-Za-z0-9_-]{4,}\\.[A-Za-z0-9_-]{4,}\\b/g;
  var AUTH_SCHEME_REGEX = /\\b(Bearer|Basic)\\s+[A-Za-z0-9._~+\\/=-]{6,}/gi;
  var EMAIL_REGEX = /\\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}\\b/g;
  var INLINE_SECRET_REGEX = /\\b([A-Za-z0-9_-]*(?:password|passwd|secret|token|api[_-]?key|access[_-]?key|authorization|cookie|session[_-]?id|private[_-]?key|credential)[A-Za-z0-9_-]*)(["']?\\s*[:=]\\s*)("[^"]*"|'[^']*'|[^\\s&,;}"']+)/gi;
  var WINDOWS_USER_HOME_REGEX = /[A-Za-z]:[\\/\\\\]+Users[\\/\\\\]+(?:[^\\/\\\\\\s:*?"<>|\\r\\n,;()[\\]{}]+(?: +[^\\s\\/\\\\:*?"<>|\\r\\n,;()[\\]{}]+){0,3}([\\/\\\\]+)|[^\\/\\\\\\s:*?"<>|\\r\\n,;()[\\]{}]+)/gi;
  var POSIX_USER_HOME_REGEX = /(^|[\\s"'(=:,[])(?:\\/Users\\/|\\/home\\/)(?:[^\\/\\s"'<>|\\r\\n,;()[\\]{}]+(?: +[^\\s\\/"'<>|\\r\\n,;()[\\]{}]+){0,3}(\\/)|[^\\/\\s"'<>|\\r\\n,;()[\\]{}]+)/g;

  function getUtf8ByteLength(input) {
    var bytes = 0;
    for (var i = 0; i < input.length; ) {
      var cp = input.codePointAt(i);
      if (cp === undefined) break;
      if (cp <= 0x7f) { bytes += 1; i += 1; }
      else if (cp <= 0x7ff) { bytes += 2; i += 1; }
      else if (cp <= 0xffff) { bytes += 3; i += 1; }
      else { bytes += 4; i += 2; }
    }
    return bytes;
  }

  function truncateUtf8Raw(input, maxBytes) {
    var usedBytes = 0;
    var endIndex = 0;
    for (var i = 0; i < input.length; ) {
      var cp = input.codePointAt(i);
      if (cp === undefined) break;
      var charBytes = cp <= 0x7f ? 1 : cp <= 0x7ff ? 2 : cp <= 0xffff ? 3 : 4;
      if (usedBytes + charBytes > maxBytes) break;
      usedBytes += charBytes;
      i += cp > 0xffff ? 2 : 1;
      endIndex = i;
    }
    return input.slice(0, endIndex);
  }

  function truncateUtf8(input, maxBytes, ellipsis) {
    var ell = ellipsis === undefined ? '...' : ellipsis;
    var limit = Math.floor(maxBytes);
    if (limit <= 0 || input.length === 0) return '';
    if (getUtf8ByteLength(input) <= limit) return input;
    var ellBytes = getUtf8ByteLength(ell);
    if (ellBytes >= limit) return truncateUtf8Raw(ell, limit);
    return truncateUtf8Raw(input, limit - ellBytes) + ell;
  }

  function sanitizeSingleLine(input) {
    var out = '';
    var changed = false;
    for (var i = 0; i < input.length; i++) {
      var code = input.charCodeAt(i);
      var bad = code === 0x0a || code === 0x0d || code === 0x2028 || code === 0x2029 || code < 0x20 || code === 0x7f;
      if (bad) {
        if (!changed) { out = input.slice(0, i); changed = true; }
        out += ' ';
      } else if (changed) {
        out += input[i];
      }
    }
    return changed ? out : input;
  }

  function pad2(n) { return n < 10 ? '0' + n : '' + n; }
  function pad3(n) { return n < 10 ? '00' + n : n < 100 ? '0' + n : '' + n; }
  function pad4(n) { return n < 10 ? '000' + n : n < 100 ? '00' + n : n < 1000 ? '0' + n : '' + n; }

  function formatLogTimestamp(timestampMs, useUtc) {
    var safeMs = Number.isFinite(timestampMs) ? timestampMs : 0;
    var date = new Date(safeMs);
    if (useUtc) {
      return pad4(date.getUTCFullYear()) + '-' + pad2(date.getUTCMonth() + 1) + '-' + pad2(date.getUTCDate()) +
        ' ' + pad2(date.getUTCHours()) + ':' + pad2(date.getUTCMinutes()) + ':' + pad2(date.getUTCSeconds()) + '.' + pad3(date.getUTCMilliseconds());
    }
    return pad4(date.getFullYear()) + '-' + pad2(date.getMonth() + 1) + '-' + pad2(date.getDate()) +
      ' ' + pad2(date.getHours()) + ':' + pad2(date.getMinutes()) + ':' + pad2(date.getSeconds()) + '.' + pad3(date.getMilliseconds());
  }

  function isSensitiveKey(key, extraSensitiveKeys) {
    var lower = key.toLowerCase();
    for (var i = 0; i < DEFAULT_SENSITIVE_KEY_PATTERNS.length; i++) {
      var p = DEFAULT_SENSITIVE_KEY_PATTERNS[i];
      if (lower === p || lower.includes(p)) return true;
    }
    if (Array.isArray(extraSensitiveKeys)) {
      for (var j = 0; j < extraSensitiveKeys.length; j++) {
        var norm = String(extraSensitiveKeys[j]).toLowerCase();
        if (norm.length > 0 && lower.includes(norm)) return true;
      }
    }
    return false;
  }

  function redactString(input, options) {
    var out = String(input);
    out = out.replace(JWT_REGEX, '[REDACTED_JWT]');
    out = out.replace(AUTH_SCHEME_REGEX, '$1 [REDACTED]');
    out = out.replace(EMAIL_REGEX, '[REDACTED_EMAIL]');
    out = out.replace(INLINE_SECRET_REGEX, function (_m, key, sep, val) {
      if (val.startsWith('"') && val.endsWith('"')) return key + sep + '"[REDACTED]"';
      if (val.startsWith("'") && val.endsWith("'")) return key + sep + "'[REDACTED]'";
      return key + sep + '[REDACTED]';
    });
    out = out.replace(WINDOWS_USER_HOME_REGEX, function (_m, sep) {
      return sep ? '<USER_HOME>/' : '<USER_HOME>';
    });
    out = out.replace(POSIX_USER_HOME_REGEX, function (_m, prefix, sep) {
      return prefix + (sep ? '<USER_HOME>/' : '<USER_HOME>');
    });
    var maxStringBytes = options && options.maxStringBytes !== undefined ? options.maxStringBytes : 8192;
    if (maxStringBytes > 0) {
      out = truncateUtf8(out, maxStringBytes, '...');
    }
    return out;
  }

  function redactInternal(value, options, ancestors, depth) {
    if (value === null || value === undefined) return value;
    if (typeof value === 'string') return redactString(value, options);
    if (typeof value === 'boolean') return value;
    if (typeof value === 'number') return Number.isFinite(value) ? value : String(value);
    if (typeof value === 'bigint') return value.toString();
    if (typeof value === 'symbol') return value.toString();
    if (typeof value === 'function') return '[Function]';
    if (value instanceof Date) return Number.isNaN(value.getTime()) ? 'Invalid Date' : value.toISOString();
    if (value instanceof RegExp) return redactString(value.toString(), options);
    if (ArrayBuffer.isView(value)) return '[' + value.constructor.name + '(' + value.byteLength + ' bytes)]';
    if (value instanceof ArrayBuffer) return '[ArrayBuffer(' + value.byteLength + ' bytes)]';
    if (typeof value !== 'object') return '[UnsupportedValue]';
    if (depth >= options.maxDepth) return '[MaxDepth]';
    if (ancestors.has(value)) return '[Circular]';

    ancestors.add(value);
    try {
      if (value instanceof Error) {
        var errOut = {
          name: redactString(value.name, options),
          message: redactString(value.message, options),
        };
        if (typeof value.stack === 'string') errOut.stack = redactString(value.stack, options);
        if ('cause' in value && value.cause !== undefined) {
          errOut.cause = redactInternal(value.cause, options, ancestors, depth + 1);
        }
        return errOut;
      }
      if (Array.isArray(value)) {
        var aLim = Math.min(value.length, options.maxArrayLength);
        var aOut = [];
        for (var i = 0; i < aLim; i++) {
          aOut.push(redactInternal(value[i], options, ancestors, depth + 1));
        }
        if (value.length > aLim) aOut.push('[...' + (value.length - aLim) + ' truncated]');
        return aOut;
      }
      if (value instanceof Map) {
        var mOut = {};
        var mCount = 0;
        value.forEach(function (v, k) {
          if (mCount >= options.maxKeys) return;
          var ks = String(k);
          mOut[ks] = isSensitiveKey(ks, options.extraSensitiveKeys)
            ? '[REDACTED]'
            : redactInternal(v, options, ancestors, depth + 1);
          mCount++;
        });
        if (value.size > mCount) mOut._truncatedEntries = value.size - mCount;
        return mOut;
      }
      if (value instanceof Set) {
        var sOut = [];
        var sCount = 0;
        value.forEach(function (item) {
          if (sCount >= options.maxArrayLength) return;
          sOut.push(redactInternal(item, options, ancestors, depth + 1));
          sCount++;
        });
        if (value.size > sCount) sOut.push('[...' + (value.size - sCount) + ' truncated]');
        return sOut;
      }
      var keys;
      try { keys = Object.keys(value); } catch (_e) { return '[UnreadableObject]'; }
      var oOut = {};
      var oLim = Math.min(keys.length, options.maxKeys);
      for (var kIdx = 0; kIdx < oLim; kIdx++) {
        var key = keys[kIdx];
        if (isSensitiveKey(key, options.extraSensitiveKeys)) {
          oOut[key] = '[REDACTED]';
          continue;
        }
        var propVal;
        try { propVal = value[key]; } catch (_e) { propVal = '[GetterError]'; }
        var rVal = redactInternal(propVal, options, ancestors, depth + 1);
        if (rVal !== undefined) oOut[key] = rVal;
      }
      if (keys.length > oLim) oOut._truncatedKeys = keys.length - oLim;
      return oOut;
    } finally {
      ancestors.delete(value);
    }
  }

  function redactDiagnosticData(value, options) {
    var resolved = {
      maxDepth: options && options.maxDepth !== undefined ? options.maxDepth : 10,
      maxStringBytes: options && options.maxStringBytes !== undefined ? options.maxStringBytes : 8192,
      maxKeys: options && options.maxKeys !== undefined ? options.maxKeys : 200,
      maxArrayLength: options && options.maxArrayLength !== undefined ? options.maxArrayLength : 500,
      extraSensitiveKeys: options && options.extraSensitiveKeys,
    };
    return redactInternal(value, resolved, new Set(), 0);
  }

  function toJsonSafeValue(value, maxDepth, ancestors, depth) {
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
    if (typeof value === 'number') return Number.isFinite(value) ? value : String(value);
    if (typeof value === 'undefined') return undefined;
    if (typeof value === 'bigint' || typeof value === 'symbol') return value.toString();
    if (typeof value === 'function') return '[Function' + (value.name ? ' ' + value.name : '') + ']';
    if (value instanceof Date) return Number.isNaN(value.getTime()) ? 'Invalid Date' : value.toISOString();
    if (value instanceof RegExp) return value.toString();
    if (ArrayBuffer.isView(value)) return '[' + value.constructor.name + '(' + value.byteLength + ' bytes)]';
    if (value instanceof ArrayBuffer) return '[ArrayBuffer(' + value.byteLength + ' bytes)]';
    if (typeof value !== 'object') return '[UnsupportedValue]';
    if (depth >= maxDepth) return '[MaxDepth]';
    if (ancestors.has(value)) return '[Circular]';

    ancestors.add(value);
    try {
      if (value instanceof Error) {
        var eObj = { name: value.name, message: value.message };
        if (typeof value.stack === 'string') eObj.stack = sanitizeSingleLine(value.stack);
        if ('cause' in value && value.cause !== undefined) {
          eObj.cause = toJsonSafeValue(value.cause, maxDepth, ancestors, depth + 1);
        }
        return eObj;
      }
      if (Array.isArray(value)) {
        var aOut = [];
        var lim = Math.min(value.length, 256);
        for (var i = 0; i < lim; i++) aOut.push(toJsonSafeValue(value[i], maxDepth, ancestors, depth + 1));
        if (value.length > lim) aOut.push('[...' + (value.length - lim) + ' more]');
        return aOut;
      }
      if (value instanceof Map) {
        var mOut = {};
        var mc = 0;
        value.forEach(function (v, k) {
          if (mc >= 128) return;
          mOut[String(k)] = toJsonSafeValue(v, maxDepth, ancestors, depth + 1);
          mc++;
        });
        if (value.size > mc) mOut._truncated = (value.size - mc) + ' more entries';
        return mOut;
      }
      if (value instanceof Set) {
        var sOut = [];
        var sc = 0;
        value.forEach(function (item) {
          if (sc >= 128) return;
          sOut.push(toJsonSafeValue(item, maxDepth, ancestors, depth + 1));
          sc++;
        });
        if (value.size > sc) sOut.push('[...' + (value.size - sc) + ' more]');
        return sOut;
      }
      var keys;
      try { keys = Object.keys(value); } catch (_e) { return '[Unserializable]'; }
      var oOut = {};
      var oLim = Math.min(keys.length, 128);
      for (var kIdx = 0; kIdx < oLim; kIdx++) {
        var key = keys[kIdx];
        var pv;
        try { pv = value[key]; } catch (_e) { pv = '[GetterError]'; }
        var sv = toJsonSafeValue(pv, maxDepth, ancestors, depth + 1);
        if (sv !== undefined) oOut[key] = sv;
      }
      if (keys.length > oLim) oOut._truncatedKeys = keys.length - oLim;
      return oOut;
    } finally {
      ancestors.delete(value);
    }
  }

  function safeStringifyLogData(data) {
    if (data === undefined) return '';
    var safe = toJsonSafeValue(data, 8, new Set(), 0);
    if (typeof safe === 'object' && safe !== null && !Array.isArray(safe) && Object.keys(safe).length === 0) {
      return '';
    }
    try {
      return sanitizeSingleLine(JSON.stringify(safe));
    } catch (_e) {
      return '{"_serializationError":true}';
    }
  }

  function formatLogLine(opts) {
    var ts = formatLogTimestamp(opts.timestampMs, opts.useUtc !== false);
    var tag = (opts.padLevel !== false ? PADDED_LEVEL_TAGS : COMPACT_LEVEL_TAGS)[opts.level];
    var safeCategory = sanitizeSingleLine(opts.category).trim() || 'engine';
    var safeMessage = sanitizeSingleLine(opts.message);
    var jsonSuffix = safeStringifyLogData(opts.data);
    var line = jsonSuffix.length > 0
      ? '[' + ts + '] [' + tag + '] [' + safeCategory + '] ' + safeMessage + ' ' + jsonSuffix
      : '[' + ts + '] [' + tag + '] [' + safeCategory + '] ' + safeMessage;
    var maxLineBytes = opts.maxLineBytes !== undefined ? opts.maxLineBytes : 4096;
    if (maxLineBytes > 0 && utf8Encoder.encode(line).byteLength > maxLineBytes) {
      return truncateUtf8(line, maxLineBytes, '...');
    }
    return line;
  }

  function redactRecordField(value, options) {
    var redacted = redactDiagnosticData(value, options);
    return typeof redacted === 'object' && redacted !== null && !Array.isArray(redacted) ? redacted : {};
  }

  function processDiagnosticBundle(rawBundle, redactOptions) {
    var out = {
      schemaVersion: 1,
      bundleId: redactString(rawBundle.bundleId, redactOptions),
      createdAt: rawBundle.createdAt,
      game: {
        id: redactString(rawBundle.game.id, redactOptions),
        name: redactString(rawBundle.game.name, redactOptions),
        version: redactString(rawBundle.game.version, redactOptions),
      },
      environment: redactRecordField(rawBundle.environment, redactOptions),
      logs: {
        stats: rawBundle.logs.stats,
        entries: rawBundle.logs.entries.map(function (entry) {
          var rec = {
            seq: entry.seq,
            timestampMs: entry.timestampMs,
            timestampIso: entry.timestampIso,
            level: entry.level,
            category: redactString(entry.category, redactOptions),
            message: redactString(entry.message, redactOptions),
            formatted: redactString(entry.formatted, redactOptions),
          };
          if (entry.data !== undefined) {
            rec.data = redactRecordField(entry.data, redactOptions);
          }
          return rec;
        }),
        formattedTail: rawBundle.logs.formattedTail.map(function (line) {
          return redactString(line, redactOptions);
        }),
      },
    };
    if (rawBundle.game.targetFps !== undefined) {
      out.game.targetFps = rawBundle.game.targetFps;
    }
    if (rawBundle.renderer !== undefined) {
      out.renderer = redactRecordField(rawBundle.renderer, redactOptions);
    }
    if (rawBundle.simulation !== undefined) {
      out.simulation = redactRecordField(rawBundle.simulation, redactOptions);
    }
    if (rawBundle.steam !== undefined) {
      var st = { available: Boolean(rawBundle.steam.available) };
      if (rawBundle.steam.appId !== undefined) st.appId = rawBundle.steam.appId;
      if (rawBundle.steam.isSteamDeck !== undefined) st.isSteamDeck = Boolean(rawBundle.steam.isSteamDeck);
      if (rawBundle.steam.cloudEnabled !== undefined) st.cloudEnabled = Boolean(rawBundle.steam.cloudEnabled);
      if (rawBundle.steam.extra !== undefined) st.extra = redactRecordField(rawBundle.steam.extra, redactOptions);
      out.steam = st;
    }
    if (rawBundle.saves !== undefined) {
      var sv = {};
      if (rawBundle.saves.backend !== undefined) sv.backend = redactString(rawBundle.saves.backend, redactOptions);
      if (rawBundle.saves.slots !== undefined) {
        sv.slots = rawBundle.saves.slots.map(function (slot) {
          return redactRecordField(slot, redactOptions);
        });
      }
      if (rawBundle.saves.totalSavesCompleted !== undefined) sv.totalSavesCompleted = rawBundle.saves.totalSavesCompleted;
      if (rawBundle.saves.totalLoadsCompleted !== undefined) sv.totalLoadsCompleted = rawBundle.saves.totalLoadsCompleted;
      if (rawBundle.saves.totalBackupRecoveries !== undefined) sv.totalBackupRecoveries = rawBundle.saves.totalBackupRecoveries;
      if (rawBundle.saves.corruptSlots !== undefined) {
        sv.corruptSlots = rawBundle.saves.corruptSlots.map(function (slot) {
          return redactString(slot, redactOptions);
        });
      }
      if (rawBundle.saves.extra !== undefined) sv.extra = redactRecordField(rawBundle.saves.extra, redactOptions);
      out.saves = sv;
    }
    if (rawBundle.logs.desktopEngineLogTail !== undefined) {
      out.logs.desktopEngineLogTail = rawBundle.logs.desktopEngineLogTail.map(function (line) {
        return redactString(line, redactOptions);
      });
    }
    if (rawBundle.logs.desktopCrashLogTail !== undefined) {
      out.logs.desktopCrashLogTail = rawBundle.logs.desktopCrashLogTail.map(function (line) {
        return redactString(line, redactOptions);
      });
    }
    if (rawBundle.userNote !== undefined) {
      out.userNote = redactString(rawBundle.userNote, redactOptions);
    }
    if (rawBundle.extra !== undefined) {
      out.extra = redactRecordField(rawBundle.extra, redactOptions);
    }
    return {
      bundle: out,
      json: JSON.stringify(out, null, 2),
    };
  }

  self.onmessage = function (event) {
    var msg = event && event.data;
    if (!msg || typeof msg.id !== 'number') return;
    var id = msg.id;
    try {
      if (msg.op === 'formatBatch') {
        var opts = msg.options || {};
        var redactOpts = opts.redactOptions || null;
        var results = [];
        for (var i = 0; i < msg.entries.length; i++) {
          var item = msg.entries[i];
          var resolvedMessage = sanitizeSingleLine(item.message);
          var resolvedData = item.data;
          if (redactOpts !== null) {
            resolvedMessage = sanitizeSingleLine(redactString(resolvedMessage, redactOpts));
            if (resolvedData !== undefined) {
              var redacted = redactDiagnosticData(resolvedData, redactOpts);
              if (typeof redacted === 'object' && redacted !== null && !Array.isArray(redacted)) {
                resolvedData = redacted;
              }
            }
          }
          var formatted = formatLogLine({
            timestampMs: item.timestampMs,
            level: item.level,
            category: item.category,
            message: resolvedMessage,
            data: resolvedData,
            maxLineBytes: opts.maxLineBytes,
            useUtc: opts.useUtc,
            padLevel: opts.padLevel,
          });
          var rec = {
            seq: item.seq,
            timestampMs: item.timestampMs,
            timestampIso: item.timestampIso,
            level: item.level,
            category: item.category,
            message: resolvedMessage,
            formatted: formatted,
          };
          if (resolvedData !== undefined) {
            rec.data = resolvedData;
          }
          results.push(rec);
        }
        self.postMessage({ id: id, ok: true, result: results });
        return;
      }
      if (msg.op === 'formatDiagnosticBundle') {
        var res = processDiagnosticBundle(msg.rawBundle, msg.redactOptions || {});
        self.postMessage({ id: id, ok: true, result: res });
        return;
      }
      self.postMessage({ id: id, ok: false, message: 'Unknown log worker op: ' + String(msg.op) });
    } catch (err) {
      self.postMessage({
        id: id,
        ok: false,
        message: err && err.message ? String(err.message) : String(err),
      });
    }
  };
})();
`;

/**
 * Main-thread reference implementation matching {@link LOG_WORKER_SCRIPT} identically.
 */
export function formatAndRedactLogEntrySync(
  item: WorkerLogInput,
  options: WorkerLogFormatOptions,
): LogRecord {
  let resolvedMessage = sanitizeSingleLine(item.message);
  let resolvedData = item.data;

  if (options.redactOptions !== null) {
    resolvedMessage = sanitizeSingleLine(
      redactString(resolvedMessage, options.redactOptions),
    );
    if (resolvedData !== undefined) {
      const redacted = redactDiagnosticData(resolvedData, options.redactOptions);
      if (
        typeof redacted === 'object' &&
        redacted !== null &&
        !Array.isArray(redacted)
      ) {
        resolvedData = redacted as LogData;
      }
    }
  }

  const formatted = formatLogLine({
    timestampMs: item.timestampMs,
    level: item.level,
    category: item.category,
    message: resolvedMessage,
    data: resolvedData,
    maxLineBytes: options.maxLineBytes,
    useUtc: options.useUtc,
    padLevel: options.padLevel,
  });

  return {
    seq: item.seq,
    timestampMs: item.timestampMs,
    timestampIso: item.timestampIso,
    level: item.level,
    category: item.category,
    message: resolvedMessage,
    ...(resolvedData !== undefined ? { data: resolvedData } : {}),
    formatted,
  };
}

function redactRecordFieldSync(
  value: Readonly<Record<string, unknown>>,
  options: RedactOptions,
): Record<string, unknown> {
  const redacted = redactDiagnosticData(value, options);
  return typeof redacted === 'object' &&
    redacted !== null &&
    !Array.isArray(redacted)
    ? (redacted as Record<string, unknown>)
    : {};
}

function formatDiagnosticBundleSync(
  input: WorkerDiagnosticBundleInput,
): WorkerDiagnosticBundleResult {
  const { rawBundle, redactOptions } = input;
  const out: Record<string, unknown> = {
    schemaVersion: 1 as const,
    bundleId: redactString(rawBundle.bundleId, redactOptions),
    createdAt: rawBundle.createdAt,
    game: {
      id: redactString(rawBundle.game.id, redactOptions),
      name: redactString(rawBundle.game.name, redactOptions),
      version: redactString(rawBundle.game.version, redactOptions),
      ...(rawBundle.game.targetFps !== undefined
        ? { targetFps: rawBundle.game.targetFps }
        : {}),
    },
    environment: redactRecordFieldSync(rawBundle.environment, redactOptions),
    ...(rawBundle.renderer !== undefined
      ? { renderer: redactRecordFieldSync(rawBundle.renderer, redactOptions) }
      : {}),
    ...(rawBundle.simulation !== undefined
      ? {
          simulation: redactRecordFieldSync(rawBundle.simulation, redactOptions),
        }
      : {}),
    ...(rawBundle.steam !== undefined
      ? {
          steam: {
            available: Boolean(rawBundle.steam.available),
            ...(rawBundle.steam.appId !== undefined
              ? { appId: rawBundle.steam.appId }
              : {}),
            ...(rawBundle.steam.isSteamDeck !== undefined
              ? { isSteamDeck: Boolean(rawBundle.steam.isSteamDeck) }
              : {}),
            ...(rawBundle.steam.cloudEnabled !== undefined
              ? { cloudEnabled: Boolean(rawBundle.steam.cloudEnabled) }
              : {}),
            ...(rawBundle.steam.extra !== undefined
              ? {
                  extra: redactRecordFieldSync(
                    rawBundle.steam.extra,
                    redactOptions,
                  ),
                }
              : {}),
          },
        }
      : {}),
    ...(rawBundle.saves !== undefined
      ? {
          saves: {
            ...(rawBundle.saves.backend !== undefined
              ? { backend: redactString(rawBundle.saves.backend, redactOptions) }
              : {}),
            ...(rawBundle.saves.slots !== undefined
              ? {
                  slots: rawBundle.saves.slots.map((slot) =>
                    redactRecordFieldSync(slot, redactOptions),
                  ),
                }
              : {}),
            ...(rawBundle.saves.totalSavesCompleted !== undefined
              ? { totalSavesCompleted: rawBundle.saves.totalSavesCompleted }
              : {}),
            ...(rawBundle.saves.totalLoadsCompleted !== undefined
              ? { totalLoadsCompleted: rawBundle.saves.totalLoadsCompleted }
              : {}),
            ...(rawBundle.saves.totalBackupRecoveries !== undefined
              ? { totalBackupRecoveries: rawBundle.saves.totalBackupRecoveries }
              : {}),
            ...(rawBundle.saves.corruptSlots !== undefined
              ? {
                  corruptSlots: rawBundle.saves.corruptSlots.map((slot) =>
                    redactString(slot, redactOptions),
                  ),
                }
              : {}),
            ...(rawBundle.saves.extra !== undefined
              ? {
                  extra: redactRecordFieldSync(
                    rawBundle.saves.extra,
                    redactOptions,
                  ),
                }
              : {}),
          },
        }
      : {}),
    logs: {
      stats: rawBundle.logs.stats,
      entries: rawBundle.logs.entries.map((entry) => ({
        seq: entry.seq,
        timestampMs: entry.timestampMs,
        timestampIso: entry.timestampIso,
        level: entry.level,
        category: redactString(entry.category, redactOptions),
        message: redactString(entry.message, redactOptions),
        ...(entry.data !== undefined
          ? { data: redactRecordFieldSync(entry.data, redactOptions) }
          : {}),
        formatted: redactString(entry.formatted, redactOptions),
      })),
      formattedTail: rawBundle.logs.formattedTail.map((line) =>
        redactString(line, redactOptions),
      ),
      ...(rawBundle.logs.desktopEngineLogTail !== undefined
        ? {
            desktopEngineLogTail: rawBundle.logs.desktopEngineLogTail.map(
              (line) => redactString(line, redactOptions),
            ),
          }
        : {}),
      ...(rawBundle.logs.desktopCrashLogTail !== undefined
        ? {
            desktopCrashLogTail: rawBundle.logs.desktopCrashLogTail.map((line) =>
              redactString(line, redactOptions),
            ),
          }
        : {}),
    },
    ...(rawBundle.userNote !== undefined
      ? { userNote: redactString(rawBundle.userNote, redactOptions) }
      : {}),
    ...(rawBundle.extra !== undefined
      ? { extra: redactRecordFieldSync(rawBundle.extra, redactOptions) }
      : {}),
  };

  return {
    bundle: out,
    json: JSON.stringify(out, null, 2),
  };
}

interface PendingLogRequest {
  readonly resolve: (value: unknown) => void;
  readonly reject: (reason: unknown) => void;
  readonly fallback: () => unknown;
}

function trySpawnLogWorker(options: LogWorkerOptions): {
  readonly worker: LogWorkerLike | null;
  readonly blobUrl: string | null;
} {
  if (options.enabled === false) {
    return { worker: null, blobUrl: null };
  }

  const g = globalThis as {
    readonly Worker?: new (url: string) => LogWorkerLike;
    readonly Blob?: typeof Blob;
    readonly URL?: {
      createObjectURL?(blob: Blob): string;
      revokeObjectURL?(url: string): void;
    };
  };

  if (options.workerFactory !== undefined) {
    let blobUrl = 'blob:brought-log-worker';
    if (
      typeof g.Blob === 'function' &&
      typeof g.URL?.createObjectURL === 'function'
    ) {
      try {
        blobUrl = g.URL.createObjectURL(
          new g.Blob([LOG_WORKER_SCRIPT], { type: 'text/javascript' }),
        );
      } catch {
        blobUrl = 'blob:brought-log-worker';
      }
    }
    try {
      return { worker: options.workerFactory(blobUrl), blobUrl };
    } catch {
      if (
        blobUrl.startsWith('blob:') &&
        blobUrl !== 'blob:brought-log-worker'
      ) {
        try {
          g.URL?.revokeObjectURL?.(blobUrl);
        } catch {
          // Ignore revoke failure.
        }
      }
      return { worker: null, blobUrl: null };
    }
  }

  if (
    typeof g.Worker !== 'function' ||
    typeof g.Blob !== 'function' ||
    typeof g.URL?.createObjectURL !== 'function'
  ) {
    return { worker: null, blobUrl: null };
  }

  let blobUrl: string | null = null;
  try {
    const blob = new g.Blob([LOG_WORKER_SCRIPT], { type: 'text/javascript' });
    blobUrl = g.URL.createObjectURL(blob);
    const worker = new g.Worker(blobUrl);
    return { worker, blobUrl };
  } catch {
    if (blobUrl !== null) {
      try {
        g.URL.revokeObjectURL?.(blobUrl);
      } catch {
        // Ignore revoke failure.
      }
    }
    return { worker: null, blobUrl: null };
  }
}

/**
 * Type guard identifying an already-constructed {@link LogWorkerFormatter}.
 */
export function isLogWorkerFormatter(
  value: unknown,
): value is LogWorkerFormatter {
  return (
    typeof value === 'object' &&
    value !== null &&
    'formatAndRedactBatch' in value &&
    'formatDiagnosticBundle' in value &&
    'dispose' in value
  );
}

/**
 * Creates a zero-dependency inline Blob Web Worker log formatter & privacy
 * redactor ({@link LogWorkerFormatter}) that offloads regex redaction, deep
 * object sanitization, Bring-style line formatting, and Diagnostic Bundle
 * redaction/serialization off the gameplay main thread.
 *
 * Automatically and transparently falls back to main-thread `format.ts` /
 * `redact.ts` in Node/Vitest, strict-CSP environments, on uncloneable payloads,
 * or if the worker crashes mid-flight.
 */
export function createWorkerLogFormatter(
  options: LogWorkerOptions = {},
): LogWorkerFormatter {
  const spawned = trySpawnLogWorker(options);
  let worker: LogWorkerLike | null = spawned.worker;
  let blobUrl: string | null = spawned.blobUrl;
  let disposed = false;
  let nextRequestId = 1;
  const pending = new Map<number, PendingLogRequest>();

  const revokeBlobUrl = (): void => {
    if (blobUrl === null) {
      return;
    }
    const urlToRevoke = blobUrl;
    blobUrl = null;
    if (urlToRevoke === 'blob:brought-log-worker') {
      return;
    }
    const g = globalThis as {
      readonly URL?: { revokeObjectURL?(url: string): void };
    };
    try {
      g.URL?.revokeObjectURL?.(urlToRevoke);
    } catch {
      // Ignore revoke failure.
    }
  };

  const failOverToMainThread = (): void => {
    const activeWorker = worker;
    worker = null;
    if (activeWorker !== null) {
      activeWorker.onmessage = null;
      activeWorker.onerror = null;
      try {
        activeWorker.terminate();
      } catch {
        // Ignore terminate failure.
      }
    }
    revokeBlobUrl();

    const orphaned = [...pending.values()];
    pending.clear();
    for (const req of orphaned) {
      try {
        req.resolve(req.fallback());
      } catch (err) {
        req.reject(err);
      }
    }
  };

  if (worker !== null) {
    worker.onmessage = (event) => {
      const msg = event?.data as
        | {
            readonly id?: number;
            readonly ok?: boolean;
            readonly result?: unknown;
            readonly message?: string;
          }
        | undefined;
      if (msg === undefined || typeof msg.id !== 'number') {
        return;
      }
      const entry = pending.get(msg.id);
      if (entry === undefined) {
        return;
      }
      pending.delete(msg.id);
      if (msg.ok) {
        entry.resolve(msg.result);
      } else {
        // Recover seamlessly via main-thread fallback so log records are never lost.
        try {
          entry.resolve(entry.fallback());
        } catch (err) {
          entry.reject(err);
        }
      }
    };
    worker.onerror = () => {
      failOverToMainThread();
    };
  }

  const dispatch = <T>(
    buildMessage: (id: number) => Record<string, unknown>,
    fallback: () => T,
  ): Promise<T> => {
    if (disposed || worker === null) {
      return Promise.resolve().then(fallback);
    }
    const id = nextRequestId++;
    return new Promise<T>((resolve, reject) => {
      pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
        fallback,
      });
      try {
        worker!.postMessage(buildMessage(id));
      } catch {
        pending.delete(id);
        try {
          resolve(fallback());
        } catch (err) {
          reject(err);
        }
      }
    });
  };

  return {
    get isUsingWorker(): boolean {
      return !disposed && worker !== null;
    },
    get isDisposed(): boolean {
      return disposed;
    },
    formatAndRedactBatch(entries, formatOptions) {
      if (entries.length === 0) {
        return Promise.resolve([]);
      }
      return dispatch(
        (id) => ({
          id,
          op: 'formatBatch',
          entries,
          options: formatOptions,
        }),
        () => entries.map((item) => formatAndRedactLogEntrySync(item, formatOptions)),
      );
    },
    formatDiagnosticBundle(input) {
      return dispatch(
        (id) => ({
          id,
          op: 'formatDiagnosticBundle',
          rawBundle: input.rawBundle,
          redactOptions: input.redactOptions,
        }),
        () => formatDiagnosticBundleSync(input),
      );
    },
    dispose(): void {
      if (disposed) {
        return;
      }
      disposed = true;
      failOverToMainThread();
    },
  };
}
