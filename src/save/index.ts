/**
 * `brought/save` — Bring-inspired 3-lane crash-safe Unified Saving System.
 *
 * Builds directly on `SaveStorageService`, `SaveSlotMeta`, `SaveSlotEnvelope`,
 * and `BroughtDesktopStorageBridge` from `src/shared/types.ts` with zero external
 * dependencies:
 * - Path hardening (`sanitizeSaveKey`, Windows reserved device names, 224-byte UTF-8 cap)
 * - IEEE CRC32 + Web Streams compression (`gzip`/`deflate`, automatic fallback to `'none'` when unavailable) with streaming zip-bomb guard
 * - Binary `BSAV` container + Bring-style `SaveChunkWriter`/`SaveChunkReader`
 * - 3-lane `createUnifiedSaveSystem` (Raw JSON / Envelope / Chunked) with per-slot FIFO queue & `.bak` recovery
 * - Storage backends (`Memory`, `LocalStorage`, `IndexedDB`, `Desktop`, `Auto`, plus `steam-cloud` via `brought/steam`)
 * - `createGameSaveCoordinator` for Ritmo `Snapshot` + migrations, profile/settings, and portable export/import
 *
 * Host/view/meta layer only — NEVER import inside deterministic `src/sim/`.
 */

export * from './paths';
export * from './codec';
export * from './worker';
export * from './backends';
export * from './unified';
export * from './coordinator';
