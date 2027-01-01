import {
  FlatMaterial,
  Geometry3D,
  Mesh3D,
  type Container3D,
} from '@pixi/3d';
import {
  BitmapText,
  Container,
  Graphics,
  type TextStyleOptions,
} from 'pixi.js';
import type { BroughtRendererBackend } from '../shared/types';

/* -------------------------------------------------------------------------- */
/* Opt-in BitmapText Dev Overlay (FPS, Frame/Tick ms, Backend, ECS Hooks)     */
/* -------------------------------------------------------------------------- */

/**
 * Optional read-only ECS diagnostics snapshot supplied by dev-only game code.
 * Never ship `Debug.enable()` in production builds (`AGENTS.md` §2).
 */
export interface DevOverlayEcsStats {
  readonly entities?: number;
  readonly laggedStreams?: readonly string[];
  readonly states?: Readonly<Record<string, string>>;
}

/**
 * Options for {@link createDevOverlay}.
 */
export interface DevOverlayOptions {
  /** Active renderer backend (`'webgpu' | 'webgl'`). Defaults to `'webgpu'`. */
  readonly backend?: BroughtRendererBackend;
  /** Initial DPR / renderer resolution shown in header. Defaults to `1`. */
  readonly dpr?: number;
  /** Optional `View3D.resolution` label. */
  readonly view3dResolution?: number | 'inherit';
  /** Start visible. Defaults to `true`. */
  readonly visible?: boolean;
  /** Optional parent HUD container (e.g. `renderer.hudLayer`). */
  readonly parent?: Container | null;
  /** Overlay top-left placement. Defaults to `{ x: 12, y: 12 }`. */
  readonly x?: number;
  readonly y?: number;
  /** Optional callback providing ECS entity counts, lagged streams, and state machines. */
  readonly getEcsStats?: () => DevOverlayEcsStats | null | undefined;
  /** Optional pause/resume toggle hook. */
  readonly onTogglePause?: () => boolean;
  /** Optional single-tick advance hook. */
  readonly onStepTick?: () => void;
  /** Optional save-replay export hook. */
  readonly onSaveReplay?: () => void;
  /** Optional `BitmapText` style overrides. */
  readonly textStyle?: Partial<TextStyleOptions>;
}

/**
 * Metrics snapshot returned by {@link DevOverlayHandle.getSnapshot}.
 */
export interface DevOverlaySnapshot {
  readonly fps: number;
  readonly frameMs: number;
  readonly tickMs: number;
  readonly backend: BroughtRendererBackend;
  readonly dpr: number;
  readonly view3dResolution: number | 'inherit';
  readonly paused: boolean;
  readonly visible: boolean;
  readonly text: string;
}

/**
 * Opt-in `BitmapText`-based developer overlay handle.
 */
export interface DevOverlayHandle {
  readonly container: Container;
  readonly textNode: BitmapText;
  /** Record frame & optional simulation tick duration in milliseconds and refresh text. */
  recordFrame(frameMs: number, tickMs?: number): DevOverlaySnapshot;
  /** Update displayed DPR / View3D resolution values. */
  setResolutionInfo(dpr: number, view3dResolution?: number | 'inherit'): void;
  /** Invoke the wired pause toggle hook (if supplied). */
  togglePause(): boolean;
  /** Invoke the wired single-tick step hook (if supplied). */
  stepTick(): void;
  /** Invoke the wired replay export hook (if supplied). */
  saveReplay(): void;
  setVisible(visible: boolean): void;
  toggle(): boolean;
  isVisible(): boolean;
  getSnapshot(): DevOverlaySnapshot;
  dispose(): void;
}

/**
 * Create an opt-in developer performance & ECS diagnostics HUD backed strictly by
 * `BitmapText` (never per-frame `Text`) with passive `eventMode: 'none'`.
 */
