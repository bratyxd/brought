import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  EventScheduleService,
  FakeLiveOpsClock,
  RemoteConfigService,
  createHttpLiveOpsRemoteAdapter,
  createOfflineLiveOpsRemoteAdapter,
  evaluateRolloutBucket,
  fnv1a32,
  isInFlagRollout,
} from '../../src/liveops/index';

const gameConfigSchema = z.object({
  enemyHpScale: z.number().min(0.1).max(10),
  startingGold: z.int().min(0),
  shopBanner: z.string().min(1),
});

type GameRemoteConfig = z.infer<typeof gameConfigSchema>;

const DEFAULTS: GameRemoteConfig = {
  enemyHpScale: 1.0,
  startingGold: 50,
  shopBanner: 'Welcome',
};

describe('RemoteConfigService deterministic FNV-1a rollouts, validation, ETag & event overrides', () => {
  it('computes deterministic FNV-1a percentage rollouts with monotonic containment & allow/deny precedence', () => {
    // Known FNV-1a 32-bit standard test vectors
    expect(fnv1a32('')).toBe(0x811c9dc5);
    expect(fnv1a32('foobar')).toBe(0xbf9cf968);

    // Bucket stability
    const b1 = evaluateRolloutBucket('player-123', 'new_matchmaking');
    const b2 = evaluateRolloutBucket('player-123', 'new_matchmaking');
    expect(b1).toBe(b2);
    expect(b1).toBeGreaterThanOrEqual(0);
    expect(b1).toBeLessThan(100);

    // Monotonicity & balanced 50% distribution across 1,000 players
    let count25 = 0;
    let count50 = 0;
    let count75 = 0;
    for (let i = 0; i < 1000; i++) {
      const pid = `player-${String(i)}`;
      const in0 = isInFlagRollout(pid, 'feature_x', 0);
      const in25 = isInFlagRollout(pid, 'feature_x', 25);
      const in50 = isInFlagRollout(pid, 'feature_x', 50);
      const in75 = isInFlagRollout(pid, 'feature_x', 75);
      const in100 = isInFlagRollout(pid, 'feature_x', 100);

      expect(in0).toBe(false);
      expect(in100).toBe(true);
      if (in25) {
        expect(in50).toBe(true);
        count25 += 1;
      }
      if (in50) {
        expect(in75).toBe(true);
        count50 += 1;
      }
      if (in75) {
        count75 += 1;
      }
    }
    expect(count25).toBeGreaterThan(180);
    expect(count25).toBeLessThan(320);
    expect(count50).toBeGreaterThan(420);
    expect(count50).toBeLessThan(580);
    expect(count75).toBeGreaterThan(680);
    expect(count75).toBeLessThan(820);

    const rc = new RemoteConfigService({
      schema: gameConfigSchema,
      defaults: DEFAULTS,
      defaultFlags: {
        beta_mode: {
          enabled: true,
          rolloutPercent: 0,
          allowPlayerIds: ['qa-alice', 'qa-banned'],
          denyPlayerIds: ['qa-banned'],
        },
      },
    });
    expect(rc.getFlag('beta_mode', 'regular-user')).toBe(false);
    expect(rc.getFlag('beta_mode', 'qa-alice')).toBe(true);
    // Deny always beats allow
    expect(rc.getFlag('beta_mode', 'qa-banned')).toBe(false);
  });

  it('handles HTTP ETag 304, Zod invalid payload fallback, network error stale-cache fallback, and offline mode', async () => {
    const clock = new FakeLiveOpsClock('2026-04-01T00:00:00.000Z');
    const warnings: string[] = [];
    const logger = {
      info: () => {},
      warn: (msg: string) => warnings.push(msg),
      error: () => {},
    };

    const rc = new RemoteConfigService({
      schema: gameConfigSchema,
      defaults: DEFAULTS,
      defaultFlags: { double_xp: false },
      clock,
      logger,
    });

    // Offline-first defaults available immediately
    expect(rc.getConfig()).toEqual(DEFAULTS);
    expect(rc.getVersion()).toBe('defaults');
    expect(rc.getEtag()).toBeNull();

    // Offline adapter returns offline without mutating state
    const offRes = await rc.refresh(createOfflineLiveOpsRemoteAdapter());
    expect(offRes).toMatchObject({
      ok: false,
      status: 'offline',
      fallbackUsed: true,
      version: 'defaults',
    });

    // Mock HTTP fetch testing 200 -> 304 -> invalid Zod payload -> 500 network failure
    let stage = 0;
    const seenIfNoneMatch: (string | null)[] = [];
    const mockFetch: typeof fetch = (_input, init) => {
      const headers = new Headers(init?.headers);
      seenIfNoneMatch.push(headers.get('if-none-match'));
      stage += 1;

      if (stage === 1) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              version: '2.0.0',
              values: {
                enemyHpScale: 1.5,
                startingGold: 120,
                shopBanner: 'Spring Sale',
              },
              flags: {
                double_xp: { enabled: true },
              },
            }),
            { status: 200, headers: { ETag: '"etag-v2"' } },
          ),
        );
      }

      if (stage === 2) {
        return Promise.resolve(
          new Response(null, { status: 304, headers: { ETag: '"etag-v2"' } }),
        );
      }

      if (stage === 3) {
        // Bad Zod payload: enemyHpScale exceeds max(10) & startingGold is a float!
        return Promise.resolve(
          new Response(
            JSON.stringify({
              version: '3.0.0-bad',
              values: {
                enemyHpScale: 999,
                startingGold: 12.5,
              },
              flags: {},
            }),
            { status: 200, headers: { ETag: '"etag-bad"' } },
          ),
        );
      }

      return Promise.reject(new Error('ECONNRESET'));
    };

    const httpAdapter = createHttpLiveOpsRemoteAdapter({
      url: 'https://liveops.example.test/config.json',
      fetch: mockFetch,
    });

    // Stage 1: 200 OK updates config & ETag
    const r1 = await rc.refresh(httpAdapter);
    expect(r1).toEqual({
      ok: true,
      status: 'updated',
      fromCache: false,
      fallbackUsed: false,
      version: '2.0.0',
      etag: '"etag-v2"',
    });
    expect(rc.getConfig()).toEqual({
      enemyHpScale: 1.5,
      startingGold: 120,
      shopBanner: 'Spring Sale',
    });
    expect(rc.getFlag('double_xp', 'p1')).toBe(true);
    expect(seenIfNoneMatch[0]).toBeNull();

    // Stage 2: sends If-None-Match and handles 304 Not Modified cleanly
    const r2 = await rc.refresh(httpAdapter);
    expect(seenIfNoneMatch[1]).toBe('"etag-v2"');
    expect(r2).toMatchObject({
      ok: true,
      status: 'not_modified',
      fromCache: true,
      version: '2.0.0',
      etag: '"etag-v2"',
    });

    // Stage 3: invalid payload fails Zod validation and preserves previous valid v2.0.0 cache!
    const r3 = await rc.refresh(httpAdapter);
    expect(r3).toMatchObject({
      ok: false,
      status: 'invalid_payload',
      fromCache: true,
      fallbackUsed: true,
      version: '2.0.0',
      etag: '"etag-v2"',
    });
    expect(rc.getConfig().enemyHpScale).toBe(1.5);
    expect(rc.getConfig().startingGold).toBe(120);

    // Stage 4: network error falls back cleanly to stale valid v2.0.0 cache!
    const r4 = await rc.refresh(httpAdapter);
    expect(r4).toMatchObject({
      ok: false,
      status: 'network_error',
      fromCache: true,
      fallbackUsed: true,
      version: '2.0.0',
      etag: '"etag-v2"',
    });
    expect(rc.getConfig().shopBanner).toBe('Spring Sale');
    expect(warnings.length).toBeGreaterThanOrEqual(2);

    // Stage 5: HTTP 500 error & context headers forwarding
    const seenHeaders: Record<string, string | null> = {};
    const errAdapter = createHttpLiveOpsRemoteAdapter({
      url: 'https://liveops.example.test/config.json',
      includeContextHeaders: true,
      fetch: (_input, init) => {
        const h = new Headers(init?.headers);
        seenHeaders.playerId = h.get('x-player-id');
        seenHeaders.appVersion = h.get('x-app-version');
        seenHeaders.environment = h.get('x-environment');
        return Promise.resolve(new Response('Internal Error', { status: 500 }));
      },
    });
    const r5 = await rc.refresh(errAdapter, {
      playerId: 'p-header',
      appVersion: '1.2.3',
      environment: 'prod',
    });
    expect(r5).toMatchObject({
      ok: false,
      status: 'network_error',
      fallbackUsed: true,
      version: '2.0.0',
    });
    expect(seenHeaders).toEqual({
      playerId: 'p-header',
      appVersion: '1.2.3',
      environment: 'prod',
    });
  });

  it('layers live-event config & flag overrides and safely ignores invalid overrides', () => {
    const clock = new FakeLiveOpsClock('2026-07-01T00:00:00.000Z');
    const events = new EventScheduleService({
      clock,
      events: [
        {
          id: 'hardcore-weekend',
          name: 'Hardcore Weekend',
          schedule: {
            kind: 'fixed',
            startAtMs: Date.parse('2026-07-01T12:00:00.000Z'),
            endAtMs: Date.parse('2026-07-02T12:00:00.000Z'),
          },
          configOverrides: {
            enemyHpScale: 2.5,
            shopBanner: 'Hardcore Weekend!',
          },
          flagOverrides: {
            hardcore_ui: true,
          },
        },
      ],
    });

    const rc = new RemoteConfigService({
      schema: gameConfigSchema,
      defaults: DEFAULTS,
      defaultFlags: { hardcore_ui: false },
      clock,
    });

    // Before event starts
    rc.setEventOverrides(
      events.getActiveConfigOverrides(),
      events.getActiveFlagOverrides(),
    );
    expect(rc.getConfig().enemyHpScale).toBe(1.0);
    expect(rc.getFlag('hardcore_ui', 'p1')).toBe(false);

    // During event
    clock.advanceHours(12);
    rc.setEventOverrides(
      events.getActiveConfigOverrides(),
      events.getActiveFlagOverrides(),
    );
    expect(rc.getConfig().enemyHpScale).toBe(2.5);
    expect(rc.getConfig().shopBanner).toBe('Hardcore Weekend!');
    expect(rc.getFlag('hardcore_ui', 'p1')).toBe(true);

    // Invalid event config override does not corrupt valid base config
    rc.setEventOverrides({ enemyHpScale: 999 }, { hardcore_ui: true });
    expect(rc.getConfig().enemyHpScale).toBe(1.0);

    // After event ends -> reverts cleanly to defaults
    clock.advanceHours(24);
    rc.setEventOverrides(
      events.getActiveConfigOverrides(),
      events.getActiveFlagOverrides(),
    );
    expect(rc.getConfig()).toEqual(DEFAULTS);
    expect(rc.getFlag('hardcore_ui', 'p1')).toBe(false);
  });
});
