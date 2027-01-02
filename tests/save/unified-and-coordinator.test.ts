import { describe, expect, it, vi } from 'vitest';

import {
  Clock,
  Descriptor,
  Inspector,
  Random,
  Schema,
  Snapshot,
  createBroughtClock,
  z,
} from '../../src/core/index';
import {
  BroughtDiagnosticBundleSchema,
  createBroughtLogger,
  exportDiagnosticBundle,
} from '../../src/logging/index';
import {
  SaveChunkWriter,
  createAutoSaveStore,
  createDesktopBackupSaveStore,
  createGameSaveCoordinator,
  createIndexedDbSaveStore,
  createLocalStorageSaveStore,
  createMemoryBackupStore,
  createUnifiedSaveSystem,
  getBackupSaveKey,
  type BackupSaveStore,
  type WebStorageLike,
} from '../../src/save/index';
import type { BroughtDesktopStorageBridge } from '../../src/shared/types';

function createMockWebStorage(): WebStorageLike {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    key(index: number) {
      return [...map.keys()][index] ?? null;
    },
    getItem(k: string) {
      return map.get(k) ?? null;
    },
    setItem(k: string, v: string) {
      map.set(k, v);
    },
    removeItem(k: string) {
      map.delete(k);
    },
  };
}

function createMockIndexedDbFactory(): IDBFactory {
  const dbs = new Map<string, Map<string, Map<string, unknown>>>();

  const makeReq = <T>(executor: () => T): IDBRequest<T> => {
    const req: Record<string, unknown> = {
      result: undefined,
      error: null,
      onsuccess: null,
      onerror: null,
    };
    queueMicrotask(() => {
      try {
        req.result = executor();
        if (typeof req.onsuccess === 'function') {
          (req.onsuccess as () => void)();
        }
      } catch (err) {
        req.error = err;
        if (typeof req.onerror === 'function') {
          (req.onerror as () => void)();
        }
      }
    });
    return req as unknown as IDBRequest<T>;
  };

  return {
    open(dbName: string) {
      const openReq: Record<string, unknown> = {
        result: undefined,
        error: null,
        onupgradeneeded: null,
        onsuccess: null,
        onerror: null,
      };
      queueMicrotask(() => {
        let stores = dbs.get(dbName);
        const needsUpgrade = stores === undefined;
        if (stores === undefined) {
          stores = new Map();
          dbs.set(dbName, stores);
        }
        const activeStores = stores;

        const db: Record<string, unknown> = {
          objectStoreNames: {
            contains: (name: string) => activeStores.has(name),
          },
          createObjectStore: (name: string) => {
            if (!activeStores.has(name)) {
              activeStores.set(name, new Map());
            }
            return {};
          },
          close: () => {},
          transaction: (storeName: string) => {
            const storeMap = activeStores.get(storeName)!;
            let pendingOps = 0;
            const tx: Record<string, unknown> = {
              oncomplete: null,
              onerror: null,
              onabort: null,
              error: null,
              objectStore: () => ({
                get: (key: string) => makeReq(() => storeMap.get(key)),
                getAllKeys: () => makeReq(() => [...storeMap.keys()]),
                put: (value: unknown, key: string) => {
                  pendingOps += 1;
                  storeMap.set(key, value);
                  queueMicrotask(() => {
                    pendingOps -= 1;
                    if (pendingOps === 0 && typeof tx.oncomplete === 'function') {
                      (tx.oncomplete as () => void)();
                    }
                  });
                  return {};
                },
                delete: (key: string) => {
                  pendingOps += 1;
                  storeMap.delete(key);
                  queueMicrotask(() => {
                    pendingOps -= 1;
                    if (pendingOps === 0 && typeof tx.oncomplete === 'function') {
                      (tx.oncomplete as () => void)();
                    }
                  });
                  return {};
                },
              }),
            };
            return tx;
          },
        };

        openReq.result = db;
        if (needsUpgrade && typeof openReq.onupgradeneeded === 'function') {
          (openReq.onupgradeneeded as () => void)();
        }
        if (typeof openReq.onsuccess === 'function') {
          (openReq.onsuccess as () => void)();
        }
      });
      return openReq as unknown as IDBOpenDBRequest;
    },
  } as unknown as IDBFactory;
}

