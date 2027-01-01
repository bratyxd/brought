import {
  Container3D,
  Matrix4,
  Quaternion,
  Vector3,
  type BaseMaterial3D,
  type Box,
  type Destroy3DOptions,
  type MaterialOverrides,
  type Model3D,
  type Skeleton,
} from '@pixi/3d';
import { dissolveBit } from '@pixi/3d/extras';
import { Assets, type Renderer } from 'pixi.js';
import type { AudioService, QuatLike, Vec3Like } from '../shared/types';

/**
 * Single asset declaration loaded by {@link AssetScope}.
 */
export interface AssetScopeEntry {
  /**
   * Asset loader backend. Defaults to `'pixi'` (textures, spritesheets, `.fnt`,
   * glTF/GLB `Scene3DSource`, `.hdr`, `.cubemap`, JSON, SVG).
   * Pass `'audio'` to load through the scope's {@link AudioService}.
   */
  readonly kind?: 'pixi' | 'audio';
  /** Logical key / alias used for `get()`, progress reporting, and scoped unloading. */
  readonly alias: string;
  /** Asset URL or fallback URL list (audio supports multiple format URLs). */
  readonly src: string | readonly string[];
  /** Explicit PixiJS parser ID (e.g. `'texture'`, `'glb'`, `'gltf'`, `'json'`) for extensionless or `blob:` URLs. */
  readonly parser?: string;
  /** Optional parser-specific data forwarded to `Assets.load`. */
  readonly data?: Record<string, unknown>;
  /** Override scope-level `PrepareSystem` GPU pre-upload for this asset. */
  readonly prepare?: boolean;
  /** Override scope-level `geometry.buildBvh()` prewarm for this 3D asset. */
  readonly buildBvh?: boolean;
}

/**
 * Combined loading progress across Pixi assets and AudioService entries.
 */
export interface AssetLoadProgress {
  readonly loaded: number;
  readonly total: number;
  /** Normalized progress ratio in `[0, 1]`. */
  readonly ratio: number;
  readonly currentAlias: string;
}

/**
 * Minimal subset of PixiJS `Assets` required by {@link createAssetScope}
 * (injectable for deterministic headless tests and 100% compatible with
 * standard `PIXI.Assets` + Pixi AssetPack manifests).
 */
export interface PixiAssetsApiLike {
  init?(options?: Record<string, unknown>): Promise<void>;
  add?(assets: { alias: string; src: string; parser?: string; data?: Record<string, unknown> }): void;
  load<T = unknown>(
    urls:
      | string
      | readonly string[]
      | { alias?: string; src: string; parser?: string; data?: Record<string, unknown> },
    onProgress?: (progress: number) => void,
  ): Promise<T>;
  loadBundle?<T = Record<string, unknown>>(
    bundleIds: string | readonly string[],
    onProgress?: (progress: number) => void,
  ): Promise<T>;
  unload(urls: string | string[]): Promise<void>;
  unloadBundle?(bundleIds: string | string[]): Promise<void>;
  get?<T = unknown>(key: string): T | undefined;
}

/**
 * Options for {@link createAssetScope}.
 */
export interface AssetScopeOptions {
  /** Optional {@link AudioService} used for `'audio'` entries. */
  readonly audio?: AudioService | null;
  /** Optional PixiJS renderer used for optional `PrepareSystem` GPU pre-upload. */
  readonly renderer?: Renderer | null;
  /** Optional override for PixiJS's `Assets` singleton (defaults to `Assets`). */
  readonly assetsApi?: PixiAssetsApiLike;
  /** Pre-upload loaded Pixi assets via `renderer.prepare.upload(...)` when available. Defaults to `false`. */
  readonly prepareOnLoad?: boolean;
  /** Pre-build triangle BVHs on loaded `Geometry3D` / `Scene3DSource` assets. Defaults to `false`. */
  readonly buildBvhOnLoad?: boolean;
  /** Default combined progress callback fired as entries finish. */
  readonly onProgress?: (progress: AssetLoadProgress) => void;
}

/**
 * Scoped thin lifecycle wrapper directly over standard `PIXI.Assets` (supporting
 * AssetPack `Assets.init({ manifest })`, `Assets.load`, and `Assets.loadBundle`)
 * plus optional `AudioService` progress bridging, null-resolution fail-fast,
 * `PrepareSystem` GPU upload, `geometry.buildBvh()` prewarm, and scoped teardown.
 */
