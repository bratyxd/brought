---
name: brought
description: "Apply on every task in a game built on the Brought engine (Ritmo ECS + PixiJS v8 + official @pixi/3d WebGPU-first + @pixi/sound + Rapier physics + Vite 8 + Electron 45). Routes immediately to sibling official Ritmo and PixiJS skills, enforces strict Simulation vs. View ECS architecture, and provides Brought subpath APIs, CLI commands, and critical gotchas."
license: MIT
---

# Brought Engine Skill

Brought bundles **`@typeonce/ritmo@0.30.0`** (deterministic ECS) + **`pixi.js@8.24.0`** + official **`@pixi/3d@0.2.1`** (WebGPU-first 2D/2.5D/3D) + **`@pixi/sound@6.2.0`** + **Rapier `-compat`** physics + **Vite 8** + **Electron 45**.

## Step 1 — Read Sibling Official Skills First (Mandatory)

`brought sync-skills` links all 12 official skills side by side inside `.agents/skills/`. **Open and follow the relevant sibling skills before writing code** — never rely on memory:

| What you are working on | Read these sibling skills & docs first |
| --- | --- |
| **Any ECS mechanic, schema, save, state machine, netcode, or bug fix** | [`../ritmo/SKILL.md`](../ritmo/SKILL.md) (and its matching `playbooks/*.md` + `references/zod.md`) + `node_modules/@typeonce/ritmo/SETUP.md` + JSDoc in `node_modules/@typeonce/*/src` |
| **Prototyping / Onboarding / Polish / Procedural Assets** | [`../ritmo-prototype/SKILL.md`](../ritmo-prototype/SKILL.md), [`../ritmo-onboarding/SKILL.md`](../ritmo-onboarding/SKILL.md), [`../ritmo-polish/SKILL.md`](../ritmo-polish/SKILL.md), [`../ritmo-pixel-art/SKILL.md`](../ritmo-pixel-art/SKILL.md), [`../ritmo-sounds/SKILL.md`](../ritmo-sounds/SKILL.md), [`../ritmo-music/SKILL.md`](../ritmo-music/SKILL.md), [`../ritmo-fx/SKILL.md`](../ritmo-fx/SKILL.md) |
| **2D sprites, containers, HUD, text, input, filters, assets, performance** | [`../pixijs/SKILL.md`](../pixijs/SKILL.md) (+ topic files in `references/`) |
| **3D / 2.5D scenes, `View3D`, glTF models, lights, shadows, cameras, instancing** | [`../pixijs-3d/SKILL.md`](../pixijs-3d/SKILL.md) (+ topic files in `references/`) |
| **Music, SFX, channels, fades, autoplay unlock** | [`../pixijs-sound/SKILL.md`](../pixijs-sound/SKILL.md) (+ topic files in `references/`) |

If any sibling skill link is missing or stale, run `pnpm exec brought sync-skills` (links via NTFS junctions on Windows / symlinks on POSIX; never copy).

## Step 2 — Subpath Imports & Strict Boundary

| Subpath | Allowed in `src/sim/`? | Use for |
| --- | --- | --- |
| `brought` / `brought/core` | **YES (headless-safe)** | Ritmo ECS (`Schema`, `Descriptor`, `Clock`, `Ops`, `Random`, `FixedLoop`, `Events`, `Machine`, `Snapshot`), `ritmo-math`, `zod` (`z`), `codec()`, `vec2Schema`/`vec3Schema`/`quatSchema`/`transform2DSchema`/`transform3DSchema`/`deadlineSchema`/`entityHandleSchema`/`randomStateSchema`, `createTransform2DFragment`, `createTransform3DFragment`, `quatSlerp`/`transform3DLerp`, `createBroughtClock`, `defineGameConfig`, `createNoopAudioService`, `getDesktopBridge`, `isDesktopRuntime`. |
| `brought/physics2d`, `brought/physics3d` | **YES (headless-safe)** | Inline-WASM Rapier `-compat`: `await initPhysics2D()` / `createWorld2D()` and `await initPhysics3D()` / `createWorld3D()`. |
| `brought/render` | **NO (`src/view/` only)** | WebGPU-first renderer (`createBroughtRenderer`, `resolveRendererPreference`), `PIXI`, `PIXI3D`, `PIXI3DExtras`, `PixiNodeRegistry`, `Pixi3DNodeRegistry`, `blendTransform3D`, `applyTransform3D`, `stepPixi3DUpdatables`. |
| `brought/audio` | **NO (`src/view/` only)** | `createBroughtAudioService` (`@pixi/sound` channels: `master`, `music`, `sfx`, `ui`, `ambient`, `voice`) + `createProceduralSfx()` zero-asset tone synth. |
| `brought/electron` | **NO (Node/Electron only)** | Desktop shell (`configureWebGpuForElectron`, `createBroughtDesktopApp`, `brought://` scheme) + prebuilt `brought/electron/main` & `brought/electron/preload`. |
| `brought/vite` | **NO (`vite.config.ts`)** | `broughtViteConfig(options?)` Vite 8 preset (`outDir: 'dist-web'`, dedupe, local `fs.allow`). |
| `brought/testing` | **NO (`tests/` only)** | `stepFixedTicks`, `verifyDeterminism`, `assertDeterministicRun`, `assertSnapshotRoundTrip`, `createDeterministicTickSource`, `BROUGHT_WEBGPU_CHROMIUM_ARGS`, `createBroughtBrowserTestOptions`. |

