import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  Application,
  Ticker,
  createBroughtRenderer,
  dracoDecoderUrls,
  type ApplicationOptions,
  type Renderer,
} from '../../src/render/index';

describe('createBroughtRenderer lifecycle & canonical layering', () => {
  const originalDracoUrls = { ...dracoDecoderUrls };
  const originalDesktop = (globalThis as { broughtDesktop?: unknown })
    .broughtDesktop;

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
  });

  function stubApplicationInit(backendName: 'webgpu' | 'webgl') {
    let capturedInitOptions: Partial<ApplicationOptions> | undefined;
    let dracoDuringInit: { jsUrl: string; wasmUrl: string } | undefined;
    const renderSpy = vi.fn();
    const destroySpy = vi.fn();

    vi.spyOn(Application.prototype, 'init').mockImplementation(async function (
      this: Application,
      opts?: Partial<ApplicationOptions>,
    ) {
      capturedInitOptions = opts;
      dracoDuringInit = { ...dracoDecoderUrls };
      const ticker = new Ticker();
      ticker.autoStart = false;
      ticker.stop();
      this.ticker = ticker;
      this.renderer = {
        name: backendName,
        canvas: {},
        screen: { width: 800, height: 600 },
        render: renderSpy,
        destroy: vi.fn(),
      } as unknown as Renderer;
    });

    vi.spyOn(Application.prototype, 'render').mockImplementation(renderSpy);
    vi.spyOn(Application.prototype, 'destroy').mockImplementation(destroySpy);

    return {
      getInitOptions: () => capturedInitOptions,
      getDracoDuringInit: () => dracoDuringInit,
      renderSpy,
      destroySpy,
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