export interface AssetScope {
  /**
   * Forward standard PixiJS / AssetPack `Assets.init({ manifest, basePath, ... })`
   * before loading bundles or assets.
   */
  init(options?: Record<string, unknown>): Promise<void>;
  /** Load one or more Pixi/audio entries with combined progress and null-resolution error guards. */
  load(
    entries: readonly AssetScopeEntry[],
    onProgress?: (progress: AssetLoadProgress) => void,
  ): Promise<Readonly<Record<string, unknown>>>;
  /**
   * Load a standard PixiJS / AssetPack manifest bundle via `Assets.loadBundle(bundleId)`
   * (optionally paired with `audioEntries`), enforcing null guards, optional GPU
   * `PrepareSystem` upload & `geometry.buildBvh()` prewarm, and tracking the bundle
   * for scoped `unloadBundle()` / `dispose()`.
   */
  loadBundle<T = Record<string, unknown>>(
    bundleId: string,
    options?: {
      readonly audioEntries?: readonly AssetScopeEntry[];
      readonly prepare?: boolean;
      readonly buildBvh?: boolean;
      readonly onProgress?: (progress: AssetLoadProgress) => void;
    },
  ): Promise<T>;
  /** Load a single asset entry and return its typed value. */
  loadOne<T = unknown>(entry: AssetScopeEntry): Promise<T>;
  /** Retrieve a loaded asset from this scope by alias. */
  get<T = unknown>(alias: string): T | undefined;
  /** Query whether `alias` is currently loaded and owned by this scope. */
  has(alias: string): boolean;
  /** Inspect the keys, bundles, and audio aliases currently tracked by this scope. */
  getLoadedKeys(): {
    readonly pixi: readonly string[];
    readonly bundles: readonly string[];
    readonly audio: readonly string[];
  };
  /** Unload a single tracked asset cleanly without touching external assets. */
  unload(alias: string): Promise<void>;
  /** Unload a previously loaded Pixi/AssetPack bundle cleanly. */
  unloadBundle(bundleId: string): Promise<void>;
  /** Idempotently unload every Pixi key, Pixi bundle, and audio asset owned by this scope. */
  dispose(): Promise<void>;
}

interface PrepareCapableRenderer {
  prepare?: {
    upload?(target: unknown): Promise<void>;
  };
}

function prewarmAssetBvh(asset: unknown): void {
  if (typeof asset !== 'object' || asset === null) {
    return;
  }
  const direct = asset as {
    buildBvh?: () => unknown;
    geometry?: { buildBvh?: () => unknown };
    geometries?: Iterable<{ buildBvh?: () => unknown }> | Record<string, { buildBvh?: () => unknown }>;
  };

  if (typeof direct.buildBvh === 'function') {
    direct.buildBvh();
  }
  if (direct.geometry && typeof direct.geometry.buildBvh === 'function') {
    direct.geometry.buildBvh();
  }
  if (direct.geometries != null) {
    if (Symbol.iterator in Object(direct.geometries)) {
      for (const geom of direct.geometries as Iterable<{ buildBvh?: () => unknown }>) {
        if (geom && typeof geom.buildBvh === 'function') {
          geom.buildBvh();
        }
      }
    } else if (typeof direct.geometries === 'object') {
      for (const geom of Object.values(direct.geometries)) {
        if (geom && typeof geom.buildBvh === 'function') {
          geom.buildBvh();
        }
      }
    }
  }
}

/**
 * Create a unified asset scope bridging PixiJS `Assets` and optional `AudioService`.
 *
 * - Reports combined monotonic progress across Pixi and audio entries.
 * - Throws an explicit error when PixiJS `Assets.load` resolves `null`/`undefined`
 *   (preventing Pixi's silent extensionless-URL failure mode).
 * - Optionally pre-uploads to GPU via `PrepareSystem` and prewarms `geometry.buildBvh()`.
 * - Safely unloads only assets loaded by this scope without destroying external shared textures.
 */
