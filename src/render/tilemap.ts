import { Container, Rectangle, Sprite, Texture } from 'pixi.js';
import type {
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
