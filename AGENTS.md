# Brought — AI Agent Guide

> **Scope**: Authoritative instructions for AI coding agents **building games on Brought (v0.3.0+)** and **maintaining the Brought engine itself**. Brought is a **lean, Steam-first (Electron-wrapped Vite web build) + Web-ready deterministic 2D/3D TypeScript ECS game engine**. Follow every rule below without exception.

---

## How to Get / Install Brought

1. **Default (Recommended — All Brought Games & CI)**:
   - Always resolve the **latest published release dynamically** (never hardcode an older version!) via `https://github.com/bratyxd/brought/releases/latest/download/release.json` (zero auth, zero GitHub API rate limits) or `gh release view --repo bratyxd/brought --json tagName,assets`, then pin the resolved immutable GitHub Release `.tgz` tarball URL in `package.json` (e.g. for `v0.3.0`):
     ```json
     "brought": "https://github.com/bratyxd/brought/releases/download/v0.3.0/brought-0.3.0.tgz"
     ```
   - Scaffold new projects with `brought create <dir>` — it defaults to `--template 2d` and pins the resolved immutable GitHub Release `.tgz` URL automatically (**zero local `engines/brought` clone or side-by-side CI checkout required**).
2. **Optional `peerDependencies` (Install Only What You Use)**:
   - `@pixi/3d` (`>=0.2.1`) — opt-in 3D/2.5D rendering (`brought/render3d`, `--template 3d|mixed`). Pure 2D games ship **0 B** of `@pixi/3d`.
   - `@dimforge/rapier2d-compat` (`>=0.21.0`) — opt-in 2D physics (`brought/physics2d`, `--physics`).
   - `@dimforge/rapier3d-compat` (`>=0.21.0`) — opt-in 3D physics (`brought/physics3d`, `--physics`).
   - `steamworks.js` (`>=0.3.0`) — optional native Steamworks SDK binding for Electron desktop (`brought/electron` + `brought/steam`, `--steam`; gracefully degrades to no-op if absent or on Web).
3. **Local Engine Development Override Only**:
   - Pass `--engine "file:../../../../engines/brought"` (or add a temporary `pnpm.overrides` entry) **ONLY** when actively modifying Brought itself, then switch back to the pinned GitHub Release `.tgz` URL once tagged.

---

## 1. Mandatory Reading Order (Before Writing Code)

Whenever you start work in a Brought game (or touch engine integration code), **read the version-locked upstream docs and skills first** — never guess Ritmo, PixiJS v8, `@pixi/3d`, or `@pixi/sound` APIs from memory:

1. **Brought Skill**: [`skills/brought/SKILL.md`](skills/brought/SKILL.md) (in games: `.agents/skills/brought/SKILL.md`)
2. **Official Ritmo Setup & Core Skill**:
   - `node_modules/@typeonce/ritmo/SETUP.md`
   - `node_modules/@typeonce/ritmo/skills/ritmo/SKILL.md` (+ matching `playbooks/*.md` & `references/zod.md`; check `node_modules/@typeonce/*/src` JSDoc for exact signatures)
   - Additional Ritmo skills as applicable: `ritmo-prototype`, `ritmo-onboarding`, `ritmo-polish`, `ritmo-pixel-art`, `ritmo-sounds`, `ritmo-music`, `ritmo-fx`
3. **Official PixiJS v8 Skill**: `node_modules/pixi.js/skills/pixijs/SKILL.md` (+ `references/`)
4. **Official PixiJS 3D Skill** (when using `brought/render3d` / `@pixi/3d`): `node_modules/@pixi/3d/skills/pixijs-3d/SKILL.md` (+ `references/`)
5. **Official PixiJS Sound Skill** (when using audio): `node_modules/@pixi/sound/skills/pixijs-sound/SKILL.md` (+ `references/`)

