# Brought Engine Architecture

Brought is designed around a **lean 2-layer architecture** optimized for **Steam (Electron-wrapped Vite web builds)** and **standalone Web** from a single codebase:

1. **`src/sim/` (Pure Deterministic Ritmo ECS Simulation)** — headless gameplay truth (`brought/core`, optional `brought/physics2d`/`brought/physics3d`).
2. **`src/view/` & Host (`src/main.ts`)** — 2D PixiJS v8 presentation (`brought/render`, zero `@pixi/3d`), opt-in 3D (`brought/render3d`), `@pixi/sound` audio (`brought/audio`), Gamepad + Keyboard input, Steam integration (`brought/steam`), and optional structured logging (`brought/logging`) & crash-safe saving (`brought/save`).

---

## 1. Layering & Single-Package Subpath Topology

Brought ships as a **single publishable ESM package** with tree-shakeable subpath exports and optional `peerDependencies` (`@pixi/3d`, `@dimforge/rapier2d-compat`, `@dimforge/rapier3d-compat`, `steamworks.js`). External game repos resolve the latest release dynamically via `https://github.com/bratyxd/brought/releases/latest/download/release.json` or `gh release view --repo bratyxd/brought --json tagName,assets` and pin its immutable GitHub Release `.tgz` tarball (e.g. `"brought": "https://github.com/bratyxd/brought/releases/download/v0.3.0/brought-0.3.0.tgz"`), locking the entire `@typeonce/ritmo*` family to `0.30.0` with zero duplicate core instances and enforcing runtime boundaries at the import level:

```mermaid
flowchart TD
    subgraph SIM["src/sim/ — Headless Deterministic Simulation (Node + Browser + Worker)"]
        SimCode["Ritmo Schema, Systems, State Machines, Events, SimLogEvent"]
        Core["brought / brought/core (Ritmo ECS, unified 2D/3D Ops math, Zod 4, Hierarchy, SpatialHash, A*, Tilemaps)"]
        Phys["brought/physics2d & brought/physics3d (Optional Rapier -compat inline WASM + ECS sync + rewind)"]
        SimCode --> Core
        SimCode --> Phys
    end

    subgraph VIEW["src/view/ & Host — Presentation, Audio, Steam & Opt-In I/O"]
        ViewCode["RenderSync, Cameras, Viewport, AssetScope, HUD/UI, Input (Gamepad + Keyboard), Lifecycle"]
        Render2D["brought/render (Pure 2D PixiJS v8 WebGPU-first — 0 B @pixi/3d, Steam Deck glyphs)"]
        Render3D["brought/render3d (Opt-in @pixi/3d View3D, Dual 3D Shaders, Draco, PhysicsDebug3D)"]
        Audio["brought/audio & brought/audio/procedural (@pixi/sound mixer, MusicController, Spatial 2D/3D, Procedural SFX)"]
        Steam["brought/steam (SteamService, Steam Cloud SaveStore, MockSteamBridge — Web no-op fallback)"]
        OptIO["Opt-in: brought/logging & brought/save (Structured logs, Feedback Bundles, 3-Lane CRC32/BSAV + .bak)"]
        ViewCode --> Render2D
        ViewCode --> Render3D
        ViewCode --> Audio
        ViewCode --> Steam
        ViewCode --> OptIO
        Steam --> OptIO
        ViewCode -. "reads snapshots & confirmed events" .-> SimCode
    end

    subgraph HOST["Host Shell & Tooling"]
        Web["Standalone Web (dist-web/) — brought/vite (Vite 8 + COOP/COEP + ReplayVitePlugin)"]
        Desktop["Steam / Electron 45 Desktop — brought/electron (Dawn WebGPU, Steamworks, GameScope, brought://)"]
        Test["Two-Tier QA — brought/testing (ritmo-devtools, rollback/migration tests, Playwright WebGPU)"]
    end

    ViewCode --> Web
    Web --> Desktop
    SimCode --> Test
    ViewCode --> Test
```

---

## 2. Strict Boundary Enforcement

### Simulation (`src/sim/`)
- **Zero host dependencies**: `ritmo/keep-simulation-headless` (configured in a flat `.oxlintrc.json` with all 22 `ritmo/*` rules) explicitly blocks all 10 non-sim packages:
  `["brought/render", "brought/render3d", "brought/audio", "brought/steam", "brought/electron", "brought/logging", "brought/save", "pixi.js", "@pixi/3d", "@pixi/sound"]`,
  plus `@typeonce/ritmo-render`, DOM globals, timers, `fetch`, `localStorage`, `indexedDB`, and `AudioContext`.
