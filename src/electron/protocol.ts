import { existsSync, realpathSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Net, Protocol } from 'electron';
import { DEFAULT_BROUGHT_DESKTOP_CONFIG } from '../shared/types.js';

/**
 * Dynamic per-hostname root directory resolver for multi-game `brought://<host>/...` hosting.
 *
 * Return an absolute directory path to serve files for `hostname` (jailed strictly
 * inside that directory), or `null` to reject unknown hosts with `404 Not Found`.
 */
export type BroughtProtocolRootResolver = (hostname: string) => string | null;

/**
 * Options for mounting the custom privileged desktop protocol (`brought://`).
 */
export interface MountBroughtProtocolOptions {
  /**
   * When `true`, emit `Cross-Origin-Opener-Policy: same-origin` and
   * `Cross-Origin-Embedder-Policy: require-corp` so `SharedArrayBuffer` is enabled.
   */
  readonly crossOriginIsolated?: boolean;
  /** Optional injected Electron `protocol` module (useful for unit testing). */
  readonly protocol?: Pick<Protocol, 'handle'>;
  /** Optional injected Electron `net` module (useful for unit testing). */
  readonly net?: Pick<Net, 'fetch'>;
}

const MIME_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.cjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.ktx2': 'image/ktx2',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.bin': 'application/octet-stream',
  '.ogg': 'audio/ogg',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
};

/**
 * Normalizes a custom protocol scheme string (lowercased, trailing `:` or `://` stripped).
 */
export function normalizeScheme(scheme: string = DEFAULT_BROUGHT_DESKTOP_CONFIG.scheme): string {
  const cleaned = scheme
    .trim()
    .toLowerCase()
    .replace(/:(?:\/\/)?$/, '')
    .replace(/:+$/, '');
  if (!/^[a-z][a-z0-9+.-]*$/.test(cleaned)) {
    throw new Error(`Invalid Electron protocol scheme "${scheme}".`);
  }
  return cleaned;
}

/**
 * Looks up a canonical MIME type for static web/game assets (including `application/wasm`).
 */
export function getMimeTypeForPath(filePath: string): string | undefined {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_TYPES[ext];
}

/**
 * Extracts the raw path segment of a URL before `new URL()` collapses `..` segments.
 */
