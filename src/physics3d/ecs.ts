/**
 * Complete deterministic Rapier 3D <-> Ritmo ECS integration & heightfield helpers.
 *
 * Strictly headless: ZERO DOM, PixiJS, `@pixi/3d`, Web Audio, or Electron imports.
 * Uses `eachById` for deterministic Rapier handle allocation and transform sync,
 * checks `.lagged()` before `.all()` on removal/despawn streams, and explicitly
 * frees replaced Rapier WASM `World`s and character controllers on rollback.
 *
 * @remarks
 * **Determinism & Cross-Architecture Caveat**:
 * Standard npm `@dimforge/rapier3d-compat` is NOT compiled with Rust's
 * `enhanced-determinism` feature. Same-architecture runs with identical inputs,
 * fixed timestep, and deterministic `eachById` sync are bit-identical, while
 * cross-architecture rollback requires a custom `enhanced-determinism` build
 * verified via `@typeonce/ritmo-devtools` (`Verify.acrossEngines`).
 */
import RAPIER from '@dimforge/rapier3d-compat';
import * as Checkpoint from '@typeonce/ritmo/Checkpoint';
import * as Descriptor from '@typeonce/ritmo/Descriptor';
import type * as Entity from '@typeonce/ritmo/Entity';
import * as Inspector from '@typeonce/ritmo/Inspector';
import type * as Machine from '@typeonce/ritmo/Machine';
import type * as Requirement from '@typeonce/ritmo/Requirement';
import * as Result from '@typeonce/ritmo/Result';
import type * as Runtime from '@typeonce/ritmo/Runtime';
import type * as Schedule from '@typeonce/ritmo/Schedule';
import { readDespawned, readRemoved } from '@typeonce/ritmo/System';
import {
  fragment as makeSchemaFragment,
  type RootToken,
  type Schema,
  type SchemaDefinition,
} from '@typeonce/ritmo/Schema';
import { z } from 'zod';

import type {
  HeightfieldData,
  QuatLike,
  Transform3DData,
  Vec3Like,
} from '../shared/types';
import {
  QUAT_IDENTITY,
  quatMultiply,
  quatNormalize,
  vec3RotateByQuat,
} from '../core/math3d';
import {
  createWorld3D,
  isPhysics3DInitialized,
  normalizeCreateWorld3DOptions,
  type CreateWorld3DOptions,
} from './world';

// ── Zod 4 Wire-Safe Physics 3D Schemas ──────────────────────────────────

/** Supported Rapier rigid body simulation kinds. */
export const rigidBodyTypeSchema = z.enum([
  'dynamic',
  'fixed',
  'kinematicPosition',
  'kinematicVelocity',
]);

/** Rigid body simulation mode (`'dynamic' | 'fixed' | 'kinematicPosition' | 'kinematicVelocity'`). */
export type RigidBodyKind = z.infer<typeof rigidBodyTypeSchema>;

/** Wire-safe Zod 4 schema for a 3D vector (`{ x, y, z }`). */
const physicsVec3Schema = z.object({
  x: z.number(),
  y: z.number(),
  z: z.number(),
});

/** Wire-safe Zod 4 schema for a quaternion (`{ x, y, z, w }`). */
const physicsQuatSchema = z.object({
  x: z.number(),
  y: z.number(),
  z: z.number(),
  w: z.number(),
});

/** Descriptive or raw Rapier `ActiveEvents` flag selector. */
export const activeEventsModeSchema = z.enum([
  'none',
  'collision',
  'contactForce',
  'all',
]);

/** Active-events setting accepted by `Collider3D` (`'none' | 'collision' | 'contactForce' | 'all' | 0..3`). */
export type ActiveEventsInput =
  | z.infer<typeof activeEventsModeSchema>
  | number;

/**
 * Zod 4 schema for the `RigidBody3D` ECS component.
 */
export const rigidBody3DSchema = z.object({
  type: rigidBodyTypeSchema,
  linearDamping: z.number().min(0).optional(),
  angularDamping: z.number().min(0).optional(),
  gravityScale: z.number().optional(),
  lockRotations: z.boolean().optional(),
  lockTranslations: z.boolean().optional(),
  enabledRotations: z
    .object({ x: z.boolean(), y: z.boolean(), z: z.boolean() })
    .optional(),
  enabledTranslations: z
    .object({ x: z.boolean(), y: z.boolean(), z: z.boolean() })
    .optional(),
  ccd: z.boolean().optional(),
  canSleep: z.boolean().optional(),
  enabled: z.boolean().optional(),
  dominanceGroup: z.int().min(-127).max(127).optional(),
  additionalMass: z.number().min(0).optional(),
});

/** Serializable `RigidBody3D` ECS component value. */
export type RigidBody3DData = z.infer<typeof rigidBody3DSchema>;

/** Zod 4 discriminated union of supported 3D collider shapes (`cuboid | ball | capsule | cylinder`). */
export const colliderShape3DSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('cuboid'),
    hx: z.number().positive(),
    hy: z.number().positive(),
    hz: z.number().positive(),
  }),
  z.object({
    kind: z.literal('ball'),
    radius: z.number().positive(),
  }),
  z.object({
    kind: z.literal('capsule'),
    halfHeight: z.number().min(0),
    radius: z.number().positive(),
  }),
  z.object({
    kind: z.literal('cylinder'),
    halfHeight: z.number().positive(),
    radius: z.number().positive(),
  }),
]);

/** Serializable 3D collider shape descriptor (`cuboid | ball | capsule | cylinder`). */
export type ColliderShape3D = z.infer<typeof colliderShape3DSchema>;

/**
 * Zod 4 schema for the `Collider3D` ECS component.
 */
export const collider3DSchema = z.object({
  shape: colliderShape3DSchema,
  friction: z.number().min(0).optional(),
  restitution: z.number().min(0).optional(),
  density: z.number().min(0).optional(),
  mass: z.number().min(0).optional(),
  sensor: z.boolean().optional(),
  collisionGroups: z.int().min(0).max(0xffffffff).optional(),
  solverGroups: z.int().min(0).max(0xffffffff).optional(),
  activeEvents: z
    .union([activeEventsModeSchema, z.int().min(0).max(3)])
    .optional(),
  activeCollisionTypes: z.int().min(0).max(0xffff).optional(),
  contactForceEventThreshold: z.number().min(0).optional(),
  offset: physicsVec3Schema.optional(),
  rotationOffset: physicsQuatSchema.optional(),
  enabled: z.boolean().optional(),
});

/** Serializable `Collider3D` ECS component value. */
export type Collider3DData = z.infer<typeof collider3DSchema>;

/** Zod 4 schema for the `Velocity3D` ECS component. */
export const velocity3DSchema = z.object({
  linear: physicsVec3Schema,
  angular: physicsVec3Schema.optional(),
});

/** Serializable `Velocity3D` ECS component value. */
export type Velocity3DData = z.infer<typeof velocity3DSchema>;

/** Canonical zero 3D velocity constant. */
export const VELOCITY_3D_ZERO: Readonly<Velocity3DData> = Object.freeze({
  linear: Object.freeze({ x: 0, y: 0, z: 0 }),
  angular: Object.freeze({ x: 0, y: 0, z: 0 }),
});

// ── Typed Physics 3D ECS Event Payloads ─────────────────────────────────

/**
 * Solid collision lifecycle event (`CollisionStarted` / `CollisionEnded`).
 * Entities are canonicalized so `entityIdA <= entityIdB`.
 */
export interface Collision3DEvent<Root = unknown> {
  /** Durable handle for the first entity (`entityIdA <= entityIdB`). */
  readonly entityA: Entity.Handle<Root>;
  /** Durable handle for the second entity (`entityIdA <= entityIdB`). */
  readonly entityB: Entity.Handle<Root>;
  /** Numeric entity id of {@link entityA}. */
  readonly entityIdA: number;
  /** Numeric entity id of {@link entityB}. */
  readonly entityIdB: number;
  /** Rapier collider handle of {@link entityA}. */
  readonly colliderA: RAPIER.ColliderHandle;
  /** Rapier collider handle of {@link entityB}. */
  readonly colliderB: RAPIER.ColliderHandle;
}

/**
 * Sensor intersection lifecycle event (`SensorEntered` / `SensorExited`).
 * When one collider is a sensor and the other is solid, `sensor` always names
 * the sensor entity and `other` names the intersecting entity.
 */
export interface Sensor3DEvent<Root = unknown> {
  /** Durable handle of the sensor entity (or lower entity id when both are sensors). */
  readonly sensor: Entity.Handle<Root>;
  /** Durable handle of the intersecting entity. */
  readonly other: Entity.Handle<Root>;
  /** Numeric entity id of {@link sensor}. */
  readonly sensorId: number;
  /** Numeric entity id of {@link other}. */
  readonly otherId: number;
  /** Durable handle in canonical `(entityIdA <= entityIdB)` order. */
  readonly entityA: Entity.Handle<Root>;
  /** Durable handle in canonical `(entityIdA <= entityIdB)` order. */
  readonly entityB: Entity.Handle<Root>;
  /** Numeric entity id of {@link entityA}. */
  readonly entityIdA: number;
  /** Numeric entity id of {@link entityB}. */
  readonly entityIdB: number;
  /** Rapier collider handle of {@link sensor}. */
  readonly sensorCollider: RAPIER.ColliderHandle;
  /** Rapier collider handle of {@link other}. */
  readonly otherCollider: RAPIER.ColliderHandle;
}

/**
 * Contact force event emitted when two colliders with `CONTACT_FORCE_EVENTS`
 * enabled exceed `contactForceEventThreshold`.
 */
export interface ContactForce3DEvent<Root = unknown>
  extends Collision3DEvent<Root> {
  /** Sum of all contact forces between the two colliders (canonical for `entityA -> entityB`). */
  readonly totalForce: Vec3Like;
  /** Sum of the magnitudes of each contact force. */
  readonly totalForceMagnitude: number;
  /** World-space unit direction of the strongest contact force. */
  readonly maxForceDirection: Vec3Like;
  /** Magnitude of the strongest contact force. */
  readonly maxForceMagnitude: number;
}

// ── Physics 3D Schema Fragment ──────────────────────────────────────────

/** Validated `RigidBody3D` component descriptor. */
export type RigidBody3DComponentDescriptor<Prefix extends string = 'Brought'> =
  Descriptor.ConstructedDescriptor<
    'component',
    `${Prefix}/RigidBody3D`,
    RigidBody3DData,
    RigidBody3DData,
    Descriptor.SchemaIssues
  >;

/** Validated `Collider3D` component descriptor. */
export type Collider3DComponentDescriptor<Prefix extends string = 'Brought'> =
  Descriptor.ConstructedDescriptor<
    'component',
    `${Prefix}/Collider3D`,
    Collider3DData,
    Collider3DData,
    Descriptor.SchemaIssues
  >;

/** Validated `Velocity3D` component descriptor. */
export type Velocity3DComponentDescriptor<Prefix extends string = 'Brought'> =
  Descriptor.ConstructedDescriptor<
    'component',
    `${Prefix}/Velocity3D`,
    Velocity3DData,
    Velocity3DData,
    Descriptor.SchemaIssues
  >;

/** `CollisionStarted3D` event descriptor. */
export type CollisionStarted3DEventDescriptor<
  Prefix extends string = 'Brought',
  Root = unknown,
> = Descriptor.Descriptor<
  'event',
  `${Prefix}/CollisionStarted3D`,
  Collision3DEvent<Root>
>;

/** `CollisionEnded3D` event descriptor. */
export type CollisionEnded3DEventDescriptor<
  Prefix extends string = 'Brought',
  Root = unknown,
> = Descriptor.Descriptor<
  'event',
  `${Prefix}/CollisionEnded3D`,
  Collision3DEvent<Root>
>;

/** `SensorEntered3D` event descriptor. */
export type SensorEntered3DEventDescriptor<
  Prefix extends string = 'Brought',
  Root = unknown,
> = Descriptor.Descriptor<
  'event',
  `${Prefix}/SensorEntered3D`,
  Sensor3DEvent<Root>
>;

/** `SensorExited3D` event descriptor. */
export type SensorExited3DEventDescriptor<
  Prefix extends string = 'Brought',
  Root = unknown,
> = Descriptor.Descriptor<
  'event',
  `${Prefix}/SensorExited3D`,
  Sensor3DEvent<Root>
>;

/** `ContactForce3D` event descriptor. */
export type ContactForce3DEventDescriptor<
  Prefix extends string = 'Brought',
  Root = unknown,
> = Descriptor.Descriptor<
  'event',
  `${Prefix}/ContactForce3D`,
  ContactForce3DEvent<Root>
>;

/** Underlying `SchemaDefinition` returned by {@link createPhysics3DFragment}. */
export type Physics3DSchemaDefinition<
  Prefix extends string = 'Brought',
  Root = unknown,
> = SchemaDefinition<
  {
    readonly RigidBody3D: RigidBody3DComponentDescriptor<Prefix>;
    readonly Collider3D: Collider3DComponentDescriptor<Prefix>;
    readonly Velocity3D: Velocity3DComponentDescriptor<Prefix>;
  },
  {},
  {
    readonly CollisionStarted3D: CollisionStarted3DEventDescriptor<
      Prefix,
      Root
    >;
    readonly CollisionEnded3D: CollisionEnded3DEventDescriptor<Prefix, Root>;
    readonly SensorEntered3D: SensorEntered3DEventDescriptor<Prefix, Root>;
    readonly SensorExited3D: SensorExited3DEventDescriptor<Prefix, Root>;
    readonly ContactForce3D: ContactForce3DEventDescriptor<Prefix, Root>;
  }
