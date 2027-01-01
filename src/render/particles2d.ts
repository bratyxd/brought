import {
  Particle,
  ParticleContainer,
  Rectangle,
  Texture,
} from 'pixi.js';
import type { Vec2Like } from '../shared/types';

/**
 * Scalar range accepting either a constant number or `[min, max]` interval.
 */
export type RangeValue = number | readonly [number, number];

/**
 * Options for {@link createParticleEmitter2D}.
 */
export interface ParticleEmitter2DOptions {
  /** Shared particle texture (NEVER destroyed on emitter disposal). Defaults to `Texture.WHITE`. */
  readonly texture?: Texture;
  /** Maximum pooled particles allocated up front. Defaults to `256`. */
  readonly maxParticles?: number;
  /** Initial emitter origin in parent space. Defaults to `{ x: 0, y: 0 }`. */
  readonly position?: Vec2Like;
  /** Optional circular spawn radius around `position`. Defaults to `0`. */
  readonly emitRadius?: number;
  /** Continuous emission rate in particles per second (`0` for burst-only). Defaults to `0`. */
  readonly rate?: number;
  /** Whether continuous emission starts enabled. Defaults to `rate > 0`. */
  readonly emitting?: boolean;
  /** Particle lifetime in seconds. Defaults to `[0.4, 0.9]`. */
  readonly lifetime?: RangeValue;
  /** Initial emission speed in pixels per second. Defaults to `[60, 160]`. */
  readonly speed?: RangeValue;
  /** Initial emission angle in radians. Defaults to `[0, Math.PI * 2]`. */
  readonly angle?: RangeValue;
  /** Constant acceleration in pixels/s². Defaults to `{ x: 0, y: 0 }`. */
  readonly gravity?: Vec2Like;
  /** Exponential velocity damping factor (1/s). Defaults to `0`. */
  readonly drag?: number;
  /** Starting scale multiplier. Defaults to `1`. */
  readonly scaleStart?: RangeValue;
  /** Ending scale multiplier at end of life. Defaults to `0.1`. */
  readonly scaleEnd?: RangeValue;
  /** Starting alpha in `[0, 1]`. Defaults to `1`. */
  readonly alphaStart?: number;
  /** Ending alpha in `[0, 1]`. Defaults to `0`. */
  readonly alphaEnd?: number;
  /** Starting 24-bit RGB hex color (`0xRRGGBB`). Defaults to `0xffffff`. */
  readonly colorStart?: number;
  /** Ending 24-bit RGB hex color (`0xRRGGBB`). Defaults to `colorStart`. */
  readonly colorEnd?: number;
  /** Initial particle rotation in radians. Defaults to `0`. */
  readonly rotation?: RangeValue;
  /** Angular velocity in radians/s. Defaults to `0`. */
  readonly rotationSpeed?: RangeValue;
  /** Particle anchor X/Y in `[0, 1]`. Defaults to `0.5`. */
  readonly anchor?: number;
  /**
   * Explicit `boundsArea` applied to the underlying `ParticleContainer` so PixiJS
   * culling and filters never silently skip it. Defaults to a generous centered rect.
   */
  readonly boundsArea?: Rectangle;
  /** Optional custom PRNG returning `[0, 1)` for deterministic view VFX tests. */
  readonly random?: () => number;
  /** Initial seed for the internal view PRNG when `random` is omitted. Defaults to `1337`. */
  readonly seed?: number;
}

/**
 * Per-burst spawn overrides for {@link ParticleEmitter2DHandle.burst}.
 */
export interface ParticleBurst2DOverrides {
  readonly x?: number;
  readonly y?: number;
  readonly speed?: RangeValue;
  readonly angle?: RangeValue;
  readonly colorStart?: number;
  readonly colorEnd?: number;
}

/**
 * Pooled PixiJS v8 `ParticleContainer` emitter (`autoUpdate: false`, zero `Ticker.shared`).
 */
