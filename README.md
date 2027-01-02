# Brought

**Brought** ([github.com/bratyxd/brought](https://github.com/bratyxd/brought)) is a **lean, Steam-first (Electron-wrapped Vite web build) + Web-ready deterministic 2D/3D TypeScript ECS game engine** that ships desktop Steam releases and standalone static Web builds from a single codebase.

- **Deterministic ECS Core (`brought/core`)**: [`@typeonce/ritmo@0.30.0`](https://github.com/typeonce-dev/ritmo) (`ritmo`, `ritmo-math`, `ritmo-browser`, `ritmo-render`, `ritmo-pixi`, `ritmo-netcode`, `ritmo-devtools`, `@typeonce/oxlint-plugin-ritmo`) + `zod@4.6.7`, unified 2D/3D `Ops`-safe math, transform hierarchies, spatial hashes, A* pathfinding, and Tiled/LDtk tilemap parsers
- **Lean 2D Rendering (`brought/render`) + Opt-In 3D (`brought/render3d`)**: [`pixi.js@8.24.0`](https://pixijs.com/) WebGPU-first 2D rendering with **zero `@pixi/3d` pulled into 2D bundles**, plus opt-in official [`@pixi/3d@0.2.1`](https://github.com/pixijs/3d) (NOT legacy `pixi3d`) via `brought/render3d` when building 3D / 2.5D games — complete with cameras, viewport scaler, AssetPack-compatible asset scopes, dual WGSL+GLSL shaders, Steam Deck / controller prompt glyphs, UI widgets, and debug overlays
- **Steam-First Desktop & Web Parity (`brought/steam`, `brought/electron`)**: First-class Electron 45 + Steamworks SDK integration (`steamworks.js` optional peer) covering achievements, stats, rich presence, Steam Cloud saves, Steam-ID-scoped storage, Steam Overlay safety, Steam Deck / Linux GameScope & on-screen keyboard support, and unpacked SteamPipe depot builds (`brought build --steam`) — with automatic zero-throw Web/offline fallback
- **Audio (`brought/audio`, `brought/audio/procedural`)**: [`@pixi/sound@6.2.0`](https://github.com/pixijs/sound) behind a runtime-agnostic `AudioService` with channel pause/DSP filters/sprites/polyphony, equal-power music crossfading, 2D/3D spatial audio, and a Node-safe Web Audio procedural SFX synth
- **Opt-In Headless Physics (`brought/physics2d`, `brought/physics3d`)**: Optional peer `@dimforge/rapier2d-compat` & `@dimforge/rapier3d-compat` (inline base64 WASM) with Ritmo ECS sync fragments, typed collision layers, leak-free rollback rewind, raycasts/character controllers, and 3D heightfield colliders
- **Opt-In Background-Worker Logging & 3-Lane Saving (`brought/logging`, `brought/save`)**: Optional Bring-inspired structured logging + privacy-redacted Diagnostic Feedback Bundles (with opt-in inline Web Worker offload & async `node:fs/promises` Electron file logs), and optional 3-lane crash-safe CRC32/compressed/BSAV saving with inline Web Worker offload (`worker: true` default), zero-Base64 binary Electron storage IPC, `.bak` recovery, and plug-and-play `createSteamCloudSaveStore`
- **Toolchain & Runtime**: `vite@8` + `electron@45` (Chromium 156 / Dawn WebGPU) + `electron-builder@26` + `vitest@5` + `typescript@7` on **Node 24 + pnpm 12**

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
> 3. **The official PixiJS, `@pixi/sound`, and (for 3D) `@pixi/3d` agent skills** (version-locked inside `node_modules`):
>    - `node_modules/pixi.js/skills/pixijs/SKILL.md`
>    - `node_modules/@pixi/sound/skills/pixijs-sound/SKILL.md`
>    - `node_modules/@pixi/3d/skills/pixijs-3d/SKILL.md` (when `@pixi/3d` is installed)
>
> Run `brought sync-skills` in every Brought game project to automatically link all installed skills into `.agents/skills/` (NTFS directory junctions on Windows, symlinks on macOS/Linux — never stale copies).

---

## Core Architecture & Defaults

### 1. Clean 2-Layer Architecture (`src/sim/` <- `src/view/`)
- **`src/sim/` (Pure Deterministic Ritmo ECS Simulation)**: Schemas, components, resources, state machines, events (`SimLogEventSchema`), fixed-step `Clock`, unified 2D/3D `Ops` math, `Random`, and optional Rapier `-compat` physics. **Zero** PixiJS, `@pixi/3d`, `@pixi/sound`, Steam, logging, save I/O, DOM, or Electron imports. Enforced by all **22 `ritmo/*` Oxlint rules** and `ritmo-devtools lint src/lint.ts`.
- **`src/view/` & Host (`src/main.ts`)**: Lean 2D PixiJS v8 (`brought/render`) or opt-in 3D (`brought/render3d`), `@pixi/sound` audio, Gamepad + Keyboard input capture (`@typeonce/ritmo-browser`), `visibilitychange`/`pagehide` lifecycle hooks, Steamworks/Steam Cloud (`brought/steam`), and opt-in `brought/logging` / `brought/save`.
- **`tests/` (Headless Regression Tests)**: Write or update headless Vitest tests under `tests/` (`brought/testing` + `createMockSteamBridge`) on every mechanic, refactor, or bug fix — catching regressions immediately in Node via `pnpm run check` without needing a browser or GPU.

### 2. WebGPU Top Priority & VSync-On-by-Default
- **Steam / Electron Desktop**: Electron 45 enables WebGPU out of the box (Dawn D3D12/Metal/Vulkan + privileged secure `brought://` scheme), with Steam Overlay-safe presentation, Steam Deck / GameScope support, borderless fullscreen default (`F11` toggles to `1280×720` windowed), single-instance lock, window-state persistence, crash logging, and atomic `userData` storage.
- **Standalone Web (`dist-web/`)**: Initializes PixiJS with `preference: ['webgpu', 'webgl']` — **WebGPU first**, falling back to **WebGL2 ONLY when WebGPU is unavailable**. Software `'canvas'` is strictly forbidden.
- **VSync On by Default**: Never add `--disable-gpu-vsync` or `--disable-frame-rate-limit` to default Electron Chromium flags, always drive rendering via `requestAnimationFrame` / Ritmo `FixedLoop`, and do not expose a fake "VSync Off" toggle on Web. `targetFps` (default `60` Hz) sets the fixed simulation tick rate while display presentation stays VSync-locked with interpolated transforms (`RenderSync.interpolate`).

### 3. Lean Defaults & Optional Peers
- `brought create` defaults to **`--template 2d`** with a crisp, fast-booting `src/main.ts` wiring Gamepad + Keyboard input and `visibilitychange`/`pagehide` lifecycle hooks — zero forced logging, save, or 3D boilerplate.
- Heavy or platform-specific packages are **optional `peerDependencies`** installed only when opted in:
  - `@pixi/3d` (`>=0.2.1`) — only for `brought/render3d` (`--template 3d|mixed`)
  - `@dimforge/rapier2d-compat` (`>=0.21.0`) — only for `brought/physics2d` (`--physics`)
  - `@dimforge/rapier3d-compat` (`>=0.21.0`) — only for `brought/physics3d` (`--physics`)
  - `steamworks.js` (`>=0.3.0`) — optional native Steamworks binding in Electron (`--steam`; degrades cleanly to no-op if absent)

---

## How to Get / Install Brought

1. **Default (Recommended — All Brought Games & CI)**:
   - Resolve the **latest published release dynamically** via `https://github.com/bratyxd/brought/releases/latest/download/release.json` (zero auth, zero API rate limits) or `gh release view --repo bratyxd/brought --json tagName,assets` (never hardcode an older version), then pin the resolved immutable GitHub Release `.tgz` tarball URL in your game's `package.json` (e.g. for `v0.3.0`):
     ```json
     "brought": "https://github.com/bratyxd/brought/releases/download/v0.3.0/brought-0.3.0.tgz"
     ```
   - `brought create <dir>` sets the resolved immutable release URL automatically — **zero local `engines/brought` clone or side-by-side CI checkout required**.
2. **Local Engine Development Override Only**:
   - Pass `--engine "file:../../../../engines/brought"` (or temporary `pnpm.overrides`) **ONLY** when actively modifying Brought itself, then switch back to the pinned GitHub Release `.tgz` URL once tagged.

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
| `brought create <dir> [--template 2d\|3d\|mixed] [--physics] [--audio] [--netcode] [--steam] [--logging] [--save] [--web-only] [--engine <spec>] [--name <title>] [--force]` | Scaffolds a lean ECS Brought game (defaults to **`--template 2d`** with zero `@pixi/3d`, Gamepad + Keyboard input, `visibilitychange`/`pagehide` hooks, flat 22-rule `.oxlintrc.json`, `brought.config.json`, `AGENTS.md`, and linked `.agents/skills/`). Opt in to 3D, physics, audio, netcode, Steam, logging, or 3-lane saves only when needed, or pass `--web-only` to skip Electron entirely. |
| `brought sync-skills [--dir <dir>] [--force]` | Links installed official agent skills (`brought` + 8 Ritmo + `pixijs` + `pixijs-sound`, plus `pixijs-3d` when `@pixi/3d` is installed) into `.agents/skills/`. |
| `brought dev [--desktop] [--port <p>] [--host <h>] [--devtools] [--smoke <ms>] [--source]` | Starts Vite 8 dev server (with `ReplayVitePlugin` & optional COOP/COEP); add `--desktop` to launch the Electron 45 WebGPU desktop shell. |
| `brought build [--steam] [--web] [--desktop] [--unpack] [--platform <p>] [--arch <a>] [--publish <pol>] [--zip] [--base <path>] [--sourcemap]` | Builds lean static Web (`dist-web/`, `--web --zip` for itch.io ZIP), **unpacked SteamPipe depot** (`--steam`), or packaged Electron installers (`--desktop`). |
| `brought preview [--port <p>] [--host <h>] [--coop] [--base </subpath/>]` | Previews built `dist-web/` locally under a simulated subpath and optional COOP/COEP headers. |
| `brought draco [--check] [--from <dir>] [--out <dir>]` | Installs or verifies self-hosted Draco 1.5.7 decoders in `public/draco/` for 3D projects using `brought/render3d` + Draco glTF/GLB. |
| `brought clean [--dry-run]` | Safely removes `dist-web/`, `release/`, and `.replays/`. |
| `brought doctor [--dir <dir>] [--json]` | Audits Node, pnpm >= 12, TS, Zod >= 4, locked Ritmo versions, optional peers (Rapier/`@pixi/3d`), `oxlint-tsgolint`, flat `.oxlintrc.json`, skills, `brought.config.json` (including Steam readiness), and Electron (cleanly skips desktop checks on `--web-only` games). |
| `brought scan \| verify \| keyboard \| layout` | Passthrough wrappers for `@typeonce/ritmo-devtools` determinism scan, cross-engine replay verification, keyboard a11y audit, and responsive layout audit. |

### Typical Game Workflow

```sh
# 1. Create a lean 2D Steam + Web game (defaults to --template 2d; add --steam, --physics, --save, --logging, or --template 3d as needed)
pnpm exec brought create ../my-game --steam --save
cd ../my-game
pnpm install

# 2. Verify agent skill links & run environment diagnostics
pnpm exec brought sync-skills
pnpm exec brought doctor

# 3. Develop in browser (WebGPU-first) or Electron 45 desktop (WebGPU + Borderless + Steam bridge)
pnpm exec brought dev
pnpm exec brought dev --desktop

# 4. Run full verification (typecheck + 22-rule oxlint + ritmo-devtools lint + headless tests)
pnpm run check

# 5. Ship unpacked SteamPipe depot and standalone Web ZIP
pnpm exec brought build --steam
pnpm exec brought build --web --zip
```

---

## Subpath Exports

Brought ships as a single publishable ESM package with tree-shakeable subpath exports enforcing the **Simulation vs. View vs. Host** boundary at the import level:

| Subpath | Runtime Environment | Purpose & Key Exports |
| --- | --- | --- |
| `brought` | **Headless-safe** (`src/sim/` safe) | Root re-export of shared types/defaults + `brought/core` ONLY. |
| `brought/core` | **Headless-safe** (`src/sim/` safe) | `@typeonce/ritmo`, `ritmo-math`, `ritmo-browser` (`Controls`/`InputCapture`/`Keyboard`/`Gamepad`/`Pointer`/`Touch`), `ritmo-netcode`, `zod` (`z`), `codec()`, prebuilt schemas (`vec2Schema`, `vec3Schema`, `quatSchema`, `unitQuatSchema`, `transform2DSchema`, `transform3DSchema`, `deadlineSchema`, `entityHandleSchema`, `randomStateSchema`, `springSchema`, `box2Schema`, `box3Schema`, `sphereSchema`, `ray3Schema`, `planeSchema`, `SimLogEventSchema`), `Ops`-safe 3D math (`Vec3`, `Quat`, `Box3`, `Sphere`, `Ray3`, `Plane`), transform hierarchies & previous-transform systems, `SpatialHash2D/3D`, deterministic A* & rewindable `FlowField`, easings/`TickTween`/`ActionBuffer`/`CoyoteWindow`/`createBroughtMultiClock`/`createLevelSpawner`/`valueNoise2D/3D`/steering/`createHostEventConsumer`, Tiled/LDtk parsers, `createBroughtClock`, `defineGameConfig`/`resolveBroughtGameConfig`, `createNoopAudioService`/`createRecordingAudioService`/`createNoopProceduralSfx`/`createNoopLogger`/`createMemorySaveStore`, `getDesktopBridge`/`isDesktopRuntime`, `getSteamBridge`/`isSteamRuntime`. |
| `brought/physics2d`, `brought/physics3d` | **Headless-safe** (optional peers) | Inline-WASM Rapier `-compat` (`initPhysics2D/3D`, `createWorld2D/3D`, `defineCollisionLayers`, ECS sync fragments & systems, leak-free `createRewindablePhysics2D/3D`, `rebuildPhysicsWorld2D/3D`, raycasts/character controllers, 3D heightfield colliders). |
| `brought/render` | **Client / View (2D-only)** | Pure 2D PixiJS v8 WebGPU-first rendering (**0 B `@pixi/3d`**): `createBroughtRenderer`, `PIXI`, `NodeRegistry`, `RenderSync`, `RitmoRender`, `PixiNodeRegistry`, `BroughtPixiNodeRegistry`, `createEntityPicker`, `blendTransform2D`, `applyTransform2D`, `createCamera2D`, `createViewportScaler`, `createAssetScope`, `createDualFilter`, `createQualityTierController`, `createUpdatableScheduler`, `createSpriteAnimator2D`, `createParticleEmitter2D`, `createTilemapRenderer2D`, HUD layout/widgets/`createFocusManager`, `createDevOverlay`, `createPhysicsDebugDraw2D`, `createI18n`, `mountFatalErrorOverlay`, `createInputPromptResolver` (with `'steamdeck'` / `STEAMDECK_GLYPHS`), `createAccessibilityController`. |
| `brought/render3d` | **Client / View (opt-in 3D peer)** | Side-effect imports `@pixi/3d` before `app.init()`. Exports `createBroughtRenderer3D`, `resolveDracoDecoderUrl`, `PIXI3D`, `PIXI3DExtras`, `Pixi3DNodeRegistry`, `blendTransform3D`, `applyTransform3D`, `stepPixi3DUpdatables`, `raycastAll3D`, `unprojectPointerToRay3`, `createChaseCamera3D`, `createIsometricCamera3D`, `createDualShaderBit`, `createDualPostEffect`, `applyLightingPreset`, `createModelAnimator3D`, `dissolveModel3D`, `normalizeModel3D`, `createBoneSocketSync`, `disposeModel3DClonedMaterials`, `createAssetScope3D`, `createHeightfieldMesh3D`, `createPhysicsDebugDraw3D`. |
| `brought/steam` | **Host / View / Tests** | Universal zero-throw Steamworks facade: `createSteamService` (graceful Web/offline no-op), `createMockSteamBridge` (headless tests/dev), `createSteamCloudSaveStore` (`BackupSaveStore` for `brought/save` with automatic local fallback), `scopeStorageNamespaceForSteam`. |
| `brought/audio` | **Client / View only** | `@pixi/sound@6.2.0` `AudioService` (`createBroughtAudioService` with channel pause/filters/sprites/unlock/polyphony/mix persistence), `createMusicController` (equal-power crossfade & ducking), `createSpatialAudio2D/3D`, `createProceduralSfx`. |
| `brought/audio/procedural` | **Client / Node-safe** | Standalone zero-`@pixi/sound` Web Audio procedural synth (`playTone`, `playNoise`, `BiquadFilterNode`, ADSR, `playSequence`, 12 built-in presets). |
| `brought/logging` | **Opt-in Host / View** | Optional structured logging (`createBroughtLogger` with opt-in inline Web Worker `worker: true` / `createWorkerLogFormatter`, `installGlobalErrorCapture`, `createConsoleSink`/`createDesktopIpcSink`, `drainSimLogEvents`, privacy `redactDiagnosticData`, v1 `exportDiagnosticBundle` with optional worker redaction + `formatDiagnosticSummaryText` + desktop/browser/HTTP delivery). |
| `brought/save` | **Opt-in Host / View** | Optional 3-lane crash-safe saving with inline Web Worker offload (`worker: true` default via `createWorkerSaveCodec` + zero-copy `ArrayBuffer` transfers & automatic Node/CSP fallback): `createAutoSaveStore` (zero-Base64 binary Desktop IPC -> IndexedDB -> LocalStorage -> Memory), `createUnifiedSaveSystem` (Raw / CRC32+compressed Envelope with `CompressionStream` -> `'none'` fallback / binary `BSAV` `SaveChunkWriter`+`SaveChunkReader` with `.bak` recovery), `createGameSaveCoordinator` (`includeChecksum` option), `sanitizeSaveKey`. |
| `brought/electron` | **Node / Electron Main** | `configureWebGpuForElectron`, `configureElectronForSteam`, `createSteamMainBridge`, `registerBroughtScheme`, `mountBroughtProtocol`, `createBroughtDesktopApp`, `createElectronLogManager` (async `node:fs/promises` 10k-line `engine.log` + sync crash-safe `crash.log` + `diagnostics/`), `createCrashLogger`, `createUserDataStorageManager` (atomic + zero-Base64 `readBytes`/`readBackupBytes`/`writeBytes` + Steam-ID scoping + `readWithMeta`/`readBackup`), window-state persistence, multi-display/cursor controls, `brought/electron/main`, CJS sandboxed `brought/electron/preload`. |
| `brought/wall/sim`, `brought/wall`, `brought/electron/tuio` | **Isolated Opt-In (0 B in Steam/Web)** | Optional interactive-wall / TUIO 1.1 subpaths completely decoupled from `brought/core`, `brought/electron`, and `preload.cjs`: `brought/wall/sim` (**headless-safe** `src/sim/` types, `wallToStage`, `WallSimInput.scripted`), `brought/wall` (host/view-only OSC 1.0 codec, `TuioParser`, `WallInput` WebSocket/`postMessage`/pointer/duck-typed TUIO bridge drivers), and `brought/electron/tuio` (Node/Electron-only zero-dep `createTuioUdpReceiver`, `createTuioUdpSender`, `createTuioWebSocketRelay`). |
| `brought/vite` | **Node (Vite config)** | `broughtViteConfig(options?)` Vite 8 preset (`outDir: 'dist-web'`, COOP/COEP headers, `ReplayVitePlugin`, `createBroughtDracoPlugin`, dedupe, `server.fs.allow`). |
| `brought/testing` | **Node / Test Runner** | `@typeonce/ritmo-devtools` re-exports (`Session`, `Invariant`, `Fuzz`, `Replay`, `Desync`, `Determinism`, `Verify`), `stepFixedTicks`, `verifyDeterminism`, `assertDeterministicRun`, `assertSnapshotRoundTrip`, `assertRollbackDeterminism`, `assertSaveMigrations`, `createRecordingAudioService`, `createMemorySaveStore`, `createNoopLogger`, Playwright WebGPU helpers (`BROUGHT_WEBGPU_CHROMIUM_ARGS`, `createBroughtBrowserTestOptions`). |
| `brought/config.schema.json` | JSON Schema | Draft 2020-12 `$schema` for `brought.config.json`. |

---

## GitHub Release Tarball Distribution & Local Engine Overrides

Brought ships as a single publishable ESM package with prebuilt `dist/`, `skills/`, `docs/`, `AGENTS.md`, and `brought.config.schema.json` packed into every release tarball:

1. **Reference the pinned GitHub Release `.tgz` tarball and required peer/dev packages in `package.json`** (automatically generated by `brought create`):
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
       "build:web": "brought build --web --zip",
       "build:steam": "brought build --steam",
       "check": "tsc --noEmit && oxlint --type-aware && ritmo-devtools lint src/lint.ts && vitest run"
     },
     "dependencies": {
       "@typeonce/ritmo": "0.30.0",
       "@typeonce/ritmo-browser": "0.30.0",
       "brought": "https://github.com/bratyxd/brought/releases/download/v0.3.0/brought-0.3.0.tgz",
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
   > Keep `electron` and `electron-builder` in the game's own `devDependencies` for Steam/desktop builds (omit them in `--web-only` projects). Add optional peers (`@pixi/3d`, `@dimforge/rapier2d-compat`, `@dimforge/rapier3d-compat`, `steamworks.js`) only when used.
2. **Add `pnpm-workspace.yaml` in Steam/desktop game roots** (required by pnpm 12 + Windows `electron-builder` ASAR):
   ```yaml
   allowBuilds:
     electron: true
     electron-winstaller: true
   nodeLinker: hoisted
   ```
3. **Use `broughtViteConfig()` in `vite.config.ts`**: automatically configures `resolve.dedupe`, COOP/COEP headers, `ReplayVitePlugin`, Draco verification (when 3D/Draco is used), and `server.fs.allow`.
4. **Temporary Local Engine Development Override Only**: When actively modifying Brought itself (`D:\personal\engines\brought`), build the engine (`pnpm run build`) and temporarily pass `--engine "file:../../../../engines/brought"` (or temporary `pnpm.overrides`), then switch back to the pinned GitHub Release `.tgz` URL once tagged.

---

## Continuous Integration & Releases

Engine changes and `v*` release tags are validated automatically on Windows (`windows-latest`) via [`.github/workflows/ci.yml`](.github/workflows/ci.yml):
- **`check` job**: `pnpm install --frozen-lockfile`, `pnpm run build`, `pnpm run check` (`typecheck`, `lint`, and Vitest suite), and an **Electron preload sandbox purity gate** verifying `dist/electron/preload.cjs` uses strictly `require("electron")` with zero Node built-ins or ESM imports.
- **`release` job** (runs on `v*` tags after `check` passes): verifies `v<package.json version>` matches the tag, rebuilds and re-verifies preload purity, runs `pnpm pack`, generates `SHA256SUMS.txt` + `release.json` (`{ version, tag, tarballUrl, sha256, releasedAt }`), and publishes `brought-<version>.tgz`, `SHA256SUMS.txt`, and `release.json` to the GitHub Release (accessible at `https://github.com/bratyxd/brought/releases/latest/download/release.json`).

---

## Documentation Index

- **[`AGENTS.md`](AGENTS.md)** — Authoritative AI-agent implementation guide (reading order, 2-layer rules, 2D vs opt-in 3D rendering, Steam-first + Web workflow, optional logging/saving, verification loop).
- **[`skills/brought/SKILL.md`](skills/brought/SKILL.md)** — Agent Skills spec skill auto-linked into `.agents/skills/brought` in every game.
- **[`docs/architecture.md`](docs/architecture.md)** — Deep dive on the 2-layer Sim/View architecture, 2D/3D render split, fixed-step interpolation, unified math, optional Rapier ECS, Audio, Steam integration, and two-tier testing.
- **[`docs/electron-webgpu.md`](docs/electron-webgpu.md)** — Deep dive on Electron 45 WebGPU, Steamworks SDK bridge, Steam Overlay & Steam Deck / GameScope, SteamPipe unpacked depot builds (`brought build --steam`), `brought://` scheme, sandboxed preload, and standalone Web portability.
- **[`docs/logging-and-diagnostics.md`](docs/logging-and-diagnostics.md)** — Opt-in structured logging (`brought/logging`), Electron rotating `engine.log`/`crash.log`, `SimLogEvent` draining, privacy redaction, and Diagnostic Feedback Bundles.
- **[`docs/save-system.md`](docs/save-system.md)** — Opt-in 3-lane crash-safe saving (`brought/save`), CRC32/BSAV chunks, `CompressionStream` fallback, `.bak` auto-recovery, `createSteamCloudSaveStore`, and Ritmo snapshot migrations.

## License

MIT © [bratyxd](https://github.com/bratyxd)
