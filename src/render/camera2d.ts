import type { Container } from 'pixi.js';
import type { Vec2Like } from '../shared/types';

/**
 * World-space axis-aligned clamping rectangle for {@link Camera2DHandle}.
 */
export interface Camera2DBounds {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

/**
 * World-space deadzone centered on the camera where target movement does not pan the camera.
 */
export interface Camera2DDeadzone {
  readonly width: number;
  readonly height: number;
}

/**
 * Parallax container synchronized to a 2D camera's scroll position.
 */
export interface ParallaxLayer2D {
  readonly container: Pick<Container, 'position'>;
  /** Horizontal scroll factor (`0` = fixed to viewport, `1` = moves with world, `0.5` = half speed). */
  readonly factorX: number;
  /** Vertical scroll factor. Defaults to `factorX`. */
  readonly factorY?: number;
  /** Static horizontal offset in pixels. Defaults to `0`. */
  readonly offsetX?: number;
  /** Static vertical offset in pixels. Defaults to `0`. */
  readonly offsetY?: number;
}

/**
 * Read-only snapshot of a 2D camera's current state.
 */
export interface Camera2DState {
  readonly x: number;
  readonly y: number;
  readonly zoom: number;
  readonly rotation: number;
  readonly trauma: number;
  readonly shakeOffsetX: number;
  readonly shakeOffsetY: number;
  readonly shakeRotation: number;
  readonly viewportWidth: number;
  readonly viewportHeight: number;
}

/**
 * Options for {@link createCamera2D}.
 */
export interface Camera2DOptions {
  /** World container driven by the camera (automatically marked `isRenderGroup = true`). */
  readonly world: Container;
  /** Viewport width in logical CSS pixels. */
  readonly viewportWidth: number;
  /** Viewport height in logical CSS pixels. */
  readonly viewportHeight: number;
  /** Initial camera world X center. Defaults to `0`. */
  readonly x?: number;
  /** Initial camera world Y center. Defaults to `0`. */
  readonly y?: number;
  /** Initial zoom factor (`> 0`). Defaults to `1`. */
  readonly zoom?: number;
  /** Minimum allowed zoom factor. Defaults to `0.1`. */
  readonly minZoom?: number;
  /** Maximum allowed zoom factor. Defaults to `10`. */
  readonly maxZoom?: number;
  /** Initial camera rotation in radians. Defaults to `0`. */
  readonly rotation?: number;
  /** Optional world-space bounds clamping the visible camera rectangle. */
  readonly bounds?: Camera2DBounds | null;
  /** Optional rectangular deadzone around the camera center when following a target. */
  readonly deadzone?: Camera2DDeadzone | null;
  /**
   * Exponential follow damping rate (1/s). `0` or `Infinity` snaps immediately.
   * Defaults to `8`.
   */
  readonly damping?: number;
  /** Maximum shake translation in world pixels at trauma = 1. Defaults to `18`. */
  readonly shakeMaxOffset?: number;
  /** Maximum shake roll in radians at trauma = 1. Defaults to `0.035`. */
  readonly shakeMaxRotation?: number;
  /** Linear trauma decay per second. Defaults to `1.8`. */
  readonly shakeDecay?: number;
  /** Accessibility/user shake intensity scale in `[0, 1]`. Defaults to `1`. */
  readonly shakeScale?: number;
  /** Optional initial parallax layers. */
  readonly parallaxLayers?: readonly ParallaxLayer2D[];
  /** Round applied container coordinates to integers for crisp pixel art. Defaults to `false`. */
  readonly roundPixels?: boolean;
}

/**
 * Explicit-stepped 2D camera controller for PixiJS v8 (`autoUpdate: false`, zero `Ticker.shared`).
 */
export interface Camera2DHandle {
  /** Set or clear the world-space target the camera follows. */
  follow(target: Vec2Like | null): void;
  /** Move camera center immediately without damping (clamped to bounds if active). */
  snapTo(x: number, y: number): void;
  /** Set camera zoom (clamped to `[minZoom, maxZoom]`) and re-apply transform. */
  setZoom(zoom: number): void;
  /** Set camera rotation in radians and re-apply transform. */
  setRotation(radians: number): void;
  /** Update the viewport dimensions (e.g. from `renderer.onResize`) and re-apply transform. */
  setViewportSize(width: number, height: number): void;
  /** Update or clear world clamping bounds. */
  setBounds(bounds: Camera2DBounds | null): void;
  /** Update or clear follow deadzone. */
  setDeadzone(deadzone: Camera2DDeadzone | null): void;
  /** Add camera shake trauma in `[0, 1]` (clamped). */
  addTrauma(amount: number): void;
  /** Adjust shake intensity scale (e.g. from `AccessibilityController`). */
  setShakeScale(scale: number): void;
  /** Register a parallax layer synced during `update()`. Returns an unregister callback. */
  addParallaxLayer(layer: ParallaxLayer2D): () => void;
  /** Remove a previously registered parallax layer by container reference. */
  removeParallaxLayer(container: Pick<Container, 'position'>): boolean;
  /** Convert viewport/screen coordinates to world coordinates (exact inverse of camera transform). */
  screenToWorld(screenPoint: Vec2Like): Vec2Like;
  /** Convert world coordinates to viewport/screen coordinates. */
  worldToScreen(worldPoint: Vec2Like): Vec2Like;
  /** Step follow damping, trauma decay, bounds clamping, world transform, and parallax layers. */
  update(dtSeconds: number): void;
  /** Read a snapshot of the camera's current state. */
  getState(): Camera2DState;
  /** Detach tracked references cleanly. */
  dispose(): void;
}

function clamp(value: number, min: number, max: number): number {
  if (value < min) {
    return min;
  }
  if (value > max) {
    return max;
  }
  return value;
}

/**
 * Create an ECS-safe, view-layer 2D camera controller for PixiJS v8.
 *
 * - Marks `world.isRenderGroup = true` for fast GPU camera panning.
 * - Supports exponential follow damping, deadzone, world bounds clamping, quadratic
 *   trauma shake, parallax layers, and invertible `screenToWorld` / `worldToScreen`.
 * - Strictly driven by explicit `update(dtSeconds)` (never uses `Ticker.shared`).
 */
export function createCamera2D(options: Camera2DOptions): Camera2DHandle {
  const { world } = options;
  world.isRenderGroup = true;

  const minZoom = Math.max(0.001, options.minZoom ?? 0.1);
  const maxZoom = Math.max(minZoom, options.maxZoom ?? 10);
  const damping = options.damping ?? 8;
  const shakeMaxOffset = Math.max(0, options.shakeMaxOffset ?? 18);
  const shakeMaxRotation = Math.max(0, options.shakeMaxRotation ?? 0.035);
  const shakeDecay = Math.max(0, options.shakeDecay ?? 1.8);
  const roundPixels = options.roundPixels ?? false;

  let viewportWidth = Math.max(1, options.viewportWidth);
  let viewportHeight = Math.max(1, options.viewportHeight);
  let x = options.x ?? 0;
  let y = options.y ?? 0;
  let zoom = clamp(options.zoom ?? 1, minZoom, maxZoom);
  let rotation = options.rotation ?? 0;
  let bounds: Camera2DBounds | null = options.bounds ?? null;
  let deadzone: Camera2DDeadzone | null = options.deadzone ?? null;
  let target: Vec2Like | null = null;
  let trauma = 0;
  let shakeScale = clamp(options.shakeScale ?? 1, 0, 1);
  let shakeClock = 0;
  let shakeOffsetX = 0;
  let shakeOffsetY = 0;
  let shakeRotation = 0;
  let disposed = false;

  const parallaxLayers: ParallaxLayer2D[] = options.parallaxLayers
    ? [...options.parallaxLayers]
    : [];

  const clampToBounds = (): void => {
    if (bounds === null) {
      return;
    }
    const halfW = viewportWidth / (2 * zoom);
    const halfH = viewportHeight / (2 * zoom);
    const minCenterX = bounds.minX + halfW;
    const maxCenterX = bounds.maxX - halfW;
    const minCenterY = bounds.minY + halfH;
    const maxCenterY = bounds.maxY - halfH;

    if (minCenterX > maxCenterX) {
      x = (bounds.minX + bounds.maxX) * 0.5;
    } else {
      x = clamp(x, minCenterX, maxCenterX);
    }

    if (minCenterY > maxCenterY) {
      y = (bounds.minY + bounds.maxY) * 0.5;
    } else {
      y = clamp(y, minCenterY, maxCenterY);
    }
  };

  const applyTransform = (): void => {
    if (disposed) {
      return;
    }

    const effX = x + shakeOffsetX;
    const effY = y + shakeOffsetY;
    const effRot = rotation + shakeRotation;
    const halfW = viewportWidth * 0.5;
    const halfH = viewportHeight * 0.5;

    // World point P maps to screen point:
    //   S = R(-effRot) * ((P - effPos) * zoom) + (halfW, halfH)
    // Using Container pivot = (effX, effY), position = (halfW, halfH), scale = zoom, rotation = -effRot.
    const posX = roundPixels ? Math.round(halfW) : halfW;
    const posY = roundPixels ? Math.round(halfH) : halfH;
    const pivX = roundPixels ? Math.round(effX) : effX;
    const pivY = roundPixels ? Math.round(effY) : effY;

    world.position.set(posX, posY);
    world.pivot.set(pivX, pivY);
    world.scale.set(zoom, zoom);
    world.rotation = -effRot;

    for (const layer of parallaxLayers) {
      const fx = layer.factorX;
      const fy = layer.factorY ?? fx;
      const ox = layer.offsetX ?? 0;
      const oy = layer.offsetY ?? 0;
      const lx = ox - effX * fx * zoom;
      const ly = oy - effY * fy * zoom;
      layer.container.position.set(
        roundPixels ? Math.round(lx) : lx,
        roundPixels ? Math.round(ly) : ly,
      );
    }
  };

  const computeShakeOffsets = (): void => {
    if (trauma <= 0 || shakeScale <= 0) {
      shakeOffsetX = 0;
      shakeOffsetY = 0;
      shakeRotation = 0;
      return;
    }
    const power = trauma * trauma * shakeScale;
    // Multi-frequency deterministic smooth wave (zero Math.random drift).
    const t = shakeClock;
    const nx = Math.sin(t * 47.3) * 0.65 + Math.cos(t * 83.1) * 0.35;
    const ny = Math.cos(t * 53.7) * 0.65 + Math.sin(t * 91.9) * 0.35;
    const nr = Math.sin(t * 61.5 + 1.2) * 0.7 + Math.cos(t * 97.3) * 0.3;

    shakeOffsetX = nx * shakeMaxOffset * power;
    shakeOffsetY = ny * shakeMaxOffset * power;
    shakeRotation = nr * shakeMaxRotation * power;
  };

  clampToBounds();
  applyTransform();

  return {
    follow(nextTarget: Vec2Like | null): void {
      target = nextTarget === null ? null : { x: nextTarget.x, y: nextTarget.y };
    },
    snapTo(nextX: number, nextY: number): void {
      x = nextX;
      y = nextY;
      clampToBounds();
      applyTransform();
    },
    setZoom(nextZoom: number): void {
      if (!Number.isFinite(nextZoom) || nextZoom <= 0) {
        return;
      }
      zoom = clamp(nextZoom, minZoom, maxZoom);
      clampToBounds();
      applyTransform();
    },
    setRotation(radians: number): void {
      if (!Number.isFinite(radians)) {
        return;
      }
      rotation = radians;
      applyTransform();
    },
    setViewportSize(width: number, height: number): void {
      if (
        !Number.isFinite(width) ||
        !Number.isFinite(height) ||
        width <= 0 ||
        height <= 0
      ) {
        return;
      }
      viewportWidth = width;
      viewportHeight = height;
      clampToBounds();
      applyTransform();
    },
    setBounds(nextBounds: Camera2DBounds | null): void {
      bounds = nextBounds;
      clampToBounds();
      applyTransform();
    },
    setDeadzone(nextDeadzone: Camera2DDeadzone | null): void {
      deadzone = nextDeadzone;
    },
    addTrauma(amount: number): void {
      if (!Number.isFinite(amount) || amount <= 0) {
        return;
      }
      trauma = clamp(trauma + amount, 0, 1);
      computeShakeOffsets();
      applyTransform();
    },
    setShakeScale(scale: number): void {
      if (!Number.isFinite(scale)) {
        return;
      }
      shakeScale = clamp(scale, 0, 1);
      computeShakeOffsets();
      applyTransform();
    },
    addParallaxLayer(layer: ParallaxLayer2D): () => void {
      parallaxLayers.push(layer);
      applyTransform();
      return () => {
        const idx = parallaxLayers.indexOf(layer);
        if (idx >= 0) {
          parallaxLayers.splice(idx, 1);
        }
      };
    },
    removeParallaxLayer(container: Pick<Container, 'position'>): boolean {
      const idx = parallaxLayers.findIndex((l) => l.container === container);
      if (idx >= 0) {
        parallaxLayers.splice(idx, 1);
        return true;
      }
      return false;
    },
    worldToScreen(worldPoint: Vec2Like): Vec2Like {
      const effX = x + shakeOffsetX;
      const effY = y + shakeOffsetY;
      const effRot = -(rotation + shakeRotation);
      const dx = (worldPoint.x - effX) * zoom;
      const dy = (worldPoint.y - effY) * zoom;
      const cos = Math.cos(effRot);
      const sin = Math.sin(effRot);
      return {
        x: dx * cos - dy * sin + viewportWidth * 0.5,
        y: dx * sin + dy * cos + viewportHeight * 0.5,
      };
    },
    screenToWorld(screenPoint: Vec2Like): Vec2Like {
      const effX = x + shakeOffsetX;
      const effY = y + shakeOffsetY;
      const invRot = rotation + shakeRotation;
      const sx = screenPoint.x - viewportWidth * 0.5;
      const sy = screenPoint.y - viewportHeight * 0.5;
      const cos = Math.cos(invRot);
      const sin = Math.sin(invRot);
      const rx = sx * cos - sy * sin;
      const ry = sx * sin + sy * cos;
      return {
        x: rx / zoom + effX,
        y: ry / zoom + effY,
      };
    },
    update(dtSeconds: number): void {
      if (disposed || !Number.isFinite(dtSeconds) || dtSeconds <= 0) {
        return;
      }

      if (target !== null) {
        let desiredX = target.x;
        let desiredY = target.y;

        if (deadzone !== null) {
          const halfDzW = Math.max(0, deadzone.width * 0.5);
          const halfDzH = Math.max(0, deadzone.height * 0.5);
          const dx = target.x - x;
          const dy = target.y - y;

          if (Math.abs(dx) <= halfDzW) {
            desiredX = x;
          } else {
            desiredX = target.x - Math.sign(dx) * halfDzW;
          }

          if (Math.abs(dy) <= halfDzH) {
            desiredY = y;
          } else {
            desiredY = target.y - Math.sign(dy) * halfDzH;
          }
        }

        if (damping <= 0 || !Number.isFinite(damping)) {
          x = desiredX;
          y = desiredY;
        } else {
          const alpha = 1 - Math.exp(-damping * dtSeconds);
          x += (desiredX - x) * alpha;
          y += (desiredY - y) * alpha;
        }
      }

      clampToBounds();

      if (trauma > 0) {
        shakeClock += dtSeconds;
        trauma = Math.max(0, trauma - shakeDecay * dtSeconds);
      }
      computeShakeOffsets();
      applyTransform();
    },
    getState(): Camera2DState {
      return {
        x,
        y,
        zoom,
        rotation,
        trauma,
        shakeOffsetX,
        shakeOffsetY,
        shakeRotation,
        viewportWidth,
        viewportHeight,
      };
    },
    dispose(): void {
      disposed = true;
      parallaxLayers.length = 0;
      target = null;
    },
  };
}