export interface ParticleEmitter2DHandle {
  readonly container: ParticleContainer<Particle>;
  /** Number of currently living particles. */
  readonly activeCount: number;
  /** Total pooled capacity. */
  readonly capacity: number;
  /** Current continuous emission state. */
  emitting: boolean;
  /** Continuous emission rate in particles per second. */
  rate: number;
  /** Move the emitter spawn origin. */
  setPosition(x: number, y: number): void;
  /** Enable continuous emission. */
  start(): void;
  /** Stop continuous emission (living particles continue until they expire). */
  stop(): void;
  /** Spawn `count` particles immediately from the pool. Returns how many spawned. */
  burst(count: number, overrides?: ParticleBurst2DOverrides): number;
  /** Step particle physics, over-life curves, and continuous spawning by `dtSeconds`. */
  update(dtSeconds: number): void;
  /** Immediately deactivate all living particles without reallocating the pool. */
  clear(): void;
  /** Detach and destroy the `ParticleContainer` WITHOUT destroying the shared texture. */
  dispose(): void;
}

interface PooledParticleSlot {
  readonly particle: Particle;
  active: boolean;
  age: number;
  lifetime: number;
  vx: number;
  vy: number;
  scaleStart: number;
  scaleEnd: number;
  alphaStart: number;
  alphaEnd: number;
  rotationSpeed: number;
  r0: number;
  g0: number;
  b0: number;
  r1: number;
  g1: number;
  b1: number;
}

function createViewRng(seed: number): () => number {
  let state = (seed | 0) || 1337;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 4294967296;
  };
}

function sampleRange(range: RangeValue, rng: () => number): number {
  if (typeof range === 'number') {
    return range;
  }
  const [min, max] = range;
  return min + (max - min) * rng();
}

function unpackRgb(hex: number): readonly [number, number, number] {
  const clamped = Math.max(0, Math.min(0xffffff, Math.floor(hex)));
  return [(clamped >>> 16) & 0xff, (clamped >>> 8) & 0xff, clamped & 0xff];
}

function packRgb(r: number, g: number, b: number): number {
  const ri = Math.max(0, Math.min(255, Math.round(r)));
  const gi = Math.max(0, Math.min(255, Math.round(g)));
  const bi = Math.max(0, Math.min(255, Math.round(b)));
  return (ri << 16) | (gi << 8) | bi;
}

/**
 * Create a pooled 2D particle emitter backed by PixiJS v8's `ParticleContainer<Particle>`.
 *
 * - Pre-allocates the pool once and recycles expired slots in place (zero per-frame
 *   `addParticle`/`removeParticle` GPU re-upload churn).
 * - Automatically enables required `dynamicProperties` (`position`, `color`, `vertex`, `rotation`)
 *   and sets a non-empty `boundsArea` so Pixi culling and filters work reliably.
 * - Strictly driven by explicit `update(dtSeconds)` (`autoUpdate: false`, zero `Ticker.shared`).
 * - Safe disposal (`texture: false, textureSource: false`) never destroys shared atlas textures.
 */
