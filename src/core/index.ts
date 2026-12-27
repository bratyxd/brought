/**
 * `brought/core` — 100% headless-safe deterministic ECS, math, schema, and
 * runtime utilities built on `@typeonce/ritmo` and Zod 4.
 *
 * Contains ZERO DOM, PixiJS, Web Audio, or Electron runtime imports so
 * simulation code and headless Node tests can import it freely.
 */

// Shared runtime-agnostic engine contracts and canonical defaults
export * from '../shared/types';

// @typeonce/ritmo (named namespaces + umbrella namespace)
export * from '@typeonce/ritmo';
export * as Ritmo from '@typeonce/ritmo';

// @typeonce/ritmo-math (named namespaces + umbrella namespace)
export * from '@typeonce/ritmo-math';
export * as RitmoMath from '@typeonce/ritmo-math';

// @typeonce/ritmo-browser (named namespaces + umbrella namespace; omits colliding `packageTag`)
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

// @typeonce/ritmo-render (named namespaces + umbrella namespace; omits colliding `packageTag`)
export { NodeRegistry, RenderSync } from '@typeonce/ritmo-render';
export * as RitmoRender from '@typeonce/ritmo-render';

// @typeonce/ritmo-netcode (named namespaces + umbrella namespace)
export * from '@typeonce/ritmo-netcode';
export * as RitmoNetcode from '@typeonce/ritmo-netcode';

// Zod 4 default schema library
export { z } from 'zod';

// Brought Zod 4 + Ritmo helpers & prebuilt schemas
export * from './zod';

// Deterministic 3D & quaternion math helpers
export * from './math3d';

// Reusable 2D / 3D transform Schema.fragment factories
export * from './fragments';

// Fixed-step clock, game config, noop audio, and safe desktop bridge helpers
export * from './runtime';