>;

/**
 * Fragment handle returned by {@link createPhysics3DFragment}.
 *
 * Implements `SchemaDefinition` directly so it can be passed straight to
 * `Schema.bind(t3d, phys3d, ..., Root)` without colliding with 2D fragments,
 * while also exposing concise aliases (`RigidBody`, `Collider`, `Velocity`,
 * `CollisionStarted`, `CollisionEnded`, `SensorEntered`, `SensorExited`,
 * `ContactForce`).
 */
export interface Physics3DFragment<
  Prefix extends string = 'Brought',
  Root = unknown,
> extends Physics3DSchemaDefinition<Prefix, Root> {
  readonly fragment: Physics3DSchemaDefinition<Prefix, Root>;
  readonly RigidBody: RigidBody3DComponentDescriptor<Prefix>;
  readonly Collider: Collider3DComponentDescriptor<Prefix>;
  readonly Velocity: Velocity3DComponentDescriptor<Prefix>;
  readonly RigidBody3D: RigidBody3DComponentDescriptor<Prefix>;
  readonly Collider3D: Collider3DComponentDescriptor<Prefix>;
  readonly Velocity3D: Velocity3DComponentDescriptor<Prefix>;
  readonly CollisionStarted: CollisionStarted3DEventDescriptor<Prefix, Root>;
  readonly CollisionEnded: CollisionEnded3DEventDescriptor<Prefix, Root>;
  readonly SensorEntered: SensorEntered3DEventDescriptor<Prefix, Root>;
  readonly SensorExited: SensorExited3DEventDescriptor<Prefix, Root>;
  readonly ContactForce: ContactForce3DEventDescriptor<Prefix, Root>;
  readonly CollisionStarted3D: CollisionStarted3DEventDescriptor<Prefix, Root>;
  readonly CollisionEnded3D: CollisionEnded3DEventDescriptor<Prefix, Root>;
  readonly SensorEntered3D: SensorEntered3DEventDescriptor<Prefix, Root>;
  readonly SensorExited3D: SensorExited3DEventDescriptor<Prefix, Root>;
  readonly ContactForce3D: ContactForce3DEventDescriptor<Prefix, Root>;
}

function isRootToken(value: unknown): value is RootToken {
  return (
    typeof value === 'object' &&
    value !== null &&
    'kind' in value &&
    (value as { readonly kind?: unknown }).kind === 'SchemaRoot'
  );
}

/**
 * Creates a reusable Ritmo `Schema.fragment` providing Zod-validated
 * `RigidBody3D`, `Collider3D`, and `Velocity3D` components plus typed
 * collision/sensor/contact-force events (`CollisionStarted`, `CollisionEnded`,
 * `SensorEntered`, `SensorExited`, `ContactForce`).
 *
 * Pass your game's `Root` token (`Schema.defineRoot(...)`) so emitted event
 * `Entity.Handle<typeof Root>` payloads resolve directly via `queries.x.get(handle)`
 * without casts.
 */
export function createPhysics3DFragment<
  const Prefix extends string = 'Brought',
>(prefix?: Prefix): Descriptor.Named<Prefix, Physics3DFragment<Prefix, unknown>>;
export function createPhysics3DFragment<
  const Root extends RootToken,
  const Prefix extends string = 'Brought',
>(
  root: Root,
  prefix?: Prefix,
): Descriptor.Named<Prefix, Physics3DFragment<Prefix, Root>>;
export function createPhysics3DFragment(
  rootOrPrefix?: RootToken | string,
  maybePrefix?: string,
): any {
  const ns = isRootToken(rootOrPrefix)
    ? (maybePrefix ?? 'Brought')
    : (rootOrPrefix ?? 'Brought');

  const RigidBody3D = Descriptor.ConstructedComponent(rigidBody3DSchema)(
    `${ns}/RigidBody3D` as 'Brought/RigidBody3D',
  ) as unknown as RigidBody3DComponentDescriptor;
  const Collider3D = Descriptor.ConstructedComponent(collider3DSchema)(
    `${ns}/Collider3D` as 'Brought/Collider3D',
  ) as unknown as Collider3DComponentDescriptor;
  const Velocity3D = Descriptor.ConstructedComponent(velocity3DSchema)(
    `${ns}/Velocity3D` as 'Brought/Velocity3D',
  ) as unknown as Velocity3DComponentDescriptor;

  const CollisionStarted3D = Descriptor.Event<Collision3DEvent>()(
    `${ns}/CollisionStarted3D` as 'Brought/CollisionStarted3D',
  ) as unknown as CollisionStarted3DEventDescriptor;
  const CollisionEnded3D = Descriptor.Event<Collision3DEvent>()(
    `${ns}/CollisionEnded3D` as 'Brought/CollisionEnded3D',
  ) as unknown as CollisionEnded3DEventDescriptor;
  const SensorEntered3D = Descriptor.Event<Sensor3DEvent>()(
    `${ns}/SensorEntered3D` as 'Brought/SensorEntered3D',
  ) as unknown as SensorEntered3DEventDescriptor;
  const SensorExited3D = Descriptor.Event<Sensor3DEvent>()(
    `${ns}/SensorExited3D` as 'Brought/SensorExited3D',
  ) as unknown as SensorExited3DEventDescriptor;
  const ContactForce3D = Descriptor.Event<ContactForce3DEvent>()(
    `${ns}/ContactForce3D` as 'Brought/ContactForce3D',
  ) as unknown as ContactForce3DEventDescriptor;

  const fragment = makeSchemaFragment({
    components: {
      RigidBody3D: RigidBody3D as unknown as Descriptor.ConstructedDescriptor<
        'component',
        'Brought/RigidBody3D',
        RigidBody3DData,
        RigidBody3DData,
        Descriptor.SchemaIssues
      >,
      Collider3D: Collider3D as unknown as Descriptor.ConstructedDescriptor<
        'component',
        'Brought/Collider3D',
        Collider3DData,
        Collider3DData,
        Descriptor.SchemaIssues
      >,
      Velocity3D: Velocity3D as unknown as Descriptor.ConstructedDescriptor<
        'component',
        'Brought/Velocity3D',
        Velocity3DData,
        Velocity3DData,
        Descriptor.SchemaIssues
      >,
    },
    events: {
      CollisionStarted3D:
        CollisionStarted3D as unknown as Descriptor.Descriptor<
          'event',
          'Brought/CollisionStarted3D',
          Collision3DEvent
        >,
      CollisionEnded3D: CollisionEnded3D as unknown as Descriptor.Descriptor<
        'event',
        'Brought/CollisionEnded3D',
        Collision3DEvent
      >,
      SensorEntered3D: SensorEntered3D as unknown as Descriptor.Descriptor<
        'event',
        'Brought/SensorEntered3D',
        Sensor3DEvent
      >,
      SensorExited3D: SensorExited3D as unknown as Descriptor.Descriptor<
        'event',
        'Brought/SensorExited3D',
        Sensor3DEvent
      >,
      ContactForce3D: ContactForce3D as unknown as Descriptor.Descriptor<
        'event',
        'Brought/ContactForce3D',
        ContactForce3DEvent
      >,
    },
  }) as unknown as Physics3DSchemaDefinition;

  const result: Physics3DFragment = {
    ...fragment,
    fragment,
    RigidBody: RigidBody3D,
    Collider: Collider3D,
    Velocity: Velocity3D,
    RigidBody3D,
    Collider3D,
    Velocity3D,
    CollisionStarted: CollisionStarted3D,
    CollisionEnded: CollisionEnded3D,
    SensorEntered: SensorEntered3D,
    SensorExited: SensorExited3D,
    ContactForce: ContactForce3D,
    CollisionStarted3D,
    CollisionEnded3D,
    SensorEntered3D,
    SensorExited3D,
    ContactForce3D,
  };

  return result;
}

// ── Character Controller Configuration ──────────────────────────────────

/** Autostep (stair climbing) settings for a Rapier `KinematicCharacterController`. */
export interface CharacterControllerAutostepConfig {
  readonly maxHeight: number;
  readonly minWidth: number;
  readonly includeDynamicBodies: boolean;
}

/** Serializable configuration for a tracked 3D `KinematicCharacterController`. */
export interface CharacterController3DConfig {
  /** Small gap preserved between the character collider and obstacles (> 0). Defaults to `0.01`. */
  readonly offset?: number;
  /** World-space up direction used for slope and ground detection. Defaults to `{ x: 0, y: 1, z: 0 }`. */
  readonly up?: Vec3Like;
  /** Enable sliding along obstacles. Defaults to `true`. */
  readonly slideEnabled?: boolean;
  /** Maximum slope angle (radians) the character can climb. */
  readonly maxSlopeClimbAngle?: number;
  /** Minimum slope angle (radians) before sliding down automatically. */
  readonly minSlopeSlideAngle?: number;
  /** Optional autostep configuration (`null` disables autostep). */
  readonly autostep?: CharacterControllerAutostepConfig | null;
  /** Optional snap-to-ground distance (`null` disables snap-to-ground). */
  readonly snapToGroundDistance?: number | null;
  /** Apply impulses to dynamic bodies pushed by this character. Defaults to `false`. */
  readonly applyImpulsesToDynamicBodies?: boolean;
  /** Custom character mass used for dynamic impulses (`null` uses body mass). */
  readonly characterMass?: number | null;
  /** Normal nudge factor override. */
  readonly normalNudgeFactor?: number;
}

function cloneCharacterConfig3D(
  config: CharacterController3DConfig,
): CharacterController3DConfig {
  return {
    ...(config.offset !== undefined ? { offset: config.offset } : {}),
    ...(config.up !== undefined
      ? { up: { x: config.up.x, y: config.up.y, z: config.up.z } }
      : {}),
    ...(config.slideEnabled !== undefined
      ? { slideEnabled: config.slideEnabled }
      : {}),
    ...(config.maxSlopeClimbAngle !== undefined
      ? { maxSlopeClimbAngle: config.maxSlopeClimbAngle }
      : {}),
    ...(config.minSlopeSlideAngle !== undefined
      ? { minSlopeSlideAngle: config.minSlopeSlideAngle }
      : {}),
    ...(config.autostep !== undefined
      ? {
          autostep:
            config.autostep === null ? null : { ...config.autostep },
        }
      : {}),
    ...(config.snapToGroundDistance !== undefined
      ? { snapToGroundDistance: config.snapToGroundDistance }
      : {}),
    ...(config.applyImpulsesToDynamicBodies !== undefined
      ? {
          applyImpulsesToDynamicBodies: config.applyImpulsesToDynamicBodies,
        }
      : {}),
    ...(config.characterMass !== undefined
      ? { characterMass: config.characterMass }
      : {}),
    ...(config.normalNudgeFactor !== undefined
      ? { normalNudgeFactor: config.normalNudgeFactor }
      : {}),
  };
}

function applyCharacterConfig3D(
  controller: RAPIER.KinematicCharacterController,
  config: CharacterController3DConfig,
): void {
  if (config.offset !== undefined) {
    controller.setOffset(config.offset);
  }
  if (config.up !== undefined) {
    controller.setUp({ x: config.up.x, y: config.up.y, z: config.up.z });
  }
  if (config.slideEnabled !== undefined) {
    controller.setSlideEnabled(config.slideEnabled);
  }
  if (config.maxSlopeClimbAngle !== undefined) {
    controller.setMaxSlopeClimbAngle(config.maxSlopeClimbAngle);
  }
  if (config.minSlopeSlideAngle !== undefined) {
    controller.setMinSlopeSlideAngle(config.minSlopeSlideAngle);
  }
  if (config.autostep !== undefined) {
    if (config.autostep === null) {
      controller.disableAutostep();
    } else {
      controller.enableAutostep(
        config.autostep.maxHeight,
        config.autostep.minWidth,
        config.autostep.includeDynamicBodies,
      );
    }
  }
  if (config.snapToGroundDistance !== undefined) {
    if (config.snapToGroundDistance === null) {
      controller.disableSnapToGround();
    } else {
      controller.enableSnapToGround(config.snapToGroundDistance);
    }
  }
  if (config.applyImpulsesToDynamicBodies !== undefined) {
    controller.setApplyImpulsesToDynamicBodies(
      config.applyImpulsesToDynamicBodies,
    );
  }
  if (config.characterMass !== undefined) {
    controller.setCharacterMass(config.characterMass);
  }
  if (config.normalNudgeFactor !== undefined) {
    controller.setNormalNudgeFactor(config.normalNudgeFactor);
  }
}

// ── Physics 3D Service & Rollback Snapshot ──────────────────────────────

/** Typed error returned when restoring a 3D physics rollback snapshot fails. */
export interface Physics3DRestoreError {
  readonly _tag: 'CorruptPhysicsSnapshot' | 'DisposedPhysicsWorld';
  readonly message: string;
}

/**
 * Immutable rollback snapshot capturing Rapier 3D WASM state plus ECS handle
 * registries, sensor metadata, and tracked character controller configurations.
 */
