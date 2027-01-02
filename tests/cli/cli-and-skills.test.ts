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

function hasBuiltSubpathSymbol(engineRoot: string, relDts: string, symbol: string): boolean {
  const fullPath = path.join(engineRoot, relDts);
  if (!existsSync(fullPath)) {
    return false;
  }
  try {
    return readFileSync(fullPath, 'utf8').includes(symbol);
  } catch {
    return false;
  }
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
      JSON.stringify({ name: 'brought', version: '0.3.0' }),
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

  it('omits optional pixijs-3d cleanly in pure 2D games when @pixi/3d is not installed', () => {
    const engineRoot = resolveOwnBroughtRoot();
    const projectDir = makeTempDir('brought-skills-2d-');
    const fixtureEngine = makeTempDir('brought-engine-2d-fixture-');
    writeFileSync(
      path.join(fixtureEngine, 'package.json'),
      JSON.stringify({ name: 'brought', version: '0.3.0' }),
      'utf8',
    );
    mkdirSync(path.join(fixtureEngine, 'skills', 'brought'), { recursive: true });
    writeFileSync(
      path.join(fixtureEngine, 'skills', 'brought', 'SKILL.md'),
      '---\nname: brought\ndescription: test\n---\n',
      'utf8',
    );

    // Populate node_modules with @typeonce/ritmo, pixi.js, and @pixi/sound ONLY (no @pixi/3d).
    const fixtureNm = path.join(fixtureEngine, 'node_modules');
    const engineNm = path.join(engineRoot, 'node_modules');
    mkdirSync(path.join(fixtureNm, '@typeonce'), { recursive: true });
    mkdirSync(path.join(fixtureNm, '@pixi'), { recursive: true });
    symlinkSync(
      path.join(engineNm, '@typeonce', 'ritmo'),
      path.join(fixtureNm, '@typeonce', 'ritmo'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    symlinkSync(
      path.join(engineNm, 'pixi.js'),
      path.join(fixtureNm, 'pixi.js'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    symlinkSync(
      path.join(engineNm, '@pixi', 'sound'),
      path.join(fixtureNm, '@pixi', 'sound'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );

    createGameProject({ dir: projectDir, template: '2d', name: 'Pure 2D Skills' });
    const synced = syncSkills({ dir: projectDir, engineRoot: fixtureEngine });
    expect(synced.missing).toEqual([]);
    expect(synced.entries.length).toBe(11);
    expect(synced.entries.map((e) => e.name)).not.toContain('pixijs-3d');
  });
});

describe('createGameProject — Steam-first + lean Web defaults & opt-in features', () => {
  it('defaults --template to 2d, --engine to GitHub Release .tgz, lean main.ts, Gamepad+Keyboard, visibilitychange/pagehide, and zero liveops/wall', () => {
    expect(BROUGHT_PACKAGE_VERSION).toBe('0.3.0');
    expect(getBroughtReleaseTarballUrl).toBe(getReleaseUrlFromUtils);
    expect(getBroughtReleaseTarballUrl()).toBe(
      'https://github.com/bratyxd/brought/releases/download/v0.3.0/brought-0.3.0.tgz',
    );
    expect(getBroughtReleaseTarballUrl('0.4.0')).toBe(
      'https://github.com/bratyxd/brought/releases/download/v0.4.0/brought-0.4.0.tgz',
    );
    expect(getBroughtReleaseTarballUrl('v0.4.0')).toBe(
      'https://github.com/bratyxd/brought/releases/download/v0.4.0/brought-0.4.0.tgz',
    );

    const defaultProjectDir = makeTempDir('brought-default-2d-');
    const created = createGameProject({
      dir: defaultProjectDir,
      name: 'Default Lean Game',
    });

    // Default template is 2d, with all optional subsystems opted out.
    expect(created.template).toBe('2d');
    expect(created.features).toEqual({
      physics: false,
      audio: false,
      netcode: false,
      logging: false,
      save: false,
      steam: false,
      webOnly: false,
    });

    const defaultPkg = JSON.parse(
      readFileSync(path.join(defaultProjectDir, 'package.json'), 'utf8'),
    ) as {
      scripts: Record<string, string>;
      dependencies: Record<string, string>;
      optionalDependencies?: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    expect(defaultPkg.dependencies.brought).toBe(
      'https://github.com/bratyxd/brought/releases/download/v0.3.0/brought-0.3.0.tgz',
    );
    // Pure 2D default must NOT install optional peer deps.
    expect(defaultPkg.dependencies['@pixi/3d']).toBeUndefined();
    expect(defaultPkg.dependencies['@dimforge/rapier2d-compat']).toBeUndefined();
    expect(defaultPkg.dependencies['@dimforge/rapier3d-compat']).toBeUndefined();
    expect(defaultPkg.dependencies['@typeonce/ritmo-netcode']).toBeUndefined();
    expect(defaultPkg.optionalDependencies).toBeUndefined();
    // Steam-first + Web scripts present by default.
    expect(defaultPkg.scripts['build:steam']).toBe('brought build --steam');
    expect(defaultPkg.scripts['build:web']).toBe('brought build --web --zip');
    expect(defaultPkg.devDependencies.electron).toBeDefined();

    // Clean steam block in brought.config.json; no opt-in logging/save/liveops clutter.
    const defaultCfg = JSON.parse(
      readFileSync(path.join(defaultProjectDir, 'brought.config.json'), 'utf8'),
    ) as Record<string, unknown>;
    expect(defaultCfg.steam).toEqual({
      enabled: false,
      restartAppIfNecessary: false,
      cloudSaves: false,
      steamIdScopedStorage: true,
      overlaySafe: true,
    });
    expect(defaultCfg.logging).toBeUndefined();
    expect(defaultCfg.save).toBeUndefined();
    expect(defaultCfg.liveops).toBeUndefined();

    // Lean default src/main.ts: crisp (<=120 lines), Gamepad + Keyboard, visibilitychange + pagehide, zero forced logging/save/steam/render3d boilerplate!
    const mainSrc = readFileSync(path.join(defaultProjectDir, 'src', 'main.ts'), 'utf8');
    const mainLineCount = mainSrc.trimEnd().split('\n').length;
    expect(mainLineCount).toBeLessThanOrEqual(120);
    expect(mainSrc).toContain('Keyboard.actions(window, keyBindings)');
    expect(mainSrc).toContain('Gamepad.actions(window, padBindings)');
    expect(mainSrc).toContain('visibilitychange');
    expect(mainSrc).toContain('pagehide');
    expect(mainSrc).toContain('beforeunload');
    expect(mainSrc).toContain('import.meta.hot.dispose');
    expect(mainSrc).not.toContain('brought/logging');
    expect(mainSrc).not.toContain('brought/save');
    expect(mainSrc).not.toContain('brought/steam');
    expect(mainSrc).not.toContain('brought/liveops');
    expect(mainSrc).not.toContain('brought/render3d');
    expect(mainSrc).not.toContain('@pixi/3d');

    // Pure 2D view imports ONLY brought/render (zero brought/render3d or @pixi/3d).
    const viewIndexSrc = readFileSync(
      path.join(defaultProjectDir, 'src', 'view', 'index.ts'),
      'utf8',
    );
    const viewRenderSrc = readFileSync(
      path.join(defaultProjectDir, 'src', 'view', 'render.ts'),
      'utf8',
    );
    expect(viewIndexSrc).toContain('createBroughtRenderer');
    expect(viewIndexSrc).not.toContain('brought/render3d');
    expect(viewIndexSrc).not.toContain('enable3D');
    expect(viewRenderSrc).not.toContain('brought/render3d');

    // Sim schema wires BOTH Keyboard and Gamepad.
    const schemaSrc = readFileSync(
      path.join(defaultProjectDir, 'src', 'sim', 'schema.ts'),
      'utf8',
    );
    expect(schemaSrc).toContain('padBindings');
    expect(schemaSrc).toContain('Gamepad.vector');
    expect(schemaSrc).toContain('Keyboard.vector');

    const defaultAgents = readFileSync(path.join(defaultProjectDir, 'AGENTS.md'), 'utf8');
    expect(defaultAgents).toContain('## How to Get / Install Brought');
    expect(defaultAgents).toContain(
      'https://github.com/bratyxd/brought/releases/download/v0.3.0/brought-0.3.0.tgz',
    );
    expect(defaultAgents).toContain('releases/latest/download/release.json');
    expect(defaultAgents).toContain('file:../../../../engines/brought');
    expect(defaultAgents).toContain('Git & Worktree Workflow for Game Development');
    expect(defaultAgents).toContain('brought/render3d');
    expect(defaultAgents).not.toContain('brought/liveops');
    expect(defaultAgents).not.toContain('brought/wall');

    const defaultReadme = readFileSync(path.join(defaultProjectDir, 'README.md'), 'utf8');
    expect(defaultReadme).toContain('## How to Get / Install Brought');
    expect(defaultReadme).toContain('pnpm run build:steam');
    expect(defaultReadme).toContain('pnpm run build:web');
    expect(defaultReadme).not.toContain('liveops');
    expect(defaultReadme).not.toContain('brought/wall');

    // Explicit --engine override works.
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

    // Verify lean default 2D project passes full tsc, oxlint, ritmo-devtools lint, doctor & vitest when dist/ is built.
    const engineRoot = resolveOwnBroughtRoot();
    if (hasBuiltSubpathSymbol(engineRoot, 'dist/core/index.d.ts', 'createBroughtClock')) {
      linkEngineNodeModules(defaultProjectDir, engineRoot);
      syncSkills({ dir: defaultProjectDir, engineRoot });

      const tscBin = resolvePackageBin(defaultProjectDir, 'typescript', 'tsc', [engineRoot]);
      const tscRes = spawnSync(process.execPath, [tscBin!, '--noEmit'], {
        cwd: defaultProjectDir,
        encoding: 'utf8',
      });
      expect(tscRes.status, `tsc failed for lean default 2d:\n${tscRes.stdout}\n${tscRes.stderr}`).toBe(0);

      const oxlintBin = resolvePackageBin(defaultProjectDir, 'oxlint', 'oxlint', [engineRoot]);
      const oxlintRes = spawnSync(process.execPath, [oxlintBin!, '--type-aware'], {
        cwd: defaultProjectDir,
        encoding: 'utf8',
      });
      expect(oxlintRes.status, `oxlint failed for lean default 2d:\n${oxlintRes.stdout}\n${oxlintRes.stderr}`).toBe(0);

      const devtoolsBin = resolvePackageBin(
        defaultProjectDir,
        '@typeonce/ritmo-devtools',
        'ritmo-devtools',
        [engineRoot],
      );
      const lintRes = spawnSync(process.execPath, [devtoolsBin!, 'lint', 'src/lint.ts'], {
        cwd: defaultProjectDir,
        encoding: 'utf8',
      });
      expect(lintRes.status, `ritmo-devtools lint failed for lean default 2d:\n${lintRes.stdout}\n${lintRes.stderr}`).toBe(0);
      expect(lintRes.stdout).toContain('0 warnings');

      const vitestBin = resolvePackageBin(defaultProjectDir, 'vitest', 'vitest', [engineRoot]);
      const vitestRes = spawnSync(process.execPath, [vitestBin!, 'run', 'tests/sim.test.ts'], {
        cwd: defaultProjectDir,
        encoding: 'utf8',
      });
      expect(vitestRes.status, `vitest failed for lean default 2d:\n${vitestRes.stdout}\n${vitestRes.stderr}`).toBe(0);
    }
  }, 60_000);

  it('supports conditional peer deps (--physics 2d|3d|both, 3d|mixed, --steam) and --web-only lean scaffolding', () => {
    // 1. --web-only omits Electron, desktop scripts, electron-builder.yml, desktop/steam config
    const webDir = makeTempDir('brought-web-only-');
    const webRes = createGameProject({ dir: webDir, webOnly: true, name: 'Web Only' });
    expect(webRes.features.webOnly).toBe(true);
    expect(existsSync(path.join(webDir, 'electron-builder.yml'))).toBe(false);
    const webPkg = JSON.parse(readFileSync(path.join(webDir, 'package.json'), 'utf8')) as {
      main?: string;
      scripts: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    expect(webPkg.main).toBeUndefined();
    expect(webPkg.devDependencies.electron).toBeUndefined();
    expect(webPkg.devDependencies['electron-builder']).toBeUndefined();
    expect(webPkg.scripts['dev:desktop']).toBeUndefined();
    expect(webPkg.scripts['build:steam']).toBeUndefined();
    expect(webPkg.scripts['build:web']).toBe('brought build --web --zip');
    const webCfg = JSON.parse(readFileSync(path.join(webDir, 'brought.config.json'), 'utf8')) as Record<
      string,
      unknown
    >;
    expect(webCfg.desktop).toBeUndefined();
    expect(webCfg.steam).toBeUndefined();

    // 2. --physics 2d adds ONLY rapier2d-compat; --physics 3d adds ONLY rapier3d-compat; --physics both adds BOTH
    const phys2dDir = makeTempDir('brought-phys-2d-');
    createGameProject({ dir: phys2dDir, physics: '2d' });
    const phys2dPkg = JSON.parse(readFileSync(path.join(phys2dDir, 'package.json'), 'utf8')) as {
      dependencies: Record<string, string>;
    };
    expect(phys2dPkg.dependencies['@dimforge/rapier2d-compat']).toBeDefined();
    expect(phys2dPkg.dependencies['@dimforge/rapier3d-compat']).toBeUndefined();

    const phys3dDir = makeTempDir('brought-phys-3d-');
    createGameProject({ dir: phys3dDir, template: '3d', physics: '3d' });
    const phys3dPkg = JSON.parse(readFileSync(path.join(phys3dDir, 'package.json'), 'utf8')) as {
      dependencies: Record<string, string>;
    };
    expect(phys3dPkg.dependencies['@pixi/3d']).toBeDefined();
    expect(phys3dPkg.dependencies['@dimforge/rapier3d-compat']).toBeDefined();
    expect(phys3dPkg.dependencies['@dimforge/rapier2d-compat']).toBeUndefined();

    const physBothDir = makeTempDir('brought-phys-both-');
    createGameProject({ dir: physBothDir, template: 'mixed', physics: 'both' });
    const physBothPkg = JSON.parse(readFileSync(path.join(physBothDir, 'package.json'), 'utf8')) as {
      dependencies: Record<string, string>;
    };
    expect(physBothPkg.dependencies['@pixi/3d']).toBeDefined();
    expect(physBothPkg.dependencies['@dimforge/rapier2d-compat']).toBeDefined();
    expect(physBothPkg.dependencies['@dimforge/rapier3d-compat']).toBeDefined();

    // 3. --steam + --save + --logging wires brought/steam, Steam Cloud save store, and logging cleanly
    const steamDir = makeTempDir('brought-steam-full-');
    createGameProject({ dir: steamDir, steam: true, save: true, logging: true });
    const steamPkg = JSON.parse(readFileSync(path.join(steamDir, 'package.json'), 'utf8')) as {
      optionalDependencies?: Record<string, string>;
    };
    expect(steamPkg.optionalDependencies?.['steamworks.js']).toBeDefined();
    const steamCfg = JSON.parse(
      readFileSync(path.join(steamDir, 'brought.config.json'), 'utf8'),
    ) as {
      steam: Record<string, unknown>;
      logging?: Record<string, unknown>;
      save?: Record<string, unknown>;
    };
    expect(steamCfg.steam.enabled).toBe(true);
    expect(steamCfg.steam.appId).toBe(480);
    expect(steamCfg.steam.cloudSaves).toBe(true);
    expect(steamCfg.logging).toBeDefined();
    expect(steamCfg.save).toBeDefined();

    const steamMain = readFileSync(path.join(steamDir, 'src', 'main.ts'), 'utf8');
    expect(steamMain).toContain("from 'brought/steam'");
    expect(steamMain).toContain('createSteamService');
    expect(steamMain).toContain('createSteamCloudSaveStore');
    expect(steamMain).toContain('scopeStorageNamespaceForSteam');
    expect(steamMain).toContain('createBroughtLogger');
    expect(steamMain).toContain('createUnifiedSaveSystem');
    expect(steamMain).toContain('exportDiagnosticBundle');
    expect(steamMain).toContain('cloudEnabled: await steam.cloudIsEnabled()');

    const steamBuilderYml = readFileSync(path.join(steamDir, 'electron-builder.yml'), 'utf8');
    expect(steamBuilderYml).toContain('asarUnpack:');
    expect(steamBuilderYml).toContain('node_modules/steamworks.js/**/*');

    // Verify full Steam + Save + Logging project passes tsc, oxlint, ritmo-devtools lint, doctor & vitest.
    const engineRoot = resolveOwnBroughtRoot();
    if (hasBuiltSubpathSymbol(engineRoot, 'dist/steam/index.d.ts', 'createSteamCloudSaveStore')) {
      linkEngineNodeModules(steamDir, engineRoot);
      syncSkills({ dir: steamDir, engineRoot });

      const doctor = runDoctor(steamDir);
      expect(doctor.ok).toBe(true);

      const tscBin = resolvePackageBin(steamDir, 'typescript', 'tsc', [engineRoot]);
      const tscRes = spawnSync(process.execPath, [tscBin!, '--noEmit'], {
        cwd: steamDir,
        encoding: 'utf8',
      });
      expect(tscRes.status, `tsc failed for steam+save+logging:\n${tscRes.stdout}\n${tscRes.stderr}`).toBe(0);

      const oxlintBin = resolvePackageBin(steamDir, 'oxlint', 'oxlint', [engineRoot]);
      const oxlintRes = spawnSync(process.execPath, [oxlintBin!, '--type-aware'], {
        cwd: steamDir,
        encoding: 'utf8',
      });
      expect(oxlintRes.status, `oxlint failed for steam+save+logging:\n${oxlintRes.stdout}\n${oxlintRes.stderr}`).toBe(0);

      const devtoolsBin = resolvePackageBin(
        steamDir,
        '@typeonce/ritmo-devtools',
        'ritmo-devtools',
        [engineRoot],
      );
      const lintRes = spawnSync(process.execPath, [devtoolsBin!, 'lint', 'src/lint.ts'], {
        cwd: steamDir,
        encoding: 'utf8',
      });
      expect(lintRes.status, `ritmo-devtools lint failed for steam+save+logging:\n${lintRes.stdout}\n${lintRes.stderr}`).toBe(0);
      expect(lintRes.stdout).toContain('0 warnings');

      const vitestBin = resolvePackageBin(steamDir, 'vitest', 'vitest', [engineRoot]);
      const vitestRes = spawnSync(process.execPath, [vitestBin!, 'run', 'tests/sim.test.ts'], {
        cwd: steamDir,
        encoding: 'utf8',
      });
      expect(vitestRes.status, `vitest failed for steam+save+logging:\n${vitestRes.stdout}\n${vitestRes.stderr}`).toBe(0);
    }

    // Cannot combine --steam and --web-only
    expect(() =>
      createGameProject({ dir: makeTempDir('brought-conflict-'), steam: true, webOnly: true }),
    ).toThrow(/Cannot combine --steam and --web-only/);
  }, 60_000);

  it('generates a flat .oxlintrc.json with all 22 ritmo/* rules, brought/render3d & brought/steam blocks, and zero liveops/wall', () => {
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
        'brought/render3d',
        'brought/audio',
        'brought/electron',
        'brought/steam',
        'brought/logging',
        'brought/save',
        'pixi.js',
        '@pixi/3d',
        '@pixi/sound',
      ]),
    );
    expect(headlessRule[1].packages).not.toContain('brought/liveops');
    expect(headlessRule[1].packages).not.toContain('brought/wall');
  });

  const templates: readonly BroughtTemplate[] = ['2d', '3d', 'mixed'];

  for (const template of templates) {
    it(`scaffolds a real "${template}" game with proper 2D/3D render split, Gamepad+Keyboard, and passes doctor + toolchain gates`, () => {
      const engineRoot = resolveOwnBroughtRoot();
      const projectDir = makeTempDir(`brought-create-${template}-`);
      const physicsOpt = template === '3d' ? '3d' : template === 'mixed' ? 'both' : '2d';
      const result = createGameProject({
        dir: projectDir,
        template,
        engine: `file:${engineRoot}`,
        name: `Test ${template.toUpperCase()} Game`,
        physics: physicsOpt,
        audio: true,
        netcode: true,
        logging: true,
        save: true,
      });

      expect(result.template).toBe(template);
      expect(result.features).toEqual({
        physics: physicsOpt,
        audio: true,
        netcode: true,
        logging: true,
        save: true,
        steam: false,
        webOnly: false,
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
      expect(existsSync(path.join(projectDir, 'src', 'meta', 'liveops.ts'))).toBe(false);

      const viewIndexSrc = readFileSync(path.join(projectDir, 'src', 'view', 'index.ts'), 'utf8');
      const renderSrc = readFileSync(path.join(projectDir, 'src', 'view', 'render.ts'), 'utf8');
      const browserTestSrc = readFileSync(
        path.join(projectDir, 'tests', 'webgpu.browser.test.ts'),
        'utf8',
      );
      if (template === '2d') {
        expect(viewIndexSrc).toContain("from 'brought/render'");
        expect(viewIndexSrc).not.toContain('brought/render3d');
        expect(renderSrc).not.toContain('brought/render3d');
        expect(browserTestSrc).toContain('createBroughtRenderer');
      } else {
        expect(viewIndexSrc).toContain("from 'brought/render3d'");
        expect(viewIndexSrc).toContain('createBroughtRenderer3D');
        expect(renderSrc).toContain("from 'brought/render3d'");
        expect(browserTestSrc).toContain('createBroughtRenderer3D');
      }

      const builderYml = readFileSync(path.join(projectDir, 'electron-builder.yml'), 'utf8');
      expect(builderYml).toContain('!steam_appid.txt');
      expect(builderYml).toContain('!dist-web/steam_appid.txt');
      expect(builderYml).toContain('!node_modules/brought/dist/electron/**/*.d.ts');
      expect(builderYml).toContain('public.app-category.games');
      expect(builderYml).toContain('category: Game');

      linkEngineNodeModules(projectDir, engineRoot);
      syncSkills({ dir: projectDir, engineRoot });

      const doctor = runDoctor(projectDir);
      expect(doctor.ok).toBe(true);

      // Run full toolchain gates (tsc, oxlint, ritmo-devtools lint, vitest) when built dist/
      // provides the matching subpaths (e.g. post-build / Stage 3 merge).
      const hasBuiltCore = hasBuiltSubpathSymbol(engineRoot, 'dist/core/index.d.ts', 'createBroughtClock');
      const hasBuiltRender3D = hasBuiltSubpathSymbol(
        engineRoot,
        'dist/render3d/index.d.ts',
        'createBroughtRenderer3D',
      );
      const canTypecheckTemplate = hasBuiltCore && (template === '2d' || hasBuiltRender3D);

      if (canTypecheckTemplate) {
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

        const vitestBin = resolvePackageBin(projectDir, 'vitest', 'vitest', [engineRoot]);
        expect(vitestBin).not.toBeNull();
        const vitestRes = spawnSync(process.execPath, [vitestBin!, 'run', 'tests/sim.test.ts'], {
          cwd: projectDir,
          encoding: 'utf8',
        });
        expect(
          vitestRes.status,
          `vitest failed for ${template}:\n${vitestRes.stdout}\n${vitestRes.stderr}`,
        ).toBe(0);
      }
    }, 60_000);
  }
});
