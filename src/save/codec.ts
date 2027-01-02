const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: true });
const textDecoderLenient = new TextDecoder('utf-8', { fatal: false });

/** Supported save compression algorithms (zero external deps via Web Streams). */
export type SaveCompression = 'none' | 'gzip' | 'deflate';

/** Payload kind stored inside a binary `BSAV` container. */
export type BsavPayloadKind = 'json' | 'binary' | 'chunked';

/** Typed error thrown by save compression / container decoding routines. */
export type SaveCodecErrorCode = 'corrupted' | 'size_limit' | 'unsupported';

export class SaveCodecError extends Error {
  readonly code: SaveCodecErrorCode;

  constructor(code: SaveCodecErrorCode, message: string) {
    super(message);
    this.name = 'SaveCodecError';
    this.code = code;
  }
}

// ============================================================================
// 1. Pure IEEE 802.3 CRC32 (reflected polynomial 0xEDB88320, 0 dependencies)
// ============================================================================

const CRC32_POLY = 0xedb88320;
const CRC32_TABLE = new Uint32Array(256);

for (let i = 0; i < 256; i++) {
  let c = i;
  for (let bit = 0; bit < 8; bit++) {
    c = (c & 1) !== 0 ? (CRC32_POLY ^ (c >>> 1)) >>> 0 : c >>> 1;
  }
  CRC32_TABLE[i] = c >>> 0;
}

/**
 * Computes the standard IEEE 802.3 CRC32 checksum (`0xEDB88320`) over `bytes`.
 * Returns an unsigned 32-bit integer (`0..0xFFFFFFFF`).
 */
