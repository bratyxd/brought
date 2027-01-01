import { describe, expect, it, vi } from 'vitest';

import { FakeLiveOpsClock, createLiveOpsHub } from '../../src/liveops/index';
import {
  BroughtDiagnosticBundleSchema,
  createBroughtLogger,
  downloadDiagnosticBundleInBrowser,
  exportDiagnosticBundle,
  formatDiagnosticSummaryText,
  redactDiagnosticData,
  redactString,
  saveDiagnosticBundleToDesktop,
  uploadDiagnosticBundle,
  type BroughtDesktopBridgeWithLogs,
} from '../../src/logging/index';

describe('brought/logging privacy redaction & Diagnostic Feedback Bundles', () => {
  it('redacts JWTs, passwords, secrets, emails, Windows/macOS/Linux home paths, circular refs, and max depth', () => {
    const fakeJwt =
      'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ1c2VyXzQyIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c';

    const rawText = [
      `Authorization: Bearer super_secret_token_12345`,
      `jwt=${fakeJwt}`,
      `contact=alice.smith@example.com`,
      `winPath=C:\\Users\\alice\\AppData\\Local\\StarDrifter\\Saves\\slot_1.bsav`,
      `macPath=/Users/bob/Library/Application Support/StarDrifter/Logs/engine.log`,
      `linuxPath=/home/steam/.local/share/StarDrifter/saves/slot_1.bsav`,
      `query=?access_token=abc999xyz&mode=coop`,
    ].join(' | ');

    const scrubbed = redactString(rawText);
    expect(scrubbed).not.toContain('super_secret_token_12345');
    expect(scrubbed).not.toContain(fakeJwt);
    expect(scrubbed).not.toContain('alice.smith@example.com');
    expect(scrubbed).not.toContain('alice');
    expect(scrubbed).not.toContain('bob');
    expect(scrubbed).not.toContain('steam');
    expect(scrubbed).not.toContain('abc999xyz');
    expect(scrubbed).toContain('[REDACTED_JWT]');
    expect(scrubbed).toContain('[REDACTED_EMAIL]');
    expect(scrubbed).toContain('<USER_HOME>/');
    expect(scrubbed).toContain('mode=coop');

    // Structured object with sensitive keys, circular refs, shared non-circular refs, Error stack, and deep nesting
    const sharedSafe = { tier: 'gold' };
    const cyclic: Record<string, unknown> = {
      username: 'player1',
      password: 'hunter2-secret-password',
      apiKey: 'sk_live_123456789',
      cookie: 'session=secretcookie',
      authHeader: `Bearer ${fakeJwt}`,
      email: 'hero@studio.dev',
      safeA: sharedSafe,
      safeB: sharedSafe,
      err: Object.assign(
        new Error('Crash at /Users/charlie/Projects/game/main.ts'),
        {
          stack:
            'Error: Crash\n    at boot (C:\\Users\\charlie\\game\\boot.ts:10:5)',
        },
      ),
    };
    cyclic.self = cyclic;

    const redacted = redactDiagnosticData(cyclic, { maxDepth: 4 }) as Record<
      string,
      unknown
    >;

    expect(redacted.username).toBe('player1');
    expect(redacted.password).toBe('[REDACTED]');
    expect(redacted.apiKey).toBe('[REDACTED]');
    expect(redacted.cookie).toBe('[REDACTED]');
    expect(redacted.authHeader).toBe('[REDACTED]');
    expect(redacted.email).toBe('[REDACTED]');
    expect(redacted.self).toBe('[Circular]');
    // Shared non-circular references remain preserved
    expect(redacted.safeA).toEqual({ tier: 'gold' });
    expect(redacted.safeB).toEqual({ tier: 'gold' });

    const serialized = JSON.stringify(redacted);
    expect(serialized).not.toContain('hunter2');
    expect(serialized).not.toContain('sk_live_123456789');
    expect(serialized).not.toContain('charlie');
    expect(serialized).toContain('<USER_HOME>/');

    // Deep nesting respects maxDepth
    const deep = { a: { b: { c: { d: { e: 'too-deep' } } } } };
    const capped = redactDiagnosticData(deep, { maxDepth: 3 }) as {
      a: { b: { c: unknown } };
    };
    expect(capped.a.b.c).toBe('[MaxDepth]');
  });

  it('exports a Zod-validated v1 diagnostic bundle with complete privacy redaction and formatted summary text', async () => {
    const fixedNow = Date.UTC(2027, 2, 10, 14, 30, 0, 0);
    const logger = createBroughtLogger({
      level: 'info',
      now: () => fixedNow,
    });

    logger.info('Boot complete', {
      savePath: 'C:\\Users\\devuser\\AppData\\Local\\MyGame\\Saves',
    });
    logger.warn('Auth retry', {
      token: 'secret-bearer-token-999',
      email: 'player@domain.com',
    });
    logger.error('Shader pipeline warning', { pass: 'bloom' });

    const mockDesktop: BroughtDesktopBridgeWithLogs = {
      isDesktop: true,
      platform: 'win32',
      versions: { electron: '45.8.2', chrome: '156.0.0', node: '24.22.0' },
      logs: {
        readTail: async (fileName) => {
          if (fileName === 'engine.log') {
            return [
              '[2027-03-10 14:29:59.000] [INFO ] Loaded from C:\\Users\\devuser\\game\\assets.pak',
            ];
          }
          if (fileName === 'crash.log') {
            return '[2027-03-10 14:29:58.000] [ERROR] Prior crash for user@example.org\n';
          }
          return null;
        },
        saveDiagnosticBundle: vi.fn(
          async (fileName) => `C:\\Users\\devuser\\diagnostics\\${fileName}`,
        ),
        revealDiagnosticsDir: vi.fn(async () => true),
      },
    };

    const bundle = await exportDiagnosticBundle({
      game: {
        id: 'star-drifter',
        name: 'Star Drifter',
        version: '1.2.3',
        targetFps: 60,
      },
      logger,
      desktopBridge: mockDesktop,
      renderer: {
        backend: 'webgpu',
        webgpuAdapter: 'NVIDIA RTX 4080',
        contextLossCount: 0,
        fps: 144,
      },
      simulation: {
        tickStep: 3600,
        hz: 60,
        saveSchemaFingerprint: 'a1b2c3d4e5f60718',
        worldChecksum: 'deadbeef01234567',
        entityCount: 128,
      },
      liveops: {
        playerIdHash: 'fnv1a:9f86d081',
        activeEvents: ['lunar-festival'],
        configVersion: 'cfg-2027-03',
        flags: { doubleXp: true },
      },
      saves: {
        backend: 'desktop',
        slots: [
          {
            slotId: 'slot_1.bsav',
            savedAt: '2027-03-10T14:25:00.000Z',
            schemaVersion: 2,
          },
        ],
        totalBackupRecoveries: 1,
        corruptSlots: [],
      },
      userNote:
        'Game froze after opening C:\\Users\\devuser\\saves; contact me at tester@mail.com',
      extra: {
        secretKey: 'do-not-leak',
      },
      now: () => fixedNow,
      bundleId: 'star-drifter-test-0001',
    });

    // Strictly validates against BroughtDiagnosticBundleSchema v1
    const reparsed = BroughtDiagnosticBundleSchema.parse(bundle);
    expect(reparsed.schemaVersion).toBe(1);
    expect(reparsed.bundleId).toBe('star-drifter-test-0001');
    expect(reparsed.environment.runtime).toBe('desktop');
    expect(reparsed.environment.versions?.electron).toBe('45.8.2');
    expect(reparsed.logs.stats.totalLogged).toBe(3);
    expect(reparsed.logs.entries).toHaveLength(3);
    expect(reparsed.logs.desktopEngineLogTail).toHaveLength(1);
    expect(reparsed.logs.desktopCrashLogTail).toHaveLength(1);

    // Zero private data leaked anywhere in the exported JSON!
    const serialized = JSON.stringify(reparsed);
    expect(serialized).not.toContain('devuser');
    expect(serialized).not.toContain('secret-bearer-token-999');
    expect(serialized).not.toContain('player@domain.com');
    expect(serialized).not.toContain('user@example.org');
    expect(serialized).not.toContain('tester@mail.com');
    expect(serialized).not.toContain('do-not-leak');
    expect(serialized).toContain('<USER_HOME>/');
    expect(serialized).toContain('[REDACTED]');

    // Copy-pasteable summary text
    const summary = formatDiagnosticSummaryText(reparsed);
    expect(summary).toContain('=== Brought Diagnostic Report (v1) ===');
    expect(summary).toContain('Star Drifter (star-drifter) v1.2.3 @ 60Hz');
    expect(summary).toContain('backend=webgpu');
    expect(summary).toContain('checksum=deadbeef01234567');
    expect(summary).toContain('events=[lunar-festival]');
    expect(summary).toContain('backupRecoveries=1');
    expect(summary).toContain('--- Player Note ---');
    expect(summary).toContain('--- Recent Logs (3) ---');
    expect(summary).not.toContain('devuser');

    // Desktop save delivery
    const desktopSave = await saveDiagnosticBundleToDesktop(
      reparsed,
      mockDesktop,
      { reveal: true },
    );
    expect(desktopSave.ok).toBe(true);
    if (desktopSave.ok) {
      expect(desktopSave.revealed).toBe(true);
      expect(desktopSave.fileName).toBe('diagnostic-star-drifter-test-0001.json');
    }

    // Desktop fallback to storage.write when logs bridge is absent
    const storageWrites: Record<string, string> = {};
    const storageOnlyDesktop: BroughtDesktopBridgeWithLogs = {
      isDesktop: true,
      storage: {
        read: async () => null,
        write: async (k, v) => {
          storageWrites[k] = v;
        },
        remove: async () => {},
        list: async () => [],
        revealDir: async () => true,
      },
    };
    const fallbackSave = await saveDiagnosticBundleToDesktop(
      reparsed,
      storageOnlyDesktop,
      { reveal: true },
    );
    expect(fallbackSave.ok).toBe(true);
    expect(Object.keys(storageWrites)).toHaveLength(1);

    // Null desktop bridge fails cleanly
    expect((await saveDiagnosticBundleToDesktop(reparsed, null)).ok).toBe(false);

    // Headless Node browser download returns false gracefully
    expect(downloadDiagnosticBundleInBrowser(reparsed)).toBe(false);

    // Mocked browser DOM download succeeds and revokes object URL cleanly
    const clickSpy = vi.fn();
    const revokeSpy = vi.fn();
    const appendSpy = vi.fn();
    const removeSpy = vi.fn();
    const g = globalThis as Record<string, unknown>;
    const prevDoc = g.document;
    const prevUrl = g.URL;
    try {
      g.document = {
        createElement: () => ({
          href: '',
          download: '',
          style: { display: '' },
          click: clickSpy,
        }),
        body: {
          appendChild: appendSpy,
          removeChild: removeSpy,
        },
      };
      g.URL = Object.assign(URL, {
        createObjectURL: () => 'blob:mock-diagnostic-url',
        revokeObjectURL: revokeSpy,
      });
      expect(downloadDiagnosticBundleInBrowser(reparsed, 'bug-report.json')).toBe(
        true,
      );
      expect(clickSpy).toHaveBeenCalledTimes(1);
      expect(appendSpy).toHaveBeenCalledTimes(1);
      expect(removeSpy).toHaveBeenCalledTimes(1);
      expect(revokeSpy).toHaveBeenCalledWith('blob:mock-diagnostic-url');
    } finally {
      if (prevDoc === undefined) {
        delete g.document;
      } else {
        g.document = prevDoc;
      }
      g.URL = prevUrl;
    }

    // HTTP upload delivery (success, non-2xx, network error, invalid scheme)
    const mockFetch = vi.fn(async () => ({
      ok: true,
      status: 202,
      text: async () => '{"ticket":"BUG-42"}',
    })) as unknown as typeof globalThis.fetch;

    const uploaded = await uploadDiagnosticBundle(
      reparsed,
      'https://feedback.example.com/v1/bundles',
      {
        headers: { 'x-client': 'brought' },
        fetch: mockFetch,
      },
    );
    expect(uploaded).toEqual({
      ok: true,
      status: 202,
      responseText: '{"ticket":"BUG-42"}',
    });
    expect(mockFetch).toHaveBeenCalledTimes(1);

    const serverError = await uploadDiagnosticBundle(
      reparsed,
      'https://feedback.example.com/v1/bundles',
      {
        fetch: (async () => ({
          ok: false,
          status: 503,
          text: async () => 'service unavailable',
        })) as unknown as typeof globalThis.fetch,
      },
    );
    expect(serverError.ok).toBe(false);
    if (!serverError.ok) {
      expect(serverError.status).toBe(503);
    }

    const netError = await uploadDiagnosticBundle(
      reparsed,
      'https://feedback.example.com/v1/bundles',
      {
        fetch: (async () => {
          throw new Error('ECONNREFUSED');
        }) as unknown as typeof globalThis.fetch,
      },
    );
    expect(netError).toEqual({ ok: false, error: 'ECONNREFUSED' });

    const rejectedScheme = await uploadDiagnosticBundle(
      reparsed,
      'file:///etc/passwd',
      { fetch: mockFetch },
    );
    expect(rejectedScheme.ok).toBe(false);
  });

  it('handles maxLogEntries > 500, camelCase secret redaction on unredacted loggers, space-containing Windows home paths, and LiveOpsHub summary fidelity', async () => {
    const fixedNow = Date.UTC(2027, 3, 15, 12, 0, 0, 0);

    // 1. Windows & POSIX usernames containing spaces are fully masked without leaking surnames.
    const spacedWin = redactString('C:\\Users\\John Doe\\AppData\\Local\\Game\\save.json');
    expect(spacedWin).not.toContain('John');
    expect(spacedWin).not.toContain('Doe');
    expect(spacedWin).toContain('<USER_HOME>/AppData\\Local\\Game\\save.json');

    const spacedPosix = redactString('Saved at /Users/Mary Jane/Library/Application Support/save.json');
    expect(spacedPosix).not.toContain('Mary');
    expect(spacedPosix).not.toContain('Jane');
    expect(spacedPosix).toContain('<USER_HOME>/Library/Application Support/save.json');

    // 2. Unredacted logger (redact: false) with camelCase secrets + >500 log entries exports cleanly.
    const logger = createBroughtLogger({
      level: 'info',
      maxEntries: 700,
      redact: false,
      now: () => fixedNow,
    });

    logger.info('Auth payload logged raw', {
      clientSecret: 'cs_super_secret_001',
      accessToken: 'at_super_secret_002',
      sessionId: 'sid_super_secret_003',
      userPassword: 'pw_super_secret_004',
      apiKey: 'ak_super_secret_005',
      safeMode: 'coop',
    });
    for (let i = 1; i < 600; i++) {
      logger.info(`Tick checkpoint #${i}`, { step: i });
    }

    // 3. Live LiveOpsHub.getDiagnosticSummary() plugs directly into exportDiagnosticBundle with zero lost metrics.
    const clock = new FakeLiveOpsClock('2027-04-15T12:00:00.000Z');
    const hub = createLiveOpsHub({
      clock,
      profile: { playerId: 'alice.private@studio.dev', displayName: 'Alice Private' },
      economy: { currencies: [{ id: 'gold', name: 'Gold', initialBalance: 100 }] },
      inventory: {
        catalog: [{ id: 'potion', name: 'Potion', stackable: true, maxStack: 10 }],
      },
      events: {
        events: [
          {
            id: 'spring-clash',
            name: 'Spring Clash',
            schedule: {
              kind: 'fixed',
              startAtMs: Date.parse('2027-04-01T00:00:00.000Z'),
              endAtMs: Date.parse('2027-04-30T00:00:00.000Z'),
            },
          },
        ],
      },
    });
    hub.profile.addXp(250);
    hub.economy.credit('gold', 50, { txId: 'tx-diag-1', reason: 'quest' });
    hub.inventory.grant('potion', 2);

    const liveSummary = hub.getDiagnosticSummary();
    expect(liveSummary.redactedLedger).toHaveLength(1);

    const manySlots = Array.from({ length: 520 }, (_, idx) => ({
      slotId: `slot-${idx + 1}`,
      savedAt: '2027-04-15T12:00:00.000Z',
    }));

    const bundle = await exportDiagnosticBundle({
      game: { id: 'big-log-game', name: 'Big Log Game', version: '1.0.0' },
      logger,
      maxLogEntries: 600,
      liveops: liveSummary,
      saves: {
        backend: 'memory',
        slots: manySlots,
      },
      now: () => fixedNow,
    });

    const parsed = BroughtDiagnosticBundleSchema.parse(bundle);
    expect(parsed.logs.entries).toHaveLength(600);
    expect(parsed.logs.formattedTail).toHaveLength(600);
    expect(parsed.saves?.slots).toHaveLength(520);

    // Zero camelCase secret leaks in entries[0].data, entries[0].formatted, or formattedTail[0]!
    const serialized = JSON.stringify(parsed);
    expect(serialized).not.toContain('cs_super_secret_001');
    expect(serialized).not.toContain('at_super_secret_002');
    expect(serialized).not.toContain('sid_super_secret_003');
    expect(serialized).not.toContain('pw_super_secret_004');
    expect(serialized).not.toContain('ak_super_secret_005');
    expect(serialized).not.toContain('alice.private@studio.dev');
    expect(serialized).not.toContain('Alice Private');
    expect(parsed.logs.entries[0]!.formatted).toContain('[REDACTED]');
    expect(parsed.logs.formattedTail[0]!).toContain('[REDACTED]');
    expect(parsed.logs.entries[0]!.data?.safeMode).toBe('coop');

    // LiveOps recentLedger and extra summary metrics are preserved verbatim!
    expect(parsed.liveops?.activeEvents).toEqual(['spring-clash']);
    expect(parsed.liveops?.recentLedger).toHaveLength(1);
    expect(parsed.liveops?.recentLedger?.[0]).toMatchObject({
      txId: 'tx-diag-1',
      currencyId: 'gold',
      amount: 50,
    });
    expect(parsed.liveops?.extra?.level).toBe(liveSummary.level);
    expect(parsed.liveops?.extra?.currencyBalances).toEqual({ gold: 150 });
    expect(parsed.liveops?.extra?.committedRunCount).toBe(0);
    expect(parsed.liveops?.extra?.inventorySlotCount).toBe(1);
    expect(parsed.liveops?.extra?.activeEventDetails).toHaveLength(1);

    hub.dispose();
  });
});
