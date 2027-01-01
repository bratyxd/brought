import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Plugin } from 'vite';
import { afterEach, describe, expect, it } from 'vitest';
import {
  BROUGHT_COOP_COEP_HEADERS,
  BROUGHT_DEDUPE_PACKAGES,
  broughtViteConfig,
  checkDracoSelfHosting,
} from '../../src/vite/index.js';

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

describe('broughtViteConfig', () => {
  it('sets dist-web outDir, portable ./ base, full dedupe list, and fs.allow for project + engine', () => {
    const projectDir = makeTempDir('brought-vite-');
    const config = broughtViteConfig({ root: projectDir, target: 'desktop' });

    expect(config.base).toBe('./');
    expect(config.build?.outDir).toBe('dist-web');
    expect(config.define?.__BROUGHT_TARGET__).toBe('"desktop"');

    const dedupe = config.resolve?.dedupe ?? [];
    for (const pkg of BROUGHT_DEDUPE_PACKAGES) {
      expect(dedupe).toContain(pkg);
    }
    expect(dedupe).toContain('pixi.js');
    expect(dedupe).toContain('@pixi/3d');
    expect(dedupe).toContain('@pixi/sound');
    expect(dedupe).toContain('@typeonce/ritmo');
    expect(dedupe).toContain('zod');
    expect(dedupe).toContain('brought');
    expect(dedupe).toContain('brought/wall');

    const allow = config.server?.fs?.allow ?? [];
    const normalizedAllow = allow.map((entry) =>
      process.platform === 'win32' ? entry.toLowerCase() : entry,
    );
    const expectedProject =
      process.platform === 'win32'
        ? path.resolve(projectDir).toLowerCase()
        : path.resolve(projectDir);
    const expectedEngine =
      process.platform === 'win32'
        ? path.resolve(process.cwd()).toLowerCase()
        : path.resolve(process.cwd());

    expect(normalizedAllow).toContain(expectedProject);
    expect(normalizedAllow).toContain(expectedEngine);
  });

  it('supports brought-dev source condition when useSourceExports is enabled', () => {
    const projectDir = makeTempDir('brought-vite-src-');
    const config = broughtViteConfig({
      root: projectDir,
      target: 'web',
      useSourceExports: true,
      dedupe: ['custom-lib'],
    });

    expect(config.define?.__BROUGHT_TARGET__).toBe('"web"');
    expect(config.resolve?.conditions).toContain('brought-dev');
    expect(config.resolve?.dedupe).toContain('custom-lib');
  });

  it('reads web.base and web.outDir defaults from brought.config.json while allowing option overrides', () => {
    const projectDir = makeTempDir('brought-vite-cfg-');
    writeFileSync(
      path.join(projectDir, 'brought.config.json'),
      JSON.stringify({
        id: 'web-test',
        name: 'Web Test',
        web: {
          base: '/my-game/',
          outDir: 'build-static',
        },
      }),
      'utf8',
    );

    const fromConfig = broughtViteConfig({ root: projectDir });
    expect(fromConfig.base).toBe('/my-game/');
    expect(fromConfig.build?.outDir).toBe('build-static');

    const overridden = broughtViteConfig({
      root: projectDir,
      base: './',
      outDir: 'custom-out',
    });
    expect(overridden.base).toBe('./');
    expect(overridden.build?.outDir).toBe('custom-out');
  });

  it('emits COOP/COEP headers in server.headers and preview.headers when crossOriginIsolated is true', () => {
    const projectDir = makeTempDir('brought-vite-coop-');
    writeFileSync(
      path.join(projectDir, 'brought.config.json'),
      JSON.stringify({
        id: 'coop-game',
        name: 'COOP Game',
        desktop: { crossOriginIsolated: true },
      }),
      'utf8',
    );

    const fromConfig = broughtViteConfig({ root: projectDir });
    expect(fromConfig.server?.headers).toMatchObject(BROUGHT_COOP_COEP_HEADERS);
    expect(fromConfig.preview?.headers).toMatchObject(BROUGHT_COOP_COEP_HEADERS);

    // Explicit false overrides brought.config.json.
    const disabled = broughtViteConfig({ root: projectDir, crossOriginIsolated: false });
    expect(disabled.server?.headers).toBeUndefined();
    expect(disabled.preview?.headers).toBeUndefined();

    // Explicit true works even without brought.config.json.
    const emptyDir = makeTempDir('brought-vite-coop-opt-');
    const enabledViaOpt = broughtViteConfig({ root: emptyDir, crossOriginIsolated: true });
    expect(enabledViaOpt.server?.headers).toMatchObject(BROUGHT_COOP_COEP_HEADERS);
    expect(enabledViaOpt.preview?.headers).toMatchObject(BROUGHT_COOP_COEP_HEADERS);
  });

  it('auto-wires @typeonce/ritmo-devtools ReplayVitePlugin in dev unless replayPlugin: false', () => {
    const projectDir = makeTempDir('brought-vite-replay-');

    const defaultCfg = broughtViteConfig({ root: projectDir });
    const pluginNames = (defaultCfg.plugins ?? [])
      .filter((p): p is Plugin => Boolean(p && typeof p === 'object' && 'name' in p))
      .map((p) => p.name);
    expect(pluginNames).toContain('ritmo-replays');
    expect(pluginNames).toContain('brought-draco');

    const replayPlugin = (defaultCfg.plugins ?? []).find(
      (p): p is Plugin => Boolean(p && typeof p === 'object' && 'name' in p && p.name === 'ritmo-replays'),
    );
    expect(replayPlugin?.apply).toBe('serve');

    const withoutReplay = broughtViteConfig({
      root: projectDir,
      replayPlugin: false,
      dracoPublicDir: false,
    });
    const strippedNames = (withoutReplay.plugins ?? [])
      .filter((p): p is Plugin => Boolean(p && typeof p === 'object' && 'name' in p))
      .map((p) => p.name);
    expect(strippedNames).not.toContain('ritmo-replays');
    expect(strippedNames).not.toContain('brought-draco');
  });

  it('detects Draco usage without self-hosted decoders and copies from dracoSourceDir when provided', () => {
    const projectDir = makeTempDir('brought-vite-draco-');
    mkdirSync(path.join(projectDir, 'public', 'models'), { recursive: true });
    writeFileSync(
      path.join(projectDir, 'public', 'models', 'hero.glb'),
      Buffer.from('glTF{"extensionsUsed":["KHR_draco_mesh_compression"]}'),
    );

    const missingCheck = checkDracoSelfHosting(projectDir);
    expect(missingCheck.usesDraco).toBe(true);
    expect(missingCheck.missingFiles).toEqual(['draco_wasm_wrapper.js', 'draco_decoder.wasm']);
    expect(missingCheck.warning).toContain('brought draco');

    // Provide a local dracoSourceDir to test automatic copy.
    const sourceDir = makeTempDir('brought-draco-src-');
    writeFileSync(path.join(sourceDir, 'draco_wasm_wrapper.js'), '// wrapper', 'utf8');
    writeFileSync(
      path.join(sourceDir, 'draco_decoder.wasm'),
      new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]),
    );

    const copiedCheck = checkDracoSelfHosting(projectDir, { dracoSourceDir: sourceDir });
    expect(copiedCheck.copiedFiles).toEqual(['draco_wasm_wrapper.js', 'draco_decoder.wasm']);
    expect(copiedCheck.missingFiles).toEqual([]);
    expect(copiedCheck.warning).toBeNull();
    expect(existsSync(path.join(projectDir, 'public', 'draco', 'draco_decoder.wasm'))).toBe(true);
  });
});
