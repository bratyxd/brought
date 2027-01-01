import { Vector3, type Container3D, type View3D } from '@pixi/3d';
import {
  BitmapText,
  Container,
  Graphics,
  Point,
  Rectangle,
  type ContainerChild,
  type FederatedEvent,
  type FederatedPointerEvent,
  type TextStyleOptions,
} from 'pixi.js';
import type { AudioService, Vec3Like } from '../shared/types';
import type { SafeAreaInsets } from './viewport';

/* -------------------------------------------------------------------------- */
/* HUD Layout Anchors & Stacks (Container-Only Parents, BitmapText Dynamic)   */
/* -------------------------------------------------------------------------- */

export type HudAnchor =
  | 'top-left'
  | 'top-center'
  | 'top-right'
  | 'middle-left'
  | 'center'
  | 'middle-right'
  | 'bottom-left'
  | 'bottom-center'
  | 'bottom-right';

export interface HudAnchorContainerOptions {
  readonly anchor?: HudAnchor;
  readonly offsetX?: number;
  readonly offsetY?: number;
  readonly safeArea?: Partial<SafeAreaInsets>;
  readonly label?: string;
}

/**
 * 9-point screen-anchored HUD container respecting safe-area insets.
 * Call `layout(viewportWidth, viewportHeight)` on startup and inside `renderer.onResize`.
 */
export class HudAnchorContainer extends Container {
  public anchor: HudAnchor;
  public offsetX: number;
  public offsetY: number;
  public safeArea: SafeAreaInsets;

  constructor(options: HudAnchorContainerOptions = {}) {
    super({ label: options.label ?? 'brought-hud-anchor' });
    this.anchor = options.anchor ?? 'top-left';
    this.offsetX = options.offsetX ?? 0;
    this.offsetY = options.offsetY ?? 0;
    this.safeArea = {
      top: Math.max(0, options.safeArea?.top ?? 0),
      right: Math.max(0, options.safeArea?.right ?? 0),
      bottom: Math.max(0, options.safeArea?.bottom ?? 0),
      left: Math.max(0, options.safeArea?.left ?? 0),
    };
  }

  public layout(
    viewportWidth: number,
    viewportHeight: number,
    safeAreaOverride?: Partial<SafeAreaInsets>,
  ): void {
    if (safeAreaOverride !== undefined) {
      this.safeArea = {
        top: Math.max(0, safeAreaOverride.top ?? this.safeArea.top),
        right: Math.max(0, safeAreaOverride.right ?? this.safeArea.right),
        bottom: Math.max(0, safeAreaOverride.bottom ?? this.safeArea.bottom),
        left: Math.max(0, safeAreaOverride.left ?? this.safeArea.left),
      };
    }

    const left = this.safeArea.left;
    const right = Math.max(left, viewportWidth - this.safeArea.right);
    const top = this.safeArea.top;
    const bottom = Math.max(top, viewportHeight - this.safeArea.bottom);
    const centerX = (left + right) * 0.5;
    const centerY = (top + bottom) * 0.5;

    let x = left;
    let y = top;

    if (this.anchor.endsWith('center') || this.anchor === 'center') {
      x = centerX;
    } else if (this.anchor.endsWith('right')) {
      x = right;
    }

    if (this.anchor.startsWith('middle') || this.anchor === 'center') {
      y = centerY;
    } else if (this.anchor.startsWith('bottom')) {
      y = bottom;
    }

    this.position.set(x + this.offsetX, y + this.offsetY);
  }
}

export type StackAlign = 'start' | 'center' | 'end';

export interface StackPadding {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

export interface StackContainerOptions {
  readonly gap?: number;
  readonly padding?: number | Partial<StackPadding>;
  readonly align?: StackAlign;
  readonly label?: string;
}

function normalizePadding(
  padding?: number | Partial<StackPadding>,
): StackPadding {
  if (typeof padding === 'number') {
    const p = Math.max(0, padding);
    return { top: p, right: p, bottom: p, left: p };
  }
  return {
    top: Math.max(0, padding?.top ?? 0),
    right: Math.max(0, padding?.right ?? 0),
    bottom: Math.max(0, padding?.bottom ?? 0),
    left: Math.max(0, padding?.left ?? 0),
  };
}

function measureChildSize(child: ContainerChild): { width: number; height: number } {
  const sized = child as unknown as {
    uiWidth?: number;
    uiHeight?: number;
    width?: number;
    height?: number;
    getLocalBounds?: () => { width: number; height: number };
  };
  if (typeof sized.uiWidth === 'number' && typeof sized.uiHeight === 'number') {
    return { width: sized.uiWidth, height: sized.uiHeight };
  }
  if (typeof sized.getLocalBounds === 'function') {
    try {
      const b = sized.getLocalBounds();
      if (Number.isFinite(b.width) && Number.isFinite(b.height)) {
        return { width: Math.max(0, b.width), height: Math.max(0, b.height) };
      }
    } catch {
      // Fall back to width/height properties below.
    }
  }
  return {
    width: typeof sized.width === 'number' && Number.isFinite(sized.width) ? sized.width : 0,
    height: typeof sized.height === 'number' && Number.isFinite(sized.height) ? sized.height : 0,
  };
}

/**
 * Vertical layout stack container positioning visible children top-to-bottom.
 */
export class VStack extends Container {
  public gap: number;
  public padding: StackPadding;
  public align: StackAlign;
  public uiWidth = 0;
  public uiHeight = 0;

  constructor(options: StackContainerOptions = {}) {
    super({ label: options.label ?? 'brought-vstack' });
    this.gap = Math.max(0, options.gap ?? 8);
    this.padding = normalizePadding(options.padding);
    this.align = options.align ?? 'start';
  }