In game projects, run `pnpm exec brought sync-skills` to link all installed official skills (`brought` + 8 Ritmo + `pixijs` + `pixijs-sound`, plus `pixijs-3d` when `@pixi/3d` is installed) via NTFS junctions on Windows / symlinks on POSIX into `.agents/skills/` (or `.claude/skills/`). **Never copy skill folders** — `ritmo-devtools lint` and `brought doctor` flag copied or broken links.

---

## 2. Non-Negotiable 2-Layer ECS & Simulation Rules (`src/sim/` <- `src/view/`)

Every game built on Brought follows a strict **2-layer deterministic core**:
- **`src/sim/`** — Pure deterministic Ritmo ECS simulation (gameplay truth, schemas, state machines, events, optional Rapier physics).
- **`src/view/` & Host (`src/main.ts`)** — PixiJS v8 rendering (`brought/render`, opt-in `brought/render3d`), audio (`brought/audio`), input capture (Gamepad + Keyboard), Steam/Desktop shell (`brought/steam`, `window.broughtDesktop`), and opt-in logging/saving (`brought/logging`, `brought/save`).

Rules inside `src/sim/`:
- **100% Headless `src/sim/`**:
  - NEVER import `brought/render`, `brought/render3d`, `brought/audio`, `brought/steam`, `brought/electron`, `brought/electron/tuio`, `brought/wall`, `brought/logging`, `brought/save`, `pixi.js`, `@pixi/3d`, `@pixi/sound`, `@typeonce/ritmo-render`, `@typeonce/ritmo-pixi`, DOM globals (`window`, `document`, `navigator`), `AudioContext`, `fetch`, `localStorage`, or `indexedDB` inside `src/sim/`.
  - `brought`, `brought/core`, `brought/physics2d`, `brought/physics3d`, and opt-in `brought/wall/sim` are guaranteed 100% headless-safe and deterministic.
  - **Isolated Opt-In Interactive-Wall / TUIO Subpaths**: `brought/wall/sim` (headless-safe), `brought/wall` (host/view-only OSC 1.0 / TUIO 1.1 / `WallInput`), and `brought/electron/tuio` (Node/Electron-only UDP receiver/sender & WS relay) are completely isolated with **0 B** shipped in Steam/Web games and zero coupling into `src/shared/types.ts`, `brought/electron`, or `preload.cjs`. Keep `brought/wall` out of `src/sim/` (verified via `brought scan` / `ritmo-devtools scan`; do NOT add `"brought/wall"` to `ritmo/keep-simulation-headless` `packages` because prefix matching would also block sim-safe `brought/wall/sim`).
- **Deterministic Primitives Only**:
  - **Time**: fixed-step `Clock` (`createBroughtClock(hz)` / `createBroughtMultiClock` / `Clock.deadline` / `Clock.reached` / `Clock.elapsed`, plus `ActionBuffer` / `CoyoteWindow` / `TickTween`). NEVER use `Date.now()`, `performance.now()`, `setTimeout`, or float countdown timers (`timer -= dt`).
  - **Unified Math**: `@typeonce/ritmo-math` (`Vec2`, `Angle`, `Scalar`, `Box2`, `Segment2`, `Collide2`, `FlowField`) + Brought's `Ops`-safe 3D namespaces (`Vec3`, `Quat`, `Box3`, `Sphere`, `Ray3`, `Plane`) and `Ops.*`. NEVER call `Math.sin`/`cos`/`atan2`/`pow`/`hypot` or `a ** b`.
  - **Randomness**: `Random.draw(resources.rng)` and seeded `valueNoise2D`/`valueNoise3D`. NEVER call `Math.random()` or `crypto`.
  - **Data & Control**: no `Infinity`/`NaN`, no `Intl`/`localeCompare`/`toLocale*`, no mutable module-level state inside systems, no mutating objects/arrays after writing them to the world.
  - **Queries, Streams & States**: use `queries.x.each()` (or `eachById()` for order-sensitive loops) — NEVER `Query.rows()` in systems. Check `.lagged()` before `.all()` on `removed`/`despawned` streams. Handle `Result.ok` on `runtime.tick`, `Snapshot.*`, `checkpoints.rewind`, and netcode session methods. Use `Descriptor.EntityState` + `Machine.make` with explicit `transitions` — NEVER spread previous state with a new `_tag`.
