/**
 * `brought/physics3d` — deterministic Rapier 3D physics wrapper, collision
 * layers, heightfield helpers, and full Ritmo ECS integration built on
 * `@dimforge/rapier3d-compat` (base64-inlined WASM; zero bundler plugins,
 * works identically in Vite dev, Electron ASAR, and headless Node Vitest).
 *
 * @remarks
 * **Determinism & Cross-Architecture Caveat**:
 * Standard npm `@dimforge/rapier3d-compat` is NOT compiled with Rust's
 * `enhanced-determinism` feature. Same-architecture runs are bit-identical
 * when stepped with fixed `timestep` and deterministic `eachById` sync;
 * cross-architecture rollback requires a custom `enhanced-determinism` WASM
 * build verified with `@typeonce/ritmo-devtools` (`Verify.acrossEngines`).
 */
import RAPIER from '@dimforge/rapier3d-compat';

export * from '@dimforge/rapier3d-compat';
export { RAPIER };

export {
  DEFAULT_GRAVITY_3D,
  createWorld3D,
  initPhysics3D,
  isPhysics3DInitialized,
  type CreateWorld3DOptions,
  type Rapier3DModule,
} from './world';

export {
  FULL_COLLISION_MASK,
  MAX_COLLISION_LAYERS,
  defineCollisionLayers,
  type CollisionLayerInput,
  type CollisionLayers,
} from './layers';

export {
  VELOCITY_3D_ZERO,
  activeEventsModeSchema,
  collider3DSchema,
  colliderShape3DSchema,
  createHeightfieldCollider3D,
  createPhysics3DFragment,
  createPhysics3DSyncSystems,
  createPhysicsWorld3DService,
  createRewindablePhysics3D,
  moveCharacter3D,
  overlapEntities3D,
  raycastAllEntities3D,
  raycastEntity3D,
  rebuildPhysicsWorld3D,
  resolvePhysicsWorld3D,
  rigidBody3DSchema,
  rigidBodyTypeSchema,
  velocity3DSchema,
  type ActiveEventsInput,
  type CharacterCollision3DInfo,
  type CharacterController3DConfig,
  type CharacterControllerAutostepConfig,
  type CharacterMove3DOptions,
  type CharacterMove3DResult,
  type Collider3DComponentDescriptor,
  type Collider3DData,
  type ColliderShape3D,
  type Collision3DEvent,
  type CollisionEnded3DEventDescriptor,
  type CollisionStarted3DEventDescriptor,
  type ContactForce3DEvent,
  type ContactForce3DEventDescriptor,
  type CreateHeightfieldCollider3DOptions,
  type EntityRaycastHit3D,
  type HeightfieldCollider3DResult,
  type Overlap3DOptions,
  type Physics3DFragment,
  type Physics3DRestoreError,
  type Physics3DSchemaDefinition,
  type Physics3DServiceLike,
  type Physics3DSyncEventsConfig,
  type Physics3DSyncOptions,
  type Physics3DSyncSchedule,
  type Physics3DSyncSystems,
  type PhysicsWorld3DService,
  type PhysicsWorld3DSnapshot,
  type Raycast3DOptions,
  type RebuildPhysicsWorld3DOptions,
  type RebuildPhysicsWorld3DResult,
  type RewindablePhysics3D,
  type RigidBody3DComponentDescriptor,
  type RigidBody3DData,
  type RigidBodyKind,
  type Sensor3DEvent,
  type SensorEntered3DEventDescriptor,
  type SensorExited3DEventDescriptor,
  type Velocity3DComponentDescriptor,
  type Velocity3DData,
} from './ecs';
