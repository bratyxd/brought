---
name: brought
description: "Apply on every task in a game built on the Brought engine (Ritmo ECS + PixiJS v8 + official @pixi/3d WebGPU-first + @pixi/sound + Rapier physics + Unified Logging/Saving/LiveOps + TUIO wall input + Vite 8 + Electron 45). Routes immediately to sibling official Ritmo and PixiJS skills, enforces strict 3-layer Meta/Sim/View architecture, and provides Brought subpath APIs, CLI commands, and critical gotchas."
license: MIT
---

# Brought Engine Skill

Brought **v0.2.2** bundles **`@typeonce/ritmo@0.30.0`** (deterministic ECS) + **`pixi.js@8.24.0`** + official **`@pixi/3d@0.2.1`** (WebGPU-first 2D/2.5D/3D) + **`@pixi/sound@6.2.0`** + **Rapier `-compat`** physics + **Unified Logging/Diagnostics (`brought/logging`)** + **Unified 3-Lane Saving (`brought/save`)** + **OOP LiveOps (`brought/liveops`)** + **TUIO 1.1 Wall Input (`brought/wall`, `brought/wall/sim`)** + **Vite 8** + **Electron 45**.

## How to Get / Install Brought

1. **Default (Recommended — All Games & CI)**: Pin the latest immutable GitHub Release `.tgz` tarball URL in `package.json`:
   ```json
   "brought": "https://github.com/bratyxd/brought/releases/download/v0.2.2/brought-0.2.2.tgz"
   ```
   Check the latest published tag anytime via `gh release view --repo bratyxd/brought --json tagName` or `https://github.com/bratyxd/brought/releases`. `brought create <dir>` defaults `--engine` to this URL automatically — **zero local clone of `engines/brought` required** (exact version pinning, pnpm global store hardlinking, zero side-by-side checkout in CI).
2. **Local Engine Development Override Only**: Pass `--engine "file:../../../../engines/brought"` (or add a temporary `pnpm.overrides` entry) **ONLY** when actively modifying Brought itself, then switch back to the pinned GitHub Release `.tgz` tarball URL once tagged.

## Step 1 — Read Sibling Official Skills First (Mandatory)

`brought sync-skills` links all 12 official skills side by side inside `.agents/skills/` (or `.claude/skills/`). **Open and follow the relevant sibling skills before writing code** — never rely on memory:

| What you are working on | Read these sibling skills & docs first |
| --- | --- |
| **Any ECS mechanic, schema, save, state machine, netcode, or bug fix** | [`../ritmo/SKILL.md`](../ritmo/SKILL.md) (and its matching `playbooks/*.md` + `references/zod.md`) + `node_modules/@typeonce/ritmo/SETUP.md` + JSDoc in `node_modules/@typeonce/*/src` |
| **Prototyping / Onboarding / Polish / Procedural Assets** | [`../ritmo-prototype/SKILL.md`](../ritmo-prototype/SKILL.md), [`../ritmo-onboarding/SKILL.md`](../ritmo-onboarding/SKILL.md), [`../ritmo-polish/SKILL.md`](../ritmo-polish/SKILL.md), [`../ritmo-pixel-art/SKILL.md`](../ritmo-pixel-art/SKILL.md), [`../ritmo-sounds/SKILL.md`](../ritmo-sounds/SKILL.md), [`../ritmo-music/SKILL.md`](../ritmo-music/SKILL.md), [`../ritmo-fx/SKILL.md`](../ritmo-fx/SKILL.md) |
| **2D sprites, containers, HUD, text, input, filters, assets, performance** | [`../pixijs/SKILL.md`](../pixijs/SKILL.md) (+ topic files in `references/`) |
| **3D / 2.5D scenes, `View3D`, glTF models, lights, shadows, cameras, instancing** | [`../pixijs-3d/SKILL.md`](../pixijs-3d/SKILL.md) (+ topic files in `references/`) |
| **Music, SFX, channels, fades, autoplay unlock** | [`../pixijs-sound/SKILL.md`](../pixijs-sound/SKILL.md) (+ topic files in `references/`) |

If any sibling skill link is missing or stale, run `pnpm exec brought sync-skills` (links via NTFS junctions on Windows / symlinks on POSIX; never copy).

## Step 2 — Subpath Imports & Strict 3-Layer Boundary

