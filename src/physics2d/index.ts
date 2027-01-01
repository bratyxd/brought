/**
 * `brought/physics2d` — deterministic Rapier 2D physics wrapper, collision
 * layers, and full Ritmo ECS integration built on `@dimforge/rapier2d-compat`
 * (base64-inlined WASM; zero bundler plugins, works identically in Vite dev,
 * Electron ASAR, and headless Node Vitest).
 *
 * @remarks
 * **Determinism & Cross-Architecture Caveat**:
 * Standard npm `@dimforge/rapier2d-compat` is NOT compiled with Rust's
 * `enhanced-determinism` feature. Same-architecture runs are bit-identical
 * when stepped with fixed `timestep` and deterministic `eachById` sync;
 * cross-architecture rollback requires a custom `enhanced-determinism` WASM
 * build verified with `@typeonce/ritmo-devtools` (`Verify.acrossEngines`).
 */
import RAPIER from '@dimforge/rapier2d-compat';

export * from '@dimforge/rapier2d-compat';
export { RAPIER };

export {
  DEFAULT_GRAVITY_2D,
  createWorld2D,
  initPhysics2D,
  isPhysics2DInitialized,
  type CreateWorld2DOptions,
  type Rapier2DModule,
} from './world';

export {
  FULL_COLLISION_MASK,
  MAX_COLLISION_LAYERS,
  defineCollisionLayers,
  type CollisionLayerInput,
  type CollisionLayers,
} from './layers';

export {
  VELOCITY_2D_ZERO,
  activeEventsModeSchema,
  collider2DSchema,
  colliderShape2DSchema,
  createPhysics2DFragment,
  createPhysics2DSyncSystems,
  createPhysicsWorld2DService,
  createRewindablePhysics2D,
  moveCharacter2D,
  overlapEntities2D,
  raycastAllEntities2D,
  raycastEntity2D,
  rebuildPhysicsWorld2D,
  resolvePhysicsWorld2D,
  rigidBody2DSchema,
  rigidBodyTypeSchema,
  velocity2DSchema,
  type ActiveEventsInput,
  type CharacterCollision2DInfo,
  type CharacterController2DConfig,
  type CharacterControllerAutostepConfig,
  type CharacterMove2DOptions,
  type CharacterMove2DResult,
  type Collider2DComponentDescriptor,
  type Collider2DData,
  type ColliderShape2D,
  type Collision2DEvent,
  type CollisionEnded2DEventDescriptor,
  type CollisionStarted2DEventDescriptor,
  type ContactForce2DEvent,
  type ContactForce2DEventDescriptor,
  type EntityRaycastHit2D,
  type Overlap2DOptions,
  type Physics2DFragment,
  type Physics2DRestoreError,
  type Physics2DSchemaDefinition,
  type Physics2DServiceLike,
  type Physics2DSyncEventsConfig,
  type Physics2DSyncOptions,
  type Physics2DSyncSchedule,
  type Physics2DSyncSystems,
  type PhysicsWorld2DService,
  type PhysicsWorld2DSnapshot,
  type Raycast2DOptions,
  type RebuildPhysicsWorld2DOptions,
  type RebuildPhysicsWorld2DResult,
  type RewindablePhysics2D,
  type RigidBody2DComponentDescriptor,
  type RigidBody2DData,
  type RigidBodyKind,
  type Sensor2DEvent,
  type SensorEntered2DEventDescriptor,
  type SensorExited2DEventDescriptor,
  type Velocity2DComponentDescriptor,
  type Velocity2DData,
} from './ecs';
