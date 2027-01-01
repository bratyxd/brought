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

interface AssetsApiRefCounts {
  readonly keys: Map<string, number>;
  readonly bundles: Map<string, number>;
}

const assetsApiRefCounts = new WeakMap<PixiAssetsApiLike, AssetsApiRefCounts>();
const audioServiceRefCounts = new WeakMap<AudioService, Map<string, number>>();

function getAssetsApiRefCounts(api: PixiAssetsApiLike): AssetsApiRefCounts {
  let entry = assetsApiRefCounts.get(api);
  if (entry === undefined) {
    entry = {
      keys: new Map<string, number>(),
      bundles: new Map<string, number>(),
    };
    assetsApiRefCounts.set(api, entry);
  }
  return entry;
}

function getAudioServiceRefCounts(audio: AudioService): Map<string, number> {
  let entry = audioServiceRefCounts.get(audio);
  if (entry === undefined) {
    entry = new Map<string, number>();
    audioServiceRefCounts.set(audio, entry);
  }
  return entry;
}

function retainRefCount(map: Map<string, number>, key: string): void {
  map.set(key, (map.get(key) ?? 0) + 1);
}

function releaseRefCount(map: Map<string, number>, key: string): boolean {
  const current = map.get(key) ?? 0;
  if (current <= 1) {
    map.delete(key);
    return true;
  }
  map.set(key, current - 1);
  return false;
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
  const refCounts = getAssetsApiRefCounts(assetsApi);
  const audio = options.audio ?? null;
  const audioRefCounts = audio !== null ? getAudioServiceRefCounts(audio) : null;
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
      if (!audioKeys.has(entry.alias) && audioRefCounts !== null) {
        retainRefCount(audioRefCounts, entry.alias);
      }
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

    if (!pixiKeys.has(entry.alias)) {
      retainRefCount(refCounts.keys, entry.alias);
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

      if (!bundleKeys.has(bundleId)) {
        retainRefCount(refCounts.bundles, bundleId);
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
        if (releaseRefCount(refCounts.keys, alias)) {
          await assetsApi.unload(alias);
        }
      } else if (audioKeys.has(alias)) {
        audioKeys.delete(alias);
        loadedValues.delete(alias);
        if (
          audio !== null &&
          (audioRefCounts === null || releaseRefCount(audioRefCounts, alias))
        ) {
          audio.unload(alias);
        }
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
          if (!pixiKeys.has(alias)) {
            loadedValues.delete(alias);
          }
        }
      }
      if (
        releaseRefCount(refCounts.bundles, bundleId) &&
        typeof assetsApi.unloadBundle === 'function'
      ) {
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

      const pixiToUnload = pixiList.filter((alias) =>
        releaseRefCount(refCounts.keys, alias),
      );
      const bundlesToUnload = bundleList.filter((bundleId) =>
        releaseRefCount(refCounts.bundles, bundleId),
      );

      if (pixiToUnload.length > 0) {
        await assetsApi.unload(pixiToUnload);
      }
      if (
        bundlesToUnload.length > 0 &&
        typeof assetsApi.unloadBundle === 'function'
      ) {
        await assetsApi.unloadBundle(bundlesToUnload);
      }
      if (audio !== null) {
        for (const alias of audioList) {
          if (audioRefCounts === null || releaseRefCount(audioRefCounts, alias)) {
            audio.unload(alias);
          }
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

function normalizeQuat(q: QuatLike): QuatLike {
  const lenSq = q.x * q.x + q.y * q.y + q.z * q.z + q.w * q.w;
  if (!(lenSq > 1e-12)) {
    return { x: 0, y: 0, z: 0, w: 1 };
  }
  const inv = 1 / Math.sqrt(lenSq);
  return { x: q.x * inv, y: q.y * inv, z: q.z * inv, w: q.w * inv };
}

interface BindShapeInverseHolder {
  readonly _bindShapeInverse?: Float32Array | readonly number[];
}

function loadBindShapeInverse(
  bindShapeInv: Float32Array | readonly number[] | undefined,
  out: Matrix4,
): void {
  if (bindShapeInv === undefined || bindShapeInv.length < 12) {
    out.identity();
    return;
  }
  const e = out.elements;
  if (bindShapeInv.length >= 16) {
    for (let i = 0; i < 16; i++) {
      e[i] = bindShapeInv[i] ?? (i % 5 === 0 ? 1 : 0);
    }
    return;
  }
  // `@pixi/3d` stores `_bindShapeInverse` as 12 column-major floats (4x3 affine matrix).
  e[0] = bindShapeInv[0] ?? 1;
  e[1] = bindShapeInv[1] ?? 0;
  e[2] = bindShapeInv[2] ?? 0;
  e[3] = 0;
  e[4] = bindShapeInv[3] ?? 0;
  e[5] = bindShapeInv[4] ?? 1;
  e[6] = bindShapeInv[5] ?? 0;
  e[7] = 0;
  e[8] = bindShapeInv[6] ?? 0;
  e[9] = bindShapeInv[7] ?? 0;
  e[10] = bindShapeInv[8] ?? 1;
  e[11] = 0;
  e[12] = bindShapeInv[9] ?? 0;
  e[13] = bindShapeInv[10] ?? 0;
  e[14] = bindShapeInv[11] ?? 0;
  e[15] = 1;
}

function computeBoneModelMatrix(
  skeleton: Skeleton,
  boneIndex: number,
  outMatrix: Matrix4,
  scratchLocal: Matrix4,
  scratchTemp: Matrix4,
  scratchPos: Vector3,
  scratchRot: Quaternion,
  scratchScale: Vector3,
): void {
  const chain: number[] = [];
  let cursor = boneIndex;
  let guard = 0;
  while (cursor >= 0 && cursor < skeleton.nodeCount && guard <= skeleton.nodeCount) {
    chain.push(cursor);
    cursor = skeleton.parent[cursor] ?? -1;
    guard += 1;
  }

  const bindShapeInv = (skeleton as unknown as BindShapeInverseHolder)._bindShapeInverse;
  loadBindShapeInverse(bindShapeInv, outMatrix);

  for (let c = chain.length - 1; c >= 0; c--) {
    const idx = chain[c]!;
    const p = idx * 3;
    const r = idx * 4;

    scratchPos.set(
      skeleton.localPosition[p] ?? 0,
      skeleton.localPosition[p + 1] ?? 0,
      skeleton.localPosition[p + 2] ?? 0,
    );
    const lRot = normalizeQuat({
      x: skeleton.localRotation[r] ?? 0,
      y: skeleton.localRotation[r + 1] ?? 0,
      z: skeleton.localRotation[r + 2] ?? 0,
      w: skeleton.localRotation[r + 3] ?? 1,
    });
    scratchRot.set(lRot.x, lRot.y, lRot.z, lRot.w);
    scratchScale.set(
      skeleton.localScale[p] ?? 1,
      skeleton.localScale[p + 1] ?? 1,
      skeleton.localScale[p + 2] ?? 1,
    );

    scratchLocal.compose(scratchPos, scratchRot, scratchScale);
    scratchTemp.multiplyMatrices(outMatrix, scratchLocal);
    outMatrix.copyFrom(scratchTemp);
  }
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
  const scratchLocalMatrix = new Matrix4();
  const scratchTempMatrix = new Matrix4();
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
    computeBoneModelMatrix(
      skeleton,
      entry.boneIndex,
      scratchBoneMatrix,
      scratchLocalMatrix,
      scratchTempMatrix,
      scratchPos,
      scratchRot,
      scratchScale,
    );

    if (entry.offset !== undefined) {
      const offPos = entry.offset.position;
      const offRot =
        entry.offset.rotation !== undefined
          ? normalizeQuat(entry.offset.rotation)
          : { x: 0, y: 0, z: 0, w: 1 };
      const offScale = entry.offset.scale;

      scratchPos.set(offPos?.x ?? 0, offPos?.y ?? 0, offPos?.z ?? 0);
      scratchRot.set(offRot.x, offRot.y, offRot.z, offRot.w);
      scratchScale.set(offScale?.x ?? 1, offScale?.y ?? 1, offScale?.z ?? 1);
      scratchLocalMatrix.compose(scratchPos, scratchRot, scratchScale);
      scratchTempMatrix.multiplyMatrices(scratchBoneMatrix, scratchLocalMatrix);
      scratchBoneMatrix.copyFrom(scratchTempMatrix);
    }

    const finalMatrix =
      space === 'world' && typeof model.getGlobalTransform === 'function'
        ? scratchCombined.multiplyMatrices(
            model.getGlobalTransform(),
            scratchBoneMatrix,
          )
        : scratchBoneMatrix;

    finalMatrix.decompose(scratchPos, scratchRot, scratchScale);

    const safeRot = normalizeQuat({
      x: Number.isFinite(scratchRot.x) ? scratchRot.x : 0,
      y: Number.isFinite(scratchRot.y) ? scratchRot.y : 0,
      z: Number.isFinite(scratchRot.z) ? scratchRot.z : 0,
      w: Number.isFinite(scratchRot.w) ? scratchRot.w : 1,
    });

    entry.socket.position.set(scratchPos.x, scratchPos.y, scratchPos.z);
    entry.socket.quaternion = safeRot;
    entry.socket.scale.set(scratchScale.x, scratchScale.y, scratchScale.z);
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
