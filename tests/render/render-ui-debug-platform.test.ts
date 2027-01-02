import { describe, expect, it, vi } from 'vitest';
import {
  BitmapText,
  Container,
  HStack,
  HudAnchorContainer,
  Point,
  STEAMDECK_GLYPHS,
  UiButton,
  UiPanel,
  UiProgressBar,
  UiSlider,
  UiToggle,
  VStack,
  createAccessibilityController,
  createDevOverlay,
  createFocusManager,
  createI18n,
  createInputPromptResolver,
  createPhysicsDebugDraw2D,
  detectGamepadPromptDevice,
  isGamepadPromptDevice,
  mountFatalErrorOverlay,
  type FatalOverlayDocumentLike,
  type FatalOverlayElementLike,
  type PromptDeviceFamily,
  type PromptFamily,
} from '../../src/render/index';
import {
  Container3D,
  WorldLabelLayer,
  createPhysicsDebugDraw3D,
} from '../../src/render3d/index';
import { createNoopAudioService } from '../../src/core/index';
import { initPhysics2D } from '../../src/physics2d/index';
import { initPhysics3D } from '../../src/physics3d/index';

describe('HUD Layout, Widgets & FocusManager', () => {
  it('anchors HUD containers across 9 points with safe-area insets and lays out VStack/HStack', () => {
    const topLeft = new HudAnchorContainer({
      anchor: 'top-left',
      offsetX: 10,
      offsetY: 5,
    });
    const bottomRight = new HudAnchorContainer({
      anchor: 'bottom-right',
      offsetX: -12,
      offsetY: -8,
    });
    const center = new HudAnchorContainer({ anchor: 'center' });

    const safeArea = { top: 20, right: 30, bottom: 40, left: 16 };
    topLeft.layout(1280, 720, safeArea);
    bottomRight.layout(1280, 720, safeArea);
    center.layout(1280, 720, safeArea);

    expect(topLeft.position.x).toBe(26);
    expect(topLeft.position.y).toBe(25);
    expect(bottomRight.position.x).toBe(1280 - 30 - 12);
    expect(bottomRight.position.y).toBe(720 - 40 - 8);
    expect(center.position.x).toBe((16 + (1280 - 30)) / 2);
    expect(center.position.y).toBe((20 + (720 - 40)) / 2);

    const vstack = new VStack({ gap: 10, padding: 8, align: 'center' });
    const p1 = new UiPanel({ width: 100, height: 30 });
    const p2 = new UiPanel({ width: 60, height: 20 });
    const hidden = new UiPanel({ width: 80, height: 80 });
    hidden.visible = false;
    vstack.addChild(p1, hidden, p2);
    const vSize = vstack.layout();
    expect(p1.position.x).toBe(8);
    expect(p1.position.y).toBe(8);
    expect(p2.position.x).toBe(28);
    expect(p2.position.y).toBe(48);
    expect(vSize).toEqual({ width: 116, height: 76 });

    const hstack = new HStack({ gap: 6, padding: 4, align: 'end' });
    const a = new UiPanel({ width: 40, height: 20 });
    const b = new UiPanel({ width: 50, height: 40 });
    hstack.addChild(a, b);
    const hSize = hstack.layout();
    expect(a.position.x).toBe(4);
    expect(a.position.y).toBe(24);
    expect(b.position.x).toBe(50);
    expect(b.position.y).toBe(4);
    expect(hSize).toEqual({ width: 104, height: 48 });
  });

  it('WorldLabelLayer projects 3D nodes and hides labels behind camera', () => {
    const layer = new WorldLabelLayer();
    expect(layer.eventMode).toBe('none');

    const labelFront = new Container();
    const labelBehind = new Container();
    const frontNode = new Container3D({ position: { x: 1, y: 2, z: -5 } });
    const behindNode = new Container3D({ position: { x: 0, y: 0, z: 5 } });

    layer.track('front', labelFront, frontNode, { x: 0, y: 1, z: 0 });
    layer.track('behind', labelBehind, behindNode);

    const mockView = {
      worldToScreen: (pt: { x: number; y: number; z: number }, out?: Point) => {
        if (pt.z > 0) {
          return null;
        }
        const p = out ?? new Point();
        p.set(400 + pt.x * 10, 300 - pt.y * 10);
        return p;
      },
    };

    layer.update(mockView);
    expect(labelFront.visible).toBe(true);
    expect(labelFront.position.x).toBe(410);
    expect(labelFront.position.y).toBe(270);
    expect(labelBehind.visible).toBe(false);

    layer.clear(true);
    expect(layer.trackedCount).toBe(0);
  });

  it('FocusManager drives keyboard/gamepad navigation, slider stepping, focus ring, and AccessibilitySystem properties', () => {
    const hud = new Container();
    const audio = createNoopAudioService();
    const playSpy = vi.spyOn(audio, 'play');

    const clicked = vi.fn();
    const toggled = vi.fn();
    const sliderChanged = vi.fn();
    const canceled = vi.fn();

    const playBtn = new UiButton({
      label: 'Play',
      audio,
      clickSfx: 'ui-click',
      onClick: clicked,
    });
    const disabledBtn = new UiButton({ label: 'Locked', disabled: true });
    const muteToggle = new UiToggle({
      label: 'Mute',
      checked: false,
      onChange: toggled,
    });
    const volSlider = new UiSlider({
      min: 0,
      max: 1,
      step: 0.25,
      value: 0.5,
      onChange: sliderChanged,
    });
    const progress = new UiProgressBar({ value: 0.25, showText: true });

    expect(playBtn.labelText).toBeInstanceOf(BitmapText);
    expect(progress.eventMode).toBe('none');
    expect(progress.valueText?.text).toBe('25%');
    progress.setValue(0.8);
    expect(progress.valueText?.text).toBe('80%');

    const focus = createFocusManager({
      focusRingLayer: hud,
      onCancel: canceled,
    });
    focus.register(playBtn);
    focus.register(disabledBtn);
    focus.register(muteToggle);
    focus.register(volSlider);

    // Pixi accessibility metadata synced automatically.
    expect(playBtn.accessible).toBe(true);
    expect(playBtn.tabIndex).toBe(1);
    expect(muteToggle.tabIndex).toBe(3);

    // Keyboard navigation skips disabledBtn.
    expect(focus.handleKey('ArrowDown')).toBe(true);
    expect(focus.getFocused()?.container).toBe(playBtn);
    expect(focus.focusRing.visible).toBe(true);

    // Enter activates button + triggers UI SFX.
    expect(focus.handleKey('Enter')).toBe(true);
    expect(clicked).toHaveBeenCalledTimes(1);
    expect(playSpy).toHaveBeenCalledWith('ui-click', { channel: 'ui' });

    // Next skips disabledBtn and lands on muteToggle.
    expect(focus.handleKey('ArrowDown')).toBe(true);
    expect(focus.getFocused()?.container).toBe(muteToggle);
    expect(focus.handleKey('Space')).toBe(true);
    expect(muteToggle.checked).toBe(true);
    expect(toggled).toHaveBeenCalledWith(true);

    // Gamepad edge-triggered down moves to slider; right increments slider by step.
    expect(focus.handleGamepad({ down: true })).toBe(true);
    expect(focus.getFocused()?.container).toBe(volSlider);
    // Holding down on next frame does NOT re-trigger navigation.
    expect(focus.handleGamepad({ down: true })).toBe(false);
    expect(focus.handleGamepad({ right: true })).toBe(true);
    expect(volSlider.value).toBeCloseTo(0.75, 5);
    expect(sliderChanged).toHaveBeenCalledWith(0.75);

    // Escape triggers onCancel.
    expect(focus.handleKey('Escape')).toBe(true);
    expect(canceled).toHaveBeenCalledTimes(1);

    focus.dispose();
  });

  it('keeps default UiPanel passive for child controls, aligns nested FocusManager focusRing, and ignores right-clicks on UiToggle/UiSlider', () => {
    const hudLayer = new Container();
    const anchor = new HudAnchorContainer({ anchor: 'center' });
    anchor.layout(800, 600); // anchor at (400, 300)
    hudLayer.addChild(anchor);

    const panel = new UiPanel({ width: 300, height: 200 });
    expect(panel.eventMode).toBe('passive');
    expect(panel.background.eventMode).toBe('none');
    const blockingPanel = new UiPanel({
      width: 300,
      height: 200,
      blockPointer: true,
    });
    expect(blockingPanel.eventMode).toBe('static');

    const vstack = new VStack({ gap: 8, padding: 12 });
    const btn1 = new UiButton({ label: 'One', width: 120, height: 40 });
    const btn2 = new UiButton({ label: 'Two', width: 120, height: 40 });
    vstack.addChild(btn1, btn2);
    vstack.layout();
    panel.content.addChild(vstack);
    anchor.addChild(panel);

    // btn2 local inside vstack is (12, 60); global inside hudLayer is (412, 360).
    const focus = createFocusManager({ focusRingLayer: hudLayer });
    focus.register(btn1);
    focus.register(btn2);
    expect(focus.focus(btn2)).toBe(true);
    expect(focus.focusRing.visible).toBe(true);
    expect(focus.focusRing.position.x).toBeCloseTo(412, 4);
    expect(focus.focusRing.position.y).toBeCloseTo(360, 4);

    // Also verifies scaled parent transform projects accurately into focusRingLayer.
    panel.scale.set(2, 2);
    focus.syncFocusRing();
    expect(focus.focusRing.position.x).toBeCloseTo(400 + 12 * 2, 4);
    expect(focus.focusRing.position.y).toBeCloseTo(300 + 60 * 2, 4);

    // Right-click (button === 2) must be ignored by UiToggle and UiSlider.
    const toggleCb = vi.fn();
    const toggle = new UiToggle({ label: 'Audio', checked: false, onChange: toggleCb });
    toggle.emit('pointertap', { button: 2 } as never);
    expect(toggle.checked).toBe(false);
    expect(toggleCb).not.toHaveBeenCalled();
    toggle.emit('pointertap', { button: 0 } as never);
    expect(toggle.checked).toBe(true);
    expect(toggleCb).toHaveBeenCalledTimes(1);
    // Plain FederatedEvent without button (AccessibilitySystem) still works.
    toggle.emit('pointertap', {} as never);
    expect(toggle.checked).toBe(false);
    expect(toggleCb).toHaveBeenCalledTimes(2);

    const sliderCb = vi.fn();
    const slider = new UiSlider({
      min: 0,
      max: 1,
      step: 0.1,
      value: 0.2,
      width: 100,
      onChange: sliderCb,
    });
    slider.emit('pointerdown', { button: 2, global: new Point(90, 10) } as never);
    expect(slider.value).toBeCloseTo(0.2, 5);
    expect(sliderCb).not.toHaveBeenCalled();
    slider.emit('pointerdown', { button: 0, global: new Point(80, 10) } as never);
    expect(slider.value).toBeCloseTo(0.8, 5);
    expect(sliderCb).toHaveBeenCalledTimes(1);

    focus.dispose();
  });
});