- **`src/lint.ts` coverage gate**: `ritmo-devtools lint src/lint.ts` walks every module statically imported by the simulation entry and fails if any module escapes the `.oxlintrc.json` simulation override, if any of the 22 rules is missing or `"off"`, if saved schemas lack Standard JSON Schema v1 or a pinned `Snapshot.migrations("<fingerprint>")`, or if duplicate `@typeonce/ritmo` copies exist.
- **Unified Deterministic Building Blocks (`brought/core`)**:
  - `createBroughtClock(hz)` / `createBroughtMultiClock` (`Clock.resource` + `Clock.system` + `Clock.deadline`) plus `ActionBuffer`, `CoyoteWindow`, and `TickTween` replace wall clocks and float countdowns.
  - Unified math: `@typeonce/ritmo-math` (`Vec2`, `Angle`, `Scalar`, `Box2`, `Segment2`, `Collide2`, `FlowField`) paired with Brought's identically styled `Ops`-safe 3D namespaces (`Vec3`, `Quat`, `Box3`, `Sphere`, `Ray3`, `Plane`) and `Ops.*`.
  - Transform hierarchies (`createTransformHierarchy2D/3DSystem`, `createSnapshotPreviousTransform2D/3DSystem`), ephemeral/rewindable `SpatialHash2D/3D`, deterministic A* (`findPathGrid2D`/`findPathGraph`), rewindable `FlowField`, seeded `valueNoise2D/3D`, steering, Zod level spawners, and pure Tiled/LDtk tilemap parsers (`parseTiledMap`/`parseLdtkLevel`).
  - `SimLogEventSchema` lets simulation systems publish deterministic log events without importing `brought/logging`.

### Host & View (`src/view/`, `src/main.ts`)
- Captures **both Gamepad and Keyboard** inputs by default via `@typeonce/ritmo-browser` (`Controls`, `Keyboard`, `Gamepad`, `Pointer`, `Touch`, `InputCapture`), and resolves controller prompts (including `'steamdeck'` / `STEAMDECK_GLYPHS`) via `createInputPromptResolver`.
- Hooks `visibilitychange` and `pagehide` alongside `beforeunload` to cleanly pause audio/simulation and flush any pending saves on Steam Overlay/Alt-Tab, Electron close, and Web tab switching.
- Mirrors ECS entities into PixiJS 2D (`brought/render`) and optional `@pixi/3d` (`brought/render3d`) scene nodes via `RenderSync.system` and `RenderSync.interpolate`.
- Consumes gameplay & log events via `Events.reader` / `Game.System.readEvent` (single-player) or `session.events(desc).confirmed()` (rollback/lockstep netcode — unified via `createHostEventConsumer` and `drainSimLogEvents`).
- Connects to Steamworks/Steam Cloud via `brought/steam` (graceful no-op on Web/offline) and optionally wires `brought/save` ([`docs/save-system.md`](save-system.md)) and `brought/logging` ([`docs/logging-and-diagnostics.md`](logging-and-diagnostics.md)) when needed.

---

## 3. Fixed-Step Loop & Smooth Transform Interpolation

Brought decouples deterministic simulation ticks (`targetFps`, default `60` Hz) from variable display refresh rates (60/90/120/144/240 Hz, including Steam Deck OLED 90 Hz):

1. `createBroughtRenderer()` / `createBroughtRenderer3D()` initializes PixiJS with `app.ticker` `autoStart: false`, preventing Pixi from racing ahead of Ritmo.
2. `FixedLoop.start({ source, step, maxFrameSeconds: 0.25, maxStepsPerFrame: 5, update, render })` owns the browser/Electron `requestAnimationFrame` cadence.
3. On each fixed simulation step (`update`):
   - Snapshot current transforms into `PreviousTransform` via `createSnapshotPreviousTransform2D/3DSystem` (or inside physics sync) before movement mutates `Transform`.
   - Propagate hierarchies (`createTransformHierarchy2D/3DSystem`) and step deterministic gameplay & optional Rapier physics systems.
4. On each display frame (`render`, receiving interpolation `alpha ∈ [0, 1]`):
   - Run the render schedule: `RenderSync.system` reconciles spawned/despawned entities and `redrawOn` visual changes; `RenderSync.interpolate` blends `PreviousTransform -> Transform` via `blendTransform2D`/`applyTransform2D` or `blendTransform3D`/`applyTransform3D`.
   - Step `autoUpdate: false` actors (`AnimatedSprite`, `ParticleEmitter2D`, `createMusicController`, and in 3D: `Model3D.player`, `OrbitCamera`, `FPSCamera`, `ParticleSystem3D`) explicitly via `createUpdatableScheduler()` / `stepPixi3DUpdatables`.
   - Commit the frame with `renderer.renderFrame()`.

