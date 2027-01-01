import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { BROUGHT_DEDUPE_PACKAGES, broughtViteConfig } from '../../src/vite/index.js';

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
});
