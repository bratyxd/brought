import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AnimatedSprite,
  Animation,
  AnimationPlayer,
  Box,
  Container3D,
  Material3D,
  Matrix4,
  PIXI,
  Skeleton,
  Texture,
  UniformGroup,
  Vector3,
  View3D,
  applyLightingPreset,
  createAssetScope,
  createBoneSocketSync,
  createDualFilter,
  createDualPostEffect,
  createDualShaderBit,
  createHitFlashFilter,
  createModelAnimator3D,
  createOutlineFilter,
  createPixelateFilter,
  createQualityTierController,
  createSpriteAnimator2D,
  createUpdatableScheduler,
  createViewTweenRunner,
  createVignetteFilter,
  disposeModel3DClonedMaterials,
  dissolveModel3D,
  normalizeModel3D,
  parseAsepriteFrameDurations,
  trackClonedMaterials,
  type BaseMaterial3D,
  type Model3DMaterialTarget,
  type PixiAssetsApiLike,
} from '../../src/render/index';
import { createNoopAudioService } from '../../src/core/index';

describe('createAssetScope & Model3D helpers', () => {
  it('bridges Pixi Assets, AssetPack bundles, and AudioService with combined progress, null guard, BVH/prepare hooks, and scoped disposal', async () => {
    const buildBvh = vi.fn();
    const prepareUpload = vi.fn(async () => {});
    const unloadSpy = vi.fn(async () => {});
    const unloadBundleSpy = vi.fn(async () => {});
    const initSpy = vi.fn(async () => {});

    const assetsStore = new Map<string, unknown>([
      ['hero.glb', { geometries: [{ buildBvh }] }],
      ['missing-ext', null],
    ]);

    const fakeAssets: PixiAssetsApiLike = {
      init: initSpy,
      add: vi.fn(),
      load: vi.fn(async (desc) => {
        const key =
          typeof desc === 'string'
            ? desc
            : Array.isArray(desc)
              ? (desc[0] ?? '')
              : ((desc as { src?: string }).src ?? '');
        return (assetsStore.get(key) ?? null) as never;
      }),
      loadBundle: vi.fn(
        async (bundleId, onProgress?: (p: number) => void) => {
          onProgress?.(0.5);
          onProgress?.(1);
          if (bundleId === 'level1') {
            return {
              tileAtlas: { id: 'atlas' },
              terrainGeom: { buildBvh },
            } as never;
          }
          return null as never;
        },
      ),
      unload: unloadSpy,
      unloadBundle: unloadBundleSpy,
    };

    const audio = createNoopAudioService();
    const audioLoadSpy = vi.spyOn(audio, 'load');
    const audioUnloadSpy = vi.spyOn(audio, 'unload');

    const scope = createAssetScope({
      audio,
      assetsApi: fakeAssets,
      renderer: {
        prepare: { upload: prepareUpload },
      } as never,
      prepareOnLoad: true,
      buildBvhOnLoad: true,
    });

    await scope.init({ manifest: 'manifest.json' });
    expect(initSpy).toHaveBeenCalledWith({ manifest: 'manifest.json' });

    const progressRatios: number[] = [];
    const loaded = await scope.load(
      [
        { alias: 'hero', src: 'hero.glb' },
        { kind: 'audio', alias: 'jump', src: '/sfx/jump.ogg' },
      ],
      (p) => progressRatios.push(p.ratio),
    );

    expect(loaded.hero).toBeDefined();
    expect(progressRatios).toEqual([0.5, 1]);
    expect(buildBvh).toHaveBeenCalledTimes(1);
    expect(prepareUpload).toHaveBeenCalledTimes(1);
    expect(audioLoadSpy).toHaveBeenCalledWith('jump', '/sfx/jump.ogg');

    // Standard AssetPack bundle loading + audio bridging.
    const bundleProgress: number[] = [];
    const bundleAssets = await scope.loadBundle('level1', {
      audioEntries: [{ kind: 'audio', alias: 'bgm', src: '/music/l1.ogg' }],
      onProgress: (p) => bundleProgress.push(p.ratio),
    });
    expect(bundleAssets.tileAtlas).toEqual({ id: 'atlas' });
    expect(bundleProgress[bundleProgress.length - 1]).toBe(1);
    expect(buildBvh).toHaveBeenCalledTimes(2);

    // Null asset throws explicit error instead of silent null.
    await expect(
      scope.loadOne({ alias: 'broken', src: 'missing-ext' }),
    ).rejects.toThrow(/resolved to null/i);

    await expect(scope.loadBundle('nonexistent')).rejects.toThrow(
      /resolved to null/i,
    );

    // Disposal unloads ONLY tracked scope keys/bundles/audio.
    await scope.dispose();
    expect(unloadSpy).toHaveBeenCalledWith(['hero']);
    expect(unloadBundleSpy).toHaveBeenCalledWith(['level1']);
    expect(audioUnloadSpy).toHaveBeenCalledWith('jump');
    expect(audioUnloadSpy).toHaveBeenCalledWith('bgm');
  });

  it('tracks and disposes Model3D cloned materials without touching shared source materials', () => {
    const sharedMat = new Material3D({ baseColor: 0x4488ff });
    const sharedDestroySpy = vi.spyOn(sharedMat, 'destroy');

    let currentMats: readonly BaseMaterial3D[] = [sharedMat];
    const fakeModel: Model3DMaterialTarget = {
      source: { materials: [sharedMat] },
      get materials() {
        return currentMats;
      },
      set materials(val: Model3DMaterialTarget['materials']) {
        if (typeof val === 'function') {
          currentMats = [val(sharedMat)];
        } else if (val === undefined) {
          currentMats = [sharedMat];
        }
      },
    };

    const clones = trackClonedMaterials(fakeModel);
    expect(clones).toHaveLength(1);
    expect(clones[0]).not.toBe(sharedMat);
    const cloneDestroySpy = vi.spyOn(clones[0]!, 'destroy');

    const count = disposeModel3DClonedMaterials(fakeModel);
    expect(count).toBe(1);
    expect(cloneDestroySpy).toHaveBeenCalledTimes(1);
    expect(sharedDestroySpy).not.toHaveBeenCalled();
    expect(fakeModel.materials).toEqual([sharedMat]);
    sharedMat.destroy();
  });

  it('normalizeModel3D uniformly scales and grounds models and dissolveModel3D steps & cleans up', () => {
    const node = new Container3D();
    const bounds = new Box(new Vector3(-10, 20, -5), new Vector3(10, 100, 5));
    const result = normalizeModel3D(
      {
        getLocalBounds: () => bounds,
        scale: node.scale,
        position: node.position,
      },
      { targetHeight: 2, anchorY: 'bottom', centerXZ: true },
    );

    expect(result.scale).toBeCloseTo(2 / 80, 6);
    expect(node.scale.x).toBeCloseTo(0.025, 6);
    expect(node.scale.y).toBeCloseTo(0.025, 6);
    expect(node.position.y).toBeCloseTo(-20 * 0.025, 6);

    // Dissolve lifecycle test
    const sharedMat = new Material3D({ baseColor: 0xffffff });
    const sharedDestroySpy = vi.spyOn(sharedMat, 'destroy');
    let assignedMats: BaseMaterial3D[] = [sharedMat];
    const modelDestroySpy = vi.fn();
    const disablePassSpy = vi.fn();

    const fakeDissolveModel = {
      source: { materials: [sharedMat] },
      destroyed: false,
      get materials(): readonly BaseMaterial3D[] {
        return assignedMats;
      },
      set materials(val: Model3DMaterialTarget['materials']) {
        if (typeof val === 'function') {
          const cloned = val(sharedMat);
          vi.spyOn(cloned, 'disablePass').mockImplementation(disablePassSpy);
          assignedMats = [cloned];
        } else if (val === undefined) {
          assignedMats = [sharedMat];
        }
      },
      getLocalBounds: () => bounds,
      removeFromParent: vi.fn(),
      destroy: modelDestroySpy,
    };

    const onComplete = vi.fn();
    const ctrl = dissolveModel3D(fakeDissolveModel, {
      durationSeconds: 1,
      onComplete,
    });
    expect(ctrl.update(0.5)).toBe(false);
    expect(ctrl.getProgress()).toBeCloseTo(0.5, 5);
    expect((assignedMats[0]!.data as Record<string, unknown>).dissolve).toBeCloseTo(0.5, 5);

    expect(ctrl.update(0.6)).toBe(true);
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(modelDestroySpy).toHaveBeenCalledWith({ children: true });
    expect(sharedDestroySpy).not.toHaveBeenCalled();
    sharedMat.destroy();
  });

  it('createBoneSocketSync tracks hierarchical skeleton joint transforms cleanly without touching Euler rotation', () => {
    const idMat = new Matrix4().elements;
    const inverseBindMatrices = new Float32Array(32);
    inverseBindMatrices.set(idMat, 0);
    inverseBindMatrices.set(idMat, 16);

    const skeleton = new Skeleton({
      parent: new Int16Array([-1, 0]),
      joints: new Int16Array([0, 1]),
      inverseBindMatrices,
      labels: ['Root', 'Hand'],
    });

    const half = Math.PI / 4; // 90 deg around Y
    skeleton.setLocalTRS(0, 1, 2, 0, 0, Math.sin(half), 0, Math.cos(half));
    skeleton.setLocalTRS(1, 0, 0, 3, 0, 0, 0, 1);

    const modelRoot = new Container3D({ label: 'character' });
    const sync = createBoneSocketSync(
      {
        skeletons: [skeleton],
        addChild: (...children: Container3D[]) => modelRoot.addChild(...children),
        getGlobalTransform: () => modelRoot.getGlobalTransform(),
      },
      { space: 'model' },
    );

    const swordSocket = sync.attach('Hand');
    expect(swordSocket.parent).toBe(modelRoot);
    // Local (0,0,3) rotated +90 deg around Y becomes (+3, 0, 0) + root (1, 2, 0) = (4, 2, 0).
    expect(swordSocket.position.x).toBeCloseTo(4, 4);
    expect(swordSocket.position.y).toBeCloseTo(2, 4);
    expect(swordSocket.position.z).toBeCloseTo(0, 4);
    expect(swordSocket.rotationDirty).toBe(false);

    // Pose changes update socket on next explicit update().
    skeleton.setLocalTRS(1, 0, 5, 0, 0, 0, 0, 1);
    sync.update();
    expect(swordSocket.position.x).toBeCloseTo(1, 4);
    expect(swordSocket.position.y).toBeCloseTo(7, 4);
    expect(swordSocket.position.z).toBeCloseTo(0, 4);

    expect(sync.detach(swordSocket)).toBe(true);
    expect(sync.count).toBe(0);
    sync.dispose();
    skeleton.destroy();
  });
});

