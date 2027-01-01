# Brought Engine Architecture

Brought is designed around one structural invariant: **your game's rules live in a pure, deterministic, headless Ritmo ECS simulation (`src/sim/`), while PixiJS v8 / `@pixi/3d` / `@pixi/sound` / Electron live strictly in the presentation and host layer (`src/view/`).**

---

## 1. Layering & Single-Package Subpath Topology

Brought ships as a **single publishable ESM package** with tree-shakeable subpath exports instead of a multi-package `workspace:*` monorepo. This gives external game repos zero-friction local linking (`"brought": "file:../../../engines/brought"`), locks the entire `@typeonce/ritmo*` family to one version (`0.30.0`) with zero duplicate core instances, and enforces runtime boundaries at the import level:

```mermaid
flowchart TD
    subgraph SIM["src/sim/ — Headless Deterministic Simulation (Node + Browser + Worker)"]
        SimCode["Ritmo Schema, Systems, State Machines, Events"]
        Core["brought / brought/core<br/>(@typeonce/ritmo, ritmo-math, zod codec, Clock, Ops, Random)"]
        Phys["brought/physics2d &amp; brought/physics3d<br/>(@dimforge/rapier*-compat inline WASM)"]
        SimCode --> Core
        SimCode --> Phys
    end

    subgraph VIEW["src/view/ — Client Presentation &amp; Input (Browser + Electron Renderer)"]
        ViewCode["RenderSync Systems, Cameras, HUD, Audio Listeners, InputCapture"]
        Render["brought/render<br/>(PixiJS v8 + @pixi/3d WebGPU-first, PixiNodeRegistry, Pixi3DNodeRegistry)"]
        Audio["brought/audio<br/>(@pixi/sound AudioService + createProceduralSfx)"]
        ViewCode --> Render
        ViewCode --> Audio
        ViewCode -. "reads plain snapshots &amp; events" .-> SimCode
    end

    subgraph HOST["Host Shell &amp; Build Tooling"]
        Web["Standalone Web (dist-web/)<br/>brought/vite (Vite 8)"]
        Desktop["Electron 45 Desktop<br/>brought/electron (Dawn WebGPU, brought://, Borderless + F11)"]
        Test["Two-Tier QA<br/>brought/testing (Vitest headless + Playwright WebGPU)"]
    end

    ViewCode --> Web
    Web --> Desktop
    SimCode --> Test
    ViewCode --> Test
```

---

## 2. Strict Simulation vs. View Split

### Simulation (`src/sim/`)
- **Zero host dependencies**: `ritmo/keep-simulation-headless` (configured in a flat `.oxlintrc.json` with all 22 `ritmo/*` rules) explicitly blocks `brought/render`, `brought/audio`, `brought/electron`, `pixi.js`, `@pixi/3d`, `@pixi/sound`, DOM globals, timers, `fetch`, `localStorage`, and `AudioContext`.
- **`src/lint.ts` coverage gate**: `ritmo-devtools lint src/lint.ts` walks every module statically imported by the simulation entry and fails if any module escapes the `.oxlintrc.json` simulation override, if any of the 22 rules is missing, if saved schemas lack Standard JSON Schema v1 or a pinned `Snapshot.migrations("<fingerprint>")`, or if duplicate `@typeonce/ritmo` copies exist.
- **Deterministic building blocks**:
  - `createBroughtClock(hz)` (`Clock.resource` + `Clock.system` + `Clock.deadline` / `Clock.reached`) replaces wall clocks and float countdowns.
  - `Ops` (`@typeonce/ritmo`) and `@typeonce/ritmo-math` replace engine-dependent `Math.*` transcendentals and `**`.
  - `Random.draw(resources.rng)` replaces `Math.random()` and saves/rewinds cleanly with snapshots.
  - `codec()` and prebuilt Zod 4 schemas (`vec2Schema`, `vec3Schema`, `quatSchema`, `transform2DSchema`, `transform3DSchema`, `deadlineSchema`, `entityHandleSchema`, `randomStateSchema`) guarantee round-trip JSON serialization and Standard JSON Schema v1 fingerprinting.
- **Debug guard**: Pass `Debug.enable({ hostClock })` only in `import.meta.env.DEV` or headless tests (`HostClock.test()`). Production runtimes carry zero debug overhead.

### Host & View (`src/view/`)
- Captures player inputs via `@typeonce/ritmo-browser` (`Keyboard`, `Gamepad`, `Pointer`, `Touch`, merged via `Controls` and fed through `InputCapture` using `InputCapture.SourceOf<...>`).
- Mirrors ECS entities into PixiJS 2D and `@pixi/3d` scene nodes via `RenderSync.system` and `RenderSync.interpolate`.
- Consumes gameplay events via `Events.reader(runtime, ...)` (or `session.events(...)` under netcode) to trigger audio, VFX, and camera feedback without touching saved world state.

---

## 3. Fixed-Step Loop & Smooth Transform Interpolation

Brought decouples deterministic simulation ticks (`targetFps`, default `60` Hz) from variable display refresh rates (60/120/144/240 Hz):

