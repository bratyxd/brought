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

/** Validated local-space 2D transform component descriptor (`"${Prefix}/LocalTransform2D"`). */
export type LocalTransform2DComponentDescriptor<
  Prefix extends string = 'Brought',
> = Descriptor.ConstructedDescriptor<
  'component',
  `${Prefix}/LocalTransform2D`,
  Transform2DData,
  Transform2DData,
  Descriptor.SchemaIssues
>;

/** Validated world-space 2D transform component descriptor (`"${Prefix}/WorldTransform2D"`). */
export type WorldTransform2DComponentDescriptor<
  Prefix extends string = 'Brought',
> = Descriptor.ConstructedDescriptor<
  'component',
  `${Prefix}/WorldTransform2D`,
  Transform2DData,
  Transform2DData,
  Descriptor.SchemaIssues
>;

/** Schema definition returned by {@link createHierarchyTransform2DFragment}. */
export type HierarchyTransform2DSchemaDefinition<
  Prefix extends string = 'Brought',
> = Schema.SchemaDefinition<{
  readonly LocalTransform2D: LocalTransform2DComponentDescriptor<Prefix>;
  readonly WorldTransform2D: WorldTransform2DComponentDescriptor<Prefix>;
  readonly PreviousTransform2D: PreviousTransform2DComponentDescriptor<Prefix>;
}>;

/** Fragment handle returned by {@link createHierarchyTransform2DFragment}. */
export interface HierarchyTransform2DFragment<
  Prefix extends string = 'Brought',
> extends HierarchyTransform2DSchemaDefinition<Prefix> {
  readonly fragment: HierarchyTransform2DSchemaDefinition<Prefix>;
  readonly LocalTransform: LocalTransform2DComponentDescriptor<Prefix>;
  readonly WorldTransform: WorldTransform2DComponentDescriptor<Prefix>;
  readonly PreviousTransform: PreviousTransform2DComponentDescriptor<Prefix>;
  readonly LocalTransform2D: LocalTransform2DComponentDescriptor<Prefix>;
  readonly WorldTransform2D: WorldTransform2DComponentDescriptor<Prefix>;
  readonly PreviousTransform2D: PreviousTransform2DComponentDescriptor<Prefix>;
}

/**
 * Reusable 2D hierarchy transform fragment containing `LocalTransform`,
 * `WorldTransform`, and `PreviousTransform` components designed for
 * `createTransformHierarchy2DSystem` + `createSnapshotPreviousTransform2DSystem`.
 */
export function createHierarchyTransform2DFragment<
  const Prefix extends string = 'Brought',
