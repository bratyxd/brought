import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  getSteamBridge,
  isSteamRuntime,
} from '../../src/core/runtime';
import {
  BROUGHT_IPC_CHANNELS,
  configureElectronForSteam,
  configureWebGpuForElectron,
  createSteamMainBridge,
  detectSteamDeckEnv,
  registerSteamIpcHandlers,
  resolveUserDataStorageRoot,
} from '../../src/electron/index';
import { createBroughtLogger } from '../../src/logging/index';
import {
  SaveChunkWriter,
  createMemoryBackupStore,
  createUnifiedSaveSystem,
} from '../../src/save/index';
import {
  createMockSteamBridge,
  createSteamCloudSaveStore,
  createSteamService,
  sanitizeSteamId,
  scopeStorageNamespaceForSteam,
} from '../../src/steam/index';
import type { BroughtSteamBridge } from '../../src/shared/types';

const originalBroughtDesktop = (globalThis as { broughtDesktop?: unknown }).broughtDesktop;

afterEach(() => {
  const g = globalThis as { broughtDesktop?: unknown };
  if (originalBroughtDesktop === undefined) {
    delete g.broughtDesktop;
  } else {
    g.broughtDesktop = originalBroughtDesktop;
  }
});

describe('brought/steam client service, mock bridge & namespace scoping', () => {
  it('degrades cleanly to safe no-ops on Web / non-Steam runtimes and never throws on bridge errors', async () => {
    delete (globalThis as { broughtDesktop?: unknown }).broughtDesktop;
    expect(isSteamRuntime()).toBe(false);
    expect(getSteamBridge()).toBeUndefined();

    const webSteam = createSteamService();
    expect(webSteam.hasBridge).toBe(false);
    expect(await webSteam.isAvailable()).toBe(false);
    expect(await webSteam.getUserInfo()).toBeNull();
    expect(await webSteam.isSteamDeck()).toBe(false);
    expect(await webSteam.unlockAchievement('ACH_WIN')).toBe(false);
    expect(await webSteam.clearAchievement('ACH_WIN')).toBe(false);
    expect(await webSteam.getAchievement('ACH_WIN')).toBe(false);
    expect(await webSteam.getStatInt('kills')).toBeNull();
    expect(await webSteam.setStatInt('kills', 5)).toBe(false);
    expect(await webSteam.incrementStatInt('kills', 1)).toBeNull();
    expect(await webSteam.storeStats()).toBe(false);
    expect(await webSteam.unlockAchievementAndStore('ACH_WIN')).toBe(false);
    expect(await webSteam.setRichPresence('status', 'In Menu')).toBe(false);
    expect(await webSteam.clearRichPresence('status')).toBe(false);
    expect(await webSteam.cloudIsEnabled()).toBe(false);
    expect(await webSteam.cloudReadFile('save.bsav')).toBeNull();
    expect(await webSteam.cloudWriteFile('save.bsav', 'data')).toBe(false);
    expect(await webSteam.cloudDeleteFile('save.bsav')).toBe(false);
    expect(await webSteam.cloudListFiles()).toEqual([]);
    expect(await webSteam.showGamepadTextInput({ description: 'Name' })).toBeNull();
    expect(await webSteam.getScopedStorageNamespace('star-drifter')).toBe('star-drifter');

    // Throwing bridge must also never reject/throw through createSteamService
    const failingBridge: BroughtSteamBridge = {
      isAvailable: async () => {
        throw new Error('ipc closed');
      },
      getUserInfo: async () => {
        throw new Error('ipc closed');
      },
      isSteamDeck: async () => {
        throw new Error('ipc closed');
      },
      unlockAchievement: async () => {
        throw new Error('ipc closed');
      },
      clearAchievement: async () => {
        throw new Error('ipc closed');
      },
      getAchievement: async () => {
        throw new Error('ipc closed');
      },
      getStatInt: async () => {
        throw new Error('ipc closed');
      },
      setStatInt: async () => {
        throw new Error('ipc closed');
      },
      storeStats: async () => {
        throw new Error('ipc closed');
      },
      setRichPresence: async () => {
        throw new Error('ipc closed');
      },
      cloudIsEnabled: async () => {
        throw new Error('ipc closed');
      },
      cloudReadFile: async () => {
        throw new Error('ipc closed');
      },
      cloudWriteFile: async () => {
        throw new Error('ipc closed');
      },
      cloudDeleteFile: async () => {
        throw new Error('ipc closed');
      },
      cloudListFiles: async () => {
        throw new Error('ipc closed');
      },
      showGamepadTextInput: async () => {
        throw new Error('ipc closed');
      },
    };

    const faultTolerant = createSteamService({ bridge: failingBridge });
    expect(faultTolerant.hasBridge).toBe(true);
    expect(await faultTolerant.isAvailable()).toBe(false);
    expect(await faultTolerant.getUserInfo()).toBeNull();
    expect(await faultTolerant.unlockAchievement('ACH_1')).toBe(false);
    expect(await faultTolerant.getStatInt('runs')).toBeNull();
    expect(await faultTolerant.cloudListFiles()).toEqual([]);
    expect(await faultTolerant.showGamepadTextInput()).toBeNull();
  });

  it('operates stateful achievements, stats, rich presence, cloud, OSK, and auto-discovery via createMockSteamBridge', async () => {
    const mock = createMockSteamBridge({
      steamId: '76561198012345678',
      personaName: 'CaptainNova',
      isSteamDeck: true,
      appId: 123456,
      cloudEnabled: true,
      initialAchievements: { ACH_TUTORIAL: true },
      initialStats: { wins: 3 },
      initialCloudFiles: { 'prefs.json': '{"theme":"dark"}' },
      gamepadTextInputHandler: (opts) => `${opts?.existingText ?? ''}DeckInput`,
    });

    // Attach onto globalThis.broughtDesktop to test auto-discovery
    (globalThis as { broughtDesktop?: unknown }).broughtDesktop = {
      isDesktop: true,
      platform: 'linux',
      versions: { electron: '45.8.2', chrome: '140.0.0', node: '24.0.0' },
      getWindowMode: async () => 'borderless',
      setWindowMode: async (m: string) => m,
      toggleWindowMode: async () => 'windowed',
      isFocused: async () => true,
      quit: async () => {},
      onWindowModeChange: () => () => {},
      steam: mock,
    };

    expect(isSteamRuntime()).toBe(true);
    expect(getSteamBridge()).toBe(mock);

    const steam = createSteamService();
    expect(steam.hasBridge).toBe(true);
    expect(await steam.isAvailable()).toBe(true);
    expect(await steam.isSteamDeck()).toBe(true);
    expect(await steam.getUserInfo()).toEqual({
      steamId: '76561198012345678',
      personaName: 'CaptainNova',
      isSteamDeck: true,
      appId: 123456,
    });
    expect(await steam.getScopedStorageNamespace('star-drifter')).toBe(
      'star-drifter-steam-76561198012345678',
    );

    // Achievements
    expect(await steam.getAchievement('ACH_TUTORIAL')).toBe(true);
    expect(await steam.getAchievement('ACH_BOSS')).toBe(false);
    expect(await steam.unlockAchievementAndStore('ACH_BOSS')).toBe(true);
    expect(await steam.getAchievement('ACH_BOSS')).toBe(true);
    expect(mock.getStoreStatsCallCount()).toBe(1);
    expect(await steam.clearAchievement('ACH_TUTORIAL')).toBe(true);
    expect(mock.getAchievementsSnapshot()).toEqual({
      ACH_TUTORIAL: false,
      ACH_BOSS: true,
    });

    // Stats
    expect(await steam.getStatInt('wins')).toBe(3);
    expect(await steam.incrementStatInt('wins', 2)).toBe(5);
    expect(await steam.getStatInt('wins')).toBe(5);
    expect(mock.getStoreStatsCallCount()).toBe(2);
    expect(await steam.setStatInt('score', 99.9)).toBe(true);
    expect(mock.getStatsSnapshot()).toEqual({ wins: 5, score: 99 });

    // Rich presence
    expect(await steam.setRichPresence('status', 'In Arena')).toBe(true);
    expect(mock.getRichPresenceSnapshot()).toEqual({ status: 'In Arena' });
    expect(await steam.clearRichPresence('status')).toBe(true);
    expect(mock.getRichPresenceSnapshot()).toEqual({});

    // Cloud
    expect(await steam.cloudIsEnabled()).toBe(true);
    expect(await steam.cloudReadFile('prefs.json')).toBe('{"theme":"dark"}');
    expect(await steam.cloudWriteFile('slot1.txt', 'hello')).toBe(true);
    expect(await steam.cloudListFiles()).toEqual([
      { name: 'prefs.json', size: 16 },
      { name: 'slot1.txt', size: 5 },
    ]);
    expect(await steam.cloudDeleteFile('slot1.txt')).toBe(true);
    expect(await steam.cloudReadFile('slot1.txt')).toBeNull();

    // Steam Deck OSK
    expect(
      await steam.showGamepadTextInput({ description: 'Hero Name', existingText: 'Ada-' }),
    ).toBe('Ada-DeckInput');

    // Availability toggle & reset
    mock.setAvailable(false);
    expect(await steam.isAvailable()).toBe(false);
    expect(await steam.getUserInfo()).toBeNull();
    expect(await steam.cloudIsEnabled()).toBe(false);

    mock.reset();
    expect(await steam.isAvailable()).toBe(true);
    expect(await steam.getStatInt('wins')).toBe(3);
    expect(mock.getStoreStatsCallCount()).toBe(0);
  });

  it('normalizes Steam-ID storage namespaces safely against traversal and invalid chars', () => {
    expect(sanitizeSteamId('76561198012345678')).toBe('76561198012345678');
    expect(sanitizeSteamId('../7656:1198/abc\\def')).toBe('76561198abcdef');
    expect(sanitizeSteamId('../../../')).toBeNull();
    expect(sanitizeSteamId(null)).toBeNull();
    expect(sanitizeSteamId(undefined)).toBeNull();

    expect(scopeStorageNamespaceForSteam('my-game', '76561198012345678')).toBe(
      'my-game-steam-76561198012345678',
    );
    expect(scopeStorageNamespaceForSteam('my-game', null)).toBe('my-game');
    expect(scopeStorageNamespaceForSteam('my-game', '')).toBe('my-game');
    expect(scopeStorageNamespaceForSteam('my-game', '../../..')).toBe('my-game');
    expect(scopeStorageNamespaceForSteam('  My Game!!  ', '999:888')).toBe(
      'My-Game-steam-999888',
    );
    expect(scopeStorageNamespaceForSteam('   ', '42')).toBe('brought-steam-42');
  });
});