export interface PhysicsWorld3DSnapshot {
  readonly worldBytes: Uint8Array;
  readonly entityToBody: ReadonlyArray<
    readonly [number, RAPIER.RigidBodyHandle]
  >;
  readonly entityToCollider: ReadonlyArray<
    readonly [number, RAPIER.ColliderHandle]
  >;
  readonly colliderSensors: ReadonlyArray<
    readonly [RAPIER.ColliderHandle, boolean]
  >;
  readonly characterControllerConfigs: ReadonlyArray<
    readonly [number, CharacterController3DConfig]
  >;
}

/**
 * ECS-managed Rapier 3D physics service owning a `World`, `EventQueue`,
 * bidirectional `EntityId <-> Handle` registries, and tracked
 * `KinematicCharacterController` configs.
 */
export interface PhysicsWorld3DService {
  /** Active Rapier 3D `World`. Replaced on {@link reset} or {@link restoreSnapshot}. */
  readonly world: RAPIER.World;
  /** Active Rapier 3D `EventQueue` (`autoDrain: true`). */
  readonly eventQueue: RAPIER.EventQueue;
  /** Normalized world options used to create/reset the Rapier `World`. */
  readonly options: Readonly<CreateWorld3DOptions>;
  /** `true` once {@link dispose} has released all WASM resources. */
  readonly isDisposed: boolean;

  readonly entityToBody: ReadonlyMap<number, RAPIER.RigidBodyHandle>;
  readonly bodyToEntity: ReadonlyMap<RAPIER.RigidBodyHandle, number>;
  readonly entityToCollider: ReadonlyMap<number, RAPIER.ColliderHandle>;
  readonly colliderToEntity: ReadonlyMap<RAPIER.ColliderHandle, number>;
  readonly characterControllerConfigs: ReadonlyMap<
    number,
    CharacterController3DConfig
  >;

  getBodyForEntity(entityId: number): RAPIER.RigidBody | null;
  getColliderForEntity(entityId: number): RAPIER.Collider | null;
  getEntityForBody(handle: RAPIER.RigidBodyHandle): number | undefined;
  getEntityForCollider(handle: RAPIER.ColliderHandle): number | undefined;
  isColliderSensor(handle: RAPIER.ColliderHandle): boolean;
  hasEntity(entityId: number): boolean;

  registerEntityBody(entityId: number, handle: RAPIER.RigidBodyHandle): void;
  registerEntityCollider(
    entityId: number,
    handle: RAPIER.ColliderHandle,
    isSensor?: boolean,
  ): void;
  /** Removes only an entity's collider (and character controller), keeping any rigid body. */
  removeEntityCollider(entityId: number): void;
  /** Removes an entity's rigid body, collider, character controller, and all registry entries. */
  removeEntity(entityId: number): void;

  getOrCreateCharacterController(
    entityId: number,
    config?: CharacterController3DConfig,
  ): RAPIER.KinematicCharacterController;
  removeCharacterController(entityId: number): void;

  /**
   * Synchronizes Rapier collider poses and broad-phase BVH without advancing
   * dynamics (`dt = 0` refresh) so scene queries (`raycastEntity3D`,
   * `overlapEntities3D`, `moveCharacter3D`) work immediately after spawning or
   * rebuilding a world.
   *
   * Because Rapier 0.21 runs a zero-dt `world.step(...)` to refresh broad-phase
   * and narrow-phase state, calling `syncBroadPhase()` **without** an
   * `eventQueue` intentionally suppresses initial overlap events (used by
   * `rebuildPhysicsWorld3D` after `Snapshot.restore` so restored overlaps do
   * not re-emit duplicate events). Pass `service.eventQueue` (or a custom
   * `RAPIER.EventQueue`) when calling after spawning new entities if initial
   * `CollisionStarted` / `SensorEntered` events should be preserved.
   */
  syncBroadPhase(eventQueue?: RAPIER.EventQueue): void;

  /** Captures an immutable rollback snapshot of the world, handle maps, and controller configs. */
  captureSnapshot(): PhysicsWorld3DSnapshot;

  /**
   * Restores a rollback snapshot, explicitly freeing the replaced WASM `World`
   * and its character controllers before reconstructing tracked controllers and
   * handle registries.
   */
  restoreSnapshot(
    snapshot: PhysicsWorld3DSnapshot,
  ): Result.Result<void, Physics3DRestoreError>;

  /**
   * Explicitly frees the current WASM `World` and controllers, creates a fresh
   * empty `World` with {@link options}, clears `eventQueue`, and clears all maps.
   */
  reset(): void;

  /** Explicitly frees all owned WASM resources (`World`, `EventQueue`, controllers). Idempotent. */
  dispose(): void;
}

/** Rollback-capable `Checkpoint.Rewindable` carrier wrapping {@link PhysicsWorld3DService}. */
export type RewindablePhysics3D = Checkpoint.Rewindable<
  PhysicsWorld3DService,
  PhysicsWorld3DSnapshot,
  Physics3DRestoreError
>;

/** Accepts either a plain {@link PhysicsWorld3DService} or a {@link RewindablePhysics3D}. */
export type Physics3DServiceLike = PhysicsWorld3DService | RewindablePhysics3D;

/** Unwraps a {@link Physics3DServiceLike} (plain service or `Checkpoint.Rewindable`) to its live {@link PhysicsWorld3DService}. */
export function resolvePhysicsWorld3D(
  serviceOrRewindable: Physics3DServiceLike,
): PhysicsWorld3DService {
  return Checkpoint.isRewindable(serviceOrRewindable)
    ? (serviceOrRewindable.current as PhysicsWorld3DService)
    : (serviceOrRewindable as PhysicsWorld3DService);
}

/**
 * Creates a {@link PhysicsWorld3DService} managing a Rapier 3D `World`,
 * `EventQueue`, bidirectional `EntityId <-> Handle` registries, and tracked
 * `KinematicCharacterController` configurations.
 *
 * Call `dispose()` during teardown to free WASM memory deterministically.
 */
export function createPhysicsWorld3DService(
  options: CreateWorld3DOptions = {},
): PhysicsWorld3DService {
  const normalizedOptions: Readonly<CreateWorld3DOptions> = Object.freeze(
    normalizeCreateWorld3DOptions(options),
  );
  let world = createWorld3D(normalizedOptions);
  const eventQueue = new RAPIER.EventQueue(true);
  let disposed = false;

  const entityToBody = new Map<number, RAPIER.RigidBodyHandle>();
  const bodyToEntity = new Map<RAPIER.RigidBodyHandle, number>();
  const entityToCollider = new Map<number, RAPIER.ColliderHandle>();
  const colliderToEntity = new Map<RAPIER.ColliderHandle, number>();
  const colliderSensors = new Map<RAPIER.ColliderHandle, boolean>();
  const characterControllers = new Map<
    number,
    RAPIER.KinematicCharacterController
  >();
  const characterControllerConfigs = new Map<
    number,
    CharacterController3DConfig
  >();

  const assertAlive = (): void => {
    if (disposed) {
      throw new Error(
        'PhysicsWorld3DService has been disposed and can no longer be used.',
      );
    }
  };

  const freeTrackedControllersOn = (targetWorld: RAPIER.World): void => {
    for (const controller of characterControllers.values()) {
      targetWorld.removeCharacterController(controller);
    }
    characterControllers.clear();
  };

  const service: PhysicsWorld3DService = {
    get world() {
      assertAlive();
      return world;
    },
    get eventQueue() {
      assertAlive();
      return eventQueue;
    },
    options: normalizedOptions,
    get isDisposed() {
      return disposed;
    },
    entityToBody,
    bodyToEntity,
    entityToCollider,
    colliderToEntity,
    characterControllerConfigs,

    getBodyForEntity(entityId: number): RAPIER.RigidBody | null {
      assertAlive();
      const handle = entityToBody.get(entityId);
      if (handle === undefined) {
        return null;
      }
      const body = world.getRigidBody(handle) as RAPIER.RigidBody | null;
      return body ?? null;
    },

    getColliderForEntity(entityId: number): RAPIER.Collider | null {
      assertAlive();
      const handle = entityToCollider.get(entityId);
      if (handle === undefined) {
        return null;
      }
      const collider = world.getCollider(handle) as RAPIER.Collider | null;
      return collider ?? null;
    },

    getEntityForBody(handle: RAPIER.RigidBodyHandle): number | undefined {
      return bodyToEntity.get(handle);
    },

    getEntityForCollider(handle: RAPIER.ColliderHandle): number | undefined {
      return colliderToEntity.get(handle);
    },

    isColliderSensor(handle: RAPIER.ColliderHandle): boolean {
      const cached = colliderSensors.get(handle);
      if (cached !== undefined) {
        return cached;
      }
      if (!disposed) {
        const col = world.getCollider(handle) as RAPIER.Collider | null;
        if (col !== null && col !== undefined) {
          return col.isSensor();
        }
      }
      return false;
    },

    hasEntity(entityId: number): boolean {
      return entityToBody.has(entityId) || entityToCollider.has(entityId);
    },

    registerEntityBody(entityId: number, handle: RAPIER.RigidBodyHandle): void {
      assertAlive();
      const prev = entityToBody.get(entityId);
      if (prev !== undefined && prev !== handle) {
        bodyToEntity.delete(prev);
      }
      entityToBody.set(entityId, handle);
      bodyToEntity.set(handle, entityId);
    },

    registerEntityCollider(
      entityId: number,
      handle: RAPIER.ColliderHandle,
      isSensor?: boolean,
    ): void {
      assertAlive();
      const prev = entityToCollider.get(entityId);
      if (prev !== undefined && prev !== handle) {
        colliderToEntity.delete(prev);
        colliderSensors.delete(prev);
      }
      entityToCollider.set(entityId, handle);
      colliderToEntity.set(handle, entityId);
      const sensorFlag =
        isSensor !== undefined
          ? isSensor
          : ((world.getCollider(handle) as RAPIER.Collider | null)?.isSensor() ??
            false);
      colliderSensors.set(handle, sensorFlag);
    },

    removeEntityCollider(entityId: number): void {
      assertAlive();
      service.removeCharacterController(entityId);
      const colHandle = entityToCollider.get(entityId);
      if (colHandle === undefined) {
        return;
      }
      const collider = world.getCollider(colHandle) as RAPIER.Collider | null;
      if (collider !== null && collider !== undefined && collider.isValid()) {
        world.removeCollider(collider, true);
      }
      entityToCollider.delete(entityId);
      colliderToEntity.delete(colHandle);
      colliderSensors.delete(colHandle);
    },

    removeEntity(entityId: number): void {
      assertAlive();
      service.removeCharacterController(entityId);

      const bodyHandle = entityToBody.get(entityId);
      const colHandle = entityToCollider.get(entityId);

      if (bodyHandle !== undefined) {
        const body = world.getRigidBody(bodyHandle) as RAPIER.RigidBody | null;
        if (body !== null && body !== undefined && body.isValid()) {
          // Rapier automatically removes all colliders attached to `body`.
          world.removeRigidBody(body);
        }
        entityToBody.delete(entityId);
        bodyToEntity.delete(bodyHandle);
      }

      if (colHandle !== undefined) {
        const collider = world.getCollider(colHandle) as RAPIER.Collider | null;
        if (collider !== null && collider !== undefined && collider.isValid()) {
          world.removeCollider(collider, true);
        }
        entityToCollider.delete(entityId);
        colliderToEntity.delete(colHandle);
        colliderSensors.delete(colHandle);
      }
    },

    getOrCreateCharacterController(
      entityId: number,
      config?: CharacterController3DConfig,
    ): RAPIER.KinematicCharacterController {
      assertAlive();
      let controller = characterControllers.get(entityId);
      if (controller === undefined) {
        const effectiveConfig = cloneCharacterConfig3D(config ?? {});
        const offset = effectiveConfig.offset ?? 0.01;
        controller = world.createCharacterController(offset);
        applyCharacterConfig3D(controller, effectiveConfig);
        characterControllers.set(entityId, controller);
        characterControllerConfigs.set(entityId, effectiveConfig);
        return controller;
      }
      if (config !== undefined) {
        const prev = characterControllerConfigs.get(entityId) ?? {};
        const merged = cloneCharacterConfig3D({ ...prev, ...config });
        applyCharacterConfig3D(controller, merged);
        characterControllerConfigs.set(entityId, merged);
      }
      return controller;
    },

    removeCharacterController(entityId: number): void {
      if (disposed) {
        return;
      }
      const controller = characterControllers.get(entityId);
      if (controller !== undefined) {
        world.removeCharacterController(controller);
        characterControllers.delete(entityId);
      }
      characterControllerConfigs.delete(entityId);
    },

    syncBroadPhase(queue?: RAPIER.EventQueue): void {
      assertAlive();
      world.propagateModifiedBodyPositionsToColliders();
      const prevDt = world.timestep;
      world.timestep = 0;
      try {
        if (queue !== undefined) {
          world.step(queue);
        } else {
          world.step();
        }
      } finally {
        world.timestep = prevDt;
      }
    },

    captureSnapshot(): PhysicsWorld3DSnapshot {
      assertAlive();
      const worldBytes = world.takeSnapshot();
      const bodyEntries = Array.from(entityToBody.entries()).sort(
        (a, b) => a[0] - b[0],
      );
      const colliderEntries = Array.from(entityToCollider.entries()).sort(
        (a, b) => a[0] - b[0],
      );
      const sensorEntries = Array.from(colliderSensors.entries()).sort(
        (a, b) => a[0] - b[0],
      );
      const controllerEntries = Array.from(
        characterControllerConfigs.entries(),
      )
        .sort((a, b) => a[0] - b[0])
        .map(
          ([id, cfg]) =>
            [id, cloneCharacterConfig3D(cfg)] as readonly [
              number,
              CharacterController3DConfig,
            ],
        );

      return {
        worldBytes,
        entityToBody: bodyEntries,
        entityToCollider: colliderEntries,
        colliderSensors: sensorEntries,
        characterControllerConfigs: controllerEntries,
      };
    },

    restoreSnapshot(
      snapshot: PhysicsWorld3DSnapshot,
    ): Result.Result<void, Physics3DRestoreError> {
      if (disposed) {
        return Result.failure({
          _tag: 'DisposedPhysicsWorld',
          message: 'Cannot restore snapshot into a disposed PhysicsWorld3DService.',
        });
      }

      let restoredWorld: RAPIER.World | null | undefined;
      try {
        restoredWorld = RAPIER.World.restoreSnapshot(
          snapshot.worldBytes,
        ) as RAPIER.World | null | undefined;
      } catch (error) {
        return Result.failure({
          _tag: 'CorruptPhysicsSnapshot',
          message: `Rapier 3D snapshot deserialization threw: ${error instanceof Error ? error.message : String(error)}`,
        });
      }

      if (restoredWorld === null || restoredWorld === undefined) {
        return Result.failure({
          _tag: 'CorruptPhysicsSnapshot',
          message: 'Rapier 3D World.restoreSnapshot returned null/undefined.',
        });
      }

      // Explicitly free replaced WASM World & old character controllers to prevent leaks.
      const previousWorld = world;
      freeTrackedControllersOn(previousWorld);
      previousWorld.free();

      world = restoredWorld;
      eventQueue.clear();

      entityToBody.clear();
      bodyToEntity.clear();
      for (const [entityId, handle] of snapshot.entityToBody) {
        entityToBody.set(entityId, handle);
        bodyToEntity.set(handle, entityId);
      }

      entityToCollider.clear();
      colliderToEntity.clear();
      for (const [entityId, handle] of snapshot.entityToCollider) {
        entityToCollider.set(entityId, handle);
        colliderToEntity.set(handle, entityId);
      }

      colliderSensors.clear();
      for (const [handle, sensorFlag] of snapshot.colliderSensors) {
        colliderSensors.set(handle, sensorFlag);
      }

      characterControllerConfigs.clear();
      for (const [entityId, cfg] of snapshot.characterControllerConfigs) {
        const cloned = cloneCharacterConfig3D(cfg);
        const controller = world.createCharacterController(
          cloned.offset ?? 0.01,
        );
        applyCharacterConfig3D(controller, cloned);
        characterControllers.set(entityId, controller);
        characterControllerConfigs.set(entityId, cloned);
      }

      return Result.success(undefined);
    },

    reset(): void {
      assertAlive();
      const previousWorld = world;
      freeTrackedControllersOn(previousWorld);
      previousWorld.free();

      world = createWorld3D(normalizedOptions);
      eventQueue.clear();
      entityToBody.clear();
      bodyToEntity.clear();
      entityToCollider.clear();
      colliderToEntity.clear();
      colliderSensors.clear();
      characterControllerConfigs.clear();
    },

    dispose(): void {
      if (disposed) {
        return;
      }
      disposed = true;
      freeTrackedControllersOn(world);
      world.free();
      eventQueue.free();
      entityToBody.clear();
      bodyToEntity.clear();
      entityToCollider.clear();
      colliderToEntity.clear();
      colliderSensors.clear();
      characterControllerConfigs.clear();
    },
  };

  return service;
}

