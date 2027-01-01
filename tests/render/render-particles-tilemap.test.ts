import { describe, expect, it } from 'vitest';
import {
  Container,
  Texture,
  createHeightfieldMesh3D,
  createParticleEmitter2D,
  createTilemapRenderer2D,
  type HeightfieldData,
  type TilemapData,
} from '../../src/render/index';
import { initPhysics3D } from '../../src/physics3d/index';

describe('createParticleEmitter2D', () => {
  it('pools particles, steps physics/over-life curves explicitly, recycles slots, and preserves shared texture on dispose', () => {
    const sharedTex = Texture.WHITE;
    const emitter = createParticleEmitter2D({
      texture: sharedTex,
      maxParticles: 16,
      position: { x: 100, y: 200 },
      lifetime: 0.5,
      speed: 100,
      angle: 0,
      gravity: { x: 0, y: 200 },
      scaleStart: 2,
      scaleEnd: 0,
      alphaStart: 1,
      alphaEnd: 0,
      colorStart: 0xff0000,
      colorEnd: 0x0000ff,
      rate: 0,
    });

    expect(emitter.container.boundsArea).toBeDefined();
    expect(emitter.container.particleChildren).toHaveLength(16);
    expect(emitter.activeCount).toBe(0);

    expect(emitter.burst(20)).toBe(16);
    expect(emitter.activeCount).toBe(16);

    emitter.update(0.25); // halfway through lifetime
    const p0 = emitter.container.particleChildren[0]!;
    expect(p0.x).toBeGreaterThan(100);
    expect(p0.y).toBeGreaterThan(200);
    expect(p0.alpha).toBeCloseTo(0.5, 2);
    expect(p0.scaleX).toBeCloseTo(1, 2);

    // Expire all particles and confirm slots recycle cleanly.
    emitter.update(0.3);
    expect(emitter.activeCount).toBe(0);
    expect(emitter.burst(4)).toBe(4);
    expect(emitter.activeCount).toBe(4);

    emitter.dispose();
    expect(emitter.container.destroyed).toBe(true);
    expect(sharedTex.destroyed).toBe(false);
    expect(sharedTex.source.destroyed).toBe(false);
  });
});

describe('createTilemapRenderer2D', () => {
  it('renders chunked layers, culls chunks by viewport rect, updates single tiles, and preserves atlas source on dispose', () => {
    const atlas = Texture.WHITE;
    // 4x2 tile map with chunkSize=2 -> up to 2 chunks horizontally (x: 0..32 and 32..64).
    const map: TilemapData = {
      width: 4,
      height: 2,
      tileWidth: 16,
      tileHeight: 16,
      tilesets: [
        {
          name: 'terrain',
          firstGid: 1,
          tileWidth: 16,
          tileHeight: 16,
          tileCount: 4,
          columns: 2,
        },
      ],
      layers: [
        {
          kind: 'tile',
          id: 1,
          name: 'ground',
          width: 4,
          height: 2,
          data: [1, 2, 0, 1, 0, 0, 2, 0],
          visible: true,
          opacity: 1,
        },
        {
          kind: 'object',
          id: 2,
          name: 'spawns',
          objects: [],
          visible: true,
          opacity: 1,
        },
      ],
    };

    const parent = new Container();
    const renderer = createTilemapRenderer2D({
      map,
      tilesetTextures: { terrain: atlas },
      chunkSize: 2,
      parent,
    });

    expect(renderer.getStats()).toEqual({
      tileLayers: 1,
      totalChunks: 2,
      visibleChunks: 2,
    });

    // Viewport covering only left chunk (x: 0..20) culls right chunk (x: 32..64).
    const visibleLeft = renderer.updateCulling({
      x: 0,
      y: 0,
      width: 20,
      height: 32,
    });
    expect(visibleLeft).toBe(1);
    expect(renderer.getStats().visibleChunks).toBe(1);

    // Viewport far away culls all chunks.
    expect(
      renderer.updateCulling({ x: 500, y: 500, width: 100, height: 100 }),
    ).toBe(0);

    // Dynamic tile edit updates chunk cleanly.
    expect(renderer.setTile('ground', 0, 0, 2)).toBe(true);
    expect(renderer.setTile('ground', 99, 0, 1)).toBe(false);

    renderer.dispose();
    expect(atlas.destroyed).toBe(false);
    expect(atlas.source.destroyed).toBe(false);
  });
});

describe('createHeightfieldMesh3D', () => {
  it('builds indexed Geometry3D with upward normals matching Rapier 3D heightfield surface orientation', async () => {
    const data: HeightfieldData = {
      rows: 3, // Z axis: 3 samples -> 2 cells
      cols: 4, // X axis: 4 samples -> 3 cells
      // Row-major: heights[row * cols + col]
      heights: [
        10, 12, 14, 30,
        15, 18, 22, 35,
        20, 25, 32, 40,
      ],
      scale: { x: 10, y: 1, z: 20 },
    };

    const built = createHeightfieldMesh3D(data, {
      buildBvh: true,
    });

    expect(built.mesh.castShadow).toBe(false);
    expect(built.mesh.receiveShadow).toBe(true);
    expect(built.positions.length).toBe(3 * 4 * 3);
    expect(built.indices.length).toBe(2 * 3 * 6);

    // All computed vertex normals must point upward (+Y) and be unit length.
    for (let v = 0; v < 12; v++) {
      const nx = built.normals[v * 3]!;
      const ny = built.normals[v * 3 + 1]!;
      const nz = built.normals[v * 3 + 2]!;
      expect(ny).toBeGreaterThan(0);
      expect(Math.hypot(nx, ny, nz)).toBeCloseTo(1, 5);
    }

    // Verify 1:1 geometric parity against real Rapier 3D heightfield collider!
    const RAPIER = await initPhysics3D();
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    const nrows = data.rows - 1;
    const ncols = data.cols - 1;
    // Rapier takes column-major Float32Array[col * rows + row].
    const rapierHeights = new Float32Array(data.rows * data.cols);
    for (let row = 0; row < data.rows; row++) {
      for (let col = 0; col < data.cols; col++) {
        rapierHeights[col * data.rows + row] = data.heights[row * data.cols + col]!;
      }
    }
    const body = world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
    world.createCollider(
      RAPIER.ColliderDesc.heightfield(nrows, ncols, rapierHeights, data.scale),
      body,
    );
    world.step();

    for (const [x, z] of [
      [-4.95, -9.95],
      [-4.95, 9.95],
      [4.95, -9.95],
      [4.95, 9.95],
      [0, 0],
    ] as const) {
      const meshY = built.sampleHeight(x, z);
      expect(meshY).not.toBeNull();
      const ray = new RAPIER.Ray({ x, y: 100, z }, { x: 0, y: -1, z: 0 });
      const hit = world.castRay(ray, 200, true);
      expect(hit).not.toBeNull();
      const rapierY = 100 - hit!.timeOfImpact;
      expect(meshY!).toBeCloseTo(rapierY, 1);
    }

    expect(built.sampleHeight(999, 0)).toBeNull();
    expect(() =>
      createHeightfieldMesh3D({
        rows: 1,
        cols: 2,
        heights: [0, 0],
        scale: { x: 1, y: 1, z: 1 },
      }),
    ).toThrow(/rows/i);

    built.mesh.destroy({ children: true, geometry: true, material: true });
  });
});
