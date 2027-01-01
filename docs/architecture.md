# Brought Engine Architecture

Brought is designed around a clean **3-layer architecture**:
1. **`src/meta/` (OOP LiveOps & Meta Layer)** — traditional TypeScript OOP services (`brought/liveops`) for profiles, inventory, economy, live events, quests, and remote config.
2. **`src/sim/` (Pure Deterministic Ritmo ECS Simulation)** — headless gameplay truth (`brought/core`, `brought/physics2d`/`3d`, `brought/wall/sim`).
3. **`src/view/` & Host (Presentation, Audio, Logging & Save I/O)** — PixiJS v8 + `@pixi/3d` (`brought/render`), `@pixi/sound` (`brought/audio`), structured logging & diagnostic bundles (`brought/logging`), 3-lane crash-safe saving (`brought/save`), and live input drivers (`brought/wall`).

---

## 1. Layering & Single-Package Subpath Topology

Brought ships as a **single publishable ESM package** with tree-shakeable subpath exports instead of a multi-package `workspace:*` monorepo. External game repos install it directly from immutable GitHub Release `.tgz` tarballs (`"brought": "https://github.com/bratyxd/brought/releases/download/v0.2.2/brought-0.2.2.tgz"`, with temporary `"file:../../../../engines/brought"` overrides only when actively developing the engine itself), locking the entire `@typeonce/ritmo*` family to one version (`0.30.0`) with zero duplicate core instances and enforcing runtime boundaries at the import level:

```mermaid
flowchart TD
    subgraph META["src/meta/ — OOP LiveOps &amp; Meta Layer (Host/Client)"]
        MetaCode["Profile, Inventory, Economy, Live Events, Quests, Remote Config"]
        LiveOps["brought/liveops<br/>(LiveOpsHub, LiveOpsSimBridge, FakeLiveOpsClock)"]
        MetaCode --> LiveOps
    end

    subgraph SIM["src/sim/ — Headless Deterministic Simulation (Node + Browser + Worker)"]
        SimCode["Ritmo Schema, Systems, State Machines, Events, SimLogEvent"]
        Core["brought / brought/core<br/>(Ritmo ECS, unified 2D/3D Ops math, Zod 4, Hierarchy, SpatialHash, A*, Tilemaps)"]
        Phys["brought/physics2d &amp; brought/physics3d<br/>(Rapier -compat inline WASM + ECS sync + rewind)"]
        WallSim["brought/wall/sim<br/>(Pure WallSnapshot &amp; scripted timeline)"]
        SimCode --> Core
        SimCode --> Phys
        SimCode --> WallSim
    end

    subgraph VIEW["src/view/ &amp; Host — Presentation, Audio, Logging &amp; Save I/O"]
        ViewCode["RenderSync, Cameras, Viewport, AssetScope, HUD/UI, Audio, Diagnostics"]
        Render["brought/render<br/>(PixiJS v8 + @pixi/3d WebGPU-first, RenderSync, Dual Shaders, Debug Draw)"]
        Audio["brought/audio &amp; brought/audio/procedural<br/>(@pixi/sound mixer, MusicController, Spatial 2D/3D, Procedural SFX)"]
        LogSave["brought/logging &amp; brought/save<br/>(Structured logs, Feedback Bundles, 3-Lane CRC32/BSAV + .bak recovery)"]
        WallHost["brought/wall<br/>(TUIO 1.1 / OSC / WebSocket / Pointer drivers)"]
        ViewCode --> Render
        ViewCode --> Audio
        ViewCode --> LogSave
        ViewCode --> WallHost
        ViewCode -. "reads snapshots &amp; confirmed events" .-> SimCode
    end

    subgraph HOST["Host Shell &amp; Tooling"]
        Web["Standalone Web (dist-web/)<br/>brought/vite (Vite 8 + COOP/COEP + ReplayVitePlugin + Draco)"]
        Desktop["Electron 45 Desktop<br/>brought/electron (Dawn WebGPU, brought://, Rotating Logs, Atomic userData, TUIO)"]
        Test["Two-Tier QA<br/>brought/testing (ritmo-devtools, rollback/migration tests, Playwright WebGPU)"]
    end

    LiveOps -- "prepareRun() frozen RunLaunchContext" --> SimCode
    SimCode -- "Inspector RunOutcome -&gt; commitRunOutcome()" --> LiveOps
    LiveOps --> LogSave
    ViewCode --> Web
    Web --> Desktop
    SimCode --> Test
    MetaCode --> Test
    ViewCode --> Test
```

---

## 2. Strict Boundary Enforcement

