import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { checkSteamDepotHygiene } from './build.js';
import { resolveExpectedSkills } from './sync-skills.js';
import {
  hasDeclaredDependency,
  inspectElectronBinary,
  isVersionAtLeast,
  projectUsesElectron,
  readJsonFile,
  resolveOwnBroughtRoot,
  resolvePackageDir,
  scanProjectSourceFiles,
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

export interface RunDoctorOptions {
  /** Optional pnpm version override for deterministic unit tests. */
  readonly pnpmVersion?: string | null;
}

type RitmoRuleScope = 'simulation' | 'everywhere';

const FALLBACK_RITMO_RULE_SCOPES: Readonly<Record<string, RitmoRuleScope>> = {
  'use-clock-for-time': 'simulation',
  'use-random-for-randomness': 'simulation',
  'use-ops-for-math': 'simulation',
  'keep-simulation-headless': 'simulation',
  'no-infinity-in-simulation-data': 'simulation',
  'no-float-timers': 'simulation',
  'no-brand-cast': 'simulation',
  'no-locale-in-simulation': 'simulation',
  'no-module-state-in-simulation': 'simulation',
  'no-mutate-after-write': 'simulation',
  'no-rows-in-system': 'simulation',
  'check-stream-lagged': 'simulation',
  'handle-runtime-result': 'everywhere',
  'prefix-descriptor-and-system-names': 'everywhere',
  'no-duplicate-name': 'everywhere',
  'no-state-spread': 'everywhere',
  'no-kept-query-values': 'everywhere',
  'no-batch-count-as-entity-count': 'everywhere',
  'no-row-index-past-count': 'everywhere',
  'no-runtime-call-in-system': 'everywhere',
  'no-object-values-on-input-snapshot': 'everywhere',
  'use-keyboard-for-game-keys': 'everywhere',
};

const REQUIRED_HEADLESS_PACKAGES = [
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
] as const;

const RENDER3D_IMPORT_PATTERN =
  /(?:from\s+['"]brought\/render3d['"]|import\s*\(\s*['"]brought\/render3d['"]\s*\)|import\s+['"]brought\/render3d['"])/;

const VALID_LOG_LEVELS = new Set(['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'none']);
const VALID_SAVE_COMPRESSIONS = new Set(['none', 'gzip', 'deflate']);

const RITMO_PLUGIN_PACKAGE = '@typeonce/oxlint-plugin-ritmo';

/**
 * Strips `//` line comments, `/* *\/` block comments (outside string literals),
 * and trailing commas before `}` or `]` so JSONC configs like `.oxlintrc.json`
 * and `tsconfig.json` parse cleanly.
 */
export function stripJsonc(text: string): string {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === '"') {
      let end = i + 1;
      while (end < text.length && text[end] !== '"') {
        end += text[end] === '\\' ? 2 : 1;
      }
      out += text.slice(i, end + 1);
      i = end + 1;
    } else if (ch === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') {
        i++;
      }
    } else if (ch === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end === -1 ? text.length : end + 2;
    } else {
      out += ch;
      i++;
    }
  }
  return out.replace(
    /("(?:[^"\\]|\\.)*")|,(\s*[}\]])/g,
    (match, str: string | undefined, close: string | undefined) =>
      str !== undefined ? match : close!,
  );
}