| Subpath | Allowed in `src/sim/`? | Use for |
| --- | --- | --- |
| `brought` / `brought/core` | **YES (headless-safe)** | Ritmo ECS (`Schema`, `Descriptor`, `Clock`, `Ops`, `Random`, `FixedLoop`, `Events`, `Machine`, `Snapshot`), `@typeonce/ritmo-math` (`Vec2`, `Angle`, `Scalar`, `Box2`, `Segment2`, `Collide2`, `FlowField`), `@typeonce/ritmo-browser` (`Controls`, `InputCapture`, `Keyboard`, `Gamepad`, `Pointer`, `Touch`), `@typeonce/ritmo-netcode`, `zod` (`z`), `codec()`, prebuilt schemas (`vec2Schema`, `vec3Schema`, `quatSchema`, `unitQuatSchema`, `transform2DSchema`, `transform3DSchema`, `deadlineSchema`, `entityHandleSchema`, `randomStateSchema`, `springSchema`, `box2Schema`, `box3Schema`, `sphereSchema`, `ray3Schema`, `planeSchema`, `SimLogEventSchema`), unified `Ops`-safe 3D math namespaces (`Vec3`, `Quat`, `Box3`, `Sphere`, `Ray3`, `Plane`), transform hierarchy & previous-transform systems, `SpatialHash2D/3D`, deterministic A* & rewindable `FlowField`, `ease`/`TickTween`/`ActionBuffer`/`CoyoteWindow`/`createBroughtMultiClock`/`createLevelSpawner`/`valueNoise2D/3D`/steering/`createHostEventConsumer`, Tiled/LDtk tilemap parsers, `createBroughtClock`, `defineGameConfig`/`resolveBroughtGameConfig`, `createNoopAudioService`/`createRecordingAudioService`/`createNoopProceduralSfx`/`createNoopLogger`, `getDesktopBridge`, `isDesktopRuntime`. |
| `brought/physics2d`, `brought/physics3d` | **YES (headless-safe)** | Inline-WASM Rapier `-compat`: `initPhysics2D/3D`, `createWorld2D/3D` (`Clock.Step` + `lengthUnit`), `defineCollisionLayers`, `createPhysics2D/3DFragment`, `createPhysics2D/3DSyncSystems`, leak-free `createRewindablePhysics2D/3D`, `rebuildPhysicsWorld2D/3D`, `raycastEntity2D/3D`, `overlapEntities2D/3D`, `moveCharacter2D/3D`, `createHeightfieldCollider3D`. |
| `brought/wall/sim` | **YES (headless-safe)** | Pure deterministic wall input subset (`WallSnapshot`, `WallPoint`, `wallToStage`, `createIdleWallSnapshot`, `createScriptedWallInput`, `WallSimInput`, TUIO data types) — zero `Date.now`/WebSocket/DOM. |
| `brought/wall` | **NO (host/view only)** | Live interactive wall input drivers (`WallInput.create`, `TuioParser`, OSC 1.0 codec, TUIO WebSocket / Electron bridge / SensorHub `postMessage` / pointer fallback). |
| `brought/render` | **NO (`src/view/` only)** | WebGPU-first renderer (`createBroughtRenderer`, `resolveDracoDecoderUrl`, `ResizeObserver`, context-loss hooks), `PIXI`, `PIXI3D`, `PIXI3DExtras`, `NodeRegistry`, `RenderSync`, `RitmoRender`, `PixiNodeRegistry`, `BroughtPixiNodeRegistry`, `Pixi3DNodeRegistry`, `createEntityPicker`, `raycastAll3D`, `blendTransform2D/3D`, `applyTransform2D/3D`, `createCamera2D`, `createViewportScaler`, `createChaseCamera3D`, `createIsometricCamera3D`, `unprojectPointerToRay3`, `createAssetScope` (AssetPack-compatible over `PIXI.Assets`), `createDualFilter`/`createDualShaderBit`/`createDualPostEffect`, `createUpdatableScheduler`, `createModelAnimator3D`, `createSpriteAnimator2D`, `createParticleEmitter2D`, `createTilemapRenderer2D`, `createHeightfieldMesh3D`, `HudAnchorContainer`/`VStack`/`HStack`/`WorldLabelLayer`/UI widgets/`createFocusManager`, `createDevOverlay`/`createPhysicsDebugDraw2D/3D`, `createI18n`, `mountFatalErrorOverlay`, `createInputPromptResolver`, `createAccessibilityController`. |
| `brought/audio` | **NO (`src/view/` only)** | `createBroughtAudioService` (`@pixi/sound` channels, `pauseChannel`/`resumeChannel`, DSP filters, sound sprites, unlock API, polyphony/cooldown caps, mix persistence), `createMusicController` (equal-power crossfade, intro->loop, ducking), `createSpatialAudio2D/3D`, `createProceduralSfx`. |
| `brought/audio/procedural` | **NO (view/Node-safe)** | Zero-`@pixi/sound`, DOM-free Web Audio procedural SFX (`playTone`, `playNoise` white/pink/brown, `BiquadFilterNode`, ADSR, `playSequence`, 12 `playPreset` presets). Safe to import in Node tests. |
| `brought/logging` | **NO (host/view/meta)** | Bring-inspired `createBroughtLogger` (structured records, child categories, lazy data thunks, ring buffer, privacy redactor, console/memory/desktop-IPC sinks), `installGlobalErrorCapture`, `drainSimLogEvents`, and v1 `exportDiagnosticBundle` + `formatDiagnosticSummaryText` + desktop/browser/HTTP delivery. |
| `brought/save` | **NO (host/view/meta)** | Bring-inspired 3-lane crash-safe saving: `createAutoSaveStore` (Desktop -> IndexedDB -> LocalStorage -> Memory), `createUnifiedSaveSystem` (Raw JSON / CRC32+gzip Envelope / binary `BSAV` `SaveChunkWriter`/`SaveChunkReader` with per-slot FIFO queue & `.bak` auto-recovery), `createGameSaveCoordinator` (`Snapshot` + migrations + LiveOps + settings), `sanitizeSaveKey`. |
| `brought/liveops` | **NO (`src/meta/` only)** | OOP LiveOps/meta services above Ritmo ECS: `createLiveOpsHub`/`LiveOpsHub`, `ProfileService`, `InventoryService`, `EconomyService` (safe-integer minor units), `EventScheduleService` (fixed & recurring UTC windows), `ProgressionService` (quests/achievements/tracks), `RemoteConfigService` (offline-first Zod + deterministic rollouts), `LiveOpsSimBridge` (`prepareRun` / `commitRunOutcome`), `SystemLiveOpsClock` / `FakeLiveOpsClock`. |
| `brought/electron` | **NO (Node/Electron)** | Desktop shell (`configureWebGpuForElectron`, `createBroughtDesktopApp`, `brought://` scheme + multi-host `protocolResolver`, crash + rotating `engine.log` logger, atomic `userData` storage with `readWithMeta`, window-state persistence, serialized cursor visibility via `createCursorVisibilityController` / `setCursorVisible`, multi-display `getDisplays`/`moveToDisplay`/kiosk, TUIO 1.1 UDP/WS relay, `hub` IPC) + prebuilt `brought/electron/main` & CJS sandboxed `brought/electron/preload`. |
| `brought/vite` | **NO (`vite.config.ts`)** | `broughtViteConfig(options?)` Vite 8 preset (`outDir: 'dist-web'`, COOP/COEP parity, `ReplayVitePlugin`, `createBroughtDracoPlugin`, dedupe, local `fs.allow`). |
| `brought/testing` | **NO (`tests/` only)** | `@typeonce/ritmo-devtools` re-exports (`Session`, `Invariant`, `Fuzz`, `Replay`, `Desync`, `Determinism`, `Verify`), `stepFixedTicks`, `verifyDeterminism`, `assertDeterministicRun`, `assertSnapshotRoundTrip`, `assertRollbackDeterminism`, `assertSaveMigrations`, `createRecordingAudioService`, `createMemorySaveStore`, `createNoopLogger`, `BROUGHT_WEBGPU_CHROMIUM_ARGS`, `createBroughtBrowserTestOptions`. |
| `brought/config.schema.json` | JSON Schema | Draft 2020-12 `$schema` for `brought.config.json` IDE autocomplete & validation. |

