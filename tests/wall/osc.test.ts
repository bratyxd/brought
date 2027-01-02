import { describe, expect, it } from 'vitest';
import {
  OSC_IMMEDIATE_TIMETAG,
  OscDecodeError,
  decodeOscPacket,
  encodeOscBundle,
  encodeOscMessage,
  encodeOscPacket,
  flattenOscMessages,
  oscBlob,
  oscBool,
  oscBundle,
  oscDouble,
  oscFloat,
  oscInt,
  oscInt64,
  oscMessage,
  oscString,
  oscTimetag,
  tryDecodeOscPacket,
  type OscBundle,
  type OscMessage,
} from '../../src/wall/index.js';

describe('OSC 1.0 binary encoder & decoder (brought/wall)', () => {
  it('encodes and decodes messages with int32, float32, strings, blobs, int64, float64, timetag, and literals', () => {
    const blobBytes = new Uint8Array([0xde, 0xad, 0xbe, 0xef, 0x42]); // 5 bytes -> padded to 8
    const bytes = encodeOscMessage('/tuio/2Dcur', [
      oscString('set'),
      oscInt(42),
      oscFloat(0.25),
      oscFloat(0.75),
      oscBlob(blobBytes),
      oscDouble(3.141592653589793),
      oscInt64(-9007199254740993n),
      oscTimetag(123456, 789012),
      oscBool(true),
      oscBool(false),
      { type: 'N', value: null },
      { type: 'I', value: null },
    ]);

    expect(bytes.byteLength % 4).toBe(0);

    const decoded = decodeOscPacket(bytes) as OscMessage;
    expect(decoded.kind).toBe('message');
    expect(decoded.address).toBe('/tuio/2Dcur');
    expect(decoded.typeTags).toBe('siffbdhtTFNI');
    expect(decoded.args).toHaveLength(12);
    expect(decoded.args[0]).toEqual({ type: 's', value: 'set' });
    expect(decoded.args[1]).toEqual({ type: 'i', value: 42 });
    expect(decoded.args[2]?.type === 'f' && decoded.args[2].value).toBeCloseTo(0.25, 6);
    expect(decoded.args[3]?.type === 'f' && decoded.args[3].value).toBeCloseTo(0.75, 6);
    expect(decoded.args[4]).toEqual({ type: 'b', value: blobBytes });
    expect(decoded.args[5]).toEqual({ type: 'd', value: 3.141592653589793 });
    expect(decoded.args[6]).toEqual({ type: 'h', value: -9007199254740993n });
    expect(decoded.args[7]).toEqual({ type: 't', value: { seconds: 123456, fraction: 789012 } });
    expect(decoded.args[8]).toEqual({ type: 'T', value: true });
    expect(decoded.args[9]).toEqual({ type: 'F', value: false });
    expect(decoded.args[10]).toEqual({ type: 'N', value: null });
    expect(decoded.args[11]).toEqual({ type: 'I', value: null });
  });

  it('respects strict 4-byte null-terminated string padding across boundary lengths and UTF-8', () => {
    const samples = ['', 'a', 'ab', 'abc', 'abcd', 'abcde', '12345678', 'wall-🎯-hit'];
    for (const sample of samples) {
      const encoded = encodeOscMessage('/str', [oscString(sample)]);
      expect(encoded.byteLength % 4).toBe(0);
      const decoded = decodeOscPacket(encoded) as OscMessage;
      expect(decoded.args[0]).toEqual({ type: 's', value: sample });
    }

    // Verify exact OSC 1.0 byte length for 4-char string: "abcd" + 4 zero bytes = 8 bytes
    // Address "/a" -> 4 bytes, tags ",s" -> 4 bytes, arg "abcd" -> 8 bytes => total 16 bytes
    const exact = encodeOscMessage('/a', [oscString('abcd')]);
    expect(exact.byteLength).toBe(16);
    expect(Array.from(exact.subarray(12, 16))).toEqual([0, 0, 0, 0]);
  });

  it('handles blobs of lengths 0..5 with exact 4-byte padding', () => {
    for (let len = 0; len <= 5; len++) {
      const data = new Uint8Array(len);
      for (let i = 0; i < len; i++) {
        data[i] = i + 1;
      }
      const encoded = encodeOscMessage('/blob', [oscBlob(data), oscInt(99)]);
      expect(encoded.byteLength % 4).toBe(0);
      const decoded = decodeOscPacket(encoded) as OscMessage;
      expect(decoded.args[0]).toEqual({ type: 'b', value: data });
      expect(decoded.args[1]).toEqual({ type: 'i', value: 99 });
    }
  });

  it('encodes and decodes recursive nested #bundle packets and flattens messages in order', () => {
    const innerBundle = oscBundle(
      [
        oscMessage('/tuio/2Dcur', [oscString('alive'), oscInt(1), oscInt(2)]),
        oscMessage('/tuio/2Dcur', [
          oscString('set'),
          oscInt(1),
          oscFloat(0.1),
          oscFloat(0.2),
          oscFloat(0),
          oscFloat(0),
          oscFloat(0),
        ]),
      ],
      { seconds: 10, fraction: 20 },
    );

    const outerBundle = oscBundle(
      [
        oscMessage('/tuio/2Dcur', [oscString('source'), oscString('lidar@wall')]),
        innerBundle,
        oscMessage('/tuio/2Dcur', [oscString('fseq'), oscInt(7)]),
      ],
      OSC_IMMEDIATE_TIMETAG,
    );

    const bytes = encodeOscPacket(outerBundle);
    const decoded = decodeOscPacket(bytes) as OscBundle;
    expect(decoded.kind).toBe('bundle');
    expect(decoded.timetag).toEqual(OSC_IMMEDIATE_TIMETAG);
    expect(decoded.elements).toHaveLength(3);
    expect(decoded.elements[1]?.kind).toBe('bundle');

    const flat = flattenOscMessages(decoded);
    expect(flat.map((m) => (m.args[0]?.type === 's' ? m.args[0].value : ''))).toEqual([
      'source',
      'alive',
      'set',
      'fseq',
    ]);
  });

  it('decodes views with non-zero byteOffset cleanly (Node slab-pooled Buffers)', () => {
    const msg = encodeOscMessage('/ping', [oscInt(1234), oscFloat(-0.5)]);
    const slab = new Uint8Array(64 + msg.byteLength);
    slab.fill(0xff);
    slab.set(msg, 17); // deliberately unaligned offset inside parent ArrayBuffer

    const view = slab.subarray(17, 17 + msg.byteLength);
    const decoded = decodeOscPacket(view) as OscMessage;
    expect(decoded.address).toBe('/ping');
    expect(decoded.args[0]).toEqual({ type: 'i', value: 1234 });
    expect(decoded.args[1]?.type === 'f' && decoded.args[1].value).toBeCloseTo(-0.5, 6);
  });

  it('rejects malformed, truncated, misaligned, or excessively nested OSC packets safely', () => {
    const valid = encodeOscMessage('/ok', [oscInt(1)]);

    // Too short
    expect(() => decodeOscPacket(new Uint8Array([0x2f, 0x61]))).toThrow(OscDecodeError);
    // Missing leading slash
    expect(() => decodeOscPacket(new Uint8Array([0x61, 0x62, 0x00, 0x00]))).toThrow(OscDecodeError);
    // Truncated message
    expect(() => decodeOscPacket(valid.subarray(0, valid.byteLength - 2))).toThrow(OscDecodeError);
    // Truncated bundle header
    expect(() =>
      decodeOscPacket(new Uint8Array([0x23, 0x62, 0x75, 0x6e, 0x64, 0x6c, 0x65, 0x00, 0, 0, 0, 0])),
    ).toThrow(OscDecodeError);
    // Negative bundle element length
    const badBundle = new Uint8Array(20);
    badBundle.set(encodeOscBundle([]), 0);
    new DataView(badBundle.buffer).setInt32(16, -4, false);
    expect(() => decodeOscPacket(badBundle)).toThrow(OscDecodeError);
    expect(tryDecodeOscPacket(badBundle)).toBeNull();

    // Exceeds maxDepth
    let nested = encodeOscMessage('/leaf', [oscInt(1)]);
    for (let i = 0; i < 6; i++) {
      nested = encodeOscBundle([nested]);
    }
    expect(() => decodeOscPacket(nested, { maxDepth: 4 })).toThrow(OscDecodeError);
    expect(tryDecodeOscPacket(nested, { maxDepth: 10 })).not.toBeNull();
  });
});
