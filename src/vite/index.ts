import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as ReplayVitePlugin from '@typeonce/ritmo-devtools/ReplayVitePlugin';
import type { Plugin, PluginOption, UserConfig } from 'vite';

/**
 * Core 2D & shared engine packages deduplicated by default so Vite 8 never
 * bundles duplicate copies of PixiJS, `@pixi/sound`, `@typeonce/ritmo*`,
 * `zod`, or `brought` (preventing nominal brand & renderer singleton mismatches).
 *
 * `@pixi/3d` is added automatically only when a project opts into 3D (`enable3D: true`,
 * `@pixi/3d` in `package.json`, or `brought/render3d` imports in `src/`), keeping
 * 2D Steam and Web configs completely free of unnecessary 3D package references.
 */
export const BROUGHT_DEDUPE_PACKAGES = [
  'pixi.js',
  '@pixi/sound',
  '@typeonce/ritmo',
  '@typeonce/ritmo-math',
  '@typeonce/ritmo-browser',
  '@typeonce/ritmo-render',
  '@typeonce/ritmo-pixi',
  '@typeonce/ritmo-netcode',
  '@typeonce/ritmo-devtools',
  'zod',
  'brought',
  'brought/core',
  'brought/render',
  'brought/render3d',
  'brought/audio',
  'brought/audio/procedural',
  'brought/logging',
  'brought/save',
  'brought/steam',
] as const;

/**
 * Opt-in 3D packages appended to `resolve.dedupe` only when 3D rendering is used.
 */
export const BROUGHT_3D_DEDUPE_PACKAGES = ['@pixi/3d'] as const;

/**
 * Canonical self-hosted Draco 1.5.7 decoder filenames required by `@pixi/3d`.
 */
export const BROUGHT_DRACO_FILES = [
  'draco_wasm_wrapper.js',
  'draco_decoder.wasm',
] as const;

/**
 * HTTP headers applied when `crossOriginIsolated: true` is enabled.
 */
export const BROUGHT_COOP_COEP_HEADERS = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
} as const;

/**
 * Options for {@link checkDracoSelfHosting} and {@link createBroughtDracoPlugin}.
 */
export interface BroughtDracoPluginOptions {
  /** Game project root directory. Defaults to `process.cwd()`. */
  readonly root?: string;
  /** Vite public directory relative to `root`. Defaults to `'public'`. */
  readonly publicDir?: string;
  /**
   * Directory holding self-hosted Draco decoders (`draco_wasm_wrapper.js`, `draco_decoder.wasm`).
   * Relative values without a leading `public/` segment resolve under `<publicDir>/<dracoPublicDir>`
   * (default: `'draco'` -> `<root>/public/draco`).
   */
  readonly dracoPublicDir?: string;
  /**
   * Optional local source directory containing Draco 1.5.7 decoder files to copy
   * automatically into `dracoPublicDir` when missing.
   */
  readonly dracoSourceDir?: string;
  /**
   * Warn when decoder files are missing even if no Draco `.glb`/`.gltf` or
   * `dracoDecoderPath` usage is detected in the project. Defaults to `false`.
   */
  readonly warnAlways?: boolean;
}

/**
 * Result returned by {@link checkDracoSelfHosting}.
 */
export interface DracoSelfHostingCheckResult {
  readonly targetDir: string;
  readonly presentFiles: readonly string[];
  readonly missingFiles: readonly string[];
  readonly copiedFiles: readonly string[];
  readonly usesDraco: boolean;
  readonly warning: string | null;
}

/**
 * Options accepted by {@link broughtViteConfig}.
 */
