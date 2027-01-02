/**
 * `brought/render` — Pure 2D WebGPU-first PixiJS v8 rendering module.
 *
 * Intentionally contains ZERO `@pixi/3d` or `@pixi/3d/extras` imports so 2D
 * Steam and Web builds incur zero 3D bundle weight or optional-peer dependency.
 * For opt-in 3D rendering (`View3D`, `Model3D`, Draco, 3D cameras/shaders/ECS
 * sync), import from `brought/render3d`.
 */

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
  CubeTexture,
  DOMContainer,
  Filter,
  GlProgram,
  GpuProgram,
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
  UniformGroup,
  defaultFilterVert,
  isWebGPUSupported,
  type ApplicationOptions,
  type ColorSource,
  type ContainerChild,
  type DestroyOptions,
  type FederatedPointerEvent,
  type FilterOptions,
  type FrameObject,
  type Renderer,
  type Size,
  type TickerCallback,
} from 'pixi.js';

export { PixiNodeRegistry } from '@typeonce/ritmo-pixi';
export * as RitmoRender from '@typeonce/ritmo-render';
export { NodeRegistry, RenderSync } from '@typeonce/ritmo-render';

export {
  DEFAULT_BROUGHT_RENDERER_CONFIG,
  type BroughtRendererBackend,
  type BroughtRendererConfig,
  type BroughtRendererContextEvent,
  type BroughtRendererContextListener,
  type BroughtRendererResizeListener,
  type TilemapData,
  type TilemapLayer,
  type TilemapObject,
  type TilemapTileset,
  type Transform2DData,
  type Vec2Like,
} from '../shared/types';

export {
  assertRendererBackend,
  isBroughtDesktopRuntime,
  resolveRendererPreference,
  type AssertRendererBackendOptions,
} from './preference';

export {
  createBroughtRenderer,
  type BroughtRenderer,
  type BroughtRenderer2DOptions,
  type BroughtRendererHandle,
  type CreateBroughtRendererOptions,
  type RendererContextEvent,
  type RendererContextListener,
  type RendererResizeListener,
} from './renderer';

export {
  BroughtPixiNodeRegistry,
  createEntityPicker,
  createNodePool,
  makeBroughtPixiNodeRegistry,
  type BroughtPixiNodeRegistryOptions,
  type Container2DLike,
  type CreateNodePoolOptions,
  type EntityPicker,
  type NodePool,
  type PickableEventLike,
  type PickableHitLike,
} from './PixiNodeRegistry';

export {
  applyTransform2D,
  blendTransform2D,
  type Transform2DTarget,
} from './transform2d';

export {
  createUpdatableScheduler,
  stepUpdatables,
  type ManagedUpdatable,
  type RenderUpdatable,
  type UpdatableScheduler,
  type UpdatableSchedulerOptions,
} from './updatables';

export {
  createCamera2D,
  type Camera2DBounds,
  type Camera2DDeadzone,
  type Camera2DHandle,
  type Camera2DOptions,
  type Camera2DState,
  type ParallaxLayer2D,
} from './camera2d';

export {
  computeViewportLayout,
  createViewportScaler,
  type SafeAreaInsets,
  type ViewportInsetTargetLike,
  type ViewportLayout,
  type ViewportRect,
  type ViewportScaleMode,
  type ViewportScalerHandle,
  type ViewportScalerOptions,
} from './viewport';

export {
  createAssetScope,
  type AssetLoadProgress,
  type AssetScope,
  type AssetScopeBundleOptions,
  type AssetScopeEntry,
  type AssetScopeOptions,
  type PixiAssetsApiLike,
} from './assets';

export {
  DEFAULT_QUALITY_TIER_PROFILES,
  DEFAULT_WGSL_FILTER_VERTEX,
  createDualFilter,
  createHitFlashFilter,
  createOutlineFilter,
  createPixelateFilter,
  createQualityTierController,
  createVignetteFilter,
  type DualFilterOptions,
  type HitFlashFilterOptions,
  type OutlineFilterOptions,
  type PixelateFilterOptions,
  type QualityShadowFilter,
  type QualityShadowQuality,
  type QualityTier,
  type QualityTierController,
  type QualityTierControllerOptions,
  type QualityTierPassToggle,
  type QualityTierPasses,
  type QualityTierProfile,
  type QualityTierSsaoPassToggle,
  type QualityTierState,
  type QualityTierViewTarget,
  type VignetteFilterOptions,
} from './shaders';

export {
  VIEW_EASINGS,
  createSpriteAnimator2D,
  createViewTweenRunner,
  parseAsepriteFrameDurations,
  type AsepriteSpritesheetLike,
  type SpriteAnimator2D,
  type SpriteAnimator2DOptions,
  type SpriteClip2D,
  type ViewEasingFn,
  type ViewEasingName,
  type ViewTweenHandle,
  type ViewTweenOptions,
  type ViewTweenRunner,
} from './animation';

export {
  createParticleEmitter2D,
  type ParticleBurst2DOverrides,
  type ParticleEmitter2DHandle,
  type ParticleEmitter2DOptions,
  type RangeValue,
} from './particles2d';

export {
  createTilemapRenderer2D,
  type TilemapRenderer2DHandle,
  type TilemapRenderer2DOptions,
  type TilemapRendererStats,
  type TilemapViewportRect,
} from './tilemap';

export {
  HStack,
  HudAnchorContainer,
  UiButton,
  UiPanel,
  UiProgressBar,
  UiSlider,
  UiToggle,
  VStack,
  createFocusManager,
  type FocusManager,
  type FocusManagerOptions,
  type FocusableUiItem,
  type GamepadNavButtons,
  type HudAnchor,
  type HudAnchorContainerOptions,
  type StackAlign,
  type StackContainerOptions,
  type StackPadding,
  type UiButtonOptions,
  type UiPanelOptions,
  type UiProgressBarOptions,
  type UiSliderOptions,
  type UiToggleOptions,
} from './ui';

export {
  createDevOverlay,
  createPhysicsDebugDraw2D,
  type DevOverlayEcsStats,
  type DevOverlayHandle,
  type DevOverlayOptions,
  type DevOverlaySnapshot,
  type PhysicsDebugDraw2DHandle,
  type PhysicsDebugDraw2DOptions,
  type RapierDebugRenderBuffers,
} from './debug';

export {
  createI18n,
  type I18nFontConfig,
  type I18nHandle,
  type I18nOptions,
  type I18nParams,
  type LocaleDictionary,
} from './i18n';

export {
  mountFatalErrorOverlay,
  type FatalErrorDiagnostics,
  type FatalErrorOverlayHandle,
  type FatalErrorOverlayOptions,
  type FatalOverlayDocumentLike,
  type FatalOverlayElementLike,
} from './error-boundary';

export {
  STEAMDECK_GLYPHS,
  createAccessibilityController,
  createInputPromptResolver,
  detectGamepadPromptDevice,
  isGamepadPromptDevice,
  type AccessibilityController,
  type AccessibilityControllerOptions,
  type AccessibilityState,
  type AccessibilityStatePatch,
  type ActionPromptBindings,
  type DetectGamepadPromptDeviceOptions,
  type GamepadPromptDevice,
  type InputPromptDevice,
  type InputPromptResolver,
  type InputPromptResolverOptions,
  type PromptDeviceFamily,
  type PromptFamily,
  type PushSubtitleOptions,
  type ResolvedInputPrompt,
  type SubtitleEntry,
} from './prompts';
