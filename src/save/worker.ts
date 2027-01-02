import {
  DEFAULT_MAX_SAVE_BYTES,
  SaveCodecError,
  base64ToBytes,
  bytesToBase64,
  crc32 as mainCrc32,
  decodeBsavContainer,
  encodeBsavContainer,
  type BsavPayloadKind,
  type DecodedBsavContainer,
  type EncodeBsavOptions,
  type EncodedBsavContainer,
  type SaveCodecErrorCode,
  type SaveCompression,
} from './codec';

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: true });

/**
 * Minimal structural Web Worker contract accepted by {@link SaveWorkerOptions.workerFactory}.
 */
export interface SaveWorkerLike {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  terminate(): void;
  onmessage: ((event: { readonly data: unknown }) => void) | null;
  onerror: ((event: { readonly message?: string; readonly error?: unknown }) => void) | null;
}

/** Factory creating a background worker from an inline Blob URL (injectable for Vitest). */
export type SaveWorkerFactory = (blobUrl: string) => SaveWorkerLike;

/** Configuration options for {@link createWorkerSaveCodec}. */
export interface SaveWorkerOptions {
  /**
   * Enable inline Blob Web Worker offloading when supported by the runtime.
   * Defaults to `true` (automatically falls back to main-thread `codec.ts` in
   * Node/Vitest or strict-CSP environments).
   */
  readonly enabled?: boolean;
  /** Optional injectable worker constructor for deterministic Vitest testing. */
  readonly workerFactory?: SaveWorkerFactory;
}

/** Options for {@link SaveWorkerClient.encodeBsavJson}. */
export interface EncodeBsavJsonWorkerOptions {
  readonly compression?: SaveCompression;
  readonly fallbackToNoneOnUnsupported?: boolean;
  readonly schemaVersion?: number;
  readonly savedAtMs?: number;
  readonly maxSaveBytes?: number;
}

/** Decoded metadata + parsed JSON object returned by {@link SaveWorkerClient.decodeBsavJson}. */
export interface DecodedBsavJsonResult {
  readonly formatVersion: number;
  readonly payloadKind: BsavPayloadKind;
  readonly compression: SaveCompression;
  readonly schemaVersion: number;
  readonly uncompressedBytes: number;
  readonly compressedBytes: number;
  readonly crc32: number;
  readonly crc32Hex: string;
  readonly savedAtMs: number;
  readonly value: unknown;
}

/**
 * Off-main-thread save codec client running JSON stringify/parse, UTF-8 encoding,
 * IEEE CRC32, Web Streams compression/decompression, `BSAV` framing, and Base64
 * encoding inside an inline Blob Web Worker (with transparent main-thread fallback).
 */
export interface SaveWorkerClient {
  /** `true` when requests are currently offloaded to a live background Web Worker. */
  readonly isUsingWorker: boolean;
  /** `true` after `dispose()` has been called. */
  readonly isDisposed: boolean;

  /** Serialize `value` to JSON + compute UTF-8 byte length off-thread, enforcing `maxSaveBytes`. */
  encodeJson(
    value: unknown,
    options?: { readonly pretty?: boolean; readonly maxSaveBytes?: number },
  ): Promise<{ readonly json: string; readonly byteLength: number }>;

  /** Measure UTF-8 byte length + `JSON.parse` off-thread, enforcing `maxSaveBytes`. */
  decodeJson(
    rawText: string,
    options?: { readonly maxSaveBytes?: number },
  ): Promise<{ readonly value: unknown; readonly byteLength: number }>;

  /** Decode UTF-8 JSON bytes + `JSON.parse` off-thread, enforcing `maxSaveBytes`. */
  decodeUtf8Json(
    bytes: Uint8Array,
    options?: { readonly maxSaveBytes?: number; readonly transferInput?: boolean },
  ): Promise<{ readonly value: unknown; readonly byteLength: number }>;

  /** Encode binary bytes into a CRC32-verified `BSAV` container off-thread (zero-copy output transfer). */
  encodeBsav(
    options: EncodeBsavOptions & { readonly transferInput?: boolean },
  ): Promise<EncodedBsavContainer>;

  /** Serialize JSON + encode into a CRC32-verified `BSAV` container in a single off-thread round-trip. */
  encodeBsavJson(
    value: unknown,
    options?: EncodeBsavJsonWorkerOptions,
  ): Promise<EncodedBsavContainer>;

  /** Decode + decompress + CRC32-verify a `BSAV` container off-thread (zero-copy payload transfer). */
  decodeBsav(
    bytes: Uint8Array,
    options?: {
      readonly maxSaveBytes?: number;
      readonly expectedKind?: BsavPayloadKind;
      readonly transferInput?: boolean;
    },
  ): Promise<DecodedBsavContainer>;

  /** Decode + decompress + CRC32-verify + UTF-8 decode + `JSON.parse` a JSON `BSAV` container off-thread. */
  decodeBsavJson(
    bytes: Uint8Array,
    options?: {
      readonly maxSaveBytes?: number;
      readonly transferInput?: boolean;
    },
  ): Promise<DecodedBsavJsonResult>;

  /** Compute IEEE 802.3 CRC32 off-thread. */
  crc32(
    bytes: Uint8Array,
    options?: { readonly transferInput?: boolean },
  ): Promise<{ readonly crc32: number; readonly crc32Hex: string }>;

