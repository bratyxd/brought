---
name: brought
description: "Apply on every task in a game built on the Brought engine (Steam-first Electron-wrapped Vite + Web-ready deterministic 2D/3D engine: Ritmo ECS + PixiJS v8 WebGPU-first 2D + opt-in @pixi/3d + @pixi/sound + optional Rapier physics + Steamworks/Steam Cloud/Steam Deck + opt-in Logging/Saving + Vite 8 + Electron 45). Routes immediately to sibling official Ritmo and PixiJS skills, enforces the strict 2-layer Sim/View boundary, and provides Brought subpath APIs, CLI commands, and critical gotchas."
license: MIT
---

# Brought Engine Skill

Brought **v0.3.0+** is a **lean, Steam-first (Electron-wrapped Vite web build) + Web-ready deterministic 2D/3D TypeScript ECS game engine** bundling **`@typeonce/ritmo@0.30.0`** + **`pixi.js@8.24.0`** (WebGPU-first 2D) + **`@pixi/sound@6.2.0`** + **Steamworks / Steam Cloud / Steam Deck (`brought/steam`)** + **Vite 8** + **Electron 45**, with opt-in **`brought/render3d`** (`@pixi/3d`), **`brought/physics2d`/`3d`** (Rapier `-compat`), **`brought/logging`** (inline Web Worker + async Electron file logs), and **`brought/save`** (inline Web Worker + zero-Base64 binary Electron IPC).

## How to Get / Install Brought

1. **Default (Recommended — All Games & CI)**: Resolve the **latest published release dynamically** (never hardcode an older release!) via `https://github.com/bratyxd/brought/releases/latest/download/release.json` (zero auth, zero API rate limits) or `gh release view --repo bratyxd/brought --json tagName,assets`, then pin the resolved immutable GitHub Release `.tgz` tarball URL in `package.json` (e.g. for `v0.3.0`):
   ```json
   "brought": "https://github.com/bratyxd/brought/releases/download/v0.3.0/brought-0.3.0.tgz"
   ```
   `brought create <dir>` defaults to `--template 2d` and pins the resolved immutable URL automatically (**zero local `engines/brought` clone required**).
2. **Optional `peerDependencies`**: Install only what the game uses — `@pixi/3d` (`brought/render3d`), `@dimforge/rapier2d-compat` (`brought/physics2d`), `@dimforge/rapier3d-compat` (`brought/physics3d`), `steamworks.js` (native Steamworks in Electron). Pure 2D games ship **0 B** of `@pixi/3d`.
3. **Local Engine Development Override Only**: Pass `--engine "file:../../../../engines/brought"` (or temporary `pnpm.overrides`) **ONLY** when modifying Brought itself, then switch back to the pinned GitHub Release `.tgz` URL once tagged.

## Step 1 — Read Sibling Official Skills First (Mandatory)

`brought sync-skills` links all installed official skills side by side inside `.agents/skills/` (or `.claude/skills/`). **Open and follow the relevant sibling skills before writing code** — never rely on memory:

| What you are working on | Read these sibling skills & docs first |
| --- | --- |
| **Any ECS mechanic, schema, save, state machine, netcode, or bug fix** | [`../ritmo/SKILL.md`](../ritmo/SKILL.md) (and its matching `playbooks/*.md` + `references/zod.md`) + `node_modules/@typeonce/ritmo/SETUP.md` + JSDoc in `node_modules/@typeonce/*/src` |
| **Prototyping / Onboarding / Polish / Procedural Assets** | [`../ritmo-prototype/SKILL.md`](../ritmo-prototype/SKILL.md), [`../ritmo-onboarding/SKILL.md`](../ritmo-onboarding/SKILL.md), [`../ritmo-polish/SKILL.md`](../ritmo-polish/SKILL.md), [`../ritmo-pixel-art/SKILL.md`](../ritmo-pixel-art/SKILL.md), [`../ritmo-sounds/SKILL.md`](../ritmo-sounds/SKILL.md), [`../ritmo-music/SKILL.md`](../ritmo-music/SKILL.md), [`../ritmo-fx/SKILL.md`](../ritmo-fx/SKILL.md) |
| **2D sprites, containers, HUD, text, input, filters, assets, performance** | [`../pixijs/SKILL.md`](../pixijs/SKILL.md) (+ topic files in `references/`) |
| **3D / 2.5D scenes (`brought/render3d`), `View3D`, glTF models, lights, shadows, cameras** | [`../pixijs-3d/SKILL.md`](../pixijs-3d/SKILL.md) (+ topic files in `references/`) |
| **Music, SFX, channels, fades, autoplay unlock** | [`../pixijs-sound/SKILL.md`](../pixijs-sound/SKILL.md) (+ topic files in `references/`) |

