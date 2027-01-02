import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  configureWebGpuForElectron,
  extractSchemeHostname,
  listBroughtDisplays,
  loadBroughtGameConfig,
  mountBroughtProtocol,
  registerBroughtScheme,
  resolveSchemeFilePath,
  resolveTargetDisplay,
  type BroughtElectronDisplayLike,
  type BroughtElectronScreenLike,
} from '../../src/electron/index.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('resolveSchemeFilePath', () => {
  it('maps root and directory URLs to index.html inside rootDir', () => {
    const rootDir = makeTempDir('brought-proto-');

    expect(resolveSchemeFilePath(rootDir, 'brought://app')).toBe(
      path.resolve(rootDir, 'index.html'),
    );
    expect(resolveSchemeFilePath(rootDir, 'brought://app/')).toBe(
      path.resolve(rootDir, 'index.html'),
    );
    expect(resolveSchemeFilePath(rootDir, 'brought://app/levels/')).toBe(
      path.resolve(rootDir, 'levels', 'index.html'),
    );
  });

  it('resolves normal nested assets and ignores query strings / hashes', () => {
    const rootDir = makeTempDir('brought-proto-');

    expect(resolveSchemeFilePath(rootDir, 'brought://app/assets/hero.png?v=12#frame')).toBe(
      path.resolve(rootDir, 'assets', 'hero.png'),
    );
    expect(resolveSchemeFilePath(rootDir, 'brought://app/draco/draco_decoder.wasm')).toBe(
      path.resolve(rootDir, 'draco', 'draco_decoder.wasm'),
    );
  });

  it('normalizes /./ segments cleanly while still blocking traversal', () => {
    const rootDir = makeTempDir('brought-proto-');

    expect(resolveSchemeFilePath(rootDir, 'brought://app/./assets/hero.png')).toBe(
      path.resolve(rootDir, 'assets', 'hero.png'),
    );
    expect(resolveSchemeFilePath(rootDir, 'brought://app/sub/./nested/./file.js')).toBe(
      path.resolve(rootDir, 'sub', 'nested', 'file.js'),
    );
    expect(resolveSchemeFilePath(rootDir, 'brought://app/./')).toBe(
      path.resolve(rootDir, 'index.html'),
    );
    expect(resolveSchemeFilePath(rootDir, 'brought://app/./../secret.txt')).toBeNull();
  });

  it('blocks path traversal, encoded traversal, null bytes, backslashes, and drive escapes', () => {
    const rootDir = makeTempDir('brought-proto-');

    const maliciousUrls = [
      'brought://app/../../etc/passwd',
      'brought://app/assets/../../../secret.txt',
      'brought://app/%2e%2e/secret.txt',
      'brought://app/%2E%2E/%2e%2e/package.json',
      'brought://app/index.html%00.png',
      'brought://app/index.html\0.png',
      'brought://app/..\\..\\Windows\\win.ini',
      'brought://app/%5c..%5csecret.txt',
      'brought://app/C:/Windows/win.ini',
      'brought://app/./../secret.txt',
      'not-a-valid-url',
      '',
    ];

    for (const url of maliciousUrls) {
      expect(resolveSchemeFilePath(rootDir, url), `expected null for ${url}`).toBeNull();
    }
  });
});

