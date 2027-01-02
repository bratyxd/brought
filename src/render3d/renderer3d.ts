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
  createBroughtRenderer,
  type BroughtRenderer,
  type BroughtRenderer2DOptions,
} from '../render/renderer';
import type { BroughtDracoDecoderPathConfig } from '../shared/types';

/**
 * Draco decoder URL configuration for offline / self-hosted Steam & Web 3D builds.
 *
 * Pass either a base directory URL (e.g. `'./draco'` or `'/draco'`, resolving
 * `draco_wasm_wrapper.js` and `draco_decoder.wasm`) or explicit `{ jsUrl, wasmUrl }`
 * overrides.
 */
export type DracoDecoderPathConfig = BroughtDracoDecoderPathConfig;

/**
 * Options for {@link createBroughtRenderer3D}.
 */
export interface CreateBroughtRenderer3DOptions
  extends BroughtRenderer2DOptions {
  /**
   * Enable the `@pixi/3d` 3D pipeline by mounting a `View3D` between `background2d`
   * and `world2d`, plus a dedicated `world3d` child container inside `view3d.root`.
   *
   * Defaults to `true` for {@link createBroughtRenderer3D}. Pass `false` only if
   * conditionally disabling 3D at runtime.
   */
  readonly enable3D?: boolean;
  /**
   * Optional overrides forwarded to `new View3D(...)` when 3D is enabled.
   * Defaults `toneMapping` to `'aces'` and `autoResize` to `true` (unless explicit width/height are given).
   */
  readonly view3d?: Partial<View3DOptions>;
  /**
   * Configure self-hosted Draco decoder URLs before initialization so desktop/offline
   * builds never fetch decoders from Google's CDN.
   */
  readonly dracoDecoderPath?: DracoDecoderPathConfig;
}

/**
 * Alias for {@link CreateBroughtRenderer3DOptions}.
 */
export type BroughtRenderer3DOptions = CreateBroughtRenderer3DOptions;

/**
 * Live Brought 3D renderer handle with mounted `@pixi/3d` `View3D` and `world3d` layers.
 *
 * Canonical stage layering (bottom to top):
 * `background2d` -> `view3d` -> `world2d` -> `hudLayer`.
 */
export interface BroughtRenderer3D extends BroughtRenderer {
  readonly view3d: View3D;
  readonly world3d: Container3D;
}

/**
 * Live Brought 3D renderer handle whose 3D layers may be `null` when initialized
 * with `{ enable3D: false }`.
 */
export interface BroughtRenderer3DHandle extends BroughtRenderer {
  readonly view3d: View3D | null;
  readonly world3d: Container3D | null;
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

/**
 * Initialize a WebGPU-first PixiJS v8 + `@pixi/3d` renderer configured for Brought.
 *
 * - Configures self-hosted Draco decoder URLs BEFORE `Application.init()`.
 * - Composes `createBroughtRenderer` (`background2d` -> `world2d` -> `hudLayer`) and
 *   mounts `View3D` (`toneMapping: 'aces'` by default) strictly between `background2d`
 *   and `world2d` so 2D HUD always receives pointer events cleanly above 3D.
 * - Creates a dedicated `world3d` child container inside `view3d.root` so game code
 *   never clears or hides `view3d.root` (which owns `view3d.camera`).
 * - Tears down `view3d` safely (`{ children: true }`) before `app.destroy(...)` without
 *   destroying shared geometries, materials, or textures.
 */
export async function createBroughtRenderer3D(
  options: CreateBroughtRenderer3DOptions & { readonly enable3D: false },
): Promise<BroughtRenderer3DHandle>;
export async function createBroughtRenderer3D(
  options?: CreateBroughtRenderer3DOptions & { readonly enable3D?: true },
): Promise<BroughtRenderer3D>;
export async function createBroughtRenderer3D(
  options?: CreateBroughtRenderer3DOptions,
): Promise<BroughtRenderer3DHandle>;
export async function createBroughtRenderer3D(
  options: CreateBroughtRenderer3DOptions = {},
): Promise<BroughtRenderer3DHandle> {
  if (options.dracoDecoderPath !== undefined) {
    applyDracoDecoderConfig(options.dracoDecoderPath);
  }

  const base = await createBroughtRenderer(options);
  const enable3D = options.enable3D ?? true;

  let view3d: View3D | null = null;
  let world3d: Container3D | null = null;

  if (enable3D) {
    try {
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

      // Canonical stage layering: background2d -> view3d -> world2d -> hudLayer
      const world2dIndex = base.stage.getChildIndex(base.world2d);
      base.stage.addChildAt(view3d, world2dIndex);
    } catch (error) {
      try {
        if (view3d !== null) {
          view3d.removeFromParent();
          if (!view3d.destroyed) {
            view3d.destroy({ children: true });
          }
        }
      } catch {
        // Preserve primary error.
      }
      base.dispose();
      throw error;
    }
  }

  const mountedView3d = view3d;
  const mountedWorld3d = world3d;
  let disposed = false;

  const dispose = (): void => {
    if (disposed) {
      return;
    }
    disposed = true;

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

    base.dispose();
  };

  return {
    app: base.app,
    backend: base.backend,
    isWebGpu: base.isWebGpu,
    stage: base.stage,
    background2d: base.background2d,
    world2d: base.world2d,
    hudLayer: base.hudLayer,
    view3d: mountedView3d,
    world3d: mountedWorld3d,
    get canvas() {
      return base.canvas;
    },
    get width(): number {
      return base.width;
    },
    get height(): number {
      return base.height;
    },
    get contextLossCount(): number {
      return base.contextLossCount;
    },
    resize(width: number, height: number): void {
      base.resize(width, height);
    },
    onResize(listener) {
      return base.onResize(listener);
    },
    onContextLost(listener) {
      return base.onContextLost(listener);
    },
    onContextRestored(listener) {
      return base.onContextRestored(listener);
    },
    renderFrame(): void {
      base.renderFrame();
    },
    dispose,
  };
}
