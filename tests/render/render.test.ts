import { describe, expect, it, vi } from 'vitest';
import {
  BroughtPixiNodeRegistry,
  Container,
  DOMContainer,
  GlProgram,
  GpuProgram,
  NodeRegistry,
  RenderSync,
  RitmoRender,
  UniformGroup,
  applyTransform2D,
  assertRendererBackend,
  blendTransform2D,
  createEntityPicker,
  createNodePool,
  defaultFilterVert,
  isBroughtDesktopRuntime,
  isWebGPUSupported,
  resolveRendererPreference,
  stepUpdatables,
  type Transform2DData,
} from '../../src/render/index';
import {
  BoxShape,
  ConeShape,
  Container3D,
  DepthMapViewer,
  GraphDebugOverlay,
  Pixi3DNodeRegistry,
  PointShape,
  PostEffect,
  Ray,
  SphereShape,
  VelocityViewer,
  WireframePass,
  applyTransform3D,
  blendTransform3D,
  createRaycastHit3D,
  packParticleColor,
  raycastAll3D,
  srgbToLinear,
  stepPixi3DUpdatables,
  type Container3DLike,
  type RaycastHit3D,
  type Transform3DData,
} from '../../src/render3d/index';
import { DEFAULT_BROUGHT_RENDERER_CONFIG } from '../../src/shared/types';

function quatFromAxisY(radians: number) {
  const half = radians / 2;
  return { x: 0, y: Math.sin(half), z: 0, w: Math.cos(half) };
}

describe('brought/render and brought/render3d barrel re-exports', () => {
  it('re-exports Ritmo render and Pixi/Pixi3D utility symbols cleanly', () => {
    expect(NodeRegistry).toBeDefined();
    expect(RenderSync).toBeDefined();
    expect(RitmoRender.NodeRegistry).toBe(NodeRegistry);
    expect(RitmoRender.RenderSync).toBe(RenderSync);
    expect(typeof defaultFilterVert).toBe('string');
    expect(typeof GlProgram).toBe('function');
    expect(typeof GpuProgram).toBe('function');
    expect(typeof UniformGroup).toBe('function');
    expect(typeof stepUpdatables).toBe('function');
    expect(typeof PostEffect).toBe('function');
    expect(typeof GraphDebugOverlay).toBe('function');
    expect(typeof WireframePass).toBe('function');
    expect(typeof DepthMapViewer).toBe('function');
    expect(typeof VelocityViewer).toBe('function');
    expect(typeof BoxShape).toBe('function');
    expect(typeof ConeShape).toBe('function');
    expect(typeof SphereShape).toBe('function');
    expect(typeof PointShape).toBe('function');
    expect(typeof packParticleColor).toBe('function');
    expect(typeof srgbToLinear).toBe('function');
    expect(typeof createRaycastHit3D).toBe('function');
    expect(typeof DOMContainer).toBe('function');
    expect(typeof isWebGPUSupported).toBe('function');
  });
});

describe('resolveRendererPreference', () => {
  it('defaults to WebGPU first with WebGL2 fallback and never includes canvas', () => {
    const pref = resolveRendererPreference();
    expect(pref).toEqual(['webgpu', 'webgl']);
    expect(pref).not.toContain('canvas');
    expect(pref).not.toBe(DEFAULT_BROUGHT_RENDERER_CONFIG.preference);
  });

  it('returns strictly ["webgpu"] when requireWebGpu is true', () => {
    expect(resolveRendererPreference({ requireWebGpu: true })).toEqual([
      'webgpu',
    ]);
    expect(
      resolveRendererPreference({
        preference: ['webgl', 'webgpu'],
        requireWebGpu: true,
      }),
    ).toEqual(['webgpu']);
  });

  it('strips canvas and deduplicates requested backends', () => {
    const withCanvas = ['webgpu', 'canvas', 'webgl', 'webgpu'] as unknown as (
      | 'webgpu'
      | 'webgl'
    )[];
    expect(resolveRendererPreference({ preference: withCanvas })).toEqual([
      'webgpu',
      'webgl',
    ]);

    const onlyCanvas = ['canvas'] as unknown as ('webgpu' | 'webgl')[];
    expect(resolveRendererPreference({ preference: onlyCanvas })).toEqual([
      'webgpu',
      'webgl',
    ]);
  });
});