1. `createBroughtRenderer()` initializes PixiJS with `app.ticker` `autoStart: false`, preventing Pixi from racing ahead of Ritmo.
2. `FixedLoop.start({ source, step, maxFrameSeconds: 0.25, maxStepsPerFrame: 5, update, render })` owns the browser/Electron `requestAnimationFrame` cadence.
3. On each fixed simulation step (`update`):
   - Snapshot current transforms into `PreviousTransform` before movement systems mutate `Transform` (provided out of the box by `createTransform2DFragment` and `createTransform3DFragment`).
   - Step deterministic gameplay & Rapier physics systems.
4. On each display frame (`render`, receiving interpolation `alpha ∈ [0, 1]`):
   - Run the render schedule: `RenderSync.system` reconciles spawned/despawned entities and `redrawOn` visual changes; `RenderSync.interpolate` blends `PreviousTransform -> Transform`.
   - For **2D**, `RenderSync.interpolate` blends `{ x, y }` automatically (supply a custom `blend` when also interpolating rotation/scale).
   - For **3D**, `RenderSync.interpolate` compile-time enforces a `blend` callback for fields beyond `{ x, y }` — pass `blendTransform3D(from, to, alpha)` (linearly interpolates `position` & `scale`, performs shortest-path quaternion slerp via `quatSlerp`) and apply via `applyTransform3D(node, blended)` (writes `position`, `quaternion`, `scale` consistently — never mixing Euler `rotation`).
   - Step any `autoUpdate: false` `@pixi/3d` / Pixi actors (`Model3D.player`, `OrbitCamera`, `FPSCamera`, `ParticleSystem3D`, `AnimatedSprite`) via `stepPixi3DUpdatables(updatables, dtSeconds)`.
   - Commit the frame with `renderer.renderFrame()`.

### VSync-On-by-Default Guardrail
- **Keep VSync enabled on Web & Electron**: Browsers and Electron/Chromium enable VSync by default (`requestAnimationFrame` cadence + WebGPU/WebGL compositor swap). Never add `--disable-gpu-vsync` or `--disable-frame-rate-limit` to default Electron Chromium flags (`configureWebGpuForElectron`), and always drive rendering via `requestAnimationFrame` / Ritmo `FixedLoop` — never `setTimeout`/`setInterval` render loops.
- **`targetFps` vs. display refresh rate**: `targetFps` (default `60` Hz) is strictly the fixed deterministic simulation tick rate, while display presentation stays VSync-locked to the monitor's refresh rate (60/120/144/240 Hz) with interpolated transforms (`RenderSync.interpolate`).
- **No fake Web VSync toggle**: Standard browsers cannot disable VSync from JavaScript, so do not expose a fake "VSync Off" toggle in browser/Web settings menus.

---

## 4. Unified 2D + 3D Rendering Pipeline (`brought/render`)

### Canonical Stage Layering
`createBroughtRenderer({ enable3D: true, ... })` automatically executes side-effect `import '@pixi/3d'` before `app.init({ preference: ['webgpu', 'webgl'], ... })` and builds a predictable stage tree:

```text
app.stage
├── background2d   (Container)    — 2D backdrops / sky gradients behind 3D
├── view3d         (View3D)       — optional 3D viewport (toneMapping: 'aces' default)
│   └── view3d.root (Container3D) — OWNED BY PIXI3D (holds view3d.camera — NEVER clear/hide!)
│       ├── view3d.camera         — Camera3D (perspective or orthographic)
│       └── world3d (Container3D) — Safe root for all game lights, props, and ECS 3D entities
├── world2d        (Container)    — 2D gameplay sprites & effects
└── hudLayer       (Container)    — 2D HUD/UI ALWAYS mounted AFTER view3d for clean pointer capture
```

Why this layout matters:
- **Camera safety**: Clearing or hiding `view3d.root` throws in `@pixi/3d` because `view3d.root` holds `view3d.camera`. Mounting all 3D entities inside `world3d` makes level resets and scene swaps completely safe.
- **Pointer ordering**: A full-screen `View3D` captures pointer hit-testing over its rectangle; placing `hudLayer` after `view3d` guarantees 2D buttons and menus receive clicks cleanly above the 3D scene.

### `PixiNodeRegistry` (2D) vs `Pixi3DNodeRegistry` (3D)
- **One registry per `RenderSync.system`**: On `lagged()` or `Snapshot.restore()`, `RenderSync` removes every node in its registry whose entity is not in that system's query. Sharing one registry between two `RenderSync.system` instances causes them to delete each other's nodes.
- **2D (`PixiNodeRegistry.make(world2d)`)**: Structural Pixi v8 adapter from `@typeonce/ritmo-pixi`. Use `Container` for hierarchical parent entities (`Sprite`, `Graphics`, `Text` are strict leaves in Pixi v8).
- **3D (`Pixi3DNodeRegistry.make(world3d, { onDetach? })`)**: Built directly on `NodeRegistry.make<Container3D>({ attach, attachChild, detach })` from `@typeonce/ritmo-render`:
  - `attach`: adds root 3D entity nodes to `world3d` (never touches `view3d.camera`).
  - `attachChild`: maps `Descriptor.Hierarchy` parent-child links directly to `Container3D.addChild`.
  - `detach`: calls `node.removeFromParent()` and safely disposes with `destroy({ children: true })` (leaving shared `Geometry3D`, `Material3D`, `Scene3DSource`, and textures intact), or delegates to a custom `onDetach` callback for pooled objects.
