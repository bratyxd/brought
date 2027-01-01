import type { Ray, RaycastHit3D, View3D } from '@pixi/3d';
import * as NodeRegistry from '@typeonce/ritmo-render/NodeRegistry';
import type { Container, DestroyOptions } from 'pixi.js';

/**
 * Minimal structural 2D scene-graph node surface required by {@link BroughtPixiNodeRegistry}.
 * Every PixiJS v8 `Container` (and subclass such as `Sprite`, `Graphics`, `BitmapText`)
 * satisfies this interface.
 */
export interface Container2DLike<TNode = unknown> {
  addChild(...children: TNode[]): unknown;
  removeFromParent(): void;
  destroy(options?: DestroyOptions): void;
  readonly destroyed?: boolean;
}

/**
 * Lightweight view-layer object pool interface usable with {@link BroughtPixiNodeRegistry}
 * or {@link Pixi3DNodeRegistry}.
 */
export interface NodePool<TNode> {
  /** Acquire a recycled node or create a fresh instance. */
  acquire(): TNode;
  /** Return a detached node to the pool (or dispose it if the pool is full). */
  release(node: TNode): void;
  /** Number of currently pooled idle nodes. */
  readonly available: number;
  /** Destroy/dispose every currently idle node in the pool. */
  drain(): void;
}

/**
 * Options for {@link createNodePool}.
 */
export interface CreateNodePoolOptions<TNode> {
  /** Factory invoked when the pool has no idle instance available. */
  readonly create: () => TNode;
  /** Optional reset callback invoked before returning a recycled node from `acquire()`. */
  readonly reset?: (node: TNode) => void;
  /** Optional cleanup invoked when a node is returned via `release()` before entering idle storage. */
  readonly onRelease?: (node: TNode) => void;
  /** Optional disposal invoked when draining or overflowing `maxSize`. */
  readonly dispose?: (node: TNode) => void;
  /** Maximum number of idle nodes kept in the pool. Defaults to `128`. */
  readonly maxSize?: number;
}

/**
 * Create a simple reusable object pool for 2D/3D scene nodes to avoid per-frame
 * allocation and teardown churn for bullets, pickups, floating labels, or VFX nodes.
 */
export function createNodePool<TNode>(
  options: CreateNodePoolOptions<TNode>,
): NodePool<TNode> {
  const maxSize = Math.max(0, options.maxSize ?? 128);
  const idle: TNode[] = [];

  return {
    acquire(): TNode {
      const reused = idle.pop();
      if (reused !== undefined) {
        options.reset?.(reused);
        return reused;
      }
      return options.create();
    },
    release(node: TNode): void {
      options.onRelease?.(node);
      if (idle.length < maxSize) {
        idle.push(node);
      } else {
        options.dispose?.(node);
      }
    },
    get available(): number {
      return idle.length;
    },
    drain(): void {
      while (idle.length > 0) {
        const node = idle.pop();
        if (node !== undefined) {
          options.dispose?.(node);
        }
      }
    },
  };
}

/**
 * Configuration options for {@link BroughtPixiNodeRegistry.make}.
 */
export interface BroughtPixiNodeRegistryOptions<
  TNode extends Container2DLike<TNode> = Container,
> {
  /**
   * Disposal options forwarded to `node.destroy(...)` when neither `onDetach` nor `pool`
   * is supplied.
   *
   * Defaults to `{ children: true }`, which destroys the detached subtree without
   * destroying shared `Texture`, `TextureSource`, or `GraphicsContext` resources.
   */
  readonly destroyOptions?: DestroyOptions;
  /**
   * Optional node pool. When provided and `onDetach` is not explicitly given, detached
   * nodes are removed from their parent and returned via `pool.release(node)` instead
   * of being destroyed.
   */
  readonly pool?: Pick<NodePool<TNode>, 'release'>;
  /**
   * Optional custom teardown callback invoked after `node.removeFromParent()`.
   * Takes precedence over `pool` and default `node.destroy(...)`.
   */
  readonly onDetach?: (node: TNode) => void;
}