- **Zod 4 + Ritmo Schemas**:
  - Name the bound schema interface (`export interface GameSchema extends SchemaOf {}`) for concise compiler diagnostics.
  - Use `codec()` from `brought/core` for `z.codec` transforms, reuse prebuilt wire-safe schemas (`vec2Schema`, `vec3Schema`, `quatSchema`, `unitQuatSchema`, `transform2DSchema`, `transform3DSchema`, `deadlineSchema`, `entityHandleSchema`, `randomStateSchema`, `springSchema`, `box2Schema`, `box3Schema`, `sphereSchema`, `ray3Schema`, `planeSchema`, `SimLogEventSchema`), and pin saved schema fingerprints with `Snapshot.migrations("<fingerprint>")`.
- **Flat `.oxlintrc.json` with All 22 `ritmo/*` Rules**:
  - NEVER use `"extends"` in a game's `.oxlintrc.json` (disables `ritmo-devtools lint` simulation-coverage checking).
  - Enable all **10 global rules** (`handle-runtime-result`, `prefix-descriptor-and-system-names`, `no-duplicate-name`, `no-state-spread`, `no-kept-query-values`, `no-batch-count-as-entity-count`, `no-row-index-past-count`, `no-runtime-call-in-system`, `no-object-values-on-input-snapshot`, `use-keyboard-for-game-keys`) and all **12 simulation override rules** over `src/sim/**` (`use-clock-for-time`, `use-random-for-randomness`, `use-ops-for-math`, `keep-simulation-headless` with `packages: ["brought/render", "brought/render3d", "brought/audio", "brought/steam", "brought/electron", "brought/logging", "brought/save", "pixi.js", "@pixi/3d", "@pixi/sound"]`, `no-infinity-in-simulation-data`, `no-float-timers`, `no-brand-cast`, `no-locale-in-simulation`, `no-module-state-in-simulation`, `no-mutate-after-write`, `no-rows-in-system`, `check-stream-lagged`).
- **Headless Simulation Regression Tests**:
  - Always write or update headless Vitest tests under `tests/` whenever adding/changing gameplay mechanics, refactoring systems, or fixing simulation bugs — using `brought/testing` (`verifyDeterminism`, `assertDeterministicRun`, `assertSnapshotRoundTrip`, `assertRollbackDeterminism`, `assertSaveMigrations`, `stepFixedTicks`, `createRecordingAudioService`, `createMemorySaveStore`, `createNoopLogger`, plus `@typeonce/ritmo-devtools` `Session`/`Invariant`/`Fuzz`/`Replay`/`Desync`/`Determinism`/`Verify`) and `createMockSteamBridge` (`brought/steam`) for Steam integration paths.
- **TypeScript & Version Parity**:
  - `tsconfig.json`: `"strict": true`, `"noErrorTruncation": false` (**NEVER** `true`), `"moduleResolution": "bundler"`, `"lib": ["ESNext"]`, `"types": ["@types/web", "node"]`.
  - Keep ALL `@typeonce/ritmo*`, `@typeonce/ritmo-tools`, and `@typeonce/oxlint-plugin-ritmo` packages locked to the exact same version (`0.30.0`) with zero duplicates.
  - Pass `debug: Debug.enable({ hostClock })` ONLY in dev (`import.meta.env.DEV`) and headless tests — never in production builds.

---

## 3. Rendering Rules: 2D (`brought/render`) vs Opt-In 3D (`brought/render3d`)

