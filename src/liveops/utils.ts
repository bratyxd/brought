/**
 * Pure runtime-agnostic utilities shared across `brought/liveops`.
 *
 * Zero Node.js or DOM dependencies (`platform: 'neutral'`).
 */

/** Deeply immutable view of `T`. */
export type DeepReadonly<T> = T extends (...args: never[]) => unknown
  ? T
  : T extends readonly (infer U)[]
    ? readonly DeepReadonly<U>[]
    : T extends object
      ? { readonly [K in keyof T]: DeepReadonly<T[K]> }
      : T;

/**
 * Computes the standard 32-bit FNV-1a hash of a UTF-8 string and returns an
 * unsigned 32-bit integer (`0 .. 0xffffffff`).
 *
 * Deterministic across all JS engines, operating systems, and runtimes.
 */
export function fnv1a32(input: string): number {
  let hash = 0x811c9dc5;
  // Encode string into UTF-8 bytes without relying on Node Buffer.
  for (let i = 0; i < input.length; i++) {
    let code = input.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < input.length) {
      const next = input.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        code = ((code - 0xd800) << 10) + (next - 0xdc00) + 0x10000;
        i += 1;
      }
    }

    if (code < 0x80) {
      hash ^= code;
      hash = Math.imul(hash, 0x01000193);
    } else if (code < 0x800) {
      hash ^= 0xc0 | (code >> 6);
      hash = Math.imul(hash, 0x01000193);
      hash ^= 0x80 | (code & 0x3f);
      hash = Math.imul(hash, 0x01000193);
    } else if (code < 0x10000) {
      hash ^= 0xe0 | (code >> 12);
      hash = Math.imul(hash, 0x01000193);
      hash ^= 0x80 | ((code >> 6) & 0x3f);
      hash = Math.imul(hash, 0x01000193);
      hash ^= 0x80 | (code & 0x3f);
      hash = Math.imul(hash, 0x01000193);
    } else {
      hash ^= 0xf0 | (code >> 18);
      hash = Math.imul(hash, 0x01000193);
      hash ^= 0x80 | ((code >> 12) & 0x3f);
      hash = Math.imul(hash, 0x01000193);
      hash ^= 0x80 | ((code >> 6) & 0x3f);
      hash = Math.imul(hash, 0x01000193);
      hash ^= 0x80 | (code & 0x3f);
      hash = Math.imul(hash, 0x01000193);
    }
  }
  return hash >>> 0;
}

/**
 * Returns an 8-character lowercase hexadecimal FNV-1a 32-bit digest for `input`.
 */
export function fnv1a32Hex(input: string): string {
  return fnv1a32(input).toString(16).padStart(8, '0');
}

/**
 * Computes a salted 64-bit hex privacy hash (two independent 32-bit FNV-1a passes)
 * suitable for redacting identifiers such as `playerId` in diagnostic bundles.
 */
export function hashIdentifierForDiagnostics(identifier: string): string {
  const hi = fnv1a32Hex(`brought:liveops:id:hi:${identifier}`);
  const lo = fnv1a32Hex(`brought:liveops:id:lo:${identifier}`);
  return `fnv1a64:${hi}${lo}`;
}

/**
 * Asserts that `value` is a safe integer (`Number.isSafeInteger`).
 */
export function assertSafeInt(value: number, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw new RangeError(
      `${label} must be a safe integer, received ${String(value)}.`,
    );
  }
  return value;
}

/**
 * Asserts that `value` is a non-negative safe integer (`>= 0`).
 */
export function assertSafeNonNegativeInt(value: number, label: string): number {
  assertSafeInt(value, label);
  if (value < 0) {
    throw new RangeError(
      `${label} must be a non-negative safe integer, received ${String(value)}.`,
    );
  }
  return value;
}

/**
 * Asserts that `value` is a strictly positive safe integer (`>= 1`).
 */
export function assertSafePositiveInt(value: number, label: string): number {
  assertSafeInt(value, label);
  if (value <= 0) {
    throw new RangeError(
      `${label} must be a positive safe integer, received ${String(value)}.`,
    );
  }
  return value;
}

/**
 * Validates that `value` is strictly plain JSON-compatible data (no functions,
 * symbols, BigInts, non-finite numbers, custom class instances, or cycles) and
 * returns a detached deep clone.
 */
export function clonePlainJson<T>(value: T, label = 'value'): T {
  const seen = new WeakSet<object>();

  const walk = (node: unknown, path: string): unknown => {
    if (node === null) {
      return null;
    }
    if (typeof node === 'boolean' || typeof node === 'string') {
      return node;
    }
    if (typeof node === 'number') {
      if (!Number.isFinite(node)) {
        throw new TypeError(
          `${path} must be a finite number, received ${String(node)}.`,
        );
      }
      return node;
    }
    if (typeof node === 'undefined') {
      return undefined;
    }
    if (
      typeof node === 'function' ||
      typeof node === 'symbol' ||
      typeof node === 'bigint'
    ) {
      throw new TypeError(
        `${path} contains non-JSON-serializable ${typeof node} value.`,
      );
    }

    const obj = node as object;
    if (seen.has(obj)) {
      throw new TypeError(`${path} contains a circular reference.`);
    }

    if (Array.isArray(obj)) {
      seen.add(obj);
      const out: unknown[] = [];
      for (let i = 0; i < obj.length; i++) {
        const entry = obj[i];
        if (entry === undefined) {
          throw new TypeError(
            `${path}[${String(i)}] cannot be undefined in plain JSON array.`,
          );
        }
        out.push(walk(entry, `${path}[${String(i)}]`));
      }
      seen.delete(obj);
      return out;
    }

    const proto: unknown = Object.getPrototypeOf(obj);
    if (proto !== Object.prototype && proto !== null) {
      const ctorName =
        typeof (obj as { constructor?: { name?: unknown } }).constructor
          ?.name === 'string'
          ? (obj as { constructor: { name: string } }).constructor.name
          : 'Object';
      throw new TypeError(
        `${path} must be a plain JSON object, received class instance "${ctorName}".`,
      );
    }

    seen.add(obj);
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(obj)) {
      const prop = (obj as Record<string, unknown>)[key];
      if (prop !== undefined) {
        out[key] = walk(prop, `${path}.${key}`);
      }
    }
    seen.delete(obj);
    return out;
  };

  return walk(value, label) as T;
}

/**
 * Recursively freezes `value` and all nested objects/arrays in place.
 */
export function deepFreeze<T>(value: T): DeepReadonly<T> {
  if (value === null || typeof value !== 'object') {
    return value as DeepReadonly<T>;
  }

  const visited = new WeakSet<object>();

  const freezeNode = (node: unknown): void => {
    if (node === null || typeof node !== 'object') {
      return;
    }
    const obj = node as object;
    if (visited.has(obj)) {
      return;
    }
    visited.add(obj);

    if (Array.isArray(obj)) {
      for (let i = 0; i < obj.length; i++) {
        freezeNode(obj[i]);
      }
    } else {
      for (const key of Object.keys(obj)) {
        freezeNode((obj as Record<string, unknown>)[key]);
      }
    }

    Object.freeze(obj);
  };

  freezeNode(value);
  return value as DeepReadonly<T>;
}

/**
 * Shallow-validates that `id` is a non-empty trimmed identifier string.
 */
export function assertNonEmptyId(id: string, label: string): string {
  if (typeof id !== 'string' || id.trim().length === 0) {
    throw new Error(`${label} must be a non-empty string.`);
  }
  return id;
}
