import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  Application,
  PIXI,
  Ticker,
  createBroughtRenderer,
  type ApplicationOptions,
  type Renderer,
} from '../../src/render/index';
import {
  createBroughtRenderer3D,
  dracoDecoderUrls,
  resolveDracoDecoderUrl,
} from '../../src/render3d/index';

describe('resolveDracoDecoderUrl', () => {
  it('resolves relative paths against baseURI for subpath static hosting and preserves absolute URLs', () => {
    const itchBase = 'https://v6p9d9t4.ssl.hwcdn.net/html/12345/index.html';
    const ghPagesBase = 'https://bratyxd.github.io/star-drifter/index.html';

    expect(
      resolveDracoDecoderUrl('./draco/draco_decoder.wasm', itchBase),
    ).toBe('https://v6p9d9t4.ssl.hwcdn.net/html/12345/draco/draco_decoder.wasm');

    expect(
      resolveDracoDecoderUrl('draco/draco_wasm_wrapper.js', ghPagesBase),
    ).toBe('https://bratyxd.github.io/star-drifter/draco/draco_wasm_wrapper.js');

    expect(
      resolveDracoDecoderUrl('/vendor/draco/draco_decoder.wasm', ghPagesBase),
    ).toBe('https://bratyxd.github.io/vendor/draco/draco_decoder.wasm');

    // Absolute schemes stay completely untouched.
    expect(
      resolveDracoDecoderUrl('https://cdn.example.com/draco.wasm', itchBase),
    ).toBe('https://cdn.example.com/draco.wasm');
    expect(
      resolveDracoDecoderUrl('http://localhost:5173/draco.wasm', itchBase),
    ).toBe('http://localhost:5173/draco.wasm');
    expect(
      resolveDracoDecoderUrl('blob:https://example.com/abc-123', itchBase),
    ).toBe('blob:https://example.com/abc-123');
    expect(
      resolveDracoDecoderUrl('data:application/wasm;base64,AAAA', itchBase),
    ).toBe('data:application/wasm;base64,AAAA');
    expect(
      resolveDracoDecoderUrl('brought://app/draco/draco_decoder.wasm', itchBase),
    ).toBe('brought://app/draco/draco_decoder.wasm');
    expect(
      resolveDracoDecoderUrl('file:///C:/game/draco/draco_decoder.wasm', itchBase),
    ).toBe('file:///C:/game/draco/draco_decoder.wasm');
  });
});