describe('DevOverlay & Rapier PhysicsDebugDraw 2D/3D', () => {
  it('renders BitmapText dev HUD with FPS, backend badge, ECS stats, and hooks', () => {
    const onStepTick = vi.fn();
    const onSaveReplay = vi.fn();
    let paused = false;

    const overlay = createDevOverlay({
      backend: 'webgpu',
      dpr: 2,
      getEcsStats: () => ({
        entities: 42,
        laggedStreams: ['DamageEvents'],
        states: { player: 'Run' },
      }),
      onTogglePause: () => {
        paused = !paused;
        return paused;
      },
      onStepTick,
      onSaveReplay,
    });

    expect(overlay.textNode).toBeInstanceOf(BitmapText);
    const snap = overlay.recordFrame(16.67, 1.25);
    expect(snap.text).toContain('[WEBGPU]');
    expect(snap.text).toContain('ECS entities: 42');
    expect(snap.text).toContain('DamageEvents');
    expect(snap.text).toContain('player=Run');

    expect(overlay.togglePause()).toBe(true);
    expect(overlay.getSnapshot().text).toContain('PAUSED');
    overlay.stepTick();
    overlay.saveReplay();
    expect(onStepTick).toHaveBeenCalledTimes(1);
    expect(onSaveReplay).toHaveBeenCalledTimes(1);

    overlay.dispose();
  });

  it('draws real Rapier 2D and 3D world.debugRender() buffers cleanly', async () => {
    const RAPIER2D = await initPhysics2D();
    const world2d = new RAPIER2D.World({ x: 0, y: -9.81 });
    const body2d = world2d.createRigidBody(RAPIER2D.RigidBodyDesc.dynamic());
    world2d.createCollider(RAPIER2D.ColliderDesc.cuboid(1, 1), body2d);
    world2d.step();

    const debug2d = createPhysicsDebugDraw2D({
      pixelsPerMeter: 32,
      flipY: true,
    });
    const segs2d = debug2d.update(world2d.debugRender());
    expect(segs2d).toBeGreaterThan(0);
    expect(debug2d.lastSegmentCount).toBe(segs2d);
    debug2d.clear();
    expect(debug2d.lastSegmentCount).toBe(0);
    debug2d.dispose();

    const RAPIER3D = await initPhysics3D();
    const world3d = new RAPIER3D.World({ x: 0, y: -9.81, z: 0 });
    const body3d = world3d.createRigidBody(RAPIER3D.RigidBodyDesc.dynamic());
    world3d.createCollider(RAPIER3D.ColliderDesc.cuboid(1, 1, 1), body3d);
    world3d.step();

    const debug3d = createPhysicsDebugDraw3D({ initialVertexCapacity: 4 });
    expect(debug3d.mesh.castShadow).toBe(false);
    const segs3d = debug3d.update(world3d.debugRender());
    expect(segs3d).toBeGreaterThan(0);
    expect(debug3d.mesh.visible).toBe(true);
    debug3d.setVisible(false);
    expect(debug3d.mesh.visible).toBe(false);
    debug3d.dispose();
  });
});