### Simulation (`src/sim/`)
- **Zero host dependencies**: `ritmo/keep-simulation-headless` (configured in a flat `.oxlintrc.json` with all 22 `ritmo/*` rules) explicitly blocks `brought/render`, `brought/audio`, `brought/electron`, `brought/logging`, `brought/save`, `brought/liveops`, `pixi.js`, `@pixi/3d`, `@pixi/sound`, `@typeonce/ritmo-render`, DOM globals, timers, `fetch`, `localStorage`, `indexedDB`, and `AudioContext`.
- **`brought/wall/sim` vs `brought/wall`**: `src/sim/` imports pure `WallSnapshot`, `wallToStage`, and `WallSimInput` from `brought/wall/sim` (zero `Date.now`, `setTimeout`, or `WebSocket`), while host/view attaches live TUIO/WebSocket/postMessage/pointer drivers from `brought/wall`.
- **`src/lint.ts` coverage gate**: `ritmo-devtools lint src/lint.ts` walks every module statically imported by the simulation entry and fails if any module escapes the `.oxlintrc.json` simulation override, if any of the 22 rules is missing or `"off"`, if saved schemas lack Standard JSON Schema v1 or a pinned `Snapshot.migrations("<fingerprint>")`, or if duplicate `@typeonce/ritmo` copies exist.
- **Unified Deterministic Building Blocks (`brought/core`)**:
  - `createBroughtClock(hz)` / `createBroughtMultiClock` (`Clock.resource` + `Clock.system` + `Clock.deadline`) plus `ActionBuffer`, `CoyoteWindow`, and `TickTween` replace wall clocks and float countdowns.
  - Unified math: `@typeonce/ritmo-math` (`Vec2`, `Angle`, `Scalar`, `Box2`, `Segment2`, `Collide2`, `FlowField`) paired with Brought's identically styled `Ops`-safe 3D namespaces (`Vec3`, `Quat`, `Box3`, `Sphere`, `Ray3`, `Plane`) and `Ops.*`.
  - Transform hierarchies (`createTransformHierarchy2D/3DSystem`, `createSnapshotPreviousTransform2D/3DSystem`), ephemeral/rewindable `SpatialHash2D/3D`, deterministic A* (`findPathGrid2D`/`findPathGraph`), rewindable `FlowField`, seeded `valueNoise2D/3D`, steering, Zod level spawners, and pure Tiled/LDtk tilemap parsers (`parseTiledMap`/`parseLdtkLevel`).
  - `SimLogEventSchema` lets simulation systems publish deterministic log events without importing `brought/logging`.

### Meta / LiveOps (`src/meta/`)
- Uses traditional TypeScript OOP services (`brought/liveops`: `LiveOpsHub`, `ProfileService`, `InventoryService`, `EconomyService`, `EventScheduleService`, `ProgressionService`, `RemoteConfigService`) completely decoupled from ECS frame loops.
- Crosses the simulation boundary ONLY via `LiveOpsSimBridge`:
  - `prepareRun()` freezes a plain JSON `RunLaunchContext` injected into `Game.Runtime.make` (replays stay bit-identical forever even after live events expire).
  - `commitRunOutcome()` consumes a pure plain `RunOutcome` extracted by a Ritmo `Game.Inspector`, applies rewards idempotently by `runId`, and persists via `brought/save`.
- See [`docs/liveops-meta.md`](liveops-meta.md) for the full design.

### Host & View (`src/view/`, `src/main.ts`)
- Captures player inputs via `@typeonce/ritmo-browser` (`Controls`, `Keyboard`, `Gamepad`, `Pointer`, `Touch`, `InputCapture`) and/or `brought/wall`.
- Mirrors ECS entities into PixiJS 2D and `@pixi/3d` scene nodes via `RenderSync.system` and `RenderSync.interpolate` (exported from `brought/render`, never from `brought/core`).
- Consumes gameplay & log events via `Events.reader` / `Game.System.readEvent` (single-player) or `session.events(desc).confirmed()` (rollback/lockstep netcode — unified via `createHostEventConsumer` and `drainSimLogEvents`).
- Persists settings, snapshots, and LiveOps via `brought/save` ([`docs/save-system.md`](save-system.md)) and records structured diagnostics via `brought/logging` ([`docs/logging-and-diagnostics.md`](logging-and-diagnostics.md)).

---

## 3. Fixed-Step Loop & Smooth Transform Interpolation

Brought decouples deterministic simulation ticks (`targetFps`, default `60` Hz) from variable display refresh rates (60/120/144/240 Hz):

