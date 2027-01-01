import * as Result from '@typeonce/ritmo/Result';
import type * as Box2 from '@typeonce/ritmo-math/Box2';

import type {
  TilemapData,
  TilemapLayer,
  TilemapObject,
  TilemapPropertyValue,
  TilemapTileset,
  Vec2Like,
} from '../shared/types';

/** Structured failure returned by {@link parseTiledMap} and {@link parseLdtkLevel}. */
export interface TilemapParseError {
  readonly _tag: 'TilemapParseError';
  readonly format: 'tiled' | 'ldtk';
  readonly path: string;
  readonly message: string;
}

/** Options for {@link parseTiledMap}. */
export interface ParseTiledMapOptions {
  /**
   * Explicit layer names to classify as `kind: 'collision'` instead of `kind: 'tile'`.
   * Layers with custom property `collision: true` are also classified as `'collision'`.
   */
  readonly collisionLayerNames?: readonly string[];
  /**
   * When `true` (default), tile layers whose lowercase name is `'collision'` or
   * `'collisions'` are automatically classified as `kind: 'collision'`.
   */
  readonly detectCollisionLayerByName?: boolean;
}

/** Options for {@link parseLdtkLevel}. */
export interface ParseLdtkLevelOptions {
  /** Level identifier to select when parsing a full `.ldtk` project root (defaults to first level). */
  readonly levelIdentifier?: string;
  /**
   * LDtk stores `layerInstances` top-to-bottom; when `true` (default), reverses
   * them into canonical bottom-to-top `TilemapData.layers` order.
   */
  readonly reverseLayers?: boolean;
}

/** Merged deterministic 2D collision rectangle extracted from a {@link TilemapData}. */
export interface TilemapColliderRect {
  /** World/pixel X coordinate of left edge. */
  readonly x: number;
  /** World/pixel Y coordinate of top edge. */
  readonly y: number;
  /** Width in world/pixel units. */
  readonly width: number;
  /** Height in world/pixel units. */
  readonly height: number;
  /** Starting tile column index. */
  readonly col: number;
  /** Starting tile row index. */
  readonly row: number;
  /** Number of merged columns. */
  readonly cols: number;
  /** Number of merged rows. */
  readonly rows: number;
  /** Solid tile/material identifier (non-zero). */
  readonly value: number;
  /** Matching Ritmo `Box2` (`minX, minY, maxX, maxY`). */
  readonly box: Box2.Box2;
}

/** Options for {@link extractTilemapColliders}. */
export interface ExtractTilemapCollidersOptions {
  /** Restrict extraction to specific layer names (defaults to all collision layers, plus solid tiles when no collision layer exists or `includeSolidTiles` is true). */
  readonly layerNames?: readonly string[];
  /** Extract solid tiles from `kind: 'tile'` layers via tileset `tileProperties[localId][solidProperty]`. Defaults to `true`. */
  readonly includeSolidTiles?: boolean;
  /** Tileset tile property name marking solid tiles. Defaults to `'solid'`. */
  readonly solidProperty?: string;
  /** Merge adjacent cells only when their non-zero material value matches. Defaults to `true`. */
  readonly mergeByValue?: boolean;
  /** Optional custom solidity predicate overriding default non-zero / property checks. */
  readonly isSolid?: (
    value: number,
    col: number,
    row: number,
    layer: Extract<TilemapLayer, { readonly kind: 'tile' | 'collision' }>,
  ) => boolean;
  /** Optional scale divisor (pixels per world unit, e.g. `16` or `32`). Defaults to `1`. */
  readonly pixelsPerUnit?: number;
}

/** Options for {@link extractTilemapSpawns}. */
export interface ExtractTilemapSpawnsOptions {
  /** Restrict extraction to specific object layer names. */
  readonly layerNames?: readonly string[];
  /** Restrict extraction to objects whose `type` matches one of these values. */
  readonly types?: readonly string[];
  /** Skip objects or layers marked `visible: false`. Defaults to `true`. */
  readonly visibleOnly?: boolean;
}

// Tiled encodes horizontal (bit 31), vertical (bit 30), diagonal (bit 29), and
// Tiled 1.10+ rotated-hex-120° (bit 28) flags in the top 4 bits of a uint32 GID.
const TILED_GID_MASK = 0x0fffffff;
const TILED_FLIP_MASK = 0xe0000000;

function fail(
  format: 'tiled' | 'ldtk',
  path: string,
  message: string,
): Result.Result<never, TilemapParseError> {
  return Result.failure({ _tag: 'TilemapParseError', format, path, message });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function parseTiledProperties(
  rawProps: unknown,
): Readonly<Record<string, TilemapPropertyValue>> | undefined {
  if (!Array.isArray(rawProps) || rawProps.length === 0) {
    return undefined;
  }
  const out: Record<string, TilemapPropertyValue> = {};
  let hasAny = false;
  for (let i = 0; i < rawProps.length; i++) {
    const item = rawProps[i];
    if (!isRecord(item) || typeof item.name !== 'string') {
      continue;
    }
    const val = item.value;
    if (
      typeof val === 'string' ||
      typeof val === 'boolean' ||
      (typeof val === 'number' && Number.isFinite(val))
    ) {
      out[item.name] = val;
      hasAny = true;
    }
  }
  return hasAny ? out : undefined;
}

function parseTiledVertices(raw: unknown): readonly Vec2Like[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) {
    return undefined;
  }
  const vertices: Vec2Like[] = [];
  for (let i = 0; i < raw.length; i++) {
    const pt = raw[i];
    if (isRecord(pt) && isFiniteNumber(pt.x) && isFiniteNumber(pt.y)) {
      vertices.push({ x: pt.x, y: pt.y });
    }
  }
  return vertices.length > 0 ? vertices : undefined;
}