export interface BroughtViteConfigOptions {
  /** Game project root directory. Defaults to `process.cwd()`. */
  readonly root?: string;
  /**
   * Build target exposed as `__BROUGHT_TARGET__`.
   * Defaults to `'desktop'` when `process.env.BROUGHT_TARGET === 'desktop'`, otherwise `'web'`.
   */
  readonly target?: 'web' | 'desktop';
  /** Static web bundle output directory. Defaults to `'dist-web'`. */
  readonly outDir?: string;
  /**
   * Public base path. Defaults to `'./'` so built bundles work identically under
   * Electron's `brought://app/index.html` scheme and static Web subpath hosts.
   */
  readonly base?: string;
  /** Emit sourcemaps in production builds. Defaults to `false`. */
  readonly sourcemap?: boolean;
  /** Dev server port. Defaults to `5173`. */
  readonly port?: number;
  /**
   * Emit `Cross-Origin-Opener-Policy: same-origin` and
   * `Cross-Origin-Embedder-Policy: require-corp` in both `server.headers` and
   * `preview.headers` so `SharedArrayBuffer` works identically across Web, preview,
   * and Steam/Electron desktop targets.
   *
   * Defaults to `brought.config.json` (`web.crossOriginIsolated` / top-level
   * `crossOriginIsolated` / backward-compatible `desktop.crossOriginIsolated`,
   * or `false`).
   */
  readonly crossOriginIsolated?: boolean;
  /**
   * Explicitly toggle 3D (`@pixi/3d`) Vite deduplication. When omitted, auto-detects
   * whether the project declares `@pixi/3d` or imports `brought/render3d` in `src/`.
   */
  readonly enable3D?: boolean;
  /**
   * Auto-wire `@typeonce/ritmo-devtools/ReplayVitePlugin` in dev (`apply: 'serve'`).
   * Pass `false` to disable, or `{ directory: '.replays' }` to customize output directory.
   * Defaults to `true`.
   */
  readonly replayPlugin?: boolean | { readonly directory?: string };
  /**
   * Self-hosted Draco decoder check/copy Vite plugin configuration.
   * Pass a subdirectory/path string (e.g. `'draco'` or `'public/draco'`) to customize,
   * or `false` to disable the Draco self-hosting check plugin. Defaults to `'draco'`.
   */
  readonly dracoPublicDir?: string | false;
  /** Optional local directory to copy Draco 1.5.7 decoders from when missing. */
  readonly dracoSourceDir?: string;
  /**
   * Enable the `brought-dev` export condition for instant HMR against local `brought`
   * TypeScript sources when linked via `file:`. Defaults to `process.env.BROUGHT_DEV_SOURCE === '1'`.
   */
  readonly useSourceExports?: boolean;
  /** Additional package names to deduplicate in `resolve.dedupe`. */
  readonly dedupe?: readonly string[];
  /** Additional directories to allow in `server.fs.allow`. */
  readonly fsAllow?: readonly string[];
  /** Optional extra Vite configuration merged with the Brought defaults. */
  readonly vite?: UserConfig;
}

function safeRealpath(dirPath: string): string {
  const resolved = path.resolve(dirPath);
  try {
    return existsSync(resolved) ? realpathSync(resolved) : resolved;
  } catch {
    return resolved;
  }
}

function resolveBroughtPackageRoot(projectRoot: string): string {
  try {
    const req = createRequire(path.join(projectRoot, 'package.json'));
    const pkgPath = req.resolve('brought/package.json');
    return safeRealpath(path.dirname(pkgPath));
  } catch {
    // Fallback to the `brought` package hosting this module (`src/vite/index.ts` or `dist/vite/index.js`).
    const ownDir = path.dirname(fileURLToPath(import.meta.url));
    return safeRealpath(path.resolve(ownDir, '../..'));
  }
}

function uniquePaths(paths: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of paths) {
    const normalized = path.resolve(item);
    const key = process.platform === 'win32' ? normalized.toLowerCase() : normalized;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(normalized);
    }
  }
  return out;
}

interface BroughtConfigDefaults {
  readonly base?: string;
  readonly outDir?: string;
  readonly crossOriginIsolated?: boolean;
}

function readBroughtConfigDefaults(
  projectRoot: string,
  target: 'web' | 'desktop',
): BroughtConfigDefaults {
  const configPath = path.join(projectRoot, 'brought.config.json');
  if (!existsSync(configPath)) {
    return {};
  }
  try {
    const parsed = JSON.parse(readFileSync(configPath, 'utf8')) as {
      readonly crossOriginIsolated?: unknown;
      readonly web?: {
        readonly base?: unknown;
        readonly outDir?: unknown;
        readonly crossOriginIsolated?: unknown;
      };
      readonly desktop?: { readonly crossOriginIsolated?: unknown };
    };
    const web = parsed?.web;
    const desktop = parsed?.desktop;
    const targetSpecificCoop =
      target === 'web'
        ? typeof web?.crossOriginIsolated === 'boolean'
          ? web.crossOriginIsolated
          : undefined
        : typeof desktop?.crossOriginIsolated === 'boolean'
          ? desktop.crossOriginIsolated
          : undefined;
    const crossOriginIsolated =
      targetSpecificCoop ??
      (typeof parsed?.crossOriginIsolated === 'boolean'
        ? parsed.crossOriginIsolated
        : undefined) ??
      (typeof web?.crossOriginIsolated === 'boolean'
        ? web.crossOriginIsolated
        : undefined) ??
      (typeof desktop?.crossOriginIsolated === 'boolean'
        ? desktop.crossOriginIsolated
        : undefined);
    return {
      base:
        web && typeof web.base === 'string' && web.base.trim().length > 0
          ? web.base
          : undefined,
      outDir:
        web && typeof web.outDir === 'string' && web.outDir.trim().length > 0
          ? web.outDir
          : undefined,
      crossOriginIsolated,
    };
  } catch {
    return {};
  }
}

