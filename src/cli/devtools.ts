import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { resolveOwnBroughtRoot, resolvePackageBin } from './utils.js';

export type RitmoDevtoolsSubcommand = 'scan' | 'verify' | 'keyboard' | 'layout';

export interface DevtoolsPassthroughOptions {
  readonly subcommand: RitmoDevtoolsSubcommand;
  readonly args: readonly string[];
  readonly dir?: string;
}

/**
 * Resolves `@typeonce/ritmo-devtools`'s CLI binary and invokes the requested
 * subcommand (`scan`, `verify`, `keyboard`, or `layout`) with passthrough args.
 */
export function runDevtoolsPassthroughCommand(options: DevtoolsPassthroughOptions): number {
  const projectDir = path.resolve(options.dir ?? process.cwd());
  const ownRoot = resolveOwnBroughtRoot();
  const devtoolsBin = resolvePackageBin(
    projectDir,
    '@typeonce/ritmo-devtools',
    'ritmo-devtools',
    [ownRoot],
  );

  if (!devtoolsBin) {
    console.error(
      '[brought] Could not locate "@typeonce/ritmo-devtools". Install it with "pnpm add -D @typeonce/ritmo-devtools".',
    );
    return 1;
  }

  const result = spawnSync(process.execPath, [devtoolsBin, options.subcommand, ...options.args], {
    cwd: projectDir,
    stdio: 'inherit',
  });

  if (result.error) {
    console.error(`[brought] Failed to run ritmo-devtools ${options.subcommand}: ${result.error.message}`);
    return 1;
  }

  return result.status ?? 0;
}
