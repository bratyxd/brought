import * as Clock from '@typeonce/ritmo/Clock';
import type { Descriptor, StandardSchema } from '@typeonce/ritmo/Descriptor';
import * as Entity from '@typeonce/ritmo/Entity';
import * as Random from '@typeonce/ritmo/Random';
import type { RootToken } from '@typeonce/ritmo/Schema';
import { z } from 'zod';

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

/** Prebuilt Zod 4 schema for a unit quaternion (`QuatLike`). */
export const quatSchema = z.object({
  x: z.number(),
  y: z.number(),
  z: z.number(),
  w: z.number(),
});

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
