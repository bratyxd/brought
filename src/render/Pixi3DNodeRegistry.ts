import type { Container3D, Destroy3DOptions } from '@pixi/3d';
import * as NodeRegistry from '@typeonce/ritmo-render/NodeRegistry';

/**
 * Minimal structural 3D scene-graph node surface required by {@link Pixi3DNodeRegistry}.
 * Every `@pixi/3d` `Container3D` (and subclass such as `Mesh3D`, `Model3D`, `Sprite3D`) satisfies it.
 */
export interface Container3DLike<TNode = unknown> {
  addChild(...children: TNode[]): unknown;
  removeFromParent(): void;
  destroy(options?: Destroy3DOptions): void;
  readonly destroyed?: boolean;
}

/**
 * Configuration options for {@link Pixi3DNodeRegistry.make}.
 */
export interface Pixi3DNodeRegistryOptions<
  TNode extends Container3DLike<TNode> = Container3D,
> {
  /**
   * Disposal options forwarded to `node.destroy(...)` when `onDetach` is not supplied.
   *
   * Defaults to `{ children: true }`, which destroys the detached node subtree without
   * destroying shared `Geometry3D`, `Material3D`, `Scene3DSource`, or textures.
   */
  readonly destroyOptions?: Destroy3DOptions;
  /**
   * Optional custom teardown callback invoked after `node.removeFromParent()`.
   *
   * When provided, replaces the default `node.destroy(...)` call (for example to
   * return nodes to an object pool or call `node.unload()`).
   */
  readonly onDetach?: (node: TNode) => void;
}

const DEFAULT_DESTROY_OPTIONS: Destroy3DOptions = { children: true };

/**
 * Creates a hierarchical Ritmo `NodeRegistry` backed by a `@pixi/3d` world container
 * (such as `renderer.world3d` mounted inside `view3d.root`).
 *
 * - Root entity nodes attach via `world3d.addChild(node)` (never touching `view3d.camera`).
 * - Child entity nodes attach via `parent.addChild(node)`.
 * - Detached nodes call `node.removeFromParent()` followed by `options.onDetach(node)`
 *   or safe `node.destroy({ children: true })` without destroying shared geometries,
 *   materials, or textures.
 */
export function make<TNode extends Container3DLike<TNode> = Container3D>(
  world3d: Pick<Container3DLike<TNode>, 'addChild'>,
  options?: Pixi3DNodeRegistryOptions<TNode>,
): NodeRegistry.HierarchicalNodeRegistry<TNode> {
  const destroyOptions = options?.destroyOptions ?? DEFAULT_DESTROY_OPTIONS;
  const onDetach = options?.onDetach;

  return NodeRegistry.make<TNode>({
    attach: (node) => {
      world3d.addChild(node);
    },
    attachChild: (node, parent) => {
      parent.addChild(node);
    },
    detach: (node) => {
      node.removeFromParent();
      if (onDetach !== undefined) {
        onDetach(node);
      } else if (!node.destroyed) {
        node.destroy(destroyOptions);
      }
    },
  });
}

/**
 * Namespace adapter matching `@typeonce/ritmo-pixi`'s `PixiNodeRegistry` shape for `@pixi/3d`.
 */
export const Pixi3DNodeRegistry = {
  make,
} as const;
