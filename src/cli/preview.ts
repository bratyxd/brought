import { createReadStream, existsSync, realpathSync, statSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { getMimeTypeForPath } from '../electron/protocol.js';
import { readJsonFile } from './utils.js';

export interface PreviewCommandOptions {
  /** Game project directory. Defaults to `process.cwd()`. */
  readonly dir?: string;
  /** Explicit static bundle directory override (defaults to `brought.config.json` `web.outDir` or `'dist-web'`). */
  readonly outDir?: string;
  /** TCP listen port (`0` selects an ephemeral port). Defaults to `4173`. */
  readonly port?: number;
  /** Bind address. Defaults to `'127.0.0.1'`. */
  readonly host?: string;
  /** Emit COOP/COEP headers (`Cross-Origin-Opener-Policy` + `Cross-Origin-Embedder-Policy`). */
  readonly coop?: boolean;
  /** Mount the static bundle under a simulated subpath (e.g. `'/subpath/'`) to test itch.io / GitHub Pages portability. */
  readonly base?: string;
}

export interface PreviewServerHandle {
  readonly server: http.Server;
  readonly host: string;
  readonly port: number;
  readonly base: string;
  readonly url: string;
  readonly coop: boolean;
  readonly rootDir: string;
  close(): Promise<void>;
}

/**
 * Normalizes a preview mount base path so it always starts and ends with `'/'`
 * (e.g. `'subpath'` -> `'/subpath/'`, `''` -> `'/'`).
 */
export function normalizePreviewBase(base?: string): string {
  if (!base || base.trim() === '' || base.trim() === '/' || base.trim() === './') {
    return '/';
  }
  let cleaned = base.trim().replace(/\\/g, '/');
  if (!cleaned.startsWith('/')) {
    cleaned = `/${cleaned}`;
  }
  if (!cleaned.endsWith('/')) {
    cleaned = `${cleaned}/`;
  }
  // Collapse duplicate slashes.
  cleaned = cleaned.replace(/\/{2,}/g, '/');
  if (cleaned.includes('/../') || cleaned.endsWith('/..')) {
    throw new Error(`Invalid preview --base "${base}": cannot contain parent traversal.`);
  }
  return cleaned;
}

function isWithinDir(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

function resolvePreviewFilePath(rootDir: string, realRoot: string, relUrlPath: string): string | null {
  if (relUrlPath.includes('\0') || /%00/i.test(relUrlPath) || relUrlPath.includes('\\') || /%5c/i.test(relUrlPath)) {
    return null;
  }

  let decoded: string;
  try {
    decoded = decodeURIComponent(relUrlPath);
  } catch {
    return null;
  }

  if (decoded.includes('\0') || decoded.includes('\\')) {
    return null;
  }

  const normalized =
    decoded === '' || decoded === '/'
      ? '/index.html'
      : decoded.endsWith('/')
        ? `${decoded}index.html`
        : decoded;

  const segments = normalized
    .split('/')
    .filter((segment) => segment.length > 0 && segment !== '.');

  if (segments.length === 0) {
    segments.push('index.html');
  }

  for (const segment of segments) {
    if (segment === '..' || /^[a-zA-Z]:/.test(segment)) {
      return null;
    }
  }

  const candidate = path.resolve(rootDir, ...segments);
  if (!isWithinDir(rootDir, candidate)) {
    return null;
  }

  if (!existsSync(candidate)) {
    return null;
  }

  let finalPath = candidate;
  const stat = statSync(finalPath);
  if (stat.isDirectory()) {
    const indexPath = path.join(finalPath, 'index.html');
    if (!existsSync(indexPath)) {
      return null;
    }
    finalPath = indexPath;
  }

  const realFinal = realpathSync(finalPath);
  if (!isWithinDir(realRoot, realFinal)) {
    return null;
  }

  return realFinal;
}

function resolvePreviewDefaults(projectDir: string): {
  readonly outDir: string;
  readonly crossOriginIsolated: boolean;
} {
  const cfg = readJsonFile<{
    readonly crossOriginIsolated?: unknown;
    readonly web?: { readonly outDir?: unknown; readonly crossOriginIsolated?: unknown };
    readonly desktop?: { readonly crossOriginIsolated?: unknown };
  }>(path.join(projectDir, 'brought.config.json'));
  const outDir =
    typeof cfg?.web?.outDir === 'string' && cfg.web.outDir.trim().length > 0
      ? cfg.web.outDir.trim()
      : 'dist-web';
  const crossOriginIsolated =
    typeof cfg?.web?.crossOriginIsolated === 'boolean'
      ? cfg.web.crossOriginIsolated
      : typeof cfg?.crossOriginIsolated === 'boolean'
        ? cfg.crossOriginIsolated
        : cfg?.desktop?.crossOriginIsolated === true;
  return { outDir, crossOriginIsolated };
}

/**
 * Starts a local HTTP static preview server for `dist-web/` supporting optional
 * COOP/COEP headers and simulated subpath mounting (`--base /subpath/`).
 */
export async function startPreviewServer(
  options: PreviewCommandOptions = {},
): Promise<PreviewServerHandle> {
  const projectDir = path.resolve(options.dir ?? process.cwd());
  const defaults = resolvePreviewDefaults(projectDir);
  const rootDir = path.resolve(projectDir, options.outDir ?? defaults.outDir);

  if (!existsSync(rootDir)) {
    throw new Error(
      `Preview directory "${rootDir}" does not exist. Run "brought build" first.`,
    );
  }

  const realRoot = realpathSync(rootDir);
  const host = options.host ?? '127.0.0.1';
  const port = options.port ?? 4173;
  const base = normalizePreviewBase(options.base);
  const coop = options.coop ?? defaults.crossOriginIsolated;

  const baseWithoutTrailing = base === '/' ? '' : base.slice(0, -1);

  const server = http.createServer((req, res) => {
    const method = req.method ?? 'GET';
    if (method !== 'GET' && method !== 'HEAD') {
      res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Method Not Allowed');
      return;
    }

    if (coop) {
      res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
      res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
      res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    }

    const rawUrl = req.url ?? '/';
    const queryIdx = rawUrl.indexOf('?');
    const rawPath = queryIdx === -1 ? rawUrl : rawUrl.slice(0, queryIdx);

    if (base !== '/') {
      if (rawPath === '/' || rawPath === baseWithoutTrailing) {
        res.writeHead(302, { Location: base });
        res.end();
        return;
      }
      if (!rawPath.startsWith(base)) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(`Not Found (preview mounted at ${base})`);
        return;
      }
    }

    const relPath = base === '/' ? rawPath : `/${rawPath.slice(base.length)}`;
    const resolvedFile = resolvePreviewFilePath(rootDir, realRoot, relPath);

    if (resolvedFile === null) {
      const status = relPath.includes('..') || /%2e%2e/i.test(relPath) ? 403 : 404;
      res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(status === 403 ? 'Forbidden' : 'Not Found');
      return;
    }

    const mime = getMimeTypeForPath(resolvedFile) ?? 'application/octet-stream';
    const stat = statSync(resolvedFile);
    res.writeHead(200, {
      'Content-Type': mime,
      'Content-Length': stat.size,
      'Cache-Control': 'no-cache',
    });

    if (method === 'HEAD') {
      res.end();
      return;
    }

    const stream = createReadStream(resolvedFile);
    stream.on('error', () => {
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      }
      res.end('Internal Server Error');
    });
    stream.pipe(res);
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.removeListener('error', reject);
      resolve();
    });
  });

  const addr = server.address() as AddressInfo;
  const displayHost = addr.address === '0.0.0.0' || addr.address === '::' ? '127.0.0.1' : addr.address;
  const url = `http://${displayHost}:${addr.port}${base}`;

  const close = (): Promise<void> =>
    new Promise<void>((resolve) => {
      server.close(() => resolve());
    });

  return {
    server,
    host: addr.address,
    port: addr.port,
    base,
    url,
    coop,
    rootDir,
    close,
  };
}

/**
 * CLI runner for `brought preview`: starts static preview server and blocks until SIGINT/SIGTERM.
 */
export async function runPreviewCommand(options: PreviewCommandOptions = {}): Promise<number> {
  const handle = await startPreviewServer(options);
  console.log(`[brought] Previewing ${handle.rootDir}`);
  console.log(`  URL:   ${handle.url}`);
  console.log(`  Base:  ${handle.base}`);
  console.log(`  COOP/COEP: ${handle.coop ? 'enabled (SharedArrayBuffer active)' : 'disabled'}`);
  console.log('  Press Ctrl+C to stop.');

  await new Promise<void>((resolve) => {
    const shutdown = (): void => {
      process.off('SIGINT', shutdown);
      process.off('SIGTERM', shutdown);
      void handle.close().then(() => resolve());
    };
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
  });

  return 0;
}
