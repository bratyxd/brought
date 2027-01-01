# Brought — AI Agent Guide

> **Scope**: Authoritative instructions for AI coding agents **building games on Brought** and **maintaining the Brought engine itself**. Follow every rule below without exception.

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

In game projects, run `pnpm exec brought sync-skills` to ensure all **12 skills** are linked (NTFS junction on Windows / symlink on POSIX) into `.agents/skills/`. **Never copy skill folders** — `ritmo-devtools lint` flags copied or missing links.

---

## 2. Non-Negotiable ECS & Simulation Rules (`src/sim/`)

Every game built on Brought MUST be ECS-based with a strict **Simulation vs. View** boundary:

- **100% Headless `src/sim/`**: NEVER import `brought/render`, `brought/audio`, `brought/electron`, `pixi.js`, `@pixi/3d`, `@pixi/sound`, `@typeonce/ritmo-render`, `@typeonce/ritmo-pixi`, DOM globals (`window`, `document`, `navigator`), `AudioContext`, `fetch`, or `localStorage` inside `src/sim/`. Root `brought` and `brought/core` are guaranteed 100% headless-safe.
- **Deterministic Primitives Only**:
  - Time: fixed-step `Clock` (`createBroughtClock(hz)` / `Clock.deadline` / `Clock.reached` / `Clock.elapsed`). NEVER use `Date.now()`, `performance.now()`, `setTimeout`, or float countdown timers (`timer -= dt`).
  - Math: use Ritmo `Ops` (`Ops.sin`, `Ops.pow`, ...) and `@typeonce/ritmo-math` (`Vec2`, `Angle`, ...). NEVER call non-deterministic `Math.sin`/`cos`/`atan2`/`pow`/`hypot` or `a ** b` in `src/sim/`.
  - Randomness: `Random.draw(resources.rng)`. NEVER call `Math.random()` or `crypto`.
  - No `Infinity`/`NaN` in simulation data, no `Intl`/`localeCompare`/`toLocale*`, no mutable module-level state inside systems, no mutating objects/arrays after writing them to the world.
  - Queries & Streams: use `queries.x.each()` (or `eachById()`) inside `Game.System` — NEVER `Query.rows()` in systems. Always check `.lagged()` before reading `.all()` on `removed`/`despawned` streams. Always handle `Result.ok` on `runtime.tick`, `Snapshot.*`, `checkpoints.rewind`, and netcode session methods.
  - States: use `Descriptor.EntityState` and `Machine.make` with explicit `transitions` — NEVER spread previous state with a new `_tag`.
- **Zod 4 + Ritmo Schemas**:
  - Name the bound schema interface (`export interface GameSchema extends SchemaOf {}`) so compiler diagnostics stay concise.
  - Use `codec()` from `brought/core` for any `z.codec` transformed value, and use prebuilt wire-safe schemas (`vec2Schema`, `vec3Schema`, `quatSchema`, `transform2DSchema`, `transform3DSchema`, `deadlineSchema`, `entityHandleSchema`, `randomStateSchema`) + `createTransform2DFragment` / `createTransform3DFragment`.
  - Pin saved schema fingerprints with `Snapshot.migrations("<fingerprint>")`.
- **Flat `.oxlintrc.json` with All 22 `ritmo/*` Rules**:
  - NEVER use `"extends"` in a game's `.oxlintrc.json` (disables `ritmo-devtools lint` simulation-coverage checking).
  - Enable all **10 global rules** (`handle-runtime-result`, `prefix-descriptor-and-system-names`, `no-duplicate-name`, `no-state-spread`, `no-kept-query-values`, `no-batch-count-as-entity-count`, `no-row-index-past-count`, `no-runtime-call-in-system`, `no-object-values-on-input-snapshot`, `use-keyboard-for-game-keys`) and all **12 simulation override rules** over `src/sim/**` (`use-clock-for-time`, `use-random-for-randomness`, `use-ops-for-math`, `keep-simulation-headless` with `packages: ["brought/render", "brought/audio", "brought/electron", "pixi.js", "@pixi/3d", "@pixi/sound"]`, `no-infinity-in-simulation-data`, `no-float-timers`, `no-brand-cast`, `no-locale-in-simulation`, `no-module-state-in-simulation`, `no-mutate-after-write`, `no-rows-in-system`, `check-stream-lagged`).
- **Headless Simulation Regression Tests (Write on Every Mechanic, Refactor & Bug Fix)**:
  - Because `src/sim/` and `src/view/` are strictly split with zero browser, DOM, or GPU dependencies, **always write or update headless Vitest simulation tests under `tests/` whenever adding/changing gameplay mechanics, refactoring simulation systems, or fixing simulation bugs**.
  - Use `brought/testing` (`verifyDeterminism`, `assertSnapshotRoundTrip`, `stepFixedTicks`, `assertDeterministicRun`) with scripted inputs (and `createNoopAudioService()` from `brought/core` for audio events) to verify mechanics, physics, state transitions, JSON save/restore round-trips, and bit-identical determinism—catching regressions immediately without needing a browser or GPU.
