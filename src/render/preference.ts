import {
  DEFAULT_BROUGHT_RENDERER_CONFIG,
  type BroughtRendererBackend,
  type BroughtRendererConfig,
} from '../shared/types';

/**
 * Valid GPU-accelerated renderer backends supported by Brought.
 *
 * Brought intentionally excludes `'canvas'` so filters, meshes, and `@pixi/3d`
 * never silently degrade into an unsupported software 2D backend.
 */
const VALID_BACKENDS: ReadonlySet<string> = new Set<BroughtRendererBackend>([
  'webgpu',
  'webgl',
]);

/**
 * Resolve the ordered PixiJS `preference` array with WebGPU as top priority.
 *
 * - Always excludes `'canvas'` (even if passed at runtime via unsafe casts).
 * - Returns `['webgpu']` when `requireWebGpu` is `true`.
 * - Defaults to `['webgpu', 'webgl']` (WebGPU first, WebGL2 fallback only).
 * - Returns a fresh array safe to spread into `Application.init({ preference })`.
 */
export function resolveRendererPreference(
  config?: Pick<BroughtRendererConfig, 'preference' | 'requireWebGpu'>,
): readonly BroughtRendererBackend[] {
  if (config?.requireWebGpu === true) {
    return ['webgpu'];
  }

  const requested = config?.preference;
  if (!requested || requested.length === 0) {
    return [...DEFAULT_BROUGHT_RENDERER_CONFIG.preference];
  }

  const resolved: BroughtRendererBackend[] = [];
  for (const candidate of requested) {
    if (
      typeof candidate === 'string' &&
      VALID_BACKENDS.has(candidate) &&
      !resolved.includes(candidate as BroughtRendererBackend)
    ) {
      resolved.push(candidate as BroughtRendererBackend);
    }
  }

  if (resolved.length === 0) {
    return [...DEFAULT_BROUGHT_RENDERER_CONFIG.preference];
  }

  return resolved;
}

/**
 * Detect whether the current runtime is inside the Brought Electron desktop shell.
 */
export function isBroughtDesktopRuntime(scope: unknown = globalThis): boolean {
  if (typeof scope !== 'object' || scope === null) {
    return false;
  }

  const bridge = (scope as { broughtDesktop?: { isDesktop?: unknown } })
    .broughtDesktop;
  return bridge?.isDesktop === true;
}

export interface AssertRendererBackendOptions {
  /** Fail fast if WebGPU was not selected on any platform. */
  readonly requireWebGpu?: boolean;
  /** Fail fast if WebGPU was not selected when running inside Electron desktop. */
  readonly webgpuRequiredOnDesktop?: boolean;
  /** Override desktop detection (defaults to `isBroughtDesktopRuntime()`). */
  readonly isDesktop?: boolean;
  /** Diagnostic logger used for desktop WebGL2 fallback warnings. */
  readonly warn?: (message: string) => void;
}

/**
 * Validate the active PixiJS renderer backend (`app.renderer.name`) against Brought's
 * WebGPU-first policy and Electron desktop expectations.
 */
export function assertRendererBackend(
  backendName: string,
  options?: AssertRendererBackendOptions,
): BroughtRendererBackend {
  if (backendName !== 'webgpu' && backendName !== 'webgl') {
    throw new Error(
      `[brought/render] Unsupported PixiJS renderer backend "${backendName}". ` +
        'Brought requires WebGPU or WebGL2 and never uses the Canvas 2D backend.',
    );
  }

  if (options?.requireWebGpu === true && backendName !== 'webgpu') {
    throw new Error(
      `[brought/render] WebGPU is required (requireWebGpu: true), but PixiJS initialized "${backendName}".`,
    );
  }

  const isDesktop = options?.isDesktop ?? isBroughtDesktopRuntime();
  if (isDesktop && backendName !== 'webgpu') {
    if (options?.webgpuRequiredOnDesktop === true) {
      throw new Error(
        `[brought/render] WebGPU is required on Electron desktop (webgpuRequiredOnDesktop: true), ` +
          `but PixiJS initialized "${backendName}". Ensure GPU acceleration / Dawn WebGPU is enabled.`,
      );
    }

    const warn = options?.warn ?? console.warn;
    warn(
      `[brought/render] Expected WebGPU on Electron desktop, but PixiJS fell back to "${backendName}". ` +
        'Check GPU drivers/blocklist or pass webgpuRequiredOnDesktop: true to fail fast.',
    );
  }

  return backendName;
}
