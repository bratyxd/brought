import {
  Geometry3D,
  Material3D,
  Mesh3D,
  type BaseMaterial3D,
} from '@pixi/3d';
import { Container, Rectangle, Sprite, Texture } from 'pixi.js';
import type {
  HeightfieldData,
  TilemapData,
  TilemapLayer,
  TilemapTileset,
} from '../shared/types';

/* -------------------------------------------------------------------------- */
/* Chunked / Viewport-Culled 2D Tilemap Renderer                              */
/* -------------------------------------------------------------------------- */

const FLIP_H_FLAG = 0x80000000;
const FLIP_V_FLAG = 0x40000000;
const FLIP_D_FLAG = 0x20000000;
const FLIP_MASK = 0xe0000000;
const GID_MASK = 0x0fffffff;

export interface TilemapViewportRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface TilemapRenderer2DOptions {
  /** Normalized `TilemapData` shared with simulation/physics. */
  readonly map: TilemapData;
  /**
   * Source atlas textures keyed by tileset `name` (or `image`), or a resolver callback.
   * Shared `TextureSource` instances are NEVER destroyed on `dispose()`.
   */
  readonly tilesetTextures:
    | Readonly<Record<string, Texture>>
    | ((tileset: TilemapTileset) => Texture | undefined);
  /** Chunk width/height in tiles. Defaults to `16`. */
  readonly chunkSize?: number;
  /** Optional parent container to mount the tilemap root into immediately. */
  readonly parent?: Container | null;
}

export interface TilemapRendererStats {
  readonly tileLayers: number;
  readonly totalChunks: number;
  readonly visibleChunks: number;
}

export interface TilemapRenderer2DHandle {
  readonly container: Container;
  readonly map: TilemapData;
  /** Look up a rendered tile layer's container by layer name. */
  getLayerContainer(layerName: string): Container | undefined;
  /**
   * Cull chunks outside `viewRect` (world coordinates matching the tilemap's local space),
   * optionally padded by `marginPx`. Returns the number of visible chunks.
   */
  updateCulling(viewRect: TilemapViewportRect, marginPx?: number): number;
  /** Dynamically update a tile GID and rebuild only its owning chunk. */
  setTile(layerName: string, tileX: number, tileY: number, gid: number): boolean;
  /** Inspect current layer and chunk culling counts. */
  getStats(): TilemapRendererStats;
  /** Destroy chunk containers and sub-texture wrappers without destroying shared atlas sources. */
  dispose(): void;
}

interface TileChunkRecord {
  readonly chunkX: number;
  readonly chunkY: number;
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
  readonly container: Container;
}

interface RenderedTileLayer {
  readonly name: string;
  readonly width: number;
  readonly height: number;
  readonly tileWidth: number;
  readonly tileHeight: number;
  readonly offsetX: number;
  readonly offsetY: number;
  readonly data: number[];
  readonly flips?: number[];
  readonly container: Container;
  readonly chunks: Map<string, TileChunkRecord>;
}

/**
 * Create a chunked, viewport-culled PixiJS v8 2D tilemap renderer consuming Brought's
 * runtime-agnostic {@link TilemapData}.
 */
