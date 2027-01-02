import { defineConfig } from 'tsdown';

export default defineConfig([
  // 1. Universal / Browser ESM library subpaths (tree-shakeable, zero Node assumptions)
  {
    name: 'brought-esm',
    entry: {
      index: 'src/index.ts',
      'core/index': 'src/core/index.ts',
      'render/index': 'src/render/index.ts',
      'render3d/index': 'src/render3d/index.ts',
      'physics2d/index': 'src/physics2d/index.ts',
      'physics3d/index': 'src/physics3d/index.ts',
      'audio/index': 'src/audio/index.ts',
      'audio/procedural': 'src/audio/procedural.ts',
      'logging/index': 'src/logging/index.ts',
      'save/index': 'src/save/index.ts',
      'steam/index': 'src/steam/index.ts',
      'wall/index': 'src/wall/index.ts',
      'wall/sim': 'src/wall/sim.ts',
    },
    format: 'esm',
    platform: 'neutral',
    target: 'es2024',
    outDir: 'dist',
    fixedExtension: false,
    hash: 'content',
    dts: true,
    sourcemap: true,
    clean: true,
  },
  // 2. Node.js tooling & host ESM subpaths
  {
    name: 'brought-node',
    entry: {
      'electron/index': 'src/electron/index.ts',
      'electron/tuio': 'src/electron/tuio.ts',
      'vite/index': 'src/vite/index.ts',
      'testing/index': 'src/testing/index.ts',
    },
    format: 'esm',
    platform: 'node',
    target: 'node22.19',
    outDir: 'dist',
    fixedExtension: false,
    hash: 'content',
    dts: true,
    sourcemap: true,
    clean: false,
  },
  // 3. Self-contained Electron main process entry (`electron`, `steamworks.js`, and `node:*` external)
  {
    name: 'brought-electron-main',
    entry: {
      'electron/main': 'src/electron/main.ts',
    },
    format: 'esm',
    platform: 'node',
    target: 'node22.19',
    outDir: 'dist',
    fixedExtension: false,
    hash: 'content',
    dts: true,
    sourcemap: true,
    clean: false,
    deps: {
      neverBundle: ['electron', 'steamworks.js'],
    },
  },
  // 4. Self-contained Electron sandboxed preload (CJS required for sandbox: true reliability)
  {
    name: 'brought-electron-preload',
    entry: {
      'electron/preload': 'src/electron/preload.ts',
    },
    format: 'cjs',
    platform: 'node',
    target: 'node22.19',
    outDir: 'dist',
    fixedExtension: false,
    hash: 'content',
    dts: true,
    sourcemap: true,
    clean: false,
    deps: {
      neverBundle: ['electron'],
    },
    checks: {
      legacyCjs: false,
    },
  },
  // 5. CLI binary (`brought`) with Node.js shebang banner
  {
    name: 'brought-cli',
    entry: {
      'cli/index': 'src/cli/index.ts',
    },
    format: 'esm',
    platform: 'node',
    target: 'node22.19',
    outDir: 'dist',
    fixedExtension: false,
    hash: 'content',
    dts: false,
    sourcemap: true,
    clean: false,
    banner: {
      js: '#!/usr/bin/env node',
    },
  },
]);