1. `createBroughtRenderer()` initializes PixiJS with `app.ticker` `autoStart: false`, preventing Pixi from racing ahead of Ritmo.
2. `FixedLoop.start({ source, step, maxFrameSeconds: 0.25, maxStepsPerFrame: 5, update, render })` owns the browser/Electron `requestAnimationFrame` cadence.
3. On each fixed simulation step (`update`):
   - Snapshot current transforms into `PreviousTransform` via `createSnapshotPreviousTransform2D/3DSystem` (or inside physics sync) before movement mutates `Transform`.
   - Propagate hierarchies (`createTransformHierarchy2D/3DSystem`) and step deterministic gameplay & Rapier physics systems.
4. On each display frame (`render`, receiving interpolation `alpha ∈ [0, 1]`):
   - Run the render schedule: `RenderSync.system` reconciles spawned/despawned entities and `redrawOn` visual changes; `RenderSync.interpolate` blends `PreviousTransform -> Transform` via `blendTransform2D`/`applyTransform2D` or `blendTransform3D`/`applyTransform3D`.
   - Step `autoUpdate: false` Pixi / `@pixi/3d` actors (`Model3D.player`, `OrbitCamera`, `FPSCamera`, `ParticleSystem3D`, `ParticleEmitter2D`, `AnimatedSprite`, `createMusicController`) explicitly via `createUpdatableScheduler()` / `stepPixi3DUpdatables`.
   - Commit the frame with `renderer.renderFrame()`.

### VSync-On-by-Default Guardrail
- **Keep VSync enabled on Web & Electron**: Browsers and Electron/Chromium enable VSync by default (`requestAnimationFrame` cadence + WebGPU/WebGL compositor swap). Never add `--disable-gpu-vsync` or `--disable-frame-rate-limit` to default Electron Chromium flags (`configureWebGpuForElectron`), and always drive rendering via `requestAnimationFrame` / Ritmo `FixedLoop` — never `setTimeout`/`setInterval` render loops.
- **`targetFps` vs. display refresh rate**: `targetFps` (default `60` Hz) is strictly the fixed deterministic simulation tick rate, while display presentation stays VSync-locked to the monitor's refresh rate (60/120/144/240 Hz) with interpolated transforms (`RenderSync.interpolate`).
- **No fake Web VSync toggle**: Standard browsers cannot disable VSync from JavaScript, so do not expose a fake "VSync Off" toggle in browser/Web settings menus.

---

## 4. Unified 2D + 3D Rendering Pipeline (`brought/render`)

### Canonical Stage Layering
`createBroughtRenderer({ enable3D: true, ... })` executes side-effect `import '@pixi/3d'` before `app.init({ preference: ['webgpu', 'webgl'], ... })`, attaches a `ResizeObserver` when `resizeTo` is an `HTMLElement`, exposes `onResize` / `onContextLost` / `onContextRestored`, and builds a predictable stage tree:

```text
app.stage
├── background2d   (Container)    — 2D backdrops / parallax behind 3D
├── view3d         (View3D)       — optional 3D viewport (toneMapping: 'aces' default)
│   └── view3d.root (Container3D) — OWNED BY PIXI3D (holds view3d.camera — NEVER clear/hide!)
│       ├── view3d.camera         — Camera3D (perspective or orthographic)
│       └── world3d (Container3D) — Safe root for all game lights, props, and ECS 3D entities
├── world2d        (Container)    — 2D gameplay sprites, tilemaps & particles (camera-controlled)
└── hudLayer       (Container)    — 2D HUD/UI ALWAYS mounted AFTER view3d for clean pointer capture
```

### Key Rendering Toolkits Built Into `brought/render`
- **Registries & Picking**: `PixiNodeRegistry`, `BroughtPixiNodeRegistry` (pooling + `onDetach`), `Pixi3DNodeRegistry`, `createEntityPicker` (`WeakMap` node -> `EntityId`), and safe `raycastAll3D`.
- **Cameras & Viewport**: `createCamera2D`, `createViewportScaler` (`fit`/`cover`/`integer`/`expand` + synced `View3D` inset), `createChaseCamera3D` (spring-arm + `camera.resetHistory()` on cuts), `createIsometricCamera3D`, `unprojectPointerToRay3`.
- **Assets (AssetPack-Compatible)**: Thin `createAssetScope` directly over standard `PIXI.Assets` (`init({ manifest })`, `load`, `loadBundle`) adding fail-fast null checks, GPU `PrepareSystem` upload, `geometry.buildBvh()` pre-warming, `AudioService` progress bridging, scoped `Assets.unload`, and `disposeModel3DClonedMaterials` + `normalizeModel3D` + `dissolveModel3D` + `createBoneSocketSync`.
- **Dual-Backend Shaders & Lighting**: `createDualFilter`, `createDualShaderBit`, `createDualPostEffect` compile-time requiring both WGSL (`gpu`) and GLSL (`gl`), built-in dual filters (vignette, hit-flash, pixelate, outline), `createQualityTierController`, and `applyLightingPreset`.
- **Animation, Particles, Worlds & UI**: `createModelAnimator3D` (cross-fading), `createSpriteAnimator2D`, `createParticleEmitter2D`, `createTilemapRenderer2D`, `createHeightfieldMesh3D`, `HudAnchorContainer`/`VStack`/`HStack`/`WorldLabelLayer`, `BitmapText` widgets, `createFocusManager` (keyboard + gamepad + a11y), `createDevOverlay`, `createPhysicsDebugDraw2D/3D`, `createI18n`, `mountFatalErrorOverlay`, `createInputPromptResolver`, and `createAccessibilityController`.