  public layout(): { readonly width: number; readonly height: number } {
    const visibleChildren = this.children.filter((c) => c.visible);
    const measurements = visibleChildren.map((child) => ({
      child,
      size: measureChildSize(child),
    }));

    let maxCross = 0;
    for (const m of measurements) {
      if (m.size.width > maxCross) {
        maxCross = m.size.width;
      }
    }

    let cursorY = this.padding.top;
    for (let i = 0; i < measurements.length; i++) {
      const { child, size } = measurements[i]!;
      let x = this.padding.left;
      if (this.align === 'center') {
        x = this.padding.left + (maxCross - size.width) * 0.5;
      } else if (this.align === 'end') {
        x = this.padding.left + (maxCross - size.width);
      }
      child.position.set(x, cursorY);
      cursorY += size.height;
      if (i < measurements.length - 1) {
        cursorY += this.gap;
      }
    }

    this.uiWidth = this.padding.left + maxCross + this.padding.right;
    this.uiHeight = cursorY + this.padding.bottom;
    return { width: this.uiWidth, height: this.uiHeight };
  }
}

/**
 * Horizontal layout stack container positioning visible children left-to-right.
 */
export class HStack extends Container {
  public gap: number;
  public padding: StackPadding;
  public align: StackAlign;
  public uiWidth = 0;
  public uiHeight = 0;

  constructor(options: StackContainerOptions = {}) {
    super({ label: options.label ?? 'brought-hstack' });
    this.gap = Math.max(0, options.gap ?? 8);
    this.padding = normalizePadding(options.padding);
    this.align = options.align ?? 'start';
  }

  public layout(): { readonly width: number; readonly height: number } {
    const visibleChildren = this.children.filter((c) => c.visible);
    const measurements = visibleChildren.map((child) => ({
      child,
      size: measureChildSize(child),
    }));

    let maxCross = 0;
    for (const m of measurements) {
      if (m.size.height > maxCross) {
        maxCross = m.size.height;
      }
    }

    let cursorX = this.padding.left;
    for (let i = 0; i < measurements.length; i++) {
      const { child, size } = measurements[i]!;
      let y = this.padding.top;
      if (this.align === 'center') {
        y = this.padding.top + (maxCross - size.height) * 0.5;
      } else if (this.align === 'end') {
        y = this.padding.top + (maxCross - size.height);
      }
      child.position.set(cursorX, y);
      cursorX += size.width;
      if (i < measurements.length - 1) {
        cursorX += this.gap;
      }
    }

    this.uiWidth = cursorX + this.padding.right;
    this.uiHeight = this.padding.top + maxCross + this.padding.bottom;
    return { width: this.uiWidth, height: this.uiHeight };
  }
}

/* -------------------------------------------------------------------------- */
/* WorldLabelLayer (3D -> 2D Screen Projection with Scratch Object Reuse)     */
/* -------------------------------------------------------------------------- */

interface TrackedWorldLabel {
  readonly id: string;
  readonly label: Container;
  readonly target: Container3D | (() => Vec3Like);
  readonly offset: Vec3Like;
}

/**
 * Passive 2D HUD overlay layer projecting 3D world targets into 2D screen coordinates
 * via `view3d.worldToScreen(point, scratchPoint)`.
 *
 * Reuses internal `Vector3` and `Point` scratch objects (zero per-frame allocations)
 * and automatically hides labels behind the camera (`worldToScreen === null`).
 */
export class WorldLabelLayer extends Container {
  private readonly tracked = new Map<string, TrackedWorldLabel>();
  private readonly scratchWorld = new Vector3();
  private readonly scratchScreen = new Point();

  constructor(label = 'brought-world-labels') {
    super({ label });
    this.eventMode = 'none';
  }

  public track(
    id: string,
    labelNode: Container,
    target: Container3D | (() => Vec3Like),
    offset: Vec3Like = { x: 0, y: 0, z: 0 },
  ): void {
    const existing = this.tracked.get(id);
    if (existing !== undefined && existing.label !== labelNode) {
      existing.label.removeFromParent();
    }
    if (labelNode.parent !== this) {
      this.addChild(labelNode);
    }
    this.tracked.set(id, { id, label: labelNode, target, offset });
  }

  public untrack(id: string, destroyLabel = false): boolean {
    const entry = this.tracked.get(id);
    if (entry === undefined) {
      return false;
    }
    this.tracked.delete(id);
    entry.label.removeFromParent();
    if (destroyLabel && !entry.label.destroyed) {
      entry.label.destroy({ children: true });
    }
    return true;
  }

  public update(
    view3d: Pick<View3D, 'worldToScreen'> | {
      worldToScreen(position: Vec3Like, out?: Point): Point | null;
    },
  ): void {
    for (const entry of this.tracked.values()) {
      if (entry.label.destroyed) {
        this.tracked.delete(entry.id);
        continue;
      }

      if (typeof entry.target === 'function') {
        const pos = entry.target();
        this.scratchWorld.set(
          pos.x + entry.offset.x,
          pos.y + entry.offset.y,
          pos.z + entry.offset.z,
        );
      } else {
        entry.target.getGlobalPosition(this.scratchWorld);
        this.scratchWorld.x += entry.offset.x;
        this.scratchWorld.y += entry.offset.y;
        this.scratchWorld.z += entry.offset.z;
      }

      const projected = view3d.worldToScreen(
        this.scratchWorld,
        this.scratchScreen,
      );
      if (projected === null) {
        entry.label.visible = false;
      } else {
        entry.label.visible = true;
        entry.label.position.set(projected.x, projected.y);
      }
    }
  }

  public get trackedCount(): number {
    return this.tracked.size;
  }

