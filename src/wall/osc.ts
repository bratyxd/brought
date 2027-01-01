/**
 * Pure-TypeScript OpenSoundControl (OSC) 1.0 binary decoder and encoder.
 *
 * - Zero external dependencies, zero Node.js or DOM assumptions (`platform: 'neutral'`).
 * - Supports recursive `#bundle` packets, OSC messages with `,siff...` type tags,
 *   big-endian int32 (`i`), float32 (`f`), UTF-8 strings (`s`), OSC blobs (`b`),
 *   int64 (`h`), float64 (`d`), NTP timetags (`t`), and boolean/null/impulse (`T`/`F`/`N`/`I`).
 * - Strictly validates 4-byte alignment, bounds, and recursion depth to remain safe
 *   against malformed UDP datagrams.
 */

/** 64-bit NTP-style OSC timetag (`seconds` + `fraction`, both uint32). */
export interface OscTimetag {
  readonly seconds: number;
  readonly fraction: number;
}

/** Immediate execution OSC timetag (`0` seconds, `1` fraction — per OSC 1.0 spec). */
export const OSC_IMMEDIATE_TIMETAG: OscTimetag = Object.freeze({
  seconds: 0,
  fraction: 1,
});

/** Typed OSC 1.0 message argument value. */
export type OscArgument =
  | { readonly type: 'i'; readonly value: number }
  | { readonly type: 'f'; readonly value: number }
  | { readonly type: 's'; readonly value: string }
  | { readonly type: 'b'; readonly value: Uint8Array }
  | { readonly type: 'h'; readonly value: bigint }
  | { readonly type: 'd'; readonly value: number }
  | { readonly type: 't'; readonly value: OscTimetag }
  | { readonly type: 'T'; readonly value: true }
  | { readonly type: 'F'; readonly value: false }
  | { readonly type: 'N'; readonly value: null }
  | { readonly type: 'I'; readonly value: null };

/** Decoded or constructible OSC 1.0 message. */
export interface OscMessage {
  readonly kind: 'message';
  readonly address: string;
  readonly typeTags: string;
  readonly args: readonly OscArgument[];
}

/** Decoded or constructible OSC 1.0 `#bundle` packet (supports arbitrary nesting). */
export interface OscBundle {
  readonly kind: 'bundle';
  readonly timetag: OscTimetag;
  readonly elements: readonly OscPacket[];
}

/** Union of OSC message and OSC bundle packets. */
export type OscPacket = OscMessage | OscBundle;

/** Options controlling {@link decodeOscPacket} and {@link tryDecodeOscPacket}. */
export interface DecodeOscOptions {
  /** Maximum bundle recursion depth before throwing. Defaults to `32`. */
  readonly maxDepth?: number;
}

/** Error thrown when an OSC 1.0 binary packet is malformed or truncated. */
export class OscDecodeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OscDecodeError';
  }
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8');

/** Exact 8-byte OSC bundle header: `"#bundle\0"`. */
const BUNDLE_HEADER = new Uint8Array([0x23, 0x62, 0x75, 0x6e, 0x64, 0x6c, 0x65, 0x00]);

/** Rounds a byte length up to the next 4-byte boundary. */
function align4(length: number): number {
  return (length + 3) & ~3;
}

/** Encoded length of a null-terminated, 4-byte padded OSC string. */
function oscStringByteLength(utf8ByteLength: number): number {
  return (utf8ByteLength + 4) & ~3;
}

function toBytes(input: Uint8Array | ArrayBuffer | ArrayBufferView): Uint8Array {
  if (input instanceof Uint8Array) {
    return input;
  }
  if (input instanceof ArrayBuffer) {
    return new Uint8Array(input);
  }
  return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
}

function isBundleHeader(bytes: Uint8Array): boolean {
  if (bytes.byteLength < BUNDLE_HEADER.byteLength) {
    return false;
  }
  for (let i = 0; i < BUNDLE_HEADER.byteLength; i++) {
    if (bytes[i] !== BUNDLE_HEADER[i]) {
      return false;
    }
  }
  return true;
}

interface StringReadResult {
  readonly value: string;
  readonly nextOffset: number;
}

function readOscString(bytes: Uint8Array, offset: number, label: string): StringReadResult {
  if (offset >= bytes.byteLength) {
    throw new OscDecodeError(`Unexpected end of buffer while reading OSC ${label}.`);
  }
  let nullIndex = -1;
  for (let i = offset; i < bytes.byteLength; i++) {
    if (bytes[i] === 0) {
      nullIndex = i;
      break;
    }
  }
  if (nullIndex === -1) {
    throw new OscDecodeError(`Unterminated OSC ${label} (missing null byte).`);
  }

  const rawLen = nullIndex - offset;
  const paddedLen = oscStringByteLength(rawLen);
  const nextOffset = offset + paddedLen;
  if (nextOffset > bytes.byteLength) {
    throw new OscDecodeError(
      `Truncated OSC ${label} padding: needed ${nextOffset} bytes, have ${bytes.byteLength}.`,
    );
  }

  const slice = bytes.subarray(offset, nullIndex);
  return {
    value: textDecoder.decode(slice),
    nextOffset,
  };
}