describe('i18n, InputPromptResolver, AccessibilityController & FatalErrorOverlay', () => {
  it('handles nested translations, interpolation, plural rules, fallback locale, and CJK font fallback', () => {
    const missing = vi.fn();
    const i18n = createI18n({
      defaultLocale: 'en',
      fallbackLocale: 'en',
      fonts: { defaultFont: 'PixelASCII' },
      onMissingKey: missing,
      messages: {
        en: {
          hud: { score: 'Score: {score}' },
          coins: {
            zero: 'No coins',
            one: '1 coin',
            other: '{count} coins',
          },
          onlyEn: 'Fallback works',
        },
        ja: {
          hud: { score: 'スコア: {score}' },
        },
      },
    });

    expect(i18n.t('hud.score', { score: 250 })).toBe('Score: 250');
    expect(i18n.t('coins', { count: 0 })).toBe('No coins');
    expect(i18n.t('coins', { count: 1 })).toBe('1 coin');
    expect(i18n.t('coins', { count: 7 })).toBe('7 coins');
    expect(i18n.needsSystemFontFallback('en')).toBe(false);
    expect(i18n.getFontFamily()).toBe('PixelASCII');

    i18n.setLocale('ja');
    expect(i18n.t('hud.score', { score: 99 })).toBe('スコア: 99');
    expect(i18n.t('onlyEn')).toBe('Fallback works');
    expect(i18n.needsSystemFontFallback('ja')).toBe(true);
    expect(i18n.getFontFamily()).not.toBe('PixelASCII');

    expect(i18n.t('does.not.exist')).toBe('does.not.exist');
    expect(missing).toHaveBeenCalledWith('does.not.exist', 'ja');

    // French count === 0 uses CLDR Intl.PluralRules('fr').select(0) === 'one' when .zero is absent
    // (and must not leak English fallback .zero).
    i18n.addMessages('fr', {
      coins: {
        one: '{count} pièce',
        other: '{count} pièces',
      },
    });
    i18n.setLocale('fr');
    expect(i18n.t('coins', { count: 0 })).toBe('0 pièce');
    expect(i18n.t('coins', { count: 1 })).toBe('1 pièce');
    expect(i18n.t('coins', { count: 2 })).toBe('2 pièces');
  });

  it('resolves input prompt glyphs across devices and manages reduced-motion & subtitle queues', () => {
    const prompts = createInputPromptResolver({
      initialDevice: 'keyboard',
      bindings: {
        jump: { keyboard: 'Space', gamepad: 'South', touch: 'Tap' },
        confirm: { keyboard: 'Enter', gamepad: 'South' },
        cancel: { keyboard: 'Escape', gamepad: 'East' },
      },
    });

    expect(prompts.resolve('jump').glyph).toBe('SPACE');
    expect(prompts.resolve('jump', 'xbox').glyph).toBe('A');
    expect(prompts.resolve('jump', 'playstation').glyph).toBe('✕');
    expect(prompts.resolve('jump', 'switch').glyph).toBe('B');
    expect(prompts.resolve('jump', 'steamdeck').glyph).toBe('A');
    expect(prompts.resolve('jump', 'touch').glyph).toBe('TAP');

    expect(prompts.detectGamepadDevice('DualSense Wireless Controller')).toBe(
      'playstation',
    );
    expect(prompts.detectGamepadDevice('Nintendo Switch Pro Controller')).toBe(
      'switch',
    );
    expect(prompts.detectGamepadDevice('Xbox Wireless Controller')).toBe('xbox');
    expect(
      prompts.detectGamepadDevice(
        'Valve Software Steam Deck Controller (STANDARD GAMEPAD Vendor: 28de Product: 1205)',
      ),
    ).toBe('steamdeck');
    expect(
      detectGamepadPromptDevice('Steam Virtual Gamepad', { isSteamDeck: true }),
    ).toBe('steamdeck');
    // Explicit external DualSense connected to a docked Steam Deck still resolves to PlayStation.
    expect(
      detectGamepadPromptDevice('DualSense Wireless Controller', {
        isSteamDeck: true,
      }),
    ).toBe('playstation');

    const steamDeckFamily: PromptDeviceFamily = 'steamdeck';
    const aliasFamily: PromptFamily = steamDeckFamily;
    expect(isGamepadPromptDevice(aliasFamily)).toBe(true);
    expect(isGamepadPromptDevice('keyboard')).toBe(false);
    expect(isGamepadPromptDevice('touch')).toBe(false);

    // Steam Deck glyphs cover ABXY, LB/RB/LT/RT, L4/L5/R4/R5 rear grips, Menu/View/Steam/QAM, trackpads & sticks.
    expect(STEAMDECK_GLYPHS.South).toBe('A');
    expect(STEAMDECK_GLYPHS.East).toBe('B');
    expect(STEAMDECK_GLYPHS.West).toBe('X');
    expect(STEAMDECK_GLYPHS.North).toBe('Y');
    expect(STEAMDECK_GLYPHS.LB).toBe('L1');
    expect(STEAMDECK_GLYPHS.RB).toBe('R1');
    expect(STEAMDECK_GLYPHS.LT).toBe('L2');
    expect(STEAMDECK_GLYPHS.RT).toBe('R2');
    expect(STEAMDECK_GLYPHS.L4).toBe('L4');
    expect(STEAMDECK_GLYPHS.L5).toBe('L5');
    expect(STEAMDECK_GLYPHS.R4).toBe('R4');
    expect(STEAMDECK_GLYPHS.R5).toBe('R5');
    expect(STEAMDECK_GLYPHS.Back).toBe('View');
    expect(STEAMDECK_GLYPHS.Start).toBe('Menu');
    expect(STEAMDECK_GLYPHS.Steam).toBe('STEAM');
    expect(STEAMDECK_GLYPHS.QAM).toBe('...');
    expect(STEAMDECK_GLYPHS.LS).toBe('L3');
    expect(STEAMDECK_GLYPHS.RS).toBe('R3');
    expect(STEAMDECK_GLYPHS.LeftTrackpad).toBe('L-Pad');
    expect(STEAMDECK_GLYPHS.RightTrackpad).toBe('R-Pad');

    prompts.bind('sprint', { keyboard: 'ShiftLeft', gamepad: 'LB', steamdeck: 'L4' });
    prompts.bind('quickMenu', { keyboard: 'Tab', steamdeck: 'QAM' });
    prompts.bind('aimPad', { keyboard: 'MouseRight', steamdeck: 'RightTrackpad' });
    prompts.setDevice('steamdeck');
    expect(
      prompts.formatHint('Hold {sprint}, use {aimPad}, press {quickMenu}'),
    ).toBe('Hold [L4], use [R-Pad], press [...]');

    prompts.setDevice('playstation');
    expect(prompts.formatHint('Press {confirm} or {cancel}')).toBe(
      'Press [✕] or [○]',
    );

    const a11y = createAccessibilityController({
      reducedMotion: false,
      shakeScale: 0.8,
      uiScale: 1,
      maxSubtitles: 2,
    });
    expect(a11y.getState().effectiveShakeScale).toBe(0.8);

    a11y.applyState({ reducedMotion: true, uiScale: 5 });
    expect(a11y.getState().effectiveShakeScale).toBe(0);
    expect(a11y.getState().uiScale).toBe(2);

    a11y.pushSubtitle({ text: 'Footsteps', priority: 1, durationSeconds: 1 });
    a11y.pushSubtitle({ text: 'Boss roar!', priority: 5, durationSeconds: 2 });
    a11y.pushSubtitle({ text: 'Explosion', priority: 3, durationSeconds: 2 });
    // Max 2 subtitles -> lowest priority ('Footsteps') evicted.
    expect(a11y.getActiveSubtitles().map((s) => s.text)).toEqual([
      'Boss roar!',
      'Explosion',
    ]);

    a11y.update(2.1);
    expect(a11y.getActiveSubtitles()).toHaveLength(0);
    a11y.dispose();
  });

  it('mounts zero-WebGL pure DOM fatal error overlay with diagnostics and two-step save reset confirmation', () => {
    interface FakeEl extends FatalOverlayElementLike {
      readonly tag: string;
      readonly children: FakeEl[];
      readonly attrs: Record<string, string>;
      readonly listeners: Record<string, Array<() => void>>;
      parent: FakeEl | null;
      removeChild(child: FatalOverlayElementLike): unknown;
      click(): void;
    }

    const createEl = (tag: string): FakeEl => {
      const el: FakeEl = {
        tag,
        id: '',
        textContent: '',
        style: {},
        attrs: {},
        children: [],
        listeners: {},
        parent: null,
        get parentNode() {
          return el.parent;
        },
        setAttribute(k, v) {
          el.attrs[k] = v;
        },
        appendChild<T extends FatalOverlayElementLike>(child: T): T {
          const fake = child as unknown as FakeEl;
          fake.parent = el;
          el.children.push(fake);
          return child;
        },
        removeChild(child: FatalOverlayElementLike) {
          const fake = child as unknown as FakeEl;
          const idx = el.children.indexOf(fake);
          if (idx >= 0) {
            el.children.splice(idx, 1);
            fake.parent = null;
          }
          return child;
        },
        remove() {
          if (el.parent) {
            const idx = el.parent.children.indexOf(el);
            if (idx >= 0) {
              el.parent.children.splice(idx, 1);
            }
            el.parent = null;
          }
        },
        addEventListener(type, fn) {
          (el.listeners[type] ??= []).push(fn);
        },
        removeEventListener(type, fn) {
          const list = el.listeners[type];
          if (list) {
            const idx = list.indexOf(fn);
            if (idx >= 0) {
              list.splice(idx, 1);
            }
          }
        },
        click() {
          for (const fn of el.listeners.click ?? []) {
            fn();
          }
        },
      };
      return el;
    };

    const body = createEl('body');
    const fakeDoc: FatalOverlayDocumentLike = {
      body,
      createElement: createEl,
    };

    const onReload = vi.fn();
    const onExportSave = vi.fn();
    const onResetSave = vi.fn();
    const onCopyDiagnostics = vi.fn();

    const overlay = mountFatalErrorOverlay({
      title: 'WebGPU Failed',
      error: new Error('Adapter unavailable'),
      diagnostics: { code: 'GPU_INIT_FAILED', hasNavigatorGpu: false },
      document: fakeDoc,
      onReload,
      onExportSave,
      onResetSave,
      onCopyDiagnostics,
    });

    expect(body.children).toHaveLength(1);
    expect(overlay.getDiagnosticsText()).toContain('GPU_INIT_FAILED');
    expect(overlay.getDiagnosticsText()).toContain('Adapter unavailable');

    const findButtons = (root: FakeEl): FakeEl[] => {
      const out: FakeEl[] = [];
      if (root.tag === 'button') {
        out.push(root);
      }
      for (const c of root.children) {
        out.push(...findButtons(c));
      }
      return out;
    };

    const buttons = findButtons(body.children[0]!);
    const byText = (label: string) =>
      buttons.find((b) => b.textContent === label)!;

    byText('Reload').click();
    expect(onReload).toHaveBeenCalledTimes(1);

    byText('Export Save').click();
    expect(onExportSave).toHaveBeenCalledTimes(1);

    // Reset Save requires 2 clicks to confirm.
    const resetBtn = byText('Reset Save');
    resetBtn.click();
    expect(onResetSave).not.toHaveBeenCalled();
    expect(resetBtn.textContent).toBe('Confirm Reset Save');
    resetBtn.click();
    expect(onResetSave).toHaveBeenCalledTimes(1);

    byText('Copy Diagnostics').click();
    expect(onCopyDiagnostics).toHaveBeenCalledTimes(1);

    overlay.update(new Error('Updated failure'));
    expect(overlay.getDiagnosticsText()).toContain('Updated failure');

    // XSS safety (textContent-only, no innerHTML) + circular diagnostics.extra + BigInt safety.
    const circular: Record<string, unknown> = { label: 'loop', big: 42n };
    circular.self = circular;
    const xssPayload = '<script>alert("xss")</script><img src=x onerror=alert(1)>';
    expect(() =>
      overlay.update(new Error(xssPayload), {
        code: 'CIRCULAR_TEST',
        extra: circular,
      }),
    ).not.toThrow();
    const diagText = overlay.getDiagnosticsText();
    expect(diagText).toContain('[Circular]');
    expect(diagText).toContain('42n');
    const parsedDiag = JSON.parse(diagText) as { message: string; extra: { big: string; self: string } };
    expect(parsedDiag.message).toBe(xssPayload);
    expect(parsedDiag.extra.big).toBe('42n');
    expect(parsedDiag.extra.self).toBe('[Circular]');
    // Ensure no innerHTML property was ever written anywhere in the mounted overlay tree.
    const assertNoInnerHtml = (node: FakeEl): void => {
      expect('innerHTML' in node).toBe(false);
      for (const c of node.children) {
        assertNoInnerHtml(c);
      }
    };
    assertNoInnerHtml(body.children[0]!);

    overlay.dismiss();
    expect(body.children).toHaveLength(0);
  });
});