export function createAssetScope(options: AssetScopeOptions = {}): AssetScope {
  const assetsApi: PixiAssetsApiLike =
    options.assetsApi ?? (Assets as unknown as PixiAssetsApiLike);
  const audio = options.audio ?? null;
  const renderer = options.renderer as unknown as PrepareCapableRenderer | null;
  const defaultPrepare = options.prepareOnLoad ?? false;
  const defaultBuildBvh = options.buildBvhOnLoad ?? false;

  const loadedValues = new Map<string, unknown>();
  const pixiKeys = new Set<string>();
  const bundleKeys = new Set<string>();
  const bundleMemberKeys = new Map<string, string[]>();
  const audioKeys = new Set<string>();
  let disposed = false;

  const loadSingleEntry = async (entry: AssetScopeEntry): Promise<unknown> => {
    if (disposed) {
      throw new Error(
        `[brought/render] Cannot load asset "${entry.alias}" into a disposed AssetScope.`,
      );
    }

    const kind = entry.kind ?? 'pixi';

    if (kind === 'audio') {
      if (audio === null) {
        throw new Error(
          `[brought/render] AssetScope cannot load audio asset "${entry.alias}" without an AudioService.`,
        );
      }
      await audio.load(entry.alias, entry.src);
      audioKeys.add(entry.alias);
      loadedValues.set(entry.alias, true);
      return true;
    }

    const primarySrc = Array.isArray(entry.src)
      ? (entry.src[0] ?? '')
      : (entry.src as string);

    if (primarySrc.length === 0) {
      throw new Error(
        `[brought/render] AssetScope entry "${entry.alias}" has an empty src.`,
      );
    }

    const descriptor: {
      alias: string;
      src: string;
      parser?: string;
      data?: Record<string, unknown>;
    } = {
      alias: entry.alias,
      src: primarySrc,
    };
    if (entry.parser !== undefined) {
      descriptor.parser = entry.parser;
    }
    if (entry.data !== undefined) {
      descriptor.data = entry.data;
    }

    if (typeof assetsApi.add === 'function') {
      assetsApi.add(descriptor);
    }

    const result = await assetsApi.load(descriptor);

    if (result === null || result === undefined) {
      throw new Error(
        `[brought/render] Asset "${entry.alias}" (${primarySrc}) resolved to ${String(result)}. ` +
          'PixiJS Assets silently returns null for unrecognized extensions or missing parsers; ' +
          'specify an explicit `parser` (e.g. "texture", "glb", "gltf", "json") or load audio with `kind: "audio"`.',
      );
    }

    if (entry.buildBvh ?? defaultBuildBvh) {
      prewarmAssetBvh(result);
    }

    if (
      (entry.prepare ?? defaultPrepare) &&
      typeof renderer?.prepare?.upload === 'function'
    ) {
      await renderer.prepare.upload(result);
    }

    pixiKeys.add(entry.alias);
    loadedValues.set(entry.alias, result);
    return result;
  };

  return {
    async init(initOptions?: Record<string, unknown>): Promise<void> {
      if (disposed) {
        throw new Error(
          '[brought/render] Cannot call init() on a disposed AssetScope.',
        );
      }
      if (typeof assetsApi.init === 'function') {
        await assetsApi.init(initOptions);
      }
    },
    async load(
      entries: readonly AssetScopeEntry[],
      onProgress?: (progress: AssetLoadProgress) => void,
    ): Promise<Readonly<Record<string, unknown>>> {
      const progressCb = onProgress ?? options.onProgress;
      const total = entries.length;
      const out: Record<string, unknown> = {};

      if (total === 0) {
        progressCb?.({ loaded: 0, total: 0, ratio: 1, currentAlias: '' });
        return out;
      }

      let loaded = 0;
      for (const entry of entries) {
        const value = await loadSingleEntry(entry);
        out[entry.alias] = value;
        loaded += 1;
        progressCb?.({
          loaded,
          total,
          ratio: loaded / total,
          currentAlias: entry.alias,
        });
      }

      return out;
    },
    async loadBundle<T = Record<string, unknown>>(
      bundleId: string,
      bundleOptions?: {
        readonly audioEntries?: readonly AssetScopeEntry[];
        readonly prepare?: boolean;
        readonly buildBvh?: boolean;
        readonly onProgress?: (progress: AssetLoadProgress) => void;
      },
    ): Promise<T> {
      if (disposed) {
        throw new Error(
          `[brought/render] Cannot load bundle "${bundleId}" into a disposed AssetScope.`,
        );
      }
      if (typeof assetsApi.loadBundle !== 'function') {
        throw new Error(
          '[brought/render] Configured assetsApi does not support loadBundle().',
        );
      }

      const audioEntries = bundleOptions?.audioEntries ?? [];
      const progressCb = bundleOptions?.onProgress ?? options.onProgress;
      const totalUnits = 1 + audioEntries.length;

      const bundleResult = await assetsApi.loadBundle<Record<string, unknown>>(
        bundleId,
        (pixiRatio) => {
          const clamped = Number.isFinite(pixiRatio)
            ? Math.max(0, Math.min(1, pixiRatio))
            : 0;
          progressCb?.({
            loaded: clamped,
            total: totalUnits,
            ratio: clamped / totalUnits,
            currentAlias: bundleId,
          });
        },
      );

      if (bundleResult === null || bundleResult === undefined) {
        throw new Error(
          `[brought/render] Pixi Assets bundle "${bundleId}" resolved to ${String(bundleResult)}. ` +
            'Ensure Assets.init({ manifest }) or Assets.addBundle(...) registered this bundle before calling loadBundle().',
        );
      }

      const memberAliases: string[] = [];
      const shouldBuildBvh = bundleOptions?.buildBvh ?? defaultBuildBvh;
      const shouldPrepare = bundleOptions?.prepare ?? defaultPrepare;

      if (typeof bundleResult === 'object') {
        for (const [alias, asset] of Object.entries(bundleResult)) {
          if (asset === null || asset === undefined) {
            throw new Error(
              `[brought/render] Asset "${alias}" inside bundle "${bundleId}" resolved to ${String(asset)}. ` +
                'Specify a valid PixiJS parser or check the manifest entry URL.',
            );
          }
          if (shouldBuildBvh) {
            prewarmAssetBvh(asset);
          }
          if (
            shouldPrepare &&
            typeof renderer?.prepare?.upload === 'function'
          ) {
            await renderer.prepare.upload(asset);
          }
          loadedValues.set(alias, asset);
          memberAliases.push(alias);
        }
      }

      bundleKeys.add(bundleId);
      bundleMemberKeys.set(bundleId, memberAliases);

      let completedUnits = 1;
      progressCb?.({
        loaded: completedUnits,
        total: totalUnits,
        ratio: completedUnits / totalUnits,
        currentAlias: bundleId,
      });

      for (const audioEntry of audioEntries) {
        await loadSingleEntry({ ...audioEntry, kind: 'audio' });
        completedUnits += 1;
        progressCb?.({
          loaded: completedUnits,
          total: totalUnits,
          ratio: completedUnits / totalUnits,
          currentAlias: audioEntry.alias,
        });
      }

      return bundleResult as T;
    },
    async loadOne<T = unknown>(entry: AssetScopeEntry): Promise<T> {
      const result = await loadSingleEntry(entry);
      return result as T;
    },
    get<T = unknown>(alias: string): T | undefined {
      if (loadedValues.has(alias)) {
        return loadedValues.get(alias) as T;
      }
      if (pixiKeys.has(alias) && typeof assetsApi.get === 'function') {
        return assetsApi.get<T>(alias);
      }
      return undefined;
    },
    has(alias: string): boolean {
      return loadedValues.has(alias) || bundleKeys.has(alias);
    },
    getLoadedKeys(): {
      readonly pixi: readonly string[];
      readonly bundles: readonly string[];
      readonly audio: readonly string[];
    } {
      return {
        pixi: [...pixiKeys],
        bundles: [...bundleKeys],
        audio: [...audioKeys],
      };
    },
    async unload(alias: string): Promise<void> {
      if (pixiKeys.has(alias)) {
        pixiKeys.delete(alias);
        loadedValues.delete(alias);
        await assetsApi.unload(alias);
      } else if (audioKeys.has(alias)) {
        audioKeys.delete(alias);
        loadedValues.delete(alias);
        audio?.unload(alias);
      }
    },
    async unloadBundle(bundleId: string): Promise<void> {
      if (!bundleKeys.has(bundleId)) {
        return;
      }
      bundleKeys.delete(bundleId);
      const members = bundleMemberKeys.get(bundleId);
      bundleMemberKeys.delete(bundleId);
      if (members !== undefined) {
        for (const alias of members) {
          loadedValues.delete(alias);
        }
      }
      if (typeof assetsApi.unloadBundle === 'function') {
        await assetsApi.unloadBundle(bundleId);
      }
    },
    async dispose(): Promise<void> {
      if (disposed) {
        return;
      }
      disposed = true;

      const pixiList = [...pixiKeys];
      const bundleList = [...bundleKeys];
      const audioList = [...audioKeys];
      pixiKeys.clear();
      bundleKeys.clear();
      bundleMemberKeys.clear();
      audioKeys.clear();
      loadedValues.clear();

      if (pixiList.length > 0) {
        await assetsApi.unload(pixiList);
      }
      if (bundleList.length > 0 && typeof assetsApi.unloadBundle === 'function') {
        await assetsApi.unloadBundle(bundleList);
      }
      if (audio !== null) {
        for (const alias of audioList) {
          audio.unload(alias);
        }
      }
    },
  };
}

