import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import {
  cleanElectronEnv,
  ensureElectronBinary,
  resolveOwnBroughtRoot,
  resolvePackageBin,
  resolvePackageDir,
} from './utils.js';

export interface DevCommandOptions {
  /** Game project directory. Defaults to `process.cwd()`. */
  readonly dir?: string;
  /** Launch Electron 45 desktop shell connected to the Vite 8 dev server. */
  readonly desktop?: boolean;
  /** Explicit dev server port override (omitted by default so `broughtViteConfig({ port })` is honored). */
  readonly port?: number;
  /** Explicit dev server host override (`--host <host>`). */
  readonly host?: string;
  /** Open Electron DevTools automatically in desktop dev mode (`BROUGHT_DEVTOOLS=1`). */
  readonly devtools?: boolean;
  /** Run Electron desktop smoke check for `<ms>` milliseconds (`BROUGHT_SMOKE_MS=<ms>`). */
  readonly smoke?: number;
  /** Enable `brought-dev` source exports (`BROUGHT_DEV_SOURCE=1`) for local engine HMR. */
  readonly source?: boolean;
}

const ANSI_PATTERN = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g');

function stripAnsi(text: string): string {
  return text.replace(ANSI_PATTERN, '');
}

function extractViteUrl(chunk: string): string | null {
  const clean = stripAnsi(chunk);
  const match = clean.match(/https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]|\d+\.\d+\.\d+\.\d+):\d+\/?/);
  return match ? match[0] : null;
}

async function waitForHttpReady(url: string, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.status >= 200 && response.status < 500) {
        return true;
      }
    } catch {
      // Server not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  return false;
}

function resolveBroughtElectronMain(projectDir: string): string {
  const ownRoot = resolveOwnBroughtRoot();
  const broughtDir = resolvePackageDir(projectDir, 'brought', [ownRoot]) ?? ownRoot;
  const distMain = path.join(broughtDir, 'dist', 'electron', 'main.js');
  if (!existsSync(distMain)) {
    throw new Error(
      `Prebuilt Brought Electron entry not found at ${distMain}. Build the "brought" package first ("pnpm run build").`,
    );
  }
  return distMain;
}

/**
 * Constructs the Vite CLI argument list for `brought dev`.
 *
 * Intentionally omits `--port` unless explicitly supplied on the CLI so
 * `broughtViteConfig({ port })` in `vite.config.ts` is honored!
 */
export function buildDevViteArgs(
  viteBin: string,
  options: Pick<DevCommandOptions, 'desktop' | 'port' | 'host'>,
): string[] {
  const args = [viteBin];
  if (options.host !== undefined && options.host.trim().length > 0) {
    args.push('--host', options.host.trim());
  } else if (options.desktop) {
    args.push('--host', '127.0.0.1');
  }
  if (options.port !== undefined) {
    args.push('--port', String(options.port));
  }
  return args;
}

/**
 * Builds the Vite child environment variables for `brought dev`.
 */
export function buildDevViteEnv(
  baseEnv: NodeJS.ProcessEnv,
  options: Pick<DevCommandOptions, 'desktop' | 'source'>,
): NodeJS.ProcessEnv {
  return {
    ...baseEnv,
    BROUGHT_TARGET: options.desktop ? 'desktop' : 'web',
    ...(options.source ? { BROUGHT_DEV_SOURCE: '1' } : {}),
  };
}

/**
 * Builds the Electron child environment variables for `brought dev --desktop`.
 */
export function buildDevElectronEnv(
  baseEnv: NodeJS.ProcessEnv,
  params: {
    readonly devUrl: string;
    readonly projectDir: string;
    readonly devtools?: boolean;
    readonly smoke?: number;
  },
): NodeJS.ProcessEnv {
  return cleanElectronEnv(baseEnv, {
    BROUGHT_DEV_URL: params.devUrl,
    BROUGHT_PROJECT_DIR: params.projectDir,
    BROUGHT_TARGET: 'desktop',
    ...(params.devtools ? { BROUGHT_DEVTOOLS: '1' } : {}),
    ...(params.smoke !== undefined ? { BROUGHT_SMOKE_MS: String(params.smoke) } : {}),
  });
}

/**
 * Terminates a child process and its entire process tree cleanly.
 *
 * On Windows, invokes `taskkill /PID <pid> /T /F` first so spawning `electron/cli.js`
 * never leaves an orphaned `electron.exe` process behind.
 */
export function terminateProcessTree(
  child: ChildProcess | null,
  platform: NodeJS.Platform = process.platform,
): void {
  if (!child || child.killed || child.exitCode !== null) {
    return;
  }

  if (platform === 'win32' && typeof child.pid === 'number' && child.pid > 0) {
    try {
      const result = spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      });
      if (result.status === 0) {
        return;
      }
    } catch {
      // Fall through to child.kill fallback.
    }
  }

  try {
    child.kill('SIGTERM');
  } catch {
    // Ignore already-exited child.
  }
}