function isPhysicsWorld3DService(
  value: unknown,
): value is PhysicsWorld3DService {
  return (
    typeof value === 'object' &&
    value !== null &&
    'captureSnapshot' in value &&
    'restoreSnapshot' in value &&
    'dispose' in value
  );
}

/**
 * Wraps a {@link PhysicsWorld3DService} in a leak-free Ritmo
 * `Checkpoint.rewindable` carrier.
 *
 * Every checkpoint captures `world.takeSnapshot()` together with the
 * `EntityId <-> Handle` maps, sensor metadata, and tracked
 * `KinematicCharacterController` configs. On rewind, the replaced Rapier WASM
 * `World` and old controllers are **explicitly freed** via `.free()` before
 * restoring the snapshot and recreating controllers cleanly — preventing the
 * WASM leak caused by naive `Checkpoint.rewindable` world replacement.
 *
 * @remarks
 * Standard npm `@dimforge/rapier3d-compat` is NOT compiled with Rust's
 * `enhanced-determinism` feature. Same-architecture rollback is bit-identical;
 * cross-architecture networked rollback requires an `enhanced-determinism`
 * Rapier build verified via `Verify.acrossEngines`.
 */
export function createRewindablePhysics3D(
  serviceOrOptions?: PhysicsWorld3DService | CreateWorld3DOptions,
): RewindablePhysics3D {
  const service = isPhysicsWorld3DService(serviceOrOptions)
    ? serviceOrOptions
    : createPhysicsWorld3DService(serviceOrOptions);

  return Checkpoint.rewindable<
    PhysicsWorld3DService,
    PhysicsWorld3DSnapshot,
    Physics3DRestoreError
  >(service, {
    save: (current) => current.captureSnapshot(),
    restore: (saved) => {
      const restored = service.restoreSnapshot(saved);
      return restored.ok ? Result.success(service) : restored;
    },
  });
}

// ── Internal Rapier 3D Descriptor Builders ──────────────────────────────

function resolveActiveEvents3D(
  input: ActiveEventsInput | undefined,
): RAPIER.ActiveEvents {
  if (input === undefined || input === 'collision') {
    return RAPIER.ActiveEvents.COLLISION_EVENTS;
  }
  if (typeof input === 'number') {
    return input as RAPIER.ActiveEvents;
  }
  switch (input) {
    case 'none':
      return RAPIER.ActiveEvents.NONE;
    case 'contactForce':
      return RAPIER.ActiveEvents.CONTACT_FORCE_EVENTS;
    case 'all':
      return (RAPIER.ActiveEvents.COLLISION_EVENTS |
        RAPIER.ActiveEvents.CONTACT_FORCE_EVENTS) as RAPIER.ActiveEvents;
  }
}

function buildRigidBodyDesc3D(
  rb: RigidBody3DData,
  transform: Transform3DData,
  velocity?: Velocity3DData,
): RAPIER.RigidBodyDesc {
  let desc: RAPIER.RigidBodyDesc;
  switch (rb.type) {
    case 'dynamic':
      desc = RAPIER.RigidBodyDesc.dynamic();
      break;
    case 'fixed':
      desc = RAPIER.RigidBodyDesc.fixed();
      break;
    case 'kinematicPosition':
      desc = RAPIER.RigidBodyDesc.kinematicPositionBased();
      break;
    case 'kinematicVelocity':
      desc = RAPIER.RigidBodyDesc.kinematicVelocityBased();
      break;
  }

  desc.setTranslation(
    transform.position.x,
    transform.position.y,
    transform.position.z,
  );
  desc.setRotation({
    x: transform.rotation.x,
    y: transform.rotation.y,
    z: transform.rotation.z,
    w: transform.rotation.w,
  });

  if (rb.linearDamping !== undefined) {
    desc.setLinearDamping(rb.linearDamping);
  }
  if (rb.angularDamping !== undefined) {
    desc.setAngularDamping(rb.angularDamping);
  }
  if (rb.gravityScale !== undefined) {
    desc.setGravityScale(rb.gravityScale);
  }
  if (rb.lockRotations === true) {
    desc.lockRotations();
  } else if (rb.enabledRotations !== undefined) {
    desc.enabledRotations(
      rb.enabledRotations.x,
      rb.enabledRotations.y,
      rb.enabledRotations.z,
    );
  }
  if (rb.lockTranslations === true) {
    desc.lockTranslations();
  } else if (rb.enabledTranslations !== undefined) {
    desc.enabledTranslations(
      rb.enabledTranslations.x,
      rb.enabledTranslations.y,
      rb.enabledTranslations.z,
    );
  }
  if (rb.ccd !== undefined) {
    desc.setCcdEnabled(rb.ccd);
  }
  if (rb.canSleep !== undefined) {
    desc.setCanSleep(rb.canSleep);
  }
  if (rb.enabled !== undefined) {
    desc.setEnabled(rb.enabled);
  }
  if (rb.dominanceGroup !== undefined) {
    desc.setDominanceGroup(rb.dominanceGroup);
  }
  if (rb.additionalMass !== undefined) {
    desc.setAdditionalMass(rb.additionalMass);
  }
  if (velocity !== undefined) {
    desc.setLinvel(velocity.linear.x, velocity.linear.y, velocity.linear.z);
    if (velocity.angular !== undefined) {
      desc.setAngvel({
        x: velocity.angular.x,
        y: velocity.angular.y,
        z: velocity.angular.z,
      });
    }
  }

  return desc;
}

function buildColliderDesc3D(
  col: Collider3DData,
  transform: Transform3DData,
  hasParentBody: boolean,
): RAPIER.ColliderDesc {
  let desc: RAPIER.ColliderDesc;
  switch (col.shape.kind) {
    case 'cuboid':
      desc = RAPIER.ColliderDesc.cuboid(
        col.shape.hx,
        col.shape.hy,
        col.shape.hz,
      );
      break;
    case 'ball':
      desc = RAPIER.ColliderDesc.ball(col.shape.radius);
      break;
    case 'capsule':
      desc = RAPIER.ColliderDesc.capsule(
        col.shape.halfHeight,
        col.shape.radius,
      );
      break;
    case 'cylinder':
      desc = RAPIER.ColliderDesc.cylinder(
        col.shape.halfHeight,
        col.shape.radius,
      );
      break;
  }

  if (col.friction !== undefined) {
    desc.setFriction(col.friction);
  }
  if (col.restitution !== undefined) {
    desc.setRestitution(col.restitution);
  }
  if (col.density !== undefined) {
    desc.setDensity(col.density);
  }
  if (col.mass !== undefined) {
    desc.setMass(col.mass);
  }
  if (col.sensor !== undefined) {
    desc.setSensor(col.sensor);
  }
  if (col.collisionGroups !== undefined) {
    desc.setCollisionGroups(col.collisionGroups);
  }
  if (col.solverGroups !== undefined) {
    desc.setSolverGroups(col.solverGroups);
  }
  desc.setActiveEvents(resolveActiveEvents3D(col.activeEvents));
  if (col.activeCollisionTypes !== undefined) {
    desc.setActiveCollisionTypes(
      col.activeCollisionTypes as RAPIER.ActiveCollisionTypes,
    );
  } else if (col.sensor === true) {
    desc.setActiveCollisionTypes(RAPIER.ActiveCollisionTypes.ALL);
  }
  if (col.contactForceEventThreshold !== undefined) {
    desc.setContactForceEventThreshold(col.contactForceEventThreshold);
  }
  if (col.enabled !== undefined) {
    desc.setEnabled(col.enabled);
  }

  if (hasParentBody) {
    if (col.offset !== undefined) {
      desc.setTranslation(col.offset.x, col.offset.y, col.offset.z);
    }
    if (col.rotationOffset !== undefined) {
      desc.setRotation({
        x: col.rotationOffset.x,
        y: col.rotationOffset.y,
        z: col.rotationOffset.z,
        w: col.rotationOffset.w,
      });
    }
  } else {
    if (col.offset !== undefined) {
      const rotatedOffset = vec3RotateByQuat(col.offset, transform.rotation);
      desc.setTranslation(
        transform.position.x + rotatedOffset.x,
        transform.position.y + rotatedOffset.y,
        transform.position.z + rotatedOffset.z,
      );
    } else {
      desc.setTranslation(
        transform.position.x,
        transform.position.y,
        transform.position.z,
      );
    }
    const rot =
      col.rotationOffset !== undefined
        ? quatNormalize(quatMultiply(transform.rotation, col.rotationOffset))
        : quatNormalize(transform.rotation);
    desc.setRotation({ x: rot.x, y: rot.y, z: rot.z, w: rot.w });
  }

  return desc;
}

function createShape3D(shape: ColliderShape3D | RAPIER.Shape): RAPIER.Shape {
  if (shape instanceof RAPIER.Shape) {
    return shape;
  }
  switch (shape.kind) {
    case 'cuboid':
      return new RAPIER.Cuboid(shape.hx, shape.hy, shape.hz);
    case 'ball':
      return new RAPIER.Ball(shape.radius);
    case 'capsule':
      return new RAPIER.Capsule(shape.halfHeight, shape.radius);
    case 'cylinder':
      return new RAPIER.Cylinder(shape.halfHeight, shape.radius);
  }
}