describe('isBroughtDesktopRuntime & assertRendererBackend', () => {
  it('detects broughtDesktop.isDesktop accurately', () => {
    expect(isBroughtDesktopRuntime({})).toBe(false);
    expect(isBroughtDesktopRuntime({ broughtDesktop: {} })).toBe(false);
    expect(
      isBroughtDesktopRuntime({ broughtDesktop: { isDesktop: false } }),
    ).toBe(false);
    expect(
      isBroughtDesktopRuntime({ broughtDesktop: { isDesktop: true } }),
    ).toBe(true);
  });

  it('rejects canvas backend and enforces requireWebGpu', () => {
    expect(() => assertRendererBackend('canvas')).toThrow(/canvas/i);
    expect(() =>
      assertRendererBackend('webgl', { requireWebGpu: true, isDesktop: false }),
    ).toThrow(/requireWebGpu/i);
    expect(
      assertRendererBackend('webgl', {
        requireWebGpu: false,
        isDesktop: false,
      }),
    ).toBe('webgl');
  });

  it('warns or throws on Electron desktop when WebGL2 fallback occurs', () => {
    const warn = vi.fn();

    expect(
      assertRendererBackend('webgpu', {
        isDesktop: true,
        webgpuRequiredOnDesktop: true,
        warn,
      }),
    ).toBe('webgpu');
    expect(warn).not.toHaveBeenCalled();

    expect(
      assertRendererBackend('webgl', {
        isDesktop: true,
        webgpuRequiredOnDesktop: false,
        warn,
      }),
    ).toBe('webgl');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toMatch(/Electron desktop/i);

    expect(() =>
      assertRendererBackend('webgl', {
        isDesktop: true,
        webgpuRequiredOnDesktop: true,
        warn,
      }),
    ).toThrow(/webgpuRequiredOnDesktop/i);
  });
});

describe('BroughtPixiNodeRegistry, EntityPicker & raycastAll3D', () => {
  it('supports removeFromParent, destroyed guard, onDetach, and node pooling', () => {
    const world2d = new Container({ label: 'world2d' });
    const resetSpy = vi.fn();
    const disposeSpy = vi.fn();
    const pool = createNodePool<Container>({
      create: () => new Container(),
      reset: (node) => {
        node.position.set(0, 0);
        resetSpy(node);
      },
      dispose: (node) => {
        disposeSpy(node);
        if (!node.destroyed) {
          node.destroy({ children: true });
        }
      },
      maxSize: 2,
    });

    const registry = BroughtPixiNodeRegistry.make(world2d, { pool });
    const n1 = registry.ensure(1, () => pool.acquire());
    const n2 = registry.ensure(2, () => pool.acquire(), 1);
    expect(n1.parent).toBe(world2d);
    expect(n2.parent).toBe(n1);

    // Removing parent rescues child to world2d and returns parent to pool without destroying it.
    expect(registry.remove(1)).toBe(true);
    expect(n1.parent).toBeNull();
    expect(n1.destroyed).toBe(false);
    expect(n2.parent).toBe(world2d);
    expect(pool.available).toBe(1);

    // Re-acquiring recycles n1 and runs reset.
    const recycled = registry.ensure(3, () => pool.acquire());
    expect(recycled).toBe(n1);
    expect(resetSpy).toHaveBeenCalledTimes(1);

    registry.clear();
    expect(pool.available).toBe(2);
    pool.drain();
    expect(disposeSpy).toHaveBeenCalledTimes(2);
    expect(n1.destroyed).toBe(true);
    expect(n2.destroyed).toBe(true);
  });

  it('destroys detached 2D nodes with { children: true } and skips already-destroyed nodes', () => {
    const world2d = new Container();
    const registry = BroughtPixiNodeRegistry.make(world2d);
    const node = registry.ensure(10, () => new Container());
    const destroySpy = vi.spyOn(node, 'destroy');
    node.destroy({ children: true });
    destroySpy.mockClear();

    registry.remove(10);
    expect(destroySpy).not.toHaveBeenCalled();
  });

  it('resolves entities via WeakMap ancestor traversal and trims raycastAll3D stale tail entries', () => {
    const picker = createEntityPicker<number>();
    const root3d = new Container3D({ label: 'enemy-root' });
    const childMesh = new Container3D({ label: 'enemy-arm', parent: root3d });
    picker.bind(root3d, 77);

    expect(picker.get(root3d)).toBe(77);
    expect(picker.get(childMesh)).toBeUndefined();
    expect(picker.resolve(childMesh)).toBe(77);
    expect(picker.pickFromEvent({ target3D: childMesh })).toBe(77);
    expect(picker.pickFromHit({ node: childMesh })).toBe(77);
    expect(picker.unbind(root3d)).toBe(true);
    expect(picker.resolve(childMesh)).toBeUndefined();

    // Simulate @pixi/3d's raycastAll pitfall: buffer retains 3 stale entries from a previous cast,
    // while the second cast only returns count = 1 (or 2 hits on the same closed mesh).
    const hitA = createRaycastHit3D();
    hitA.node = root3d;
    hitA.distance = 2;
    const hitAExit = createRaycastHit3D();
    hitAExit.node = root3d;
    hitAExit.distance = 3;
    const staleHit = createRaycastHit3D();
    staleHit.node = childMesh;
    staleHit.distance = 99;

    const sharedBuffer: RaycastHit3D[] = [hitA, hitAExit, staleHit];
    let nextCount = 2;
    const mockView = {
      raycastAll: vi.fn((_ray: Ray, hits: RaycastHit3D[]) => {
        // Leaves staleHit at index 2 untouched, just like @pixi/3d does.
        expect(hits).toBe(sharedBuffer);
        return nextCount;
      }),
    };

    const hits = raycastAll3D(mockView, new Ray(), { buffer: sharedBuffer });
    expect(hits).toHaveLength(2);
    expect(hits).not.toContain(staleHit);

    // deduplicateNodes collapses closed-mesh entry/exit hits to one nearest hit per node.
    const deduped = raycastAll3D(mockView, new Ray(), {
      buffer: sharedBuffer,
      deduplicateNodes: true,
    });
    expect(deduped).toHaveLength(1);
    expect(deduped[0]).toBe(hitA);

    nextCount = 0;
    expect(raycastAll3D(mockView, new Ray(), { buffer: sharedBuffer })).toEqual(
      [],
    );
  });
});

