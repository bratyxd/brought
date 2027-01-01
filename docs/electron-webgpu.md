# Electron 45, WebGPU & Dual Web/Desktop Deployment

Brought compiles your game once with **Vite 8** into a portable static bundle (`dist-web/`) that runs natively in two places without code forks:

1. **Standalone Web** — any static host (itch.io, Cloudflare Pages, GitHub Pages, Netlify, S3).
2. **Electron 45 Desktop** — prebuilt WebGPU-enabled desktop shell serving `dist-web/` over the privileged secure `brought://` protocol and packaged with `electron-builder`.

---

## 1. WebGPU Top Priority Policy

WebGPU is Brought's top-priority backend across every platform:

| Target | Default Backend Resolution | What happens if WebGPU is unavailable? |
| --- | --- | --- |
| **Electron 45 Desktop** | WebGPU **always enabled** out of the box (Chromium 156 + Dawn: D3D12 on Windows, Metal on macOS, Vulkan on Linux) over secure `brought://`. | If `webgpuRequiredOnDesktop: true`, fails fast with an explicit diagnostic error. If `false` (default), logs a clear `console.warn` and falls back to **WebGL2**. |
| **Standalone Web (`dist-web/`)** | `preference: ['webgpu', 'webgl']` — always tries **WebGPU first**. | Automatically falls back to **WebGL2** ONLY when WebGPU is unavailable (unless `requireWebGpu: true`, which passes `['webgpu']`). |

> **Never `'canvas'`**: `BroughtRendererBackend` is strictly `'webgpu' | 'webgl'`. Brought never downgrades to the software 2D Canvas renderer, which silently skips filters, `Mesh`, and `@pixi/3d`.

### Electron Pre-Ready GPU Configuration (`configureWebGpuForElectron`)
Before `app.whenReady()`, `brought/electron` always configures Chromium for reliable hardware WebGPU:
- Calls `app.disableDomainBlockingFor3DAPIs()` so WebGPU/WebGL contexts are not silently domain-blocked after driver hiccups.
- On Linux (`process.platform === 'linux'`), appends `enable-features=Vulkan` and `ozone-platform-hint=auto`.
- When `desktop.webgpuUnsafe: true` or `BROUGHT_UNSAFE_WEBGPU=1` is set (for CI SwiftShader or legacy GPU testing), appends `enable-unsafe-webgpu` and `ignore-gpu-blocklist`.

### VSync On by Default (Web & Electron)
- **Keep VSync enabled by default**: Browsers and Electron/Chromium enable VSync automatically (`requestAnimationFrame` cadence + WebGPU/WebGL compositor swap). `configureWebGpuForElectron` intentionally omits `--disable-gpu-vsync` and `--disable-frame-rate-limit` — never add either flag to default Electron Chromium flags, and always drive rendering via `requestAnimationFrame` / Ritmo `FixedLoop` (never `setTimeout`/`setInterval` render loops).
- **`targetFps` vs. display refresh rate**: `targetFps` in `brought.config.json` (default `60` Hz) is the fixed deterministic simulation tick rate; display presentation remains VSync-locked to the monitor's refresh rate with interpolated transforms (`RenderSync.interpolate`).
- **No fake Web VSync toggle**: Standard browsers cannot disable VSync from JavaScript — do not expose a fake "VSync Off" toggle in browser/Web settings menus.

### Cross-Backend Shader Requirement
Because standalone Web builds fall back to WebGL2 on browsers/GPUs without WebGPU, **every custom 2D `Filter` and `@pixi/3d` `ShaderBit` MUST provide both `gpu` (WGSL) and `gl` (GLSL) programs**. Missing a `gpu` program causes PixiJS v8 to silently skip all filters on that container under WebGPU.

---

## 2. Privileged `brought://` Scheme & Path-Jailed Serving

Packaged desktop apps NEVER load `file://index.html`. Instead, `brought/electron` registers a custom privileged scheme (default `brought`, configurable via `desktop.scheme`):

```ts
protocol.registerSchemesAsPrivileged([
  {
    scheme,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
]);
```

