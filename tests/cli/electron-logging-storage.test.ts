import { existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createElectronLogManager,
  createRotatingLineFileLogWriter,
  createUserDataStorageManager,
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
  it('sanitizes CR/LF to single lines and truncates safely at UTF-8 boundaries', () => {
    expect(sanitizeSingleLogLine('hello\r\nworld\nline3\0')).toBe('hello world line3');
    const emojiLine = '🚀'.repeat(40);
    const truncated = sanitizeSingleLogLine(emojiLine, 70);
    expect(Buffer.byteLength(truncated, 'utf8')).toBeLessThanOrEqual(70);
    expect(truncated.endsWith('…')).toBe(true);
    // Verify valid UTF-8 (no lone surrogate replacement chars).
    expect(truncated.includes('\uFFFD')).toBe(false);
  });

  it('enforces FIFO rolling line cap with amortized compaction, flush trim, and restart persistence', () => {
    const dir = makeTempDir('brought-log-writer-');
    const logPath = path.join(dir, 'engine.log');

    const writer = createRotatingLineFileLogWriter(logPath, {
      maxLines: 20,
      slackLines: 5,
    });

    const batch1 = Array.from({ length: 24 }, (_, i) => `line-${i + 1}`);
    writer.appendLines(batch1);
    // Within slack (24 <= 25), not yet compacted.
    expect(writer.getLineCount()).toBe(24);

    // Exceeding maxLines + slack triggers FIFO compaction to exact maxLines.
    writer.appendLines(['line-25', 'line-26']);
    expect(writer.getLineCount()).toBe(20);
    expect(writer.readTail(20)[0]).toBe('line-7');
    expect(writer.readTail(20)[19]).toBe('line-26');

    // Add 3 more (within slack), then flush() trims strictly to 20.
    writer.appendLines(['line-27', 'line-28', 'line-29']);
    expect(writer.getLineCount()).toBe(23);
    writer.flush();
    expect(writer.getLineCount()).toBe(20);
    expect(writer.readTail(3)).toEqual(['line-27', 'line-28', 'line-29']);

    // Reopen a new writer on the same file: startup scan preserves cap across restarts.
    const restarted = createRotatingLineFileLogWriter(logPath, {
      maxLines: 20,
      slackLines: 2,
    });
    expect(restarted.getLineCount()).toBe(20);
    restarted.appendLines(['after-restart-1', 'after-restart-2', 'after-restart-3']);
    restarted.close();
    const tail = restarted.readTail(20);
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
    manager.dispose();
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

    // Also verify SaveStorageService.saveSlot/loadSlot works directly against Electron's path jail (`slots/`).
    await desktopStore.saveSlot('quicksave', {
      formatVersion: 1,
      meta: { slotId: 'quicksave', savedAt: '2027-01-01T00:00:00.000Z' },
      snapshot: { stage: 3 },
    });
    const quick = await desktopStore.loadSlot<{ stage: number }>('quicksave');
    expect(quick?.snapshot.stage).toBe(3);
  });
});