function spawnEntityPhysics3D(
  service: PhysicsWorld3DService,
  entityId: number,
  transform: Transform3DData,
  rb: RigidBody3DData | undefined,
  col: Collider3DData | undefined,
  vel: Velocity3DData | undefined,
): { readonly createdBody: boolean; readonly createdCollider: boolean } {
  let createdBody = false;
  let createdCollider = false;

  if (rb !== undefined && !service.entityToBody.has(entityId)) {
    const bodyDesc = buildRigidBodyDesc3D(rb, transform, vel);
    const body = service.world.createRigidBody(bodyDesc);
    service.registerEntityBody(entityId, body.handle);
    createdBody = true;
  }

  if (col !== undefined && !service.entityToCollider.has(entityId)) {
    const parentBody = service.getBodyForEntity(entityId);
    const colDesc = buildColliderDesc3D(col, transform, parentBody !== null);
    const collider =
      parentBody !== null
        ? service.world.createCollider(colDesc, parentBody)
        : service.world.createCollider(colDesc);
    service.registerEntityCollider(entityId, collider.handle, Boolean(col.sensor));
    createdCollider = true;
  }

  return { createdBody, createdCollider };
}

// ── Deterministic ECS Sync Systems ──────────────────────────────────────

/** Optional event descriptors written by {@link createPhysics3DSyncSystems}. */
export interface Physics3DSyncEventsConfig<S extends Schema.Any> {
  readonly collisionStarted?: Schema.EventDescriptor<S>;
  readonly collisionEnded?: Schema.EventDescriptor<S>;
  readonly sensorEntered?: Schema.EventDescriptor<S>;
  readonly sensorExited?: Schema.EventDescriptor<S>;
  readonly contactForce?: Schema.EventDescriptor<S>;
}

type AnyPhysics3DServiceDescriptor = Descriptor.Descriptor<
  'service',
  string,
  any
>;

type CheckedPhysics3DService<Svc extends AnyPhysics3DServiceDescriptor> =
  Descriptor.Descriptor.Value<Svc> extends Physics3DServiceLike
    ? Svc
    : 'physics service must provide PhysicsWorld3DService or RewindablePhysics3D';

/** Configuration options for {@link createPhysics3DSyncSystems}. */
export interface Physics3DSyncOptions<
  S extends Schema.Any,
  Root,
  PhysicsSvc extends AnyPhysics3DServiceDescriptor,
  When extends ReadonlyArray<Machine.Condition<Root>> = readonly [],
  Prefix extends string = 'Brought/Physics3D',
> {
  /** System name prefix (defaults to `'Brought/Physics3D'`). */
  readonly prefix?: Prefix;
  /** Service descriptor providing {@link PhysicsWorld3DService} or {@link RewindablePhysics3D}. */
  readonly physics: CheckedPhysics3DService<PhysicsSvc>;
  /** 3D transform component descriptor (e.g. `t3d.Transform`). */
  readonly transform: Schema.ComponentDescriptor<S>;
  /**
   * Optional previous-tick transform component descriptor (e.g. `t3d.PreviousTransform`).
   * Updated before stepping so `RenderSync.interpolate` stays smooth automatically.
   */
  readonly previousTransform?: Schema.ComponentDescriptor<S>;
  /** Optional fragment shorthand supplying `RigidBody`, `Collider`, `Velocity`, and all 5 events. */
  readonly fragment?: Physics3DFragment<any, any>;
  /** RigidBody3D component descriptor (required unless `fragment` is passed). */
  readonly rigidBody?: Schema.ComponentDescriptor<S>;
  /** Collider3D component descriptor (required unless `fragment` is passed). */
  readonly collider?: Schema.ComponentDescriptor<S>;
  /** Optional Velocity3D component descriptor. */
  readonly velocity?: Schema.ComponentDescriptor<S>;
  /** Optional typed physics event descriptors (auto-populated from `fragment` when omitted). */
  readonly events?: Physics3DSyncEventsConfig<S>;
  /** Optional Ritmo run conditions gating all 5 sync systems. */
  readonly when?: When;
}

/** Concrete 5-step tuple schedule type compatible with `runtime.tick` and `Checkpoint.take`. */
export type Physics3DSyncSchedule<
  S extends Schema.Any,
  Root,
  Needs extends Requirement.Requirement,
  Prefix extends string = 'Brought/Physics3D',
> = Schedule.AnonymousScheduleBuildFor<
  S,
  readonly [
    Schema.BoundSystem<S, Root, any, never, `${Prefix}/Cleanup`, Needs>,
    Schema.BoundSystem<S, Root, any, never, `${Prefix}/Spawn`, Needs>,
    Schema.BoundSystem<S, Root, any, never, `${Prefix}/PreStep`, Needs>,
    Schema.BoundSystem<S, Root, any, never, `${Prefix}/Step`, Needs>,
    Schema.BoundSystem<S, Root, any, never, `${Prefix}/Events`, Needs>,
  ],
  Root
>;

/** Bundle of individual sync systems and combined schedule returned by {@link createPhysics3DSyncSystems}. */
export interface Physics3DSyncSystems<
  S extends Schema.Any,
  Root,
  Needs extends Requirement.Requirement,
  Prefix extends string = 'Brought/Physics3D',
> {
  /** Removes Rapier bodies/colliders for removed/despawned entities (checks `.lagged()` first). */
  readonly cleanup: Schema.BoundSystem<
    S,
    Root,
    any,
    never,
    `${Prefix}/Cleanup`,
    Needs
  >;
  /** Spawns Rapier bodies/colliders for newly added ECS entities in `eachById` order. */
  readonly spawn: Schema.BoundSystem<
    S,
    Root,
    any,
    never,
    `${Prefix}/Spawn`,
    Needs
  >;
  /**
   * Pushes kinematic body targets (`kinematicPosition`) and velocities
   * (`kinematicVelocity`) from ECS -> Rapier in `eachById` order.
   * Note: `dynamic` body velocities are NOT pushed from ECS here — mutate
   * dynamic bodies directly via `service.getBodyForEntity(id)?.setLinvel(...)`
   * or `applyImpulse(...)`.
   */
  readonly preStep: Schema.BoundSystem<
    S,
    Root,
    any,
    never,
    `${Prefix}/PreStep`,
    Needs
  >;
  /** Steps `world.step(eventQueue)` and pulls dynamic/kinematic transforms & velocities back to ECS in `eachById` order. */
  readonly step: Schema.BoundSystem<
    S,
    Root,
    any,
    never,
    `${Prefix}/Step`,
    Needs
  >;
  /** Drains Rapier `EventQueue` and emits deterministically sorted ECS collision/sensor/contact-force events. */
  readonly drainEvents: Schema.BoundSystem<
    S,
    Root,
    any,
    never,
    `${Prefix}/Events`,
    Needs
  >;
  /** Full ordered 5-step schedule (`cleanup -> spawn -> preStep -> step -> drainEvents`). */
  readonly schedule: Physics3DSyncSchedule<S, Root, Needs, Prefix>;
}

/**
 * Builds the 5 deterministic Rapier 3D <-> ECS synchronization systems:
 * 1. `Cleanup`: checks `.lagged()` BEFORE `.all()` on `despawned`/`removed`
 *    streams, reconciling the full live set if lagged, and frees removed bodies/colliders.
 * 2. `Spawn`: creates Rapier bodies & colliders for untracked entities in `eachById` order.
 * 3. `PreStep`: pushes kinematic body targets & velocities from ECS -> Rapier in `eachById` order.
 * 4. `Step`: snapshots `PreviousTransform` (if configured), calls `world.step(eventQueue)`,
 *    and pulls quaternion transforms & velocities back into ECS in `eachById` order.
 * 5. `Events`: drains `EventQueue` collision and contact-force events, resolves
 *    `ColliderHandle -> EntityId`, sorts deterministically by `(entityIdA, entityIdB)`,
 *    and emits typed Ritmo ECS events.
 *
 * @remarks
 * **ECS <-> Rapier Sync Behavioral Contracts**:
 * - **Dynamic body velocity writes**: `PreStep` pushes `Velocity3D` from ECS -> Rapier
 *   only for `kinematicVelocity` bodies (and `Transform3D` for `kinematicPosition`
 *   bodies). Direct ECS writes to `Velocity3D` on `dynamic` bodies are overwritten by
 *   `Step` pulling Rapier's solved velocity — apply runtime impulses/velocities to
 *   dynamic bodies via `service.getBodyForEntity(id)?.setLinvel(...)` or `applyImpulse(...)`.
 * - **Post-spawn component edits**: `RigidBody3D` and `Collider3D` components are read
 *   when first spawned (or during `rebuildPhysicsWorld3D`). Subsequent in-place edits
 *   to those ECS components are NOT automatically pushed back to existing Rapier
 *   handles; mutate the live Rapier body/collider directly, remove & re-add the
 *   component, or invoke `rebuildPhysicsWorld3D`.
 * - **Standalone heightfields**: Terrain added via {@link createHeightfieldCollider3D}
 *   is not an ECS `ColliderShape3D` variant and is cleared by {@link rebuildPhysicsWorld3D};
 *   re-attach terrain colliders after calling `rebuildPhysicsWorld3D`.
 */
export function createPhysics3DSyncSystems<
  S extends Schema.Any,
  Root,
  const PhysicsSvc extends AnyPhysics3DServiceDescriptor,
  const When extends ReadonlyArray<Machine.Condition<Root>> = readonly [],
  const Prefix extends string = 'Brought/Physics3D',
>(
  Game: Schema.Game<S, Root>,
  options: Physics3DSyncOptions<S, Root, PhysicsSvc, When, Prefix>,
): Physics3DSyncSystems<
  S,
  Root,
  PhysicsSvc | Machine.ConditionNeedsFromConditions<When>,
  Prefix