Why `brought://app/index.html` is essential:
- **WebGPU Secure Context**: `navigator.gpu` requires a secure context; `file://` origins break or restrict modern Web APIs, whereas a privileged `secure: true` custom scheme behaves like HTTPS.
- **Identical Asset URLs**: Root-relative paths (`/assets/hero.glb`, `/draco/draco_decoder.wasm`) resolve identically in Vite dev, standalone Web, and Electron desktop.
- **Correct WASM & Streaming MIME Types**: `mountBroughtProtocol` streams files via `protocol.handle` + `net.fetch(pathToFileURL(...))`, ensuring `application/wasm` MIME types and streaming audio/video work reliably.
- **Optional `SharedArrayBuffer` (COOP/COEP)**: Setting `desktop.crossOriginIsolated: true` in `brought.config.json` automatically attaches `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` headers.
- **Strict Path Jail (`resolveSchemeFilePath`)**: Every incoming URL is normalized and verified to remain strictly inside `distWebDir` — `..` traversal, null bytes, and out-of-root paths are rejected, while `/` maps cleanly to `index.html`.

---

## 3. Desktop Window Modes & `F11` Toggle

`DEFAULT_BROUGHT_DESKTOP_CONFIG` launches every Brought desktop game in **borderless fullscreen** with instant windowed toggling:

```json
{
  "id": "my-game",
  "name": "My Game",
  "targetFps": 60,
  "renderer": {
    "preference": ["webgpu", "webgl"],
    "webgpuRequiredOnDesktop": false,
    "antialias": true
  },
  "desktop": {
    "appId": "com.example.mygame",
    "windowMode": "borderless",
    "width": 1280,
    "height": 720,
    "minWidth": 640,
    "minHeight": 360,
    "resizable": true,
    "toggleFullscreenKey": "F11",
    "webgpuRequiredOnDesktop": false,
    "webgpuUnsafe": false,
    "crossOriginIsolated": false,
    "scheme": "brought",
    "distWebDir": "dist-web"
  }
}
```

- **`'borderless'`** (default): Borderless fullscreen covering the active display with hidden menu bar.
- **`'windowed'`**: Centered OS-framed resizable window (`1280×720` default, `minWidth: 640`, `minHeight: 360`).
- **`'fullscreen'`**: Native OS fullscreen.
- **`F11` Toggle**: Pressing `F11` (or calling `window.broughtDesktop.toggleWindowMode()`) switches smoothly between borderless fullscreen and framed `1280×720` windowed mode, notifying listeners via `onWindowModeChange(mode)`. Set `toggleFullscreenKey: false` to disable the built-in shortcut.

---

## 4. Electron 45 Security Hardening & Sandboxed Preload

`createBroughtDesktopApp` enforces strict Electron 45 security defaults on every window:

- `contextIsolation: true`
- `nodeIntegration: false`
- `sandbox: true`
- `webSecurity: true`
- `autoHideMenuBar: true`
- Navigation (`will-navigate`) and popup creation (`setWindowOpenHandler`) are locked strictly to `${scheme}://` and (in dev) `BROUGHT_DEV_URL`.

### Zero-Shim CJS Preload (`dist/electron/preload.cjs`)
Electron 45 removed legacy Node polyfill shims (`events`, `timers`, `url`) from sandboxed preload scripts. Brought compiles `src/electron/preload.ts` as a self-contained CommonJS file (`dist/electron/preload.cjs`) that uses **only** `electron`'s `contextBridge` & `ipcRenderer`, `process.platform`, `process.versions`, and standard Web APIs.

It exposes a single narrow typed bridge at `window.broughtDesktop` (`BroughtDesktopBridge`):

```ts
import { getDesktopBridge, isDesktopRuntime } from 'brought/core';

if (isDesktopRuntime()) {
  const desktop = getDesktopBridge();
  await desktop?.toggleWindowMode();
}
```

Available methods: `isDesktop`, `platform`, `versions`, `getWindowMode()`, `setWindowMode(mode)`, `toggleWindowMode()`, `isFocused()`, `quit()`, and `onWindowModeChange(listener)`. In browser and Node environments, `getDesktopBridge()` returns `null` and `isDesktopRuntime()` returns `false`.

---

## 5. Dev Mode, Automated Smoke Testing & `electron-builder` Packaging