describe('Pixi3DNodeRegistry', () => {
  it('attaches roots to world3d, nests children under parents, and preserves children on parent removal', () => {
    const viewRoot = new Container3D({ label: 'view-root' });
    const cameraPlaceholder = new Container3D({
      label: 'camera',
      parent: viewRoot,
    });
    const world3d = new Container3D({ label: 'world3d', parent: viewRoot });

    const registry = Pixi3DNodeRegistry.make(world3d);

    const parentNode = registry.ensure(
      1,
      () => new Container3D({ label: 'parent' }),
    );
    const childNode = registry.ensure(
      2,
      () => new Container3D({ label: 'child' }),
      1,
    );

    expect(parentNode.parent).toBe(world3d);
    expect(childNode.parent).toBe(parentNode);
    expect(cameraPlaceholder.parent).toBe(viewRoot);

    const removeFromParentSpy = vi.spyOn(parentNode, 'removeFromParent');
    const destroySpy = vi.spyOn(parentNode, 'destroy');

    expect(registry.remove(1)).toBe(true);

    // Child entity node is rescued to world3d before parent teardown.
    expect(childNode.parent).toBe(world3d);
    expect(childNode.destroyed).toBe(false);

    // Parent node was detached via removeFromParent before safe { children: true } destroy.
    expect(removeFromParentSpy).toHaveBeenCalled();
    expect(destroySpy).toHaveBeenCalledWith({ children: true });
    expect(removeFromParentSpy.mock.invocationCallOrder[0]).toBeLessThan(
      destroySpy.mock.invocationCallOrder[0]!,
    );
    expect(parentNode.parent).toBeNull();
    expect(parentNode.destroyed).toBe(true);

    // View root's sibling camera was never touched.
    expect(cameraPlaceholder.parent).toBe(viewRoot);
    expect(cameraPlaceholder.destroyed).toBe(false);

    registry.clear();
    expect(childNode.destroyed).toBe(true);
    expect(world3d.children).toHaveLength(0);
  });

  it('calls removeFromParent and delegates disposal to custom onDetach callback', () => {
    const attachedRoots: MockNode[] = [];
    const detached: MockNode[] = [];

    interface MockNode extends Container3DLike<MockNode> {
      readonly id: string;
      readonly children: MockNode[];
      parent: MockNode | 'root' | null;
      removeFromParentCalls: number;
      destroyCalls: number;
    }

    const createMockNode = (id: string): MockNode => {
      const node: MockNode = {
        id,
        children: [],
        parent: null,
        removeFromParentCalls: 0,
        destroyCalls: 0,
        addChild(...children: MockNode[]) {
          for (const child of children) {
            child.removeFromParent();
            child.parent = node;
            node.children.push(child);
          }
          return children[0];
        },
        removeFromParent() {
          node.removeFromParentCalls += 1;
          if (node.parent === 'root') {
            const idx = attachedRoots.indexOf(node);
            if (idx >= 0) {
              attachedRoots.splice(idx, 1);
            }
          } else if (node.parent !== null) {
            const idx = node.parent.children.indexOf(node);
            if (idx >= 0) {
              node.parent.children.splice(idx, 1);
            }
          }
          node.parent = null;
        },
        destroy() {
          node.destroyCalls += 1;
        },
      };
      return node;
    };

    const world3d = {
      addChild(...children: MockNode[]) {
        for (const child of children) {
          child.removeFromParent();
          child.parent = 'root';
          attachedRoots.push(child);
        }
        return children[0];
      },
    };

    const registry = Pixi3DNodeRegistry.make<MockNode>(world3d, {
      onDetach: (node) => {
        expect(node.parent).toBeNull();
        detached.push(node);
      },
    });

    const node = registry.ensure(42, () => createMockNode('pooled-mesh'));
    expect(node.parent).toBe('root');
    expect(attachedRoots).toEqual([node]);

    registry.remove(42);

    expect(node.removeFromParentCalls).toBeGreaterThanOrEqual(1);
    expect(node.destroyCalls).toBe(0);
    expect(detached).toEqual([node]);
    expect(attachedRoots).toHaveLength(0);
  });
});

