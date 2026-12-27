import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { resolveExpectedSkills } from './sync-skills.js';
import {
  inspectElectronBinary,
  isVersionAtLeast,
  readJsonFile,
  resolveOwnBroughtRoot,
  resolvePackageDir,
  type PackageManifest,
} from './utils.js';

export type DoctorStatus = 'pass' | 'warn' | 'fail';

export interface DoctorCheckResult {
  readonly id: string;
  readonly status: DoctorStatus;
  readonly summary: string;
  readonly fix?: string;
}

export interface DoctorReport {
  readonly projectDir: string;
  readonly ok: boolean;
  readonly checks: readonly DoctorCheckResult[];
}

const EXPECTED_RITMO_OXLINT_RULES = [
  'ritmo/use-clock-for-time',
  'ritmo/use-random-for-randomness',
  'ritmo/use-ops-for-math',
  'ritmo/keep-simulation-headless',
  'ritmo/no-infinity-in-simulation-data',
  'ritmo/no-float-timers',
  'ritmo/no-brand-cast',
  'ritmo/no-locale-in-simulation',
  'ritmo/no-module-state-in-simulation',
  'ritmo/no-mutate-after-write',
  'ritmo/no-rows-in-system',
  'ritmo/check-stream-lagged',
  'ritmo/handle-runtime-result',
  'ritmo/prefix-descriptor-and-system-names',
  'ritmo/no-duplicate-name',
  'ritmo/no-state-spread',
  'ritmo/no-kept-query-values',
  'ritmo/no-batch-count-as-entity-count',
  'ritmo/no-row-index-past-count',
  'ritmo/no-runtime-call-in-system',
  'ritmo/no-object-values-on-input-snapshot',
  'ritmo/use-keyboard-for-game-keys',
] as const;

function checkNode(): DoctorCheckResult {
  const version = process.versions.node;
  const ok = isVersionAtLeast(version, '22.19.0');
  return ok
    ? { id: 'node', status: 'pass', summary: `Node.js v${version} (>= 22.19.0)` }
    : {
        id: 'node',
        status: 'fail',
        summary: `Node.js v${version} is below the required 22.19.0 floor`,
        fix: 'Install Node.js 22.19+ (Node 24 LTS recommended).',
      };
}

function checkPnpm(): DoctorCheckResult {
  const result =
    process.platform === 'win32'
      ? spawnSync('cmd.exe', ['/d', '/s', '/c', 'pnpm --version'], {
          encoding: 'utf8',
          shell: false,
        })
      : spawnSync('pnpm', ['--version'], {
          encoding: 'utf8',
          shell: false,
        });
  if (result.status === 0 && result.stdout.trim()) {
    return {
      id: 'pnpm',
      status: 'pass',
      summary: `pnpm ${result.stdout.trim()}`,
    };
  }
  return {
    id: 'pnpm',
    status: 'warn',
    summary: 'pnpm not found on PATH',
    fix: 'Enable pnpm via `corepack enable pnpm --install-directory "$env:APPDATA\\npm"` (Windows) or `corepack enable pnpm`.',
  };
}

function checkTypeScript(projectDir: string): DoctorCheckResult {
  const ownRoot = resolveOwnBroughtRoot();
  const tsDir = resolvePackageDir(projectDir, 'typescript', [ownRoot]);
  if (!tsDir) {
    return {
      id: 'typescript',
      status: 'fail',
      summary: 'typescript is not installed',
      fix: 'Run `pnpm add -D typescript`.',
    };
  }
  const manifest = readJsonFile<PackageManifest>(path.join(tsDir, 'package.json'));
  const version = manifest?.version ?? '0.0.0';
  if (!isVersionAtLeast(version, '5.9.0')) {
    return {
      id: 'typescript',
      status: 'fail',
      summary: `TypeScript ${version} is below Ritmo's >= 5.9.0 requirement`,
      fix: 'Upgrade TypeScript to >= 5.9.0 (7.x recommended).',
    };
  }

  const tsconfig = readJsonFile<{ compilerOptions?: Record<string, unknown> }>(
    path.join(projectDir, 'tsconfig.json'),
  );
  if (tsconfig?.compilerOptions) {
    const opts = tsconfig.compilerOptions;
    if (opts.strict !== true) {
      return {
        id: 'typescript',
        status: 'fail',
        summary: `TypeScript ${version}, but tsconfig.json does not set "strict": true`,
        fix: 'Enable `"strict": true` in tsconfig.json.',
      };
    }
    if (opts.noErrorTruncation === true) {
      return {
        id: 'typescript',
        status: 'warn',
        summary: `TypeScript ${version}, but tsconfig.json enables "noErrorTruncation": true`,
        fix: 'Set `"noErrorTruncation": false` in tsconfig.json (per Ritmo SETUP.md).',
      };
    }
  }

  return {
    id: 'typescript',
    status: 'pass',
    summary: `TypeScript ${version} (strict config verified)`,
  };
}