- **TypeScript & Version Parity**:
  - `tsconfig.json`: `"strict": true`, `"noErrorTruncation": false` (**NEVER** set `noErrorTruncation: true`), `"moduleResolution": "bundler"`, `"lib": ["ESNext"]`, `"types": ["@types/web", "node"]` (avoids TS 6/7 `"dom"` vs `@webgpu/types` conflicts).
  - Keep ALL `@typeonce/ritmo*` and `@typeonce/oxlint-plugin-ritmo` packages locked to the exact same version (`0.30.0`) with zero duplicate installs.
  - Pass `debug: Debug.enable({ hostClock })` ONLY in dev (`import.meta.env.DEV`) and headless tests — never in production builds.

---

## 3. Non-Negotiable Rendering, 2D & 3D Rules (`src/view/`)

- **WebGPU Top Priority (Never `'canvas'`)**:
  - Always initialize via `createBroughtRenderer()` (defaults to `preference: ['webgpu', 'webgl']`, or `['webgpu']` when `requireWebGpu: true`). `'canvas'` is strictly forbidden.
  - On Electron desktop, WebGPU is always enabled via `configureWebGpuForElectron` + secure `brought://`. Set `webgpuRequiredOnDesktop: true` to fail fast if desktop unexpectedly falls back to WebGL2.
  - Every custom 2D `Filter` and `@pixi/3d` `ShaderBit` MUST provide **both** `gpu` (WGSL) and `gl` (GLSL) programs so neither WebGPU nor WebGL2 fallback silently drops effects.
- **Import `@pixi/3d` Before `app.init()`**: `brought/render` performs side-effect `import '@pixi/3d'` at module load. If importing Pixi directly, `@pixi/3d` MUST be imported before `Application.init()` or `View3D` silently renders nothing.
- **NEVER Clear or Hide `view3d.root`**: `view3d.root` owns `view3d.camera` (clearing or hiding it throws). Mount ALL game 3D objects inside `renderer.world3d` (a child `Container3D` under `view3d.root`).
- **3D ECS Sync (`Pixi3DNodeRegistry` + `blendTransform3D`)**:
  - Give **each `RenderSync.system` its own `NodeRegistry` service** (`PixiNodeRegistry` for 2D, `Pixi3DNodeRegistry` for 3D) — never share one registry across multiple `RenderSync` systems.
  - Interpolate 3D transforms with `RenderSync.interpolate` + `blendTransform3D` and apply them with `applyTransform3D` (`position` + `quaternion` + `scale`). NEVER mix Euler `rotation` writes with `quaternion` writes on the same node.
  - Keep `renderable` to node-identity data (model/mesh/prefab id) and put per-frame visual changes (tint, visibility, anim state) in `redrawOn` so nodes are not destroyed and recreated every frame.
- **Explicit Frame Stepping (`autoUpdate: false`)**:
  - `createBroughtRenderer` disables `app.ticker` auto-start (`autoStart: false`) so Ritmo's `FixedLoop` owns simulation and render cadence.
  - Pass `autoUpdate: false` to `Model3D` (`player`), `OrbitCamera`, `FPSCamera`, `ParticleSystem3D`, and `AnimatedSprite` so they never race on `Ticker.shared`. Step them explicitly via `stepPixi3DUpdatables(updatables, dtSeconds)` before `renderer.renderFrame()`.
- **VSync On by Default (Web & Electron)**:
  - Keep VSync enabled by default on both Web and Electron: NEVER add `--disable-gpu-vsync` or `--disable-frame-rate-limit` to default Electron Chromium flags (`configureWebGpuForElectron`), and always drive rendering via `requestAnimationFrame` / Ritmo `FixedLoop` — NEVER `setTimeout`/`setInterval` render loops.
  - `targetFps` (default `60` Hz) sets the fixed deterministic simulation tick rate only; display presentation remains VSync-locked to the monitor's refresh rate with interpolated transforms (`RenderSync.interpolate`).
  - Do NOT expose a fake "VSync Off" toggle in browser/Web settings menus (standard browsers cannot disable VSync from JavaScript).
- **2D HUD & PixiJS v8 Discipline**:
  - Keep canonical stage layering: `background2d` -> `view3d` -> `world2d` -> `hudLayer`. **Always mount 2D HUD *after* `View3D`** so interactive HUD receives pointer clicks above full-screen 3D views.
  - Use **`BitmapText`** (never `Text`) for per-frame dynamic HUD counters (score, timer, FPS).
  - Only `Container` accepts children in PixiJS v8 (`Sprite`, `Graphics`, `Text` are strict leaves).
  - Set `eventMode = 'static'` on interactive controls and `eventMode = 'none'` on passive overlays.
- **Offline Draco & Safe Teardown**:
  - Self-host Draco decoder `.js`/`.wasm` files in `public/` and pass `dracoDecoderPath` to `createBroughtRenderer` (invokes `setDracoDecoderPath`) before loading Draco-compressed glTF/GLB assets — never rely on Google CDN in Electron/offline builds.
  - Destroy scene subtrees with `destroy({ children: true })` — NEVER `destroy(true)` on nodes using shared textures, geometries, or `Material3D`s. Unload cached files via `await Assets.unload(key)`.
  - Default `View3D` `toneMapping` to `'aces'` whenever using lights, HDR environments, or `BloomEffect` (`createBroughtRenderer` does this by default). Disable `castShadow` on floors and sky domes.

