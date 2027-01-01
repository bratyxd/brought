// NOTE: Do NOT add a manual shebang line here; tsdown.config.ts injects `#!/usr/bin/env node`.
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  ALLOWED_BUILD_ARCHES,
  ALLOWED_BUILD_PLATFORMS,
  ALLOWED_BUILD_PUBLISH,
  runBuildCommand,
  type BuildArch,
  type BuildPlatform,
  type BuildPublishPolicy,
} from './build.js';
import { runCleanCommand } from './clean.js';
import { runCreateCommand, type BroughtTemplate } from './create.js';
import { runDevCommand } from './dev.js';
import { runDevtoolsPassthroughCommand, type RitmoDevtoolsSubcommand } from './devtools.js';
import { runDoctorCommand } from './doctor.js';
import { runDracoCommand } from './draco.js';
import { runPreviewCommand } from './preview.js';
import { runSyncSkillsCommand } from './sync-skills.js';
import { getBroughtPinnedVersions } from './utils.js';

const USAGE = `brought — Deterministic 2D/3D ECS game engine CLI

Usage:
  brought create <dir> [--template mixed|2d|3d] [--engine <spec>] [--name <title>] [--physics] [--audio] [--netcode] [--liveops] [--force]
  brought sync-skills [--dir <dir>] [--force]
  brought dev [--desktop] [--port <port>] [--host <host>] [--devtools] [--smoke <ms>] [--source] [--dir <dir>]
  brought build [--desktop] [--unpack] [--platform <win|mac|linux>] [--arch <x64|arm64|ia32|universal>] [--publish <policy>] [--zip] [--base <path>] [--sourcemap] [--dir <dir>]
  brought preview [--port <port>] [--host <host>] [--coop] [--base <subpath>] [--out-dir <dir>] [--dir <dir>]
  brought clean [--dry-run] [--dir <dir>]
  brought draco [--check] [--from <dir>] [--out <dir>] [--force] [--dir <dir>]
  brought doctor [--dir <dir>] [--json]
  brought scan <entry> [--json]                  (ritmo-devtools passthrough)
  brought verify <entry> <replay> [options]      (ritmo-devtools passthrough)
  brought keyboard [options]                     (ritmo-devtools passthrough)
  brought layout [options]                       (ritmo-devtools passthrough)
  brought <command> --help
  brought --version | --help
`;

