// NOTE: Do NOT add a manual shebang line here; tsdown.config.ts injects `#!/usr/bin/env node`.
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runBuildCommand } from './build.js';
import { runCreateCommand, type BroughtTemplate } from './create.js';
import { runDevCommand } from './dev.js';
import { runDoctorCommand } from './doctor.js';
import { runSyncSkillsCommand } from './sync-skills.js';
import { getBroughtPinnedVersions } from './utils.js';

const USAGE = `brought — Deterministic 2D/3D ECS game engine CLI

Usage:
  brought create <dir> [--template mixed|2d|3d] [--engine <spec>] [--name <title>] [--force]
  brought sync-skills [--dir <dir>] [--force]
  brought dev [--desktop] [--port <port>] [--dir <dir>]
  brought build [--desktop] [--dir <dir>] [--unpack]
  brought doctor [--dir <dir>] [--json]
  brought --version | --help
`;

interface ParsedArgs {
  readonly positionals: string[];
  readonly flags: Map<string, string | boolean>;
}

const VALUE_FLAGS = new Set(['template', 'engine', 'name', 'dir', 'port']);

function parseArgs(argv: readonly string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags = new Map<string, string | boolean>();

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!;
    if (token === '-h' || token === '--help') {
      flags.set('help', true);
      continue;
    }
    if (token === '-v' || token === '--version') {
      flags.set('version', true);
      continue;
    }
    if (token.startsWith('--')) {
      const eq = token.indexOf('=');
      if (eq !== -1) {
        flags.set(token.slice(2, eq), token.slice(eq + 1));
      } else {
        const key = token.slice(2);
        if (VALUE_FLAGS.has(key) && i + 1 < argv.length && !argv[i + 1]!.startsWith('--')) {
          flags.set(key, argv[++i]!);
        } else {
          flags.set(key, true);
        }
      }
      continue;
    }
    positionals.push(token);
  }

  return { positionals, flags };
}

function getStringFlag(flags: Map<string, string | boolean>, key: string): string | undefined {
  const val = flags.get(key);
  return typeof val === 'string' ? val : undefined;
}

function getBoolFlag(flags: Map<string, string | boolean>, key: string): boolean {
  return flags.get(key) === true;
}

export async function runCli(argv: readonly string[]): Promise<number> {
  const [command, ...rest] = argv;
  if (!command || command === '-h' || command === '--help') {
    console.log(USAGE);
    return 0;
  }
  if (command === '-v' || command === '--version') {
    console.log(getBroughtPinnedVersions().brought);
    return 0;
  }

  const { positionals, flags } = parseArgs(rest);
  if (getBoolFlag(flags, 'help')) {
    console.log(USAGE);
    return 0;
  }

  try {
    switch (command) {
      case 'create': {
        const dir = positionals[0];
        if (!dir) {
          console.error('[brought] Missing target directory.\nUsage: brought create <dir> [--template mixed|2d|3d] [--engine <spec>] [--name <title>]');
          return 2;
        }
        const rawTemplate = getStringFlag(flags, 'template') ?? 'mixed';
        if (rawTemplate !== 'mixed' && rawTemplate !== '2d' && rawTemplate !== '3d') {
          console.error(`[brought] Invalid --template "${rawTemplate}". Expected one of: mixed, 2d, 3d.`);
          return 2;
        }
        return runCreateCommand({
          dir,
          template: rawTemplate as BroughtTemplate,
          engine: getStringFlag(flags, 'engine'),
          name: getStringFlag(flags, 'name'),
          force: getBoolFlag(flags, 'force'),
        });
      }

      case 'sync-skills': {
        return runSyncSkillsCommand({
          dir: getStringFlag(flags, 'dir') ?? positionals[0] ?? process.cwd(),
          force: getBoolFlag(flags, 'force'),
        });
      }

      case 'dev': {
        const rawPort = getStringFlag(flags, 'port');
        const port = rawPort !== undefined ? Number(rawPort) : undefined;
        if (port !== undefined && (!Number.isInteger(port) || port <= 0 || port > 65535)) {
          console.error(`[brought] Invalid --port "${rawPort}".`);
          return 2;
        }
        return await runDevCommand({
          dir: getStringFlag(flags, 'dir') ?? process.cwd(),
          desktop: getBoolFlag(flags, 'desktop'),
          port,
        });
      }

      case 'build': {
        return runBuildCommand({
          dir: getStringFlag(flags, 'dir') ?? process.cwd(),
          desktop: getBoolFlag(flags, 'desktop'),
          unpack: getBoolFlag(flags, 'unpack'),
        });
      }

      case 'doctor': {
        return runDoctorCommand({
          dir: getStringFlag(flags, 'dir') ?? positionals[0] ?? process.cwd(),
          json: getBoolFlag(flags, 'json'),
        });
      }

      default: {
        console.error(`[brought] Unknown command "${command}".\n\n${USAGE}`);
        return 2;
      }
    }
  } catch (err) {
    console.error(`[brought] ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }
}

function isDirectCliInvocation(): boolean {
  if (!process.argv[1]) {
    return false;
  }
  try {
    const selfPath = realpathSync(fileURLToPath(import.meta.url));
    const invokedPath = realpathSync(process.argv[1]);
    return process.platform === 'win32'
      ? selfPath.toLowerCase() === invokedPath.toLowerCase()
      : selfPath === invokedPath;
  } catch {
    return false;
  }
}

if (isDirectCliInvocation()) {
  void runCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