describe('registerBroughtScheme & mountBroughtProtocol', () => {
  it('registers the scheme as standard + secure + fetch-capable', () => {
    let registered: unknown = null;
    const scheme = registerBroughtScheme('Brought:', {
      registerSchemesAsPrivileged(schemes) {
        registered = schemes;
      },
    });

    expect(scheme).toBe('brought');
    expect(registered).toEqual([
      {
        scheme: 'brought',
        privileges: {
          standard: true,
          secure: true,
          supportFetchAPI: true,
          corsEnabled: true,
          stream: true,
        },
      },
    ]);
  });

  it('serves wasm with application/wasm MIME, optional COOP/COEP headers, and 403 on traversal', async () => {
    const distWeb = makeTempDir('brought-dist-web-');
    mkdirSync(path.join(distWeb, 'wasm'), { recursive: true });
    writeFileSync(path.join(distWeb, 'index.html'), '<h1>ok</h1>', 'utf8');
    writeFileSync(path.join(distWeb, 'wasm', 'engine.wasm'), new Uint8Array([0, 97, 115, 109]));

    let handler: ((request: Request) => Promise<Response> | Response) | undefined;

    mountBroughtProtocol('brought', distWeb, {
      crossOriginIsolated: true,
      protocol: {
        handle(_scheme, fn) {
          handler = fn;
        },
      },
      net: {
        async fetch() {
          return new Response(new Uint8Array([0, 97, 115, 109]), {
            status: 200,
            headers: { 'content-type': 'application/octet-stream' },
          });
        },
      },
    });

    expect(handler).toBeTypeOf('function');

    const wasmRes = await handler!(new Request('brought://app/wasm/engine.wasm'));
    expect(wasmRes.status).toBe(200);
    expect(wasmRes.headers.get('content-type')).toBe('application/wasm');
    expect(wasmRes.headers.get('cross-origin-opener-policy')).toBe('same-origin');
    expect(wasmRes.headers.get('cross-origin-embedder-policy')).toBe('require-corp');

    const traversalReq = {
      url: 'brought://app/%2e%2e/secret.txt',
      method: 'GET',
      headers: new Headers(),
    } as unknown as Request;
    const traversalRes = await handler!(traversalReq);
    expect(traversalRes.status).toBe(403);

    const missingRes = await handler!(new Request('brought://app/does-not-exist.js'));
    expect(missingRes.status).toBe(404);
  });

  it('supports multi-host resolveRoot routing with strict per-host path & symlink jailing', async () => {
    const appDir = makeTempDir('brought-app-');
    const gameADir = makeTempDir('brought-game-a-');
    const gameBDir = makeTempDir('brought-game-b-');

    writeFileSync(path.join(appDir, 'index.html'), '<h1>app</h1>', 'utf8');
    writeFileSync(path.join(gameADir, 'index.html'), '<h1>game-a</h1>', 'utf8');
    writeFileSync(path.join(gameBDir, 'index.html'), '<h1>game-b</h1>', 'utf8');
    writeFileSync(path.join(gameBDir, 'secret.txt'), 'game-b-secret', 'utf8');

    const hosts: Record<string, string> = {
      app: appDir,
      'game-a': gameADir,
      'game-b': gameBDir,
    };

    const fetchedPaths: string[] = [];
    let handler: ((request: Request) => Promise<Response> | Response) | undefined;

    mountBroughtProtocol('brought', (hostname) => hosts[hostname] ?? null, {
      protocol: {
        handle(_scheme, fn) {
          handler = fn;
        },
      },
      net: {
        async fetch(input) {
          const urlStr = typeof input === 'string' ? input : input.url;
          fetchedPaths.push(urlStr);
          return new Response(urlStr, { status: 200 });
        },
      },
    });

    expect(extractSchemeHostname('brought://game-a/index.html')).toBe('game-a');
    expect(extractSchemeHostname('brought://../evil/index.html')).toBeNull();
    expect(extractSchemeHostname('brought://user@game-a/index.html')).toBeNull();

    const appRes = await handler!(new Request('brought://app/index.html'));
    expect(appRes.status).toBe(200);
    expect(await appRes.text()).toContain('brought-app-');

    const gameARes = await handler!(new Request('brought://game-a/'));
    expect(gameARes.status).toBe(200);
    expect(await gameARes.text()).toContain('brought-game-a-');

    // Unknown host -> 404
    const unknownRes = await handler!(new Request('brought://game-unknown/index.html'));
    expect(unknownRes.status).toBe(404);

    // Path traversal attempting to escape game-a -> 403
    const traversalReq = {
      url: `brought://game-a/%2e%2e/${path.basename(gameBDir)}/secret.txt`,
      method: 'GET',
      headers: new Headers(),
    } as unknown as Request;
    expect((await handler!(traversalReq)).status).toBe(403);

    const backslashReq = {
      url: 'brought://game-a/..\\secret.txt',
      method: 'GET',
      headers: new Headers(),
    } as unknown as Request;
    expect((await handler!(backslashReq)).status).toBe(403);

    // Optional symlink escape check (Windows unprivileged shells may restrict file symlinks)
    let symlinkCreated = false;
    try {
      symlinkSync(path.join(gameBDir, 'secret.txt'), path.join(gameADir, 'escape.txt'));
      symlinkCreated = true;
    } catch {
      symlinkCreated = false;
    }
    if (symlinkCreated) {
      const symlinkRes = await handler!(new Request('brought://game-a/escape.txt'));
      expect(symlinkRes.status).toBe(403);
    }

    expect(fetchedPaths).toHaveLength(2);
  });
});