function parseJsoncFile<T>(filePath: string): { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: string } {
  try {
    const raw = readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(stripJsonc(raw)) as T;
    return { ok: true, value: parsed };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

function loadExpectedRitmoRuleScopes(projectDir: string): Readonly<Record<string, RitmoRuleScope>> {
  const ownRoot = resolveOwnBroughtRoot();
  const pluginDir = resolvePackageDir(projectDir, RITMO_PLUGIN_PACKAGE, [ownRoot]);
  if (!pluginDir) {
    return FALLBACK_RITMO_RULE_SCOPES;
  }

  try {
    const pkg = readJsonFile<{
      readonly exports?: { readonly '.'?: string | { readonly import?: string } };
      readonly main?: string;
    }>(path.join(pluginDir, 'package.json'));
    const rootExport = pkg?.exports?.['.'];
    const relEntry =
      typeof rootExport === 'string'
        ? rootExport
        : rootExport?.import ?? pkg?.main ?? './dist/index.js';
    const entryPath = path.resolve(pluginDir, relEntry);
    const req = createRequire(import.meta.url);
    const loaded = req(entryPath) as {
      readonly ruleScopes?: Record<string, unknown>;
      readonly default?: { readonly rules?: Record<string, unknown> };
    };

    const scopes: Record<string, RitmoRuleScope> = {};
    if (loaded?.ruleScopes && typeof loaded.ruleScopes === 'object') {
      for (const [name, scope] of Object.entries(loaded.ruleScopes)) {
        if (scope === 'simulation' || scope === 'everywhere') {
          scopes[name] = scope;
        }
      }
    }
    if (Object.keys(scopes).length > 0) {
      return scopes;
    }
  } catch {
    // Fallback to static known rule scopes when plugin ESM cannot be synchronously loaded.
  }

  return FALLBACK_RITMO_RULE_SCOPES;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function getRuleSeverity(value: unknown): 'on' | 'off' | 'invalid' {
  const level = Array.isArray(value) ? value[0] : value;
  if (level === 'error' || level === 'warn' || level === 1 || level === 2) {
    return 'on';
  }
  if (level === 'off' || level === 0) {
    return 'off';
  }
  return 'invalid';
}

function extractHeadlessPackages(value: unknown): readonly string[] {
  if (!Array.isArray(value) || value.length < 2 || !isRecord(value[1])) {
    return [];
  }
  const pkgs = value[1].packages;
  if (!Array.isArray(pkgs)) {
    return [];
  }
  return pkgs.filter((item): item is string => typeof item === 'string');
}

function overrideMatchesSimFiles(files: unknown): boolean {
  if (!Array.isArray(files)) {
    return false;
  }
  const patterns = files.filter((item): item is string => typeof item === 'string');
  return patterns.some((pattern) => {
    const normalized = pattern.replace(/\\/g, '/');
    if (normalized === 'src/sim/**' || normalized === './src/sim/**') {
      return true;
    }
    try {
      return (
        path.matchesGlob('src/sim/index.ts', normalized) &&
        path.matchesGlob('src/sim/nested/system.ts', normalized)
      );
    } catch {
      return false;
    }
  });
}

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

function checkPnpm(overrideVersion?: string | null): DoctorCheckResult {
  let detectedVersion: string | null = null;

  if (overrideVersion !== undefined) {
    detectedVersion = overrideVersion;
  } else {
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
      detectedVersion = result.stdout.trim();
    }
  }

  if (detectedVersion === null) {
    return {
      id: 'pnpm',
      status: 'warn',
      summary: 'pnpm not found on PATH',
      fix: 'Enable pnpm >= 12 via `corepack enable pnpm --install-directory "$env:APPDATA\\npm"` (Windows) or `corepack enable pnpm`.',
    };
  }

  if (!isVersionAtLeast(detectedVersion, '12.0.0')) {
    return {
      id: 'pnpm',
      status: 'fail',
      summary: `pnpm ${detectedVersion} is below Brought's required >= 12.0.0 floor`,
      fix: 'Upgrade pnpm to 12.x (`corepack prepare pnpm@latest --activate`).',
    };
  }

  return {
    id: 'pnpm',
    status: 'pass',
    summary: `pnpm ${detectedVersion} (>= 12.0.0)`,
  };
}

function checkPnpmWorkspace(projectDir: string): DoctorCheckResult {
  const workspacePath = path.join(projectDir, 'pnpm-workspace.yaml');
  const pkg = readJsonFile<PackageManifest>(path.join(projectDir, 'package.json'));
  const isEngineRepo = pkg?.name === 'brought';
  const usesElectron = projectUsesElectron(projectDir);

  if (!usesElectron) {
    if (!existsSync(workspacePath)) {
      return {
        id: 'pnpm-workspace',
        status: 'pass',
        summary: 'Web-only project (Electron pnpm-workspace.yaml allowBuilds not required)',
      };
    }
    const raw = readFileSync(workspacePath, 'utf8');
    const hasHoisted = /^\s*nodeLinker\s*:\s*['"]?hoisted['"]?\s*(?:#.*)?$/m.test(raw);
    return hasHoisted
      ? {
          id: 'pnpm-workspace',
          status: 'pass',
          summary: 'Web-only pnpm-workspace.yaml configures nodeLinker: hoisted',
        }
      : {
          id: 'pnpm-workspace',
          status: 'warn',
          summary: 'Web-only pnpm-workspace.yaml omits nodeLinker: hoisted',
          fix: 'Add `nodeLinker: hoisted` in pnpm-workspace.yaml for reliable pnpm 12 tooling resolution.',
        };
  }

  if (!existsSync(workspacePath)) {
    return {
      id: 'pnpm-workspace',
      status: 'warn',
      summary: 'No pnpm-workspace.yaml found (needed by pnpm 12 for Electron allowBuilds + nodeLinker: hoisted)',
      fix: 'Create pnpm-workspace.yaml with `allowBuilds: { electron: true, electron-winstaller: true }` and `nodeLinker: hoisted`.',
    };
  }

  const raw = readFileSync(workspacePath, 'utf8');
  const hasAllowBuilds = /^\s*allowBuilds\s*:/m.test(raw);
  const hasElectronBuild = /^\s*electron\s*:\s*true\b/m.test(raw);
  const hasHoisted = /^\s*nodeLinker\s*:\s*['"]?hoisted['"]?\s*(?:#.*)?$/m.test(raw);

  const missing: string[] = [];
  if (!hasAllowBuilds || !hasElectronBuild) {
    missing.push('allowBuilds.electron: true');
  }
  if (!isEngineRepo && !hasHoisted) {
    missing.push('nodeLinker: hoisted');
  }

  if (missing.length > 0) {
    return {
      id: 'pnpm-workspace',
      status: 'fail',
      summary: `pnpm-workspace.yaml is missing required pnpm 12 setting(s): ${missing.join(', ')}`,
      fix: 'Set `allowBuilds: { electron: true, electron-winstaller: true }` and `nodeLinker: hoisted` in pnpm-workspace.yaml.',
    };
  }

  return {
    id: 'pnpm-workspace',
    status: 'pass',
    summary: isEngineRepo
      ? 'pnpm-workspace.yaml configures allowBuilds for Electron'
      : 'pnpm-workspace.yaml configures allowBuilds + nodeLinker: hoisted',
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

  const tsconfigPath = path.join(projectDir, 'tsconfig.json');
  if (existsSync(tsconfigPath)) {
    const parsed = parseJsoncFile<{ compilerOptions?: Record<string, unknown> }>(tsconfigPath);
    if (!parsed.ok) {
      return {
        id: 'typescript',
        status: 'fail',
        summary: `tsconfig.json is not valid JSONC (${parsed.error})`,
        fix: 'Fix JSON syntax in tsconfig.json.',
      };
    }

    const opts = parsed.value?.compilerOptions;
    if (opts) {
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
          status: 'fail',
          summary: `TypeScript ${version}, but tsconfig.json enables "noErrorTruncation": true`,
          fix: 'Set `"noErrorTruncation": false` in tsconfig.json (per AGENTS.md and Ritmo SETUP.md).',
        };
      }

      const libs = Array.isArray(opts.lib)
        ? opts.lib.filter((item): item is string => typeof item === 'string').map((s) => s.toLowerCase())
        : [];
      const types = Array.isArray(opts.types)
        ? opts.types.filter((item): item is string => typeof item === 'string')
        : null;

      if (libs.includes('dom') || libs.includes('dom.iterable')) {
        return {
          id: 'typescript',
          status: 'fail',
          summary: `tsconfig.json includes "dom" in compilerOptions.lib, which conflicts with @types/web / @webgpu/types on TS 6/7`,
          fix: 'Use `"lib": ["ESNext"]` and `"types": ["@types/web", "node"]` in tsconfig.json.',
        };
      }

      if (types !== null && !types.includes('@types/web')) {
        return {
          id: 'typescript',
          status: 'warn',
          summary: `tsconfig.json compilerOptions.types omits "@types/web"`,
          fix: 'Include `"@types/web"` in `compilerOptions.types` for WebGPU & DOM typing without `"dom"` conflicts.',
        };
      }
    }
  }

  return {
    id: 'typescript',
    status: 'pass',
    summary: `TypeScript ${version} (strict config, noErrorTruncation: false, @types/web verified)`,
  };
}

function checkZodVersion(projectDir: string): DoctorCheckResult {
  const ownRoot = resolveOwnBroughtRoot();
  const zodDir = resolvePackageDir(projectDir, 'zod', [ownRoot]);
  if (!zodDir) {
    return {
      id: 'zod',
      status: 'fail',
      summary: 'zod is not installed (Brought requires Zod >= 4)',
      fix: 'Run `pnpm add zod@^4`.',
    };
  }
  const version = readJsonFile<PackageManifest>(path.join(zodDir, 'package.json'))?.version ?? '0.0.0';
  if (!isVersionAtLeast(version, '4.0.0')) {
    return {
      id: 'zod',
      status: 'fail',
      summary: `zod@${version} is below Brought's required >= 4.0.0 floor`,
      fix: 'Upgrade `zod` to version 4.x (`pnpm add zod@^4`).',
    };
  }
  return {
    id: 'zod',
    status: 'pass',
    summary: `zod@${version} (>= 4.0.0)`,
  };
}

function checkRapierCompat(projectDir: string): DoctorCheckResult {
  const pkg = readJsonFile<PackageManifest>(path.join(projectDir, 'package.json'));
  const forbidden = ['@dimforge/rapier2d', '@dimforge/rapier3d'] as const;
  const detected = new Set<string>();

  for (const group of [
    pkg?.dependencies,
    pkg?.devDependencies,
    pkg?.optionalDependencies,
    pkg?.peerDependencies,
  ]) {
    if (!group) {
      continue;
    }
    for (const name of forbidden) {
      if (Object.prototype.hasOwnProperty.call(group, name)) {
        detected.add(name);
      }
    }
  }

  for (const name of forbidden) {
    const directDir = path.join(projectDir, 'node_modules', ...name.split('/'));
    if (existsSync(path.join(directDir, 'package.json'))) {
      detected.add(name);
    }
  }

  if (detected.size > 0) {
    return {
      id: 'rapier-compat',
      status: 'fail',
      summary: `Forbidden non-compat Rapier package(s) detected: ${[...detected].join(', ')}`,
      fix: 'Remove non-compat Rapier packages and use `@dimforge/rapier2d-compat` / `@dimforge/rapier3d-compat` via `brought/physics2d` or `brought/physics3d`.',
    };
  }

  return {
    id: 'rapier-compat',
    status: 'pass',
    summary: 'No forbidden non-compat @dimforge/rapier2d/3d packages detected',
  };
}

function checkOxlintTools(projectDir: string): DoctorCheckResult {
  const ownRoot = resolveOwnBroughtRoot();
  const oxlintDir = resolvePackageDir(projectDir, 'oxlint', [ownRoot]);
  const tsgolintDir = resolvePackageDir(projectDir, 'oxlint-tsgolint', [ownRoot]);

  const missing: string[] = [];
  if (!oxlintDir) {
    missing.push('oxlint');
  }
  if (!tsgolintDir) {
    missing.push('oxlint-tsgolint');
  }

  if (missing.length > 0) {
    return {
      id: 'oxlint-tools',
      status: 'fail',
      summary: `Missing type-aware linting tool(s): ${missing.join(', ')}`,
      fix: `Install missing tool(s) with \`pnpm add -D ${missing.join(' ')}\` (required for \`oxlint --type-aware\`).`,
    };
  }

  const oxlintVer =
    readJsonFile<PackageManifest>(path.join(oxlintDir!, 'package.json'))?.version ?? 'unknown';
  const tsgolintVer =
    readJsonFile<PackageManifest>(path.join(tsgolintDir!, 'package.json'))?.version ?? 'unknown';

  return {
    id: 'oxlint-tools',
    status: 'pass',
    summary: `oxlint@${oxlintVer} + oxlint-tsgolint@${tsgolintVer} ready for --type-aware`,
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
  const projectPkg = readJsonFile<PackageManifest>(path.join(projectDir, 'package.json'));
  const isEngineRepo = projectPkg?.name === 'brought';
  const pixiDir = resolvePackageDir(projectDir, 'pixi.js', [ownRoot]);
  const directPixi3dDir = resolvePackageDir(projectDir, '@pixi/3d', []);
  const pixi3dDir = isEngineRepo
    ? resolvePackageDir(projectDir, '@pixi/3d', [ownRoot])
    : directPixi3dDir;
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

  const importsRender3D =
    !isEngineRepo && scanProjectSourceFiles(projectDir, RENDER3D_IMPORT_PATTERN, ['src']);
  const declaresPixi3d = hasDeclaredDependency(projectPkg, '@pixi/3d');

  if (importsRender3D && !declaresPixi3d && !directPixi3dDir) {
    return {
      id: 'pixi-compat',
      status: 'fail',
      summary: 'Project imports "brought/render3d" without optional peer dependency "@pixi/3d"',
      fix: 'Install `@pixi/3d` (`pnpm add @pixi/3d`) to use `brought/render3d`, or switch to 2D-only `brought/render`.',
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

  if ((pixi3dVer || declaresPixi3d) && !isVersionAtLeast(pixiVer, '8.24.0')) {
    return {
      id: 'pixi-compat',
      status: 'fail',
      summary: `pixi.js@${pixiVer} is too old for @pixi/3d${pixi3dVer ? `@${pixi3dVer}` : ''} (requires pixi.js >= 8.24.0)`,
      fix: 'Upgrade `pixi.js` to `8.24.0` or newer.',
    };
  }

  if (importsRender3D && declaresPixi3d && !directPixi3dDir) {
    return {
      id: 'pixi-compat',
      status: 'warn',
      summary: `Project declares @pixi/3d for brought/render3d, but @pixi/3d is not yet installed in node_modules (pixi.js@${pixiVer})`,
      fix: 'Run `pnpm install`.',
    };
  }

  const parts = [`pixi.js@${pixiVer}`];
  if (pixi3dVer) {
    parts.push(`@pixi/3d@${pixi3dVer}`);
  } else {
    parts.push('2D-only (no @pixi/3d)');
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
  const candidateRoots = [
    path.join(projectDir, '.agents', 'skills'),
    path.join(projectDir, '.claude', 'skills'),
  ];

  const missing: string[] = [];
  const copied: string[] = [];
  const broken: string[] = [];
  let linkedCount = 0;

  for (const spec of expected) {
    let status: 'linked' | 'copied' | 'broken' | 'missing' = 'missing';

    for (const root of candidateRoots) {
      const linkPath = path.join(root, spec.name);
      let stat: ReturnType<typeof lstatSync> | null = null;
      try {
        stat = lstatSync(linkPath);
      } catch {
        stat = null;
      }

      if (stat === null) {
        continue;
      }

      if (!stat.isSymbolicLink()) {
        if (status === 'missing') {
          status = 'copied';
        }
        continue;
      }

      try {
        const target = realpathSync(linkPath);
        if (existsSync(path.join(target, 'SKILL.md'))) {
          status = 'linked';
          break;
        }
        if (status === 'missing') {
          status = 'broken';
        }
      } catch {
        if (status === 'missing') {
          status = 'broken';
        }
      }
    }

    if (status === 'linked') {
      linkedCount++;
    } else if (status === 'copied') {
      copied.push(spec.name);
    } else if (status === 'broken') {
      broken.push(spec.name);
    } else {
      missing.push(spec.name);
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
    summary: `All ${linkedCount}/${expected.length} official agent skills linked cleanly (.agents/skills/ or .claude/skills/)`,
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

  const parsedResult = parseJsoncFile<unknown>(configPath);
  if (!parsedResult.ok) {
    return {
      id: 'oxlint-config',
      status: 'fail',
      summary: `.oxlintrc.json is not valid JSONC (${parsedResult.error})`,
      fix: 'Fix JSONC syntax in .oxlintrc.json.',
    };
  }

  if (!isRecord(parsedResult.value)) {
    return {
      id: 'oxlint-config',
      status: 'fail',
      summary: '.oxlintrc.json must be a JSON object',
      fix: 'Replace .oxlintrc.json with a valid flat oxlint configuration object.',
    };
  }

  const parsed = parsedResult.value;
  if (parsed.extends !== undefined) {
    return {
      id: 'oxlint-config',
      status: 'fail',
      summary: '.oxlintrc.json uses "extends", which disables ritmo-devtools simulation coverage checks',
      fix: 'Flatten .oxlintrc.json so all ritmo/* rules are listed directly without "extends".',
    };
  }

  const jsPlugins = parsed.jsPlugins;
  const hasPlugin =
    Array.isArray(jsPlugins) &&
    jsPlugins.some(
      (entry) =>
        entry === RITMO_PLUGIN_PACKAGE ||
        (isRecord(entry) && entry.specifier === RITMO_PLUGIN_PACKAGE),
    );
  if (!hasPlugin) {
    return {
      id: 'oxlint-config',
      status: 'fail',
      summary: `.oxlintrc.json does not enable "${RITMO_PLUGIN_PACKAGE}" in "jsPlugins"`,
      fix: `Add "${RITMO_PLUGIN_PACKAGE}" to "jsPlugins" in .oxlintrc.json.`,
    };
  }

  const expectedScopes = loadExpectedRitmoRuleScopes(projectDir);
  const topRules = isRecord(parsed.rules) ? parsed.rules : {};
  const overrides = Array.isArray(parsed.overrides) ? parsed.overrides.filter(isRecord) : [];
  const simOverrides = overrides.filter((ov) => overrideMatchesSimFiles(ov.files));

  const missingRules: string[] = [];
  const disabledRules: string[] = [];
  const wrongScopeRules: string[] = [];

  for (const [shortName, scope] of Object.entries(expectedScopes)) {
    const fullName = `ritmo/${shortName}`;
    if (scope === 'everywhere') {
      if (!Object.prototype.hasOwnProperty.call(topRules, fullName)) {
        // Check if accidentally placed only inside an override.
        const inOverride = overrides.some(
          (ov) => isRecord(ov.rules) && Object.prototype.hasOwnProperty.call(ov.rules, fullName),
        );
        if (inOverride) {
          wrongScopeRules.push(fullName);
        } else {
          missingRules.push(fullName);
        }
        continue;
      }
      if (getRuleSeverity(topRules[fullName]) !== 'on') {
        disabledRules.push(fullName);
      }
    } else {
      // Simulation rule: must be enabled at top level OR in a simulation override matching src/sim/**.
      const topSet = Object.prototype.hasOwnProperty.call(topRules, fullName);
      let effectiveState: 'missing' | 'on' | 'off' = topSet
        ? getRuleSeverity(topRules[fullName]) === 'on'
          ? 'on'
          : 'off'
        : 'missing';

      for (const ov of simOverrides) {
        if (isRecord(ov.rules) && Object.prototype.hasOwnProperty.call(ov.rules, fullName)) {
          effectiveState = getRuleSeverity(ov.rules[fullName]) === 'on' ? 'on' : 'off';
        }
      }

      if (effectiveState === 'missing') {
        missingRules.push(fullName);
      } else if (effectiveState === 'off') {
        disabledRules.push(fullName);
      }
    }
  }

  if (simOverrides.length === 0) {
    const allSimOnTop = Object.entries(expectedScopes)
      .filter(([, scope]) => scope === 'simulation')
      .every(([shortName]) => getRuleSeverity(topRules[`ritmo/${shortName}`]) === 'on');
    if (!allSimOnTop) {
      return {
        id: 'oxlint-config',
        status: 'fail',
        summary: '.oxlintrc.json is missing an overrides entry covering "src/sim/**"',
        fix: 'Add an overrides entry with `"files": ["src/sim/**"]` enabling all simulation ritmo/* rules.',
      };
    }
  }

  const issues: string[] = [];
  if (missingRules.length > 0) {
    issues.push(`missing ${missingRules.length} rule(s): ${missingRules.join(', ')}`);
  }
  if (disabledRules.length > 0) {
    issues.push(`disabled ("off"/0) rule(s): ${disabledRules.join(', ')}`);
  }
  if (wrongScopeRules.length > 0) {
    issues.push(`global rule(s) scoped only to overrides: ${wrongScopeRules.join(', ')}`);
  }

  if (issues.length > 0) {
    return {
      id: 'oxlint-config',
      status: 'fail',
      summary: `.oxlintrc.json invalid: ${issues.join('; ')}`,
      fix: 'Enable every required @typeonce/oxlint-plugin-ritmo rule with "error" in its proper scope (top-level or src/sim/** override).',
    };
  }

  // Verify `ritmo/keep-simulation-headless` blocks Brought render/audio/electron + Pixi packages.
  let headlessRuleValue: unknown = topRules['ritmo/keep-simulation-headless'];
  for (const ov of simOverrides) {
    if (
      isRecord(ov.rules) &&
      Object.prototype.hasOwnProperty.call(ov.rules, 'ritmo/keep-simulation-headless')
    ) {
      headlessRuleValue = ov.rules['ritmo/keep-simulation-headless'];
    }
  }
  const blockedPackages = new Set(extractHeadlessPackages(headlessRuleValue));
  const missingBlocked = REQUIRED_HEADLESS_PACKAGES.filter((pkg) => !blockedPackages.has(pkg));
  if (missingBlocked.length > 0) {
    return {
      id: 'oxlint-config',
      status: 'fail',
      summary: `ritmo/keep-simulation-headless is missing blocked package(s): ${missingBlocked.join(', ')}`,
      fix: `Include ${JSON.stringify(REQUIRED_HEADLESS_PACKAGES)} in ritmo/keep-simulation-headless options.packages.`,
    };
  }

  const totalRules = Object.keys(expectedScopes).length;
  return {
    id: 'oxlint-config',
    status: 'pass',
    summary: `Flat .oxlintrc.json enables all ${totalRules} ritmo/* rules, src/sim/** overrides, and headless package blocks`,
  };
}

function normalizeOutDir(raw: unknown): string {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    return 'dist-web';
  }
  return raw.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
}

function checkBroughtConfig(projectDir: string): DoctorCheckResult {
  const configPath = path.join(projectDir, 'brought.config.json');
  if (!existsSync(configPath)) {
    const pkg = readJsonFile<PackageManifest>(path.join(projectDir, 'package.json'));
    if (pkg?.name === 'brought') {
      return {
        id: 'brought-config',
        status: 'pass',
        summary: 'Engine repository root (no game brought.config.json required)',
      };
    }
    return {
      id: 'brought-config',
      status: 'warn',
      summary: 'No brought.config.json found in project root',
      fix: 'Create brought.config.json with id, name, targetFps, renderer, desktop, and web settings.',
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(configPath, 'utf8'));
  } catch (err) {
    return {
      id: 'brought-config',
      status: 'fail',
      summary: `brought.config.json is not valid JSON (${err instanceof Error ? err.message : String(err)})`,
      fix: 'Fix JSON syntax in brought.config.json.',
    };
  }

  if (!isRecord(parsed)) {
    return {
      id: 'brought-config',
      status: 'fail',
      summary: 'brought.config.json must be a JSON object',
      fix: 'Use a JSON object conforming to brought/config.schema.json.',
    };
  }

  const errors: string[] = [];
  if (typeof parsed.id !== 'string' || parsed.id.trim().length === 0) {
    errors.push('missing non-empty string "id"');
  }
  if (typeof parsed.name !== 'string' || parsed.name.trim().length === 0) {
    errors.push('missing non-empty string "name"');
  }
  if (
    parsed.targetFps !== undefined &&
    (typeof parsed.targetFps !== 'number' ||
      !Number.isSafeInteger(parsed.targetFps) ||
      parsed.targetFps <= 0)
  ) {
    errors.push('"targetFps" must be a positive integer');
  }

  if (parsed.renderer !== undefined) {
    if (!isRecord(parsed.renderer)) {
      errors.push('"renderer" must be an object');
    } else if (parsed.renderer.preference !== undefined) {
      if (!Array.isArray(parsed.renderer.preference) || parsed.renderer.preference.length === 0) {
        errors.push('"renderer.preference" must be a non-empty array');
      } else {
        for (const item of parsed.renderer.preference) {
          if (item !== 'webgpu' && item !== 'webgl') {
            errors.push(`"renderer.preference" contains forbidden backend ${JSON.stringify(item)} (only "webgpu" and "webgl" are allowed)`);
          }
        }
      }
    }
  }

  if (parsed.desktop !== undefined) {
    if (!isRecord(parsed.desktop)) {
      errors.push('"desktop" must be an object');
    } else {
      const mode = parsed.desktop.windowMode;
      if (mode !== undefined && mode !== 'borderless' && mode !== 'windowed' && mode !== 'fullscreen') {
        errors.push(`invalid desktop.windowMode ${JSON.stringify(mode)}`);
      }
      const scheme = parsed.desktop.scheme;
      if (scheme !== undefined) {
        const cleaned =
          typeof scheme === 'string'
            ? scheme
                .trim()
                .toLowerCase()
                .replace(/:(?:\/\/)?$/, '')
                .replace(/:+$/, '')
            : '';
        if (!/^[a-z][a-z0-9+.-]*$/.test(cleaned)) {
          errors.push(`invalid desktop.scheme ${JSON.stringify(scheme)}`);
        }
      }
    }
  }

  if (parsed.logging !== undefined) {
    if (!isRecord(parsed.logging)) {
      errors.push('"logging" must be an object');
    } else {
      if (
        parsed.logging.level !== undefined &&
        (typeof parsed.logging.level !== 'string' || !VALID_LOG_LEVELS.has(parsed.logging.level))
      ) {
        errors.push(`invalid logging.level ${JSON.stringify(parsed.logging.level)}`);
      }
      if (
        parsed.logging.maxEntries !== undefined &&
        (typeof parsed.logging.maxEntries !== 'number' ||
          !Number.isSafeInteger(parsed.logging.maxEntries) ||
          parsed.logging.maxEntries < 1)
      ) {
        errors.push('"logging.maxEntries" must be an integer >= 1');
      }
      for (const intKey of ['maxFileLines', 'crashLogMaxLines'] as const) {
        const v = parsed.logging[intKey];
        if (v !== undefined && (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 100)) {
          errors.push(`"logging.${intKey}" must be an integer >= 100`);
        }
      }
    }
  }

  if (parsed.save !== undefined) {
    if (!isRecord(parsed.save)) {
      errors.push('"save" must be an object');
    } else {
      if (
        parsed.save.defaultCompression !== undefined &&
        (typeof parsed.save.defaultCompression !== 'string' ||
          !VALID_SAVE_COMPRESSIONS.has(parsed.save.defaultCompression))
      ) {
        errors.push(
          `invalid save.defaultCompression ${JSON.stringify(parsed.save.defaultCompression)}`,
        );
      }
      if (
        parsed.save.maxUncompressedBytes !== undefined &&
        (typeof parsed.save.maxUncompressedBytes !== 'number' ||
          !Number.isSafeInteger(parsed.save.maxUncompressedBytes) ||
          parsed.save.maxUncompressedBytes < 1024)
      ) {
        errors.push('"save.maxUncompressedBytes" must be an integer >= 1024');
      }
    }
  }

  if (parsed.steam !== undefined) {
    if (!isRecord(parsed.steam)) {
      errors.push('"steam" must be an object');
    } else {
      if (
        parsed.steam.appId !== undefined &&
        (typeof parsed.steam.appId !== 'number' ||
          !Number.isSafeInteger(parsed.steam.appId) ||
          parsed.steam.appId < 1)
      ) {
        errors.push('"steam.appId" must be a positive integer');
      }
      for (const boolKey of [
        'enabled',
        'restartAppIfNecessary',
        'cloudSaves',
        'steamIdScopedStorage',
        'overlaySafe',
      ] as const) {
        const v = parsed.steam[boolKey];
        if (v !== undefined && typeof v !== 'boolean') {
          errors.push(`"steam.${boolKey}" must be a boolean`);
        }
      }
    }
  }

  // Check outDir drift across web.outDir, desktop.distWebDir (when desktop is configured), and electron-builder.yml.
  const webOutDir = normalizeOutDir(isRecord(parsed.web) ? parsed.web.outDir : undefined);
  if (isRecord(parsed.desktop)) {
    const desktopDistWebDir = normalizeOutDir(parsed.desktop.distWebDir);
    if (webOutDir !== desktopDistWebDir) {
      errors.push(
        `outDir drift: web.outDir ("${webOutDir}") !== desktop.distWebDir ("${desktopDistWebDir}")`,
      );
    }
  }

  const builderPath = path.join(projectDir, 'electron-builder.yml');
  if (existsSync(builderPath)) {
    const builderRaw = readFileSync(builderPath, 'utf8');
    const expectedGlob = `${webOutDir}/**/*`;
    if (!builderRaw.includes(expectedGlob) && !builderRaw.includes(`${webOutDir}/`)) {
      errors.push(
        `outDir drift: electron-builder.yml does not include "${expectedGlob}" matching web.outDir`,
      );
    }
  }

  if (errors.length > 0) {
    return {
      id: 'brought-config',
      status: 'fail',
      summary: `brought.config.json validation failed: ${errors.join('; ')}`,
      fix: 'Align brought.config.json with brought/config.schema.json and keep web.outDir, desktop.distWebDir, and electron-builder.yml in sync.',
    };
  }

  return {
    id: 'brought-config',
    status: 'pass',
    summary: isRecord(parsed.desktop)
      ? `brought.config.json valid (outDir="${webOutDir}" synced across web, desktop, and electron-builder)`
      : `brought.config.json valid (web-only outDir="${webOutDir}")`,
  };
}

function checkElectronReadiness(projectDir: string): DoctorCheckResult {
  if (!projectUsesElectron(projectDir)) {
    return {
      id: 'electron',
      status: 'pass',
      summary: 'Web-only project (Electron not required)',
    };
  }
  const status = inspectElectronBinary(projectDir);
  if (!status.packageDir) {
    return {
      id: 'electron',
      status: 'warn',
      summary: 'Electron is not installed (Web-only mode)',
      fix: 'Install Electron 45+ with `pnpm add -D electron electron-builder` for desktop/Steam builds.',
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

function checkSteamReadiness(projectDir: string): DoctorCheckResult {
  const cfg = readJsonFile<{
    readonly steam?: {
      readonly enabled?: unknown;
      readonly appId?: unknown;
    };
  }>(path.join(projectDir, 'brought.config.json'));

  if (!cfg?.steam || cfg.steam.enabled !== true) {
    return {
      id: 'steam',
      status: 'pass',
      summary: 'Steam integration disabled (optional; set steam.enabled: true in brought.config.json for Steamworks)',
    };
  }

  const pkg = readJsonFile<PackageManifest>(path.join(projectDir, 'package.json'));
  const electronStatus = inspectElectronBinary(projectDir, []);
  if (!hasDeclaredDependency(pkg, 'electron') && !electronStatus.packageDir) {
    return {
      id: 'steam',
      status: 'fail',
      summary: 'steam.enabled is true in brought.config.json, but Electron is not configured in this project',
      fix: 'Install Electron (`pnpm add -D electron electron-builder`) or set `steam.enabled: false` for web-only projects.',
    };
  }

  const warnings: string[] = [];
  const appId = cfg.steam.appId;
  if (typeof appId !== 'number' || !Number.isSafeInteger(appId) || appId < 1) {
    warnings.push('steam.appId is not set (use 480 for local Spacewar testing or your assigned Steam App ID)');
  }
  if (!existsSync(path.join(projectDir, 'electron-builder.yml'))) {
    warnings.push('electron-builder.yml is missing (needed for unpacked SteamPipe depot builds via `brought build --steam`)');
  }
  const hasSteamworks =
    hasDeclaredDependency(pkg, 'steamworks.js') ||
    resolvePackageDir(projectDir, 'steamworks.js', []) !== null;
  if (!hasSteamworks) {
    warnings.push('optional peer "steamworks.js" is not declared/installed (Steamworks will run in no-op fallback)');
  }
  const hygiene = checkSteamDepotHygiene(projectDir);
  if (!hygiene.ok) {
    warnings.push(`steam_appid.txt present in build output (${hygiene.steamAppIdFiles.join(', ')})`);
  }

  if (warnings.length > 0) {
    return {
      id: 'steam',
      status: 'warn',
      summary: `Steam enabled with ${warnings.length} warning(s): ${warnings.join('; ')}`,
      fix: 'Configure steam.appId, ensure electron-builder.yml + optional steamworks.js are present, and remove steam_appid.txt from release/ before SteamPipe upload.',
    };
  }

  return {
    id: 'steam',
    status: 'pass',
    summary: `Steam ready (appId=${String(appId)}, unpacked SteamPipe builds via \`brought build --steam\`)`,
  };
}

/**
 * Runs all Brought environment and project health checks.
 */
export function runDoctor(
  projectDir: string = process.cwd(),
  options: RunDoctorOptions = {},
): DoctorReport {
  const resolved = path.resolve(projectDir);
  const checks: DoctorCheckResult[] = [
    checkNode(),
    checkPnpm(options.pnpmVersion),
    checkPnpmWorkspace(resolved),
    checkTypeScript(resolved),
    checkZodVersion(resolved),
    checkRapierCompat(resolved),
    checkRitmoVersions(resolved),
    checkPixiCompatibility(resolved),
    checkOxlintTools(resolved),
    checkSkillLinks(resolved),
    checkOxlintConfig(resolved),
    checkBroughtConfig(resolved),
    checkElectronReadiness(resolved),
    checkSteamReadiness(resolved),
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
