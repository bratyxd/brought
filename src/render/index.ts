// CRITICAL: Side-effect import `@pixi/3d` at module load BEFORE any `Application.init()` call!
import '@pixi/3d';

export * as PIXI from 'pixi.js';
export {
  AnimatedSprite,
  Application,
  Assets,
  BitmapFont,
  BitmapText,
  BlurFilter,
  Color,
  ColorMatrixFilter,
  Container,
  Filter,
  Graphics,
  GraphicsContext,
  HTMLText,
  Matrix,
  Mesh,
  MeshGeometry,
  NineSliceSprite,
  Particle,
  ParticleContainer,
  Point,
  Rectangle,
  RenderLayer,
  RenderTexture,
  Sprite,
  Spritesheet,
  Text,
  TextStyle,
  Texture,
  Ticker,
  TilingSprite,
  type ApplicationOptions,
  type ColorSource,
  type ContainerChild,
  type DestroyOptions,
  type FederatedPointerEvent,
  type Renderer,
  type Size,
  type TickerCallback,
} from 'pixi.js';

export * as PIXI3D from '@pixi/3d';
export {
  AmbientLight,
  Animation,
  AnimationPlayer,
  AnimationState,
  BatchedMesh3D,
  Box,
  Camera3D,
  CapsuleGeometry,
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
  dracoDecoderUrls,
  setDracoDecoderPath,
  type Container3DOptions,
  type Destroy3DOptions,
  type Fog,
  type Hemisphere,
  type Material3DOptions,
  type Mesh3DOptions,
  type Model3DOptions,
  type ToneMapping,
  type View3DOptions,
} from '@pixi/3d';

export * as PIXI3DExtras from '@pixi/3d/extras';
export {
  BloomEffect,
  DepthOfFieldEffect,
  FPSCamera,
  FxaaEffect,
  GrassPipe,
  MotionBlurEffect,
  OrbitCamera,
  OutlinePass,
  ParticleSystem3D,
  PortalMaterial,
  PortalPass,
  RibbonGeometry,
  SsaoEffect,
  TintEffect,
  ToonMaterial,
  TransformGizmo,
  dissolveBit,
  type FPSCameraOptions,
  type OrbitCameraOptions,
  type ParticleSystem3DOptions,
} from '@pixi/3d/extras';

export { PixiNodeRegistry } from '@typeonce/ritmo-pixi';
export { NodeRegistry, RenderSync } from '@typeonce/ritmo-render';

export {
  DEFAULT_BROUGHT_RENDERER_CONFIG,
  type BroughtRendererBackend,
  type BroughtRendererConfig,
  type QuatLike,
  type Transform2DData,
  type Transform3DData,
  type Vec2Like,
  type Vec3Like,
} from '../shared/types';

export {
  assertRendererBackend,
  isBroughtDesktopRuntime,
  resolveRendererPreference,
  type AssertRendererBackendOptions,
} from './preference';

export {
  createBroughtRenderer,
  type BroughtRendererHandle,
  type CreateBroughtRendererOptions,
  type DracoDecoderPathConfig,
} from './renderer';

export {
  Pixi3DNodeRegistry,
  type Container3DLike,
  type Pixi3DNodeRegistryOptions,
} from './Pixi3DNodeRegistry';

export {
  applyTransform3D,
  blendTransform3D,
  type Transform3DTarget,
} from './transform3d';

export { stepPixi3DUpdatables, type Pixi3DUpdatable } from './updatables';