describe('configureWebGpuForElectron autoplay/switches & resolveTargetDisplay', () => {
  it('applies autoplayPolicy=no-user-gesture-required and custom chromiumSwitches', () => {
    const switches: Array<[string, string | undefined]> = [];
    const mockApp = {
      disableDomainBlockingFor3DAPIs() {},
      commandLine: {
        appendSwitch(name: string, value?: string) {
          switches.push([name, value]);
        },
        getSwitchValue(name: string) {
          const found = [...switches].reverse().find(([k]) => k === name);
          return found?.[1] ?? '';
        },
      },
    } as unknown as Parameters<typeof configureWebGpuForElectron>[0];

    const result = configureWebGpuForElectron(
      mockApp,
      {
        autoplayPolicy: 'no-user-gesture-required',
        chromiumSwitches: ['--disable-pinch', 'force-device-scale-factor=1'],
      },
      'win32',
    );

    expect(result.autoplayNoUserGesture).toBe(true);
    expect(result.appliedSwitches).toEqual(['disable-pinch', 'force-device-scale-factor=1']);
    expect(switches).toContainEqual(['autoplay-policy', 'no-user-gesture-required']);
    expect(switches).toContainEqual(['disable-pinch', undefined]);
    expect(switches).toContainEqual(['force-device-scale-factor', '1']);
  });

  it('resolves primary, external, index, and display ID via resolveTargetDisplay and lists displays', () => {
    const primary: BroughtElectronDisplayLike = {
      id: 1001,
      label: 'Primary Monitor',
      bounds: { x: 0, y: 0, width: 1920, height: 1080 },
      workArea: { x: 0, y: 0, width: 1920, height: 1040 },
      scaleFactor: 1,
      rotation: 0,
    };
    const external: BroughtElectronDisplayLike = {
      id: 2002,
      label: 'External Monitor',
      bounds: { x: 1920, y: 0, width: 1920, height: 1200 },
      workArea: { x: 1920, y: 0, width: 1920, height: 1200 },
      scaleFactor: 1,
      rotation: 0,
    };

    const dualScreen: BroughtElectronScreenLike = {
      getPrimaryDisplay: () => primary,
      getAllDisplays: () => [primary, external],
    };

    expect(resolveTargetDisplay(dualScreen, 'primary').id).toBe(1001);
    expect(resolveTargetDisplay(dualScreen, 'external').id).toBe(2002);
    expect(resolveTargetDisplay(dualScreen, 0).id).toBe(1001);
    expect(resolveTargetDisplay(dualScreen, 1).id).toBe(2002);
    expect(resolveTargetDisplay(dualScreen, 2002).id).toBe(2002);
    expect(resolveTargetDisplay(dualScreen, 9999).id).toBe(1001);

    const singleScreen: BroughtElectronScreenLike = {
      getPrimaryDisplay: () => primary,
      getAllDisplays: () => [primary],
    };
    expect(resolveTargetDisplay(singleScreen, 'external').id).toBe(1001);

    const listed = listBroughtDisplays(dualScreen);
    expect(listed).toHaveLength(2);
    expect(listed[0]).toMatchObject({ id: 1001, index: 0, primary: true, label: 'Primary Monitor' });
    expect(listed[1]).toMatchObject({ id: 2002, index: 1, primary: false, label: 'External Monitor' });
  });
});