## Step 3 — Critical Brought Gotchas

1. **Strict Simulation Purity**: Never import `brought/render`, `brought/audio`, `brought/electron`, `brought/logging`, `brought/save`, `brought/liveops`, `brought/wall` (host drivers — use sim-safe `brought/wall/sim` in `src/sim/` instead), Pixi, or DOM/storage APIs into `src/sim/`. Keep `.oxlintrc.json` **flat** (no `"extends"`) with all **22 `ritmo/*` rules** enabled and all 9 blocked packages in `ritmo/keep-simulation-headless` (do **not** add `"brought/wall"` to `packages` because `@typeonce/oxlint-plugin-ritmo` matches `packages` entries by subpath prefix and would falsely block `brought/wall/sim`).
2. **Headless Regression Tests**: Write or update headless Vitest tests under `tests/` using `brought/testing` (and `FakeLiveOpsClock` for meta tests) on every mechanic, refactor, or bug fix — catching regressions immediately in Node without a browser or GPU.
3. **WebGPU First & Dual WGSL+GLSL Shaders**: `createBroughtRenderer` defaults to `preference: ['webgpu', 'webgl']` (never `'canvas'`). Use `createDualFilter`, `createDualShaderBit`, and `createDualPostEffect` so every custom shader ships BOTH WGSL (`gpu`) and GLSL (`gl`).
4. **Never Clear or Hide `view3d.root`**: `view3d.root` owns `view3d.camera`. Mount all 3D entities under `renderer.world3d` via `Pixi3DNodeRegistry`.
5. **One `NodeRegistry` Per `RenderSync.system`**: Never share a registry across two `RenderSync.system` calls.
6. **Consistent Quaternions & Unified Math**: Use `@typeonce/ritmo-math` (`Vec2`/`Box2`/`Scalar`) + Brought's matching 3D namespaces (`Vec3`/`Quat`/`Box3`/`Sphere`/`Ray3`/`Plane`) from `brought/core`. Sync 3D nodes using `blendTransform3D` + `applyTransform3D`; never mix Euler `rotation` with `quaternion` writes.
7. **Own the Frame Loop (`autoUpdate: false`)**: Pass `autoUpdate: false` to animated Pixi/`@pixi/3d` actors and step them through `createUpdatableScheduler()` / `stepPixi3DUpdatables` before `renderer.renderFrame()`.
8. **VSync On by Default (Web & Electron)**: Never add `--disable-gpu-vsync` or `--disable-frame-rate-limit` to default Electron Chromium flags, always drive rendering via `requestAnimationFrame` / Ritmo `FixedLoop` (never `setTimeout`/`setInterval`), and do not expose a fake "VSync Off" toggle on Web.
9. **2D HUD Over 3D**: Keep `hudLayer` mounted **after** `view3d`. Use `BitmapText` for changing HUD counters, `eventMode = 'static'` on controls, and `'none'` on passive overlays.
10. **Offline Draco & Subpath Web Hosting**: Run `pnpm exec brought draco` to self-host Draco `1.5.7` in `public/draco/` and pass `dracoDecoderPath` to `createBroughtRenderer` (Brought resolves relative paths against `document.baseURI` via `resolveDracoDecoderUrl` so inline blob workers work on itch.io/GitHub Pages subpaths as well as Electron `brought://`).
11. **Standard Pixi `Assets` / AssetPack + Safe Disposal**: Use `PIXI.Assets` + thin `createAssetScope` (compatible with AssetPack manifests). Destroy subtrees with `destroy({ children: true })`, clean cloned `Model3D` materials via `disposeModel3DClonedMaterials`, and unload cached keys via `await Assets.unload(key)`.
12. **Audio & Netcode Events**: Simulation emits events (`Game.System.writeEvent`). In single-player, read in `src/view/` via `Game.System.readEvent` or `Events.reader`; under `@typeonce/ritmo-netcode`, `ValidateNoEventReads` compile-time rejects `readEvent` inside `session.render(...)` — read `session.events(desc).confirmed()` (or `createHostEventConsumer` from `brought/core`). Never import `brought/audio` in Node tests (use `createRecordingAudioService()` / `createNoopAudioService()`).
13. **Unified Logging & Diagnostic Feedback Bundles (MANDATORY)**: Always use `createBroughtLogger` + `installGlobalErrorCapture` + `createDesktopIpcSink` (never hot-loop `console.log` spam). Emit sim milestones via `SimLogEventSchema` (`brought/core`) and drain via `drainSimLogEvents`. Wire `exportDiagnosticBundle` + `formatDiagnosticSummaryText` into in-game bug-report UI so player feedback ships redacted logs, renderer info, save stats, and sim checksums. Dispose `logger` LAST on shutdown.
14. **Unified 3-Lane Saving (MANDATORY)**: Always use `brought/save` (`createAutoSaveStore` + `createUnifiedSaveSystem` / `createGameSaveCoordinator` — Raw / CRC32+gzip Envelope / BSAV Chunked with atomic `.bak` recovery). **NEVER** write game saves to raw `localStorage`.
15. **OOP LiveOps Above Ritmo ECS (`src/meta/`)**: Put profiles, inventory, safe-integer economy, live events, quests, and remote config in `src/meta/` using `brought/liveops` (`LiveOpsHub`). Cross into `src/sim/` ONLY via `LiveOpsSimBridge.prepareRun()` (deeply frozen plain `RunLaunchContext`) and back via `commitRunOutcome()` (pure `RunOutcome` from a Ritmo `Game.Inspector`). Test schedules deterministically with `FakeLiveOpsClock`.
16. **TUIO & Multi-Display Wall Play**: Use `brought/wall/sim` inside `src/sim/` and `brought/wall` (`WallInput.create`, `attachTuioBridge`/`attachTuioWebSocket`/`attachPointerFallback`) in host/view code. Configure `desktop.tuio`, `desktop.display`, `desktop.kiosk`, `desktop.hideCursor`, and `desktop.autoplayPolicy` in `brought.config.json`, and control runtime cursor/display state via `window.broughtDesktop`: `setCursorVisible(visible)` (race-free serialized through `createCursorVisibilityController`), `getDisplays()`, and `moveToDisplay(selector)`.
17. **TypeScript, pnpm 12 & Desktop Portability**: Keep `"noErrorTruncation": false`, `"lib": ["ESNext"]`, `"types": ["@types/web", "node"]`, locked `@typeonce/ritmo*` (`0.30.0`), and `pnpm-workspace.yaml` with `allowBuilds: { electron: true, electron-winstaller: true }` + `nodeLinker: hoisted`. Guard desktop-only UI behind `isDesktopRuntime()` / `getDesktopBridge()`.