### Desktop Development (`brought dev --desktop`)
1. Starts Vite 8 dev server with HMR (`broughtViteConfig()`).
2. Ensures the Electron 45 binary is downloaded (Electron 45 dropped its `postinstall` hook and downloads lazily — `brought dev --desktop` invokes `install-electron` automatically when needed).
3. Launches Electron running Brought's prebuilt `dist/electron/main.js` with `BROUGHT_DEV_URL` and `BROUGHT_PROJECT_DIR` set.

### Automated WebGPU Desktop Smoke Hook (`BROUGHT_SMOKE_MS`)
For CI or automated verification without manual clicking, set `BROUGHT_SMOKE_MS` (e.g. `BROUGHT_SMOKE_MS=3000`):
- After `did-finish-load` + the configured delay, the Electron main process evaluates `navigator.gpu` / `requestAdapter()`, `window.broughtDesktop`, canvas presence, and collected renderer console/page errors.
- Prints one structured line to stdout:
  ```text
  [BROUGHT_SMOKE] {"ok":true,"url":"...","isSecureContext":true,"hasNavigatorGpu":true,"hasWebGpuAdapter":true,"adapterInfo":"...","hasBroughtDesktop":true,"desktopPlatform":"win32","windowMode":"borderless","canvasCount":1,"versions":{"electron":"...","chrome":"...","node":"..."},"errors":[]}
  ```
- Exits cleanly with code `0` when `ok` is `true` or `1` on uncaught exceptions, renderer crashes, load failures, or console errors.

### Building & Packaging (`brought build --desktop`)
1. Runs `vite build` to emit `dist-web/`.
2. Runs `electron-builder` (add `--unpack` to pass `--dir` for fast local smoke builds without creating an installer) bundling `dist-web/` alongside Brought's prebuilt `dist/electron/main.js` and `dist/electron/preload.cjs`.

### Critical pnpm 12 & Windows Packaging Rules
Every game repository using pnpm 12 + Electron 45 + `electron-builder` on Windows MUST include:
1. **`pnpm-workspace.yaml`** (note: pnpm 12 removed `onlyBuiltDependencies` in favor of `allowBuilds`):
   ```yaml
   allowBuilds:
     electron: true
     electron-winstaller: true
   nodeLinker: hoisted
   ```
   `nodeLinker: hoisted` avoids nested pnpm symlink trees that break `electron-builder` ASAR packing and hit Windows `MAX_PATH` (260-char) limits when `LongPathsEnabled` is unset.
2. **Game-local `devDependencies`**: Keep `electron` and `electron-builder` directly in the game's `devDependencies` (not only transitive inside `brought`) so `electron-builder` resolves the exact Electron version during packaging.

---

## 6. Standalone Web Portability Checklist

Because `dist-web/` is a plain Vite 8 static build, your game ships to the Web with zero Electron assumptions:
- **Guard desktop-only UI** (Quit button, Window Mode selector, platform badge) behind `isDesktopRuntime()` / `getDesktopBridge()`.
- **Do not expose a fake "VSync Off" toggle on Web**: Standard browsers cannot disable VSync from JavaScript; keep rendering VSync-locked via `requestAnimationFrame` / Ritmo `FixedLoop` with interpolated transforms (`RenderSync.interpolate`).
- **Self-host Draco decoders** in `public/draco/` and pass `dracoDecoderPath` to `createBroughtRenderer()` so both offline Electron and strict-CSP Web hosts decode compressed glTF/GLB assets locally.
- **Avoid Node built-ins** anywhere under `src/sim/` or `src/view/` (`brought/core`, `brought/render`, `brought/physics2d`, `brought/physics3d`, and `brought/audio` are all pure browser-compatible ESM).
- **Audio autoplay**: On the Web, browsers suspend `AudioContext` until the first user gesture — unlock/start music inside a `pointertap` or key handler (see `node_modules/@pixi/sound/skills/pixijs-sound/references/autoplay-and-ios.md`).
- **Deploy `dist-web/` directly** using `pnpm exec brought build` (adjust `web.base` in `brought.config.json`, e.g. `'./'`, for subpath hosts like itch.io or GitHub Pages).
