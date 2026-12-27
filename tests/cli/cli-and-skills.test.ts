import { spawnSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildOxlintConfig,
  createGameProject,
  type BroughtTemplate,
} from '../../src/cli/create.js';
import { runDoctor } from '../../src/cli/doctor.js';
import { DEFAULT_RITMO_SKILLS, syncSkills } from '../../src/cli/sync-skills.js';
import { resolveOwnBroughtRoot, resolvePackageBin } from '../../src/cli/utils.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('syncSkills', () => {
  it('links all 12 skills (8 Ritmo + 3 Pixi + Brought) as real junctions/symlinks without copying', () => {
    const engineRoot = resolveOwnBroughtRoot();
    const projectDir = makeTempDir('brought-skills-test-');

    // Create a fake engine root fixture that mirrors brought's node_modules + guarantees skills/brought/SKILL.md exists.
    const fixtureEngine = makeTempDir('brought-engine-fixture-');
    writeFileSync(
      path.join(fixtureEngine, 'package.json'),
      JSON.stringify({ name: 'brought', version: '0.1.0' }),
      'utf8',
    );
    mkdirSync(path.join(fixtureEngine, 'skills', 'brought'), { recursive: true });
    writeFileSync(
      path.join(fixtureEngine, 'skills', 'brought', 'SKILL.md'),
      '---\nname: brought\ndescription: test\n---\n',
      'utf8',
    );

    // Link node_modules into fixtureEngine so @typeonce/ritmo, pixi.js, @pixi/3d, @pixi/sound resolve cleanly.
    const engineNodeModules = path.join(engineRoot, 'node_modules');
    symlinkSync(
      engineNodeModules,
      path.join(fixtureEngine, 'node_modules'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );

    const first = syncSkills({ dir: projectDir, engineRoot: fixtureEngine });
    expect(first.missing).toEqual([]);
    expect(first.skippedCopied).toEqual([]);
    expect(first.entries.length).toBe(12);
    expect(first.linked.length).toBe(12);

    const expectedNames = [
      ...DEFAULT_RITMO_SKILLS,
      'pixijs',
      'pixijs-3d',
      'pixijs-sound',
      'brought',
    ];

    for (const skillName of expectedNames) {
      const linkPath = path.join(projectDir, '.agents', 'skills', skillName);
      const stat = lstatSync(linkPath);
      expect(stat.isSymbolicLink(), `${skillName} must be a symlink/junction`).toBe(true);
      expect(existsSync(path.join(linkPath, 'SKILL.md'))).toBe(true);
    }

    // Second run is idempotent -> all unchanged.
    const second = syncSkills({ dir: projectDir, engineRoot: fixtureEngine });
    expect(second.unchanged.length).toBe(12);
    expect(second.linked.length).toBe(0);
    expect(second.updated.length).toBe(0);

    // Stale link repair: point `pixijs` at a different dir, then re-sync.
    const wrongTarget = makeTempDir('brought-wrong-skill-');
    const pixiLink = path.join(projectDir, '.agents', 'skills', 'pixijs');
    unlinkSync(pixiLink);
    symlinkSync(wrongTarget, pixiLink, process.platform === 'win32' ? 'junction' : 'dir');

    const third = syncSkills({ dir: projectDir, engineRoot: fixtureEngine });
    expect(third.updated).toEqual(['pixijs']);
    expect(lstatSync(pixiLink).isSymbolicLink()).toBe(true);
    expect(existsSync(path.join(pixiLink, 'SKILL.md'))).toBe(true);

    // Copied directory is not clobbered unless force: true.
    unlinkSync(pixiLink);
    mkdirSync(pixiLink, { recursive: true });
    writeFileSync(path.join(pixiLink, 'SKILL.md'), 'copied', 'utf8');

    const fourth = syncSkills({ dir: projectDir, engineRoot: fixtureEngine });
    expect(fourth.skippedCopied).toEqual(['pixijs']);
    expect(lstatSync(pixiLink).isSymbolicLink()).toBe(false);

    const fifth = syncSkills({ dir: projectDir, engineRoot: fixtureEngine, force: true });
    expect(fifth.updated).toEqual(['pixijs']);
    expect(lstatSync(pixiLink).isSymbolicLink()).toBe(true);
  });
});