const IMPORT_3D_PATTERN = /(?:['"]brought\/render3d['"]|['"]@pixi\/3d(?:\/extras)?['"])/;

/**
 * Returns `true` when the project opts into 3D rendering (declares `@pixi/3d` in
 * `package.json` or imports `brought/render3d` / `@pixi/3d` in `src/`).
 */
export function detectProject3DUsage(projectRoot: string): boolean {
  const resolvedRoot = path.resolve(projectRoot);
  const pkgPath = path.join(resolvedRoot, 'package.json');
  if (existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as {
        readonly name?: unknown;
        readonly dependencies?: Record<string, unknown>;
        readonly devDependencies?: Record<string, unknown>;
        readonly peerDependencies?: Record<string, unknown>;
        readonly optionalDependencies?: Record<string, unknown>;
      };
      if (pkg?.name !== 'brought') {
        for (const group of [
          pkg?.dependencies,
          pkg?.devDependencies,
          pkg?.peerDependencies,
          pkg?.optionalDependencies,
        ]) {
          if (group && Object.prototype.hasOwnProperty.call(group, '@pixi/3d')) {
            return true;
          }
        }
      }
    } catch {
      // Ignore unreadable package.json.
    }
  }

  const srcDir = path.resolve(resolvedRoot, 'src');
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
      if (IGNORED_SCAN_DIRS.has(entry.name)) {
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
      if (SOURCE_EXTENSIONS.has(ext)) {
        try {
          const text = readFileSync(fullPath, 'utf8');
          if (IMPORT_3D_PATTERN.test(text)) {
            return true;
          }
        } catch {
          // Ignore unreadable source file.
        }
      }
    }
    return false;
  };

  return scanDir(srcDir, 0);
}

function resolveDracoTargetDir(
  projectRoot: string,
  publicDir: string,
  dracoPublicDir: string,
): string {
  if (path.isAbsolute(dracoPublicDir)) {
    return path.resolve(dracoPublicDir);
  }
  const normalized = dracoPublicDir.replace(/\\/g, '/').replace(/^\.\//, '');
  const cleanPublic = publicDir.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
  if (normalized === cleanPublic || normalized.startsWith(`${cleanPublic}/`)) {
    return path.resolve(projectRoot, normalized);
  }
  return path.resolve(projectRoot, cleanPublic, normalized);
}

const DRACO_GLTF_MARKER = Buffer.from('KHR_draco_mesh_compression', 'ascii');
const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs']);
const IGNORED_SCAN_DIRS = new Set(['node_modules', '.git', 'dist', 'dist-web', 'release']);

function detectProjectDracoUsage(projectRoot: string, publicDir: string): boolean {
  const dirsToScan = [
    path.resolve(projectRoot, publicDir),
    path.resolve(projectRoot, 'src'),
  ];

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
      if (IGNORED_SCAN_DIRS.has(entry.name)) {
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
      if (ext === '.glb' || ext === '.gltf') {
        try {
          const buf = readFileSync(fullPath);
          if (buf.includes(DRACO_GLTF_MARKER)) {
            return true;
          }
        } catch {
          // Ignore unreadable asset file.
        }
      } else if (SOURCE_EXTENSIONS.has(ext)) {
        try {
          const text = readFileSync(fullPath, 'utf8');
          if (text.includes('dracoDecoderPath') || text.includes('setDracoDecoderPath')) {
            return true;
          }
        } catch {
          // Ignore unreadable source file.
        }
      }
    }
    return false;
  };

  for (const dir of dirsToScan) {
    if (scanDir(dir, 0)) {
      return true;
    }
  }
  return false;
}

/**
 * Checks whether self-hosted Draco 1.5.7 decoders exist in `<publicDir>/<dracoPublicDir>`,
 * optionally copies them from `dracoSourceDir`, and returns a clear diagnostic warning
 * when Draco assets or `dracoDecoderPath` are configured without self-hosted decoders.
 */
