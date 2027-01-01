import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';
import {
  cleanElectronEnv,
  ensureElectronBinary,
  readJsonFile,
  resolveOwnBroughtRoot,
  resolvePackageBin,
  resolvePackageDir,
  toSlug,
} from './utils.js';

export type BuildPlatform = 'win' | 'mac' | 'linux';
export type BuildArch = 'x64' | 'arm64' | 'ia32' | 'universal';
export type BuildPublishPolicy = 'always' | 'never' | 'onTag' | 'onTagOrDraft';

export const ALLOWED_BUILD_PLATFORMS: readonly BuildPlatform[] = ['win', 'mac', 'linux'];
export const ALLOWED_BUILD_ARCHES: readonly BuildArch[] = ['x64', 'arm64', 'ia32', 'universal'];
export const ALLOWED_BUILD_PUBLISH: readonly BuildPublishPolicy[] = [
  'always',
  'never',
  'onTag',
  'onTagOrDraft',
];

export interface BuildCommandOptions {
  /** Game project directory. Defaults to `process.cwd()`. */
  readonly dir?: string;
  /** Also package desktop app via `electron-builder` after building `dist-web/`. */
  readonly desktop?: boolean;
  /** Pass `--dir` to `electron-builder` to produce an unpacked desktop directory (fast, no installer). */
  readonly unpack?: boolean;
  /** Target desktop platform(s) passed to `electron-builder` (`win`, `mac`, `linux`). */
  readonly platform?: BuildPlatform | readonly BuildPlatform[];
  /** Target CPU architecture(s) passed to `electron-builder` (`x64`, `arm64`, `ia32`, `universal`). */
  readonly arch?: BuildArch | readonly BuildArch[];
  /** `electron-builder` publish policy (`always`, `never`, `onTag`, `onTagOrDraft`). */
  readonly publish?: BuildPublishPolicy;
  /** Package the built static web output (`dist-web/`) into an itch.io-ready `.zip` archive. */
  readonly zip?: boolean | string;
  /** Override Vite `--base` public path for the web build. */
  readonly base?: string;
  /** Emit production sourcemaps (`vite build --sourcemap`). */
  readonly sourcemap?: boolean;
}

export interface ZipDirectoryResult {
  readonly outputPath: string;
  readonly entries: readonly string[];
  readonly totalBytes: number;
}

/**
 * Builds the `vite build` argument list.
 */
export function buildViteBuildArgs(
  viteBin: string,
  options: Pick<BuildCommandOptions, 'base' | 'sourcemap'>,
): string[] {
  const args = [viteBin, 'build'];
  if (options.base !== undefined && options.base.trim().length > 0) {
    args.push('--base', options.base.trim());
  }
  if (options.sourcemap) {
    args.push('--sourcemap');
  }
  return args;
}

/**
 * Builds the `electron-builder` argument list for `--desktop` packaging.
 */
export function buildElectronBuilderArgs(
  projectDir: string,
  options: Pick<BuildCommandOptions, 'unpack' | 'platform' | 'arch' | 'publish'>,
): string[] {
  const args: string[] = [];
  const configPath = path.join(projectDir, 'electron-builder.yml');
  if (existsSync(configPath)) {
    args.push('--config', configPath);
  }
  if (options.unpack) {
    args.push('--dir');
  }
  if (options.platform !== undefined) {
    const platforms = Array.isArray(options.platform) ? options.platform : [options.platform];
    for (const p of platforms) {
      args.push(`--${p}`);
    }
  }
  if (options.arch !== undefined) {
    const arches = Array.isArray(options.arch) ? options.arch : [options.arch];
    for (const a of arches) {
      args.push(`--${a}`);
    }
  }
  if (options.publish !== undefined) {
    args.push('--publish', options.publish);
  }
  return args;
}

// Reproducible DOS timestamp (2026-01-01 00:00:00).
const DOS_MOD_TIME = 0;
const DOS_MOD_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1;

