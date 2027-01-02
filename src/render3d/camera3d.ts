import {
  Ray,
  Vector3,
  type Camera3D,
  type View3D,
} from '@pixi/3d';
import type { Vec2Like, Vec3Like } from '../shared/types';

/**
 * Callback invoked by {@link createChaseCamera3D} to test wall/terrain obstruction
 * along the spring arm from `origin` toward `desiredPosition` (length `maxDistance`).
 *
 * Return the hit distance in world units (`[0, maxDistance]`) to pull the camera in
 * front of the obstacle, or `null` / `undefined` when unobstructed.
 */
export type Camera3DCollisionPullback = (
  origin: Vec3Like,
  desiredPosition: Vec3Like,
  maxDistance: number,
) => number | null | undefined;

/**
 * Options for {@link createChaseCamera3D}.
 */
export interface ChaseCamera3DOptions {
  readonly camera: Camera3D;
  /** Target offset in world space added to followed target (e.g. shoulder/head height `{ x: 0, y: 1.5, z: 0 }`). */
  readonly targetOffset?: Vec3Like;
  /** Initial spring-arm distance from pivot. Defaults to `8`. */
  readonly distance?: number;
  /** Minimum allowed spring-arm distance. Defaults to `1.5`. */
  readonly minDistance?: number;
  /** Maximum allowed spring-arm distance. Defaults to `25`. */
  readonly maxDistance?: number;
  /** Initial horizontal orbit yaw in radians (`0` puts camera on `+Z` looking `-Z`). Defaults to `0`. */
  readonly yaw?: number;
  /** Initial vertical elevation pitch in radians (`> 0` looks down from above). Defaults to `0.35`. */
  readonly pitch?: number;
  /** Minimum pitch angle in radians. Defaults to `-0.35`. */
  readonly minPitch?: number;
  /** Maximum pitch angle in radians (kept below `PI/2` to avoid gimbal flip). Defaults to `1.35`. */
  readonly maxPitch?: number;
  /** Exponential position follow damping (1/s; `0` snaps). Defaults to `10`. */
  readonly positionDamping?: number;
  /** Exponential look-target follow damping (1/s; `0` snaps). Defaults to `14`. */
  readonly lookDamping?: number;
  /** Optional collision pullback callback (e.g. Rapier 3D raycast or `view3d.raycastAll`). */
  readonly collisionPullback?: Camera3DCollisionPullback;
  /** Clearance margin kept in front of a collision hit. Defaults to `0.25`. */
  readonly collisionMargin?: number;
  /** Linear trauma decay rate per second. Defaults to `1.8`. */
  readonly traumaDecay?: number;
  /** Maximum translational shake offset in world units at trauma = 1. Defaults to `0.35`. */
  readonly shakeMaxOffset?: number;
  /** Accessibility/user shake scale in `[0, 1]`. Defaults to `1`. */
  readonly shakeScale?: number;
  /** Initial follow target position. Defaults to `{ x: 0, y: 0, z: 0 }`. */
  readonly initialTarget?: Vec3Like;
}

/**
 * Read-only state snapshot for {@link ChaseCamera3DHandle}.
 */
export interface ChaseCamera3DState {
  readonly yaw: number;
  readonly pitch: number;
  readonly distance: number;
  readonly effectiveDistance: number;
  readonly trauma: number;
  readonly position: Vec3Like;
  readonly lookTarget: Vec3Like;
}

/**
 * ECS-safe third-person spring-arm 3D camera rig (`autoUpdate: false`, zero raw `window` listeners).
 */
