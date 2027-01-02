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
import {
  createAssetScope,
  type AssetLoadProgress,
  type AssetScope,
  type AssetScopeBundleOptions,
  type AssetScopeEntry,
  type AssetScopeOptions,
} from '../render/assets';
import type { QuatLike, Vec3Like } from '../shared/types';

/**
 * Single 3D/2D/audio asset declaration loaded by {@link AssetScope3D}.
 */
export interface AssetScope3DEntry extends AssetScopeEntry {
  /** Override scope-level `geometry.buildBvh()` prewarm for this 3D asset. */
  readonly buildBvh?: boolean;
}

/**
 * Options for {@link AssetScope3D.loadBundle}.
 */
export interface AssetScope3DBundleOptions extends AssetScopeBundleOptions {
  /** Override scope-level `geometry.buildBvh()` prewarm for assets inside this bundle. */
  readonly buildBvh?: boolean;
}

/**
 * Options for {@link createAssetScope3D}.
 */
export interface AssetScope3DOptions extends AssetScopeOptions {
  /** Pre-build triangle BVHs on loaded `Geometry3D` / `Scene3DSource` assets. Defaults to `false`. */
  readonly buildBvhOnLoad?: boolean;
}

/**
 * 3D-capable asset scope extending {@link AssetScope} with `geometry.buildBvh()`
 * prewarming and automatic `Model3D` cloned-material cleanup on `dispose()`.
 */
export interface AssetScope3D
  extends Omit<AssetScope, 'load' | 'loadBundle' | 'loadOne'> {
  /** Load one or more Pixi/3D/audio entries with combined progress, null guards, and optional BVH prewarm. */
  load(
    entries: readonly AssetScope3DEntry[],
    onProgress?: (progress: AssetLoadProgress) => void,
  ): Promise<Readonly<Record<string, unknown>>>;
  /** Load a standard PixiJS / AssetPack manifest bundle with optional `buildBvh` prewarm. */
  loadBundle<T = Record<string, unknown>>(
    bundleId: string,
    options?: AssetScope3DBundleOptions,
  ): Promise<T>;
  /** Load a single asset entry (with optional `buildBvh` prewarm) and return its typed value. */
  loadOne<T = unknown>(entry: AssetScope3DEntry): Promise<T>;
  /**
   * Register a `Model3D` whose cloned materials (tracked via {@link trackClonedMaterials})
   * will be disposed automatically when this scope is disposed.
   */
  trackModel(model: Model3DMaterialTarget): void;
  /** Stop tracking a `Model3D` for automatic cloned-material cleanup on `dispose()`. */
  untrackModel(model: Model3DMaterialTarget): boolean;
}

/**
 * Pre-build triangle BVHs on a loaded `Geometry3D`, `Mesh3D`, or `Scene3DSource`
 * asset when `buildBvh()` is available.
 */
export function prewarmAssetBvh(asset: unknown): void {
  if (typeof asset !== 'object' || asset === null) {
    return;
  }
  const direct = asset as {
    buildBvh?: () => unknown;
    geometry?: { buildBvh?: () => unknown };
    geometries?:
      | Iterable<{ buildBvh?: () => unknown }>
      | Record<string, { buildBvh?: () => unknown }>;
  };

  if (typeof direct.buildBvh === 'function') {
    direct.buildBvh();
  }
  if (direct.geometry && typeof direct.geometry.buildBvh === 'function') {
    direct.geometry.buildBvh();
  }
  if (direct.geometries != null) {
    if (Symbol.iterator in Object(direct.geometries)) {
      for (const geom of direct.geometries as Iterable<{
        buildBvh?: () => unknown;
      }>) {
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
 * Create a 3D-capable asset scope composing `brought/render`'s {@link createAssetScope}
 * (sharing cross-scope refcounts!) with `geometry.buildBvh()` prewarming and
 * automatic {@link disposeModel3DClonedMaterials} teardown on `dispose()`.
 */
export function createAssetScope3D(
  options: AssetScope3DOptions = {},
): AssetScope3D {
  const base = createAssetScope(options);
  const defaultBuildBvh = options.buildBvhOnLoad ?? false;
  const trackedModels = new Set<Model3DMaterialTarget>();

  return {
    init: (initOptions) => base.init(initOptions),
    async load(
      entries: readonly AssetScope3DEntry[],
      onProgress?: (progress: AssetLoadProgress) => void,
    ): Promise<Readonly<Record<string, unknown>>> {
      const result = await base.load(entries, onProgress);
      for (const entry of entries) {
        if (
          (entry.kind ?? 'pixi') === 'pixi' &&
          (entry.buildBvh ?? defaultBuildBvh)
        ) {
          prewarmAssetBvh(result[entry.alias]);
        }
      }
      return result;
    },
    async loadBundle<T = Record<string, unknown>>(
      bundleId: string,
      bundleOptions?: AssetScope3DBundleOptions,
    ): Promise<T> {
      const bundleResult = await base.loadBundle<T>(bundleId, bundleOptions);
      if (
        (bundleOptions?.buildBvh ?? defaultBuildBvh) &&
        typeof bundleResult === 'object' &&
        bundleResult !== null
      ) {
        for (const asset of Object.values(
          bundleResult as Record<string, unknown>,
        )) {
          prewarmAssetBvh(asset);
        }
      }
      return bundleResult;
    },
    async loadOne<T = unknown>(entry: AssetScope3DEntry): Promise<T> {
      const result = await base.loadOne<T>(entry);
      if (
        (entry.kind ?? 'pixi') === 'pixi' &&
        (entry.buildBvh ?? defaultBuildBvh)
      ) {
        prewarmAssetBvh(result);
      }
      return result;
    },
    get: <T = unknown>(alias: string) => base.get<T>(alias),
    has: (alias: string) => base.has(alias),
    getLoadedKeys: () => base.getLoadedKeys(),
    unload: (alias: string) => base.unload(alias),
    unloadBundle: (bundleId: string) => base.unloadBundle(bundleId),
    trackModel(model: Model3DMaterialTarget): void {
      trackedModels.add(model);
    },
    untrackModel(model: Model3DMaterialTarget): boolean {
      return trackedModels.delete(model);
    },
    async dispose(): Promise<void> {
      for (const model of Array.from(trackedModels)) {
        disposeModel3DClonedMaterials(model, {
          restoreSource: !model.destroyed,
        });
      }
      trackedModels.clear();
      await base.dispose();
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
  getLocalBounds(): Pick<
    Box,
    'min' | 'max' | 'width' | 'height' | 'depth' | 'getCenter'
  >;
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

  const bindShapeInv = (skeleton as unknown as BindShapeInverseHolder)
    ._bindShapeInverse;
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
      `[brought/render3d] Model3D has no skeleton at index ${skeletonIndex}.`,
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
        `[brought/render3d] Invalid bone index ${bone} (skeleton nodeCount=${skeleton.nodeCount}).`,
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

      if (
        space === 'model' &&
        node.parent === null &&
        typeof model.addChild === 'function'
      ) {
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