---

## 4. Physics & Audio Rules

- **Physics (`brought/physics2d`, `brought/physics3d`)**:
  - Always use Brought's `-compat` wrappers (`@dimforge/rapier2d-compat` / `@dimforge/rapier3d-compat`, inline WASM) via `await initPhysics2D()` / `await initPhysics3D()`. Never install non-compat Rapier packages (they break `.wasm` resolution under Electron ASAR / Vitest).
  - Keep physics stepping inside fixed ticks; run `ritmo-devtools scan` on sim entries and wrap stateful physics worlds in `Checkpoint.rewindable` if using rollback netcode.
- **Audio (`brought/audio` vs `brought/core`)**:
  - Define an `AudioService` descriptor (`Descriptor.Service<AudioService>()('Game/Audio')`). Emit sound trigger events from `src/sim/` (`Game.System.writeEvent(...)`) and play them in `src/view/` render/host systems (`Game.System.readEvent(...)`).
  - Pass `createNoopAudioService()` (`brought/core`) in Node headless tests and `createBroughtAudioService()` / `createProceduralSfx()` (`brought/audio`) strictly in browser/Electron view code. **NEVER import `@pixi/sound` or `brought/audio` in Node tests or `src/sim/`** (throws `document is not defined`).
  - Remember `@pixi/sound` auto-pauses on window blur (`disableAutoPause: true` to override) and recycles `IMediaInstance` handles on end.

---

## 5. Mandatory Verification Loop

No task is complete until the full verification pipeline passes cleanly:

1. **Static + Headless Simulation Check**:
   ```sh
   pnpm run check
   ```
   In every Brought game, `pnpm run check` MUST execute all four gates:
   - `tsc --noEmit` (zero TypeScript errors)
   - `oxlint --type-aware` (zero lint errors across all 22 `ritmo/*` rules)
   - `ritmo-devtools lint src/lint.ts` (zero schedule, schema fingerprint, coverage, or version-parity errors)
   - `vitest run` (fast headless Node simulation tests under `tests/` using `brought/testing` — `verifyDeterminism`, `assertSnapshotRoundTrip`, `stepFixedTicks`, scripted inputs — written/updated for every mechanic change, refactor, or bug fix to catch gameplay, physics, save/restore, and determinism regressions without a browser or GPU)
2. **Environment & Skill Link Audit**:
   ```sh
   pnpm exec brought doctor
   ```
3. **Browser WebGPU Visual Check** (for rendering/UI/3D changes):
   - Run `@vitest/browser-playwright` or Playwright tests using `BROUGHT_WEBGPU_CHROMIUM_ARGS` and `createBroughtBrowserTestOptions` from `brought/testing` (`--enable-gpu`, `--enable-unsafe-webgpu`, `viewport: { width: 800, height: 600 }`, `isolate: false`, plus `--headless=new` + `--enable-unsafe-swiftshader` on GPU-less CI).
   - Explicitly assert `app.renderer.name` matches the expected backend (`'webgpu'` / `'webgl'`) so silent fallback never masks GPU regressions.
4. **Electron Desktop Smoke Check** (for desktop/Electron changes):
   - Launch with `BROUGHT_SMOKE_MS=3000` and verify `[BROUGHT_SMOKE]` reports `ok: true`, `isSecureContext: true`, `hasNavigatorGpu: true`, `hasWebGpuAdapter: true`, `hasBroughtDesktop: true`, and `errors: []`.

---

## 6. Maintaining the Brought Engine Repository (`D:\personal\engines\brought`)

When editing Brought itself:
- **Preserve strict subpath purity**: `src/shared/types.ts`, `src/index.ts`, and `src/core/**` MUST have ZERO DOM, PixiJS, `@pixi/sound`, or Electron runtime imports.
- **Keep `package.json` `exports` & `sideEffects` intact**: `./dist/render/**`, `./dist/audio/**`, `./dist/electron/main.js`, and `./dist/electron/preload.cjs` stay marked as `sideEffects`.
- **Electron 45 Preload Constraint**: `src/electron/preload.ts` builds to CJS (`dist/electron/preload.cjs`) for `sandbox: true` and MUST NOT import any Node shims (`events`, `timers`, `url`, `fs`, `path`) — only `electron` (`contextBridge`, `ipcRenderer`), `process.platform`, `process.versions`, and standard Web APIs.
- **CLI Shebang**: Do NOT add `#!/usr/bin/env node` manually in `src/cli/index.ts`; `tsdown.config.ts` injects it automatically.
- **pnpm 12 Config**: Keep `allowBuilds` (`electron: true`, `electron-winstaller: true`) in `pnpm-workspace.yaml` (and in scaffolded game templates with `nodeLinker: hoisted`).
- **Engine Check**: Run `pnpm run build` followed by `pnpm run check` (`typecheck`, `lint`, `test`) before finishing any engine change.