export interface ChaseCamera3DHandle {
  readonly camera: Camera3D;
  /** Update the world-space target the rig follows (e.g. interpolated ECS character position). */
  setTarget(target: Vec3Like): void;
  /** Set orbit yaw & pitch in radians (pitch is clamped to `[minPitch, maxPitch]`). */
  setAngles(yaw: number, pitch: number): void;
  /** Increment orbit yaw & pitch by deltas (from Ritmo `Pointer`/`Gamepad`/`Controls`). */
  addAngles(deltaYaw: number, deltaPitch: number): void;
  /** Set spring-arm distance (clamped to `[minDistance, maxDistance]`). */
  setDistance(distance: number): void;
  /** Add camera shake trauma in `[0, 1]`. */
  addTrauma(amount: number): void;
  /** Adjust shake intensity scale in `[0, 1]`. */
  setShakeScale(scale: number): void;
  /**
   * Perform a hard cut to `target` (snapping immediately without damping) and invoke
   * `camera.resetHistory()` so `MotionBlurEffect` never smears after teleports or respawns.
   */
  cutTo(target?: Vec3Like): void;
  /** Step damping, collision pullback, trauma shake, and `camera.position`/`camera.lookAt`. */
  update(dtSeconds: number): void;
  getState(): ChaseCamera3DState;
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
 * Create an ECS-safe, view-layer 3D spring-arm chase camera rig.
 *
 * - Strictly driven by `update(dtSeconds)` with zero raw `window` listeners or `Ticker.shared`.
 * - Supports optional collision pullback callback (Rapier 3D raycast or `view3d.raycastAll`).
 * - Supports quadratic trauma shake and `cutTo()` calling `camera.resetHistory()`.
 */
export function createChaseCamera3D(
  options: ChaseCamera3DOptions,
): ChaseCamera3DHandle {
  const { camera } = options;
  const targetOffset: Vec3Like = options.targetOffset ?? { x: 0, y: 1.5, z: 0 };
  const minDistance = Math.max(0.1, options.minDistance ?? 1.5);
  const maxDistance = Math.max(minDistance, options.maxDistance ?? 25);
  const maxAllowedPitch = Math.PI * 0.5 - 0.02;
  const minPitch = clamp(
    options.minPitch ?? -0.35,
    -maxAllowedPitch,
    maxAllowedPitch,
  );
  const maxPitch = Math.max(
    minPitch,
    Math.min(maxAllowedPitch, options.maxPitch ?? 1.35),
  );
  const positionDamping = options.positionDamping ?? 10;
  const lookDamping = options.lookDamping ?? 14;
  const collisionMargin = Math.max(0, options.collisionMargin ?? 0.25);
  const traumaDecay = Math.max(0, options.traumaDecay ?? 1.8);
  const shakeMaxOffset = Math.max(0, options.shakeMaxOffset ?? 0.35);

  let yaw = options.yaw ?? 0;
  let pitch = clamp(options.pitch ?? 0.35, minPitch, maxPitch);
  let distance = clamp(options.distance ?? 8, minDistance, maxDistance);
  let effectiveDistance = distance;
  let trauma = 0;
  let shakeScale = clamp(options.shakeScale ?? 1, 0, 1);
  let shakeClock = 0;
  let disposed = false;

  const initTarget = options.initialTarget ?? { x: 0, y: 0, z: 0 };
  const desiredPivot = new Vector3(
    initTarget.x + targetOffset.x,
    initTarget.y + targetOffset.y,
    initTarget.z + targetOffset.z,
  );
  const currentLook = new Vector3().copyFrom(desiredPivot);
  const currentPos = new Vector3();
  const desiredPos = new Vector3();
  const appliedPos = new Vector3();

  const computeDesiredPos = (pivot: Vec3Like, out: Vector3): void => {
    const cosPitch = Math.cos(pitch);
    const dirX = Math.sin(yaw) * cosPitch;
    const dirY = Math.sin(pitch);
    const dirZ = Math.cos(yaw) * cosPitch;

    let armDist = distance;
    out.set(
      pivot.x + dirX * armDist,
      pivot.y + dirY * armDist,
      pivot.z + dirZ * armDist,
    );

    if (options.collisionPullback !== undefined) {
      const hitDist = options.collisionPullback(
        { x: pivot.x, y: pivot.y, z: pivot.z },
        { x: out.x, y: out.y, z: out.z },
        armDist,
      );
      if (
        typeof hitDist === 'number' &&
        Number.isFinite(hitDist) &&
        hitDist >= 0 &&
        hitDist < armDist
      ) {
        armDist = Math.max(0.15, hitDist - collisionMargin);
        out.set(
          pivot.x + dirX * armDist,
          pivot.y + dirY * armDist,
          pivot.z + dirZ * armDist,
        );
      }
    }

    effectiveDistance = armDist;
  };

  const applyCamera = (): void => {
    if (disposed) {
      return;
    }

    let sx = 0;
    let sy = 0;
    let sz = 0;
    if (trauma > 0 && shakeScale > 0) {
      const power = trauma * trauma * shakeScale * shakeMaxOffset;
      const t = shakeClock;
      sx = (Math.sin(t * 43.1) * 0.65 + Math.cos(t * 79.3) * 0.35) * power;
      sy = (Math.cos(t * 51.7) * 0.65 + Math.sin(t * 89.1) * 0.35) * power;
      sz = (Math.sin(t * 37.9 + 1.1) * 0.65 + Math.cos(t * 71.5) * 0.35) * power;
    }

    appliedPos.set(currentPos.x + sx, currentPos.y + sy, currentPos.z + sz);
    camera.position.set(appliedPos.x, appliedPos.y, appliedPos.z);
    camera.lookAt({ x: currentLook.x, y: currentLook.y, z: currentLook.z });
  };

  computeDesiredPos(desiredPivot, currentPos);
  applyCamera();

  return {
    camera,
    setTarget(target: Vec3Like): void {
      desiredPivot.set(
        target.x + targetOffset.x,
        target.y + targetOffset.y,
        target.z + targetOffset.z,
      );
    },
    setAngles(nextYaw: number, nextPitch: number): void {
      if (Number.isFinite(nextYaw)) {
        yaw = nextYaw;
      }
      if (Number.isFinite(nextPitch)) {
        pitch = clamp(nextPitch, minPitch, maxPitch);
      }
    },
    addAngles(deltaYaw: number, deltaPitch: number): void {
      if (Number.isFinite(deltaYaw)) {
        yaw += deltaYaw;
      }
      if (Number.isFinite(deltaPitch)) {
        pitch = clamp(pitch + deltaPitch, minPitch, maxPitch);
      }
    },
    setDistance(nextDistance: number): void {
      if (Number.isFinite(nextDistance)) {
        distance = clamp(nextDistance, minDistance, maxDistance);
      }
    },
    addTrauma(amount: number): void {
      if (!Number.isFinite(amount) || amount <= 0) {
        return;
      }
      trauma = clamp(trauma + amount, 0, 1);
      applyCamera();
    },
    setShakeScale(scale: number): void {
      if (!Number.isFinite(scale)) {
        return;
      }
      shakeScale = clamp(scale, 0, 1);
      applyCamera();
    },
    cutTo(target?: Vec3Like): void {
      if (target !== undefined) {
        desiredPivot.set(
          target.x + targetOffset.x,
          target.y + targetOffset.y,
          target.z + targetOffset.z,
        );
      }
      currentLook.copyFrom(desiredPivot);
      computeDesiredPos(desiredPivot, currentPos);
      applyCamera();
      if (typeof camera.resetHistory === 'function') {
        camera.resetHistory();
      }
    },
    update(dtSeconds: number): void {
      if (disposed || !Number.isFinite(dtSeconds) || dtSeconds <= 0) {
        return;
      }

      if (lookDamping <= 0 || !Number.isFinite(lookDamping)) {
        currentLook.copyFrom(desiredPivot);
      } else {
        const kLook = 1 - Math.exp(-lookDamping * dtSeconds);
        currentLook.x += (desiredPivot.x - currentLook.x) * kLook;
        currentLook.y += (desiredPivot.y - currentLook.y) * kLook;
        currentLook.z += (desiredPivot.z - currentLook.z) * kLook;
      }

      computeDesiredPos(currentLook, desiredPos);

      if (positionDamping <= 0 || !Number.isFinite(positionDamping)) {
        currentPos.copyFrom(desiredPos);
      } else {
        const kPos = 1 - Math.exp(-positionDamping * dtSeconds);
        currentPos.x += (desiredPos.x - currentPos.x) * kPos;
        currentPos.y += (desiredPos.y - currentPos.y) * kPos;
        currentPos.z += (desiredPos.z - currentPos.z) * kPos;
      }

      if (trauma > 0) {
        shakeClock += dtSeconds;
        trauma = Math.max(0, trauma - traumaDecay * dtSeconds);
      }

      applyCamera();
    },
    getState(): ChaseCamera3DState {
      return {
        yaw,
        pitch,
        distance,
        effectiveDistance,
        trauma,
        position: { x: appliedPos.x, y: appliedPos.y, z: appliedPos.z },
        lookTarget: { x: currentLook.x, y: currentLook.y, z: currentLook.z },
      };
    },
    dispose(): void {
      disposed = true;
    },
  };
}

/* -------------------------------------------------------------------------- */
/* Isometric / Top-Down Orthographic 3D Camera Rig                            */
/* -------------------------------------------------------------------------- */

export interface IsometricBoundsXZ {
  readonly minX: number;
  readonly maxX: number;
  readonly minZ: number;
  readonly maxZ: number;
}

export interface IsometricCamera3DOptions {
  readonly camera: Camera3D;
  /** Half-width of the orthographic view in world units at zoom = 1. Defaults to `12`. */
  readonly orthographicSize?: number;
  /** Initial zoom multiplier. Defaults to `1`. */
  readonly zoom?: number;
  /** Minimum zoom multiplier. Defaults to `0.4`. */
  readonly minZoom?: number;
  /** Maximum zoom multiplier. Defaults to `4`. */
  readonly maxZoom?: number;
  /** Horizontal yaw angle in radians. Defaults to `Math.PI / 4` (45° isometric diagonal). */
  readonly yaw?: number;
  /** Elevation pitch angle in radians. Defaults to `Math.atan(1 / Math.sqrt(2))` (~35.264° true isometric). */
  readonly pitch?: number;
  /** Distance along the view axis from focus target (kept large enough to avoid near-plane clipping). Defaults to `50`. */
  readonly distance?: number;
  /** Exponential pan/follow damping (1/s; `0` snaps). Defaults to `10`. */
  readonly damping?: number;
  /** Optional XZ clamping bounds for the focus target. */
  readonly bounds?: IsometricBoundsXZ | null;
  /** Initial focus target point on the ground plane. Defaults to `{ x: 0, y: 0, z: 0 }`. */
  readonly initialTarget?: Vec3Like;
}

export interface IsometricCamera3DHandle {
  readonly camera: Camera3D;
  /** Set focus target point (smoothly tracked during `update()`). */
  setTarget(target: Vec3Like): void;
  /** Pan the desired focus target in world XZ coordinates. */
  panBy(deltaX: number, deltaZ: number): void;
  /** Adjust orthographic zoom (clamped to `[minZoom, maxZoom]`). */
  setZoom(zoom: number): void;
  /** Update or clear XZ clamping bounds. */
  setBounds(bounds: IsometricBoundsXZ | null): void;
  /** Immediately snap to `target` and call `camera.resetHistory()`. */
  snapTo(target: Vec3Like): void;
  /** Advance damping and update `camera.position`, `camera.lookAt`, and `camera.zoom`. */
  update(dtSeconds: number): void;
  /** Read current focus target and zoom. */
  getState(): {
    readonly target: Vec3Like;
    readonly zoom: number;
    readonly yaw: number;
    readonly pitch: number;
  };
  dispose(): void;
}

const TRUE_ISOMETRIC_PITCH = Math.atan(1 / Math.sqrt(2));

/**
 * Create an ECS-safe orthographic isometric/strategy 3D camera rig (`autoUpdate: false`).
 *
 * Sets `camera.mode = 'orthographic'` and `camera.orthographicSize`, aiming along the
 * isometric diagonal with smooth damped pan/zoom and optional XZ world bounds.
 */
export function createIsometricCamera3D(
  options: IsometricCamera3DOptions,
): IsometricCamera3DHandle {
  const { camera } = options;
  const minZoom = Math.max(0.05, options.minZoom ?? 0.4);
  const maxZoom = Math.max(minZoom, options.maxZoom ?? 4);
  const yaw = options.yaw ?? Math.PI / 4;
  const pitch = clamp(
    options.pitch ?? TRUE_ISOMETRIC_PITCH,
    0.05,
    Math.PI * 0.5 - 0.02,
  );
  const distance = Math.max(1, options.distance ?? 50);
  const damping = options.damping ?? 10;

  let bounds: IsometricBoundsXZ | null = options.bounds ?? null;
  let zoom = clamp(options.zoom ?? 1, minZoom, maxZoom);
  let disposed = false;

  camera.mode = 'orthographic';
  camera.orthographicSize = Math.max(0.1, options.orthographicSize ?? 12);
  camera.zoom = zoom;

  const init = options.initialTarget ?? { x: 0, y: 0, z: 0 };
  const desiredTarget = new Vector3(init.x, init.y, init.z);
  const currentTarget = new Vector3(init.x, init.y, init.z);

  const clampTarget = (vec: Vector3): void => {
    if (bounds === null) {
      return;
    }
    vec.x = clamp(vec.x, bounds.minX, bounds.maxX);
    vec.z = clamp(vec.z, bounds.minZ, bounds.maxZ);
  };

  const cosPitch = Math.cos(pitch);
  const offsetX = Math.sin(yaw) * cosPitch * distance;
  const offsetY = Math.sin(pitch) * distance;
  const offsetZ = Math.cos(yaw) * cosPitch * distance;

  const applyCamera = (): void => {
    if (disposed) {
      return;
    }
    camera.zoom = zoom;
    camera.position.set(
      currentTarget.x + offsetX,
      currentTarget.y + offsetY,
      currentTarget.z + offsetZ,
    );
    camera.lookAt({ x: currentTarget.x, y: currentTarget.y, z: currentTarget.z });
  };

  clampTarget(desiredTarget);
  currentTarget.copyFrom(desiredTarget);
  applyCamera();

  return {
    camera,
    setTarget(target: Vec3Like): void {
      desiredTarget.set(target.x, target.y, target.z);
      clampTarget(desiredTarget);
    },
    panBy(deltaX: number, deltaZ: number): void {
      if (Number.isFinite(deltaX)) {
        desiredTarget.x += deltaX;
      }
      if (Number.isFinite(deltaZ)) {
        desiredTarget.z += deltaZ;
      }
      clampTarget(desiredTarget);
    },
    setZoom(nextZoom: number): void {
      if (!Number.isFinite(nextZoom) || nextZoom <= 0) {
        return;
      }
      zoom = clamp(nextZoom, minZoom, maxZoom);
      applyCamera();
    },
    setBounds(nextBounds: IsometricBoundsXZ | null): void {
      bounds = nextBounds;
      clampTarget(desiredTarget);
      clampTarget(currentTarget);
      applyCamera();
    },
    snapTo(target: Vec3Like): void {
      desiredTarget.set(target.x, target.y, target.z);
      clampTarget(desiredTarget);
      currentTarget.copyFrom(desiredTarget);
      applyCamera();
      if (typeof camera.resetHistory === 'function') {
        camera.resetHistory();
      }
    },
    update(dtSeconds: number): void {
      if (disposed || !Number.isFinite(dtSeconds) || dtSeconds <= 0) {
        return;
      }
      if (damping <= 0 || !Number.isFinite(damping)) {
        currentTarget.copyFrom(desiredTarget);
      } else {
        const k = 1 - Math.exp(-damping * dtSeconds);
        currentTarget.x += (desiredTarget.x - currentTarget.x) * k;
        currentTarget.y += (desiredTarget.y - currentTarget.y) * k;
        currentTarget.z += (desiredTarget.z - currentTarget.z) * k;
      }
      applyCamera();
    },
    getState() {
      return {
        target: { x: currentTarget.x, y: currentTarget.y, z: currentTarget.z },
        zoom,
        yaw,
        pitch,
      };
    },
    dispose(): void {
      disposed = true;
    },
  };
}

/**
 * Unproject a 2D global screen/pointer coordinate into a normalized world-space `Ray`
 * through `view3d.screenToRay(screenPoint, out)`.
 */
export function unprojectPointerToRay3(
  view: Pick<View3D, 'screenToRay'>,
  screenPoint: Vec2Like,
  out: Ray = new Ray(),
): Ray {
  const ray = view.screenToRay({ x: screenPoint.x, y: screenPoint.y }, out);
  const mag = Math.hypot(ray.direction.x, ray.direction.y, ray.direction.z);
  if (mag > 1e-8 && Math.abs(mag - 1) > 1e-6) {
    ray.direction.x /= mag;
    ray.direction.y /= mag;
    ray.direction.z /= mag;
  }
  return ray;
}
