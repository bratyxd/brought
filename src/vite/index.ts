import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { UserConfig } from 'vite';

/**
 * Core engine & ecosystem packages deduplicated by default so Vite 8 never
 * bundles duplicate copies of PixiJS, `@pixi/3d`, `@pixi/sound`, `@typeonce/ritmo*`,
 * `zod`, or `brought` (preventing nominal brand & renderer singleton mismatches).
 */
export const BROUGHT_DEDUPE_PACKAGES = [
  'pixi.js',
  '@pixi/3d',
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
  'brought/wall',
] as const;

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

interface BroughtConfigWebSection {
  readonly base?: string;
  readonly outDir?: string;
}

function readBroughtConfigWeb(projectRoot: string): BroughtConfigWebSection {
  const configPath = path.join(projectRoot, 'brought.config.json');
  if (!existsSync(configPath)) {
    return {};
  }
  try {
    const parsed = JSON.parse(readFileSync(configPath, 'utf8')) as {
      readonly web?: { readonly base?: unknown; readonly outDir?: unknown };
    };
    const web = parsed?.web;
    if (!web || typeof web !== 'object') {
      return {};
    }
    return {
      base: typeof web.base === 'string' && web.base.trim().length > 0 ? web.base : undefined,
      outDir:
        typeof web.outDir === 'string' && web.outDir.trim().length > 0 ? web.outDir : undefined,
    };
  } catch {
    return {};
  }
}

/**
 * Vite 8 configuration preset for Brought games (Web + Electron desktop).
 *
 * Configures:
 * - Reads `web.base` and `web.outDir` defaults from `<projectRoot>/brought.config.json`
 *   when present (defaulting to `base: './'` and `build.outDir: 'dist-web'`).
 * - `resolve.dedupe` for `pixi.js`, `@pixi/3d`, `@pixi/sound`, all `@typeonce/ritmo*`, `zod`, and `brought`.
 * - `server.fs.allow` including both the game project root and the resolved `brought` package root
 *   so local `file:` engine linking works cleanly.
 * - `define.__BROUGHT_TARGET__` (`"web"` or `"desktop"`).
 */
export function broughtViteConfig(options: BroughtViteConfigOptions = {}): UserConfig {
  const projectRoot = path.resolve(options.root ?? process.cwd());
  const broughtRoot = resolveBroughtPackageRoot(projectRoot);
  const configWeb = readBroughtConfigWeb(projectRoot);
  const resolvedTarget =
    options.target ?? (process.env.BROUGHT_TARGET === 'desktop' ? 'desktop' : 'web');
  const useSourceExports =
    options.useSourceExports ?? process.env.BROUGHT_DEV_SOURCE === '1';

  const extra = options.vite;

  const dedupe = Array.from(
    new Set([
      ...BROUGHT_DEDUPE_PACKAGES,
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

  return {
    ...extra,
    base: options.base ?? extra?.base ?? configWeb.base ?? './',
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
      fs: {
        ...extra?.server?.fs,
        allow: fsAllow,
      },
    },
    build: {
      emptyOutDir: true,
      target: 'es2024',
      sourcemap: options.sourcemap ?? false,
      ...extra?.build,
      outDir: options.outDir ?? extra?.build?.outDir ?? configWeb.outDir ?? 'dist-web',
    },
  };
}