describe('createGameProject + oxlint + ritmo-devtools lint', () => {
  it('generates a flat .oxlintrc.json with all 22 ritmo/* rules and headless package blocks', () => {
    const cfg = buildOxlintConfig();
    expect(cfg.extends).toBeUndefined();
    expect(cfg.jsPlugins).toEqual(['@typeonce/oxlint-plugin-ritmo']);

    const topRules = Object.keys(cfg.rules as Record<string, unknown>);
    const overrides = cfg.overrides as Array<{ files: string[]; rules: Record<string, unknown> }>;
    const simRules = Object.keys(overrides[0]!.rules);

    expect(topRules.length).toBe(10);
    expect(simRules.length).toBe(12);
    expect(topRules.length + simRules.length).toBe(22);

    const headlessRule = overrides[0]!.rules['ritmo/keep-simulation-headless'] as [
      string,
      { packages: string[] },
    ];
    expect(headlessRule[0]).toBe('error');
    expect(headlessRule[1].packages).toEqual(
      expect.arrayContaining([
        'brought/render',
        'brought/audio',
        'brought/electron',
        'pixi.js',
        '@pixi/3d',
        '@pixi/sound',
      ]),
    );
  });

  const templates: readonly BroughtTemplate[] = ['mixed', '2d', '3d'];

  for (const template of templates) {
    it(`scaffolds a valid "${template}" game that passes oxlint and ritmo-devtools lint on the first try`, () => {
      const engineRoot = resolveOwnBroughtRoot();
      const projectDir = makeTempDir(`brought-create-${template}-`);
      const result = createGameProject({
        dir: projectDir,
        template,
        engine: `file:${engineRoot}`,
        name: `Test ${template.toUpperCase()} Game`,
      });

      expect(result.template).toBe(template);
      expect(existsSync(path.join(projectDir, 'pnpm-workspace.yaml'))).toBe(true);
      expect(existsSync(path.join(projectDir, 'brought.config.json'))).toBe(true);
      expect(existsSync(path.join(projectDir, 'electron-builder.yml'))).toBe(true);
      expect(existsSync(path.join(projectDir, 'AGENTS.md'))).toBe(true);
      expect(readFileSync(path.join(projectDir, 'README.md'), 'utf8')).toContain('brought/testing');
      expect(readFileSync(path.join(projectDir, 'README.md'), 'utf8')).toContain('verifyDeterminism');
      expect(readFileSync(path.join(projectDir, 'AGENTS.md'), 'utf8')).toContain('pixijs-3d');
      expect(readFileSync(path.join(projectDir, 'AGENTS.md'), 'utf8')).toContain('assertSnapshotRoundTrip');
      expect(readFileSync(path.join(projectDir, '.gitignore'), 'utf8')).toContain('.agents/skills/');
      const scaffoldPkg = JSON.parse(
        readFileSync(path.join(projectDir, 'package.json'), 'utf8'),
      ) as { scripts: Record<string, string> };
      expect(scaffoldPkg.scripts.lint).toBe('oxlint --type-aware');

      // Link engine node_modules so oxlint --type-aware and ritmo-devtools lint run directly against the scaffold.
      symlinkSync(
        path.join(engineRoot, 'node_modules'),
        path.join(projectDir, 'node_modules'),
        process.platform === 'win32' ? 'junction' : 'dir',
      );
      syncSkills({ dir: projectDir, engineRoot });

      const oxlintBin = resolvePackageBin(projectDir, 'oxlint', 'oxlint', [engineRoot]);
      expect(oxlintBin).not.toBeNull();
      const oxlintRes = spawnSync(process.execPath, [oxlintBin!, '--type-aware'], {
        cwd: projectDir,
        encoding: 'utf8',
      });
      expect(
        oxlintRes.status,
        `oxlint failed for ${template}:\n${oxlintRes.stdout}\n${oxlintRes.stderr}`,
      ).toBe(0);

      const devtoolsBin = resolvePackageBin(
        projectDir,
        '@typeonce/ritmo-devtools',
        'ritmo-devtools',
        [engineRoot],
      );
      expect(devtoolsBin).not.toBeNull();
      const lintRes = spawnSync(process.execPath, [devtoolsBin!, 'lint', 'src/lint.ts'], {
        cwd: projectDir,
        encoding: 'utf8',
      });
      expect(
        lintRes.status,
        `ritmo-devtools lint failed for ${template}:\n${lintRes.stdout}\n${lintRes.stderr}`,
      ).toBe(0);
      expect(lintRes.stdout).toContain('0 warnings');
      expect(lintRes.stdout).not.toContain('skill-not-linked');
      expect(lintRes.stdout).not.toContain('uncovered-simulation-module');
      expect(lintRes.stdout).not.toContain('missing-oxlint-rule');
      expect(lintRes.stdout).not.toContain('mismatched-versions');

      const doctor = runDoctor(projectDir);
      expect(doctor.ok).toBe(true);
    });
  }
});