describe('configureWebGpuForElectron & loadBroughtGameConfig', () => {
  it('always enables WebGPU and applies Linux Vulkan + optional unsafe flags', () => {
    let domainBlockingDisabled = false;
    const switches: Array<[string, string | undefined]> = [];

    const mockApp = {
      disableDomainBlockingFor3DAPIs() {
        domainBlockingDisabled = true;
      },
      commandLine: {
        appendSwitch(name: string, value?: string) {
          switches.push([name, value]);
        },
        getSwitchValue(name: string) {
          const found = [...switches].reverse().find(([k]) => k === name);
          return found?.[1] ?? '';
        },
      },
    } as unknown as Parameters<typeof configureWebGpuForElectron>[0];

    const result = configureWebGpuForElectron(mockApp, { webgpuUnsafe: true }, 'linux');
    expect(domainBlockingDisabled).toBe(true);
    expect(result.webgpuEnabled).toBe(true);
    expect(result.linuxVulkan).toBe(true);
    expect(result.unsafeWebGpu).toBe(true);
    expect(switches).toContainEqual(['enable-features', 'Vulkan']);
    expect(switches).toContainEqual(['ozone-platform-hint', 'auto']);
    expect(switches).toContainEqual(['enable-unsafe-webgpu', undefined]);
    expect(switches).toContainEqual(['ignore-gpu-blocklist', undefined]);
  });

  it('merges brought.config.json with borderless & WebGPU-first defaults', () => {
    const projectDir = makeTempDir('brought-cfg-');
    writeFileSync(
      path.join(projectDir, 'brought.config.json'),
      JSON.stringify({
        id: 'nebula-drift',
        name: 'Nebula Drift',
        desktop: { width: 1600, height: 900 },
      }),
      'utf8',
    );

    const resolved = loadBroughtGameConfig(projectDir);
    expect(resolved.id).toBe('nebula-drift');
    expect(resolved.name).toBe('Nebula Drift');
    expect(resolved.desktop.windowMode).toBe('borderless');
    expect(resolved.desktop.toggleFullscreenKey).toBe('F11');
    expect(resolved.desktop.width).toBe(1600);
    expect(resolved.desktop.height).toBe(900);
    expect(resolved.desktop.scheme).toBe('brought');
    expect(resolved.renderer.preference).toEqual(['webgpu', 'webgl']);
    expect(resolved.renderer.webgpuRequiredOnDesktop).toBe(false);
    expect(resolved.desktop.webgpuRequiredOnDesktop).toBe(false);
  });

  it('cross-syncs webgpuRequiredOnDesktop between renderer and desktop configs', () => {
    const projectDir = makeTempDir('brought-cfg-sync-');
    writeFileSync(
      path.join(projectDir, 'brought.config.json'),
      JSON.stringify({
        id: 'strict-gpu',
        name: 'Strict GPU',
        desktop: { webgpuRequiredOnDesktop: true },
      }),
      'utf8',
    );

    const fromDesktop = loadBroughtGameConfig(projectDir);
    expect(fromDesktop.renderer.webgpuRequiredOnDesktop).toBe(true);
    expect(fromDesktop.desktop.webgpuRequiredOnDesktop).toBe(true);

    writeFileSync(
      path.join(projectDir, 'brought.config.json'),
      JSON.stringify({
        id: 'strict-gpu',
        name: 'Strict GPU',
        renderer: { webgpuRequiredOnDesktop: false },
        desktop: { webgpuRequiredOnDesktop: true },
      }),
      'utf8',
    );

    const rendererWins = loadBroughtGameConfig(projectDir);
    expect(rendererWins.renderer.webgpuRequiredOnDesktop).toBe(false);
    expect(rendererWins.desktop.webgpuRequiredOnDesktop).toBe(false);
  });
});
