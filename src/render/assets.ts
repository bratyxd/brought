import { Assets, type Renderer } from 'pixi.js';
import type { AudioService } from '../shared/types';

/**
 * Single 2D/audio asset declaration loaded by {@link AssetScope}.
 */
export interface AssetScopeEntry {
  /**
   * Asset loader backend. Defaults to `'pixi'` (textures, spritesheets, `.fnt`,
   * JSON, SVG). Pass `'audio'` to load through the scope's {@link AudioService}.
   */
  readonly kind?: 'pixi' | 'audio';
  /** Logical key / alias used for `get()`, progress reporting, and scoped unloading. */
  readonly alias: string;
  /** Asset URL or fallback URL list (audio supports multiple format URLs). */
  readonly src: string | readonly string[];
  /** Explicit PixiJS parser ID (e.g. `'texture'`, `'json'`, `'svg'`) for extensionless or `blob:` URLs. */
  readonly parser?: string;
  /** Optional parser-specific data forwarded to `Assets.load`. */
  readonly data?: Record<string, unknown>;
  /** Override scope-level `PrepareSystem` GPU pre-upload for this asset. */
  readonly prepare?: boolean;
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
 * Options for {@link AssetScope.loadBundle}.
 */
export interface AssetScopeBundleOptions {
  readonly audioEntries?: readonly AssetScopeEntry[];
  readonly prepare?: boolean;
  readonly onProgress?: (progress: AssetLoadProgress) => void;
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
  /** Default combined progress callback fired as entries finish. */
  readonly onProgress?: (progress: AssetLoadProgress) => void;
}

/**
 * Scoped thin lifecycle wrapper directly over standard `PIXI.Assets` (supporting
 * AssetPack `Assets.init({ manifest })`, `Assets.load`, and `Assets.loadBundle`)
 * plus optional `AudioService` progress bridging, null-resolution fail-fast,
 * `PrepareSystem` GPU upload, and refcounted scoped teardown.
 *
 * For 3D `geometry.buildBvh()` prewarming and `Model3D` cloned-material teardown,
 * use `createAssetScope3D` from `brought/render3d`.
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
   * `PrepareSystem` upload, and tracking the bundle for scoped `unloadBundle()` / `dispose()`.
   */
  loadBundle<T = Record<string, unknown>>(
    bundleId: string,
    options?: AssetScopeBundleOptions,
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

/**
 * Create a unified 2D/audio asset scope bridging PixiJS `Assets` and optional `AudioService`.
 *
 * - Reports combined monotonic progress across Pixi and audio entries.
 * - Throws an explicit error when PixiJS `Assets.load` resolves `null`/`undefined`
 *   (preventing Pixi's silent extensionless-URL failure mode).
 * - Optionally pre-uploads to GPU via `PrepareSystem`.
 * - Refcounts keys/bundles/audio across overlapping scopes and safely unloads only assets
 *   owned by this scope without destroying external shared textures.
 */
export function createAssetScope(options: AssetScopeOptions = {}): AssetScope {
  const assetsApi: PixiAssetsApiLike =
    options.assetsApi ?? (Assets as unknown as PixiAssetsApiLike);
  const refCounts = getAssetsApiRefCounts(assetsApi);
  const audio = options.audio ?? null;
  const audioRefCounts = audio !== null ? getAudioServiceRefCounts(audio) : null;
  const renderer = options.renderer as unknown as PrepareCapableRenderer | null;
  const defaultPrepare = options.prepareOnLoad ?? false;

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
          'specify an explicit `parser` (e.g. "texture", "json") or load audio with `kind: "audio"`.',
      );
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
      bundleOptions?: AssetScopeBundleOptions,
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
      const shouldPrepare = bundleOptions?.prepare ?? defaultPrepare;

      if (typeof bundleResult === 'object') {
        for (const [alias, asset] of Object.entries(bundleResult)) {
          if (asset === null || asset === undefined) {
            throw new Error(
              `[brought/render] Asset "${alias}" inside bundle "${bundleId}" resolved to ${String(asset)}. ` +
                'Specify a valid PixiJS parser or check the manifest entry URL.',
            );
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
