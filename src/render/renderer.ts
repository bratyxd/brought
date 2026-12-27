// CRITICAL: Side-effect import `@pixi/3d` BEFORE any `Application.init()` call so
// `@pixi/3d`'s WebGPU and WebGL2 renderer loaders are registered with PixiJS.
import '@pixi/3d';

import {
  Container3D,
  View3D,
  setDracoDecoderPath,
  type View3DOptions,
  type dracoDecoderUrls,
} from '@pixi/3d';
import {
  Application,
  Container,
  type ApplicationOptions,
} from 'pixi.js';
import {
  DEFAULT_BROUGHT_RENDERER_CONFIG,
  type BroughtRendererBackend,
  type BroughtRendererConfig,
} from '../shared/types';
import {
  assertRendererBackend,
  isBroughtDesktopRuntime,
  resolveRendererPreference,
} from './preference';

/**
 * Draco decoder URL configuration for offline / self-hosted Electron & Web builds.
 *
 * Pass either a base directory URL (e.g. `'/draco'`, resolving `draco_wasm_wrapper.js`
 * and `draco_decoder.wasm`) or explicit `{ jsUrl, wasmUrl }` overrides.
 */
export type DracoDecoderPathConfig = string | Partial<typeof dracoDecoderUrls>;

/**
 * Options for {@link createBroughtRenderer}.
 */
export interface CreateBroughtRendererOptions extends BroughtRendererConfig {
  /** Existing canvas element to render into. */
  readonly canvas?: ApplicationOptions['canvas'];
  /** Optional DOM element to append `app.canvas` to after initialization. */
  readonly mount?: HTMLElement | null;
  /** Logical canvas width in CSS pixels (ignored when `resizeTo` is active). */
  readonly width?: number;
  /** Logical canvas height in CSS pixels (ignored when `resizeTo` is active). */
  readonly height?: number;
  /** Element or `Window` to automatically track for canvas resizing. */
  readonly resizeTo?: ApplicationOptions['resizeTo'];
  /**
   * Whether `app.ticker` should start automatically.
   *
   * Defaults to `false` so Ritmo's fixed-step loop owns frame timing cleanly and calls
   * `renderer.renderFrame()`.
   */
  readonly autoStart?: boolean;
  /**
   * Enable the `@pixi/3d` 3D pipeline by mounting a `View3D` between `background2d` and `world2d`,
   * plus a dedicated `world3d` child container inside `view3d.root`.
   *
   * Defaults to `false`.
   */
  readonly enable3D?: boolean;
  /**
   * Optional overrides forwarded to `new View3D(...)` when `enable3D` is `true`.
   * Defaults `toneMapping` to `'aces'` and `autoResize` to `true` (unless explicit width/height are given).
   */
  readonly view3d?: Partial<View3DOptions>;
  /**
   * Configure self-hosted Draco decoder URLs before initialization so Electron/offline
   * builds never fetch decoders from Google's CDN.
   */
  readonly dracoDecoderPath?: DracoDecoderPathConfig;
  /**
   * Pass `releaseGlobalResources: true` to `app.destroy(...)` when tearing down and
   * recreating an application in the same tab. Defaults to `false`.
   */
  readonly releaseGlobalResourcesOnDispose?: boolean;
  /**
   * Remove the canvas element from the DOM during `dispose()`. Defaults to `true`.
   */
  readonly removeViewOnDispose?: boolean;
  /**
   * Additional low-level PixiJS `Application.init(...)` options (such as `webgl`, `webgpu`,
   * `hello`, `sharedTicker`, or `depth`).
   */
  readonly appOptions?: Partial<
    Omit<ApplicationOptions, 'preference' | 'autoStart'>
  >;
}

/**
 * Live Brought renderer handle exposing PixiJS v8 + optional `@pixi/3d` canonical layers.
 *
 * Canonical stage layering (bottom to top):
 * `background2d` -> optional `view3d` -> `world2d` -> `hudLayer`.
 */
export interface BroughtRendererHandle {
  readonly app: Application;
  readonly backend: BroughtRendererBackend;
  readonly isWebGpu: boolean;
  readonly stage: Container;
  readonly background2d: Container;
  readonly world2d: Container;
  readonly hudLayer: Container;
  readonly view3d: View3D | null;
  readonly world3d: Container3D | null;
  renderFrame(): void;
  dispose(): void;
}

function applyDracoDecoderConfig(config: DracoDecoderPathConfig): void {
  if (typeof config === 'string') {
    const trimmed = config.replace(/\/+$/, '');
    const prefix = trimmed.length > 0 ? `${trimmed}/` : '';
    setDracoDecoderPath({
      jsUrl: `${prefix}draco_wasm_wrapper.js`,
      wasmUrl: `${prefix}draco_decoder.wasm`,
    });
    return;
  }

  setDracoDecoderPath(config);
}

function resolveDefaultResolution(explicit?: number): number {
  if (explicit !== undefined) {
    return explicit;
  }

  const scope = globalThis as { devicePixelRatio?: number };
  if (
    typeof scope.devicePixelRatio === 'number' &&
    Number.isFinite(scope.devicePixelRatio) &&
    scope.devicePixelRatio > 0
  ) {
    return Math.min(scope.devicePixelRatio, 2);
  }

  return 1;
}

