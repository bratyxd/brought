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
  type View3D,
} from '@pixi/3d';
import type { UniformGroup } from 'pixi.js';

function assertNonEmptyShader(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(
      `[brought/render3d] Dual-backend shader error: "${label}" must be a non-empty string. ` +
        'Brought requires both WGSL (WebGPU) and GLSL (WebGL2) programs on every custom 3D shader.',
    );
  }
  return value;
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
      `[brought/render3d] ShaderBit "${input.name}" must provide non-empty WGSL code in \`gpu\`.`,
    );
  }
  if (!hasStageCode(input.gl)) {
    throw new Error(
      `[brought/render3d] ShaderBit "${input.name}" must provide non-empty GLSL code in \`gl\`.`,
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
/* 3D Lighting Presets                                                        */
/* -------------------------------------------------------------------------- */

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
