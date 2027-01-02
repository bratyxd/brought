import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  Container,
  computeViewportLayout,
  createCamera2D,
  createViewportScaler,
} from '../../src/render/index';
import {
  Camera3D,
  Ray,
  Vector3,
  View3D,
  createChaseCamera3D,
  createIsometricCamera3D,
  unprojectPointerToRay3,
} from '../../src/render3d/index';

describe('createCamera2D', () => {
  it('enables isRenderGroup, supports damped follow, deadzone, bounds clamping, parallax, shake, and invertible projection', () => {
    const world = new Container();
    const bgSky = new Container();

    const cam = createCamera2D({
      world,
      viewportWidth: 800,
      viewportHeight: 600,
      x: 400,
      y: 300,
      zoom: 1,
      damping: 10,
      deadzone: { width: 100, height: 80 },
      bounds: { minX: 0, minY: 0, maxX: 2000, maxY: 1200 },
      parallaxLayers: [{ container: bgSky, factorX: 0.5, factorY: 0.25 }],
    });

    expect(world.isRenderGroup).toBe(true);
    expect(bgSky.position.x).toBeCloseTo(-200, 4);
    expect(bgSky.position.y).toBeCloseTo(-75, 4);

    // Target inside deadzone does not move camera.
    cam.follow({ x: 430, y: 320 });
    cam.update(0.1);
    expect(cam.getState().x).toBeCloseTo(400, 4);
    expect(cam.getState().y).toBeCloseTo(300, 4);

    // Target outside deadzone pulls camera smoothly.
    cam.follow({ x: 800, y: 500 });
    for (let i = 0; i < 60; i++) {
      cam.update(1 / 60);
    }
    expect(cam.getState().x).toBeCloseTo(750, 1);
    expect(cam.getState().y).toBeCloseTo(460, 1);

    // Bounds clamp keeps visible edges inside [0..2000] x [0..1200].
    cam.snapTo(1999, 1199);
    expect(cam.getState().x).toBe(1600);
    expect(cam.getState().y).toBe(900);

    // Trauma shake applies offset and decays to 0 over time.
    cam.addTrauma(0.8);
    cam.update(0.05);
    const shaken = cam.getState();
    expect(shaken.trauma).toBeLessThan(0.8);
    expect(
      Math.hypot(shaken.shakeOffsetX, shaken.shakeOffsetY),
    ).toBeGreaterThan(0);

    cam.setShakeScale(0);
    expect(cam.getState().shakeOffsetX).toBe(0);
    expect(cam.getState().shakeOffsetY).toBe(0);

    // Exact screenToWorld <-> worldToScreen round-trip with zoom & rotation.
    cam.setZoom(1.5);
    cam.setRotation(0.35);
    const pt = { x: 1420, y: 710 };
    const screen = cam.worldToScreen(pt);
    const back = cam.screenToWorld(screen);
    expect(back.x).toBeCloseTo(pt.x, 5);
    expect(back.y).toBeCloseTo(pt.y, 5);

    cam.dispose();
  });
});

describe('createViewportScaler', () => {
  const originalResizeObserver = (
    globalThis as { ResizeObserver?: unknown }
  ).ResizeObserver;

  afterEach(() => {
    if (originalResizeObserver === undefined) {
      delete (globalThis as { ResizeObserver?: unknown }).ResizeObserver;
    } else {
      (globalThis as { ResizeObserver?: unknown }).ResizeObserver =
        originalResizeObserver;
    }
  });

  it('computes fit, cover, integer, and expand modes accurately with safe-area insets', () => {
    const fit = computeViewportLayout(1280, 720, 1920, 1200, 'fit', {
      top: 40,
      left: 20,
    });
    expect(fit.scale).toBeCloseTo(1.5, 5);
    expect(fit.viewportRect).toEqual({ x: 0, y: 60, width: 1920, height: 1080 });
    // Top safe area (40px) is inside the 60px letterbox bar, so safeRect.y stays 0.
    expect(fit.safeRect.y).toBe(0);
    expect(fit.safeRect.x).toBeCloseTo(20 / 1.5, 4);

    const cover = computeViewportLayout(1280, 720, 1000, 1000, 'cover');
    expect(cover.scale).toBeCloseTo(1000 / 720, 5);
    expect(cover.viewportRect.height).toBe(1000);
    expect(cover.viewportRect.width).toBeGreaterThan(1000);

    const integer = computeViewportLayout(320, 180, 1000, 600, 'integer');
    expect(integer.scale).toBe(3);
    expect(integer.viewportRect).toEqual({
      x: 20,
      y: 30,
      width: 960,
      height: 540,
    });

    const expand = computeViewportLayout(1280, 720, 1920, 1200, 'expand');
    expect(expand.scale).toBeCloseTo(1.5, 5);
    expect(expand.logicalWidth).toBeCloseTo(1280, 4);
    expect(expand.logicalHeight).toBeCloseTo(800, 4);
    expect(expand.viewportRect).toEqual({ x: 0, y: 0, width: 1920, height: 1200 });
  });

  it('syncs 2D target, View3D inset rect, ResizeObserver, and onResize hooks', () => {
    let roCallback: ((entries: Array<{ contentRect: { width: number; height: number } }>) => void) | null = null;
    const disconnectSpy = vi.fn();

    class MockResizeObserver {
      constructor(cb: typeof roCallback) {
        roCallback = cb;
      }
      observe() {}
      disconnect() {
        disconnectSpy();
      }
    }
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver =
      MockResizeObserver;

    const target = new Container();
    const view3d = new View3D({ autoResize: true });
    const setSizeSpy = vi.spyOn(view3d, 'setSize');
    const layouts: number[] = [];

    const scaler = createViewportScaler({
      designWidth: 640,
      designHeight: 360,
      mode: 'fit',
      target,
      view3d,
      resizeTo: { clientWidth: 1280, clientHeight: 720 } as unknown as Element,
      onResize: (layout) => layouts.push(layout.scale),
    });

    expect(view3d.autoResize).toBe(false);
    expect(target.scale.x).toBe(2);
    expect(setSizeSpy).toHaveBeenCalledWith(1280, 720);

    // ResizeObserver triggers recompute + listener.
    roCallback!([{ contentRect: { width: 1920, height: 1080 } }]);
    expect(layouts).toEqual([3]);
    expect(target.scale.x).toBe(3);
    expect(setSizeSpy).toHaveBeenLastCalledWith(1920, 1080);

    const screenPt = scaler.logicalToScreen({ x: 100, y: 50 });
    expect(scaler.screenToLogical(screenPt)).toEqual({ x: 100, y: 50 });

    scaler.dispose();
    expect(disconnectSpy).toHaveBeenCalledTimes(1);
    view3d.destroy({ children: true });
  });
});

