/**
 * Pure-TypeScript TUIO 1.1 stateful frame assembler and OSC bundle encoder.
 *
 * Supports `/tuio/2Dcur` (primary interactive-wall cursor profile) plus extensible
 * `/tuio/2Dobj` (fiducial objects) and `/tuio/2Dblb` (blobs).
 *
 * Features:
 * - Atomic {@link TuioFrame} emission strictly on `fseq` commit.
 * - Wraparound-safe 31-bit sequence ordering (`fseq`), `-1` keepalive support,
 *   and automatic sequence reset when a sender restarts after silence.
 * - Per-profile `source` tagging and stale-cursor expiry (`pruneStale`) so dropped
 *   UDP connections never leave ghost contacts stuck on the wall.
 * - Injectable `now?: () => number` clock (defaults to `Date.now` only at runtime
 *   when no explicit timestamp or clock is provided).
 *
 * Intended for host/view code (`brought/wall`). Simulation code (`src/sim/`)
 * should import pure snapshot types and helpers from `brought/wall/sim`.
 */
import type {
  TuioBlob,
  TuioCursor,
  TuioFrame,
  TuioObject,
  TuioProfile,
} from '../shared/types.js';
import {
  OSC_IMMEDIATE_TIMETAG,
  decodeOscPacket,
  encodeOscBundle,
  flattenOscMessages,
  oscFloat,
  oscInt,
  oscMessage,
  oscString,
  type OscArgument,
  type OscMessage,
  type OscPacket,
  type OscTimetag,
} from './osc.js';

/** Options for {@link TuioParser}. */
export interface TuioParserOptions {
  /**
   * Expire active contacts that have not been refreshed by `alive`/`set` for longer
   * than this many milliseconds. Pass `0` to disable stale expiry. Defaults to `3000`.
   */
  readonly cursorTimeoutMs?: number;
  /**
   * If no valid frame arrives for longer than this many milliseconds, allow a lower
   * `fseq` value (sender restart recovery). Pass `0` to disable. Defaults to `2000`.
   */
  readonly staleSenderResetMs?: number;
  /** Optional callback invoked synchronously whenever a frame commits or expires. */
  readonly onFrame?: (frame: TuioFrame) => void;
  /** Injectable wall-clock timestamp source in ms (defaults to `Date.now`). */
  readonly now?: () => number;
  /** Clamp cursor/object/blob `x`/`y` coordinates into `[0, 1]`. Defaults to `false`. */
  readonly clampCoords?: boolean;
}

/** Options for {@link encodeTuio2DCurBundle}. */
export interface EncodeTuio2DCurOptions {
  readonly fseq: number;
  readonly cursors: readonly TuioCursor[];
  /** Optional explicit `alive` session IDs (defaults to `cursors.map(c => c.sessionId)`). */
  readonly aliveIds?: readonly number[];
  /** Optional TUIO `source` identifier string (e.g. `'wallpulse@127.0.0.1'`). */
  readonly source?: string;
  /** Optional OSC bundle timetag (defaults to immediate). */
  readonly timetag?: OscTimetag;
}

/** Options for {@link encodeTuio2DObjBundle}. */
export interface EncodeTuio2DObjOptions {
  readonly fseq: number;
  readonly objects: readonly TuioObject[];
  readonly aliveIds?: readonly number[];
  readonly source?: string;
  readonly timetag?: OscTimetag;
}

/** Options for {@link encodeTuio2DBlbBundle}. */
export interface EncodeTuio2DBlbOptions {
  readonly fseq: number;
  readonly blobs: readonly TuioBlob[];
  readonly aliveIds?: readonly number[];
  readonly source?: string;
  readonly timetag?: OscTimetag;
}

const TUIO_PROFILES: ReadonlySet<string> = new Set<TuioProfile>([
  '/tuio/2Dcur',
  '/tuio/2Dobj',
  '/tuio/2Dblb',
]);

/** Type guard checking whether an OSC address is a supported TUIO 1.1 2D profile. */
export function isTuioProfile(address: string): address is TuioProfile {
  return TUIO_PROFILES.has(address);
}

function readIntArg(arg: OscArgument | undefined): number | null {
  if (!arg) {
    return null;
  }
  if (arg.type === 'i') {
    return arg.value;
  }
  return null;
}

function readFloatArg(arg: OscArgument | undefined): number | null {
  if (!arg) {
    return null;
  }
  if (arg.type === 'f' || arg.type === 'd' || arg.type === 'i') {
    return Number.isFinite(arg.value) ? arg.value : 0;
  }
  return null;
}