describe('brought/save 3-lane UnifiedSaveSystem, crash recovery, backends & GameSaveCoordinator', () => {
  it('round-trips all 3 lanes (Raw JSON, Envelope BSAV, Chunked BSAV) with Zod validation', async () => {
    const store = createMemoryBackupStore();
    const logger = createBroughtLogger({ level: 'debug' });
    const saveSystem = createUnifiedSaveSystem({
      store,
      logger,
      defaultCompression: 'gzip',
    });

    // Lane A: Raw human-editable JSON
    const SettingsSchema = z.object({
      masterVolume: z.number().min(0).max(1),
      vsync: z.boolean(),
      language: z.string(),
    });
    const rawWrite = await saveSystem.saveRaw(
      'settings.json',
      { masterVolume: 0.75, vsync: true, language: 'en' },
      { schema: SettingsSchema },
    );
    expect(rawWrite.ok).toBe(true);
    // Stored as pretty human-editable JSON on disk
    const storedRaw = await store.readRaw('settings.json');
    expect(storedRaw).toContain('\n  "masterVolume": 0.75');

    const rawLoad = await saveSystem.loadRaw('settings.json', {
      schema: SettingsSchema,
    });
    expect(rawLoad.ok).toBe(true);
    if (rawLoad.ok) {
      expect(rawLoad.loadedFromBackup).toBe(false);
      expect(rawLoad.data).toEqual({
        masterVolume: 0.75,
        vsync: true,
        language: 'en',
      });
    }

    // Invalid schema rejected before writing
    const badWrite = await saveSystem.saveRaw(
      'settings.json',
      { masterVolume: 5, vsync: true, language: 'en' },
      { schema: SettingsSchema },
    );
    expect(badWrite.ok).toBe(false);
    if (!badWrite.ok) {
      expect(badWrite.error).toBe('validation_failed');
    }

    // Lane B: BSAV + gzip + CRC32 + SaveSlotEnvelope + migration hook
    const ProfileSchema = z.object({
      name: z.string(),
      level: z.int().min(1),
      gems: z.int().min(0),
    });
    const envWrite = await saveSystem.saveEnvelope(
      'profile_1.bsav',
      { name: 'Ada', level: 12 },
      {
        schemaVersion: 1,
        compression: 'deflate',
        meta: { label: 'Act II', playtimeSeconds: 340 },
      },
    );
    expect(envWrite.ok).toBe(true);
    if (envWrite.ok) {
      expect(envWrite.crc32).toMatch(/^[0-9a-f]{8}$/);
    }

    const envLoad = await saveSystem.loadEnvelope('profile_1.bsav', {
      schema: ProfileSchema,
      migrate: (env, fromVer) => {
        if (fromVer < 2) {
          const old = env.snapshot as { name: string; level: number };
          return {
            ...env,
            meta: { ...env.meta, schemaVersion: 2 },
            snapshot: { ...old, gems: 100 },
          };
        }
        return env;
      },
    });
    expect(envLoad.ok).toBe(true);
    if (envLoad.ok) {
      expect(envLoad.loadedFromBackup).toBe(false);
      expect(envLoad.data.meta.label).toBe('Act II');
      expect(envLoad.data.snapshot).toEqual({
        name: 'Ada',
        level: 12,
        gems: 100,
      });
    }

    // Lane C: BSAV + SaveChunkWriter / SaveChunkReader + gzip + SoA arrays
    const tiles = new Uint16Array([10, 20, 30, 40, 50]);
    const chunkWrite = await saveSystem.saveChunked(
      'world_0.bsav',
      (writer: SaveChunkWriter) => {
        writer.writeJsonChunk('header', 1, { width: 5, height: 1 });
        writer.writeTypedArrayChunk('tiles', 2, tiles);
      },
      { schemaVersion: 3, compression: 'gzip' },
    );
    expect(chunkWrite.ok).toBe(true);

    const chunkLoad = await saveSystem.loadChunked('world_0.bsav');
    expect(chunkLoad.ok).toBe(true);
    if (chunkLoad.ok) {
      expect(chunkLoad.loadedFromBackup).toBe(false);
      expect(chunkLoad.schemaVersion).toBe(3);
      expect(chunkLoad.data.reader.find('header')?.asJson()).toEqual({
        width: 5,
        height: 1,
      });
      expect([
        ...chunkLoad.data.reader.find('tiles')!.asUint16Array(),
      ]).toEqual([10, 20, 30, 40, 50]);
    }

    expect(await saveSystem.listKeys()).toEqual([
      'profile_1.bsav',
      'settings.json',
      'world_0.bsav',
    ]);
  });

  it('serializes concurrent operations on the same slot strictly in FIFO order', async () => {
    const base = createMemoryBackupStore();
    const completionOrder: number[] = [];
    let writeCounter = 0;

    // Deliberately make earlier writes slower than later writes to prove FIFO queueing prevents races!
    const delayedStore: BackupSaveStore = {
      ...base,
      async writeWithBackup(key, data, createBackup) {
        const myIndex = ++writeCounter;
        const delayMs = myIndex === 1 ? 35 : myIndex === 2 ? 20 : 5;
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        await base.writeWithBackup(key, data, createBackup);
        completionOrder.push(myIndex);
      },
    };

    const saveSystem = createUnifiedSaveSystem({ store: delayedStore });

    // Fire 4 overlapping saves to the SAME slot without awaiting in between
    const p1 = saveSystem.saveRaw('autosave.json', { seq: 1 });
    const p2 = saveSystem.saveRaw('autosave.json', { seq: 2 });
    const p3 = saveSystem.saveRaw('autosave.json', { seq: 3 });
    const p4 = saveSystem.saveRaw('autosave.json', { seq: 4 });

    const results = await Promise.all([p1, p2, p3, p4]);
    expect(results.every((r) => r.ok)).toBe(true);
    expect(completionOrder).toEqual([1, 2, 3, 4]);

    const finalLoad = await saveSystem.loadRaw<{ seq: number }>('autosave.json');
    expect(finalLoad.ok).toBe(true);
    if (finalLoad.ok) {
      expect(finalLoad.data.seq).toBe(4);
    }
  });

  it('auto-recovers corrupt/missing primary from .bak across all 3 lanes and returns corrupted (NOT not_found) when primary is missing and .bak is corrupt', async () => {
    const store = createMemoryBackupStore();
    const logger = createBroughtLogger({ level: 'debug' });
    const saveSystem = createUnifiedSaveSystem({ store, logger });

    // --- 1. Corrupt primary -> auto-recover from .bak (Lane B envelope) ---
    await saveSystem.saveEnvelope('hero.bsav', { gold: 100 });
    await saveSystem.saveEnvelope('hero.bsav', { gold: 200 }); // rotates { gold: 100 } into hero.bsav.bak

    // Corrupt primary with garbage bytes -> listSlots() still discovers valid .bak metadata!
    await store.writeBytesRaw('hero.bsav', new Uint8Array([0xde, 0xad, 0xbe, 0xef]));

    const listedWithCorruptPrimary = await saveSystem.listSlots();
    expect(listedWithCorruptPrimary.map((m) => m.slotId)).toContain('hero.bsav');

    const recoveredEnv = await saveSystem.loadEnvelope<{ gold: number }>('hero.bsav');
    expect(recoveredEnv.ok).toBe(true);
    if (recoveredEnv.ok) {
      expect(recoveredEnv.loadedFromBackup).toBe(true);
      expect(recoveredEnv.data.snapshot.gold).toBe(100);
    }
    expect(saveSystem.getStats().totalBackupRecoveries).toBe(1);
    expect(logger.getEntries({ minLevel: 'warn' }).length).toBeGreaterThanOrEqual(1);

    // --- 2. Corrupt primary -> auto-recover from .bak (Lane A raw) ---
    await saveSystem.saveRaw('settings.json', { fov: 90 });
    await saveSystem.saveRaw('settings.json', { fov: 110 });
    await store.writeRaw('settings.json', '{ truncated-json');

    const recoveredRaw = await saveSystem.loadRaw<{ fov: number }>('settings.json');
    expect(recoveredRaw.ok).toBe(true);
    if (recoveredRaw.ok) {
      expect(recoveredRaw.loadedFromBackup).toBe(true);
      expect(recoveredRaw.data.fov).toBe(90);
    }
    expect(saveSystem.getStats().totalBackupRecoveries).toBe(2);

    // --- 3. Missing primary + valid .bak -> auto-recover (Lane C chunked) ---
    await saveSystem.saveChunked('world.bsav', (w) => {
      w.writeJsonChunk('meta', 1, { biome: 'forest' });
    });
    await saveSystem.saveChunked('world.bsav', (w) => {
      w.writeJsonChunk('meta', 1, { biome: 'desert' });
    });
    await store.removeRaw('world.bsav'); // delete primary only, leave .bak intact

    const recoveredChunked = await saveSystem.loadChunked('world.bsav');
    expect(recoveredChunked.ok).toBe(true);
    if (recoveredChunked.ok) {
      expect(recoveredChunked.loadedFromBackup).toBe(true);
      expect(recoveredChunked.data.reader.find('meta')?.asJson()).toEqual({
        biome: 'forest',
      });
    }
    expect(saveSystem.getStats().totalBackupRecoveries).toBe(3);

    // --- 4. CRITICAL Bring invariant: missing primary + corrupt .bak -> 'corrupted' (NOT 'not_found') ---
    await store.removeRaw('broken.bsav');
    await store.writeBytesRaw(
      getBackupSaveKey('broken.bsav'),
      new Uint8Array([0x42, 0x53, 0x41, 0x56, 0xff, 0xff]),
    );

    const missingPrimaryCorruptBak = await saveSystem.loadEnvelope('broken.bsav');
    expect(missingPrimaryCorruptBak.ok).toBe(false);
    if (!missingPrimaryCorruptBak.ok) {
      expect(missingPrimaryCorruptBak.error).toBe('corrupted');
      expect(missingPrimaryCorruptBak.error).not.toBe('not_found');
    }
    expect(saveSystem.getStats().totalCorruptions).toBe(1);
    expect(saveSystem.getStats().corruptSlots).toContain('broken.bsav');

    // Same invariant for Lane A raw
    await store.removeRaw('broken-raw.json');
    await store.writeRaw(getBackupSaveKey('broken-raw.json'), '<<<not json>>>');
    const brokenRaw = await saveSystem.loadRaw('broken-raw.json');
    expect(brokenRaw.ok).toBe(false);
    if (!brokenRaw.ok) {
      expect(brokenRaw.error).toBe('corrupted');
    }

    // Missing primary + missing .bak -> 'not_found'
    const absent = await saveSystem.loadEnvelope('does-not-exist.bsav');
    expect(absent.ok).toBe(false);
    if (!absent.ok) {
      expect(absent.error).toBe('not_found');
    }
  });

  it('supports LocalStorage, IndexedDB, Desktop bridge, and Auto-selection storage backends', async () => {
    // LocalStorage store
    const mockStorage = createMockWebStorage();
    const lsStore = createLocalStorageSaveStore({
      namespace: 'mygame',
      storage: mockStorage,
    });
    await lsStore.writeWithBackup('cfg.json', '{"a":1}');
    await lsStore.writeWithBackup('cfg.json', '{"a":2}');
    expect(await lsStore.readRaw('cfg.json')).toBe('{"a":2}');
    expect(await lsStore.readBackup('cfg.json')).toBe('{"a":1}');
    expect(await lsStore.listKeys()).toEqual(['cfg.json']);

    // IndexedDB store (native Uint8Array + atomic .bak)
    const mockIdb = createMockIndexedDbFactory();
    const idbStore = createIndexedDbSaveStore({
      dbName: 'test-db',
      indexedDB: mockIdb,
    });
    await idbStore.writeBytesWithBackup('bin.bsav', new Uint8Array([1, 2, 3]));
    await idbStore.writeBytesWithBackup('bin.bsav', new Uint8Array([4, 5, 6]));
    expect(await idbStore.readBytes('bin.bsav')).toEqual(new Uint8Array([4, 5, 6]));
    expect(await idbStore.readBackupBytes('bin.bsav')).toEqual(
      new Uint8Array([1, 2, 3]),
    );
    expect(await idbStore.listKeys()).toEqual(['bin.bsav']);
    idbStore.dispose?.();

    // Desktop bridge store
    const disk = new Map<string, string>();
    const revealSpy = vi.fn(async () => true);
    const desktopStorageBridge: BroughtDesktopStorageBridge = {
      read: async (k) => disk.get(k) ?? null,
      write: async (k, v) => {
        disk.set(k, v);
      },
      remove: async (k) => {
        disk.delete(k);
      },
      list: async () => [...disk.keys()],
      revealDir: revealSpy,
    };
    const desktopStore = createDesktopBackupSaveStore(desktopStorageBridge);
    await desktopStore.writeWithBackup('slot_1.bsav', 'v1');
    await desktopStore.writeWithBackup('slot_1.bsav', 'v2');
    expect(await desktopStore.readBackup('slot_1.bsav')).toBe('v1');
    expect(await desktopStore.listKeys()).toEqual(['slot_1.bsav']);
    expect(await desktopStore.revealStorageDir?.()).toBe(true);
    expect(revealSpy).toHaveBeenCalledTimes(1);

    // Auto selection priority: Desktop -> IndexedDB -> LocalStorage -> Memory
    expect(
      createAutoSaveStore({
        desktopBridge: { isDesktop: true, storage: desktopStorageBridge },
        indexedDB: mockIdb,
        localStorage: mockStorage,
      }).backend,
    ).toBe('desktop');

    expect(
      createAutoSaveStore({
        desktopBridge: null,
        indexedDB: mockIdb,
        localStorage: mockStorage,
      }).backend,
    ).toBe('web');

    expect(
      createAutoSaveStore({
        desktopBridge: null,
        indexedDB: null,
        localStorage: mockStorage,
      }).backend,
    ).toBe('web');

    const fallbackMem = createAutoSaveStore({
      desktopBridge: null,
      indexedDB: null,
      localStorage: null,
    });
    expect(fallbackMem.backend).toBe('memory');
    expect(fallbackMem.isHeadless).toBe(true);
  });

  it('coordinates Ritmo Snapshot + migrations, settings, LiveOps, portable export/import transfer, and diagnostic bundles', async () => {
    // --- Build a Ritmo v1 world & a Ritmo v2 world with Snapshot.migrations ---
    const RootV1 = Schema.defineRoot('CoordGame');
    const clock = createBroughtClock(60, 'CoordGame/Time');
    const Gold = Descriptor.ConstructedResource(z.int().min(0))(
      'CoordGame/Gold',
    );
    const Rng = Descriptor.ConstructedResource(Random.codec)('CoordGame/Rng');

    const GameV1 = Schema.bind(
      Schema.fragment({
        resources: { Time: clock.Time, Gold, Rng },
      }),
      RootV1,
    );

    const EarnGold = GameV1.System(
      'CoordGame/EarnGold',
      {
        resources: {
          gold: GameV1.System.writeResource(Gold),
          rng: GameV1.System.writeResource(Rng),
        },
      },
      ({ resources }) => {
        const gain = Random.draw(resources.rng).integer(10, 20);
        resources.gold.set(resources.gold.get() + gain);
      },
    );

    const updateV1 = GameV1.Schedule(
      Clock.system(GameV1, { name: 'CoordGame/Tick', resource: clock.Time }),
      EarnGold,
    );

    const madeV1 = GameV1.Runtime.make({
      services: GameV1.Runtime.services(),
      resources: { Time: clock.start(), Gold: 50, Rng: Random.seed(777) },
    });
    expect(madeV1.ok).toBe(true);
    if (!madeV1.ok) return;

    for (let i = 0; i < 10; i++) {
      expect(madeV1.value.tick(updateV1).ok).toBe(true);
    }

    const ReadV1 = GameV1.Inspector(
      'CoordGame/ReadV1',
      {
        resources: {
          time: GameV1.System.readResource(clock.Time),
          gold: GameV1.System.readResource(Gold),
        },
      },
      ({ resources }) => ({
        step: resources.time.get().step,
        gold: resources.gold.get(),
      }),
    );
    const stateV1 = Inspector.run(madeV1.value, ReadV1);
    expect(stateV1.step).toBe(10);
    expect(stateV1.gold).toBeGreaterThan(50);

    // Set up coordinator with Settings + LiveOps + Ritmo slots
    const SettingsSchema = z.object({ music: z.number(), sfx: z.number() });
    const LiveOpsSchema = z.object({ playerId: z.string(), gems: z.int() });

    const logger = createBroughtLogger({ level: 'info' });
    const storeA = createMemoryBackupStore();
    const saveSystemA = createUnifiedSaveSystem({ store: storeA, logger });
    const coordinatorA = createGameSaveCoordinator({
      saveSystem: saveSystemA,
      logger,
      gameId: 'coord-game',
      gameVersion: '2.0.0',
      settingsSchema: SettingsSchema,
      defaultSettings: { music: 0.8, sfx: 0.9 },
      liveOpsSchema: LiveOpsSchema,
    });

    // Default settings returned when absent
    const initSettings = await coordinatorA.loadSettingsOrDefault();
    expect(initSettings.usedDefault).toBe(true);
    expect(initSettings.settings).toEqual({ music: 0.8, sfx: 0.9 });

    expect((await coordinatorA.saveSettings({ music: 0.5, sfx: 0.6 })).ok).toBe(
      true,
    );
    expect(
      (await coordinatorA.saveLiveOps({ playerId: 'p-1', gems: 42 })).ok,
    ).toBe(true);

    // Save v1 Ritmo world into slot '1'
    const savedSlot = await coordinatorA.saveRuntimeSlot('1', madeV1.value, {
      label: 'Chapter 1',
      playtimeSteps: stateV1.step,
    });
    expect(savedSlot.ok).toBe(true);

    // Build Ritmo v2 runtime adding a new `Gems` resource migrated from v1 snapshots!
    const RootV2 = Schema.defineRoot('CoordGame');
    const Gems = Descriptor.ConstructedResource(z.int().min(0))(
      'CoordGame/Gems',
    );
    const GameV2 = Schema.bind(
      Schema.fragment({
        resources: { Time: clock.Time, Gold, Rng, Gems },
      }),
      RootV2,
    );
    const ReadV2 = GameV2.Inspector(
      'CoordGame/ReadV2',
      {
        resources: {
          time: GameV2.System.readResource(clock.Time),
          gold: GameV2.System.readResource(Gold),
          gems: GameV2.System.readResource(Gems),
        },
      },
      ({ resources }) => ({
        step: resources.time.get().step,
        gold: resources.gold.get(),
        gems: resources.gems.get(),
      }),
    );

    const migrationsV2 = Snapshot.migrations(
      'coordgame-v2-fp-01',
      Snapshot.migration(1, (save) => ({
        ...save,
        resources: {
          ...save.resources,
          'CoordGame/Gems': 250,
        },
      })),
    );

    const madeV2 = GameV2.Runtime.make({
      services: GameV2.Runtime.services(),
      resources: {
        Time: clock.start(),
        Gold: 0,
        Rng: Random.seed(1),
        Gems: 0,
      },
      saves: migrationsV2,
    });
    expect(madeV2.ok).toBe(true);
    if (!madeV2.ok) return;

    // Load v1 slot into v2 runtime -> Snapshot.migrations upgrades seamlessly!
    const restoredV2 = await coordinatorA.loadRuntimeSlot('1', madeV2.value);
    expect(restoredV2.ok).toBe(true);
    if (restoredV2.ok) {
      expect(restoredV2.loadedFromBackup).toBe(false);
      expect(restoredV2.meta.label).toBe('Chapter 1');
    }

    const stateV2 = Inspector.run(madeV2.value, ReadV2);
    expect(stateV2).toEqual({
      step: stateV1.step,
      gold: stateV1.gold,
      gems: 250,
    });

    // Export portable transfer bundle & import into a brand-new device store
    const exported = await coordinatorA.exportTransferBundle();
    expect(exported.bundle.format).toBe('brought-save-transfer');
    expect(exported.bundle.crc32).toMatch(/^[0-9a-f]{8}$/);

    const storeB = createMemoryBackupStore();
    const saveSystemB = createUnifiedSaveSystem({ store: storeB });
    const coordinatorB = createGameSaveCoordinator({
      saveSystem: saveSystemB,
      gameId: 'coord-game',
      settingsSchema: SettingsSchema,
      liveOpsSchema: LiveOpsSchema,
    });

    // Tampered transfer payload MUST be rejected via CRC32 mismatch before mutating target store
    const tamperedJson = exported.json.replace('"gems": 42', '"gems": 999999');
    const tamperedResult = await coordinatorB.importTransferBundle(tamperedJson);
    expect(tamperedResult.ok).toBe(false);
    if (!tamperedResult.ok) {
      expect(tamperedResult.error).toBe('corrupted');
    }
    expect(await storeB.listKeys()).toEqual([]);

    // Wrong gameId rejected unless explicitly allowed
    const wrongGameCoordinator = createGameSaveCoordinator({
      saveSystem: createUnifiedSaveSystem({ store: createMemoryBackupStore() }),
      gameId: 'different-game',
    });
    const mismatch = await wrongGameCoordinator.importTransferBundle(
      exported.json,
    );
    expect(mismatch.ok).toBe(false);
    if (!mismatch.ok) {
      expect(mismatch.error).toBe('game_mismatch');
    }

    // Valid transfer imports settings, liveops, and Ritmo world slot identically!
    const imported = await coordinatorB.importTransferBundle(exported.json);
    expect(imported).toEqual({
      ok: true,
      importedSettings: true,
      importedLiveOps: true,
      importedSlots: ['1'],
    });

    const settingsB = await coordinatorB.loadSettings();
    expect(settingsB.ok && settingsB.data).toEqual({ music: 0.5, sfx: 0.6 });

    const liveOpsB = await coordinatorB.loadLiveOps();
    expect(liveOpsB.ok && liveOpsB.data.snapshot).toEqual({
      playerId: 'p-1',
      gems: 42,
    });

    // Restore transferred Ritmo slot into another v2 runtime
    const madeV2B = GameV2.Runtime.make({
      services: GameV2.Runtime.services(),
      resources: {
        Time: clock.start(),
        Gold: 0,
        Rng: Random.seed(1),
        Gems: 0,
      },
      saves: migrationsV2,
    });
    expect(madeV2B.ok).toBe(true);
    if (!madeV2B.ok) return;

    const loadOnDeviceB = await coordinatorB.loadRuntimeSlot('1', madeV2B.value);
    expect(loadOnDeviceB.ok).toBe(true);
    expect(Inspector.run(madeV2B.value, ReadV2)).toEqual(stateV2);

    // Corrupting primary of a Ritmo slot auto-recovers from .bak cleanly
    await coordinatorB.saveRuntimeSlot('1', madeV2B.value, { label: 'Second Save' });
    await storeB.writeBytesRaw(
      coordinatorB.resolveSlotKey('1'),
      new Uint8Array([0x00, 0x11, 0x22, 0x33]),
    );
    const recoveredRitmoSlot = await coordinatorB.loadRuntimeSlot(
      '1',
      madeV2B.value,
    );
    expect(recoveredRitmoSlot.ok).toBe(true);
    if (recoveredRitmoSlot.ok) {
      expect(recoveredRitmoSlot.loadedFromBackup).toBe(true);
    }

    // Legacy plain-JSON SaveSlotEnvelope interop
    await storeB.writeRaw(
      'legacy.json',
      JSON.stringify({
        formatVersion: 1,
        meta: { slotId: 'legacy.json', savedAt: '2026-01-01T00:00:00.000Z' },
        snapshot: { score: 9001 },
      }),
    );
    const legacyLoad = await saveSystemB.loadEnvelope<{ score: number }>(
      'legacy.json',
    );
    expect(legacyLoad.ok).toBe(true);
    if (legacyLoad.ok) {
      expect(legacyLoad.data.snapshot.score).toBe(9001);
    }

    // deleteRuntimeSlot removes primary & .bak cleanly
    expect(await saveSystemB.hasSlot(coordinatorB.resolveSlotKey('1'))).toBe(true);
    await coordinatorB.deleteRuntimeSlot('1');
    expect(await saveSystemB.hasSlot(coordinatorB.resolveSlotKey('1'))).toBe(false);

    // Cross-subsystem check: saveSystem.getDiagnosticSummary() plugs straight into exportDiagnosticBundle!
    const diagBundle = await exportDiagnosticBundle({
      game: { id: 'coord-game', name: 'Coord Game', version: '2.0.0' },
      logger,
      saves: await saveSystemA.getDiagnosticSummary(),
    });
    expect(BroughtDiagnosticBundleSchema.parse(diagBundle).saves?.slots?.length).toBeGreaterThanOrEqual(
      1,
    );
  });

  it('writes and reads envelopes & chunks cleanly when CompressionStream is absent (falling back to uncompressed BSAV)', async () => {
    const store = createMemoryBackupStore();
    const logger = createBroughtLogger({ level: 'debug' });
    const saveSystem = createUnifiedSaveSystem({
      store,
      logger,
      defaultCompression: 'gzip',
    });

    // Write one genuinely compressed slot before disabling streams to verify strict decode failure.
    expect((await saveSystem.saveEnvelope('precompressed.bsav', { stage: 9 })).ok).toBe(true);

    const g = globalThis as {
      CompressionStream?: typeof CompressionStream;
      DecompressionStream?: typeof DecompressionStream;
    };
    const origCompress = g.CompressionStream;
    const origDecompress = g.DecompressionStream;

    try {
      g.CompressionStream = undefined;

      // Envelope save falls back cleanly to 'none' instead of failing with io_error.
      const envWrite = await saveSystem.saveEnvelope('fallback_env.bsav', {
        hero: 'Lyra',
        score: 4200,
      });
      expect(envWrite.ok).toBe(true);
      if (envWrite.ok) {
        expect(envWrite.compression).toBe('none');
        expect(envWrite.compressionFallback).toBe(true);
      }

      const envLoad = await saveSystem.loadEnvelope<{ hero: string; score: number }>(
        'fallback_env.bsav',
      );
      expect(envLoad.ok).toBe(true);
      if (envLoad.ok) {
        expect(envLoad.data.snapshot).toEqual({ hero: 'Lyra', score: 4200 });
      }

      // Chunked save falls back cleanly to 'none' too.
      const chunkWrite = await saveSystem.saveChunked('fallback_chunk.bsav', (w) => {
        w.writeJsonChunk('meta', 1, { area: 'caverns' });
      });
      expect(chunkWrite.ok).toBe(true);
      if (chunkWrite.ok) {
        expect(chunkWrite.compression).toBe('none');
        expect(chunkWrite.compressionFallback).toBe(true);
      }

      const chunkLoad = await saveSystem.loadChunked('fallback_chunk.bsav');
      expect(chunkLoad.ok).toBe(true);
      if (chunkLoad.ok) {
        expect(chunkLoad.data.reader.find('meta')?.asJson()).toEqual({ area: 'caverns' });
      }

      expect(logger.getEntries({ minLevel: 'warn' }).length).toBeGreaterThanOrEqual(2);

      // Reading a previously gzip-compressed payload without DecompressionStream fails strictly.
      g.DecompressionStream = undefined;
      const failedLoad = await saveSystem.loadEnvelope('precompressed.bsav');
      expect(failedLoad.ok).toBe(false);
      if (!failedLoad.ok) {
        expect(failedLoad.error).toBe('corrupted');
      }
    } finally {
      g.CompressionStream = origCompress;
      g.DecompressionStream = origDecompress;
    }
  });
});