### VSync-On-by-Default Guardrail
- **Keep VSync enabled on Web & Electron**: Never add `--disable-gpu-vsync` or `--disable-frame-rate-limit` to default Electron Chromium flags (`configureWebGpuForElectron`), and always drive rendering via `requestAnimationFrame` / Ritmo `FixedLoop` — never `setTimeout`/`setInterval` render loops.
- **`targetFps` vs. display refresh rate**: `targetFps` (default `60` Hz) sets the fixed simulation tick rate while display presentation stays VSync-locked to the monitor's refresh rate with interpolated transforms (`RenderSync.interpolate`).
- **No fake Web VSync toggle**: Standard browsers cannot disable VSync from JavaScript, so do not expose a fake "VSync Off" toggle in browser/Web settings menus.

---

## 4. Lean 2D Rendering (`brought/render`) + Opt-In 3D (`brought/render3d`)

Because Steam builds wrap the Vite web bundle in Electron, keeping `@pixi/3d` completely out of `brought/render` gives **both** 2D Steam games and 2D Web games faster boot times and smaller bundles (0 B of `@pixi/3d`!).

### Pure 2D Stage (`brought/render` — Default)
`createBroughtRenderer(options?: BroughtRenderer2DOptions)` initializes PixiJS v8 (`preference: ['webgpu', 'webgl']`), attaches a `ResizeObserver` when `resizeTo` is an `HTMLElement`, exposes `onResize` / `onContextLost` / `onContextRestored`, and builds:

```text
app.stage
├── background2d   (Container) — 2D backdrops / parallax
├── world2d        (Container) — 2D gameplay sprites, tilemaps & particles (camera-controlled)
└── hudLayer       (Container) — 2D HUD/UI (pointer-interactive top layer)
```

Built into `brought/render`:
- **Registries & Picking**: `PixiNodeRegistry`, `BroughtPixiNodeRegistry` (pooling + `onDetach`), `createEntityPicker` (`WeakMap` node -> `EntityId`).
- **Camera, Viewport & Assets**: `createCamera2D`, `createViewportScaler` (`fit`/`cover`/`integer`/`expand`), thin AssetPack-compatible `createAssetScope` over `PIXI.Assets`.
- **Dual-Backend Shaders & 2D Toolkits**: `createDualFilter` (requires both WGSL `gpu` and GLSL `gl`), built-in dual filters (vignette, hit-flash, pixelate, outline), `createQualityTierController`, `createSpriteAnimator2D`, `createParticleEmitter2D`, `createTilemapRenderer2D`, `HudAnchorContainer`/`VStack`/`HStack`/`WorldLabelLayer`, `BitmapText` widgets, `createFocusManager`, `createDevOverlay`, `createPhysicsDebugDraw2D`, `createI18n`, `mountFatalErrorOverlay`, `createInputPromptResolver` (with `'steamdeck'` / `STEAMDECK_GLYPHS`), and `createAccessibilityController`.

### Opt-In 3D / 2.5D Stage (`brought/render3d` — Requires `@pixi/3d` Peer)
Importing `brought/render3d` executes side-effect `import '@pixi/3d'` before `app.init()`. `createBroughtRenderer3D(options?: BroughtRenderer3DOptions)` mounts `View3D` (`toneMapping: 'aces'` default) between `background2d` and `world2d`, plus `world3d` inside `view3d.root`:

```text
app.stage
├── background2d   (Container)    — 2D backdrops / parallax behind 3D
├── view3d         (View3D)       — 3D viewport (toneMapping: 'aces' default)
│   └── view3d.root (Container3D) — OWNED BY PIXI3D (holds view3d.camera — NEVER clear/hide!)
│       ├── view3d.camera         — Camera3D (perspective or orthographic)
│       └── world3d (Container3D) — Safe root for all game lights, props, and ECS 3D entities
├── world2d        (Container)    — 2D overlays/particles over 3D
└── hudLayer       (Container)    — 2D HUD/UI ALWAYS mounted AFTER view3d for clean pointer capture
```

