/**
 * `brought/core` — 100% headless-safe deterministic ECS, math, schema,
 * spatial/pathfinding, gameplay, tilemap, persistence, and runtime utilities
 * built on `@typeonce/ritmo` and Zod 4.
 *
 * Contains ZERO DOM, PixiJS, `@typeonce/ritmo-render`, Web Audio, or Electron
 * runtime imports so simulation code (`src/sim/`) and headless Node tests can
 * import it freely.
 */

// Shared runtime-agnostic engine contracts and canonical defaults
export * from '../shared/types';

// @typeonce/ritmo (named namespaces + umbrella namespace)
export * from '@typeonce/ritmo';
export * as Ritmo from '@typeonce/ritmo';

// @typeonce/ritmo-math (named namespaces + umbrella namespace)
export * from '@typeonce/ritmo-math';
export * as RitmoMath from '@typeonce/ritmo-math';

// @typeonce/ritmo-browser (named namespaces + umbrella namespace; omits colliding `packageTag`).
// Note: `BrowserHostClock`, `BrowserTickSource`, and `BrowserVisibility` are pure,
// parameter-injected host-side adapters (zero DOM/global reads at import or call time)
// intended to be wired in host/view entrypoints rather than called inside `src/sim/` systems.
export {
  BrowserHostClock,
  BrowserTickSource,
  BrowserVisibility,
  Controls,
  Gamepad,
  InputCapture,
  Keyboard,
  Pointer,
  Touch,
} from '@typeonce/ritmo-browser';
export * as RitmoBrowser from '@typeonce/ritmo-browser';

// @typeonce/ritmo-netcode (named namespaces + umbrella namespace)
export * from '@typeonce/ritmo-netcode';
export * as RitmoNetcode from '@typeonce/ritmo-netcode';

// Zod 4 default schema library
export { z } from 'zod';

// Brought Zod 4 + Ritmo helpers & prebuilt schemas
export * from './zod';

// Deterministic 3D, quaternion, spring, and bounds/intersection math helpers
export * from './math3d';

// Reusable 2D / 3D transform Schema.fragment factories
export * from './fragments';

// Deterministic 2D / 3D sim transform hierarchy & previous-transform systems
export * from './hierarchy';

// Deterministic ephemeral / rollback-safe 2D & 3D spatial hashes
export * from './spatial';

// Deterministic Grid 2D & Graph A* pathfinding and rollback-safe FlowField wrapper
export * from './pathfinding';

// Deterministic gameplay utilities (easings, tick tweens, buffers, multi-clock, level spawner, noise, steering, host event consumer)
export * from './gameplay';

// Pure headless Tiled (.tmj) & LDtk (.ldtk) tilemap parsers and collider/spawn extractors
export * from './tilemap';

// Pure headless in-memory save store & SaveStorageService contract (zero DOM/localStorage/Date).
// Note: For browser/desktop/Steam persistence (`createAutoSaveStore`, IndexedDB, localStorage, Electron `userData`,
// Steam Cloud) and 3-lane CRC32/gzip/chunked + `.bak` recovery (`createGameSaveCoordinator`), use `brought/save`.
export * from './persistence';

// Pure deterministic simulation log event schema & zero-side-effect no-op logger
export {
  SimLogEventSchema,
  SimLogLevelSchema,
  createNoopLogger,
  type SimLogEvent,
  type SimLogEventLike,
} from '../logging/sim-bridge';
export type {
  ActiveLogLevel,
  BroughtLogger,
  LogData,
  LogDataInput,
  LogLevel,
  LogQueryOptions,
  LogRecord,
  LogSink,
  LogStats,
} from '../logging/types';

// Fixed-step clock, canonical config resolver, noop/recording audio spies, and safe desktop/Steam bridge helpers
export * from './runtime';