> {
  type Needs = PhysicsSvc | Machine.ConditionNeedsFromConditions<When>;

  const prefix = (options.prefix ?? 'Brought/Physics3D') as Prefix;
  const rigidBodyDesc = (options.rigidBody ??
    options.fragment?.RigidBody) as Schema.ComponentDescriptor<S> | undefined;
  const colliderDesc = (options.collider ??
    options.fragment?.Collider) as Schema.ComponentDescriptor<S> | undefined;

  if (rigidBodyDesc === undefined || colliderDesc === undefined) {
    throw new Error(
      'createPhysics3DSyncSystems requires `fragment` or both `rigidBody` and `collider` component descriptors.',
    );
  }

  const velocityDesc = (options.velocity ??
    options.fragment?.Velocity) as Schema.ComponentDescriptor<S> | undefined;
  const transformDesc = options.transform;
  const prevTransformDesc = options.previousTransform;
  const when = options.when ?? [];

  const evCollisionStarted = (options.events?.collisionStarted ??
    options.fragment?.CollisionStarted) as
    | Schema.EventDescriptor<S>
    | undefined;
  const evCollisionEnded = (options.events?.collisionEnded ??
    options.fragment?.CollisionEnded) as Schema.EventDescriptor<S> | undefined;
  const evSensorEntered = (options.events?.sensorEntered ??
    options.fragment?.SensorEntered) as Schema.EventDescriptor<S> | undefined;
  const evSensorExited = (options.events?.sensorExited ??
    options.fragment?.SensorExited) as Schema.EventDescriptor<S> | undefined;
  const evContactForce = (options.events?.contactForce ??
    options.fragment?.ContactForce) as Schema.EventDescriptor<S> | undefined;

  const Sys = Game.System as unknown as (
    name: string,
    spec: object,
    run: (ctx: any) => void,
  ) => unknown;
  const Q = Game.Query as unknown as (spec: object) => object;
  const BuildSchedule = Game.Schedule as unknown as (
    ...entries: ReadonlyArray<unknown>
  ) => unknown;
  const physicsServiceSpec = {
    physics: Game.System.service(options.physics as PhysicsSvc),
  };

  // 1. Cleanup Pass (always checks .lagged() BEFORE reading .all())
  const cleanup = Sys(
    `${prefix}/Cleanup`,
    {
      queries: {
        live: Q({
          selection: {
            transform: Game.Query.read(transformDesc),
            rigidBody: Game.Query.optional(rigidBodyDesc),
            collider: Game.Query.optional(colliderDesc),
          },
        }),
      },
      removed: {
        rigidBody: readRemoved(rigidBodyDesc),
        collider: readRemoved(colliderDesc),
        transform: readRemoved(transformDesc),
      },
      despawned: {
        entities: readDespawned(),
      },
      services: physicsServiceSpec,
      when,
    },
    ({ queries, removed, despawned, services }) => {
      const physics = resolvePhysicsWorld3D(services.physics);

      // Check .lagged() BEFORE .all() on every removal/despawn stream.
      const despawnedLagged = despawned.entities.lagged();
      const bodyLagged = removed.rigidBody.lagged();
      const colliderLagged = removed.collider.lagged();
      const transformLagged = removed.transform.lagged();

      const despawnedList = despawned.entities.all() as ReadonlyArray<number>;
      const removedBodies = removed.rigidBody.all() as ReadonlyArray<number>;
      const removedColliders = removed.collider.all() as ReadonlyArray<number>;
      const removedTransforms =
        removed.transform.all() as ReadonlyArray<number>;

      if (
        despawnedLagged ||
        bodyLagged ||
        colliderLagged ||
        transformLagged
      ) {
        const liveBodies = new Set<number>();
        const liveColliders = new Set<number>();
        queries.live.eachById((batch: any, i: number) => {
          const id = batch.entities[i] as number;
          if (batch.rigidBody !== undefined) {
            liveBodies.add(id);
          }
          if (batch.collider !== undefined) {
            liveColliders.add(id);
          }
        });

        const staleFull: number[] = [];
        for (const entityId of physics.entityToBody.keys()) {
          if (!liveBodies.has(entityId)) {
            staleFull.push(entityId);
          }
        }
        staleFull.sort((a, b) => a - b);
        for (let i = 0; i < staleFull.length; i++) {
          physics.removeEntity(staleFull[i]!);
        }

        const staleColliders: number[] = [];
        for (const entityId of physics.entityToCollider.keys()) {
          if (!liveColliders.has(entityId)) {
            staleColliders.push(entityId);
          }
        }
        staleColliders.sort((a, b) => a - b);
        for (let i = 0; i < staleColliders.length; i++) {
          physics.removeEntityCollider(staleColliders[i]!);
        }
        return;
      }

      const fullRemovals = new Set<number>();
      for (let i = 0; i < despawnedList.length; i++) {
        fullRemovals.add(despawnedList[i]!);
      }
      for (let i = 0; i < removedTransforms.length; i++) {
        fullRemovals.add(removedTransforms[i]!);
      }
      for (let i = 0; i < removedBodies.length; i++) {
        fullRemovals.add(removedBodies[i]!);
      }

      if (fullRemovals.size > 0) {
        const ordered = Array.from(fullRemovals).sort((a, b) => a - b);
        for (let i = 0; i < ordered.length; i++) {
          physics.removeEntity(ordered[i]!);
        }
      }

      if (removedColliders.length > 0) {
        const colOnly = new Set<number>();
        for (let i = 0; i < removedColliders.length; i++) {
          const id = removedColliders[i]!;
          if (!fullRemovals.has(id)) {
            colOnly.add(id);
          }
        }
        if (colOnly.size > 0) {
          const orderedCols = Array.from(colOnly).sort((a, b) => a - b);
          for (let i = 0; i < orderedCols.length; i++) {
            physics.removeEntityCollider(orderedCols[i]!);
          }
        }
      }
    },
  );

  // 2. Spawn Pass (deterministic eachById order)
  const spawnSelection: Record<string, unknown> = {
    transform: Game.Query.read(transformDesc),
    rigidBody: Game.Query.optional(rigidBodyDesc),
    collider: Game.Query.optional(colliderDesc),
  };
  if (velocityDesc !== undefined) {
    spawnSelection.velocity = Game.Query.optional(velocityDesc);
  }

  const spawn = Sys(
    `${prefix}/Spawn`,
    {
      queries: {
        entities: Q({ selection: spawnSelection }),
      },
      services: physicsServiceSpec,
      when,
    },
    ({ queries, services }) => {
      const physics = resolvePhysicsWorld3D(services.physics);
      queries.entities.eachById((batch: any, i: number) => {
        const rb = batch.rigidBody?.[i] as RigidBody3DData | undefined;
        const col = batch.collider?.[i] as Collider3DData | undefined;
        if (rb === undefined && col === undefined) {
          return;
        }
        const entityId = batch.entities[i] as number;
        const transform = batch.transform[i] as Transform3DData;
        const vel = batch.velocity?.[i] as Velocity3DData | undefined;
        spawnEntityPhysics3D(physics, entityId, transform, rb, col, vel);
      });
    },
  );

  // 3. Pre-Step Push (kinematic targets / velocities ECS -> Rapier in eachById order)
  const preStepSelection: Record<string, unknown> = {
    transform: Game.Query.read(transformDesc),
    rigidBody: Game.Query.read(rigidBodyDesc),
  };
  if (velocityDesc !== undefined) {
    preStepSelection.velocity = Game.Query.optional(velocityDesc);
  }

  const preStep = Sys(
    `${prefix}/PreStep`,
    {
      queries: {
        bodies: Q({ selection: preStepSelection }),
      },
      services: physicsServiceSpec,
      when,
    },
    ({ queries, services }) => {
      const physics = resolvePhysicsWorld3D(services.physics);
      queries.bodies.eachById((batch: any, i: number) => {
        const rb = batch.rigidBody[i] as RigidBody3DData;
        if (
          rb.type !== 'kinematicPosition' &&
          rb.type !== 'kinematicVelocity'
        ) {
          return;
        }
        const entityId = batch.entities[i] as number;
        const body = physics.getBodyForEntity(entityId);
        if (body === null) {
          return;
        }
        if (rb.type === 'kinematicPosition') {
          const t = batch.transform[i] as Transform3DData;
          body.setNextKinematicTranslation({
            x: t.position.x,
            y: t.position.y,
            z: t.position.z,
          });
          body.setNextKinematicRotation({
            x: t.rotation.x,
            y: t.rotation.y,
            z: t.rotation.z,
            w: t.rotation.w,
          });
        } else {
          const vel = batch.velocity?.[i] as Velocity3DData | undefined;
          if (vel !== undefined) {
            body.setLinvel(
              { x: vel.linear.x, y: vel.linear.y, z: vel.linear.z },
              true,
            );
            if (vel.angular !== undefined) {
              body.setAngvel(
                { x: vel.angular.x, y: vel.angular.y, z: vel.angular.z },
                true,
              );
            }
          }
        }
      });
    },
  );

  // 4. Step + Pull Pass (step world, pull quaternion transforms & velocities in eachById order)
  const stepQueries: Record<string, object> = {
    bodies: Q({
      selection: {
        transform: Game.Query.write(transformDesc as any),
        rigidBody: Game.Query.read(rigidBodyDesc),
        ...(prevTransformDesc !== undefined
          ? { previousTransform: Game.Query.write(prevTransformDesc as any) }
          : {}),
      },
    }),
  };
  if (velocityDesc !== undefined) {
    stepQueries.velocities = Q({
      selection: {
        velocity: Game.Query.write(velocityDesc as any),
        rigidBody: Game.Query.read(rigidBodyDesc),
      },
    });
  }

  const step = Sys(
    `${prefix}/Step`,
    {
      queries: stepQueries,
      services: physicsServiceSpec,
      when,
    },
    ({ queries, services }) => {
      const physics = resolvePhysicsWorld3D(services.physics);

      if (prevTransformDesc !== undefined) {
        queries.bodies.eachById((batch: any, i: number) => {
          const rb = batch.rigidBody[i] as RigidBody3DData;
          if (rb.type === 'fixed') {
            return;
          }
          const cur = batch.transform[i] as Transform3DData;
          const entityId = batch.entities[i] as number;
          const body = physics.getBodyForEntity(entityId);
          if (body === null) {
            batch.previousTransform[i] = cur;
            return;
          }
          const prePos = body.translation();
          const preRot = body.rotation();
          batch.previousTransform[i] = {
            position: { x: prePos.x, y: prePos.y, z: prePos.z },
            rotation: {
              x: preRot.x,
              y: preRot.y,
              z: preRot.z,
              w: preRot.w,
            },
            scale: { x: cur.scale.x, y: cur.scale.y, z: cur.scale.z },
          };
        });
      }

      physics.world.step(physics.eventQueue);

      queries.bodies.eachById((batch: any, i: number) => {
        const rb = batch.rigidBody[i] as RigidBody3DData;
        if (rb.type === 'fixed') {
          return;
        }
        const entityId = batch.entities[i] as number;
        const body = physics.getBodyForEntity(entityId);
        if (body === null) {
          return;
        }
        const pos = body.translation();
        const rot = body.rotation();
        const cur = batch.transform[i] as Transform3DData;
        batch.transform[i] = {
          position: { x: pos.x, y: pos.y, z: pos.z },
          rotation: { x: rot.x, y: rot.y, z: rot.z, w: rot.w },
          scale: { x: cur.scale.x, y: cur.scale.y, z: cur.scale.z },
        };
      });

      if (velocityDesc !== undefined) {
        queries.velocities.eachById((batch: any, i: number) => {
          const rb = batch.rigidBody[i] as RigidBody3DData;
          if (rb.type === 'fixed') {
            return;
          }
          const entityId = batch.entities[i] as number;
          const body = physics.getBodyForEntity(entityId);
          if (body === null) {
            return;
          }
          const lv = body.linvel();
          const av = body.angvel();
          batch.velocity[i] = {
            linear: { x: lv.x, y: lv.y, z: lv.z },
            angular: { x: av.x, y: av.y, z: av.z },
          };
        });
      }
    },
  );

  // 5. Event Drain Pass (deterministically sorted by entityIdA, entityIdB)
  const eventSpecs: Record<string, unknown> = {};
  if (evCollisionStarted !== undefined) {
    eventSpecs.collisionStarted = Game.System.writeEvent(evCollisionStarted);
  }
  if (evCollisionEnded !== undefined) {
    eventSpecs.collisionEnded = Game.System.writeEvent(evCollisionEnded);
  }
  if (evSensorEntered !== undefined) {
    eventSpecs.sensorEntered = Game.System.writeEvent(evSensorEntered);
  }
  if (evSensorExited !== undefined) {
    eventSpecs.sensorExited = Game.System.writeEvent(evSensorExited);
  }
  if (evContactForce !== undefined) {
    eventSpecs.contactForce = Game.System.writeEvent(evContactForce);
  }

  const drainEvents = Sys(
    `${prefix}/Events`,
    {
      events: eventSpecs,
      services: physicsServiceSpec,
      when,
    },
    ({ events, services }) => {
      const physics = resolvePhysicsWorld3D(services.physics);
      const startedCollisions: Collision3DEvent<Root>[] = [];
      const endedCollisions: Collision3DEvent<Root>[] = [];
      const enteredSensors: Sensor3DEvent<Root>[] = [];
      const exitedSensors: Sensor3DEvent<Root>[] = [];
      const contactForces: ContactForce3DEvent<Root>[] = [];

      const toHandle = (id: number): Entity.Handle<Root> =>
        Game.Entity.handle(id as unknown as Entity.EntityId<Root>);

      physics.eventQueue.drainCollisionEvents((handle1, handle2, started) => {
        const id1 = physics.getEntityForCollider(handle1);
        const id2 = physics.getEntityForCollider(handle2);
        if (id1 === undefined || id2 === undefined) {
          return;
        }

        const isSensor1 = physics.isColliderSensor(handle1);
        const isSensor2 = physics.isColliderSensor(handle2);

        const flipCanonical = id1 > id2 || (id1 === id2 && handle1 > handle2);
        const entityIdA = flipCanonical ? id2 : id1;
        const entityIdB = flipCanonical ? id1 : id2;
        const colliderA = flipCanonical ? handle2 : handle1;
        const colliderB = flipCanonical ? handle1 : handle2;

        if (isSensor1 || isSensor2) {
          let sensorId: number;
          let otherId: number;
          let sensorCollider: RAPIER.ColliderHandle;
          let otherCollider: RAPIER.ColliderHandle;

          if (isSensor1 && !isSensor2) {
            sensorId = id1;
            otherId = id2;
            sensorCollider = handle1;
            otherCollider = handle2;
          } else if (!isSensor1 && isSensor2) {
            sensorId = id2;
            otherId = id1;
            sensorCollider = handle2;
            otherCollider = handle1;
          } else {
            sensorId = entityIdA;
            otherId = entityIdB;
            sensorCollider = colliderA;
            otherCollider = colliderB;
          }

          const payload: Sensor3DEvent<Root> = {
            sensor: toHandle(sensorId),
            other: toHandle(otherId),
            sensorId,
            otherId,
            entityA: toHandle(entityIdA),
            entityB: toHandle(entityIdB),
            entityIdA,
            entityIdB,
            sensorCollider,
            otherCollider,
          };
          if (started) {
            enteredSensors.push(payload);
          } else {
            exitedSensors.push(payload);
          }
          return;
        }

        const payload: Collision3DEvent<Root> = {
          entityA: toHandle(entityIdA),
          entityB: toHandle(entityIdB),
          entityIdA,
          entityIdB,
          colliderA,
          colliderB,
        };
        if (started) {
          startedCollisions.push(payload);
        } else {
          endedCollisions.push(payload);
        }
      });

      physics.eventQueue.drainContactForceEvents((ev) => {
        const handle1 = ev.collider1();
        const handle2 = ev.collider2();
        const id1 = physics.getEntityForCollider(handle1);
        const id2 = physics.getEntityForCollider(handle2);
        if (id1 === undefined || id2 === undefined) {
          return;
        }

        const flip = id1 > id2 || (id1 === id2 && handle1 > handle2);
        const sign = flip ? -1 : 1;
        const entityIdA = flip ? id2 : id1;
        const entityIdB = flip ? id1 : id2;
        const colliderA = flip ? handle2 : handle1;
        const colliderB = flip ? handle1 : handle2;

        const tf = ev.totalForce();
        const mfd = ev.maxForceDirection();

        contactForces.push({
          entityA: toHandle(entityIdA),
          entityB: toHandle(entityIdB),
          entityIdA,
          entityIdB,
          colliderA,
          colliderB,
          totalForce: { x: tf.x * sign, y: tf.y * sign, z: tf.z * sign },
          totalForceMagnitude: ev.totalForceMagnitude(),
          maxForceDirection: {
            x: mfd.x * sign,
            y: mfd.y * sign,
            z: mfd.z * sign,
          },
          maxForceMagnitude: ev.maxForceMagnitude(),
        });
      });

      const cmpCollision = (
        a: Collision3DEvent<Root>,
        b: Collision3DEvent<Root>,
      ): number =>
        a.entityIdA - b.entityIdA ||
        a.entityIdB - b.entityIdB ||
        a.colliderA - b.colliderA ||
        a.colliderB - b.colliderB;

      const cmpSensor = (
        a: Sensor3DEvent<Root>,
        b: Sensor3DEvent<Root>,
      ): number =>
        a.entityIdA - b.entityIdA ||
        a.entityIdB - b.entityIdB ||
        a.sensorId - b.sensorId ||
        a.sensorCollider - b.sensorCollider ||
        a.otherCollider - b.otherCollider;

      if (startedCollisions.length > 1) {
        startedCollisions.sort(cmpCollision);
      }
      if (endedCollisions.length > 1) {
        endedCollisions.sort(cmpCollision);
      }
      if (enteredSensors.length > 1) {
        enteredSensors.sort(cmpSensor);
      }
      if (exitedSensors.length > 1) {
        exitedSensors.sort(cmpSensor);
      }
      if (contactForces.length > 1) {
        contactForces.sort(cmpCollision);
      }

      if (events.collisionStarted !== undefined) {
        for (let i = 0; i < startedCollisions.length; i++) {
          events.collisionStarted.emit(startedCollisions[i]!);
        }
      }
      if (events.collisionEnded !== undefined) {
        for (let i = 0; i < endedCollisions.length; i++) {
          events.collisionEnded.emit(endedCollisions[i]!);
        }
      }
      if (events.sensorEntered !== undefined) {
        for (let i = 0; i < enteredSensors.length; i++) {
          events.sensorEntered.emit(enteredSensors[i]!);
        }
      }
      if (events.sensorExited !== undefined) {
        for (let i = 0; i < exitedSensors.length; i++) {
          events.sensorExited.emit(exitedSensors[i]!);
        }
      }
      if (events.contactForce !== undefined) {
        for (let i = 0; i < contactForces.length; i++) {
          events.contactForce.emit(contactForces[i]!);
        }
      }
    },
  );

  const schedule = BuildSchedule(
    cleanup,
    spawn,
    preStep,
    step,
    drainEvents,
  ) as Physics3DSyncSchedule<S, Root, Needs, Prefix>;

  return {
    cleanup: cleanup as Schema.BoundSystem<
      S,
      Root,
      any,
      never,
      `${Prefix}/Cleanup`,
      Needs
    >,
    spawn: spawn as Schema.BoundSystem<
      S,
      Root,
      any,
      never,
      `${Prefix}/Spawn`,
      Needs
    >,
    preStep: preStep as Schema.BoundSystem<
      S,
      Root,
      any,
      never,
      `${Prefix}/PreStep`,
      Needs
    >,
    step: step as Schema.BoundSystem<
      S,
      Root,
      any,
      never,
      `${Prefix}/Step`,
      Needs
    >,
    drainEvents: drainEvents as Schema.BoundSystem<
      S,
      Root,
      any,
      never,
      `${Prefix}/Events`,
      Needs
    >,
    schedule,
  };
}

