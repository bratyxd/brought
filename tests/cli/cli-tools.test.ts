import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildElectronBuilderArgs,
  buildViteBuildArgs,
  createZipFromDirectory,
} from '../../src/cli/build.js';
import { cleanProject } from '../../src/cli/clean.js';
import { buildOxlintConfig, createGameProject } from '../../src/cli/create.js';
import { buildDevElectronEnv, buildDevViteArgs, buildDevViteEnv } from '../../src/cli/dev.js';
import { runDoctor, stripJsonc } from '../../src/cli/doctor.js';
import {
  checkDracoDecoders,
  installDracoDecoders,
  runDracoCommand,
} from '../../src/cli/draco.js';
import { runCli } from '../../src/cli/index.js';
import { normalizePreviewBase, startPreviewServer } from '../../src/cli/preview.js';
import { resolveExpectedSkills } from '../../src/cli/sync-skills.js';
import { resolveOwnBroughtRoot } from '../../src/cli/utils.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.restoreAllMocks();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('strict CLI flag parsing & per-command help', () => {
  it('exits with code 2 on unknown flags or value flags missing their values', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    expect(await runCli(['dev', '--deskop'])).toBe(2);
    expect(await runCli(['build', '--unpacked'])).toBe(2);
    expect(await runCli(['doctor', '--bogus'])).toBe(2);
    expect(await runCli(['preview', '--unknown-flag'])).toBe(2);
    expect(await runCli(['dev', '--port'])).toBe(2);
    expect(await runCli(['dev', '--port', '--desktop'])).toBe(2);
    expect(await runCli(['create', 'my-app', '--template'])).toBe(2);
    expect(await runCli(['create', 'my-app', '--template='])).toBe(2);
    expect(await runCli(['doctor', '--dir'])).toBe(2);
    expect(await runCli(['dev', '--desktop=true'])).toBe(2);
    expect(await runCli(['build', '--platform', 'amiga'])).toBe(2);
    expect(await runCli(['build', '--arch', 'mips'])).toBe(2);
    expect(await runCli(['build', '--publish', 'sometimes'])).toBe(2);
    expect(await runCli(['dev', '--smoke', '-5'])).toBe(2);

    expect(errSpy).toHaveBeenCalled();
  });

  it('prints per-command --help with exit code 0 for every command', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const commands = [
      'create',
      'sync-skills',
      'dev',
      'build',
      'preview',
      'clean',
      'draco',
      'doctor',
      'scan',
      'verify',
      'keyboard',
      'layout',
    ];

    for (const cmd of commands) {
      expect(await runCli([cmd, '--help']), `help failed for ${cmd}`).toBe(0);
    }
    expect(logSpy.mock.calls.length).toBeGreaterThanOrEqual(commands.length);
  });
});