export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.byteLength; i++) {
    crc = (CRC32_TABLE[(crc ^ bytes[i]!) & 0xff]! ^ (crc >>> 8)) >>> 0;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Computes the IEEE CRC32 checksum and formats it as an 8-character lowercase hex string.
 */
export function crc32Hex(bytes: Uint8Array): string {
  return crc32(bytes).toString(16).padStart(8, '0');
}

// ============================================================================
// 2. Pure Base64 Conversion (Node + Browser safe, chunked for multi-MB buffers)
// ============================================================================

const BASE64_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const BASE64_DECODE = new Int16Array(128).fill(-1);
for (let i = 0; i < BASE64_ALPHABET.length; i++) {
  BASE64_DECODE[BASE64_ALPHABET.charCodeAt(i)] = i;
}

/**
 * Encodes a `Uint8Array` into standard Base64 without stack overflow on large payloads.
 */
export function bytesToBase64(bytes: Uint8Array): string {
  const len = bytes.byteLength;
  if (len === 0) {
    return '';
  }
  const chunks: string[] = [];
  const chunkSize = 12288; // multiple of 3 for clean chunk boundaries
  for (let offset = 0; offset < len; offset += chunkSize) {
    const end = Math.min(offset + chunkSize, len);
    let str = '';
    for (let i = offset; i < end; i += 3) {
      const b0 = bytes[i]!;
      const has1 = i + 1 < end;
      const has2 = i + 2 < end;
      const b1 = has1 ? bytes[i + 1]! : 0;
      const b2 = has2 ? bytes[i + 2]! : 0;

      const triple = (b0 << 16) | (b1 << 8) | b2;
      str += BASE64_ALPHABET[(triple >>> 18) & 0x3f]!;
      str += BASE64_ALPHABET[(triple >>> 12) & 0x3f]!;
      str += has1 ? BASE64_ALPHABET[(triple >>> 6) & 0x3f]! : '=';
      str += has2 ? BASE64_ALPHABET[triple & 0x3f]! : '=';
    }
    chunks.push(str);
  }
  return chunks.join('');
}

/**
 * Strictly decodes a Base64 string into a `Uint8Array`.
 * Throws {@link SaveCodecError} (`'corrupted'`) on invalid length or characters.
 */
export function base64ToBytes(base64: string): Uint8Array {
  const clean = base64.replace(/\s+/g, '');
  if (clean.length === 0) {
    return new Uint8Array(0);
  }
  if ((clean.length & 3) !== 0) {
    throw new SaveCodecError('corrupted', 'Invalid base64 payload length.');
  }

  let padding = 0;
  if (clean.endsWith('==')) {
    padding = 2;
  } else if (clean.endsWith('=')) {
    padding = 1;
  }

  const outLen = (clean.length / 4) * 3 - padding;
  const out = new Uint8Array(outLen);
  let outPos = 0;

  for (let i = 0; i < clean.length; i += 4) {
    const c0 = clean.charCodeAt(i);
    const c1 = clean.charCodeAt(i + 1);
    const c2 = clean.charCodeAt(i + 2);
    const c3 = clean.charCodeAt(i + 3);

    const isLast = i + 4 === clean.length;
    const v0 = c0 < 128 ? BASE64_DECODE[c0]! : -1;
    const v1 = c1 < 128 ? BASE64_DECODE[c1]! : -1;
    const v2 =
      isLast && padding === 2 && c2 === 61
        ? 0
        : c2 < 128
          ? BASE64_DECODE[c2]!
          : -1;
    const v3 =
      isLast && padding >= 1 && c3 === 61
        ? 0
        : c3 < 128
          ? BASE64_DECODE[c3]!
          : -1;

    if (v0 < 0 || v1 < 0 || v2 < 0 || v3 < 0) {
      throw new SaveCodecError('corrupted', 'Invalid base64 character encountered.');
    }

    const triple = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
    out[outPos++] = (triple >>> 16) & 0xff;
    if (outPos < outLen) {
      out[outPos++] = (triple >>> 8) & 0xff;
    }
    if (outPos < outLen) {
      out[outPos++] = triple & 0xff;
    }
  }

  return out;
}

// ============================================================================
// 3. Web Streams Compression / Decompression with Zip-Bomb Guard (0 deps)
// ============================================================================

function concatUint8Arrays(chunks: readonly Uint8Array[], totalBytes: number): Uint8Array {
  const result = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}

function toArrayBufferUint8Array(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(new ArrayBuffer(bytes.byteLength));
  copy.set(bytes);
  return copy;
}

/**
 * Returns `true` when Web `CompressionStream` is available in this runtime for `mode`.
 */
export function isCompressionSupported(mode: SaveCompression): boolean {
  if (mode === 'none') {
    return true;
  }
  return typeof globalThis.CompressionStream === 'function';
}

/**
 * Returns `true` when Web `DecompressionStream` is available in this runtime for `mode`.
 */
export function isDecompressionSupported(mode: SaveCompression): boolean {
  if (mode === 'none') {
    return true;
  }
  return typeof globalThis.DecompressionStream === 'function';
}

/**
 * Compresses `bytes` using standard Web `CompressionStream` (`'gzip'` or `'deflate'`),
 * or returns a copy when `mode === 'none'`.
 */
export async function compressBytes(
  bytes: Uint8Array,
  mode: SaveCompression,
): Promise<Uint8Array> {
  if (mode === 'none') {
    return new Uint8Array(bytes);
  }
  if (typeof globalThis.CompressionStream !== 'function') {
    throw new SaveCodecError(
      'unsupported',
      `CompressionStream is unavailable for '${mode}'.`,
    );
  }

  let stream: CompressionStream;
  try {
    stream = new globalThis.CompressionStream(mode);
  } catch (err) {
    throw new SaveCodecError(
      'unsupported',
      `CompressionStream does not support '${mode}': ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  const writer = stream.writable.getWriter();
  const reader = stream.readable.getReader();

  const writePromise = (async () => {
    if (bytes.byteLength > 0) {
      await writer.write(toArrayBufferUint8Array(bytes));
    }
    await writer.close();
  })();

  const readPromise = (async () => {
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      if (value !== undefined && value.byteLength > 0) {
        chunks.push(value);
        total += value.byteLength;
      }
    }
    return concatUint8Arrays(chunks, total);
  })();

  const [, compressed] = await Promise.all([writePromise, readPromise]);
  return compressed;
}

/**
 * Decompresses `bytes` using standard Web `DecompressionStream` with a strict
 * streaming `maxUncompressedBytes` guard to defeat zip-bombs BEFORE allocating
 * unbounded memory.
 */
export async function decompressBytes(
  bytes: Uint8Array,
  mode: SaveCompression,
  maxUncompressedBytes: number,
): Promise<Uint8Array> {
  const limit = Math.max(0, Math.floor(maxUncompressedBytes));

  if (mode === 'none') {
    if (bytes.byteLength > limit) {
      throw new SaveCodecError(
        'size_limit',
        `Payload length ${bytes.byteLength} exceeds maxUncompressedBytes (${limit}).`,
      );
    }
    return new Uint8Array(bytes);
  }

  if (typeof globalThis.DecompressionStream !== 'function') {
    throw new SaveCodecError(
      'unsupported',
      `DecompressionStream is unavailable for '${mode}'.`,
    );
  }

  let stream: DecompressionStream;
  try {
    stream = new globalThis.DecompressionStream(mode);
  } catch (err) {
    throw new SaveCodecError(
      'unsupported',
      `DecompressionStream does not support '${mode}': ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  const writer = stream.writable.getWriter();
  const reader = stream.readable.getReader();

  let abortedForSize = false;

  const writePromise = (async () => {
    try {
      if (bytes.byteLength > 0) {
        await writer.write(toArrayBufferUint8Array(bytes));
      }
      await writer.close();
    } catch (err) {
      if (abortedForSize) {
        return;
      }
      throw err;
    }
  })();

  const readPromise = (async () => {
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      if (value !== undefined && value.byteLength > 0) {
        total += value.byteLength;
        if (total > limit) {
          abortedForSize = true;
          await reader.cancel('maxUncompressedBytes exceeded').catch(() => {});
          await writer.abort('maxUncompressedBytes exceeded').catch(() => {});
          throw new SaveCodecError(
            'size_limit',
            `Decompressed payload exceeded maxUncompressedBytes (${limit}).`,
          );
        }
        chunks.push(value);
      }
    }
    return concatUint8Arrays(chunks, total);
  })();

  // Prevent unhandled rejection if one side fails before the other settles
  writePromise.catch(() => {});

  try {
    const [decompressed] = await Promise.all([readPromise, writePromise]);
    return decompressed;
  } catch (err) {
    if (err instanceof SaveCodecError) {
      throw err;
    }
    throw new SaveCodecError(
      'corrupted',
      `Failed to decompress '${mode}' payload: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

// ============================================================================
// 4. Binary `BSAV` Container Format (32-byte Little-Endian Bring Header Parity)
// ============================================================================

/** ASCII `"BSAV"` encoded as a little-endian uint32 (`0x56415342`). */
export const BSAV_MAGIC = 0x56415342;
/** Current BSAV container format version. */
export const BSAV_FORMAT_VERSION = 1;
/** Exact byte length of a binary `BSAV` header. */
export const BSAV_HEADER_BYTES = 32;
/** Default maximum uncompressed save size (64 MiB — matches Bring `SaveSystemState.DefaultMaxSaveBytes`). */
export const DEFAULT_MAX_SAVE_BYTES = 64 * 1024 * 1024;

const PAYLOAD_KIND_TO_BYTE: Readonly<Record<BsavPayloadKind, number>> = {
  json: 1,
  binary: 2,
  chunked: 3,
};

const BYTE_TO_PAYLOAD_KIND: Readonly<Record<number, BsavPayloadKind>> = {
  1: 'json',
  2: 'binary',
  3: 'chunked',
};

const COMPRESSION_TO_BYTE: Readonly<Record<SaveCompression, number>> = {
  none: 0,
  gzip: 1,
  deflate: 2,
};

const BYTE_TO_COMPRESSION: Readonly<Record<number, SaveCompression>> = {
  0: 'none',
  1: 'gzip',
  2: 'deflate',
};

/**
 * Decoded metadata + verified uncompressed payload from a `BSAV` container.
 */
export interface DecodedBsavContainer {
  readonly formatVersion: number;
  readonly payloadKind: BsavPayloadKind;
  readonly compression: SaveCompression;
  readonly schemaVersion: number;
  readonly uncompressedBytes: number;
  readonly compressedBytes: number;
  readonly crc32: number;
  readonly crc32Hex: string;
  readonly savedAtMs: number;
  readonly payload: Uint8Array;
}

/**
 * Options for {@link encodeBsavContainer}.
 */
export interface EncodeBsavOptions {
  readonly payload: Uint8Array;
  readonly payloadKind: BsavPayloadKind;
  readonly compression?: SaveCompression;
  /**
   * When `true` (default), fall back cleanly to `'none'` if `CompressionStream`
   * is unavailable or does not support the requested algorithm in this runtime.
   * Set to `false` to strictly reject with {@link SaveCodecError} (`'unsupported'`).
   */
  readonly fallbackToNoneOnUnsupported?: boolean;
  readonly schemaVersion?: number;
  readonly savedAtMs?: number;
  readonly maxSaveBytes?: number;
}

/**
 * Encoded `BSAV` binary container output returned by {@link encodeBsavContainer}.
 */
export interface EncodedBsavContainer {
  readonly bytes: Uint8Array;
  readonly crc32: number;
  readonly crc32Hex: string;
  /** Effective compression algorithm stored in the `BSAV` header. */
  readonly compression: SaveCompression;
  /** `true` when requested compression was unavailable and cleanly fell back to `'none'`. */
  readonly compressionFallback: boolean;
}

/**
 * Wraps raw payload bytes inside a Bring-compatible 32-byte little-endian
 * `BSAV` binary container with IEEE CRC32 integrity verification and optional
 * `'gzip'` / `'deflate'` compression.
 *
 * When `CompressionStream` is absent in the host runtime and
 * `fallbackToNoneOnUnsupported` is not `false`, falls back cleanly to `'none'`
 * so saves still succeed with full CRC32 verification.
 */
export async function encodeBsavContainer(
  options: EncodeBsavOptions,
): Promise<EncodedBsavContainer> {
  const maxSaveBytes = options.maxSaveBytes ?? DEFAULT_MAX_SAVE_BYTES;
  const payload = options.payload;
  if (payload.byteLength > maxSaveBytes) {
    throw new SaveCodecError(
      'size_limit',
      `Save payload (${payload.byteLength} bytes) exceeds maxSaveBytes (${maxSaveBytes}).`,
    );
  }

  const requestedCompression = options.compression ?? 'none';
  const allowFallback = options.fallbackToNoneOnUnsupported ?? true;
  const schemaVersion = Math.max(0, Math.floor(options.schemaVersion ?? 1)) >>> 0;
  const savedAtMs = Math.floor(options.savedAtMs ?? Date.now());
  const checksum = crc32(payload);

  let effectiveCompression: SaveCompression = requestedCompression;
  let compressed: Uint8Array;

  if (requestedCompression === 'none') {
    compressed = payload;
  } else if (payload.byteLength === 0) {
    compressed = payload;
    if (!isCompressionSupported(requestedCompression) && allowFallback) {
      effectiveCompression = 'none';
    }
  } else if (!isCompressionSupported(requestedCompression) && allowFallback) {
    effectiveCompression = 'none';
    compressed = payload;
  } else {
    try {
      compressed = await compressBytes(payload, requestedCompression);
    } catch (err) {
      if (
        allowFallback &&
        err instanceof SaveCodecError &&
        err.code === 'unsupported'
      ) {
        effectiveCompression = 'none';
        compressed = payload;
      } else {
        throw err;
      }
    }
  }

  const out = new Uint8Array(BSAV_HEADER_BYTES + compressed.byteLength);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);

  view.setUint32(0, BSAV_MAGIC, true);
  view.setUint16(4, BSAV_FORMAT_VERSION, true);
  view.setUint8(6, PAYLOAD_KIND_TO_BYTE[options.payloadKind]);
  view.setUint8(7, COMPRESSION_TO_BYTE[effectiveCompression]);
  view.setUint32(8, schemaVersion, true);
  view.setInt32(12, payload.byteLength, true);
  view.setInt32(16, compressed.byteLength, true);
  view.setUint32(20, checksum, true);
  view.setBigInt64(24, BigInt(savedAtMs), true);

  if (compressed.byteLength > 0) {
    out.set(compressed, BSAV_HEADER_BYTES);
  }

  return {
    bytes: out,
    crc32: checksum,
    crc32Hex: checksum.toString(16).padStart(8, '0'),
    compression: effectiveCompression,
    compressionFallback: effectiveCompression !== requestedCompression,
  };
}

/**
 * Decodes and strictly verifies a `BSAV` binary container:
 * - Magic (`'BSAV'`) & format version
 * - Payload kind & compression mode
 * - Uncompressed & compressed byte bounds vs `maxSaveBytes`
 * - Streaming decompression with zip-bomb cap
 * - Exact IEEE CRC32 checksum verification over uncompressed bytes
 */
export async function decodeBsavContainer(
  bytes: Uint8Array,
  options?: {
    readonly maxSaveBytes?: number;
    readonly expectedKind?: BsavPayloadKind;
  },
): Promise<DecodedBsavContainer> {
  const maxSaveBytes = options?.maxSaveBytes ?? DEFAULT_MAX_SAVE_BYTES;

  if (bytes.byteLength < BSAV_HEADER_BYTES) {
    throw new SaveCodecError('corrupted', 'Save file shorter than 32-byte BSAV header.');
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = view.getUint32(0, true);
  const formatVersion = view.getUint16(4, true);
  if (magic !== BSAV_MAGIC || formatVersion !== BSAV_FORMAT_VERSION) {
    throw new SaveCodecError(
      'corrupted',
      'Invalid BSAV magic or unsupported container format version.',
    );
  }

  const payloadKind = BYTE_TO_PAYLOAD_KIND[view.getUint8(6)];
  if (payloadKind === undefined) {
    throw new SaveCodecError('corrupted', 'Unknown BSAV payload kind.');
  }
  if (options?.expectedKind !== undefined && payloadKind !== options.expectedKind) {
    throw new SaveCodecError(
      'corrupted',
      `Unexpected BSAV payload kind '${payloadKind}' (expected '${options.expectedKind}').`,
    );
  }

  const compression = BYTE_TO_COMPRESSION[view.getUint8(7)];
  if (compression === undefined) {
    throw new SaveCodecError('corrupted', 'Unknown BSAV compression mode.');
  }

  const schemaVersion = view.getUint32(8, true);
  const uncompressedBytes = view.getInt32(12, true);
  const compressedBytes = view.getInt32(16, true);
  const expectedCrc = view.getUint32(20, true);
  const savedAtMs = Number(view.getBigInt64(24, true));

  if (uncompressedBytes < 0 || compressedBytes < 0) {
    throw new SaveCodecError('corrupted', 'Negative BSAV payload size in header.');
  }
  if (uncompressedBytes > maxSaveBytes) {
    throw new SaveCodecError(
      'size_limit',
      `BSAV uncompressed size (${uncompressedBytes}) exceeds maxSaveBytes (${maxSaveBytes}).`,
    );
  }
  if (bytes.byteLength - BSAV_HEADER_BYTES !== compressedBytes) {
    throw new SaveCodecError(
      'corrupted',
      'BSAV compressed byte length does not match container size.',
    );
  }
  if (uncompressedBytes === 0 && compressedBytes !== 0) {
    throw new SaveCodecError(
      'corrupted',
      'BSAV header declares 0 uncompressed bytes with non-zero compressed payload.',
    );
  }
  if (compression === 'none' && compressedBytes !== uncompressedBytes) {
    throw new SaveCodecError(
      'corrupted',
      'Uncompressed BSAV size mismatch between header fields.',
    );
  }

  let payload: Uint8Array;
  if (uncompressedBytes === 0) {
    payload = new Uint8Array(0);
  } else {
    const body = bytes.subarray(BSAV_HEADER_BYTES, BSAV_HEADER_BYTES + compressedBytes);
    payload = await decompressBytes(
      body,
      compression,
      Math.min(maxSaveBytes, uncompressedBytes),
    );
    if (payload.byteLength !== uncompressedBytes) {
      throw new SaveCodecError(
        'corrupted',
        `BSAV decompressed length (${payload.byteLength}) did not match header (${uncompressedBytes}).`,
      );
    }
  }

  const actualCrc = crc32(payload);
  if (actualCrc !== expectedCrc) {
    throw new SaveCodecError(
      'corrupted',
      `BSAV CRC32 checksum mismatch (expected ${expectedCrc.toString(16).padStart(8, '0')}, got ${actualCrc.toString(16).padStart(8, '0')}).`,
    );
  }

  return {
    formatVersion,
    payloadKind,
    compression,
    schemaVersion,
    uncompressedBytes,
    compressedBytes,
    crc32: actualCrc,
    crc32Hex: actualCrc.toString(16).padStart(8, '0'),
    savedAtMs,
    payload,
  };
}

// ============================================================================
// 5. Bring-Style `SaveChunkWriter` & `SaveChunkReader` (16-Byte Chunk Headers)
// ============================================================================

/** Exact byte size of each chunk header: `[u64 chunkId][u16 version][u16 flags][i32 byteLength]`. */
export const SAVE_CHUNK_HEADER_BYTES = 16;

const FNV1A_64_OFFSET = 0xcbf29ce484222325n;
const FNV1A_64_PRIME = 0x100000001b3n;
const UINT64_MASK = 0xffffffffffffffffn;

/**
 * Deterministic 64-bit FNV-1a hash turning a human-readable chunk tag name
 * (e.g. `'tiles'`, `'entities'`, `'meta'`) into a non-zero `uint64` chunk ID.
 */
export function hashChunkId(name: string): bigint {
  const bytes = textEncoder.encode(name);
  let hash = FNV1A_64_OFFSET;
  for (let i = 0; i < bytes.byteLength; i++) {
    hash ^= BigInt(bytes[i]!);
    hash = (hash * FNV1A_64_PRIME) & UINT64_MASK;
  }
  return hash === 0n ? 1n : hash;
}

function resolveChunkId(id: bigint | string): bigint {
  if (typeof id === 'string') {
    return id.length === 0 ? 0n : hashChunkId(id);
  }
  return BigInt.asUintN(64, id);
}

/**
 * Non-owning view over a single versioned binary chunk read by {@link SaveChunkReader}.
 */
export interface SaveChunkView {
  /** 64-bit chunk identifier (`uint64`). */
  readonly id: bigint;
  /** Independent per-chunk schema version (`uint16`). */
  readonly version: number;
  /** Optional per-chunk bit flags (`uint16`). */
  readonly flags: number;
  /** Exact payload byte length. */
  readonly byteLength: number;
  /** Raw payload bytes slice. */
  readonly data: Uint8Array;
  /** Decodes payload bytes as UTF-8 text. */
  asText(): string;
  /** Decodes payload bytes as UTF-8 JSON. */
  asJson<T = unknown>(): T;
  /** Copies payload into a tightly aligned `Float32Array` (or returns empty if misaligned). */
  asFloat32Array(): Float32Array;
  /** Copies payload into a tightly aligned `Int32Array` (or returns empty if misaligned). */
  asInt32Array(): Int32Array;
  /** Copies payload into a tightly aligned `Uint16Array` (or returns empty if misaligned). */
  asUint16Array(): Uint16Array;
}

function createChunkView(
  id: bigint,
  version: number,
  flags: number,
  data: Uint8Array,
): SaveChunkView {
  return {
    id,
    version,
    flags,
    byteLength: data.byteLength,
    data,
    asText(): string {
      return textDecoderLenient.decode(data);
    },
    asJson<T = unknown>(): T {
      return JSON.parse(textDecoder.decode(data)) as T;
    },
    asFloat32Array(): Float32Array {
      if (data.byteLength === 0 || data.byteLength % 4 !== 0) {
        return new Float32Array(0);
      }
      const copy = new Uint8Array(data.byteLength);
      copy.set(data);
      return new Float32Array(copy.buffer);
    },
    asInt32Array(): Int32Array {
      if (data.byteLength === 0 || data.byteLength % 4 !== 0) {
        return new Int32Array(0);
      }
      const copy = new Uint8Array(data.byteLength);
      copy.set(data);
      return new Int32Array(copy.buffer);
    },
    asUint16Array(): Uint16Array {
      if (data.byteLength === 0 || data.byteLength % 2 !== 0) {
        return new Uint16Array(0);
      }
      const copy = new Uint8Array(data.byteLength);
      copy.set(data);
      return new Uint16Array(copy.buffer);
    },
  };
}

/**
 * Growable writer for tagged, independently versioned binary save chunks.
 *
 * Each chunk is written with a 16-byte little-endian header:
 * `[u64 chunkId][u16 version][u16 flags][i32 byteLength]`
 * followed immediately by `byteLength` payload bytes.
 */
export class SaveChunkWriter {
  private buffer: Uint8Array;
  private offset = 0;

  constructor(initialCapacity: number = 4096) {
    const cap = Math.max(64, Math.floor(initialCapacity));
    this.buffer = new Uint8Array(cap);
  }

  /** Total bytes written so far across all chunks. */
  get bytesWritten(): number {
    return this.offset;
  }

  /** Resets the write cursor to `0` for reuse without reallocating. */
  reset(): void {
    this.offset = 0;
  }

  private ensureCapacity(needed: number): void {
    if (needed <= this.buffer.byteLength) {
      return;
    }
    let nextCap = this.buffer.byteLength;
    while (nextCap < needed) {
      nextCap *= 2;
    }
    const next = new Uint8Array(nextCap);
    next.set(this.buffer.subarray(0, this.offset));
    this.buffer = next;
  }

  /**
   * Appends a tagged, versioned raw binary chunk.
   * Returns `false` if `id` resolves to `0n` or `version`/`flags` are out of uint16 range.
   */
  writeChunk(
    id: bigint | string,
    version: number,
    payload: Uint8Array,
    flags: number = 0,
  ): boolean {
    const resolvedId = resolveChunkId(id);
    if (
      resolvedId === 0n ||
      !Number.isInteger(version) ||
      version < 0 ||
      version > 0xffff ||
      !Number.isInteger(flags) ||
      flags < 0 ||
      flags > 0xffff ||
      payload.byteLength > 0x7fffffff
    ) {
      return false;
    }

    const needed = this.offset + SAVE_CHUNK_HEADER_BYTES + payload.byteLength;
    this.ensureCapacity(needed);

    const view = new DataView(
      this.buffer.buffer,
      this.buffer.byteOffset + this.offset,
      SAVE_CHUNK_HEADER_BYTES,
    );
    view.setBigUint64(0, resolvedId, true);
    view.setUint16(8, version, true);
    view.setUint16(10, flags, true);
    view.setInt32(12, payload.byteLength, true);

    if (payload.byteLength > 0) {
      this.buffer.set(payload, this.offset + SAVE_CHUNK_HEADER_BYTES);
    }
    this.offset = needed;
    return true;
  }

  /** Serializes a JSON-compatible value into UTF-8 bytes and appends it as a chunk. */
  writeJsonChunk(
    id: bigint | string,
    version: number,
    value: unknown,
    flags: number = 0,
  ): boolean {
    const serialized = JSON.stringify(value);
    if (serialized === undefined) {
      return false;
    }
    const encoded = textEncoder.encode(serialized);
    return this.writeChunk(id, version, encoded, flags);
  }

  /** Appends a contiguous typed array (`Float32Array`, `Uint16Array`, `Int32Array`, etc.) as a chunk. */
  writeTypedArrayChunk(
    id: bigint | string,
    version: number,
    array: ArrayBufferView,
    flags: number = 0,
  ): boolean {
    const bytes = new Uint8Array(
      array.buffer,
      array.byteOffset,
      array.byteLength,
    );
    return this.writeChunk(id, version, bytes, flags);
  }

  /** Returns a tightly sized copy of all written chunk bytes. */
  toUint8Array(): Uint8Array {
    return this.buffer.slice(0, this.offset);
  }
}

/**
 * Bounds-checked reader for Bring-style chunked binary payloads.
 *
 * Safely skips unknown chunks, treats missing chunks as optional (`find()` returns
 * `null`), and sets `isMalformed = true` on truncated or corrupt headers/lengths
 * without throwing.
 */
export class SaveChunkReader implements Iterable<SaveChunkView> {
  private readonly data: Uint8Array;
  private cursor = 0;
  private malformed = false;

  constructor(data: Uint8Array) {
    this.data = data;
  }

  static from(data: Uint8Array): SaveChunkReader {
    return new SaveChunkReader(data);
  }

  /** `true` if a truncated header or out-of-bounds payload length was encountered. */
  get isMalformed(): boolean {
    return this.malformed;
  }

  /** Current byte read offset within the payload. */
  get position(): number {
    return this.cursor;
  }

  /** Total byte length of the underlying payload. */
  get length(): number {
    return this.data.byteLength;
  }

  /** Rewinds the cursor back to byte `0` and clears the malformed flag. */
  reset(): void {
    this.cursor = 0;
    this.malformed = false;
  }

  /**
   * Advances to the next chunk or returns `null` at EOF (or sets `isMalformed = true`
   * and returns `null` if remaining bytes cannot form a valid chunk).
   */
  next(): SaveChunkView | null {
    if (this.malformed || this.cursor >= this.data.byteLength) {
      return null;
    }

    if (this.cursor > this.data.byteLength - SAVE_CHUNK_HEADER_BYTES) {
      this.malformed = true;
      return null;
    }

    const view = new DataView(
      this.data.buffer,
      this.data.byteOffset + this.cursor,
      SAVE_CHUNK_HEADER_BYTES,
    );
    const id = view.getBigUint64(0, true);
    const version = view.getUint16(8, true);
    const flags = view.getUint16(10, true);
    const byteLength = view.getInt32(12, true);

    const dataStart = this.cursor + SAVE_CHUNK_HEADER_BYTES;
    if (
      id === 0n ||
      byteLength < 0 ||
      byteLength > this.data.byteLength - dataStart
    ) {
      this.malformed = true;
      return null;
    }

    const slice = this.data.subarray(dataStart, dataStart + byteLength);
    this.cursor = dataStart + byteLength;
    return createChunkView(id, version, flags, slice);
  }

  /**
   * Scans the payload from byte `0` for a chunk matching `id` (accepting either
   * a `bigint` chunk ID or string tag hashed via {@link hashChunkId}).
   *
   * Unknown chunks are skipped cleanly, missing chunks return `null`, and the
   * reader's own cursor is left untouched.
   */
  find(id: bigint | string): SaveChunkView | null {
    const targetId = resolveChunkId(id);
    if (targetId === 0n) {
      return null;
    }
    const scan = new SaveChunkReader(this.data);
    let chunk = scan.next();
    while (chunk !== null) {
      if (chunk.id === targetId) {
        return chunk;
      }
      chunk = scan.next();
    }
    if (scan.isMalformed) {
      this.malformed = true;
    }
    return null;
  }

  /**
   * Scans the entire payload from byte `0` to verify that every chunk header and
   * length is strictly within bounds.
   */
  validateAll(): boolean {
    const scan = new SaveChunkReader(this.data);
    while (scan.next() !== null) {
      // advance through every chunk
    }
    if (scan.isMalformed) {
      this.malformed = true;
      return false;
    }
    return scan.position === this.data.byteLength;
  }

  /** Reads all chunks from byte `0` into an array without modifying this reader's cursor. */
  entries(): readonly SaveChunkView[] {
    const scan = new SaveChunkReader(this.data);
    const list: SaveChunkView[] = [];
    let chunk = scan.next();
    while (chunk !== null) {
      list.push(chunk);
      chunk = scan.next();
    }
    if (scan.isMalformed) {
      this.malformed = true;
    }
    return list;
  }

  [Symbol.iterator](): Iterator<SaveChunkView> {
    const scan = new SaveChunkReader(this.data);
    return {
      next: (): IteratorResult<SaveChunkView> => {
        const value = scan.next();
        if (value === null) {
          if (scan.isMalformed) {
            this.malformed = true;
          }
          return { done: true, value: undefined };
        }
        return { done: false, value };
      },
    };
  }
}
