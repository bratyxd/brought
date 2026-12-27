import { describe, expect, it, vi } from 'vitest';
import {
  Container3D,
  Pixi3DNodeRegistry,
  applyTransform3D,
  assertRendererBackend,
  blendTransform3D,
  isBroughtDesktopRuntime,
  resolveRendererPreference,
  stepPixi3DUpdatables,
  type Container3DLike,
  type Transform3DData,
} from '../../src/render/index';
import { DEFAULT_BROUGHT_RENDERER_CONFIG } from '../../src/shared/types';

function quatFromAxisY(radians: number) {
  const half = radians / 2;
  return { x: 0, y: Math.sin(half), z: 0, w: Math.cos(half) };
}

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

describe('blendTransform3D & applyTransform3D', () => {
  it('linearly interpolates position and scale and slerps unit quaternions', () => {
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
    // Negated quaternion represents the exact same 3D orientation with negative dot product.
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

    // Alignment |dot| with expected 0.2 rad rotation must be ~1 (not ~0 for the long arc).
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

    // Euler rotation was never written.
    expect(node.rotation.x).toBe(0);
    expect(node.rotation.y).toBe(0);
    expect(node.rotation.z).toBe(0);
    expect(node.rotationDirty).toBe(false);

    // Even after an external Euler write sets rotationDirty = true, applying the same
    // quaternion must still switch the active rotation back to quaternion.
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