describe('createBroughtRenderer lifecycle & canonical layering', () => {
  const originalDracoUrls = { ...dracoDecoderUrls };
  const originalDesktop = (globalThis as { broughtDesktop?: unknown })
    .broughtDesktop;
  const originalDocument = (globalThis as { document?: unknown }).document;
  const originalResizeObserver = (
    globalThis as { ResizeObserver?: unknown }
  ).ResizeObserver;

  afterEach(() => {
    vi.restoreAllMocks();
    dracoDecoderUrls.jsUrl = originalDracoUrls.jsUrl;
    dracoDecoderUrls.wasmUrl = originalDracoUrls.wasmUrl;
    if (originalDesktop === undefined) {
      delete (globalThis as { broughtDesktop?: unknown }).broughtDesktop;
    } else {
      (globalThis as { broughtDesktop?: unknown }).broughtDesktop =
        originalDesktop;
    }
    if (originalDocument === undefined) {
      delete (globalThis as { document?: unknown }).document;
    } else {
      (globalThis as { document?: unknown }).document = originalDocument;
    }
    if (originalResizeObserver === undefined) {
      delete (globalThis as { ResizeObserver?: unknown }).ResizeObserver;
    } else {
      (globalThis as { ResizeObserver?: unknown }).ResizeObserver =
        originalResizeObserver;
    }
  });

  function stubApplicationInit(
    backendName: 'webgpu' | 'webgl',
    opts?: {
      readonly gpuDeviceLost?: Promise<{ reason?: string }>;
      readonly omitContextChangeRunner?: boolean;
    },
  ) {
    let capturedInitOptions: Partial<ApplicationOptions> | undefined;
    let dracoDuringInit: { jsUrl: string; wasmUrl: string } | undefined;
    const renderSpy = vi.fn();
    const destroySpy = vi.fn();
    const queueResizeSpy = vi.fn();
    const resizeSpy = vi.fn((w: number, h: number) => {
      screen.width = w;
      screen.height = h;
    });
    const screen = { width: 800, height: 600 };

    const rendererListeners = new Map<string, Set<(...args: unknown[]) => void>>();
    const canvasListeners = new Map<string, Set<(event: unknown) => void>>();
    const contextChangeRunner = new PIXI.SystemRunner('contextChange');

    const emitRendererEvent = (name: string, ...args: unknown[]) => {
      for (const fn of rendererListeners.get(name) ?? []) {
        fn(...args);
      }
    };

    const emitContextChangeRunner = (context?: unknown) => {
      contextChangeRunner.emit(context);
    };

    const emitCanvasEvent = (name: string, event: unknown) => {
      for (const fn of canvasListeners.get(name) ?? []) {
        fn(event);
      }
    };

    vi.spyOn(Application.prototype, 'init').mockImplementation(async function (
      this: Application,
      initOpts?: Partial<ApplicationOptions>,
    ) {
      capturedInitOptions = initOpts;
      dracoDuringInit = { ...dracoDecoderUrls };
      const ticker = new Ticker();
      ticker.autoStart = false;
      ticker.stop();
      this.ticker = ticker;
      const canvasMock = {
        addEventListener: (type: string, fn: (event: unknown) => void) => {
          let set = canvasListeners.get(type);
          if (!set) {
            set = new Set();
            canvasListeners.set(type, set);
          }
          set.add(fn);
        },
        removeEventListener: (type: string, fn: (event: unknown) => void) => {
          canvasListeners.get(type)?.delete(fn);
        },
      };
      this.renderer = {
        name: backendName,
        canvas: canvasMock,
        screen,
        resize: resizeSpy,
        render: renderSpy,
        destroy: vi.fn(),
        ...(opts?.omitContextChangeRunner
          ? {}
          : { runners: { contextChange: contextChangeRunner } }),
        on: (name: string, fn: (...args: unknown[]) => void) => {
          let set = rendererListeners.get(name);
          if (!set) {
            set = new Set();
            rendererListeners.set(name, set);
          }
          set.add(fn);
        },
        off: (name: string, fn: (...args: unknown[]) => void) => {
          rendererListeners.get(name)?.delete(fn);
        },
        ...(opts?.gpuDeviceLost
          ? { device: { gpu: { device: { lost: opts.gpuDeviceLost } } } }
          : {}),
      } as unknown as Renderer;
      (this as unknown as { queueResize: () => void }).queueResize =
        queueResizeSpy;
    });

    vi.spyOn(Application.prototype, 'render').mockImplementation(renderSpy);
    vi.spyOn(Application.prototype, 'destroy').mockImplementation(destroySpy);

    return {
      getInitOptions: () => capturedInitOptions,
      getDracoDuringInit: () => dracoDuringInit,
      renderSpy,
      destroySpy,
      queueResizeSpy,
      resizeSpy,
      emitRendererEvent,
      emitContextChangeRunner,
      contextChangeRunner,
      emitCanvasEvent,
      rendererListeners,
      canvasListeners,
    };
  }

  it('initializes pure 2D createBroughtRenderer with canvas, width/height, resize, and canonical 2D layers (zero 3D fields)', async () => {
    const stub = stubApplicationInit('webgpu');
    const handle = await createBroughtRenderer();

    expect(stub.getInitOptions()?.preference).toEqual(['webgpu', 'webgl']);
    expect(stub.getInitOptions()?.autoStart).toBe(false);
    expect(handle.backend).toBe('webgpu');
    expect(handle.isWebGpu).toBe(true);
    expect(handle.canvas).toBeDefined();
    expect(handle.width).toBe(800);
    expect(handle.height).toBe(600);
    expect('view3d' in handle).toBe(false);
    expect('world3d' in handle).toBe(false);
    expect(handle.stage.children).toEqual([
      handle.background2d,
      handle.world2d,
      handle.hudLayer,
    ]);

    handle.resize(1280, 720);
    expect(stub.resizeSpy).toHaveBeenCalledWith(1280, 720);
    expect(handle.width).toBe(1280);
    expect(handle.height).toBe(720);

    // Invalid dimensions are safely ignored.
    handle.resize(0, 500);
    handle.resize(-10, 500);
    expect(stub.resizeSpy).toHaveBeenCalledTimes(1);

    handle.dispose();
    // resize after dispose is a no-op.
    handle.resize(640, 480);
    expect(stub.resizeSpy).toHaveBeenCalledTimes(1);
  });

  it('mounts canonical stage layers with 3D world3d under view3d.root and configures Draco before init', async () => {
    const stub = stubApplicationInit('webgpu');

    const handle = await createBroughtRenderer3D({
      dracoDecoderPath: '/vendor/draco/',
    });

    expect(stub.getInitOptions()?.preference).toEqual(['webgpu', 'webgl']);
    expect(stub.getInitOptions()?.autoStart).toBe(false);
    expect(stub.getDracoDuringInit()).toEqual({
      jsUrl: '/vendor/draco/draco_wasm_wrapper.js',
      wasmUrl: '/vendor/draco/draco_decoder.wasm',
    });

    expect(handle.backend).toBe('webgpu');
    expect(handle.isWebGpu).toBe(true);
    expect(handle.view3d).not.toBeNull();
    expect(handle.world3d).not.toBeNull();
    expect(handle.view3d.toneMapping).toBe('aces');
    expect(handle.world3d.parent).toBe(handle.view3d.root);
    // Camera lives on view3d.root beside world3d, never inside world3d.
    expect(handle.view3d.camera.parent).toBe(handle.view3d.root);
    expect(handle.world3d.children).toHaveLength(0);

    // Canonical stage order: background2d -> view3d -> world2d -> hudLayer
    expect(handle.stage.children).toEqual([
      handle.background2d,
      handle.view3d,
      handle.world2d,
      handle.hudLayer,
    ]);

    handle.renderFrame();
    expect(stub.renderSpy).toHaveBeenCalledTimes(1);

    const view3dRef = handle.view3d;
    const viewDestroySpy = vi.spyOn(view3dRef, 'destroy');

    handle.dispose();
    // Idempotent second dispose call is a safe no-op.
    handle.dispose();

    expect(viewDestroySpy).toHaveBeenCalledWith({ children: true });
    expect(stub.destroySpy).toHaveBeenCalledTimes(1);
    expect(stub.destroySpy).toHaveBeenCalledWith(
      { removeView: true, releaseGlobalResources: false },
      { children: true, texture: false, textureSource: false },
    );

    // renderFrame after dispose is a no-op.
    handle.renderFrame();
    expect(stub.renderSpy).toHaveBeenCalledTimes(1);
  });

  it('supports createBroughtRenderer3D({ enable3D: false }) without mounting View3D', async () => {
    stubApplicationInit('webgpu');
    const handle = await createBroughtRenderer3D({ enable3D: false });
    expect(handle.view3d).toBeNull();
    expect(handle.world3d).toBeNull();
    expect(handle.stage.children).toEqual([
      handle.background2d,
      handle.world2d,
      handle.hudLayer,
    ]);
    handle.dispose();
  });

  it('resolves relative Draco paths and root "/" cleanly against document.baseURI on subpath static hosts', async () => {
    (globalThis as { document?: { baseURI: string } }).document = {
      baseURI: 'https://bratyxd.github.io/my-game/index.html',
    };

    const stub = stubApplicationInit('webgpu');
    const handle = await createBroughtRenderer3D({
      dracoDecoderPath: './draco',
    });

    expect(stub.getDracoDuringInit()).toEqual({
      jsUrl: 'https://bratyxd.github.io/my-game/draco/draco_wasm_wrapper.js',
      wasmUrl: 'https://bratyxd.github.io/my-game/draco/draco_decoder.wasm',
    });
    handle.dispose();

    // Root '/' must preserve leading slash and resolve to origin root, not subpath.
    const rootStub = stubApplicationInit('webgpu');
    const rootHandle = await createBroughtRenderer3D({
      dracoDecoderPath: '/',
    });
    expect(rootStub.getDracoDuringInit()).toEqual({
      jsUrl: 'https://bratyxd.github.io/draco_wasm_wrapper.js',
      wasmUrl: 'https://bratyxd.github.io/draco_decoder.wasm',
    });
    rootHandle.dispose();
  });

  it('wires ResizeObserver with 0x0 guard, subscribes to real runners.contextChange, tracks contextLossCount, and cleans up on dispose', async () => {
    type FakeRoEntry = { contentRect: { width: number; height: number } };
    let observerCallback: ((entries?: FakeRoEntry[]) => void) | null = null;
    const observeSpy = vi.fn();
    const disconnectSpy = vi.fn();

    class FakeResizeObserver {
      constructor(cb: (entries?: FakeRoEntry[]) => void) {
        observerCallback = cb;
      }
      observe(target: unknown) {
        observeSpy(target);
      }
      disconnect() {
        disconnectSpy();
      }
    }

    (globalThis as { ResizeObserver?: unknown }).ResizeObserver =
      FakeResizeObserver;

    let resolveDeviceLost1!: (info: { reason?: string }) => void;
    const deviceLostPromise1 = new Promise<{ reason?: string }>((resolve) => {
      resolveDeviceLost1 = resolve;
    });
    let resolveDeviceLost2!: (info: { reason?: string }) => void;
    const deviceLostPromise2 = new Promise<{ reason?: string }>((resolve) => {
      resolveDeviceLost2 = resolve;
    });

    const stub = stubApplicationInit('webgpu', {
      gpuDeviceLost: deviceLostPromise1,
    });
    const fakeElement = {
      nodeType: 1,
      clientWidth: 0,
      clientHeight: 0,
    } as unknown as HTMLElement;

    const handle = await createBroughtRenderer({
      resizeTo: fakeElement,
    });

    expect(observeSpy).toHaveBeenCalledWith(fakeElement);
    expect(observerCallback).not.toBeNull();
    expect(handle.contextLossCount).toBe(0);

    // 0x0 / collapsed ResizeObserver entries must be ignored so WebGPU never creates a 0-size swapchain.
    observerCallback!([{ contentRect: { width: 0, height: 0 } }]);
    observerCallback!([{ contentRect: { width: 800, height: 0 } }]);
    observerCallback!([{ contentRect: { width: 0, height: 600 } }]);
    observerCallback!([]); // falls back to clientWidth=0, clientHeight=0
    expect(stub.queueResizeSpy).toHaveBeenCalledTimes(0);

    // Valid non-zero dimensions queue a Pixi resize.
    observerCallback!([{ contentRect: { width: 800, height: 600 } }]);
    expect(stub.queueResizeSpy).toHaveBeenCalledTimes(1);

    // Subscribe to onResize, onContextLost, onContextRestored.
    const resizeCalls: Array<[number, number]> = [];
    const lostEvents: unknown[] = [];
    const restoredEvents: unknown[] = [];

    const unsubResize = handle.onResize((w, h) => resizeCalls.push([w, h]));
    const unsubLost = handle.onContextLost((ev) => lostEvents.push(ev));
    const unsubRestored = handle.onContextRestored((ev) =>
      restoredEvents.push(ev),
    );

    stub.emitRendererEvent('resize', 1280, 720);
    expect(resizeCalls).toEqual([[1280, 720]]);

    // Unsubscribing stops further resize deliveries.
    unsubResize();
    stub.emitRendererEvent('resize', 1920, 1080);
    expect(resizeCalls).toHaveLength(1);

    // 1st WebGPU device.lost triggers onContextLost and increments contextLossCount.
    resolveDeviceLost1({ reason: 'destroyed' });
    await Promise.resolve();
    await Promise.resolve();
    expect(lostEvents).toHaveLength(1);
    expect(handle.contextLossCount).toBe(1);
    expect(lostEvents[0]).toMatchObject({
      backend: 'webgpu',
      reason: 'destroyed',
    });

    // Real PixiJS v8 SystemRunner `runners.contextChange` recovery notifies onContextRestored
    // AND re-attaches to the newly restored GPUDevice.lost promise!
    const restoredGpu = { device: { lost: deviceLostPromise2 } };
    (handle.app.renderer as unknown as { gpu?: unknown }).gpu = restoredGpu;
    stub.emitContextChangeRunner(restoredGpu);
    expect(restoredEvents).toHaveLength(1);
    expect(restoredEvents[0]).toMatchObject({
      backend: 'webgpu',
      reason: 'contextChange',
      nativeEvent: restoredGpu,
    });

    // 2nd WebGPU device.lost fires cleanly after recovery!
    resolveDeviceLost2({ reason: 'unknown' });
    await Promise.resolve();
    await Promise.resolve();
    expect(lostEvents).toHaveLength(2);
    expect(handle.contextLossCount).toBe(2);
    expect(lostEvents[1]).toMatchObject({
      backend: 'webgpu',
      reason: 'unknown',
    });

    unsubLost();
    unsubRestored();

    handle.dispose();
    expect(disconnectSpy).toHaveBeenCalledTimes(1);
    expect(stub.contextChangeRunner.items).toHaveLength(0);
    expect(stub.rendererListeners.get('resize')?.size ?? 0).toBe(0);
    expect(stub.canvasListeners.get('webglcontextlost')?.size ?? 0).toBe(0);
    expect(stub.canvasListeners.get('webglcontextrestored')?.size ?? 0).toBe(0);

    // Firing observer after dispose does not call queueResize.
    observerCallback!([{ contentRect: { width: 1024, height: 768 } }]);
    expect(stub.queueResizeSpy).toHaveBeenCalledTimes(1);
  });

  it('deduplicates WebGL runners.contextChange + canvas webglcontextrestored within the same restore cycle', async () => {
    const stub = stubApplicationInit('webgl');
    const handle = await createBroughtRenderer();

    const lostEvents: unknown[] = [];
    const restoredEvents: unknown[] = [];
    handle.onContextLost((ev) => lostEvents.push(ev));
    handle.onContextRestored((ev) => restoredEvents.push(ev));

    stub.emitCanvasEvent('webglcontextlost', { type: 'webglcontextlost' });
    expect(lostEvents).toHaveLength(1);
    expect(handle.contextLossCount).toBe(1);

    // On real PixiJS v8 WebGL, GlContextSystem runs first and emits runners.contextChange,
    // immediately followed by our canvas 'webglcontextrestored' listener in the same turn.
    stub.emitContextChangeRunner({ kind: 'gl-context' });
    stub.emitCanvasEvent('webglcontextrestored', {
      type: 'webglcontextrestored',
    });
    expect(restoredEvents).toHaveLength(1);

    // After a microtask turn, a second independent restore cycle fires cleanly again.
    await Promise.resolve();
    stub.emitCanvasEvent('webglcontextrestored', {
      type: 'webglcontextrestored',
    });
    expect(restoredEvents).toHaveLength(2);

    handle.dispose();
    expect(stub.contextChangeRunner.items).toHaveLength(0);
  });

  it('enforces desktop WebGPU policy (warns by default, throws and cleans up when webgpuRequiredOnDesktop is true)', async () => {
    (globalThis as { broughtDesktop?: { isDesktop: true } }).broughtDesktop = {
      isDesktop: true,
    };

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    stubApplicationInit('webgl');

    const fallbackHandle = await createBroughtRenderer({
      webgpuRequiredOnDesktop: false,
    });
    expect(fallbackHandle.backend).toBe('webgl');
    expect(fallbackHandle.isWebGpu).toBe(false);
    expect(fallbackHandle.stage.children).toEqual([
      fallbackHandle.background2d,
      fallbackHandle.world2d,
      fallbackHandle.hudLayer,
    ]);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    fallbackHandle.dispose();

    const strictStub = stubApplicationInit('webgl');
    await expect(
      createBroughtRenderer({ webgpuRequiredOnDesktop: true }),
    ).rejects.toThrow(/webgpuRequiredOnDesktop/i);
    expect(strictStub.destroySpy).toHaveBeenCalledTimes(1);
  });
});