- **Strict 2D / 3D Split**:
  - **`brought/render` (2D-only)**: `createBroughtRenderer(options?: BroughtRenderer2DOptions)` initializes pure 2D PixiJS v8 WebGPU/WebGL2 (`background2d`, `world2d`, `hudLayer`) with **zero `@pixi/3d` imports** so 2D Steam and Web bundles stay lean and fast-booting.
  - **`brought/render3d` (Opt-in 3D / 2.5D)**: Requires optional peer `@pixi/3d`. Performs side-effect `import '@pixi/3d'` before `app.init()` and exports `createBroughtRenderer3D(options?: BroughtRenderer3DOptions)` (mounting `View3D` with `'aces'` toneMapping + `world3d` child container), `Pixi3DNodeRegistry`, `blendTransform3D`/`applyTransform3D`, `stepPixi3DUpdatables`, `createChaseCamera3D`/`createIsometricCamera3D`, `createDualShaderBit`/`createDualPostEffect`, `createAssetScope3D`, `createModelAnimator3D`, `createHeightfieldMesh3D`, `createPhysicsDebugDraw3D`, and `resolveDracoDecoderUrl`.
- **WebGPU Top Priority (Never `'canvas'`)**:
  - Both `createBroughtRenderer` and `createBroughtRenderer3D` default to `preference: ['webgpu', 'webgl']` (or `['webgpu']` when `requireWebGpu: true`). `'canvas'` is strictly forbidden.
  - On Electron desktop, WebGPU is always enabled via `configureWebGpuForElectron` + secure `brought://`. Set `webgpuRequiredOnDesktop: true` to fail fast if desktop unexpectedly falls back to WebGL2.
  - Every custom 2D `Filter` (`createDualFilter` in `brought/render`) and 3D `ShaderBit` / `PostEffect` (`createDualShaderBit`, `createDualPostEffect` in `brought/render3d`) MUST provide **both** `gpu` (WGSL) and `gl` (GLSL) programs.
  - Wire `mountFatalErrorOverlay` (pure-DOM fallback) for unrecoverable GPU bootstrap failures.
- **3D Safety Rules (when using `brought/render3d`)**:
  - **NEVER clear or hide `view3d.root`** (`view3d.root` owns `view3d.camera`). Mount all 3D objects inside `renderer.world3d`.
  - Self-host Draco 1.5.7 decoders in `public/draco/` (`pnpm exec brought draco` / `brought draco --check`) and pass `dracoDecoderPath` to `createBroughtRenderer3D` (automatically resolved against `document.baseURI` via `resolveDracoDecoderUrl` for Electron `brought://` and Web subpath hosts). Never rely on Google CDN at runtime.
  - Disable `castShadow` on floors and sky domes; use `disposeModel3DClonedMaterials` when tearing down cloned `Model3D`s.
- **ECS Sync, Interpolation & Explicit Frame Stepping (`autoUpdate: false`)**:
  - Give **each `RenderSync.system` its own `NodeRegistry` service** (`PixiNodeRegistry` / `BroughtPixiNodeRegistry` from `brought/render`, `Pixi3DNodeRegistry` from `brought/render3d`).
  - Interpolate with `blendTransform2D`/`applyTransform2D` (2D) or `blendTransform3D`/`applyTransform3D` (3D — NEVER mix Euler `rotation` with `quaternion` writes). Keep `renderable` to node-identity data and put per-frame visual updates in `redrawOn`.
  - Renderers disable `app.ticker` (`autoStart: false`) so Ritmo's `FixedLoop` owns simulation and render cadence. Pass `autoUpdate: false` to animated Pixi/`@pixi/3d` objects and step them via `createUpdatableScheduler()` / `stepPixi3DUpdatables` before `renderer.renderFrame()`.
