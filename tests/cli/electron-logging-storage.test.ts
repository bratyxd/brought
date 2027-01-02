import { existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { defineGameConfig } from '../../src/core/runtime.js';
import {
  BROUGHT_IPC_CHANNELS,
  createElectronLogManager,
  createRotatingLineFileLogWriter,
  createUserDataStorageManager,
  isAllowedExternalUrl,
  loadBroughtGameConfig,
  resolveBroughtGameConfig,
  resolveUserDataStorageRoot,
  sanitizeSingleLogLine,
} from '../../src/electron/index.js';
import {
  createBroughtLogger,
  createDesktopIpcSink,
  exportDiagnosticBundle,
  saveDiagnosticBundleToDesktop,
} from '../../src/logging/index.js';
import {
  createDesktopBackupSaveStore,
  createUnifiedSaveSystem,
} from '../../src/save/index.js';
import {
  createMockSteamBridge,
  createSteamCloudSaveStore,
} from '../../src/steam/index.js';
import type { BroughtDesktopStorageBridge } from '../../src/shared/types.js';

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

describe('Electron Bring-style rotating line-capped logger (src/electron/logging.ts)', () => {
  it('sanitizes CR/LF and Unicode line separators (U+2028/U+2029) to single lines and truncates safely at UTF-8 boundaries', () => {
    expect(sanitizeSingleLogLine('hello\r\nworld\nline3\u2028line4\u2029line5\0')).toBe(
      'hello world line3 line4 line5',
    );
    const emojiLine = '🚀'.repeat(40);
    const truncated = sanitizeSingleLogLine(emojiLine, 70);
    expect(Buffer.byteLength(truncated, 'utf8')).toBeLessThanOrEqual(70);
    expect(truncated.endsWith('…')).toBe(true);
    // Verify valid UTF-8 (no lone surrogate replacement chars).
    expect(truncated.includes('\uFFFD')).toBe(false);
  });

  it('enforces async FIFO rolling line cap with amortized compaction, flush trim, restart persistence, and zero Atomics.wait', async () => {
    // Source-level verification: src/electron/logging.ts must not use Atomics.wait or SharedArrayBuffer.
    const loggingSrc = readFileSync(
      path.resolve('src/electron/logging.ts'),
      'utf8',
    )
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '');
    expect(loggingSrc).not.toMatch(/\bAtomics\.wait\b/);
    expect(loggingSrc).not.toMatch(/\bSharedArrayBuffer\b/);

    const dir = makeTempDir('brought-log-writer-');
    const logPath = path.join(dir, 'engine.log');

    const writer = createRotatingLineFileLogWriter(logPath, {
      maxLines: 20,
      slackLines: 5,
    });

    const batch1 = Array.from({ length: 24 }, (_, i) => `line-${i + 1}`);
    await writer.appendLines(batch1);
    // Within slack (24 <= 25), not yet compacted.
    expect(await writer.getLineCount()).toBe(24);

    // Exceeding maxLines + slack triggers FIFO compaction to exact maxLines.
    await writer.appendLines(['line-25', 'line-26']);
    expect(await writer.getLineCount()).toBe(20);
    const tailAfterCompact = await writer.readTail(20);
    expect(tailAfterCompact[0]).toBe('line-7');
    expect(tailAfterCompact[19]).toBe('line-26');

    // Concurrent unawaited appends serialize strictly in FIFO order.
    await Promise.all([
      writer.appendLines(['line-27']),
      writer.appendLines(['line-28']),
      writer.appendLines(['line-29']),
    ]);
    expect(await writer.getLineCount()).toBe(23);
    await writer.flush();
    expect(await writer.getLineCount()).toBe(20);
    expect(await writer.readTail(3)).toEqual(['line-27', 'line-28', 'line-29']);

    // Reopen a new writer on the same file: startup scan preserves cap across restarts.
    const restarted = createRotatingLineFileLogWriter(logPath, {
      maxLines: 20,
      slackLines: 2,
    });
    expect(await restarted.getLineCount()).toBe(20);
    await restarted.appendLines(['after-restart-1', 'after-restart-2', 'after-restart-3']);
    await restarted.close();
    const tail = await restarted.readTail(20);
    expect(tail).toHaveLength(20);
    expect(tail[0]).toBe('line-13');
    expect(tail[19]).toBe('after-restart-3');
  });

  it('wires ElectronLogManager with brought/logging desktop sink, diagnostic bundles, and path jailing', async () => {
    const userDataDir = makeTempDir('brought-log-mgr-');
    const openedDirs: string[] = [];
    const manager = createElectronLogManager(userDataDir, {
      engineMaxLines: 50,
      crashMaxLines: 20,
      openDir: (dirPath) => {
        openedDirs.push(dirPath);
        return true;
      },
    });

    const logger = createBroughtLogger({
      level: 'info',
      sinks: [
        createDesktopIpcSink({
          desktopBridge: { logs: manager },
          batchSize: 2,
          flushIntervalMs: 0,
        }),
      ],
    });

    logger.info('Boot sequence complete', { phase: 'init' });
    logger.warn('Shader cache cold', { backend: 'webgpu' });
    logger.error('Simulated subsystem fault', { token: 'secret-token-xyz' });
    await logger.flush();

    const engineTail = await manager.readTail('engine.log', 10);
    expect(engineTail).toHaveLength(3);
    expect(engineTail[0]).toContain('Boot sequence complete');
    expect(engineTail[2]).toContain('Simulated subsystem fault');

    // Diagnostic bundle export + write into userData/diagnostics/ + revealDir.
    const bundle = await exportDiagnosticBundle({
      game: { id: 'test-game', name: 'Test Game', version: '1.0.0' },
      logger,
      desktopBridge: { isDesktop: true, platform: 'win32', logs: manager },
      userNote: 'Hit a glitch in C:\\Users\\alice\\AppData\\save.json',
    });
    expect(bundle.logs.desktopEngineLogTail?.length).toBe(3);
    expect(bundle.userNote).not.toContain('alice');

    const saved = await saveDiagnosticBundleToDesktop(
      bundle,
      { isDesktop: true, logs: manager },
      { reveal: true },
    );
    expect(saved.ok).toBe(true);
    if (saved.ok) {
      expect(existsSync(saved.path)).toBe(true);
      expect(saved.revealed).toBe(true);
      expect(JSON.parse(readFileSync(saved.path, 'utf8')).bundleId).toBe(bundle.bundleId);
    }

    expect(await manager.revealDir('logs')).toBe(true);
    expect(openedDirs.length).toBe(2);

    // Path traversal attempts must be rejected cleanly.
    await expect(manager.readTail('../secret.log', 10)).rejects.toThrow();
    await expect(manager.readTail('notes.txt', 10)).rejects.toThrow();
    await expect(manager.writeDiagnosticBundle('../escape.json', '{}')).rejects.toThrow();
    await expect(manager.writeDiagnosticBundle('bad.exe', '{}')).rejects.toThrow();

    await logger.dispose();
    await manager.dispose();
  });

  it('enforces single-owner crash.log FIFO cap via recordCrash and supports read-only crash tail when externally managed', async () => {
    const userDataDir = makeTempDir('brought-crash-single-owner-');
    let seq = 0;
    const manager = createElectronLogManager(userDataDir, {
      crashMaxLines: 5,
      now: () => `2027-01-01T00:00:${String(++seq).padStart(2, '0')}.000Z`,
    });

    // Interleave recordCrash, readTail, and flush: single owner strictly enforces crashMaxLines=5.
    for (let i = 1; i <= 12; i++) {
      const written = manager.recordCrash({
        kind: 'render-process-gone',
        message: `crash #${i}\u2028line2`,
        details: { seq: i },
      });
      expect(written).not.toBeNull();
      if (i === 4 || i === 8) {
        await manager.readTail('crash.log', 20);
        await manager.flush();
      }
    }

    const tail = await manager.readTail('crash.log', 20);
    expect(tail).toHaveLength(5);
    const parsed = tail.map((line) => JSON.parse(line) as { details: { seq: number } });
    expect(parsed.map((p) => p.details.seq)).toEqual([8, 9, 10, 11, 12]);
    await manager.dispose();

    // Reopening preserves the exact cap across restarts without clobbering.
    const reopened = createElectronLogManager(userDataDir, { crashMaxLines: 5 });
    reopened.recordCrash({ kind: 'uncaughtException', message: 'crash #13', details: { seq: 13 } });
    const afterRestart = await reopened.readTail('crash.log', 20);
    expect(afterRestart).toHaveLength(5);
    expect((JSON.parse(afterRestart[4]!) as { details: { seq: number } }).details.seq).toBe(13);
    await reopened.dispose();

    // When manageCrashLog: false, readTail/flush/dispose never compact or overwrite external crash.log.
    const extDir = makeTempDir('brought-crash-external-');
    const extLogsDir = path.join(extDir, 'logs');
    const extCrashPath = path.join(extLogsDir, 'crash.log');
    const extManager = createElectronLogManager(extDir, {
      crashMaxLines: 2,
      manageCrashLog: false,
    });
    await extManager.append([
      {
        timestampMs: 1_700_000_000_000,
        level: 'info',
        category: 'boot',
        message: 'boot line',
        formatted: '[INFO] [boot] boot line',
      },
    ]);
    writeFileSync(extCrashPath, 'c1\nc2\nc3\nc4\n', 'utf8');
    expect(await extManager.readTail('crash.log', 10)).toEqual(['c1', 'c2', 'c3', 'c4']);
    await extManager.flush();
    await extManager.dispose();
    expect(readFileSync(extCrashPath, 'utf8')).toBe('c1\nc2\nc3\nc4\n');
  });
});