  /** Base64-encode binary bytes off-thread. */
  bytesToBase64(
    bytes: Uint8Array,
    options?: { readonly transferInput?: boolean },
  ): Promise<string>;

  /** Strictly Base64-decode string into `Uint8Array` off-thread (zero-copy transfer). */
  base64ToBytes(base64: string): Promise<Uint8Array>;

  /** Terminate the background Web Worker and revoke its Blob URL cleanly. */
  dispose(): void;
}

/**
 * Self-contained zero-dependency inline Blob Web Worker source for `brought/save`.
 *
 * Works identically under Electron `brought://`, Vite 8 `base: './'`, and static Web
 * subpath hosts without requiring any external worker asset URL resolution.
 */
export const SAVE_WORKER_SCRIPT = `'use strict';
(function () {
  var textEncoder = new TextEncoder();
  var textDecoder = new TextDecoder('utf-8', { fatal: true });

  var BSAV_MAGIC = 0x56415342;
  var BSAV_FORMAT_VERSION = 1;
  var BSAV_HEADER_BYTES = 32;
  var DEFAULT_MAX_SAVE_BYTES = 64 * 1024 * 1024;

  var PAYLOAD_KIND_TO_BYTE = { json: 1, binary: 2, chunked: 3 };
  var BYTE_TO_PAYLOAD_KIND = { 1: 'json', 2: 'binary', 3: 'chunked' };
  var COMPRESSION_TO_BYTE = { none: 0, gzip: 1, deflate: 2 };
  var BYTE_TO_COMPRESSION = { 0: 'none', 1: 'gzip', 2: 'deflate' };

  var CRC32_POLY = 0xedb88320;
  var CRC32_TABLE = new Uint32Array(256);
  for (var i = 0; i < 256; i++) {
    var c = i;
    for (var bit = 0; bit < 8; bit++) {
      c = (c & 1) !== 0 ? (CRC32_POLY ^ (c >>> 1)) >>> 0 : c >>> 1;
    }
    CRC32_TABLE[i] = c >>> 0;
  }

  var BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  var BASE64_DECODE = new Int16Array(128).fill(-1);
  for (var bi = 0; bi < BASE64_ALPHABET.length; bi++) {
    BASE64_DECODE[BASE64_ALPHABET.charCodeAt(bi)] = bi;
  }

  function makeCodecError(code, message) {
    var err = new Error(message);
    err.code = code;
    err.isSaveCodecError = true;
    return err;
  }

  function crc32(bytes) {
    var crc = 0xffffffff;
    for (var idx = 0; idx < bytes.byteLength; idx++) {
      crc = (CRC32_TABLE[(crc ^ bytes[idx]) & 0xff] ^ (crc >>> 8)) >>> 0;
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  function bytesToBase64(bytes) {
    var len = bytes.byteLength;
    if (len === 0) return '';
    var chunks = [];
    var chunkSize = 12288;
    for (var offset = 0; offset < len; offset += chunkSize) {
      var end = Math.min(offset + chunkSize, len);
      var str = '';
      for (var j = offset; j < end; j += 3) {
        var b0 = bytes[j];
        var has1 = j + 1 < end;
        var has2 = j + 2 < end;
        var b1 = has1 ? bytes[j + 1] : 0;
        var b2 = has2 ? bytes[j + 2] : 0;
        var triple = (b0 << 16) | (b1 << 8) | b2;
        str += BASE64_ALPHABET[(triple >>> 18) & 0x3f];
        str += BASE64_ALPHABET[(triple >>> 12) & 0x3f];
        str += has1 ? BASE64_ALPHABET[(triple >>> 6) & 0x3f] : '=';
        str += has2 ? BASE64_ALPHABET[triple & 0x3f] : '=';
      }
      chunks.push(str);
    }
    return chunks.join('');
  }

  function base64ToBytes(base64) {
    var clean = String(base64).replace(/\\s+/g, '');
    if (clean.length === 0) return new Uint8Array(0);
    if ((clean.length & 3) !== 0) {
      throw makeCodecError('corrupted', 'Invalid base64 payload length.');
    }
    var padding = 0;
    if (clean.endsWith('==')) padding = 2;
    else if (clean.endsWith('=')) padding = 1;
    var outLen = (clean.length / 4) * 3 - padding;
    var out = new Uint8Array(outLen);
    var outPos = 0;
    for (var j = 0; j < clean.length; j += 4) {
      var c0 = clean.charCodeAt(j);
      var c1 = clean.charCodeAt(j + 1);
      var c2 = clean.charCodeAt(j + 2);
      var c3 = clean.charCodeAt(j + 3);
      var isLast = j + 4 === clean.length;
      var v0 = c0 < 128 ? BASE64_DECODE[c0] : -1;
      var v1 = c1 < 128 ? BASE64_DECODE[c1] : -1;
      var v2 = isLast && padding === 2 && c2 === 61 ? 0 : c2 < 128 ? BASE64_DECODE[c2] : -1;
      var v3 = isLast && padding >= 1 && c3 === 61 ? 0 : c3 < 128 ? BASE64_DECODE[c3] : -1;
      if (v0 < 0 || v1 < 0 || v2 < 0 || v3 < 0) {
        throw makeCodecError('corrupted', 'Invalid base64 character encountered.');
      }
      var triple = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
      out[outPos++] = (triple >>> 16) & 0xff;
      if (outPos < outLen) out[outPos++] = (triple >>> 8) & 0xff;
      if (outPos < outLen) out[outPos++] = triple & 0xff;
    }
    return out;
  }

  function concatUint8Arrays(chunks, totalBytes) {
    var result = new Uint8Array(totalBytes);
    var offset = 0;
    for (var k = 0; k < chunks.length; k++) {
      result.set(chunks[k], offset);
      offset += chunks[k].byteLength;
    }
    return result;
  }

  function toArrayBufferUint8Array(bytes) {
    var copy = new Uint8Array(new ArrayBuffer(bytes.byteLength));
    copy.set(bytes);
    return copy;
  }

  function isCompressionSupported(mode) {
    if (mode === 'none') return true;
    return typeof CompressionStream === 'function';
  }

  async function compressBytes(bytes, mode) {
    if (mode === 'none') return new Uint8Array(bytes);
    if (typeof CompressionStream !== 'function') {
      throw makeCodecError('unsupported', "CompressionStream is unavailable for '" + mode + "'.");
    }
    var stream;
    try {
      stream = new CompressionStream(mode);
    } catch (err) {
      throw makeCodecError(
        'unsupported',
        "CompressionStream does not support '" + mode + "': " + (err && err.message ? err.message : String(err))
      );
    }
    var writer = stream.writable.getWriter();
    var reader = stream.readable.getReader();
    var writePromise = (async function () {
      if (bytes.byteLength > 0) {
        await writer.write(toArrayBufferUint8Array(bytes));
      }
      await writer.close();
    })();
    var readPromise = (async function () {
      var chunks = [];
      var total = 0;
      while (true) {
        var step = await reader.read();
        if (step.done) break;
        if (step.value !== undefined && step.value.byteLength > 0) {
          chunks.push(step.value);
          total += step.value.byteLength;
        }
      }
      return concatUint8Arrays(chunks, total);
    })();
    var res = await Promise.all([writePromise, readPromise]);
    return res[1];
  }

  async function decompressBytes(bytes, mode, maxUncompressedBytes) {
    var limit = Math.max(0, Math.floor(maxUncompressedBytes));
    if (mode === 'none') {
      if (bytes.byteLength > limit) {
        throw makeCodecError('size_limit', 'Payload length ' + bytes.byteLength + ' exceeds maxUncompressedBytes (' + limit + ').');
      }
      return new Uint8Array(bytes);
    }
    if (typeof DecompressionStream !== 'function') {
      throw makeCodecError('unsupported', "DecompressionStream is unavailable for '" + mode + "'.");
    }
    var stream;
    try {
      stream = new DecompressionStream(mode);
    } catch (err) {
      throw makeCodecError(
        'unsupported',
        "DecompressionStream does not support '" + mode + "': " + (err && err.message ? err.message : String(err))
      );
    }
    var writer = stream.writable.getWriter();
    var reader = stream.readable.getReader();
    var abortedForSize = false;
    var writePromise = (async function () {
      try {
        if (bytes.byteLength > 0) {
          await writer.write(toArrayBufferUint8Array(bytes));
        }
        await writer.close();
      } catch (err) {
        if (abortedForSize) return;
        throw err;
      }
    })();
    var readPromise = (async function () {
      var chunks = [];
      var total = 0;
      while (true) {
        var step = await reader.read();
        if (step.done) break;
        if (step.value !== undefined && step.value.byteLength > 0) {
          total += step.value.byteLength;
          if (total > limit) {
            abortedForSize = true;
            await reader.cancel('maxUncompressedBytes exceeded').catch(function () {});
            await writer.abort('maxUncompressedBytes exceeded').catch(function () {});
            throw makeCodecError('size_limit', 'Decompressed payload exceeded maxUncompressedBytes (' + limit + ').');
          }
          chunks.push(step.value);
        }
      }
      return concatUint8Arrays(chunks, total);
    })();
    writePromise.catch(function () {});
    try {
      var out = await Promise.all([readPromise, writePromise]);
      return out[0];
    } catch (err) {
      if (err && err.isSaveCodecError) throw err;
      throw makeCodecError(
        'corrupted',
        "Failed to decompress '" + mode + "' payload: " + (err && err.message ? err.message : String(err))
      );
    }
  }

  async function encodeBsav(opts) {
    var maxSaveBytes = opts.maxSaveBytes !== undefined ? opts.maxSaveBytes : DEFAULT_MAX_SAVE_BYTES;
    var payload = opts.payload;
    if (payload.byteLength > maxSaveBytes) {
      throw makeCodecError('size_limit', 'Save payload (' + payload.byteLength + ' bytes) exceeds maxSaveBytes (' + maxSaveBytes + ').');
    }
    var requestedCompression = opts.compression || 'none';
    var allowFallback = opts.fallbackToNoneOnUnsupported !== false;
    var schemaVersion = Math.max(0, Math.floor(opts.schemaVersion !== undefined ? opts.schemaVersion : 1)) >>> 0;
    var savedAtMs = Math.floor(opts.savedAtMs !== undefined ? opts.savedAtMs : Date.now());
    var checksum = crc32(payload);
    var effectiveCompression = requestedCompression;
    var compressed;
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
        if (allowFallback && err && err.code === 'unsupported') {
          effectiveCompression = 'none';
          compressed = payload;
        } else {
          throw err;
        }
      }
    }
    var out = new Uint8Array(BSAV_HEADER_BYTES + compressed.byteLength);
    var view = new DataView(out.buffer, out.byteOffset, out.byteLength);
    view.setUint32(0, BSAV_MAGIC, true);
    view.setUint16(4, BSAV_FORMAT_VERSION, true);
    view.setUint8(6, PAYLOAD_KIND_TO_BYTE[opts.payloadKind]);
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

  async function decodeBsav(bytes, opts) {
    var maxSaveBytes = opts && opts.maxSaveBytes !== undefined ? opts.maxSaveBytes : DEFAULT_MAX_SAVE_BYTES;
    if (bytes.byteLength < BSAV_HEADER_BYTES) {
      throw makeCodecError('corrupted', 'Save file shorter than 32-byte BSAV header.');
    }
    var view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    var magic = view.getUint32(0, true);
    var formatVersion = view.getUint16(4, true);
    if (magic !== BSAV_MAGIC || formatVersion !== BSAV_FORMAT_VERSION) {
      throw makeCodecError('corrupted', 'Invalid BSAV magic or unsupported container format version.');
    }
    var payloadKind = BYTE_TO_PAYLOAD_KIND[view.getUint8(6)];
    if (payloadKind === undefined) {
      throw makeCodecError('corrupted', 'Unknown BSAV payload kind.');
    }
    if (opts && opts.expectedKind !== undefined && payloadKind !== opts.expectedKind) {
      throw makeCodecError('corrupted', "Unexpected BSAV payload kind '" + payloadKind + "' (expected '" + opts.expectedKind + "').");
    }
    var compression = BYTE_TO_COMPRESSION[view.getUint8(7)];
    if (compression === undefined) {
      throw makeCodecError('corrupted', 'Unknown BSAV compression mode.');
    }
    var schemaVersion = view.getUint32(8, true);
    var uncompressedBytes = view.getInt32(12, true);
    var compressedBytes = view.getInt32(16, true);
    var expectedCrc = view.getUint32(20, true);
    var savedAtMs = Number(view.getBigInt64(24, true));
    if (uncompressedBytes < 0 || compressedBytes < 0) {
      throw makeCodecError('corrupted', 'Negative BSAV payload size in header.');
    }
    if (uncompressedBytes > maxSaveBytes) {
      throw makeCodecError('size_limit', 'BSAV uncompressed size (' + uncompressedBytes + ') exceeds maxSaveBytes (' + maxSaveBytes + ').');
    }
    if (bytes.byteLength - BSAV_HEADER_BYTES !== compressedBytes) {
      throw makeCodecError('corrupted', 'BSAV compressed byte length does not match container size.');
    }
    if (uncompressedBytes === 0 && compressedBytes !== 0) {
      throw makeCodecError('corrupted', 'BSAV header declares 0 uncompressed bytes with non-zero compressed payload.');
    }
    if (compression === 'none' && compressedBytes !== uncompressedBytes) {
      throw makeCodecError('corrupted', 'Uncompressed BSAV size mismatch between header fields.');
    }
    var payload;
    if (uncompressedBytes === 0) {
      payload = new Uint8Array(0);
    } else {
      var body = bytes.subarray(BSAV_HEADER_BYTES, BSAV_HEADER_BYTES + compressedBytes);
      payload = await decompressBytes(body, compression, Math.min(maxSaveBytes, uncompressedBytes));
      if (payload.byteLength !== uncompressedBytes) {
        throw makeCodecError('corrupted', 'BSAV decompressed length (' + payload.byteLength + ') did not match header (' + uncompressedBytes + ').');
      }
    }
    var actualCrc = crc32(payload);
    if (actualCrc !== expectedCrc) {
      throw makeCodecError(
        'corrupted',
        'BSAV CRC32 checksum mismatch (expected ' + expectedCrc.toString(16).padStart(8, '0') + ', got ' + actualCrc.toString(16).padStart(8, '0') + ').'
      );
    }
    return {
      formatVersion: formatVersion,
      payloadKind: payloadKind,
      compression: compression,
      schemaVersion: schemaVersion,
      uncompressedBytes: uncompressedBytes,
      compressedBytes: compressedBytes,
      crc32: actualCrc,
      crc32Hex: actualCrc.toString(16).padStart(8, '0'),
      savedAtMs: savedAtMs,
      payload: payload,
    };
  }

  self.onmessage = async function (event) {
    var msg = event && event.data;
    if (!msg || typeof msg.id !== 'number') return;
    var id = msg.id;
    try {
      switch (msg.op) {
        case 'encodeJson': {
          var maxBytes = msg.maxSaveBytes !== undefined ? msg.maxSaveBytes : DEFAULT_MAX_SAVE_BYTES;
          var json;
          try {
            json = msg.pretty === false ? JSON.stringify(msg.value) : JSON.stringify(msg.value, null, 2);
          } catch (err) {
            throw makeCodecError('validation_failed', err && err.message ? err.message : String(err));
          }
          if (typeof json !== 'string') {
            throw makeCodecError('validation_failed', 'Value is not JSON serializable.');
          }
          var encodedLen = textEncoder.encode(json).byteLength;
          if (encodedLen > maxBytes) {
            throw makeCodecError('size_limit', 'JSON payload (' + encodedLen + ' bytes) exceeds maxSaveBytes (' + maxBytes + ').');
          }
          self.postMessage({ id: id, ok: true, result: { json: json, byteLength: encodedLen } });
          return;
        }
        case 'decodeJson': {
          var maxDecBytes = msg.maxSaveBytes !== undefined ? msg.maxSaveBytes : DEFAULT_MAX_SAVE_BYTES;
          var rawText = String(msg.rawText);
          var rawLen = textEncoder.encode(rawText).byteLength;
          if (rawLen > maxDecBytes) {
            throw makeCodecError('size_limit', 'JSON payload (' + rawLen + ' bytes) exceeds maxSaveBytes (' + maxDecBytes + ').');
          }
          var parsed;
          try {
            parsed = JSON.parse(rawText);
          } catch (err) {
            throw makeCodecError('corrupted', 'Invalid JSON: ' + (err && err.message ? err.message : String(err)));
          }
          self.postMessage({ id: id, ok: true, result: { value: parsed, byteLength: rawLen } });
          return;
        }
        case 'decodeUtf8Json': {
          var maxUtf8Bytes = msg.maxSaveBytes !== undefined ? msg.maxSaveBytes : DEFAULT_MAX_SAVE_BYTES;
          var uBytes = msg.bytes instanceof Uint8Array ? msg.bytes : new Uint8Array(msg.bytes);
          if (uBytes.byteLength > maxUtf8Bytes) {
            throw makeCodecError('size_limit', 'Payload (' + uBytes.byteLength + ' bytes) exceeds maxSaveBytes (' + maxUtf8Bytes + ').');
          }
          var decodedText;
          try {
            decodedText = textDecoder.decode(uBytes);
          } catch (err) {
            throw makeCodecError('corrupted', 'Corrupted UTF-8 bytes.');
          }
          var parsedUtf8;
          try {
            parsedUtf8 = JSON.parse(decodedText);
          } catch (err) {
            throw makeCodecError('corrupted', 'Invalid JSON: ' + (err && err.message ? err.message : String(err)));
          }
          self.postMessage({ id: id, ok: true, result: { value: parsedUtf8, byteLength: uBytes.byteLength } });
          return;
        }
        case 'encodeBsav': {
          var inBytes = msg.payload instanceof Uint8Array ? msg.payload : new Uint8Array(msg.payload);
          var enc = await encodeBsav({
            payload: inBytes,
            payloadKind: msg.payloadKind,
            compression: msg.compression,
            fallbackToNoneOnUnsupported: msg.fallbackToNoneOnUnsupported,
            schemaVersion: msg.schemaVersion,
            savedAtMs: msg.savedAtMs,
            maxSaveBytes: msg.maxSaveBytes,
          });
          self.postMessage({ id: id, ok: true, result: enc }, [enc.bytes.buffer]);
          return;
        }
        case 'encodeBsavJson': {
          var jsonStr;
          try {
            jsonStr = JSON.stringify(msg.value);
          } catch (err) {
            throw makeCodecError('validation_failed', err && err.message ? err.message : String(err));
          }
          if (typeof jsonStr !== 'string') {
            throw makeCodecError('validation_failed', 'Value is not JSON serializable.');
          }
          var jsonBytes = textEncoder.encode(jsonStr);
          var encJson = await encodeBsav({
            payload: jsonBytes,
            payloadKind: 'json',
            compression: msg.compression,
            fallbackToNoneOnUnsupported: msg.fallbackToNoneOnUnsupported,
            schemaVersion: msg.schemaVersion,
            savedAtMs: msg.savedAtMs,
            maxSaveBytes: msg.maxSaveBytes,
          });
          self.postMessage({ id: id, ok: true, result: encJson }, [encJson.bytes.buffer]);
          return;
        }
        case 'decodeBsav': {
          var decIn = msg.bytes instanceof Uint8Array ? msg.bytes : new Uint8Array(msg.bytes);
          var dec = await decodeBsav(decIn, {
            maxSaveBytes: msg.maxSaveBytes,
            expectedKind: msg.expectedKind,
          });
          var transferList = dec.payload.byteOffset === 0 && dec.payload.byteLength === dec.payload.buffer.byteLength
            ? [dec.payload.buffer]
            : [];
          self.postMessage({ id: id, ok: true, result: dec }, transferList);
          return;
        }
        case 'decodeBsavJson': {
          var decJsonIn = msg.bytes instanceof Uint8Array ? msg.bytes : new Uint8Array(msg.bytes);
          var decContainer = await decodeBsav(decJsonIn, {
            maxSaveBytes: msg.maxSaveBytes,
            expectedKind: 'json',
          });
          var decStr;
          try {
            decStr = textDecoder.decode(decContainer.payload);
          } catch (err) {
            throw makeCodecError('corrupted', 'Corrupted UTF-8 payload in BSAV JSON container.');
          }
          var decObj;
          try {
            decObj = JSON.parse(decStr);
          } catch (err) {
            throw makeCodecError('corrupted', 'Corrupt JSON in BSAV container: ' + (err && err.message ? err.message : String(err)));
          }
          self.postMessage({
            id: id,
            ok: true,
            result: {
              formatVersion: decContainer.formatVersion,
              payloadKind: decContainer.payloadKind,
              compression: decContainer.compression,
              schemaVersion: decContainer.schemaVersion,
              uncompressedBytes: decContainer.uncompressedBytes,
              compressedBytes: decContainer.compressedBytes,
              crc32: decContainer.crc32,
              crc32Hex: decContainer.crc32Hex,
              savedAtMs: decContainer.savedAtMs,
              value: decObj,
            },
          });
          return;
        }
        case 'crc32': {
          var crcBytes = msg.bytes instanceof Uint8Array ? msg.bytes : new Uint8Array(msg.bytes);
          var sum = crc32(crcBytes);
          self.postMessage({ id: id, ok: true, result: { crc32: sum, crc32Hex: sum.toString(16).padStart(8, '0') } });
          return;
        }
        case 'bytesToBase64': {
          var b64In = msg.bytes instanceof Uint8Array ? msg.bytes : new Uint8Array(msg.bytes);
          self.postMessage({ id: id, ok: true, result: bytesToBase64(b64In) });
          return;
        }
        case 'base64ToBytes': {
          var b64Out = base64ToBytes(msg.base64);
          self.postMessage({ id: id, ok: true, result: b64Out }, [b64Out.buffer]);
          return;
        }
        default:
          throw makeCodecError('unsupported', 'Unknown save worker op: ' + String(msg.op));
      }
    } catch (err) {
      self.postMessage({
        id: id,
        ok: false,
        errorCode: err && err.isSaveCodecError ? err.code : 'error',
        message: err && err.message ? String(err.message) : String(err),
      });
    }
  };
})();
`;