- **VSync On by Default (Web & Electron)**:
  - Keep VSync enabled on both Web and Electron: NEVER add `--disable-gpu-vsync` or `--disable-frame-rate-limit` to default Electron Chromium flags, and always drive rendering via `requestAnimationFrame` / Ritmo `FixedLoop` (never `setTimeout`/`setInterval`).
  - `targetFps` (default `60` Hz) sets the fixed simulation tick rate only; presentation stays VSync-locked with interpolated transforms. Do NOT expose a fake "VSync Off" toggle on Web.
- **Cameras, Layering, Assets & HUD**:
  - Use `createCamera2D` + `createViewportScaler` (and `createChaseCamera3D`/`createIsometricCamera3D` in 3D) over ad-hoc stage scaling.
  - Canonical stage order: `background2d` -> (`view3d` when 3D) -> `world2d` -> `hudLayer` (always mount HUD **after** `View3D`).
  - Use standard PixiJS `Assets` wrapped in `createAssetScope` (`brought/render`) or `createAssetScope3D` (`brought/render3d`). Destroy subtrees with `destroy({ children: true })` (NEVER `destroy(true)` on shared assets) and unload via `await Assets.unload(key)`.
  - Use **`BitmapText`** (never `Text`) for per-frame changing HUD counters; only `Container` accepts children; set `eventMode = 'static'` on controls and `'none'` on passive overlays.

---

## 4. Steam-First + Web Parity Workflow (`brought/steam`, Input & Lifecycle)

Brought targets **Steam (Electron-wrapped Vite web build) first** and **lean standalone Web second** from one codebase with zero platform spaghetti:

- **Universal Steam API (`brought/steam`)**:
  - Wrap Steam features in `createSteamService()` (reads `getSteamBridge()` from `brought/core` / `window.broughtDesktop.steam`). On Web or non-Steam desktop launches, every method degrades to a safe no-op (`isAvailable() => false`, `getUserInfo() => null`, `unlockAchievement() => false`, etc.) — **never throws**.
  - Use `createMockSteamBridge()` in Vitest tests and non-Steam local dev to verify achievements, stats, rich presence, Steam Deck detection, OSK input, and Steam Cloud saves headlessly.
  - Use `isSteamRuntime()` / `getSteamBridge()` and `isDesktopRuntime()` / `getDesktopBridge()` (`brought/core`) to gate desktop/Steam-only UI (Quit button, Window Mode, Display selector, Steam Deck OSK).
- **Electron Steam Host (`brought/electron`)**:
  - Configure `steam` in `brought.config.json` (`enabled`, `appId`, `restartAppIfNecessary`, `cloudSaves`, `steamIdScopedStorage`, `overlaySafe`).
  - `configureElectronForSteam` + `configureWebGpuForElectron` preserve Steam Overlay compatibility (`overlaySafe: true`) and handle Steam Deck / Linux GameScope (`GAMESCOPE_WAYLAND_DISPLAY`, `SteamDeck=1`).
  - `createSteamMainBridge` dynamically loads optional peer `steamworks.js` (never bundled; safe no-op if absent).
  - Desktop multi-monitor & cursor controls remain available on `window.broughtDesktop` (`getDisplays()` with `displayFrequency`, `moveToDisplay`, serialized `setCursorVisible`).
- **Controller, Steam Deck & Lifecycle Defaults**:
  - Wire **both Gamepad and Keyboard** inputs by default (`Controls`, `Keyboard`, `Gamepad` from `brought/core`).
  - Use `createInputPromptResolver` (`brought/render`) with full `'steamdeck'` glyph support (`STEAMDECK_GLYPHS`: ABXY, LB/RB/LT/RT, L4/L5/R4/R5, Menu/View/Steam/QAM, sticks/trackpads) alongside `'keyboard' | 'xbox' | 'playstation' | 'switch' | 'touch'`. Use `steam.showGamepadTextInput(...)` for Steam Deck text entry.
  - Hook **`visibilitychange` and `pagehide`** alongside `beforeunload` in `src/main.ts` so Steam Overlay/Alt-Tab, Electron window close, and Web tab switches cleanly pause audio/simulation and flush any pending saves.