## Step 4 — CLI & Verification Checklist

```sh
pnpm exec brought create <dir> [--template mixed|2d|3d] [--physics] [--audio] [--netcode] [--liveops]
pnpm exec brought doctor              # Audit Node, pnpm >= 12, TS, Zod, Rapier, Ritmo, flat .oxlintrc.json, skills, config
pnpm run check                        # tsc --noEmit + oxlint --type-aware + ritmo-devtools lint src/lint.ts + vitest run
pnpm exec brought dev                 # WebGPU-first browser dev (Vite 8 + ReplayVitePlugin + COOP/COEP)
pnpm exec brought dev --desktop       # Electron 45 WebGPU desktop dev (Borderless + F11 + rotating logs + userData storage)
pnpm exec brought preview --base /subpath/ --coop  # Verify subpath + SharedArrayBuffer portability locally
pnpm exec brought draco --check       # Verify self-hosted Draco 1.5.7 decoders in public/draco/
pnpm exec brought build [--zip]       # Standalone Web build -> dist-web/ (+ optional itch.io ZIP)
pnpm exec brought build --desktop     # Native desktop build via electron-builder (--platform/--arch/--unpack)
pnpm exec brought scan src/sim/index.ts            # ritmo-devtools determinism dependency scan
pnpm exec brought verify                           # ritmo-devtools cross-engine replay verification
pnpm exec brought keyboard                         # ritmo-devtools keyboard accessibility audit
pnpm exec brought layout                           # ritmo-devtools responsive layout audit
pnpm exec brought clean [--dry-run]   # Remove dist-web/, release/, .replays/
```