function stripTiledFlipFlags(rawGid: number): number {
  if (!Number.isFinite(rawGid) || rawGid === 0) {
    return 0;
  }
  return (rawGid & TILED_GID_MASK) >>> 0;
}

function extractTiledFlipFlags(rawGid: number): number {
  if (!Number.isFinite(rawGid) || rawGid === 0) {
    return 0;
  }
  const gid = (rawGid & TILED_GID_MASK) >>> 0;
  if (gid === 0) {
    return 0;
  }
  return (rawGid & TILED_FLIP_MASK) >>> 0;
}

/**
 * Pure headless parser for Tiled `.tmj` / JSON maps producing canonical
 * {@link TilemapData}. Handles tile layers, object layers, nested group layers,
 * infinite chunk grids, flip-flag stripping, tileset properties, and collision
 * layer detection.
 */
export function parseTiledMap(
  raw: unknown,
  options: ParseTiledMapOptions = {},
): Result.Result<TilemapData, TilemapParseError> {
  if (!isRecord(raw)) {
    return fail('tiled', '$', 'Expected a Tiled JSON map object.');
  }

  const width = raw.width;
  const height = raw.height;
  const tileWidth = raw.tilewidth;
  const tileHeight = raw.tileheight;
  if (!isPositiveInt(width)) {
    return fail('tiled', '$.width', 'Expected positive integer map width.');
  }
  if (!isPositiveInt(height)) {
    return fail('tiled', '$.height', 'Expected positive integer map height.');
  }
  if (!isPositiveInt(tileWidth)) {
    return fail('tiled', '$.tilewidth', 'Expected positive integer tilewidth.');
  }
  if (!isPositiveInt(tileHeight)) {
    return fail(
      'tiled',
      '$.tileheight',
      'Expected positive integer tileheight.',
    );
  }

  const rawOrientation = raw.orientation ?? 'orthogonal';
  if (rawOrientation !== 'orthogonal' && rawOrientation !== 'isometric') {
    const label =
      typeof rawOrientation === 'string'
        ? rawOrientation
        : JSON.stringify(rawOrientation);
    return fail(
      'tiled',
      '$.orientation',
      `Unsupported Tiled map orientation "${label}".`,
    );
  }

  // Parse tilesets
  const tilesets: TilemapTileset[] = [];
  if (Array.isArray(raw.tilesets)) {
    for (let i = 0; i < raw.tilesets.length; i++) {
      const ts = raw.tilesets[i];
      if (!isRecord(ts)) {
        return fail('tiled', `$.tilesets[${i}]`, 'Expected tileset object.');
      }
      const firstGid = isPositiveInt(ts.firstgid) ? ts.firstgid : 1;
      const name =
        typeof ts.name === 'string' && ts.name.length > 0
          ? ts.name
          : `tileset-${i}`;
      const tsTileWidth = isPositiveInt(ts.tilewidth)
        ? ts.tilewidth
        : tileWidth;
      const tsTileHeight = isPositiveInt(ts.tileheight)
        ? ts.tileheight
        : tileHeight;
      const tileCount =
        typeof ts.tilecount === 'number' &&
        Number.isSafeInteger(ts.tilecount) &&
        ts.tilecount >= 0
          ? ts.tilecount
          : 0;
      const columns =
        typeof ts.columns === 'number' &&
        Number.isSafeInteger(ts.columns) &&
        ts.columns >= 0
          ? ts.columns
          : 0;

      let tileProperties:
        | Record<number, Readonly<Record<string, TilemapPropertyValue>>>
        | undefined;
      if (Array.isArray(ts.tiles)) {
        for (let t = 0; t < ts.tiles.length; t++) {
          const tileEntry = ts.tiles[t];
          if (
            isRecord(tileEntry) &&
            typeof tileEntry.id === 'number' &&
            Number.isSafeInteger(tileEntry.id) &&
            tileEntry.id >= 0
          ) {
            const props = parseTiledProperties(tileEntry.properties);
            if (props !== undefined) {
              if (tileProperties === undefined) {
                tileProperties = {};
              }
              tileProperties[tileEntry.id] = props;
            }
          }
        }
      }

      tilesets.push({
        name,
        firstGid,
        tileWidth: tsTileWidth,
        tileHeight: tsTileHeight,
        tileCount,
        columns,
        ...(typeof ts.image === 'string' ? { image: ts.image } : {}),
        ...(isPositiveInt(ts.imagewidth) ? { imageWidth: ts.imagewidth } : {}),
        ...(isPositiveInt(ts.imageheight)
          ? { imageHeight: ts.imageheight }
          : {}),
        ...(isFiniteNumber(ts.spacing) ? { spacing: ts.spacing } : {}),
        ...(isFiniteNumber(ts.margin) ? { margin: ts.margin } : {}),
        ...(tileProperties !== undefined ? { tileProperties } : {}),
      });
    }
  }
  tilesets.sort((a, b) => a.firstGid - b.firstGid);

  // Flatten & normalize layers
  if (!Array.isArray(raw.layers)) {
    return fail('tiled', '$.layers', 'Expected layers array.');
  }

  const explicitCollisionNames = new Set(options.collisionLayerNames ?? []);
  const detectByName = options.detectCollisionLayerByName ?? true;
  const layers: TilemapLayer[] = [];

  const visitLayers = (
    rawList: readonly unknown[],
    pathPrefix: string,
    parentOffsetX: number,
    parentOffsetY: number,
    parentVisible: boolean,
    parentOpacity: number,
  ): TilemapParseError | null => {
    for (let i = 0; i < rawList.length; i++) {
      const layer = rawList[i];
      const layerPath = `${pathPrefix}[${i}]`;
      if (!isRecord(layer)) {
        return {
          _tag: 'TilemapParseError',
          format: 'tiled',
          path: layerPath,
          message: 'Expected layer object.',
        };
      }

      const id =
        typeof layer.id === 'number' && Number.isSafeInteger(layer.id)
          ? layer.id
          : i + 1;
      const name =
        typeof layer.name === 'string' ? layer.name : `layer-${id}`;
      const visible =
        parentVisible && (typeof layer.visible === 'boolean' ? layer.visible : true);
      const opacity =
        parentOpacity *
        (isFiniteNumber(layer.opacity) ? Math.max(0, Math.min(1, layer.opacity)) : 1);
      const offsetX =
        parentOffsetX + (isFiniteNumber(layer.offsetx) ? layer.offsetx : 0);
      const offsetY =
        parentOffsetY + (isFiniteNumber(layer.offsety) ? layer.offsety : 0);
      const properties = parseTiledProperties(layer.properties);

      if (layer.type === 'group') {
        if (Array.isArray(layer.layers)) {
          const err = visitLayers(
            layer.layers,
            `${layerPath}.layers`,
            offsetX,
            offsetY,
            visible,
            opacity,
          );
          if (err !== null) {
            return err;
          }
        }
        continue;
      }

      if (layer.type === 'tilelayer') {
        let lw =
          typeof layer.width === 'number' &&
          Number.isSafeInteger(layer.width) &&
          layer.width >= 0
            ? layer.width
            : width;
        let lh =
          typeof layer.height === 'number' &&
          Number.isSafeInteger(layer.height) &&
          layer.height >= 0
            ? layer.height
            : height;
        let layerOffsetX = offsetX;
        let layerOffsetY = offsetY;
        let data: number[];
        let flips: number[] | undefined;
        let hasFlips = false;

        if (Array.isArray(layer.data)) {
          if (layer.data.length !== lw * lh) {
            return {
              _tag: 'TilemapParseError',
              format: 'tiled',
              path: `${layerPath}.data`,
              message: `Tile layer "${name}" expected ${lw * lh} entries, received ${layer.data.length}.`,
            };
          }
          data = Array.from<number>({ length: layer.data.length });
          flips = Array.from<number>({ length: layer.data.length }).fill(0);
          for (let j = 0; j < layer.data.length; j++) {
            const cell = layer.data[j];
            if (typeof cell === 'number') {
              data[j] = stripTiledFlipFlags(cell);
              const flip = extractTiledFlipFlags(cell);
              if (flip !== 0) {
                flips[j] = flip;
                hasFlips = true;
              }
            } else {
              data[j] = 0;
            }
          }
        } else if (Array.isArray(layer.chunks)) {
          const rawStartX =
            typeof layer.startx === 'number' && Number.isSafeInteger(layer.startx)
              ? layer.startx
              : undefined;
          const rawStartY =
            typeof layer.starty === 'number' && Number.isSafeInteger(layer.starty)
              ? layer.starty
              : undefined;

          if (layer.chunks.length === 0) {
            const startX = rawStartX ?? 0;
            const startY = rawStartY ?? 0;
            lw =
              typeof layer.width === 'number' &&
              Number.isSafeInteger(layer.width) &&
              layer.width >= 0
                ? layer.width
                : 0;
            lh =
              typeof layer.height === 'number' &&
              Number.isSafeInteger(layer.height) &&
              layer.height >= 0
                ? layer.height
                : 0;
            layerOffsetX += startX * tileWidth;
            layerOffsetY += startY * tileHeight;
            data = Array.from<number>({ length: lw * lh }).fill(0);
          } else {
            let minChunkX = Number.POSITIVE_INFINITY;
            let minChunkY = Number.POSITIVE_INFINITY;
            let maxChunkX = Number.NEGATIVE_INFINITY;
            let maxChunkY = Number.NEGATIVE_INFINITY;

            interface ValidatedChunk {
              readonly x: number;
              readonly y: number;
              readonly width: number;
              readonly height: number;
              readonly data: readonly unknown[];
            }

            const validChunks: ValidatedChunk[] = [];
            for (let c = 0; c < layer.chunks.length; c++) {
              const chunk = layer.chunks[c];
              if (!isRecord(chunk)) {
                return {
                  _tag: 'TilemapParseError',
                  format: 'tiled',
                  path: `${layerPath}.chunks[${c}]`,
                  message: `Tile layer "${name}" chunk ${c} must be an object.`,
                };
              }
              if (!Array.isArray(chunk.data)) {
                return {
                  _tag: 'TilemapParseError',
                  format: 'tiled',
                  path: `${layerPath}.chunks[${c}].data`,
                  message: `Tile layer "${name}" chunk ${c} requires a numeric data array (CSV/JSON encoding; base64/compressed chunks are not supported).`,
                };
              }
              if (
                typeof chunk.x !== 'number' ||
                !Number.isSafeInteger(chunk.x) ||
                typeof chunk.y !== 'number' ||
                !Number.isSafeInteger(chunk.y) ||
                !isPositiveInt(chunk.width) ||
                !isPositiveInt(chunk.height)
              ) {
                return {
                  _tag: 'TilemapParseError',
                  format: 'tiled',
                  path: `${layerPath}.chunks[${c}]`,
                  message: `Tile layer "${name}" chunk ${c} requires integer x/y and positive integer width/height.`,
                };
              }
              if (chunk.data.length !== chunk.width * chunk.height) {
                return {
                  _tag: 'TilemapParseError',
                  format: 'tiled',
                  path: `${layerPath}.chunks[${c}].data`,
                  message: `Tile layer "${name}" chunk ${c} expected ${chunk.width * chunk.height} entries, received ${chunk.data.length}.`,
                };
              }

              if (chunk.x < minChunkX) {
                minChunkX = chunk.x;
              }
              if (chunk.y < minChunkY) {
                minChunkY = chunk.y;
              }
              if (chunk.x + chunk.width > maxChunkX) {
                maxChunkX = chunk.x + chunk.width;
              }
              if (chunk.y + chunk.height > maxChunkY) {
                maxChunkY = chunk.y + chunk.height;
              }
              validChunks.push({
                x: chunk.x,
                y: chunk.y,
                width: chunk.width,
                height: chunk.height,
                data: chunk.data,
              });
            }

            const startX =
              rawStartX !== undefined ? Math.min(rawStartX, minChunkX) : minChunkX;
            const startY =
              rawStartY !== undefined ? Math.min(rawStartY, minChunkY) : minChunkY;
            lw = Math.max(1, maxChunkX - startX);
            lh = Math.max(1, maxChunkY - startY);
            layerOffsetX += startX * tileWidth;
            layerOffsetY += startY * tileHeight;

            data = Array.from<number>({ length: lw * lh }).fill(0);
            flips = Array.from<number>({ length: lw * lh }).fill(0);
            for (let c = 0; c < validChunks.length; c++) {
              const chunk = validChunks[c]!;
              for (let cy = 0; cy < chunk.height; cy++) {
                const ty = chunk.y - startY + cy;
                for (let cx = 0; cx < chunk.width; cx++) {
                  const tx = chunk.x - startX + cx;
                  const rawVal = chunk.data[cy * chunk.width + cx];
                  const dstIdx = ty * lw + tx;
                  if (typeof rawVal === 'number') {
                    data[dstIdx] = stripTiledFlipFlags(rawVal);
                    const flip = extractTiledFlipFlags(rawVal);
                    if (flip !== 0) {
                      flips[dstIdx] = flip;
                      hasFlips = true;
                    }
                  } else {
                    data[dstIdx] = 0;
                  }
                }
              }
            }
          }
        } else {
          return {
            _tag: 'TilemapParseError',
            format: 'tiled',
            path: `${layerPath}.data`,
            message: `Tile layer "${name}" requires a numeric data array (CSV/JSON encoding).`,
          };
        }

        const isCollisionLayer =
          explicitCollisionNames.has(name) ||
          properties?.collision === true ||
          (detectByName &&
            (name.toLowerCase() === 'collision' ||
              name.toLowerCase() === 'collisions'));

        if (isCollisionLayer) {
          layers.push({
            kind: 'collision',
            id,
            name,
            width: lw,
            height: lh,
            data,
            visible,
            opacity,
            ...(layerOffsetX !== 0 ? { offsetX: layerOffsetX } : {}),
            ...(layerOffsetY !== 0 ? { offsetY: layerOffsetY } : {}),
            ...(properties !== undefined ? { properties } : {}),
          });
        } else {
          layers.push({
            kind: 'tile',
            id,
            name,
            width: lw,
            height: lh,
            data,
            ...(hasFlips && flips !== undefined ? { flips } : {}),
            visible,
            opacity,
            ...(layerOffsetX !== 0 ? { offsetX: layerOffsetX } : {}),
            ...(layerOffsetY !== 0 ? { offsetY: layerOffsetY } : {}),
            ...(properties !== undefined ? { properties } : {}),
          });
        }
        continue;
      }

      if (layer.type === 'objectgroup') {
        const rawObjects = Array.isArray(layer.objects) ? layer.objects : [];
        const objects: TilemapObject[] = [];
        for (let o = 0; o < rawObjects.length; o++) {
          const obj = rawObjects[o];
          if (!isRecord(obj)) {
            continue;
          }
          const objId =
            typeof obj.id === 'number' && Number.isSafeInteger(obj.id)
              ? obj.id
              : o + 1;
          const objName = typeof obj.name === 'string' ? obj.name : '';
          const objType =
            typeof obj.type === 'string' && obj.type.length > 0
              ? obj.type
              : typeof obj.class === 'string'
                ? obj.class
                : '';
          const ox = isFiniteNumber(obj.x) ? obj.x : 0;
          const oy = isFiniteNumber(obj.y) ? obj.y : 0;
          const ow = isFiniteNumber(obj.width) ? obj.width : 0;
          const oh = isFiniteNumber(obj.height) ? obj.height : 0;
          const rotation = isFiniteNumber(obj.rotation) ? obj.rotation : 0;
          const objVisible =
            typeof obj.visible === 'boolean' ? obj.visible : true;
          const objProps = parseTiledProperties(obj.properties);

          let shape: TilemapObject['shape'] = 'rect';
          let vertices: readonly Vec2Like[] | undefined;
          if (obj.point === true) {
            shape = 'point';
          } else if (obj.ellipse === true) {
            shape = 'ellipse';
          } else if (Array.isArray(obj.polygon)) {
            shape = 'polygon';
            vertices = parseTiledVertices(obj.polygon);
          } else if (Array.isArray(obj.polyline)) {
            shape = 'polyline';
            vertices = parseTiledVertices(obj.polyline);
          }

          objects.push({
            id: objId,
            name: objName,
            type: objType,
            x: ox,
            y: oy,
            width: ow,
            height: oh,
            rotation,
            visible: objVisible,
            ...(typeof obj.gid === 'number' && obj.gid > 0
              ? { gid: stripTiledFlipFlags(obj.gid) }
              : {}),
            shape,
            ...(vertices !== undefined ? { vertices } : {}),
            ...(objProps !== undefined ? { properties: objProps } : {}),
          });
        }

        layers.push({
          kind: 'object',
          id,
          name,
          objects,
          visible,
          opacity,
          ...(offsetX !== 0 ? { offsetX } : {}),
          ...(offsetY !== 0 ? { offsetY } : {}),
          ...(properties !== undefined ? { properties } : {}),
        });
      }
    }
    return null;
  };

  const layerErr = visitLayers(raw.layers, '$.layers', 0, 0, true, 1);
  if (layerErr !== null) {
    return Result.failure(layerErr);
  }

  const mapProps = parseTiledProperties(raw.properties);
  return Result.success({
    width,
    height,
    tileWidth,
    tileHeight,
    orientation: rawOrientation,
    tilesets,
    layers,
    ...(mapProps !== undefined ? { properties: mapProps } : {}),
  });
}