function readStringArg(arg: OscArgument | undefined): string | null {
  if (!arg || arg.type !== 's') {
    return null;
  }
  return arg.value;
}

function maybeClampUnit(value: number, clamp: boolean): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  if (!clamp) {
    return value;
  }
  if (value < 0) {
    return 0;
  }
  if (value > 1) {
    return 1;
  }
  return value;
}

/**
 * Checks whether `nextFseq` is newer than `lastFseq` under TUIO 1.1 positive int32
 * (`0..0x7fffffff`) wraparound semantics.
 */
export function isNewerTuioFseq(nextFseq: number, lastFseq: number): boolean {
  if (nextFseq === -1) {
    return true;
  }
  if (lastFseq < 0) {
    return true;
  }
  if (nextFseq === lastFseq) {
    return false;
  }
  // Signed 31-bit modular distance in [0, 2^31 - 1]
  const MOD = 0x80000000;
  const forwardDelta = (((nextFseq - lastFseq) % MOD) + MOD) % MOD;
  // Accept if forward distance is strictly within the forward half of the 31-bit space.
  return forwardDelta > 0 && forwardDelta < 0x40000000;
}

interface TrackedEntry<T> {
  value: T;
  lastSeenAt: number;
}

interface ProfileState<T> {
  readonly active: Map<number, TrackedEntry<T>>;
  readonly pendingSets: Map<number, T>;
  pendingAlive: Set<number> | null;
  source: string | null;
  lastFseq: number;
  lastFrameAt: number;
}

function createProfileState<T>(): ProfileState<T> {
  return {
    active: new Map<number, TrackedEntry<T>>(),
    pendingSets: new Map<number, T>(),
    pendingAlive: null,
    source: null,
    lastFseq: -1,
    lastFrameAt: Number.NEGATIVE_INFINITY,
  };
}

/**
 * Stateful TUIO 1.1 protocol assembler converting incoming OSC packets/messages
 * into atomic {@link TuioFrame} snapshots.
 */
export class TuioParser {
  private readonly cursorTimeoutMs: number;
  private readonly staleSenderResetMs: number;
  private readonly onFrameCallback?: (frame: TuioFrame) => void;
  private readonly nowFn: () => number;
  private readonly clampCoords: boolean;

  private readonly cursorsState = createProfileState<TuioCursor>();
  private readonly objectsState = createProfileState<TuioObject>();
  private readonly blobsState = createProfileState<TuioBlob>();

  constructor(options: TuioParserOptions = {}) {
    this.cursorTimeoutMs = Math.max(0, options.cursorTimeoutMs ?? 3000);
    this.staleSenderResetMs = Math.max(0, options.staleSenderResetMs ?? 2000);
    this.onFrameCallback = options.onFrame;
    this.nowFn = options.now ?? (() => Date.now());
    this.clampCoords = options.clampCoords ?? false;
  }

  /**
   * Decodes a raw binary OSC 1.0 packet (message or `#bundle`) and feeds all
   * TUIO messages into the assembler. Returns all frames committed by this packet.
   */
  feedBuffer(
    data: Uint8Array | ArrayBuffer | ArrayBufferView,
    nowMs: number = this.nowFn(),
  ): TuioFrame[] {
    const packet = decodeOscPacket(data);
    return this.feedPacket(packet, nowMs);
  }

  /**
   * Feeds a decoded {@link OscPacket} (message or `#bundle`) into the assembler.
   */
  feedPacket(packet: OscPacket, nowMs: number = this.nowFn()): TuioFrame[] {
    const frames: TuioFrame[] = [];
    const messages = flattenOscMessages(packet);
    for (const msg of messages) {
      const committed = this.feedMessage(msg, nowMs);
      if (committed !== null) {
        frames.push(committed);
      }
    }
    return frames;
  }

