import type { Container } from 'pixi.js';
import type { Vec2Like } from '../shared/types';
import type { BroughtRenderer } from './renderer';

/**
 * Virtual-resolution scaling strategy.
 *
 * - `'fit'`: Uniform scale preserving full design rect inside the screen (letterbox/pillarbox).
 * - `'cover'`: Uniform scale filling the entire screen (may crop edges).
 * - `'integer'`: Integer-only uniform pixel-art scaling (`>= minIntegerScale`) centered on screen.
 * - `'expand'`: Uniform scale matching `'fit'` while expanding `logicalWidth`/`logicalHeight`
 *   to fill the full screen without black bars.
 */
export type ViewportScaleMode = 'fit' | 'cover' | 'integer' | 'expand';

/**
 * Safe-area edge insets (in CSS pixels) reserved for notches, bezels, or overscan.
 */
export interface SafeAreaInsets {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

/**
 * Plain axis-aligned rectangle used in viewport layout outputs.
 */
export interface ViewportRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/**
 * Computed viewport scaling layout.
 */
export interface ViewportLayout {
  readonly mode: ViewportScaleMode;
  readonly designWidth: number;
  readonly designHeight: number;
  readonly screenWidth: number;
  readonly screenHeight: number;
  readonly logicalWidth: number;
  readonly logicalHeight: number;
  readonly scale: number;
  readonly viewportRect: ViewportRect;
  readonly safeArea: SafeAreaInsets;
  readonly safeRect: ViewportRect;
}

/**
 * Structural inset viewport target (for example a `View3D` from `brought/render3d`)
 * whose position and pixel size stay synchronized to {@link ViewportLayout.viewportRect}.
 */
export interface ViewportInsetTargetLike {
  autoResize: boolean;
  readonly position: { set(x: number, y: number): unknown };
  setSize(width: number, height: number): unknown;
}

/**
 * Options for {@link createViewportScaler}.
 */
export interface ViewportScalerOptions {
  /** Authoring virtual width in logical units. */
  readonly designWidth: number;
  /** Authoring virtual height in logical units. */
  readonly designHeight: number;
  /** Scaling strategy. Defaults to `'fit'`. */
  readonly mode?: ViewportScaleMode;
  /** Optional 2D container whose `position` and `scale` track `viewportRect` and `scale`. */
  readonly target?: Pick<Container, 'position' | 'scale'> | null;
  /** Optional inset viewport target (e.g. `View3D`) whose position and pixel size stay synced to `viewportRect`. */
  readonly view3d?: ViewportInsetTargetLike | null;
  /** Optional Brought renderer handle to subscribe to `onResize` automatically. */
  readonly renderer?: Pick<BroughtRenderer, 'onResize' | 'app'> | null;
  /** Optional HTML element to observe with `ResizeObserver`. */
  readonly resizeTo?: Element | null;
  /** Optional initial screen width (used when no renderer/element size is available yet). */
  readonly initialWidth?: number;
  /** Optional initial screen height (used when no renderer/element size is available yet). */
  readonly initialHeight?: number;
  /** Optional safe-area insets in screen CSS pixels. */
  readonly safeArea?: Partial<SafeAreaInsets>;
  /** Minimum integer scale for `'integer'` mode. Defaults to `1`. */
  readonly minIntegerScale?: number;
  /** Round viewport offsets to integer CSS pixels. Defaults to `true`. */
  readonly roundPixels?: boolean;
  /** Optional initial resize listener. */
  readonly onResize?: (layout: ViewportLayout) => void;
}

/**
 * Responsive virtual viewport scaler handle.
 */
export interface ViewportScalerHandle {
  /** Recompute layout for an explicit screen width and height in CSS pixels. */
  update(screenWidth: number, screenHeight: number): ViewportLayout;
  /** Switch scaling strategy and immediately recompute layout. */
  setMode(mode: ViewportScaleMode): ViewportLayout;
  /** Update safe-area edge insets and immediately recompute layout. */
  setSafeArea(insets: Partial<SafeAreaInsets>): ViewportLayout;
  /** Subscribe to layout changes. Returns an unsubscribe callback. */
  onResize(listener: (layout: ViewportLayout) => void): () => void;
  /** Retrieve the most recent computed layout. */
  getLayout(): ViewportLayout;
  /** Map a screen CSS pixel point into logical viewport space. */
  screenToLogical(point: Vec2Like): Vec2Like;
  /** Map a logical viewport point into screen CSS pixel space. */
  logicalToScreen(point: Vec2Like): Vec2Like;
  /** Disconnect `ResizeObserver` and unsubscribe from renderer resize hooks. */
  dispose(): void;
}

function normalizeSafeArea(insets?: Partial<SafeAreaInsets>): SafeAreaInsets {
  return {
    top: Math.max(0, insets?.top ?? 0),
    right: Math.max(0, insets?.right ?? 0),
    bottom: Math.max(0, insets?.bottom ?? 0),
    left: Math.max(0, insets?.left ?? 0),
  };
}

/**
 * Pure computation of a {@link ViewportLayout} from design dimensions, screen dimensions,
 * scaling mode, and safe-area insets.
 */
export function computeViewportLayout(
  designWidth: number,
  designHeight: number,
  screenWidth: number,
  screenHeight: number,
  mode: ViewportScaleMode = 'fit',
  safeAreaInput?: Partial<SafeAreaInsets>,
  options?: { readonly minIntegerScale?: number; readonly roundPixels?: boolean },
): ViewportLayout {
  const dw = Math.max(1, designWidth);
  const dh = Math.max(1, designHeight);
  const sw = Math.max(1, screenWidth);
  const sh = Math.max(1, screenHeight);
  const safeArea = normalizeSafeArea(safeAreaInput);
  const minIntegerScale = Math.max(1, Math.floor(options?.minIntegerScale ?? 1));
  const roundPixels = options?.roundPixels ?? true;

  const scaleX = sw / dw;
  const scaleY = sh / dh;

  let scale: number;
  let logicalWidth = dw;
  let logicalHeight = dh;
  let rectWidth: number;
  let rectHeight: number;
  let rectX: number;
  let rectY: number;

  switch (mode) {
    case 'cover': {
      scale = Math.max(scaleX, scaleY);
      rectWidth = dw * scale;
      rectHeight = dh * scale;
      rectX = (sw - rectWidth) * 0.5;
      rectY = (sh - rectHeight) * 0.5;
      break;
    }
    case 'integer': {
      const raw = Math.floor(Math.min(scaleX, scaleY));
      scale = Math.max(minIntegerScale, raw);
      rectWidth = dw * scale;
      rectHeight = dh * scale;
      rectX = (sw - rectWidth) * 0.5;
      rectY = (sh - rectHeight) * 0.5;
      break;
    }
    case 'expand': {
      scale = Math.min(scaleX, scaleY);
      logicalWidth = sw / scale;
      logicalHeight = sh / scale;
      rectWidth = sw;
      rectHeight = sh;
      rectX = 0;
      rectY = 0;
      break;
    }
    case 'fit':
    default: {
      scale = Math.min(scaleX, scaleY);
      rectWidth = dw * scale;
      rectHeight = dh * scale;
      rectX = (sw - rectWidth) * 0.5;
      rectY = (sh - rectHeight) * 0.5;
      break;
    }
  }

  if (roundPixels) {
    rectX = Math.round(rectX);
    rectY = Math.round(rectY);
    rectWidth = Math.max(1, Math.round(rectWidth));
    rectHeight = Math.max(1, Math.round(rectHeight));
  }

  const safeLeftLogical = Math.max(0, (safeArea.left - rectX) / scale);
  const safeTopLogical = Math.max(0, (safeArea.top - rectY) / scale);
  const safeRightLogical = Math.max(
    0,
    (safeArea.right - (sw - (rectX + rectWidth))) / scale,
  );
  const safeBottomLogical = Math.max(
    0,
    (safeArea.bottom - (sh - (rectY + rectHeight))) / scale,
  );

  const safeRect: ViewportRect = {
    x: safeLeftLogical,
    y: safeTopLogical,
    width: Math.max(0, logicalWidth - safeLeftLogical - safeRightLogical),
    height: Math.max(0, logicalHeight - safeTopLogical - safeBottomLogical),
  };

  return {
    mode,
    designWidth: dw,
    designHeight: dh,
    screenWidth: sw,
    screenHeight: sh,
    logicalWidth,
    logicalHeight,
    scale,
    viewportRect: {
      x: rectX,
      y: rectY,
      width: rectWidth,
      height: rectHeight,
    },
    safeArea,
    safeRect,
  };
}

/**
 * Create a responsive virtual-resolution viewport scaler supporting `'fit'`, `'cover'`,
 * `'integer'`, and `'expand'` modes, safe-area insets, `ResizeObserver`, and synced `View3D`
 * inset viewport rects.
 */
export function createViewportScaler(
  options: ViewportScalerOptions,
): ViewportScalerHandle {
  const { designWidth, designHeight } = options;
  const target = options.target ?? null;
  const view3d = options.view3d ?? null;
  const minIntegerScale = options.minIntegerScale ?? 1;
  const roundPixels = options.roundPixels ?? true;

  let mode: ViewportScaleMode = options.mode ?? 'fit';
  let safeArea = normalizeSafeArea(options.safeArea);
  let disposed = false;

  const listeners = new Set<(layout: ViewportLayout) => void>();
  if (options.onResize !== undefined) {
    listeners.add(options.onResize);
  }

  const readInitialSize = (): { width: number; height: number } => {
    if (
      options.initialWidth !== undefined &&
      options.initialHeight !== undefined
    ) {
      return { width: options.initialWidth, height: options.initialHeight };
    }
    const screen = options.renderer?.app?.renderer?.screen;
    if (screen !== undefined && screen.width > 0 && screen.height > 0) {
      return { width: screen.width, height: screen.height };
    }
    const el = options.resizeTo as
      | { clientWidth?: number; clientHeight?: number }
      | null
      | undefined;
    if (
      el != null &&
      typeof el.clientWidth === 'number' &&
      typeof el.clientHeight === 'number' &&
      el.clientWidth > 0 &&
      el.clientHeight > 0
    ) {
      return { width: el.clientWidth, height: el.clientHeight };
    }
    return { width: designWidth, height: designHeight };
  };

  let currentLayout: ViewportLayout;

  const applyLayout = (layout: ViewportLayout): void => {
    if (target !== null) {
      target.position.set(layout.viewportRect.x, layout.viewportRect.y);
      target.scale.set(layout.scale, layout.scale);
    }
    if (view3d !== null) {
      view3d.autoResize = false;
      view3d.position.set(layout.viewportRect.x, layout.viewportRect.y);
      view3d.setSize(
        Math.max(1, Math.round(layout.viewportRect.width)),
        Math.max(1, Math.round(layout.viewportRect.height)),
      );
    }
  };

  const recompute = (
    screenWidth: number,
    screenHeight: number,
    notify: boolean,
  ): ViewportLayout => {
    currentLayout = computeViewportLayout(
      designWidth,
      designHeight,
      screenWidth,
      screenHeight,
      mode,
      safeArea,
      { minIntegerScale, roundPixels },
    );
    applyLayout(currentLayout);
    if (notify) {
      for (const listener of Array.from(listeners)) {
        listener(currentLayout);
      }
    }
    return currentLayout;
  };

  const initSize = readInitialSize();
  currentLayout = recompute(initSize.width, initSize.height, false);

  let unsubRenderer: (() => void) | null = null;
  if (options.renderer != null) {
    unsubRenderer = options.renderer.onResize((w, h) => {
      if (!disposed) {
        recompute(w, h, true);
      }
    });
  }

  let resizeObserver: ResizeObserver | null = null;
  if (
    options.resizeTo != null &&
    typeof ResizeObserver !== 'undefined'
  ) {
    resizeObserver = new ResizeObserver((entries) => {
      if (disposed) {
        return;
      }
      const entry = entries[0];
      const boxWidth =
        entry?.contentRect?.width ??
        (options.resizeTo as { clientWidth?: number }).clientWidth;
      const boxHeight =
        entry?.contentRect?.height ??
        (options.resizeTo as { clientHeight?: number }).clientHeight;
      if (
        typeof boxWidth === 'number' &&
        typeof boxHeight === 'number' &&
        boxWidth > 0 &&
        boxHeight > 0
      ) {
        recompute(boxWidth, boxHeight, true);
      }
    });
    resizeObserver.observe(options.resizeTo);
  }

  return {
    update(screenWidth: number, screenHeight: number): ViewportLayout {
      if (disposed) {
        return currentLayout;
      }
      return recompute(screenWidth, screenHeight, true);
    },
    setMode(nextMode: ViewportScaleMode): ViewportLayout {
      mode = nextMode;
      if (disposed) {
        return currentLayout;
      }
      return recompute(
        currentLayout.screenWidth,
        currentLayout.screenHeight,
        true,
      );
    },
    setSafeArea(insets: Partial<SafeAreaInsets>): ViewportLayout {
      safeArea = normalizeSafeArea({ ...safeArea, ...insets });
      if (disposed) {
        return currentLayout;
      }
      return recompute(
        currentLayout.screenWidth,
        currentLayout.screenHeight,
        true,
      );
    },
    onResize(listener: (layout: ViewportLayout) => void): () => void {
      if (disposed) {
        return () => {};
      }
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getLayout(): ViewportLayout {
      return currentLayout;
    },
    screenToLogical(point: Vec2Like): Vec2Like {
      return {
        x: (point.x - currentLayout.viewportRect.x) / currentLayout.scale,
        y: (point.y - currentLayout.viewportRect.y) / currentLayout.scale,
      };
    },
    logicalToScreen(point: Vec2Like): Vec2Like {
      return {
        x: point.x * currentLayout.scale + currentLayout.viewportRect.x,
        y: point.y * currentLayout.scale + currentLayout.viewportRect.y,
      };
    },
    dispose(): void {
      if (disposed) {
        return;
      }
      disposed = true;
      if (unsubRenderer !== null) {
        unsubRenderer();
        unsubRenderer = null;
      }
      if (resizeObserver !== null) {
        resizeObserver.disconnect();
        resizeObserver = null;
      }
      listeners.clear();
    },
  };
}