export function createDevOverlay(
  options: DevOverlayOptions = {},
): DevOverlayHandle {
  const backend: BroughtRendererBackend = options.backend ?? 'webgpu';
  let dpr = options.dpr ?? 1;
  let view3dResolution: number | 'inherit' = options.view3dResolution ?? 'inherit';
  let paused = false;
  let smoothedFrameMs = 16.67;
  let lastTickMs = 0;
  let fps = 60;
  let hasRecordedSample = false;
  let disposed = false;

  const container = new Container({
    label: 'brought-dev-overlay',
    x: options.x ?? 12,
    y: options.y ?? 12,
    visible: options.visible ?? true,
  });
  container.eventMode = 'none';

  const backdrop = new Graphics();
  backdrop.eventMode = 'none';

  const textNode = new BitmapText({
    text: '',
    style: {
      fontFamily: 'monospace',
      fontSize: 12,
      fill: 0xe2e8f0,
      ...options.textStyle,
    },
  });
  textNode.position.set(10, 8);
  textNode.eventMode = 'none';

  container.addChild(backdrop, textNode);
  if (options.parent != null) {
    options.parent.addChild(container);
  }

  const formatOverlayText = (): string => {
    const badge = backend.toUpperCase();
    const res3dStr =
      view3dResolution === 'inherit'
        ? 'inherit'
        : view3dResolution.toFixed(2);
    const lines: string[] = [
      `[${badge}] ${Math.round(fps)} FPS | frame ${smoothedFrameMs.toFixed(1)}ms | tick ${lastTickMs.toFixed(2)}ms`,
      `DPR ${dpr.toFixed(2)} | 3D res ${res3dStr}${paused ? ' | PAUSED' : ''}`,
    ];

    const ecs = options.getEcsStats?.();
    if (ecs != null) {
      if (typeof ecs.entities === 'number') {
        lines.push(`ECS entities: ${ecs.entities}`);
      }
      if (ecs.laggedStreams && ecs.laggedStreams.length > 0) {
        lines.push(`WARN stream lag: ${ecs.laggedStreams.join(', ')}`);
      }
      if (ecs.states) {
        const stateEntries = Object.entries(ecs.states);
        if (stateEntries.length > 0) {
          lines.push(
            `States: ${stateEntries.map(([k, v]) => `${k}=${v}`).join(' ')}`,
          );
        }
      }
    }

    return lines.join('\n');
  };

  const refreshVisuals = (): string => {
    const text = formatOverlayText();
    textNode.text = text;
    const lineCount = text.split('\n').length;
    const maxLen = Math.max(...text.split('\n').map((l) => l.length), 16);
    const panelW = Math.max(240, maxLen * 7.5 + 20);
    const panelH = lineCount * 16 + 16;

    backdrop.clear();
    backdrop
      .roundRect(0, 0, panelW, panelH, 6)
      .fill({ color: 0x020617, alpha: 0.78 })
      .stroke({ width: 1, color: backend === 'webgpu' ? 0x38bdf8 : 0xf59e0b });
    return text;
  };

  let lastText = refreshVisuals();

  const buildSnapshot = (): DevOverlaySnapshot => ({
    fps,
    frameMs: smoothedFrameMs,
    tickMs: lastTickMs,
    backend,
    dpr,
    view3dResolution,
    paused,
    visible: container.visible,
    text: lastText,
  });

  return {
    container,
    textNode,
    recordFrame(frameMs: number, tickMs?: number): DevOverlaySnapshot {
      if (disposed) {
        return buildSnapshot();
      }
      if (Number.isFinite(frameMs) && frameMs > 0) {
        smoothedFrameMs = hasRecordedSample
          ? smoothedFrameMs * 0.85 + frameMs * 0.15
          : frameMs;
        hasRecordedSample = true;
        fps = smoothedFrameMs > 0.001 ? 1000 / smoothedFrameMs : 0;
      }
      if (tickMs !== undefined && Number.isFinite(tickMs) && tickMs >= 0) {
        lastTickMs = tickMs;
      }
      lastText = refreshVisuals();
      return buildSnapshot();
    },
    setResolutionInfo(
      nextDpr: number,
      nextView3dResolution?: number | 'inherit',
    ): void {
      if (Number.isFinite(nextDpr) && nextDpr > 0) {
        dpr = nextDpr;
      }
      if (nextView3dResolution !== undefined) {
        view3dResolution = nextView3dResolution;
      }
      if (!disposed) {
        lastText = refreshVisuals();
      }
    },
    togglePause(): boolean {
      if (options.onTogglePause !== undefined) {
        paused = Boolean(options.onTogglePause());
      } else {
        paused = !paused;
      }
      if (!disposed) {
        lastText = refreshVisuals();
      }
      return paused;
    },
    stepTick(): void {
      options.onStepTick?.();
    },
    saveReplay(): void {
      options.onSaveReplay?.();
    },
    setVisible(visible: boolean): void {
      container.visible = Boolean(visible);
    },
    toggle(): boolean {
      container.visible = !container.visible;
      return container.visible;
    },
    isVisible(): boolean {
      return container.visible;
    },
    getSnapshot: buildSnapshot,
    dispose(): void {
      if (disposed) {
        return;
      }
      disposed = true;
      container.removeFromParent();
      if (!container.destroyed) {
        container.destroy({ children: true });
      }
    },
  };
}

/* -------------------------------------------------------------------------- */
/* Rapier 2D & 3D Physics Debug Drawers                                       */
/* -------------------------------------------------------------------------- */

/**
 * Structural match for Rapier 2D & 3D `world.debugRender()` output (`DebugRenderBuffers`).
 */
