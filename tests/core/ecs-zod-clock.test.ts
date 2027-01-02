import { NodeRegistry, RenderSync } from '@typeonce/ritmo-render';
import { describe, expect, it } from 'vitest';

import * as BroughtRoot from '../../src/index';
import {
  Clock,
  Command,
  Descriptor,
  Inspector,
  Query,
  Random,
  Schema,
  Snapshot,
  codec,
  createBroughtClock,
  createNoopAudioService,
  createTransform2DFragment,
  createTransform3DFragment,
  deadlineSchema,
  defineGameConfig,
  entityHandleSchema,
  getDesktopBridge,
  getSteamBridge,
  isDesktopRuntime,
  isSteamRuntime,
  quatFromEulerY,
  quatSchema,
  randomStateSchema,
  resolveBroughtGameConfig,
  transform2DLerp,
  transform2DSchema,
  transform3DLerp,
  transform3DSchema,
  vec2Schema,
  vec3Schema,
  z,
  QUAT_IDENTITY,
  TRANSFORM_2D_IDENTITY,
  TRANSFORM_3D_IDENTITY,
  type BroughtDesktopBridge,
  type InputPromptDevice,
  type Transform3DData,
} from '../../src/index';
import { resolveBroughtGameConfig as resolveElectronGameConfig } from '../../src/electron/index';