describe('Zero-Base64 binary Electron storage (readBytes/readBackupBytes/writeBytes) & Steam Cloud write-through', () => {
  it('stores raw binary BSAV bytes on disk (zero BSAV_B64: bloat), rotates binary .bak cleanly, reads legacy BSAV_B64:, and mirrors raw bytes from Steam Cloud', async () => {
    const storageRoot = makeTempDir('brought-storage-binary-');
    const storageManager = createUserDataStorageManager(storageRoot);

    // 1. Direct binary round-trip with arbitrary non-UTF-8 byte values (including NUL & gzip magic).
    const rawV1 = new Uint8Array([0x1f, 0x8b, 0x08, 0x00, 0xff, 0xfe, 0x00, 0x42, 0x99]);
    const rawV2 = new Uint8Array([0x42, 0x53, 0x41, 0x56, 0x01, 0x00, 0xde, 0xad, 0xbe, 0xef]);

    expect(await storageManager.readBytes('bin/world.dat')).toBeNull();
    expect(await storageManager.readBackupBytes('bin/world.dat')).toBeNull();

    await storageManager.writeBytes('bin/world.dat', rawV1);
    expect(await storageManager.readBytes('bin/world.dat')).toEqual(rawV1);
    expect(await storageManager.readBackupBytes('bin/world.dat')).toBeNull();

    // Second write rotates rawV1 into binary .bak atomically.
    await storageManager.writeBytes('bin/world.dat', rawV2);
    expect(await storageManager.readBytes('bin/world.dat')).toEqual(rawV2);
    expect(await storageManager.readBackupBytes('bin/world.dat')).toEqual(rawV1);

    // Traversal rejection on binary endpoints.
    await expect(storageManager.readBytes('../escape.bin')).rejects.toThrow();
    await expect(storageManager.readBackupBytes('../escape.bin')).rejects.toThrow();
    await expect(storageManager.writeBytes('../escape.bin', rawV1)).rejects.toThrow();

    // 2. UnifiedSaveSystem over Electron storage writes raw BSAV magic (NOT BSAV_B64:) and recovers gzipped binary .bak!
    const desktopStore = createDesktopBackupSaveStore(storageManager);
    const saveSystem = createUnifiedSaveSystem({
      store: desktopStore,
      defaultCompression: 'gzip',
    });

    expect((await saveSystem.saveEnvelope('hero.bsav', { level: 1, hp: 50 })).ok).toBe(true);
    expect((await saveSystem.saveEnvelope('hero.bsav', { level: 2, hp: 99 })).ok).toBe(true);

    const diskBytes = readFileSync(path.join(storageRoot, 'hero.bsav'));
    // Must begin with raw ASCII "BSAV" (0x42 0x53 0x41 0x56), NOT "BSAV_B64:"!
    expect(diskBytes.subarray(0, 4).toString('ascii')).toBe('BSAV');
    expect(diskBytes.subarray(0, 9).toString('ascii')).not.toBe('BSAV_B64:');

    const bakBytes = readFileSync(path.join(storageRoot, 'hero.bsav.bak'));
    expect(bakBytes.subarray(0, 4).toString('ascii')).toBe('BSAV');

    // Corrupt primary with invalid binary bytes -> lossless recovery from binary gzipped .bak!
    writeFileSync(path.join(storageRoot, 'hero.bsav'), Buffer.from([0x00, 0xff, 0x13, 0x37]));
    const recovered = await saveSystem.loadEnvelope<{ level: number; hp: number }>('hero.bsav');
    expect(recovered.ok).toBe(true);
    if (recovered.ok) {
      expect(recovered.loadedFromBackup).toBe(true);
      expect(recovered.data.snapshot).toEqual({ level: 1, hp: 50 });
    }

    // 3. Backward-compatibility: legacy BSAV_B64: files written by Brought 0.2.2 still read cleanly via readBytes!
    await storageManager.write('legacy-b64.bin', 'BSAV_B64:AQIDBA==');
    expect(await desktopStore.readBytes('legacy-b64.bin')).toEqual(new Uint8Array([1, 2, 3, 4]));

    // 4. Steam Cloud writeThroughLocal mirrors raw binary BSAV bytes directly to Electron disk (no double Base64!).
    const mockSteam = createMockSteamBridge({ cloudEnabled: true });
    const steamStore = createSteamCloudSaveStore({
      bridge: mockSteam,
      fallback: desktopStore,
      prefix: 'saves/',
      writeThroughLocal: true,
    });
    const steamSaves = createUnifiedSaveSystem({
      store: steamStore,
      defaultCompression: 'gzip',
    });
    expect((await steamSaves.saveEnvelope('cloud-slot.bsav', { gold: 777 })).ok).toBe(true);
    // Steam Cloud stores BSAV_B64: (UTF-8 IPC), while Electron local fallback stores raw binary BSAV!
    expect(mockSteam.getCloudFilesSnapshot()['saves/cloud-slot.bsav']?.startsWith('BSAV_B64:')).toBe(true);
    const localMirrored = readFileSync(path.join(storageRoot, 'cloud-slot.bsav'));
    expect(localMirrored.subarray(0, 4).toString('ascii')).toBe('BSAV');
    expect(localMirrored.subarray(0, 9).toString('ascii')).not.toBe('BSAV_B64:');

    // 5. Custom string-only desktop mock (no readBytes/writeBytes) still falls back cleanly.
    const stringDisk = new Map<string, string>();
    const stringOnlyBridge: BroughtDesktopStorageBridge = {
      read: async (k) => stringDisk.get(k) ?? null,
      write: async (k, v) => {
        stringDisk.set(k, v);
      },
      remove: async (k) => {
        stringDisk.delete(k);
      },
      list: async () => [...stringDisk.keys()],
      revealDir: async () => false,
    };
    const fallbackStore = createDesktopBackupSaveStore(stringOnlyBridge);
    await fallbackStore.writeBytesWithBackup('str.bin', new Uint8Array([9, 8, 7]));
    expect(stringDisk.get('str.bin')?.startsWith('BSAV_B64:')).toBe(true);
    expect(await fallbackStore.readBytes('str.bin')).toEqual(new Uint8Array([9, 8, 7]));

    // IPC channels include binary readBytes/writeBytes endpoints.
    expect(BROUGHT_IPC_CHANNELS.storageReadBytes).toBe('brought:storage:readBytes');
    expect(BROUGHT_IPC_CHANNELS.storageWriteBytes).toBe('brought:storage:writeBytes');
  });
});