function isRitmoPackageName(name: string): boolean {
  return name.startsWith('@typeonce/') && name.includes('ritmo');
}

function lookupNodeModulesDirs(startDir: string): string[] {
  const dirs: string[] = [];
  let cursor = path.resolve(startDir);
  while (true) {
    if (path.basename(cursor) !== 'node_modules') {
      dirs.push(path.join(cursor, 'node_modules'));
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      break;
    }
    cursor = parent;
  }
  return dirs;
}

function checkRitmoVersions(projectDir: string): DoctorCheckResult {
  const root = path.resolve(projectDir);
  const found: Array<{ name: string; version: string; realDir: string }> = [];
  const seen = new Set<string>();
  const queue: string[] = [];

  const registerDir = (dir: string): void => {
    let real: string;
    try {
      real = realpathSync(dir);
    } catch {
      return;
    }
    if (seen.has(real)) {
      return;
    }
    const pkg = readJsonFile<PackageManifest>(path.join(real, 'package.json'));
    if (!pkg?.name || !pkg.version || !isRitmoPackageName(pkg.name)) {
      return;
    }
    seen.add(real);
    found.push({ name: pkg.name, version: pkg.version, realDir: real });
    queue.push(real);
  };

  for (const nm of lookupNodeModulesDirs(root)) {
    const scopeDir = path.join(nm, '@typeonce');
    if (!existsSync(scopeDir)) {
      continue;
    }
    try {
      for (const entry of readdirSync(scopeDir)) {
        if (isRitmoPackageName(`@typeonce/${entry}`)) {
          registerDir(path.join(scopeDir, entry));
        }
      }
    } catch {
      // Ignore unreadable directory.
    }
  }

  while (queue.length > 0) {
    const currentDir = queue.shift()!;
    const pkg = readJsonFile<PackageManifest>(path.join(currentDir, 'package.json'));
    const depNames = new Set<string>();
    for (const group of [pkg?.dependencies, pkg?.peerDependencies, pkg?.optionalDependencies]) {
      if (!group) {
        continue;
      }
      for (const dep of Object.keys(group)) {
        if (isRitmoPackageName(dep)) {
          depNames.add(dep);
        }
      }
    }
    for (const dep of depNames) {
      for (const nm of lookupNodeModulesDirs(currentDir)) {
        const candidate = path.join(nm, ...dep.split('/'));
        if (existsSync(path.join(candidate, 'package.json'))) {
          registerDir(candidate);
          break;
        }
      }
    }
  }

  if (found.length === 0) {
    return {
      id: 'ritmo-versions',
      status: 'warn',
      summary: 'No @typeonce/ritmo* packages found in node_modules',
      fix: 'Run `pnpm install`.',
    };
  }

  const versions = new Set(found.map((item) => item.version));
  if (versions.size > 1) {
    const detail = found.map((item) => `${item.name}@${item.version}`).join(', ');
    return {
      id: 'ritmo-versions',
      status: 'fail',
      summary: `Mismatched @typeonce/ritmo* versions detected: ${detail}`,
      fix: 'Pin every @typeonce/*ritmo* package to the exact same version so only one core copy is installed.',
    };
  }

  const [lockedVersion] = [...versions];
  return {
    id: 'ritmo-versions',
    status: 'pass',
    summary: `${found.length} @typeonce/ritmo* packages locked cleanly at v${lockedVersion}`,
  };
}