/**
 * Starts Vite 8 dev server; with `--desktop`, ensures Electron 45 binary is installed,
 * waits for Vite URL, and launches Brought's Electron shell with `BROUGHT_DEV_URL` and
 * `BROUGHT_PROJECT_DIR`.
 */
export async function runDevCommand(options: DevCommandOptions = {}): Promise<number> {
  const projectDir = path.resolve(options.dir ?? process.cwd());
  const probePort = options.port ?? 5173;
  const ownRoot = resolveOwnBroughtRoot();
  const viteBin = resolvePackageBin(projectDir, 'vite', 'vite', [ownRoot]);
  if (!viteBin) {
    console.error('[brought] Could not locate "vite". Run "pnpm install" first.');
    return 1;
  }

  const viteArgs = buildDevViteArgs(viteBin, options);
  const viteEnv = buildDevViteEnv(process.env, options);

  if (!options.desktop) {
    return new Promise<number>((resolve) => {
      const viteProc = spawn(process.execPath, viteArgs, {
        cwd: projectDir,
        stdio: 'inherit',
        env: viteEnv,
      });

      const onSignal = (): void => terminateProcessTree(viteProc);
      process.once('SIGINT', onSignal);
      process.once('SIGTERM', onSignal);

      viteProc.on('exit', (code) => {
        process.off('SIGINT', onSignal);
        process.off('SIGTERM', onSignal);
        resolve(code ?? 0);
      });
      viteProc.on('error', (err) => {
        console.error(`[brought] Failed to start Vite dev server: ${err.message}`);
        resolve(1);
      });
    });
  }

  // Desktop mode: ensure Electron 45 binary & prebuilt main entry exist BEFORE starting Vite.
  let electronStatus;
  let electronMainPath: string;
  try {
    electronStatus = ensureElectronBinary(projectDir, [ownRoot]);
    electronMainPath = resolveBroughtElectronMain(projectDir);
  } catch (err) {
    console.error(`[brought] ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }

  if (!electronStatus.cliScript) {
    console.error('[brought] Could not locate Electron CLI launcher (electron/cli.js).');
    return 1;
  }

  const viteProc = spawn(process.execPath, viteArgs, {
    cwd: projectDir,
    stdio: ['inherit', 'pipe', 'pipe'],
    env: viteEnv,
  });

  let detectedUrl: string | null = null;
  let viteExitedEarly = false;

  const urlPromise = new Promise<string>((resolve, reject) => {
    const onData = (stream: NodeJS.WriteStream) => (chunk: Buffer): void => {
      const text = chunk.toString('utf8');
      stream.write(text);
      if (!detectedUrl) {
        const found = extractViteUrl(text);
        if (found) {
          detectedUrl = found;
          resolve(found);
        }
      }
    };

    viteProc.stdout?.on('data', onData(process.stdout));
    viteProc.stderr?.on('data', onData(process.stderr));

    viteProc.once('exit', (code) => {
      viteExitedEarly = true;
      if (!detectedUrl) {
        reject(new Error(`Vite dev server exited before becoming ready (code ${code ?? 'null'}).`));
      }
    });

    // Fallback HTTP probe in case Vite banner output is quiet/custom.
    setTimeout(async () => {
      if (detectedUrl || viteExitedEarly) {
        return;
      }
      const probeHost =
        options.host && options.host !== '0.0.0.0' && options.host !== '::'
          ? options.host
          : '127.0.0.1';
      const fallbackUrl = `http://${probeHost}:${probePort}/`;
      const ready = await waitForHttpReady(fallbackUrl, 25000);
      if (ready && !detectedUrl) {
        detectedUrl = fallbackUrl;
        resolve(fallbackUrl);
      } else if (!detectedUrl) {
        reject(new Error(`Timed out waiting for Vite dev server on ${fallbackUrl}.`));
      }
    }, 1500);
  });

  let electronProc: ChildProcess | null = null;
  const shutdownAll = (): void => {
    terminateProcessTree(electronProc);
    terminateProcessTree(viteProc);
  };
  process.once('SIGINT', shutdownAll);
  process.once('SIGTERM', shutdownAll);

  try {
    const devUrl = await urlPromise;
    await waitForHttpReady(devUrl, 10000);

    console.log(`[brought] Launching Electron 45 desktop shell -> ${devUrl}`);
    const exitCode = await new Promise<number>((resolve) => {
      electronProc = spawn(process.execPath, [electronStatus.cliScript!, electronMainPath], {
        cwd: projectDir,
        stdio: 'inherit',
        env: buildDevElectronEnv(process.env, {
          devUrl,
          projectDir,
          devtools: options.devtools,
          smoke: options.smoke,
        }),
      });

      electronProc.on('exit', (code) => resolve(code ?? 0));
      electronProc.on('error', (err) => {
        console.error(`[brought] Failed to launch Electron: ${err.message}`);
        resolve(1);
      });
    });

    return exitCode;
  } catch (err) {
    console.error(`[brought] ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  } finally {
    process.off('SIGINT', shutdownAll);
    process.off('SIGTERM', shutdownAll);
    terminateProcessTree(electronProc);
    terminateProcessTree(viteProc);
  }
}
