import { truncateUtf8 } from './format';
import type { RedactOptions } from './types';

const DEFAULT_SENSITIVE_KEY_PATTERNS: readonly string[] = [
  'password',
  'passwd',
  'pwd',
  'secret',
  'token',
  'auth',
  'authorization',
  'cookie',
  'apikey',
  'api_key',
  'api-key',
  'access_key',
  'accesskey',
  'private_key',
  'privatekey',
  'client_secret',
  'clientsecret',
  'session_id',
  'sessionid',
  'jwt',
  'bearer',
  'credential',
  'email',
  'e-mail',
  'ssn',
  'credit_card',
  'creditcard',
  'card_number',
  'cardnumber',
  'cvv',
];

/** Matches standard three-part Base64URL JWT tokens (`eyJ...`). */
const JWT_REGEX =
  /\beyJ[A-Za-z0-9_-]{4,}\.eyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\b/g;

/** Matches HTTP Bearer or Basic credentials. */
const AUTH_SCHEME_REGEX = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi;

/** Matches email addresses. */
const EMAIL_REGEX =
  /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;

/** Matches inline query-string, header, or JSON key/value secrets (including camelCase & prefixed/suffixed keys). */
const INLINE_SECRET_REGEX =
  /\b([A-Za-z0-9_-]*(?:password|passwd|secret|token|api[_-]?key|access[_-]?key|authorization|cookie|session[_-]?id|private[_-]?key|credential)[A-Za-z0-9_-]*)(["']?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s&,;}"']+)/gi;

/** Matches Windows user home paths (`C:\Users\<name>\`, `C:/Users/<name>/`, or JSON-escaped `C:\\Users\\<name>\\`, including space-containing usernames). */
const WINDOWS_USER_HOME_REGEX =
  /[A-Za-z]:[/\\]+Users[/\\]+(?:[^/\\\s:*?"<>|\r\n,;()[\]{}]+(?: +[^\s/\\:*?"<>|\r\n,;()[\]{}]+){0,3}([/\\]+)|[^/\\\s:*?"<>|\r\n,;()[\]{}]+)/gi;

/** Matches macOS (`/Users/<name>/`) and Linux (`/home/<name>/`) home paths (including space-containing usernames). */
const POSIX_USER_HOME_REGEX =
  /(^|[\s"'(=:,[])(?:\/Users\/|\/home\/)(?:[^/\s"'<>|\r\n,;()[\]{}]+(?: +[^\s/"'<>|\r\n,;()[\]{}]+){0,3}(\/)|[^/\s"'<>|\r\n,;()[\]{}]+)/g;

const DEFAULT_REDACT_OPTIONS: Required<Omit<RedactOptions, 'extraSensitiveKeys'>> = {
  maxDepth: 10,
  maxStringBytes: 8192,
  maxKeys: 200,
  maxArrayLength: 500,
};

/**
 * Checks whether an object property key name is sensitive and should have its
 * entire value replaced with `'[REDACTED]'`.
 */
export function isSensitiveKey(
  key: string,
  extraSensitiveKeys?: readonly string[],
): boolean {
  const lower = key.toLowerCase();
  for (const pattern of DEFAULT_SENSITIVE_KEY_PATTERNS) {
    if (lower === pattern || lower.includes(pattern)) {
      return true;
    }
  }
  if (extraSensitiveKeys !== undefined) {
    for (const pattern of extraSensitiveKeys) {
      const normalized = pattern.toLowerCase();
      if (normalized.length > 0 && lower.includes(normalized)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Redacts secrets, credentials, JWTs, emails, and OS user home directories
 * inside an arbitrary string, enforcing a UTF-8-safe maximum byte length.
 */
export function redactString(
  input: string,
  options?: Pick<RedactOptions, 'maxStringBytes'>,
): string {
  let out = input;

  out = out.replace(JWT_REGEX, '[REDACTED_JWT]');
  out = out.replace(AUTH_SCHEME_REGEX, '$1 [REDACTED]');
  out = out.replace(EMAIL_REGEX, '[REDACTED_EMAIL]');
  out = out.replace(
    INLINE_SECRET_REGEX,
    (_match, key: string, sep: string, val: string) => {
      if (val.startsWith('"') && val.endsWith('"')) {
        return `${key}${sep}"[REDACTED]"`;
      }
      if (val.startsWith("'") && val.endsWith("'")) {
        return `${key}${sep}'[REDACTED]'`;
      }
      return `${key}${sep}[REDACTED]`;
    },
  );
  out = out.replace(
    WINDOWS_USER_HOME_REGEX,
    (_match, sep: string | undefined) => (sep ? '<USER_HOME>/' : '<USER_HOME>'),
  );
  out = out.replace(
    POSIX_USER_HOME_REGEX,
    (_match, prefix: string, sep: string | undefined) =>
      `${prefix}${sep ? '<USER_HOME>/' : '<USER_HOME>'}`,
  );

  const maxStringBytes =
    options?.maxStringBytes ?? DEFAULT_REDACT_OPTIONS.maxStringBytes;
  if (maxStringBytes > 0) {
    out = truncateUtf8(out, maxStringBytes, '...');
  }
  return out;
}

/**
 * Deeply clones and redacts arbitrary diagnostic payloads before logging,
 * saving, or uploading:
 * - Strips sensitive keys (auth/tokens/passwords/cookies/secrets/emails/JWTs)
 * - Scrubs JWTs, Bearer/Basic credentials, emails, inline secrets, and OS user
 *   home paths (`C:\Users\<name>\`, `/Users/<name>/`, `/home/<name>/` -> `<USER_HOME>/`)
 * - Safely breaks circular references (`'[Circular]'`) and caps recursion depth (`'[MaxDepth]'`)
 */
export function redactDiagnosticData(
  value: unknown,
  options?: RedactOptions,
): unknown {
  const resolved = {
    maxDepth: options?.maxDepth ?? DEFAULT_REDACT_OPTIONS.maxDepth,
    maxStringBytes:
      options?.maxStringBytes ?? DEFAULT_REDACT_OPTIONS.maxStringBytes,
    maxKeys: options?.maxKeys ?? DEFAULT_REDACT_OPTIONS.maxKeys,
    maxArrayLength:
      options?.maxArrayLength ?? DEFAULT_REDACT_OPTIONS.maxArrayLength,
    extraSensitiveKeys: options?.extraSensitiveKeys,
  };

  return redactInternal(value, resolved, new Set<object>(), 0);
}

interface ResolvedRedactOptions {
  readonly maxDepth: number;
  readonly maxStringBytes: number;
  readonly maxKeys: number;
  readonly maxArrayLength: number;
  readonly extraSensitiveKeys: readonly string[] | undefined;
}

function redactInternal(
  value: unknown,
  options: ResolvedRedactOptions,
  ancestors: Set<object>,
  depth: number,
): unknown {
  if (value === null || value === undefined) {
    return value;
  }
  if (typeof value === 'string') {
    return redactString(value, options);
  }
  if (typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : String(value);
  }
  if (typeof value === 'bigint') {
    return value.toString();
  }
  if (typeof value === 'symbol') {
    return value.toString();
  }
  if (typeof value === 'function') {
    return '[Function]';
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? 'Invalid Date' : value.toISOString();
  }
  if (value instanceof RegExp) {
    return redactString(value.toString(), options);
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

  if (depth >= options.maxDepth) {
    return '[MaxDepth]';
  }
  if (ancestors.has(value)) {
    return '[Circular]';
  }

  ancestors.add(value);
  try {
    if (value instanceof Error) {
      const errOut: Record<string, unknown> = {
        name: redactString(value.name, options),
        message: redactString(value.message, options),
      };
      if (typeof value.stack === 'string') {
        errOut.stack = redactString(value.stack, options);
      }
      if ('cause' in value && value.cause !== undefined) {
        errOut.cause = redactInternal(
          value.cause,
          options,
          ancestors,
          depth + 1,
        );
      }
      return errOut;
    }

    if (Array.isArray(value)) {
      const limit = Math.min(value.length, options.maxArrayLength);
      const out: unknown[] = [];
      for (let i = 0; i < limit; i++) {
        out.push(redactInternal(value[i], options, ancestors, depth + 1));
      }
      if (value.length > limit) {
        out.push(`[...${value.length - limit} truncated]`);
      }
      return out;
    }

    if (value instanceof Map) {
      const out: Record<string, unknown> = {};
      let count = 0;
      for (const [k, v] of value.entries()) {
        if (count >= options.maxKeys) {
          out._truncatedEntries = value.size - count;
          break;
        }
        const keyStr = String(k);
        out[keyStr] = isSensitiveKey(keyStr, options.extraSensitiveKeys)
          ? '[REDACTED]'
          : redactInternal(v, options, ancestors, depth + 1);
        count++;
      }
      return out;
    }

    if (value instanceof Set) {
      const out: unknown[] = [];
      let count = 0;
      for (const item of value.values()) {
        if (count >= options.maxArrayLength) {
          out.push(`[...${value.size - count} truncated]`);
          break;
        }
        out.push(redactInternal(item, options, ancestors, depth + 1));
        count++;
      }
      return out;
    }

    let keys: string[];
    try {
      keys = Object.keys(value);
    } catch {
      return '[UnreadableObject]';
    }

    const out: Record<string, unknown> = {};
    const limit = Math.min(keys.length, options.maxKeys);
    for (let i = 0; i < limit; i++) {
      const key = keys[i]!;
      if (isSensitiveKey(key, options.extraSensitiveKeys)) {
        out[key] = '[REDACTED]';
        continue;
      }
      let propVal: unknown;
      try {
        propVal = (value as Record<string, unknown>)[key];
      } catch {
        propVal = '[GetterError]';
      }
      const redacted = redactInternal(propVal, options, ancestors, depth + 1);
      if (redacted !== undefined) {
        out[key] = redacted;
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