>(
  prefix?: Prefix,
): Descriptor.Named<Prefix, HierarchyTransform2DFragment<Prefix>> {
  const ns = prefix ?? 'Brought';
  const LocalTransform2D = Descriptor.ConstructedComponent(transform2DSchema)(
    `${ns}/LocalTransform2D` as 'Brought/LocalTransform2D',
  ) as unknown as LocalTransform2DComponentDescriptor<Prefix>;
  const WorldTransform2D = Descriptor.ConstructedComponent(transform2DSchema)(
    `${ns}/WorldTransform2D` as 'Brought/WorldTransform2D',
  ) as unknown as WorldTransform2DComponentDescriptor<Prefix>;
  const PreviousTransform2D = Descriptor.ConstructedComponent(
    transform2DSchema,
  )(
    `${ns}/PreviousTransform2D` as 'Brought/PreviousTransform2D',
  ) as unknown as PreviousTransform2DComponentDescriptor<Prefix>;

  const fragment = Schema.fragment({
    components: {
      LocalTransform2D:
        LocalTransform2D as unknown as Descriptor.ConstructedDescriptor<
          'component',
          'Brought/LocalTransform2D',
          Transform2DData,
          Transform2DData,
          Descriptor.SchemaIssues
        >,
      WorldTransform2D:
        WorldTransform2D as unknown as Descriptor.ConstructedDescriptor<
          'component',
          'Brought/WorldTransform2D',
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
  }) as unknown as HierarchyTransform2DSchemaDefinition<Prefix>;

  const result: HierarchyTransform2DFragment<Prefix> = {
    ...fragment,
    fragment,
    LocalTransform: LocalTransform2D,
    WorldTransform: WorldTransform2D,
    PreviousTransform: PreviousTransform2D,
    LocalTransform2D,
    WorldTransform2D,
    PreviousTransform2D,
  };

  return result as Descriptor.Named<
    Prefix,
    HierarchyTransform2DFragment<Prefix>
  >;
}

/** Validated local-space 3D transform component descriptor (`"${Prefix}/LocalTransform3D"`). */
export type LocalTransform3DComponentDescriptor<
  Prefix extends string = 'Brought',
> = Descriptor.ConstructedDescriptor<
  'component',
  `${Prefix}/LocalTransform3D`,
  Transform3DData,
  Transform3DData,
  Descriptor.SchemaIssues
>;

/** Validated world-space 3D transform component descriptor (`"${Prefix}/WorldTransform3D"`). */
export type WorldTransform3DComponentDescriptor<
  Prefix extends string = 'Brought',
> = Descriptor.ConstructedDescriptor<
  'component',
  `${Prefix}/WorldTransform3D`,
  Transform3DData,
  Transform3DData,
  Descriptor.SchemaIssues
>;

/** Schema definition returned by {@link createHierarchyTransform3DFragment}. */
export type HierarchyTransform3DSchemaDefinition<
  Prefix extends string = 'Brought',
> = Schema.SchemaDefinition<{
  readonly LocalTransform3D: LocalTransform3DComponentDescriptor<Prefix>;
  readonly WorldTransform3D: WorldTransform3DComponentDescriptor<Prefix>;
  readonly PreviousTransform3D: PreviousTransform3DComponentDescriptor<Prefix>;
}>;

/** Fragment handle returned by {@link createHierarchyTransform3DFragment}. */
export interface HierarchyTransform3DFragment<
  Prefix extends string = 'Brought',
> extends HierarchyTransform3DSchemaDefinition<Prefix> {
  readonly fragment: HierarchyTransform3DSchemaDefinition<Prefix>;
  readonly LocalTransform: LocalTransform3DComponentDescriptor<Prefix>;
  readonly WorldTransform: WorldTransform3DComponentDescriptor<Prefix>;
  readonly PreviousTransform: PreviousTransform3DComponentDescriptor<Prefix>;
  readonly LocalTransform3D: LocalTransform3DComponentDescriptor<Prefix>;
  readonly WorldTransform3D: WorldTransform3DComponentDescriptor<Prefix>;
  readonly PreviousTransform3D: PreviousTransform3DComponentDescriptor<Prefix>;
}

/**
 * Reusable 3D hierarchy transform fragment containing `LocalTransform`,
 * `WorldTransform`, and `PreviousTransform` quaternion components designed for
 * `createTransformHierarchy3DSystem` + `createSnapshotPreviousTransform3DSystem`.
 */
export function createHierarchyTransform3DFragment<
  const Prefix extends string = 'Brought',
>(
  prefix?: Prefix,
): Descriptor.Named<Prefix, HierarchyTransform3DFragment<Prefix>> {
  const ns = prefix ?? 'Brought';
  const LocalTransform3D = Descriptor.ConstructedComponent(transform3DSchema)(
    `${ns}/LocalTransform3D` as 'Brought/LocalTransform3D',
  ) as unknown as LocalTransform3DComponentDescriptor<Prefix>;
  const WorldTransform3D = Descriptor.ConstructedComponent(transform3DSchema)(
    `${ns}/WorldTransform3D` as 'Brought/WorldTransform3D',
  ) as unknown as WorldTransform3DComponentDescriptor<Prefix>;
  const PreviousTransform3D = Descriptor.ConstructedComponent(
    transform3DSchema,
  )(
    `${ns}/PreviousTransform3D` as 'Brought/PreviousTransform3D',
  ) as unknown as PreviousTransform3DComponentDescriptor<Prefix>;

  const fragment = Schema.fragment({
    components: {
      LocalTransform3D:
        LocalTransform3D as unknown as Descriptor.ConstructedDescriptor<
          'component',
          'Brought/LocalTransform3D',
          Transform3DData,
          Transform3DData,
          Descriptor.SchemaIssues
        >,
      WorldTransform3D:
        WorldTransform3D as unknown as Descriptor.ConstructedDescriptor<
          'component',
          'Brought/WorldTransform3D',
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
  }) as unknown as HierarchyTransform3DSchemaDefinition<Prefix>;

  const result: HierarchyTransform3DFragment<Prefix> = {
    ...fragment,
    fragment,
    LocalTransform: LocalTransform3D,
    WorldTransform: WorldTransform3D,
    PreviousTransform: PreviousTransform3D,
    LocalTransform3D,
    WorldTransform3D,
    PreviousTransform3D,
  };

  return result as Descriptor.Named<
    Prefix,
    HierarchyTransform3DFragment<Prefix>
  >;
}