// ── LDtk JSON Parser ────────────────────────────────────────────────────

function parseLdtkFields(
  rawFields: unknown,
): Readonly<Record<string, TilemapPropertyValue>> | undefined {
  if (!Array.isArray(rawFields) || rawFields.length === 0) {
    return undefined;
  }
  const out: Record<string, TilemapPropertyValue> = {};
  let hasAny = false;
  for (let i = 0; i < rawFields.length; i++) {
    const field = rawFields[i];
    if (!isRecord(field) || typeof field.__identifier !== 'string') {
      continue;
    }
    const val = field.__value;
    if (
      typeof val === 'string' ||
      typeof val === 'boolean' ||
      (typeof val === 'number' && Number.isFinite(val))
    ) {
      out[field.__identifier] = val;
      hasAny = true;
    }
  }
  return hasAny ? out : undefined;
}

/**
 * Pure headless parser for LDtk JSON (either a standalone level JSON object or
 * a full `.ldtk` project root) producing canonical {@link TilemapData}.
 *
 * Maps LDtk `IntGrid` layers to `'collision'` layers, `Tiles`/`AutoLayer` to
 * `'tile'` layers, and `Entities` layers to `'object'` layers in deterministic
 * bottom-to-top order.
 */
export function parseLdtkLevel(
  raw: unknown,
  options: ParseLdtkLevelOptions = {},
): Result.Result<TilemapData, TilemapParseError> {
  if (!isRecord(raw)) {
    return fail('ldtk', '$', 'Expected an LDtk project or level JSON object.');
  }

  let levelObj: Record<string, unknown>;
  let rawTilesetDefs: readonly unknown[] = [];

  if (Array.isArray(raw.levels)) {
    if (isRecord(raw.defs) && Array.isArray(raw.defs.tilesets)) {
      rawTilesetDefs = raw.defs.tilesets;
    }
    const found =
      options.levelIdentifier !== undefined
        ? raw.levels.find(
            (lvl) =>
              isRecord(lvl) && lvl.identifier === options.levelIdentifier,
          )
        : raw.levels[0];
    if (!isRecord(found)) {
      return fail(
        'ldtk',
        '$.levels',
        options.levelIdentifier !== undefined
          ? `LDtk level "${options.levelIdentifier}" not found.`
          : 'LDtk project contains no levels.',
      );
    }
    levelObj = found;
  } else {
    levelObj = raw;
  }

  if (!isPositiveInt(levelObj.pxWid) || !isPositiveInt(levelObj.pxHei)) {
    return fail(
      'ldtk',
      '$.pxWid',
      'Expected positive integer pxWid and pxHei on LDtk level.',
    );
  }
  if (!Array.isArray(levelObj.layerInstances)) {
    return fail(
      'ldtk',
      '$.layerInstances',
      'Expected layerInstances array on LDtk level.',
    );
  }

  // Build tileset table + uid -> firstGid lookup
  const tilesets: TilemapTileset[] = [];
  const uidToFirstGid = new Map<number, number>();
  let nextFirstGid = 1;

  for (let i = 0; i < rawTilesetDefs.length; i++) {
    const def = rawTilesetDefs[i];
    if (!isRecord(def) || typeof def.uid !== 'number') {
      continue;
    }
    const gridSize = isPositiveInt(def.tileGridSize) ? def.tileGridSize : 16;
    const cols = isPositiveInt(def.__cWid) ? def.__cWid : 1;
    const rows = isPositiveInt(def.__cHei) ? def.__cHei : 1;
    const tileCount = cols * rows;
    const firstGid = nextFirstGid;
    nextFirstGid += Math.max(1, tileCount);
    uidToFirstGid.set(def.uid, firstGid);

    tilesets.push({
      name:
        typeof def.identifier === 'string' && def.identifier.length > 0
          ? def.identifier
          : `tileset-${def.uid}`,
      firstGid,
      tileWidth: gridSize,
      tileHeight: gridSize,
      tileCount,
      columns: cols,
      ...(typeof def.relPath === 'string' ? { image: def.relPath } : {}),
      ...(isPositiveInt(def.pxWid) ? { imageWidth: def.pxWid } : {}),
      ...(isPositiveInt(def.pxHei) ? { imageHeight: def.pxHei } : {}),
      ...(isFiniteNumber(def.spacing) ? { spacing: def.spacing } : {}),
      ...(isFiniteNumber(def.padding) ? { margin: def.padding } : {}),
    });
  }

  // Determine base grid size from first valid layer (fallback 16)
  let baseGridSize = 16;
  for (let i = 0; i < levelObj.layerInstances.length; i++) {
    const li = levelObj.layerInstances[i];
    if (isRecord(li) && isPositiveInt(li.__gridSize)) {
      baseGridSize = li.__gridSize;
      break;
    }
  }

  const orderedRawLayers =
    options.reverseLayers === false
      ? levelObj.layerInstances
      : [...levelObj.layerInstances].reverse();

  const layers: TilemapLayer[] = [];
  let nextLayerId = 1;
  let nextObjectId = 1;

  const populateTileGrid = (
    rawTiles: readonly unknown[],
    cWid: number,
    cHei: number,
    gridSize: number,
    firstGid: number,
  ): number[] => {
    const data = Array.from<number>({ length: cWid * cHei }).fill(0);
    for (let t = 0; t < rawTiles.length; t++) {
      const tile = rawTiles[t];
      if (!isRecord(tile) || !Array.isArray(tile.px) || typeof tile.t !== 'number') {
        continue;
      }
      const pxX = tile.px[0];
      const pxY = tile.px[1];
      if (!isFiniteNumber(pxX) || !isFiniteNumber(pxY)) {
        continue;
      }
      const col = Math.floor(pxX / gridSize);
      const row = Math.floor(pxY / gridSize);
      if (col >= 0 && col < cWid && row >= 0 && row < cHei) {
        data[row * cWid + col] = firstGid + Math.max(0, Math.floor(tile.t));
      }
    }
    return data;
  };

  for (let i = 0; i < orderedRawLayers.length; i++) {
    const li = orderedRawLayers[i];
    if (!isRecord(li)) {
      return fail('ldtk', `$.layerInstances[${i}]`, 'Expected layer object.');
    }
    const name =
      typeof li.__identifier === 'string'
        ? li.__identifier
        : `layer-${nextLayerId}`;
    const layerType = typeof li.__type === 'string' ? li.__type : '';
    const gridSize = isPositiveInt(li.__gridSize) ? li.__gridSize : baseGridSize;
    const cWid = isPositiveInt(li.__cWid)
      ? li.__cWid
      : Math.max(1, Math.ceil(levelObj.pxWid / gridSize));
    const cHei = isPositiveInt(li.__cHei)
      ? li.__cHei
      : Math.max(1, Math.ceil(levelObj.pxHei / gridSize));
    const visible = typeof li.visible === 'boolean' ? li.visible : true;
    const opacity = isFiniteNumber(li.__opacity)
      ? Math.max(0, Math.min(1, li.__opacity))
      : 1;
    const offsetX = isFiniteNumber(li.__pxTotalOffsetX) ? li.__pxTotalOffsetX : 0;
    const offsetY = isFiniteNumber(li.__pxTotalOffsetY) ? li.__pxTotalOffsetY : 0;

    const tilesetUid =
      typeof li.__tilesetDefUid === 'number' ? li.__tilesetDefUid : null;
    const firstGid =
      tilesetUid !== null ? (uidToFirstGid.get(tilesetUid) ?? 1) : 1;

    if (layerType === 'IntGrid') {
      const csv = Array.isArray(li.intGridCsv) ? li.intGridCsv : [];
      const collisionData = Array.from<number>({ length: cWid * cHei }).fill(0);
      for (let idx = 0; idx < collisionData.length && idx < csv.length; idx++) {
        const val = csv[idx];
        collisionData[idx] =
          typeof val === 'number' && Number.isFinite(val) ? val : 0;
      }

      // Emit optional visual autoLayerTiles first, then the collision layer.
      if (Array.isArray(li.autoLayerTiles) && li.autoLayerTiles.length > 0) {
        layers.push({
          kind: 'tile',
          id: nextLayerId++,
          name: `${name}:tiles`,
          width: cWid,
          height: cHei,
          tileWidth: gridSize,
          tileHeight: gridSize,
          data: populateTileGrid(
            li.autoLayerTiles,
            cWid,
            cHei,
            gridSize,
            firstGid,
          ),
          visible,
          opacity,
          ...(offsetX !== 0 ? { offsetX } : {}),
          ...(offsetY !== 0 ? { offsetY } : {}),
        });
      }

      layers.push({
        kind: 'collision',
        id: nextLayerId++,
        name,
        width: cWid,
        height: cHei,
        tileWidth: gridSize,
        tileHeight: gridSize,
        data: collisionData,
        visible,
        opacity,
        ...(offsetX !== 0 ? { offsetX } : {}),
        ...(offsetY !== 0 ? { offsetY } : {}),
      });
      continue;
    }

    if (layerType === 'Tiles' || layerType === 'AutoLayer') {
      const rawTiles =
        layerType === 'Tiles' && Array.isArray(li.gridTiles)
          ? li.gridTiles
          : Array.isArray(li.autoLayerTiles)
            ? li.autoLayerTiles
            : [];
      layers.push({
        kind: 'tile',
        id: nextLayerId++,
        name,
        width: cWid,
        height: cHei,
        tileWidth: gridSize,
        tileHeight: gridSize,
        data: populateTileGrid(rawTiles, cWid, cHei, gridSize, firstGid),
        visible,
        opacity,
        ...(offsetX !== 0 ? { offsetX } : {}),
        ...(offsetY !== 0 ? { offsetY } : {}),
      });
      continue;
    }

    if (layerType === 'Entities') {
      const rawEntities = Array.isArray(li.entityInstances)
        ? li.entityInstances
        : [];
      const objects: TilemapObject[] = [];
      for (let e = 0; e < rawEntities.length; e++) {
        const ent = rawEntities[e];
        if (!isRecord(ent)) {
          continue;
        }
        const identifier =
          typeof ent.__identifier === 'string' ? ent.__identifier : 'Entity';
        const px = Array.isArray(ent.px) ? ent.px : [0, 0];
        const ex = isFiniteNumber(px[0]) ? px[0] : 0;
        const ey = isFiniteNumber(px[1]) ? px[1] : 0;
        const ew = isFiniteNumber(ent.width) ? ent.width : 0;
        const eh = isFiniteNumber(ent.height) ? ent.height : 0;
        const props = parseLdtkFields(ent.fieldInstances);

        objects.push({
          id: nextObjectId++,
          name:
            typeof ent.iid === 'string' && ent.iid.length > 0
              ? ent.iid
              : identifier,
          type: identifier,
          x: ex,
          y: ey,
          width: ew,
          height: eh,
          rotation: 0,
          visible: true,
          shape: ew > 0 && eh > 0 ? 'rect' : 'point',
          ...(props !== undefined ? { properties: props } : {}),
        });
      }

      layers.push({
        kind: 'object',
        id: nextLayerId++,
        name,
        objects,
        visible,
        opacity,
        ...(offsetX !== 0 ? { offsetX } : {}),
        ...(offsetY !== 0 ? { offsetY } : {}),
      });
    }
  }

  const levelProps = parseLdtkFields(levelObj.fieldInstances);
  const width = Math.max(1, Math.round(levelObj.pxWid / baseGridSize));
  const height = Math.max(1, Math.round(levelObj.pxHei / baseGridSize));

  return Result.success({
    width,
    height,
    tileWidth: baseGridSize,
    tileHeight: baseGridSize,
    orientation: 'orthogonal',
    tilesets,
    layers,
    ...(levelProps !== undefined ? { properties: levelProps } : {}),
  });
}

