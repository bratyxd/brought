import * as Clock from '@typeonce/ritmo/Clock';
import type { Descriptor, StandardSchema } from '@typeonce/ritmo/Descriptor';
import * as Entity from '@typeonce/ritmo/Entity';
import * as Random from '@typeonce/ritmo/Random';
import type { RootToken } from '@typeonce/ritmo/Schema';
import { z } from 'zod';

/**
 * Canonical deterministic easing curve names shared by {@link easeKindSchema}
 * and `ease()` / `TickTween` in `brought/core`.
 */
export const EASE_KINDS = [
  'linear',
  'inQuad',
  'outQuad',
  'inOutQuad',
  'inCubic',
  'outCubic',
  'inOutCubic',
  'inQuart',
  'outQuart',
  'inOutQuart',
  'inSine',
  'outSine',
  'inOutSine',
  'inExpo',
  'outExpo',
  'inOutExpo',
  'inBack',
  'outBack',
  'inOutBack',
  'inElastic',
  'outElastic',
  'inOutElastic',
  'inBounce',
  'outBounce',
  'inOutBounce',
] as const;

/** Supported deterministic easing curve identifier. */
export type EaseKind = (typeof EASE_KINDS)[number];

/**
 * A Zod 4 schema wrapped as a Ritmo codec with `"~encode"`, enabling
 * `Snapshot.save(runtime)` to encode transformed values (such as `Date`,
 * `Map`, or branded domain objects) back to JSON-safe plain data.
 */
export interface ZodRitmoCodec<Z extends z.ZodType> {
  readonly '~standard': Z['~standard'];
  readonly '~encode': StandardSchema<z.output<Z>, z.input<Z>>;
}

/**
 * Wraps a Zod 4 schema (typically built with `z.codec(...)`) as a Ritmo codec:
 * decodes saved JSON with `schema` and encodes runtime values back with Zod's
 * own `safeEncode`.
 */
export const codec = <Z extends z.ZodType>(schema: Z): ZodRitmoCodec<Z> => {
  const encode: StandardSchema<z.output<Z>, z.input<Z>> = {
    '~standard': {
      version: 1,
      vendor: 'zod',
      validate: (value) => {
        const encoded = schema.safeEncode(value as z.output<Z>);
        return encoded.success
          ? { value: encoded.data }
          : { issues: encoded.error.issues };
      },
    },
  };
  return { '~standard': schema['~standard'], '~encode': encode };
};

/** Prebuilt Zod 4 schema for a finite 2D vector (`Vec2Like`). */
export const vec2Schema = z.object({
  x: z.number(),
  y: z.number(),
});

/** Prebuilt Zod 4 schema for a finite 3D vector (`Vec3Like`). */
export const vec3Schema = z.object({
  x: z.number(),
  y: z.number(),
  z: z.number(),
});

/** Prebuilt Zod 4 schema for a finite quaternion (`QuatLike`). */
export const quatSchema = z.object({
  x: z.number(),
  y: z.number(),
  z: z.number(),
  w: z.number(),
});

/** Prebuilt Zod 4 schema for a unit-length quaternion (`|q| ≈ 1`). */
export const unitQuatSchema = quatSchema.refine(
  (q) => {
    const lenSq = q.x * q.x + q.y * q.y + q.z * q.z + q.w * q.w;
    return Math.abs(lenSq - 1) <= 1e-3;
  },
  { message: 'Quaternion must have unit length' },
);

/** Prebuilt Zod 4 schema for a serializable 2D transform (`Transform2DData`). */
export const transform2DSchema = z.object({
  x: z.number(),
  y: z.number(),
  rotation: z.number(),
  scaleX: z.number(),
  scaleY: z.number(),
});

/** Prebuilt Zod 4 schema for a serializable 3D transform (`Transform3DData`). */
export const transform3DSchema = z.object({
  position: vec3Schema,
  rotation: quatSchema,
  scale: vec3Schema,
});

/** Prebuilt Zod 4 schema for a Ritmo `Scalar.Spring` state (`{ value, velocity }`). */
export const springSchema = z.object({
  value: z.number(),
  velocity: z.number(),
});

/** Prebuilt Zod 4 schema for a Ritmo `Scalar.SpringSpec` (`{ frequencyHz, dampingRatio }`). */
export const springSpecSchema = z.object({
  frequencyHz: z.number().positive(),
  dampingRatio: z.number().min(0),
});

/** Prebuilt Zod 4 schema for a deterministic 3D vector spring (`Vec3Spring`). */
export const vec3SpringSchema = z.object({
  value: vec3Schema,
  velocity: vec3Schema,
});

/** Prebuilt Zod 4 schema for a deterministic quaternion spring (`QuatSpring`). */
export const quatSpringSchema = z.object({
  value: unitQuatSchema,
  angularVelocity: vec3Schema,
});