  /**
   * Feeds a single decoded {@link OscMessage}. Returns a committed {@link TuioFrame}
   * when an `fseq` message commits a frame, or `null` otherwise.
   */
  feedMessage(message: OscMessage, nowMs: number = this.nowFn()): TuioFrame | null {
    if (!isTuioProfile(message.address)) {
      return null;
    }

    const command = readStringArg(message.args[0]);
    if (command === null) {
      return null;
    }

    switch (message.address) {
      case '/tuio/2Dcur':
        return this.handleProfileMessage(
          '/tuio/2Dcur',
          this.cursorsState,
          command,
          message.args,
          nowMs,
          (args) => this.parseCursorSet(args),
        );
      case '/tuio/2Dobj':
        return this.handleProfileMessage(
          '/tuio/2Dobj',
          this.objectsState,
          command,
          message.args,
          nowMs,
          (args) => this.parseObjectSet(args),
        );
      case '/tuio/2Dblb':
        return this.handleProfileMessage(
          '/tuio/2Dblb',
          this.blobsState,
          command,
          message.args,
          nowMs,
          (args) => this.parseBlobSet(args),
        );
    }
  }

  /**
   * Expires any active contacts whose last `alive`/`set` update exceeded `cursorTimeoutMs`.
   * Emits synthetic frames (`fseq: -1`) for any profile that had stale contacts removed.
   */
  pruneStale(nowMs: number = this.nowFn()): TuioFrame[] {
    if (this.cursorTimeoutMs <= 0) {
      return [];
    }

    const emitted: TuioFrame[] = [];
    const check = <T>(profile: TuioProfile, state: ProfileState<T>): void => {
      if (state.active.size === 0) {
        return;
      }
      let expiredAny = false;
      for (const [id, entry] of state.active) {
        if (nowMs - entry.lastSeenAt > this.cursorTimeoutMs) {
          state.active.delete(id);
          expiredAny = true;
        }
      }
      if (expiredAny) {
        const frame = this.buildFrame(profile, -1, state.source, nowMs);
        emitted.push(frame);
        this.onFrameCallback?.(frame);
      }
    };

    check('/tuio/2Dcur', this.cursorsState);
    check('/tuio/2Dobj', this.objectsState);
    check('/tuio/2Dblb', this.blobsState);
    return emitted;
  }

  /** Returns a snapshot of currently active `/tuio/2Dcur` cursors. */
  getActiveCursors(): readonly TuioCursor[] {
    return Array.from(this.cursorsState.active.values(), (entry) => entry.value);
  }

  /** Returns a snapshot of currently active `/tuio/2Dobj` objects. */
  getActiveObjects(): readonly TuioObject[] {
    return Array.from(this.objectsState.active.values(), (entry) => entry.value);
  }

  /** Returns a snapshot of currently active `/tuio/2Dblb` blobs. */
  getActiveBlobs(): readonly TuioBlob[] {
    return Array.from(this.blobsState.active.values(), (entry) => entry.value);
  }

  /** Clears all active contacts, staged updates, and sequence tracking state. */
  reset(): void {
    const clear = <T>(state: ProfileState<T>): void => {
      state.active.clear();
      state.pendingSets.clear();
      state.pendingAlive = null;
      state.source = null;
      state.lastFseq = -1;
      state.lastFrameAt = Number.NEGATIVE_INFINITY;
    };
    clear(this.cursorsState);
    clear(this.objectsState);
    clear(this.blobsState);
  }

  private parseCursorSet(args: readonly OscArgument[]): TuioCursor | null {
    const sessionId = readIntArg(args[1]);
    const x = readFloatArg(args[2]);
    const y = readFloatArg(args[3]);
    const vx = readFloatArg(args[4]);
    const vy = readFloatArg(args[5]);
    const accel = readFloatArg(args[6]);
    if (
      sessionId === null ||
      x === null ||
      y === null ||
      vx === null ||
      vy === null ||
      accel === null
    ) {
      return null;
    }
    return {
      sessionId,
      x: maybeClampUnit(x, this.clampCoords),
      y: maybeClampUnit(y, this.clampCoords),
      vx,
      vy,
      accel,
    };
  }

  private parseObjectSet(args: readonly OscArgument[]): TuioObject | null {
    const sessionId = readIntArg(args[1]);
    const classId = readIntArg(args[2]);
    const x = readFloatArg(args[3]);
    const y = readFloatArg(args[4]);
    const angle = readFloatArg(args[5]);
    const vx = readFloatArg(args[6]);
    const vy = readFloatArg(args[7]);
    const vAngle = readFloatArg(args[8]);
    const accel = readFloatArg(args[9]);
    const rotAccel = readFloatArg(args[10]);
    if (
      sessionId === null ||
      classId === null ||
      x === null ||
      y === null ||
      angle === null ||
      vx === null ||
      vy === null ||
      vAngle === null ||
      accel === null ||
      rotAccel === null
    ) {
      return null;
    }
    return {
      sessionId,
      classId,
      x: maybeClampUnit(x, this.clampCoords),
      y: maybeClampUnit(y, this.clampCoords),
      angle,
      vx,
      vy,
      vAngle,
      accel,
      rotAccel,
    };
  }