const COMMAND_HELP: Readonly<Record<string, string>> = {
  create: `Usage: brought create <dir> [options]

Scaffold a new Brought ECS game project.

Options:
  --template <mixed|2d|3d>  Starter template (default: mixed)
  --engine <spec>           Brought dependency specifier (default: GitHub Release .tgz URL)
  --name <title>            Human-readable game title
  --physics                 Include Rapier -compat physics starter module & test
  --audio                   Include procedural + @pixi/sound audio bundle helper
  --netcode                 Include @typeonce/ritmo-netcode rollback starter & syncTest
  --liveops                 Include OOP LiveOps meta starter (src/meta/liveops.ts & tests/liveops.test.ts)
  --force                   Overwrite existing files in target directory
  -h, --help                Show this help text
`,
  'sync-skills': `Usage: brought sync-skills [dir] [options]

Link all 12 official Ritmo, PixiJS/@pixi/3d/@pixi/sound, and Brought skills into .agents/skills/.

Options:
  --dir <dir>               Target project directory (default: cwd)
  --force                   Replace copied skill folders with live links
  -h, --help                Show this help text
`,
  dev: `Usage: brought dev [options]

Start Vite 8 dev server (and optionally Electron 45 desktop shell).

Options:
  --desktop                 Launch Electron 45 desktop shell against Vite dev server
  --port <port>             Override Vite dev server port (omitted by default to honor vite.config.ts)
  --host <host>             Bind Vite dev server host
  --devtools                Open Electron DevTools on launch (BROUGHT_DEVTOOLS=1)
  --smoke <ms>              Run Electron smoke harness for <ms> ms (BROUGHT_SMOKE_MS)
  --source                  Use brought-dev source exports (BROUGHT_DEV_SOURCE=1)
  --dir <dir>               Target project directory (default: cwd)
  -h, --help                Show this help text
`,
  build: `Usage: brought build [options]

Build production static Web bundle (and optionally itch.io ZIP and Electron desktop app).

Options:
  --desktop                 Package desktop app via electron-builder
  --unpack                  Pass --dir to electron-builder (fast unpacked output)
  --platform <p[,p...]>     Target platform(s): win, mac, linux
  --arch <a[,a...]>         Target arch(es): x64, arm64, ia32, universal
  --publish <policy>        electron-builder publish policy: always, never, onTag, onTagOrDraft
  --zip                     Package dist-web/ into an itch.io-ready ZIP in release/
  --zip-out <path>          Explicit output path for --zip archive
  --base <path>             Override Vite --base public path
  --sourcemap               Emit production sourcemaps
  --dir <dir>               Target project directory (default: cwd)
  -h, --help                Show this help text
`,
  preview: `Usage: brought preview [options]

Serve built dist-web/ locally to verify COOP/COEP and subpath hosting (itch.io / GitHub Pages).

Options:
  --port <port>             Listen port (default: 4173)
  --host <host>             Bind host (default: 127.0.0.1)
  --coop                    Emit COOP/COEP headers (SharedArrayBuffer)
  --base <subpath>          Mount bundle at a subpath (e.g. /subpath/)
  --out-dir <dir>           Static output directory override
  --dir <dir>               Target project directory (default: cwd)
  -h, --help                Show this help text
`,
  clean: `Usage: brought clean [options]

Safely remove dist-web/, release/, and .replays/ artifacts inside the project.

Options:
  --dry-run                 List artifacts that would be removed without deleting
  --dir <dir>               Target project directory (default: cwd)
  -h, --help                Show this help text
`,
  draco: `Usage: brought draco [options]

Install or verify self-hosted Draco 1.5.7 decoders in public/draco/.

Options:
  --check                   Verify decoders exist and are valid (CI check; exits 1 if missing)
  --from <dir>              Copy decoders offline from a local directory
  --out <dir>               Destination directory (default: public/draco)
  --force                   Reinstall even if valid decoders already exist
  --dir <dir>               Target project directory (default: cwd)
  -h, --help                Show this help text
`,
  doctor: `Usage: brought doctor [dir] [options]

Validate Node, pnpm >= 12, TypeScript, Zod >= 4, Rapier -compat, locked Ritmo versions,
oxlint + oxlint-tsgolint, flat .oxlintrc.json, skill links, brought.config.json, and Electron.

Options:
  --dir <dir>               Target project directory (default: cwd)
  --json                    Emit machine-readable JSON report
  -h, --help                Show this help text
`,
  scan: `Usage: brought scan <entry> [--json]

Passthrough wrapper for \`ritmo-devtools scan\`: scans simulation dependency graph for non-deterministic Math/Date/Random calls.
`,
  verify: `Usage: brought verify <entry> <replay> [--engines node,chromium,webkit,firefox] [--json]

Passthrough wrapper for \`ritmo-devtools verify\`: replays a saved replay across JS engines.
`,
  keyboard: `Usage: brought keyboard [--url <url>] [--route <file>] [--json]

Passthrough wrapper for \`ritmo-devtools keyboard\`: audits keyboard navigation & focus traps.
`,
  layout: `Usage: brought layout [--url <url>] [--route <file>] [--screenshots <dir>] [--json]

Passthrough wrapper for \`ritmo-devtools layout\`: audits responsive layout overlaps & clipping.
`,
};

export interface CommandFlagSpec {
  readonly booleanFlags: ReadonlySet<string>;
  readonly valueFlags: ReadonlySet<string>;
}

export type StrictParseResult =
  | {
      readonly ok: true;
      readonly positionals: readonly string[];
      readonly flags: ReadonlyMap<string, string | boolean>;
      readonly help: boolean;
    }
  | {
      readonly ok: false;
      readonly error: string;
    };

const COMMAND_FLAG_SPECS: Readonly<Record<string, CommandFlagSpec>> = {
  create: {
    booleanFlags: new Set(['force', 'physics', 'audio', 'netcode', 'liveops']),
    valueFlags: new Set(['template', 'engine', 'name']),
  },
  'sync-skills': {
    booleanFlags: new Set(['force']),
    valueFlags: new Set(['dir']),
  },
  dev: {
    booleanFlags: new Set(['desktop', 'devtools', 'source']),
    valueFlags: new Set(['dir', 'port', 'host', 'smoke']),
  },
  build: {
    booleanFlags: new Set(['desktop', 'unpack', 'zip', 'sourcemap']),
    valueFlags: new Set(['dir', 'platform', 'arch', 'publish', 'zip-out', 'base']),
  },
  preview: {
    booleanFlags: new Set(['coop']),
    valueFlags: new Set(['dir', 'port', 'host', 'base', 'out-dir']),
  },
  clean: {
    booleanFlags: new Set(['dry-run']),
    valueFlags: new Set(['dir']),
  },
  draco: {
    booleanFlags: new Set(['check', 'force']),
    valueFlags: new Set(['dir', 'from', 'out']),
  },
  doctor: {
    booleanFlags: new Set(['json']),
    valueFlags: new Set(['dir']),
  },
};

