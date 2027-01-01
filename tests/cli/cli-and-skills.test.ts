import { spawnSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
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
  BROUGHT_PACKAGE_VERSION,
  buildOxlintConfig,
  createGameProject,
  getBroughtReleaseTarballUrl,
  type BroughtTemplate,
} from '../../src/cli/create.js';
import { runDoctor } from '../../src/cli/doctor.js';
import { DEFAULT_RITMO_SKILLS, syncSkills } from '../../src/cli/sync-skills.js';
import {
  getBroughtReleaseTarballUrl as getReleaseUrlFromUtils,
  resolveOwnBroughtRoot,
  resolvePackageBin,
} from '../../src/cli/utils.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function linkEngineNodeModules(projectDir: string, engineRoot: string): void {
  const targetNm = path.join(projectDir, 'node_modules');
  mkdirSync(targetNm, { recursive: true });
  const sourceNm = path.join(engineRoot, 'node_modules');
  for (const entry of readdirSync(sourceNm)) {
    symlinkSync(
      path.join(sourceNm, entry),
      path.join(targetNm, entry),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
  }
  symlinkSync(
    engineRoot,
    path.join(targetNm, 'brought'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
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

    const fixtureEngine = makeTempDir('brought-engine-fixture-');
    writeFileSync(
      path.join(fixtureEngine, 'package.json'),
      JSON.stringify({ name: 'brought', version: '0.2.2' }),
      'utf8',
    );
    mkdirSync(path.join(fixtureEngine, 'skills', 'brought'), { recursive: true });
    writeFileSync(
      path.join(fixtureEngine, 'skills', 'brought', 'SKILL.md'),
      '---\nname: brought\ndescription: test\n---\n',
      'utf8',
    );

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

describe('createGameProject + tsc + oxlint + ritmo-devtools lint + vitest', () => {
  it('defaults --engine to the GitHub Release .tgz tarball URL and accepts explicit overrides', () => {
    expect(BROUGHT_PACKAGE_VERSION).toBe('0.2.2');
    expect(getBroughtReleaseTarballUrl).toBe(getReleaseUrlFromUtils);
    expect(getBroughtReleaseTarballUrl()).toBe(
      'https://github.com/bratyxd/brought/releases/download/v0.2.2/brought-0.2.2.tgz',
    );
    expect(getBroughtReleaseTarballUrl('0.3.0')).toBe(
      'https://github.com/bratyxd/brought/releases/download/v0.3.0/brought-0.3.0.tgz',
    );
    expect(getBroughtReleaseTarballUrl('v0.3.0')).toBe(
      'https://github.com/bratyxd/brought/releases/download/v0.3.0/brought-0.3.0.tgz',
    );

    const defaultProjectDir = makeTempDir('brought-default-engine-');
    createGameProject({
      dir: defaultProjectDir,
      template: '2d',
      name: 'Default Engine Test',
    });
    const defaultPkg = JSON.parse(
      readFileSync(path.join(defaultProjectDir, 'package.json'), 'utf8'),
    ) as { dependencies: Record<string, string> };
    expect(defaultPkg.dependencies.brought).toBe(
      'https://github.com/bratyxd/brought/releases/download/v0.2.2/brought-0.2.2.tgz',
    );

    const defaultAgents = readFileSync(path.join(defaultProjectDir, 'AGENTS.md'), 'utf8');
    expect(defaultAgents).toContain('## How to Get / Install Brought');
    expect(defaultAgents).toContain(
      'https://github.com/bratyxd/brought/releases/download/v0.2.2/brought-0.2.2.tgz',
    );
    expect(defaultAgents).toContain('file:../../../../engines/brought');
    expect(defaultAgents).toContain('Git & Worktree Workflow for Game Development');
    expect(defaultAgents).toContain('git init');
    expect(defaultAgents).toContain('git worktree add');

    const defaultReadme = readFileSync(path.join(defaultProjectDir, 'README.md'), 'utf8');
    expect(defaultReadme).toContain('## How to Get / Install Brought');
    expect(defaultReadme).toContain(
      'https://github.com/bratyxd/brought/releases/download/v0.2.2/brought-0.2.2.tgz',
    );
    expect(defaultReadme).toContain('file:../../../../engines/brought');

    const overrideProjectDir = makeTempDir('brought-override-engine-');
    createGameProject({
      dir: overrideProjectDir,
      template: '2d',
      engine: 'file:../../../../engines/brought',
    });
    const overridePkg = JSON.parse(
      readFileSync(path.join(overrideProjectDir, 'package.json'), 'utf8'),
    ) as { dependencies: Record<string, string> };
    expect(overridePkg.dependencies.brought).toBe('file:../../../../engines/brought');
  });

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
        'brought/logging',
        'brought/save',
        'brought/liveops',
        'pixi.js',
        '@pixi/3d',
        '@pixi/sound',
      ]),
    );
    // Prefix matching in @typeonce/oxlint-plugin-ritmo would falsely block sim-safe `brought/wall/sim`.
    expect(headlessRule[1].packages).not.toContain('brought/wall');
  });

  const templates: readonly BroughtTemplate[] = ['mixed', '2d', '3d'];

  for (const template of templates) {
    it(`scaffolds a real "${template}" game wiring RenderSync, HMR, Controls, Audio, ritmo-tools, and brought/testing`, () => {
      const engineRoot = resolveOwnBroughtRoot();
      const projectDir = makeTempDir(`brought-create-${template}-`);
      const result = createGameProject({
        dir: projectDir,
        template,
        engine: `file:${engineRoot}`,
        name: `Test ${template.toUpperCase()} Game`,
        physics: true,
        audio: true,
        netcode: true,
        liveops: true,
      });

      expect(result.template).toBe(template);
      expect(result.features).toEqual({
        physics: true,
        audio: true,
        netcode: true,
        liveops: true,
      });
      expect(existsSync(path.join(projectDir, 'pnpm-workspace.yaml'))).toBe(true);
      expect(existsSync(path.join(projectDir, 'brought.config.json'))).toBe(true);
      expect(existsSync(path.join(projectDir, 'electron-builder.yml'))).toBe(true);
      expect(existsSync(path.join(projectDir, 'vitest.browser.config.ts'))).toBe(true);
      expect(existsSync(path.join(projectDir, 'tests', 'webgpu.browser.test.ts'))).toBe(true);
      expect(existsSync(path.join(projectDir, 'src', 'view', 'render.ts'))).toBe(true);
      expect(existsSync(path.join(projectDir, 'src', 'view', 'audio.ts'))).toBe(true);
      expect(existsSync(path.join(projectDir, 'src', 'sim', 'physics.ts'))).toBe(true);
      expect(existsSync(path.join(projectDir, 'src', 'sim', 'netcode.ts'))).toBe(true);
      expect(existsSync(path.join(projectDir, 'src', 'meta', 'liveops.ts'))).toBe(true);
      expect(existsSync(path.join(projectDir, 'tests', 'liveops.test.ts'))).toBe(true);

      const pkg = JSON.parse(readFileSync(path.join(projectDir, 'package.json'), 'utf8')) as {
        scripts: Record<string, string>;
        dependencies: Record<string, string>;
        devDependencies: Record<string, string>;
      };
      expect(pkg.scripts.prepare).toBe('brought sync-skills');
      expect(pkg.scripts['test:browser']).toContain('vitest.browser.config.ts');
      expect(pkg.scripts['test:smoke']).toContain('--smoke');
      expect(pkg.scripts.lint).toBe('oxlint --type-aware');
      expect(pkg.devDependencies['@typeonce/ritmo-tools']).toBeDefined();
      expect(pkg.dependencies['@typeonce/ritmo-netcode']).toBeDefined();

      const mainSrc = readFileSync(path.join(projectDir, 'src', 'main.ts'), 'utf8');
      expect(mainSrc).toContain('import.meta.hot');
      expect(mainSrc).toContain('import.meta.hot.dispose');
      expect(mainSrc).toContain('frame.alpha');
      expect(mainSrc).toContain('config.targetFps');
      expect(mainSrc).toContain('createBroughtLogger');
      expect(mainSrc).toContain('createUnifiedSaveSystem');
      expect(mainSrc).toContain('saveSystem.dispose()');
      expect(mainSrc).toContain('config.liveops?.storageKey');
      expect(mainSrc).toContain('exportDiagnosticBundle');
      expect(mainSrc).toContain('createGameLiveOps');

      const agentsMd = readFileSync(path.join(projectDir, 'AGENTS.md'), 'utf8');
      expect(agentsMd).toContain('brought/logging');
      expect(agentsMd).toContain('brought/save');
      expect(agentsMd).toContain('brought/liveops');
      expect(agentsMd).toContain('brought/wall/sim');
      expect(agentsMd).toContain('brought/wall');
      expect(agentsMd).toContain('exportDiagnosticBundle');

      const readmeMd = readFileSync(path.join(projectDir, 'README.md'), 'utf8');
      expect(readmeMd).toContain('pnpm run clean');
      expect(readmeMd).toContain('brought draco');
      expect(readmeMd).toContain('scan | verify | keyboard | layout');

      const renderSrc = readFileSync(path.join(projectDir, 'src', 'view', 'render.ts'), 'utf8');
      expect(renderSrc).toContain('RenderSync.system');
      expect(renderSrc).toContain('RenderSync.interpolate');

      const lintSrc = readFileSync(path.join(projectDir, 'src', 'lint.ts'), 'utf8');
      expect(lintSrc).toContain('describe: { render }');

      const simTestSrc = readFileSync(path.join(projectDir, 'tests', 'sim.test.ts'), 'utf8');
      expect(simTestSrc).toContain('brought/testing');
      expect(simTestSrc).toContain('verifyDeterminism');
      expect(simTestSrc).toContain('assertSnapshotRoundTrip');
      expect(simTestSrc).toContain('assertRollbackDeterminism');

      const builderYml = readFileSync(path.join(projectDir, 'electron-builder.yml'), 'utf8');
      expect(builderYml).toContain('!node_modules/brought/dist/electron/**/*.d.ts');
      expect(builderYml).toContain('!node_modules/brought/dist/electron/**/*.map');
      expect(builderYml).toContain('public.app-category.games');
      expect(builderYml).toContain('category: Game');

      linkEngineNodeModules(projectDir, engineRoot);
      syncSkills({ dir: projectDir, engineRoot });

      const tscBin = resolvePackageBin(projectDir, 'typescript', 'tsc', [engineRoot]);
      expect(tscBin).not.toBeNull();
      const tscRes = spawnSync(process.execPath, [tscBin!, '--noEmit'], {
        cwd: projectDir,
        encoding: 'utf8',
      });
      expect(
        tscRes.status,
        `tsc failed for ${template}:\n${tscRes.stdout}\n${tscRes.stderr}`,
      ).toBe(0);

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

      const vitestBin = resolvePackageBin(projectDir, 'vitest', 'vitest', [engineRoot]);
      expect(vitestBin).not.toBeNull();
      const vitestRes = spawnSync(
        process.execPath,
        [vitestBin!, 'run', 'tests/sim.test.ts', 'tests/liveops.test.ts'],
        {
          cwd: projectDir,
          encoding: 'utf8',
        },
      );
      expect(
        vitestRes.status,
        `vitest failed for ${template}:\n${vitestRes.stdout}\n${vitestRes.stderr}`,
      ).toBe(0);
    }, 60_000);
  }
});