  private parseBlobSet(args: readonly OscArgument[]): TuioBlob | null {
    const sessionId = readIntArg(args[1]);
    const x = readFloatArg(args[2]);
    const y = readFloatArg(args[3]);
    const angle = readFloatArg(args[4]);
    const width = readFloatArg(args[5]);
    const height = readFloatArg(args[6]);
    const area = readFloatArg(args[7]);
    const vx = readFloatArg(args[8]);
    const vy = readFloatArg(args[9]);
    const vAngle = readFloatArg(args[10]);
    const accel = readFloatArg(args[11]);
    const rotAccel = readFloatArg(args[12]);
    if (
      sessionId === null ||
      x === null ||
      y === null ||
      angle === null ||
      width === null ||
      height === null ||
      area === null ||
      vx === null ||
      vy === null ||
      vAngle === null ||
      accel === null ||
      rotAccel === null
    ) {
      return null;
    }
    return {
      sessionId,
      x: maybeClampUnit(x, this.clampCoords),
      y: maybeClampUnit(y, this.clampCoords),
      angle,
      width,
      height,
      area,
      vx,
      vy,
      vAngle,
      accel,
      rotAccel,
    };
  }

  private handleProfileMessage<T extends { readonly sessionId: number }>(
    profile: TuioProfile,
    state: ProfileState<T>,
    command: string,
    args: readonly OscArgument[],
    nowMs: number,
    parseSet: (args: readonly OscArgument[]) => T | null,
  ): TuioFrame | null {
    switch (command) {
      case 'source': {
        const src = readStringArg(args[1]);
        if (src !== null) {
          state.source = src;
        }
        return null;
      }
      case 'alive': {
        const alive = new Set<number>();
        for (let i = 1; i < args.length; i++) {
          const id = readIntArg(args[i]);
          if (id !== null) {
            alive.add(id);
          }
        }
        state.pendingAlive = alive;
        return null;
      }
      case 'set': {
        const parsed = parseSet(args);
        if (parsed !== null) {
          state.pendingSets.set(parsed.sessionId, parsed);
        }
        return null;
      }
      case 'fseq': {
        const fseq = readIntArg(args[1]);
        if (fseq === null) {
          return null;
        }

        const senderTimedOut =
          this.staleSenderResetMs > 0 &&
          Number.isFinite(state.lastFrameAt) &&
          nowMs - state.lastFrameAt > this.staleSenderResetMs;

        const accept =
          fseq === -1 || senderTimedOut || isNewerTuioFseq(fseq, state.lastFseq);

        if (!accept) {
          // Out-of-order stale frame: discard staged messages without mutating active state.
          state.pendingSets.clear();
          state.pendingAlive = null;
          return null;
        }

        // Apply staged `set` records.
        for (const [id, value] of state.pendingSets) {
          state.active.set(id, { value, lastSeenAt: nowMs });
        }

        // Apply staged `alive` pruning and refresh timestamps of stationary active contacts.
        if (state.pendingAlive !== null) {
          for (const [id, entry] of state.active) {
            if (!state.pendingAlive.has(id)) {
              state.active.delete(id);
            } else {
              entry.lastSeenAt = nowMs;
            }
          }
        }

        // Also expire any contacts that somehow exceeded timeout without an alive refresh.
        if (this.cursorTimeoutMs > 0) {
          for (const [id, entry] of state.active) {
            if (nowMs - entry.lastSeenAt > this.cursorTimeoutMs) {
              state.active.delete(id);
            }
          }
        }

        state.pendingSets.clear();
        state.pendingAlive = null;

        if (fseq !== -1) {
          state.lastFseq = fseq;
        }
        state.lastFrameAt = nowMs;

        const frame = this.buildFrame(profile, fseq, state.source, nowMs);
        this.onFrameCallback?.(frame);
        return frame;
      }
      default:
        return null;
    }
  }

  private buildFrame(
    profile: TuioProfile,
    fseq: number,
    source: string | null,
    timestamp: number,
  ): TuioFrame {
    return {
      profile,
      fseq,
      source,
      timestamp,
      cursors: profile === '/tuio/2Dcur' ? this.getActiveCursors() : [],
      objects: profile === '/tuio/2Dobj' ? this.getActiveObjects() : [],
      blobs: profile === '/tuio/2Dblb' ? this.getActiveBlobs() : [],
    };
  }
}