export function checkDracoSelfHosting(
  projectRoot: string,
  options: Omit<BroughtDracoPluginOptions, 'root'> = {},
): DracoSelfHostingCheckResult {
  const resolvedRoot = path.resolve(projectRoot);
  const publicDir = options.publicDir ?? 'public';
  const dracoPublicDir = options.dracoPublicDir ?? 'draco';
  const targetDir = resolveDracoTargetDir(resolvedRoot, publicDir, dracoPublicDir);

  const copiedFiles: string[] = [];
  if (options.dracoSourceDir) {
    const resolvedSource = path.resolve(resolvedRoot, options.dracoSourceDir);
    if (existsSync(resolvedSource)) {
      for (const fileName of BROUGHT_DRACO_FILES) {
        const dest = path.join(targetDir, fileName);
        const src = path.join(resolvedSource, fileName);
        if (!existsSync(dest) && existsSync(src)) {
          mkdirSync(targetDir, { recursive: true });
          copyFileSync(src, dest);
          copiedFiles.push(fileName);
        }
      }
    }
  }

  const presentFiles: string[] = [];
  const missingFiles: string[] = [];
  for (const fileName of BROUGHT_DRACO_FILES) {
    if (existsSync(path.join(targetDir, fileName))) {
      presentFiles.push(fileName);
    } else {
      missingFiles.push(fileName);
    }
  }

  const usesDraco = detectProjectDracoUsage(resolvedRoot, publicDir);
  let warning: string | null = null;
  if (missingFiles.length > 0 && (usesDraco || options.warnAlways)) {
    const relTarget = path.relative(resolvedRoot, targetDir).replace(/\\/g, '/') || dracoPublicDir;
    warning =
      `[brought] Draco usage detected without self-hosted decoders in "${relTarget}" ` +
      `(missing: ${missingFiles.join(', ')}). ` +
      `Electron and offline builds must self-host Draco 1.5.7 decoders instead of relying on CDN. ` +
      `Run "pnpm exec brought draco" to install them into "${relTarget}".`;
  }

  return {
    targetDir,
    presentFiles,
    missingFiles,
    copiedFiles,
    usesDraco,
    warning,
  };
}

/**
 * Vite plugin verifying (and optionally copying) self-hosted Draco 1.5.7 decoders.
 */
export function createBroughtDracoPlugin(options: BroughtDracoPluginOptions = {}): Plugin {
  let rootDir = path.resolve(options.root ?? process.cwd());
  let publicDir = options.publicDir ?? 'public';
  let warnFn: (message: string) => void = (message) => console.warn(message);

  const runCheck = (): void => {
    const result = checkDracoSelfHosting(rootDir, {
      publicDir,
      dracoPublicDir: options.dracoPublicDir,
      dracoSourceDir: options.dracoSourceDir,
      warnAlways: options.warnAlways,
    });
    if (result.warning) {
      warnFn(result.warning);
    }
  };

  return {
    name: 'brought-draco',
    configResolved(resolvedConfig) {
      rootDir = path.resolve(options.root ?? resolvedConfig.root);
      if (!options.publicDir && typeof resolvedConfig.publicDir === 'string') {
        const rel = path.relative(rootDir, resolvedConfig.publicDir);
        if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
          publicDir = rel;
        }
      }
      warnFn = (message) => resolvedConfig.logger.warn(message);
    },
    buildStart() {
      runCheck();
    },
  };
}

function buildReplayPlugin(
  option: BroughtViteConfigOptions['replayPlugin'],
): Plugin | null {
  if (option === false) {
    return null;
  }
  const replayOpts = typeof option === 'object' && option !== null ? option : {};
  return ReplayVitePlugin.plugin(replayOpts) as unknown as Plugin;
}

/**
 * Vite 8 configuration preset for Brought games (Steam Electron + lean Web).
 *
 * Configures:
 * - Reads `web.base`, `web.outDir`, and `crossOriginIsolated` (`web.crossOriginIsolated`,
 *   top-level `crossOriginIsolated`, or backward-compatible `desktop.crossOriginIsolated`)
 *   defaults from `<projectRoot>/brought.config.json` when present (defaulting to
 *   `base: './'` and `build.outDir: 'dist-web'`).
 * - Emits COOP/COEP headers in both `server.headers` and `preview.headers` when
 *   `crossOriginIsolated: true` on either Web or desktop targets.
 * - Auto-wires `@typeonce/ritmo-devtools/ReplayVitePlugin` in dev (unless `replayPlugin: false`).
 * - Attaches the Draco self-hosting check/copy plugin (only warns when Draco assets/config exist,
 *   unless `dracoPublicDir` is explicitly set or `false`).
 * - `resolve.dedupe` for `pixi.js`, `@pixi/sound`, all `@typeonce/ritmo*`, `zod`, and `brought`
 *   subpaths (`brought/render`, `brought/render3d`, `brought/steam`, etc.), appending `@pixi/3d`
 *   only when 3D rendering is enabled/detected.
 * - `server.fs.allow` including both the game project root and the resolved `brought` package root
 *   so local `file:` engine linking works cleanly.
 * - `define.__BROUGHT_TARGET__` (`"web"` or `"desktop"`).
 */
