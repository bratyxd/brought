import {
  Geometry3D,
  Material3D,
  Mesh3D,
  type BaseMaterial3D,
} from '@pixi/3d';
import type { HeightfieldData } from '../shared/types';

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
      `[brought/render3d] HeightfieldData.rows must be an integer >= 2 (got ${rows}).`,
    );
  }
  if (!Number.isInteger(cols) || cols < 2) {
    throw new Error(
      `[brought/render3d] HeightfieldData.cols must be an integer >= 2 (got ${cols}).`,
    );
  }
  const expectedCount = rows * cols;
  if (heights.length !== expectedCount) {
    throw new Error(
      `[brought/render3d] HeightfieldData.heights length (${heights.length}) must equal rows * cols (${expectedCount}).`,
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
    options.colorAt !== undefined
      ? new Float32Array(expectedCount * 4)
      : undefined;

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
