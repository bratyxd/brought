import {
  FlatMaterial,
  Geometry3D,
  Mesh3D,
  type Container3D,
} from '@pixi/3d';
import type { RapierDebugRenderBuffers } from '../render/debug';

export interface PhysicsDebugDraw3DOptions {
  /** Optional parent `Container3D` (typically `renderer.world3d`, NEVER `view3d.root` cleared). */
  readonly parent?: Container3D | null;
  /** Initial vertex capacity (rounded up to even number). Defaults to `256`. */
  readonly initialVertexCapacity?: number;
}

export interface PhysicsDebugDraw3DHandle {
  readonly mesh: Mesh3D;
  readonly material: FlatMaterial;
  /** Upload Rapier 3D `world.debugRender()` line-list buffers. Returns segment count drawn. */
  update(buffers: RapierDebugRenderBuffers | null | undefined): number;
  clear(): void;
  setVisible(visible: boolean): void;
  readonly lastSegmentCount: number;
  dispose(): void;
}

/**
 * Create a dual-backend (WGSL + GLSL) 3D Rapier physics wireframe debugger backed by
 * `@pixi/3d` `Geometry3D({ topology: 'line-list', dynamic: true })` + `FlatMaterial({ vertexColors: true })`
 * with `castShadow: false` and `receiveShadow: false`.
 */
export function createPhysicsDebugDraw3D(
  options: PhysicsDebugDraw3DOptions = {},
): PhysicsDebugDraw3DHandle {
  const initialCap = Math.max(
    2,
    Math.ceil((options.initialVertexCapacity ?? 256) / 2) * 2,
  );

  let capacityVertices = initialCap;
  let positions = new Float32Array(capacityVertices * 3);
  let colors = new Float32Array(capacityVertices * 4);

  const buildLineGeometry = (
    pos: Float32Array,
    col: Float32Array,
  ): Geometry3D =>
    new Geometry3D({
      positions: pos,
      colors: col,
      topology: 'line-list',
      dynamic: true,
    });

  let geometry = buildLineGeometry(positions, colors);
  const material = new FlatMaterial({
    baseColor: 0xffffff,
    vertexColors: true,
  });

  const mesh = new Mesh3D({
    label: 'brought-physics-debug-3d',
    geometry,
    material,
    castShadow: false,
    receiveShadow: false,
    visible: false,
    parent: options.parent ?? undefined,
  });

  let userVisible = true;
  let lastSegmentCount = 0;
  let disposed = false;

  const updateBufferAttribute = (
    geom: Geometry3D,
    attrName: string,
  ): void => {
    const attrs = geom.attributes as Record<
      string,
      { buffer?: { update?: () => void } } | undefined
    >;
    attrs[attrName]?.buffer?.update?.();
  };

  return {
    mesh,
    material,
    update(buffers: RapierDebugRenderBuffers | null | undefined): number {
      if (disposed) {
        return 0;
      }

      if (buffers == null || buffers.vertices.length < 6) {
        lastSegmentCount = 0;
        mesh.visible = false;
        return 0;
      }

      const segmentCount = Math.floor(buffers.vertices.length / 6);
      const vertexCount = segmentCount * 2;

      if (vertexCount > capacityVertices) {
        let nextCap = capacityVertices;
        while (nextCap < vertexCount) {
          nextCap *= 2;
        }
        capacityVertices = nextCap;
        positions = new Float32Array(capacityVertices * 3);
        colors = new Float32Array(capacityVertices * 4);
        const oldGeometry = geometry;
        geometry = buildLineGeometry(positions, colors);
        mesh.geometry = geometry;
        oldGeometry.destroy();
      }

      const posLen = vertexCount * 3;
      const colLen = vertexCount * 4;
      positions.set(buffers.vertices.subarray(0, posLen), 0);
      if (posLen < positions.length) {
        positions.fill(0, posLen);
      }

      const copyColorLen = Math.min(colLen, buffers.colors.length);
      colors.set(buffers.colors.subarray(0, copyColorLen), 0);
      if (copyColorLen < colLen) {
        for (let i = copyColorLen; i < colLen; i += 4) {
          colors[i] = 0;
          colors[i + 1] = 1;
          colors[i + 2] = 0.5;
          colors[i + 3] = 1;
        }
      }
      if (colLen < colors.length) {
        colors.fill(0, colLen);
      }

      updateBufferAttribute(geometry, 'aPosition');
      updateBufferAttribute(geometry, 'aColor');

      lastSegmentCount = segmentCount;
      mesh.visible = userVisible && segmentCount > 0;
      return segmentCount;
    },
    clear(): void {
      lastSegmentCount = 0;
      mesh.visible = false;
    },
    setVisible(visible: boolean): void {
      userVisible = Boolean(visible);
      mesh.visible = userVisible && lastSegmentCount > 0;
    },
    get lastSegmentCount(): number {
      return lastSegmentCount;
    },
    dispose(): void {
      if (disposed) {
        return;
      }
      disposed = true;
      lastSegmentCount = 0;
      mesh.removeFromParent();
      if (!mesh.destroyed) {
        mesh.destroy({ children: true, geometry: true, material: true });
      }
    },
  };
}