- **Shipping Builds**:
  - **SteamPipe Depot**: `pnpm exec brought build --steam` builds the lean Vite web bundle and outputs an **unpacked** Electron depot directory ready for SteamPipe (checks for accidental `steam_appid.txt` in release output).
  - **Standalone Web**: `pnpm exec brought build --web --zip` (or `brought build --zip`) outputs `dist-web/` (+ itch.io-ready ZIP).

---

## 5. Physics & Audio Rules

- **Physics (`brought/physics2d`, `brought/physics3d` — optional peers)**:
  - Install `@dimforge/rapier2d-compat` and/or `@dimforge/rapier3d-compat` only when needed; initialize via `await initPhysics2D()` / `await initPhysics3D()`. Never use non-compat Rapier packages (breaks `.wasm` resolution in Electron ASAR / Vitest).
  - Prefer Brought's ECS sync plugins (`createPhysics2D/3DFragment`, `createPhysics2D/3DSyncSystems`, `defineCollisionLayers`, `createRewindablePhysics2D/3D`, `rebuildPhysicsWorld2D/3D`, `raycastEntity2D/3D`, `moveCharacter2D/3D`, `createHeightfieldCollider3D`).
  - Keep physics inside fixed ticks and verify rollback titles across JS engines with `Verify.acrossEngines`.
- **Audio (`brought/audio`, `brought/audio/procedural`, `brought/core`)**:
  - Emit sound trigger events from `src/sim/` (`Game.System.writeEvent(...)`). Consume in `src/view/` via `Game.System.readEvent` / `Events.reader` (single-player) or `session.events(desc).confirmed()` / `createHostEventConsumer` (netcode — `ValidateNoEventReads` compile-time rejects `readEvent` in `session.render(...)`).
  - Use `createNoopAudioService()` / `createRecordingAudioService()` / `createNoopProceduralSfx()` in Node tests; **NEVER import `@pixi/sound` or `brought/audio` in Node tests or `src/sim/`** (`brought/audio/procedural` is Node-safe).

---

## 6. Optional Subsystems: Logging (`brought/logging`) & Saving (`brought/save`)

`brought/logging` and `brought/save` are **opt-in helpers** (`brought create --logging --save`, or add later) — do **not** force them onto prototypes or minimal games that don't need them. When a game opts in, follow these best practices:

### A. Structured Logging & Diagnostics (`brought/logging` — Opt-In)
- Wire `createBroughtLogger` (`createConsoleSink`, `createDesktopIpcSink`, `installGlobalErrorCapture(logger)`) in host/view code. Never spam hot loops at `info`+ (use `trace`/`debug` with lazy `() => data` thunks).
- **Off-Main-Thread Worker & Async Electron File Logging**: Pass `worker: true` (or `createWorkerLogFormatter`) to `createBroughtLogger` or `exportDiagnosticBundle` to offload redaction, formatting, and diagnostic bundle serialization onto a zero-dependency inline Blob Web Worker (automatically falls back in Node/CSP; `error`/`fatal` stays synchronous and crash-safe, and `dispose()` drains all queued entries losslessly). `createDesktopIpcSink` omits redundant `data` when `formatted` is built and only triggers disk `logs.flush()` on `error`/`fatal`, explicit `flush()`, or `dispose()`. Electron's `createElectronLogManager` uses true async `node:fs/promises` + serialized queues (zero `Atomics.wait`), while keeping `recordCrash` / `crash.ts` synchronous for `uncaughtException`.
- Keep `src/sim/` pure: emit `SimLogEventSchema` events (`brought/core`) and drain via `drainSimLogEvents(source, logger)` (automatically reads `.confirmed()` under netcode).
- For player bug reports, wire `exportDiagnosticBundle` + `formatDiagnosticSummaryText` + `saveDiagnosticBundleToDesktop` / `downloadDiagnosticBundleInBrowser` (privacy redaction strips tokens, emails, and OS usernames automatically).
- Dispose `logger` **last** on shutdown (after loop, audio, and renderer).

