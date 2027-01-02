import vm from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

import {
  BroughtDiagnosticBundleSchema,
  LOG_WORKER_SCRIPT,
  createBroughtLogger,
  createDesktopIpcSink,
  createMemorySink,
  createWorkerLogFormatter,
  exportDiagnosticBundle,
  formatAndRedactLogEntrySync,
  type BroughtDesktopBridgeWithLogs,
  type BroughtDesktopLogEntry,
  type LogWorkerFactory,
  type LogWorkerLike,
} from '../../src/logging/index';

interface LogWorkerHarnessMetrics {
  createdCount: number;
  terminatedCount: number;
  postMessageCount: number;
}

/**
 * Executes the REAL `LOG_WORKER_SCRIPT` inline source inside an isolated async
 * in-process worker harness for deterministic Vitest verification.
 */
function createRealScriptLogWorkerFactory(): {
  readonly factory: LogWorkerFactory;
  readonly metrics: LogWorkerHarnessMetrics;
} {
  const metrics: LogWorkerHarnessMetrics = {
    createdCount: 0,
    terminatedCount: 0,
    postMessageCount: 0,
  };

  const factory: LogWorkerFactory = () => {
    metrics.createdCount += 1;
    let terminated = false;

    const workerSelf: {
      onmessage: ((event: { readonly data: unknown }) => void) | null;
      postMessage: (data: unknown) => void;
    } = {
      onmessage: null,
      postMessage(data: unknown) {
        if (terminated) {
          return;
        }
        queueMicrotask(() => {
          if (!terminated && hostHandle.onmessage !== null) {
            hostHandle.onmessage({ data });
          }
        });
      },
    };

    // Execute the exact inline worker script body in an isolated Web Worker-like VM realm.
    vm.runInNewContext(LOG_WORKER_SCRIPT, {
      self: workerSelf,
      TextEncoder,
      TextDecoder,
      Uint8Array,
      ArrayBuffer,
      DataView,
    });

    const hostHandle: LogWorkerLike = {
      onmessage: null,
      onerror: null,
      postMessage(message: unknown) {
        if (terminated) {
          throw new Error('Log worker terminated');
        }
        metrics.postMessageCount += 1;
        queueMicrotask(() => {
          if (!terminated && workerSelf.onmessage !== null) {
            workerSelf.onmessage({ data: message });
          }
        });
      },
      terminate() {
        if (!terminated) {
          terminated = true;
          metrics.terminatedCount += 1;
        }
      },
    };

    return hostHandle;
  };

  return { factory, metrics };
}

