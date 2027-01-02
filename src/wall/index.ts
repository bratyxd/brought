/**
 * `brought/wall` — Host/view interactive wall input drivers, OSC 1.0 binary
 * codec, and TUIO 1.1 stateful frame assembler.
 *
 * Use `brought/wall` in host/view code (browser builds, Electron shells, TUIO
 * relays, and live `WallInput.create()` drivers).
 *
 * For deterministic simulation code (`src/sim/`), import from `brought/wall/sim`
 * instead (`WallSnapshot`, `wallToStage`, `createIdleWallSnapshot`,
 * `createScriptedWallInput`, `WallSimInput`, and pure types — zero `Date.now()`,
 * `setTimeout`, `WebSocket`, or `globalThis` host I/O).
 */

// Isolated TUIO 1.1 & wall/hub contract types (zero coupling into src/shared/types.ts)
export type {
  BroughtDesktopHubBridge,
  BroughtDesktopTuioBridge,
  BroughtHubConfig,
  BroughtHubMessage,
  BroughtTuioConfig,
  TuioBlob,
  TuioBridgeStatus,
  TuioCursor,
  TuioFrame,
  TuioObject,
  TuioProfile,
} from './types.js';

// Pure simulation-safe wall input helpers (canonical module is `brought/wall/sim`)
export { WallSimInput } from './sim.js';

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
  getDesktopTuioBridge,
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
