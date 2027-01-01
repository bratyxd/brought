import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { MenuItemConstructorOptions } from 'electron';
import type { BroughtDisplayInfo, BroughtWindowMode } from '../shared/types.js';
import { isAllowedExternalUrl, isBroughtWindowMode } from './channels.js';

/**
 * Window rectangle persisted across desktop sessions.
 */
export interface BroughtWindowBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/**
 * Persisted desktop window state stored in `userData/window-state.json`.
 */
export interface PersistedWindowState {
  readonly mode: BroughtWindowMode;
  readonly bounds: BroughtWindowBounds;
}

/**
 * Minimal display bounds shape accepted by {@link clampWindowBoundsToDisplays}.
 */
export interface DisplayBoundsLike {
  readonly id?: number;
  readonly primary?: boolean;
  readonly bounds: BroughtWindowBounds;
  readonly workArea: BroughtWindowBounds;
}

/**
 * Options controlling {@link clampWindowBoundsToDisplays}.
 */
export interface ClampWindowBoundsOptions {
  readonly minWidth?: number;
  readonly minHeight?: number;
  readonly fallbackDisplay?: DisplayBoundsLike;
}

function intersectionArea(a: BroughtWindowBounds, b: BroughtWindowBounds): {
  readonly width: number;
  readonly height: number;
  readonly area: number;
} {
  const left = Math.max(a.x, b.x);
  const top = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.width, b.x + b.width);
  const bottom = Math.min(a.y + a.height, b.y + b.height);
  const width = Math.max(0, right - left);
  const height = Math.max(0, bottom - top);
  return { width, height, area: width * height };
}

function clampFiniteInt(value: number, fallback: number): number {
  return Number.isFinite(value) ? Math.round(value) : fallback;
}

/**
 * Clamps saved windowed bounds to the currently connected monitors so a window
 * previously placed on a disconnected display is never launched off-screen.
 *
 * - Picks the display whose `workArea` has the largest intersection with `bounds`.
 * - If the visible overlap is sufficient, clamps size and position inside that display's `workArea`.
 * - Otherwise (e.g. disconnected external monitor), centers the clamped window on the
 *   fallback/primary display's `workArea`.
 */
export function clampWindowBoundsToDisplays(
  bounds: BroughtWindowBounds,
  displays: readonly (DisplayBoundsLike | BroughtDisplayInfo)[],
  options: ClampWindowBoundsOptions = {},
): BroughtWindowBounds {
  const minWidth = Math.max(1, clampFiniteInt(options.minWidth ?? 640, 640));
  const minHeight = Math.max(1, clampFiniteInt(options.minHeight ?? 360, 360));
  const rawWidth = Math.max(minWidth, clampFiniteInt(bounds.width, 1280));
  const rawHeight = Math.max(minHeight, clampFiniteInt(bounds.height, 720));
  const rawX = clampFiniteInt(bounds.x, 0);
  const rawY = clampFiniteInt(bounds.y, 0);

  const normalizedInput: BroughtWindowBounds = {
    x: rawX,
    y: rawY,
    width: rawWidth,
    height: rawHeight,
  };

  if (displays.length === 0) {
    return normalizedInput;
  }

  let bestDisplay: DisplayBoundsLike | null = null;
  let bestIntersection = { width: 0, height: 0, area: 0 };

  for (const display of displays) {
    const inter = intersectionArea(normalizedInput, display.workArea);
    if (inter.area > bestIntersection.area) {
      bestIntersection = inter;
      bestDisplay = display;
    }
  }

  const minVisibleWidth = Math.min(100, rawWidth);
  const minVisibleHeight = Math.min(50, rawHeight);
  const hasUsableOverlap =
    bestDisplay !== null &&
    bestIntersection.width >= minVisibleWidth &&
    bestIntersection.height >= minVisibleHeight;

  if (hasUsableOverlap && bestDisplay !== null) {
    const area = bestDisplay.workArea;
    const width = Math.min(rawWidth, Math.max(1, area.width));
    const height = Math.min(rawHeight, Math.max(1, area.height));
    const maxX = area.x + Math.max(0, area.width - width);
    const maxY = area.y + Math.max(0, area.height - height);
    const x = Math.max(area.x, Math.min(rawX, maxX));
    const y = Math.max(area.y, Math.min(rawY, maxY));
    return { x, y, width, height };
  }

  const fallback =
    options.fallbackDisplay ??
    displays.find((d) => d.primary === true) ??
    displays[0]!;
  const area = fallback.workArea;
  const width = Math.min(rawWidth, Math.max(1, area.width));
  const height = Math.min(rawHeight, Math.max(1, area.height));
  const x = area.x + Math.max(0, Math.floor((area.width - width) / 2));
  const y = area.y + Math.max(0, Math.floor((area.height - height) / 2));
  return { x, y, width, height };
}