  public clear(destroyLabels = false): void {
    for (const entry of this.tracked.values()) {
      entry.label.removeFromParent();
      if (destroyLabels && !entry.label.destroyed) {
        entry.label.destroy({ children: true });
      }
    }
    this.tracked.clear();
  }
}

/* -------------------------------------------------------------------------- */
/* PixiJS v8 BitmapText UI Widgets (Container Parents Only)                   */
/* -------------------------------------------------------------------------- */

const DEFAULT_UI_TEXT_STYLE: Partial<TextStyleOptions> = {
  fontFamily: 'sans-serif',
  fontSize: 16,
  fill: 0xf8fafc,
};

export interface UiPanelOptions {
  readonly width: number;
  readonly height: number;
  readonly radius?: number;
  readonly fillColor?: number;
  readonly fillAlpha?: number;
  readonly borderColor?: number;
  readonly borderWidth?: number;
  /** When `true`, blocks pointer clicks from falling through to the scene behind the panel. Defaults to `false`. */
  readonly blockPointer?: boolean;
  readonly label?: string;
}

/**
 * Container-based UI panel pairing a `Graphics` backdrop with a dedicated `content` `Container`.
 */
export class UiPanel extends Container {
  public readonly background: Graphics;
  public readonly content: Container;
  public uiWidth: number;
  public uiHeight: number;
  private readonly radius: number;
  private readonly fillColor: number;
  private readonly fillAlpha: number;
  private readonly borderColor: number;
  private readonly borderWidth: number;

  constructor(options: UiPanelOptions) {
    super({ label: options.label ?? 'brought-ui-panel' });
    this.uiWidth = Math.max(1, options.width);
    this.uiHeight = Math.max(1, options.height);
    this.radius = Math.max(0, options.radius ?? 8);
    this.fillColor = options.fillColor ?? 0x0f172a;
    this.fillAlpha = options.fillAlpha ?? 0.9;
    this.borderColor = options.borderColor ?? 0x334155;
    this.borderWidth = Math.max(0, options.borderWidth ?? 1.5);

    this.eventMode = options.blockPointer ? 'static' : 'passive';
    this.background = new Graphics();
    this.background.eventMode = 'none';
    this.content = new Container({ label: 'panel-content' });
    this.addChild(this.background, this.content);
    this.redraw();
  }

  public resize(width: number, height: number): void {
    this.uiWidth = Math.max(1, width);
    this.uiHeight = Math.max(1, height);
    this.redraw();
  }

  private redraw(): void {
    this.background.clear();
    this.background
      .roundRect(0, 0, this.uiWidth, this.uiHeight, this.radius)
      .fill({ color: this.fillColor, alpha: this.fillAlpha });
    if (this.borderWidth > 0) {
      this.background.stroke({
        width: this.borderWidth,
        color: this.borderColor,
      });
    }
    this.hitArea = new Rectangle(0, 0, this.uiWidth, this.uiHeight);
  }
}

export interface UiButtonOptions {
  readonly label: string;
  readonly width?: number;
  readonly height?: number;
  readonly radius?: number;
  readonly fillColor?: number;
  readonly hoverColor?: number;
  readonly activeColor?: number;
  readonly disabledColor?: number;
  readonly borderColor?: number;
  readonly focusBorderColor?: number;
  readonly textStyle?: Partial<TextStyleOptions>;
  readonly disabled?: boolean;
  readonly accessibleTitle?: string;
  readonly accessibleHint?: string;
  readonly audio?: AudioService | null;
  readonly clickSfx?: string;
  readonly hoverSfx?: string;
  readonly onClick?: () => void;
}

/**
 * Interactive PixiJS v8 `Container` button with `BitmapText` label, `eventMode: 'static'`,
 * screen-reader metadata, and keyboard/gamepad focus support.
 */
export class UiButton extends Container {
  public readonly background: Graphics;
  public readonly labelText: BitmapText;
  public uiWidth: number;
  public uiHeight: number;
  private readonly radius: number;
  private readonly fillColor: number;
  private readonly hoverColor: number;
  private readonly activeColor: number;
  private readonly disabledColor: number;
  private readonly borderColor: number;
  private readonly focusBorderColor: number;
  private readonly audio: AudioService | null;
  private readonly clickSfx?: string;
  private readonly hoverSfx?: string;
  private readonly onClickCb?: () => void;
  private _disabled: boolean;
  private _hovered = false;
  private _pressed = false;
  private _focused = false;