const DEFAULT_2D_DESTROY_OPTIONS: DestroyOptions = { children: true };

/**
 * Creates a hierarchical Ritmo `NodeRegistry` backed by a PixiJS v8 `Container`,
 * with parity to {@link Pixi3DNodeRegistry}:
 *
 * - Root entity nodes attach via `world2d.addChild(node)`.
 * - Child entity nodes attach via `parent.addChild(node)`.
 * - Detached nodes ALWAYS call `node.removeFromParent()` first, then invoke
 *   `options.onDetach(node)`, return to `options.pool`, or safely destroy via
 *   `node.destroy({ children: true })` guarded by `!node.destroyed`.
 */
export function makeBroughtPixiNodeRegistry<
  TNode extends Container2DLike<TNode> = Container,
>(
  world2d: Pick<Container2DLike<TNode>, 'addChild'>,
  options?: BroughtPixiNodeRegistryOptions<TNode>,
): NodeRegistry.HierarchicalNodeRegistry<TNode> {
  const destroyOptions = options?.destroyOptions ?? DEFAULT_2D_DESTROY_OPTIONS;
  const onDetach = options?.onDetach;
  const pool = options?.pool;

  return NodeRegistry.make<TNode>({
    attach: (node) => {
      world2d.addChild(node);
    },
    attachChild: (node, parent) => {
      parent.addChild(node);
    },
    detach: (node) => {
      node.removeFromParent();
      if (onDetach !== undefined) {
        onDetach(node);
      } else if (pool !== undefined) {
        pool.release(node);
      } else if (!node.destroyed) {
        node.destroy(destroyOptions);
      }
    },
  });
}

/**
 * Namespace adapter matching `@typeonce/ritmo-pixi`'s `PixiNodeRegistry` and Brought's
 * `Pixi3DNodeRegistry` shape with `onDetach`, optional node pooling, `removeFromParent()`,
 * and `destroyed` guards.
 */
export const BroughtPixiNodeRegistry = {
  make: makeBroughtPixiNodeRegistry,
} as const;

/**
 * Event-like shape accepted by {@link EntityPicker.pickFromEvent}.
 */
export interface PickableEventLike {
  readonly target3D?: object | null;
  readonly target?: object | null;
}

/**
 * Raycast hit shape accepted by {@link EntityPicker.pickFromHit}.
 */
export interface PickableHitLike {
  readonly target?: object | null;
  readonly node?: object | null;
}

/**
 * Reverse scene-node-to-ECS-entity lookup table backed by a `WeakMap<object, TEntityId>`.
 *
 * Because entries live in a `WeakMap`, detached or garbage-collected display nodes
 * never leak memory even if `unbind` is skipped.
 */
export interface EntityPicker<TEntityId = number> {
  /** Associate a 2D or 3D scene node with an ECS entity ID. */
  bind(node: object, entityId: TEntityId): void;
  /** Remove an explicit association for `node`. Returns `true` if one existed. */
  unbind(node: object): boolean;
  /** Direct (non-ancestor) lookup for `node`. */
  get(node: object | null | undefined): TEntityId | undefined;
  /**
   * Resolve an entity ID by checking `node` and walking up its `.parent` chain until
   * a bound ancestor is found (for example clicking a child `Mesh3D` inside a bound `Model3D`).
   */
  resolve(node: object | null | undefined): TEntityId | undefined;
  /** Resolve an entity ID from a PixiJS 2D or `@pixi/3d` pointer event. */
  pickFromEvent(event: PickableEventLike | null | undefined): TEntityId | undefined;
  /** Resolve an entity ID from a `@pixi/3d` `RaycastHit3D`. */
  pickFromHit(hit: PickableHitLike | null | undefined): TEntityId | undefined;
}