const DEVTOOLS_PASSTHROUGH_COMMANDS = new Set<RitmoDevtoolsSubcommand>([
  'scan',
  'verify',
  'keyboard',
  'layout',
]);

/**
 * Strictly parses CLI flags for a known Brought command.
 *
 * Rejects unknown flags (including typos like `--deskop` or `--unpacked`),
 * value flags missing their required value (`--port`, `--template`, `--dir`),
 * and unexpected `=value` assignments on boolean flags.
 */
export function parseCommandArgs(
  command: string,
  argv: readonly string[],
  spec: CommandFlagSpec,
): StrictParseResult {
  const positionals: string[] = [];
  const flags = new Map<string, string | boolean>();
  let help = false;

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!;
    if (token === '--') {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (token === '-h' || token === '--help') {
      help = true;
      continue;
    }
    if (token.startsWith('--')) {
      const eq = token.indexOf('=');
      const key = eq === -1 ? token.slice(2) : token.slice(2, eq);
      const inlineValue = eq === -1 ? undefined : token.slice(eq + 1);

      if (key.length === 0) {
        return { ok: false, error: `Invalid empty option "${token}" for "${command}".` };
      }

      if (spec.valueFlags.has(key)) {
        if (inlineValue !== undefined) {
          if (inlineValue.length === 0) {
            return { ok: false, error: `Option "--${key}" requires a non-empty value.` };
          }
          flags.set(key, inlineValue);
        } else {
          const next = argv[i + 1];
          if (next === undefined || next.startsWith('-')) {
            return { ok: false, error: `Option "--${key}" requires a value.` };
          }
          flags.set(key, next);
          i += 1;
        }
        continue;
      }

      if (spec.booleanFlags.has(key)) {
        if (inlineValue !== undefined) {
          return {
            ok: false,
            error: `Boolean option "--${key}" does not accept a value ("${token}").`,
          };
        }
        flags.set(key, true);
        continue;
      }

      return {
        ok: false,
        error: `Unknown option "--${key}" for "${command}". Run "brought ${command} --help" for usage.`,
      };
    }

    if (token.startsWith('-') && token.length > 1) {
      return {
        ok: false,
        error: `Unknown option "${token}" for "${command}". Run "brought ${command} --help" for usage.`,
      };
    }

    positionals.push(token);
  }

  return { ok: true, positionals, flags, help };
}

function getStringFlag(flags: ReadonlyMap<string, string | boolean>, key: string): string | undefined {
  const val = flags.get(key);
  return typeof val === 'string' ? val : undefined;
}

function getBoolFlag(flags: ReadonlyMap<string, string | boolean>, key: string): boolean {
  return flags.get(key) === true;
}