describe('Electron storage readWithMeta, readBackup & brought/save end-to-end recovery', () => {
  it('returns readWithMeta primary bytes, falls back to .bak when primary is missing, and rejects traversal', async () => {
    const storageRoot = makeTempDir('brought-storage-meta-');
    const manager = createUserDataStorageManager(storageRoot);

    const missing = await manager.readWithMeta('profile.json');
    expect(missing).toEqual({ data: null, loadedFromBackup: false, bytes: 0 });
    expect(await manager.readBackup('profile.json')).toBeNull();

    await manager.write('profile.json', '{"v":1}');
    const v1 = await manager.readWithMeta('profile.json');
    expect(v1).toEqual({ data: '{"v":1}', loadedFromBackup: false, bytes: 7 });

    // Second write rotates v1 into .bak.
    await manager.write('profile.json', '{"v":2,"ok":true}');
    const v2 = await manager.readWithMeta('profile.json');
    expect(v2).toEqual({
      data: '{"v":2,"ok":true}',
      loadedFromBackup: false,
      bytes: Buffer.byteLength('{"v":2,"ok":true}', 'utf8'),
    });
    expect(await manager.readBackup('profile.json')).toBe('{"v":1}');

    // Delete primary file directly -> readWithMeta automatically recovers from .bak!
    unlinkSync(path.join(storageRoot, 'profile.json'));
    const recovered = await manager.readWithMeta('profile.json');
    expect(recovered).toEqual({ data: '{"v":1}', loadedFromBackup: true, bytes: 7 });

    await expect(manager.readWithMeta('../escape.json')).rejects.toThrow();
    await expect(manager.readBackup('../escape.json')).rejects.toThrow();
  });

  it('recovers corrupt primary save from Electron native .bak via brought/save createUnifiedSaveSystem', async () => {
    const storageRoot = makeTempDir('brought-save-electron-e2e-');
    const storageManager = createUserDataStorageManager(storageRoot);
    const desktopStore = createDesktopBackupSaveStore(storageManager);
    const saveSystem = createUnifiedSaveSystem({ store: desktopStore });

    // Save twice so Electron's atomic fsync rotation populates `.bak` with v1 and primary with v2.
    const w1 = await saveSystem.saveEnvelope('slot-1', { hp: 50, level: 1 }, { schemaVersion: 1 });
    expect(w1.ok).toBe(true);
    const w2 = await saveSystem.saveEnvelope('slot-1', { hp: 100, level: 2 }, { schemaVersion: 1 });
    expect(w2.ok).toBe(true);

    // Corrupt the primary file on disk while keeping Electron's `.bak` intact.
    const keys = await storageManager.list();
    expect(keys.length).toBe(1);
    const primaryDiskPath = path.join(storageRoot, ...keys[0]!.split('/'));
    writeFileSync(primaryDiskPath, 'CORRUPTED_PRIMARY_PAYLOAD', 'utf8');

    const loaded = await saveSystem.loadEnvelope<{ hp: number; level: number }>('slot-1');
    expect(loaded.ok).toBe(true);
    if (loaded.ok) {
      expect(loaded.loadedFromBackup).toBe(true);
      expect(loaded.data.snapshot).toEqual({ hp: 50, level: 1 });
    }
    expect(saveSystem.getStats().totalBackupRecoveries).toBe(1);

    // Also verify SaveStorageService.saveSlot/loadSlot/hasSlot works directly against Electron's path jail (`slots/`).
    expect(await desktopStore.hasSlot('does-not-exist')).toBe(false);
    expect(await desktopStore.loadSlot('does-not-exist')).toBeNull();

    await desktopStore.saveSlot('quicksave', {
      formatVersion: 1,
      meta: { slotId: 'quicksave', savedAt: '2027-01-01T00:00:00.000Z' },
      snapshot: { stage: 3 },
    });
    await desktopStore.saveSlot('quicksave', {
      formatVersion: 1,
      meta: { slotId: 'quicksave', savedAt: '2027-01-01T00:01:00.000Z' },
      snapshot: { stage: 4 },
    });
    expect(await desktopStore.hasSlot('quicksave')).toBe(true);
    const quick = await desktopStore.loadSlot<{ stage: number }>('quicksave');
    expect(quick?.snapshot.stage).toBe(4);

    // Corrupt primary slot file on disk -> desktopStore.loadSlot recovers from Electron's native `.bak` without throwing!
    const quickPrimaryPath = path.join(storageRoot, 'slots', 'quicksave');
    writeFileSync(quickPrimaryPath, '{CORRUPT_SLOT_JSON', 'utf8');
    const recoveredQuick = await desktopStore.loadSlot<{ stage: number }>('quicksave');
    expect(recoveredQuick?.snapshot.stage).toBe(3);

    // Delete primary slot file -> desktopStore.hasSlot still sees native `.bak` without throwing!
    unlinkSync(quickPrimaryPath);
    expect(await desktopStore.hasSlot('quicksave')).toBe(true);
    expect((await desktopStore.loadSlot<{ stage: number }>('quicksave'))?.snapshot.stage).toBe(3);
  });

  it('round-trips non-ASCII, space-containing, and .bak/.tmp/.brought-tmp keys end-to-end on Electron storage', async () => {
    const storageRoot = makeTempDir('brought-save-electron-unicode-');
    const storageManager = createUserDataStorageManager(storageRoot);
    const desktopStore = createDesktopBackupSaveStore(storageManager);
    const saveSystem = createUnifiedSaveSystem({ store: desktopStore });

    const trickyKeys = [
      '日本語_slot',
      'café',
      'my slot 1',
      'my.bak',
      'notes.tmp',
      'foo.brought-tmp.1',
    ];

    for (let i = 0; i < trickyKeys.length; i++) {
      const key = trickyKeys[i]!;
      const wrote = await saveSystem.saveEnvelope(key, { index: i, label: key });
      expect(wrote.ok, `saveEnvelope failed for ${key}`).toBe(true);
      expect(await saveSystem.hasSlot(key)).toBe(true);

      const loaded = await saveSystem.loadEnvelope<{ index: number; label: string }>(key);
      expect(loaded.ok, `loadEnvelope failed for ${key}`).toBe(true);
      if (loaded.ok) {
        expect(loaded.data.snapshot).toEqual({ index: i, label: key });
      }
    }

    const listedSlots = await saveSystem.listSlots();
    expect(listedSlots).toHaveLength(trickyKeys.length);

    // Also verify SaveStorageService slot methods with tricky keys.
    for (const key of trickyKeys) {
      await desktopStore.saveSlot(key, {
        formatVersion: 1,
        meta: { slotId: key, savedAt: '2027-01-01T00:00:00.000Z' },
        snapshot: { key },
      });
      expect(await desktopStore.hasSlot(key)).toBe(true);
      expect((await desktopStore.loadSlot<{ key: string }>(key))?.snapshot.key).toBe(key);
    }
  });

  it('preserves logging/save/steam and scheme:// identically across core and electron config resolvers, isolates Steam-ID storage, and tightens mailto validation', async () => {
    const fullConfig = {
      id: 'steam-game',
      name: 'Steam Game',
      desktop: {
        scheme: 'MyGame://',
      },
      steam: {
        enabled: true,
        appId: 480,
        restartAppIfNecessary: true,
        cloudSaves: true,
        steamIdScopedStorage: true,
        overlaySafe: true,
      },
      logging: {
        level: 'debug' as const,
        maxEntries: 5000,
        maxFileLines: 20000,
        crashLogMaxLines: 1500,
        redact: true,
      },
      save: {
        namespace: 'steam-custom',
        defaultCompression: 'deflate' as const,
        maxUncompressedBytes: 8 * 1024 * 1024,
        backupOnWrite: true,
      },
    };

    const coreResolved = defineGameConfig(fullConfig);
    const electronResolved = resolveBroughtGameConfig(fullConfig);
    expect(electronResolved).toEqual(coreResolved);
    expect(electronResolved.desktop.scheme).toBe('mygame');
    expect(electronResolved.steam).toEqual(fullConfig.steam);
    expect(electronResolved.logging).toEqual(fullConfig.logging);
    expect(electronResolved.save).toEqual(fullConfig.save);

    // Also verify loadBroughtGameConfig reads and preserves logging/save/steam from disk.
    const cfgDir = makeTempDir('brought-cfg-steam-');
    writeFileSync(path.join(cfgDir, 'brought.config.json'), JSON.stringify(fullConfig), 'utf8');
    const loadedFromDisk = loadBroughtGameConfig(cfgDir);
    expect(loadedFromDisk.steam).toEqual(fullConfig.steam);
    expect(loadedFromDisk.logging).toEqual(fullConfig.logging);
    expect(loadedFromDisk.save).toEqual(fullConfig.save);
    expect(loadedFromDisk.desktop.scheme).toBe('mygame');

    // Steam IPC channels are present while removed TUIO/hub channels are gone.
    const channelValues = Object.values(BROUGHT_IPC_CHANNELS);
    expect(channelValues).toContain('brought:steam:is-available');
    expect(channelValues).toContain('brought:steam:cloud-write-file');
    expect(channelValues.some((c) => c.includes('tuio') || c.includes('hub'))).toBe(false);

    // Steam-ID-scoped userData storage isolates two Steam accounts cleanly on disk.
    const userDataDir = makeTempDir('brought-steam-scoped-');
    const accountARoot = resolveUserDataStorageRoot(userDataDir, {
      steamId: '76561198000000001',
      steamIdScopedStorage: true,
    });
    const accountBRoot = resolveUserDataStorageRoot(userDataDir, {
      steamId: '76561198000000002',
      steamIdScopedStorage: true,
    });
    expect(accountARoot).not.toBe(accountBRoot);
    const storeA = createUserDataStorageManager(accountARoot);
    const storeB = createUserDataStorageManager(accountBRoot);
    await storeA.write('profile.json', '{"user":"A"}');
    await storeB.write('profile.json', '{"user":"B"}');
    expect(await storeA.read('profile.json')).toBe('{"user":"A"}');
    expect(await storeB.read('profile.json')).toBe('{"user":"B"}');

    // Tightened mailto: URL validation rejects malformed recipients.
    expect(isAllowedExternalUrl('mailto:support@example.com')).toBe(true);
    expect(isAllowedExternalUrl('mailto:a@b.c@d.e')).toBe(false);
    expect(isAllowedExternalUrl('mailto:a@.com')).toBe(false);
    expect(isAllowedExternalUrl('mailto:a@b.')).toBe(false);
    expect(isAllowedExternalUrl('mailto:a@b..c')).toBe(false);
    expect(isAllowedExternalUrl('mailto:a@-bad.com')).toBe(false);
  });
});