  constructor(options: UiButtonOptions) {
    super({ label: `brought-ui-button-${options.label}` });
    this.uiWidth = Math.max(24, options.width ?? 180);
    this.uiHeight = Math.max(24, options.height ?? 44);
    this.radius = Math.max(0, options.radius ?? 8);
    this.fillColor = options.fillColor ?? 0x1e293b;
    this.hoverColor = options.hoverColor ?? 0x334155;
    this.activeColor = options.activeColor ?? 0x2563eb;
    this.disabledColor = options.disabledColor ?? 0x1e293b;
    this.borderColor = options.borderColor ?? 0x475569;
    this.focusBorderColor = options.focusBorderColor ?? 0x38bdf8;
    this.audio = options.audio ?? null;
    this.clickSfx = options.clickSfx;
    this.hoverSfx = options.hoverSfx;
    this.onClickCb = options.onClick;
    this._disabled = options.disabled ?? false;

    this.eventMode = 'static';
    this.cursor = this._disabled ? 'default' : 'pointer';
    this.accessible = true;
    this.accessibleTitle = options.accessibleTitle ?? options.label;
    if (options.accessibleHint !== undefined) {
      this.accessibleHint = options.accessibleHint;
    }
    this.hitArea = new Rectangle(0, 0, this.uiWidth, this.uiHeight);

    this.background = new Graphics();
    this.background.eventMode = 'none';

    this.labelText = new BitmapText({
      text: options.label,
      style: { ...DEFAULT_UI_TEXT_STYLE, ...options.textStyle },
    });
    this.labelText.anchor.set(0.5, 0.5);
    this.labelText.position.set(this.uiWidth * 0.5, this.uiHeight * 0.5);
    this.labelText.eventMode = 'none';

    this.addChild(this.background, this.labelText);

    this.on('pointerover', () => {
      if (this._disabled) {
        return;
      }
      this._hovered = true;
      if (this.hoverSfx !== undefined) {
        this.audio?.play(this.hoverSfx, { channel: 'ui' });
      }
      this.redraw();
    });
    this.on('pointerout', () => {
      this._hovered = false;
      this._pressed = false;
      this.redraw();
    });
    this.on('pointerdown', () => {
      if (this._disabled) {
        return;
      }
      this._pressed = true;
      this.redraw();
    });
    this.on('pointerup', () => {
      this._pressed = false;
      this.redraw();
    });
    this.on('pointerupoutside', () => {
      this._pressed = false;
      this.redraw();
    });
    // Guard pointer fields (`e?.global?.x`) since AccessibilitySystem dispatches plain FederatedEvents.
    this.on('pointertap', (e?: FederatedEvent) => {
      const pointerEvent = e as FederatedPointerEvent | undefined;
      if (
        pointerEvent?.button !== undefined &&
        pointerEvent.button !== 0
      ) {
        return;
      }
      this.activate();
    });

    this.redraw();
  }

  public get disabled(): boolean {
    return this._disabled;
  }

  public setDisabled(disabled: boolean): void {
    this._disabled = disabled;
    this.cursor = disabled ? 'default' : 'pointer';
    this.alpha = disabled ? 0.55 : 1;
    if (disabled) {
      this._hovered = false;
      this._pressed = false;
    }
    this.redraw();
  }

  public setFocused(focused: boolean): void {
    this._focused = focused;
    this.redraw();
  }

  public setLabel(text: string): void {
    this.labelText.text = text;
    this.accessibleTitle = text;
  }

  public activate(): void {
    if (this._disabled) {
      return;
    }
    if (this.clickSfx !== undefined) {
      this.audio?.play(this.clickSfx, { channel: 'ui' });
    }
    this.onClickCb?.();
  }

  private redraw(): void {
    const bg = this._disabled
      ? this.disabledColor
      : this._pressed
        ? this.activeColor
        : this._hovered
          ? this.hoverColor
          : this.fillColor;
    const strokeColor = this._focused ? this.focusBorderColor : this.borderColor;
    const strokeWidth = this._focused ? 2.5 : 1.5;

    this.background.clear();
    this.background
      .roundRect(0, 0, this.uiWidth, this.uiHeight, this.radius)
      .fill(bg)
      .stroke({ width: strokeWidth, color: strokeColor });
  }
}

export interface UiToggleOptions {
  readonly label?: string;
  readonly checked?: boolean;
  readonly width?: number;
  readonly height?: number;
  readonly disabled?: boolean;
  readonly accessibleTitle?: string;
  readonly textStyle?: Partial<TextStyleOptions>;
  readonly onChange?: (checked: boolean) => void;
}

/**
 * Interactive boolean toggle switch built on `Container` + `Graphics` + `BitmapText`.
 */
export class UiToggle extends Container {
  public readonly track: Graphics;
  public readonly labelText: BitmapText;
  public uiWidth: number;
  public uiHeight: number;
  private _checked: boolean;
  private _disabled: boolean;
  private _focused = false;
  private readonly onChangeCb?: (checked: boolean) => void;

  constructor(options: UiToggleOptions = {}) {
    super({ label: `brought-ui-toggle-${options.label ?? 'switch'}` });
    this._checked = options.checked ?? false;
    this._disabled = options.disabled ?? false;
    this.uiWidth = Math.max(48, options.width ?? 180);
    this.uiHeight = Math.max(26, options.height ?? 32);
    this.onChangeCb = options.onChange;

    this.eventMode = 'static';
    this.cursor = this._disabled ? 'default' : 'pointer';
    this.accessible = true;
    this.accessibleTitle = options.accessibleTitle ?? options.label ?? 'Toggle';
    this.hitArea = new Rectangle(0, 0, this.uiWidth, this.uiHeight);

    this.track = new Graphics();
    this.track.eventMode = 'none';

    this.labelText = new BitmapText({
      text: options.label ?? '',
      style: { ...DEFAULT_UI_TEXT_STYLE, ...options.textStyle },
    });
    this.labelText.anchor.set(0, 0.5);
    this.labelText.position.set(56, this.uiHeight * 0.5);
    this.labelText.eventMode = 'none';

    this.addChild(this.track, this.labelText);

    this.on('pointertap', (e?: FederatedEvent) => {
      const pointerEvent = e as FederatedPointerEvent | undefined;
      if (
        pointerEvent?.button !== undefined &&
        pointerEvent.button !== 0
      ) {
        return;
      }
      this.toggle();
    });

    this.redraw();
  }

  public get checked(): boolean {
    return this._checked;
  }

  public get disabled(): boolean {
    return this._disabled;
  }

  public setDisabled(disabled: boolean): void {
    this._disabled = disabled;
    this.cursor = disabled ? 'default' : 'pointer';
    this.alpha = disabled ? 0.55 : 1;
    this.redraw();
  }

  public setFocused(focused: boolean): void {
    this._focused = focused;
    this.redraw();
  }

