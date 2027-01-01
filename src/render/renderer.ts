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
 * Pass either a base directory URL (e.g. `'./draco'` or `'/draco'`, resolving
 * `draco_wasm_wrapper.js` and `draco_decoder.wasm`) or explicit `{ jsUrl, wasmUrl }`
 * overrides.
 */
export type DracoDecoderPathConfig = string | Partial<typeof dracoDecoderUrls>;

/**
 * Callback invoked whenever the renderer canvas resizes.
 */
export type RendererResizeListener = (width: number, height: number) => void;

/**
 * Diagnostic payload forwarded to {@link BroughtRendererHandle.onContextLost}
 * and {@link BroughtRendererHandle.onContextRestored} listeners.
 */
export interface RendererContextEvent {
  readonly backend: BroughtRendererBackend;
  readonly reason?: string;
  readonly nativeEvent?: unknown;
}

/**
 * Listener invoked on GPU/WebGL context loss or restoration.
 */
export type RendererContextListener = (event: RendererContextEvent) => void;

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
  /** Number of WebGL context loss or WebGPU `GPUDevice.lost` events observed on this handle. */
  readonly contextLossCount: number;
  /**
   * Subscribe to PixiJS renderer resize notifications (`app.renderer.on('resize')`).
   * Returns an unsubscribe callback. Automatically cleaned up on `dispose()`.
   */
  onResize(listener: RendererResizeListener): () => void;
  /**
   * Subscribe to WebGL context loss or WebGPU `GPUDevice.lost` events.
   * Returns an unsubscribe callback. Automatically cleaned up on `dispose()`.
   */
  onContextLost(listener: RendererContextListener): () => void;
  /**
   * Subscribe to WebGL context restoration or PixiJS renderer `contextChange` recovery events.
   * Returns an unsubscribe callback. Automatically cleaned up on `dispose()`.
   */
  onContextRestored(listener: RendererContextListener): () => void;
  renderFrame(): void;
  dispose(): void;
}

const ABSOLUTE_DRACO_URL_SCHEME = /^(?:https?:\/\/|file:\/\/|blob:|data:|brought:\/\/)/i;

/**
 * Resolve a Draco decoder asset URL against `document.baseURI` when running in a
 * browser/Electron page and the configured path is relative.
 *
 * `@pixi/3d`'s inline blob worker resolves relative URLs against `self.location.origin`
 * rather than `document.baseURI`, which causes 404s on subpath static hosts such as
 * itch.io or GitHub Pages (`web.base: './'`). Pre-resolving relative paths against
 * `document.baseURI` fixes subpath hosting while leaving absolute URLs
 * (`http(s)://`, `file://`, `blob:`, `data:`, `brought://`) untouched.
 */
export function resolveDracoDecoderUrl(
  rawPath: string,
  baseURI?: string,
): string {
  if (rawPath.length === 0 || ABSOLUTE_DRACO_URL_SCHEME.test(rawPath)) {
    return rawPath;
  }

  const effectiveBaseURI =
    baseURI ??
    (globalThis as { document?: { baseURI?: string } }).document?.baseURI;

  if (typeof effectiveBaseURI !== 'string' || effectiveBaseURI.length === 0) {
    return rawPath;
  }

  try {
    return new URL(rawPath, effectiveBaseURI).href;
  } catch {
    return rawPath;
  }
}