- **Zero node churn**: Put only node-identity data (model/mesh/prefab id) in `RenderSync`'s `renderable` component, and put mutable display properties (tint, visibility, health bar fill, animation state) in `redrawOn` components.

### GPU Batching & Offline Asset Rules
- **3D Instancing**: Separate `Mesh3D` nodes sharing geometry, material type, and texture sources auto-instance past 16 instances. For 10,000+ rigid instances, use `BatchedMesh3D` with explicit `setPassesAt(i, RenderPassBit.OPAQUE | RenderPassBit.SHADOW)` and pooling via `setVisibleAt(i, false)`.
- **2D & Billboard Batching**: Pack sprites and `Sprite3D` frames into shared spritesheets so frames render in a single draw call; use `BitmapText` for per-frame changing HUD counters (`Text` re-renders and re-uploads a canvas texture on every change).
- **Offline Draco Decoders**: `@pixi/3d` defaults Draco WASM decoding to Google's CDN. Pass `dracoDecoderPath: { jsUrl, wasmUrl }` to `createBroughtRenderer()` (calls `setDracoDecoderPath(...)`) so Electron desktop and offline Web builds load Draco glTF/GLB assets strictly locally.
- **Cross-Backend Shaders**: Any custom 2D `Filter` or `@pixi/3d` `ShaderBit` MUST supply both WGSL (`gpu`) and GLSL (`gl`) programs.

---

## 5. Physics & Audio Integration

### Headless-Safe Physics (`brought/physics2d`, `brought/physics3d`)
- Built on `@dimforge/rapier2d-compat` and `@dimforge/rapier3d-compat` (`0.21.0`), which inline their WASM binary as base64. No `vite-plugin-wasm` is required, and physics runs identically in Node Vitest, Vite dev, standalone Web, and Electron ASAR.
- Call idempotent `await initPhysics2D()` / `await initPhysics3D()` once before constructing worlds (`createWorld2D(gravity?)` / `createWorld3D(gravity?)`).
- For multiplayer rollback or strict replay verification, run `ritmo-devtools scan src/sim/index.ts` and wrap stateful physics handles in `Checkpoint.rewindable` (or rebuild body state deterministically from ECS components).

### Event-Driven Audio (`brought/audio` + `brought/core`)
- Simulation code NEVER calls audio APIs directly — it emits typed gameplay events (e.g., `Hit`, `Jump`, `Pickup`).
- View/host systems read those events and call an injected `AudioService` (`Descriptor.Service<AudioService>()`):
  - **Node / Headless Tests**: inject `createNoopAudioService()` from `brought/core` (`isHeadless: true`).
  - **Browser / Electron**: inject `createBroughtAudioService()` from `brought/audio` (backed by `@pixi/sound@6.2.0` with `master`, `music`, `sfx`, `ui`, `ambient`, and `voice` buses) and/or `createProceduralSfx()` for zero-asset Web Audio synthesized tones.
- Never import `brought/audio` or `@pixi/sound` in Node tests or `src/sim/` (`@pixi/sound` accesses `document` at import time).

---

## 6. Two-Tier Testing & Verification Strategy

1. **Tier 1 — Headless Deterministic Simulation (`vitest` in Node)**:
   - Runs `src/sim/` + `brought/core` + `brought/physics2d`/`3d` + `createNoopAudioService()` at thousands of ticks per second with zero browser/GPU overhead.
   - Use `brought/testing` (`verifyDeterminism`, `assertSnapshotRoundTrip`, `stepFixedTicks`, `assertDeterministicRun`) with scripted inputs alongside `@typeonce/ritmo-devtools` (`Session`, `Invariant`, `Determinism.check`, `Replay`, `Verify.acrossEngines`) whenever adding/changing mechanics, refactoring, or fixing simulation bugs to catch regressions immediately without a browser or GPU.
2. **Tier 2 — Real Browser WebGPU/WebGL2 Visual QA (`@vitest/browser-playwright` / Playwright)**:
   - Configure via `BROUGHT_WEBGPU_CHROMIUM_ARGS` and `createBroughtBrowserTestOptions` from `brought/testing`:
     - Chromium args: `--enable-gpu`, `--enable-unsafe-webgpu` (plus `--headless=new` and `--enable-unsafe-swiftshader` on GPU-less CI).
     - Fixed `viewport: { width: 800, height: 600 }` (prevents iframe CSS scaling 1 px drift) and `isolate: false` (prevents Chromium GPU process churn).
     - Assert `expect(renderer.backend).toBe(expected)` on both `'webgpu'` and `'webgl'` so silent backend fallback never masks shader or pipeline regressions.
