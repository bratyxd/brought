/**
 * `brought/logging` — Bring-inspired structured logging, global error capture,
 * simulation event drain, privacy redaction, and Diagnostic Feedback Bundles.
 *
 * Host/view/meta layer only — NEVER import inside deterministic `src/sim/`.
 * Emit typed `SimLogEvent`s from simulation systems and drain them in host code
 * via `drainSimLogEvents()`.
 */

export * from './types';
export * from './format';
export * from './redact';
export * from './worker';
export * from './logger';
export * from './sim-bridge';
export * from './diagnostics';
