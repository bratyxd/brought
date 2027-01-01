import { execSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { defineGameConfig } from '../../src/core/runtime.js';
import {
  buildMacOsProductionMenuTemplate,
  clampWindowBoundsToDisplays,
  configureWebGpuForElectron,
  createCrashLogger,
  createUserDataStorageManager,
  evaluateBroughtSmokeReport,
  formatCrashError,
  isAllowedExternalUrl,
  loadPersistedWindowState,
  openExternalIfAllowed,
  resolveBroughtGameConfig,
  savePersistedWindowState,
  validateStorageKey,
  type BroughtElectronDisplayLike,
  type BroughtSmokeProbe,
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

describe('userData atomic storage manager', () => {
  it('supports atomic write, .bak rotation, read, list (sorted + prefix), remove, and revealDir', async () => {
    const root = makeTempDir('brought-storage-');
    let openedPath: string | null = null;
    const storage = createUserDataStorageManager(root, {
      openDir: (dirPath) => {
        openedPath = dirPath;
        return true;
      },
    });

    expect(await storage.read('saves/slot-1.json')).toBeNull();
    expect(await storage.list()).toEqual([]);

    await storage.write('saves/slot-1.json', '{"hp":100}');
    await storage.write('saves/slot-2.json', '{"hp":80}');
    await storage.write('settings.json', '{"volume":0.8}');

    expect(await storage.read('saves/slot-1.json')).toBe('{"hp":100}');
    expect(await storage.list()).toEqual([
      'saves/slot-1.json',
      'saves/slot-2.json',
      'settings.json',
    ]);
    expect(await storage.list('saves/')).toEqual(['saves/slot-1.json', 'saves/slot-2.json']);

    // Overwriting rotates the previous payload into .bak while excluding .bak from list().
    await storage.write('saves/slot-1.json', '{"hp":75}');
    expect(await storage.read('saves/slot-1.json')).toBe('{"hp":75}');
    const bakPath = path.join(root, 'saves', 'slot-1.json.bak');
    expect(existsSync(bakPath)).toBe(true);
    expect(readFileSync(bakPath, 'utf8')).toBe('{"hp":100}');

    // No lingering temp files remain after atomic rename.
    const savesEntries = readdirSync(path.join(root, 'saves'));
    expect(savesEntries.some((f) => f.includes('.brought-tmp.'))).toBe(false);
    expect(await storage.list('saves/')).toEqual(['saves/slot-1.json', 'saves/slot-2.json']);

    // Concurrent writes to the same key serialize cleanly without corrupting files.
    await Promise.all([
      storage.write('saves/slot-1.json', '{"seq":1}'),
      storage.write('saves/slot-1.json', '{"seq":2}'),
      storage.write('saves/slot-1.json', '{"seq":3}'),
    ]);
    expect(await storage.read('saves/slot-1.json')).toBe('{"seq":3}');

    // remove() cleans up both main file and .bak, and is idempotent.
    await storage.remove('saves/slot-1.json');
    expect(await storage.read('saves/slot-1.json')).toBeNull();
    expect(existsSync(bakPath)).toBe(false);
    await expect(storage.remove('saves/slot-1.json')).resolves.toBeUndefined();

    // revealDir creates directory and invokes opener.
    expect(await storage.revealDir()).toBe(true);
    expect(openedPath).not.toBeNull();
  });

  it('rejects path traversal, backslashes, drive prefixes, control chars, reserved names, and symlink escapes', async () => {
    const root = makeTempDir('brought-storage-sec-');
    const outsideDir = makeTempDir('brought-storage-outside-');
    writeFileSync(path.join(outsideDir, 'secret.txt'), 'top-secret', 'utf8');

    const storage = createUserDataStorageManager(root);

    const badKeys = [
      '',
      '../escape.json',
      'saves/../../escape.json',
      './settings.json',
      '/abs/path.json',
      'saves/',
      'saves//slot.json',
      'saves\\slot.json',
      'C:/Windows/win.ini',
      'slot:1.json',
      'slot\0.json',
      'slot\n.json',
      'CON',
      'NUL.json',
      'saves/slot.json.bak',
      'saves/slot.tmp',
      'saves/slot.brought-tmp.1',
      'trailing-dot.',
      'trailing-space ',
      ' leading-space',
      'bad*char.json',
      'bad?char.json',
      'bad<char>.json',
      'a'.repeat(241),
    ];

    for (const key of badKeys) {
      expect(() => validateStorageKey(key), `expected invalid key: ${JSON.stringify(key)}`).toThrow();
      await expect(storage.read(key)).rejects.toThrow();
      await expect(storage.write(key, 'x')).rejects.toThrow();
      await expect(storage.remove(key)).rejects.toThrow();
    }

    // Interior spaces and safe printable UTF-8 segments (Bring Unicode parity) are accepted.
    for (const goodKey of ['my slot 1.json', 'slots/日本語_slot', 'slots/café']) {
      expect(validateStorageKey(goodKey)).toBe(goodKey);
      await storage.write(goodKey, '{"ok":true}');
      expect(await storage.read(goodKey)).toBe('{"ok":true}');
    }

    await expect(storage.list('../')).rejects.toThrow();
    await expect(storage.list('a\\b')).rejects.toThrow();

    // Optional symlink escape test (skip if Windows shell restricts file symlinks).
    let symlinkCreated = false;
    try {
      symlinkSync(path.join(outsideDir, 'secret.txt'), path.join(root, 'escape.txt'));
      symlinkCreated = true;
    } catch {
      symlinkCreated = false;
    }
    if (symlinkCreated) {
      await expect(storage.read('escape.txt')).rejects.toThrow(/escapes/i);
    }
  });

  it('handles Windows 8.3 short-path root directories consistently with native realpath', async () => {
    const longRoot = makeTempDir('brought-storage-long-shortpath-');
    let rootToUse = longRoot;
    if (process.platform === 'win32') {
      try {
        const shortRoot = execSync(`for %I in ("${longRoot}") do @echo %~sI`, {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
        }).trim();
        if (shortRoot.length > 0 && existsSync(shortRoot)) {
          rootToUse = shortRoot;
        }
      } catch {
        // Fall back to longRoot if cmd.exe / 8.3 short names are unavailable.
      }
    }

    const storage = createUserDataStorageManager(rootToUse);
    expect(await storage.read('saves/slot-1.json')).toBeNull();
    await storage.write('saves/slot-1.json', '{"hp":100}');
    await storage.write('saves/slot-1.json', '{"hp":90}');
    expect(await storage.read('saves/slot-1.json')).toBe('{"hp":90}');
    expect(await storage.readBackup('saves/slot-1.json')).toBe('{"hp":100}');
    expect(await storage.readWithMeta('saves/slot-1.json')).toEqual({
      data: '{"hp":90}',
      loadedFromBackup: false,
      bytes: 9,
    });
    expect(await storage.list('saves/')).toEqual(['saves/slot-1.json']);
    await storage.remove('saves/slot-1.json');
    expect(await storage.read('saves/slot-1.json')).toBeNull();
  });
});

describe('window state persistence & multi-monitor bounds clamping', () => {
  const primary: BroughtElectronDisplayLike & { readonly primary: true } = {
    id: 1,
    primary: true,
    bounds: { x: 0, y: 0, width: 1920, height: 1080 },
    workArea: { x: 0, y: 0, width: 1920, height: 1040 },
    scaleFactor: 1,
    rotation: 0,
  };
  const external: BroughtElectronDisplayLike & { readonly primary: false } = {
    id: 2,
    primary: false,
    bounds: { x: 1920, y: 0, width: 1920, height: 1080 },
    workArea: { x: 1920, y: 0, width: 1920, height: 1080 },
    scaleFactor: 1,
    rotation: 0,
  };

  it('preserves visible bounds on active display and clamps partial edge overflow', () => {
    const inside = clampWindowBoundsToDisplays(
      { x: 200, y: 120, width: 1280, height: 720 },
      [primary, external],
    );
    expect(inside).toEqual({ x: 200, y: 120, width: 1280, height: 720 });

    const overflowingRight = clampWindowBoundsToDisplays(
      { x: 1500, y: 500, width: 1280, height: 720 },
      [primary],
    );
    expect(overflowingRight).toEqual({ x: 640, y: 320, width: 1280, height: 720 });
  });

  it('recenters window on primary display when saved monitor is disconnected', () => {
    const offscreen = clampWindowBoundsToDisplays(
      { x: 2200, y: 140, width: 1280, height: 720 },
      [primary],
      { minWidth: 640, minHeight: 360 },
    );
    expect(offscreen).toEqual({
      x: Math.floor((1920 - 1280) / 2),
      y: Math.floor((1040 - 720) / 2),
      width: 1280,
      height: 720,
    });

    // Oversized saved window clamps cleanly to workArea dimensions.
    const oversized = clampWindowBoundsToDisplays(
      { x: 4000, y: 0, width: 3840, height: 2160 },
      [primary],
    );
    expect(oversized).toEqual({ x: 0, y: 0, width: 1920, height: 1040 });
  });

  it('atomically saves and loads window-state.json and tolerates corrupt files', () => {
    const dir = makeTempDir('brought-winstate-');
    const statePath = path.join(dir, 'window-state.json');

    expect(loadPersistedWindowState(statePath)).toBeNull();

    const saved = savePersistedWindowState(statePath, {
      mode: 'windowed',
      bounds: { x: 100, y: 80, width: 1280, height: 720 },
    });
    expect(saved).toBe(true);
    expect(loadPersistedWindowState(statePath)).toEqual({
      mode: 'windowed',
      bounds: { x: 100, y: 80, width: 1280, height: 720 },
    });

    writeFileSync(statePath, '{not valid json', 'utf8');
    expect(loadPersistedWindowState(statePath)).toBeNull();
  });
});

describe('production crash logger, macOS menu, openExternal allowlist & smoke verdict', () => {
  it('writes structured NDJSON crash entries and rotates when maxBytes is exceeded', () => {
    const logDir = makeTempDir('brought-crash-');
    let seq = 0;
    const logger = createCrashLogger(logDir, {
      maxBytes: 260,
      maxFiles: 3,
      now: () => `2026-01-01T00:00:0${++seq}.000Z`,
    });

    const formatted = formatCrashError(new Error('GPU process crashed'));
    expect(formatted.message).toBe('GPU process crashed');
    expect(formatted.stack).toContain('GPU process crashed');

    for (let i = 0; i < 6; i++) {
      const line = logger.log({
        kind: 'child-process-gone',
        message: `GPU worker restart #${i} with enough padding to trigger log rotation`,
        details: { type: 'GPU', exitCode: -1, seq: i },
      });
      expect(line).not.toBeNull();
    }

    expect(existsSync(logger.logPath)).toBe(true);
    expect(existsSync(`${logger.logPath}.1`)).toBe(true);
    expect(existsSync(`${logger.logPath}.2`)).toBe(true);
    expect(existsSync(`${logger.logPath}.3`)).toBe(false);

    const activeLines = readFileSync(logger.logPath, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(activeLines.length).toBeGreaterThan(0);
    expect(activeLines[0]!.kind).toBe('child-process-gone');
  });

  it('builds a minimal production macOS menu with Hide/Quit and NO DevTools/Reload/Learn More', () => {
    const template = buildMacOsProductionMenuTemplate('Star Drifter');
    expect(template).toHaveLength(1);
    expect(template[0]!.label).toBe('Star Drifter');

    const serialized = JSON.stringify(template).toLowerCase();
    expect(serialized).toContain('"role":"hide"');
    expect(serialized).toContain('"role":"quit"');
    expect(serialized).not.toContain('reload');
    expect(serialized).not.toContain('devtools');
    expect(serialized).not.toContain('learn more');
  });

  it('strictly allowlists https: and mailto: URLs for openExternal', async () => {
    const allowed = [
      'https://example.com',
      'https://github.com/bratyxd/brought?tab=readme#top',
      'mailto:support@example.com',
      'mailto:hello+bug@game.dev?subject=Bug',
    ];
    const blocked = [
      'http://example.com',
      'file:///etc/passwd',
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'brought://app/index.html',
      'https://user:pass@evil.example.com/',
      'https://example.com/\r\ninjected',
      'mailto:not-an-email',
      'mailto:@broken',
      'mailto:a@b.c@d.e',
      'mailto:a@.com',
      'mailto:a@b.',
      'mailto:a@b..c',
      '',
      'not-a-url',
    ];

    for (const url of allowed) {
      expect(isAllowedExternalUrl(url), `expected allowed: ${url}`).toBe(true);
      let opened: string | null = null;
      const result = await openExternalIfAllowed(url, (u) => {
        opened = u;
      });
      expect(result).toBe(true);
      expect(opened).toBe(url);
    }

    for (const url of blocked) {
      expect(isAllowedExternalUrl(url), `expected blocked: ${url}`).toBe(false);
      let called = false;
      const result = await openExternalIfAllowed(url, () => {
        called = true;
      });
      expect(result).toBe(false);
      expect(called).toBe(false);
    }
  });

  it('enforces strict BROUGHT_SMOKE_MS verdict conditions', () => {
    const healthyProbe: BroughtSmokeProbe = {
      url: 'brought://app/index.html',
      isSecureContext: true,
      hasNavigatorGpu: true,
      hasWebGpuAdapter: true,
      adapterInfo: 'Test GPU',
      hasBroughtDesktop: true,
      desktopPlatform: 'win32',
      windowMode: 'borderless',
      canvasCount: 1,
    };

    expect(evaluateBroughtSmokeReport(healthyProbe, [], { webgpuRequiredOnDesktop: true })).toBe(
      true,
    );

    // Non-empty errors -> fail.
    expect(evaluateBroughtSmokeReport(healthyProbe, ['console.error: boom'])).toBe(false);
    // Missing secure context -> fail.
    expect(evaluateBroughtSmokeReport({ ...healthyProbe, isSecureContext: false }, [])).toBe(false);
    // Missing canvas -> fail.
    expect(evaluateBroughtSmokeReport({ ...healthyProbe, canvasCount: 0 }, [])).toBe(false);
    // Missing desktop bridge -> fail.
    expect(evaluateBroughtSmokeReport({ ...healthyProbe, hasBroughtDesktop: false }, [])).toBe(
      false,
    );
    // Missing navigator.gpu -> fail.
    expect(evaluateBroughtSmokeReport({ ...healthyProbe, hasNavigatorGpu: false }, [])).toBe(false);
    // Missing WebGPU adapter fails ONLY when webgpuRequiredOnDesktop is true.
    expect(
      evaluateBroughtSmokeReport(
        { ...healthyProbe, hasWebGpuAdapter: false },
        [],
        { webgpuRequiredOnDesktop: true },
      ),
    ).toBe(false);
    expect(
      evaluateBroughtSmokeReport(
        { ...healthyProbe, hasWebGpuAdapter: false },
        [],
        { webgpuRequiredOnDesktop: false },
      ),
    ).toBe(true);
  });

  it('keeps resolveBroughtGameConfig identical to defineGameConfig and preserves VSync defaults', () => {
    const input = {
      id: 'star-drifter',
      name: 'Star Drifter',
      targetFps: 120,
      renderer: {
        preference: ['canvas' as never, 'webgpu', 'webgl', 'webgpu'] as const,
      },
      desktop: {
        scheme: 'MyGame:',
        crossOriginIsolated: true,
        backgroundThrottling: false,
      },
      web: {
        base: '/play/',
        outDir: 'dist-web',
      },
    };

    expect(resolveBroughtGameConfig(input)).toEqual(defineGameConfig(input));

    // Verify configureWebGpuForElectron never disables VSync by default.
    const switches: Array<[string, string | undefined]> = [];
    const mockApp = {
      disableDomainBlockingFor3DAPIs() {},
      commandLine: {
        appendSwitch(name: string, value?: string) {
          switches.push([name, value]);
        },
        getSwitchValue() {
          return '';
        },
      },
    } as unknown as Parameters<typeof configureWebGpuForElectron>[0];

    configureWebGpuForElectron(mockApp, {}, 'win32');
    const switchNames = switches.map(([name]) => name);
    expect(switchNames).not.toContain('disable-gpu-vsync');
    expect(switchNames).not.toContain('disable-frame-rate-limit');
  });
});