/**
 * Loads persisted window state from `filePath`, returning `null` if missing or malformed.
 */
export function loadPersistedWindowState(filePath: string): PersistedWindowState | null {
  if (!existsSync(filePath)) {
    return null;
  }
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as Record<string, unknown>;
    if (typeof parsed !== 'object' || parsed === null) {
      return null;
    }
    const mode = parsed.mode;
    const rawBounds = parsed.bounds as Record<string, unknown> | undefined;
    if (!isBroughtWindowMode(mode) || typeof rawBounds !== 'object' || rawBounds === null) {
      return null;
    }
    const x = rawBounds.x;
    const y = rawBounds.y;
    const width = rawBounds.width;
    const height = rawBounds.height;
    if (
      typeof x !== 'number' ||
      typeof y !== 'number' ||
      typeof width !== 'number' ||
      typeof height !== 'number' ||
      !Number.isFinite(x) ||
      !Number.isFinite(y) ||
      !Number.isFinite(width) ||
      !Number.isFinite(height) ||
      width <= 0 ||
      height <= 0
    ) {
      return null;
    }
    return {
      mode,
      bounds: {
        x: Math.round(x),
        y: Math.round(y),
        width: Math.round(width),
        height: Math.round(height),
      },
    };
  } catch {
    return null;
  }
}

/**
 * Atomically saves persisted window state (`window-state.json`) via temp-file + rename.
 */
export function savePersistedWindowState(filePath: string, state: PersistedWindowState): boolean {
  const tmpPath = `${filePath}.tmp.${process.pid}`;
  try {
    mkdirSync(path.dirname(filePath), { recursive: true });
    writeFileSync(tmpPath, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
    renameSync(tmpPath, filePath);
    return true;
  } catch {
    try {
      rmSync(tmpPath, { force: true });
    } catch {
      // Ignore cleanup failure.
    }
    return false;
  }
}

/**
 * Builds the minimal production macOS application menu (app name + Hide/Quit only).
 *
 * Intentionally omits Electron's boilerplate Reload, Force Reload, Toggle DevTools,
 * Edit, View, Window, and "Learn More" items in packaged production macOS games.
 */
export function buildMacOsProductionMenuTemplate(appName: string): MenuItemConstructorOptions[] {
  return [
    {
      label: appName,
      submenu: [
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
  ];
}

/**
 * Validates `url` against Brought's `https:` / `mailto:` allowlist before delegating
 * to Electron's `shell.openExternal` (or an injected test opener).
 */
export async function openExternalIfAllowed(
  url: unknown,
  opener: (validatedUrl: string) => Promise<void> | void,
): Promise<boolean> {
  if (!isAllowedExternalUrl(url)) {
    return false;
  }
  await opener(url.trim());
  return true;
}

/**
 * Renderer probe fields gathered by the `BROUGHT_SMOKE_MS` smoke harness.
 */
export interface BroughtSmokeProbe {
  readonly url: string;
  readonly isSecureContext: boolean;
  readonly hasNavigatorGpu: boolean;
  readonly hasWebGpuAdapter: boolean;
  readonly adapterInfo: string | null;
  readonly hasBroughtDesktop: boolean;
  readonly desktopPlatform: string | null;
  readonly windowMode: string | null;
  readonly canvasCount: number;
}

/**
 * Full report emitted on `[BROUGHT_SMOKE]` stdout line.
 */
export interface BroughtSmokeReport extends BroughtSmokeProbe {
  readonly ok: boolean;
  readonly versions: {
    readonly electron: string;
    readonly chrome: string;
    readonly node: string;
  };
  readonly errors: readonly string[];
}

/**
 * Evaluates the strict `BROUGHT_SMOKE_MS` pass/fail verdict:
 * `ok` requires zero errors, desktop bridge present, `navigator.gpu` present,
 * secure context active, at least one rendered `<canvas>`, and a WebGPU adapter
 * whenever `webgpuRequiredOnDesktop` is `true`.
 */
export function evaluateBroughtSmokeReport(
  probe: BroughtSmokeProbe,
  errors: readonly string[],
  options: { readonly webgpuRequiredOnDesktop?: boolean } = {},
): boolean {
  return (
    errors.length === 0 &&
    probe.hasBroughtDesktop &&
    probe.hasNavigatorGpu &&
    probe.isSecureContext &&
    probe.canvasCount > 0 &&
    (!options.webgpuRequiredOnDesktop || probe.hasWebGpuAdapter)
  );
}