  public setChecked(value: boolean, silent = false): void {
    const next = Boolean(value);
    if (next === this._checked) {
      return;
    }
    this._checked = next;
    this.redraw();
    if (!silent) {
      this.onChangeCb?.(this._checked);
    }
  }

  public toggle(): void {
    if (this._disabled) {
      return;
    }
    this.setChecked(!this._checked, false);
  }

  private redraw(): void {
    const trackW = 44;
    const trackH = 24;
    const trackY = (this.uiHeight - trackH) * 0.5;
    const knobRadius = 9;
    const knobX = this._checked ? trackW - 12 : 12;

    this.track.clear();
    this.track
      .roundRect(0, trackY, trackW, trackH, trackH * 0.5)
      .fill(this._checked ? 0x2563eb : 0x334155)
      .stroke({
        width: this._focused ? 2 : 1,
        color: this._focused ? 0x38bdf8 : 0x64748b,
      });
    this.track
      .circle(knobX, trackY + trackH * 0.5, knobRadius)
      .fill(0xf8fafc);
  }
}

export interface UiSliderOptions {
  readonly min?: number;
  readonly max?: number;
  readonly value?: number;
  readonly step?: number;
  readonly width?: number;
  readonly height?: number;
  readonly disabled?: boolean;
  readonly accessibleTitle?: string;
  readonly onChange?: (value: number) => void;
}

/**
 * Interactive horizontal slider supporting pointer drag (`globalpointermove`)
 * and keyboard/gamepad stepping (`stepBy`).
 */
export class UiSlider extends Container {
  public readonly graphics: Graphics;
  public uiWidth: number;
  public uiHeight: number;
  public readonly min: number;
  public readonly max: number;
  public readonly step: number;
  private _value: number;
  private _disabled: boolean;
  private _focused = false;
  private _dragging = false;
  private readonly onChangeCb?: (value: number) => void;

  constructor(options: UiSliderOptions = {}) {
    super({ label: 'brought-ui-slider' });
    this.min = options.min ?? 0;
    this.max = Math.max(this.min + 1e-6, options.max ?? 1);
    this.step = Math.max(0, options.step ?? 0.05);
    this._value = this.clampValue(options.value ?? this.min);
    this._disabled = options.disabled ?? false;
    this.uiWidth = Math.max(60, options.width ?? 200);
    this.uiHeight = Math.max(20, options.height ?? 28);
    this.onChangeCb = options.onChange;

    this.eventMode = 'static';
    this.cursor = this._disabled ? 'default' : 'pointer';
    this.accessible = true;
    this.accessibleTitle = options.accessibleTitle ?? 'Slider';
    this.hitArea = new Rectangle(0, 0, this.uiWidth, this.uiHeight);

    this.graphics = new Graphics();
    this.graphics.eventMode = 'none';
    this.addChild(this.graphics);

    const updateFromPointer = (event: FederatedPointerEvent): void => {
      if (this._disabled || !event.global) {
        return;
      }
      const local = this.toLocal(event.global);
      const ratio = Math.max(0, Math.min(1, local.x / this.uiWidth));
      this.setValue(this.min + ratio * (this.max - this.min));
    };

    this.on('pointerdown', (e: FederatedPointerEvent) => {
      if (this._disabled) {
        return;
      }
      if (e?.button !== undefined && e.button !== 0) {
        return;
      }
      this._dragging = true;
      updateFromPointer(e);
    });
    this.on('globalpointermove', (e: FederatedPointerEvent) => {
      if (this._dragging) {
        updateFromPointer(e);
      }
    });
    const endDrag = (): void => {
      this._dragging = false;
    };
    this.on('pointerup', endDrag);
    this.on('pointerupoutside', endDrag);

    this.redraw();
  }

  public get value(): number {
    return this._value;
  }

  public get disabled(): boolean {
    return this._disabled;
  }

  public setDisabled(disabled: boolean): void {
    this._disabled = disabled;
    this.cursor = disabled ? 'default' : 'pointer';
    this.alpha = disabled ? 0.55 : 1;
    this._dragging = false;
    this.redraw();
  }

  public setFocused(focused: boolean): void {
    this._focused = focused;
    this.redraw();
  }

  public setValue(nextValue: number, silent = false): void {
    const clamped = this.clampValue(nextValue);
    if (clamped === this._value) {
      return;
    }
    this._value = clamped;
    this.redraw();
    if (!silent) {
      this.onChangeCb?.(this._value);
    }
  }

  public stepBy(direction: -1 | 1): void {
    if (this._disabled) {
      return;
    }
    const delta =
      this.step > 0 ? this.step * direction : (this.max - this.min) * 0.1 * direction;
    this.setValue(this._value + delta, false);
  }

  private clampValue(raw: number): number {
    const bounded = Math.max(this.min, Math.min(this.max, raw));
    if (this.step > 0) {
      const snapped =
        this.min + Math.round((bounded - this.min) / this.step) * this.step;
      return Math.max(this.min, Math.min(this.max, snapped));
    }
    return bounded;
  }

