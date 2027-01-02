import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createTuioUdpReceiver,
  createTuioUdpSender,
  createTuioWebSocketRelay,
  type TuioUdpReceiver,
  type TuioUdpSender,
  type TuioWebSocketRelay,
} from '../../src/electron/tuio.js';
import {
  WallInput,
  encodeTuio2DCurBundle,
  type TuioFrame,
} from '../../src/wall/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');

const receivers: TuioUdpReceiver[] = [];
const senders: TuioUdpSender[] = [];
const relays: TuioWebSocketRelay[] = [];

afterEach(async () => {
  while (senders.length > 0) {
    await senders.pop()!.close();
  }
  while (receivers.length > 0) {
    await receivers.pop()!.stop();
  }
  while (relays.length > 0) {
    await relays.pop()!.stop();
  }
});

function waitForCondition(check: () => boolean, timeoutMs = 2000): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const start = Date.now();
    const timer = setInterval(() => {
      if (check()) {
        clearInterval(timer);
        resolve();
      } else if (Date.now() - start > timeoutMs) {
        clearInterval(timer);
        reject(new Error(`Timed out after ${timeoutMs}ms waiting for condition.`));
      }
    }, 10);
  });
}

describe('Electron TUIO 1.1 UDP receiver/sender & RFC 6455 WS relay', () => {
  it('delivers TUIO /tuio/2Dcur frames over UDP loopback on an ephemeral port and survives malformed packets', async () => {
    const received: TuioFrame[] = [];
    const errors: Error[] = [];

    const receiver = createTuioUdpReceiver({
      port: 0,
      host: '127.0.0.1',
      pruneIntervalMs: 0,
      onFrame: (frame) => received.push(frame),
      onError: (err) => errors.push(err),
    });
    receivers.push(receiver);

    const bound = await receiver.start();
    expect(bound.port).toBeGreaterThan(0);

    const sender = createTuioUdpSender({
      host: '127.0.0.1',
      port: bound.port,
      source: 'loopback-test@127.0.0.1',
    });
    senders.push(sender);

    // Send malformed datagram first -> should invoke onError without crashing receiver
    await sender.sendBuffer(new Uint8Array([0x01, 0x02, 0x03]));
    await waitForCondition(() => errors.length >= 1);

    // Frame 1: two cursors hit the wall
    const seq1 = await sender.send2DCurFrame([
      { sessionId: 101, x: 0.25, y: 0.75, vx: 0.1, vy: -0.1, accel: 0.02 },
      { sessionId: 102, x: 0.8, y: 0.2, vx: 0, vy: 0, accel: 0 },
    ]);
    expect(seq1).toBe(1);

    // Frame 2: cursors leave
    const seq2 = await sender.send2DCurFrame([]);
    expect(seq2).toBe(2);

    await waitForCondition(() => received.length >= 2);

    expect(received[0]!.fseq).toBe(1);
    expect(received[0]!.source).toBe('loopback-test@127.0.0.1');
    expect(received[0]!.cursors).toHaveLength(2);
    expect(received[0]!.cursors[0]!.sessionId).toBe(101);
    expect(received[0]!.cursors[0]!.x).toBeCloseTo(0.25, 5);
    expect(received[0]!.cursors[0]!.y).toBeCloseTo(0.75, 5);

    expect(received[1]!.fseq).toBe(2);
    expect(received[1]!.cursors).toHaveLength(0);

    const status = receiver.getStatus();
    expect(status.listening).toBe(true);
    expect(status.udpPort).toBe(bound.port);
    expect(status.packetsReceived).toBe(3);
    expect(status.framesEmitted).toBe(2);
    expect(status.activeCursors).toBe(0);
  });

  it('streams JSON and binary TUIO frames over zero-dep RFC 6455 WebSocket relay into WallInput', async () => {
    const relay = createTuioWebSocketRelay({ port: 0, host: '127.0.0.1' });
    relays.push(relay);

    const info = await relay.start();
    expect(info.port).toBeGreaterThan(0);

    const wall = WallInput.create();
    const detach = wall.attachTuioWebSocket(info.url, { reconnect: false });

    try {
      await waitForCondition(() => relay.getClientCount() === 1);

      // 1. Broadcast JSON TuioFrame (ball down)
      relay.broadcastFrame({
        profile: '/tuio/2Dcur',
        fseq: 1,
        source: 'ws-relay@local',
        timestamp: Date.now(),
        cursors: [{ sessionId: 77, x: 0.6, y: 0.4, vx: 0, vy: 0, accel: 0 }],
        objects: [],
        blobs: [],
      });

      // 2. Broadcast raw binary OSC TUIO bundle (ball release)
      const releaseOsc = encodeTuio2DCurBundle({
        fseq: 2,
        source: 'ws-relay@local',
        cursors: [],
      });
      relay.broadcastBinary(releaseOsc);

      let snap = wall.snapshot();
      await waitForCondition(() => {
        if (snap.pressed.length > 0 && snap.released.length > 0) {
          return true;
        }
        const next = wall.snapshot();
        snap = {
          ...next,
          pressed: [...snap.pressed, ...next.pressed],
          released: [...snap.released, ...next.released],
        };
        return snap.pressed.length > 0 && snap.released.length > 0;
      });

      expect(snap.pressed[0]).toMatchObject({ id: 77, x: 0.6, y: 0.4, phase: 'down' });
      expect(snap.released[0]).toMatchObject({ id: 77, phase: 'up' });
    } finally {
      detach();
      wall.dispose();
    }
  });

  it('keeps brought/electron, main, preload.cjs, shared/types, and brought/render 100% isolated from TUIO/OSC/wall code', () => {
    // 1. Isolated opt-in build artifacts exist when built.
    const optInArtifacts = [
      'dist/wall/index.js',
      'dist/wall/sim.js',
      'dist/electron/tuio.js',
    ] as const;
    for (const rel of optInArtifacts) {
      expect(
        existsSync(path.join(REPO_ROOT, rel)),
        `Expected built opt-in artifact ${rel}`,
      ).toBe(true);
    }

    // 2. Core Electron shell & 2D render bundles contain ZERO TUIO / OSC / wall references (0 B in Steam/Web games).
    const isolatedBundles = [
      'dist/electron/index.js',
      'dist/electron/main.js',
      'dist/electron/preload.cjs',
      'dist/render/index.js',
    ] as const;

    const stripComments = (code: string): string =>
      code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

    for (const rel of isolatedBundles) {
      const abs = path.join(REPO_ROOT, rel);
      expect(existsSync(abs), `Expected built artifact ${rel}`).toBe(true);
      const code = stripComments(readFileSync(abs, 'utf8'));
      expect(code, `${rel} must not contain TUIO references`).not.toMatch(/\btuio\b/i);
      expect(code, `${rel} must not contain OSC codec references`).not.toMatch(
        /\b(?:osc|decodeOscPacket|encodeOscBundle|OscMessage)\b/i,
      );
      expect(code, `${rel} must not contain wall input references`).not.toMatch(
        /\b(?:wall|WallInput|WallSimInput|WallSnapshot)\b/i,
      );
    }

    // 3. Shared types & core Electron sources remain completely decoupled from src/wall and src/electron/tuio.
    const isolatedSources = [
      'src/shared/types.ts',
      'src/electron/index.ts',
      'src/electron/main.ts',
      'src/electron/preload.ts',
      'src/electron/channels.ts',
    ] as const;
    for (const rel of isolatedSources) {
      const code = stripComments(readFileSync(path.join(REPO_ROOT, rel), 'utf8'));
      expect(code, `${rel} must not reference TUIO`).not.toMatch(/\btuio\b/i);
      expect(code, `${rel} must not import wall`).not.toMatch(/['"][^'"]*wall[^'"]*['"]/i);
    }
  });
});