// ── Post-Snapshot.restore Reconciliation ────────────────────────────────

/** Options for {@link rebuildPhysicsWorld3D}. */
export interface RebuildPhysicsWorld3DOptions<
  S extends Schema.Any,
  Root,
> {
  readonly game: Schema.Game<S, Root>;
  readonly runtime: Runtime.Runtime<S, any, any, Root, any>;
  readonly physics: Physics3DServiceLike;
  readonly transform: Schema.ComponentDescriptor<S>;
  readonly fragment?: Physics3DFragment<any, any>;
  readonly rigidBody?: Schema.ComponentDescriptor<S>;
  readonly collider?: Schema.ComponentDescriptor<S>;
  readonly velocity?: Schema.ComponentDescriptor<S>;
  /**
   * When `true` (default), re-attaches tracked character controllers for any
   * entity id that still exists in the rebuilt world.
   */
  readonly preserveCharacterControllers?: boolean;
}

/** Summary returned by {@link rebuildPhysicsWorld3D}. */
export interface RebuildPhysicsWorld3DResult {
  readonly bodiesCreated: number;
  readonly collidersCreated: number;
  readonly controllersRestored: number;
}

/**
 * Tears down and cleanly rebuilds the Rapier 3D `World`, handle registries,
 * broad-phase BVH, and surviving character controllers from a restored Ritmo
 * ECS `Runtime` (e.g. immediately after `Snapshot.restore(runtime, save)`).
 *
 * Calls `service.syncBroadPhase()` without an `eventQueue` so restored
 * overlapping bodies do not re-emit duplicate `CollisionStarted`/`SensorEntered`
 * events.
 *
 * @remarks
 * Because `createHeightfieldCollider3D` terrain is not represented as an ECS
 * `ColliderShape3D` component, `rebuildPhysicsWorld3D` clears standalone
 * heightfield colliders when resetting the Rapier `World`. Re-invoke
 * {@link createHeightfieldCollider3D} (followed by `service.syncBroadPhase()`)
 * after rebuilding if your scene uses heightfield terrain.
 */
export function rebuildPhysicsWorld3D<S extends Schema.Any, Root>(
  options: RebuildPhysicsWorld3DOptions<S, Root>,
): RebuildPhysicsWorld3DResult {
  if (!isPhysics3DInitialized()) {
    throw new Error(
      'Brought physics3d is not initialized. Call and await initPhysics3D() before rebuildPhysicsWorld3D().',
    );
  }

  const rigidBodyDesc = (options.rigidBody ??
    options.fragment?.RigidBody) as Schema.ComponentDescriptor<S> | undefined;
  const colliderDesc = (options.collider ??
    options.fragment?.Collider) as Schema.ComponentDescriptor<S> | undefined;
  if (rigidBodyDesc === undefined || colliderDesc === undefined) {
    throw new Error(
      'rebuildPhysicsWorld3D requires `fragment` or both `rigidBody` and `collider` component descriptors.',
    );
  }
  const velocityDesc = (options.velocity ??
    options.fragment?.Velocity) as Schema.ComponentDescriptor<S> | undefined;

  const service = resolvePhysicsWorld3D(options.physics);
  const preserveControllers = options.preserveCharacterControllers ?? true;
  const savedControllers = preserveControllers
    ? Array.from(service.characterControllerConfigs.entries())
        .sort((a, b) => a[0] - b[0])
        .map(
          ([id, cfg]) =>
            [id, cloneCharacterConfig3D(cfg)] as readonly [
              number,
              CharacterController3DConfig,
            ],
        )
    : [];

  service.reset();

  const Q = options.game.Query as unknown as (spec: object) => object;
  const Insp = options.game.Inspector as unknown as (
    name: string,
    spec: object,
    read: (ctx: any) => unknown,
  ) => any;

  const selection: Record<string, unknown> = {
    transform: options.game.Query.read(options.transform),
    rigidBody: options.game.Query.optional(rigidBodyDesc),
    collider: options.game.Query.optional(colliderDesc),
  };
  if (velocityDesc !== undefined) {
    selection.velocity = options.game.Query.optional(velocityDesc);
  }

  interface RebuiltRow {
    readonly id: number;
    readonly transform: Transform3DData;
    readonly rigidBody: RigidBody3DData | undefined;
    readonly collider: Collider3DData | undefined;
    readonly velocity: Velocity3DData | undefined;
  }

  const readPhysicsInspector = Insp(
    'Brought/Physics3D/RebuildInspect',
    {
      queries: { entities: Q({ selection }) },
    },
    ({ queries }) => {
      const rows: RebuiltRow[] = [];
      queries.entities.eachById((batch: any, i: number) => {
        const rb = batch.rigidBody?.[i] as RigidBody3DData | undefined;
        const col = batch.collider?.[i] as Collider3DData | undefined;
        if (rb === undefined && col === undefined) {
          return;
        }
        rows.push({
          id: batch.entities[i] as number,
          transform: batch.transform[i] as Transform3DData,
          rigidBody: rb,
          collider: col,
          velocity: batch.velocity?.[i] as Velocity3DData | undefined,
        });
      });
      return rows;
    },
  );

  const rows = Inspector.run(
    options.runtime,
    readPhysicsInspector,
  ) as ReadonlyArray<RebuiltRow>;

  let bodiesCreated = 0;
  let collidersCreated = 0;

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    const { createdBody, createdCollider } = spawnEntityPhysics3D(
      service,
      row.id,
      row.transform,
      row.rigidBody,
      row.collider,
      row.velocity,
    );
    if (createdBody) {
      bodiesCreated += 1;
    }
    if (createdCollider) {
      collidersCreated += 1;
    }
  }

  let controllersRestored = 0;
  for (let i = 0; i < savedControllers.length; i++) {
    const [entityId, cfg] = savedControllers[i]!;
    if (service.hasEntity(entityId)) {
      service.getOrCreateCharacterController(entityId, cfg);
      controllersRestored += 1;
    }
  }

  service.syncBroadPhase();

  return { bodiesCreated, collidersCreated, controllersRestored };
}

// ── ECS-Typed Queries & Character Controller ────────────────────────────

/** Options for {@link raycastEntity3D} and {@link raycastAllEntities3D}. */
export interface Raycast3DOptions {
  readonly origin: Vec3Like;
  readonly dir: Vec3Like;
  readonly maxToi: number;
  /** Treat shapes as solid when ray origin starts inside them. Defaults to `true`. */
  readonly solid?: boolean;
  readonly filterFlags?: RAPIER.QueryFilterFlags;
  readonly filterGroups?: RAPIER.InteractionGroups;
  /** Optional entity id to exclude from raycast hits. */
  readonly excludeEntityId?: number;
  /** Optional per-entity filter predicate (`true` includes the entity). */
  readonly filterEntity?: (
    entityId: number,
    collider: RAPIER.Collider,
  ) => boolean;
}

/** Entity-typed 3D raycast hit record. */
export interface EntityRaycastHit3D {
  readonly entityId: number;
  readonly colliderHandle: RAPIER.ColliderHandle;
  readonly toi: number;
  readonly point: Vec3Like;
  readonly normal: Vec3Like;
}

function buildQueryFilters3D(
  service: PhysicsWorld3DService,
  excludeEntityId: number | undefined,
  filterEntity: ((entityId: number, collider: RAPIER.Collider) => boolean) | undefined,
): {
  readonly excludeCollider: RAPIER.Collider | undefined;
  readonly excludeBody: RAPIER.RigidBody | undefined;
  readonly predicate: ((collider: RAPIER.Collider) => boolean) | undefined;
} {
  const excludeCollider =
    excludeEntityId !== undefined
      ? (service.getColliderForEntity(excludeEntityId) ?? undefined)
      : undefined;
  const excludeBody =
    excludeEntityId !== undefined
      ? (service.getBodyForEntity(excludeEntityId) ?? undefined)
      : undefined;
  const predicate =
    filterEntity !== undefined
      ? (collider: RAPIER.Collider): boolean => {
          const entityId = service.getEntityForCollider(collider.handle);
          return entityId !== undefined && filterEntity(entityId, collider);
        }
      : undefined;
  return { excludeCollider, excludeBody, predicate };
}

/**
 * Casts a 3D ray and returns ALL intersecting ECS entities sorted
 * deterministically by ascending `(toi, entityId, colliderHandle)`.
 */
export function raycastAllEntities3D(
  physics: Physics3DServiceLike,
  options: Raycast3DOptions,
): readonly EntityRaycastHit3D[] {
  const service = resolvePhysicsWorld3D(physics);
  const ray = new RAPIER.Ray(
    { x: options.origin.x, y: options.origin.y, z: options.origin.z },
    { x: options.dir.x, y: options.dir.y, z: options.dir.z },
  );
  const solid = options.solid ?? true;
  const { excludeCollider, excludeBody, predicate } = buildQueryFilters3D(
    service,
    options.excludeEntityId,
    options.filterEntity,
  );

  const hits: EntityRaycastHit3D[] = [];
  service.world.intersectionsWithRay(
    ray,
    options.maxToi,
    solid,
    (intersection) => {
      const entityId = service.getEntityForCollider(
        intersection.collider.handle,
      );
      if (entityId === undefined) {
        return true;
      }
      const toi = intersection.timeOfImpact;
      hits.push({
        entityId,
        colliderHandle: intersection.collider.handle,
        toi,
        point: {
          x: options.origin.x + options.dir.x * toi,
          y: options.origin.y + options.dir.y * toi,
          z: options.origin.z + options.dir.z * toi,
        },
        normal: {
          x: intersection.normal.x,
          y: intersection.normal.y,
          z: intersection.normal.z,
        },
      });
      return true;
    },
    options.filterFlags,
    options.filterGroups,
    excludeCollider,
    excludeBody,
    predicate,
  );

  hits.sort(
    (a, b) =>
      a.toi - b.toi ||
      a.entityId - b.entityId ||
      a.colliderHandle - b.colliderHandle,
  );

  return hits;
}

/**
 * Casts a 3D ray and returns the closest intersecting ECS entity (breaking
 * equal-`toi` ties deterministically by ascending `entityId`), or `null`.
 */
export function raycastEntity3D(
  physics: Physics3DServiceLike,
  options: Raycast3DOptions,
): EntityRaycastHit3D | null {
  const hits = raycastAllEntities3D(physics, options);
  return hits.length > 0 ? hits[0]! : null;
}

