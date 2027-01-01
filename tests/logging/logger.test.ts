import { describe, expect, it, vi } from 'vitest';

import {
  Clock,
  Descriptor,
  Events,
  Schema,
  createBroughtClock,
} from '../../src/core/index';
import {
  SimLogEventSchema,
  createBroughtLogger,
  createConsoleSink,
  createDesktopIpcSink,
  createMemorySink,
  createNoopLogger,
  drainSimLogEvents,
  formatLogLine,
  getUtf8ByteLength,
  installGlobalErrorCapture,
  truncateUtf8,
  type BroughtDesktopBridgeWithLogs,
  type BroughtDesktopLogEntry,
  type BrowserErrorTargetLike,
  type NodeProcessTargetLike,
  type SimLogEvent,
} from '../../src/logging/index';

describe('brought/logging core logger, formatting, sinks & sim-bridge', () => {
  it('filters by severity level and completely skips lazy data thunks when filtered out', () => {
    let nowMs = Date.UTC(2027, 0, 15, 10, 20, 30, 456);
    const logger = createBroughtLogger({
      level: 'warn',
      now: () => nowMs,
    });

    const skippedThunk = vi.fn(() => ({ expensive: true }));
    const evaluatedThunk = vi.fn(() => ({ reason: 'budget_exceeded' }));

    logger.trace('trace msg', skippedThunk);
    logger.debug('debug msg', skippedThunk);
    logger.info('info msg', skippedThunk);
    expect(skippedThunk).not.toHaveBeenCalled();

    logger.warn('warn msg', evaluatedThunk);
    expect(evaluatedThunk).toHaveBeenCalledTimes(1);

    nowMs += 10;
    logger.error('error msg', { code: 500 });

    const stats = logger.getStats();
    expect(stats.totalLogged).toBe(2);
    expect(stats.warnCount).toBe(1);
    expect(stats.errorCount).toBe(1);
    expect(stats.infoCount).toBe(0);

    // Lowering level at runtime enables debug thunks
    logger.setLevel('debug');
    expect(logger.isEnabled('debug')).toBe(true);
    expect(logger.isEnabled('trace')).toBe(false);
    logger.debug('now visible', skippedThunk);
    expect(skippedThunk).toHaveBeenCalledTimes(1);

    // Level 'none' silences everything including fatal
    logger.setLevel('none');
    expect(logger.isEnabled('fatal')).toBe(false);
    logger.fatal('silenced', skippedThunk);
    expect(skippedThunk).toHaveBeenCalledTimes(1);
    expect(logger.getStats().totalLogged).toBe(3);

    // Throwing lazy thunk does not crash caller
    logger.setLevel('info');
    logger.info('bad thunk', () => {
      throw new Error('thunk exploded');
    });
    const last = logger.getEntries().at(-1);
    expect(last?.data).toEqual({ _thunkError: 'thunk exploded' });
  });

  it('formats Bring-style single-line entries, sanitizes CR/LF, and truncates safely at UTF-8 rune boundaries', () => {
    const ts = Date.UTC(2027, 4, 2, 8, 9, 10, 7);
    const line = formatLogLine({
      timestampMs: ts,
      level: 'info',
      category: 'scene\nloader',
      message: 'Loaded arena\r\nwith 42\u2028entities',
      data: { note: 'line1\nline2\rline3', count: 42 },
    });

    expect(line).toMatch(
      /^\[2027-05-02 08:09:10\.007\] \[INFO \] \[scene loader\] Loaded arena  with 42 entities /,
    );
    expect(line).not.toContain('\n');
    expect(line).not.toContain('\r');
    expect(line).not.toContain('\u2028');
    expect(line).not.toContain('\u2029');

    // UTF-8 rune-safe truncation on 3-byte CJK and 4-byte emoji surrogate pairs
    const cjk = '日本語テスト文字列'.repeat(10);
    const truncCjk = truncateUtf8(cjk, 20);
    expect(getUtf8ByteLength(truncCjk)).toBeLessThanOrEqual(20);
    expect(truncCjk.endsWith('...')).toBe(true);
    expect(new TextEncoder().encode(truncCjk).byteLength).toBeLessThanOrEqual(20);
    // Re-encoding round-trip proves zero broken surrogate pairs or replacement chars
    expect(
      new TextDecoder('utf-8', { fatal: true }).decode(
        new TextEncoder().encode(truncCjk),
      ),
    ).toBe(truncCjk);

    const emojis = '🚀🎮🔥🌟'.repeat(20);
    const truncEmoji = truncateUtf8(emojis, 19); // 16 bytes = 4x 4-byte emojis + 3 bytes '...' = 19 bytes exact
    expect(getUtf8ByteLength(truncEmoji)).toBe(19);
    expect(truncEmoji).toBe('🚀🎮🔥🌟...');

    // Logger enforces maxLineBytes on formatted output
    const shortLogger = createBroughtLogger({
      level: 'info',
      maxLineBytes: 80,
      now: () => ts,
    });
    shortLogger.info(`prefix ${'🚀'.repeat(40)}`);
    const formatted = shortLogger.getFormattedTail(1)[0]!;
    expect(new TextEncoder().encode(formatted).byteLength).toBeLessThanOrEqual(80);
    expect(formatted.endsWith('...')).toBe(true);
  });

  it('enforces bounded FIFO ring buffer eviction and tracks droppedCount accurately', () => {
    let t = 1_700_000_000_000;
    const logger = createBroughtLogger({
      level: 'trace',
      maxEntries: 3,
      now: () => (t += 100),
    });

    for (let i = 1; i <= 7; i++) {
      logger.info(`entry-${i}`);
    }

    const entries = logger.getEntries();
    expect(entries.map((e) => e.message)).toEqual([
      'entry-5',
      'entry-6',
      'entry-7',
    ]);
    expect(entries.map((e) => e.seq)).toEqual([5, 6, 7]);
    expect(logger.getFormattedTail(2)).toHaveLength(2);
    expect(logger.getFormattedTail(2)[1]).toContain('entry-7');

    const stats = logger.getStats();
    expect(stats.totalLogged).toBe(7);
    expect(stats.bufferedCount).toBe(3);
    expect(stats.droppedCount).toBe(4);
    expect(stats.maxEntries).toBe(3);

    logger.clearBuffer();
    expect(logger.getEntries()).toHaveLength(0);
    expect(logger.getStats().totalLogged).toBe(7);
    expect(logger.getStats().droppedCount).toBe(4);
  });

  it('prevents infinite recursion with re-entrancy guard when a sink logs back into the logger', () => {
    let sinkCalls = 0;
    const logger = createBroughtLogger({ level: 'info' });
    logger.addSink({
      name: 'reentrant-sink',
      write(record) {
        sinkCalls += 1;
        // Attempt nested re-entrant logging while inside sink.write
        logger.warn(`nested from ${record.message}`);
      },
    });

    logger.info('outer-event');

    expect(sinkCalls).toBe(1);
    expect(logger.getEntries().map((e) => e.message)).toEqual(['outer-event']);
    expect(logger.getStats().reentrantDropped).toBe(1);

    // Subsequent non-reentrant calls still work normally after guard clears
    logger.info('second-event');
    expect(sinkCalls).toBe(2);
    expect(logger.getStats().reentrantDropped).toBe(2);
  });

  it('supports child category loggers with hierarchical names and merged bound context', async () => {
    const logger = createBroughtLogger({ level: 'debug' });
    const physics = logger.child('physics');
    const broadphase = physics.child('broadphase');
    const netcode = logger.child('netcode', { matchId: 'm-99', seat: 1 });

    expect(physics.category).toBe('physics');
    expect(broadphase.category).toBe('physics.broadphase');
    expect(netcode.category).toBe('netcode');

    physics.info('step complete', { contacts: 4 });
    broadphase.debug('pairs built', { pairs: 12 });
    netcode.warn('rollback triggered', { frames: 2, seat: 2 }); // overrides bound seat

    // Child dispose is a no-op and does not dispose shared root
    await physics.dispose();
    netcode.info('still active after child dispose');

    const netEntries = logger.getEntries({ category: 'netcode' });
    expect(netEntries).toHaveLength(2);
    expect(netEntries[0]?.data).toEqual({
      matchId: 'm-99',
      seat: 2,
      frames: 2,
    });

    const physEntries = logger.getEntries({ category: 'physics' });
    expect(physEntries.map((e) => e.category)).toEqual([
      'physics',
      'physics.broadphase',
    ]);

    // Named root composes child categories under root name
    const namedRoot = createBroughtLogger({ category: 'server', level: 'info' });
    expect(namedRoot.child('matchmaking').category).toBe('server.matchmaking');
  });

  it('routes entries through console, memory, and batched desktop IPC sinks (and falls back cleanly)', async () => {
    const consoleMock = {
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      log: vi.fn(),
    };
    const memSink = createMemorySink({ maxEntries: 5 });
    const batches: Array<readonly BroughtDesktopLogEntry[]> = [];
    let desktopFlushes = 0;

    const mockDesktop: BroughtDesktopBridgeWithLogs = {
      isDesktop: true,
      logs: {
        append(entries) {
          batches.push(entries);
        },
        flush() {
          desktopFlushes += 1;
        },
      },
    };

    const ipcSink = createDesktopIpcSink({
      desktopBridge: mockDesktop,
      batchSize: 2,
      flushIntervalMs: 0,
    });

    const logger = createBroughtLogger({
      level: 'debug',
      sinks: [createConsoleSink({ target: consoleMock }), memSink, ipcSink],
    });

    logger.debug('dbg');
    logger.info('inf'); // hits batchSize=2 -> auto flushes batch
    await logger.flush();

    expect(consoleMock.debug).toHaveBeenCalledTimes(1);
    expect(consoleMock.info).toHaveBeenCalledTimes(1);
    expect(memSink.getRecords()).toHaveLength(2);
    expect(batches.flat().map((e) => e.message)).toEqual(['dbg', 'inf']);
    expect(desktopFlushes).toBeGreaterThanOrEqual(1);

    // Graceful no-op when desktop bridge is absent
    const fallbackSink = createDesktopIpcSink({
      desktopBridge: null,
      flushIntervalMs: 0,
    });
    const fallbackLogger = createBroughtLogger({
      level: 'info',
      sinks: [fallbackSink],
    });
    fallbackLogger.error('no desktop bridge');
    await expect(fallbackLogger.flush()).resolves.toBeUndefined();
    await fallbackLogger.dispose();
    await logger.dispose();
  });

  it('captures browser and Node global errors, skips AbortError by default, auto-flushes, and unsubscribes cleanly', () => {
    const flushSpy = vi.fn();
    const logger = createBroughtLogger({
      level: 'info',
      sinks: [{ write() {}, flush: flushSpy }],
    });

    const browserListeners = new Map<string, Set<(ev: unknown) => void>>();
    const mockBrowser: BrowserErrorTargetLike = {
      addEventListener(type, fn) {
        if (!browserListeners.has(type)) browserListeners.set(type, new Set());
        browserListeners.get(type)!.add(fn);
      },
      removeEventListener(type, fn) {
        browserListeners.get(type)?.delete(fn);
      },
    };

    const processListeners = new Map<string, Set<(...args: unknown[]) => void>>();
    const mockProcess: NodeProcessTargetLike = {
      on(type, fn) {
        if (!processListeners.has(type)) processListeners.set(type, new Set());
        processListeners.get(type)!.add(fn);
      },
      off(type, fn) {
        processListeners.get(type)?.delete(fn);
      },
    };

    const unsubscribe = installGlobalErrorCapture(logger, {
      browserTarget: mockBrowser,
      processTarget: mockProcess,
    });

    // Expected AbortError is skipped by default
    const abortErr = Object.assign(new Error('Request cancelled'), {
      name: 'AbortError',
    });
    for (const fn of browserListeners.get('unhandledrejection') ?? []) {
      fn({ reason: abortErr });
    }
    expect(logger.getEntries()).toHaveLength(0);

    // Uncaught browser error is logged at fatal and triggers flush
    for (const fn of browserListeners.get('error') ?? []) {
      fn({
        error: new TypeError('Canvas context missing'),
        filename: 'render.ts',
        lineno: 42,
      });
    }
    expect(logger.getEntries()).toHaveLength(1);
    expect(logger.getEntries()[0]?.level).toBe('fatal');
    expect(logger.getEntries()[0]?.message).toContain('Canvas context missing');
    expect(flushSpy).toHaveBeenCalled();

    // Node unhandledRejection captured at error level
    for (const fn of processListeners.get('unhandledRejection') ?? []) {
      fn(new Error('Socket timeout'));
    }
    expect(logger.getEntries()).toHaveLength(2);
    expect(logger.getEntries()[1]?.level).toBe('error');

    // Unsubscribe detaches all listeners cleanly and is idempotent
    unsubscribe();
    unsubscribe();
    expect(browserListeners.get('error')?.size ?? 0).toBe(0);
    expect(browserListeners.get('unhandledrejection')?.size ?? 0).toBe(0);
    expect(processListeners.get('uncaughtException')?.size ?? 0).toBe(0);
    expect(processListeners.get('unhandledRejection')?.size ?? 0).toBe(0);
  });

  it('drains SimLogEvents from Ritmo Events.reader and netcode confirmed() streams without double-logging rollbacks', () => {
    // 0. SimLogEventSchema validates valid events and rejects invalid levels/empty categories
    expect(
      SimLogEventSchema.safeParse({
        level: 'info',
        category: 'wave',
        message: 'Wave 1 started',
        data: { enemies: 5 },
      }).success,
    ).toBe(true);
    expect(
      SimLogEventSchema.safeParse({
        level: 'none',
        category: 'wave',
        message: 'invalid level',
      }).success,
    ).toBe(false);
    expect(
      SimLogEventSchema.safeParse({
        level: 'info',
        category: '',
        message: 'empty category',
      }).success,
    ).toBe(false);

    // 1. Real headless Ritmo ECS runtime emitting SimLogEvent via Events.reader
    const Root = Schema.defineRoot('SimLogTest');
    const clock = createBroughtClock(60, 'SimLogTest/Time');
    const SimLog = Descriptor.Event<SimLogEvent>()('SimLogTest/Log');

    const Game = Schema.bind(
      Schema.fragment({
        resources: { Time: clock.Time },
        events: { SimLog },
      }),
      Root,
    );

    const EmitWaveStart = Game.System(
      'SimLogTest/EmitWaveStart',
      {
        resources: { time: Game.System.readResource(clock.Time) },
        events: { log: Game.System.writeEvent(SimLog) },
      },
      ({ resources, events }) => {
        const step = resources.time.get().step;
        if (step === 1 || step === 3) {
          events.log.emit({
            level: 'info',
            category: 'wave',
            message: `Wave tick ${step}`,
            data: { enemies: step * 5 },
          });
        }
      },
    );

    const update = Game.Schedule(
      Clock.system(Game, { name: 'SimLogTest/Tick', resource: clock.Time }),
      EmitWaveStart,
    );

    const made = Game.Runtime.make({
      services: Game.Runtime.services(),
      resources: { Time: clock.start() },
    });
    expect(made.ok).toBe(true);
    if (!made.ok) return;

    const reader = Events.reader(made.value, SimLog);
    for (let i = 0; i < 4; i++) {
      expect(made.value.tick(update).ok).toBe(true);
    }

    const logger = createBroughtLogger({ level: 'debug' });
    const drained = drainSimLogEvents(reader, logger);
    expect(drained.drainedCount).toBe(2);
    expect(drained.lostReports).toHaveLength(0);

    const entries = logger.getEntries();
    expect(entries).toHaveLength(2);
    expect(entries[0]?.category).toBe('sim.wave');
    expect(entries[0]?.message).toBe('Wave tick 1');
    expect(entries[0]?.data).toEqual({ enemies: 5, simTick: 1 });
    expect(entries[1]?.data).toEqual({ enemies: 15, simTick: 3 });

    // Draining again produces 0 duplicates
    expect(drainSimLogEvents(reader, logger).drainedCount).toBe(0);
    reader.close();

    // 2. Netcode session.events() stream: reads ONLY confirmed() (never predicted()), reports lost()
    const predictedSpy = vi.fn(() => [
      {
        tick: 10,
        value: {
          level: 'info' as const,
          category: 'combat',
          message: 'predicted-only (may roll back)',
        } satisfies SimLogEvent,
      },
    ]);
    let lostReturned = false;
    const mockNetcodeStream = {
      confirmed: () => [
        {
          tick: 8,
          value: {
            level: 'warn' as const,
            category: 'combat',
            message: 'confirmed hit',
            data: { damage: 25 },
          } satisfies SimLogEvent,
        },
      ],
      predicted: predictedSpy,
      lost: () => {
        if (!lostReturned) {
          lostReturned = true;
          return {
            _tag: 'EventsLost' as const,
            from: 5,
            to: 7,
            reason: 'resync',
          };
        }
        return undefined;
      },
    };

    const netLogger = createBroughtLogger({ level: 'debug' });
    const netResult = drainSimLogEvents(mockNetcodeStream, netLogger);
    expect(predictedSpy).not.toHaveBeenCalled();
    expect(netResult.drainedCount).toBe(1);
    expect(netResult.lostReports).toHaveLength(1);
    expect(netLogger.getEntries().map((e) => e.message)).toEqual([
      'SimLogEvent stream lost events',
      'confirmed hit',
    ]);

    // 3. Noop logger never evaluates thunks and reports zero stats
    const noop = createNoopLogger();
    const thunk = vi.fn(() => ({ a: 1 }));
    noop.error('ignored', thunk);
    noop.child('sub').fatal('also ignored', thunk);
    expect(thunk).not.toHaveBeenCalled();
    expect(noop.isNoop).toBe(true);
    expect(noop.getEntries()).toEqual([]);
    expect(noop.getStats().totalLogged).toBe(0);
  });
});