describe('brought/logging background Web Worker offload (src/logging/worker.ts) & IPC sink batching', () => {
  it('executes the real LOG_WORKER_SCRIPT off-thread with exact formatting & redaction parity', async () => {
    const { factory, metrics } = createRealScriptLogWorkerFactory();
    const formatter = createWorkerLogFormatter({ workerFactory: factory });
    expect(formatter.isUsingWorker).toBe(true);

    const fixedMs = Date.UTC(2027, 5, 1, 12, 34, 56, 789);
    const input = {
      seq: 1,
      timestampMs: fixedMs,
      timestampIso: new Date(fixedMs).toISOString(),
      level: 'info' as const,
      category: 'netcode',
      message:
        'Loaded C:\\Users\\John Doe\\save.json for alice@example.com with Bearer secret_token_12345',
      data: {
        apiKey: 'sk_live_999',
        nestedPath: '/Users/Mary Jane/Library/game.log',
        step: 42,
      },
    };
    const formatOpts = {
      maxLineBytes: 4096,
      useUtc: true,
      padLevel: true,
      redactOptions: {},
    };

    const workerOut = await formatter.formatAndRedactBatch([input], formatOpts);
    const syncOut = formatAndRedactLogEntrySync(input, formatOpts);

    expect(workerOut).toHaveLength(1);
    expect(workerOut[0]).toEqual(syncOut);
    expect(workerOut[0]!.formatted).not.toContain('John');
    expect(workerOut[0]!.formatted).not.toContain('Doe');
    expect(workerOut[0]!.formatted).not.toContain('alice@example.com');
    expect(workerOut[0]!.formatted).not.toContain('secret_token_12345');
    expect(workerOut[0]!.formatted).not.toContain('sk_live_999');
    expect(workerOut[0]!.formatted).not.toContain('Mary');
    expect(workerOut[0]!.formatted).toContain('<USER_HOME>/');
    expect(workerOut[0]!.formatted).toContain('[REDACTED]');
    expect(metrics.postMessageCount).toBe(1);

    formatter.dispose();
    expect(formatter.isUsingWorker).toBe(false);
    expect(metrics.terminatedCount).toBe(1);
  });

  it('offloads non-urgent logger entries to worker, keeps error/fatal crash-safe sync, and never drops logs on dispose()', async () => {
    const { factory, metrics } = createRealScriptLogWorkerFactory();
    const memSink = createMemorySink();
    let nowMs = Date.UTC(2027, 6, 1, 0, 0, 0, 0);

    const logger = createBroughtLogger({
      level: 'debug',
      redact: true,
      now: () => (nowMs += 10),
      sinks: [memSink],
      worker: { workerFactory: factory },
    });

    expect(logger.isUsingWorker).toBe(true);

    // Non-urgent logs queue for the background worker.
    logger.debug('frame step', () => ({ entities: 12 }));
    logger.info('connected', { token: 'super-secret-token', host: 'eu-west' });
    logger.warn('high ping', { rttMs: 180 });
    expect(logger.getStats().totalLogged).toBe(3);

    await logger.flush();

    expect(metrics.postMessageCount).toBeGreaterThanOrEqual(1);
    const afterFlush = logger.getEntries();
    expect(afterFlush.map((e) => e.seq)).toEqual([1, 2, 3]);
    expect(afterFlush[1]!.formatted).not.toContain('super-secret-token');
    expect(afterFlush[1]!.data).toEqual({ token: '[REDACTED]', host: 'eu-west' });
    expect(memSink.getRecords()).toHaveLength(3);

    // Urgent error/fatal entries MUST be emitted synchronously immediately (crash-safe)!
    logger.fatal('GPU device lost', { code: 'DXGI_ERROR_DEVICE_REMOVED' });
    expect(logger.getEntries().at(-1)?.level).toBe('fatal');
    expect(memSink.getRecords().at(-1)?.level).toBe('fatal');

    // Logging right before dispose() must NEVER drop queued entries!
    logger.info('shutdown-1');
    logger.info('shutdown-2');
    await logger.dispose();

    expect(logger.getEntries().map((e) => e.message)).toEqual([
      'frame step',
      'connected',
      'high ping',
      'GPU device lost',
      'shutdown-1',
      'shutdown-2',
    ]);
    expect(memSink.getRecords()).toHaveLength(6);
    expect(metrics.terminatedCount).toBe(1);
  });

  it('offloads exportDiagnosticBundle redaction into the background worker and falls back cleanly in Node/CSP', async () => {
    const { factory, metrics } = createRealScriptLogWorkerFactory();
    const fixedNow = Date.UTC(2027, 7, 1, 9, 0, 0, 0);
    const logger = createBroughtLogger({
      level: 'info',
      now: () => fixedNow,
      worker: { workerFactory: factory },
    });

    // Queue log right before exporting without manual flush -> exportDiagnosticBundle drains it!
    logger.info('Save path', { path: 'C:\\Users\\Alice Smith\\AppData\\save.bsav' });

    const bundle = await exportDiagnosticBundle({
      game: { id: 'worker-diag', name: 'Worker Diag', version: '1.0.0' },
      logger,
      userNote: 'Contact me at dev@studio.example with Bearer tok_99999999',
      steam: {
        available: true,
        appId: 480,
        isSteamDeck: true,
        extra: { authToken: 'secret-steam-auth' },
      },
      extra: {
        password: 'hunter2-password',
      },
      now: () => fixedNow,
      bundleId: 'worker-diag-001',
      worker: { workerFactory: factory },
    });

    const parsed = BroughtDiagnosticBundleSchema.parse(bundle);
    expect(parsed.logs.entries).toHaveLength(1);
    const serialized = JSON.stringify(parsed);
    expect(serialized).not.toContain('Alice');
    expect(serialized).not.toContain('Smith');
    expect(serialized).not.toContain('dev@studio.example');
    expect(serialized).not.toContain('tok_99999999');
    expect(serialized).not.toContain('secret-steam-auth');
    expect(serialized).not.toContain('hunter2-password');
    expect(serialized).toContain('<USER_HOME>/');
    expect(serialized).toContain('[REDACTED]');

    // Worker created for exportDiagnosticBundle was disposed automatically after export!
    expect(metrics.createdCount).toBe(2);
    expect(metrics.terminatedCount).toBe(1);
    await logger.dispose();
    expect(metrics.terminatedCount).toBe(2);

    // Fallback path when Worker is unavailable (Node) or factory throws (strict CSP)
    const fallbackLogger = createBroughtLogger({
      level: 'info',
      worker: {
        workerFactory: () => {
          throw new Error('CSP blocked blob worker');
        },
      },
    });
    expect(fallbackLogger.isUsingWorker).toBe(false);
    fallbackLogger.info('sync fallback entry');
    expect(fallbackLogger.getEntries().map((e) => e.message)).toEqual([
      'sync fallback entry',
    ]);
    await fallbackLogger.dispose();
  });

  it('does NOT call logs.flush() on normal createDesktopIpcSink batches and omits redundant data when formatted is present', async () => {
    const appendSpy = vi.fn(async (_entries: readonly BroughtDesktopLogEntry[]) => {});
    const flushSpy = vi.fn(async () => {});

    const mockDesktop: BroughtDesktopBridgeWithLogs = {
      isDesktop: true,
      logs: {
        append: appendSpy,
        flush: flushSpy,
      },
    };

    const sink = createDesktopIpcSink({
      desktopBridge: mockDesktop,
      batchSize: 3,
      flushIntervalMs: 0,
    });
    const logger = createBroughtLogger({
      level: 'info',
      sinks: [sink],
    });

    // 3 info entries hit batchSize=3 -> sends logs.append(batch), MUST NOT call logs.flush()!
    logger.info('msg-1', { heavy: { nested: [1, 2, 3] } });
    logger.info('msg-2', { another: 'payload' });
    logger.info('msg-3', { count: 99 });

    // Allow queued batch promise to settle.
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(appendSpy).toHaveBeenCalledTimes(1);
    expect(flushSpy).toHaveBeenCalledTimes(0);

    // Redundant `data` MUST be omitted from IPC entries because `formatted` is already built!
    const sentBatch = appendSpy.mock.calls[0]![0]!;
    expect(sentBatch).toHaveLength(3);
    for (const entry of sentBatch) {
      expect(entry.formatted.length).toBeGreaterThan(0);
      expect('data' in entry).toBe(false);
      expect(entry.data).toBeUndefined();
    }

    // Urgent error entry triggers BOTH append AND logs.flush()!
    logger.error('disk warning', { code: 'ENOSPC' });
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(appendSpy).toHaveBeenCalledTimes(2);
    expect(flushSpy).toHaveBeenCalledTimes(1);

    // Explicit logger.flush() triggers logs.flush()!
    await logger.flush();
    expect(flushSpy).toHaveBeenCalledTimes(2);

    // dispose() triggers final logs.flush()!
    await logger.dispose();
    expect(flushSpy).toHaveBeenCalledTimes(3);
  });
});