function extractRawPath(requestUrl: string): string | null {
  const schemeEnd = requestUrl.indexOf('://');
  if (schemeEnd === -1) {
    return null;
  }
  const afterScheme = requestUrl.slice(schemeEnd + 3);
  const queryOrHash = afterScheme.search(/[?#]/);
  const authorityAndPath = queryOrHash === -1 ? afterScheme : afterScheme.slice(0, queryOrHash);
  const firstSlash = authorityAndPath.indexOf('/');
  if (firstSlash === -1) {
    return '/';
  }
  return authorityAndPath.slice(firstSlash);
}

function isWithinRoot(resolvedRoot: string, candidate: string): boolean {
  const rel = path.relative(resolvedRoot, candidate);
  if (rel === '' || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    return false;
  }
  return true;
}

/**
 * Strictly resolves a custom-scheme request URL (e.g. `brought://app/assets/hero.png`)
 * to an absolute file path jailed strictly inside `rootDir`.
 *
 * Security checks:
 * - Rejects malformed URLs, raw/encoded null bytes (`\0`, `%00`), backslashes (`\`, `%5c`),
 *   dot-dot traversal (`..`, `%2e%2e`) both before and after URL normalization/decoding,
 *   and Windows drive-letter prefixes (`/C:/...`).
 * - Maps `/` (and trailing-slash directory URLs like `/sub/`) to `index.html`.
 * - Verifies final resolved path stays strictly inside `path.resolve(rootDir)`.
 *
 * Returns `null` for any invalid or out-of-root request.
 */
export function resolveSchemeFilePath(rootDir: string, requestUrl: string): string | null {
  if (!rootDir || !requestUrl) {
    return null;
  }
  if (requestUrl.includes('\0') || /%00/i.test(requestUrl)) {
    return null;
  }

  const rawPath = extractRawPath(requestUrl);
  if (rawPath === null) {
    return null;
  }

  // Reject raw backslashes, encoded backslashes, or dot-dot segments before URL normalization collapses them.
  if (rawPath.includes('\\') || /%5c/i.test(rawPath)) {
    return null;
  }

  let decodedRaw: string;
  try {
    decodedRaw = decodeURIComponent(rawPath);
  } catch {
    return null;
  }

  if (decodedRaw.includes('\0') || decodedRaw.includes('\\')) {
    return null;
  }

  // Check raw segments (pre-URL-collapse) for `..` traversal or Windows drive letters.
  // Single-dot `.` segments (e.g. `/./assets/hero.png`) are cleanly normalized below.
  const rawSegments = decodedRaw.split('/');
  for (const segment of rawSegments) {
    if (segment === '..') {
      return null;
    }
    if (/^[a-zA-Z]:/.test(segment)) {
      return null;
    }
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(requestUrl);
  } catch {
    return null;
  }

  let decodedPathname: string;
  try {
    decodedPathname = decodeURIComponent(parsedUrl.pathname);
  } catch {
    return null;
  }

  if (decodedPathname.includes('\0') || decodedPathname.includes('\\')) {
    return null;
  }

  const normalizedPathname =
    decodedPathname === '' || decodedPathname === '/'
      ? '/index.html'
      : decodedPathname.endsWith('/')
        ? `${decodedPathname}index.html`
        : decodedPathname;

  const segments = normalizedPathname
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

  const resolvedRoot = path.resolve(rootDir);
  const candidate = path.resolve(resolvedRoot, ...segments);

  if (!isWithinRoot(resolvedRoot, candidate)) {
    return null;
  }

  return candidate;
}

function loadElectronModule(): typeof import('electron') {
  const require = createRequire(import.meta.url);
  return require('electron') as typeof import('electron');
}

/**
 * Registers the Brought custom desktop protocol scheme as privileged & secure.
 *
 * MUST be called synchronously BEFORE `app.whenReady()` so Chromium treats
 * `${scheme}://` as a Secure Context (`window.isSecureContext === true`) where
 * WebGPU (`navigator.gpu`) is available out-of-the-box.
 */
export function registerBroughtScheme(
  scheme: string = DEFAULT_BROUGHT_DESKTOP_CONFIG.scheme,
  protocolApi?: Pick<Protocol, 'registerSchemesAsPrivileged'>,
): string {
  const normalized = normalizeScheme(scheme);
  const proto = protocolApi ?? loadElectronModule().protocol;
  proto.registerSchemesAsPrivileged([
    {
      scheme: normalized,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true,
        stream: true,
      },
    },
  ]);
  return normalized;
}

/**
 * Safely extracts and normalizes the hostname from a custom-scheme URL
 * (e.g. `brought://game-asteroids/index.html` -> `'game-asteroids'`).
 *
 * Rejects malformed URLs, null bytes, backslashes, encoded characters, or
 * dot-dot authority segments.
 */
export function extractSchemeHostname(requestUrl: string): string | null {
  if (!requestUrl || requestUrl.includes('\0') || /%00/i.test(requestUrl)) {
    return null;
  }
  const schemeEnd = requestUrl.indexOf('://');
  if (schemeEnd === -1) {
    return null;
  }
  const afterScheme = requestUrl.slice(schemeEnd + 3);
  const endIdx = afterScheme.search(/[/?#]/);
  const rawAuthority = endIdx === -1 ? afterScheme : afterScheme.slice(0, endIdx);
  if (
    rawAuthority.length === 0 ||
    rawAuthority.includes('\\') ||
    rawAuthority.includes('%') ||
    rawAuthority.includes('@') ||
    rawAuthority.includes('..')
  ) {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(requestUrl);
  } catch {
    return null;
  }
  const hostname = parsed.hostname.trim().toLowerCase();
  if (
    hostname.length === 0 ||
    hostname.includes('..') ||
    hostname.includes('/') ||
    hostname.includes('\\') ||
    hostname.includes('\0')
  ) {
    return null;
  }
  return hostname;
}

/**
 * Mounts a path-jailed `protocol.handle` serving static files via
 * `net.fetch(pathToFileURL(...))` with explicit `application/wasm` MIME handling
 * and optional COOP/COEP cross-origin isolation headers.
 *
 * Accepts either:
 * - A single `distWebDir: string` (backwards-compatible single-game hosting), OR
 * - A `resolveRoot: (hostname: string) => string | null` function for multi-host
 *   `brought://<host>/...` routing (e.g. `brought://hub/*`, `brought://game-<slug>/*`)
 *   with strict independent per-host path & symlink jailing.
 *
 * Call after `app.whenReady()`.
 */
export function mountBroughtProtocol(
  scheme: string,
  distWebDirOrResolver: string | BroughtProtocolRootResolver,
  opts: MountBroughtProtocolOptions = {},
): void {
  const normalized = normalizeScheme(scheme);

  const staticRoot =
    typeof distWebDirOrResolver === 'string'
      ? {
          resolved: path.resolve(distWebDirOrResolver),
          real: existsSync(path.resolve(distWebDirOrResolver))
            ? realpathSync(path.resolve(distWebDirOrResolver))
            : path.resolve(distWebDirOrResolver),
        }
      : null;
  const resolveRootFn =
    typeof distWebDirOrResolver === 'function' ? distWebDirOrResolver : null;

  const electronApi = opts.protocol && opts.net ? undefined : loadElectronModule();
  const proto = opts.protocol ?? electronApi!.protocol;
  const netApi = opts.net ?? electronApi!.net;
  const crossOriginIsolated = opts.crossOriginIsolated === true;

  proto.handle(normalized, async (request: Request): Promise<Response> => {
    let resolvedRoot: string;
    let realRoot: string;

    if (staticRoot !== null) {
      resolvedRoot = staticRoot.resolved;
      realRoot = staticRoot.real;
    } else {
      const hostname = extractSchemeHostname(request.url);
      if (hostname === null) {
        return new Response('Forbidden', { status: 403 });
      }
      const rootDir = resolveRootFn!(hostname);
      if (rootDir === null || typeof rootDir !== 'string' || rootDir.trim().length === 0) {
        return new Response('Not Found', { status: 404 });
      }
      resolvedRoot = path.resolve(rootDir);
      realRoot = existsSync(resolvedRoot) ? realpathSync(resolvedRoot) : resolvedRoot;
    }

    const resolvedPath = resolveSchemeFilePath(resolvedRoot, request.url);
    if (resolvedPath === null) {
      return new Response('Forbidden', { status: 403 });
    }

    let finalPath = resolvedPath;
    if (!existsSync(finalPath)) {
      return new Response('Not Found', { status: 404 });
    }

    try {
      const stat = statSync(finalPath);
      if (stat.isDirectory()) {
        const indexPath = path.join(finalPath, 'index.html');
        if (!existsSync(indexPath)) {
          return new Response('Not Found', { status: 404 });
        }
        finalPath = indexPath;
      }

      // Guard against symlinks inside dist-web escaping outside this host's real root directory.
      const realFinal = realpathSync(finalPath);
      if (!isWithinRoot(realRoot, realFinal)) {
        return new Response('Forbidden', { status: 403 });
      }
      finalPath = realFinal;
    } catch {
      return new Response('Not Found', { status: 404 });
    }

    const upstream = await netApi.fetch(pathToFileURL(finalPath).toString(), {
      method: request.method,
      headers: request.headers,
    });

    const headers = new Headers(upstream.headers);
    const knownMime = getMimeTypeForPath(finalPath);
    const currentMime = headers.get('content-type')?.toLowerCase() ?? '';
    if (
      knownMime &&
      (!currentMime ||
        (finalPath.toLowerCase().endsWith('.wasm') && !currentMime.includes('application/wasm')))
    ) {
      headers.set('content-type', knownMime);
    }

    if (crossOriginIsolated) {
      headers.set('Cross-Origin-Opener-Policy', 'same-origin');
      headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
      headers.set('Cross-Origin-Resource-Policy', 'same-origin');
    }

    return new Response(upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers,
    });
  });
}