export function broughtViteConfig(options: BroughtViteConfigOptions = {}): UserConfig {
  const projectRoot = path.resolve(options.root ?? process.cwd());
  const broughtRoot = resolveBroughtPackageRoot(projectRoot);
  const resolvedTarget =
    options.target ?? (process.env.BROUGHT_TARGET === 'desktop' ? 'desktop' : 'web');
  const configDefaults = readBroughtConfigDefaults(projectRoot, resolvedTarget);
  const useSourceExports =
    options.useSourceExports ?? process.env.BROUGHT_DEV_SOURCE === '1';
  const crossOriginIsolated =
    options.crossOriginIsolated ?? configDefaults.crossOriginIsolated ?? false;
  const use3D = options.enable3D ?? detectProject3DUsage(projectRoot);

  const extra = options.vite;

  const dedupe = Array.from(
    new Set([
      ...BROUGHT_DEDUPE_PACKAGES,
      ...(use3D ? BROUGHT_3D_DEDUPE_PACKAGES : []),
      ...(options.dedupe ?? []),
      ...(extra?.resolve?.dedupe ?? []),
    ]),
  );

  const fsAllow = uniquePaths([
    projectRoot,
    safeRealpath(projectRoot),
    broughtRoot,
    ...(options.fsAllow ?? []),
    ...(extra?.server?.fs?.allow ?? []),
  ]);

  const conditions = useSourceExports
    ? Array.from(
        new Set([
          'brought-dev',
          ...(extra?.resolve?.conditions ?? ['import', 'module', 'browser', 'default']),
        ]),
      )
    : extra?.resolve?.conditions;

  const serverHeaders = crossOriginIsolated
    ? {
        ...BROUGHT_COOP_COEP_HEADERS,
        ...extra?.server?.headers,
      }
    : extra?.server?.headers;

  const previewHeaders = crossOriginIsolated
    ? {
        ...BROUGHT_COOP_COEP_HEADERS,
        ...extra?.preview?.headers,
      }
    : extra?.preview?.headers;

  const plugins: PluginOption[] = [];
  const replay = buildReplayPlugin(options.replayPlugin);
  if (replay !== null) {
    plugins.push(replay);
  }
  if (options.dracoPublicDir !== false) {
    plugins.push(
      createBroughtDracoPlugin({
        root: projectRoot,
        dracoPublicDir:
          typeof options.dracoPublicDir === 'string' ? options.dracoPublicDir : 'draco',
        dracoSourceDir: options.dracoSourceDir,
        warnAlways: typeof options.dracoPublicDir === 'string',
      }),
    );
  }
  if (extra?.plugins) {
    plugins.push(...extra.plugins);
  }

  return {
    ...extra,
    base: options.base ?? extra?.base ?? configDefaults.base ?? './',
    plugins,
    define: {
      __BROUGHT_TARGET__: JSON.stringify(resolvedTarget),
      ...extra?.define,
    },
    resolve: {
      ...extra?.resolve,
      dedupe,
      ...(conditions ? { conditions } : {}),
    },
    server: {
      port: options.port ?? 5173,
      strictPort: false,
      ...extra?.server,
      ...(serverHeaders ? { headers: serverHeaders } : {}),
      fs: {
        ...extra?.server?.fs,
        allow: fsAllow,
      },
    },
    ...(extra?.preview || previewHeaders
      ? {
          preview: {
            ...extra?.preview,
            ...(previewHeaders ? { headers: previewHeaders } : {}),
          },
        }
      : {}),
    build: {
      emptyOutDir: true,
      target: 'es2024',
      sourcemap: options.sourcemap ?? false,
      ...extra?.build,
      outDir: options.outDir ?? extra?.build?.outDir ?? configDefaults.outDir ?? 'dist-web',
    },
  };
}