/**
 * Packages all files in `sourceDir` into a standard, itch.io-compatible PKZIP 2.0
 * archive at `outZipPath` using zero external dependencies (`node:zlib`).
 *
 * Uses UTF-8 POSIX `/` entry paths rooted directly at `sourceDir` (so `index.html`
 * sits at archive root) and deterministic sorted ordering.
 */
export function createZipFromDirectory(
  sourceDir: string,
  outZipPath: string,
): ZipDirectoryResult {
  const resolvedSource = path.resolve(sourceDir);
  if (!existsSync(resolvedSource)) {
    throw new Error(`Cannot create ZIP: source directory "${resolvedSource}" does not exist.`);
  }

  const fileEntries: Array<{ readonly relPosix: string; readonly fullPath: string }> = [];
  const walk = (dir: string, prefix: string): void => {
    const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    );
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      const relPosix = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(fullPath, relPosix);
      } else if (entry.isFile()) {
        fileEntries.push({ relPosix, fullPath });
      }
    }
  };
  walk(resolvedSource, '');

  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const item of fileEntries) {
    const rawData = readFileSync(item.fullPath);
    const deflated = deflateRawSync(rawData);
    const useDeflate = deflated.byteLength < rawData.byteLength;
    const payload = useDeflate ? deflated : rawData;
    const method = useDeflate ? 8 : 0;
    const checksum = crc32(rawData) >>> 0;
    const nameBuf = Buffer.from(item.relPosix, 'utf8');

    // Local File Header (30 bytes + filename + payload)
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4); // version needed: 2.0
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(DOS_MOD_TIME, 10);
    localHeader.writeUInt16LE(DOS_MOD_DATE, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(payload.byteLength, 18);
    localHeader.writeUInt32LE(rawData.byteLength, 22);
    localHeader.writeUInt16LE(nameBuf.byteLength, 26);
    localHeader.writeUInt16LE(0, 28); // extra field length

    localParts.push(localHeader, nameBuf, payload);

    // Central Directory File Header (46 bytes + filename)
    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4); // version made by
    centralHeader.writeUInt16LE(20, 6); // version needed
    centralHeader.writeUInt16LE(0x0800, 8); // UTF-8 flag
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(DOS_MOD_TIME, 12);
    centralHeader.writeUInt16LE(DOS_MOD_DATE, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(payload.byteLength, 20);
    centralHeader.writeUInt32LE(rawData.byteLength, 24);
    centralHeader.writeUInt16LE(nameBuf.byteLength, 28);
    centralHeader.writeUInt16LE(0, 30); // extra length
    centralHeader.writeUInt16LE(0, 32); // comment length
    centralHeader.writeUInt16LE(0, 34); // disk number start
    centralHeader.writeUInt16LE(0, 36); // internal file attrs
    centralHeader.writeUInt32LE(0, 38); // external file attrs
    centralHeader.writeUInt32LE(offset, 42); // relative offset of local header

    centralParts.push(centralHeader, nameBuf);

    offset += localHeader.byteLength + nameBuf.byteLength + payload.byteLength;
  }

  const centralDirectory = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4); // disk number
  eocd.writeUInt16LE(0, 6); // disk with central dir
  eocd.writeUInt16LE(fileEntries.length, 8);
  eocd.writeUInt16LE(fileEntries.length, 10);
  eocd.writeUInt32LE(centralDirectory.byteLength, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20); // comment length

  const archive = Buffer.concat([...localParts, centralDirectory, eocd]);
  const resolvedOut = path.resolve(outZipPath);
  mkdirSync(path.dirname(resolvedOut), { recursive: true });
  writeFileSync(resolvedOut, archive);

  return {
    outputPath: resolvedOut,
    entries: fileEntries.map((item) => item.relPosix),
    totalBytes: archive.byteLength,
  };
}