---

## 5. Physics & Audio Integration

### Headless-Safe Physics (`brought/physics2d`, `brought/physics3d`)
- Built on `@dimforge/rapier2d-compat` and `@dimforge/rapier3d-compat` (`0.21.0`) with inline base64 WASM.
- Full ECS integration: `createPhysics2D/3DFragment` (Zod `RigidBody`, `Collider`, `Velocity`, typed collision/sensor/contact-force events), `defineCollisionLayers` (typed 32-bit `InteractionGroups`), 5-pass `createPhysics2D/3DSyncSystems` (`eachById` + `.lagged()` checks), leak-free `createRewindablePhysics2D/3D` (frees replaced WASM worlds and restores handle maps/controllers), `rebuildPhysicsWorld2D/3D` (post-`Snapshot.restore`), deterministic raycasts/overlaps/character controllers, and `createHeightfieldCollider3D`.
- *Cross-architecture rollback note*: standard npm Rapier builds do not compile Rust's `enhanced-determinism` feature; gate cross-platform rollback titles with `Verify.acrossEngines`.

### Event-Driven Audio (`brought/audio`, `brought/audio/procedural`, `brought/core`)
- Simulation emits typed audio trigger events; host/view plays them via `AudioService`:
  - Single-player: `Game.System.readEvent(...)` or `Events.reader`.
  - Netcode (`@typeonce/ritmo-netcode`): `session.events(desc).confirmed()` (or `createHostEventConsumer`) — `Game.System.readEvent` is compile-time disallowed inside `session.render(...)`.
- `createBroughtAudioService` supports 6 buses (`master`, `music`, `sfx`, `ui`, `ambient`, `voice`), channel pause/DSP filters, sound sprites, unlock API + pre-unlock one-shot drop policy, polyphony/cooldown caps, mix persistence, `createMusicController` (equal-power crossfading, intro->loop, bus ducking), `createSpatialAudio2D/3D` (`PannerNode` HRTF + legacy stereo fallback), and upgraded `createProceduralSfx` (noise + Biquad filters + ADSR + 12 presets; standalone Node-safe subpath at `brought/audio/procedural`).
- Headless tests inject `createNoopAudioService()`, `createRecordingAudioService()`, or `createNoopProceduralSfx()` without touching DOM.

---

## 6. Two-Tier Testing & Verification Strategy

1. **Tier 1 — Headless Deterministic Simulation, Save & LiveOps (`vitest` in Node)**:
   - Runs `src/sim/`, `src/meta/`, `brought/core`, `brought/physics2d`/`3d`, `brought/save`, `brought/logging`, and `brought/liveops` at thousands of ticks per second with zero browser/GPU overhead.
   - `brought/testing` provides `stepFixedTicks`, `verifyDeterminism` (with `Desync.compare` + `Determinism.check` culprit tracing), `assertDeterministicRun`, `assertSnapshotRoundTrip`, `assertRollbackDeterminism` (`Netcode.syncTest`), `assertSaveMigrations`, `createRecordingAudioService`, `createMemorySaveStore`, `createNoopLogger`, and full `@typeonce/ritmo-devtools` re-exports (`Session`, `Invariant`, `Fuzz`, `Replay`, `Desync`, `Determinism`, `Verify`).
2. **Tier 2 — Real Browser WebGPU/WebGL2 Visual QA (`@vitest/browser-playwright` / Playwright)**:
   - Configured via `BROUGHT_WEBGPU_CHROMIUM_ARGS` and `createBroughtBrowserTestOptions` (`800×600`, `isolate: false`, `--enable-gpu`, `--enable-unsafe-webgpu`, SwiftShader fallback on CI).
   - Explicitly asserts `app.renderer.name` on both `'webgpu'` and `'webgl'` so silent backend fallback never masks regressions.