describe('Dual-Backend Shaders, Quality Tiers & Lighting Presets', () => {
  const originalAdapter = PIXI.DOMAdapter.get();

  afterEach(() => {
    PIXI.DOMAdapter.set(originalAdapter);
  });

  it('enforces BOTH GLSL and WGSL sources on createDualFilter, createDualShaderBit, and createDualPostEffect', () => {
    // Provide a minimal headless canvas stub for PixiJS GlProgram precision probing in Node.
    PIXI.DOMAdapter.set({
      ...originalAdapter,
      createCanvas: () => ({ getContext: () => null }) as never,
    });

    expect(() =>
      createDualFilter({ glFragment: '', wgslFragment: 'fn mainFragment() {}' }),
    ).toThrow(/glFragment/i);
    expect(() =>
      createDualFilter({ glFragment: 'void main() {}', wgslFragment: '   ' }),
    ).toThrow(/wgslFragment/i);

    const vignette = createVignetteFilter({ strength: 0.8 });
    const hitFlash = createHitFlashFilter({ intensity: 0.5 });
    const pixelate = createPixelateFilter({ pixelSize: 6 });
    const outline = createOutlineFilter({ thickness: 3 });

    for (const f of [vignette, hitFlash, pixelate, outline]) {
      expect(f.resolution).toBe('inherit');
      expect(f.glProgram).toBeDefined();
      expect(f.gpuProgram).toBeDefined();
    }
    expect(outline.padding).toBe(5);

    expect(() =>
      createDualShaderBit({
        name: 'broken',
        gpu: {},
        gl: { fragment: { material: 'albedo = vec3(1.0);' } },
      }),
    ).toThrow(/gpu/i);

    const validBit = createDualShaderBit({
      name: 'tintBit',
      gpu: { fragment: { material: 'albedo *= 0.5;' } },
      gl: { fragment: { material: 'albedo *= 0.5;' } },
    });
    expect(validBit.name).toBe('tintBit');

    expect(() =>
      createDualPostEffect({ gpu: '', gl: 'vec4 effect(vec2 uv) { return sampleColor(uv); }' }),
    ).toThrow(/gpu/i);

    const post = createDualPostEffect({
      stage: 'afterToneMapping',
      uniforms: new UniformGroup({ uAmount: { value: 1, type: 'f32' } }),
      gpu: 'fn effect(uv: vec2<f32>) -> vec4<f32> { return sampleColor(uv); }',
      gl: 'vec4 effect(vec2 uv) { return sampleColor(uv); }',
    });
    expect(post.stage).toBe('afterToneMapping');
    expect(post.getUniforms()).not.toBeNull();
  });

  it('guards SSAO/DoF under orthographic cameras and WebGL MSAA + sceneNormals conflicts', () => {
    const view3d = new View3D();
    const ssao = { enabled: true, sceneNormals: true };
    const bloom = { enabled: true };
    const dof = { enabled: true };
    const fxaa = { enabled: false };

    const quality = createQualityTierController({
      view3d,
      initialTier: 'high',
      backend: 'webgl',
      antialias: true,
      passes: { ssao, bloom, dof, fxaa },
    });

    // Perspective WebGL + ssao.sceneNormals=true enables FXAA fallback and warns.
    expect(ssao.enabled).toBe(true);
    expect(fxaa.enabled).toBe(true);
    expect(quality.getState().webglSceneNormalsFallbackFxaa).toBe(true);
    expect(quality.getState().warnings.length).toBeGreaterThan(0);

    // Switching camera to orthographic disables both SSAO and DoF automatically.
    view3d.camera.mode = 'orthographic';
    const orthoState = quality.syncCameraGuards();
    expect(orthoState.orthoGuarded).toBe(true);
    expect(ssao.enabled).toBe(false);
    expect(dof.enabled).toBe(false);
    expect(bloom.enabled).toBe(true);

    // Low tier lowers shadow quality and disables bloom.
    quality.setTier('low');
    expect(view3d.shadowQuality).toBe('low');
    expect(view3d.shadowFilter).toBe('hard');
    expect(bloom.enabled).toBe(false);

    view3d.destroy({ children: true });
  });

  it('applyLightingPreset mounts lights in world3d, sets ACES tone mapping, and disposes cleanly', () => {
    const view3d = new View3D();
    const world3d = new Container3D({ parent: view3d.root });

    for (const presetName of ['daylight', 'studio', 'neon'] as const) {
      const applied = applyLightingPreset(view3d, world3d, presetName);
      expect(view3d.toneMapping).toBe('aces');
      expect(applied.lights.length).toBeGreaterThan(0);
      expect(world3d.children.length).toBe(applied.lights.length);
      expect(view3d.camera.parent).toBe(view3d.root);

      applied.dispose();
      expect(world3d.children).toHaveLength(0);
    }

    view3d.destroy({ children: true });
  });
});