/** Prebuilt Zod 4 schema for a Ritmo `Box2` (`minX <= maxX`, `minY <= maxY`). */
export const box2Schema = z
  .object({
    minX: z.number(),
    minY: z.number(),
    maxX: z.number(),
    maxY: z.number(),
  })
  .refine((b) => b.minX <= b.maxX && b.minY <= b.maxY, {
    message: 'Box2 min coordinates must be <= max coordinates',
  });

/** Prebuilt Zod 4 schema for a 3D axis-aligned {@link Box3} (`min <= max` per axis). */
export const box3Schema = z
  .object({
    min: vec3Schema,
    max: vec3Schema,
  })
  .refine(
    (b) =>
      b.min.x <= b.max.x && b.min.y <= b.max.y && b.min.z <= b.max.z,
    { message: 'Box3 min coordinates must be <= max coordinates' },
  );

/** Prebuilt Zod 4 schema for a 3D bounding {@link Sphere} (`radius >= 0`). */
export const sphereSchema = z.object({
  center: vec3Schema,
  radius: z.number().min(0),
});

/** Prebuilt Zod 4 schema for a Ritmo `Segment2` (`{ ax, ay, bx, by }`). */
export const segment2Schema = z.object({
  ax: z.number(),
  ay: z.number(),
  bx: z.number(),
  by: z.number(),
});

/** Prebuilt Zod 4 schema for a 3D {@link Ray3} with a non-zero direction vector. */
export const ray3Schema = z
  .object({
    origin: vec3Schema,
    direction: vec3Schema,
  })
  .refine(
    (r) =>
      r.direction.x * r.direction.x +
        r.direction.y * r.direction.y +
        r.direction.z * r.direction.z >
      0,
    { message: 'Ray3 direction must be non-zero' },
  );

/** Prebuilt Zod 4 schema for a 3D {@link Plane} (`dot(normal, p) + constant = 0`) with non-zero normal. */
export const planeSchema = z
  .object({
    normal: vec3Schema,
    constant: z.number(),
  })
  .refine(
    (p) =>
      p.normal.x * p.normal.x +
        p.normal.y * p.normal.y +
        p.normal.z * p.normal.z >
      0,
    { message: 'Plane normal must be non-zero' },
  );

/** Prebuilt Zod 4 schema for deterministic easing curve identifiers ({@link EaseKind}). */
export const easeKindSchema = z.enum(EASE_KINDS);

/**
 * Builds a Zod 4 schema validating a Ritmo `Clock.Deadline<Hz>` for `step`
 * while preserving the integer wire type and `"ritmo/Clock.Deadline"` metadata
 * required for save-schema fingerprinting.
 */
export const deadlineSchema = <Hz extends number>(step: Clock.Step<Hz>) =>
  z
    .int()
    .min(0)
    .refine(Clock.isDeadline(step))
    .meta({ description: 'ritmo/Clock.Deadline' });

/**
 * Builds a Zod 4 schema validating an `ActionBuffer<Hz>` (`Clock.Deadline`-backed).
 */
export const actionBufferSchema = <Hz extends number>(step: Clock.Step<Hz>) =>
  z.object({
    expiresAt: deadlineSchema(step).nullable(),
  });

/**
 * Builds a Zod 4 schema validating a `CoyoteWindow<Hz>` (`Clock.Deadline`-backed).
 */
export const coyoteWindowSchema = <Hz extends number>(step: Clock.Step<Hz>) =>
  z.object({
    expiresAt: deadlineSchema(step).nullable(),
  });

/**
 * Prebuilt Zod 4 schema validating a tick-indexed `TickTween` (zero float timers).
 */
export const tickTweenSchema = z.object({
  startStep: z.int().min(0),
  durationSteps: z.int().min(1),
  from: z.number(),
  to: z.number(),
  ease: easeKindSchema,
});

/**
 * Builds a Zod 4 schema validating a stored Ritmo `Entity.Handle<Root, Intent>`
 * while preserving the positive integer wire type and `"ritmo/Entity.Handle"`
 * metadata required for save-schema fingerprinting.
 */
export const entityHandleSchema = <
  Root extends RootToken,
  const Intent extends Descriptor<'component', string, any> | undefined = undefined,
>(
  root: Root,
  intent?: Intent,
) =>
  z
    .int()
    .min(1)
    .refine(Entity.isHandle(root, intent))
    .meta({ description: 'ritmo/Entity.Handle' });

/**
 * Prebuilt Zod 4 schema validating a Ritmo `Random.State` field embedded
 * inside a component or resource object. (For a standalone random resource,
 * pass `Random.codec` directly to `Descriptor.ConstructedResource`.)
 */
export const randomStateSchema = z
  .int()
  .min(0)
  .max(0xffffffff)
  .refine(Random.is)
  .meta({ description: 'ritmo/Random.State' });