describe('brought core ECS, Zod 4 codecs, Clock & schema fragments', () => {
  it('enforces strict headless boundary by NOT exporting @typeonce/ritmo-render symbols from root brought or brought/core', () => {
    expect('NodeRegistry' in BroughtRoot).toBe(false);
    expect('RenderSync' in BroughtRoot).toBe(false);
    expect('RitmoRender' in BroughtRoot).toBe(false);
  });

  it('aligns resolveBroughtGameConfig and defineGameConfig identically including steam and scheme normalization', () => {
    const raw = {
      id: 'steam-arena',
      name: 'Steam Arena',
      desktop: {
        scheme: 'My-Game://',
      },
      steam: {
        enabled: true,
        appId: 480,
        restartAppIfNecessary: false,
        cloudSaves: true,
        steamIdScopedStorage: true,
        overlaySafe: true,
      },
      renderer: {
        preference: [
          'canvas' as never,
          'webgpu',
          'webgl',
          'webgpu',
        ] as readonly ('webgpu' | 'webgl')[],
      },
    };
    const a = resolveBroughtGameConfig(raw);
    const b = defineGameConfig(raw);
    expect(a).toEqual(b);
    expect(a.desktop.scheme).toBe('my-game');
    expect(a.steam).toEqual({
      enabled: true,
      appId: 480,
      restartAppIfNecessary: false,
      cloudSaves: true,
      steamIdScopedStorage: true,
      overlaySafe: true,
    });
    expect(a.renderer.preference).toEqual(['webgpu', 'webgl']);
    expect(() =>
      resolveBroughtGameConfig({
        id: 'bad-scheme',
        name: 'Bad Scheme',
        desktop: { scheme: '123bad' },
      }),
    ).toThrow();
    expect(() =>
      resolveBroughtGameConfig({
        id: 'bad-steam',
        name: 'Bad Steam',
        steam: { enabled: true, appId: 0 },
      }),
    ).toThrow(RangeError);
    expect(getSteamBridge()).toBeUndefined();
    expect(isSteamRuntime()).toBe(false);

    // Top-level & web crossOriginIsolated stay identical across brought/core and brought/electron.
    const coopInput = {
      id: 'coop-parity',
      name: 'COOP Parity',
      crossOriginIsolated: true,
    };
    const coreCoop = defineGameConfig(coopInput);
    const electronCoop = resolveElectronGameConfig(coopInput);
    expect(electronCoop).toEqual(coreCoop);
    expect(coreCoop.crossOriginIsolated).toBe(true);
    expect(coreCoop.desktop.crossOriginIsolated).toBe(true);
    expect(coreCoop.web.crossOriginIsolated).toBe(true);

    // Unified InputPromptDevice union in brought/core includes 'steamdeck'.
    const promptDevices: readonly InputPromptDevice[] = [
      'keyboard',
      'xbox',
      'playstation',
      'switch',
      'steamdeck',
      'touch',
    ];
    expect(promptDevices).toContain('steamdeck');
  });

  it('validates prebuilt Zod 4 schemas and rejects non-finite numbers', () => {
    expect(vec2Schema.parse({ x: 3, y: -4 })).toEqual({ x: 3, y: -4 });
    expect(vec2Schema.safeParse({ x: Number.POSITIVE_INFINITY, y: 0 }).success).toBe(false);
    expect(vec2Schema.safeParse({ x: Number.NaN, y: 0 }).success).toBe(false);

    expect(vec3Schema.parse({ x: 1, y: 2, z: 3 })).toEqual({ x: 1, y: 2, z: 3 });
    expect(quatSchema.parse(QUAT_IDENTITY)).toEqual(QUAT_IDENTITY);
    expect(transform2DSchema.parse(TRANSFORM_2D_IDENTITY)).toEqual(TRANSFORM_2D_IDENTITY);
    expect(transform3DSchema.parse(TRANSFORM_3D_IDENTITY)).toEqual(TRANSFORM_3D_IDENTITY);

    const validSeed = Random.seed(0x1234abcd);
    expect(randomStateSchema.parse(validSeed)).toBe(validSeed);
    expect(randomStateSchema.safeParse(-1).success).toBe(false);
    expect(randomStateSchema.safeParse(0x1_0000_0000).success).toBe(false);
    expect(randomStateSchema.safeParse(1.5).success).toBe(false);
  });

  it('runs a mixed 2D + 3D ECS world with Zod 4 codec(), Deadline, Entity.Handle, Random.State, and RenderSync.interpolate', () => {
    const Root = Schema.defineRoot('CoreTest');
    const clock = createBroughtClock(60, 'CoreTest/Time');
    const t2d = createTransform2DFragment('CoreTest');
    const t3d = createTransform3DFragment('CoreTest');

    const dateCodec = codec(
      z.codec(z.iso.datetime(), z.date(), {
        decode: (iso) => new Date(iso),
        encode: (date) => date.toISOString(),
      }),
    );

    const CreatedAt = Descriptor.ConstructedComponent(dateCodec)('CoreTest/CreatedAt');
    const Health = Descriptor.ConstructedComponent(
      z.object({ hp: z.int().min(0) }),
    )('CoreTest/Health');

    const Cooldown = Descriptor.ConstructedComponent(
      z.object({
        readyAt: deadlineSchema(clock.step).nullable(),
        target: entityHandleSchema(Root, Health).nullable(),
        rngState: randomStateSchema,
      }),
    )('CoreTest/Cooldown');

    const Rng = Descriptor.ConstructedResource(Random.codec)('CoreTest/Rng');

    const CoreFrag = Schema.fragment({
      components: { CreatedAt, Health, Cooldown },
      resources: { Time: clock.Time, Rng },
    });

    // Bind both 2D and 3D transform fragments together with zero key/name collision
    const Game = Schema.bind(t2d, t3d, CoreFrag, Root);

    const cooldownSpan = Clock.duration(clock.step, 0.5); // 30 steps at 60 Hz
    expect(cooldownSpan.steps).toBe(30);

    const bornDate = new Date('2026-12-27T12:00:00.000Z');

    const SpawnActor = Game.System(
      'CoreTest/SpawnActor',
      {
        resources: {
          time: Game.System.readResource(clock.Time),
          rng: Game.System.writeResource(Rng),
        },
        commands: Command.allow(
          Command.spawns(
            t2d.Transform,
            t2d.PreviousTransform,
            t3d.Transform,
            t3d.PreviousTransform,
            CreatedAt,
            Health,
            Cooldown,
          ),
        ),
      },
      ({ resources, commands }) => {
        const time = resources.time.get();
        const random = Random.draw(resources.rng);
        const startX = random.integer(1, 10);
        const initial3D: Transform3DData = {
          position: { x: startX, y: 0, z: 0 },
          rotation: QUAT_IDENTITY,
          scale: { x: 1, y: 1, z: 1 },
        };
        commands.spawn(
          Game.Command.spawn(
            [t2d.Transform, { ...TRANSFORM_2D_IDENTITY, x: startX }],
            [t2d.PreviousTransform, { ...TRANSFORM_2D_IDENTITY, x: startX }],
            [t3d.Transform, initial3D],
            [t3d.PreviousTransform, initial3D],
            [CreatedAt, bornDate],
            [Health, { hp: 100 }],
            [
              Cooldown,
              {
                readyAt: Clock.deadline(time, cooldownSpan),
                target: null,
                rngState: Random.seed(random.state),
              },
            ],
          ),
        );
      },
    );

    const ActorQuery = Game.Query({
      selection: {
        t2dCur: Game.Query.write(t2d.Transform),
        t2dPrev: Game.Query.write(t2d.PreviousTransform),
        t3dCur: Game.Query.write(t3d.Transform),
        t3dPrev: Game.Query.write(t3d.PreviousTransform),
        cooldown: Game.Query.write(Cooldown),
      },
      with: [Health],
    });

    const StepActors = Game.System(
      'CoreTest/StepActors',
      {
        queries: { actors: ActorQuery },
        resources: { time: Game.System.readResource(clock.Time) },
      },
      ({ queries, resources }) => {
        const time = resources.time.get();
        for (const { count, entities, t2dCur, t2dPrev, t3dCur, t3dPrev, cooldown } of queries.actors.each()) {
          for (let i = 0; i < count; i++) {
            const cur2 = t2dCur[i]!;
            t2dPrev[i] = cur2;
            t2dCur[i] = {
              ...cur2,
              x: cur2.x + 60 * time.dt,
              rotation: cur2.rotation + 0.1,
            };

            const cur3 = t3dCur[i]!;
            t3dPrev[i] = cur3;
            t3dCur[i] = {
              position: {
                x: cur3.position.x + 60 * time.dt,
                y: cur3.position.y,
                z: cur3.position.z,
              },
              rotation: quatFromEulerY(time.step * 0.1),
              scale: cur3.scale,
            };

            const cd = cooldown[i]!;
            const selfHandle = Game.Entity.handle(entities[i]!, Health);
            if (cd.target === null) {
              cooldown[i] = { ...cd, target: selfHandle };
            }
          }
        }
      },
    );

    // Wire a headless NodeRegistry + RenderSync.interpolate to verify our fragments plug straight into Ritmo RenderSync
    interface FakeNode3D {
      transform: Transform3DData;
    }
    const Nodes3D = Descriptor.Service<NodeRegistry.NodeRegistry<FakeNode3D>>()(
      'CoreTest/Nodes3D',
    );
    const RenderClock = Descriptor.Service<{ readonly alpha: number }>()(
      'CoreTest/RenderClock',
    );

    const placedNodes = new Map<number, FakeNode3D>();
    const registry3D = NodeRegistry.make<FakeNode3D>({
      attach: (node) => {
        placedNodes.set(placedNodes.size + 1, node);
      },
      detach: () => {},
    });
    const renderClock = { alpha: 0.5 };

    const Sync3D = RenderSync.system(Game, {
      name: 'CoreTest/Sync3D',
      renderable: Health,
      transform: t3d.Transform,
      registry: Nodes3D,
      create: ({ transform }) => ({ transform }),
      apply: (node, { transform }) => {
        node.transform = transform;
      },
    });

    const Interpolate3D = RenderSync.interpolate(Game, {
      name: 'CoreTest/Interpolate3D',
      registry: Nodes3D,
      previous: t3d.PreviousTransform,
      current: t3d.Transform,
      clock: RenderClock,
      blend: transform3DLerp,
      place: (node, blended) => {
        node.transform = blended;
      },
    });

    const ReadState = Game.Inspector(
      'CoreTest/ReadState',
      {
        queries: {
          actors: Game.Query({
            selection: {
              t2d: Game.Query.read(t2d.Transform),
              t3d: Game.Query.read(t3d.Transform),
              createdAt: Game.Query.read(CreatedAt),
              cooldown: Game.Query.read(Cooldown),
            },
          }),
        },
        resources: { time: Game.System.readResource(clock.Time) },
      },
      ({ queries, resources }) => ({
        time: resources.time.get(),
        actors: Query.rows(queries.actors).map((row) => ({
          id: row.id,
          t2d: row.values.t2d,
          t3d: row.values.t3d,
          createdAt: row.values.createdAt,
          cooldown: row.values.cooldown,
        })),
      }),
    );

    const setup = Game.Schedule(SpawnActor, Game.Schedule.applyDeferred());
    const update = Game.Schedule(
      Clock.system(Game, { name: 'CoreTest/AdvanceTime', resource: clock.Time }),
      StepActors,
    );
    const render = Game.Schedule(Sync3D, Interpolate3D);

    const made = Game.Runtime.make({
      services: Game.Runtime.services(
        Game.Runtime.service(Nodes3D, registry3D),
        Game.Runtime.service(RenderClock, renderClock),
      ),
      resources: {
        Time: clock.start(),
        Rng: Random.seed(42),
      },
    });
    expect(made.ok).toBe(true);
    if (!made.ok) return;

    const runtime = made.value;
    expect(runtime.tick(setup).ok).toBe(true);
    for (let i = 0; i < 30; i++) {
      expect(runtime.tick(update).ok).toBe(true);
    }
    expect(runtime.tick(render).ok).toBe(true);

    const before = Inspector.run(runtime, ReadState);
    expect(before.time.step).toBe(30);
    expect(before.actors).toHaveLength(1);
    const actorBefore = before.actors[0]!;
    expect(actorBefore.createdAt).toBeInstanceOf(Date);
    expect(actorBefore.createdAt.toISOString()).toBe('2026-12-27T12:00:00.000Z');
    expect(actorBefore.cooldown.readyAt).not.toBeNull();
    expect(Clock.reached(before.time, actorBefore.cooldown.readyAt!)).toBe(true);
    expect(actorBefore.cooldown.target).not.toBeNull();

    // Check interpolated node sat halfway between previous (x - 1) and current (x)
    const node = placedNodes.get(1);
    expect(node).toBeDefined();
    expect(node!.transform.position.x).toBeCloseTo(actorBefore.t3d.position.x - 0.5, 6);

    // Also verify 2D lerp helper compiles and runs cleanly
    const mid2d = transform2DLerp(
      TRANSFORM_2D_IDENTITY,
      actorBefore.t2d,
      0.5,
    );
    expect(mid2d.x).toBeCloseTo(actorBefore.t2d.x * 0.5, 6);

    // Save -> JSON.stringify -> JSON.parse -> Restore round-trip
    const checksumBefore = Snapshot.checksum(runtime);
    expect(checksumBefore.ok).toBe(true);
    const saved = Snapshot.save(runtime);
    expect(saved.ok).toBe(true);
    if (!saved.ok || !checksumBefore.ok) return;

    const rawJson = JSON.stringify(saved.value);
    expect(rawJson).toContain('2026-12-27T12:00:00.000Z');

    const restored = Snapshot.restore(runtime, JSON.parse(rawJson));
    expect(restored.ok).toBe(true);

    const checksumAfter = Snapshot.checksum(runtime);
    expect(checksumAfter.ok).toBe(true);
    if (checksumAfter.ok) {
      expect(checksumAfter.value).toBe(checksumBefore.value);
    }

    const after = Inspector.run(runtime, ReadState);
    expect(after.actors[0]!.createdAt).toBeInstanceOf(Date);
    expect(after.actors[0]!.createdAt.toISOString()).toBe('2026-12-27T12:00:00.000Z');
    expect(after.actors[0]!.t3d).toEqual(actorBefore.t3d);
  });

  it('creates clocks with default 60Hz, literal Hz, dynamic Hz, and rejects invalid rates', () => {
    const defaultClock = createBroughtClock();
    expect(defaultClock.hz).toBe(60);
    expect(defaultClock.dt).toBe(1 / 60);
    expect(defaultClock.Time.name).toBe('Brought/Time');
    expect(defaultClock.start()).toEqual({ step: 0, hz: 60, dt: 0 });

    const fastClock = createBroughtClock(120, 'Fast/Time');
    expect(fastClock.hz).toBe(120);
    expect(Clock.duration(fastClock.step, 0.25).steps).toBe(30);
    expect(fastClock.Time.name).toBe('Fast/Time');

    const dynamicHz: number = 30;
    const dynClock = createBroughtClock(dynamicHz, 'Dyn/Time');
    expect(dynClock.hz).toBe(30);

    expect(() => createBroughtClock(0 as number)).toThrow(RangeError);
    expect(() => createBroughtClock(-60 as number)).toThrow(RangeError);
    expect(() => createBroughtClock(59.5 as number)).toThrow(RangeError);
  });

  it('normalizes BroughtGameConfig with WebGPU-first and borderless defaults', () => {
    const resolved = defineGameConfig({
      id: 'star-drifter',
      name: 'Star Drifter',
    });

    expect(resolved.id).toBe('star-drifter');
    expect(resolved.name).toBe('Star Drifter');
    expect(resolved.version).toBe('0.1.0');
    expect(resolved.targetFps).toBe(60);
    expect(resolved.renderer.preference).toEqual(['webgpu', 'webgl']);
    expect(resolved.renderer.requireWebGpu).toBe(false);
    expect(resolved.renderer.webgpuRequiredOnDesktop).toBe(false);
    expect(resolved.desktop.windowMode).toBe('borderless');
    expect(resolved.desktop.width).toBe(1280);
    expect(resolved.desktop.height).toBe(720);
    expect(resolved.desktop.toggleFullscreenKey).toBe('F11');
    expect(resolved.desktop.title).toBe('Star Drifter');
    expect(resolved.desktop.scheme).toBe('brought');
    expect(resolved.web.outDir).toBe('dist-web');

    const strictWebGpu = defineGameConfig({
      id: 'strict-gpu',
      name: 'Strict GPU',
      renderer: { requireWebGpu: true, webgpuRequiredOnDesktop: true },
    });
    expect(strictWebGpu.renderer.preference).toEqual(['webgpu']);
    expect(strictWebGpu.renderer.webgpuRequiredOnDesktop).toBe(true);
    expect(strictWebGpu.desktop.webgpuRequiredOnDesktop).toBe(true);

    // requireWebGpu: true must override an explicit ['webgpu', 'webgl'] preference
    const strictWithExplicitPreference = defineGameConfig({
      id: 'strict-override',
      name: 'Strict Override',
      renderer: {
        preference: ['webgpu', 'webgl'],
        requireWebGpu: true,
      },
    });
    expect(strictWithExplicitPreference.renderer.preference).toEqual(['webgpu']);
    expect(strictWithExplicitPreference.renderer.requireWebGpu).toBe(true);

    // desktop.webgpuRequiredOnDesktop syncs to renderer.webgpuRequiredOnDesktop
    const desktopStrict = defineGameConfig({
      id: 'desktop-strict',
      name: 'Desktop Strict',
      desktop: { webgpuRequiredOnDesktop: true },
    });
    expect(desktopStrict.renderer.webgpuRequiredOnDesktop).toBe(true);
    expect(desktopStrict.desktop.webgpuRequiredOnDesktop).toBe(true);

    expect(() => defineGameConfig({ id: '   ', name: 'Bad' })).toThrow();
    expect(() => defineGameConfig({ id: 'ok', name: '' })).toThrow();
    expect(() =>
      defineGameConfig({ id: 'ok', name: 'Ok', targetFps: 0 }),
    ).toThrow(RangeError);
    expect(() =>
      defineGameConfig({
        id: 'ok',
        name: 'Ok',
        renderer: { preference: ['canvas' as never] },
      }),
    ).toThrow();
  });

  it('provides a headless stateful noop AudioService', async () => {
    const audio = createNoopAudioService();
    expect(audio.isHeadless).toBe(true);

    await audio.load('laser', '/sfx/laser.wav');
    expect(audio.play('laser', { channel: 'sfx', volume: 0.8 })).toBeNull();

    audio.setVolume('music', 0.4);
    expect(audio.getVolume('music')).toBe(0.4);
    audio.setVolume('sfx', 2.5);
    expect(audio.getVolume('sfx')).toBe(1);
    audio.setVolume('ui', -0.5);
    expect(audio.getVolume('ui')).toBe(0);

    audio.setMuted('voice', true);
    expect(audio.isMuted('voice')).toBe(true);
    expect(audio.isMuted('master')).toBe(false);

    audio.stop('laser');
    audio.stopChannel('sfx');
    audio.pauseAll();
    audio.resumeAll();
    audio.unload('laser');
    audio.dispose();

    expect(audio.getVolume('music')).toBe(1);
    expect(audio.isMuted('voice')).toBe(false);
  });

  it('safely detects desktop bridge via globalThis in Node and mock Electron environments', () => {
    expect(getDesktopBridge()).toBeNull();
    expect(isDesktopRuntime()).toBe(false);

    const g = globalThis as Record<string, unknown>;
    const previous = g.broughtDesktop;
    try {
      // Malformed object should be ignored
      g.broughtDesktop = { isDesktop: true };
      expect(getDesktopBridge()).toBeNull();
      expect(isDesktopRuntime()).toBe(false);

      // Valid bridge should be detected
      const mockBridge: BroughtDesktopBridge = {
        isDesktop: true,
        platform: 'win32',
        versions: { electron: '45.8.2', chrome: '156.0.0', node: '24.22.0' },
        getWindowMode: () => Promise.resolve('borderless'),
        setWindowMode: (mode) => Promise.resolve(mode),
        toggleWindowMode: () => Promise.resolve('windowed'),
        isFocused: () => Promise.resolve(true),
        quit: () => Promise.resolve(),
        onWindowModeChange: () => () => {},
      };
      g.broughtDesktop = mockBridge;

      expect(getDesktopBridge()).toBe(mockBridge);
      expect(isDesktopRuntime()).toBe(true);
    } finally {
      if (previous === undefined) {
        delete g.broughtDesktop;
      } else {
        g.broughtDesktop = previous;
      }
    }
  });
});