If any sibling skill link is missing or stale, run `pnpm exec brought sync-skills` (NTFS junctions on Windows / symlinks on POSIX; never copy).

## Step 2 — Subpath Imports & Strict 2-Layer Boundary (`src/sim/` <- `src/view/`)

| Subpath | Allowed in `src/sim/`? | Use for |
| --- | --- | --- |
| `brought` / `brought/core` | **YES (headless-safe)** | Ritmo ECS (`Schema`, `Descriptor`, `Clock`, `Ops`, `Random`, `FixedLoop`, `Events`, `Machine`, `Snapshot`), `@typeonce/ritmo-math` (`Vec2`, `Angle`, `Scalar`, `Box2`, `Segment2`, `Collide2`, `FlowField`), `@typeonce/ritmo-browser` (`Controls`, `InputCapture`, `Keyboard`, `Gamepad`, `Pointer`, `Touch`), `@typeonce/ritmo-netcode`, `zod` (`z`), `codec()`, prebuilt schemas (`vec2Schema`, `vec3Schema`, `quatSchema`, `unitQuatSchema`, `transform2DSchema`, `transform3DSchema`, `deadlineSchema`, `entityHandleSchema`, `randomStateSchema`, `springSchema`, `box2Schema`, `box3Schema`, `sphereSchema`, `ray3Schema`, `planeSchema`, `SimLogEventSchema`), `Ops`-safe 3D math (`Vec3`, `Quat`, `Box3`, `Sphere`, `Ray3`, `Plane`), transform hierarchy & previous-transform systems, `SpatialHash2D/3D`, deterministic A* & rewindable `FlowField`, `ease`/`TickTween`/`ActionBuffer`/`CoyoteWindow`/`createBroughtMultiClock`/`createLevelSpawner`/`valueNoise2D/3D`/steering/`createHostEventConsumer`, Tiled/LDtk parsers, `createBroughtClock`, `defineGameConfig`/`resolveBroughtGameConfig`, `createNoopAudioService`/`createRecordingAudioService`/`createNoopProceduralSfx`/`createNoopLogger`/`createMemorySaveStore`, `getDesktopBridge`/`isDesktopRuntime`, `getSteamBridge`/`isSteamRuntime`. |
| `brought/physics2d`, `brought/physics3d` | **YES (headless-safe; optional peer)** | Inline-WASM Rapier `-compat` (`@dimforge/rapier2d-compat` / `rapier3d-compat`): `initPhysics2D/3D`, `createWorld2D/3D`, `defineCollisionLayers`, `createPhysics2D/3DFragment`, `createPhysics2D/3DSyncSystems`, leak-free `createRewindablePhysics2D/3D`, `rebuildPhysicsWorld2D/3D`, `raycastEntity2D/3D`, `overlapEntities2D/3D`, `moveCharacter2D/3D`, `createHeightfieldCollider3D`. |
| `brought/render` | **NO (`src/view/` only — 2D-only, 0 B `@pixi/3d`)** | Pure 2D WebGPU-first renderer (`createBroughtRenderer`, `ResizeObserver`, context-loss hooks), `PIXI`, `NodeRegistry`, `RenderSync`, `RitmoRender`, `PixiNodeRegistry`, `BroughtPixiNodeRegistry`, `createEntityPicker`, `blendTransform2D`, `applyTransform2D`, `createCamera2D`, `createViewportScaler`, `createAssetScope` (AssetPack-compatible over `PIXI.Assets`), `createDualFilter`, `createQualityTierController`, `createUpdatableScheduler`, `createSpriteAnimator2D`, `createParticleEmitter2D`, `createTilemapRenderer2D`, `HudAnchorContainer`/`VStack`/`HStack`/`WorldLabelLayer`/UI widgets/`createFocusManager`, `createDevOverlay`, `createPhysicsDebugDraw2D`, `createI18n`, `mountFatalErrorOverlay`, `createInputPromptResolver` (includes `'steamdeck'` / `STEAMDECK_GLYPHS`), `createAccessibilityController`. |
| `brought/render3d` | **NO (`src/view/` only; optional peer `@pixi/3d`)** | Side-effect `import '@pixi/3d'` before `app.init()`. Exports `createBroughtRenderer3D`, `resolveDracoDecoderUrl`, `PIXI3D`, `PIXI3DExtras`, `Pixi3DNodeRegistry`, `blendTransform3D`, `applyTransform3D`, `stepPixi3DUpdatables`, `raycastAll3D`, `unprojectPointerToRay3`, `createChaseCamera3D`, `createIsometricCamera3D`, `createDualShaderBit`, `createDualPostEffect`, `applyLightingPreset`, `createModelAnimator3D`, `dissolveModel3D`, `normalizeModel3D`, `createBoneSocketSync`, `disposeModel3DClonedMaterials`, `createAssetScope3D`, `createHeightfieldMesh3D`, `createPhysicsDebugDraw3D`. |
| `brought/steam` | **NO (host/view/tests)** | Universal zero-throw Steam integration: `createSteamService` (graceful no-op on Web/non-Steam), `createMockSteamBridge` (headless Vitest & local dev), `createSteamCloudSaveStore` (`BackupSaveStore` over Steam Cloud with binary encoding, `.bak` rotation & local fallback), `scopeStorageNamespaceForSteam`. |
| `brought/audio` | **NO (`src/view/` only)** | `createBroughtAudioService` (`@pixi/sound` channels, `pauseChannel`/`resumeChannel`, DSP filters, sound sprites, unlock API, polyphony/cooldown caps, mix persistence), `createMusicController` (equal-power crossfade, intro->loop, ducking), `createSpatialAudio2D/3D`, `createProceduralSfx`. |
| `brought/audio/procedural` | **NO (view/Node-safe)** | Zero-`@pixi/sound`, DOM-free Web Audio procedural SFX (`playTone`, `playNoise`, `BiquadFilterNode`, ADSR, `playSequence`, 12 `playPreset` presets). Safe in Node tests. |
| `brought/logging` | **NO (opt-in host/view)** | Optional structured logging (`createBroughtLogger` with opt-in inline Web Worker `worker: true` / `createWorkerLogFormatter`, child categories, lazy data thunks, ring buffer, privacy redactor, console/memory/desktop-IPC sinks), `installGlobalErrorCapture`, `drainSimLogEvents`, and v1 `exportDiagnosticBundle` (optional worker redaction) + `formatDiagnosticSummaryText` + desktop/browser/HTTP delivery. |
| `brought/save` | **NO (opt-in host/view)** | Optional 3-lane crash-safe saving with inline Web Worker offload (`worker: true` default via `createWorkerSaveCodec` + zero-copy `ArrayBuffer` transfers & automatic Node/CSP fallback): `createAutoSaveStore` (zero-Base64 binary Desktop IPC -> IndexedDB -> LocalStorage -> Memory), `createUnifiedSaveSystem` (Raw JSON / CRC32+compressed Envelope with `CompressionStream` -> `'none'` fallback / binary `BSAV` `SaveChunkWriter`/`SaveChunkReader`, per-slot FIFO queue & `.bak` auto-recovery), `createGameSaveCoordinator` (`Snapshot` + migrations + settings + `includeChecksum`), `sanitizeSaveKey`. Plugs directly into `createSteamCloudSaveStore` (`brought/steam`). |
| `brought/electron` | **NO (Node/Electron)** | Desktop & Steam shell (`configureWebGpuForElectron`, `configureElectronForSteam`, `createSteamMainBridge`, `createBroughtDesktopApp`, `brought://` scheme, sync crash logger + async `node:fs/promises` rotating `engine.log` logger with zero `Atomics.wait`, atomic zero-Base64 binary `readBytes`/`writeBytes` `userData` storage with optional Steam-ID scoping, window-state persistence, serialized `setCursorVisible`, multi-display `getDisplays`/`moveToDisplay`) + prebuilt `brought/electron/main` & CJS sandboxed `brought/electron/preload`. |
| `brought/vite` | **NO (`vite.config.ts`)** | `broughtViteConfig(options?)` Vite 8 preset (`outDir: 'dist-web'`, COOP/COEP headers for web & desktop, `ReplayVitePlugin`, `createBroughtDracoPlugin`, dedupe, local `fs.allow`). |
| `brought/testing` | **NO (`tests/` only)** | `@typeonce/ritmo-devtools` re-exports (`Session`, `Invariant`, `Fuzz`, `Replay`, `Desync`, `Determinism`, `Verify`), `stepFixedTicks`, `verifyDeterminism`, `assertDeterministicRun`, `assertSnapshotRoundTrip`, `assertRollbackDeterminism`, `assertSaveMigrations`, `createRecordingAudioService`, `createMemorySaveStore`, `createNoopLogger`, `BROUGHT_WEBGPU_CHROMIUM_ARGS`, `createBroughtBrowserTestOptions`. |
| `brought/config.schema.json` | JSON Schema | Draft 2020-12 `$schema` for `brought.config.json` IDE autocomplete & validation. |