// ── Deterministic Collision Merging & Spawn Extraction ──────────────────

function findTileProperty(
  tilesets: readonly TilemapTileset[],
  gid: number,
  propertyName: string,
): TilemapPropertyValue | undefined {
  if (gid <= 0) {
    return undefined;
  }
  for (let i = tilesets.length - 1; i >= 0; i--) {
    const ts = tilesets[i]!;
    if (gid >= ts.firstGid) {
      const localId = gid - ts.firstGid;
      return ts.tileProperties?.[localId]?.[propertyName];
    }
  }
  return undefined;
}

/**
 * Deterministically merges contiguous solid tile cells into minimal
 * axis-aligned {@link TilemapColliderRect} boxes (greedy row-major scan:
 * horizontal run first, then maximal vertical expansion).
 */
export function extractTilemapColliders(
  map: TilemapData,
  options: ExtractTilemapCollidersOptions = {},
): readonly TilemapColliderRect[] {
  const layerNameSet =
    options.layerNames !== undefined ? new Set(options.layerNames) : null;
  const includeSolidTiles = options.includeSolidTiles ?? true;
  const solidProperty = options.solidProperty ?? 'solid';
  const mergeByValue = options.mergeByValue ?? true;
  const pixelsPerUnit =
    options.pixelsPerUnit !== undefined &&
    Number.isFinite(options.pixelsPerUnit) &&
    options.pixelsPerUnit > 0
      ? options.pixelsPerUnit
      : 1;
  const invScale = 1 / pixelsPerUnit;

  const rects: TilemapColliderRect[] = [];

  for (let l = 0; l < map.layers.length; l++) {
    const layer = map.layers[l]!;
    if (layer.kind === 'object') {
      continue;
    }
    if (layerNameSet !== null && !layerNameSet.has(layer.name)) {
      continue;
    }
    if (layer.kind === 'tile' && !includeSolidTiles && layerNameSet === null && options.isSolid === undefined) {
      continue;
    }

    const { width, height, data } = layer;
    const solidGrid = new Int32Array(width * height);
    let anySolid = false;

    for (let row = 0; row < height; row++) {
      for (let col = 0; col < width; col++) {
        const idx = row * width + col;
        const val = data[idx] ?? 0;
        let isSolidCell = false;

        if (options.isSolid !== undefined) {
          isSolidCell = options.isSolid(val, col, row, layer);
        } else if (layer.kind === 'collision') {
          isSolidCell = val !== 0;
        } else if (val > 0) {
          isSolidCell =
            findTileProperty(map.tilesets, val, solidProperty) === true;
        }

        if (isSolidCell) {
          solidGrid[idx] = mergeByValue ? (val !== 0 ? val : 1) : 1;
          anySolid = true;
        }
      }
    }

    if (!anySolid) {
      continue;
    }

    const consumed = new Uint8Array(width * height);
    const ox = layer.offsetX ?? 0;
    const oy = layer.offsetY ?? 0;
    const layerTileWidth =
      layer.tileWidth !== undefined &&
      Number.isFinite(layer.tileWidth) &&
      layer.tileWidth > 0
        ? layer.tileWidth
        : map.tileWidth;
    const layerTileHeight =
      layer.tileHeight !== undefined &&
      Number.isFinite(layer.tileHeight) &&
      layer.tileHeight > 0
        ? layer.tileHeight
        : map.tileHeight;

    for (let row = 0; row < height; row++) {
      for (let col = 0; col < width; col++) {
        const startIdx = row * width + col;
        const mat = solidGrid[startIdx]!;
        if (mat === 0 || consumed[startIdx] === 1) {
          continue;
        }

        // Expand horizontally as far as matching unconsumed cells continue.
        let cols = 1;
        while (
          col + cols < width &&
          consumed[row * width + (col + cols)] === 0 &&
          solidGrid[row * width + (col + cols)] === mat
        ) {
          cols += 1;
        }

        // Expand vertically while every column in the span matches.
        let rows = 1;
        outer: while (row + rows < height) {
          const checkRowOffset = (row + rows) * width;
          for (let dx = 0; dx < cols; dx++) {
            const checkIdx = checkRowOffset + col + dx;
            if (consumed[checkIdx] === 1 || solidGrid[checkIdx] !== mat) {
              break outer;
            }
          }
          rows += 1;
        }

        // Mark merged region consumed.
        for (let dy = 0; dy < rows; dy++) {
          const rOffset = (row + dy) * width;
          for (let dx = 0; dx < cols; dx++) {
            consumed[rOffset + col + dx] = 1;
          }
        }

        const rx = (ox + col * layerTileWidth) * invScale;
        const ry = (oy + row * layerTileHeight) * invScale;
        const rw = cols * layerTileWidth * invScale;
        const rh = rows * layerTileHeight * invScale;

        rects.push({
          x: rx,
          y: ry,
          width: rw,
          height: rh,
          col,
          row,
          cols,
          rows,
          value: mat,
          box: {
            minX: rx,
            minY: ry,
            maxX: rx + rw,
            maxY: ry + rh,
          },
        });
      }
    }
  }

  return rects;
}