export interface RapierDebugRenderBuffers {
  readonly vertices: Float32Array;
  readonly colors: Float32Array;
}

export interface PhysicsDebugDraw2DOptions {
  /** Scale converting physics meters into 2D screen/world pixels. Defaults to `1`. */
  readonly pixelsPerMeter?: number;
  /** Invert physics Y axis (`+Y` up -> `-Y` screen down). Defaults to `false`. */
  readonly flipY?: boolean;
  /** Optional world-space pixel X offset. Defaults to `0`. */
  readonly offsetX?: number;
  /** Optional world-space pixel Y offset. Defaults to `0`. */
  readonly offsetY?: number;
  /** Stroke width in pixels. Defaults to `1.5`. */
  readonly lineWidth?: number;
  /** Optional parent container to attach the `Graphics` overlay to immediately. */
  readonly parent?: Container | null;
}

export interface PhysicsDebugDraw2DHandle {
  readonly graphics: Graphics;
  /** Redraw debug wireframes from Rapier 2D `world.debugRender()`. Returns segment count drawn. */
  update(buffers: RapierDebugRenderBuffers | null | undefined): number;
  clear(): void;
  setVisible(visible: boolean): void;
  readonly lastSegmentCount: number;
  dispose(): void;
}

function rgbFloatsToHex(r: number, g: number, b: number): number {
  const ri = Math.max(0, Math.min(255, Math.round(r * 255)));
  const gi = Math.max(0, Math.min(255, Math.round(g * 255)));
  const bi = Math.max(0, Math.min(255, Math.round(b * 255)));
  return (ri << 16) | (gi << 8) | bi;
}

/**
 * Create a 2D Rapier physics wireframe debugger consuming `world.debugRender()`
 * (`DebugRenderBuffers { vertices, colors }`) into a passive PixiJS v8 `Graphics`.
 */
export function createPhysicsDebugDraw2D(
  options: PhysicsDebugDraw2DOptions = {},
): PhysicsDebugDraw2DHandle {
  const ppm = options.pixelsPerMeter ?? 1;
  const ySign = options.flipY ? -1 : 1;
  const offsetX = options.offsetX ?? 0;
  const offsetY = options.offsetY ?? 0;
  const lineWidth = Math.max(0.5, options.lineWidth ?? 1.5);

  const graphics = new Graphics({ label: 'brought-physics-debug-2d' });
  graphics.eventMode = 'none';
  if (options.parent != null) {
    options.parent.addChild(graphics);
  }

  let lastSegmentCount = 0;
  let disposed = false;

  return {
    graphics,
    update(buffers: RapierDebugRenderBuffers | null | undefined): number {
      if (disposed) {
        return 0;
      }
      graphics.clear();
      if (buffers == null || buffers.vertices.length < 4) {
        lastSegmentCount = 0;
        return 0;
      }

      const verts = buffers.vertices;
      const cols = buffers.colors;
      const segmentCount = Math.floor(verts.length / 4);

      for (let i = 0; i < segmentCount; i++) {
        const vi = i * 4;
        const ci = i * 8;
        const x0 = offsetX + verts[vi]! * ppm;
        const y0 = offsetY + verts[vi + 1]! * ppm * ySign;
        const x1 = offsetX + verts[vi + 2]! * ppm;
        const y1 = offsetY + verts[vi + 3]! * ppm * ySign;

        const r = cols[ci] ?? 0;
        const g = cols[ci + 1] ?? 1;
        const b = cols[ci + 2] ?? 0.5;
        const a = cols[ci + 3] ?? 1;

        graphics
          .moveTo(x0, y0)
          .lineTo(x1, y1)
          .stroke({
            width: lineWidth,
            color: rgbFloatsToHex(r, g, b),
            alpha: Math.max(0, Math.min(1, a)),
          });
      }

      lastSegmentCount = segmentCount;
      return segmentCount;
    },
    clear(): void {
      if (!disposed) {
        graphics.clear();
      }
      lastSegmentCount = 0;
    },
    setVisible(visible: boolean): void {
      graphics.visible = Boolean(visible);
    },
    get lastSegmentCount(): number {
      return lastSegmentCount;
    },
    dispose(): void {
      if (disposed) {
        return;
      }
      disposed = true;
      lastSegmentCount = 0;
      graphics.removeFromParent();
      if (!graphics.destroyed) {
        graphics.destroy();
      }
    },
  };
}

export interface PhysicsDebugDraw3DOptions {
  /** Optional parent `Container3D` (typically `renderer.world3d`, NEVER `view3d.root` cleared). */
  readonly parent?: Container3D | null;
  /** Initial vertex capacity (rounded up to even number). Defaults to `256`. */
  readonly initialVertexCapacity?: number;
}