## Step 3 — Critical Brought Gotchas

1. **Strict 2-Layer Simulation Purity**: Never import `brought/render`, `brought/render3d`, `brought/audio`, `brought/steam`, `brought/electron`, `brought/logging`, `brought/save`, Pixi, or DOM/storage APIs into `src/sim/`. Keep `.oxlintrc.json` **flat** (no `"extends"`) with all **22 `ritmo/*` rules** and all 10 blocked packages in `ritmo/keep-simulation-headless`: `["brought/render", "brought/render3d", "brought/audio", "brought/steam", "brought/electron", "brought/logging", "brought/save", "pixi.js", "@pixi/3d", "@pixi/sound"]`.
2. **2D-First vs Opt-In 3D Split**: Use `brought/render` (`createBroughtRenderer`) for 2D games so **0 B of `@pixi/3d`** enters Steam or Web bundles. Only import `brought/render3d` (`createBroughtRenderer3D`) and install optional peer `@pixi/3d` when building a 3D / 2.5D game.
3. **Headless Regression Tests**: Write or update headless Vitest tests under `tests/` using `brought/testing` (and `createMockSteamBridge` from `brought/steam` for Steam paths) on every mechanic, refactor, or bug fix.
4. **WebGPU First & Dual WGSL+GLSL Shaders**: Defaults to `preference: ['webgpu', 'webgl']` (never `'canvas'`). Use `createDualFilter` (`brought/render`) and `createDualShaderBit`/`createDualPostEffect` (`brought/render3d`) so every custom shader ships BOTH WGSL (`gpu`) and GLSL (`gl`).
5. **Never Clear or Hide `view3d.root` (3D)**: `view3d.root` owns `view3d.camera`. Mount all 3D entities under `renderer.world3d` via `Pixi3DNodeRegistry` (`brought/render3d`).
6. **One `NodeRegistry` Per `RenderSync.system`**: Never share a registry across two `RenderSync.system` calls. Sync 3D transforms via `blendTransform3D` + `applyTransform3D` (never mix Euler `rotation` with `quaternion` writes).
7. **Own the Frame Loop (`autoUpdate: false`) & VSync On by Default**: Pass `autoUpdate: false` to animated Pixi/`@pixi/3d` actors and step via `createUpdatableScheduler()` / `stepPixi3DUpdatables` before `renderer.renderFrame()`. Keep VSync enabled on Web & Electron (never `--disable-gpu-vsync` / `--disable-frame-rate-limit`; drive via `requestAnimationFrame` / Ritmo `FixedLoop`; no fake Web "VSync Off" toggle).
8. **2D HUD Over 3D**: Keep `hudLayer` mounted **after** `view3d`. Use `BitmapText` for changing HUD counters, `eventMode = 'static'` on controls, and `'none'` on passive overlays.
9. **Offline Draco (3D Only)**: For 3D games using Draco meshes, run `pnpm exec brought draco` to self-host Draco `1.5.7` in `public/draco/` and pass `dracoDecoderPath` to `createBroughtRenderer3D` (`resolveDracoDecoderUrl` keeps relative URLs working on Electron `brought://` and Web subpaths). Pure 2D games do not need Draco.
10. **Standard Pixi `Assets` / AssetPack + Safe Disposal**: Use `PIXI.Assets` + `createAssetScope` (`brought/render`) / `createAssetScope3D` (`brought/render3d`). Destroy subtrees with `destroy({ children: true })`, clean cloned `Model3D` materials via `disposeModel3DClonedMaterials`, and unload via `await Assets.unload(key)`.
11. **Audio & Netcode Events**: Simulation emits events (`Game.System.writeEvent`). Read in `src/view/` via `Game.System.readEvent` / `Events.reader` (single-player) or `session.events(desc).confirmed()` / `createHostEventConsumer` (netcode). Never import `brought/audio` in Node tests (use `createRecordingAudioService()` / `createNoopAudioService()`).
12. **Steam-First + Web Parity**: Use `createSteamService()` (`brought/steam`) for achievements, stats, rich presence, Steam Deck OSK (`showGamepadTextInput`), and `createSteamCloudSaveStore()` for Steam Cloud saves — all degrade cleanly to no-ops/local storage on Web. Wire **both Gamepad and Keyboard** by default, use `'steamdeck'` prompt glyphs (`STEAMDECK_GLYPHS`) in `createInputPromptResolver`, and hook `visibilitychange` + `pagehide` alongside `beforeunload` for Alt-Tab / Steam Overlay / tab-switch lifecycle cleanup.
13. **Opt-In Logging & Saving (Best Practices When Used)**: `brought/logging` and `brought/save` are optional (`--logging`, `--save`). When used: route logs via `createBroughtLogger` (optional `worker: true` inline Web Worker for non-urgent formatting/redaction while keeping `error`/`fatal` synchronous) + `SimLogEventSchema`/`drainSimLogEvents` + redacted `exportDiagnosticBundle` (dispose `logger` last), and route persistent saves via `brought/save` (`createAutoSaveStore` using zero-Base64 binary Electron IPC or `createSteamCloudSaveStore` + `createUnifiedSaveSystem` with default inline Web Worker `worker: true`, `.bak` recovery, and automatic `CompressionStream` -> `'none'` fallback on write; pass `includeChecksum: false` on fast autosaves in `createGameSaveCoordinator`) instead of raw `localStorage`.
14. **TypeScript, pnpm 12 & Desktop Portability**: Keep `"noErrorTruncation": false`, `"lib": ["ESNext"]`, `"types": ["@types/web", "node"]`, locked `@typeonce/ritmo*` (`0.30.0`), and (for desktop/Steam builds) `pnpm-workspace.yaml` with `allowBuilds: { electron: true, electron-winstaller: true }` + `nodeLinker: hoisted`. Guard desktop/Steam UI behind `isDesktopRuntime()` / `isSteamRuntime()`.