export function createTilemapRenderer2D(
  options: TilemapRenderer2DOptions,
): TilemapRenderer2DHandle {
  const { map } = options;
  const chunkSize = Math.max(1, Math.floor(options.chunkSize ?? 16));
  const sortedTilesets = [...map.tilesets].sort(
    (a, b) => a.firstGid - b.firstGid,
  );

  const root = new Container({ label: 'brought-tilemap2d' });
  if (options.parent != null) {
    options.parent.addChild(root);
  }

  const ownedSubTextures = new Map<number, Texture>();
  const layersByName = new Map<string, RenderedTileLayer>();
  const allChunks: TileChunkRecord[] = [];
  let disposed = false;

  const resolveTilesetTexture = (
    tileset: TilemapTileset,
  ): Texture | undefined => {
    if (typeof options.tilesetTextures === 'function') {
      return options.tilesetTextures(tileset);
    }
    return (
      options.tilesetTextures[tileset.name] ??
      (tileset.image !== undefined
        ? options.tilesetTextures[tileset.image]
        : undefined)
    );
  };

  const findTilesetForGid = (rawGid: number): TilemapTileset | undefined => {
    for (let i = sortedTilesets.length - 1; i >= 0; i--) {
      const ts = sortedTilesets[i]!;
      if (rawGid >= ts.firstGid) {
        return ts;
      }
    }
    return undefined;
  };

  const getTileTexture = (rawGid: number): Texture | undefined => {
    const cached = ownedSubTextures.get(rawGid);
    if (cached !== undefined) {
      return cached;
    }

    const tileset = findTilesetForGid(rawGid);
    if (tileset === undefined) {
      return undefined;
    }
    const baseTex = resolveTilesetTexture(tileset);
    if (baseTex === undefined) {
      return undefined;
    }

    const localId = rawGid - tileset.firstGid;
    if (localId < 0 || (tileset.tileCount > 0 && localId >= tileset.tileCount)) {
      return undefined;
    }

    const columns = Math.max(1, tileset.columns);
    const col = localId % columns;
    const row = Math.floor(localId / columns);
    const margin = tileset.margin ?? 0;
    const spacing = tileset.spacing ?? 0;

    const fx = margin + col * (tileset.tileWidth + spacing);
    const fy = margin + row * (tileset.tileHeight + spacing);
    const frame = new Rectangle(fx, fy, tileset.tileWidth, tileset.tileHeight);
    const subTex = new Texture({
      source: baseTex.source,
      frame,
    });
    ownedSubTextures.set(rawGid, subTex);
    return subTex;
  };

  const populateChunk = (
    layer: RenderedTileLayer,
    chunk: TileChunkRecord,
  ): void => {
    const removed = chunk.container.removeChildren();
    for (const child of removed) {
      child.destroy({ children: true, texture: false, textureSource: false });
    }

    const startX = chunk.chunkX * chunkSize;
    const startY = chunk.chunkY * chunkSize;
    const endX = Math.min(layer.width, startX + chunkSize);
    const endY = Math.min(layer.height, startY + chunkSize);

    for (let ty = startY; ty < endY; ty++) {
      const rowOffset = ty * layer.width;
      for (let tx = startX; tx < endX; tx++) {
        const idx = rowOffset + tx;
        const encoded = layer.data[idx] ?? 0;
        const gid = encoded & GID_MASK;
        if (gid === 0) {
          continue;
        }
        const tex = getTileTexture(gid);
        if (tex === undefined) {
          continue;
        }

        const sprite = new Sprite(tex);
        const px = tx * layer.tileWidth;
        const py = ty * layer.tileHeight;

        const flipBits = layer.flips?.[idx] ?? ((encoded & FLIP_MASK) >>> 0);
        const flipH = (flipBits & FLIP_H_FLAG) !== 0;
        const flipV = (flipBits & FLIP_V_FLAG) !== 0;
        const flipD = (flipBits & FLIP_D_FLAG) !== 0;

        if (flipH || flipV || flipD) {
          sprite.anchor.set(0.5, 0.5);
          sprite.position.set(
            px + layer.tileWidth * 0.5,
            py + layer.tileHeight * 0.5,
          );
          if (flipD) {
            sprite.rotation = Math.PI * 0.5;
            sprite.scale.set(flipV ? -1 : 1, flipH ? 1 : -1);
          } else {
            sprite.scale.set(flipH ? -1 : 1, flipV ? -1 : 1);
          }
        } else {
          sprite.position.set(px, py);
        }

        chunk.container.addChild(sprite);
      }
    }
  };

  const buildTileLayer = (
    layerDef: Extract<TilemapLayer, { readonly kind: 'tile' }>,
  ): void => {
    const offsetX = layerDef.offsetX ?? 0;
    const offsetY = layerDef.offsetY ?? 0;
    const layerContainer = new Container({
      label: `tile-layer-${layerDef.name}`,
      visible: layerDef.visible,
      alpha: layerDef.opacity,
      x: offsetX,
      y: offsetY,
    });
    root.addChild(layerContainer);

    const layerTileWidth = layerDef.tileWidth ?? map.tileWidth;
    const layerTileHeight = layerDef.tileHeight ?? map.tileHeight;
    const record: RenderedTileLayer = {
      name: layerDef.name,
      width: layerDef.width,
      height: layerDef.height,
      tileWidth: layerTileWidth,
      tileHeight: layerTileHeight,
      offsetX,
      offsetY,
      data: [...layerDef.data],
      ...(layerDef.flips !== undefined ? { flips: [...layerDef.flips] } : {}),
      container: layerContainer,
      chunks: new Map(),
    };

    const chunksX = Math.ceil(layerDef.width / chunkSize);
    const chunksY = Math.ceil(layerDef.height / chunkSize);

    for (let cy = 0; cy < chunksY; cy++) {
      for (let cx = 0; cx < chunksX; cx++) {
        const startX = cx * chunkSize;
        const startY = cy * chunkSize;
        const endX = Math.min(layerDef.width, startX + chunkSize);
        const endY = Math.min(layerDef.height, startY + chunkSize);

        // Skip allocating empty chunks initially; `setTile` creates on demand if needed.
        let hasTile = false;
        for (let ty = startY; ty < endY && !hasTile; ty++) {
          const rowOffset = ty * layerDef.width;
          for (let tx = startX; tx < endX; tx++) {
            if (((record.data[rowOffset + tx] ?? 0) & GID_MASK) !== 0) {
              hasTile = true;
              break;
            }
          }
        }
        if (!hasTile) {
          continue;
        }

        const chunkContainer = new Container({
          label: `chunk-${cx}-${cy}`,
        });
        layerContainer.addChild(chunkContainer);

        const chunk: TileChunkRecord = {
          chunkX: cx,
          chunkY: cy,
          minX: offsetX + startX * layerTileWidth,
          minY: offsetY + startY * layerTileHeight,
          maxX: offsetX + endX * layerTileWidth,
          maxY: offsetY + endY * layerTileHeight,
          container: chunkContainer,
        };
        populateChunk(record, chunk);
        record.chunks.set(`${cx},${cy}`, chunk);
        allChunks.push(chunk);
      }
    }

    layersByName.set(layerDef.name, record);
  };

  for (const layer of map.layers) {
    if (layer.kind === 'tile') {
      buildTileLayer(layer);
    }
  }

  return {
    container: root,
    map,
    getLayerContainer(layerName: string): Container | undefined {
      return layersByName.get(layerName)?.container;
    },
    updateCulling(viewRect: TilemapViewportRect, marginPx = 0): number {
      if (disposed) {
        return 0;
      }
      const pad = Math.max(0, marginPx);
      const vMinX = viewRect.x - pad;
      const vMinY = viewRect.y - pad;
      const vMaxX = viewRect.x + viewRect.width + pad;
      const vMaxY = viewRect.y + viewRect.height + pad;

      let visibleChunks = 0;
      for (const chunk of allChunks) {
        const overlaps =
          chunk.maxX >= vMinX &&
          chunk.minX <= vMaxX &&
          chunk.maxY >= vMinY &&
          chunk.minY <= vMaxY;
        chunk.container.visible = overlaps;
        if (overlaps) {
          visibleChunks += 1;
        }
      }
      return visibleChunks;
    },
    setTile(
      layerName: string,
      tileX: number,
      tileY: number,
      gid: number,
    ): boolean {
      if (disposed) {
        return false;
      }
      const layer = layersByName.get(layerName);
      if (
        layer === undefined ||
        tileX < 0 ||
        tileY < 0 ||
        tileX >= layer.width ||
        tileY >= layer.height
      ) {
        return false;
      }

      const idx = tileY * layer.width + tileX;
      layer.data[idx] = gid;
      if (layer.flips !== undefined) {
        layer.flips[idx] = (gid & FLIP_MASK) >>> 0;
      }
      const cx = Math.floor(tileX / chunkSize);
      const cy = Math.floor(tileY / chunkSize);
      const key = `${cx},${cy}`;
      let chunk = layer.chunks.get(key);
      if (chunk === undefined) {
        const startX = cx * chunkSize;
        const startY = cy * chunkSize;
        const endX = Math.min(layer.width, startX + chunkSize);
        const endY = Math.min(layer.height, startY + chunkSize);
        const chunkContainer = new Container({ label: `chunk-${cx}-${cy}` });
        layer.container.addChild(chunkContainer);
        chunk = {
          chunkX: cx,
          chunkY: cy,
          minX: layer.offsetX + startX * layer.tileWidth,
          minY: layer.offsetY + startY * layer.tileHeight,
          maxX: layer.offsetX + endX * layer.tileWidth,
          maxY: layer.offsetY + endY * layer.tileHeight,
          container: chunkContainer,
        };
        layer.chunks.set(key, chunk);
        allChunks.push(chunk);
      }

      populateChunk(layer, chunk);
      return true;
    },
    getStats(): TilemapRendererStats {
      let visibleChunks = 0;
      for (const chunk of allChunks) {
        if (chunk.container.visible) {
          visibleChunks += 1;
        }
      }
      return {
        tileLayers: layersByName.size,
        totalChunks: allChunks.length,
        visibleChunks,
      };
    },
    dispose(): void {
      if (disposed) {
        return;
      }
      disposed = true;
      root.removeFromParent();
      if (!root.destroyed) {
        root.destroy({
          children: true,
          texture: false,
          textureSource: false,
        });
      }
      for (const subTex of ownedSubTextures.values()) {
        // Destroy only the sub-texture wrapper, NEVER the shared atlas TextureSource!
        subTex.destroy(false);
      }
      ownedSubTextures.clear();
      layersByName.clear();
      allChunks.length = 0;
    },
  };
}