/**
 * Structural `Model3D` material target for clone tracking and dissolve helpers.
 */
export interface Model3DMaterialTarget {
  readonly source?: { readonly materials?: readonly BaseMaterial3D[] };
  materials: readonly BaseMaterial3D[] | MaterialOverrides | undefined;
  readonly destroyed?: boolean;
}

const trackedClonedMaterials = new WeakMap<object, Set<BaseMaterial3D>>();

/**
 * Clone a `Model3D`'s materials, assign them to `model.materials`, and record ONLY the
 * cloned instances for later cleanup via {@link disposeModel3DClonedMaterials}.
 *
 * Shared `source.materials` are never recorded and never destroyed.
 */
export function trackClonedMaterials(
  model: Model3DMaterialTarget,
  cloneFn: (material: BaseMaterial3D) => BaseMaterial3D = (m) => m.clone(),
): readonly BaseMaterial3D[] {
  const sourceSet = new Set<BaseMaterial3D>(model.source?.materials ?? []);
  const created: BaseMaterial3D[] = [];

  model.materials = (material: BaseMaterial3D): BaseMaterial3D => {
    const cloned = cloneFn(material);
    if (!sourceSet.has(cloned)) {
      created.push(cloned);
    }
    return cloned;
  };

  let bucket = trackedClonedMaterials.get(model);
  if (bucket === undefined) {
    bucket = new Set<BaseMaterial3D>();
    trackedClonedMaterials.set(model, bucket);
  }
  for (const mat of created) {
    bucket.add(mat);
  }

  return created;
}

/**
 * Destroy every cloned material tracked on `model` via {@link trackClonedMaterials}
 * (never touching `model.source.materials`). Returns the number of materials destroyed.
 */
export function disposeModel3DClonedMaterials(
  model: Model3DMaterialTarget,
  options?: { readonly restoreSource?: boolean },
): number {
  const bucket = trackedClonedMaterials.get(model);
  if (bucket === undefined || bucket.size === 0) {
    return 0;
  }

  const restoreSource = options?.restoreSource ?? true;
  if (restoreSource && !model.destroyed) {
    model.materials = undefined;
  }

  const sourceSet = new Set<BaseMaterial3D>(model.source?.materials ?? []);
  let destroyedCount = 0;
  for (const material of bucket) {
    if (!sourceSet.has(material) && typeof material.destroy === 'function') {
      material.destroy();
      destroyedCount += 1;
    }
  }
  bucket.clear();
  trackedClonedMaterials.delete(model);
  return destroyedCount;
}

/**
 * Structural target accepted by {@link normalizeModel3D}.
 */
export interface NormalizeModel3DTarget {
  getLocalBounds(): Pick<Box, 'min' | 'max' | 'width' | 'height' | 'depth' | 'getCenter'>;
  readonly scale: { set(x: number, y?: number, z?: number): unknown };
  readonly position: { set(x: number, y: number, z: number): unknown };
}