## Step 3 — Critical Brought Gotchas

1. **Strict Simulation Purity**: Never import `brought/render`, `brought/audio`, `brought/electron`, Pixi, or DOM APIs into `src/sim/`. Keep `.oxlintrc.json` **flat** (no `"extends"`) with all **22 `ritmo/*` rules** enabled so `ritmo-devtools lint src/lint.ts` validates simulation coverage.
2. **Headless Simulation Regression Tests**: Because `src/sim/` and `src/view/` are strictly split, always write or update headless Vitest tests under `tests/` using `brought/testing` (`verifyDeterminism`, `assertSnapshotRoundTrip`, `stepFixedTicks`, scripted inputs, and `createNoopAudioService()`) whenever adding/changing mechanics, fixing bugs, or refactoring — catching regressions immediately in Node without a browser or GPU.
3. **WebGPU First, Never `'canvas'`**: `createBroughtRenderer` defaults to `preference: ['webgpu', 'webgl']` (WebGPU first, WebGL2 fallback only). Every custom 2D `Filter` and `@pixi/3d` `ShaderBit` needs BOTH `gpu` (WGSL) and `gl` (GLSL) programs.
4. **Never Clear or Hide `view3d.root`**: `view3d.root` holds `view3d.camera` (clearing/hiding throws). Mount all 3D entities under `renderer.world3d` via `Pixi3DNodeRegistry`.
5. **One `NodeRegistry` Per `RenderSync.system`**: Never share a registry across two `RenderSync.system` calls — `lagged()` / `Snapshot.restore` purges entities absent from that system's query.
6. **Consistent 3D Quaternions**: Sync 3D nodes using `blendTransform3D` + `applyTransform3D` (`position`, `quaternion`, `scale`). Never mix Euler `rotation` with `quaternion` writes.
7. **Own the Frame Loop (`autoUpdate: false`)**: `createBroughtRenderer` sets `app.ticker` `autoStart: false`. Pass `autoUpdate: false` to `Model3D` (`player`), `OrbitCamera`, `FPSCamera`, `ParticleSystem3D`, and `AnimatedSprite`, stepping them via `stepPixi3DUpdatables` before `renderer.renderFrame()`.
8. **VSync On by Default (Web & Electron)**: Keep VSync enabled on both Web and Electron — never add `--disable-gpu-vsync` or `--disable-frame-rate-limit` to default Electron Chromium flags, and always drive rendering via `requestAnimationFrame` / Ritmo `FixedLoop` (never `setTimeout`/`setInterval` render loops). `targetFps` (default `60` Hz) is the fixed deterministic simulation tick rate while presentation remains VSync-locked to the monitor's refresh rate with interpolated transforms (`RenderSync.interpolate`). Do not expose a fake "VSync Off" toggle in browser/Web settings menus (standard browsers cannot disable VSync from JS).
9. **2D HUD Over 3D**: Keep `hudLayer` mounted **after** `view3d` (default in `createBroughtRenderer`). Use `BitmapText` for changing HUD counters (never `Text`). Set `eventMode = 'static'` on interactive UI and `'none'` on passive overlays.
10. **Offline / Electron glTF Draco**: Self-host Draco decoders in `public/` and pass `dracoDecoderPath` to `createBroughtRenderer` (never hit Google CDN at runtime).
11. **Safe Asset Disposal**: Use `destroy({ children: true })`, never `destroy(true)` on nodes referencing shared textures/geometries/materials. Free cached assets via `await Assets.unload(key)`.
12. **Audio Separation**: Simulation emits events; view plays them through an `AudioService` service. Inject `createNoopAudioService()` in Node headless tests — importing `@pixi/sound` in Node throws `document is not defined`.
13. **TypeScript & pnpm 12 Config**: Keep `"noErrorTruncation": false`, `"lib": ["ESNext"]`, `"types": ["@types/web", "node"]`, locked `@typeonce/ritmo*` versions (`0.30.0`), and `pnpm-workspace.yaml` with `allowBuilds: { electron: true, electron-winstaller: true }` + `nodeLinker: hoisted`.
14. **Desktop Bridge & Portability**: Default desktop mode is borderless fullscreen with `F11` toggle (`brought.config.json`). Guard desktop-only UI (e.g. Quit button) behind `isDesktopRuntime()` / `getDesktopBridge()` so `dist-web/` runs seamlessly on the Web too.

## Step 4 — CLI & Verification Checklist

```sh
pnpm exec brought doctor          # Verify versions, flat .oxlintrc.json, 12 skill links, Electron
pnpm run check                    # tsc --noEmit + oxlint --type-aware + ritmo-devtools lint src/lint.ts + vitest run
pnpm exec brought dev             # WebGPU-first browser dev (Vite 8)
pnpm exec brought dev --desktop   # Electron 45 WebGPU desktop dev (Borderless + F11)
pnpm exec brought build           # Standalone Web build -> dist-web/
pnpm exec brought build --desktop # Native desktop build via electron-builder
```

For rendering changes, also run Playwright / `@vitest/browser-playwright` visual checks with `BROUGHT_WEBGPU_CHROMIUM_ARGS` (`800×600` viewport, `isolate: false`) asserting `app.renderer.name` explicitly; for desktop changes, verify `BROUGHT_SMOKE_MS=3000` exits cleanly with `navigator.gpu` active and zero console errors.