describe('UpdatableScheduler, Animators & ViewTweenRunner', () => {
  it('createUpdatableScheduler forces autoUpdate=false, supports pause/timeScale, and steps mixed targets', () => {
    const scheduler = createUpdatableScheduler();

    const tickerActor = {
      autoUpdate: true,
      deltaMS: 0,
      update(ticker?: { deltaMS: number }) {
        this.deltaMS += ticker?.deltaMS ?? 0;
      },
    };
    const grassPipe = { time: 0 };
    const dtTicks: number[] = [];

    const unregActor = scheduler.register(tickerActor);
    scheduler.register(grassPipe);
    scheduler.register((dt) => dtTicks.push(dt));

    expect(tickerActor.autoUpdate).toBe(false);
    expect(scheduler.size).toBe(3);

    scheduler.timeScale = 0.5;
    scheduler.update(0.2);
    expect(tickerActor.deltaMS).toBeCloseTo(100, 4);
    expect(grassPipe.time).toBeCloseTo(0.1, 6);
    expect(dtTicks).toEqual([0.1]);

    scheduler.pause();
    scheduler.update(0.2);
    expect(dtTicks).toHaveLength(1);

    scheduler.resume();
    unregActor();
    scheduler.update(0.1);
    expect(tickerActor.deltaMS).toBeCloseTo(100, 4);
    expect(dtTicks).toHaveLength(2);
    scheduler.clear();
  });

  it('createModelAnimator3D cross-fades clip weights smoothly and returns from one-shots', () => {
    const target = new Container3D();
    const idle = new Animation({ label: 'Idle', tracks: [], duration: 1 });
    const run = new Animation({ label: 'Run', tracks: [], duration: 1 });
    const attack = new Animation({ label: 'Attack', tracks: [], duration: 0.4 });
    const player = new AnimationPlayer({
      target,
      animations: [idle, run, attack],
      autoUpdate: true,
    });

    const anim = createModelAnimator3D(player, {
      defaultClip: 'Idle',
      defaultFadeSeconds: 0.4,
    });

    expect(player.autoUpdate).toBe(false);
    expect(anim.getCurrentClip()).toBe('Idle');

    anim.crossFadeTo('Run', 0.4);
    expect(anim.isFading()).toBe(true);
    anim.update(0.2);
    expect(player.getState('Run').weight).toBeCloseTo(0.5, 4);
    expect(player.getState('Idle').weight).toBeCloseTo(0.5, 4);

    anim.update(0.25);
    expect(anim.isFading()).toBe(false);
    expect(player.getState('Run').weight).toBe(1);
    expect(player.getState('Idle').playing).toBe(false);

    const onComplete = vi.fn();
    anim.playOneShot('Attack', {
      returnTo: 'Idle',
      fadeInSeconds: 0,
      fadeOutSeconds: 0,
      onComplete,
    });
    expect(anim.getCurrentClip()).toBe('Attack');

    anim.update(0.5);
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(anim.getCurrentClip()).toBe('Idle');

    anim.dispose();
    player.destroy();
  });

  it('createSpriteAnimator2D fixes swap freeze via gotoAndPlay(0) and parses Aseprite durations', () => {
    const frames = parseAsepriteFrameDurations({
      textures: {
        'idle_0.png': Texture.WHITE,
        'idle_1.png': Texture.EMPTY,
      },
      data: {
        frames: {
          'idle_0.png': { duration: 120 },
          'idle_1.png': { duration: 80 },
        },
      },
    });
    expect(frames).toHaveLength(2);
    expect(frames[0]?.time).toBe(120);
    expect(frames[1]?.time).toBe(80);

    const sprite = new AnimatedSprite({
      textures: [Texture.WHITE, Texture.EMPTY],
      autoUpdate: true,
    });

    const animator = createSpriteAnimator2D(
      sprite,
      {
        idle: { frames, loop: true },
        attack: {
          frames: [Texture.WHITE, Texture.EMPTY],
          fps: 20,
          loop: false,
        },
      },
      { initialClip: 'idle' },
    );

    expect(sprite.autoUpdate).toBe(false);
    expect(sprite.playing).toBe(true);

    // Switching clip swaps .textures and keeps sprite playing via gotoAndPlay(0).
    const done = vi.fn();
    animator.playOneShot('attack', 'idle', done);
    expect(animator.getCurrentClip()).toBe('attack');
    expect(sprite.playing).toBe(true);

    for (let i = 0; i < 10; i++) {
      animator.update(0.05);
    }
    expect(done).toHaveBeenCalledTimes(1);
    expect(animator.getCurrentClip()).toBe('idle');
    expect(sprite.playing).toBe(true);

    animator.dispose();
    sprite.destroy({ texture: false, textureSource: false });
  });

  it('createViewTweenRunner steps scalar and object tweens cleanly with delay, yoyo, and cancellation', () => {
    const runner = createViewTweenRunner();
    const values: number[] = [];
    const onDone = vi.fn();

    runner.to({
      from: 0,
      to: 100,
      durationSeconds: 0.5,
      delaySeconds: 0.1,
      ease: 'linear',
      onUpdate: (v) => values.push(v),
      onComplete: onDone,
    });

    runner.update(0.05); // still inside delay
    expect(values).toHaveLength(0);

    runner.update(0.3); // 0.05s delay left, then 0.25s elapsed -> 50%
    expect(values[values.length - 1]).toBeCloseTo(50, 4);

    runner.update(0.3); // completes
    expect(values[values.length - 1]).toBe(100);
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(runner.activeCount).toBe(0);

    const obj = { alpha: 0, scale: 1 };
    const handle = runner.toTarget(
      obj,
      { alpha: 1, scale: 2 },
      { durationSeconds: 1, ease: 'linear' },
    );
    runner.update(0.5);
    expect(obj.alpha).toBeCloseTo(0.5, 4);
    expect(obj.scale).toBeCloseTo(1.5, 4);
    handle.cancel();
    runner.update(0.5);
    expect(obj.alpha).toBeCloseTo(0.5, 4);

    runner.dispose();
  });
});
