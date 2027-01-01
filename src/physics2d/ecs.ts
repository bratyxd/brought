/**
 * Complete deterministic Rapier 2D <-> Ritmo ECS integration.
 *
 * Strictly headless: ZERO DOM, PixiJS, Web Audio, or Electron imports.
 * Uses `eachById` for deterministic Rapier handle allocation and transform sync,
 * checks `.lagged()` before `.all()` on removal/despawn streams, and explicitly
 * frees replaced Rapier WASM `World`s and character controllers on rollback.
 *
 * @remarks
 * **Determinism & Cross-Architecture Caveat**:
 * Standard npm `@dimforge/rapier2d-compat` is NOT compiled with Rust's
 * `enhanced-determinism` feature. Same-architecture runs with identical inputs,
 * fixed timestep, and deterministic `eachById` sync are bit-identical, while
 * cross-architecture rollback requires a custom `enhanced-determinism` build
 * verified via `@typeonce/ritmo-devtools` (`Verify.acrossEngines`).
 */
import RAPIER from '@dimforge/rapier2d-compat';
import * as Checkpoint from '@typeonce/ritmo/Checkpoint';
import * as Descriptor from '@typeonce/ritmo/Descriptor';
import type * as Entity from '@typeonce/ritmo/Entity';
import * as Inspector from '@typeonce/ritmo/Inspector';
import type * as Machine from '@typeonce/ritmo/Machine';
import * as Ops from '@typeonce/ritmo/Ops';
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

import type { Transform2DData, Vec2Like } from '../shared/types';
import {
  createWorld2D,
  isPhysics2DInitialized,
  normalizeCreateWorld2DOptions,
  type CreateWorld2DOptions,
} from './world';

// ── Zod 4 Wire-Safe Physics 2D Schemas ──────────────────────────────────

/** Supported Rapier rigid body simulation kinds. */
export const rigidBodyTypeSchema = z.enum([
  'dynamic',
  'fixed',
  'kinematicPosition',
  'kinematicVelocity',
]);

/** Rigid body simulation mode (`'dynamic' | 'fixed' | 'kinematicPosition' | 'kinematicVelocity'`). */
export type RigidBodyKind = z.infer<typeof rigidBodyTypeSchema>;

/** Wire-safe Zod 4 schema for a 2D vector (`{ x, y }`). */
const physicsVec2Schema = z.object({
  x: z.number(),
  y: z.number(),
});

/** Descriptive or raw Rapier `ActiveEvents` flag selector. */
export const activeEventsModeSchema = z.enum([
  'none',
  'collision',
  'contactForce',
  'all',
]);

/** Active-events setting accepted by `Collider2D` (`'none' | 'collision' | 'contactForce' | 'all' | 0..3`). */
export type ActiveEventsInput =
  | z.infer<typeof activeEventsModeSchema>
  | number;

/**
 * Zod 4 schema for the `RigidBody2D` ECS component.
 * All optional fields remain omitted when unspecified so input and output types
 * match identically for zero-codec Ritmo snapshot round-trips.
 */
export const rigidBody2DSchema = z.object({
  type: rigidBodyTypeSchema,
  linearDamping: z.number().min(0).optional(),
  angularDamping: z.number().min(0).optional(),
  gravityScale: z.number().optional(),
  lockRotations: z.boolean().optional(),
  lockTranslations: z.boolean().optional(),
  ccd: z.boolean().optional(),
  canSleep: z.boolean().optional(),
  enabled: z.boolean().optional(),
  dominanceGroup: z.int().min(-127).max(127).optional(),
  additionalMass: z.number().min(0).optional(),
});

/** Serializable `RigidBody2D` ECS component value. */
export type RigidBody2DData = z.infer<typeof rigidBody2DSchema>;

/** Zod 4 discriminated union of supported 2D collider shapes. */
export const colliderShape2DSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('cuboid'),
    hx: z.number().positive(),
    hy: z.number().positive(),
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
]);

/** Serializable 2D collider shape descriptor (`cuboid | ball | capsule`). */
export type ColliderShape2D = z.infer<typeof colliderShape2DSchema>;

/**
 * Zod 4 schema for the `Collider2D` ECS component.
 */
export const collider2DSchema = z.object({
  shape: colliderShape2DSchema,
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
  offset: physicsVec2Schema.optional(),
  rotationOffset: z.number().optional(),
  enabled: z.boolean().optional(),
});

/** Serializable `Collider2D` ECS component value. */
export type Collider2DData = z.infer<typeof collider2DSchema>;

/** Zod 4 schema for the `Velocity2D` ECS component. */
export const velocity2DSchema = z.object({
  x: z.number(),
  y: z.number(),
  angular: z.number().optional(),
});

/** Serializable `Velocity2D` ECS component value. */
export type Velocity2DData = z.infer<typeof velocity2DSchema>;

/** Canonical zero 2D velocity constant. */
export const VELOCITY_2D_ZERO: Readonly<Velocity2DData> = Object.freeze({
  x: 0,
  y: 0,
  angular: 0,
});

// ── Typed Physics 2D ECS Event Payloads ─────────────────────────────────

/**
 * Solid collision lifecycle event (`CollisionStarted` / `CollisionEnded`).
 * Entities are canonicalized so `entityIdA <= entityIdB`.
 */
