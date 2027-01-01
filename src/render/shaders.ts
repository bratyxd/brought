import {
  DirectionalLight,
  PointLight,
  PostEffect,
  type Container3D,
  type EffectFragment,
  type EffectStage,
  type Fog,
  type Hemisphere,
  type Light,
  type PostEffectOptions,
  type ShaderBit,
  type ShadowFilter,
  type ShadowQuality,
  type View3D,
} from '@pixi/3d';
import type {
  BloomEffect,
  DepthOfFieldEffect,
  FxaaEffect,
  SsaoEffect,
} from '@pixi/3d/extras';
import {
  Filter,
  UniformGroup,
  defaultFilterVert,
  type FilterOptions,
} from 'pixi.js';
import type { BroughtRendererBackend } from '../shared/types';

/**
 * Canonical PixiJS v8 `@group(0)` WGSL vertex shader skeleton for custom 2D `Filter`s.
 *
 * Keeps all six `GlobalFilterUniforms` fields in exact PixiJS v8 layout and outputs
 * `VSOutput(position, uv)` matching `defaultFilterVert` in GLSL.
 */
export const DEFAULT_WGSL_FILTER_VERTEX = /* wgsl */ `
struct GlobalFilterUniforms {
  uInputSize: vec4<f32>,
  uInputPixel: vec4<f32>,
  uInputClamp: vec4<f32>,
  uOutputFrame: vec4<f32>,
  uGlobalFrame: vec4<f32>,
  uOutputTexture: vec4<f32>,
};

@group(0) @binding(0) var<uniform> gfu: GlobalFilterUniforms;
@group(0) @binding(1) var uTexture: texture_2d<f32>;
@group(0) @binding(2) var uSampler: sampler;

struct VSOutput {
  @builtin(position) position: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn mainVertex(@location(0) aPosition: vec2<f32>) -> VSOutput {
  var position = aPosition * gfu.uOutputFrame.zw + gfu.uOutputFrame.xy;
  position.x = position.x * (2.0 / gfu.uOutputTexture.x) - 1.0;
  position.y = position.y * (2.0 * gfu.uOutputTexture.z / gfu.uOutputTexture.y) - gfu.uOutputTexture.z;
  return VSOutput(
    vec4<f32>(position, 0.0, 1.0),
    aPosition * (gfu.uOutputFrame.zw * gfu.uInputSize.zw)
  );
}
`;

const WGSL_BACK_TEXTURE_BINDING = /* wgsl */ `
@group(0) @binding(3) var uBackTexture: texture_2d<f32>;
`;

/**
 * Options for {@link createDualFilter}.
 *
 * Both `glFragment` (GLSL) and `wgslFragment` (WGSL) are strictly required at both
 * compile time and runtime so WebGPU never silently skips a filter container.
 */
export interface DualFilterOptions extends FilterOptions {
  /** GLSL fragment shader source (WebGL2 backend). Required. */
  readonly glFragment: string;
  /**
   * WGSL fragment shader source (WebGPU backend). Required.
   *
   * Supply either the fragment half (`@group(1)` uniforms + `@fragment fn mainFragment(...)`),
   * which automatically prepends {@link DEFAULT_WGSL_FILTER_VERTEX}, or a full WGSL shader
   * containing both `@vertex` and `@fragment` entry points.
   */
  readonly wgslFragment: string;
  /** Optional custom GLSL vertex shader. Defaults to PixiJS `defaultFilterVert`. */
  readonly glVertex?: string;
  /** Optional custom WGSL vertex shader prepended before `wgslFragment`. */
  readonly wgslVertex?: string;
  /** WGSL vertex entry point name. Defaults to `'mainVertex'`. */
  readonly wgslVertexEntryPoint?: string;
  /** WGSL fragment entry point name. Defaults to `'mainFragment'`. */
  readonly wgslFragmentEntryPoint?: string;
  /** Uniform groups / textures passed to `Filter.from({ resources })`. */
  readonly resources?: Record<string, unknown>;
}

function assertNonEmptyShader(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(
      `[brought/render] Dual-backend shader error: "${label}" must be a non-empty string. ` +
        'Brought requires both WGSL (WebGPU) and GLSL (WebGL2) programs on every custom filter and 3D shader.',
    );
  }
  return value;
}

/**
 * Create a PixiJS v8 2D `Filter` enforcing BOTH GLSL (WebGL2) and WGSL (WebGPU) programs
 * at compile time and runtime, bundling the canonical `@group(0)` WGSL vertex shader, and
 * defaulting `resolution` to `'inherit'` to avoid HiDPI resolution downgrades.
 */