/** Options for {@link overlapEntities3D}. */
export interface Overlap3DOptions {
  readonly position: Vec3Like;
  /** Orientation quaternion. Defaults to identity `{ x: 0, y: 0, z: 0, w: 1 }`. */
  readonly rotation?: QuatLike;
  readonly shape: ColliderShape3D | RAPIER.Shape;
  readonly filterFlags?: RAPIER.QueryFilterFlags;
  readonly filterGroups?: RAPIER.InteractionGroups;
  /** Optional entity id to exclude from overlap results. */
  readonly excludeEntityId?: number;
  /** Optional per-entity filter predicate (`true` includes the entity). */
  readonly filterEntity?: (
    entityId: number,
    collider: RAPIER.Collider,
  ) => boolean;
}

/**
 * Finds all ECS entities overlapping a 3D shape query, deduplicated and sorted
 * strictly by ascending `entityId`.
 */
export function overlapEntities3D(
  physics: Physics3DServiceLike,
  options: Overlap3DOptions,
): readonly number[] {
  const service = resolvePhysicsWorld3D(physics);
  const rapierShape = createShape3D(options.shape);
  const rot = options.rotation ?? QUAT_IDENTITY;
  const { excludeCollider, excludeBody, predicate } = buildQueryFilters3D(
    service,
    options.excludeEntityId,
    options.filterEntity,
  );

  const entityIds = new Set<number>();
  service.world.intersectionsWithShape(
    { x: options.position.x, y: options.position.y, z: options.position.z },
    { x: rot.x, y: rot.y, z: rot.z, w: rot.w },
    rapierShape,
    (collider) => {
      const entityId = service.getEntityForCollider(collider.handle);
      if (entityId !== undefined) {
        entityIds.add(entityId);
      }
      return true;
    },
    options.filterFlags,
    options.filterGroups,
    excludeCollider,
    excludeBody,
    predicate,
  );

  return Array.from(entityIds).sort((a, b) => a - b);
}

/** Options for {@link moveCharacter3D}. */
export interface CharacterMove3DOptions {
  /** Desired translation delta for this fixed step. */
  readonly desiredTranslation: Vec3Like;
  /** Optional character controller config applied when creating/updating the tracked controller. */
  readonly config?: CharacterController3DConfig;
  readonly filterFlags?: RAPIER.QueryFilterFlags;
  readonly filterGroups?: RAPIER.InteractionGroups;
  readonly filterEntity?: (
    entityId: number,
    collider: RAPIER.Collider,
  ) => boolean;
  /**
   * When `true` (default), applies the computed movement directly to the
   * entity's kinematic rigid body (`setNextKinematicTranslation`) or collider.
   */
  readonly applyToBody?: boolean;
}

/** Single obstacle collision reported by {@link moveCharacter3D}. */
export interface CharacterCollision3DInfo {
  readonly entityId: number | null;
  readonly colliderHandle: RAPIER.ColliderHandle | null;
  readonly toi: number;
  readonly normal: Vec3Like;
  readonly witness: Vec3Like;
}

/** Result returned by {@link moveCharacter3D}. */
export interface CharacterMove3DResult {
  /** Resolved displacement after obstacle sliding / autostepping. */
  readonly movement: Vec3Like;
  /** Resulting target world position (`currentPosition + movement`). */
  readonly nextPosition: Vec3Like;
  /** Whether Rapier detected ground beneath the character. */
  readonly grounded: boolean;
  /** Obstacles hit during the sweep. */
  readonly collisions: readonly CharacterCollision3DInfo[];
}

/**
 * Computes obstacle-aware kinematic character movement for an ECS entity using
 * a tracked Rapier 3D `KinematicCharacterController` (which automatically
 * persists across rollbacks and `rebuildPhysicsWorld3D`).
 */
export function moveCharacter3D(
  physics: Physics3DServiceLike,
  entityId: number,
  options: CharacterMove3DOptions,
): CharacterMove3DResult {
  const service = resolvePhysicsWorld3D(physics);
  const collider = service.getColliderForEntity(entityId);
  if (collider === null) {
    throw new Error(
      `moveCharacter3D: entity ${entityId} has no registered Rapier 3D collider.`,
    );
  }

  const controller = service.getOrCreateCharacterController(
    entityId,
    options.config,
  );
  const predicate =
    options.filterEntity !== undefined
      ? (other: RAPIER.Collider): boolean => {
          const otherId = service.getEntityForCollider(other.handle);
          return otherId !== undefined && options.filterEntity!(otherId, other);
        }
      : undefined;

  controller.computeColliderMovement(
    collider,
    {
      x: options.desiredTranslation.x,
      y: options.desiredTranslation.y,
      z: options.desiredTranslation.z,
    },
    options.filterFlags,
    options.filterGroups,
    predicate,
  );

  const computed = controller.computedMovement();
  const movement: Vec3Like = { x: computed.x, y: computed.y, z: computed.z };
  const grounded = controller.computedGrounded();

  const collisions: CharacterCollision3DInfo[] = [];
  const count = controller.numComputedCollisions();
  for (let i = 0; i < count; i++) {
    const c = controller.computedCollision(i);
    if (c === null) {
      continue;
    }
    const hitHandle = c.collider !== null ? c.collider.handle : null;
    const hitEntity =
      hitHandle !== null
        ? (service.getEntityForCollider(hitHandle) ?? null)
        : null;
    collisions.push({
      entityId: hitEntity,
      colliderHandle: hitHandle,
      toi: c.toi,
      normal: { x: c.normal1.x, y: c.normal1.y, z: c.normal1.z },
      witness: { x: c.witness1.x, y: c.witness1.y, z: c.witness1.z },
    });
  }

  const body = service.getBodyForEntity(entityId);
  const basePos = body !== null ? body.translation() : collider.translation();
  const nextPosition: Vec3Like = {
    x: basePos.x + movement.x,
    y: basePos.y + movement.y,
    z: basePos.z + movement.z,
  };

  if (options.applyToBody !== false) {
    if (body !== null) {
      if (body.bodyType() === RAPIER.RigidBodyType.KinematicPositionBased) {
        body.setNextKinematicTranslation(nextPosition);
      } else {
        body.setTranslation(nextPosition, true);
      }
    } else {
      collider.setTranslation(nextPosition);
    }
  }

  return {
    movement,
    nextPosition,
    grounded,
    collisions,
  };
}

// ── 3D Terrain Heightfield Collider Helper ──────────────────────────────

/** Options for {@link createHeightfieldCollider3D}. */
export interface CreateHeightfieldCollider3DOptions {
  /**
   * Attach the heightfield collider to a fixed rigid body at `data.origin`
   * (defaults to `true`). When `false`, creates a standalone collider.
   */
  readonly attachFixedBody?: boolean;
  /** Optional Rapier `HeightFieldFlags` (e.g. `HeightFieldFlags.FIX_INTERNAL_EDGES`). */
  readonly flags?: RAPIER.HeightFieldFlags;
  /** Surface friction coefficient. */
  readonly friction?: number;
  /** Surface restitution coefficient. */
  readonly restitution?: number;
  /** Optional 32-bit Rapier `InteractionGroups` (e.g. from `defineCollisionLayers`). */
  readonly collisionGroups?: RAPIER.InteractionGroups;
  /** Optional 32-bit Rapier solver groups. */
  readonly solverGroups?: RAPIER.InteractionGroups;
  /** Optional `ActiveEvents` bitmask. */
  readonly activeEvents?: ActiveEventsInput;
  /** Optional sensor flag. Defaults to `false`. */
  readonly sensor?: boolean;
  /**
   * Optional ECS entity id to register the created body/collider under when
   * `target` is a {@link PhysicsWorld3DService} or {@link RewindablePhysics3D}.
   */
  readonly entityId?: number;
}

/** Handles and transposed height matrix returned by {@link createHeightfieldCollider3D}. */
export interface HeightfieldCollider3DResult {
  readonly body: RAPIER.RigidBody | null;
  readonly bodyHandle: RAPIER.RigidBodyHandle | null;
  readonly collider: RAPIER.Collider;
  readonly colliderHandle: RAPIER.ColliderHandle;
  /** Column-major `Float32Array` passed to Rapier (length `rows * cols`). */
  readonly columnMajorHeights: Float32Array;
}

function isPhysics3DServiceTarget(
  target: RAPIER.World | Physics3DServiceLike,
): target is Physics3DServiceLike {
  return (
    Checkpoint.isRewindable(target) ||
    (typeof target === 'object' &&
      target !== null &&
      'captureSnapshot' in target &&
      'registerEntityCollider' in target)
  );
}

/**
 * Builds a Rapier 3D heightfield collider (attached to a fixed rigid body by
 * default, or standalone) from a shared {@link HeightfieldData} terrain grid.
 *
 * Converts Brought's canonical row-major `HeightfieldData` (`rows` along Z,
 * `cols` along X, `heights[row * cols + col]`) into Rapier's column-major
 * `ColliderDesc.heightfield(rows - 1, cols - 1, colMajorHeights, scale)` layout
 * so terrain physics aligns 1:1 with `@pixi/3d` terrain meshes.
 *
 * @remarks
 * Standalone heightfields are not ECS `ColliderShape3D` components, so calling
 * {@link rebuildPhysicsWorld3D} resets them; re-create heightfield colliders
 * after rebuilding a physics world from a JSON snapshot.
 */
export function createHeightfieldCollider3D(
  target: RAPIER.World | Physics3DServiceLike,
  data: HeightfieldData,
  options: CreateHeightfieldCollider3DOptions = {},
): HeightfieldCollider3DResult {
  if (!isPhysics3DInitialized()) {
    throw new Error(
      'Brought physics3d is not initialized. Call and await initPhysics3D() before createHeightfieldCollider3D().',
    );
  }

  const { rows, cols, heights, scale, origin } = data;
  if (!Number.isSafeInteger(rows) || rows < 2) {
    throw new RangeError(
      `HeightfieldData.rows must be an integer >= 2, received ${String(rows)}.`,
    );
  }
  if (!Number.isSafeInteger(cols) || cols < 2) {
    throw new RangeError(
      `HeightfieldData.cols must be an integer >= 2, received ${String(cols)}.`,
    );
  }
  const expectedLength = rows * cols;
  if (heights.length !== expectedLength) {
    throw new RangeError(
      `HeightfieldData.heights length must equal rows * cols (${expectedLength}), received ${heights.length}.`,
    );
  }
  if (
    !Number.isFinite(scale.x) ||
    scale.x <= 0 ||
    !Number.isFinite(scale.y) ||
    !Number.isFinite(scale.z) ||
    scale.z <= 0
  ) {
    throw new RangeError(
      `HeightfieldData.scale must have positive finite x/z and finite y, received (${String(scale.x)}, ${String(scale.y)}, ${String(scale.z)}).`,
    );
  }

  const ox = origin?.x ?? 0;
  const oy = origin?.y ?? 0;
  const oz = origin?.z ?? 0;
  if (!Number.isFinite(ox) || !Number.isFinite(oy) || !Number.isFinite(oz)) {
    throw new RangeError(
      `HeightfieldData.origin components must be finite numbers, received (${String(ox)}, ${String(oy)}, ${String(oz)}).`,
    );
  }

  // Transpose row-major [row * cols + col] -> Rapier column-major [col * rows + row].
  const columnMajorHeights = new Float32Array(expectedLength);
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const sample = heights[row * cols + col]!;
      if (!Number.isFinite(sample)) {
        throw new RangeError(
          `HeightfieldData.heights sample at (row=${row}, col=${col}) must be finite, received ${String(sample)}.`,
        );
      }
      columnMajorHeights[col * rows + row] = sample;
    }
  }

  // Rapier 3D expects cell/subdivision counts: nrows = rows - 1 (Z), ncols = cols - 1 (X).
  const colDesc = RAPIER.ColliderDesc.heightfield(
    rows - 1,
    cols - 1,
    columnMajorHeights,
    { x: scale.x, y: scale.y, z: scale.z },
    options.flags,
  );

  if (options.friction !== undefined) {
    colDesc.setFriction(options.friction);
  }
  if (options.restitution !== undefined) {
    colDesc.setRestitution(options.restitution);
  }
  if (options.collisionGroups !== undefined) {
    colDesc.setCollisionGroups(options.collisionGroups);
  }
  if (options.solverGroups !== undefined) {
    colDesc.setSolverGroups(options.solverGroups);
  }
  if (options.activeEvents !== undefined) {
    colDesc.setActiveEvents(resolveActiveEvents3D(options.activeEvents));
  }
  if (options.sensor !== undefined) {
    colDesc.setSensor(options.sensor);
  }

  const service = isPhysics3DServiceTarget(target)
    ? resolvePhysicsWorld3D(target)
    : null;
  const world = service !== null ? service.world : (target as RAPIER.World);

  let body: RAPIER.RigidBody | null = null;
  let collider: RAPIER.Collider;

  if (options.attachFixedBody !== false) {
    const bodyDesc = RAPIER.RigidBodyDesc.fixed().setTranslation(ox, oy, oz);
    body = world.createRigidBody(bodyDesc);
    collider = world.createCollider(colDesc, body);
  } else {
    colDesc.setTranslation(ox, oy, oz);
    collider = world.createCollider(colDesc);
  }

  if (service !== null && options.entityId !== undefined) {
    if (body !== null) {
      service.registerEntityBody(options.entityId, body.handle);
    }
    service.registerEntityCollider(
      options.entityId,
      collider.handle,
      Boolean(options.sensor),
    );
  }

  return {
    body,
    bodyHandle: body !== null ? body.handle : null,
    collider,
    colliderHandle: collider.handle,
    columnMajorHeights,
  };
}
