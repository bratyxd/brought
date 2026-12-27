/**
 * Root entry for `brought`.
 *
 * Intentionally re-exports ONLY runtime-agnostic shared types and `brought/core`
 * (ZERO DOM, PixiJS, Web Audio, or Electron runtime imports) so simulation code
 * importing from `'brought'` stays 100% headless-safe and satisfies
 * `ritmo/keep-simulation-headless`.
 */
export * from './core/index';