function decodeOscPacketInternal(
  bytes: Uint8Array,
  depth: number,
  maxDepth: number,
): OscPacket {
  if (depth > maxDepth) {
    throw new OscDecodeError(`OSC bundle nesting exceeded maxDepth (${maxDepth}).`);
  }
  if (bytes.byteLength < 4) {
    throw new OscDecodeError(`OSC packet too short (${bytes.byteLength} bytes).`);
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  if (isBundleHeader(bytes)) {
    if (bytes.byteLength < 16) {
      throw new OscDecodeError(
        `Truncated OSC bundle header: expected at least 16 bytes, received ${bytes.byteLength}.`,
      );
    }
    const timetag: OscTimetag = {
      seconds: view.getUint32(8, false),
      fraction: view.getUint32(12, false),
    };

    const elements: OscPacket[] = [];
    let offset = 16;
    while (offset < bytes.byteLength) {
      if (offset + 4 > bytes.byteLength) {
        throw new OscDecodeError(
          `Truncated OSC bundle element size at offset ${offset} (${bytes.byteLength} bytes total).`,
        );
      }
      const elementSize = view.getInt32(offset, false);
      offset += 4;
      if (elementSize < 0) {
        throw new OscDecodeError(`Negative OSC bundle element size (${elementSize}).`);
      }
      if (elementSize % 4 !== 0) {
        throw new OscDecodeError(
          `Misaligned OSC bundle element size (${elementSize} is not a multiple of 4).`,
        );
      }
      if (offset + elementSize > bytes.byteLength) {
        throw new OscDecodeError(
          `Truncated OSC bundle element: declared ${elementSize} bytes at offset ${offset}, only ${bytes.byteLength - offset} available.`,
        );
      }
      const elementSlice = bytes.subarray(offset, offset + elementSize);
      elements.push(decodeOscPacketInternal(elementSlice, depth + 1, maxDepth));
      offset += elementSize;
    }

    return {
      kind: 'bundle',
      timetag,
      elements,
    };
  }

  // Decode OSC message
  const addressRes = readOscString(bytes, 0, 'address');
  const address = addressRes.value;
  if (!address.startsWith('/')) {
    throw new OscDecodeError(`Invalid OSC address "${address}": must start with "/".`);
  }

  let offset = addressRes.nextOffset;
  if (offset >= bytes.byteLength) {
    return {
      kind: 'message',
      address,
      typeTags: '',
      args: [],
    };
  }

  const tagRes = readOscString(bytes, offset, 'type tag string');
  if (!tagRes.value.startsWith(',')) {
    throw new OscDecodeError(
      `Invalid OSC type tag string "${tagRes.value}": must start with ",".`,
    );
  }
  const typeTags = tagRes.value.slice(1);
  offset = tagRes.nextOffset;

  const args: OscArgument[] = [];
  for (let i = 0; i < typeTags.length; i++) {
    const tag = typeTags[i]!;
    switch (tag) {
      case 'i': {
        if (offset + 4 > bytes.byteLength) {
          throw new OscDecodeError(`Truncated int32 argument at index ${i}.`);
        }
        args.push({ type: 'i', value: view.getInt32(offset, false) });
        offset += 4;
        break;
      }
      case 'f': {
        if (offset + 4 > bytes.byteLength) {
          throw new OscDecodeError(`Truncated float32 argument at index ${i}.`);
        }
        args.push({ type: 'f', value: view.getFloat32(offset, false) });
        offset += 4;
        break;
      }
      case 's': {
        const strRes = readOscString(bytes, offset, `string argument[${i}]`);
        args.push({ type: 's', value: strRes.value });
        offset = strRes.nextOffset;
        break;
      }
      case 'b': {
        if (offset + 4 > bytes.byteLength) {
          throw new OscDecodeError(`Truncated blob length at index ${i}.`);
        }
        const blobLen = view.getInt32(offset, false);
        offset += 4;
        if (blobLen < 0) {
          throw new OscDecodeError(`Negative OSC blob length (${blobLen}) at index ${i}.`);
        }
        const paddedBlobLen = align4(blobLen);
        if (offset + paddedBlobLen > bytes.byteLength) {
          throw new OscDecodeError(
            `Truncated OSC blob at index ${i}: declared ${blobLen} bytes (padded ${paddedBlobLen}), only ${bytes.byteLength - offset} available.`,
          );
        }
        // Copy out so callers own a standalone Uint8Array independent of pooled UDP buffers.
        const blob = bytes.slice(offset, offset + blobLen);
        args.push({ type: 'b', value: blob });
        offset += paddedBlobLen;
        break;
      }
      case 'h': {
        if (offset + 8 > bytes.byteLength) {
          throw new OscDecodeError(`Truncated int64 argument at index ${i}.`);
        }
        args.push({ type: 'h', value: view.getBigInt64(offset, false) });
        offset += 8;
        break;
      }
      case 'd': {
        if (offset + 8 > bytes.byteLength) {
          throw new OscDecodeError(`Truncated float64 argument at index ${i}.`);
        }
        args.push({ type: 'd', value: view.getFloat64(offset, false) });
        offset += 8;
        break;
      }
      case 't': {
        if (offset + 8 > bytes.byteLength) {
          throw new OscDecodeError(`Truncated timetag argument at index ${i}.`);
        }
        args.push({
          type: 't',
          value: {
            seconds: view.getUint32(offset, false),
            fraction: view.getUint32(offset + 4, false),
          },
        });
        offset += 8;
        break;
      }
      case 'T': {
        args.push({ type: 'T', value: true });
        break;
      }
      case 'F': {
        args.push({ type: 'F', value: false });
        break;
      }
      case 'N': {
        args.push({ type: 'N', value: null });
        break;
      }
      case 'I': {
        args.push({ type: 'I', value: null });
        break;
      }
      default: {
        throw new OscDecodeError(`Unsupported OSC type tag "${tag}" at index ${i}.`);
      }
    }
  }

  return {
    kind: 'message',
    address,
    typeTags,
    args,
  };
}

/**
 * Decodes an OSC 1.0 binary packet (single message or recursive `#bundle`).
 * Throws {@link OscDecodeError} if the payload is malformed or truncated.
 */
export function decodeOscPacket(
  data: Uint8Array | ArrayBuffer | ArrayBufferView,
  options: DecodeOscOptions = {},
): OscPacket {
  const maxDepth = options.maxDepth ?? 32;
  return decodeOscPacketInternal(toBytes(data), 0, maxDepth);
}

/**
 * Safe variant of {@link decodeOscPacket} returning `null` instead of throwing on malformed input.
 */
export function tryDecodeOscPacket(
  data: Uint8Array | ArrayBuffer | ArrayBufferView,
  options: DecodeOscOptions = {},
): OscPacket | null {
  try {
    return decodeOscPacket(data, options);
  } catch {
    return null;
  }
}

/**
 * Flattens an OSC message or nested `#bundle` tree into an ordered list of {@link OscMessage}s.
 */
export function flattenOscMessages(packet: OscPacket): OscMessage[] {
  if (packet.kind === 'message') {
    return [packet];
  }
  const out: OscMessage[] = [];
  const visit = (node: OscPacket): void => {
    if (node.kind === 'message') {
      out.push(node);
      return;
    }
    for (const element of node.elements) {
      visit(element);
    }
  };
  visit(packet);
  return out;
}

// ── Constructors ────────────────────────────────────────────────────────

/** Creates an OSC int32 (`'i'`) argument. */
export function oscInt(value: number): OscArgument {
  return { type: 'i', value: value | 0 };
}

/** Creates an OSC float32 (`'f'`) argument. */
export function oscFloat(value: number): OscArgument {
  return { type: 'f', value };
}

/** Creates an OSC UTF-8 string (`'s'`) argument. */
export function oscString(value: string): OscArgument {
  return { type: 's', value };
}

/** Creates an OSC binary blob (`'b'`) argument. */
export function oscBlob(value: Uint8Array): OscArgument {
  return { type: 'b', value };
}

/** Creates an OSC float64 (`'d'`) argument. */
export function oscDouble(value: number): OscArgument {
  return { type: 'd', value };
}

/** Creates an OSC int64 (`'h'`) argument. */
export function oscInt64(value: bigint): OscArgument {
  return { type: 'h', value };
}

/** Creates an OSC NTP timetag (`'t'`) argument. */
export function oscTimetag(seconds: number, fraction: number): OscArgument {
  return { type: 't', value: { seconds: seconds >>> 0, fraction: fraction >>> 0 } };
}

/** Creates an OSC boolean (`'T'` or `'F'`) argument. */
export function oscBool(value: boolean): OscArgument {
  return value ? { type: 'T', value: true } : { type: 'F', value: false };
}

/** Creates an OSC message object. */
export function oscMessage(
  address: string,
  args: readonly OscArgument[] = [],
): OscMessage {
  let typeTags = '';
  for (const arg of args) {
    typeTags += arg.type;
  }
  return {
    kind: 'message',
    address,
    typeTags,
    args,
  };
}

/** Creates an OSC bundle object. */
export function oscBundle(
  elements: readonly OscPacket[],
  timetag: OscTimetag = OSC_IMMEDIATE_TIMETAG,
): OscBundle {
  return {
    kind: 'bundle',
    timetag,
    elements,
  };
}

// ── Binary Encoder ──────────────────────────────────────────────────────

function writeOscString(target: Uint8Array, offset: number, encodedUtf8: Uint8Array): number {
  target.set(encodedUtf8, offset);
  return offset + oscStringByteLength(encodedUtf8.byteLength);
}

/**
 * Encodes a single OSC 1.0 message into a 4-byte aligned big-endian `Uint8Array`.
 */
export function encodeOscMessage(
  address: string,
  args: readonly OscArgument[] = [],
): Uint8Array {
  if (!address.startsWith('/')) {
    throw new Error(`Invalid OSC address "${address}": must start with "/".`);
  }

  const addressBytes = textEncoder.encode(address);
  let tagString = ',';
  const encodedStrings = new Map<number, Uint8Array>();

  let argByteLength = 0;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    tagString += arg.type;
    switch (arg.type) {
      case 'i':
      case 'f':
        argByteLength += 4;
        break;
      case 's': {
        const strBytes = textEncoder.encode(arg.value);
        encodedStrings.set(i, strBytes);
        argByteLength += oscStringByteLength(strBytes.byteLength);
        break;
      }
      case 'b':
        argByteLength += 4 + align4(arg.value.byteLength);
        break;
      case 'h':
      case 'd':
      case 't':
        argByteLength += 8;
        break;
      case 'T':
      case 'F':
      case 'N':
      case 'I':
        break;
    }
  }

  const tagBytes = textEncoder.encode(tagString);
  const totalBytes =
    oscStringByteLength(addressBytes.byteLength) +
    oscStringByteLength(tagBytes.byteLength) +
    argByteLength;

  const out = new Uint8Array(totalBytes);
  const view = new DataView(out.buffer);
  let offset = writeOscString(out, 0, addressBytes);
  offset = writeOscString(out, offset, tagBytes);

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    switch (arg.type) {
      case 'i':
        view.setInt32(offset, arg.value | 0, false);
        offset += 4;
        break;
      case 'f':
        view.setFloat32(offset, arg.value, false);
        offset += 4;
        break;
      case 's': {
        const strBytes = encodedStrings.get(i)!;
        offset = writeOscString(out, offset, strBytes);
        break;
      }
      case 'b':
        view.setInt32(offset, arg.value.byteLength, false);
        offset += 4;
        out.set(arg.value, offset);
        offset += align4(arg.value.byteLength);
        break;
      case 'h':
        view.setBigInt64(offset, arg.value, false);
        offset += 8;
        break;
      case 'd':
        view.setFloat64(offset, arg.value, false);
        offset += 8;
        break;
      case 't':
        view.setUint32(offset, arg.value.seconds >>> 0, false);
        view.setUint32(offset + 4, arg.value.fraction >>> 0, false);
        offset += 8;
        break;
      case 'T':
      case 'F':
      case 'N':
      case 'I':
        break;
    }
  }

  return out;
}