// ── TUIO 1.1 Bundle Encoders ────────────────────────────────────────────

/**
 * Encodes a TUIO 1.1 `/tuio/2Dcur` frame as a standard OSC 1.0 `#bundle` binary payload.
 */
export function encodeTuio2DCurBundle(options: EncodeTuio2DCurOptions): Uint8Array {
  const messages: OscMessage[] = [];
  if (options.source !== undefined) {
    messages.push(oscMessage('/tuio/2Dcur', [oscString('source'), oscString(options.source)]));
  }

  const aliveIds = options.aliveIds ?? options.cursors.map((cursor) => cursor.sessionId);
  messages.push(
    oscMessage('/tuio/2Dcur', [oscString('alive'), ...aliveIds.map((id) => oscInt(id))]),
  );

  for (const cursor of options.cursors) {
    messages.push(
      oscMessage('/tuio/2Dcur', [
        oscString('set'),
        oscInt(cursor.sessionId),
        oscFloat(cursor.x),
        oscFloat(cursor.y),
        oscFloat(cursor.vx),
        oscFloat(cursor.vy),
        oscFloat(cursor.accel),
      ]),
    );
  }

  messages.push(oscMessage('/tuio/2Dcur', [oscString('fseq'), oscInt(options.fseq)]));
  return encodeOscBundle(messages, options.timetag ?? OSC_IMMEDIATE_TIMETAG);
}

/**
 * Encodes a TUIO 1.1 `/tuio/2Dobj` frame as a standard OSC 1.0 `#bundle` binary payload.
 */
export function encodeTuio2DObjBundle(options: EncodeTuio2DObjOptions): Uint8Array {
  const messages: OscMessage[] = [];
  if (options.source !== undefined) {
    messages.push(oscMessage('/tuio/2Dobj', [oscString('source'), oscString(options.source)]));
  }

  const aliveIds = options.aliveIds ?? options.objects.map((obj) => obj.sessionId);
  messages.push(
    oscMessage('/tuio/2Dobj', [oscString('alive'), ...aliveIds.map((id) => oscInt(id))]),
  );

  for (const obj of options.objects) {
    messages.push(
      oscMessage('/tuio/2Dobj', [
        oscString('set'),
        oscInt(obj.sessionId),
        oscInt(obj.classId),
        oscFloat(obj.x),
        oscFloat(obj.y),
        oscFloat(obj.angle),
        oscFloat(obj.vx),
        oscFloat(obj.vy),
        oscFloat(obj.vAngle),
        oscFloat(obj.accel),
        oscFloat(obj.rotAccel),
      ]),
    );
  }

  messages.push(oscMessage('/tuio/2Dobj', [oscString('fseq'), oscInt(options.fseq)]));
  return encodeOscBundle(messages, options.timetag ?? OSC_IMMEDIATE_TIMETAG);
}

/**
 * Encodes a TUIO 1.1 `/tuio/2Dblb` frame as a standard OSC 1.0 `#bundle` binary payload.
 */
export function encodeTuio2DBlbBundle(options: EncodeTuio2DBlbOptions): Uint8Array {
  const messages: OscMessage[] = [];
  if (options.source !== undefined) {
    messages.push(oscMessage('/tuio/2Dblb', [oscString('source'), oscString(options.source)]));
  }

  const aliveIds = options.aliveIds ?? options.blobs.map((blob) => blob.sessionId);
  messages.push(
    oscMessage('/tuio/2Dblb', [oscString('alive'), ...aliveIds.map((id) => oscInt(id))]),
  );

  for (const blob of options.blobs) {
    messages.push(
      oscMessage('/tuio/2Dblb', [
        oscString('set'),
        oscInt(blob.sessionId),
        oscFloat(blob.x),
        oscFloat(blob.y),
        oscFloat(blob.angle),
        oscFloat(blob.width),
        oscFloat(blob.height),
        oscFloat(blob.area),
        oscFloat(blob.vx),
        oscFloat(blob.vy),
        oscFloat(blob.vAngle),
        oscFloat(blob.accel),
        oscFloat(blob.rotAccel),
      ]),
    );
  }

  messages.push(oscMessage('/tuio/2Dblb', [oscString('fseq'), oscInt(options.fseq)]));
  return encodeOscBundle(messages, options.timetag ?? OSC_IMMEDIATE_TIMETAG);
}