  private redraw(): void {
    const ratio = (this._value - this.min) / (this.max - this.min);
    const trackH = 6;
    const trackY = (this.uiHeight - trackH) * 0.5;
    const fillW = Math.max(0, Math.min(this.uiWidth, this.uiWidth * ratio));
    const thumbX = fillW;

    this.graphics.clear();
    this.graphics
      .roundRect(0, trackY, this.uiWidth, trackH, 3)
      .fill(0x334155);
    if (fillW > 0) {
      this.graphics
        .roundRect(0, trackY, fillW, trackH, 3)
        .fill(0x38bdf8);
    }
    this.graphics
      .circle(thumbX, this.uiHeight * 0.5, 8)
      .fill(0xf8fafc)
      .stroke({
        width: this._focused ? 2.5 : 1.5,
        color: this._focused ? 0x38bdf8 : 0x1e293b,
      });
  }
}

export interface UiProgressBarOptions {
  readonly width?: number;
  readonly height?: number;
  readonly value?: number;
  readonly backgroundColor?: number;
  readonly fillColor?: number;
  readonly borderColor?: number;
  readonly radius?: number;
  readonly showText?: boolean;
  readonly textStyle?: Partial<TextStyleOptions>;
}

/**
 * Passive HUD progress bar (`eventMode: 'none'`) using `BitmapText` for optional live readouts.
 */
export class UiProgressBar extends Container {
  public readonly graphics: Graphics;
  public readonly valueText: BitmapText | null;
  public uiWidth: number;
  public uiHeight: number;
  private _value: number;
  private readonly backgroundColor: number;
  private readonly fillColor: number;
  private readonly borderColor: number;
  private readonly radius: number;

  constructor(options: UiProgressBarOptions = {}) {
    super({ label: 'brought-ui-progress' });
    this.eventMode = 'none';
    this.uiWidth = Math.max(20, options.width ?? 200);
    this.uiHeight = Math.max(8, options.height ?? 18);
    this._value = Math.max(0, Math.min(1, options.value ?? 0));
    this.backgroundColor = options.backgroundColor ?? 0x1e293b;
    this.fillColor = options.fillColor ?? 0x22c55e;
    this.borderColor = options.borderColor ?? 0x475569;
    this.radius = Math.max(0, options.radius ?? 4);

    this.graphics = new Graphics();
    this.graphics.eventMode = 'none';
    this.addChild(this.graphics);

    if (options.showText) {
      this.valueText = new BitmapText({
        text: `${Math.round(this._value * 100)}%`,
        style: { ...DEFAULT_UI_TEXT_STYLE, fontSize: 12, ...options.textStyle },
      });
      this.valueText.anchor.set(0.5, 0.5);
      this.valueText.position.set(this.uiWidth * 0.5, this.uiHeight * 0.5);
      this.valueText.eventMode = 'none';
      this.addChild(this.valueText);
    } else {
      this.valueText = null;
    }

    this.redraw();
  }

  public get value(): number {
    return this._value;
  }

  public setValue(ratio: number, customText?: string): void {
    const clamped = Number.isFinite(ratio)
      ? Math.max(0, Math.min(1, ratio))
      : 0;
    const changed = clamped !== this._value;
    this._value = clamped;
    if (this.valueText !== null) {
      this.valueText.text = customText ?? `${Math.round(this._value * 100)}%`;
    }
    if (changed) {
      this.redraw();
    }
  }