/* -------------------------------------------------------------------------- */
/* 3D Terrain Heightfield Mesh Builder (Rapier 3D Orientation Parity)         */
/* -------------------------------------------------------------------------- */

export interface HeightfieldMesh3DOptions {
  /** Optional custom material (defaults to PBR `Material3D` with `roughness: 0.9`). */
  readonly material?: BaseMaterial3D;
  /** Default base color when constructing the fallback `Material3D`. Defaults to `0x6b7a5a`. */
  readonly baseColor?: number;
  /** Optional linear-light RGBA vertex color generator (`[r, g, b, a]` per grid sample). */
  readonly colorAt?: (
    worldY: number,
    row: number,
    col: number,
  ) => readonly [number, number, number, number];
  /** Horizontal UV tiling count across the grid width. Defaults to `1`. */
  readonly uvScaleX?: number;
  /** Depth UV tiling count across the grid depth. Defaults to `1`. */
  readonly uvScaleZ?: number;
  /** Terrain floors disable shadow casting by default (`AGENTS.md` §3). Defaults to `false`. */
  readonly castShadow?: boolean;
  /** Receive shadows on terrain surface. Defaults to `true`. */
  readonly receiveShadow?: boolean;
  /** Pre-build triangle BVH (`geometry.buildBvh()`) for fast CPU picking / ground queries. Defaults to `false`. */
  readonly buildBvh?: boolean;
  /** Optional label for the created `Mesh3D`. */
  readonly label?: string;
}