describe('brought dev & build argument/packaging helpers', () => {
  it('omits --port from Vite args unless explicitly provided and wires --host, --source, --devtools, --smoke', () => {
    expect(buildDevViteArgs('/bin/vite.js', {})).toEqual(['/bin/vite.js']);
    expect(buildDevViteArgs('/bin/vite.js', { desktop: true })).toEqual([
      '/bin/vite.js',
      '--host',
      '127.0.0.1',
    ]);
    expect(buildDevViteArgs('/bin/vite.js', { port: 5180, host: '0.0.0.0' })).toEqual([
      '/bin/vite.js',
      '--host',
      '0.0.0.0',
      '--port',
      '5180',
    ]);

    const viteEnv = buildDevViteEnv({}, { desktop: true, source: true });
    expect(viteEnv.BROUGHT_TARGET).toBe('desktop');
    expect(viteEnv.BROUGHT_DEV_SOURCE).toBe('1');

    const electronEnv = buildDevElectronEnv(
      { ELECTRON_RUN_AS_NODE: '1' },
      { devUrl: 'http://127.0.0.1:5173/', projectDir: '/game', devtools: true, smoke: 3000 },
    );
    expect(electronEnv.ELECTRON_RUN_AS_NODE).toBeUndefined();
    expect(electronEnv.BROUGHT_DEVTOOLS).toBe('1');
    expect(electronEnv.BROUGHT_SMOKE_MS).toBe('3000');
  });

  it('builds Vite build args, electron-builder args, and valid itch.io-ready ZIP archives', () => {
    expect(buildViteBuildArgs('/bin/vite.js', { base: '/sub/', sourcemap: true })).toEqual([
      '/bin/vite.js',
      'build',
      '--base',
      '/sub/',
      '--sourcemap',
    ]);

    const projectDir = makeTempDir('brought-build-args-');
    writeFileSync(path.join(projectDir, 'electron-builder.yml'), 'appId: com.test.app\n', 'utf8');
    const ebArgs = buildElectronBuilderArgs(projectDir, {
      unpack: true,
      platform: ['win', 'linux'],
      arch: ['x64', 'arm64'],
      publish: 'never',
    });
    expect(ebArgs).toEqual([
      '--config',
      path.join(projectDir, 'electron-builder.yml'),
      '--dir',
      '--win',
      '--linux',
      '--x64',
      '--arm64',
      '--publish',
      'never',
    ]);

    // Verify ZIP packaging produces a valid PKZIP 2.0 archive readable with standard inflate.
    const distWeb = path.join(projectDir, 'dist-web');
    mkdirSync(path.join(distWeb, 'assets'), { recursive: true });
    const htmlContent = '<!doctype html><html><body>Hello itch.io! '.repeat(20) + '</body></html>';
    writeFileSync(path.join(distWeb, 'index.html'), htmlContent, 'utf8');
    writeFileSync(path.join(distWeb, 'assets', 'data.txt'), 'ok', 'utf8');

    const zipOut = path.join(projectDir, 'release', 'game-web.zip');
    const zipped = createZipFromDirectory(distWeb, zipOut);
    expect(zipped.entries).toEqual(['assets/data.txt', 'index.html']);
    expect(existsSync(zipOut)).toBe(true);

    const buf = readFileSync(zipOut);
    // Local file header signature at byte 0.
    expect(buf.readUInt32LE(0)).toBe(0x04034b50);
    // End of central directory signature at the end (no comment).
    expect(buf.readUInt32LE(buf.byteLength - 22)).toBe(0x06054b50);
    expect(buf.readUInt16LE(buf.byteLength - 12)).toBe(2);

    // Parse local entries and verify decompressed contents match originals.
    const decoded = new Map<string, string>();
    let cursor = 0;
    while (buf.readUInt32LE(cursor) === 0x04034b50) {
      const method = buf.readUInt16LE(cursor + 8);
      const compSize = buf.readUInt32LE(cursor + 18);
      const nameLen = buf.readUInt16LE(cursor + 26);
      const extraLen = buf.readUInt16LE(cursor + 28);
      const name = buf.subarray(cursor + 30, cursor + 30 + nameLen).toString('utf8');
      const dataStart = cursor + 30 + nameLen + extraLen;
      const compData = buf.subarray(dataStart, dataStart + compSize);
      const raw = method === 8 ? inflateRawSync(compData) : compData;
      decoded.set(name, raw.toString('utf8'));
      cursor = dataStart + compSize;
    }
    expect(decoded.get('index.html')).toBe(htmlContent);
    expect(decoded.get('assets/data.txt')).toBe('ok');
  });
});