describe('blendTransform2D & applyTransform2D', () => {
  it('interpolates 2D transforms along shortest angular arc and applies cleanly to Container', () => {
    const from: Transform2DData = {
      x: 10,
      y: 20,
      rotation: Math.PI - 0.1,
      scaleX: 1,
      scaleY: 2,
    };
    const to: Transform2DData = {
      x: 30,
      y: 40,
      rotation: -Math.PI + 0.1,
      scaleX: 3,
      scaleY: 4,
    };

    const mid = blendTransform2D(from, to, 0.5);
    expect(mid.x).toBe(20);
    expect(mid.y).toBe(30);
    expect(mid.scaleX).toBe(2);
    expect(mid.scaleY).toBe(3);
    // Shortest arc across +/-PI lands near +/-PI, not 0.
    expect(Math.abs(mid.rotation)).toBeCloseTo(Math.PI, 4);

    const node = new Container();
    applyTransform2D(node, mid);
    expect(node.position.x).toBe(20);
    expect(node.position.y).toBe(30);
    expect(node.scale.x).toBe(2);
    expect(node.scale.y).toBe(3);
    expect(node.rotation).toBeCloseTo(mid.rotation, 6);
  });
});

describe('blendTransform3D & applyTransform3D', () => {
  it('linearly interpolates position and scale and slerps unit quaternions via core math3d', () => {
    const from: Transform3DData = {
      position: { x: 0, y: 2, z: -4 },
      rotation: quatFromAxisY(0),
      scale: { x: 1, y: 1, z: 1 },
    };
    const to: Transform3DData = {
      position: { x: 10, y: 6, z: 4 },
      rotation: quatFromAxisY(Math.PI / 2),
      scale: { x: 3, y: 5, z: 2 },
    };

    const mid = blendTransform3D(from, to, 0.5);

    expect(mid.position).toEqual({ x: 5, y: 4, z: 0 });
    expect(mid.scale).toEqual({ x: 2, y: 3, z: 1.5 });

    const expected = quatFromAxisY(Math.PI / 4);
    expect(mid.rotation.x).toBeCloseTo(expected.x, 6);
    expect(mid.rotation.y).toBeCloseTo(expected.y, 6);
    expect(mid.rotation.z).toBeCloseTo(expected.z, 6);
    expect(mid.rotation.w).toBeCloseTo(expected.w, 6);

    const mag = Math.hypot(
      mid.rotation.x,
      mid.rotation.y,
      mid.rotation.z,
      mid.rotation.w,
    );
    expect(mag).toBeCloseTo(1, 6);
  });

  it('takes the shortest spherical arc when target quaternion has negative dot product', () => {
    const qStart = quatFromAxisY(0.1);
    const qEnd = quatFromAxisY(0.3);
    const negatedEnd = {
      x: -qEnd.x,
      y: -qEnd.y,
      z: -qEnd.z,
      w: -qEnd.w,
    };

    const from: Transform3DData = {
      position: { x: 0, y: 0, z: 0 },
      rotation: qStart,
      scale: { x: 1, y: 1, z: 1 },
    };
    const to: Transform3DData = {
      position: { x: 0, y: 0, z: 0 },
      rotation: negatedEnd,
      scale: { x: 1, y: 1, z: 1 },
    };

    const mid = blendTransform3D(from, to, 0.5);
    const expected = quatFromAxisY(0.2);

    const alignment = Math.abs(
      mid.rotation.x * expected.x +
        mid.rotation.y * expected.y +
        mid.rotation.z * expected.z +
        mid.rotation.w * expected.w,
    );
    expect(alignment).toBeCloseTo(1, 6);
  });

  it('writes position, quaternion, and scale onto Container3D without touching Euler rotation', () => {
    const node = new Container3D();
    const q = quatFromAxisY(Math.PI / 3);
    const transform: Transform3DData = {
      position: { x: 1.5, y: -2, z: 8 },
      rotation: q,
      scale: { x: 2, y: 0.5, z: 3 },
    };

    applyTransform3D(node, transform);

    expect(node.position.x).toBe(1.5);
    expect(node.position.y).toBe(-2);
    expect(node.position.z).toBe(8);
    expect(node.quaternion.x).toBeCloseTo(q.x, 6);
    expect(node.quaternion.y).toBeCloseTo(q.y, 6);
    expect(node.quaternion.z).toBeCloseTo(q.z, 6);
    expect(node.quaternion.w).toBeCloseTo(q.w, 6);
    expect(node.scale.x).toBe(2);
    expect(node.scale.y).toBe(0.5);
    expect(node.scale.z).toBe(3);

    expect(node.rotation.x).toBe(0);
    expect(node.rotation.y).toBe(0);
    expect(node.rotation.z).toBe(0);
    expect(node.rotationDirty).toBe(false);

    node.rotation.y = 1.25;
    expect(node.rotationDirty).toBe(true);
    applyTransform3D(node, transform);
    expect(node.rotationDirty).toBe(false);
    expect(node.quaternion.y).toBeCloseTo(q.y, 6);
  });
});

describe('stepPixi3DUpdatables', () => {
  it('steps non-null updatables with matching deltaMS and deltaTime and skips invalid dt', () => {
    const seen: Array<{ deltaMS: number; deltaTime: number }> = [];
    const actorA = {
      update: vi.fn((ticker?: { deltaMS: number; deltaTime: number }) => {
        if (ticker) {
          seen.push({ deltaMS: ticker.deltaMS, deltaTime: ticker.deltaTime });
        }
      }),
    };
    const actorB = { update: vi.fn() };

    stepPixi3DUpdatables([actorA, null, undefined, actorB], 1 / 60);

    expect(actorA.update).toHaveBeenCalledTimes(1);
    expect(actorB.update).toHaveBeenCalledTimes(1);
    expect(seen[0]?.deltaMS).toBeCloseTo(1000 / 60, 5);
    expect(seen[0]?.deltaTime).toBeCloseTo(1, 5);

    stepPixi3DUpdatables([actorA], 0);
    stepPixi3DUpdatables([actorA], -0.1);
    stepPixi3DUpdatables([actorA], Number.NaN);
    expect(actorA.update).toHaveBeenCalledTimes(1);
  });
});