export interface PhysicsDebugDraw3DHandle {
  readonly mesh: Mesh3D;
  readonly material: FlatMaterial;
  /** Upload Rapier 3D `world.debugRender()` line-list buffers. Returns segment count drawn. */
  update(buffers: RapierDebugRenderBuffers | null | undefined): number;
  clear(): void;
  setVisible(visible: boolean): void;
  readonly lastSegmentCount: number;
  dispose(): void;
}

/**
 * Create a dual-backend (WGSL + GLSL) 3D Rapier physics wireframe debugger backed by
 * `@pixi/3d` `Geometry3D({ topology: 'line-list', dynamic: true })` + `FlatMaterial({ vertexColors: true })`
 * with `castShadow: false` and `receiveShadow: false`.
 */
export function createPhysicsDebugDraw3D(
  options: PhysicsDebugDraw3DOptions = {},
): PhysicsDebugDraw3DHandle {
  const initialCap = Math.max(
    2,
    Math.ceil((options.initialVertexCapacity ?? 256) / 2) * 2,
  );

  let capacityVertices = initialCap;
  let positions = new Float32Array(capacityVertices * 3);
  let colors = new Float32Array(capacityVertices * 4);

  const buildLineGeometry = (
    pos: Float32Array,
    col: Float32Array,
  ): Geometry3D =>
    new Geometry3D({
      positions: pos,
      colors: col,
      topology: 'line-list',
      dynamic: true,
    });

  let geometry = buildLineGeometry(positions, colors);
  const material = new FlatMaterial({
    baseColor: 0xffffff,
    vertexColors: true,
  });

  const mesh = new Mesh3D({
    label: 'brought-physics-debug-3d',
    geometry,
    material,
    castShadow: false,
    receiveShadow: false,
    visible: false,
    parent: options.parent ?? undefined,
  });

  let userVisible = true;
  let lastSegmentCount = 0;
  let disposed = false;

  const updateBufferAttribute = (
    geom: Geometry3D,
    attrName: string,
  ): void => {
    const attrs = geom.attributes as Record<
      string,
      { buffer?: { update?: () => void } } | undefined
    >;
    attrs[attrName]?.buffer?.update?.();
  };

  return {
    mesh,
    material,
    update(buffers: RapierDebugRenderBuffers | null | undefined): number {
      if (disposed) {
        return 0;
      }

      if (buffers == null || buffers.vertices.length < 6) {
        lastSegmentCount = 0;
        mesh.visible = false;
        return 0;
      }

      const segmentCount = Math.floor(buffers.vertices.length / 6);
      const vertexCount = segmentCount * 2;

      if (vertexCount > capacityVertices) {
        let nextCap = capacityVertices;
        while (nextCap < vertexCount) {
          nextCap *= 2;
        }
        capacityVertices = nextCap;
        positions = new Float32Array(capacityVertices * 3);
        colors = new Float32Array(capacityVertices * 4);
        const oldGeometry = geometry;
        geometry = buildLineGeometry(positions, colors);
        mesh.geometry = geometry;
        oldGeometry.destroy();
      }

      const posLen = vertexCount * 3;
      const colLen = vertexCount * 4;
      positions.set(buffers.vertices.subarray(0, posLen), 0);
      if (posLen < positions.length) {
        positions.fill(0, posLen);
      }

      const copyColorLen = Math.min(colLen, buffers.colors.length);
      colors.set(buffers.colors.subarray(0, copyColorLen), 0);
      if (copyColorLen < colLen) {
        for (let i = copyColorLen; i < colLen; i += 4) {
          colors[i] = 0;
          colors[i + 1] = 1;
          colors[i + 2] = 0.5;
          colors[i + 3] = 1;
        }
      }
      if (colLen < colors.length) {
        colors.fill(0, colLen);
      }

      updateBufferAttribute(geometry, 'aPosition');
      updateBufferAttribute(geometry, 'aColor');

      lastSegmentCount = segmentCount;
      mesh.visible = userVisible && segmentCount > 0;
      return segmentCount;
    },
    clear(): void {
      lastSegmentCount = 0;
      mesh.visible = false;
    },
    setVisible(visible: boolean): void {
      userVisible = Boolean(visible);
      mesh.visible = userVisible && lastSegmentCount > 0;
    },
    get lastSegmentCount(): number {
      return lastSegmentCount;
    },
    dispose(): void {
      if (disposed) {
        return;
      }
      disposed = true;
      lastSegmentCount = 0;
      mesh.removeFromParent();
      if (!mesh.destroyed) {
        mesh.destroy({ children: true, geometry: true, material: true });
      }
    },
  };
}