/**
 * Options for {@link normalizeModel3D}.
 */
export interface NormalizeModel3DOptions {
  /** Desired uniform height in world units (ignored when `targetSize` is provided). Defaults to `1`. */
  readonly targetHeight?: number;
  /** Fit the model's largest dimension (`max(width, height, depth)`) to this world-unit size. */
  readonly targetSize?: number;
  /** Vertical anchor alignment after scaling. Defaults to `'bottom'` (rests on `y = 0`). */
  readonly anchorY?: 'bottom' | 'center' | 'top';
  /** Center the model along X and Z around `(0, *, 0)`. Defaults to `true`. */
  readonly centerXZ?: boolean;
}

/**
 * Result returned by {@link normalizeModel3D}.
 */
export interface NormalizeModel3DResult {
  readonly scale: number;
  readonly offset: Vec3Like;
  readonly localSize: Vec3Like;
}

/**
 * Uniformly scale and ground/center a loaded `Model3D` (or any bounded `Container3D`)
 * from its `getLocalBounds()` without stretching axes or adding fix-up rotations.
 */
export function normalizeModel3D(
  model: NormalizeModel3DTarget,
  options: NormalizeModel3DOptions = {},
): NormalizeModel3DResult {
  const bounds = model.getLocalBounds();
  const width = bounds.width;
  const height = bounds.height;
  const depth = bounds.depth;
  const center = bounds.getCenter();

  let scale = 1;
  if (
    options.targetSize !== undefined &&
    Number.isFinite(options.targetSize) &&
    options.targetSize > 0
  ) {
    const largest = Math.max(width, height, depth);
    if (largest > 1e-6 && Number.isFinite(largest)) {
      scale = options.targetSize / largest;
    }
  } else {
    const targetHeight = options.targetHeight ?? 1;
    if (
      Number.isFinite(targetHeight) &&
      targetHeight > 0 &&
      height > 1e-6 &&
      Number.isFinite(height)
    ) {
      scale = targetHeight / height;
    }
  }

  const centerXZ = options.centerXZ ?? true;
  const anchorY = options.anchorY ?? 'bottom';

  const offsetX = centerXZ ? -center.x * scale : 0;
  const offsetZ = centerXZ ? -center.z * scale : 0;
  let offsetY = 0;
  if (anchorY === 'bottom') {
    offsetY = -bounds.min.y * scale;
  } else if (anchorY === 'center') {
    offsetY = -center.y * scale;
  } else if (anchorY === 'top') {
    offsetY = -bounds.max.y * scale;
  }

  model.scale.set(scale, scale, scale);
  model.position.set(offsetX, offsetY, offsetZ);

  return {
    scale,
    offset: { x: offsetX, y: offsetY, z: offsetZ },
    localSize: { x: width, y: height, z: depth },
  };
}

/**
 * Options for {@link dissolveModel3D}.
 */
export interface DissolveModel3DOptions {
  /** Total dissolve animation duration in seconds. Defaults to `1.2`. */
  readonly durationSeconds?: number;
  /** Linear-light glowing edge RGB color (`[r, g, b]`). Defaults to `[6, 2, 0.4]`. */
  readonly edgeColor?: readonly [number, number, number];
  /** Override dissolve noise cell size in stored model units (auto-derived from `getLocalBounds().height / 8`). */
  readonly holeSize?: number;
  /** Disable the `'outline'` pass on dissolving copies so silhouettes dissolve cleanly. Defaults to `true`. */
  readonly disableOutline?: boolean;
  /** Automatically dispose cloned materials and `model.destroy({ children: true })` upon reaching 1.0. Defaults to `true`. */
  readonly destroyOnComplete?: boolean;
  /** Callback fired once dissolve reaches `1.0`. */
  readonly onComplete?: () => void;
}

/**
 * Explicit-stepped dissolve lifecycle controller returned by {@link dissolveModel3D}.
 */
export interface DissolveModel3DController {
  /** Advance dissolve progress by `dtSeconds`. Returns `true` when finished. */
  update(dtSeconds: number): boolean;
  /** Jump directly to a normalized progress value in `[0, 1]`. */
  setProgress(progress: number): void;
  /** Read current normalized dissolve progress in `[0, 1]`. */
  getProgress(): number;
  /** Clean up cloned materials (and restore source materials if model wasn't destroyed). */
  dispose(): void;
}

interface DissolvableModel3DTarget extends Model3DMaterialTarget {
  getLocalBounds(): Pick<Box, 'height'>;
  removeFromParent?(): void;
  destroy(options?: Destroy3DOptions): void;
}

/**
 * Clone a `Model3D`'s materials with `@pixi/3d/extras`'s `dissolveBit` and return an
 * explicit `dtSeconds`-driven dissolve controller that cleans up cloned materials
 * automatically without leaking GPU resources or touching `Ticker.shared`.
 */