export function createDualFilter(options: DualFilterOptions): Filter {
  const glFragment = assertNonEmptyShader(options.glFragment, 'glFragment');
  const wgslFragment = assertNonEmptyShader(
    options.wgslFragment,
    'wgslFragment',
  );

  const glVertex =
    options.glVertex !== undefined
      ? assertNonEmptyShader(options.glVertex, 'glVertex')
      : defaultFilterVert;
  const vertexEntry = options.wgslVertexEntryPoint ?? 'mainVertex';
  const fragmentEntry = options.wgslFragmentEntryPoint ?? 'mainFragment';

  let wgslSource: string;
  if (options.wgslVertex !== undefined) {
    const wgslVertex = assertNonEmptyShader(options.wgslVertex, 'wgslVertex');
    wgslSource = `${wgslVertex}\n${wgslFragment}`;
  } else if (/@vertex\b/.test(wgslFragment)) {
    wgslSource = wgslFragment;
  } else {
    const header = options.blendRequired
      ? `${DEFAULT_WGSL_FILTER_VERTEX}\n${WGSL_BACK_TEXTURE_BINDING}`
      : DEFAULT_WGSL_FILTER_VERTEX;
    wgslSource = `${header}\n${wgslFragment}`;
  }

  return Filter.from({
    gl: {
      vertex: glVertex,
      fragment: glFragment,
    },
    gpu: {
      vertex: {
        source: wgslSource,
        entryPoint: vertexEntry,
      },
      fragment: {
        source: wgslSource,
        entryPoint: fragmentEntry,
      },
    },
    resources: (options.resources ?? {}) as NonNullable<
      Parameters<typeof Filter.from>[0]['resources']
    >,
    resolution: options.resolution ?? 'inherit',
    padding: options.padding,
    antialias: options.antialias,
    blendMode: options.blendMode,
    blendRequired: options.blendRequired,
    clipToViewport: options.clipToViewport,
  });
}

/**
 * Non-optional backend shader stage definition required by {@link createDualShaderBit}.
 */
export interface DualShaderBitStage<
  VERTEX_TAGS extends readonly string[] = readonly string[],
  FRAGMENT_TAGS extends readonly string[] = readonly string[],
> {
  readonly header?: string;
  readonly vertex?: Partial<Record<VERTEX_TAGS[number], string>>;
  readonly fragment?: Partial<Record<FRAGMENT_TAGS[number], string>>;
}

/**
 * Input for {@link createDualShaderBit} requiring BOTH `gpu` (WGSL) and `gl` (GLSL) blocks.
 */
export type DualShaderBitInput<
  VERTEX_TAGS extends readonly string[] = readonly string[],
  FRAGMENT_TAGS extends readonly string[] = readonly string[],
  BIND_GROUPS extends readonly string[] = readonly string[],
> = Omit<ShaderBit<VERTEX_TAGS, FRAGMENT_TAGS, BIND_GROUPS>, 'gpu' | 'gl'> & {
  readonly gpu: DualShaderBitStage<VERTEX_TAGS, FRAGMENT_TAGS>;
  readonly gl: DualShaderBitStage<VERTEX_TAGS, FRAGMENT_TAGS>;
};

