import * as Descriptor from '@typeonce/ritmo/Descriptor';
import * as Schema from '@typeonce/ritmo/Schema';

import type { Transform2DData, Transform3DData } from '../shared/types';
import { transform2DSchema, transform3DSchema } from './zod';

/** Validated 2D transform component descriptor (`"${Prefix}/Transform2D"`). */
export type Transform2DComponentDescriptor<Prefix extends string = 'Brought'> =
  Descriptor.ConstructedDescriptor<
    'component',
    `${Prefix}/Transform2D`,
    Transform2DData,
    Transform2DData,
    Descriptor.SchemaIssues
  >;

/** Validated previous-tick 2D transform component descriptor (`"${Prefix}/PreviousTransform2D"`). */
export type PreviousTransform2DComponentDescriptor<
  Prefix extends string = 'Brought',
> = Descriptor.ConstructedDescriptor<
  'component',
  `${Prefix}/PreviousTransform2D`,
  Transform2DData,
  Transform2DData,
  Descriptor.SchemaIssues
>;

/** Schema definition returned by {@link createTransform2DFragment}. */
export type Transform2DSchemaDefinition<Prefix extends string = 'Brought'> =
  Schema.SchemaDefinition<{
    readonly Transform2D: Transform2DComponentDescriptor<Prefix>;
    readonly PreviousTransform2D: PreviousTransform2DComponentDescriptor<Prefix>;
  }>;

/**
 * Fragment handle returned by {@link createTransform2DFragment}.
 *
 * Implements `SchemaDefinition` directly so it can be passed straight to
 * `Schema.bind(t2d, ..., Root)` OR destructured as `{ fragment, Transform, PreviousTransform }`.
 */
export interface Transform2DFragment<Prefix extends string = 'Brought'>
  extends Transform2DSchemaDefinition<Prefix> {
  readonly fragment: Transform2DSchemaDefinition<Prefix>;
  readonly Transform: Transform2DComponentDescriptor<Prefix>;
  readonly PreviousTransform: PreviousTransform2DComponentDescriptor<Prefix>;
  readonly Transform2D: Transform2DComponentDescriptor<Prefix>;
  readonly PreviousTransform2D: PreviousTransform2DComponentDescriptor<Prefix>;
}

/**
 * Reusable 2D transform fragment containing validated `Transform` and
 * `PreviousTransform` components for smooth `RenderSync.interpolate` blending.
 *
 * Uses distinct schema component keys (`Transform2D`, `PreviousTransform2D`)
 * so 2D and 3D transform fragments can be bound together in the same mixed
 * 2D+3D game without key or descriptor name collisions, while also exposing
 * `.Transform`, `.PreviousTransform`, and `.fragment` directly.
 */
export function createTransform2DFragment<
  const Prefix extends string = 'Brought',
>(prefix?: Prefix): Descriptor.Named<Prefix, Transform2DFragment<Prefix>> {
  const ns = prefix ?? 'Brought';
  const Transform2D = Descriptor.ConstructedComponent(transform2DSchema)(
    `${ns}/Transform2D` as 'Brought/Transform2D',
  ) as unknown as Transform2DComponentDescriptor<Prefix>;
  const PreviousTransform2D = Descriptor.ConstructedComponent(
    transform2DSchema,
  )(
    `${ns}/PreviousTransform2D` as 'Brought/PreviousTransform2D',
  ) as unknown as PreviousTransform2DComponentDescriptor<Prefix>;

  const fragment = Schema.fragment({
    components: {
      Transform2D: Transform2D as unknown as Descriptor.ConstructedDescriptor<
        'component',
        'Brought/Transform2D',
        Transform2DData,
        Transform2DData,
        Descriptor.SchemaIssues
      >,
      PreviousTransform2D:
        PreviousTransform2D as unknown as Descriptor.ConstructedDescriptor<
          'component',
          'Brought/PreviousTransform2D',
          Transform2DData,
          Transform2DData,
          Descriptor.SchemaIssues
        >,
    },
  }) as unknown as Transform2DSchemaDefinition<Prefix>;

  const result: Transform2DFragment<Prefix> = {
    ...fragment,
    fragment,
    Transform: Transform2D,
    PreviousTransform: PreviousTransform2D,
    Transform2D,
    PreviousTransform2D,
  };

  return result as Descriptor.Named<Prefix, Transform2DFragment<Prefix>>;
}