function resolveWebOutDir(projectDir: string): { readonly outDir: string; readonly slug: string } {
  const cfg = readJsonFile<{
    readonly id?: unknown;
    readonly web?: { readonly outDir?: unknown };
  }>(path.join(projectDir, 'brought.config.json'));
  const outDir =
    typeof cfg?.web?.outDir === 'string' && cfg.web.outDir.trim().length > 0
      ? cfg.web.outDir.trim()
      : 'dist-web';
  const slug =
    typeof cfg?.id === 'string' && cfg.id.trim().length > 0
      ? toSlug(cfg.id)
      : toSlug(path.basename(projectDir));
  return { outDir, slug };
}

/**
 * Runs Vite 8 production build into `dist-web/`, optionally zips it for itch.io (`--zip`),
 * and with `--desktop`, runs `electron-builder` using Brought's prebuilt Electron main & preload.
 */
export function runBuildCommand(options: BuildCommandOptions = {}): number {
  const projectDir = path.resolve(options.dir ?? process.cwd());
  const ownRoot = resolveOwnBroughtRoot();
  const viteBin = resolvePackageBin(projectDir, 'vite', 'vite', [ownRoot]);

  if (!viteBin) {
    console.error('[brought] Could not locate "vite". Run "pnpm install" first.');
    return 1;
  }

  console.log(`[brought] Building web bundle in ${projectDir}...`);
  const viteArgs = buildViteBuildArgs(viteBin, options);
  const viteResult = spawnSync(process.execPath, viteArgs, {
    cwd: projectDir,
    stdio: 'inherit',
    env: {
      ...process.env,
      BROUGHT_TARGET: options.desktop ? 'desktop' : 'web',
    },
  });

  if (viteResult.status !== 0) {
    return viteResult.status ?? 1;
  }

  if (options.zip) {
    const { outDir, slug } = resolveWebOutDir(projectDir);
    const sourceDir = path.resolve(projectDir, outDir);
    const zipPath =
      typeof options.zip === 'string'
        ? path.resolve(projectDir, options.zip)
        : path.join(projectDir, 'release', `${slug}-web.zip`);
    const zipped = createZipFromDirectory(sourceDir, zipPath);
    console.log(
      `[brought] Packaged itch.io web ZIP -> ${zipped.outputPath} (${zipped.entries.length} files, ${zipped.totalBytes} bytes)`,
    );
  }

  if (!options.desktop) {
    return 0;
  }

  // Verify prebuilt Brought Electron runtime artifacts exist.
  const broughtDir = resolvePackageDir(projectDir, 'brought', [ownRoot]) ?? ownRoot;
  const mainJs = path.join(broughtDir, 'dist', 'electron', 'main.js');
  const preloadCjs = path.join(broughtDir, 'dist', 'electron', 'preload.cjs');
  if (!existsSync(mainJs) || !existsSync(preloadCjs)) {
    console.error(
      `[brought] Missing prebuilt Electron shell files under ${path.join(broughtDir, 'dist', 'electron')}. Build "brought" first.`,
    );
    return 1;
  }

  try {
    ensureElectronBinary(projectDir, [ownRoot]);
  } catch (err) {
    console.error(`[brought] ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }

  const builderBin = resolvePackageBin(projectDir, 'electron-builder', 'electron-builder', [
    ownRoot,
  ]);
  if (!builderBin) {
    console.error(
      '[brought] Could not locate "electron-builder". Install it with "pnpm add -D electron-builder".',
    );
    return 1;
  }

  const builderArgs = buildElectronBuilderArgs(projectDir, options);

  console.log(
    `[brought] Packaging Electron desktop app (${options.unpack ? 'unpacked --dir' : 'installer'})...`,
  );
  const builderResult = spawnSync(process.execPath, [builderBin, ...builderArgs], {
    cwd: projectDir,
    stdio: 'inherit',
    env: cleanElectronEnv(process.env, {
      BROUGHT_TARGET: 'desktop',
    }),
  });

  return builderResult.status ?? 0;
}