export function dissolveModel3D(
  model: DissolvableModel3DTarget,
  options: DissolveModel3DOptions = {},
): DissolveModel3DController {
  const durationSeconds = Math.max(1e-4, options.durationSeconds ?? 1.2);
  const edgeColor = options.edgeColor ?? [6, 2, 0.4];
  const disableOutline = options.disableOutline ?? true;
  const destroyOnComplete = options.destroyOnComplete ?? true;

  const bounds = model.getLocalBounds();
  const holeSize =
    options.holeSize ??
    (Number.isFinite(bounds.height) && bounds.height > 0
      ? bounds.height / 8
      : 0.25);

  const clonedMaterials = trackClonedMaterials(model, (material) =>
    material.clone({ extraBits: [dissolveBit] }),
  );

  for (const material of clonedMaterials) {
    const data = material.data as Record<string, unknown>;
    data.dissolveEdgeColor = [edgeColor[0], edgeColor[1], edgeColor[2]];
    data.dissolveHoleSize = holeSize;
    data.dissolve = 0;
    if (disableOutline && typeof material.disablePass === 'function') {
      material.disablePass('outline');
    }
  }

  let progress = 0;
  let completed = false;
  let disposed = false;

  const applyProgress = (value: number): void => {
    const clamped = value <= 0 ? 0 : value >= 1 ? 1 : value;
    progress = clamped;
    for (const material of clonedMaterials) {
      const data = material.data as Record<string, unknown>;
      data.dissolve = clamped;
    }
  };

  const finish = (): void => {
    if (completed) {
      return;
    }
    completed = true;
    options.onComplete?.();
    if (destroyOnComplete && !disposed) {
      disposed = true;
      disposeModel3DClonedMaterials(model, { restoreSource: false });
      model.removeFromParent?.();
      if (!model.destroyed) {
        model.destroy({ children: true });
      }
    }
  };

  return {
    update(dtSeconds: number): boolean {
      if (completed || disposed) {
        return true;
      }
      if (!Number.isFinite(dtSeconds) || dtSeconds <= 0) {
        return false;
      }
      applyProgress(progress + dtSeconds / durationSeconds);
      if (progress >= 1) {
        finish();
        return true;
      }
      return false;
    },
    setProgress(nextProgress: number): void {
      if (disposed) {
        return;
      }
      applyProgress(nextProgress);
      if (progress >= 1) {
        finish();
      }
    },
    getProgress(): number {
      return progress;
    },
    dispose(): void {
      if (disposed) {
        return;
      }
      disposed = true;
      disposeModel3DClonedMaterials(model, { restoreSource: !model.destroyed });
    },
  };
}

/**
 * Local offset applied to a socket relative to its tracked skeleton bone.
 */
export interface BoneSocketOffset {
  readonly position?: Vec3Like;
  readonly rotation?: QuatLike;
  readonly scale?: Vec3Like;
}

/**
 * Minimal model/skeleton surface required by {@link createBoneSocketSync}.
 */
export interface BoneSocketModelTarget {
  readonly skeletons: readonly Skeleton[];
  addChild?(...children: Container3D[]): unknown;
  getGlobalTransform?(skipUpdate?: boolean): Matrix4;
}

/**
 * Options for {@link createBoneSocketSync}.
 */
export interface BoneSocketSyncOptions {
  /** Index into `model.skeletons`. Defaults to `0`. */
  readonly skeletonIndex?: number;
  /**
   * Coordinate space written to attached sockets:
   * - `'model'` (default): socket lives as a child of `model` and receives posed bone transforms in model space.
   * - `'world'`: socket lives outside `model` (e.g. under `world3d`) and receives bone transforms multiplied by `model.getGlobalTransform()`.
   */
  readonly space?: 'model' | 'world';
}

/**
 * Explicit-stepped manager syncing `Container3D` sockets to animated `Model3D` skeleton joints.
 */
export interface BoneSocketSync {
  /**
   * Attach a `Container3D` socket (creating one if omitted) to the bone identified by
   * label or node index.
   */
  attach(
    bone: string | number,
    socket?: Container3D,
    offset?: BoneSocketOffset,
  ): Container3D;
  /** Detach a socket by reference or bone identifier. Returns `true` if removed. */
  detach(socketOrBone: Container3D | string | number): boolean;
  /** Recompute posed bone transforms and update every attached socket's `position`, `quaternion`, and `scale`. */
  update(): void;
  /** Number of currently attached bone sockets. */
  readonly count: number;
  /** Detach all sockets without destroying the model. */
  dispose(): void;
}

interface AttachedBoneSocket {
  readonly boneIndex: number;
  readonly boneKey: string | number;
  readonly socket: Container3D;
  readonly offset?: BoneSocketOffset;
}

function quatMultiply(a: QuatLike, b: QuatLike): QuatLike {
  return {
    x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
    y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
    z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
    w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
  };
}

function quatRotateVec(q: QuatLike, v: Vec3Like): Vec3Like {
  const qx = q.x;
  const qy = q.y;
  const qz = q.z;
  const qw = q.w;
  const ix = qw * v.x + qy * v.z - qz * v.y;
  const iy = qw * v.y + qz * v.x - qx * v.z;
  const iz = qw * v.z + qx * v.y - qy * v.x;
  const iw = -qx * v.x - qy * v.y - qz * v.z;
  return {
    x: ix * qw + iw * -qx + iy * -qz - iz * -qy,
    y: iy * qw + iw * -qy + iz * -qx - ix * -qz,
    z: iz * qw + iw * -qz + ix * -qy - iy * -qx,
  };
}

