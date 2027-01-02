import { describe, expect, it } from 'vitest';

import {
  BSAV_HEADER_BYTES,
  BSAV_MAGIC,
  MAX_SAVE_KEY_UTF8_BYTES,
  SAVE_CHUNK_HEADER_BYTES,
  SaveChunkReader,
  SaveChunkWriter,
  SaveCodecError,
  base64ToBytes,
  bytesToBase64,
  compressBytes,
  crc32,
  crc32Hex,
  decodeBsavContainer,
  decompressBytes,
  encodeBsavContainer,
  filterPrimarySaveKeys,
  getBackupSaveKey,
  hashChunkId,
  isBackupOrTempKey,
  isCompressionSupported,
  isDecompressionSupported,
  sanitizeSaveKey,
} from '../../src/save/index';

const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s);

describe('brought/save path hardening, IEEE CRC32, compression, BSAV & chunks', () => {
  it('hardens save keys against path traversal, Windows reserved device names, and 224-byte UTF-8 overflow', () => {
    // Path traversal & separators stripped
    expect(sanitizeSaveKey('../../etc/passwd')).toBe('passwd');
    expect(sanitizeSaveKey('..\\..\\windows\\system32\\sam')).toBe('sam');
    expect(sanitizeSaveKey('C:\\Users\\alice\\slot_1.bsav')).toBe('slot_1.bsav');
    expect(sanitizeSaveKey('..')).toBe('save');
    expect(sanitizeSaveKey('.')).toBe('save');
    expect(sanitizeSaveKey('///')).toBe('save');
    expect(sanitizeSaveKey('foo..bar')).toBe('foo.bar');
    expect(sanitizeSaveKey('a\x00b\nc\rd*e?f')).toBe('abcdef');

    // Windows reserved device names prefixed with '_'
    for (const reserved of [
      'CON',
      'con',
      'PRN',
      'AUX',
      'NUL',
      'nul.json',
      'COM1',
      'com9.bsav',
      'LPT1',
      'LPT9.txt',
    ]) {
      const safe = sanitizeSaveKey(reserved);
      expect(safe).toBe(`_${reserved}`);
    }

    // Normal filenames pass through untouched
    expect(sanitizeSaveKey('settings.json')).toBe('settings.json');
    expect(sanitizeSaveKey('slot_1.bsav')).toBe('slot_1.bsav');

    // Internal backup/temp suffixes (.bak, .tmp, .brought-tmp.*) are neutralized so user slots stay listable
    expect(sanitizeSaveKey('my.bak')).toBe('my_bak');
    expect(sanitizeSaveKey('MY.BAK')).toBe('MY_BAK');
    expect(sanitizeSaveKey('draft.tmp')).toBe('draft_tmp');
    expect(sanitizeSaveKey('foo.brought-tmp.1')).toBe('foo_brought-tmp_1');
    expect(isBackupOrTempKey(sanitizeSaveKey('my.bak'))).toBe(false);
    expect(isBackupOrTempKey(sanitizeSaveKey('draft.tmp'))).toBe(false);
    expect(isBackupOrTempKey(sanitizeSaveKey('foo.brought-tmp.1'))).toBe(false);
    expect(isBackupOrTempKey('foo.brought-tmp.1')).toBe(true);

    // Multi-byte UTF-8 224-byte rune-boundary cap (3-byte CJK & 4-byte emoji)
    const longCjk = '日本語保存'.repeat(30); // 150 chars = 450 UTF-8 bytes
    const safeCjk = sanitizeSaveKey(longCjk);
    const cjkBytes = utf8(safeCjk).byteLength;
    expect(cjkBytes).toBeLessThanOrEqual(MAX_SAVE_KEY_UTF8_BYTES);
    expect(cjkBytes).toBe(222); // 74 chars * 3 bytes (never splits 3-byte rune!)
    expect(utf8(getBackupSaveKey(safeCjk)).byteLength).toBeLessThan(255);

    const longEmoji = '🚀'.repeat(100); // 400 UTF-8 bytes
    const safeEmoji = sanitizeSaveKey(longEmoji);
    expect(utf8(safeEmoji).byteLength).toBe(224); // exact 56 emoji * 4 bytes
    expect(safeEmoji).toBe('🚀'.repeat(56));

    // Backup/temp key exclusion & deterministic sorting
    expect(isBackupOrTempKey('slot_1.bsav.bak')).toBe(true);
    expect(isBackupOrTempKey('slot_1.bsav.42.tmp')).toBe(true);
    expect(isBackupOrTempKey('SLOT.BAK')).toBe(true);
    expect(isBackupOrTempKey('slot_1.bsav')).toBe(false);

    expect(
      filterPrimarySaveKeys([
        'slot_2.bsav',
        'slot_1.bsav.bak',
        'slot_1.bsav.9.tmp',
        'slot_1.bsav',
        'settings.json',
        'settings.json.bak',
      ]),
    ).toEqual(['settings.json', 'slot_1.bsav', 'slot_2.bsav']);
  });

  it('computes exact IEEE 802.3 CRC32 known test vectors', () => {
    expect(crc32(new Uint8Array(0))).toBe(0x00000000);
    expect(crc32Hex(new Uint8Array(0))).toBe('00000000');
    expect(crc32(utf8('123456789'))).toBe(0xcbf43926);
    expect(crc32Hex(utf8('123456789'))).toBe('cbf43926');
    expect(crc32(utf8('The quick brown fox jumps over the lazy dog'))).toBe(
      0x414fa339,
    );
  });

  it('round-trips base64, gzip, and deflate payloads and defeats zip-bombs via maxUncompressedBytes', async () => {
    const sample = utf8(JSON.stringify({ world: 'brought', tiles: 'A'.repeat(4096) }));

    // Base64 round-trip
    expect(base64ToBytes(bytesToBase64(sample))).toEqual(sample);
    expect(() => base64ToBytes('abc')).toThrow(SaveCodecError);

    // Gzip & deflate compression round-trips
    for (const mode of ['none', 'gzip', 'deflate'] as const) {
      const compressed = await compressBytes(sample, mode);
      if (mode !== 'none') {
        expect(compressed.byteLength).toBeLessThan(sample.byteLength);
      }
      const restored = await decompressBytes(compressed, mode, sample.byteLength + 1024);
      expect(restored).toEqual(sample);
    }

    // Zip-bomb protection: 512 KiB of zeros compresses to < 1 KiB, rejected at 4 KiB cap!
    const bombPayload = new Uint8Array(512 * 1024);
    const compressedBomb = await compressBytes(bombPayload, 'gzip');
    expect(compressedBomb.byteLength).toBeLessThan(2048);

    await expect(
      decompressBytes(compressedBomb, 'gzip', 4096),
    ).rejects.toMatchObject({
      name: 'SaveCodecError',
      code: 'size_limit',
    });

    // Deflate zip-bomb rejected too
    const deflateBomb = await compressBytes(bombPayload, 'deflate');
    await expect(
      decompressBytes(deflateBomb, 'deflate', 4096),
    ).rejects.toMatchObject({
      name: 'SaveCodecError',
      code: 'size_limit',
    });
  });

  it('encodes/decodes 32-byte BSAV containers and detects magic, size, and CRC32 corruption', async () => {
    const payload = utf8('{"hp":100,"gold":2500,"inventory":["sword","shield"]}');
    const encoded = await encodeBsavContainer({
      payload,
      payloadKind: 'json',
      compression: 'gzip',
      schemaVersion: 3,
      savedAtMs: 1_750_000_000_000,
    });

    expect(encoded.bytes.byteLength).toBeGreaterThan(BSAV_HEADER_BYTES);
    const headerView = new DataView(
      encoded.bytes.buffer,
      encoded.bytes.byteOffset,
      BSAV_HEADER_BYTES,
    );
    expect(headerView.getUint32(0, true)).toBe(BSAV_MAGIC);

    const decoded = await decodeBsavContainer(encoded.bytes, {
      expectedKind: 'json',
    });
    expect(decoded.payloadKind).toBe('json');
    expect(decoded.compression).toBe('gzip');
    expect(decoded.schemaVersion).toBe(3);
    expect(decoded.savedAtMs).toBe(1_750_000_000_000);
    expect(decoded.crc32Hex).toBe(encoded.crc32Hex);
    expect(decoded.payload).toEqual(payload);

    // Rejects truncated header
    await expect(
      decodeBsavContainer(encoded.bytes.slice(0, 12)),
    ).rejects.toMatchObject({ code: 'corrupted' });

    // Rejects invalid magic
    const badMagic = new Uint8Array(encoded.bytes);
    badMagic[0] = 0x00;
    await expect(decodeBsavContainer(badMagic)).rejects.toMatchObject({
      code: 'corrupted',
    });

    // Rejects flipped CRC32 byte on uncompressed payload
    const rawEncoded = await encodeBsavContainer({
      payload,
      payloadKind: 'json',
      compression: 'none',
      schemaVersion: 1,
    });
    const flipped = new Uint8Array(rawEncoded.bytes);
    flipped[flipped.byteLength - 1]! ^= 0x01;
    await expect(decodeBsavContainer(flipped)).rejects.toMatchObject({
      code: 'corrupted',
    });

    // Rejects payload exceeding maxSaveBytes
    await expect(
      decodeBsavContainer(encoded.bytes, { maxSaveBytes: 16 }),
    ).rejects.toMatchObject({ code: 'size_limit' });
  });

  it('falls back cleanly to uncompressed BSAV when CompressionStream is unavailable while staying strict on DecompressionStream reads', async () => {
    const payload = utf8('{"level":5,"hp":99,"zone":"citadel"}');
    const g = globalThis as {
      CompressionStream?: typeof CompressionStream;
      DecompressionStream?: typeof DecompressionStream;
    };
    const origCompress = g.CompressionStream;
    const origDecompress = g.DecompressionStream;

    // Pre-encode a genuinely gzip-compressed container while streams are available.
    const gzipEncoded = await encodeBsavContainer({
      payload,
      payloadKind: 'json',
      compression: 'gzip',
      schemaVersion: 2,
    });
    expect(gzipEncoded.compression).toBe('gzip');
    expect(gzipEncoded.compressionFallback).toBe(false);

    // 1. Simulate runtime with missing CompressionStream: encode falls back to 'none' cleanly.
    try {
      g.CompressionStream = undefined;
      expect(isCompressionSupported('none')).toBe(true);
      expect(isCompressionSupported('gzip')).toBe(false);

      // Direct compressBytes still reports unsupported explicitly.
      await expect(compressBytes(payload, 'gzip')).rejects.toMatchObject({
        name: 'SaveCodecError',
        code: 'unsupported',
      });

      // encodeBsavContainer defaults to falling back cleanly to 'none'.
      const fallbackEncoded = await encodeBsavContainer({
        payload,
        payloadKind: 'json',
        compression: 'gzip',
        schemaVersion: 2,
      });
      expect(fallbackEncoded.compression).toBe('none');
      expect(fallbackEncoded.compressionFallback).toBe(true);

      const decoded = await decodeBsavContainer(fallbackEncoded.bytes, {
        expectedKind: 'json',
      });
      expect(decoded.compression).toBe('none');
      expect(decoded.payload).toEqual(payload);
      expect(decoded.crc32Hex).toBe(fallbackEncoded.crc32Hex);

      // Strict opt-out still rejects with SaveCodecError('unsupported').
      await expect(
        encodeBsavContainer({
          payload,
          payloadKind: 'json',
          compression: 'gzip',
          fallbackToNoneOnUnsupported: false,
        }),
      ).rejects.toMatchObject({
        name: 'SaveCodecError',
        code: 'unsupported',
      });

      // Simulate CompressionStream throwing TypeError for unsupported codec (e.g. 'deflate').
      g.CompressionStream = function UnsupportedCodecStream() {
        throw new TypeError('Unsupported compression format');
      } as unknown as typeof CompressionStream;
      const deflateFallback = await encodeBsavContainer({
        payload,
        payloadKind: 'chunked',
        compression: 'deflate',
      });
      expect(deflateFallback.compression).toBe('none');
      expect(deflateFallback.compressionFallback).toBe(true);
    } finally {
      g.CompressionStream = origCompress;
    }

    // 2. Reading a compressed BSAV without DecompressionStream stays strictly rejected.
    try {
      g.DecompressionStream = undefined;
      expect(isDecompressionSupported('none')).toBe(true);
      expect(isDecompressionSupported('gzip')).toBe(false);

      await expect(decodeBsavContainer(gzipEncoded.bytes)).rejects.toMatchObject({
        name: 'SaveCodecError',
        code: 'unsupported',
      });
    } finally {
      g.DecompressionStream = origDecompress;
    }
  });

  it('writes and reads Bring-style 16-byte SaveChunks (skipping unknown, optional missing, flagging malformed)', () => {
    const writer = new SaveChunkWriter(64);
    const tileIds = new Uint16Array([1, 2, 3, 4, 5, 6]);
    const positions = new Float32Array([10.5, -2.25, 42.0]);

    expect(writer.writeJsonChunk('meta', 2, { worldName: 'Overworld', seed: 99 })).toBe(true);
    expect(writer.writeChunk(0x123456789abcdef0n, 1, utf8('future-dlc-chunk'), 0x0007)).toBe(true);
    expect(writer.writeTypedArrayChunk('tiles', 4, tileIds)).toBe(true);
    expect(writer.writeTypedArrayChunk('positions', 1, positions)).toBe(true);

    // Invalid ID 0n rejected cleanly
    expect(writer.writeChunk(0n, 1, new Uint8Array([1]))).toBe(false);

    // Non-JSON-serializable values (undefined / functions) return false instead of writing a 0B corrupt chunk
    expect(writer.writeJsonChunk('undef', 1, undefined)).toBe(false);
    expect(writer.writeJsonChunk('fn', 1, () => {})).toBe(false);

    const bytes = writer.toUint8Array();
    const reader = SaveChunkReader.from(bytes);
    expect(reader.validateAll()).toBe(true);
    expect(reader.isMalformed).toBe(false);

    // Unknown chunk skipped cleanly when looking up known chunks out of order
    const posChunk = reader.find('positions');
    expect(posChunk).not.toBeNull();
    expect(posChunk!.version).toBe(1);
    expect([...posChunk!.asFloat32Array()]).toEqual([10.5, -2.25, 42.0]);

    const metaChunk = reader.find('meta');
    expect(metaChunk?.version).toBe(2);
    expect(metaChunk?.asJson()).toEqual({ worldName: 'Overworld', seed: 99 });

    const tilesChunk = reader.find(hashChunkId('tiles'));
    expect(tilesChunk?.version).toBe(4);
    expect([...tilesChunk!.asUint16Array()]).toEqual([1, 2, 3, 4, 5, 6]);

    // Optional missing chunk returns null and does NOT flag malformed
    expect(reader.find('weather-system-v99')).toBeNull();
    expect(reader.isMalformed).toBe(false);

    // Truncated chunk header flags isMalformed without throwing
    const truncatedHeader = bytes.slice(0, SAVE_CHUNK_HEADER_BYTES - 3);
    const badHeaderReader = SaveChunkReader.from(truncatedHeader);
    expect(badHeaderReader.next()).toBeNull();
    expect(badHeaderReader.isMalformed).toBe(true);

    // Out-of-bounds declared payload length flags isMalformed without throwing
    const truncatedBody = bytes.slice(0, bytes.byteLength - 4);
    const badBodyReader = SaveChunkReader.from(truncatedBody);
    expect(badBodyReader.validateAll()).toBe(false);
    expect(badBodyReader.isMalformed).toBe(true);

    // Negative byteLength flags isMalformed
    const negLen = new Uint8Array(SAVE_CHUNK_HEADER_BYTES);
    const negView = new DataView(negLen.buffer);
    negView.setBigUint64(0, hashChunkId('bad'), true);
    negView.setUint16(8, 1, true);
    negView.setUint16(10, 0, true);
    negView.setInt32(12, -10, true);
    const negReader = SaveChunkReader.from(negLen);
    expect(negReader.next()).toBeNull();
    expect(negReader.isMalformed).toBe(true);
  });
});
