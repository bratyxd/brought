import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import {
  cleanElectronEnv,
  ensureElectronBinary,
  resolveOwnBroughtRoot,
  resolvePackageBin,
  resolvePackageDir,
} from './utils.js';

export interface BuildCommandOptions {
  /** Game project directory. Defaults to `process.cwd()`. */
  readonly dir?: string;
  /** Also package desktop app via `electron-builder` after building `dist-web/`. */
  readonly desktop?: boolean;
  /** Pass `--dir` to `electron-builder` to produce an unpacked desktop directory (fast, no installer). */
  readonly unpack?: boolean;
}

/**
 * Runs Vite 8 production build into `dist-web/`; with `--desktop`, runs `electron-builder`
 * (with `--dir` when `--unpack` is passed) using Brought's prebuilt Electron main & preload.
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
  const viteResult = spawnSync(process.execPath, [viteBin, 'build'], {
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

  const builderArgs: string[] = [];
  const configPath = path.join(projectDir, 'electron-builder.yml');
  if (existsSync(configPath)) {
    builderArgs.push('--config', configPath);
  }
  if (options.unpack) {
    builderArgs.push('--dir');
  }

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
