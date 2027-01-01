# Brought

**Brought** ([github.com/bratyxd/brought](https://github.com/bratyxd/brought)) is a deterministic **2D / 2.5D / 3D TypeScript ECS game engine** that bundles a cohesive, version-locked modern stack for shipping both **standalone Web games** and **WebGPU-powered Electron desktop games** from a single codebase.

- **Deterministic ECS Core**: [`@typeonce/ritmo@0.30.0`](https://github.com/typeonce-dev/ritmo) (`ritmo`, `ritmo-math`, `ritmo-browser`, `ritmo-render`, `ritmo-pixi`, `ritmo-netcode`, `ritmo-devtools`, `@typeonce/oxlint-plugin-ritmo`) + `zod@4.6.7`
- **WebGPU-First 2D / 2.5D / 3D Rendering**: [`pixi.js@8.24.0`](https://pixijs.com/) + official [`@pixi/3d@0.2.1`](https://github.com/pixijs/3d) (NOT legacy `pixi3d`)
- **Audio**: [`@pixi/sound@6.2.0`](https://github.com/pixijs/sound) behind a runtime-agnostic `AudioService` (with a zero-DOM headless no-op adapter + Web Audio procedural SFX helper)
- **Headless-Safe Physics**: `@dimforge/rapier2d-compat@0.21.0` & `@dimforge/rapier3d-compat@0.21.0` (inline base64 WASM — works identically in Node Vitest, Vite dev, Web, and Electron ASAR)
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
> Run `brought sync-skills` in every Brought game project to automatically link **all 12 skills** into `.agents/skills/` (using NTFS directory junctions on Windows and directory symlinks on macOS/Linux — never stale copies). Following these official skills during implementation is **non-negotiable** for sound ECS architecture, strict determinism, and optimal WebGPU/WebGL2 performance.

---

## Core Mandates & Defaults

### 1. ECS-First Architecture (Strict Simulation vs. View Split)
Every game built with Brought **MUST** be ECS-based:
- **`src/sim/` (Pure Deterministic Simulation)**: Ritmo schemas, components, resources, state machines, events, fixed-step `Clock`, `Ops` math, `Random`, and Rapier `-compat` physics. **Zero** PixiJS, `@pixi/3d`, `@pixi/sound`, DOM, Electron, or network/storage I/O. Enforced automatically by all **22 `ritmo/*` Oxlint rules** (including `ritmo/keep-simulation-headless`) and `ritmo-devtools lint src/lint.ts`. Runs headlessly in Node Vitest for deterministic replay and unit tests.
- **`src/view/` (Client Presentation & Host)**: PixiJS v8 2D scenes, official `@pixi/3d` `View3D` / `world3d`, `PixiNodeRegistry` & `Pixi3DNodeRegistry`, `RenderSync.system` / `RenderSync.interpolate`, `@pixi/sound` audio playback, and input capture (`@typeonce/ritmo-browser`). Reads plain simulation data & events — never mutates gameplay truth.
- **`tests/` (Headless Simulation Regression Tests — Essential for AI Agents)**: Because `src/sim/` and `src/view/` are strictly split, the entire game simulation runs headlessly in Node with **zero browser or GPU required**. Whenever adding/changing mechanics, fixing bugs, or refactoring, AI agents **can and should write or update headless Vitest tests** under `tests/` using `brought/testing` (`verifyDeterminism`, `assertSnapshotRoundTrip`, `stepFixedTicks`), scripted inputs, and `createNoopAudioService()` — catching gameplay, physics, save/restore, and determinism regressions immediately via `pnpm run check`.

### 2. WebGPU Top Priority Everywhere
WebGPU is the #1 rendering target across both Desktop and Web:
- **Electron Desktop**: Electron 45 always enables WebGPU out of the box (`app.disableDomainBlockingFor3DAPIs()`, Dawn D3D12 on Windows / Metal on macOS / Vulkan + Ozone on Linux, and the privileged secure `brought://` scheme guaranteeing `navigator.gpu`). Set `webgpuRequiredOnDesktop: true` to fail fast on unexpected fallback, or leave `false` (default) to prefer WebGPU first and warn clearly if hardware lacks WebGPU.
- **Standalone Web (`dist-web/`)**: Always initializes PixiJS with `preference: ['webgpu', 'webgl']` — **WebGPU first**, falling back to **WebGL2 ONLY when WebGPU is unavailable**. The software `'canvas'` backend is **never** permitted (`BroughtRendererBackend = 'webgpu' | 'webgl'`) so filters, meshes, and `@pixi/3d` never silently break.
- **VSync On by Default**: Keep VSync enabled on both Web and Electron — never add `--disable-gpu-vsync` or `--disable-frame-rate-limit` to default Electron Chromium flags, and always drive rendering via `requestAnimationFrame` / Ritmo `FixedLoop` (never `setTimeout`/`setInterval` render loops). `targetFps` (default `60` Hz) is the fixed deterministic simulation tick rate while display presentation stays VSync-locked to the monitor's refresh rate with interpolated transforms (`RenderSync.interpolate`); do not expose a fake "VSync Off" toggle in browser/Web settings menus.

### 3. Desktop Presentation Default
Desktop builds launch in **Borderless Fullscreen** (`windowMode: 'borderless'`) by default, with **`F11`** toggling cleanly between borderless fullscreen and a centered resizable **`1280×720`** framed window. Every desktop window option (`windowMode`, `width`, `height`, `toggleFullscreenKey`, `webgpuRequiredOnDesktop`, `crossOriginIsolated`, etc.) is configurable per game in `brought.config.json`.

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
| `brought create <dir> [--template mixed\|2d\|3d] [--engine <spec>] [--name <title>]` | Scaffolds a strict ECS Brought game with flat 22-rule `.oxlintrc.json`, `src/sim/`, `src/view/`, `src/lint.ts`, `brought.config.json`, `electron-builder.yml`, `pnpm-workspace.yaml`, `AGENTS.md`, and linked `.agents/skills/`. |
| `brought sync-skills [--dir <dir>]` | Links all **12 version-locked agent skills** (`brought` + 8 Ritmo + 3 PixiJS) from `node_modules` into `.agents/skills/` via NTFS junctions (Windows) or symlinks (POSIX). |
| `brought dev [--desktop] [--port <port>] [--dir <dir>]` | Starts the Vite 8 dev server for browser play; add `--desktop` to auto-ensure the Electron 45 binary and launch the WebGPU desktop shell pointing at Vite HMR (`BROUGHT_DEV_URL`). |
| `brought build [--desktop] [--unpack] [--dir <dir>]` | Builds a portable standalone Web bundle into `dist-web/`; add `--desktop` to package native desktop binaries with `electron-builder` (use `--unpack` for fast unpacked directory builds). |
| `brought doctor [--dir <dir>]` | Audits Node/pnpm/TypeScript versions, locked `@typeonce/ritmo*` parity (zero duplicate copies), `pixi.js`/`@pixi/3d` compatibility, flat `.oxlintrc.json`, `.agents/skills/*` links, and Electron readiness. |

### Typical Game Workflow

```sh
# 1. Create a new game (linked to a local engine checkout or published spec)
pnpm exec brought create ../my-game --template mixed --engine "file:../../../engines/brought"
cd ../my-game
pnpm install

# 2. Link/verify all 12 official agent skills & run environment diagnostics
pnpm exec brought sync-skills
pnpm exec brought doctor

# 3. Develop in browser (WebGPU-first) or Electron 45 desktop (WebGPU + Borderless)
pnpm exec brought dev
pnpm exec brought dev --desktop

# 4. Run full verification (typecheck + 22-rule oxlint + ritmo-devtools lint + headless tests)
pnpm run check

# 5. Build standalone Web (dist-web/) and packaged Electron desktop app
pnpm exec brought build
pnpm exec brought build --desktop
```

---

## Subpath Exports

Brought is a single publishable ESM package with tree-shakeable subpath exports that cleanly enforce the **Simulation vs. View vs. Host** boundary at the import level:

| Subpath | Runtime Environment | Purpose & Key Exports |
| --- | --- | --- |
| `brought` | **Headless-safe** (Node, Browser, Worker) | Root re-export of shared types/defaults + `brought/core` ONLY. Safe to import inside `src/sim/`. |
| `brought/core` | **Headless-safe** | Re-exports `@typeonce/ritmo`, `ritmo-math`, `ritmo-browser`, `ritmo-render`, `ritmo-netcode`, `zod` (`z`), Zod 4 `codec()`, prebuilt schemas (`vec2Schema`, `vec3Schema`, `quatSchema`, `transform2DSchema`, `transform3DSchema`, `deadlineSchema`, `entityHandleSchema`, `randomStateSchema`), `createTransform2DFragment`, `createTransform3DFragment`, deterministic 3D/quat math (`quatSlerp`, `transform3DLerp`, ...), `createBroughtClock`, `defineGameConfig`, `createNoopAudioService`, `getDesktopBridge`, `isDesktopRuntime`. |
| `brought/render` | **Client / View only** | Side-effect imports `@pixi/3d` before `app.init()`. Re-exports `PIXI`, `PIXI3D`, `PIXI3DExtras`, `PixiNodeRegistry`. Exports `resolveRendererPreference`, `createBroughtRenderer` (`background2d`, `view3d`, `world3d`, `world2d`, `hudLayer`), `Pixi3DNodeRegistry`, `blendTransform3D`, `applyTransform3D`, `stepPixi3DUpdatables`. |
| `brought/physics2d` | **Headless-safe** | Idempotent `@dimforge/rapier2d-compat` inline-WASM wrapper (`initPhysics2D`, `createWorld2D`, `RAPIER`). |
| `brought/physics3d` | **Headless-safe** | Idempotent `@dimforge/rapier3d-compat` inline-WASM wrapper (`initPhysics3D`, `createWorld3D`, `RAPIER`). |
| `brought/audio` | **Client / View only** | `@pixi/sound@6.2.0` `AudioService` (`createBroughtAudioService` with `master`/`music`/`sfx`/`ui`/`ambient`/`voice` channels) + zero-asset Web Audio synth (`createProceduralSfx`). |
| `brought/electron` | **Node / Electron Main** | `configureWebGpuForElectron`, `registerBroughtScheme`, `mountBroughtProtocol`, `resolveSchemeFilePath`, `createBroughtDesktopApp`, `loadBroughtGameConfig`. Also ships prebuilt `brought/electron/main` & CJS sandboxed `brought/electron/preload`. |
| `brought/vite` | **Node (Vite config)** | `broughtViteConfig(options?)` Vite 8 preset (`outDir: 'dist-web'`, package deduplication, `server.fs.allow` for cross-repo local engine linking). |
| `brought/testing` | **Node / Test Runner** | Headless deterministic sim test helpers (`stepFixedTicks`, `verifyDeterminism`, `assertDeterministicRun`, `assertSnapshotRoundTrip`, `createDeterministicTickSource`) + Playwright/Vitest WebGPU Chromium args (`BROUGHT_WEBGPU_CHROMIUM_ARGS`, `createBroughtBrowserTestOptions`). |

---

## Local Cross-Repo Linking Guide

Because Brought is structured as a single publishable ESM package (zero internal `workspace:*` boundaries), external game repositories—such as `D:\personal\games\brought-games\<my-game>`—can link directly to a local engine checkout at `D:\personal\engines\brought`:

1. **Build the engine once** (or run `pnpm run dev` for watch mode) inside `D:\personal\engines\brought`:
   ```sh
   pnpm install
   pnpm run build
   ```
2. **Reference Brought in your game's `package.json`**:
   ```json
   {
     "dependencies": {
       "brought": "file:../../../engines/brought"
     },
     "devDependencies": {
       "electron": "45.8.2",
       "electron-builder": "26.18.0",
       "oxlint": "1.99.0",
       "oxlint-tsgolint": "7.1.2000",
       "typescript": "7.1.2",
       "vite": "8.4.6",
       "vitest": "5.1.2"
     }
   }
   ```
   > Keep `electron` and `electron-builder` in the game's own `devDependencies` because `electron-builder` inspects the game package's `devDependencies.electron` when packaging desktop releases.
3. **Add `pnpm-workspace.yaml` in the game root** (required by pnpm 12 + Windows `electron-builder` ASAR):
   ```yaml
   allowBuilds:
     electron: true
     electron-winstaller: true
   nodeLinker: hoisted
   ```
4. **Use `broughtViteConfig()` in `vite.config.ts`**: automatically configures `resolve.dedupe` (preventing duplicate `pixi.js` or `@typeonce/ritmo` instances) and adds the resolved local `brought` path to `server.fs.allow`.
5. **Switch to portable builds anytime** by changing `"brought"` to `"github:bratyxd/brought#v0.1.0"` (or an npm semver once published).

---

## Documentation Index

- **[`AGENTS.md`](AGENTS.md)** — Concise, non-negotiable AI-agent implementation guide (reading order, ECS rules, WebGPU & `@pixi/3d` rules, physics/audio, verification loop).
- **[`skills/brought/SKILL.md`](skills/brought/SKILL.md)** — Agent Skills spec skill auto-linked into `.agents/skills/brought` in every game.
- **[`docs/architecture.md`](docs/architecture.md)** — Deep dive on Simulation/View split, fixed-step interpolation, 2D/3D `RenderSync`, `Pixi3DNodeRegistry`, Physics, Audio, and two-tier testing.
- **[`docs/electron-webgpu.md`](docs/electron-webgpu.md)** — Deep dive on Electron 45 WebGPU flags, privileged `brought://` scheme, sandboxed preload security, `electron-builder` packaging, and standalone Web portability.

## License

MIT © [bratyxd](https://github.com/bratyxd)