function normalizeQuat(q: QuatLike): QuatLike {
  const lenSq = q.x * q.x + q.y * q.y + q.z * q.z + q.w * q.w;
  if (!(lenSq > 1e-12)) {
    return { x: 0, y: 0, z: 0, w: 1 };
  }
  const inv = 1 / Math.sqrt(lenSq);
  return { x: q.x * inv, y: q.y * inv, z: q.z * inv, w: q.w * inv };
}

function computeBoneModelTRS(
  skeleton: Skeleton,
  boneIndex: number,
): { position: Vec3Like; rotation: QuatLike; scale: Vec3Like } {
  const chain: number[] = [];
  let cursor = boneIndex;
  let guard = 0;
  while (cursor >= 0 && cursor < skeleton.nodeCount && guard <= skeleton.nodeCount) {
    chain.push(cursor);
    cursor = skeleton.parent[cursor] ?? -1;
    guard += 1;
  }

  let pos: Vec3Like = { x: 0, y: 0, z: 0 };
  let rot: QuatLike = { x: 0, y: 0, z: 0, w: 1 };
  let scale: Vec3Like = { x: 1, y: 1, z: 1 };

  for (let c = chain.length - 1; c >= 0; c--) {
    const idx = chain[c]!;
    const p = idx * 3;
    const r = idx * 4;

    const lPos: Vec3Like = {
      x: skeleton.localPosition[p] ?? 0,
      y: skeleton.localPosition[p + 1] ?? 0,
      z: skeleton.localPosition[p + 2] ?? 0,
    };
    const lRot: QuatLike = normalizeQuat({
      x: skeleton.localRotation[r] ?? 0,
      y: skeleton.localRotation[r + 1] ?? 0,
      z: skeleton.localRotation[r + 2] ?? 0,
      w: skeleton.localRotation[r + 3] ?? 1,
    });
    const lScale: Vec3Like = {
      x: skeleton.localScale[p] ?? 1,
      y: skeleton.localScale[p + 1] ?? 1,
      z: skeleton.localScale[p + 2] ?? 1,
    };

    const scaledLocal: Vec3Like = {
      x: lPos.x * scale.x,
      y: lPos.y * scale.y,
      z: lPos.z * scale.z,
    };
    const rotatedLocal = quatRotateVec(rot, scaledLocal);
    pos = {
      x: pos.x + rotatedLocal.x,
      y: pos.y + rotatedLocal.y,
      z: pos.z + rotatedLocal.z,
    };
    rot = normalizeQuat(quatMultiply(rot, lRot));
    scale = {
      x: scale.x * lScale.x,
      y: scale.y * lScale.y,
      z: scale.z * lScale.z,
    };
  }

  return { position: pos, rotation: rot, scale };
}

function decomposeMatrix4TRS(
  matrix: Matrix4,
  outPos: Vector3,
  outRot: Quaternion,
  outScale: Vector3,
): void {
  const e = matrix.elements;
  outPos.set(e[12]!, e[13]!, e[14]!);

  const sx = Math.hypot(e[0]!, e[1]!, e[2]!);
  const sy = Math.hypot(e[4]!, e[5]!, e[6]!);
  const sz = Math.hypot(e[8]!, e[9]!, e[10]!);
  outScale.set(sx || 1, sy || 1, sz || 1);

  const invSx = sx > 1e-8 ? 1 / sx : 0;
  const invSy = sy > 1e-8 ? 1 / sy : 0;
  const invSz = sz > 1e-8 ? 1 / sz : 0;

  const m00 = e[0]! * invSx;
  const m10 = e[1]! * invSx;
  const m20 = e[2]! * invSx;
  const m01 = e[4]! * invSy;
  const m11 = e[5]! * invSy;
  const m21 = e[6]! * invSy;
  const m02 = e[8]! * invSz;
  const m12 = e[9]! * invSz;
  const m22 = e[10]! * invSz;

  const trace = m00 + m11 + m22;
  let qx: number;
  let qy: number;
  let qz: number;
  let qw: number;

  if (trace > 0) {
    const s = 0.5 / Math.sqrt(trace + 1);
    qw = 0.25 / s;
    qx = (m21 - m12) * s;
    qy = (m02 - m20) * s;
    qz = (m10 - m01) * s;
  } else if (m00 > m11 && m00 > m22) {
    const s = 2 * Math.sqrt(1 + m00 - m11 - m22);
    qw = (m21 - m12) / s;
    qx = 0.25 * s;
    qy = (m01 + m10) / s;
    qz = (m02 + m20) / s;
  } else if (m11 > m22) {
    const s = 2 * Math.sqrt(1 + m11 - m00 - m22);
    qw = (m02 - m20) / s;
    qx = (m01 + m10) / s;
    qy = 0.25 * s;
    qz = (m12 + m21) / s;
  } else {
    const s = 2 * Math.sqrt(1 + m22 - m00 - m11);
    qw = (m10 - m01) / s;
    qx = (m02 + m20) / s;
    qy = (m12 + m21) / s;
    qz = 0.25 * s;
  }

  const n = normalizeQuat({ x: qx, y: qy, z: qz, w: qw });
  outRot.set(n.x, n.y, n.z, n.w);
}

