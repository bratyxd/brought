# Brought — AI Agent Guide

> **Scope**: Authoritative instructions for AI coding agents **building games on Brought (v0.2.2)** and **maintaining the Brought engine itself**. Follow every rule below without exception.

---

## How to Get / Install Brought

1. **Default (Recommended — All Brought Games & CI)**:
   - Pin the latest immutable GitHub Release `.tgz` tarball URL in `package.json`:
     ```json
     "brought": "https://github.com/bratyxd/brought/releases/download/v0.2.2/brought-0.2.2.tgz"
     ```
   - Check the latest published release tag anytime via `gh release view --repo bratyxd/brought --json tagName` or [github.com/bratyxd/brought/releases](https://github.com/bratyxd/brought/releases).
   - Scaffold new projects with `brought create <dir>` — it defaults `--engine` to this GitHub Release `.tgz` URL automatically.
   - **Zero local `engines/brought` clone or side-by-side CI checkout required**: exact versions are pinned in `pnpm-lock.yaml`, and pnpm caches and hardlinks the unpacked tarball from its global store.
2. **Local Engine Development Override Only**:
   - Pass `--engine "file:../../../../engines/brought"` (or add a temporary `pnpm.overrides` entry) **ONLY** when actively modifying the Brought engine itself.
   - Always switch back to the pinned GitHub Release `.tgz` tarball URL once the engine change is tagged and released.

---

## 1. Mandatory Reading Order (Before Writing Code)

Whenever you start work in a Brought game (or touch engine integration code), **read the version-locked upstream docs and skills first** — never guess Ritmo, PixiJS v8, `@pixi/3d`, or `@pixi/sound` APIs from memory:

1. **Brought Skill**: [`skills/brought/SKILL.md`](skills/brought/SKILL.md) (in games: `.agents/skills/brought/SKILL.md`)
2. **Official Ritmo Setup & Core Skill**:
   - `node_modules/@typeonce/ritmo/SETUP.md`
   - `node_modules/@typeonce/ritmo/skills/ritmo/SKILL.md` (and open the matching playbook in `playbooks/*.md` + `references/zod.md` before coding; check `node_modules/@typeonce/*/src` JSDoc for exact signatures)
   - Additional Ritmo skills as applicable: `ritmo-prototype`, `ritmo-onboarding`, `ritmo-polish`, `ritmo-pixel-art`, `ritmo-sounds`, `ritmo-music`, `ritmo-fx`
3. **Official PixiJS v8 Skill**: `node_modules/pixi.js/skills/pixijs/SKILL.md` (+ topic files in `references/`)
4. **Official PixiJS 3D Skill** (required for any 3D / 2.5D work): `node_modules/@pixi/3d/skills/pixijs-3d/SKILL.md` (+ topic files in `references/`)
5. **Official PixiJS Sound Skill** (required for any audio work): `node_modules/@pixi/sound/skills/pixijs-sound/SKILL.md` (+ topic files in `references/`)

In game projects, run `pnpm exec brought sync-skills` to ensure all **12 skills** are linked (NTFS junction on Windows / symlink on POSIX) into `.agents/skills/` (or `.claude/skills/`). **Never copy skill folders** — `ritmo-devtools lint` and `brought doctor` flag copied or missing links.

---

## 2. Non-Negotiable ECS & Simulation Rules (`src/sim/`)

Every game built on Brought MUST follow the strict 3-layer boundary (`src/meta/` OOP LiveOps -> `src/sim/` pure deterministic Ritmo ECS <- `src/view/` PixiJS/Audio/Host):

- **100% Headless `src/sim/`**:
  - NEVER import `brought/render`, `brought/audio`, `brought/electron`, `brought/logging`, `brought/save`, `brought/liveops`, `brought/wall` (host drivers), `pixi.js`, `@pixi/3d`, `@pixi/sound`, `@typeonce/ritmo-render`, `@typeonce/ritmo-pixi`, DOM globals (`window`, `document`, `navigator`), `AudioContext`, `fetch`, `localStorage`, or `indexedDB` inside `src/sim/`.
  - `brought`, `brought/core`, `brought/physics2d`, `brought/physics3d`, and `brought/wall/sim` are guaranteed 100% headless-safe and deterministic. (For interactive-wall games, import `WallSnapshot` / `wallToStage` / `WallSimInput` from `brought/wall/sim` inside `src/sim/`, and attach live TUIO/WebSocket/pointer drivers from `brought/wall` strictly in host/view code.)
- **Deterministic Primitives Only**:
  - Time: fixed-step `Clock` (`createBroughtClock(hz)` / `createBroughtMultiClock` / `Clock.deadline` / `Clock.reached` / `Clock.elapsed`, plus `ActionBuffer` / `CoyoteWindow` / `TickTween` in `brought/core`). NEVER use `Date.now()`, `performance.now()`, `setTimeout`, or float countdown timers (`timer -= dt`).
  - Unified Math: use `@typeonce/ritmo-math` (`Vec2`, `Angle`, `Scalar`, `Box2`, `Segment2`, `Collide2`, `FlowField`) + Brought's matching `Ops`-safe 3D namespaces (`Vec3`, `Quat`, `Box3`, `Sphere`, `Ray3`, `Plane`) and Ritmo `Ops` (`Ops.sin`, `Ops.pow`, ...) from `brought` / `brought/core`. NEVER call non-deterministic `Math.sin`/`cos`/`atan2`/`pow`/`hypot` or `a ** b` in `src/sim/`.
  - Randomness: `Random.draw(resources.rng)` (and `valueNoise2D`/`valueNoise3D` seeded helpers). NEVER call `Math.random()` or `crypto`.
  - No `Infinity`/`NaN` in simulation data, no `Intl`/`localeCompare`/`toLocale*`, no mutable module-level state inside systems, no mutating objects/arrays after writing them to the world.
  - Queries & Streams: use `queries.x.each()` (or `eachById()` for order-sensitive loops) inside `Game.System` — NEVER `Query.rows()` in systems. Always check `.lagged()` before reading `.all()` on `removed`/`despawned` streams. Always handle `Result.ok` on `runtime.tick`, `Snapshot.*`, `checkpoints.rewind`, and netcode session methods.
  - States: use `Descriptor.EntityState` and `Machine.make` with explicit `transitions` — NEVER spread previous state with a new `_tag`.
- **Zod 4 + Ritmo Schemas**:
  - Name the bound schema interface (`export interface GameSchema extends SchemaOf {}`) so compiler diagnostics stay concise.
  - Use `codec()` from `brought/core` for any `z.codec` transformed value, and reuse prebuilt wire-safe schemas (`vec2Schema`, `vec3Schema`, `quatSchema`, `unitQuatSchema`, `transform2DSchema`, `transform3DSchema`, `deadlineSchema`, `entityHandleSchema`, `randomStateSchema`, `springSchema`, `box2Schema`, `box3Schema`, `sphereSchema`, `ray3Schema`, `planeSchema`, `SimLogEventSchema`) + `createTransform2DFragment` / `createTransform3DFragment` / `createSnapshotPreviousTransform*System` / `createTransformHierarchy*System`.
  - Pin saved schema fingerprints with `Snapshot.migrations("<fingerprint>")`.
- **Flat `.oxlintrc.json` with All 22 `ritmo/*` Rules**:
  - NEVER use `"extends"` in a game's `.oxlintrc.json` (disables `ritmo-devtools lint` simulation-coverage checking).
  - Enable all **10 global rules** (`handle-runtime-result`, `prefix-descriptor-and-system-names`, `no-duplicate-name`, `no-state-spread`, `no-kept-query-values`, `no-batch-count-as-entity-count`, `no-row-index-past-count`, `no-runtime-call-in-system`, `no-object-values-on-input-snapshot`, `use-keyboard-for-game-keys`) and all **12 simulation override rules** over `src/sim/**` (`use-clock-for-time`, `use-random-for-randomness`, `use-ops-for-math`, `keep-simulation-headless` with `packages: ["brought/render", "brought/audio", "brought/electron", "brought/logging", "brought/save", "brought/liveops", "pixi.js", "@pixi/3d", "@pixi/sound"]`, `no-infinity-in-simulation-data`, `no-float-timers`, `no-brand-cast`, `no-locale-in-simulation`, `no-module-state-in-simulation`, `no-mutate-after-write`, `no-rows-in-system`, `check-stream-lagged`). Note: `"brought/wall"` is intentionally omitted from `packages` because `@typeonce/oxlint-plugin-ritmo` matches entries by subpath prefix (`entry + "/"`) and would falsely block sim-safe `"brought/wall/sim"`; still NEVER import `"brought/wall"` (host drivers) in `src/sim/`.
- **Headless Simulation Regression Tests (Write on Every Mechanic, Refactor & Bug Fix)**:
  - Because `src/sim/` and `src/view/` are strictly split with zero browser, DOM, or GPU dependencies, **always write or update headless Vitest simulation tests under `tests/` whenever adding/changing gameplay mechanics, refactoring simulation systems, or fixing simulation bugs**.
  - Use `brought/testing` (`verifyDeterminism`, `assertSnapshotRoundTrip`, `assertRollbackDeterminism`, `assertSaveMigrations`, `stepFixedTicks`, `assertDeterministicRun`, `createRecordingAudioService`, `createMemorySaveStore`, `createNoopLogger`, plus re-exported `@typeonce/ritmo-devtools` `Session`/`Invariant`/`Fuzz`/`Replay`/`Desync`/`Determinism`/`Verify`) with scripted inputs to catch gameplay, physics, save/restore, and determinism regressions immediately in Node without needing a browser or GPU.
- **TypeScript & Version Parity**:
  - `tsconfig.json`: `"strict": true`, `"noErrorTruncation": false` (**NEVER** set `noErrorTruncation: true`), `"moduleResolution": "bundler"`, `"lib": ["ESNext"]`, `"types": ["@types/web", "node"]` (avoids TS 6/7 `"dom"` vs `@webgpu/types` conflicts).
  - Keep ALL `@typeonce/ritmo*`, `@typeonce/ritmo-tools`, and `@typeonce/oxlint-plugin-ritmo` packages locked to the exact same version (`0.30.0`) with zero duplicate installs.
  - Pass `debug: Debug.enable({ hostClock })` ONLY in dev (`import.meta.env.DEV`) and headless tests — never in production builds.

---

## 3. Non-Negotiable Rendering, 2D & 3D Rules (`src/view/`)

- **WebGPU Top Priority (Never `'canvas'`)**:
  - Always initialize via `createBroughtRenderer()` (defaults to `preference: ['webgpu', 'webgl']`, or `['webgpu']` when `requireWebGpu: true`). `'canvas'` is strictly forbidden.
  - On Electron desktop, WebGPU is always enabled via `configureWebGpuForElectron` + secure `brought://`. Set `webgpuRequiredOnDesktop: true` to fail fast if desktop unexpectedly falls back to WebGL2.
  - Every custom 2D `Filter` and `@pixi/3d` `ShaderBit` / `PostEffect` MUST provide **both** `gpu` (WGSL) and `gl` (GLSL) programs so neither WebGPU nor WebGL2 fallback silently drops effects — use `createDualFilter`, `createDualShaderBit`, and `createDualPostEffect` from `brought/render`.
  - Wire `mountFatalErrorOverlay` (zero-WebGL pure-DOM fallback) for unrecoverable GPU bootstrap failures or corrupt-save recovery.
- **Import `@pixi/3d` Before `app.init()`**: `brought/render` performs side-effect `import '@pixi/3d'` at module load. If importing Pixi directly, `@pixi/3d` MUST be imported before `Application.init()` or `View3D` silently renders nothing.
- **NEVER Clear or Hide `view3d.root`**: `view3d.root` owns `view3d.camera` (clearing or hiding it throws). Mount ALL game 3D objects inside `renderer.world3d` (a child `Container3D` under `view3d.root`).
- **Standard Pixi `Assets` / AssetPack + Thin `createAssetScope`**:
  - Use standard PixiJS `Assets` (`Assets.init({ manifest })`, `Assets.load`, `Assets.loadBundle` — 100% compatible with Pixi AssetPack manifests) wrapped in Brought's thin `createAssetScope` lifecycle helper for fail-fast null guards, GPU `PrepareSystem` upload, `geometry.buildBvh()` pre-warming, optional `AudioService` progress bridging, scoped `Assets.unload`, and cloned `Model3D` material cleanup (`disposeModel3DClonedMaterials`).
- **2D/3D ECS Sync (`PixiNodeRegistry` / `Pixi3DNodeRegistry` + Interpolation)**:
  - Give **each `RenderSync.system` its own `NodeRegistry` service** (`PixiNodeRegistry` / `BroughtPixiNodeRegistry` for 2D, `Pixi3DNodeRegistry` for 3D) — never share one registry across multiple `RenderSync` systems.
  - Interpolate 2D transforms with `blendTransform2D` / `applyTransform2D` and 3D transforms with `blendTransform3D` / `applyTransform3D` (`position` + `quaternion` + `scale`). NEVER mix Euler `rotation` writes with `quaternion` writes on the same node.
  - Keep `renderable` to node-identity data (model/mesh/prefab id) and put per-frame visual changes (tint, visibility, anim state) in `redrawOn` so nodes are not destroyed and recreated every frame.
- **Explicit Frame Stepping (`autoUpdate: false`)**:
  - `createBroughtRenderer` disables `app.ticker` auto-start (`autoStart: false`) so Ritmo's `FixedLoop` owns simulation and render cadence.
  - Pass `autoUpdate: false` to `Model3D` (`player`), `OrbitCamera`, `FPSCamera`, `ParticleSystem3D`, `ParticleEmitter2D`, and `AnimatedSprite` so they never race on `Ticker.shared`. Step them explicitly via `createUpdatableScheduler()` / `stepPixi3DUpdatables(updatables, dtSeconds)` before `renderer.renderFrame()`.
- **VSync On by Default (Web & Electron)**:
  - Keep VSync enabled by default on both Web and Electron: NEVER add `--disable-gpu-vsync` or `--disable-frame-rate-limit` to default Electron Chromium flags (`configureWebGpuForElectron`), and always drive rendering via `requestAnimationFrame` / Ritmo `FixedLoop` — NEVER `setTimeout`/`setInterval` render loops.
  - `targetFps` (default `60` Hz) sets the fixed deterministic simulation tick rate only; display presentation remains VSync-locked to the monitor's refresh rate with interpolated transforms (`RenderSync.interpolate`).
  - Do NOT expose a fake "VSync Off" toggle in browser/Web settings menus (standard browsers cannot disable VSync from JavaScript).
- **2D Camera, Responsive Viewport & HUD Discipline**:
  - Use `createCamera2D` + `createViewportScaler` (and `createChaseCamera3D` / `createIsometricCamera3D` for 3D) instead of ad-hoc stage scaling.
  - Keep canonical stage layering: `background2d` -> `view3d` -> `world2d` -> `hudLayer`. **Always mount 2D HUD *after* `View3D`** so interactive HUD receives pointer clicks above full-screen 3D views.
  - Use **`BitmapText`** (never `Text`) for per-frame dynamic HUD counters (score, timer, FPS), `HudAnchorContainer`/`VStack`/`HStack` + `createFocusManager` for responsive keyboard/gamepad accessible UI, and `createDevOverlay`/`createPhysicsDebugDraw2D/3D` for dev diagnostics.
  - Only `Container` accepts children in PixiJS v8 (`Sprite`, `Graphics`, `Text` are strict leaves). Set `eventMode = 'static'` on interactive controls and `eventMode = 'none'` on passive overlays.
- **Desktop Bridge Multi-Display & Cursor Controls (`window.broughtDesktop`)**:
  - Guard desktop-only controls behind `isDesktopRuntime()` / `getDesktopBridge()` (`brought/core`). Use `setCursorVisible(visible)` (race-free serialized in main via `createCursorVisibilityController`), `getDisplays()` (includes `displayFrequency`), and `moveToDisplay(selector)` for wall/kiosk display management.
- **Offline Draco & Safe Teardown**:
  - Self-host Draco 1.5.7 decoders in `public/draco/` (run `pnpm exec brought draco` / `brought draco --check`) and pass `dracoDecoderPath` to `createBroughtRenderer` (Brought automatically resolves relative paths against `document.baseURI` via `resolveDracoDecoderUrl` so inline blob workers work on both Electron `brought://` and itch.io/GitHub Pages subpath hosts). Never rely on Google CDN at runtime.
  - Destroy scene subtrees with `destroy({ children: true })` — NEVER `destroy(true)` on nodes using shared textures, geometries, or `Material3D`s. Unload cached files via `await Assets.unload(key)`.
  - Default `View3D` `toneMapping` to `'aces'` whenever using lights, HDR environments, or `BloomEffect` (`createBroughtRenderer` does this by default). Disable `castShadow` on floors and sky domes.

---

## 4. Physics & Audio Rules

- **Physics (`brought/physics2d`, `brought/physics3d`)**:
  - Always use Brought's `-compat` wrappers (`@dimforge/rapier2d-compat` / `@dimforge/rapier3d-compat`, inline WASM) via `await initPhysics2D()` / `await initPhysics3D()`. Never install non-compat Rapier packages (they break `.wasm` resolution under Electron ASAR / Vitest).
  - Prefer Brought's ECS physics plugins (`createPhysics2DFragment`/`3DFragment`, `createPhysics2D/3DSyncSystems`, `defineCollisionLayers`, `createRewindablePhysics2D/3D`, `rebuildPhysicsWorld2D/3D`, `raycastEntity2D/3D`, `moveCharacter2D/3D`, `createHeightfieldCollider3D`) over hand-rolled handle maps.
  - Keep physics stepping inside fixed ticks; run `brought scan` on sim entries. For rollback netcode, wrap physics via `createRewindablePhysics2D/3D` (frees replaced WASM worlds to prevent leaks) and verify cross-engine determinism with `Verify.acrossEngines` (standard npm Rapier builds do not enable Rust's `enhanced-determinism` feature).
- **Audio (`brought/audio`, `brought/audio/procedural`, `brought/core`)**:
  - Define an `AudioService` descriptor (`Descriptor.Service<AudioService>()('Game/Audio')`). Emit sound trigger events from `src/sim/` (`Game.System.writeEvent(...)`).
  - **Single-player vs. Netcode Event Reading**: In single-player games, play audio in `src/view/` render/host systems via `Game.System.readEvent(...)` or host-side `Events.reader(runtime, desc)`. Under `@typeonce/ritmo-netcode` (`Netcode.rollback` / `lockstep`), `ValidateNoEventReads` **compile-time rejects** `Game.System.readEvent` inside `session.render(...)` — always consume confirmed events via `session.events(desc).confirmed()` (or use `createHostEventConsumer` from `brought/core`, which abstracts both cleanly so rolled-back ticks never double-trigger audio!).
  - Pass `createNoopAudioService()` / `createRecordingAudioService()` / `createNoopProceduralSfx()` (`brought/core` or `brought/testing`) in Node headless tests and `createBroughtAudioService()` / `createMusicController()` / `createSpatialAudio2D/3D()` / `createProceduralSfx()` (`brought/audio`) strictly in browser/Electron view code. **NEVER import `@pixi/sound` or `brought/audio` in Node tests or `src/sim/`** (throws `document is not defined`; `brought/audio/procedural` is Node-safe if testing pure Web Audio procedural synthesis).
  - Remember `@pixi/sound` auto-pauses on window blur (`disableAutoPause: true` to override) and recycles `IMediaInstance` handles on end.

---

## 5. Mandatory Unified Logging, Saving & LiveOps Rules (For All Games)

Every production game built on Brought MUST use Brought's built-in Logging, Saving, and (when applicable) LiveOps subsystems rather than ad-hoc `console.log`, raw `localStorage`, or mixing meta state into `src/sim/`:

### A. Unified Structured Logging & Diagnostic Feedback Bundles (`brought/logging`)
- **Always use `createBroughtLogger`** in host/view/meta code (`src/main.ts`, `src/view/`, `src/meta/`) wired with `createConsoleSink`, `createDesktopIpcSink` (writes to Bring-style FIFO 10,000-line `userData/logs/engine.log` + 2,000-line `crash.log` on Electron), and `installGlobalErrorCapture(logger)`.
- **Selective high-signal discipline**: NEVER spam per-frame/per-tick hot loops at `info` or higher (use `trace`/`debug` with lazy `() => data` thunks so filtered calls allocate nothing). ALWAYS log key lifecycle milestones (boot, backend resolved, save loaded/recovered, level transition, network connect/disconnect, fatal/error faults).
- **Simulation logging boundary**: `src/sim/` NEVER imports `brought/logging`. Emit deterministic `SimLogEvent`s (`SimLogEventSchema` from `brought/core`) via `Game.System.writeEvent(...)` and drain them in host/view via `drainSimLogEvents(source, logger)` (automatically reads `.confirmed()` under netcode so rolled-back ticks never double-log).
- **Player-Feedback Troubleshooting**: Wire `exportDiagnosticBundle` + `formatDiagnosticSummaryText` + `saveDiagnosticBundleToDesktop` / `downloadDiagnosticBundleInBrowser` into an in-game "Report Bug / Copy Diagnostics" flow so player bug reports include privacy-redacted logs (tokens/emails/OS usernames automatically stripped), renderer/WebGPU info, save recovery stats, LiveOps summary, and simulation checksum.
- **Shutdown order**: Stop the game loop, audio, renderer, and LiveOps services **before** calling `logger.dispose()` so final shutdown logs flush cleanly.

### B. Unified 3-Lane Crash-Safe Saving (`brought/save`)
- **NEVER write game saves directly to raw `localStorage`**. Always initialize `createAutoSaveStore` (auto-selects Electron `userData` atomic storage -> IndexedDB -> LocalStorage -> Memory) + `createUnifiedSaveSystem` / `createGameSaveCoordinator`:
  - **Lane A (`raw`)**: Human-editable JSON for settings/preferences/keybinds (`settings.json`), still protected by `.bak` backup rotation.
  - **Lane B (`envelope`)**: CRC32-verified, compressed (`gzip`/`deflate`) `SaveSlotEnvelope` inside a `BSAV` container for player profiles, progression, and Ritmo `Snapshot.save` / `Snapshot.restore` + `Snapshot.migrations` slots.
  - **Lane C (`chunked`)**: Binary `BSAV` with versioned 16-byte `SaveChunkWriter`/`SaveChunkReader` headers for large worlds or SoA dumps (unknown chunks skipped safely, bounds-checked corruption detection).
- **Automatic `.bak` recovery**: On missing or corrupt primary saves (or CRC32 mismatch), `brought/save` automatically recovers from `.bak`, logs a `warn`, sets `loadedFromBackup: true`, and increments `totalBackupRecoveries` (reported in diagnostic bundles). Surface `corrupted` states gracefully rather than silently treating them as `not_found`.
- **Headless testing**: Inject `createMemoryBackupStore()` (`brought/save`) or `createMemorySaveStore()` (`brought/testing`) in Vitest suites and verify save migrations with `assertSaveMigrations`.

### C. OOP LiveOps & Meta Layer (`brought/liveops`, `src/meta/`)
- Keep LiveOps/meta features (player profile, XP/levels, unlocks, inventory/loadouts, safe-integer minor-unit currencies/economy, time-bounded recurring live events, daily/weekly quests, achievements, battle-pass tracks, and offline-first Zod-validated remote config/feature flags) in **`src/meta/`** using traditional OOP services (`createLiveOpsHub` / `LiveOpsHub`) **ABOVE** deterministic `src/sim/`.
- **Strict one-way boundary (`LiveOpsSimBridge`)**:
  - `src/sim/` NEVER imports `brought/liveops` or `src/meta/`.
  - Before a gameplay run, call `hub.simBridge.prepareRun(...)` to emit a deeply frozen, Zod-validated plain JSON `RunLaunchContext` (seed, loadout, event modifiers, flags, unlocks — zero clocks/services) and pass it into `Game.Runtime.make` as a resource so replays remain bit-identical forever even after live events expire.
  - After a run, extract a pure plain `RunOutcome` via a Ritmo `Game.Inspector` and pass it to `hub.simBridge.commitRunOutcome(outcome)` (idempotent by `runId`, atomic cross-service rollback on failure, auto-persisted via `brought/save`).
- **Deterministic meta tests**: Always inject `FakeLiveOpsClock` in `tests/` to test UTC daily/weekly quest rollovers, event windows (`upcoming -> active -> grace -> ended`), idempotency, and persistence cleanly with zero wall-clock flakiness.

---

## 6. Mandatory Verification Loop

No task is complete until the full verification pipeline passes cleanly:

1. **Static + Headless Simulation Check**:
   ```sh
   pnpm run check
   ```
   In every Brought game, `pnpm run check` MUST execute all four gates:
   - `tsc --noEmit` (zero TypeScript errors)
   - `oxlint --type-aware` (zero lint errors across all 22 `ritmo/*` rules)
   - `ritmo-devtools lint src/lint.ts` (zero schedule, schema fingerprint, coverage, or version-parity errors)
   - `vitest run` (fast headless Node simulation, save, and LiveOps tests under `tests/` using `brought/testing` + `FakeLiveOpsClock` — written/updated for every mechanic change, refactor, or bug fix)
2. **Environment & Skill Link Audit**:
   ```sh
   pnpm exec brought doctor
   ```
3. **Browser WebGPU Visual Check** (for rendering/UI/3D changes):
   - Run `@vitest/browser-playwright` or Playwright tests using `BROUGHT_WEBGPU_CHROMIUM_ARGS` and `createBroughtBrowserTestOptions` from `brought/testing` (`--enable-gpu`, `--enable-unsafe-webgpu`, `viewport: { width: 800, height: 600 }`, `isolate: false`, plus `--headless=new` + `--enable-unsafe-swiftshader` on GPU-less CI).
   - Explicitly assert `app.renderer.name` matches the expected backend (`'webgpu'` / `'webgl'`) so silent fallback never masks GPU regressions.
4. **Electron Desktop Smoke Check** (for desktop/Electron changes):
   - Launch with `BROUGHT_SMOKE_MS=3000` (or `pnpm exec brought dev --desktop --smoke 3000`) and verify `[BROUGHT_SMOKE]` reports `ok: true`, `isSecureContext: true`, `hasNavigatorGpu: true`, `hasWebGpuAdapter: true`, `hasBroughtDesktop: true`, `canvasCount >= 1`, and `errors: []`.

### Git & Worktree Workflow for Game Development

1. **Initialize Git Immediately**: Run `git init` immediately when starting a new standalone game (or work inside the target games repo) before making gameplay changes.
2. **Small Milestone Commits**: Make small, meaningful, milestone commits as you progress after each passing `pnpm run check` (e.g. scaffold, core sim mechanics, view/rendering, audio/juice, UI/save/logging, QA fixes) so full history is preserved and regressions can always be bisected or reverted cleanly.
3. **Parallel Worktrees**: When building multiple independent features in parallel (or coordinating multiple agents), isolate each feature in its own **git worktree** (`git worktree add -b feat/<name> ../<game>-wt-<name> main`), commit cleanly in each worktree, merge or rebase back into `main` resolving any conflicts explicitly, re-run `pnpm run check`, and remove the merged temporary worktree (`git worktree remove ...`).

---

## 7. Maintaining the Brought Engine Repository (`D:\personal\engines\brought`)

When editing Brought itself:
- **Preserve strict subpath purity**: `src/shared/types.ts`, `src/index.ts`, `src/core/**`, and `src/wall/sim.ts` MUST have ZERO DOM, PixiJS, `@typeonce/ritmo-render`, `@pixi/sound`, `Date.now()`, or Electron runtime imports. `src/audio/procedural.ts`, `src/logging/**`, `src/save/**`, and `src/liveops/**` MUST remain zero-`node:*` neutral ESM that imports cleanly in Node without DOM globals.
- **Keep `package.json` `exports` & `sideEffects` intact**: `./dist/render/**`, `./dist/audio/**`, `./dist/electron/main.js`, and `./dist/electron/preload.cjs` stay marked as `sideEffects`; `./logging`, `./save`, `./liveops`, `./wall/sim`, `./audio/procedural`, and `./config.schema.json` carry zero side effects.
- **Electron 45 Preload Constraint**: `src/electron/preload.ts` builds to CJS (`dist/electron/preload.cjs`) for `sandbox: true` and MUST NOT import any Node shims (`events`, `timers`, `url`, `fs`, `path`) — only `electron` (`contextBridge`, `ipcRenderer`), `process.platform`, `process.versions`, and standard Web APIs.
- **Electron Storage & Cursor Hardening**:
  - Keep `createUserDataStorageManager` (`src/electron/storage.ts`) normalizing paths via async `fs/promises` `realpath` (`0e4f2b7`) so Windows 8.3 short paths (e.g. `RUNNER~1`) never fail `isWithinDir`/`isWithinOrEqualDir` jailing checks.
  - Keep `setCursorVisible` serialized through `createCursorVisibilityController` (`src/electron/cursor.ts`) so concurrent IPC/`did-finish-load`/`onReady` calls cannot race `insertCSS`/`removeInsertedCSS` or leak stylesheet keys.
- **Windows GitHub Actions CI, Preload Purity Gate & Release Tarball Publishing (`.github/workflows/ci.yml`)**:
  - `check` job runs on `windows-latest` for `main` pushes, `v*` release tags, and pull requests (`pnpm install --frozen-lockfile`, `pnpm run build`, `pnpm run check`, and the `dist/electron/preload.cjs` sandbox purity gate asserting strictly `require("electron")` with zero Node built-ins or ESM imports).
  - `release` job (`needs: check`, `if: startsWith(github.ref, 'refs/tags/v')`, `permissions: contents: write`) verifies `v<package.json version>` matches the pushed tag, rebuilds and re-verifies preload purity, packs `brought-<version>.tgz` via `pnpm pack`, generates `SHA256SUMS.txt`, and publishes/updates the GitHub Release so games can install `https://github.com/bratyxd/brought/releases/download/v<version>/brought-<version>.tgz`.
- **Release Tagging**: Whenever bumping `package.json` `version` on `main`, create an annotated semver tag `v<version>` (`git tag -a v<version> -m "Brought v<version>"`) and push it to GitHub (`git push origin main v<version>`) so every release version is permanently pinned and published as an immutable `.tgz` GitHub Release asset. Never force-move an already-pushed release tag.
- **CLI Shebang**: Do NOT add `#!/usr/bin/env node` manually in `src/cli/index.ts`; `tsdown.config.ts` injects it automatically.
- **pnpm 12 Config**: Keep `allowBuilds` (`electron: true`, `electron-winstaller: true`) in `pnpm-workspace.yaml` (and in scaffolded game templates with `nodeLinker: hoisted`).
- **Engine Check**: Run `pnpm run build` followed by `pnpm run check` (`typecheck`, `lint`, `test`) before finishing any engine change.
