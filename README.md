# Brought

**Brought** ([github.com/bratyxd/brought](https://github.com/bratyxd/brought)) is a deterministic **2D / 2.5D / 3D TypeScript ECS game engine** that bundles a cohesive, version-locked modern stack for shipping **standalone Web games**, **WebGPU-powered Electron desktop games**, and **interactive-wall (TUIO 1.1) installations** from a single codebase.

- **Deterministic ECS Core**: [`@typeonce/ritmo@0.30.0`](https://github.com/typeonce-dev/ritmo) (`ritmo`, `ritmo-math`, `ritmo-browser`, `ritmo-render`, `ritmo-pixi`, `ritmo-netcode`, `ritmo-devtools`, `@typeonce/oxlint-plugin-ritmo`) + `zod@4.6.7`, unified 2D/3D `Ops`-safe math, transform hierarchies, spatial hashes, A* pathfinding, and Tiled/LDtk tilemap parsers
- **WebGPU-First 2D / 2.5D / 3D Rendering**: [`pixi.js@8.24.0`](https://pixijs.com/) + official [`@pixi/3d@0.2.1`](https://github.com/pixijs/3d) (NOT legacy `pixi3d`), 2D/3D cameras, virtual viewport scaler, AssetPack-compatible `createAssetScope`, dual WGSL+GLSL shader helpers, animation/particle/tilemap/heightfield/UI/debug toolkits
- **Audio**: [`@pixi/sound@6.2.0`](https://github.com/pixijs/sound) behind a runtime-agnostic `AudioService` with channel pause/DSP filters/sprites/polyphony, equal-power music crossfading, 2D/3D spatial audio, and a Node-safe Web Audio procedural SFX synth (`brought/audio/procedural`)
- **Headless-Safe Physics**: `@dimforge/rapier2d-compat@0.21.0` & `@dimforge/rapier3d-compat@0.21.0` (inline base64 WASM) with full Ritmo ECS sync fragments, typed collision layers, leak-free rollback rewind, raycasts/character controllers, and 3D heightfield colliders
- **Production Logging, 3-Lane Saving & OOP LiveOps**: Bring-inspired structured logging + privacy-redacted Diagnostic Feedback Bundles (`brought/logging`), 3-lane crash-safe CRC32/gzip/BSAV saving with `.bak` recovery (`brought/save`), and an OOP Meta/LiveOps service layer with an immutable Ritmo simulation bridge (`brought/liveops`)
- **Interactive Wall & Multi-Display Kiosk**: Pure-TS OSC 1.0 + TUIO 1.1 parser, UDP/WebSocket relay, multi-display/kiosk Electron controls, and sim-safe `brought/wall/sim`
- **Toolchain & Desktop Runtime**: `vite@8` + `electron@45` (Chromium 156 / Dawn WebGPU) + `electron-builder@26` + `vitest@5` + `typescript@7` on **Node 24 + pnpm 12**

---

> [!IMPORTANT]
> ## MANDATORY AI AGENT RULE — READ BEFORE WRITING ANY CODE
>
> **Every AI agent building games, features, or fixes with Brought MUST read and follow BOTH:**
>
> 1. **Brought's own guide & skill**:
>    - [`AGENTS.md`](AGENTS.md)
>    - [`skills/brought/SKILL.md`](skills/brought/SKILL.md) (linked into `.agents/skills/brought` in every game)
> 2. **The official Ritmo agent setup guide & skills** (version-locked inside `node_modules`):
>    - `node_modules/@typeonce/ritmo/SETUP.md`
>    - `node_modules/@typeonce/ritmo/skills/*` (`ritmo`, `ritmo-prototype`, `ritmo-onboarding`, `ritmo-polish`, `ritmo-pixel-art`, `ritmo-sounds`, `ritmo-music`, `ritmo-fx`)
> 3. **The official PixiJS, `@pixi/3d`, and `@pixi/sound` agent skills** (version-locked inside `node_modules`):
>    - `node_modules/pixi.js/skills/pixijs/SKILL.md`
>    - `node_modules/@pixi/3d/skills/pixijs-3d/SKILL.md`
>    - `node_modules/@pixi/sound/skills/pixijs-sound/SKILL.md`
>
> Run `brought sync-skills` in every Brought game project to automatically link **all 12 skills** into `.agents/skills/` (using NTFS directory junctions on Windows and directory symlinks on macOS/Linux — never stale copies).

---

## Core Mandates & Defaults

### 1. Three-Layer Architecture (`src/meta/` -> `src/sim/` <- `src/view/`)
- **`src/sim/` (Pure Deterministic Ritmo ECS Simulation)**: Schemas, components, resources, state machines, events (`SimLogEventSchema`), fixed-step `Clock`, unified 2D/3D `Ops` math, `Random`, `brought/wall/sim`, and Rapier `-compat` physics. **Zero** PixiJS, `@pixi/3d`, `@pixi/sound`, logging sinks, save I/O, LiveOps, DOM, or Electron imports. Enforced by all **22 `ritmo/*` Oxlint rules** and `ritmo-devtools lint src/lint.ts`.
- **`src/view/` (Client Presentation & Host)**: PixiJS v8 + `@pixi/3d` (`RenderSync`, `PixiNodeRegistry`, `Pixi3DNodeRegistry`), `@pixi/sound` audio, `brought/logging` structured logs & diagnostic feedback bundles, `brought/save` 3-lane persistence, and input capture (`@typeonce/ritmo-browser` / `brought/wall`).
- **`src/meta/` (OOP LiveOps & Meta Layer)**: Traditional TypeScript OOP services (`brought/liveops`: profile, inventory, safe-integer economy, recurring UTC live events, quests, achievements, remote config) crossing into `src/sim/` exclusively through `LiveOpsSimBridge.prepareRun()` (deeply frozen plain JSON) and back via `commitRunOutcome()`.
- **`tests/` (Headless Regression Tests)**: Write or update headless Vitest tests under `tests/` (`brought/testing` + `FakeLiveOpsClock`) on every mechanic, refactor, or bug fix — catching regressions immediately via `pnpm run check` without needing a browser or GPU.

### 2. WebGPU Top Priority & VSync-On-by-Default
- **Electron Desktop**: Electron 45 always enables WebGPU out of the box (Dawn D3D12/Metal/Vulkan + privileged secure `brought://` scheme), with always-on crash logging (`crash.log`), Bring-style rotating `engine.log` (10,000-line FIFO cap), atomic `userData` storage with `.bak` recovery, window-state persistence, and single-instance lock.
- **Standalone Web (`dist-web/`)**: Always initializes PixiJS with `preference: ['webgpu', 'webgl']` — **WebGPU first**, falling back to **WebGL2 ONLY when WebGPU is unavailable**. Software `'canvas'` is strictly forbidden.
- **VSync On by Default**: Keep VSync enabled on both Web and Electron — never add `--disable-gpu-vsync` or `--disable-frame-rate-limit` to default Electron Chromium flags, and always drive rendering via `requestAnimationFrame` / Ritmo `FixedLoop` (never `setTimeout`/`setInterval` render loops). `targetFps` (default `60` Hz) is the fixed deterministic simulation tick rate while display presentation stays VSync-locked to the monitor's refresh rate with interpolated transforms (`RenderSync.interpolate`); do not expose a fake "VSync Off" toggle in browser/Web settings menus.

### 3. Desktop Presentation Default
Desktop builds launch in **Borderless Fullscreen** (`windowMode: 'borderless'`) by default, with **`F11`** toggling cleanly between borderless fullscreen and a centered resizable **`1280×720`** framed window. Window mode, target display (`primary`/`external`/index), kiosk mode, autoplay policy, TUIO 1.1, logging, saving, and LiveOps defaults are all configurable in `brought.config.json` (validated via `brought/config.schema.json`).

---

## How to Get / Install Brought

1. **Default (Recommended — All Brought Games & CI)**:
   - Pin the latest immutable GitHub Release `.tgz` tarball URL in your game's `package.json`:
     ```json
     "brought": "https://github.com/bratyxd/brought/releases/download/v0.2.2/brought-0.2.2.tgz"
     ```
   - Check the latest published release tag anytime via `gh release view --repo bratyxd/brought --json tagName` or [github.com/bratyxd/brought/releases](https://github.com/bratyxd/brought/releases).
   - `brought create <dir>` defaults `--engine` to this GitHub Release `.tgz` URL automatically — **zero local clone of `engines/brought` required**, with exact version pinning, pnpm global store hardlinking, and zero side-by-side `engines/brought` checkout in CI.
2. **Local Engine Development Override Only**:
   - Pass `--engine "file:../../../../engines/brought"` (or add a temporary `pnpm.overrides` entry) **ONLY** when actively modifying the Brought engine itself, then switch back to the pinned GitHub Release `.tgz` tarball URL once tagged.

---

## Quickstart

### Prerequisites
- **Node.js `>= 22.19.0`** (Node 24 LTS recommended — matches Electron 45's embedded Node 24)
- **pnpm 12** via Corepack:
  ```powershell
  # Windows (no Admin/UAC required)
  corepack enable pnpm --install-directory "$env:APPDATA\npm"
  ```
  ```sh
  # macOS / Linux
  corepack enable pnpm
  ```

### CLI Commands

| Command | What it does |
| --- | --- |
| `brought create <dir> [--template mixed\|2d\|3d] [--physics] [--audio] [--netcode] [--liveops] [--engine <spec>] [--name <title>]` | Scaffolds a strict ECS Brought game wiring `RenderSync`, `Controls`, `brought/logging` + diagnostic bundles, `brought/save`, flat 22-rule `.oxlintrc.json`, `vitest.browser.config.ts`, `brought.config.json`, `electron-builder.yml`, `AGENTS.md`, and linked `.agents/skills/`. |
| `brought sync-skills [--dir <dir>] [--force]` | Links all **12 version-locked agent skills** (`brought` + 8 Ritmo + 3 PixiJS) into `.agents/skills/`. |
| `brought dev [--desktop] [--port <p>] [--host <h>] [--devtools] [--smoke <ms>] [--source]` | Starts Vite 8 dev server (with `ReplayVitePlugin` & optional COOP/COEP); add `--desktop` to launch the Electron 45 WebGPU desktop shell. |
| `brought build [--desktop] [--unpack] [--platform <p>] [--arch <a>] [--publish <pol>] [--zip] [--base <path>] [--sourcemap]` | Builds `dist-web/` (add `--zip` for itch.io archive, `--desktop` for native `electron-builder` packaging). |
| `brought preview [--port <p>] [--host <h>] [--coop] [--base </subpath/>]` | Previews built `dist-web/` locally under a simulated subpath and optional COOP/COEP headers. |
| `brought draco [--check] [--from <dir>] [--out <dir>]` | Installs or verifies self-hosted Draco 1.5.7 decoders in `public/draco/` with WASM magic-header validation. |
| `brought clean [--dry-run]` | Safely removes `dist-web/`, `release/`, and `.replays/`. |
| `brought doctor [--dir <dir>] [--json]` | Audits Node, pnpm >= 12, `pnpm-workspace.yaml`, TS, Zod >= 4, Rapier `-compat`, locked Ritmo versions, Pixi compat, `oxlint-tsgolint`, flat `.oxlintrc.json` (JSONC + rule severity + blocked packages), skills (`.agents/` or `.claude/`), `brought.config.json` + outDir drift, and Electron. |
| `brought scan \| verify \| keyboard \| layout` | Passthrough wrappers for `@typeonce/ritmo-devtools` determinism scan, cross-engine replay verification, keyboard a11y audit, and responsive layout audit. |

### Typical Game Workflow

```sh
# 1. Create a new game (defaults to the pinned GitHub Release .tgz tarball; add --physics, --audio, --netcode, --liveops as needed)
pnpm exec brought create ../my-game --template mixed --liveops
cd ../my-game
pnpm install

# 2. Verify all 12 official agent skills & run environment diagnostics
pnpm exec brought sync-skills
pnpm exec brought doctor

# 3. Develop in browser (WebGPU-first) or Electron 45 desktop (WebGPU + Borderless)
pnpm exec brought dev
pnpm exec brought dev --desktop

# 4. Run full verification (typecheck + 22-rule oxlint + ritmo-devtools lint + headless tests)
pnpm run check

# 5. Build standalone Web (dist-web/) and packaged Electron desktop app
pnpm exec brought build --zip
pnpm exec brought build --desktop
```

---

## Subpath Exports

Brought is a single publishable ESM package with tree-shakeable subpath exports enforcing the **Meta vs. Simulation vs. View vs. Host** boundary at the import level:

| Subpath | Runtime Environment | Purpose & Key Exports |
| --- | --- | --- |
| `brought` | **Headless-safe** (Node, Browser, Worker) | Root re-export of shared types/defaults + `brought/core` ONLY. 100% safe inside `src/sim/`. |
| `brought/core` | **Headless-safe** (`src/sim/` safe) | `@typeonce/ritmo`, `ritmo-math`, `ritmo-browser` (`Controls`/`InputCapture`/`Keyboard`/`Gamepad`/`Pointer`/`Touch`), `ritmo-netcode`, `zod` (`z`), `codec()`, prebuilt schemas (`vec2Schema`, `vec3Schema`, `quatSchema`, `unitQuatSchema`, `transform2DSchema`, `transform3DSchema`, `deadlineSchema`, `entityHandleSchema`, `randomStateSchema`, `springSchema`, `box2Schema`, `box3Schema`, `sphereSchema`, `ray3Schema`, `planeSchema`, `SimLogEventSchema`), unified 3D math namespaces (`Vec3`, `Quat`, `Box3`, `Sphere`, `Ray3`, `Plane`), transform hierarchies & previous-transform systems, `SpatialHash2D/3D`, deterministic A* & rewindable `FlowField`, easings/`TickTween`/`ActionBuffer`/`CoyoteWindow`/`createBroughtMultiClock`/`createLevelSpawner`/`valueNoise2D/3D`/steering/`createHostEventConsumer`, Tiled/LDtk tilemap parsers, `createBroughtClock`, `defineGameConfig`/`resolveBroughtGameConfig`, `createNoopAudioService`/`createRecordingAudioService`/`createNoopProceduralSfx`/`createNoopLogger`, `getDesktopBridge`, `isDesktopRuntime`. |
| `brought/physics2d`, `brought/physics3d` | **Headless-safe** (`src/sim/` safe) | Inline-WASM Rapier `-compat` (`initPhysics2D/3D`, `createWorld2D/3D`, `defineCollisionLayers`, ECS sync fragments & systems, leak-free `createRewindablePhysics2D/3D`, `rebuildPhysicsWorld2D/3D`, raycasts/character controllers, 3D heightfield colliders). |
| `brought/wall/sim` | **Headless-safe** (`src/sim/` safe) | Pure simulation-safe interactive wall input (`WallSnapshot`, `wallToStage`, `createIdleWallSnapshot`, `createScriptedWallInput`, `WallSimInput`, TUIO data types). |
| `brought/wall` | **Host / View** | Live TUIO 1.1 & OSC 1.0 drivers (`WallInput.create`, `TuioParser`, OSC codec, WebSocket/Electron/SensorHub `postMessage`/pointer fallback). |
| `brought/render` | **Client / View only** | Side-effect imports `@pixi/3d` before `app.init()`. Re-exports `PIXI`, `PIXI3D`, `PIXI3DExtras`, `NodeRegistry`, `RenderSync`, `RitmoRender`, `PixiNodeRegistry`. Exports `createBroughtRenderer`, `BroughtPixiNodeRegistry`, `Pixi3DNodeRegistry`, `createEntityPicker`, `raycastAll3D`, `blendTransform2D/3D`, `applyTransform2D/3D`, `createCamera2D`, `createViewportScaler`, `createChaseCamera3D`, `createIsometricCamera3D`, `createAssetScope` (AssetPack-compatible), `createDualFilter`/`createDualShaderBit`/`createDualPostEffect`, `createUpdatableScheduler`, `createModelAnimator3D`, `createSpriteAnimator2D`, `createParticleEmitter2D`, `createTilemapRenderer2D`, `createHeightfieldMesh3D`, HUD layout/widgets/`createFocusManager`, `createDevOverlay`/`createPhysicsDebugDraw2D/3D`, `createI18n`, `mountFatalErrorOverlay`, `createInputPromptResolver`, `createAccessibilityController`. |
| `brought/audio` | **Client / View only** | `@pixi/sound@6.2.0` `AudioService` (`createBroughtAudioService` with channel pause/filters/sprites/unlock/polyphony/mix persistence), `createMusicController` (equal-power crossfade & ducking), `createSpatialAudio2D/3D`, `createProceduralSfx`. |
| `brought/audio/procedural` | **Client / Node-safe** | Standalone zero-`@pixi/sound` Web Audio procedural synth (`playTone`, `playNoise`, `BiquadFilterNode`, ADSR, `playSequence`, 12 built-in presets). |
| `brought/logging` | **Host / View / Meta** | Bring-inspired `createBroughtLogger`, `installGlobalErrorCapture`, `createConsoleSink`/`createDesktopIpcSink`, `drainSimLogEvents`, privacy `redactDiagnosticData`, v1 `exportDiagnosticBundle` + `formatDiagnosticSummaryText` + desktop/browser/HTTP delivery. |
| `brought/save` | **Host / View / Meta** | Bring-inspired 3-lane crash-safe saving: `createAutoSaveStore` (Desktop -> IndexedDB -> LocalStorage -> Memory), `createUnifiedSaveSystem` (Raw / CRC32+gzip Envelope / binary `BSAV` `SaveChunkWriter`+`SaveChunkReader` with `.bak` auto-recovery), `createGameSaveCoordinator`, `sanitizeSaveKey`. |
| `brought/liveops` | **Meta Layer (`src/meta/`)** | OOP LiveOps services above Ritmo ECS: `createLiveOpsHub`/`LiveOpsHub`, `ProfileService`, `InventoryService`, `EconomyService`, `EventScheduleService`, `ProgressionService`, `RemoteConfigService`, `LiveOpsSimBridge`, `SystemLiveOpsClock`/`FakeLiveOpsClock`. |
| `brought/electron` | **Node / Electron Main** | `configureWebGpuForElectron`, `registerBroughtScheme`, `mountBroughtProtocol` (single-dir & multi-host), `createBroughtDesktopApp`, `createElectronLogManager` (10k-line `engine.log` + `crash.log` + `diagnostics/`), `createCrashLogger`, `createUserDataStorageManager` (atomic + `readWithMeta`/`readBackup`), window-state persistence, multi-display/kiosk, TUIO UDP/WS relay, `brought/electron/main`, CJS sandboxed `brought/electron/preload`. |
| `brought/vite` | **Node (Vite config)** | `broughtViteConfig(options?)` Vite 8 preset (`outDir: 'dist-web'`, COOP/COEP headers, `ReplayVitePlugin`, `createBroughtDracoPlugin`, dedupe, `server.fs.allow`). |
| `brought/testing` | **Node / Test Runner** | `@typeonce/ritmo-devtools` re-exports (`Session`, `Invariant`, `Fuzz`, `Replay`, `Desync`, `Determinism`, `Verify`), `stepFixedTicks`, `verifyDeterminism`, `assertDeterministicRun`, `assertSnapshotRoundTrip`, `assertRollbackDeterminism`, `assertSaveMigrations`, `createRecordingAudioService`, `createMemorySaveStore`, `createNoopLogger`, Playwright WebGPU helpers (`BROUGHT_WEBGPU_CHROMIUM_ARGS`, `createBroughtBrowserTestOptions`). |
| `brought/config.schema.json` | JSON Schema | Draft 2020-12 `$schema` for `brought.config.json`. |

---

## GitHub Release Tarball Distribution & Local Engine Overrides

Because Brought ships as a single publishable ESM package (zero internal `workspace:*` boundaries) with prebuilt `dist/`, `skills/`, `docs/`, `AGENTS.md`, and `brought.config.schema.json` packed into every release tarball, downstream games install directly from GitHub Releases with **zero local `engines/brought` clone or side-by-side CI checkout**:

1. **Reference the pinned GitHub Release `.tgz` tarball and required peer/dev packages in your game's `package.json`** (or just run `brought create`, which sets this automatically):
   ```json
   {
     "name": "my-game",
     "version": "0.1.0",
     "private": true,
     "type": "module",
     "main": "node_modules/brought/dist/electron/main.js",
     "scripts": {
       "prepare": "brought sync-skills",
       "dev": "brought dev",
       "dev:desktop": "brought dev --desktop",
       "build": "brought build",
       "build:desktop": "brought build --desktop",
       "check": "tsc --noEmit && oxlint --type-aware && ritmo-devtools lint src/lint.ts && vitest run"
     },
     "dependencies": {
       "@typeonce/ritmo": "0.30.0",
       "@typeonce/ritmo-browser": "0.30.0",
       "brought": "https://github.com/bratyxd/brought/releases/download/v0.2.2/brought-0.2.2.tgz",
       "zod": "4.6.7"
     },
     "devDependencies": {
       "@typeonce/oxlint-plugin-ritmo": "0.30.0",
       "@typeonce/ritmo-devtools": "0.30.0",
       "@typeonce/ritmo-tools": "0.30.0",
       "@types/node": "24.19.5",
       "@types/web": "0.0.369",
       "@vitest/browser-playwright": "5.1.2",
       "electron": "45.8.2",
       "electron-builder": "26.18.0",
       "oxlint": "1.99.0",
       "oxlint-tsgolint": "7.1.2000",
       "playwright": "1.66.1",
       "typescript": "7.1.2",
       "vite": "8.4.6",
       "vitest": "5.1.2"
     }
   }
   ```
   > Keep `electron` and `electron-builder` in the game's own `devDependencies` because `electron-builder` inspects the game package's `devDependencies.electron` when packaging desktop releases.
2. **Add `pnpm-workspace.yaml` in the game root** (required by pnpm 12 + Windows `electron-builder` ASAR):
   ```yaml
   allowBuilds:
     electron: true
     electron-winstaller: true
   nodeLinker: hoisted
   ```
3. **Why GitHub Release `.tgz` tarballs**:
   - Exact version pinning (`v0.2.2`) verified by `SHA256SUMS.txt` on the GitHub Release and recorded in `pnpm-lock.yaml`.
   - `pnpm` caches and hardlinks the unpacked tarball from its global store across games for instant installs.
   - Works identically on developer machines and CI with zero side-by-side `engines/brought` checkout.
   - Check the latest release anytime with `gh release view --repo bratyxd/brought --json tagName` or [github.com/bratyxd/brought/releases](https://github.com/bratyxd/brought/releases).
4. **Use `broughtViteConfig()` in `vite.config.ts`**: automatically configures `resolve.dedupe`, COOP/COEP headers, `ReplayVitePlugin`, Draco verification, and `server.fs.allow`.
5. **Temporary Local Engine Development Override Only**: When actively hacking on the Brought engine itself (`D:\personal\engines\brought`), build the engine (`pnpm run build` or `pnpm run dev`) and temporarily pass `--engine "file:../../../../engines/brought"` (or add a temporary `pnpm.overrides` entry in the game), then switch back to the pinned GitHub Release `.tgz` URL once the engine change is tagged.

---

## Continuous Integration & Releases

Engine changes and `v*` release tags are validated automatically on Windows (`windows-latest`) via [`.github/workflows/ci.yml`](.github/workflows/ci.yml):
- **`check` job**: `pnpm install --frozen-lockfile`, `pnpm run build`, `pnpm run check` (`typecheck`, `lint`, and Vitest suite), and an **Electron preload sandbox purity gate** verifying `dist/electron/preload.cjs` uses strictly `require("electron")` with zero Node built-ins or ESM imports.
- **`release` job** (runs on `v*` tags after `check` passes): verifies `v<package.json version>` strictly matches the tag, rebuilds and re-verifies preload purity, runs `pnpm pack`, generates `SHA256SUMS.txt`, and publishes `brought-<version>.tgz` + `SHA256SUMS.txt` to the GitHub Release.

Every release version on `main` is pinned with an annotated semver tag (`git tag -a v<version> -m "Brought v<version>"` pushed via `git push origin main v<version>`) so downstream games can depend on an immutable GitHub Release tarball such as `"https://github.com/bratyxd/brought/releases/download/v0.2.2/brought-0.2.2.tgz"`.

---

## Documentation Index

- **[`AGENTS.md`](AGENTS.md)** — Authoritative AI-agent implementation guide (reading order, 3-layer rules, WebGPU & `@pixi/3d`, physics/audio, mandatory logging/saving/LiveOps, verification loop).
- **[`skills/brought/SKILL.md`](skills/brought/SKILL.md)** — Agent Skills spec skill auto-linked into `.agents/skills/brought` in every game.
- **[`docs/architecture.md`](docs/architecture.md)** — Deep dive on the 3-layer Meta/Sim/View architecture, fixed-step interpolation, unified math, 2D/3D `RenderSync`, Rapier ECS, Audio, and two-tier testing.
- **[`docs/electron-webgpu.md`](docs/electron-webgpu.md)** — Deep dive on Electron 45 WebGPU flags, privileged `brought://` scheme, sandboxed preload, crash & rotating logs, atomic `userData` storage, TUIO/kiosk/multi-display, Draco subpath hosting, and standalone Web portability.
- **[`docs/logging-and-diagnostics.md`](docs/logging-and-diagnostics.md)** — Unified structured logging (`brought/logging`), Electron rotating `engine.log`/`crash.log`, `SimLogEvent` draining, privacy redaction, and Diagnostic Feedback Bundles for troubleshooting player reports.
- **[`docs/save-system.md`](docs/save-system.md)** — Unified 3-lane crash-safe saving (`brought/save`), CRC32/gzip/BSAV chunks, `.bak` auto-recovery, `createGameSaveCoordinator`, and Ritmo snapshot migrations.
- **[`docs/liveops-meta.md`](docs/liveops-meta.md)** — OOP LiveOps & Meta layer (`brought/liveops`) above Ritmo ECS, `LiveOpsSimBridge` (`prepareRun`/`commitRunOutcome`), safe-integer economy, recurring UTC event schedules, offline-first remote config, and deterministic testing with `FakeLiveOpsClock`.

## License

MIT © [bratyxd](https://github.com/bratyxd)
