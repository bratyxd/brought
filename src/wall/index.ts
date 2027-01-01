/**
 * `brought/wall` — 100% headless-safe, zero-dependency interactive wall input,
 * OSC 1.0 binary codec, and TUIO 1.1 stateful frame assembler.
 *
 * Safe to import directly in deterministic Ritmo simulation code (`src/sim/`),
 * headless Node Vitest suites, browser builds, and Electron shells.
 */

// Shared TUIO 1.1 contract types
export type {
  TuioBlob,
  TuioBridgeStatus,
  TuioCursor,
  TuioFrame,
  TuioObject,
  TuioProfile,
} from '../shared/types.js';

// Pure-TS OSC 1.0 binary codec
export {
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
  type DecodeOscOptions,
  type OscArgument,
  type OscBundle,
  type OscMessage,
  type OscPacket,
  type OscTimetag,
} from './osc.js';

// Pure-TS TUIO 1.1 stateful frame assembler & encoders
export {
  TuioParser,
  encodeTuio2DBlbBundle,
  encodeTuio2DCurBundle,
  encodeTuio2DObjBundle,
  isNewerTuioFseq,
  isTuioProfile,
  type EncodeTuio2DBlbOptions,
  type EncodeTuio2DCurOptions,
  type EncodeTuio2DObjOptions,
  type TuioParserOptions,
} from './tuio.js';

// Ritmo-native WallInput source + drivers + helpers
export {
  WallInput,
  createIdleWallSnapshot,
  createScriptedWallInput,
  createWallInput,
  wallToStage,
  type AttachPostMessageOptions,
  type AttachPointerFallbackOptions,
  type AttachTuioWebSocketOptions,
  type ScriptedWallInput,
  type WallBlurTarget,
  type WallInputDevice,
  type WallInputOptions,
  type WallMessageEventLike,
  type WallPoint,
  type WallPointInput,
  type WallPointPhase,
  type WallPointSource,
  type WallPointerEventLike,
  type WallPointerFallbackHandle,
  type WallPointerTarget,
  type WallPostMessageTarget,
  type WallSnapshot,
  type WallTimeline,
  type WallTimelineEntry,
  type WallWebSocketLike,
} from './input.js';