function checkPixiCompatibility(projectDir: string): DoctorCheckResult {
  const ownRoot = resolveOwnBroughtRoot();
  const pixiDir = resolvePackageDir(projectDir, 'pixi.js', [ownRoot]);
  const pixi3dDir = resolvePackageDir(projectDir, '@pixi/3d', [ownRoot]);
  const pixiSoundDir = resolvePackageDir(projectDir, '@pixi/sound', [ownRoot]);
  const legacyPixi3d = resolvePackageDir(projectDir, 'pixi3d', []);

  if (legacyPixi3d) {
    return {
      id: 'pixi-compat',
      status: 'fail',
      summary: 'Legacy `pixi3d` package detected (incompatible with PixiJS v8)',
      fix: 'Remove `pixi3d` and use official `@pixi/3d` (`0.2.1+`) with `pixi.js` (`8.24.0+`).',
    };
  }

  if (!pixiDir) {
    return {
      id: 'pixi-compat',
      status: 'warn',
      summary: 'pixi.js not found in node_modules',
      fix: 'Run `pnpm install`.',
    };
  }

  const pixiVer = readJsonFile<PackageManifest>(path.join(pixiDir, 'package.json'))?.version ?? '0.0.0';
  const pixi3dVer = pixi3dDir
    ? (readJsonFile<PackageManifest>(path.join(pixi3dDir, 'package.json'))?.version ?? '0.0.0')
    : null;
  const pixiSoundVer = pixiSoundDir
    ? (readJsonFile<PackageManifest>(path.join(pixiSoundDir, 'package.json'))?.version ?? '0.0.0')
    : null;

  if (pixi3dVer && !isVersionAtLeast(pixiVer, '8.24.0')) {
    return {
      id: 'pixi-compat',
      status: 'fail',
      summary: `pixi.js@${pixiVer} is too old for @pixi/3d@${pixi3dVer} (requires pixi.js >= 8.24.0)`,
      fix: 'Upgrade `pixi.js` to `8.24.0` or newer.',
    };
  }

  const parts = [`pixi.js@${pixiVer}`];
  if (pixi3dVer) {
    parts.push(`@pixi/3d@${pixi3dVer}`);
  }
  if (pixiSoundVer) {
    parts.push(`@pixi/sound@${pixiSoundVer}`);
  }
  return {
    id: 'pixi-compat',
    status: 'pass',
    summary: `Compatible PixiJS stack (${parts.join(', ')})`,
  };
}

function checkSkillLinks(projectDir: string): DoctorCheckResult {
  const expected = resolveExpectedSkills(projectDir);
  const skillsRoot = path.join(projectDir, '.agents', 'skills');

  const missing: string[] = [];
  const copied: string[] = [];
  const broken: string[] = [];
  let linkedCount = 0;

  for (const spec of expected) {
    const linkPath = path.join(skillsRoot, spec.name);
    let stat: ReturnType<typeof lstatSync> | null = null;
    try {
      stat = lstatSync(linkPath);
    } catch {
      stat = null;
    }

    if (stat === null) {
      missing.push(spec.name);
      continue;
    }
    if (!stat.isSymbolicLink()) {
      copied.push(spec.name);
      continue;
    }
    try {
      const target = realpathSync(linkPath);
      if (!existsSync(path.join(target, 'SKILL.md'))) {
        broken.push(spec.name);
        continue;
      }
      linkedCount++;
    } catch {
      broken.push(spec.name);
    }
  }

  if (copied.length > 0 || broken.length > 0 || missing.length > 0) {
    const issues: string[] = [];
    if (missing.length > 0) {
      issues.push(`missing (${missing.join(', ')})`);
    }
    if (copied.length > 0) {
      issues.push(`copied instead of linked (${copied.join(', ')})`);
    }
    if (broken.length > 0) {
      issues.push(`broken (${broken.join(', ')})`);
    }
    return {
      id: 'agent-skills',
      status: 'warn',
      summary: `${linkedCount}/${expected.length} skills linked; ${issues.join('; ')}`,
      fix: 'Run `brought sync-skills` (add `--force` to replace copied skill folders).',
    };
  }

  return {
    id: 'agent-skills',
    status: 'pass',
    summary: `All ${linkedCount}/${expected.length} official agent skills linked cleanly in .agents/skills/`,
  };
}

