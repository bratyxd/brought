// CRITICAL: Side-effect import `@pixi/3d` at module load BEFORE any `Application.init()` call!
import '@pixi/3d';

/**
 * `brought/render3d` — Opt-in 3D rendering module built on `@pixi/3d` and PixiJS v8.
 *
 * Importing `brought/render3d` registers `@pixi/3d` WebGPU and WebGL2 renderer
 * pipes before `Application.init()`. Pure 2D games that only import `brought/render`
 * never load `@pixi/3d`.
 */

export * as PIXI3D from '@pixi/3d';
export {
  AmbientLight,
  Animation,
  AnimationPlayer,
  AnimationState,
  BaseMaterial3D,
  BatchedMesh3D,
  Box,
  Camera3D,
  CapsuleGeometry,
  ColorCubeTexture,
  ConeGeometry,
  Container3D,
  ContainerTexture,
  CubeGeometry,
  CylinderGeometry,
  DirectionalLight,
  FlatMaterial,
  Frustum,
  Geometry3D,
  IcosahedronGeometry,
  Material3D,
  Matrix4,
  Mesh3D,
  Model3D,
  ParticleContainer3D,
  PhongMaterial,
  Plane,
  PlaneGeometry,
  PointLight,
  PostEffect,
  Quaternion,
  Ray,
  RenderPassBit,
  Scene3DSource,
  Skeleton,
  Sphere,
  SphereGeometry,
  SpotLight,
  Sprite3D,
  TorusGeometry,
  Vector3,
  View3D,
  createLightingBit,
  createRaycastHit3D,
  dracoDecoderUrls,
  mathConstantsBit,
  packParticleColor,
  setDracoDecoderPath,
  srgbToLinear,
  type Container3DOptions,
  type Destroy3DOptions,
  type EffectFragment,
  type EffectIO,
  type EffectStage,
  type Fog,
  type Hemisphere,
  type Material3DOptions,
  type Mesh3DOptions,
  type Model3DOptions,
  type PostEffectOptions,
  type RaycastHit3D,
  type ShaderBit,
  type ShadowFilter,
  type ShadowQuality,
  type ToneMapping,
  type View3DOptions,
} from '@pixi/3d';

export * as PIXI3DExtras from '@pixi/3d/extras';
export {
  BloomEffect,
  BoxShape,
  ConeShape,
  DepthMapViewer,
  DepthOfFieldEffect,
  FPSCamera,
  FxaaEffect,
  GraphDebugOverlay,
  GrassPipe,
  MotionBlurEffect,
  OrbitCamera,
  OutlinePass,
  ParticleSystem3D,
  PointShape,
  PortalMaterial,
  PortalPass,
  RibbonGeometry,
  SphereShape,
  SsaoEffect,
  TintEffect,
  ToonMaterial,
  TransformGizmo,
  VelocityViewer,
  WireframePass,
  dissolveBit,
  type FPSCameraOptions,
  type OrbitCameraOptions,
  type ParticleSystem3DOptions,
} from '@pixi/3d/extras';

export {
  type BroughtDracoDecoderPathConfig,
  type BroughtDracoDecoderUrls,
  type HeightfieldData,
  type QuatLike,
  type Transform3DData,
  type Vec3Like,
} from '../shared/types';

export {
  createBroughtRenderer3D,
  resolveDracoDecoderUrl,
  type BroughtRenderer3D,
  type BroughtRenderer3DHandle,
  type BroughtRenderer3DOptions,
  type CreateBroughtRenderer3DOptions,
  type DracoDecoderPathConfig,
} from './renderer3d';

export {
  Pixi3DNodeRegistry,
  raycastAll3D,
  type Container3DLike,
  type Pixi3DNodeRegistryOptions,
  type RaycastAll3DOptions,
} from './Pixi3DNodeRegistry';

export {
  createEntityPicker,
  createNodePool,
  type CreateNodePoolOptions,
  type EntityPicker,
  type NodePool,
  type PickableEventLike,
  type PickableHitLike,
} from '../render/PixiNodeRegistry';

export {
  applyTransform3D,
  blendTransform3D,
  type Transform3DTarget,
} from './transform3d';

export {
  createUpdatableScheduler,
  stepUpdatables as stepPixi3DUpdatables,
  type ManagedUpdatable,
  type RenderUpdatable as Pixi3DUpdatable,
  type UpdatableScheduler,
  type UpdatableSchedulerOptions,
} from '../render/updatables';

export {
  createChaseCamera3D,
  createIsometricCamera3D,
  unprojectPointerToRay3,
  type Camera3DCollisionPullback,
  type ChaseCamera3DHandle,
  type ChaseCamera3DOptions,
  type ChaseCamera3DState,
  type IsometricBoundsXZ,
  type IsometricCamera3DHandle,
  type IsometricCamera3DOptions,
} from './camera3d';

export {
  createAssetScope3D,
  createBoneSocketSync,
  disposeModel3DClonedMaterials,
  dissolveModel3D,
  normalizeModel3D,
  prewarmAssetBvh,
  trackClonedMaterials,
  type AssetScope3DBundleOptions,
  type AssetScope3DEntry,
  type AssetScope3DOptions,
  type AssetScope3D,
  type BoneSocketModelTarget,
  type BoneSocketOffset,
  type BoneSocketSync,
  type BoneSocketSyncOptions,
  type DissolveModel3DController,
  type DissolveModel3DOptions,
  type Model3DMaterialTarget,
  type NormalizeModel3DOptions,
  type NormalizeModel3DResult,
  type NormalizeModel3DTarget,
} from './assets3d';

export {
  DualPostEffect,
  applyLightingPreset,
  createDualPostEffect,
  createDualShaderBit,
  type AppliedLightingPreset,
  type ApplyLightingPresetOptions,
  type DualPostEffectOptions,
  type DualShaderBitInput,
  type DualShaderBitStage,
  type LightingPresetName,
} from './shaders3d';

export {
  DEFAULT_QUALITY_TIER_PROFILES,
  createQualityTierController,
  type QualityTier,
  type QualityTierController,
  type QualityTierControllerOptions,
  type QualityTierPasses,
  type QualityTierProfile,
  type QualityTierState,
} from '../render/shaders';

export {
  createModelAnimator3D,
  type ModelAnimator3D,
  type ModelAnimator3DOptions,
  type ModelClipPlayOptions,
  type ModelOneShotOptions,
} from './animation3d';

export {
  createHeightfieldMesh3D,
  type HeightfieldMesh3DOptions,
  type HeightfieldMesh3DResult,
} from './heightfield3d';

export {
  createPhysicsDebugDraw3D,
  type PhysicsDebugDraw3DHandle,
  type PhysicsDebugDraw3DOptions,
} from './debug3d';
export type { RapierDebugRenderBuffers } from '../render/debug';

export { WorldLabelLayer } from './world-label';