export interface Collision2DEvent<Root = unknown> {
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
export interface Sensor2DEvent<Root = unknown> {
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
export interface ContactForce2DEvent<Root = unknown>
  extends Collision2DEvent<Root> {
  /** Sum of all contact forces between the two colliders (canonical for `entityA -> entityB`). */
  readonly totalForce: Vec2Like;
  /** Sum of the magnitudes of each contact force. */
  readonly totalForceMagnitude: number;
  /** World-space unit direction of the strongest contact force. */
  readonly maxForceDirection: Vec2Like;
  /** Magnitude of the strongest contact force. */
  readonly maxForceMagnitude: number;
}

// ── Physics 2D Schema Fragment ──────────────────────────────────────────

/** Validated `RigidBody2D` component descriptor. */
export type RigidBody2DComponentDescriptor<Prefix extends string = 'Brought'> =
  Descriptor.ConstructedDescriptor<
    'component',
    `${Prefix}/RigidBody2D`,
    RigidBody2DData,
    RigidBody2DData,
    Descriptor.SchemaIssues
  >;

/** Validated `Collider2D` component descriptor. */
export type Collider2DComponentDescriptor<Prefix extends string = 'Brought'> =
  Descriptor.ConstructedDescriptor<
    'component',
    `${Prefix}/Collider2D`,
    Collider2DData,
    Collider2DData,
    Descriptor.SchemaIssues
  >;

/** Validated `Velocity2D` component descriptor. */
export type Velocity2DComponentDescriptor<Prefix extends string = 'Brought'> =
  Descriptor.ConstructedDescriptor<
    'component',
    `${Prefix}/Velocity2D`,
    Velocity2DData,
    Velocity2DData,
    Descriptor.SchemaIssues
  >;

/** `CollisionStarted2D` event descriptor. */
export type CollisionStarted2DEventDescriptor<
  Prefix extends string = 'Brought',
  Root = unknown,
> = Descriptor.Descriptor<
  'event',
  `${Prefix}/CollisionStarted2D`,
  Collision2DEvent<Root>
>;

/** `CollisionEnded2D` event descriptor. */
export type CollisionEnded2DEventDescriptor<
  Prefix extends string = 'Brought',
  Root = unknown,
> = Descriptor.Descriptor<
  'event',
  `${Prefix}/CollisionEnded2D`,
  Collision2DEvent<Root>
>;

/** `SensorEntered2D` event descriptor. */
export type SensorEntered2DEventDescriptor<
  Prefix extends string = 'Brought',
  Root = unknown,
> = Descriptor.Descriptor<
  'event',
  `${Prefix}/SensorEntered2D`,
  Sensor2DEvent<Root>
>;

/** `SensorExited2D` event descriptor. */
export type SensorExited2DEventDescriptor<
  Prefix extends string = 'Brought',
  Root = unknown,
> = Descriptor.Descriptor<
  'event',
  `${Prefix}/SensorExited2D`,
  Sensor2DEvent<Root>
>;

/** `ContactForce2D` event descriptor. */
export type ContactForce2DEventDescriptor<
  Prefix extends string = 'Brought',
  Root = unknown,
> = Descriptor.Descriptor<
  'event',
  `${Prefix}/ContactForce2D`,
  ContactForce2DEvent<Root>
>;

/** Underlying `SchemaDefinition` returned by {@link createPhysics2DFragment}. */
export type Physics2DSchemaDefinition<
  Prefix extends string = 'Brought',
  Root = unknown,
> = SchemaDefinition<
  {
    readonly RigidBody2D: RigidBody2DComponentDescriptor<Prefix>;
    readonly Collider2D: Collider2DComponentDescriptor<Prefix>;
    readonly Velocity2D: Velocity2DComponentDescriptor<Prefix>;
  },
  {},
  {
    readonly CollisionStarted2D: CollisionStarted2DEventDescriptor<
      Prefix,
      Root
    >;
    readonly CollisionEnded2D: CollisionEnded2DEventDescriptor<Prefix, Root>;
    readonly SensorEntered2D: SensorEntered2DEventDescriptor<Prefix, Root>;
    readonly SensorExited2D: SensorExited2DEventDescriptor<Prefix, Root>;
    readonly ContactForce2D: ContactForce2DEventDescriptor<Prefix, Root>;
  }
>;

/**
 * Fragment handle returned by {@link createPhysics2DFragment}.
 *
 * Implements `SchemaDefinition` directly so it can be passed straight to
 * `Schema.bind(t2d, phys2d, ..., Root)` without colliding with 3D fragments,
 * while also exposing concise aliases (`RigidBody`, `Collider`, `Velocity`,
 * `CollisionStarted`, `CollisionEnded`, `SensorEntered`, `SensorExited`,
 * `ContactForce`).
 */
export interface Physics2DFragment<
  Prefix extends string = 'Brought',
  Root = unknown,
> extends Physics2DSchemaDefinition<Prefix, Root> {
  readonly fragment: Physics2DSchemaDefinition<Prefix, Root>;
  readonly RigidBody: RigidBody2DComponentDescriptor<Prefix>;
  readonly Collider: Collider2DComponentDescriptor<Prefix>;
  readonly Velocity: Velocity2DComponentDescriptor<Prefix>;
  readonly RigidBody2D: RigidBody2DComponentDescriptor<Prefix>;
  readonly Collider2D: Collider2DComponentDescriptor<Prefix>;
  readonly Velocity2D: Velocity2DComponentDescriptor<Prefix>;
  readonly CollisionStarted: CollisionStarted2DEventDescriptor<Prefix, Root>;
  readonly CollisionEnded: CollisionEnded2DEventDescriptor<Prefix, Root>;
  readonly SensorEntered: SensorEntered2DEventDescriptor<Prefix, Root>;
  readonly SensorExited: SensorExited2DEventDescriptor<Prefix, Root>;
  readonly ContactForce: ContactForce2DEventDescriptor<Prefix, Root>;
  readonly CollisionStarted2D: CollisionStarted2DEventDescriptor<Prefix, Root>;
  readonly CollisionEnded2D: CollisionEnded2DEventDescriptor<Prefix, Root>;
  readonly SensorEntered2D: SensorEntered2DEventDescriptor<Prefix, Root>;
  readonly SensorExited2D: SensorExited2DEventDescriptor<Prefix, Root>;
  readonly ContactForce2D: ContactForce2DEventDescriptor<Prefix, Root>;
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
 * `RigidBody2D`, `Collider2D`, and `Velocity2D` components plus typed
 * collision/sensor/contact-force events (`CollisionStarted`, `CollisionEnded`,
 * `SensorEntered`, `SensorExited`, `ContactForce`).
 *
 * Pass your game's `Root` token (`Schema.defineRoot(...)`) so emitted event
 * `Entity.Handle<typeof Root>` payloads resolve directly via `queries.x.get(handle)`
 * without casts.
 */
export function createPhysics2DFragment<
  const Prefix extends string = 'Brought',
>(prefix?: Prefix): Descriptor.Named<Prefix, Physics2DFragment<Prefix, unknown>>;
export function createPhysics2DFragment<
  const Root extends RootToken,
  const Prefix extends string = 'Brought',
>(
  root: Root,
  prefix?: Prefix,
): Descriptor.Named<Prefix, Physics2DFragment<Prefix, Root>>;
export function createPhysics2DFragment(
  rootOrPrefix?: RootToken | string,
  maybePrefix?: string,
): any {
  const ns = isRootToken(rootOrPrefix)
    ? (maybePrefix ?? 'Brought')
    : (rootOrPrefix ?? 'Brought');

  const RigidBody2D = Descriptor.ConstructedComponent(rigidBody2DSchema)(
    `${ns}/RigidBody2D` as 'Brought/RigidBody2D',
  ) as unknown as RigidBody2DComponentDescriptor;
  const Collider2D = Descriptor.ConstructedComponent(collider2DSchema)(
    `${ns}/Collider2D` as 'Brought/Collider2D',
  ) as unknown as Collider2DComponentDescriptor;
  const Velocity2D = Descriptor.ConstructedComponent(velocity2DSchema)(
    `${ns}/Velocity2D` as 'Brought/Velocity2D',
  ) as unknown as Velocity2DComponentDescriptor;

  const CollisionStarted2D = Descriptor.Event<Collision2DEvent>()(
    `${ns}/CollisionStarted2D` as 'Brought/CollisionStarted2D',
  ) as unknown as CollisionStarted2DEventDescriptor;
  const CollisionEnded2D = Descriptor.Event<Collision2DEvent>()(
    `${ns}/CollisionEnded2D` as 'Brought/CollisionEnded2D',
  ) as unknown as CollisionEnded2DEventDescriptor;
  const SensorEntered2D = Descriptor.Event<Sensor2DEvent>()(
    `${ns}/SensorEntered2D` as 'Brought/SensorEntered2D',
  ) as unknown as SensorEntered2DEventDescriptor;
  const SensorExited2D = Descriptor.Event<Sensor2DEvent>()(
    `${ns}/SensorExited2D` as 'Brought/SensorExited2D',
  ) as unknown as SensorExited2DEventDescriptor;
  const ContactForce2D = Descriptor.Event<ContactForce2DEvent>()(
    `${ns}/ContactForce2D` as 'Brought/ContactForce2D',
  ) as unknown as ContactForce2DEventDescriptor;

  const fragment = makeSchemaFragment({
    components: {
      RigidBody2D: RigidBody2D as unknown as Descriptor.ConstructedDescriptor<
        'component',
        'Brought/RigidBody2D',
        RigidBody2DData,
        RigidBody2DData,
        Descriptor.SchemaIssues
      >,
      Collider2D: Collider2D as unknown as Descriptor.ConstructedDescriptor<
        'component',
        'Brought/Collider2D',
        Collider2DData,
        Collider2DData,
        Descriptor.SchemaIssues
      >,
      Velocity2D: Velocity2D as unknown as Descriptor.ConstructedDescriptor<
        'component',
        'Brought/Velocity2D',
        Velocity2DData,
        Velocity2DData,
        Descriptor.SchemaIssues
      >,
    },
    events: {
      CollisionStarted2D:
        CollisionStarted2D as unknown as Descriptor.Descriptor<
          'event',
          'Brought/CollisionStarted2D',
          Collision2DEvent
        >,
      CollisionEnded2D: CollisionEnded2D as unknown as Descriptor.Descriptor<
        'event',
        'Brought/CollisionEnded2D',
        Collision2DEvent
      >,
      SensorEntered2D: SensorEntered2D as unknown as Descriptor.Descriptor<
        'event',
        'Brought/SensorEntered2D',
        Sensor2DEvent
      >,
      SensorExited2D: SensorExited2D as unknown as Descriptor.Descriptor<
        'event',
        'Brought/SensorExited2D',
        Sensor2DEvent
      >,
      ContactForce2D: ContactForce2D as unknown as Descriptor.Descriptor<
        'event',
        'Brought/ContactForce2D',
        ContactForce2DEvent
      >,
    },
  }) as unknown as Physics2DSchemaDefinition;

  const result: Physics2DFragment = {
    ...fragment,
    fragment,
    RigidBody: RigidBody2D,
    Collider: Collider2D,
    Velocity: Velocity2D,
    RigidBody2D,
    Collider2D,
    Velocity2D,
    CollisionStarted: CollisionStarted2D,
    CollisionEnded: CollisionEnded2D,
    SensorEntered: SensorEntered2D,
    SensorExited: SensorExited2D,
    ContactForce: ContactForce2D,
    CollisionStarted2D,
    CollisionEnded2D,
    SensorEntered2D,
    SensorExited2D,
    ContactForce2D,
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

/** Serializable configuration for a tracked 2D `KinematicCharacterController`. */
export interface CharacterController2DConfig {
  /** Small gap preserved between the character collider and obstacles (> 0). Defaults to `0.01`. */
  readonly offset?: number;
  /** World-space up direction used for slope and ground detection. Defaults to `{ x: 0, y: 1 }`. */
  readonly up?: Vec2Like;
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

function cloneCharacterConfig2D(
  config: CharacterController2DConfig,
): CharacterController2DConfig {
  return {
    ...(config.offset !== undefined ? { offset: config.offset } : {}),
    ...(config.up !== undefined
      ? { up: { x: config.up.x, y: config.up.y } }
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

function applyCharacterConfig2D(
  controller: RAPIER.KinematicCharacterController,
  config: CharacterController2DConfig,
): void {
  if (config.offset !== undefined) {
    controller.setOffset(config.offset);
  }
  if (config.up !== undefined) {
    controller.setUp({ x: config.up.x, y: config.up.y });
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

// ── Physics 2D Service & Rollback Snapshot ──────────────────────────────

/** Typed error returned when restoring a 2D physics rollback snapshot fails. */
export interface Physics2DRestoreError {
  readonly _tag: 'CorruptPhysicsSnapshot' | 'DisposedPhysicsWorld';
  readonly message: string;
}

/**
 * Immutable rollback snapshot capturing Rapier 2D WASM state plus ECS handle
 * registries, sensor metadata, and tracked character controller configurations.
 */
export interface PhysicsWorld2DSnapshot {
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
    readonly [number, CharacterController2DConfig]
  >;
}

/**
 * ECS-managed Rapier 2D physics service owning a `World`, `EventQueue`,
 * bidirectional `EntityId <-> Handle` registries, and tracked
 * `KinematicCharacterController` configs.
 */
export interface PhysicsWorld2DService {
  /** Active Rapier 2D `World`. Replaced on {@link reset} or {@link restoreSnapshot}. */
  readonly world: RAPIER.World;
  /** Active Rapier 2D `EventQueue` (`autoDrain: true`). */
  readonly eventQueue: RAPIER.EventQueue;
  /** Normalized world options used to create/reset the Rapier `World`. */
  readonly options: Readonly<CreateWorld2DOptions>;
  /** `true` once {@link dispose} has released all WASM resources. */
  readonly isDisposed: boolean;

  readonly entityToBody: ReadonlyMap<number, RAPIER.RigidBodyHandle>;
  readonly bodyToEntity: ReadonlyMap<RAPIER.RigidBodyHandle, number>;
  readonly entityToCollider: ReadonlyMap<number, RAPIER.ColliderHandle>;
  readonly colliderToEntity: ReadonlyMap<RAPIER.ColliderHandle, number>;
  readonly characterControllerConfigs: ReadonlyMap<
    number,
    CharacterController2DConfig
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
    config?: CharacterController2DConfig,
  ): RAPIER.KinematicCharacterController;
  removeCharacterController(entityId: number): void;

  /**
   * Synchronizes Rapier collider poses and broad-phase BVH without advancing
   * dynamics (`dt = 0` refresh) so scene queries (`raycastEntity2D`,
   * `overlapEntities2D`, `moveCharacter2D`) work immediately after spawning or
   * rebuilding a world.
   *
   * Because Rapier 0.21 runs a zero-dt `world.step(...)` to refresh broad-phase
   * and narrow-phase state, calling `syncBroadPhase()` **without** an
   * `eventQueue` intentionally suppresses initial overlap events (used by
   * `rebuildPhysicsWorld2D` after `Snapshot.restore` so restored overlaps do
   * not re-emit duplicate events). Pass `service.eventQueue` (or a custom
   * `RAPIER.EventQueue`) when calling after spawning new entities if initial
   * `CollisionStarted` / `SensorEntered` events should be preserved.
   */
  syncBroadPhase(eventQueue?: RAPIER.EventQueue): void;

  /** Captures an immutable rollback snapshot of the world, handle maps, and controller configs. */
  captureSnapshot(): PhysicsWorld2DSnapshot;

  /**
   * Restores a rollback snapshot, explicitly freeing the replaced WASM `World`
   * and its character controllers before reconstructing tracked controllers and
   * handle registries.
   */
  restoreSnapshot(
    snapshot: PhysicsWorld2DSnapshot,
  ): Result.Result<void, Physics2DRestoreError>;

  /**
   * Explicitly frees the current WASM `World` and controllers, creates a fresh
   * empty `World` with {@link options}, clears `eventQueue`, and clears all maps.
   */
  reset(): void;

  /** Explicitly frees all owned WASM resources (`World`, `EventQueue`, controllers). Idempotent. */
  dispose(): void;
}

/** Rollback-capable `Checkpoint.Rewindable` carrier wrapping {@link PhysicsWorld2DService}. */
export type RewindablePhysics2D = Checkpoint.Rewindable<
  PhysicsWorld2DService,
  PhysicsWorld2DSnapshot,
  Physics2DRestoreError
>;

/** Accepts either a plain {@link PhysicsWorld2DService} or a {@link RewindablePhysics2D}. */
export type Physics2DServiceLike = PhysicsWorld2DService | RewindablePhysics2D;

/** Unwraps a {@link Physics2DServiceLike} (plain service or `Checkpoint.Rewindable`) to its live {@link PhysicsWorld2DService}. */
export function resolvePhysicsWorld2D(
  serviceOrRewindable: Physics2DServiceLike,
): PhysicsWorld2DService {
  return Checkpoint.isRewindable(serviceOrRewindable)
    ? (serviceOrRewindable.current as PhysicsWorld2DService)
    : (serviceOrRewindable as PhysicsWorld2DService);
}

/**
 * Creates a {@link PhysicsWorld2DService} managing a Rapier 2D `World`,
 * `EventQueue`, bidirectional `EntityId <-> Handle` registries, and tracked
 * `KinematicCharacterController` configurations.
 *
 * Call `dispose()` during teardown to free WASM memory deterministically.
 */
export function createPhysicsWorld2DService(
  options: CreateWorld2DOptions = {},
): PhysicsWorld2DService {
  const normalizedOptions: Readonly<CreateWorld2DOptions> = Object.freeze(
    normalizeCreateWorld2DOptions(options),
  );
  let world = createWorld2D(normalizedOptions);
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
    CharacterController2DConfig
  >();

  const assertAlive = (): void => {
    if (disposed) {
      throw new Error(
        'PhysicsWorld2DService has been disposed and can no longer be used.',
      );
    }
  };

  const freeTrackedControllersOn = (targetWorld: RAPIER.World): void => {
    for (const controller of characterControllers.values()) {
      targetWorld.removeCharacterController(controller);
    }
    characterControllers.clear();
  };

  const service: PhysicsWorld2DService = {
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
      config?: CharacterController2DConfig,
    ): RAPIER.KinematicCharacterController {
      assertAlive();
      let controller = characterControllers.get(entityId);
      if (controller === undefined) {
        const effectiveConfig = cloneCharacterConfig2D(config ?? {});
        const offset = effectiveConfig.offset ?? 0.01;
        controller = world.createCharacterController(offset);
        applyCharacterConfig2D(controller, effectiveConfig);
        characterControllers.set(entityId, controller);
        characterControllerConfigs.set(entityId, effectiveConfig);
        return controller;
      }
      if (config !== undefined) {
        const prev = characterControllerConfigs.get(entityId) ?? {};
        const merged = cloneCharacterConfig2D({ ...prev, ...config });
        applyCharacterConfig2D(controller, merged);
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

    captureSnapshot(): PhysicsWorld2DSnapshot {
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
            [id, cloneCharacterConfig2D(cfg)] as readonly [
              number,
              CharacterController2DConfig,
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
      snapshot: PhysicsWorld2DSnapshot,
    ): Result.Result<void, Physics2DRestoreError> {
      if (disposed) {
        return Result.failure({
          _tag: 'DisposedPhysicsWorld',
          message: 'Cannot restore snapshot into a disposed PhysicsWorld2DService.',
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
          message: `Rapier 2D snapshot deserialization threw: ${error instanceof Error ? error.message : String(error)}`,
        });
      }

      if (restoredWorld === null || restoredWorld === undefined) {
        return Result.failure({
          _tag: 'CorruptPhysicsSnapshot',
          message: 'Rapier 2D World.restoreSnapshot returned null/undefined.',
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
        const cloned = cloneCharacterConfig2D(cfg);
        const controller = world.createCharacterController(
          cloned.offset ?? 0.01,
        );
        applyCharacterConfig2D(controller, cloned);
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

      world = createWorld2D(normalizedOptions);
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

function isPhysicsWorld2DService(
  value: unknown,
): value is PhysicsWorld2DService {
  return (
    typeof value === 'object' &&
    value !== null &&
    'captureSnapshot' in value &&
    'restoreSnapshot' in value &&
    'dispose' in value
  );
}

/**
 * Wraps a {@link PhysicsWorld2DService} in a leak-free Ritmo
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
 * Standard npm `@dimforge/rapier2d-compat` is NOT compiled with Rust's
 * `enhanced-determinism` feature. Same-architecture rollback is bit-identical;
 * cross-architecture networked rollback requires an `enhanced-determinism`
 * Rapier build verified via `Verify.acrossEngines`.
 */
export function createRewindablePhysics2D(
  serviceOrOptions?: PhysicsWorld2DService | CreateWorld2DOptions,
): RewindablePhysics2D {
  const service = isPhysicsWorld2DService(serviceOrOptions)
    ? serviceOrOptions
    : createPhysicsWorld2DService(serviceOrOptions);

  return Checkpoint.rewindable<
    PhysicsWorld2DService,
    PhysicsWorld2DSnapshot,
    Physics2DRestoreError
  >(service, {
    save: (current) => current.captureSnapshot(),
    restore: (saved) => {
      const restored = service.restoreSnapshot(saved);
      return restored.ok ? Result.success(service) : restored;
    },
  });
}

// ── Internal Rapier 2D Descriptor Builders ──────────────────────────────

function resolveActiveEvents2D(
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

function buildRigidBodyDesc2D(
  rb: RigidBody2DData,
  transform: Transform2DData,
  velocity?: Velocity2DData,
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

  desc.setTranslation(transform.x, transform.y);
  desc.setRotation(transform.rotation);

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
  }
  if (rb.lockTranslations === true) {
    desc.lockTranslations();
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
    desc.setLinvel(velocity.x, velocity.y);
    if (velocity.angular !== undefined) {
      desc.setAngvel(velocity.angular);
    }
  }

  return desc;
}

function buildColliderDesc2D(
  col: Collider2DData,
  transform: Transform2DData,
  hasParentBody: boolean,
): RAPIER.ColliderDesc {
  let desc: RAPIER.ColliderDesc;
  switch (col.shape.kind) {
    case 'cuboid':
      desc = RAPIER.ColliderDesc.cuboid(col.shape.hx, col.shape.hy);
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
  desc.setActiveEvents(resolveActiveEvents2D(col.activeEvents));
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
      desc.setTranslation(col.offset.x, col.offset.y);
    }
    if (col.rotationOffset !== undefined) {
      desc.setRotation(col.rotationOffset);
    }
  } else {
    if (col.offset !== undefined) {
      const c = Ops.cos(transform.rotation);
      const s = Ops.sin(transform.rotation);
      const rx = col.offset.x * c - col.offset.y * s;
      const ry = col.offset.x * s + col.offset.y * c;
      desc.setTranslation(transform.x + rx, transform.y + ry);
    } else {
      desc.setTranslation(transform.x, transform.y);
    }
    desc.setRotation(transform.rotation + (col.rotationOffset ?? 0));
  }

  return desc;
}

function createShape2D(shape: ColliderShape2D | RAPIER.Shape): RAPIER.Shape {
  if (shape instanceof RAPIER.Shape) {
    return shape;
  }
  switch (shape.kind) {
    case 'cuboid':
      return new RAPIER.Cuboid(shape.hx, shape.hy);
    case 'ball':
      return new RAPIER.Ball(shape.radius);
    case 'capsule':
      return new RAPIER.Capsule(shape.halfHeight, shape.radius);
  }
}

function spawnEntityPhysics2D(
  service: PhysicsWorld2DService,
  entityId: number,
  transform: Transform2DData,
  rb: RigidBody2DData | undefined,
  col: Collider2DData | undefined,
  vel: Velocity2DData | undefined,
): { readonly createdBody: boolean; readonly createdCollider: boolean } {
  let createdBody = false;
  let createdCollider = false;

  if (rb !== undefined && !service.entityToBody.has(entityId)) {
    const bodyDesc = buildRigidBodyDesc2D(rb, transform, vel);
    const body = service.world.createRigidBody(bodyDesc);
    service.registerEntityBody(entityId, body.handle);
    createdBody = true;
  }

  if (col !== undefined && !service.entityToCollider.has(entityId)) {
    const parentBody = service.getBodyForEntity(entityId);
    const colDesc = buildColliderDesc2D(col, transform, parentBody !== null);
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

/** Optional event descriptors written by {@link createPhysics2DSyncSystems}. */
export interface Physics2DSyncEventsConfig<S extends Schema.Any> {
  readonly collisionStarted?: Schema.EventDescriptor<S>;
  readonly collisionEnded?: Schema.EventDescriptor<S>;
  readonly sensorEntered?: Schema.EventDescriptor<S>;
  readonly sensorExited?: Schema.EventDescriptor<S>;
  readonly contactForce?: Schema.EventDescriptor<S>;
}

type AnyPhysics2DServiceDescriptor = Descriptor.Descriptor<
  'service',
  string,
  any
>;

type CheckedPhysics2DService<Svc extends AnyPhysics2DServiceDescriptor> =
  Descriptor.Descriptor.Value<Svc> extends Physics2DServiceLike
    ? Svc
    : 'physics service must provide PhysicsWorld2DService or RewindablePhysics2D';

/** Configuration options for {@link createPhysics2DSyncSystems}. */
export interface Physics2DSyncOptions<
  S extends Schema.Any,
  Root,
  PhysicsSvc extends AnyPhysics2DServiceDescriptor,
  When extends ReadonlyArray<Machine.Condition<Root>> = readonly [],
  Prefix extends string = 'Brought/Physics2D',
> {
  /** System name prefix (defaults to `'Brought/Physics2D'`). */
  readonly prefix?: Prefix;
  /** Service descriptor providing {@link PhysicsWorld2DService} or {@link RewindablePhysics2D}. */
  readonly physics: CheckedPhysics2DService<PhysicsSvc>;
  /** 2D transform component descriptor (e.g. `t2d.Transform`). */
  readonly transform: Schema.ComponentDescriptor<S>;
  /**
   * Optional previous-tick transform component descriptor (e.g. `t2d.PreviousTransform`).
   * Updated before stepping so `RenderSync.interpolate` stays smooth automatically.
   */
  readonly previousTransform?: Schema.ComponentDescriptor<S>;
  /** Optional fragment shorthand supplying `RigidBody`, `Collider`, `Velocity`, and all 5 events. */
  readonly fragment?: Physics2DFragment<any, any>;
  /** RigidBody2D component descriptor (required unless `fragment` is passed). */
  readonly rigidBody?: Schema.ComponentDescriptor<S>;
  /** Collider2D component descriptor (required unless `fragment` is passed). */
  readonly collider?: Schema.ComponentDescriptor<S>;
  /** Optional Velocity2D component descriptor. */
  readonly velocity?: Schema.ComponentDescriptor<S>;
  /** Optional typed physics event descriptors (auto-populated from `fragment` when omitted). */
  readonly events?: Physics2DSyncEventsConfig<S>;
  /** Optional Ritmo run conditions gating all 5 sync systems. */
  readonly when?: When;
}

/** Concrete 5-step tuple schedule type compatible with `runtime.tick` and `Checkpoint.take`. */
export type Physics2DSyncSchedule<
  S extends Schema.Any,
  Root,
  Needs extends Requirement.Requirement,
  Prefix extends string = 'Brought/Physics2D',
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

/** Bundle of individual sync systems and combined schedule returned by {@link createPhysics2DSyncSystems}. */
export interface Physics2DSyncSystems<
  S extends Schema.Any,
  Root,
  Needs extends Requirement.Requirement,
  Prefix extends string = 'Brought/Physics2D',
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
  readonly schedule: Physics2DSyncSchedule<S, Root, Needs, Prefix>;
}

/**
 * Builds the 5 deterministic Rapier 2D <-> ECS synchronization systems:
 * 1. `Cleanup`: checks `.lagged()` BEFORE `.all()` on `despawned`/`removed`
 *    streams, reconciling the full live set if lagged, and frees removed bodies/colliders.
 * 2. `Spawn`: creates Rapier bodies & colliders for untracked entities in `eachById` order.
 * 3. `PreStep`: pushes kinematic body targets & velocities from ECS -> Rapier in `eachById` order.
 * 4. `Step`: snapshots `PreviousTransform` (if configured), calls `world.step(eventQueue)`,
 *    and pulls transforms & velocities back into ECS in `eachById` order.
 * 5. `Events`: drains `EventQueue` collision and contact-force events, resolves
 *    `ColliderHandle -> EntityId`, sorts deterministically by `(entityIdA, entityIdB)`,
 *    and emits typed Ritmo ECS events.
 *
 * @remarks
 * **ECS <-> Rapier Sync Behavioral Contracts**:
 * - **Dynamic body velocity writes**: `PreStep` pushes `Velocity2D` from ECS -> Rapier
 *   only for `kinematicVelocity` bodies (and `Transform2D` for `kinematicPosition`
 *   bodies). Direct ECS writes to `Velocity2D` on `dynamic` bodies are overwritten by
 *   `Step` pulling Rapier's solved velocity — apply runtime impulses/velocities to
 *   dynamic bodies via `service.getBodyForEntity(id)?.setLinvel(...)` or `applyImpulse(...)`.
 * - **Post-spawn component edits**: `RigidBody2D` and `Collider2D` components are read
 *   when first spawned (or during `rebuildPhysicsWorld2D`). Subsequent in-place edits
 *   to those ECS components are NOT automatically pushed back to existing Rapier
 *   handles; mutate the live Rapier body/collider directly, remove & re-add the
 *   component, or invoke `rebuildPhysicsWorld2D`.
 */
export function createPhysics2DSyncSystems<
  S extends Schema.Any,
  Root,
  const PhysicsSvc extends AnyPhysics2DServiceDescriptor,
  const When extends ReadonlyArray<Machine.Condition<Root>> = readonly [],
  const Prefix extends string = 'Brought/Physics2D',
>(
  Game: Schema.Game<S, Root>,
  options: Physics2DSyncOptions<S, Root, PhysicsSvc, When, Prefix>,
): Physics2DSyncSystems<
  S,
  Root,
  PhysicsSvc | Machine.ConditionNeedsFromConditions<When>,
  Prefix
> {
  type Needs = PhysicsSvc | Machine.ConditionNeedsFromConditions<When>;

  const prefix = (options.prefix ?? 'Brought/Physics2D') as Prefix;
  const rigidBodyDesc = (options.rigidBody ??
    options.fragment?.RigidBody) as Schema.ComponentDescriptor<S> | undefined;
  const colliderDesc = (options.collider ??
    options.fragment?.Collider) as Schema.ComponentDescriptor<S> | undefined;

  if (rigidBodyDesc === undefined || colliderDesc === undefined) {
    throw new Error(
      'createPhysics2DSyncSystems requires `fragment` or both `rigidBody` and `collider` component descriptors.',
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
      const physics = resolvePhysicsWorld2D(services.physics);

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
      const physics = resolvePhysicsWorld2D(services.physics);
      queries.entities.eachById((batch: any, i: number) => {
        const rb = batch.rigidBody?.[i] as RigidBody2DData | undefined;
        const col = batch.collider?.[i] as Collider2DData | undefined;
        if (rb === undefined && col === undefined) {
          return;
        }
        const entityId = batch.entities[i] as number;
        const transform = batch.transform[i] as Transform2DData;
        const vel = batch.velocity?.[i] as Velocity2DData | undefined;
        spawnEntityPhysics2D(physics, entityId, transform, rb, col, vel);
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
      const physics = resolvePhysicsWorld2D(services.physics);
      queries.bodies.eachById((batch: any, i: number) => {
        const rb = batch.rigidBody[i] as RigidBody2DData;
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
          const t = batch.transform[i] as Transform2DData;
          body.setNextKinematicTranslation({ x: t.x, y: t.y });
          body.setNextKinematicRotation(t.rotation);
        } else {
          const vel = batch.velocity?.[i] as Velocity2DData | undefined;
          if (vel !== undefined) {
            body.setLinvel({ x: vel.x, y: vel.y }, true);
            if (vel.angular !== undefined) {
              body.setAngvel(vel.angular, true);
            }
          }
        }
      });
    },
  );

  // 4. Step + Pull Pass (step world, pull transforms & velocities in eachById order)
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
      const physics = resolvePhysicsWorld2D(services.physics);

      if (prevTransformDesc !== undefined) {
        queries.bodies.eachById((batch: any, i: number) => {
          const rb = batch.rigidBody[i] as RigidBody2DData;
          if (rb.type === 'fixed') {
            return;
          }
          const cur = batch.transform[i] as Transform2DData;
          const entityId = batch.entities[i] as number;
          const body = physics.getBodyForEntity(entityId);
          if (body === null) {
            batch.previousTransform[i] = cur;
            return;
          }
          const prePos = body.translation();
          const preRot = body.rotation();
          batch.previousTransform[i] = {
            x: prePos.x,
            y: prePos.y,
            rotation: preRot,
            scaleX: cur.scaleX,
            scaleY: cur.scaleY,
          };
        });
      }

      physics.world.step(physics.eventQueue);

      queries.bodies.eachById((batch: any, i: number) => {
        const rb = batch.rigidBody[i] as RigidBody2DData;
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
        const cur = batch.transform[i] as Transform2DData;
        batch.transform[i] = {
          x: pos.x,
          y: pos.y,
          rotation: rot,
          scaleX: cur.scaleX,
          scaleY: cur.scaleY,
        };
      });

      if (velocityDesc !== undefined) {
        queries.velocities.eachById((batch: any, i: number) => {
          const rb = batch.rigidBody[i] as RigidBody2DData;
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
            x: lv.x,
            y: lv.y,
            angular: av,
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
      const physics = resolvePhysicsWorld2D(services.physics);
      const startedCollisions: Collision2DEvent<Root>[] = [];
      const endedCollisions: Collision2DEvent<Root>[] = [];
      const enteredSensors: Sensor2DEvent<Root>[] = [];
      const exitedSensors: Sensor2DEvent<Root>[] = [];
      const contactForces: ContactForce2DEvent<Root>[] = [];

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

          const payload: Sensor2DEvent<Root> = {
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

        const payload: Collision2DEvent<Root> = {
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
          totalForce: { x: tf.x * sign, y: tf.y * sign },
          totalForceMagnitude: ev.totalForceMagnitude(),
          maxForceDirection: { x: mfd.x * sign, y: mfd.y * sign },
          maxForceMagnitude: ev.maxForceMagnitude(),
        });
      });

      const cmpCollision = (
        a: Collision2DEvent<Root>,
        b: Collision2DEvent<Root>,
      ): number =>
        a.entityIdA - b.entityIdA ||
        a.entityIdB - b.entityIdB ||
        a.colliderA - b.colliderA ||
        a.colliderB - b.colliderB;

      const cmpSensor = (
        a: Sensor2DEvent<Root>,
        b: Sensor2DEvent<Root>,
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
  ) as Physics2DSyncSchedule<S, Root, Needs, Prefix>;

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

/** Options for {@link rebuildPhysicsWorld2D}. */
export interface RebuildPhysicsWorld2DOptions<
  S extends Schema.Any,
  Root,
> {
  readonly game: Schema.Game<S, Root>;
  readonly runtime: Runtime.Runtime<S, any, any, Root, any>;
  readonly physics: Physics2DServiceLike;
  readonly transform: Schema.ComponentDescriptor<S>;
  readonly fragment?: Physics2DFragment<any, any>;
  readonly rigidBody?: Schema.ComponentDescriptor<S>;
  readonly collider?: Schema.ComponentDescriptor<S>;
  readonly velocity?: Schema.ComponentDescriptor<S>;
  /**
   * When `true` (default), re-attaches tracked character controllers for any
   * entity id that still exists in the rebuilt world.
   */
  readonly preserveCharacterControllers?: boolean;
}

/** Summary returned by {@link rebuildPhysicsWorld2D}. */
export interface RebuildPhysicsWorld2DResult {
  readonly bodiesCreated: number;
  readonly collidersCreated: number;
  readonly controllersRestored: number;
}

/**
 * Tears down and cleanly rebuilds the Rapier 2D `World`, handle registries,
 * broad-phase BVH, and surviving character controllers from a restored Ritmo
 * ECS `Runtime` (e.g. immediately after `Snapshot.restore(runtime, save)`).
 *
 * Calls `service.syncBroadPhase()` without an `eventQueue` so restored
 * overlapping bodies do not re-emit duplicate `CollisionStarted`/`SensorEntered`
 * events. Re-reads all ECS `RigidBody2D`/`Collider2D` components from scratch.
 */
export function rebuildPhysicsWorld2D<S extends Schema.Any, Root>(
  options: RebuildPhysicsWorld2DOptions<S, Root>,
): RebuildPhysicsWorld2DResult {
  if (!isPhysics2DInitialized()) {
    throw new Error(
      'Brought physics2d is not initialized. Call and await initPhysics2D() before rebuildPhysicsWorld2D().',
    );
  }

  const rigidBodyDesc = (options.rigidBody ??
    options.fragment?.RigidBody) as Schema.ComponentDescriptor<S> | undefined;
  const colliderDesc = (options.collider ??
    options.fragment?.Collider) as Schema.ComponentDescriptor<S> | undefined;
  if (rigidBodyDesc === undefined || colliderDesc === undefined) {
    throw new Error(
      'rebuildPhysicsWorld2D requires `fragment` or both `rigidBody` and `collider` component descriptors.',
    );
  }
  const velocityDesc = (options.velocity ??
    options.fragment?.Velocity) as Schema.ComponentDescriptor<S> | undefined;

  const service = resolvePhysicsWorld2D(options.physics);
  const preserveControllers = options.preserveCharacterControllers ?? true;
  const savedControllers = preserveControllers
    ? Array.from(service.characterControllerConfigs.entries())
        .sort((a, b) => a[0] - b[0])
        .map(
          ([id, cfg]) =>
            [id, cloneCharacterConfig2D(cfg)] as readonly [
              number,
              CharacterController2DConfig,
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
    readonly transform: Transform2DData;
    readonly rigidBody: RigidBody2DData | undefined;
    readonly collider: Collider2DData | undefined;
    readonly velocity: Velocity2DData | undefined;
  }

  const readPhysicsInspector = Insp(
    'Brought/Physics2D/RebuildInspect',
    {
      queries: { entities: Q({ selection }) },
    },
    ({ queries }) => {
      const rows: RebuiltRow[] = [];
      queries.entities.eachById((batch: any, i: number) => {
        const rb = batch.rigidBody?.[i] as RigidBody2DData | undefined;
        const col = batch.collider?.[i] as Collider2DData | undefined;
        if (rb === undefined && col === undefined) {
          return;
        }
        rows.push({
          id: batch.entities[i] as number,
          transform: batch.transform[i] as Transform2DData,
          rigidBody: rb,
          collider: col,
          velocity: batch.velocity?.[i] as Velocity2DData | undefined,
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
    const { createdBody, createdCollider } = spawnEntityPhysics2D(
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

/** Options for {@link raycastEntity2D} and {@link raycastAllEntities2D}. */
export interface Raycast2DOptions {
  readonly origin: Vec2Like;
  readonly dir: Vec2Like;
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

/** Entity-typed 2D raycast hit record. */
export interface EntityRaycastHit2D {
  readonly entityId: number;
  readonly colliderHandle: RAPIER.ColliderHandle;
  readonly toi: number;
  readonly point: Vec2Like;
  readonly normal: Vec2Like;
}

function buildQueryFilters2D(
  service: PhysicsWorld2DService,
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
 * Casts a 2D ray and returns ALL intersecting ECS entities sorted
 * deterministically by ascending `(toi, entityId, colliderHandle)`.
 */
export function raycastAllEntities2D(
  physics: Physics2DServiceLike,
  options: Raycast2DOptions,
): readonly EntityRaycastHit2D[] {
  const service = resolvePhysicsWorld2D(physics);
  const ray = new RAPIER.Ray(
    { x: options.origin.x, y: options.origin.y },
    { x: options.dir.x, y: options.dir.y },
  );
  const solid = options.solid ?? true;
  const { excludeCollider, excludeBody, predicate } = buildQueryFilters2D(
    service,
    options.excludeEntityId,
    options.filterEntity,
  );

  const hits: EntityRaycastHit2D[] = [];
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
        },
        normal: {
          x: intersection.normal.x,
          y: intersection.normal.y,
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
 * Casts a 2D ray and returns the closest intersecting ECS entity (breaking
 * equal-`toi` ties deterministically by ascending `entityId`), or `null`.
 */
export function raycastEntity2D(
  physics: Physics2DServiceLike,
  options: Raycast2DOptions,
): EntityRaycastHit2D | null {
  const hits = raycastAllEntities2D(physics, options);
  return hits.length > 0 ? hits[0]! : null;
}

/** Options for {@link overlapEntities2D}. */
export interface Overlap2DOptions {
  readonly position: Vec2Like;
  /** Shape rotation in radians. Defaults to `0`. */
  readonly rotation?: number;
  readonly shape: ColliderShape2D | RAPIER.Shape;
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
 * Finds all ECS entities overlapping a 2D shape query, deduplicated and sorted
 * strictly by ascending `entityId`.
 */
export function overlapEntities2D(
  physics: Physics2DServiceLike,
  options: Overlap2DOptions,
): readonly number[] {
  const service = resolvePhysicsWorld2D(physics);
  const rapierShape = createShape2D(options.shape);
  const { excludeCollider, excludeBody, predicate } = buildQueryFilters2D(
    service,
    options.excludeEntityId,
    options.filterEntity,
  );

  const entityIds = new Set<number>();
  service.world.intersectionsWithShape(
    { x: options.position.x, y: options.position.y },
    options.rotation ?? 0,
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

/** Options for {@link moveCharacter2D}. */
export interface CharacterMove2DOptions {
  /** Desired translation delta for this fixed step. */
  readonly desiredTranslation: Vec2Like;
  /** Optional character controller config applied when creating/updating the tracked controller. */
  readonly config?: CharacterController2DConfig;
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

/** Single obstacle collision reported by {@link moveCharacter2D}. */
export interface CharacterCollision2DInfo {
  readonly entityId: number | null;
  readonly colliderHandle: RAPIER.ColliderHandle | null;
  readonly toi: number;
  readonly normal: Vec2Like;
  readonly witness: Vec2Like;
}

/** Result returned by {@link moveCharacter2D}. */
export interface CharacterMove2DResult {
  /** Resolved displacement after obstacle sliding / autostepping. */
  readonly movement: Vec2Like;
  /** Resulting target world position (`currentPosition + movement`). */
  readonly nextPosition: Vec2Like;
  /** Whether Rapier detected ground beneath the character. */
  readonly grounded: boolean;
  /** Obstacles hit during the sweep. */
  readonly collisions: readonly CharacterCollision2DInfo[];
}

/**
 * Computes obstacle-aware kinematic character movement for an ECS entity using
 * a tracked Rapier 2D `KinematicCharacterController` (which automatically
 * persists across rollbacks and `rebuildPhysicsWorld2D`).
 */
export function moveCharacter2D(
  physics: Physics2DServiceLike,
  entityId: number,
  options: CharacterMove2DOptions,
): CharacterMove2DResult {
  const service = resolvePhysicsWorld2D(physics);
  const collider = service.getColliderForEntity(entityId);
  if (collider === null) {
    throw new Error(
      `moveCharacter2D: entity ${entityId} has no registered Rapier 2D collider.`,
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
    { x: options.desiredTranslation.x, y: options.desiredTranslation.y },
    options.filterFlags,
    options.filterGroups,
    predicate,
  );

  const computed = controller.computedMovement();
  const movement: Vec2Like = { x: computed.x, y: computed.y };
  const grounded = controller.computedGrounded();

  const collisions: CharacterCollision2DInfo[] = [];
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
      normal: { x: c.normal1.x, y: c.normal1.y },
      witness: { x: c.witness1.x, y: c.witness1.y },
    });
  }

  const body = service.getBodyForEntity(entityId);
  const basePos = body !== null ? body.translation() : collider.translation();
  const nextPosition: Vec2Like = {
    x: basePos.x + movement.x,
    y: basePos.y + movement.y,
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