/**
 * Create a `WeakMap`-backed reverse entity picker bridging 2D/3D scene nodes and ECS entity IDs.
 */
export function createEntityPicker<TEntityId = number>(): EntityPicker<TEntityId> {
  const map = new WeakMap<object, TEntityId>();

  const get = (node: object | null | undefined): TEntityId | undefined => {
    if (node == null) {
      return undefined;
    }
    return map.get(node);
  };

  const resolve = (node: object | null | undefined): TEntityId | undefined => {
    let current: object | null | undefined = node;
    const visited = new Set<object>();
    while (current != null && !visited.has(current)) {
      const found = map.get(current);
      if (found !== undefined) {
        return found;
      }
      visited.add(current);
      const parent = (current as { parent?: unknown }).parent;
      current =
        typeof parent === 'object' && parent !== null ? parent : undefined;
    }
    return undefined;
  };

  return {
    bind(node: object, entityId: TEntityId): void {
      map.set(node, entityId);
    },
    unbind(node: object): boolean {
      return map.delete(node);
    },
    get,
    resolve,
    pickFromEvent(
      event: PickableEventLike | null | undefined,
    ): TEntityId | undefined {
      if (event == null) {
        return undefined;
      }
      if (event.target3D != null) {
        const id = resolve(event.target3D);
        if (id !== undefined) {
          return id;
        }
      }
      return resolve(event.target);
    },
    pickFromHit(hit: PickableHitLike | null | undefined): TEntityId | undefined {
      if (hit == null) {
        return undefined;
      }
      if (hit.target != null) {
        const id = resolve(hit.target);
        if (id !== undefined) {
          return id;
        }
      }
      return resolve(hit.node);
    },
  };
}

/**
 * Options for {@link raycastAll3D}.
 */
export interface RaycastAll3DOptions {
  /** Layer bitmask matched against each mesh's `layers`. */
  readonly layers?: number;
  /** Optional mesh predicate filter forwarded to `view.raycastAll`. */
  readonly filter?: (node: Parameters<NonNullable<NonNullable<Parameters<View3D['raycastAll']>[2]>['filter']>>[0]) => boolean;
  /** Maximum ray distance in world units. */
  readonly maxDistance?: number;
  /**
   * Optional reusable scratch buffer passed to `view.raycastAll`.
   *
   * `@pixi/3d`'s `view.raycastAll(ray, hits)` never shortens `hits`, leaving stale tail
   * entries from prior casts. `raycastAll3D` trims the returned array strictly to `[0, count)`
   * so stale entries are never exposed.
   */
  readonly buffer?: RaycastHit3D[];
  /**
   * When `true`, keep only the nearest hit per struck `node` (closed meshes otherwise
   * produce both an entry and an exit hit). Defaults to `false`.
   */
  readonly deduplicateNodes?: boolean;
}

/**
 * Safe wrapper around `view.raycastAll(ray, hits, options)` that guards against `@pixi/3d`'s
 * stale-tail `hits` array pitfall by returning strictly the `count` valid hits from this cast.
 */
export function raycastAll3D(
  view: Pick<View3D, 'raycastAll'>,
  ray: Ray,
  options?: RaycastAll3DOptions,
): RaycastHit3D[] {
  const scratch = options?.buffer ?? [];
  const rawCount = view.raycastAll(ray, scratch, {
    layers: options?.layers,
    filter: options?.filter,
    maxDistance: options?.maxDistance,
  });
  const count = Math.max(0, Math.min(rawCount, scratch.length));

  if (options?.deduplicateNodes === true) {
    const seen = new Set<unknown>();
    const results: RaycastHit3D[] = [];
    for (let i = 0; i < count; i++) {
      const hit = scratch[i];
      if (hit !== undefined && !seen.has(hit.node)) {
        seen.add(hit.node);
        results.push(hit);
      }
    }
    return results;
  }

  return scratch.slice(0, count);
}
