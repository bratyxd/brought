import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import * as coreMod from '../../src/core/index';
import * as saveMod from '../../src/save/index';

interface ScanFinding {
  readonly file: string;
  readonly line: number;
  readonly column: number;
  readonly rule: string;
  readonly snippet: string;
}

interface ScanPackageReport {
  readonly name: string;
  readonly files: number;
  readonly findings: readonly ScanFinding[];
}

interface ScanReport {
  readonly entry: string;
  readonly files: number;
  readonly packages: readonly ScanPackageReport[];
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');
const RITMO_DEVTOOLS_CLI = path.join(
  REPO_ROOT,
  'node_modules/@typeonce/ritmo-devtools/dist/cli.js',
);

function runDependencyScan(entryRelativePath: string): ScanReport {
  const result = spawnSync(
    process.execPath,
    [RITMO_DEVTOOLS_CLI, 'scan', entryRelativePath, '--json'],
    {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    },
  );
  if (result.status !== 0) {
    throw new Error(
      `ritmo-devtools scan failed for ${entryRelativePath} (exit ${String(result.status)}):\n${result.stderr || result.stdout}`,
    );
  }
  return JSON.parse(result.stdout) as ScanReport;
}

function getBroughtFindings(report: ScanReport): readonly ScanFinding[] {
  const pkg = report.packages.find((p) => p.name === 'brought');
  return pkg?.findings ?? [];
}

describe('headless simulation purity scan & brought/core vs brought/save separation', () => {
  it('keeps brought/core free of host save stores, localStorage, wall-clock Date, and createAutoSaveStore collisions', () => {
    // Zero symbol collision with brought/save's createAutoSaveStore
    expect('createAutoSaveStore' in coreMod).toBe(false);
    expect('createWebSaveStore' in coreMod).toBe(false);
    expect('createDesktopSaveStore' in coreMod).toBe(false);

    // Pure headless persistence keeps only createMemorySaveStore in brought/core
    expect('createMemorySaveStore' in coreMod).toBe(true);
    expect('createSaveSlotManager' in coreMod).toBe(false);

    // Host save persistence lives exclusively in brought/save
    expect('createAutoSaveStore' in saveMod).toBe(true);
    expect(typeof saveMod.createAutoSaveStore).toBe('function');

    // Source-level static check on src/core/persistence.ts (comment-stripped)
    const persistenceSrc = readFileSync(
      path.join(REPO_ROOT, 'src/core/persistence.ts'),
      'utf8',
    )
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '');
    expect(persistenceSrc).not.toMatch(/\blocalStorage\b/);
    expect(persistenceSrc).not.toMatch(/\bnew\s+Date\b/);
    expect(persistenceSrc).not.toMatch(/\bDate\.now\b/);
    expect(persistenceSrc).not.toMatch(/\bperformance\.now\b/);
  });

  it(
    'reports 0 brought findings via ritmo-devtools scan on all headless source entries',
    () => {
      const sourceEntries = [
        'src/index.ts',
        'src/core/index.ts',
        'src/physics2d/index.ts',
        'src/physics3d/index.ts',
        'src/wall/sim.ts',
      ] as const;

      for (const entry of sourceEntries) {
        const report = runDependencyScan(entry);
        const findings = getBroughtFindings(report);
        expect(
          findings,
          `Expected 0 brought findings for ${entry}, got: ${JSON.stringify(findings)}`,
        ).toEqual([]);
      }
    },
    60_000,
  );

  it(
    'reports 0 brought findings via ritmo-devtools scan on all built dist headless entries',
    () => {
      const distEntries = [
        'dist/index.js',
        'dist/core/index.js',
        'dist/physics2d/index.js',
        'dist/physics3d/index.js',
        'dist/wall/sim.js',
      ] as const;

      for (const entry of distEntries) {
        const abs = path.join(REPO_ROOT, entry);
        expect(
          existsSync(abs),
          `Expected built artifact ${entry} to exist (run pnpm run build first)`,
        ).toBe(true);

        const report = runDependencyScan(entry);
        const findings = getBroughtFindings(report);
        expect(
          findings,
          `Expected 0 brought findings for ${entry}, got: ${JSON.stringify(findings)}`,
        ).toEqual([]);
      }
    },
    60_000,
  );
});