Built into `brought/render3d`: `PIXI3D`, `PIXI3DExtras`, `Pixi3DNodeRegistry`, `blendTransform3D`/`applyTransform3D`, `stepPixi3DUpdatables`, `raycastAll3D`, `unprojectPointerToRay3`, `createChaseCamera3D`, `createIsometricCamera3D`, `createDualShaderBit`/`createDualPostEffect`, `applyLightingPreset`, `createModelAnimator3D`, `dissolveModel3D`, `normalizeModel3D`, `createBoneSocketSync`, `disposeModel3DClonedMaterials`, `createAssetScope3D` (`buildBvh()` pre-warming + `Model3D` cleanup), `resolveDracoDecoderUrl`, `createHeightfieldMesh3D`, and `createPhysicsDebugDraw3D`.

---

## 5. Optional Physics, Audio & Steam Integration

### Opt-In Headless Physics (`brought/physics2d`, `brought/physics3d`)
- Built on optional peer `@dimforge/rapier2d-compat` and `@dimforge/rapier3d-compat` (`>=0.21.0`) with inline base64 WASM.
- Full ECS integration: `createPhysics2D/3DFragment`, `defineCollisionLayers` (typed 32-bit `InteractionGroups`), 5-pass `createPhysics2D/3DSyncSystems`, leak-free `createRewindablePhysics2D/3D`, `rebuildPhysicsWorld2D/3D`, deterministic raycasts/overlaps/character controllers, and `createHeightfieldCollider3D`.
- *Cross-architecture rollback note*: standard npm Rapier builds do not enable Rust's `enhanced-determinism` feature; gate cross-platform rollback titles with `Verify.acrossEngines`.

### Event-Driven Audio (`brought/audio`, `brought/audio/procedural`, `brought/core`)
- Simulation emits typed audio trigger events; host/view plays them via `AudioService` (`Game.System.readEvent` / `Events.reader` in single-player, or `session.events(desc).confirmed()` / `createHostEventConsumer` under netcode).
- `createBroughtAudioService` supports 6 buses (`master`, `music`, `sfx`, `ui`, `ambient`, `voice`), channel pause/DSP filters, sound sprites, unlock API + pre-unlock one-shot drop policy, polyphony/cooldown caps, mix persistence, `createMusicController` (equal-power crossfading, intro->loop, ducking), `createSpatialAudio2D/3D`, and `createProceduralSfx` (also available standalone/Node-safe at `brought/audio/procedural`).
- Headless tests inject `createNoopAudioService()`, `createRecordingAudioService()`, or `createNoopProceduralSfx()`.

### Universal Steam Integration (`brought/steam`, `brought/electron`)
- `createSteamService()` reads `getSteamBridge()` (`window.broughtDesktop.steam`) and gracefully degrades to safe no-ops on Web or non-Steam desktop launches.
- Covers achievements, integer stats + `storeStats()`, rich presence, Steam Deck detection & gamepad OSK (`showGamepadTextInput`), and Steam Cloud saves via `createSteamCloudSaveStore` (plugs directly into `brought/save` with local fallback). See [`docs/electron-webgpu.md`](electron-webgpu.md).

---

## 6. Two-Tier Testing & Verification Strategy

1. **Tier 1 — Headless Deterministic Simulation, Save & Steam Tests (`vitest` in Node)**:
   - Runs `src/sim/`, `brought/core`, optional `brought/physics2d`/`3d`, `brought/steam` (`createMockSteamBridge`), and opt-in `brought/save` / `brought/logging` at thousands of ticks per second with zero browser/GPU overhead.
   - `brought/testing` provides `stepFixedTicks`, `verifyDeterminism` (`Desync.compare` + `Determinism.check`), `assertDeterministicRun`, `assertSnapshotRoundTrip`, `assertRollbackDeterminism` (`Netcode.syncTest`), `assertSaveMigrations`, `createRecordingAudioService`, `createMemorySaveStore`, `createNoopLogger`, and `@typeonce/ritmo-devtools` re-exports (`Session`, `Invariant`, `Fuzz`, `Replay`, `Desync`, `Determinism`, `Verify`).
2. **Tier 2 — Real Browser WebGPU/WebGL2 Visual QA (`@vitest/browser-playwright` / Playwright)**:
   - Configured via `BROUGHT_WEBGPU_CHROMIUM_ARGS` and `createBroughtBrowserTestOptions` (`800×600`, `isolate: false`, `--enable-gpu`, `--enable-unsafe-webgpu`, SwiftShader fallback on CI).
   - Explicitly asserts `app.renderer.name` on both `'webgpu'` and `'webgl'` so silent backend fallback never masks regressions.