describe('brought preview, clean, and draco helpers', () => {
  it('serves dist-web/ under a simulated --base subpath with optional --coop headers', async () => {
    const projectDir = makeTempDir('brought-preview-');
    const distWeb = path.join(projectDir, 'dist-web');
    mkdirSync(path.join(distWeb, 'wasm'), { recursive: true });
    writeFileSync(path.join(distWeb, 'index.html'), '<h1>subpath-ok</h1>', 'utf8');
    writeFileSync(
      path.join(distWeb, 'wasm', 'engine.wasm'),
      new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]),
    );

    expect(normalizePreviewBase('subpath')).toBe('/subpath/');
    expect(normalizePreviewBase('/')).toBe('/');
    expect(() => normalizePreviewBase('/../evil/')).toThrow();

    const srv = await startPreviewServer({
      dir: projectDir,
      port: 0,
      host: '127.0.0.1',
      coop: true,
      base: '/my-game/',
    });

    try {
      // Root redirects to mounted base.
      const redirectRes = await fetch(`http://127.0.0.1:${srv.port}/`, { redirect: 'manual' });
      expect(redirectRes.status).toBe(302);
      expect(redirectRes.headers.get('location')).toBe('/my-game/');

      // Outside base returns 404.
      const outsideRes = await fetch(`http://127.0.0.1:${srv.port}/other/index.html`);
      expect(outsideRes.status).toBe(404);

      // Mounted index returns 200 with COOP/COEP headers.
      const indexRes = await fetch(srv.url);
      expect(indexRes.status).toBe(200);
      expect(await indexRes.text()).toBe('<h1>subpath-ok</h1>');
      expect(indexRes.headers.get('cross-origin-opener-policy')).toBe('same-origin');
      expect(indexRes.headers.get('cross-origin-embedder-policy')).toBe('require-corp');

      // WASM served with application/wasm MIME.
      const wasmRes = await fetch(`${srv.url}wasm/engine.wasm`);
      expect(wasmRes.status).toBe(200);
      expect(wasmRes.headers.get('content-type')).toBe('application/wasm');

      // Raw HTTP path traversal probes (/my-game/../secret.txt and /my-game/%2e%2e/secret.txt) MUST be blocked!
      writeFileSync(path.join(projectDir, 'secret.txt'), 'TOP_SECRET_OUTSIDE_DIST_WEB', 'utf8');
      const rawGet = (reqPath: string): Promise<{ status: number; body: string }> =>
        new Promise((resolve, reject) => {
          const req = http.request(
            { host: '127.0.0.1', port: srv.port, path: reqPath, method: 'GET' },
            (res) => {
              let body = '';
              res.setEncoding('utf8');
              res.on('data', (chunk) => {
                body += chunk;
              });
              res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
            },
          );
          req.on('error', reject);
          req.end();
        });

      const dotDotProbe = await rawGet('/my-game/../secret.txt');
      expect(dotDotProbe.status).toBe(403);
      expect(dotDotProbe.body).not.toContain('TOP_SECRET_OUTSIDE_DIST_WEB');

      const encodedProbe = await rawGet('/my-game/%2e%2e/secret.txt');
      expect(encodedProbe.status).toBe(403);
      expect(encodedProbe.body).not.toContain('TOP_SECRET_OUTSIDE_DIST_WEB');
    } finally {
      await srv.close();
    }
  });

  it('cleans dist-web/, release/, and .replays/ safely without touching src/', () => {
    const projectDir = makeTempDir('brought-clean-');
    mkdirSync(path.join(projectDir, 'dist-web'), { recursive: true });
    mkdirSync(path.join(projectDir, 'release'), { recursive: true });
    mkdirSync(path.join(projectDir, '.replays'), { recursive: true });
    mkdirSync(path.join(projectDir, 'src'), { recursive: true });
    writeFileSync(path.join(projectDir, 'src', 'main.ts'), 'export {};', 'utf8');

    const dry = cleanProject({ dir: projectDir, dryRun: true });
    expect(dry.removed).toEqual(['.replays', 'dist-web', 'release']);
    expect(existsSync(path.join(projectDir, 'dist-web'))).toBe(true);

    const cleaned = cleanProject({ dir: projectDir });
    expect(cleaned.removed).toEqual(['.replays', 'dist-web', 'release']);
    expect(existsSync(path.join(projectDir, 'dist-web'))).toBe(false);
    expect(existsSync(path.join(projectDir, 'release'))).toBe(false);
    expect(existsSync(path.join(projectDir, '.replays'))).toBe(false);
    expect(existsSync(path.join(projectDir, 'src', 'main.ts'))).toBe(true);
  });

  it('verifies, offline-copies (--from), and downloads Draco 1.5.7 decoders with WASM header checks', async () => {
    const projectDir = makeTempDir('brought-draco-proj-');
    const offlineSrc = makeTempDir('brought-draco-offline-');
    const validWasm = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);

    writeFileSync(path.join(offlineSrc, 'draco_wasm_wrapper.js'), '// draco 1.5.7 wrapper', 'utf8');
    writeFileSync(path.join(offlineSrc, 'draco_decoder.wasm'), validWasm);

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    // Missing initially -> check fails with exit code 1.
    expect(await runDracoCommand({ dir: projectDir, check: true })).toBe(1);

    // Offline copy succeeds and passes subsequent --check.
    const copied = await installDracoDecoders({ dir: projectDir, from: offlineSrc });
    expect(copied.ok).toBe(true);
    expect(copied.mode).toBe('copy');
    expect(await runDracoCommand({ dir: projectDir, check: true })).toBe(0);

    // Corrupting .wasm makes check fail.
    writeFileSync(path.join(projectDir, 'public', 'draco', 'draco_decoder.wasm'), 'not-wasm', 'utf8');
    expect(checkDracoDecoders(path.join(projectDir, 'public', 'draco')).invalid).toEqual([
      'draco_decoder.wasm',
    ]);

    // Download mode with mocked fetchImpl installs cleanly and validates WASM magic.
    const downloadDir = makeTempDir('brought-draco-dl-');
    const downloaded = await installDracoDecoders({
      dir: downloadDir,
      fetchImpl: (async (url: string | URL | Request) => {
        const href = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url;
        if (href.endsWith('.wasm')) {
          return new Response(validWasm, { status: 200 });
        }
        return new Response('// mocked wrapper', { status: 200 });
      }) as typeof fetch,
    });
    expect(downloaded.ok).toBe(true);
    expect(downloaded.mode).toBe('download');
    expect(checkDracoDecoders(path.join(downloadDir, 'public', 'draco')).ok).toBe(true);

    expect(logSpy).toHaveBeenCalled();
    expect(errSpy).toHaveBeenCalled();
  });
});