/** Validated 3D transform component descriptor (`"${Prefix}/Transform3D"`). */
export type Transform3DComponentDescriptor<Prefix extends string = 'Brought'> =
  Descriptor.ConstructedDescriptor<
    'component',
    `${Prefix}/Transform3D`,
    Transform3DData,
    Transform3DData,
    Descriptor.SchemaIssues
  >;

/** Validated previous-tick 3D transform component descriptor (`"${Prefix}/PreviousTransform3D"`). */
export type PreviousTransform3DComponentDescriptor<
  Prefix extends string = 'Brought',
> = Descriptor.ConstructedDescriptor<
  'component',
  `${Prefix}/PreviousTransform3D`,
  Transform3DData,
  Transform3DData,
  Descriptor.SchemaIssues
>;

/** Schema definition returned by {@link createTransform3DFragment}. */
export type Transform3DSchemaDefinition<Prefix extends string = 'Brought'> =
  Schema.SchemaDefinition<{
    readonly Transform3D: Transform3DComponentDescriptor<Prefix>;
    readonly PreviousTransform3D: PreviousTransform3DComponentDescriptor<Prefix>;
  }>;

/**
 * Fragment handle returned by {@link createTransform3DFragment}.
 *
 * Implements `SchemaDefinition` directly so it can be passed straight to
 * `Schema.bind(t3d, ..., Root)` OR destructured as `{ fragment, Transform, PreviousTransform }`.
 */
export interface Transform3DFragment<Prefix extends string = 'Brought'>
  extends Transform3DSchemaDefinition<Prefix> {
  readonly fragment: Transform3DSchemaDefinition<Prefix>;
  readonly Transform: Transform3DComponentDescriptor<Prefix>;
  readonly PreviousTransform: PreviousTransform3DComponentDescriptor<Prefix>;
  readonly Transform3D: Transform3DComponentDescriptor<Prefix>;
  readonly PreviousTransform3D: PreviousTransform3DComponentDescriptor<Prefix>;
}

/**
 * Reusable 3D transform fragment containing validated `Transform` and
 * `PreviousTransform` quaternion-based components for smooth
 * `RenderSync.interpolate` blending with `transform3DLerp`.
 *
 * Uses distinct schema component keys (`Transform3D`, `PreviousTransform3D`)
 * so 2D and 3D transform fragments can be bound together in the same mixed
 * 2D+3D game without key or descriptor name collisions, while also exposing
 * `.Transform`, `.PreviousTransform`, and `.fragment` directly.
 */
export function createTransform3DFragment<
  const Prefix extends string = 'Brought',
>(prefix?: Prefix): Descriptor.Named<Prefix, Transform3DFragment<Prefix>> {
  const ns = prefix ?? 'Brought';
  const Transform3D = Descriptor.ConstructedComponent(transform3DSchema)(
    `${ns}/Transform3D` as 'Brought/Transform3D',
  ) as unknown as Transform3DComponentDescriptor<Prefix>;
  const PreviousTransform3D = Descriptor.ConstructedComponent(
    transform3DSchema,
  )(
    `${ns}/PreviousTransform3D` as 'Brought/PreviousTransform3D',
  ) as unknown as PreviousTransform3DComponentDescriptor<Prefix>;

  const fragment = Schema.fragment({
    components: {
      Transform3D: Transform3D as unknown as Descriptor.ConstructedDescriptor<
        'component',
        'Brought/Transform3D',
        Transform3DData,
        Transform3DData,
        Descriptor.SchemaIssues
      >,
      PreviousTransform3D:
        PreviousTransform3D as unknown as Descriptor.ConstructedDescriptor<
          'component',
          'Brought/PreviousTransform3D',
          Transform3DData,
          Transform3DData,
          Descriptor.SchemaIssues
        >,
    },
  }) as unknown as Transform3DSchemaDefinition<Prefix>;

  const result: Transform3DFragment<Prefix> = {
    ...fragment,
    fragment,
    Transform: Transform3D,
    PreviousTransform: PreviousTransform3D,
    Transform3D,
    PreviousTransform3D,
  };

  return result as Descriptor.Named<Prefix, Transform3DFragment<Prefix>>;
}