  private redraw(): void {
    const fillW = this.uiWidth * this._value;
    this.graphics.clear();
    this.graphics
      .roundRect(0, 0, this.uiWidth, this.uiHeight, this.radius)
      .fill(this.backgroundColor);
    if (fillW > 0) {
      this.graphics
        .roundRect(0, 0, fillW, this.uiHeight, this.radius)
        .fill(this.fillColor);
    }
    this.graphics
      .roundRect(0, 0, this.uiWidth, this.uiHeight, this.radius)
      .stroke({ width: 1, color: this.borderColor });
  }
}

/* -------------------------------------------------------------------------- */
/* FocusManager (Keyboard + Gamepad Navigation, Focus Ring & Accessibility)   */
/* -------------------------------------------------------------------------- */

export interface FocusableUiItem {
  readonly id?: string;
  readonly container: Container;
  readonly accessibleTitle?: string;
  readonly order?: number;
  readonly isDisabled?: () => boolean;
  readonly onFocus?: () => void;
  readonly onBlur?: () => void;
  readonly onActivate?: () => void;
  readonly onAdjust?: (delta: -1 | 1) => void;
}

export interface GamepadNavButtons {
  readonly up?: boolean;
  readonly down?: boolean;
  readonly left?: boolean;
  readonly right?: boolean;
  readonly confirm?: boolean;
  readonly cancel?: boolean;
}

export interface FocusManagerOptions {
  /** Optional HUD overlay layer receiving the shared visual focus ring `Graphics`. */
  readonly focusRingLayer?: Container | null;
  /** Visual focus ring stroke color. Defaults to `0x38bdf8`. */
  readonly ringColor?: number;
  /** Visual focus ring stroke width. Defaults to `2.5`. */
  readonly ringWidth?: number;
  /** Padding around focused control bounds. Defaults to `4`. */
  readonly ringPadding?: number;
  /** Whether moving past the last item wraps to the first. Defaults to `true`. */
  readonly wrap?: boolean;
  /** Optional callback fired on Escape / Gamepad B cancel. */
  readonly onCancel?: () => void;
}

export interface FocusManager {
  /** Visual focus ring `Graphics` (`eventMode: 'none'`). */
  readonly focusRing: Graphics;
  /** Register a focusable UI item (or widget) and sync Pixi `accessible`/`tabIndex`. */
  register(item: FocusableUiItem | UiButton | UiToggle | UiSlider): () => void;
  /** Remove an item by reference or container. */
  unregister(itemOrContainer: FocusableUiItem | Container): boolean;
  /** Focus a specific item or container. Returns `true` if focus changed/succeeded. */
  focus(itemOrContainer: FocusableUiItem | Container): boolean;
  /** Focus by index among registered items. */
  focusIndex(index: number): boolean;
  /** Clear active focus and hide focus ring. */
  blur(): void;
  /** Move focus forward (`+1`) or backward (`-1`), skipping disabled/hidden items. */
  moveNext(): FocusableUiItem | null;
  movePrevious(): FocusableUiItem | null;
  /** Handle a directional step (`up`/`down`/`left`/`right`). Calls `onAdjust` for left/right when present. */
  moveDirection(dir: 'up' | 'down' | 'left' | 'right'): boolean;
  /** Trigger activation (`Enter`/`Space`/Gamepad A) on the currently focused item. */
  activate(): boolean;
  /** Trigger cancel callback (`Escape`/Gamepad B). */
  cancel(): void;
  /** Process a keyboard `code` (`ArrowUp`, `ArrowDown`, `ArrowLeft`, `ArrowRight`, `Tab`, `Enter`, `Space`, `Escape`). */
  handleKey(code: string, shiftKey?: boolean): boolean;
  /** Process edge-triggered gamepad navigation button state. */
  handleGamepad(buttons: GamepadNavButtons): boolean;
  /** Re-sync the visual focus ring position with the currently focused item. */
  syncFocusRing(): void;
  getFocused(): FocusableUiItem | null;
  getItems(): readonly FocusableUiItem[];
  dispose(): void;
}

function wrapWidgetAsFocusable(
  input: FocusableUiItem | UiButton | UiToggle | UiSlider,
): FocusableUiItem {
  if (input instanceof UiButton) {
    return {
      container: input,
      accessibleTitle: input.accessibleTitle ?? undefined,
      isDisabled: () => input.disabled,
      onFocus: () => input.setFocused(true),
      onBlur: () => input.setFocused(false),
      onActivate: () => input.activate(),
    };
  }
  if (input instanceof UiToggle) {
    return {
      container: input,
      accessibleTitle: input.accessibleTitle ?? undefined,
      isDisabled: () => input.disabled,
      onFocus: () => input.setFocused(true),
      onBlur: () => input.setFocused(false),
      onActivate: () => input.toggle(),
    };
  }
  if (input instanceof UiSlider) {
    return {
      container: input,
      accessibleTitle: input.accessibleTitle ?? undefined,
      isDisabled: () => input.disabled,
      onFocus: () => input.setFocused(true),
      onBlur: () => input.setFocused(false),
      onAdjust: (delta) => input.stepBy(delta),
    };
  }
  return input;
}

/**
 * Create a unified keyboard + gamepad UI `FocusManager` with visual focus ring and
 * automatic PixiJS `AccessibilitySystem` (`accessible`, `accessibleTitle`, `eventMode`,
 * `tabIndex`) synchronization.
 */
export function createFocusManager(
  options: FocusManagerOptions = {},
): FocusManager {
  const wrap = options.wrap ?? true;
  const ringColor = options.ringColor ?? 0x38bdf8;
  const ringWidth = options.ringWidth ?? 2.5;
  const ringPadding = options.ringPadding ?? 4;

  const items: FocusableUiItem[] = [];
  let focusedItem: FocusableUiItem | null = null;
  let prevGamepad: Required<GamepadNavButtons> = {
    up: false,
    down: false,
    left: false,
    right: false,
    confirm: false,
    cancel: false,
  };

  const focusRing = new Graphics({ label: 'brought-focus-ring' });
  focusRing.eventMode = 'none';
  focusRing.visible = false;
  if (options.focusRingLayer != null) {
    options.focusRingLayer.addChild(focusRing);
  }
  const scratchCorner0 = new Point();
  const scratchCorner1 = new Point();
  const scratchCorner2 = new Point();
  const scratchCorner3 = new Point();

  const isFocusable = (item: FocusableUiItem): boolean => {
    if (item.container.destroyed || !item.container.visible) {
      return false;
    }
    if (item.isDisabled?.() === true) {
      return false;
    }
    return true;
  };

  const syncTabOrder = (): void => {
    items.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    for (let i = 0; i < items.length; i++) {
      const item = items[i]!;
      const c = item.container;
      c.accessible = true;
      if (item.accessibleTitle !== undefined) {
        c.accessibleTitle = item.accessibleTitle;
      } else if (!c.accessibleTitle) {
        c.accessibleTitle = item.id ?? `control-${i + 1}`;
      }
      c.eventMode = 'static';
      c.tabIndex = i + 1;
    }
  };

  const syncFocusRing = (): void => {
    if (focusedItem === null || !isFocusable(focusedItem)) {
      focusRing.visible = false;
      focusRing.clear();
      return;
    }

    const target = focusedItem.container;
    const size = measureChildSize(target);
    const localW = Math.max(8, size.width);
    const localH = Math.max(8, size.height);

    let ringX = target.position.x;
    let ringY = target.position.y;
    let ringW = localW;
    let ringH = localH;

    const ringParent = focusRing.parent;
    if (ringParent !== null) {
      const c0 = ringParent.toLocal({ x: 0, y: 0 }, target, scratchCorner0);
      const c1 = ringParent.toLocal({ x: localW, y: 0 }, target, scratchCorner1);
      const c2 = ringParent.toLocal({ x: 0, y: localH }, target, scratchCorner2);
      const c3 = ringParent.toLocal({ x: localW, y: localH }, target, scratchCorner3);

      const minX = Math.min(c0.x, c1.x, c2.x, c3.x);
      const maxX = Math.max(c0.x, c1.x, c2.x, c3.x);
      const minY = Math.min(c0.y, c1.y, c2.y, c3.y);
      const maxY = Math.max(c0.y, c1.y, c2.y, c3.y);

      if (
        Number.isFinite(minX) &&
        Number.isFinite(minY) &&
        Number.isFinite(maxX) &&
        Number.isFinite(maxY)
      ) {
        ringX = minX;
        ringY = minY;
        ringW = Math.max(8, maxX - minX);
        ringH = Math.max(8, maxY - minY);
      }
    }

    focusRing.clear();
    focusRing
      .roundRect(
        -ringPadding,
        -ringPadding,
        ringW + ringPadding * 2,
        ringH + ringPadding * 2,
        8,
      )
      .stroke({ width: ringWidth, color: ringColor });
    focusRing.position.set(ringX, ringY);
    focusRing.visible = true;
  };

  const setFocus = (next: FocusableUiItem | null): boolean => {
    if (next !== null && !isFocusable(next)) {
      return false;
    }
    if (focusedItem === next) {
      syncFocusRing();
      return next !== null;
    }
    const prev = focusedItem;
    focusedItem = next;
    prev?.onBlur?.();
    focusedItem?.onFocus?.();
    syncFocusRing();
    return true;
  };

  const stepFocus = (delta: 1 | -1): FocusableUiItem | null => {
    if (items.length === 0) {
      return null;
    }
    const currentIndex = focusedItem !== null ? items.indexOf(focusedItem) : -1;
    const startIndex =
      currentIndex < 0 ? (delta > 0 ? 0 : items.length - 1) : currentIndex + delta;

    for (let step = 0; step < items.length; step++) {
      let idx = startIndex + step * delta;
      if (wrap) {
        idx = ((idx % items.length) + items.length) % items.length;
      } else if (idx < 0 || idx >= items.length) {
        break;
      }
      const candidate = items[idx]!;
      if (isFocusable(candidate)) {
        setFocus(candidate);
        return candidate;
      }
    }
    return null;
  };

  const moveDirection = (
    dir: 'up' | 'down' | 'left' | 'right',
  ): boolean => {
    if (
      (dir === 'left' || dir === 'right') &&
      focusedItem?.onAdjust !== undefined &&
      isFocusable(focusedItem)
    ) {
      focusedItem.onAdjust(dir === 'right' ? 1 : -1);
      return true;
    }
    const next = dir === 'up' || dir === 'left' ? stepFocus(-1) : stepFocus(1);
    return next !== null;
  };

  const activate = (): boolean => {
    if (focusedItem === null || !isFocusable(focusedItem)) {
      return false;
    }
    if (focusedItem.onActivate !== undefined) {
      focusedItem.onActivate();
      return true;
    }
    return false;
  };

  const cancel = (): void => {
    options.onCancel?.();
  };

  return {
    focusRing,
    register(input: FocusableUiItem | UiButton | UiToggle | UiSlider): () => void {
      const item = wrapWidgetAsFocusable(input);
      if (!items.includes(item)) {
        items.push(item);
        syncTabOrder();
      }
      return () => {
        const idx = items.indexOf(item);
        if (idx >= 0) {
          items.splice(idx, 1);
          if (focusedItem === item) {
            setFocus(null);
          }
          syncTabOrder();
        }
      };
    },
    unregister(itemOrContainer: FocusableUiItem | Container): boolean {
      const idx = items.findIndex(
        (it) => it === itemOrContainer || it.container === itemOrContainer,
      );
      if (idx < 0) {
        return false;
      }
      const removed = items[idx]!;
      items.splice(idx, 1);
      if (focusedItem === removed) {
        setFocus(null);
      }
      syncTabOrder();
      return true;
    },
    focus(itemOrContainer: FocusableUiItem | Container): boolean {
      const found = items.find(
        (it) => it === itemOrContainer || it.container === itemOrContainer,
      );
      if (found === undefined) {
        return false;
      }
      return setFocus(found);
    },
    focusIndex(index: number): boolean {
      const candidate = items[index];
      if (candidate === undefined) {
        return false;
      }
      return setFocus(candidate);
    },
    blur(): void {
      setFocus(null);
    },
    moveNext(): FocusableUiItem | null {
      return stepFocus(1);
    },
    movePrevious(): FocusableUiItem | null {
      return stepFocus(-1);
    },
    moveDirection,
    activate,
    cancel,
    handleKey(code: string, shiftKey = false): boolean {
      switch (code) {
        case 'Tab':
          return (shiftKey ? stepFocus(-1) : stepFocus(1)) !== null;
        case 'ArrowDown':
          return moveDirection('down');
        case 'ArrowUp':
          return moveDirection('up');
        case 'ArrowLeft':
          return moveDirection('left');
        case 'ArrowRight':
          return moveDirection('right');
        case 'Enter':
        case 'Space':
          return activate();
        case 'Escape':
          cancel();
          return true;
        default:
          return false;
      }
    },
    handleGamepad(buttons: GamepadNavButtons): boolean {
      const cur: Required<GamepadNavButtons> = {
        up: Boolean(buttons.up),
        down: Boolean(buttons.down),
        left: Boolean(buttons.left),
        right: Boolean(buttons.right),
        confirm: Boolean(buttons.confirm),
        cancel: Boolean(buttons.cancel),
      };

      let handled = false;
      if (cur.up && !prevGamepad.up) {
        handled = moveDirection('up') || handled;
      }
      if (cur.down && !prevGamepad.down) {
        handled = moveDirection('down') || handled;
      }
      if (cur.left && !prevGamepad.left) {
        handled = moveDirection('left') || handled;
      }
      if (cur.right && !prevGamepad.right) {
        handled = moveDirection('right') || handled;
      }
      if (cur.confirm && !prevGamepad.confirm) {
        handled = activate() || handled;
      }
      if (cur.cancel && !prevGamepad.cancel) {
        cancel();
        handled = true;
      }

      prevGamepad = cur;
      return handled;
    },
    syncFocusRing,
    getFocused(): FocusableUiItem | null {
      return focusedItem;
    },
    getItems(): readonly FocusableUiItem[] {
      return [...items];
    },
    dispose(): void {
      setFocus(null);
      items.length = 0;
      focusRing.removeFromParent();
      if (!focusRing.destroyed) {
        focusRing.destroy();
      }
    },
  };
}