### B. 3-Lane Crash-Safe & Steam Cloud Saving (`brought/save` — Opt-In)
- When persisting player saves/progression, prefer `brought/save` over raw `localStorage`:
  - **Storage & Zero-Base64 Binary Electron IPC**: `createAutoSaveStore` (Electron atomic `userData` -> IndexedDB -> LocalStorage -> Memory) uses native binary `readBytes`/`readBackupBytes`/`writeBytes` IPC (`brought:storage:readBytes`, `brought:storage:writeBytes`) on Electron desktop so `BSAV` containers write raw `Uint8Array` bytes directly without Base64 CPU or 33% bloat (while remaining backward-compatible with legacy `BSAV_B64:` files and string-only mocks). For Steam Cloud-synced games, `createSteamCloudSaveStore` (`brought/steam`, `'steam-cloud'` backend) mirrors raw `Uint8Array` bytes directly to local fallback (`writeThroughLocal: true`, zero double Base64!) and falls back automatically to `createAutoSaveStore()` on Web/offline. Enable `steam.steamIdScopedStorage: true` (or `scopeStorageNamespaceForSteam`) for multi-account Steam PCs.
  - **Background Web Worker Offload (`worker: true` default)**: `createUnifiedSaveSystem` defaults to `worker: true` (`createWorkerSaveCodec` inline Blob Web Worker with zero-copy `ArrayBuffer` transfers and automatic transparent fallback in Node/Vitest or strict-CSP hosts), offloading `JSON.stringify`/`parse`, UTF-8 encoding, IEEE CRC32, `CompressionStream`/`DecompressionStream`, `BSAV` framing, and Base64 off the gameplay main thread (cleanly terminated via `await saveSystem.dispose()`). Pass `includeChecksum: false` to `createGameSaveCoordinator.saveRuntimeSlot` for fast autosaves that skip a second `Snapshot.checksum` ECS traversal while keeping BSAV CRC32 integrity.
  - **3 Lanes (`createUnifiedSaveSystem` / `createGameSaveCoordinator`)**: Lane A `raw` (JSON settings + `.bak`), Lane B `envelope` (CRC32 + compressed `SaveSlotEnvelope` + Ritmo `Snapshot` migrations), Lane C `chunked` (binary `BSAV` chunks).
  - **Resilience**: Automatic `.bak` recovery on primary corruption/CRC32 mismatch; when `CompressionStream` is unavailable in the runtime on write, `brought/save` cleanly falls back from `'gzip'`/`'deflate'` to `'none'` (while preserving strict decode checks on read).
  - **Tests**: Inject `createMemoryBackupStore()` (`brought/save`), `createMemorySaveStore()` (`brought/core`/`brought/testing`), or `createMockSteamBridge()` (`brought/steam`) and verify migrations with `assertSaveMigrations`.

---

## 7. Mandatory Verification Loop & Git Workflow

No task is complete until the relevant verification gates pass cleanly:

1. **Static + Headless Simulation Check**:
   ```sh
   pnpm run check
   ```
   Must run: `tsc --noEmit`, `oxlint --type-aware` (22 `ritmo/*` rules), `ritmo-devtools lint src/lint.ts`, and `vitest run`.
2. **Environment & Skill Link Audit**:
   ```sh
   pnpm exec brought doctor
   ```
   (Passes cleanly on both Steam/Electron and `--web-only` projects.)
3. **Browser WebGPU Visual Check** (for rendering/UI/3D changes):
   - Use `BROUGHT_WEBGPU_CHROMIUM_ARGS` and `createBroughtBrowserTestOptions` (`brought/testing`), asserting `app.renderer.name` explicitly (`'webgpu'` / `'webgl'`).