For rendering changes, also run Playwright / `@vitest/browser-playwright` visual checks with `BROUGHT_WEBGPU_CHROMIUM_ARGS` (`800×600`, `isolate: false`) asserting `app.renderer.name` explicitly; for desktop changes, verify `brought dev --desktop --smoke 3000` exits `0` with `isSecureContext: true`, `hasNavigatorGpu: true`, `canvasCount >= 1`, and `errors: []`.

## Step 5 — Git & Worktree Workflow for Game Development

1. **Initialize Git Immediately**: Run `git init` immediately when starting a new standalone game (or work inside the target games repo) before making gameplay changes.
2. **Small Milestone Commits**: Make small, meaningful, milestone commits as you progress after each passing `pnpm run check` (e.g. scaffold, core sim mechanics, view/rendering, audio/juice, UI/save/logging, QA fixes) so full history is preserved and regressions can always be bisected or reverted cleanly.
3. **Parallel Feature Worktrees**: When building multiple independent features in parallel (or coordinating multiple agents), isolate each feature in its own **git worktree** (`git worktree add -b feat/<name> ../<game>-wt-<name> main`), commit cleanly in each worktree, merge or rebase back into `main` resolving any conflicts explicitly, re-run `pnpm run check`, and remove the merged temporary worktree (`git worktree remove ...`).