describe('hardened brought doctor checks', () => {
  function scaffoldHealthyProject(): string {
    const engineRoot = resolveOwnBroughtRoot();
    const projectDir = makeTempDir('brought-doctor-');
    createGameProject({
      dir: projectDir,
      template: '2d',
      engine: `file:${engineRoot}`,
      name: 'Doctor Check',
    });
    return projectDir;
  }

  it('parses JSONC .oxlintrc.json and fails when any required ritmo/* rule is set to "off" or 0', () => {
    expect(
      JSON.parse(
        stripJsonc(`{
          // line comment with "http://example.com"
          "a": "https://example.com//keep", /* block comment */
          "b": [1, 2,],
        }`),
      ),
    ).toEqual({ a: 'https://example.com//keep', b: [1, 2] });

    const projectDir = scaffoldHealthyProject();
    // Rewrite .oxlintrc.json with JSONC comments + trailing commas -> still passes!
    const validCfg = buildOxlintConfig();
    writeFileSync(
      path.join(projectDir, '.oxlintrc.json'),
      `// JSONC comment\n${JSON.stringify(validCfg, null, 2).replace(/\}\n\}$/, '},\n/* trailing */}\n')}`,
      'utf8',
    );
    const jsoncReport = runDoctor(projectDir, { pnpmVersion: '12.31.0' });
    expect(jsoncReport.checks.find((c) => c.id === 'oxlint-config')?.status).toBe('pass');

    // Setting a required simulation rule to "off" MUST fail.
    const offCfg = buildOxlintConfig();
    const overrides = offCfg.overrides as Array<{ files: string[]; rules: Record<string, unknown> }>;
    overrides[0]!.rules['ritmo/use-ops-for-math'] = 'off';
    writeFileSync(path.join(projectDir, '.oxlintrc.json'), JSON.stringify(offCfg, null, 2), 'utf8');

    const offReport = runDoctor(projectDir, { pnpmVersion: '12.31.0' });
    const oxlintCheck = offReport.checks.find((c) => c.id === 'oxlint-config');
    expect(oxlintCheck?.status).toBe('fail');
    expect(oxlintCheck?.summary).toContain('ritmo/use-ops-for-math');

    // Setting a global rule to 0 MUST also fail.
    const zeroCfg = buildOxlintConfig();
    (zeroCfg.rules as Record<string, unknown>)['ritmo/handle-runtime-result'] = 0;
    writeFileSync(path.join(projectDir, '.oxlintrc.json'), JSON.stringify(zeroCfg, null, 2), 'utf8');
    const zeroReport = runDoctor(projectDir, { pnpmVersion: '12.31.0' });
    expect(zeroReport.checks.find((c) => c.id === 'oxlint-config')?.status).toBe('fail');
  });

  it('checks pnpm >= 12, pnpm-workspace.yaml, non-compat Rapier, tsconfig dom/noErrorTruncation, outDir drift, and .claude/skills/', () => {
    const projectDir = scaffoldHealthyProject();

    // pnpm < 12 fails.
    const oldPnpm = runDoctor(projectDir, { pnpmVersion: '11.9.0' });
    expect(oldPnpm.checks.find((c) => c.id === 'pnpm')?.status).toBe('fail');

    // pnpm >= 12 passes.
    const goodPnpm = runDoctor(projectDir, { pnpmVersion: '12.31.0' });
    expect(goodPnpm.checks.find((c) => c.id === 'pnpm')?.status).toBe('pass');

    // Missing nodeLinker: hoisted fails in game project.
    writeFileSync(
      path.join(projectDir, 'pnpm-workspace.yaml'),
      'allowBuilds:\n  electron: true\n',
      'utf8',
    );
    expect(
      runDoctor(projectDir, { pnpmVersion: '12.31.0' }).checks.find(
        (c) => c.id === 'pnpm-workspace',
      )?.status,
    ).toBe('fail');

    // Forbidden non-compat @dimforge/rapier3d fails.
    const pkgPath = path.join(projectDir, 'package.json');
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as {
      dependencies: Record<string, string>;
    };
    pkg.dependencies['@dimforge/rapier3d'] = '0.21.0';
    writeFileSync(pkgPath, JSON.stringify(pkg, null, 2), 'utf8');
    expect(
      runDoctor(projectDir, { pnpmVersion: '12.31.0' }).checks.find(
        (c) => c.id === 'rapier-compat',
      )?.status,
    ).toBe('fail');

    // tsconfig.json with "lib": ["ESNext", "DOM"] fails.
    const tsPath = path.join(projectDir, 'tsconfig.json');
    const tsconfig = JSON.parse(readFileSync(tsPath, 'utf8')) as {
      compilerOptions: Record<string, unknown>;
    };
    tsconfig.compilerOptions.lib = ['ESNext', 'DOM'];
    writeFileSync(tsPath, JSON.stringify(tsconfig, null, 2), 'utf8');
    expect(
      runDoctor(projectDir, { pnpmVersion: '12.31.0' }).checks.find((c) => c.id === 'typescript')
        ?.status,
    ).toBe('fail');

    // brought.config.json outDir drift fails.
    const cfgPath = path.join(projectDir, 'brought.config.json');
    const cfg = JSON.parse(readFileSync(cfgPath, 'utf8')) as {
      web: { outDir: string };
      desktop: { distWebDir: string };
    };
    cfg.web.outDir = 'custom-dist';
    writeFileSync(cfgPath, JSON.stringify(cfg, null, 2), 'utf8');
    const driftCheck = runDoctor(projectDir, { pnpmVersion: '12.31.0' }).checks.find(
      (c) => c.id === 'brought-config',
    );
    expect(driftCheck?.status).toBe('fail');
    expect(driftCheck?.summary).toContain('outDir drift');

    // brought.config.json invalid logging / save / liveops sections fail (including maxFileLines / crashLogMaxLines < 100).
    const badSubCfg = JSON.parse(readFileSync(cfgPath, 'utf8')) as Record<string, unknown>;
    badSubCfg.web = { base: './', outDir: 'dist-web' };
    badSubCfg.logging = { level: 'verbose', maxFileLines: 50, crashLogMaxLines: 10 };
    badSubCfg.save = { defaultCompression: 'lzma' };
    badSubCfg.liveops = { syncIntervalMs: 50 };
    writeFileSync(cfgPath, JSON.stringify(badSubCfg, null, 2), 'utf8');
    const badSubCheck = runDoctor(projectDir, { pnpmVersion: '12.31.0' }).checks.find(
      (c) => c.id === 'brought-config',
    );
    expect(badSubCheck?.status).toBe('fail');
    expect(badSubCheck?.summary).toContain('logging.level');
    expect(badSubCheck?.summary).toContain('logging.maxFileLines');
    expect(badSubCheck?.summary).toContain('logging.crashLogMaxLines');
    expect(badSubCheck?.summary).toContain('save.defaultCompression');
    expect(badSubCheck?.summary).toContain('liveops.syncIntervalMs');

    // Skills linked inside .claude/skills/ are accepted alongside .agents/skills/.
    const claudeProject = scaffoldHealthyProject();
    const expected = resolveExpectedSkills(claudeProject);
    const claudeSkillsDir = path.join(claudeProject, '.claude', 'skills');
    mkdirSync(claudeSkillsDir, { recursive: true });
    for (const spec of expected) {
      if (spec.sourceDir) {
        symlinkSync(
          spec.sourceDir,
          path.join(claudeSkillsDir, spec.name),
          process.platform === 'win32' ? 'junction' : 'dir',
        );
      }
    }
    const skillsCheck = runDoctor(claudeProject, { pnpmVersion: '12.31.0' }).checks.find(
      (c) => c.id === 'agent-skills',
    );
    expect(skillsCheck?.status).toBe('pass');
  });
});
