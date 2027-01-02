import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface PackageManifest {
  readonly name?: string;
  readonly version?: string;
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly devDependencies?: Readonly<Record<string, string>>;
  readonly peerDependencies?: Readonly<Record<string, string>>;
  readonly optionalDependencies?: Readonly<Record<string, string>>;
  readonly bin?: string | Readonly<Record<string, string>>;
}

/**
 * Resolves the root directory of the `brought` package hosting this CLI.
 */
export function resolveOwnBroughtRoot(): string {
  const ownDir = path.dirname(fileURLToPath(import.meta.url));
  let cursor = ownDir;
  for (let depth = 0; depth < 6; depth++) {
    const candidate = path.join(cursor, 'package.json');
    if (existsSync(candidate)) {
      try {
        const pkg = JSON.parse(readFileSync(candidate, 'utf8')) as PackageManifest;
        if (pkg.name === 'brought') {
          return safeRealpath(cursor);
        }
      } catch {
        // Keep walking up.
      }
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      break;
    }
    cursor = parent;
  }
  return safeRealpath(path.resolve(ownDir, '../..'));
}

export function safeRealpath(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  try {
    return existsSync(resolved) ? realpathSync(resolved) : resolved;
  } catch {
    return resolved;
  }
}

export function readJsonFile<T>(filePath: string): T | null {
  try {
    return JSON.parse(readFileSync(filePath, 'utf8')) as T;
  } catch {
    return null;
  }
}

function lookupPackageInNodeModules(startDir: string, pkgName: string): string | null {
  let cursor = path.resolve(startDir);
  while (true) {
    if (path.basename(cursor) !== 'node_modules') {
      const candidate = path.join(cursor, 'node_modules', ...pkgName.split('/'));
      if (existsSync(path.join(candidate, 'package.json'))) {
        return safeRealpath(candidate);
      }
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      return null;
    }
    cursor = parent;
  }
}

function findEnclosingPackageRoot(entryFile: string, expectedName: string): string | null {
  let cursor = path.dirname(path.resolve(entryFile));
  for (let depth = 0; depth < 8; depth++) {
    const manifestPath = path.join(cursor, 'package.json');
    if (existsSync(manifestPath)) {
      const manifest = readJsonFile<PackageManifest>(manifestPath);
      if (manifest?.name === expectedName) {
        return safeRealpath(cursor);
      }
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      break;
    }
    cursor = parent;
  }
  return null;
}

/**
 * Resolves the directory containing `<pkgName>/package.json` starting from `projectDir`,
 * with optional fallback search anchors (e.g. Brought's own package root).
 *
 * Works reliably even for packages whose `"exports"` map does not expose `./package.json`
 * (such as `pixi.js` and `@pixi/sound`).
 */
export function resolvePackageDir(
  projectDir: string,
  pkgName: string,
  fallbackAnchors: readonly string[] = [],
): string | null {
  const resolvedProject = path.resolve(projectDir);

  if (pkgName === 'brought') {
    const projectPkg = readJsonFile<PackageManifest>(path.join(resolvedProject, 'package.json'));
    if (projectPkg?.name === 'brought') {
      return safeRealpath(resolvedProject);
    }
  }

  const anchorDirs = [
    resolvedProject,
    ...fallbackAnchors.map((anchor) =>
      anchor.endsWith('package.json') ? path.dirname(path.resolve(anchor)) : path.resolve(anchor),
    ),
  ];

  // 1. Walk node_modules from projectDir and each fallback anchor (bypasses strict `exports` maps).
  for (const dir of anchorDirs) {
    const found = lookupPackageInNodeModules(dir, pkgName);
    if (found) {
      return found;
    }
  }

  // 2. Fall back to Node's createRequire resolution (for pnpm store / custom exports).
  for (const dir of anchorDirs) {
    const anchorFile = path.join(dir, 'package.json');
    try {
      const req = createRequire(anchorFile);
      try {
        const pkgJsonPath = req.resolve(`${pkgName}/package.json`);
        return safeRealpath(path.dirname(pkgJsonPath));
      } catch {
        const entryPath = req.resolve(pkgName);
        const enclosing = findEnclosingPackageRoot(entryPath, pkgName);
        if (enclosing) {
          return enclosing;
        }
      }
    } catch {
      // Try next anchor.
    }
  }

  return null;
}

/**
 * Resolves a package's JS binary entrypoint (e.g. `vite/bin/vite.js`) so we can invoke it
 * directly via `process.execPath` (`node`) without `.cmd` / shell quoting pitfalls on Windows.
 */