function hasStageCode(stage: DualShaderBitStage | undefined): boolean {
  if (!stage || typeof stage !== 'object') {
    return false;
  }
  if (typeof stage.header === 'string' && stage.header.trim().length > 0) {
    return true;
  }
  if (stage.vertex) {
    for (const code of Object.values(stage.vertex)) {
      if (typeof code === 'string' && code.trim().length > 0) {
        return true;
      }
    }
  }
  if (stage.fragment) {
    for (const code of Object.values(stage.fragment)) {
      if (typeof code === 'string' && code.trim().length > 0) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Create a validated `@pixi/3d` `ShaderBit` requiring both `gpu` (WGSL) and `gl` (GLSL)
 * code blocks at compile time and runtime.
 */
export function createDualShaderBit<
  VERTEX_TAGS extends readonly string[] = readonly string[],
  FRAGMENT_TAGS extends readonly string[] = readonly string[],
  BIND_GROUPS extends readonly string[] = readonly string[],
>(
  input: DualShaderBitInput<VERTEX_TAGS, FRAGMENT_TAGS, BIND_GROUPS>,
): ShaderBit<VERTEX_TAGS, FRAGMENT_TAGS, BIND_GROUPS> {
  assertNonEmptyShader(input.name, 'ShaderBit.name');
  if (!hasStageCode(input.gpu)) {
    throw new Error(
      `[brought/render] ShaderBit "${input.name}" must provide non-empty WGSL code in \`gpu\`.`,
    );
  }
  if (!hasStageCode(input.gl)) {
    throw new Error(
      `[brought/render] ShaderBit "${input.name}" must provide non-empty GLSL code in \`gl\`.`,
    );
  }
  return { ...input } as ShaderBit<VERTEX_TAGS, FRAGMENT_TAGS, BIND_GROUPS>;
}

/**
 * Options for {@link createDualPostEffect}.
 */
export interface DualPostEffectOptions extends PostEffectOptions {
  /** WGSL body defining `fn effect(uv: vec2<f32>) -> vec4<f32>`. Required. */
  readonly gpu: string;
  /** GLSL body defining `vec4 effect(vec2 uv)`. Required. */
  readonly gl: string;
  /** Optional `UniformGroup` bound to the fullscreen post-processing pass. */
  readonly uniforms?: UniformGroup | null;
  /** Optional post-processing stage (`'beforeToneMapping' | 'afterToneMapping'`). */
  readonly stage?: EffectStage;
}

/**
 * Concrete `@pixi/3d` `PostEffect` created by {@link createDualPostEffect} with
 * guaranteed WGSL + GLSL shader parity.
 */
export class DualPostEffect extends PostEffect {
  protected override readonly fragment: EffectFragment;
  protected override readonly uniforms: UniformGroup | null;

  constructor(options: DualPostEffectOptions) {
    const gpu = assertNonEmptyShader(options.gpu, 'PostEffect.gpu');
    const gl = assertNonEmptyShader(options.gl, 'PostEffect.gl');
    super({
      stage: options.stage,
      enabled: options.enabled,
    });
    this.fragment = { gpu, gl };
    this.uniforms = options.uniforms ?? null;
  }

  /** Inspect the dual WGSL + GLSL fragment pair. */
  public getFragment(): Readonly<EffectFragment> {
    return this.fragment;
  }

  /** Access the attached `UniformGroup` (if any) to update uniforms per frame. */
  public getUniforms(): UniformGroup | null {
    return this.uniforms;
  }
}

/**
 * Create a `@pixi/3d` `PostEffect` enforcing both WGSL (`gpu`) and GLSL (`gl`) fragments
 * at compile time and runtime.
 */
export function createDualPostEffect(
  options: DualPostEffectOptions,
): DualPostEffect {
  return new DualPostEffect(options);
}

/* -------------------------------------------------------------------------- */
/* Built-in Dual WGSL + GLSL 2D Filters                                       */
/* -------------------------------------------------------------------------- */

export interface VignetteFilterOptions {
  /** Darkening strength in `[0, 1]`. Defaults to `0.65`. */
  readonly strength?: number;
  /** Inner un-vignetted radius (`0..1`). Defaults to `0.45`. */
  readonly radius?: number;
  /** Falloff softness width (`> 0`). Defaults to `0.45`. */
  readonly softness?: number;
  /** Vignette tint RGB in `[0, 1]`. Defaults to `[0, 0, 0]`. */
  readonly color?: readonly [number, number, number];
}

/**
 * Dual WGSL+GLSL premultiplied-alpha-safe radial vignette 2D filter (`resolution: 'inherit'`).
 */
export function createVignetteFilter(
  options: VignetteFilterOptions = {},
): Filter {
  const strength = options.strength ?? 0.65;
  const radius = options.radius ?? 0.45;
  const softness = Math.max(0.001, options.softness ?? 0.45);
  const color = options.color ?? [0, 0, 0];

  const glFragment = /* glsl */ `
in vec2 vTextureCoord;
out vec4 finalColor;

uniform sampler2D uTexture;
uniform highp vec4 uInputSize;
uniform highp vec4 uOutputFrame;
uniform vec4 uVignetteParams;
uniform vec4 uVignetteColor;

void main() {
  vec4 c = texture(uTexture, vTextureCoord);
  vec2 local = vTextureCoord * uInputSize.xy / max(uOutputFrame.zw, vec2(1.0));
  vec2 centered = local - vec2(0.5);
  float dist = length(centered) * 1.41421356;
  float vig = smoothstep(uVignetteParams.y, uVignetteParams.y + uVignetteParams.z, dist);
  float factor = clamp(vig * uVignetteParams.x, 0.0, 1.0);
  vec3 tintPremul = uVignetteColor.rgb * c.a;
  finalColor = vec4(mix(c.rgb, tintPremul, factor), c.a);
}
`;

  const wgslFragment = /* wgsl */ `
struct VignetteUniforms {
  uVignetteParams: vec4<f32>,
  uVignetteColor: vec4<f32>,
};

@group(1) @binding(0) var<uniform> vignetteUniforms: VignetteUniforms;

@fragment
fn mainFragment(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {
  let c = textureSample(uTexture, uSampler, uv);
  let local = uv * gfu.uInputSize.xy / max(gfu.uOutputFrame.zw, vec2<f32>(1.0));
  let centered = local - vec2<f32>(0.5);
  let dist = length(centered) * 1.41421356;
  let r0 = vignetteUniforms.uVignetteParams.y;
  let r1 = r0 + vignetteUniforms.uVignetteParams.z;
  let vig = smoothstep(r0, r1, dist);
  let factor = clamp(vig * vignetteUniforms.uVignetteParams.x, 0.0, 1.0);
  let tintPremul = vignetteUniforms.uVignetteColor.rgb * c.a;
  return vec4<f32>(mix(c.rgb, tintPremul, factor), c.a);
}
`;

  return createDualFilter({
    glFragment,
    wgslFragment,
    resolution: 'inherit',
    resources: {
      vignetteUniforms: {
        uVignetteParams: {
          value: new Float32Array([strength, radius, softness, 0]),
          type: 'vec4<f32>',
        },
        uVignetteColor: {
          value: new Float32Array([color[0], color[1], color[2], 1]),
          type: 'vec4<f32>',
        },
      },
    },
  });
}

export interface HitFlashFilterOptions {
  /** Flash RGB color in `[0, 1]`. Defaults to pure white `[1, 1, 1]`. */
  readonly color?: readonly [number, number, number];
  /** Blend intensity in `[0, 1]`. Defaults to `0`. */
  readonly intensity?: number;
}

/**
 * Dual WGSL+GLSL premultiplied-alpha-safe hit-flash 2D filter (`resolution: 'inherit'`).
 */
export function createHitFlashFilter(
  options: HitFlashFilterOptions = {},
): Filter {
  const color = options.color ?? [1, 1, 1];
  const intensity = options.intensity ?? 0;

  const glFragment = /* glsl */ `
in vec2 vTextureCoord;
out vec4 finalColor;

uniform sampler2D uTexture;
uniform vec4 uFlashColor;

void main() {
  vec4 c = texture(uTexture, vTextureCoord);
  float amount = clamp(uFlashColor.a, 0.0, 1.0);
  vec3 flashed = mix(c.rgb, uFlashColor.rgb * c.a, amount);
  finalColor = vec4(flashed, c.a);
}
`;

  const wgslFragment = /* wgsl */ `
struct HitFlashUniforms {
  uFlashColor: vec4<f32>,
};

@group(1) @binding(0) var<uniform> hitFlashUniforms: HitFlashUniforms;

@fragment
fn mainFragment(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {
  let c = textureSample(uTexture, uSampler, uv);
  let amount = clamp(hitFlashUniforms.uFlashColor.a, 0.0, 1.0);
  let flashed = mix(c.rgb, hitFlashUniforms.uFlashColor.rgb * c.a, amount);
  return vec4<f32>(flashed, c.a);
}
`;

  return createDualFilter({
    glFragment,
    wgslFragment,
    resolution: 'inherit',
    resources: {
      hitFlashUniforms: {
        uFlashColor: {
          value: new Float32Array([color[0], color[1], color[2], intensity]),
          type: 'vec4<f32>',
        },
      },
    },
  });
}

export interface PixelateFilterOptions {
  /** Pixel block size in logical pixels (`>= 1`). Defaults to `4`. */
  readonly pixelSize?: number;
}

/**
 * Dual WGSL+GLSL pixelate mosaic 2D filter (`resolution: 'inherit'`).
 */
export function createPixelateFilter(
  options: PixelateFilterOptions = {},
): Filter {
  const pixelSize = Math.max(1, options.pixelSize ?? 4);

  const glFragment = /* glsl */ `
in vec2 vTextureCoord;
out vec4 finalColor;

uniform sampler2D uTexture;
uniform highp vec4 uInputSize;
uniform highp vec4 uInputClamp;
uniform vec4 uPixelateParams;

void main() {
  float block = max(1.0, uPixelateParams.x);
  vec2 px = vTextureCoord * uInputSize.xy;
  vec2 snapped = (floor(px / block) * block + block * 0.5) * uInputSize.zw;
  vec2 clampedUv = clamp(snapped, uInputClamp.xy, uInputClamp.zw);
  finalColor = texture(uTexture, clampedUv);
}
`;

  const wgslFragment = /* wgsl */ `
struct PixelateUniforms {
  uPixelateParams: vec4<f32>,
};

@group(1) @binding(0) var<uniform> pixelateUniforms: PixelateUniforms;

@fragment
fn mainFragment(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {
  let block = max(1.0, pixelateUniforms.uPixelateParams.x);
  let px = uv * gfu.uInputSize.xy;
  let snapped = (floor(px / block) * block + vec2<f32>(block * 0.5)) * gfu.uInputSize.zw;
  let clampedUv = clamp(snapped, gfu.uInputClamp.xy, gfu.uInputClamp.zw);
  return textureSample(uTexture, uSampler, clampedUv);
}
`;

  return createDualFilter({
    glFragment,
    wgslFragment,
    resolution: 'inherit',
    resources: {
      pixelateUniforms: {
        uPixelateParams: {
          value: new Float32Array([pixelSize, 0, 0, 0]),
          type: 'vec4<f32>',
        },
      },
    },
  });
}

export interface OutlineFilterOptions {
  /** Outline thickness in logical pixels. Defaults to `2`. */
  readonly thickness?: number;
  /** Outline RGBA color in `[0, 1]`. Defaults to `[1, 1, 1, 1]`. */
  readonly color?: readonly [number, number, number, number];
  /** Neighbor alpha threshold for outline detection. Defaults to `0.1`. */
  readonly alphaThreshold?: number;
}

/**
 * Dual WGSL+GLSL 8-neighbor silhouette outline 2D filter (`resolution: 'inherit'`,
 * auto-padded by `Math.ceil(thickness) + 2` so strokes never clip at sprite bounds).
 */
export function createOutlineFilter(
  options: OutlineFilterOptions = {},
): Filter {
  const thickness = Math.max(0, options.thickness ?? 2);
  const color = options.color ?? [1, 1, 1, 1];
  const alphaThreshold = options.alphaThreshold ?? 0.1;

  const glFragment = /* glsl */ `
in vec2 vTextureCoord;
out vec4 finalColor;

uniform sampler2D uTexture;
uniform highp vec4 uInputSize;
uniform highp vec4 uInputClamp;
uniform vec4 uOutlineColor;
uniform vec4 uOutlineParams;

float sampleAlpha(vec2 offsetPx) {
  vec2 uv = clamp(vTextureCoord + offsetPx * uInputSize.zw, uInputClamp.xy, uInputClamp.zw);
  return texture(uTexture, uv).a;
}

void main() {
  vec4 c = texture(uTexture, vTextureCoord);
  float t = uOutlineParams.x;
  float d = t * 0.70710678;
  float maxA = 0.0;
  maxA = max(maxA, sampleAlpha(vec2( t,  0.0)));
  maxA = max(maxA, sampleAlpha(vec2(-t,  0.0)));
  maxA = max(maxA, sampleAlpha(vec2( 0.0,  t)));
  maxA = max(maxA, sampleAlpha(vec2( 0.0, -t)));
  maxA = max(maxA, sampleAlpha(vec2( d,  d)));
  maxA = max(maxA, sampleAlpha(vec2(-d,  d)));
  maxA = max(maxA, sampleAlpha(vec2( d, -d)));
  maxA = max(maxA, sampleAlpha(vec2(-d, -d)));

  float outlineMask = step(uOutlineParams.y, maxA) * (1.0 - c.a);
  float outA = clamp(c.a + outlineMask * uOutlineColor.a, 0.0, 1.0);
  vec3 outRgb = c.rgb + uOutlineColor.rgb * (outlineMask * uOutlineColor.a);
  finalColor = vec4(outRgb, outA);
}
`;

  const wgslFragment = /* wgsl */ `
struct OutlineUniforms {
  uOutlineColor: vec4<f32>,
  uOutlineParams: vec4<f32>,
};

@group(1) @binding(0) var<uniform> outlineUniforms: OutlineUniforms;

fn sampleOutlineAlpha(uv: vec2<f32>, offsetPx: vec2<f32>) -> f32 {
  let clamped = clamp(uv + offsetPx * gfu.uInputSize.zw, gfu.uInputClamp.xy, gfu.uInputClamp.zw);
  return textureSample(uTexture, uSampler, clamped).a;
}

@fragment
fn mainFragment(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {
  let c = textureSample(uTexture, uSampler, uv);
  let t = outlineUniforms.uOutlineParams.x;
  let d = t * 0.70710678;
  var maxA = 0.0;
  maxA = max(maxA, sampleOutlineAlpha(uv, vec2<f32>( t,  0.0)));
  maxA = max(maxA, sampleOutlineAlpha(uv, vec2<f32>(-t,  0.0)));
  maxA = max(maxA, sampleOutlineAlpha(uv, vec2<f32>( 0.0,  t)));
  maxA = max(maxA, sampleOutlineAlpha(uv, vec2<f32>( 0.0, -t)));
  maxA = max(maxA, sampleOutlineAlpha(uv, vec2<f32>( d,  d)));
  maxA = max(maxA, sampleOutlineAlpha(uv, vec2<f32>(-d,  d)));
  maxA = max(maxA, sampleOutlineAlpha(uv, vec2<f32>( d, -d)));
  maxA = max(maxA, sampleOutlineAlpha(uv, vec2<f32>(-d, -d)));

  let outlineMask = step(outlineUniforms.uOutlineParams.y, maxA) * (1.0 - c.a);
  let outA = clamp(c.a + outlineMask * outlineUniforms.uOutlineColor.a, 0.0, 1.0);
  let outRgb = c.rgb + outlineUniforms.uOutlineColor.rgb * (outlineMask * outlineUniforms.uOutlineColor.a);
  return vec4<f32>(outRgb, outA);
}
`;

  return createDualFilter({
    glFragment,
    wgslFragment,
    resolution: 'inherit',
    padding: Math.ceil(thickness) + 2,
    resources: {
      outlineUniforms: {
        uOutlineColor: {
          value: new Float32Array([color[0], color[1], color[2], color[3]]),
          type: 'vec4<f32>',
        },
        uOutlineParams: {
          value: new Float32Array([thickness, alphaThreshold, 0, 0]),
          type: 'vec4<f32>',
        },
      },
    },
  });
}

/* -------------------------------------------------------------------------- */
/* 3D Quality-Tier Controller & Lighting Presets                              */
/* -------------------------------------------------------------------------- */

export type QualityTier = 'low' | 'medium' | 'high' | 'ultra';

export interface QualityTierProfile {
  readonly shadowQuality: ShadowQuality;
  readonly shadowFilter: ShadowFilter;
  /** Resolution scale factor relative to `baseResolution` (`1` = `'inherit'`). */
  readonly resolutionScale: number;
  readonly enableSsao: boolean;
  readonly enableBloom: boolean;
  readonly enableDof: boolean;
  readonly enableFxaaWhenNoMsaa: boolean;
}

export const DEFAULT_QUALITY_TIER_PROFILES: Readonly<
  Record<QualityTier, QualityTierProfile>
> = Object.freeze({
  low: {
    shadowQuality: 'low',
    shadowFilter: 'hard',
    resolutionScale: 0.75,
    enableSsao: false,
    enableBloom: false,
    enableDof: false,
    enableFxaaWhenNoMsaa: false,
  },
  medium: {
    shadowQuality: 'medium',
    shadowFilter: 'pcf',
    resolutionScale: 0.9,
    enableSsao: false,
    enableBloom: true,
    enableDof: false,
    enableFxaaWhenNoMsaa: true,
  },
  high: {
    shadowQuality: 'high',
    shadowFilter: 'pcf',
    resolutionScale: 1,
    enableSsao: true,
    enableBloom: true,
    enableDof: true,
    enableFxaaWhenNoMsaa: true,
  },
  ultra: {
    shadowQuality: 'ultra',
    shadowFilter: 'pcf-high',
    resolutionScale: 1,
    enableSsao: true,
    enableBloom: true,
    enableDof: true,
    enableFxaaWhenNoMsaa: true,
  },
});

export interface QualityTierPasses {
  readonly ssao?:
    | (Pick<SsaoEffect, 'enabled'> & {
        readonly sceneNormals?: boolean;
        readonly requiredOutputs?: readonly { readonly name?: string }[];
      })
    | null;
  readonly bloom?: Pick<BloomEffect, 'enabled'> | null;
  readonly dof?: Pick<DepthOfFieldEffect, 'enabled'> | null;
  readonly fxaa?: Pick<FxaaEffect, 'enabled'> | null;
}

export interface QualityTierControllerOptions {
  readonly view3d: Pick<
    View3D,
    'shadowQuality' | 'shadowFilter' | 'resolution' | 'camera'
  >;
  readonly initialTier?: QualityTier;
  /** Active renderer backend (`'webgpu' | 'webgl'`) used to detect WebGL MSAA + `sceneNormals` conflicts. */
  readonly backend?: BroughtRendererBackend;
  /** Whether the renderer canvas was initialized with `antialias: true`. Defaults to `true`. */
  readonly antialias?: boolean;
  /** Base renderer resolution used when computing scaled `view3d.resolution`. Defaults to `1`. */
  readonly baseResolution?: number;
  /** Optional managed post-processing effects toggled by quality tier & safety guards. */
  readonly passes?: QualityTierPasses;
  /** Optional per-tier profile overrides. */
  readonly profiles?: Partial<Record<QualityTier, Partial<QualityTierProfile>>>;
}

export interface QualityTierState {
  readonly tier: QualityTier;
  readonly profile: QualityTierProfile;
  readonly warnings: readonly string[];
  readonly orthoGuarded: boolean;
  readonly webglSceneNormalsFallbackFxaa: boolean;
}

export interface QualityTierController {
  getTier(): QualityTier;
  setTier(tier: QualityTier): QualityTierState;
  /** Re-evaluate camera-mode and backend guards (call after switching `camera.mode`). */
  syncCameraGuards(): QualityTierState;
  getState(): QualityTierState;
}

/**
 * Create a 3D quality-tier controller (`low` / `medium` / `high` / `ultra`) coordinating
 * `view3d.shadowQuality`, `shadowFilter`, `view3d.resolution`, and post-effect toggles.
 *
 * Enforces two critical `@pixi/3d` guardrails automatically:
 * 1. Disables `SsaoEffect` and `DepthOfFieldEffect` when `view3d.camera.mode === 'orthographic'`
 *    (their depth reconstruction assumes perspective projection).
 * 2. On WebGL with `SsaoEffect({ sceneNormals: true })`, the normals attachment disables MSAA —
 *    automatically enables `fxaa` when provided and reports a diagnostic warning.
 */
export function createQualityTierController(
  options: QualityTierControllerOptions,
): QualityTierController {
  const { view3d } = options;
  const backend = options.backend ?? 'webgpu';
  const antialias = options.antialias ?? true;
  const baseResolution = Math.max(0.25, options.baseResolution ?? 1);
  const passes = options.passes ?? {};

  const resolveProfile = (tier: QualityTier): QualityTierProfile => ({
    ...DEFAULT_QUALITY_TIER_PROFILES[tier],
    ...options.profiles?.[tier],
  });

  let currentTier: QualityTier = options.initialTier ?? 'high';
  let lastState: QualityTierState;

  const applyTier = (tier: QualityTier): QualityTierState => {
    currentTier = tier;
    const profile = resolveProfile(tier);
    const warnings: string[] = [];

    view3d.shadowQuality = profile.shadowQuality;
    view3d.shadowFilter = profile.shadowFilter;
    view3d.resolution =
      profile.resolutionScale >= 0.999
        ? 'inherit'
        : Math.max(0.25, baseResolution * profile.resolutionScale);

    const isOrtho = view3d.camera.mode === 'orthographic';
    let orthoGuarded = false;

    if (passes.ssao != null) {
      if (isOrtho && profile.enableSsao) {
        passes.ssao.enabled = false;
        orthoGuarded = true;
        warnings.push(
          '[brought/render] Disabled SsaoEffect because view3d.camera.mode is "orthographic" (SSAO requires perspective depth).',
        );
      } else {
        passes.ssao.enabled = profile.enableSsao;
      }
    }

    if (passes.dof != null) {
      if (isOrtho && profile.enableDof) {
        passes.dof.enabled = false;
        orthoGuarded = true;
        warnings.push(
          '[brought/render] Disabled DepthOfFieldEffect because view3d.camera.mode is "orthographic" (DoF requires perspective depth).',
        );
      } else {
        passes.dof.enabled = profile.enableDof;
      }
    }

    if (passes.bloom != null) {
      passes.bloom.enabled = profile.enableBloom;
    }

    const ssaoUsesSceneNormals =
      passes.ssao != null &&
      (passes.ssao.sceneNormals === true ||
        Boolean(
          passes.ssao.requiredOutputs?.some(
            (output) => output?.name === 'normal',
          ),
        ));

    const webglSceneNormalsConflict =
      backend === 'webgl' &&
      passes.ssao != null &&
      passes.ssao.enabled &&
      ssaoUsesSceneNormals;

    let webglSceneNormalsFallbackFxaa = false;
    if (passes.fxaa != null) {
      if (webglSceneNormalsConflict) {
        passes.fxaa.enabled = true;
        webglSceneNormalsFallbackFxaa = true;
      } else {
        passes.fxaa.enabled = !antialias && profile.enableFxaaWhenNoMsaa;
      }
    }

    if (webglSceneNormalsConflict) {
      warnings.push(
        '[brought/render] WebGL backend with SsaoEffect(sceneNormals: true) disables scene MSAA' +
          (passes.fxaa != null
            ? '; enabled FxaaEffect fallback.'
            : '; consider supplying an FxaaEffect pass.'),
      );
    }

    lastState = {
      tier: currentTier,
      profile,
      warnings,
      orthoGuarded,
      webglSceneNormalsFallbackFxaa,
    };
    return lastState;
  };

  lastState = applyTier(currentTier);

  return {
    getTier(): QualityTier {
      return currentTier;
    },
    setTier(tier: QualityTier): QualityTierState {
      return applyTier(tier);
    },
    syncCameraGuards(): QualityTierState {
      return applyTier(currentTier);
    },
    getState(): QualityTierState {
      return lastState;
    },
  };
}

export type LightingPresetName = 'daylight' | 'studio' | 'neon';

export interface ApplyLightingPresetOptions {
  /** Enable shadows on primary directional lights. Defaults to `true`. */
  readonly castShadow?: boolean;
  /** Apply preset fog to `view3d.fog`. Defaults to `true`. */
  readonly enableFog?: boolean;
  /** Apply preset background to `view3d.background`. Defaults to `true`. */
  readonly applyBackground?: boolean;
}

export interface AppliedLightingPreset {
  readonly preset: LightingPresetName;
  readonly lights: readonly Light[];
  readonly environment: Hemisphere;
  readonly fog: Fog | null;
  /** Remove and destroy ONLY the lights added by this preset without touching other scene nodes. */
  dispose(): void;
}

/**
 * Configure `view3d` lighting, hemisphere environment, ACES tone mapping, optional fog,
 * and scene lights inside `parent` (typically `renderer.world3d` — never clears `view3d.root`).
 */
export function applyLightingPreset(
  view3d: View3D,
  parent: Container3D,
  preset: LightingPresetName,
  options: ApplyLightingPresetOptions = {},
): AppliedLightingPreset {
  const castShadow = options.castShadow ?? true;
  const enableFog = options.enableFog ?? true;
  const applyBackground = options.applyBackground ?? true;
  const lights: Light[] = [];

  let environment: Hemisphere;
  let fog: Fog | null = null;
  let background: Hemisphere | number | null = null;
  let exposure = 1;

  switch (preset) {
    case 'studio': {
      environment = {
        skyColor: 0xe6ecf5,
        groundColor: 0x3b3d44,
        intensity: 0.75,
      };
      background = 0x1b1e26;
      exposure = 1.05;

      const key = new DirectionalLight({
        label: 'brought-studio-key',
        color: 0xfff8ee,
        intensity: 2.8,
        castShadow,
        position: { x: 6, y: 9, z: 6 },
        parent,
      });
      key.lookAt({ x: 0, y: 0, z: 0 });

      const fill = new DirectionalLight({
        label: 'brought-studio-fill',
        color: 0xb7d4ff,
        intensity: 1.1,
        castShadow: false,
        position: { x: -7, y: 4, z: 5 },
        parent,
      });
      fill.lookAt({ x: 0, y: 0, z: 0 });

      const rim = new DirectionalLight({
        label: 'brought-studio-rim',
        color: 0xdce8ff,
        intensity: 1.6,
        castShadow: false,
        position: { x: 0, y: 6, z: -8 },
        parent,
      });
      rim.lookAt({ x: 0, y: 0, z: 0 });

      lights.push(key, fill, rim);
      break;
    }
    case 'neon': {
      environment = {
        skyColor: 0x261a44,
        groundColor: 0x0b0d14,
        intensity: 0.45,
      };
      fog = enableFog
        ? { type: 'exp2', color: 0x0c0e1a, density: 0.025 }
        : null;
      background = 0x0c0e1a;
      exposure = 1.1;

      const rim = new DirectionalLight({
        label: 'brought-neon-rim',
        color: 0x62d8ff,
        intensity: 1.4,
        castShadow,
        position: { x: -6, y: 8, z: -6 },
        parent,
      });
      rim.lookAt({ x: 0, y: 0, z: 0 });

      const magenta = new PointLight({
        label: 'brought-neon-magenta',
        color: 0xff2ea6,
        intensity: 14,
        range: 18,
        position: { x: 4, y: 3, z: 3 },
        parent,
      });

      const cyan = new PointLight({
        label: 'brought-neon-cyan',
        color: 0x2ef2ff,
        intensity: 12,
        range: 18,
        position: { x: -4, y: 2.5, z: 4 },
        parent,
      });

      lights.push(rim, magenta, cyan);
      break;
    }
    case 'daylight':
    default: {
      environment = {
        skyColor: 0xa4ccff,
        groundColor: 0x5c4f3e,
        intensity: 0.85,
      };
      fog = enableFog
        ? { type: 'linear', color: 0xbcd4ec, near: 40, far: 160 }
        : null;
      background = fog !== null ? 0xbcd4ec : environment;
      exposure = 1.0;

      const sun = new DirectionalLight({
        label: 'brought-daylight-sun',
        color: 0xfff2dc,
        intensity: 3.0,
        castShadow,
        position: { x: 12, y: 18, z: 10 },
        parent,
      });
      sun.lookAt({ x: 0, y: 0, z: 0 });
      lights.push(sun);
      break;
    }
  }

  view3d.toneMapping = 'aces';
  view3d.exposure = exposure;
  view3d.environment = environment;
  view3d.fog = fog;
  if (applyBackground) {
    view3d.background = background;
  }

  let disposed = false;

  return {
    preset,
    lights,
    environment,
    fog,
    dispose(): void {
      if (disposed) {
        return;
      }
      disposed = true;
      for (const light of lights) {
        light.removeFromParent();
        if (!light.destroyed) {
          light.destroy({ children: true });
        }
      }
    },
  };
}