function isCodecErrorCode(code: unknown): code is SaveCodecErrorCode {
  return code === 'corrupted' || code === 'size_limit' || code === 'unsupported';
}

function reconstructWorkerError(errorCode: unknown, message: string): Error {
  if (isCodecErrorCode(errorCode)) {
    return new SaveCodecError(errorCode, message);
  }
  const err = new Error(message) as Error & { code?: string };
  if (typeof errorCode === 'string' && errorCode !== 'error') {
    err.code = errorCode;
  }
  return err;
}

function prepareInputBytes(
  bytes: Uint8Array,
  transferInput: boolean | undefined,
): { readonly view: Uint8Array; readonly transfer: Transferable[] } {
  if (
    transferInput === true &&
    bytes.byteOffset === 0 &&
    bytes.byteLength === bytes.buffer.byteLength &&
    bytes.buffer instanceof ArrayBuffer
  ) {
    return { view: bytes, transfer: [bytes.buffer] };
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return { view: copy, transfer: [copy.buffer] };
}

function createValidationFailedError(message: string): Error & { code: 'validation_failed' } {
  const err = new Error(message) as Error & { code: 'validation_failed' };
  err.code = 'validation_failed';
  return err;
}

async function mainThreadEncodeJson(
  value: unknown,
  options?: { readonly pretty?: boolean; readonly maxSaveBytes?: number },
): Promise<{ readonly json: string; readonly byteLength: number }> {
  const maxSaveBytes = options?.maxSaveBytes ?? DEFAULT_MAX_SAVE_BYTES;
  let json: string;
  try {
    const raw =
      options?.pretty === false
        ? JSON.stringify(value)
        : JSON.stringify(value, null, 2);
    if (typeof raw !== 'string') {
      throw new Error('Value is not JSON serializable.');
    }
    json = raw;
  } catch (err) {
    throw createValidationFailedError(
      err instanceof Error ? err.message : String(err),
    );
  }
  const byteLength = textEncoder.encode(json).byteLength;
  if (byteLength > maxSaveBytes) {
    throw new SaveCodecError(
      'size_limit',
      `JSON payload (${byteLength} bytes) exceeds maxSaveBytes (${maxSaveBytes}).`,
    );
  }
  return { json, byteLength };
}

async function mainThreadDecodeJson(
  rawText: string,
  options?: { readonly maxSaveBytes?: number },
): Promise<{ readonly value: unknown; readonly byteLength: number }> {
  const maxSaveBytes = options?.maxSaveBytes ?? DEFAULT_MAX_SAVE_BYTES;
  const byteLength = textEncoder.encode(rawText).byteLength;
  if (byteLength > maxSaveBytes) {
    throw new SaveCodecError(
      'size_limit',
      `JSON payload (${byteLength} bytes) exceeds maxSaveBytes (${maxSaveBytes}).`,
    );
  }
  try {
    return { value: JSON.parse(rawText), byteLength };
  } catch (err) {
    throw new SaveCodecError(
      'corrupted',
      `Invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

async function mainThreadDecodeUtf8Json(
  bytes: Uint8Array,
  options?: { readonly maxSaveBytes?: number },
): Promise<{ readonly value: unknown; readonly byteLength: number }> {
  const maxSaveBytes = options?.maxSaveBytes ?? DEFAULT_MAX_SAVE_BYTES;
  if (bytes.byteLength > maxSaveBytes) {
    throw new SaveCodecError(
      'size_limit',
      `Payload (${bytes.byteLength} bytes) exceeds maxSaveBytes (${maxSaveBytes}).`,
    );
  }
  let rawText: string;
  try {
    rawText = textDecoder.decode(bytes);
  } catch {
    throw new SaveCodecError('corrupted', 'Corrupted UTF-8 bytes.');
  }
  try {
    return { value: JSON.parse(rawText), byteLength: bytes.byteLength };
  } catch (err) {
    throw new SaveCodecError(
      'corrupted',
      `Invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

async function mainThreadEncodeBsavJson(
  value: unknown,
  options?: EncodeBsavJsonWorkerOptions,
): Promise<EncodedBsavContainer> {
  let jsonStr: string;
  try {
    const raw = JSON.stringify(value);
    if (typeof raw !== 'string') {
      throw new Error('Value is not JSON serializable.');
    }
    jsonStr = raw;
  } catch (err) {
    throw createValidationFailedError(
      err instanceof Error ? err.message : String(err),
    );
  }
  return encodeBsavContainer({
    payload: textEncoder.encode(jsonStr),
    payloadKind: 'json',
    compression: options?.compression,
    fallbackToNoneOnUnsupported: options?.fallbackToNoneOnUnsupported,
    schemaVersion: options?.schemaVersion,
    savedAtMs: options?.savedAtMs,
    maxSaveBytes: options?.maxSaveBytes,
  });
}

async function mainThreadDecodeBsavJson(
  bytes: Uint8Array,
  options?: { readonly maxSaveBytes?: number },
): Promise<DecodedBsavJsonResult> {
  const decoded = await decodeBsavContainer(bytes, {
    maxSaveBytes: options?.maxSaveBytes,
    expectedKind: 'json',
  });
  let jsonText: string;
  try {
    jsonText = textDecoder.decode(decoded.payload);
  } catch {
    throw new SaveCodecError(
      'corrupted',
      'Corrupted UTF-8 payload in BSAV JSON container.',
    );
  }
  let value: unknown;
  try {
    value = JSON.parse(jsonText);
  } catch (err) {
    throw new SaveCodecError(
      'corrupted',
      `Corrupt JSON in BSAV container: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  return {
    formatVersion: decoded.formatVersion,
    payloadKind: decoded.payloadKind,
    compression: decoded.compression,
    schemaVersion: decoded.schemaVersion,
    uncompressedBytes: decoded.uncompressedBytes,
    compressedBytes: decoded.compressedBytes,
    crc32: decoded.crc32,
    crc32Hex: decoded.crc32Hex,
    savedAtMs: decoded.savedAtMs,
    value,
  };
}

interface PendingRequest {
  readonly resolve: (value: unknown) => void;
  readonly reject: (reason: unknown) => void;
  readonly fallback: () => Promise<unknown>;
}

function trySpawnSaveWorker(options: SaveWorkerOptions): {
  readonly worker: SaveWorkerLike | null;
  readonly blobUrl: string | null;
} {
  if (options.enabled === false) {
    return { worker: null, blobUrl: null };
  }

  const g = globalThis as {
    readonly Worker?: new (url: string) => SaveWorkerLike;
    readonly Blob?: typeof Blob;
    readonly URL?: {
      createObjectURL?(blob: Blob): string;
      revokeObjectURL?(url: string): void;
    };
  };

  if (options.workerFactory !== undefined) {
    let blobUrl = 'blob:brought-save-worker';
    if (
      typeof g.Blob === 'function' &&
      typeof g.URL?.createObjectURL === 'function'
    ) {
      try {
        blobUrl = g.URL.createObjectURL(
          new g.Blob([SAVE_WORKER_SCRIPT], { type: 'text/javascript' }),
        );
      } catch {
        blobUrl = 'blob:brought-save-worker';
      }
    }
    try {
      return { worker: options.workerFactory(blobUrl), blobUrl };
    } catch {
      if (
        blobUrl.startsWith('blob:') &&
        blobUrl !== 'blob:brought-save-worker'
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
    const blob = new g.Blob([SAVE_WORKER_SCRIPT], { type: 'text/javascript' });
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
 * Creates a zero-dependency inline Blob Web Worker save codec client
 * ({@link SaveWorkerClient}) that runs JSON serialization/parsing, UTF-8
 * encoding, IEEE CRC32, Web Streams compression/decompression, `BSAV` framing,
 * and Base64 conversion off the gameplay main thread with zero-copy `ArrayBuffer`
 * transfers.
 *
 * Automatically and transparently falls back to main-thread `codec.ts` in
 * Node/Vitest, strict-CSP environments, or if a worker ever errors mid-flight.
 */
export function createWorkerSaveCodec(
  options: SaveWorkerOptions = {},
): SaveWorkerClient {
  const spawned = trySpawnSaveWorker(options);
  let worker: SaveWorkerLike | null = spawned.worker;
  let blobUrl: string | null = spawned.blobUrl;
  let disposed = false;
  let nextRequestId = 1;
  const pending = new Map<number, PendingRequest>();

  const revokeBlobUrl = (): void => {
    if (blobUrl === null) {
      return;
    }
    const urlToRevoke = blobUrl;
    blobUrl = null;
    if (urlToRevoke === 'blob:brought-save-worker') {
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
      req.fallback().then(req.resolve, req.reject);
    }
  };

  if (worker !== null) {
    worker.onmessage = (event) => {
      const msg = event?.data as
        | {
            readonly id?: number;
            readonly ok?: boolean;
            readonly result?: unknown;
            readonly errorCode?: string;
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
        entry.reject(
          reconstructWorkerError(msg.errorCode, msg.message ?? 'Save worker error.'),
        );
      }
    };
    worker.onerror = () => {
      failOverToMainThread();
    };
  }

  const dispatch = <T>(
    buildPayload: (id: number) => {
      readonly message: Record<string, unknown>;
      readonly transfer?: Transferable[];
    },
    fallback: () => Promise<T>,
  ): Promise<T> => {
    if (disposed || worker === null) {
      return fallback();
    }
    const id = nextRequestId++;
    return new Promise<T>((resolve, reject) => {
      pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
        fallback,
      });
      try {
        const { message, transfer } = buildPayload(id);
        if (transfer !== undefined && transfer.length > 0) {
          worker!.postMessage(message, transfer);
        } else {
          worker!.postMessage(message);
        }
      } catch {
        // Structured-clone error (e.g. functions/Symbols in plain JS object) or dead worker:
        // transparently fall back to main-thread codec for this call without crashing!
        pending.delete(id);
        fallback().then(resolve, reject);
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
    encodeJson(value, opts) {
      return dispatch(
        (id) => ({
          message: {
            id,
            op: 'encodeJson',
            value,
            pretty: opts?.pretty,
            maxSaveBytes: opts?.maxSaveBytes,
          },
        }),
        () => mainThreadEncodeJson(value, opts),
      );
    },
    decodeJson(rawText, opts) {
      return dispatch(
        (id) => ({
          message: {
            id,
            op: 'decodeJson',
            rawText,
            maxSaveBytes: opts?.maxSaveBytes,
          },
        }),
        () => mainThreadDecodeJson(rawText, opts),
      );
    },
    decodeUtf8Json(bytes, opts) {
      const fallbackCopy =
        worker !== null && opts?.transferInput === true
          ? new Uint8Array(bytes)
          : bytes;
      return dispatch(
        (id) => {
          const { view, transfer } = prepareInputBytes(bytes, opts?.transferInput);
          return {
            message: {
              id,
              op: 'decodeUtf8Json',
              bytes: view,
              maxSaveBytes: opts?.maxSaveBytes,
            },
            transfer,
          };
        },
        () => mainThreadDecodeUtf8Json(fallbackCopy, opts),
      );
    },
    encodeBsav(opts) {
      const fallbackPayload =
        worker !== null && opts.transferInput === true
          ? new Uint8Array(opts.payload)
          : opts.payload;
      return dispatch(
        (id) => {
          const { view, transfer } = prepareInputBytes(
            opts.payload,
            opts.transferInput,
          );
          return {
            message: {
              id,
              op: 'encodeBsav',
              payload: view,
              payloadKind: opts.payloadKind,
              compression: opts.compression,
              fallbackToNoneOnUnsupported: opts.fallbackToNoneOnUnsupported,
              schemaVersion: opts.schemaVersion,
              savedAtMs: opts.savedAtMs,
              maxSaveBytes: opts.maxSaveBytes,
            },
            transfer,
          };
        },
        () => encodeBsavContainer({ ...opts, payload: fallbackPayload }),
      );
    },
    encodeBsavJson(value, opts) {
      return dispatch(
        (id) => ({
          message: {
            id,
            op: 'encodeBsavJson',
            value,
            compression: opts?.compression,
            fallbackToNoneOnUnsupported: opts?.fallbackToNoneOnUnsupported,
            schemaVersion: opts?.schemaVersion,
            savedAtMs: opts?.savedAtMs,
            maxSaveBytes: opts?.maxSaveBytes,
          },
        }),
        () => mainThreadEncodeBsavJson(value, opts),
      );
    },
    decodeBsav(bytes, opts) {
      const fallbackCopy =
        worker !== null && opts?.transferInput === true
          ? new Uint8Array(bytes)
          : bytes;
      return dispatch(
        (id) => {
          const { view, transfer } = prepareInputBytes(bytes, opts?.transferInput);
          return {
            message: {
              id,
              op: 'decodeBsav',
              bytes: view,
              maxSaveBytes: opts?.maxSaveBytes,
              expectedKind: opts?.expectedKind,
            },
            transfer,
          };
        },
        () => decodeBsavContainer(fallbackCopy, opts),
      );
    },
    decodeBsavJson(bytes, opts) {
      const fallbackCopy =
        worker !== null && opts?.transferInput === true
          ? new Uint8Array(bytes)
          : bytes;
      return dispatch(
        (id) => {
          const { view, transfer } = prepareInputBytes(bytes, opts?.transferInput);
          return {
            message: {
              id,
              op: 'decodeBsavJson',
              bytes: view,
              maxSaveBytes: opts?.maxSaveBytes,
            },
            transfer,
          };
        },
        () => mainThreadDecodeBsavJson(fallbackCopy, opts),
      );
    },
    crc32(bytes, opts) {
      const fallbackCopy =
        worker !== null && opts?.transferInput === true
          ? new Uint8Array(bytes)
          : bytes;
      return dispatch(
        (id) => {
          const { view, transfer } = prepareInputBytes(bytes, opts?.transferInput);
          return {
            message: { id, op: 'crc32', bytes: view },
            transfer,
          };
        },
        async () => {
          const sum = mainCrc32(fallbackCopy);
          return { crc32: sum, crc32Hex: sum.toString(16).padStart(8, '0') };
        },
      );
    },
    bytesToBase64(bytes, opts) {
      const fallbackCopy =
        worker !== null && opts?.transferInput === true
          ? new Uint8Array(bytes)
          : bytes;
      return dispatch(
        (id) => {
          const { view, transfer } = prepareInputBytes(bytes, opts?.transferInput);
          return {
            message: { id, op: 'bytesToBase64', bytes: view },
            transfer,
          };
        },
        async () => bytesToBase64(fallbackCopy),
      );
    },
    base64ToBytes(base64) {
      return dispatch(
        (id) => ({
          message: { id, op: 'base64ToBytes', base64 },
        }),
        async () => base64ToBytes(base64),
      );
    },
    dispose(): void {
      if (disposed) {
        return;
      }
      disposed = true;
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
      // Complete any remaining in-flight operations cleanly on main thread so saves are never lost on shutdown.
      const orphaned = [...pending.values()];
      pending.clear();
      for (const req of orphaned) {
        req.fallback().then(req.resolve, req.reject);
      }
    },
  };
}