export function resolvePackageBin(
  projectDir: string,
  pkgName: string,
  binName: string,
  fallbackAnchors: readonly string[] = [],
): string | null {
  const pkgDir = resolvePackageDir(projectDir, pkgName, fallbackAnchors);
  if (!pkgDir) {
    return null;
  }
  const manifest = readJsonFile<PackageManifest>(path.join(pkgDir, 'package.json'));
  if (!manifest?.bin) {
    return null;
  }
  const relativeBin =
    typeof manifest.bin === 'string' ? manifest.bin : manifest.bin[binName];
  if (!relativeBin) {
    return null;
  }
  const fullPath = path.resolve(pkgDir, relativeBin);
  return existsSync(fullPath) ? fullPath : null;
}

export interface ElectronBinaryStatus {
  readonly packageDir: string | null;
  readonly version: string | null;
  readonly installed: boolean;
  readonly executablePath: string | null;
  readonly installScript: string | null;
  readonly cliScript: string | null;
}

/**
 * Inspects Electron 45 installation status WITHOUT triggering a lazy download.
 */
export function inspectElectronBinary(
  projectDir: string,
  fallbackAnchors: readonly string[] = [resolveOwnBroughtRoot()],
): ElectronBinaryStatus {
  const packageDir = resolvePackageDir(projectDir, 'electron', fallbackAnchors);
  if (!packageDir) {
    return {
      packageDir: null,
      version: null,
      installed: false,
      executablePath: null,
      installScript: null,
      cliScript: null,
    };
  }

  const manifest = readJsonFile<PackageManifest>(path.join(packageDir, 'package.json'));
  const version = manifest?.version ?? null;
  const installScript = existsSync(path.join(packageDir, 'install.js'))
    ? path.join(packageDir, 'install.js')
    : null;
  const cliScript = existsSync(path.join(packageDir, 'cli.js'))
    ? path.join(packageDir, 'cli.js')
    : null;

  const pathTxt = path.join(packageDir, 'path.txt');
  let relExec: string | null = null;
  if (existsSync(pathTxt)) {
    relExec = readFileSync(pathTxt, 'utf8').trim() || null;
  }

  const overrideDir = process.env.ELECTRON_OVERRIDE_DIST_PATH;
  let executablePath: string | null = null;
  if (overrideDir) {
    executablePath = path.join(overrideDir, relExec ?? 'electron');
  } else if (relExec) {
    executablePath = path.join(packageDir, 'dist', relExec);
  }

  const installed = executablePath !== null && existsSync(executablePath);

  return {
    packageDir,
    version,
    installed,
    executablePath: installed ? executablePath : null,
    installScript,
    cliScript,
  };
}

/**
 * Ensures the Electron 45 binary is downloaded (running Electron's `install.js` if missing).
 */
export function ensureElectronBinary(
  projectDir: string,
  fallbackAnchors: readonly string[] = [resolveOwnBroughtRoot()],
): ElectronBinaryStatus {
  const status = inspectElectronBinary(projectDir, fallbackAnchors);
  if (!status.packageDir) {
    throw new Error(
      'Electron is not installed. Run `pnpm add -D electron` in your project directory first.',
    );
  }
  if (status.installed) {
    return status;
  }
  if (!status.installScript) {
    throw new Error(
      `Electron package at ${status.packageDir} is missing install.js; reinstall electron.`,
    );
  }

  console.log('[brought] Electron binary is not downloaded yet; running install-electron...');
  const result = spawnSync(process.execPath, [status.installScript], {
    cwd: projectDir,
    stdio: 'inherit',
    env: cleanElectronEnv(process.env),
  });
  if (result.status !== 0) {
    throw new Error(
      `Electron binary download failed (exit code ${result.status ?? 'unknown'}). Try running "pnpm exec install-electron".`,
    );
  }

  const updated = inspectElectronBinary(projectDir, fallbackAnchors);
  if (!updated.installed) {
    throw new Error('Electron binary still missing after install-electron completed.');
  }
  return updated;
}

/**
 * Returns a copy of `env` with `ELECTRON_RUN_AS_NODE` removed so Electron always
 * launches as a real Chromium desktop host rather than plain Node.
 */