describe('3D Camera Rigs & unprojectPointerToRay3', () => {
  it('chase camera pulls back on wall collision, damps smoothly, shakes, and calls resetHistory on cutTo', () => {
    const camera = new Camera3D();
    const resetHistorySpy = vi.spyOn(camera, 'resetHistory');

    let wallDistance: number | null = null;
    const chase = createChaseCamera3D({
      camera,
      distance: 10,
      pitch: 0,
      yaw: 0,
      targetOffset: { x: 0, y: 1, z: 0 },
      positionDamping: 0,
      lookDamping: 0,
      collisionMargin: 0.5,
      collisionPullback: () => wallDistance,
    });

    expect(camera.position.z).toBeCloseTo(10, 4);
    expect(camera.position.y).toBeCloseTo(1, 4);

    // Obstruction at distance 4 pulls camera arm to 4 - 0.5 = 3.5.
    wallDistance = 4;
    chase.update(0.016);
    expect(chase.getState().effectiveDistance).toBeCloseTo(3.5, 4);
    expect(camera.position.z).toBeCloseTo(3.5, 4);

    // Hard cut teleports immediately and invokes camera.resetHistory().
    wallDistance = null;
    chase.cutTo({ x: 50, y: 0, z: -20 });
    expect(resetHistorySpy).toHaveBeenCalledTimes(1);
    expect(camera.position.x).toBeCloseTo(50, 4);
    expect(camera.position.z).toBeCloseTo(-10, 4);

    chase.addTrauma(1);
    chase.update(0.05);
    expect(chase.getState().trauma).toBeLessThan(1);
    chase.dispose();

    // minPitch is clamped strictly above -PI/2 (+0.02 margin) and maxPitch >= minPitch.
    const clampedCamera = new Camera3D();
    const clamped = createChaseCamera3D({
      camera: clampedCamera,
      minPitch: -Math.PI / 2,
      maxPitch: -Math.PI, // below minPitch -> raised to minPitch
      pitch: -Math.PI / 2,
    });
    expect(clamped.getState().pitch).toBeCloseTo(-Math.PI * 0.5 + 0.02, 5);
    clamped.setAngles(0, -10);
    expect(clamped.getState().pitch).toBeCloseTo(-Math.PI * 0.5 + 0.02, 5);
    clamped.dispose();
  });

  it('isometric camera configures orthographic projection, clamps bounds, and resets history on snapTo', () => {
    const camera = new Camera3D();
    const resetHistorySpy = vi.spyOn(camera, 'resetHistory');

    const iso = createIsometricCamera3D({
      camera,
      orthographicSize: 15,
      zoom: 1.5,
      damping: 0,
      bounds: { minX: -10, maxX: 10, minZ: -10, maxZ: 10 },
    });

    expect(camera.mode).toBe('orthographic');
    expect(camera.orthographicSize).toBe(15);
    expect(camera.zoom).toBe(1.5);

    iso.panBy(100, -100);
    iso.update(0.016);
    expect(iso.getState().target).toEqual({ x: 10, y: 0, z: -10 });

    iso.snapTo({ x: 2, y: 0, z: 3 });
    expect(resetHistorySpy).toHaveBeenCalledTimes(1);
    expect(iso.getState().target).toEqual({ x: 2, y: 0, z: 3 });
    iso.dispose();
  });

  it('unprojectPointerToRay3 normalizes the resulting ray direction', () => {
    const out = new Ray();
    const mockView = {
      screenToRay: (_pt: { x: number; y: number }, target?: Ray) => {
        const ray = target ?? new Ray();
        ray.origin.set(0, 5, 10);
        ray.direction.set(0, -3, -4); // length 5 (unnormalized)
        return ray;
      },
    };
    const result = unprojectPointerToRay3(mockView, { x: 400, y: 300 }, out);
    expect(result).toBe(out);
    expect(
      Math.hypot(result.direction.x, result.direction.y, result.direction.z),
    ).toBeCloseTo(1, 6);
    expect(result.origin.equals(new Vector3(0, 5, 10))).toBe(true);
  });
});