export interface HeightfieldMesh3DResult {
  readonly geometry: Geometry3D;
  readonly material: BaseMaterial3D;
  readonly mesh: Mesh3D;
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly uvs: Float32Array;
  readonly indices: Uint16Array | Uint32Array;
  /**
   * Sample the exact interpolated world height at `(worldX, worldZ)` matching the
   * mesh triangulation and Rapier 3D heightfield surface, or `null` when outside bounds.
   */
  sampleHeight(worldX: number, worldZ: number): number | null;
}

/**
 * Build an indexed `@pixi/3d` `Geometry3D` + `Mesh3D` with smooth finite-difference
 * normals from a {@link HeightfieldData} grid matching Rapier 3D's `Heightfield`
 * orientation verbatim:
 *
 * - `col` (`0..cols-1`) maps linearly along X in `[-scale.x/2, +scale.x/2] + origin.x`
 * - `row` (`0..rows-1`) maps linearly along Z in `[-scale.z/2, +scale.z/2] + origin.z`
 * - `y = heights[row * cols + col] * scale.y + origin.y`
 * - Counter-clockwise triangle winding seen from `+Y`: `[a, b, a+1, a+1, b, b+1]`.
 */
export function createHeightfieldMesh3D(
  data: HeightfieldData,
  options: HeightfieldMesh3DOptions = {},
): HeightfieldMesh3DResult {
  const { rows, cols, heights, scale } = data;
  if (!Number.isInteger(rows) || rows < 2) {
    throw new Error(
      `[brought/render] HeightfieldData.rows must be an integer >= 2 (got ${rows}).`,
    );
  }
  if (!Number.isInteger(cols) || cols < 2) {
    throw new Error(
      `[brought/render] HeightfieldData.cols must be an integer >= 2 (got ${cols}).`,
    );
  }
  const expectedCount = rows * cols;
  if (heights.length !== expectedCount) {
    throw new Error(
      `[brought/render] HeightfieldData.heights length (${heights.length}) must equal rows * cols (${expectedCount}).`,
    );
  }

  const originX = data.origin?.x ?? 0;
  const originY = data.origin?.y ?? 0;
  const originZ = data.origin?.z ?? 0;
  const uvScaleX = options.uvScaleX ?? 1;
  const uvScaleZ = options.uvScaleZ ?? 1;

  const cellsX = cols - 1;
  const cellsZ = rows - 1;
  const stepX = scale.x / cellsX;
  const stepZ = scale.z / cellsZ;

  const positions = new Float32Array(expectedCount * 3);
  const normals = new Float32Array(expectedCount * 3);
  const uvs = new Float32Array(expectedCount * 2);
  const colors =
    options.colorAt !== undefined ? new Float32Array(expectedCount * 4) : undefined;

  const heightAt = (r: number, c: number): number => {
    const rr = r < 0 ? 0 : r >= rows ? rows - 1 : r;
    const cc = c < 0 ? 0 : c >= cols ? cols - 1 : c;
    return (heights[rr * cols + cc] ?? 0) * scale.y + originY;
  };

  for (let row = 0, v = 0; row < rows; row++) {
    const tz = row / cellsZ;
    const z = (tz - 0.5) * scale.z + originZ;

    for (let col = 0; col < cols; col++, v++) {
      const tx = col / cellsX;
      const x = (tx - 0.5) * scale.x + originX;
      const y = heightAt(row, col);

      positions[v * 3] = x;
      positions[v * 3 + 1] = y;
      positions[v * 3 + 2] = z;

      // Finite-difference slope normal (-dh/dx, 1, -dh/dz) pointing toward +Y.
      const colPrev = Math.max(0, col - 1);
      const colNext = Math.min(cols - 1, col + 1);
      const rowPrev = Math.max(0, row - 1);
      const rowNext = Math.min(rows - 1, row + 1);

      const dxSpan = Math.max(1e-6, (colNext - colPrev) * Math.abs(stepX));
      const dzSpan = Math.max(1e-6, (rowNext - rowPrev) * Math.abs(stepZ));
      const dhdx =
        (heightAt(row, colNext) - heightAt(row, colPrev)) /
        (stepX >= 0 ? dxSpan : -dxSpan);
      const dhdz =
        (heightAt(rowNext, col) - heightAt(rowPrev, col)) /
        (stepZ >= 0 ? dzSpan : -dzSpan);

      const nx = -dhdx;
      const ny = 1;
      const nz = -dhdz;
      const len = Math.hypot(nx, ny, nz) || 1;

      normals[v * 3] = nx / len;
      normals[v * 3 + 1] = ny / len;
      normals[v * 3 + 2] = nz / len;

      uvs[v * 2] = tx * uvScaleX;
      uvs[v * 2 + 1] = tz * uvScaleZ;

      if (colors !== undefined && options.colorAt !== undefined) {
        const rgba = options.colorAt(y, row, col);
        colors[v * 4] = rgba[0];
        colors[v * 4 + 1] = rgba[1];
        colors[v * 4 + 2] = rgba[2];
        colors[v * 4 + 3] = rgba[3];
      }
    }
  }

  const indexCount = cellsX * cellsZ * 6;
  const indices =
    expectedCount <= 65535
      ? new Uint16Array(indexCount)
      : new Uint32Array(indexCount);

  for (let row = 0, i = 0; row < cellsZ; row++) {
    for (let col = 0; col < cellsX; col++) {
      const a = row * cols + col;
      const b = a + cols;
      // Counter-clockwise seen from +Y so front faces point up (+Y).
      indices[i] = a;
      indices[i + 1] = b;
      indices[i + 2] = a + 1;
      indices[i + 3] = a + 1;
      indices[i + 4] = b;
      indices[i + 5] = b + 1;
      i += 6;
    }
  }

  const geometry = new Geometry3D({
    positions,
    normals,
    uvs,
    colors,
    indices,
  });

  if (options.buildBvh === true) {
    geometry.buildBvh();
  }

  const material: BaseMaterial3D =
    options.material ??
    new Material3D({
      baseColor: options.baseColor ?? 0x6b7a5a,
      roughness: 0.9,
      metallic: 0,
      vertexColors: colors !== undefined,
    });

  const mesh = new Mesh3D({
    label: options.label ?? 'brought-heightfield3d',
    geometry,
    material,
    castShadow: options.castShadow ?? false,
    receiveShadow: options.receiveShadow ?? true,
  });

  const minX = originX - scale.x * 0.5;
  const minZ = originZ - scale.z * 0.5;

  const sampleHeight = (worldX: number, worldZ: number): number | null => {
    if (scale.x === 0 || scale.z === 0) {
      return null;
    }
    const u = ((worldX - minX) / scale.x) * cellsX;
    const v = ((worldZ - minZ) / scale.z) * cellsZ;
    if (u < 0 || u > cellsX || v < 0 || v > cellsZ) {
      return null;
    }

    const col0 = Math.min(cellsX - 1, Math.floor(u));
    const row0 = Math.min(cellsZ - 1, Math.floor(v));
    const fu = u - col0;
    const fv = v - row0;

    const h00 = heightAt(row0, col0);
    const h10 = heightAt(row0, col0 + 1);
    const h01 = heightAt(row0 + 1, col0);
    const h11 = heightAt(row0 + 1, col0 + 1);

    // Match the mesh diagonal split: (a, b, a+1) for fu + fv <= 1, (a+1, b, b+1) otherwise.
    if (fu + fv <= 1) {
      return h00 + (h10 - h00) * fu + (h01 - h00) * fv;
    }
    return h11 + (h01 - h11) * (1 - fu) + (h10 - h11) * (1 - fv);
  };

  return {
    geometry,
    material,
    mesh,
    positions,
    normals,
    uvs,
    indices,
    sampleHeight,
  };
}