/**
 * Encodes an OSC 1.0 `#bundle` containing zero or more packets (messages, nested bundles,
 * or pre-encoded packet buffers).
 */
export function encodeOscBundle(
  elements: readonly (OscPacket | Uint8Array)[],
  timetag: OscTimetag = OSC_IMMEDIATE_TIMETAG,
): Uint8Array {
  const encodedElements: Uint8Array[] = [];
  let totalBytes = 16; // "#bundle\0" (8) + timetag (8)

  for (const element of elements) {
    const buf = element instanceof Uint8Array ? element : encodeOscPacket(element);
    if (buf.byteLength % 4 !== 0) {
      throw new Error(
        `OSC bundle element must be 4-byte aligned (received ${buf.byteLength} bytes).`,
      );
    }
    encodedElements.push(buf);
    totalBytes += 4 + buf.byteLength;
  }

  const out = new Uint8Array(totalBytes);
  const view = new DataView(out.buffer);
  out.set(BUNDLE_HEADER, 0);
  view.setUint32(8, timetag.seconds >>> 0, false);
  view.setUint32(12, timetag.fraction >>> 0, false);

  let offset = 16;
  for (const buf of encodedElements) {
    view.setInt32(offset, buf.byteLength, false);
    offset += 4;
    out.set(buf, offset);
    offset += buf.byteLength;
  }

  return out;
}

/**
 * Encodes either an {@link OscMessage} or an {@link OscBundle} into OSC 1.0 binary bytes.
 */
export function encodeOscPacket(packet: OscPacket): Uint8Array {
  if (packet.kind === 'message') {
    return encodeOscMessage(packet.address, packet.args);
  }
  return encodeOscBundle(packet.elements, packet.timetag);
}
