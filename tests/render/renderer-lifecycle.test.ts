import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  Application,
  Ticker,
  createBroughtRenderer,
  dracoDecoderUrls,
  resolveDracoDecoderUrl,
  type ApplicationOptions,
  type Renderer,
} from '../../src/render/index';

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
    opts?: { readonly gpuDeviceLost?: Promise<{ reason?: string }> },
  ) {
    let capturedInitOptions: Partial<ApplicationOptions> | undefined;
    let dracoDuringInit: { jsUrl: string; wasmUrl: string } | undefined;
    const renderSpy = vi.fn();
    const destroySpy = vi.fn();
    const queueResizeSpy = vi.fn();

    const rendererListeners = new Map<string, Set<(...args: unknown[]) => void>>();
    const canvasListeners = new Map<string, Set<(event: unknown) => void>>();

    const emitRendererEvent = (name: string, ...args: unknown[]) => {
      for (const fn of rendererListeners.get(name) ?? []) {
        fn(...args);
      }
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
        screen: { width: 800, height: 600 },
        render: renderSpy,
        destroy: vi.fn(),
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
      emitRendererEvent,
      emitCanvasEvent,
      rendererListeners,
      canvasListeners,
    };
  }

  it('mounts canonical stage layers with 3D world3d under view3d.root and configures Draco before init', async () => {
    const stub = stubApplicationInit('webgpu');

    const handle = await createBroughtRenderer({
      enable3D: true,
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
    expect(handle.view3d?.toneMapping).toBe('aces');
    expect(handle.world3d?.parent).toBe(handle.view3d?.root);
    // Camera lives on view3d.root beside world3d, never inside world3d.
    expect(handle.view3d?.camera.parent).toBe(handle.view3d?.root);
    expect(handle.world3d?.children).toHaveLength(0);

    // Canonical stage order: background2d -> view3d -> world2d -> hudLayer
    expect(handle.stage.children).toEqual([
      handle.background2d,
      handle.view3d,
      handle.world2d,
      handle.hudLayer,
    ]);

    handle.renderFrame();
    expect(stub.renderSpy).toHaveBeenCalledTimes(1);

    const view3dRef = handle.view3d!;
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

  it('resolves relative Draco paths against document.baseURI on subpath static hosts', async () => {
    (globalThis as { document?: { baseURI: string } }).document = {
      baseURI: 'https://bratyxd.github.io/my-game/index.html',
    };

    const stub = stubApplicationInit('webgpu');
    const handle = await createBroughtRenderer({
      dracoDecoderPath: './draco',
    });

    expect(stub.getDracoDuringInit()).toEqual({
      jsUrl: 'https://bratyxd.github.io/my-game/draco/draco_wasm_wrapper.js',
      wasmUrl: 'https://bratyxd.github.io/my-game/draco/draco_decoder.wasm',
    });

    handle.dispose();
  });

  it('wires ResizeObserver on element resizeTo, exposes onResize/onContextLost/onContextRestored, and cleans up on dispose', async () => {
    let observerCallback: (() => void) | null = null;
    const observeSpy = vi.fn();
    const disconnectSpy = vi.fn();

    class FakeResizeObserver {
      constructor(cb: () => void) {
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

    let resolveDeviceLost!: (info: { reason?: string }) => void;
    const deviceLostPromise = new Promise<{ reason?: string }>((resolve) => {
      resolveDeviceLost = resolve;
    });

    const stub = stubApplicationInit('webgpu', {
      gpuDeviceLost: deviceLostPromise,
    });
    const fakeElement = { nodeType: 1 } as unknown as HTMLElement;

    const handle = await createBroughtRenderer({
      resizeTo: fakeElement,
    });

    expect(observeSpy).toHaveBeenCalledWith(fakeElement);
    expect(observerCallback).not.toBeNull();

    // Trigger ResizeObserver -> queues Pixi resize.
    observerCallback!();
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

    // WebGPU device.lost triggers onContextLost.
    resolveDeviceLost({ reason: 'destroyed' });
    await Promise.resolve();
    await Promise.resolve();
    expect(lostEvents).toHaveLength(1);
    expect(lostEvents[0]).toMatchObject({
      backend: 'webgpu',
      reason: 'destroyed',
    });

    // Canvas webglcontextlost / webglcontextrestored and renderer contextChange fire hooks.
    stub.emitCanvasEvent('webglcontextlost', { type: 'webglcontextlost' });
    stub.emitCanvasEvent('webglcontextrestored', {
      type: 'webglcontextrestored',
    });
    stub.emitRendererEvent('contextChange', { device: 'restored' });
    expect(lostEvents).toHaveLength(2);
    expect(restoredEvents).toHaveLength(2);

    unsubLost();
    unsubRestored();

    handle.dispose();
    expect(disconnectSpy).toHaveBeenCalledTimes(1);
    expect(stub.rendererListeners.get('resize')?.size ?? 0).toBe(0);
    expect(stub.rendererListeners.get('contextChange')?.size ?? 0).toBe(0);
    expect(stub.canvasListeners.get('webglcontextlost')?.size ?? 0).toBe(0);
    expect(stub.canvasListeners.get('webglcontextrestored')?.size ?? 0).toBe(0);

    // Firing observer after dispose does not call queueResize.
    observerCallback!();
    expect(stub.queueResizeSpy).toHaveBeenCalledTimes(1);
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
    expect(fallbackHandle.view3d).toBeNull();
    expect(fallbackHandle.world3d).toBeNull();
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
