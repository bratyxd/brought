import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as Render2D from '../../src/render/index';
import * as Render3D from '../../src/render3d/index';

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(THIS_DIR, '..', '..');
const SRC_RENDER_DIR = join(REPO_ROOT, 'src', 'render');
const SRC_RENDER3D_DIR = join(REPO_ROOT, 'src', 'render3d');
const DIST_RENDER_DIR = join(REPO_ROOT, 'dist', 'render');

function collectTsFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      results.push(...collectTsFiles(full));
    } else if (entry.endsWith('.ts')) {
      results.push(full);
    }
  }
  return results.sort();
}

// Matches static import/export-from specifiers, dynamic import(...), and require(...).
const SPECIFIER_RE =
  /(?:from\s+|import\s*\(\s*|require\s*\(\s*|import\s+)['"]([^'"]+)['"]/g;

function extractModuleSpecifiers(source: string): string[] {
  const found: string[] = [];
  for (const match of source.matchAll(SPECIFIER_RE)) {
    if (match[1] !== undefined) {
      found.push(match[1]);
    }
  }
  return found;
}

describe('2D/3D render split boundary invariants', () => {
  it('guarantees ZERO @pixi/3d or render3d imports in any file under src/render/**', () => {
    const files = collectTsFiles(SRC_RENDER_DIR);
    expect(files.length).toBeGreaterThan(0);

    const violations: string[] = [];
    for (const file of files) {
      const content = readFileSync(file, 'utf8');
      const specifiers = extractModuleSpecifiers(content);
      for (const spec of specifiers) {
        if (
          spec === '@pixi/3d' ||
          spec.startsWith('@pixi/3d/') ||
          spec.includes('render3d')
        ) {
          violations.push(`${relative(REPO_ROOT, file)} -> "${spec}"`);
        }
      }
    }

    expect(violations).toEqual([]);
  });

  it('registers @pixi/3d at the very top of src/render3d/index.ts before any Application.init()', () => {
    const entrySource = readFileSync(join(SRC_RENDER3D_DIR, 'index.ts'), 'utf8');
    const firstImportMatch = entrySource.match(/^\s*(?:\/\/[^\n]*\n\s*)*import\s+['"]([^'"]+)['"]\s*;/);
    expect(firstImportMatch?.[1]).toBe('@pixi/3d');
  });

  it('keeps brought/render strictly 2D and exposes all 3D APIs from brought/render3d', () => {
    // 2D barrel must NOT expose 3D-only runtime APIs.
    const forbiddenIn2D = [
      'PIXI3D',
      'PIXI3DExtras',
      'View3D',
      'Container3D',
      'Model3D',
      'Camera3D',
      'createBroughtRenderer3D',
      'resolveDracoDecoderUrl',
      'Pixi3DNodeRegistry',
      'raycastAll3D',
      'blendTransform3D',
      'applyTransform3D',
      'stepPixi3DUpdatables',
      'createChaseCamera3D',
      'createIsometricCamera3D',
      'createDualShaderBit',
      'createDualPostEffect',
      'applyLightingPreset',
      'createModelAnimator3D',
      'dissolveModel3D',
      'normalizeModel3D',
      'createBoneSocketSync',
      'disposeModel3DClonedMaterials',
      'createAssetScope3D',
      'createHeightfieldMesh3D',
      'createPhysicsDebugDraw3D',
      'WorldLabelLayer',
    ] as const;

    for (const symbol of forbiddenIn2D) {
      expect(symbol in Render2D).toBe(false);
    }

    // 2D barrel MUST expose pure 2D capabilities + Steam Deck prompts.
    expect(typeof Render2D.createBroughtRenderer).toBe('function');
    expect(typeof Render2D.createCamera2D).toBe('function');
    expect(typeof Render2D.createViewportScaler).toBe('function');
    expect(typeof Render2D.createAssetScope).toBe('function');
    expect(typeof Render2D.createDualFilter).toBe('function');
    expect(typeof Render2D.createQualityTierController).toBe('function');
    expect(typeof Render2D.createSpriteAnimator2D).toBe('function');
    expect(typeof Render2D.createParticleEmitter2D).toBe('function');
    expect(typeof Render2D.createTilemapRenderer2D).toBe('function');
    expect(typeof Render2D.createPhysicsDebugDraw2D).toBe('function');
    expect(typeof Render2D.createDevOverlay).toBe('function');
    expect(typeof Render2D.createFocusManager).toBe('function');
    expect(typeof Render2D.createInputPromptResolver).toBe('function');
    expect(Render2D.STEAMDECK_GLYPHS).toBeDefined();

    // 3D barrel MUST expose all opt-in 3D APIs.
    expect(Render3D.PIXI3D).toBeDefined();
    expect(Render3D.PIXI3DExtras).toBeDefined();
    expect(typeof Render3D.createBroughtRenderer3D).toBe('function');
    expect(typeof Render3D.resolveDracoDecoderUrl).toBe('function');
    expect(typeof Render3D.Pixi3DNodeRegistry.make).toBe('function');
    expect(typeof Render3D.raycastAll3D).toBe('function');
    expect(typeof Render3D.blendTransform3D).toBe('function');
    expect(typeof Render3D.applyTransform3D).toBe('function');
    expect(typeof Render3D.stepPixi3DUpdatables).toBe('function');
    expect(typeof Render3D.createChaseCamera3D).toBe('function');
    expect(typeof Render3D.createIsometricCamera3D).toBe('function');
    expect(typeof Render3D.unprojectPointerToRay3).toBe('function');
    expect(typeof Render3D.createDualShaderBit).toBe('function');
    expect(typeof Render3D.createDualPostEffect).toBe('function');
    expect(typeof Render3D.applyLightingPreset).toBe('function');
    expect(typeof Render3D.createModelAnimator3D).toBe('function');
    expect(typeof Render3D.dissolveModel3D).toBe('function');
    expect(typeof Render3D.normalizeModel3D).toBe('function');
    expect(typeof Render3D.createBoneSocketSync).toBe('function');
    expect(typeof Render3D.disposeModel3DClonedMaterials).toBe('function');
    expect(typeof Render3D.trackClonedMaterials).toBe('function');
    expect(typeof Render3D.createAssetScope3D).toBe('function');
    expect(typeof Render3D.createHeightfieldMesh3D).toBe('function');
    expect(typeof Render3D.createPhysicsDebugDraw3D).toBe('function');
    expect(typeof Render3D.WorldLabelLayer).toBe('function');
  });

  it('verifies built dist/render artifacts have zero @pixi/3d dependency when dist/ exists', () => {
    const distJs = join(DIST_RENDER_DIR, 'index.js');
    const distDts = join(DIST_RENDER_DIR, 'index.d.ts');
    if (!existsSync(distJs) && !existsSync(distDts)) {
      return;
    }

    const visited = new Set<string>();
    const violations: string[] = [];

    const inspectDistFile = (filePath: string): void => {
      const normalized = resolve(filePath);
      if (visited.has(normalized) || !existsSync(normalized)) {
        return;
      }
      visited.add(normalized);
      const source = readFileSync(normalized, 'utf8');
      for (const spec of extractModuleSpecifiers(source)) {
        if (spec === '@pixi/3d' || spec.startsWith('@pixi/3d/')) {
          violations.push(`${relative(REPO_ROOT, normalized)} -> "${spec}"`);
        } else if (spec.startsWith('.')) {
          const target = resolve(dirname(normalized), spec);
          if (existsSync(target)) {
            inspectDistFile(target);
          } else if (existsSync(`${target}.js`)) {
            inspectDistFile(`${target}.js`);
          } else if (existsSync(`${target}.d.ts`)) {
            inspectDistFile(`${target}.d.ts`);
          }
        }
      }
    };

    if (existsSync(distJs)) {
      inspectDistFile(distJs);
    }
    if (existsSync(distDts)) {
      inspectDistFile(distDts);
    }

    expect(violations).toEqual([]);
  });
});

describe('Steam Deck prompt glyph family', () => {
  it('supports steamdeck bindings, canonical gamepad fallbacks, grip paddles, system buttons, trackpads, and sticks', () => {
    const resolver = Render2D.createInputPromptResolver({
      initialDevice: 'steamdeck',
      bindings: {
        jump: { keyboard: 'Space', gamepad: 'South' },
        dodge: { keyboard: 'KeyC', gamepad: 'East' },
        attack: { keyboard: 'MouseLeft', gamepad: 'West' },
        interact: { keyboard: 'KeyE', gamepad: 'North' },
        parry: { keyboard: 'KeyQ', gamepad: 'LB' },
        skill: { keyboard: 'KeyR', gamepad: 'RB' },
        aim: { keyboard: 'MouseRight', gamepad: 'LT' },
        fire: { keyboard: 'MouseLeft', gamepad: 'RT' },
        backLeftTop: { keyboard: 'Digit1', steamdeck: 'L4' },
        backLeftBottom: { keyboard: 'Digit2', steamdeck: 'L5' },
        backRightTop: { keyboard: 'Digit3', steamdeck: 'R4' },
        backRightBottom: { keyboard: 'Digit4', steamdeck: 'R5' },
        pause: { keyboard: 'Escape', gamepad: 'Start' },
        map: { keyboard: 'KeyM', gamepad: 'Back' },
        overlay: { keyboard: 'ShiftLeft', steamdeck: 'Steam' },
        quickAccess: { keyboard: 'F1', steamdeck: 'QAM' },
        radialMenu: { keyboard: 'Tab', steamdeck: 'LeftTrackpad' },
        mouseLook: { keyboard: 'MouseLeft', steamdeck: 'RightTrackpad' },
        sprintClick: { keyboard: 'ShiftLeft', gamepad: 'LS' },
        lockOnClick: { keyboard: 'KeyF', gamepad: 'RS' },
        moveStick: { keyboard: 'WASD', steamdeck: 'LeftStick' },
        camStick: { keyboard: 'MouseRight', steamdeck: 'RightStick' },
      },
    });

    expect(resolver.getDevice()).toBe('steamdeck');
    expect(resolver.resolve('jump').glyph).toBe('A');
    expect(resolver.resolve('dodge').glyph).toBe('B');
    expect(resolver.resolve('attack').glyph).toBe('X');
    expect(resolver.resolve('interact').glyph).toBe('Y');
    expect(resolver.resolve('parry').glyph).toBe('L1');
    expect(resolver.resolve('skill').glyph).toBe('R1');
    expect(resolver.resolve('aim').glyph).toBe('L2');
    expect(resolver.resolve('fire').glyph).toBe('R2');
    expect(resolver.resolve('backLeftTop').glyph).toBe('L4');
    expect(resolver.resolve('backLeftBottom').glyph).toBe('L5');
    expect(resolver.resolve('backRightTop').glyph).toBe('R4');
    expect(resolver.resolve('backRightBottom').glyph).toBe('R5');
    expect(resolver.resolve('pause').glyph).toBe('Menu');
    expect(resolver.resolve('map').glyph).toBe('View');
    expect(resolver.resolve('overlay').glyph).toBe('STEAM');
    expect(resolver.resolve('quickAccess').glyph).toBe('...');
    expect(resolver.resolve('radialMenu').glyph).toBe('L-Pad');
    expect(resolver.resolve('mouseLook').glyph).toBe('R-Pad');
    expect(resolver.resolve('sprintClick').glyph).toBe('L3');
    expect(resolver.resolve('lockOnClick').glyph).toBe('R3');
    expect(resolver.resolve('moveStick').glyph).toBe('L-Stick');
    expect(resolver.resolve('camStick').glyph).toBe('R-Stick');

    // Switching device notifies subscribers and resolves device-specific glyphs.
    const seenDevices: Render2D.PromptDeviceFamily[] = [];
    const unsub = resolver.onDeviceChange((d) => seenDevices.push(d));
    resolver.setDevice('xbox');
    expect(resolver.resolve('parry').glyph).toBe('LB');
    resolver.setDevice('steamdeck');
    expect(resolver.resolve('parry').glyph).toBe('L1');
    expect(seenDevices).toEqual(['xbox', 'steamdeck']);
    unsub();
  });

  it('detects Steam Deck hardware IDs and optional isSteamDeck runtime hints accurately', () => {
    expect(
      Render2D.detectGamepadPromptDevice(
        'Valve Software Steam Deck Controller (STANDARD GAMEPAD Vendor: 28de Product: 1205)',
      ),
    ).toBe('steamdeck');
    expect(
      Render2D.detectGamepadPromptDevice('Valve Neptune Controller'),
    ).toBe('steamdeck');
    expect(
      Render2D.detectGamepadPromptDevice(
        'Microsoft X-Box 360 pad 0',
        { isSteamDeck: true },
      ),
    ).toBe('steamdeck');
    expect(
      Render2D.detectGamepadPromptDevice('Microsoft X-Box 360 pad 0'),
    ).toBe('xbox');
    expect(
      Render2D.detectGamepadPromptDevice(
        'Nintendo Switch Pro Controller',
        { isSteamDeck: true },
      ),
    ).toBe('switch');
  });
});