function parseCommaEnum<T extends string>(
  raw: string,
  allowed: readonly T[],
  flagName: string,
): readonly T[] | null {
  const parts = raw
    .split(',')
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
  if (parts.length === 0) {
    return null;
  }
  const out: T[] = [];
  for (const part of parts) {
    if (!allowed.includes(part as T)) {
      console.error(
        `[brought] Invalid --${flagName} value "${part}". Expected one of: ${allowed.join(', ')}.`,
      );
      return null;
    }
    if (!out.includes(part as T)) {
      out.push(part as T);
    }
  }
  return out;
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
  if (command === 'help') {
    const target = rest[0];
    if (target && COMMAND_HELP[target]) {
      console.log(COMMAND_HELP[target]);
      return 0;
    }
    console.log(USAGE);
    return 0;
  }

  if (DEVTOOLS_PASSTHROUGH_COMMANDS.has(command as RitmoDevtoolsSubcommand)) {
    if (rest.includes('-h') || rest.includes('--help')) {
      console.log(COMMAND_HELP[command] ?? USAGE);
      return 0;
    }
    return runDevtoolsPassthroughCommand({
      subcommand: command as RitmoDevtoolsSubcommand,
      args: rest,
    });
  }

  const spec = COMMAND_FLAG_SPECS[command];
  if (!spec) {
    console.error(`[brought] Unknown command "${command}".\n\n${USAGE}`);
    return 2;
  }

  const parsed = parseCommandArgs(command, rest, spec);
  if (!parsed.ok) {
    console.error(`[brought] ${parsed.error}`);
    return 2;
  }

  if (parsed.help) {
    console.log(COMMAND_HELP[command] ?? USAGE);
    return 0;
  }

  const { positionals, flags } = parsed;

  try {
    switch (command) {
      case 'create': {
        const dir = positionals[0];
        if (!dir) {
          console.error(
            '[brought] Missing target directory.\nRun "brought create --help" for usage.',
          );
          return 2;
        }
        const rawTemplate = getStringFlag(flags, 'template') ?? 'mixed';
        if (rawTemplate !== 'mixed' && rawTemplate !== '2d' && rawTemplate !== '3d') {
          console.error(
            `[brought] Invalid --template "${rawTemplate}". Expected one of: mixed, 2d, 3d.`,
          );
          return 2;
        }
        return runCreateCommand({
          dir,
          template: rawTemplate as BroughtTemplate,
          engine: getStringFlag(flags, 'engine'),
          name: getStringFlag(flags, 'name'),
          force: getBoolFlag(flags, 'force'),
          physics: getBoolFlag(flags, 'physics'),
          audio: getBoolFlag(flags, 'audio'),
          netcode: getBoolFlag(flags, 'netcode'),
          liveops: getBoolFlag(flags, 'liveops'),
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
        const rawSmoke = getStringFlag(flags, 'smoke');
        const smoke = rawSmoke !== undefined ? Number(rawSmoke) : undefined;
        if (smoke !== undefined && (!Number.isInteger(smoke) || smoke < 0)) {
          console.error(`[brought] Invalid --smoke "${rawSmoke}". Expected a non-negative integer (ms).`);
          return 2;
        }
        return await runDevCommand({
          dir: getStringFlag(flags, 'dir') ?? process.cwd(),
          desktop: getBoolFlag(flags, 'desktop'),
          port,
          host: getStringFlag(flags, 'host'),
          devtools: getBoolFlag(flags, 'devtools'),
          smoke,
          source: getBoolFlag(flags, 'source'),
        });
      }

      case 'build': {
        const rawPlatform = getStringFlag(flags, 'platform');
        const platform =
          rawPlatform !== undefined
            ? parseCommaEnum<BuildPlatform>(rawPlatform, ALLOWED_BUILD_PLATFORMS, 'platform')
            : undefined;
        if (rawPlatform !== undefined && platform === null) {
          return 2;
        }

        const rawArch = getStringFlag(flags, 'arch');
        const arch =
          rawArch !== undefined
            ? parseCommaEnum<BuildArch>(rawArch, ALLOWED_BUILD_ARCHES, 'arch')
            : undefined;
        if (rawArch !== undefined && arch === null) {
          return 2;
        }

        const rawPublish = getStringFlag(flags, 'publish');
        if (
          rawPublish !== undefined &&
          !ALLOWED_BUILD_PUBLISH.includes(rawPublish as BuildPublishPolicy)
        ) {
          console.error(
            `[brought] Invalid --publish "${rawPublish}". Expected one of: ${ALLOWED_BUILD_PUBLISH.join(', ')}.`,
          );
          return 2;
        }

        const zipOut = getStringFlag(flags, 'zip-out');
        const zip: boolean | string | undefined =
          zipOut !== undefined ? zipOut : getBoolFlag(flags, 'zip') ? true : undefined;

        return runBuildCommand({
          dir: getStringFlag(flags, 'dir') ?? process.cwd(),
          desktop: getBoolFlag(flags, 'desktop'),
          unpack: getBoolFlag(flags, 'unpack'),
          platform: platform ?? undefined,
          arch: arch ?? undefined,
          publish: rawPublish as BuildPublishPolicy | undefined,
          zip,
          base: getStringFlag(flags, 'base'),
          sourcemap: getBoolFlag(flags, 'sourcemap'),
        });
      }

      case 'preview': {
        const rawPort = getStringFlag(flags, 'port');
        const port = rawPort !== undefined ? Number(rawPort) : undefined;
        if (port !== undefined && (!Number.isInteger(port) || port < 0 || port > 65535)) {
          console.error(`[brought] Invalid --port "${rawPort}".`);
          return 2;
        }
        return await runPreviewCommand({
          dir: getStringFlag(flags, 'dir') ?? process.cwd(),
          outDir: getStringFlag(flags, 'out-dir'),
          port,
          host: getStringFlag(flags, 'host'),
          coop: getBoolFlag(flags, 'coop') ? true : undefined,
          base: getStringFlag(flags, 'base'),
        });
      }

      case 'clean': {
        return runCleanCommand({
          dir: getStringFlag(flags, 'dir') ?? process.cwd(),
          dryRun: getBoolFlag(flags, 'dry-run'),
        });
      }

      case 'draco': {
        return await runDracoCommand({
          dir: getStringFlag(flags, 'dir') ?? process.cwd(),
          outDir: getStringFlag(flags, 'out'),
          from: getStringFlag(flags, 'from'),
          check: getBoolFlag(flags, 'check'),
          force: getBoolFlag(flags, 'force'),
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
