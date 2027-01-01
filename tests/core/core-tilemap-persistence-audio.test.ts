import { describe, expect, it } from 'vitest';

import {
  Descriptor,
  Inspector,
  Schema,
  Snapshot,
  createAutoSaveStore,
  createDesktopSaveStore,
  createMemorySaveStore,
  createNoopAudioService,
  createNoopProceduralSfx,
  createRecordingAudioService,
  createSaveSlotManager,
  createWebSaveStore,
  extractTilemapColliders,
  extractTilemapSpawns,
  parseLdtkLevel,
  parseTiledMap,
  z,
  type BroughtDesktopBridge,
  type WebStorageLike,
} from '../../src/core/index';

describe('headless tilemap parsers, persistence stores & save slot manager, and audio spies', () => {
  it('parses Tiled .tmj maps with flip flags, nested groups, tileset solid properties, and extracts merged colliders & spawns', () => {
    const FLIP_H = 0x80000000;
    const tmj = {
      width: 4,
      height: 3,
      tilewidth: 16,
      tileheight: 16,
      orientation: 'orthogonal',
      properties: [{ name: 'theme', type: 'string', value: 'cavern' }],
      tilesets: [
        {
          firstgid: 1,
          name: 'terrain',
          tilewidth: 16,
          tileheight: 16,
          tilecount: 4,
          columns: 2,
          image: 'terrain.png',
          tiles: [
            {
              id: 0,
              properties: [{ name: 'solid', type: 'bool', value: true }],
            },
          ],
        },
      ],
      layers: [
        {
          type: 'group',
          id: 10,
          name: 'World',
          offsetx: 32,
          offsety: 0,
          visible: true,
          opacity: 1,
          layers: [
            {
              type: 'tilelayer',
              id: 1,
              name: 'Ground',
              width: 4,
              height: 3,
              visible: true,
              opacity: 1,
              // Row 0: empty, Row 1: 2x2 solid block at cols 1..2 (with flipped GID!), Row 2: full floor cols 0..3
              data: [
                0,
                0,
                0,
                0,
                0,
                1 | FLIP_H,
                1,
                0,
                1,
                1,
                1,
                1,
              ],
            },
          ],
        },
        {
          type: 'objectgroup',
          id: 2,
          name: 'Spawns',
          visible: true,
          opacity: 1,
          offsetx: 8,
          offsety: 4,
          objects: [
            {
              id: 101,
              name: 'player_start',
              class: 'PlayerSpawn',
              x: 16,
              y: 16,
              width: 0,
              height: 0,
              point: true,
              rotation: 0,
              visible: true,
              properties: [{ name: 'facing', type: 'string', value: 'right' }],
            },
            {
              id: 102,
              name: 'hidden_trigger',
              type: 'Trigger',
              x: 0,
              y: 0,
              width: 32,
              height: 32,
              rotation: 0,
              visible: false,
            },
          ],
        },
      ],
    };

    const parsed = parseTiledMap(tmj);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const map = parsed.value;
    expect(map.width).toBe(4);
    expect(map.height).toBe(3);
    expect(map.properties).toEqual({ theme: 'cavern' });
    expect(map.tilesets).toHaveLength(1);
    expect(map.layers).toHaveLength(2);

    const groundLayer = map.layers[0]!;
    expect(groundLayer.kind).toBe('tile');
    if (groundLayer.kind === 'tile') {
      // Flip flag stripped cleanly
      expect(groundLayer.data[5]).toBe(1);
      expect(groundLayer.offsetX).toBe(32);
    }

    // Greedy rectangle merging:
    // Row 1 cols 1..2 merges vertically into Row 2 cols 1..2 -> 2x2 rect,
    // leaving Row 2 col 0 (1x1) and Row 2 col 3 (1x1) => 3 minimal rects total!
    const colliders = extractTilemapColliders(map);
    expect(colliders).toHaveLength(3);
    expect(colliders[0]).toMatchObject({
      col: 1,
      row: 1,
      cols: 2,
      rows: 2,
      x: 32 + 16,
      y: 16,
      width: 32,
      height: 32,
      box: { minX: 48, minY: 16, maxX: 80, maxY: 48 },
    });

    // Spawn extraction applies layer offsets & filters invisible objects
    const spawns = extractTilemapSpawns(map);
    expect(spawns).toHaveLength(1);
    expect(spawns[0]).toMatchObject({
      id: 101,
      type: 'PlayerSpawn',
      shape: 'point',
      x: 24,
      y: 20,
      properties: { facing: 'right' },
    });

    // Rejects invalid Tiled input cleanly
    expect(parseTiledMap(null).ok).toBe(false);
    expect(parseTiledMap({ width: 0, height: 2, tilewidth: 16, tileheight: 16, layers: [] }).ok).toBe(false);
  });

  it('parses LDtk project roots and standalone levels with IntGrid collisions and Entities', () => {
    const ldtkProject = {
      defs: {
        tilesets: [
          {
            uid: 10,
            identifier: 'DungeonTiles',
            relPath: 'tiles/dungeon.png',
            pxWid: 64,
            pxHei: 64,
            tileGridSize: 16,
            __cWid: 4,
            __cHei: 4,
          },
        ],
      },
      levels: [
        {
          identifier: 'Level_0',
          pxWid: 64,
          pxHei: 48,
          fieldInstances: [{ __identifier: 'music', __value: 'crypt_bgm' }],
          layerInstances: [
            // Top layer in LDtk (entities)
            {
              __identifier: 'Entities',
              __type: 'Entities',
              __cWid: 4,
              __cHei: 3,
              __gridSize: 16,
              __opacity: 1,
              visible: true,
              entityInstances: [
                {
                  __identifier: 'Chest',
                  iid: 'chest-1',
                  px: [32, 16],
                  width: 16,
                  height: 16,
                  fieldInstances: [{ __identifier: 'gold', __value: 50 }],
                },
              ],
            },
            // Bottom layer in LDtk (IntGrid with autoLayerTiles)
            {
              __identifier: 'Walls',
              __type: 'IntGrid',
              __cWid: 4,
              __cHei: 3,
              __gridSize: 16,
              __opacity: 1,
              __tilesetDefUid: 10,
              visible: true,
              intGridCsv: [1, 1, 1, 1, 1, 0, 0, 1, 2, 2, 2, 2],
              autoLayerTiles: [{ px: [0, 0], t: 3 }],
            },
          ],
        },
      ],
    };

    const parsed = parseLdtkLevel(ldtkProject, { levelIdentifier: 'Level_0' });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const map = parsed.value;
    expect(map.width).toBe(4);
    expect(map.height).toBe(3);
    expect(map.tileWidth).toBe(16);
    expect(map.properties).toEqual({ music: 'crypt_bgm' });
    expect(map.tilesets[0]?.name).toBe('DungeonTiles');
    // Reversed bottom-to-top: Walls:tiles -> Walls (collision) -> Entities (object)
    expect(map.layers.map((l) => l.kind)).toEqual(['tile', 'collision', 'object']);

    // Material-preserving collider merge (1 vs 2 stay distinct rects)
    const collidersByMaterial = extractTilemapColliders(map, {
      mergeByValue: true,
      pixelsPerUnit: 16,
    });
    expect(collidersByMaterial.some((r) => r.value === 2 && r.cols === 4 && r.width === 4)).toBe(
      true,
    );
    expect(collidersByMaterial.some((r) => r.value === 1 && r.cols === 4)).toBe(
      true,
    );

    const spawns = extractTilemapSpawns(map, { types: ['Chest'] });
    expect(spawns).toHaveLength(1);
    expect(spawns[0]).toMatchObject({
      name: 'chest-1',
      type: 'Chest',
      x: 32,
      y: 16,
      properties: { gold: 50 },
    });

    expect(parseLdtkLevel(ldtkProject, { levelIdentifier: 'Missing' }).ok).toBe(false);
  });

  it('persists save slots, Ritmo Snapshot.migrations, settings, and keybinds across memory, web, and desktop stores', async () => {
    // 1. Memory store + SaveSlotManager + Snapshot save/restore + migrations
    const mem = createMemorySaveStore();
    expect(mem.isHeadless).toBe(true);
    expect(mem.backend).toBe('memory');

    const Gold = Descriptor.ConstructedResource(z.int().min(0))('SaveTest/Gold');
    const Level = Descriptor.ConstructedResource(z.int().min(1))('SaveTest/Level');
    const Root = Schema.defineRoot('SaveTest');
    const Game = Schema.bind(
      Schema.fragment({ resources: { Gold, Level } }),
      Root,
    );
    const ReadStats = Game.Inspector(
      'SaveTest/Read',
      {
        resources: {
          gold: Game.System.readResource(Gold),
          level: Game.System.readResource(Level),
        },
      },
      ({ resources }) => ({
        gold: resources.gold.get(),
        level: resources.level.get(),
      }),
    );
    const AddGold = Game.System(
      'SaveTest/AddGold',
      { resources: { gold: Game.System.writeResource(Gold) } },
      ({ resources }) => {
        resources.gold.update((g) => g + 100);
      },
    );

    const made = Game.Runtime.make({
      services: Game.Runtime.services(),
      resources: { Gold: 50, Level: 3 },
      saves: Snapshot.migrations(
        'save-test-fp-v1',
        Snapshot.migration(1, (save) => ({
          ...save,
          resources: {
            ...save.resources,
            'SaveTest/Level': (save.resources['SaveTest/Level'] as number | undefined) ?? 1,
          },
        })),
      ),
    });
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    const runtime = made.value;

    const manager = createSaveSlotManager(mem, {
      nowIso: () => '2026-12-27T00:00:00.000Z',
    });

    const saveRes = await manager.saveRuntime('slot-1', runtime, {
      label: 'Town Square',
      playtimeSteps: 3600,
      playtimeSeconds: 60,
    });
    expect(saveRes.ok).toBe(true);
    if (!saveRes.ok) return;
    expect(saveRes.value.slotId).toBe('slot-1');
    expect(saveRes.value.savedAt).toBe('2026-12-27T00:00:00.000Z');
    expect(saveRes.value.label).toBe('Town Square');
    expect(saveRes.value.checksum).toHaveLength(16);

    // Mutate runtime, then restore from slot-1
    expect(runtime.tick(Game.Schedule(AddGold)).ok).toBe(true);
    expect(Inspector.run(runtime, ReadStats)).toEqual({ gold: 150, level: 3 });

    const loadRes = await manager.loadRuntime('slot-1', runtime);
    expect(loadRes.ok).toBe(true);
    expect(Inspector.run(runtime, ReadStats)).toEqual({ gold: 50, level: 3 });

    // Test migration from older gameVersion=0 save missing Level
    const legacySnapshot = {
      version: Snapshot.version,
      gameVersion: 0,
      nextEntity: 1,
      entities: [],
      relations: {},
      resources: { 'SaveTest/Gold': 777 },
      machines: {},
      nextStates: {},
      scopes: {},
    };
    await mem.saveSlot('legacy', {
      formatVersion: 1,
      meta: { slotId: 'legacy', savedAt: '2025-01-01T00:00:00.000Z' },
      snapshot: legacySnapshot,
    });
    const migrated = await manager.loadRuntime('legacy', runtime);
    expect(migrated.ok).toBe(true);
    expect(Inspector.run(runtime, ReadStats)).toEqual({ gold: 777, level: 1 });

    // listSlots returns deterministic sorted order
    const slots = await manager.listSlots();
    expect(slots.map((s) => s.slotId)).toEqual(['legacy', 'slot-1']);

    // Missing & corrupt slot errors
    const missing = await manager.loadRuntime('does-not-exist', runtime);
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.error._tag).toBe('SlotNotFound');
    }

    await mem.writeRaw('slots/broken.json', '{not valid json');
    const corrupt = await manager.loadRuntime('broken', runtime);
    expect(corrupt.ok).toBe(false);
    if (!corrupt.ok) {
      expect(corrupt.error._tag).toBe('CorruptSlot');
    }

    // Settings & Keybinds persistence with Zod validation
    const settingsSchema = z.object({
      masterVolume: z.number().min(0).max(1),
      reducedMotion: z.boolean(),
    });
    const defaultSettings = { masterVolume: 0.8, reducedMotion: false };
    const initialSettings = await manager.loadSettings(
      settingsSchema,
      defaultSettings,
    );
    expect(initialSettings).toEqual({ ok: true, value: defaultSettings });

    expect(
      (
        await manager.saveSettings(
          { masterVolume: 0.5, reducedMotion: true },
          settingsSchema,
        )
      ).ok,
    ).toBe(true);
    expect(
      await manager.loadSettings(settingsSchema, defaultSettings),
    ).toEqual({
      ok: true,
      value: { masterVolume: 0.5, reducedMotion: true },
    });

    const keybindsSchema = z.record(z.string(), z.array(z.string()));
    expect(
      (await manager.saveKeybinds({ jump: ['Space', 'KeyW'] }, keybindsSchema))
        .ok,
    ).toBe(true);
    expect(await manager.loadKeybinds(keybindsSchema, {})).toEqual({
      ok: true,
      value: { jump: ['Space', 'KeyW'] },
    });

    // 2. Web store (with injected WebStorageLike and safe missing-localStorage behavior)
    const backing = new Map<string, string>();
    const fakeStorage: WebStorageLike = {
      get length() {
        return backing.size;
      },
      key: (i) => Array.from(backing.keys())[i] ?? null,
      getItem: (k) => backing.get(k) ?? null,
      setItem: (k, v) => {
        backing.set(k, v);
      },
      removeItem: (k) => {
        backing.delete(k);
      },
    };
    const webStore = createWebSaveStore({
      namespace: 'mygame',
      storage: fakeStorage,
    });
    expect(webStore.backend).toBe('web');
    await webStore.writeRaw('settings.json', '{"ok":true}');
    expect(backing.has('mygame:settings.json')).toBe(true);
    expect(await webStore.readRaw('settings.json')).toBe('{"ok":true}');
    expect(await webStore.listKeys()).toEqual(['settings.json']);

    // Unavailable localStorage fails cleanly on write and returns null/empty on read
    const unavailWeb = createWebSaveStore({ storage: null });
    expect(await unavailWeb.readRaw('a')).toBeNull();
    expect(await unavailWeb.listKeys()).toEqual([]);
    await expect(unavailWeb.writeRaw('a', '1')).rejects.toThrow();

    // 3. Desktop store adapter
    const desktopFiles = new Map<string, string>();
    let revealed = false;
    const mockBridge: Pick<BroughtDesktopBridge, 'storage'> = {
      storage: {
        read: (k) => Promise.resolve(desktopFiles.get(k) ?? null),
        write: (k, d) => {
          desktopFiles.set(k, d);
          return Promise.resolve();
        },
        remove: (k) => {
          desktopFiles.delete(k);
          return Promise.resolve();
        },
        list: (prefix) =>
          Promise.resolve(
            Array.from(desktopFiles.keys()).filter(
              (k) => prefix === undefined || k.startsWith(prefix),
            ),
          ),
        revealDir: () => {
          revealed = true;
          return Promise.resolve(true);
        },
      },
    };
    const desktopStore = createDesktopSaveStore(mockBridge);
    expect(desktopStore.backend).toBe('desktop');
    await desktopStore.writeRaw('slots/s1.json', '{"formatVersion":1,"meta":{"slotId":"s1","savedAt":"now"},"snapshot":{}}');
    expect(await desktopStore.hasSlot('s1')).toBe(true);
    expect(await desktopStore.revealStorageDir?.()).toBe(true);
    expect(revealed).toBe(true);

    // 4. Auto store falls back to memory cleanly in headless Node
    const auto = createAutoSaveStore({ bridge: null });
    expect(auto.backend).toBe('memory');
  });

  it('provides complete noop AudioService, RecordingAudioService spy, and noop ProceduralSfxService with zero DOM', async () => {
    // Verify pure Node headless environment has no browser window/document
    expect('document' in globalThis).toBe(false);

    const noop = createNoopAudioService();
    expect(noop.isHeadless).toBe(true);
    expect(noop.isUnlocked()).toBe(true);
    expect(await noop.unlock()).toBe(true);
    expect(noop.playSprite('ui', 'click')).toBeNull();
    noop.pauseChannel('music');
    expect(noop.isChannelPaused('music')).toBe(true);
    noop.resumeChannel('music');
    expect(noop.isChannelPaused('music')).toBe(false);
    noop.applyMixState({
      volumes: { master: 0.7, music: 0.4 },
      muted: { ambient: true },
    });
    expect(noop.getMixState().volumes.music).toBe(0.4);
    expect(noop.getMixState().muted.ambient).toBe(true);
    noop.setChannelFilters('music', [{ type: 'lowpass', frequency: 800 }]);
    noop.clearChannelFilters('music');
    noop.dispose();

    // RecordingAudioService full spy behavior
    const spy = createRecordingAudioService({ initialUnlocked: false });
    expect(spy.isHeadless).toBe(true);
    expect(spy.isUnlocked()).toBe(false);

    const unlockEvents: boolean[] = [];
    const unsubUnlock = spy.onUnlockChange((flag) => unlockEvents.push(flag));

    // Locked one-shot returns null (still records call), allowWhileLocked succeeds
    expect(spy.play('blip', { channel: 'sfx' })).toBeNull();
    const bgmHandle = spy.play('bgm', {
      channel: 'music',
      loop: true,
      allowWhileLocked: true,
      volume: 0.6,
    });
    expect(bgmHandle).not.toBeNull();

    await spy.unlock();
    expect(spy.isUnlocked()).toBe(true);
    expect(unlockEvents).toEqual([true]);
    unsubUnlock();

    await spy.load('sfx_sheet', '/audio/sfx.ogg');
    let endedCount = 0;
    const hitHandle = spy.playSprite('sfx_sheet', 'hit', {
      channel: 'sfx',
      speed: 1.1,
      pan: -0.5,
      onEnd: () => {
        endedCount += 1;
      },
    });
    expect(hitHandle).not.toBeNull();
    hitHandle!.fadeTo(0.2, 0.5);
    expect(spy.getPlayedAliases()).toEqual(['blip', 'bgm', 'sfx_sheet']);
    expect(spy.getLoadedAliases()).toEqual(['sfx_sheet']);
    expect(spy.getActiveHandles()).toHaveLength(2);

    spy.setChannelFilters('music', [{ type: 'lowpass', frequency: 600, q: 1.2 }]);
    expect(spy.getChannelFilters('music')).toHaveLength(1);
    spy.clearChannelFilters('music');
    expect(spy.getChannelFilters('music')).toHaveLength(0);

    spy.pauseChannel('music');
    expect(spy.isChannelPaused('music')).toBe(true);
    expect(bgmHandle!.isPlaying).toBe(false);
    spy.resumeChannel('music');
    expect(bgmHandle!.isPlaying).toBe(true);

    spy.stopChannel('sfx');
    expect(endedCount).toBe(1);
    expect(spy.getActiveHandles()).toHaveLength(1);

    expect(spy.getCalls('play')).toHaveLength(2);
    expect(spy.getCalls('playSprite')).toHaveLength(1);
    spy.clearCalls();
    expect(spy.calls).toHaveLength(0);

    spy.completeAll();
    expect(spy.getActiveHandles()).toHaveLength(0);
    spy.dispose();

    // Noop procedural SFX
    const sfx = createNoopProceduralSfx();
    expect(sfx.isHeadless).toBe(true);
    expect(sfx.isSupported).toBe(false);
    expect(await sfx.unlock()).toBe(false);
    expect(sfx.playTone({ freq: 440, duration: 0.1 })).toBe(false);
    expect(sfx.playNoise({ duration: 0.1 })).toBe(false);
    expect(sfx.playSequence([{ kind: 'tone', freq: 220, duration: 0.05 }])).toBe(
      false,
    );
    expect(sfx.playPreset('jump')).toBe(false);
    sfx.dispose();
  });
});