/**
 * Deterministically extracts spawn/entity objects from all matching `'object'`
 * layers in `map`, applying layer offsets cleanly.
 */
export function extractTilemapSpawns(
  map: TilemapData,
  options: ExtractTilemapSpawnsOptions = {},
): readonly TilemapObject[] {
  const layerNames =
    options.layerNames !== undefined ? new Set(options.layerNames) : null;
  const types = options.types !== undefined ? new Set(options.types) : null;
  const visibleOnly = options.visibleOnly ?? true;

  const spawns: TilemapObject[] = [];
  for (let l = 0; l < map.layers.length; l++) {
    const layer = map.layers[l]!;
    if (layer.kind !== 'object') {
      continue;
    }
    if (visibleOnly && !layer.visible) {
      continue;
    }
    if (layerNames !== null && !layerNames.has(layer.name)) {
      continue;
    }
    const ox = layer.offsetX ?? 0;
    const oy = layer.offsetY ?? 0;

    for (let o = 0; o < layer.objects.length; o++) {
      const obj = layer.objects[o]!;
      if (visibleOnly && !obj.visible) {
        continue;
      }
      if (types !== null && !types.has(obj.type)) {
        continue;
      }
      spawns.push(
        ox !== 0 || oy !== 0 ? { ...obj, x: obj.x + ox, y: obj.y + oy } : obj,
      );
    }
  }

  return spawns;
}