export function createParticleEmitter2D(
  options: ParticleEmitter2DOptions = {},
): ParticleEmitter2DHandle {
  const texture = options.texture ?? Texture.WHITE;
  const maxParticles = Math.max(1, Math.floor(options.maxParticles ?? 256));
  const anchor = options.anchor ?? 0.5;
  const emitRadius = Math.max(0, options.emitRadius ?? 0);
  const lifetimeOpt: RangeValue = options.lifetime ?? [0.4, 0.9];
  const speedOpt: RangeValue = options.speed ?? [60, 160];
  const angleOpt: RangeValue = options.angle ?? [0, Math.PI * 2];
  const gravity: Vec2Like = options.gravity ?? { x: 0, y: 0 };
  const drag = Math.max(0, options.drag ?? 0);
  const scaleStartOpt: RangeValue = options.scaleStart ?? 1;
  const scaleEndOpt: RangeValue = options.scaleEnd ?? 0.1;
  const alphaStart = options.alphaStart ?? 1;
  const alphaEnd = options.alphaEnd ?? 0;
  const colorStart = options.colorStart ?? 0xffffff;
  const colorEnd = options.colorEnd ?? colorStart;
  const rotationOpt: RangeValue = options.rotation ?? 0;
  const rotationSpeedOpt: RangeValue = options.rotationSpeed ?? 0;
  const rng = options.random ?? createViewRng(options.seed ?? 1337);

  let emitX = options.position?.x ?? 0;
  let emitY = options.position?.y ?? 0;
  let rate = Math.max(0, options.rate ?? 0);
  let emitting = options.emitting ?? rate > 0;
  let emitAccumulator = 0;
  let activeCount = 0;
  let disposed = false;

  const hasRotationAnim =
    typeof rotationSpeedOpt === 'number'
      ? rotationSpeedOpt !== 0
      : rotationSpeedOpt[0] !== 0 || rotationSpeedOpt[1] !== 0;
  const hasScaleAnim =
    typeof scaleStartOpt !== 'number' ||
    typeof scaleEndOpt !== 'number' ||
    scaleStartOpt !== scaleEndOpt;

  const boundsArea =
    options.boundsArea ?? new Rectangle(-10000, -10000, 20000, 20000);

  const container = new ParticleContainer<Particle>({
    texture,
    boundsArea,
    dynamicProperties: {
      position: true,
      color: true,
      vertex: hasScaleAnim || true,
      rotation: hasRotationAnim || rotationOpt !== 0,
      uvs: false,
    },
  });

  const slots: PooledParticleSlot[] = [];
  const freeIndices: number[] = [];
  const initialParticles: Particle[] = [];

  for (let i = 0; i < maxParticles; i++) {
    const particle = new Particle({
      texture,
      x: 0,
      y: 0,
      scaleX: 0,
      scaleY: 0,
      anchorX: anchor,
      anchorY: anchor,
      alpha: 0,
      tint: colorStart,
    });
    initialParticles.push(particle);
    slots.push({
      particle,
      active: false,
      age: 0,
      lifetime: 1,
      vx: 0,
      vy: 0,
      scaleStart: 1,
      scaleEnd: 0,
      alphaStart: 1,
      alphaEnd: 0,
      rotationSpeed: 0,
      r0: 255,
      g0: 255,
      b0: 255,
      r1: 255,
      g1: 255,
      b1: 255,
    });
    freeIndices.push(maxParticles - 1 - i);
  }

  // Add in chunks to stay safe against huge spread argument counts.
  const CHUNK = 4096;
  for (let i = 0; i < initialParticles.length; i += CHUNK) {
    container.addParticle(...initialParticles.slice(i, i + CHUNK));
  }

  const spawnOne = (overrides?: ParticleBurst2DOverrides): boolean => {
    const idx = freeIndices.pop();
    if (idx === undefined) {
      return false;
    }

    const slot = slots[idx]!;
    const life = Math.max(0.001, sampleRange(lifetimeOpt, rng));
    const speed = sampleRange(overrides?.speed ?? speedOpt, rng);
    const angle = sampleRange(overrides?.angle ?? angleOpt, rng);
    const scaleS = sampleRange(scaleStartOpt, rng);
    const scaleE = sampleRange(scaleEndOpt, rng);
    const rotStart = sampleRange(rotationOpt, rng);
    const rotSpeed = sampleRange(rotationSpeedOpt, rng);
    const [r0, g0, b0] = unpackRgb(overrides?.colorStart ?? colorStart);
    const [r1, g1, b1] = unpackRgb(overrides?.colorEnd ?? colorEnd);

    let px = overrides?.x ?? emitX;
    let py = overrides?.y ?? emitY;
    if (emitRadius > 0) {
      const a = rng() * Math.PI * 2;
      const rad = Math.sqrt(rng()) * emitRadius;
      px += Math.cos(a) * rad;
      py += Math.sin(a) * rad;
    }

    slot.active = true;
    slot.age = 0;
    slot.lifetime = life;
    slot.vx = Math.cos(angle) * speed;
    slot.vy = Math.sin(angle) * speed;
    slot.scaleStart = scaleS;
    slot.scaleEnd = scaleE;
    slot.alphaStart = alphaStart;
    slot.alphaEnd = alphaEnd;
    slot.rotationSpeed = rotSpeed;
    slot.r0 = r0;
    slot.g0 = g0;
    slot.b0 = b0;
    slot.r1 = r1;
    slot.g1 = g1;
    slot.b1 = b1;

    slot.particle.x = px;
    slot.particle.y = py;
    slot.particle.scaleX = scaleS;
    slot.particle.scaleY = scaleS;
    slot.particle.rotation = rotStart;
    slot.particle.alpha = alphaStart;
    slot.particle.tint = packRgb(r0, g0, b0);

    activeCount += 1;
    return true;
  };

  const deactivateSlot = (idx: number, slot: PooledParticleSlot): void => {
    slot.active = false;
    slot.particle.alpha = 0;
    slot.particle.scaleX = 0;
    slot.particle.scaleY = 0;
    freeIndices.push(idx);
    activeCount -= 1;
  };

  return {
    container,
    get activeCount(): number {
      return activeCount;
    },
    get capacity(): number {
      return maxParticles;
    },
    get emitting(): boolean {
      return emitting;
    },
    set emitting(value: boolean) {
      emitting = Boolean(value);
    },
    get rate(): number {
      return rate;
    },
    set rate(value: number) {
      if (Number.isFinite(value)) {
        rate = Math.max(0, value);
      }
    },
    setPosition(x: number, y: number): void {
      emitX = x;
      emitY = y;
    },
    start(): void {
      emitting = true;
    },
    stop(): void {
      emitting = false;
    },
    burst(count: number, overrides?: ParticleBurst2DOverrides): number {
      if (disposed || !Number.isFinite(count) || count <= 0) {
        return 0;
      }
      const targetCount = Math.floor(count);
      let spawned = 0;
      for (let i = 0; i < targetCount; i++) {
        if (!spawnOne(overrides)) {
          break;
        }
        spawned += 1;
      }
      return spawned;
    },
    update(dtSeconds: number): void {
      if (disposed || !Number.isFinite(dtSeconds) || dtSeconds <= 0) {
        return;
      }

      if (emitting && rate > 0) {
        emitAccumulator += rate * dtSeconds;
        const toSpawn = Math.floor(emitAccumulator);
        if (toSpawn > 0) {
          emitAccumulator -= toSpawn;
          for (let i = 0; i < toSpawn; i++) {
            if (!spawnOne()) {
              break;
            }
          }
        }
      }

      if (activeCount === 0) {
        return;
      }

      const dampingFactor = drag > 0 ? Math.exp(-drag * dtSeconds) : 1;

      for (let i = 0; i < maxParticles; i++) {
        const slot = slots[i]!;
        if (!slot.active) {
          continue;
        }

        slot.age += dtSeconds;
        if (slot.age >= slot.lifetime) {
          deactivateSlot(i, slot);
          continue;
        }

        slot.vx = (slot.vx + gravity.x * dtSeconds) * dampingFactor;
        slot.vy = (slot.vy + gravity.y * dtSeconds) * dampingFactor;

        const p = slot.particle;
        p.x += slot.vx * dtSeconds;
        p.y += slot.vy * dtSeconds;
        if (slot.rotationSpeed !== 0) {
          p.rotation += slot.rotationSpeed * dtSeconds;
        }

        const t = slot.age / slot.lifetime;
        const scale = slot.scaleStart + (slot.scaleEnd - slot.scaleStart) * t;
        p.scaleX = scale;
        p.scaleY = scale;
        p.alpha = slot.alphaStart + (slot.alphaEnd - slot.alphaStart) * t;
        p.tint = packRgb(
          slot.r0 + (slot.r1 - slot.r0) * t,
          slot.g0 + (slot.g1 - slot.g0) * t,
          slot.b0 + (slot.b1 - slot.b0) * t,
        );
      }
    },
    clear(): void {
      for (let i = 0; i < maxParticles; i++) {
        const slot = slots[i]!;
        if (slot.active) {
          deactivateSlot(i, slot);
        }
      }
      emitAccumulator = 0;
    },
    dispose(): void {
      if (disposed) {
        return;
      }
      disposed = true;
      emitting = false;
      activeCount = 0;
      freeIndices.length = 0;
      container.removeFromParent();
      if (!container.destroyed) {
        container.destroy({
          children: true,
          texture: false,
          textureSource: false,
        });
      }
    },
  };
}