/**
 * Initialize a WebGPU-first PixiJS v8 + optional `@pixi/3d` renderer configured for Brought.
 *
 * - Tries WebGPU first (`['webgpu', 'webgl']` by default, `['webgpu']` when `requireWebGpu: true`,
 *   never `'canvas'`).
 * - On Electron desktop, throws if `webgpuRequiredOnDesktop: true` and WebGPU did not activate,
 *   or emits a clear diagnostic warning on unexpected WebGL2 fallback.
 * - Mounts canonical stage layers: `background2d` -> optional `view3d` -> `world2d` -> `hudLayer`
 *   so 2D HUD always receives pointer events cleanly above 3D.
 * - Creates a dedicated `world3d` child container under `view3d.root` so game code never clears
 *   or hides `view3d.root` (which owns `view3d.camera`).
 * - Disables `app.ticker` auto-start by default (`autoStart: false`) so Ritmo's fixed-step loop
 *   owns timing and drives `renderFrame()`.
 */
export async function createBroughtRenderer(
  options: CreateBroughtRendererOptions = {},
): Promise<BroughtRendererHandle> {
  if (options.dracoDecoderPath !== undefined) {
    applyDracoDecoderConfig(options.dracoDecoderPath);
  }

  const preference = resolveRendererPreference(options);
  const autoStart = options.autoStart ?? false;
  const antialias = options.antialias ?? DEFAULT_BROUGHT_RENDERER_CONFIG.antialias;
  const autoDensity =
    options.autoDensity ?? DEFAULT_BROUGHT_RENDERER_CONFIG.autoDensity;
  const backgroundColor =
    options.backgroundColor ?? DEFAULT_BROUGHT_RENDERER_CONFIG.backgroundColor;
  const powerPreference =
    options.powerPreference ?? DEFAULT_BROUGHT_RENDERER_CONFIG.powerPreference;
  const resolution = resolveDefaultResolution(options.resolution);

  const app = new Application();
  const initOptions: Partial<ApplicationOptions> = {
    ...options.appOptions,
    preference: [...preference],
    antialias,
    autoDensity,
    resolution,
    backgroundColor,
    powerPreference,
    autoStart,
  };

  if (options.canvas !== undefined) {
    initOptions.canvas = options.canvas;
  }
  if (options.width !== undefined) {
    initOptions.width = options.width;
  }
  if (options.height !== undefined) {
    initOptions.height = options.height;
  }
  if (options.resizeTo !== undefined) {
    initOptions.resizeTo = options.resizeTo;
  }

  await app.init(initOptions);

  if (!autoStart && app.ticker.started) {
    app.ticker.stop();
  }

  let backend: BroughtRendererBackend;
  try {
    backend = assertRendererBackend(app.renderer.name, {
      requireWebGpu:
        options.requireWebGpu ?? DEFAULT_BROUGHT_RENDERER_CONFIG.requireWebGpu,
      webgpuRequiredOnDesktop:
        options.webgpuRequiredOnDesktop ??
        DEFAULT_BROUGHT_RENDERER_CONFIG.webgpuRequiredOnDesktop,
      isDesktop: isBroughtDesktopRuntime(),
    });
  } catch (error) {
    try {
      app.destroy({ removeView: true }, { children: true });
    } catch {
      // Ignore secondary cleanup error and preserve the primary backend error.
    }
    throw error;
  }

  const background2d = new Container({ label: 'brought-background2d' });
  const world2d = new Container({ label: 'brought-world2d' });
  const hudLayer = new Container({ label: 'brought-hudLayer' });

  let view3d: View3D | null = null;
  let world3d: Container3D | null = null;

  if (options.enable3D === true) {
    const hasExplicitViewSize =
      options.view3d?.width !== undefined ||
      options.view3d?.height !== undefined;
    view3d = new View3D({
      autoResize: hasExplicitViewSize ? false : true,
      toneMapping: 'aces',
      ...options.view3d,
    });
    world3d = new Container3D({
      label: 'brought-world3d',
      parent: view3d.root,
    });
  }

  // Canonical stage layering: background2d -> optional view3d -> world2d -> hudLayer
  app.stage.addChild(background2d);
  if (view3d !== null) {
    app.stage.addChild(view3d);
  }
  app.stage.addChild(world2d);
  app.stage.addChild(hudLayer);

  if (
    options.mount != null &&
    typeof HTMLElement !== 'undefined' &&
    app.canvas instanceof HTMLElement &&
    app.canvas.parentElement !== options.mount
  ) {
    options.mount.appendChild(app.canvas);
  }

  const removeView = options.removeViewOnDispose ?? true;
  const releaseGlobalResources =
    options.releaseGlobalResourcesOnDispose ?? false;
  let disposed = false;

  const renderFrame = (): void => {
    if (disposed) {
      return;
    }
    app.render();
  };

  const dispose = (): void => {
    if (disposed) {
      return;
    }
    disposed = true;

    if (app.ticker.started) {
      app.ticker.stop();
    }

    // Tear down View3D explicitly before app.destroy without destroying shared
    // Geometry3D / Material3D / Scene3DSource / textures.
    if (view3d !== null) {
      view3d.removeFromParent();
      if (!view3d.destroyed) {
        view3d.destroy({ children: true });
      }
      view3d = null;
      world3d = null;
    }

    // Destroy 2D layers and Application without destroying shared Assets-cached textures.
    app.destroy(
      { removeView, releaseGlobalResources },
      { children: true, texture: false, textureSource: false },
    );
  };

  return {
    app,
    backend,
    isWebGpu: backend === 'webgpu',
    stage: app.stage,
    background2d,
    world2d,
    hudLayer,
    view3d,
    world3d,
    renderFrame,
    dispose,
  };
}