export function cleanElectronEnv(
  env: NodeJS.ProcessEnv,
  overrides: Readonly<Record<string, string | undefined>> = {},
): NodeJS.ProcessEnv {
  const next: NodeJS.ProcessEnv = { ...env };
  delete next.ELECTRON_RUN_AS_NODE;
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) {
      delete next[key];
    } else {
      next[key] = value;
    }
  }
  return next;
}

/**
 * Parses `major.minor.patch` from a semver string and returns `true` when `actual >= minimum`.
 */
export function isVersionAtLeast(actual: string, minimum: string): boolean {
  const parse = (ver: string): [number, number, number] => {
    const cleaned = ver.trim().replace(/^[^0-9]*/, '');
    const [maj = '0', min = '0', patch = '0'] = cleaned.split(/[.-]/);
    return [Number(maj) || 0, Number(min) || 0, Number(patch) || 0];
  };
  const [aMaj, aMin, aPatch] = parse(actual);
  const [mMaj, mMin, mPatch] = parse(minimum);
  if (aMaj !== mMaj) {
    return aMaj > mMaj;
  }
  if (aMin !== mMin) {
    return aMin > mMin;
  }
  return aPatch >= mPatch;
}

/**
 * Reads Brought's own pinned dependency versions so scaffolded games stay 100% version-locked.
 */
export function getBroughtPinnedVersions(): {
  readonly brought: string;
  readonly ritmo: string;
  readonly ritmoTools: string;
  readonly pixi3d: string;
  readonly rapier2d: string;
  readonly rapier3d: string;
  readonly steamworks: string;
  readonly typescript: string;
  readonly typesWeb: string;
  readonly typesNode: string;
  readonly vite: string;
  readonly vitest: string;
  readonly vitestBrowserPlaywright: string;
  readonly playwright: string;
  readonly electron: string;
  readonly electronBuilder: string;
  readonly oxlint: string;
  readonly oxlintTsgolint: string;
  readonly zod: string;
} {
  const ownRoot = resolveOwnBroughtRoot();
  const pkg = readJsonFile<PackageManifest>(path.join(ownRoot, 'package.json'));
  const deps = pkg?.dependencies ?? {};
  const devDeps = pkg?.devDependencies ?? {};
  const peerDeps = pkg?.peerDependencies ?? {};
  const ritmo = deps['@typeonce/ritmo'] ?? '0.30.0';
  const rawSteamworks = peerDeps['steamworks.js'] ?? '>=0.3.0';
  const steamworks = rawSteamworks.startsWith('>=')
    ? `^${rawSteamworks.slice(2).trim()}`
    : rawSteamworks;

  return {
    brought: pkg?.version ?? '0.3.0',
    ritmo,
    ritmoTools: devDeps['@typeonce/ritmo-tools'] ?? ritmo,
    pixi3d: devDeps['@pixi/3d'] ?? '0.2.1',
    rapier2d: devDeps['@dimforge/rapier2d-compat'] ?? '0.21.0',
    rapier3d: devDeps['@dimforge/rapier3d-compat'] ?? '0.21.0',
    steamworks,
    typescript: devDeps.typescript ?? '7.1.2',
    typesWeb: devDeps['@types/web'] ?? '0.0.369',
    typesNode: devDeps['@types/node'] ?? '24.19.5',
    vite: devDeps.vite ?? '8.4.6',
    vitest: devDeps.vitest ?? '5.1.2',
    vitestBrowserPlaywright: devDeps['@vitest/browser-playwright'] ?? '5.1.2',
    playwright: devDeps.playwright ?? '1.66.1',
    electron: devDeps.electron ?? '45.8.2',
    electronBuilder: devDeps['electron-builder'] ?? '26.18.0',
    oxlint: devDeps.oxlint ?? '1.99.0',
    oxlintTsgolint: devDeps['oxlint-tsgolint'] ?? '7.1.2000',
    zod: deps.zod ?? '4.6.7',
  };
}

/**
 * Checks whether `depName` is listed in any dependency section of `pkg`.
 */
export function hasDeclaredDependency(
  pkg: PackageManifest | null,
  depName: string,
): boolean {
  if (!pkg) {
    return false;
  }
  for (const group of [
    pkg.dependencies,
    pkg.devDependencies,
    pkg.optionalDependencies,
    pkg.peerDependencies,
  ]) {
    if (group && Object.prototype.hasOwnProperty.call(group, depName)) {
      return true;
    }
  }
  return false;
}

const SOURCE_SCAN_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs']);
const IGNORED_PROJECT_DIRS = new Set(['node_modules', '.git', 'dist', 'dist-web', 'release']);