describe('brought/steam Steam Cloud BackupSaveStore (createSteamCloudSaveStore)', () => {
  it('round-trips Raw JSON, Envelope BSAV, and Chunked BSAV via UnifiedSaveSystem with .bak recovery and write-through', async () => {
    const mockBridge = createMockSteamBridge({ cloudEnabled: true });
    const localFallback = createMemoryBackupStore();
    const logger = createBroughtLogger({ level: 'debug' });

    const cloudStore = createSteamCloudSaveStore({
      bridge: mockBridge,
      fallback: localFallback,
      prefix: 'saves',
      writeThroughLocal: true,
    });

    expect(cloudStore.backend).toBe('steam-cloud');

    const saveSystem = createUnifiedSaveSystem({
      store: cloudStore,
      logger,
      defaultCompression: 'gzip',
    });

    // Lane A: Raw human-editable JSON stored verbatim in Steam Cloud under saves/
    const rawWrite = await saveSystem.saveRaw('settings.json', { volume: 0.8, vsync: true });
    expect(rawWrite.ok).toBe(true);
    const cloudFiles = mockBridge.getCloudFilesSnapshot();
    expect(cloudFiles['saves/settings.json']).toContain('"volume": 0.8');
    // Mirrored to local fallback
    expect(await localFallback.readRaw('settings.json')).toContain('"volume": 0.8');

    // Lane B: Binary BSAV Envelope (v1 -> v2 rotates .bak)
    expect((await saveSystem.saveEnvelope('hero.bsav', { gold: 100, act: 1 })).ok).toBe(true);
    expect((await saveSystem.saveEnvelope('hero.bsav', { gold: 250, act: 2 })).ok).toBe(true);

    const cloudAfterV2 = mockBridge.getCloudFilesSnapshot();
    expect(cloudAfterV2['saves/hero.bsav']?.startsWith('BSAV_B64:')).toBe(true);
    expect(cloudAfterV2['saves/hero.bsav.bak']?.startsWith('BSAV_B64:')).toBe(true);

    // listKeys excludes .bak and strips prefix cleanly
    expect(await saveSystem.listKeys()).toEqual(['hero.bsav', 'settings.json']);

    // Corrupt primary directly in Steam Cloud -> automatic .bak recovery!
    await mockBridge.cloudWriteFile('saves/hero.bsav', 'BSAV_B64:AAAA');
    const recovered = await saveSystem.loadEnvelope<{ gold: number; act: number }>('hero.bsav');
    expect(recovered.ok).toBe(true);
    if (recovered.ok) {
      expect(recovered.loadedFromBackup).toBe(true);
      expect(recovered.data.snapshot).toEqual({ gold: 100, act: 1 });
    }
    expect(saveSystem.getStats().totalBackupRecoveries).toBe(1);

    // Lane C: Chunked binary BSAV round-trip
    const chunkRes = await saveSystem.saveChunked('world.bsav', (w: SaveChunkWriter) => {
      w.writeJsonChunk('meta', 1, { biome: 'tundra' });
      w.writeTypedArrayChunk('heights', 1, new Float32Array([1.5, 2.5, 3.5]));
    });
    expect(chunkRes.ok).toBe(true);
    const loadedChunk = await saveSystem.loadChunked('world.bsav');
    expect(loadedChunk.ok).toBe(true);
    if (loadedChunk.ok) {
      expect(loadedChunk.data.reader.find('meta')?.asJson()).toEqual({ biome: 'tundra' });
      expect([...loadedChunk.data.reader.find('heights')!.asFloat32Array()]).toEqual([
        1.5, 2.5, 3.5,
      ]);
    }

    // Offline / Cloud-disabled seamless fallback reads mirrored local copy!
    mockBridge.setCloudEnabled(false);
    const offlineRaw = await saveSystem.loadRaw<{ volume: number; vsync: boolean }>('settings.json');
    expect(offlineRaw.ok).toBe(true);
    if (offlineRaw.ok) {
      expect(offlineRaw.data).toEqual({ volume: 0.8, vsync: true });
    }
    const offlineChunk = await saveSystem.loadChunked('world.bsav');
    expect(offlineChunk.ok).toBe(true);

    // Deleting when back online removes from both Steam Cloud and local fallback
    mockBridge.setCloudEnabled(true);
    await saveSystem.deleteSlot('world.bsav');
    expect(await mockBridge.cloudReadFile('saves/world.bsav')).toBeNull();
    expect(await localFallback.readBytes('world.bsav')).toBeNull();
  });

  it('supports writeThroughLocal: false and seamless Web fallback when no Steam bridge exists', async () => {
    const mockBridge = createMockSteamBridge({ cloudEnabled: true });
    const localFallback = createMemoryBackupStore();

    const cloudOnly = createSteamCloudSaveStore({
      bridge: mockBridge,
      fallback: localFallback,
      writeThroughLocal: false,
    });

    await cloudOnly.writeBytesWithBackup('slot.bsav', new Uint8Array([1, 2, 3, 4]));
    expect(await cloudOnly.readBytes('slot.bsav')).toEqual(new Uint8Array([1, 2, 3, 4]));
    // Local fallback untouched when writeThroughLocal is false
    expect(await localFallback.readBytes('slot.bsav')).toBeNull();

    // SaveSlot helper methods work directly on Steam Cloud store
    await cloudOnly.saveSlot('auto', {
      formatVersion: 1,
      meta: { slotId: 'auto', savedAt: '2027-01-01T00:00:00.000Z' },
      snapshot: { level: 7 },
    });
    expect(await cloudOnly.hasSlot('auto')).toBe(true);
    expect((await cloudOnly.loadSlot<{ level: number }>('auto'))?.snapshot.level).toBe(7);
    expect((await cloudOnly.listSlots()).map((m) => m.slotId)).toEqual(['auto']);
    await cloudOnly.deleteSlot('auto');
    expect(await cloudOnly.hasSlot('auto')).toBe(false);

    // Web fallback (bridge: null) routes seamlessly to fallback store
    const webStore = createSteamCloudSaveStore({
      bridge: null,
      fallback: localFallback,
    });
    await webStore.writeWithBackup('web-settings.json', '{"lang":"en"}');
    expect(await localFallback.readRaw('web-settings.json')).toBe('{"lang":"en"}');
    expect(await webStore.readRaw('web-settings.json')).toBe('{"lang":"en"}');
  });
});