function applyDracoDecoderConfig(config: DracoDecoderPathConfig): void {
  if (typeof config === 'string') {
    const trimmedRaw = config.trim();
    const withoutTrailing = trimmedRaw.replace(/\/+$/, '');
    const prefix =
      withoutTrailing.length > 0
        ? `${withoutTrailing}/`
        : trimmedRaw.startsWith('/')
          ? '/'
          : '';
    setDracoDecoderPath({
      jsUrl: resolveDracoDecoderUrl(`${prefix}draco_wasm_wrapper.js`),
      wasmUrl: resolveDracoDecoderUrl(`${prefix}draco_decoder.wasm`),
    });
    return;
  }

  const resolved: Partial<typeof dracoDecoderUrls> = {};
  if (config.jsUrl !== undefined) {
    resolved.jsUrl = resolveDracoDecoderUrl(config.jsUrl);
  }
  if (config.wasmUrl !== undefined) {
    resolved.wasmUrl = resolveDracoDecoderUrl(config.wasmUrl);
  }
  setDracoDecoderPath(resolved);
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

function isElementResizeTarget(target: unknown): target is Element {
  if (typeof target !== 'object' || target === null || target === globalThis) {
    return false;
  }
  if (typeof HTMLElement !== 'undefined' && target instanceof HTMLElement) {
    return true;
  }
  // Support DOM-like element mocks in headless tests (nodeType === 1 === ELEMENT_NODE).
  return (target as { nodeType?: unknown }).nodeType === 1;
}

interface ContextChangeRunnerListener {
  contextChange(context?: unknown): void;
}

interface ContextChangeRunnerLike {
  add?(item: ContextChangeRunnerListener): unknown;
  remove?(item: ContextChangeRunnerListener): unknown;
}

interface RendererEventsLike {
  on?(event: string, listener: (...args: unknown[]) => void): unknown;
  off?(event: string, listener: (...args: unknown[]) => void): unknown;
  runners?: {
    contextChange?: ContextChangeRunnerLike;
  };
}

interface WebGpuDeviceHolderLike {
  device?: {
    gpu?: {
      device?: {
        lost?: Promise<{ reason?: string; message?: string }>;
      };
    };
  };
  gpu?: {
    device?: {
      lost?: Promise<{ reason?: string; message?: string }>;
    };
  };
}

interface EventTargetCanvasLike {
  addEventListener?(
    type: string,
    listener: (event: unknown) => void,
    options?: boolean | AddEventListenerOptions,
  ): void;
  removeEventListener?(
    type: string,
    listener: (event: unknown) => void,
    options?: boolean | EventListenerOptions,
  ): void;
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
 * - Attaches a `ResizeObserver(() => app.queueResize())` whenever `resizeTo` is an `HTMLElement`
 *   so CSS/layout resizes update the canvas even when `window` does not resize.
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

  // PixiJS v8 ResizePlugin only listens to window 'resize'; observe HTMLElement targets
  // via ResizeObserver so CSS/layout resizes queue a Pixi resize automatically while
  // ignoring 0x0 collapsed elements (e.g. display:none / detached tabs) that reject WebGPU swapchains.
  let resizeObserver: ResizeObserver | null = null;
  if (
    typeof ResizeObserver !== 'undefined' &&
    isElementResizeTarget(options.resizeTo)
  ) {
    const observedTarget = options.resizeTo as Element & {
      clientWidth?: number;
      clientHeight?: number;
    };
    resizeObserver = new ResizeObserver((entries) => {
      if (disposed || typeof app.queueResize !== 'function') {
        return;
      }
      const rect = entries?.[0]?.contentRect;
      const width =
        rect !== undefined ? rect.width : (observedTarget.clientWidth ?? 0);
      const height =
        rect !== undefined ? rect.height : (observedTarget.clientHeight ?? 0);
      if (
        !Number.isFinite(width) ||
        !Number.isFinite(height) ||
        width <= 0 ||
        height <= 0
      ) {
        return;
      }
      app.queueResize();
    });
    resizeObserver.observe(observedTarget);
  }

  const resizeListeners = new Set<RendererResizeListener>();
  const contextLostListeners = new Set<RendererContextListener>();
  const contextRestoredListeners = new Set<RendererContextListener>();
  let contextLossCount = 0;
  let webglRestoredInCurrentTurn = false;

  const rendererEvents = app.renderer as unknown as RendererEventsLike;
  const canvasTarget = app.canvas as unknown as EventTargetCanvasLike | undefined;

  const emitResize = (width: unknown, height: unknown): void => {
    if (disposed) {
      return;
    }
    const w =
      typeof width === 'number'
        ? width
        : (app.renderer?.screen?.width ?? 0);
    const h =
      typeof height === 'number'
        ? height
        : (app.renderer?.screen?.height ?? 0);
    for (const listener of Array.from(resizeListeners)) {
      listener(w, h);
    }
  };

  const emitContextLost = (event: RendererContextEvent): void => {
    if (disposed) {
      return;
    }
    contextLossCount += 1;
    for (const listener of Array.from(contextLostListeners)) {
      listener(event);
    }
  };

  const emitContextRestored = (event: RendererContextEvent): void => {
    if (disposed) {
      return;
    }
    for (const listener of Array.from(contextRestoredListeners)) {
      listener(event);
    }
  };

  const markWebGlRestoreEmittedThisTurn = (): boolean => {
    if (backend !== 'webgl') {
      return true;
    }
    if (webglRestoredInCurrentTurn) {
      return false;
    }
    webglRestoredInCurrentTurn = true;
    void Promise.resolve().then(() => {
      webglRestoredInCurrentTurn = false;
    });
    return true;
  };

  const handleRendererResize = (width?: unknown, height?: unknown): void => {
    emitResize(width, height);
  };

  const handleContextChange = (context?: unknown): void => {
    attachWebGpuDeviceLost(context);
    if (!markWebGlRestoreEmittedThisTurn()) {
      return;
    }
    emitContextRestored({
      backend,
      reason: 'contextChange',
      nativeEvent: context,
    });
  };

  const contextChangeRunnerTarget: ContextChangeRunnerListener = {
    contextChange(context?: unknown): void {
      handleContextChange(context);
    },
  };

  const handleWebGlContextLost = (nativeEvent: unknown): void => {
    emitContextLost({
      backend,
      reason: 'webglcontextlost',
      nativeEvent,
    });
  };

  const handleWebGlContextRestored = (nativeEvent: unknown): void => {
    if (!markWebGlRestoreEmittedThisTurn()) {
      return;
    }
    emitContextRestored({
      backend,
      reason: 'webglcontextrestored',
      nativeEvent,
    });
  };

  const observedLostPromises = new WeakSet<Promise<unknown>>();
  const attachWebGpuDeviceLost = (context?: unknown): void => {
    if (disposed || backend !== 'webgpu') {
      return;
    }
    const ctxGpu = context as
      | { device?: { lost?: Promise<{ reason?: string; message?: string }> } }
      | undefined;
    const holder = app.renderer as unknown as WebGpuDeviceHolderLike;
    const lostPromise =
      ctxGpu?.device?.lost ??
      holder.device?.gpu?.device?.lost ??
      holder.gpu?.device?.lost;
    if (
      lostPromise !== undefined &&
      typeof lostPromise.then === 'function' &&
      !observedLostPromises.has(lostPromise)
    ) {
      observedLostPromises.add(lostPromise);
      void lostPromise.then((info) => {
        if (disposed) {
          return;
        }
        emitContextLost({
          backend: 'webgpu',
          reason: info?.reason ?? 'device-lost',
          nativeEvent: info,
        });
      });
    }
  };

  const contextChangeRunner = rendererEvents?.runners?.contextChange;
  const subscribedViaRunner =
    typeof contextChangeRunner?.add === 'function';
  if (subscribedViaRunner) {
    contextChangeRunner.add!(contextChangeRunnerTarget);
  }
  if (typeof rendererEvents?.on === 'function') {
    rendererEvents.on('resize', handleRendererResize);
    if (!subscribedViaRunner) {
      // Backward-safe fallback for minimal renderer mocks without `runners.contextChange`.
      rendererEvents.on('contextChange', handleContextChange);
    }
  }
  if (typeof canvasTarget?.addEventListener === 'function') {
    canvasTarget.addEventListener('webglcontextlost', handleWebGlContextLost);
    canvasTarget.addEventListener(
      'webglcontextrestored',
      handleWebGlContextRestored,
    );
  }
  attachWebGpuDeviceLost();

  const onResize = (listener: RendererResizeListener): (() => void) => {
    if (disposed) {
      return () => {};
    }
    resizeListeners.add(listener);
    return () => {
      resizeListeners.delete(listener);
    };
  };

  const onContextLost = (listener: RendererContextListener): (() => void) => {
    if (disposed) {
      return () => {};
    }
    contextLostListeners.add(listener);
    return () => {
      contextLostListeners.delete(listener);
    };
  };

  const onContextRestored = (
    listener: RendererContextListener,
  ): (() => void) => {
    if (disposed) {
      return () => {};
    }
    contextRestoredListeners.add(listener);
    return () => {
      contextRestoredListeners.delete(listener);
    };
  };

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

    if (resizeObserver !== null) {
      resizeObserver.disconnect();
      resizeObserver = null;
    }

    if (
      subscribedViaRunner &&
      typeof contextChangeRunner?.remove === 'function'
    ) {
      contextChangeRunner.remove(contextChangeRunnerTarget);
    }

    if (typeof rendererEvents?.off === 'function') {
      rendererEvents.off('resize', handleRendererResize);
      if (!subscribedViaRunner) {
        rendererEvents.off('contextChange', handleContextChange);
      }
    }
    if (typeof canvasTarget?.removeEventListener === 'function') {
      canvasTarget.removeEventListener(
        'webglcontextlost',
        handleWebGlContextLost,
      );
      canvasTarget.removeEventListener(
        'webglcontextrestored',
        handleWebGlContextRestored,
      );
    }

    resizeListeners.clear();
    contextLostListeners.clear();
    contextRestoredListeners.clear();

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
    get contextLossCount(): number {
      return contextLossCount;
    },
    onResize,
    onContextLost,
    onContextRestored,
    renderFrame,
    dispose,
  };
}