/**
 * Scans project source directories (defaults to `['src']`) for files matching `pattern`.
 */
export function scanProjectSourceFiles(
  projectDir: string,
  pattern: RegExp,
  subdirs: readonly string[] = ['src'],
): boolean {
  const resolvedRoot = path.resolve(projectDir);

  const scanDir = (dir: string, depth: number): boolean => {
    if (depth > 8 || !existsSync(dir)) {
      return false;
    }
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return false;
    }

    for (const entry of entries) {
      if (IGNORED_PROJECT_DIRS.has(entry.name)) {
        continue;
      }
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (scanDir(fullPath, depth + 1)) {
          return true;
        }
        continue;
      }
      if (!entry.isFile()) {
        continue;
      }
      const ext = path.extname(entry.name).toLowerCase();
      if (!SOURCE_SCAN_EXTENSIONS.has(ext)) {
        continue;
      }
      try {
        const text = readFileSync(fullPath, 'utf8');
        if (pattern.test(text)) {
          return true;
        }
      } catch {
        // Ignore unreadable file.
      }
    }
    return false;
  };

  for (const subdir of subdirs) {
    if (scanDir(path.resolve(resolvedRoot, subdir), 0)) {
      return true;
    }
  }
  return false;
}

const RENDER3D_IMPORT_PATTERN =
  /(?:from\s+['"]brought\/render3d['"]|import\s*\(\s*['"]brought\/render3d['"]\s*\)|import\s+['"]brought\/render3d['"]|from\s+['"]@pixi\/3d(?:\/extras)?['"]|import\s+['"]@pixi\/3d(?:\/extras)?['"])/;

/**
 * Returns `true` when the project imports `brought/render3d` / `@pixi/3d` in `src/`
 * or declares `@pixi/3d` in its `package.json` (excluding the `brought` engine repo itself).
 */
export function projectUsesRender3D(projectDir: string): boolean {
  const resolved = path.resolve(projectDir);
  const pkg = readJsonFile<PackageManifest>(path.join(resolved, 'package.json'));
  if (pkg?.name !== 'brought' && hasDeclaredDependency(pkg, '@pixi/3d')) {
    return true;
  }
  return scanProjectSourceFiles(resolved, RENDER3D_IMPORT_PATTERN, ['src']);
}

/**
 * Returns `true` when the project uses Electron desktop/Steam packaging rather than
 * being a pure Web-only game.
 */
export function projectUsesElectron(projectDir: string): boolean {
  const resolved = path.resolve(projectDir);
  const pkg = readJsonFile<PackageManifest>(path.join(resolved, 'package.json'));
  if (pkg?.name === 'brought') {
    return true;
  }
  if (hasDeclaredDependency(pkg, 'electron') || hasDeclaredDependency(pkg, 'electron-builder')) {
    return true;
  }
  if (existsSync(path.join(resolved, 'electron-builder.yml'))) {
    return true;
  }
  const cfg = readJsonFile<{
    readonly desktop?: unknown;
    readonly steam?: { readonly enabled?: unknown };
  }>(path.join(resolved, 'brought.config.json'));
  if (cfg && (cfg.desktop !== undefined || cfg.steam?.enabled === true)) {
    return true;
  }
  return false;
}

/**
 * Converts a folder or title string into a clean lowercase npm/app slug.
 */
export function toSlug(input: string): string {
  const normalized = input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return normalized || 'brought-game';
}

/**
 * Converts a slug into a human-friendly title.
 */
export function toTitle(slug: string): string {
  return slug
    .split(/[-_\s]+/)
    .filter((part) => part.length > 0)
    .map((part) => part[0]!.toUpperCase() + part.slice(1))
    .join(' ');
}

export const BROUGHT_GITHUB_REPO = 'bratyxd/brought';

/**
 * Current Brought package version resolved from Brought's own `package.json`.
 */
export const BROUGHT_PACKAGE_VERSION: string =
  readJsonFile<PackageManifest>(path.join(resolveOwnBroughtRoot(), 'package.json'))?.version ??
  '0.3.0';

/**
 * Returns the immutable GitHub Release `.tgz` tarball URL for a Brought version.
 */
export function getBroughtReleaseTarballUrl(version: string = BROUGHT_PACKAGE_VERSION): string {
  const normalized = version.trim().replace(/^v/, '');
  return `https://github.com/${BROUGHT_GITHUB_REPO}/releases/download/v${normalized}/brought-${normalized}.tgz`;
}