## Step 4 — CLI & Verification Checklist

```sh
pnpm exec brought create <dir> [--template 2d|3d|mixed] [--physics] [--audio] [--netcode] [--steam] [--logging] [--save] [--web-only]
pnpm exec brought doctor              # Audit Node, pnpm >= 12, TS, Zod, optional peers, locked Ritmo, flat .oxlintrc.json, skills, config
pnpm run check                        # tsc --noEmit + oxlint --type-aware + ritmo-devtools lint src/lint.ts + vitest run
pnpm exec brought dev                 # Lean WebGPU-first browser dev (Vite 8 + ReplayVitePlugin + optional COOP/COEP)
pnpm exec brought dev --desktop       # Electron 45 WebGPU desktop dev (Borderless + F11 + Steam/Desktop bridge)
pnpm exec brought preview --base /subpath/ --coop  # Verify subpath + SharedArrayBuffer portability locally
pnpm exec brought draco --check       # Verify self-hosted Draco 1.5.7 decoders in public/draco/ (3D games)
pnpm exec brought build --steam       # Lean Vite bundle + unpacked SteamPipe-ready Electron depot
pnpm exec brought build --web --zip   # Standalone Web build -> dist-web/ (+ itch.io ZIP)
pnpm exec brought build --desktop     # Native desktop installers via electron-builder (--platform/--arch/--unpack)
pnpm exec brought scan src/sim/index.ts            # ritmo-devtools determinism dependency scan
pnpm exec brought verify                           # ritmo-devtools cross-engine replay verification
pnpm exec brought keyboard                         # ritmo-devtools keyboard accessibility audit
pnpm exec brought layout                           # ritmo-devtools responsive layout audit
pnpm exec brought clean [--dry-run]   # Remove dist-web/, release/, .replays/
```

For rendering changes, run Playwright / `@vitest/browser-playwright` visual checks with `BROUGHT_WEBGPU_CHROMIUM_ARGS` (`800×600`, `isolate: false`) asserting `app.renderer.name` explicitly; for desktop/Steam changes, verify `brought dev --desktop --smoke 3000` exits `0` with `isSecureContext: true`, `hasNavigatorGpu: true`, `canvasCount >= 1`, and `errors: []`.

## Step 5 — Git & Worktree Workflow for Game Development

1. **Initialize Git Immediately**: Run `git init` immediately when starting a new standalone game before making gameplay changes.
2. **Small Milestone Commits**: Commit cleanly after each passing `pnpm run check` milestone (scaffold, core sim, rendering, audio/juice, Steam/save, QA fixes).
3. **Parallel Feature Worktrees**: Isolate independent parallel features in git worktrees (`git worktree add -b feat/<name> ../<game>-wt-<name> main`), merge cleanly back to `main`, re-run `pnpm run check`, and remove merged worktrees (`git worktree remove ...`).
