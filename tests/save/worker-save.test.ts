import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

import {
  Clock,
  Descriptor,
  Inspector,
  Schema,
  Snapshot,
  createBroughtClock,
  z,
} from '../../src/core/index';
import {
  SAVE_WORKER_SCRIPT,
  SaveChunkWriter,
  SaveCodecError,
  createGameSaveCoordinator,
  createMemoryBackupStore,
  createUnifiedSaveSystem,
  createWorkerSaveCodec,
  type SaveWorkerFactory,
  type SaveWorkerLike,
} from '../../src/save/index';

interface WorkerHarnessMetrics {
  createdCount: number;
  terminatedCount: number;
  postMessageCount: number;
  transferredInBuffers: number;
  transferredOutBuffers: number;
  lastWorker: {
    triggerError(message?: string): void;
  } | null;
}

/**
 * Executes the REAL `SAVE_WORKER_SCRIPT` inline source inside an isolated async
 * in-process worker harness to verify exact worker-protocol behavior, zero-copy
 * ArrayBuffer transfer lists, and error handling deterministically in Vitest.
 */
function createRealScriptSaveWorkerFactory(options?: {
  readonly rejectCloneFunctions?: boolean;
}): {
  readonly factory: SaveWorkerFactory;
  readonly metrics: WorkerHarnessMetrics;
} {
  const metrics: WorkerHarnessMetrics = {
    createdCount: 0,
    terminatedCount: 0,
    postMessageCount: 0,
    transferredInBuffers: 0,
    transferredOutBuffers: 0,
    lastWorker: null,
  };

  const factory: SaveWorkerFactory = () => {
    metrics.createdCount += 1;
    let terminated = false;

    const workerSelf: {
      onmessage: ((event: { readonly data: unknown }) => void) | null;
      postMessage: (data: unknown, transfer?: Transferable[]) => void;
    } = {
      onmessage: null,
      postMessage(data: unknown, transfer?: Transferable[]) {
        if (terminated) {
          return;
        }
        if (Array.isArray(transfer)) {
          metrics.transferredOutBuffers += transfer.length;
        }
        queueMicrotask(() => {
          if (!terminated && hostHandle.onmessage !== null) {
            hostHandle.onmessage({ data });
          }
        });
      },
    };

    // Execute the exact inline worker script body in an isolated Web Worker-like VM realm.
    vm.runInNewContext(SAVE_WORKER_SCRIPT, {
      self: workerSelf,
      TextEncoder,
      TextDecoder,
      CompressionStream: globalThis.CompressionStream,
      DecompressionStream: globalThis.DecompressionStream,
      Uint8Array,
      Uint32Array,
      Int16Array,
      ArrayBuffer,
      DataView,
      BigInt,
    });

    const hostHandle: SaveWorkerLike = {
      onmessage: null,
      onerror: null,
      postMessage(message: unknown, transfer?: Transferable[]) {
        if (terminated) {
          throw new Error('Worker terminated');
        }
        if (options?.rejectCloneFunctions) {
          // Simulate browser structured-clone DataCloneError when a payload contains a function.
          const hasFn = (val: unknown, seen = new Set<unknown>()): boolean => {
            if (typeof val === 'function') return true;
            if (typeof val !== 'object' || val === null || seen.has(val)) return false;
            if (ArrayBuffer.isView(val) || val instanceof ArrayBuffer) return false;
            seen.add(val);
            for (const v of Object.values(val as Record<string, unknown>)) {
              if (hasFn(v, seen)) return true;
            }
            return false;
          };
          if (hasFn(message)) {
            throw new DOMException('Functions cannot be cloned.', 'DataCloneError');
          }
        }
        metrics.postMessageCount += 1;
        if (Array.isArray(transfer)) {
          metrics.transferredInBuffers += transfer.length;
        }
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

    metrics.lastWorker = {
      triggerError(message = 'Simulated worker crash') {
        hostHandle.onerror?.({ message });
      },
    };

    return hostHandle;
  };

  return { factory, metrics };
}

describe('brought/save background Web Worker offload (src/save/worker.ts) & coordinator includeChecksum', () => {
  it('executes the real SAVE_WORKER_SCRIPT off-thread across all codec ops with ArrayBuffer transfers', async () => {
    const { factory, metrics } = createRealScriptSaveWorkerFactory();
    const codec = createWorkerSaveCodec({ workerFactory: factory });
    expect(codec.isUsingWorker).toBe(true);
    expect(codec.isDisposed).toBe(false);
    expect(metrics.createdCount).toBe(1);

    // 1. JSON encode / decode + size limit
    const encJson = await codec.encodeJson({ hello: 'world', count: 42 }, { pretty: true });
    expect(encJson.json).toContain('\n  "hello": "world"');
    const decJson = await codec.decodeJson(encJson.json);
    expect(decJson.value).toEqual({ hello: 'world', count: 42 });

    await expect(
      codec.encodeJson({ big: 'x'.repeat(200) }, { maxSaveBytes: 32 }),
    ).rejects.toMatchObject({ name: 'SaveCodecError', code: 'size_limit' });

    // 2. CRC32 & Base64 round-trip
    const sample = new Uint8Array([0, 1, 2, 127, 128, 254, 255]);
    const sum = await codec.crc32(sample);
    expect(sum.crc32Hex).toMatch(/^[0-9a-f]{8}$/);
    const b64 = await codec.bytesToBase64(sample);
    expect(await codec.base64ToBytes(b64)).toEqual(sample);
    // Caller buffer was NOT detached when transferInput was omitted!
    expect(sample.byteLength).toBe(7);

    // 3. BSAV binary encode / decode with gzip compression & CRC32 corruption detection
    const binaryPayload = new TextEncoder().encode('repeat-'.repeat(200));
    const encodedBsav = await codec.encodeBsav({
      payload: binaryPayload,
      payloadKind: 'binary',
      compression: 'gzip',
      schemaVersion: 3,
      savedAtMs: 1_700_000_000_000,
    });
    expect(encodedBsav.compression).toBe('gzip');
    expect(encodedBsav.bytes.byteLength).toBeLessThan(binaryPayload.byteLength);

    const decodedBsav = await codec.decodeBsav(encodedBsav.bytes, {
      expectedKind: 'binary',
    });
    expect(decodedBsav.schemaVersion).toBe(3);
    expect(decodedBsav.crc32Hex).toBe(encodedBsav.crc32Hex);
    expect(decodedBsav.payload).toEqual(binaryPayload);

    // Flipping a bit triggers SaveCodecError('corrupted') reconstructed cleanly across worker boundary.
    const corrupted = new Uint8Array(encodedBsav.bytes);
    corrupted[corrupted.byteLength - 1] ^= 0xff;
    await expect(codec.decodeBsav(corrupted)).rejects.toBeInstanceOf(SaveCodecError);

    // 4. Single-trip BSAV JSON encode / decode
    const encBsavJson = await codec.encodeBsavJson(
      { hero: 'Nova', items: ['laser', 'shield'] },
      { compression: 'deflate', schemaVersion: 4 },
    );
    const decBsavJson = await codec.decodeBsavJson(encBsavJson.bytes);
    expect(decBsavJson.schemaVersion).toBe(4);
    expect(decBsavJson.value).toEqual({ hero: 'Nova', items: ['laser', 'shield'] });

    expect(metrics.postMessageCount).toBeGreaterThanOrEqual(9);
    expect(metrics.transferredInBuffers).toBeGreaterThan(0);
    expect(metrics.transferredOutBuffers).toBeGreaterThan(0);

    codec.dispose();
    expect(codec.isDisposed).toBe(true);
    expect(codec.isUsingWorker).toBe(false);
    expect(metrics.terminatedCount).toBe(1);
  });

  it('integrates inline worker transparently into UnifiedSaveSystem across all 3 lanes, listSlots, .bak recovery & dispose', async () => {
    const { factory, metrics } = createRealScriptSaveWorkerFactory({
      rejectCloneFunctions: true,
    });
    const store = createMemoryBackupStore();
    const saveSystem = createUnifiedSaveSystem({
      store,
      defaultCompression: 'gzip',
      worker: { workerFactory: factory },
    });

    expect(saveSystem.isUsingWorker).toBe(true);

    // Lane A: Raw JSON
    const rawW = await saveSystem.saveRaw('settings.json', { volume: 0.65, vsync: true });
    expect(rawW.ok).toBe(true);
    const rawR = await saveSystem.loadRaw<{ volume: number; vsync: boolean }>('settings.json');
    expect(rawR.ok && rawR.data).toEqual({ volume: 0.65, vsync: true });

    // Lane B: BSAV Envelope + .bak corruption recovery + listSlots
    expect((await saveSystem.saveEnvelope('slot-1.bsav', { gold: 100, act: 1 })).ok).toBe(true);
    expect((await saveSystem.saveEnvelope('slot-1.bsav', { gold: 200, act: 2 })).ok).toBe(true);
    expect((await saveSystem.listSlots()).map((s) => s.slotId)).toEqual(['slot-1.bsav']);

    await store.writeBytesRaw('slot-1.bsav', new Uint8Array([0xde, 0xad, 0xbe, 0xef]));
    const recovered = await saveSystem.loadEnvelope<{ gold: number; act: number }>('slot-1.bsav');
    expect(recovered.ok).toBe(true);
    if (recovered.ok) {
      expect(recovered.loadedFromBackup).toBe(true);
      expect(recovered.data.snapshot).toEqual({ gold: 100, act: 1 });
    }

    // Lane C: Chunked BSAV preserves caller-owned Uint8Array when passed directly
    const writer = new SaveChunkWriter();
    writer.writeJsonChunk('meta', 1, { seed: 99 });
    const rawChunkBytes = writer.toUint8Array();
    const chunkW = await saveSystem.saveChunked('world.bsav', rawChunkBytes);
    expect(chunkW.ok).toBe(true);
    expect(rawChunkBytes.byteLength).toBeGreaterThan(0);

    const chunkR = await saveSystem.loadChunked('world.bsav');
    expect(chunkR.ok).toBe(true);
    if (chunkR.ok) {
      expect(chunkR.data.reader.find('meta')?.asJson()).toEqual({ seed: 99 });
    }

    // Uncloneable function property in raw JS object triggers DataCloneError fallback transparently!
    const exoticW = await saveSystem.saveRaw('exotic.json', {
      ok: true,
      ignoredFn: () => 123,
    });
    expect(exoticW.ok).toBe(true);
    const exoticR = await saveSystem.loadRaw<{ ok: boolean }>('exotic.json');
    expect(exoticR.ok && exoticR.data).toEqual({ ok: true });

    expect(metrics.postMessageCount).toBeGreaterThan(5);
    await saveSystem.dispose();
    expect(saveSystem.isUsingWorker).toBe(false);
    expect(metrics.terminatedCount).toBe(1);
  });

  it('falls back cleanly to main-thread codec in Node, under strict CSP, and after mid-flight worker errors', async () => {
    // 1. Default Node environment (no global Worker) -> automatic main-thread fallback
    const nodeCodec = createWorkerSaveCodec();
    expect(nodeCodec.isUsingWorker).toBe(false);
    const encoded = await nodeCodec.encodeBsavJson({ ok: 1 }, { compression: 'gzip' });
    expect((await nodeCodec.decodeBsavJson(encoded.bytes)).value).toEqual({ ok: 1 });
    nodeCodec.dispose();

    // 2. Strict CSP throwing during worker creation -> graceful main-thread fallback
    const cspCodec = createWorkerSaveCodec({
      workerFactory: () => {
        throw new Error('Refused to create a worker from blob: due to CSP');
      },
    });
    expect(cspCodec.isUsingWorker).toBe(false);
    expect((await cspCodec.encodeJson({ safe: true })).json).toContain('"safe": true');
    cspCodec.dispose();

    // 3. Mid-flight worker crash (`onerror`) recovers in-flight requests via main-thread fallback!
    const { factory, metrics } = createRealScriptSaveWorkerFactory();
    const crashingCodec = createWorkerSaveCodec({
      workerFactory: (url) => {
        const inner = factory(url);
        return {
          get onmessage() {
            return inner.onmessage;
          },
          set onmessage(fn) {
            inner.onmessage = fn;
          },
          get onerror() {
            return inner.onerror;
          },
          set onerror(fn) {
            inner.onerror = fn;
          },
          postMessage() {
            // Simulate worker crashing before replying
            queueMicrotask(() => {
              inner.onerror?.({ message: 'Out of memory' });
            });
          },
          terminate() {
            inner.terminate();
          },
        };
      },
    });
    expect(crashingCodec.isUsingWorker).toBe(true);
    const recoveredEnc = await crashingCodec.encodeBsavJson({ recovered: true });
    expect(crashingCodec.isUsingWorker).toBe(false);
    expect(metrics.terminatedCount).toBe(1);
    expect((await crashingCodec.decodeBsavJson(recoveredEnc.bytes)).value).toEqual({
      recovered: true,
    });
    crashingCodec.dispose();
  });

  it('supports includeChecksum: false on GameSaveCoordinator.saveRuntimeSlot to skip double Snapshot.checksum traversal', async () => {
    const Root = Schema.defineRoot('FastSaveGame');
    const clock = createBroughtClock(60, 'FastSaveGame/Time');
    const Score = Descriptor.ConstructedResource(z.int().min(0))('FastSaveGame/Score');
    const Game = Schema.bind(
      Schema.fragment({ resources: { Time: clock.Time, Score } }),
      Root,
    );
    const Tick = Game.Schedule(
      Clock.system(Game, { name: 'FastSaveGame/Tick', resource: clock.Time }),
    );
    const made = Game.Runtime.make({
      services: Game.Runtime.services(),
      resources: { Time: clock.start(), Score: 42 },
    });
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    expect(made.value.tick(Tick).ok).toBe(true);

    const store = createMemoryBackupStore();
    const saveSystem = createUnifiedSaveSystem({ store });
    const coordinator = createGameSaveCoordinator({
      saveSystem,
      gameId: 'fast-save-game',
    });

    const expectedChecksumRes = Snapshot.checksum(made.value);
    expect(expectedChecksumRes.ok).toBe(true);
    const expectedWorldChecksum = expectedChecksumRes.ok
      ? expectedChecksumRes.value
      : '';

    // Fast autosave with includeChecksum: false skips Snapshot.checksum!
    const fastRes = await coordinator.saveRuntimeSlot('autosave', made.value, {
      label: 'Autosave',
      includeChecksum: false,
    });
    expect(fastRes.ok).toBe(true);
    if (fastRes.ok) {
      expect(fastRes.worldChecksum).toBeUndefined();
      expect(fastRes.crc32).toMatch(/^[0-9a-f]{8}$/);
    }
    const fastEnv = await saveSystem.loadEnvelope(coordinator.resolveSlotKey('autosave'));
    expect(fastEnv.ok).toBe(true);
    if (fastEnv.ok) {
      // Envelope meta falls back to BSAV container CRC32 rather than Ritmo's worldChecksum.
      expect(fastEnv.data.meta.checksum).not.toBe(expectedWorldChecksum);
      expect(fastEnv.data.meta.checksum).toBe(fastEnv.crc32);
    }

    // Default save (includeChecksum: true) computes Snapshot.checksum as before!
    const fullRes = await coordinator.saveRuntimeSlot('manual', made.value, {
      label: 'Manual Save',
    });
    expect(fullRes.ok).toBe(true);
    if (fullRes.ok) {
      expect(fullRes.worldChecksum).toBe(expectedWorldChecksum);
    }
    const fullEnv = await saveSystem.loadEnvelope(coordinator.resolveSlotKey('manual'));
    expect(fullEnv.ok).toBe(true);
    if (fullEnv.ok) {
      expect(fullEnv.data.meta.checksum).toBe(expectedWorldChecksum);
    }

    // Fast autosave still restores into a fresh runtime cleanly!
    const fresh = Game.Runtime.make({
      services: Game.Runtime.services(),
      resources: { Time: clock.start(), Score: 0 },
    });
    expect(fresh.ok).toBe(true);
    if (!fresh.ok) return;

    const loaded = await coordinator.loadRuntimeSlot('autosave', fresh.value);
    expect(loaded.ok).toBe(true);
    const ReadScore = Game.Inspector(
      'FastSaveGame/Read',
      { resources: { score: Game.System.readResource(Score) } },
      ({ resources }) => resources.score.get(),
    );
    expect(Inspector.run(fresh.value, ReadScore)).toBe(42);
  });
});