describe('brought/electron Steam host bridge, Steam Deck flags, IPC & scoped storage', () => {
  it('handles disabled config, missing steamworks.js, init failure, and restartAppIfNecessary cleanly', async () => {
    // 1. Disabled config
    const disabled = await createSteamMainBridge({ enabled: false });
    expect(disabled.available).toBe(false);
    expect(disabled.shouldRestart).toBe(false);
    expect(disabled.unavailableReason).toBe('disabled');
    expect(await disabled.isAvailable()).toBe(false);
    expect(await disabled.getUserInfo()).toBeNull();

    // 2. Missing steamworks.js peer dependency -> graceful no-op + warning
    const warnings: string[] = [];
    const missing = await createSteamMainBridge(
      { enabled: true, appId: 480 },
      {
        loader: async () => {
          throw new Error("Cannot find package 'steamworks.js'");
        },
        env: { SteamDeck: '1' },
        onWarn: (msg) => warnings.push(msg),
      },
    );
    expect(missing.available).toBe(false);
    expect(missing.unavailableReason).toBe('module_not_found');
    expect(missing.steamDeck).toBe(true);
    expect(await missing.isSteamDeck()).toBe(true);
    expect(warnings.length).toBe(1);

    // 3. restartAppIfNecessary returns true -> shouldRestart=true without calling init()
    const initSpy = vi.fn();
    const restartBridge = await createSteamMainBridge(
      { enabled: true, appId: 480, restartAppIfNecessary: true },
      {
        loader: async () => ({
          restartAppIfNecessary: (appId: number) => appId === 480,
          init: initSpy,
        }),
      },
    );
    expect(restartBridge.shouldRestart).toBe(true);
    expect(restartBridge.available).toBe(false);
    expect(restartBridge.unavailableReason).toBe('restart_required');
    expect(initSpy).not.toHaveBeenCalled();

    // 4. Steam client not running (init throws) -> graceful unavailable fallback
    const initFail = await createSteamMainBridge(
      { enabled: true, appId: 480 },
      {
        loader: async () => ({
          init: () => {
            throw new Error('Steam is not running');
          },
        }),
        onWarn: (msg) => warnings.push(msg),
      },
    );
    expect(initFail.available).toBe(false);
    expect(initFail.unavailableReason).toBe('init_failed');
    expect(warnings.length).toBe(2);
  });

  it('wraps injected steamworks.js module cleanly across user, achievements, stats, rich presence, cloud, OSK & IPC', async () => {
    const achievements = new Set<string>();
    const stats = new Map<string, number>([['runs', 4]]);
    const presence = new Map<string, string>();
    const cloud = new Map<string, string>([['slot.bsav', 'BSAV_B64:AQID']]);
    let overlayEnabled = false;
    let storeCount = 0;

    const fakeSteamworks = {
      restartAppIfNecessary: vi.fn(() => false),
      electronEnableSteamOverlay: vi.fn(() => {
        overlayEnabled = true;
      }),
      init: vi.fn((appId?: number) => ({
        localplayer: {
          getSteamId: () => ({ steamId64: 76561198099887766n }),
          getName: () => 'DeckHero',
          setRichPresence: (k: string, v: string) => {
            if (v === '') {
              presence.delete(k);
            } else {
              presence.set(k, v);
            }
          },
        },
        utils: {
          getAppId: () => appId ?? 480,
          isSteamRunningOnSteamDeck: () => true,
          showGamepadTextInput: (opts: { existingText?: string }) => ({
            submitted: true,
            text: `${opts.existingText ?? ''}OK`,
          }),
        },
        achievement: {
          activate: (name: string) => {
            achievements.add(name);
          },
          clear: (name: string) => {
            achievements.delete(name);
          },
          isActivated: (name: string) => achievements.has(name),
        },
        stats: {
          getInt: (name: string) => stats.get(name) ?? null,
          setInt: (name: string, value: number) => {
            stats.set(name, value);
            return true;
          },
          store: () => {
            storeCount += 1;
            return true;
          },
        },
        cloud: {
          isEnabledForAccount: () => true,
          isEnabledForApp: () => true,
          fileExists: (name: string) => cloud.has(name),
          readFile: (name: string) => {
            const found = cloud.get(name);
            if (found === undefined) {
              throw new Error('ENOENT');
            }
            return found;
          },
          writeFile: (name: string, content: string) => {
            cloud.set(name, content);
            return true;
          },
          deleteFile: (name: string) => cloud.delete(name),
          listFiles: () =>
            [...cloud.entries()].map(([name, data]) => ({
              name,
              size: BigInt(Buffer.byteLength(data, 'utf8')),
            })),
        },
      })),
    };

    const mainBridge = await createSteamMainBridge(
      {
        enabled: true,
        appId: 480,
        restartAppIfNecessary: true,
        cloudSaves: true,
        steamIdScopedStorage: true,
      },
      { loader: async () => fakeSteamworks },
    );

    expect(mainBridge.available).toBe(true);
    expect(mainBridge.shouldRestart).toBe(false);
    expect(mainBridge.sanitizedSteamId).toBe('76561198099887766');
    expect(mainBridge.enableElectronOverlay()).toBe(true);
    expect(overlayEnabled).toBe(true);

    expect(await mainBridge.getUserInfo()).toEqual({
      steamId: '76561198099887766',
      personaName: 'DeckHero',
      isSteamDeck: true,
      appId: 480,
    });

    // Achievements + stats + rich presence
    expect(await mainBridge.unlockAchievement('ACH_FIRST')).toBe(true);
    expect(await mainBridge.getAchievement('ACH_FIRST')).toBe(true);
    expect(await mainBridge.clearAchievement('ACH_FIRST')).toBe(true);
    expect(await mainBridge.getAchievement('ACH_FIRST')).toBe(false);

    expect(await mainBridge.getStatInt('runs')).toBe(4);
    expect(await mainBridge.setStatInt('runs', 5)).toBe(true);
    expect(await mainBridge.storeStats()).toBe(true);
    expect(storeCount).toBe(1);

    expect(await mainBridge.setRichPresence('status', 'Boss Fight')).toBe(true);
    expect(presence.get('status')).toBe('Boss Fight');
    expect(await mainBridge.setRichPresence('status', null)).toBe(true);
    expect(presence.has('status')).toBe(false);

    // Cloud + path traversal rejection
    expect(await mainBridge.cloudIsEnabled()).toBe(true);
    expect(await mainBridge.cloudReadFile('slot.bsav')).toBe('BSAV_B64:AQID');
    expect(await mainBridge.cloudReadFile('missing.bsav')).toBeNull();
    expect(await mainBridge.cloudWriteFile('../escape.txt', 'bad')).toBe(false);
    expect(await mainBridge.cloudWriteFile('settings.json', '{}')).toBe(true);
    expect(await mainBridge.cloudListFiles()).toEqual([
      { name: 'settings.json', size: 2 },
      { name: 'slot.bsav', size: 13 },
    ]);
    expect(await mainBridge.cloudDeleteFile('settings.json')).toBe(true);

    // OSK
    expect(await mainBridge.showGamepadTextInput({ existingText: 'Seed-' })).toBe('Seed-OK');

    // Register all 16 IPC handlers & verify sender auth + dispatch
    const handlers = new Map<string, (event: { sender: unknown }, ...args: unknown[]) => unknown>();
    const fakeIpcMain = {
      handle: (channel: string, fn: (event: { sender: unknown }, ...args: unknown[]) => unknown) => {
        handlers.set(channel, fn);
      },
      removeHandler: (channel: string) => {
        handlers.delete(channel);
      },
    } as unknown as Parameters<typeof registerSteamIpcHandlers>[0];

    const authorizedSender = { id: 1 };
    registerSteamIpcHandlers(
      fakeIpcMain,
      () => mainBridge,
      (sender) => {
        if ((sender as unknown) !== authorizedSender) {
          throw new Error('Unauthorized IPC sender.');
        }
      },
    );

    expect(handlers.size).toBe(16);
    expect(
      await handlers.get(BROUGHT_IPC_CHANNELS.steamGetUserInfo)!({ sender: authorizedSender }),
    ).toMatchObject({ steamId: '76561198099887766' });
    expect(
      await handlers.get(BROUGHT_IPC_CHANNELS.steamSetStatInt)!(
        { sender: authorizedSender },
        'runs',
        9,
      ),
    ).toBe(true);
    expect(
      await handlers.get(BROUGHT_IPC_CHANNELS.steamGetStatInt)!(
        { sender: authorizedSender },
        'runs',
      ),
    ).toBe(9);

    // Unauthorized sender & invalid arg types rejected
    expect(() =>
      handlers.get(BROUGHT_IPC_CHANNELS.steamIsAvailable)!({ sender: { id: 999 } }),
    ).toThrow(/Unauthorized/i);
    expect(() =>
      handlers.get(BROUGHT_IPC_CHANNELS.steamSetStatInt)!(
        { sender: authorizedSender },
        'runs',
        'not-a-number',
      ),
    ).toThrow();

    // Dispose transitions bridge cleanly to unavailable
    mainBridge.dispose();
    expect(await mainBridge.isAvailable()).toBe(false);
    expect(await mainBridge.getUserInfo()).toBeNull();
  });

  it('configures Steam Overlay & Steam Deck / GameScope flags safely without ever disabling VSync', () => {
    const createMockApp = () => {
      const switches: Array<[string, string | undefined]> = [];
      return {
        switches,
        app: {
          disableDomainBlockingFor3DAPIs() {},
          commandLine: {
            appendSwitch(name: string, value?: string) {
              switches.push([name, value]);
            },
            getSwitchValue(name: string) {
              const found = [...switches].reverse().find(([k]) => k === name);
              return found?.[1] ?? '';
            },
          },
        } as unknown as Parameters<typeof configureWebGpuForElectron>[0],
      };
    };

    // Windows Steam Overlay-safe
    const winMock = createMockApp();
    const winRes = configureWebGpuForElectron(
      winMock.app,
      {},
      'win32',
      { enabled: true, overlaySafe: true },
      {},
    );
    expect(winRes.steamOverlaySafe).toBe(true);
    expect(winMock.switches).toContainEqual(['disable-direct-composition', undefined]);
    expect(winMock.switches.map(([n]) => n)).not.toContain('disable-gpu-vsync');
    expect(winMock.switches.map(([n]) => n)).not.toContain('disable-frame-rate-limit');

    // Linux Steam Deck + GameScope (XWayland 'x11' + Vulkan for reliable Steam Overlay)
    const deckEnv = {
      SteamDeck: '1',
      GAMESCOPE_WAYLAND_DISPLAY: 'gamescope-0',
      SteamTenfoot: '1',
    };
    expect(detectSteamDeckEnv(deckEnv)).toEqual({
      isSteamDeckEnv: true,
      isGameScope: true,
      gamescopeWaylandDisplay: 'gamescope-0',
      isBigPictureEnv: true,
    });

    const deckMock = createMockApp();
    const deckRes = configureWebGpuForElectron(
      deckMock.app,
      {},
      'linux',
      { enabled: true, overlaySafe: true },
      deckEnv,
    );
    expect(deckRes.linuxVulkan).toBe(true);
    expect(deckRes.steamDeck).toBe(true);
    expect(deckRes.gameScope).toBe(true);
    expect(deckMock.switches).toContainEqual(['enable-features', 'Vulkan']);
    expect(deckMock.switches).toContainEqual(['ozone-platform-hint', 'x11']);
    expect(deckMock.switches.map(([n]) => n)).not.toContain('disable-gpu-vsync');

    // Explicit Wayland preference under GameScope
    const waylandMock = createMockApp();
    const waylandRes = configureElectronForSteam(waylandMock.app, {
      platform: 'linux',
      preferWayland: true,
      env: deckEnv,
    });
    expect(waylandRes.gameScope).toBe(true);
    expect(waylandMock.switches).toContainEqual(['ozone-platform-hint', 'wayland']);
    expect(waylandMock.switches).toContainEqual([
      'enable-features',
      'Vulkan,WaylandWindowDecorations',
    ]);

    // Steam-ID-scoped userData storage resolution
    const scoped = resolveUserDataStorageRoot('/tmp/userdata', {
      steamId: '76561198012345678',
      steamIdScopedStorage: true,
    });
    expect(scoped).toMatch(/storage[/\\]76561198012345678$/);

    const unscopedDisabled = resolveUserDataStorageRoot('/tmp/userdata', {
      steamId: '76561198012345678',
      steamIdScopedStorage: false,
    });
    expect(unscopedDisabled).toMatch(/storage$/);

    const unscopedTraversal = resolveUserDataStorageRoot('/tmp/userdata', {
      steamId: '../../..',
      steamIdScopedStorage: true,
    });
    expect(unscopedTraversal).toMatch(/storage$/);
  });
});