4. **Electron Desktop Smoke Check** (for desktop/Steam changes):
   - Run `pnpm exec brought dev --desktop --smoke 3000` (or `BROUGHT_SMOKE_MS=3000`) and verify `[BROUGHT_SMOKE]` reports `ok: true`, `isSecureContext: true`, `hasNavigatorGpu: true`, `hasWebGpuAdapter: true`, `hasBroughtDesktop: true`, `canvasCount >= 1`, and `errors: []`.
5. **Git & Worktree Discipline**:
   - Initialize Git immediately on new standalone games (`git init`), make small milestone commits after passing `pnpm run check`, and use isolated git worktrees (`git worktree add -b feat/<name> ...`) when parallelizing independent features.

---

## 8. Maintaining the Brought Engine Repository (`D:\personal\engines\brought`)

When editing Brought itself:
- **Subpath Purity**:
  - `src/shared/types.ts`, `src/index.ts`, and `src/core/**` MUST have ZERO DOM, PixiJS, `@pixi/3d`, `@typeonce/ritmo-render`, `@pixi/sound`, `Date.now()`, or Electron runtime imports.
  - `src/render/**` MUST have **ZERO `@pixi/3d` or `@pixi/3d/extras` imports** (all 3D code belongs exclusively in `src/render3d/**`).
  - `src/audio/procedural.ts`, `src/steam/**`, `src/logging/**`, `src/save/**`, and `src/wall/**` MUST remain zero-`node:*` neutral ESM that imports cleanly in Node without DOM globals. `src/wall/sim.ts`, `src/wall/types.ts`, and `src/electron/tuio.ts` MUST stay cleanly isolated (zero imports into `src/shared/types.ts`, `src/core/**`, `src/render/**`, `src/electron/{index,main,preload,channels}.ts`).
- **`package.json` `exports`, Optional Peers & `sideEffects`**:
  - `sideEffects`: `["./dist/render3d/**", "./dist/audio/index.js", "./dist/electron/main.js", "./dist/electron/preload.cjs"]`. Keep `./render`, `./steam`, `./logging`, `./save`, `./audio/procedural`, and `./config.schema.json` side-effect-free.
  - Keep `@pixi/3d`, `@dimforge/rapier2d-compat`, `@dimforge/rapier3d-compat`, and `steamworks.js` as optional `peerDependencies`; keep `brought-electron-main` `deps.neverBundle: ['electron', 'steamworks.js']` in `tsdown.config.ts`.
- **Electron 45 Preload & Hardening**:
  - `src/electron/preload.ts` builds to CJS (`dist/electron/preload.cjs`) for `sandbox: true` and MUST import ONLY `electron` (`contextBridge`, `ipcRenderer`), `process.platform`, `process.versions`, and standard Web APIs (enforced by CI's preload purity gate).
  - Keep `createUserDataStorageManager` (`src/electron/storage.ts`) normalizing paths via async `fs/promises` `realpath` (Windows 8.3 short paths) and `setCursorVisible` serialized via `createCursorVisibilityController` (`src/electron/cursor.ts`).
- **CI, Releases & Tooling**:
  - `.github/workflows/ci.yml` runs on `windows-latest` (`pnpm install --frozen-lockfile`, `pnpm run build`, `pnpm run check`, preload purity gate) and publishes `brought-<version>.tgz`, `SHA256SUMS.txt`, and `release.json` on annotated `v*` semver tags (never force-move a pushed release tag).
  - Do NOT add `#!/usr/bin/env node` manually in `src/cli/index.ts` (`tsdown.config.ts` injects it).
  - Keep `allowBuilds` (`electron: true`, `electron-winstaller: true`) in `pnpm-workspace.yaml` (and `nodeLinker: hoisted` in desktop game templates).
  - Always run `pnpm run build` followed by `pnpm run check` before finishing any engine change.
