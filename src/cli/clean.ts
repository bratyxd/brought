import { existsSync, rmSync } from 'node:fs';
import path from 'node:path';
import { readJsonFile } from './utils.js';

export interface CleanCommandOptions {
  /** Game project directory. Defaults to `process.cwd()`. */
  readonly dir?: string;
  /** Report target directories without deleting them. Defaults to `false`. */
  readonly dryRun?: boolean;
}

export interface CleanProjectResult {
  readonly projectDir: string;
  readonly dryRun: boolean;
  readonly removed: readonly string[];
  readonly skipped: readonly string[];
}

function isStrictSubpath(parentDir: string, candidate: string): boolean {
  const rel = path.relative(parentDir, candidate);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

/**
 * Safely cleans Brought build and replay artifacts (`dist-web/` or configured `web.outDir`,
 * `release/`, and `.replays/`) strictly inside `projectDir`.
 */
export function cleanProject(options: CleanCommandOptions = {}): CleanProjectResult {
  const projectDir = path.resolve(options.dir ?? process.cwd());
  const dryRun = options.dryRun === true;

  const cfg = readJsonFile<{
    readonly web?: { readonly outDir?: unknown };
    readonly desktop?: { readonly distWebDir?: unknown };
  }>(path.join(projectDir, 'brought.config.json'));

  const candidateNames = new Set<string>(['dist-web', 'release', '.replays']);
  if (typeof cfg?.web?.outDir === 'string' && cfg.web.outDir.trim().length > 0) {
    candidateNames.add(cfg.web.outDir.trim());
  }
  if (typeof cfg?.desktop?.distWebDir === 'string' && cfg.desktop.distWebDir.trim().length > 0) {
    candidateNames.add(cfg.desktop.distWebDir.trim());
  }

  const removed: string[] = [];
  const skipped: string[] = [];

  for (const name of [...candidateNames].sort()) {
    const fullPath = path.resolve(projectDir, name);
    if (!isStrictSubpath(projectDir, fullPath)) {
      skipped.push(name);
      continue;
    }
    if (!existsSync(fullPath)) {
      skipped.push(name);
      continue;
    }
    if (!dryRun) {
      rmSync(fullPath, { recursive: true, force: true });
    }
    removed.push(name);
  }

  return {
    projectDir,
    dryRun,
    removed,
    skipped,
  };
}

export function runCleanCommand(options: CleanCommandOptions = {}): number {
  const result = cleanProject(options);
  if (result.removed.length === 0) {
    console.log(`[brought] Nothing to clean in ${result.projectDir}.`);
    return 0;
  }

  const verb = result.dryRun ? 'Would remove' : 'Removed';
  for (const target of result.removed) {
    console.log(`[brought] ${verb}: ${target}`);
  }
  return 0;
}