/**
 * Create a bone-socket synchronizer attaching `Container3D` sockets (e.g. weapons,
 * shields, VFX anchors) to animated `Model3D` skeleton joints.
 *
 * Call `update()` explicitly after advancing the model's `AnimationPlayer` and before
 * `renderer.renderFrame()`. Writes `position`, `quaternion`, and `scale` cleanly
 * without touching Euler `rotation`.
 */
export function createBoneSocketSync(
  model: BoneSocketModelTarget | Model3D,
  options: BoneSocketSyncOptions = {},
): BoneSocketSync {
  const skeletonIndex = options.skeletonIndex ?? 0;
  const space = options.space ?? 'model';
  const skeleton = model.skeletons[skeletonIndex];

  if (skeleton === undefined) {
    throw new Error(
      `[brought/render] Model3D has no skeleton at index ${skeletonIndex}.`,
    );
  }

  const entries: AttachedBoneSocket[] = [];
  const scratchBoneMatrix = new Matrix4();
  const scratchCombined = new Matrix4();
  const scratchPos = new Vector3();
  const scratchRot = new Quaternion();
  const scratchScale = new Vector3();

  const resolveBoneIndex = (bone: string | number): number => {
    if (typeof bone === 'string') {
      return skeleton.indexOf(bone);
    }
    if (!Number.isInteger(bone) || bone < 0 || bone >= skeleton.nodeCount) {
      throw new Error(
        `[brought/render] Invalid bone index ${bone} (skeleton nodeCount=${skeleton.nodeCount}).`,
      );
    }
    return bone;
  };

  const syncEntry = (entry: AttachedBoneSocket): void => {
    const base = computeBoneModelTRS(skeleton, entry.boneIndex);
    let pos = base.position;
    let rot = base.rotation;
    let scale = base.scale;

    if (entry.offset !== undefined) {
      if (entry.offset.position !== undefined) {
        const scaledOff: Vec3Like = {
          x: entry.offset.position.x * scale.x,
          y: entry.offset.position.y * scale.y,
          z: entry.offset.position.z * scale.z,
        };
        const rotOff = quatRotateVec(rot, scaledOff);
        pos = {
          x: pos.x + rotOff.x,
          y: pos.y + rotOff.y,
          z: pos.z + rotOff.z,
        };
      }
      if (entry.offset.rotation !== undefined) {
        rot = normalizeQuat(quatMultiply(rot, entry.offset.rotation));
      }
      if (entry.offset.scale !== undefined) {
        scale = {
          x: scale.x * entry.offset.scale.x,
          y: scale.y * entry.offset.scale.y,
          z: scale.z * entry.offset.scale.z,
        };
      }
    }

    if (space === 'world' && typeof model.getGlobalTransform === 'function') {
      const modelWorld = model.getGlobalTransform();
      scratchPos.set(pos.x, pos.y, pos.z);
      scratchRot.set(rot.x, rot.y, rot.z, rot.w);
      scratchScale.set(scale.x, scale.y, scale.z);
      scratchBoneMatrix.compose(scratchPos, scratchRot, scratchScale);
      scratchCombined.multiplyMatrices(modelWorld, scratchBoneMatrix);
      decomposeMatrix4TRS(scratchCombined, scratchPos, scratchRot, scratchScale);
      entry.socket.position.set(scratchPos.x, scratchPos.y, scratchPos.z);
      entry.socket.quaternion = {
        x: scratchRot.x,
        y: scratchRot.y,
        z: scratchRot.z,
        w: scratchRot.w,
      };
      entry.socket.scale.set(scratchScale.x, scratchScale.y, scratchScale.z);
      return;
    }

    entry.socket.position.set(pos.x, pos.y, pos.z);
    entry.socket.quaternion = rot;
    entry.socket.scale.set(scale.x, scale.y, scale.z);
  };

  return {
    attach(
      bone: string | number,
      socket?: Container3D,
      offset?: BoneSocketOffset,
    ): Container3D {
      const boneIndex = resolveBoneIndex(bone);
      const node =
        socket ??
        new Container3D({
          label: `socket-${String(bone)}`,
        });

      if (space === 'model' && node.parent === null && typeof model.addChild === 'function') {
        model.addChild(node);
      }

      const entry: AttachedBoneSocket = {
        boneIndex,
        boneKey: bone,
        socket: node,
        offset,
      };
      entries.push(entry);
      syncEntry(entry);
      return node;
    },
    detach(socketOrBone: Container3D | string | number): boolean {
      const idx = entries.findIndex(
        (e) => e.socket === socketOrBone || e.boneKey === socketOrBone,
      );
      if (idx < 0) {
        return false;
      }
      entries.splice(idx, 1);
      return true;
    },
    update(): void {
      if (typeof skeleton.updateWorld === 'function') {
        skeleton.updateWorld();
      }
      for (const entry of entries) {
        if (!entry.socket.destroyed) {
          syncEntry(entry);
        }
      }
    },
    get count(): number {
      return entries.length;
    },
    dispose(): void {
      entries.length = 0;
    },
  };
}