function checkOxlintConfig(projectDir: string): DoctorCheckResult {
  const configPath = path.join(projectDir, '.oxlintrc.json');
  if (!existsSync(configPath)) {
    return {
      id: 'oxlint-config',
      status: 'warn',
      summary: 'No .oxlintrc.json found in project root',
      fix: 'Create a flat .oxlintrc.json enabling @typeonce/oxlint-plugin-ritmo and all 22 ritmo/* rules.',
    };
  }

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(readFileSync(configPath, 'utf8')) as Record<string, unknown>;
  } catch (err) {
    return {
      id: 'oxlint-config',
      status: 'fail',
      summary: `.oxlintrc.json is not valid JSON (${err instanceof Error ? err.message : String(err)})`,
      fix: 'Fix JSON syntax in .oxlintrc.json.',
    };
  }

  if (parsed.extends !== undefined) {
    return {
      id: 'oxlint-config',
      status: 'fail',
      summary: '.oxlintrc.json uses "extends", which disables ritmo-devtools simulation coverage checks',
      fix: 'Flatten .oxlintrc.json so all 22 ritmo/* rules are listed directly without "extends".',
    };
  }

  const configured = new Set<string>();
  const collectRules = (rulesObj: unknown): void => {
    if (typeof rulesObj !== 'object' || rulesObj === null || Array.isArray(rulesObj)) {
      return;
    }
    for (const key of Object.keys(rulesObj as Record<string, unknown>)) {
      if (key.startsWith('ritmo/')) {
        configured.add(key);
      }
    }
  };
  collectRules(parsed.rules);
  if (Array.isArray(parsed.overrides)) {
    for (const override of parsed.overrides) {
      if (typeof override === 'object' && override !== null) {
        collectRules((override as Record<string, unknown>).rules);
      }
    }
  }

  const missingRules = EXPECTED_RITMO_OXLINT_RULES.filter((rule) => !configured.has(rule));
  if (missingRules.length > 0) {
    return {
      id: 'oxlint-config',
      status: 'fail',
      summary: `.oxlintrc.json is missing ${missingRules.length} ritmo/* rule(s): ${missingRules.join(', ')}`,
      fix: 'Add every missing rule from @typeonce/oxlint-plugin-ritmo to .oxlintrc.json.',
    };
  }

  return {
    id: 'oxlint-config',
    status: 'pass',
    summary: 'Flat .oxlintrc.json configures all 22 ritmo/* rules',
  };
}

function checkElectronReadiness(projectDir: string): DoctorCheckResult {
  const status = inspectElectronBinary(projectDir);
  if (!status.packageDir) {
    return {
      id: 'electron',
      status: 'warn',
      summary: 'Electron is not installed (Web-only mode)',
      fix: 'Install Electron 45+ with `pnpm add -D electron electron-builder` for desktop builds.',
    };
  }
  if (!status.installed) {
    return {
      id: 'electron',
      status: 'warn',
      summary: `electron@${status.version ?? 'unknown'} package installed, binary not downloaded yet (Electron 45 installs lazily)`,
      fix: 'Run `pnpm exec install-electron` or `brought dev --desktop`.',
    };
  }
  return {
    id: 'electron',
    status: 'pass',
    summary: `Electron ${status.version ?? ''} binary ready (${status.executablePath})`,
  };
}

/**
 * Runs all Brought environment and project health checks.
 */
export function runDoctor(projectDir: string = process.cwd()): DoctorReport {
  const resolved = path.resolve(projectDir);
  const checks: DoctorCheckResult[] = [
    checkNode(),
    checkPnpm(),
    checkTypeScript(resolved),
    checkRitmoVersions(resolved),
    checkPixiCompatibility(resolved),
    checkSkillLinks(resolved),
    checkOxlintConfig(resolved),
    checkElectronReadiness(resolved),
  ];

  return {
    projectDir: resolved,
    ok: checks.every((check) => check.status !== 'fail'),
    checks,
  };
}

export function runDoctorCommand(options: { readonly dir?: string; readonly json?: boolean }): number {
  const report = runDoctor(options.dir ?? process.cwd());
  if (options.json) {
    console.log(JSON.stringify(report, null, 2));
    return report.ok ? 0 : 1;
  }

  console.log(`[brought] Doctor report for ${report.projectDir}`);
  for (const check of report.checks) {
    const tag = check.status === 'pass' ? 'PASS' : check.status === 'warn' ? 'WARN' : 'FAIL';
    console.log(`  [${tag}] ${check.id}: ${check.summary}`);
    if (check.fix) {
      console.log(`         fix: ${check.fix}`);
    }
  }

  const fails = report.checks.filter((c) => c.status === 'fail').length;
  const warns = report.checks.filter((c) => c.status === 'warn').length;
  console.log('');
  console.log(`[brought] Doctor finished: ${fails} fail(s), ${warns} warning(s).`);
  return report.ok ? 0 : 1;
}
