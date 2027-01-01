# Electron 45, WebGPU & Dual Web/Desktop Deployment

Brought compiles your game once with **Vite 8** into a portable static bundle (`dist-web/`) that runs natively in two places without code forks:

1. **Standalone Web** — any static host (itch.io, Cloudflare Pages, GitHub Pages, Netlify, S3, including subpath mounts like `/games/my-game/`).
2. **Electron 45 Desktop** — prebuilt WebGPU-enabled desktop shell serving `dist-web/` over the privileged secure `brought://` protocol, with production crash & rotating file logging, atomic `userData` storage, window-state persistence, multi-display/kiosk/TUIO 1.1 support, and `electron-builder` packaging.

---

## 1. WebGPU Top Priority Policy

WebGPU is Brought's top-priority backend across every platform:

| Target | Default Backend Resolution | What happens if WebGPU is unavailable? |
| --- | --- | --- |
| **Electron 45 Desktop** | WebGPU **always enabled** out of the box (Chromium 156 + Dawn: D3D12 on Windows, Metal on macOS, Vulkan on Linux) over secure `brought://`. | If `webgpuRequiredOnDesktop: true`, fails fast with an explicit diagnostic error. If `false` (default), logs a clear warning and falls back to **WebGL2**. |
| **Standalone Web (`dist-web/`)** | `preference: ['webgpu', 'webgl']` — always tries **WebGPU first**. | Automatically falls back to **WebGL2** ONLY when WebGPU is unavailable (unless `requireWebGpu: true`, which passes `['webgpu']`). |

> **Never `'canvas'`**: `BroughtRendererBackend` is strictly `'webgpu' | 'webgl'`. Brought never downgrades to the software 2D Canvas renderer, which silently skips filters, `Mesh`, and `@pixi/3d`.

### Electron Pre-Ready GPU Configuration (`configureWebGpuForElectron`)
Before `app.whenReady()`, `brought/electron` always configures Chromium for reliable hardware WebGPU:
- Calls `app.disableDomainBlockingFor3DAPIs()` so WebGPU/WebGL contexts are not silently domain-blocked after driver hiccups.
- On Linux (`process.platform === 'linux'`), appends `enable-features=Vulkan` and `ozone-platform-hint=auto`.
- When `desktop.webgpuUnsafe: true` or `BROUGHT_UNSAFE_WEBGPU=1` is set (for CI SwiftShader or legacy GPU testing), appends `enable-unsafe-webgpu` and `ignore-gpu-blocklist`.
- When `desktop.autoplayPolicy === 'no-user-gesture-required'`, appends `autoplay-policy=no-user-gesture-required` (ideal for unattended wall/kiosk installations).

### VSync On by Default (Web & Electron)
- **Keep VSync enabled by default**: Browsers and Electron/Chromium enable VSync automatically (`requestAnimationFrame` cadence + WebGPU/WebGL compositor swap). `configureWebGpuForElectron` intentionally omits `--disable-gpu-vsync` and `--disable-frame-rate-limit` — never add either flag to default Electron Chromium flags, and always drive rendering via `requestAnimationFrame` / Ritmo `FixedLoop` (never `setTimeout`/`setInterval` render loops).
- **`targetFps` vs. display refresh rate**: `targetFps` in `brought.config.json` (default `60` Hz) is the fixed deterministic simulation tick rate; display presentation remains VSync-locked to the monitor's refresh rate with interpolated transforms (`RenderSync.interpolate`).
- **No fake Web VSync toggle**: Standard browsers cannot disable VSync from JavaScript — do not expose a fake "VSync Off" toggle in browser/Web settings menus.

### Cross-Backend Shader Requirement
Because standalone Web builds fall back to WebGL2 on browsers/GPUs without WebGPU, **every custom 2D `Filter` and `@pixi/3d` `ShaderBit` / `PostEffect` MUST provide both `gpu` (WGSL) and `gl` (GLSL) programs** — use `createDualFilter`, `createDualShaderBit`, and `createDualPostEffect` from `brought/render`.

---

## 2. Privileged `brought://` Scheme, Subpath Portability & Offline Draco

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

Key capabilities:
- **WebGPU Secure Context**: `navigator.gpu` requires a secure context; `brought://app/index.html` guarantees `window.isSecureContext === true`.
- **Single-Game & Multi-Host Serving**: `mountBroughtProtocol` serves either a single `distWebDir` or a custom `protocolResolver(hostname) => dirPath | null` (with strict per-host path & symlink jailing) for multi-game hub shells.
- **Correct WASM & Streaming MIME Types**: Streams files via `protocol.handle` + `net.fetch(pathToFileURL(...))`, ensuring `application/wasm` MIME types and range/streaming media work reliably.
- **Dev + Prod COOP/COEP Parity**: Setting `desktop.crossOriginIsolated: true` in `brought.config.json` attaches `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` in **both** Electron's `mountBroughtProtocol` and Vite's `broughtViteConfig()` (`server.headers` + `preview.headers`), so `SharedArrayBuffer` behaves identically in dev and packaged builds.
- **Relative Asset URLs & Subpath-Safe Offline Draco**:
  - Use relative asset paths (`./assets/hero.glb`, `./draco`) so `dist-web/` (`web.base: './'`) works identically under Electron's `brought://app/` AND static Web subpath hosts like `https://user.github.io/my-game/` or itch.io iframes!
  - **Important Draco worker detail**: `@pixi/3d`'s inline blob worker resolves relative Draco URLs against `self.location.origin` (NOT `document.baseURI`). Brought's `createBroughtRenderer({ dracoDecoderPath })` automatically resolves relative paths against `document.baseURI` via `resolveDracoDecoderUrl(...)` before passing absolute URLs to `setDracoDecoderPath`, eliminating 404s on subpath Web hosts!
  - Run `pnpm exec brought draco` (or `brought draco --from <local-dir>`) to self-host Draco 1.5.7 decoders in `public/draco/`, and `brought draco --check` in CI. `broughtViteConfig()` also runs `createBroughtDracoPlugin` to warn if `.glb`/`.gltf` assets reference `KHR_draco_mesh_compression` without local decoders.

---

## 3. Desktop Window Modes, Persistence, Multi-Display & Production Hardening

`DEFAULT_BROUGHT_DESKTOP_CONFIG` launches every Brought desktop game in **borderless fullscreen** with `F11` toggling to/from centered resizable `1280×720` windowed mode:

- **Window State Persistence & Multi-Monitor Clamping** (`persistWindowState: true`): Windowed bounds and mode persist to `userData/window-state.json` and automatically clamp back onto connected displays (`clampWindowBoundsToDisplays`) if a secondary monitor is disconnected.
- **Single-Instance Lock** (`singleInstance: true`): Acquires `app.requestSingleInstanceLock()` and focuses the existing window on duplicate launches; sets Windows AppUserModelId (`app.setAppUserModelId(desktop.appId)`).
- **Minimal macOS Production Menu**: Replaces Electron's default boilerplate macOS menu (Reload / Toggle DevTools / Learn More) with a clean game-only Hide/Quit menu (`buildMacOsProductionMenuTemplate`).
- **Always-On Production Crash & GPU-Loss Logging**: Captures `uncaughtException`, `unhandledRejection`, `render-process-gone`, `child-process-gone` (GPU/Dawn crashes), and `did-fail-load` into `userData/logs/crash.log` (not just in smoke mode), with optional `crashReporter` config and `onCrash` hook.
- **Bring-Style Rotating Engine Logs & Diagnostic Bundles**: `createElectronLogManager` writes structured renderer logs from `brought/logging` (`createDesktopIpcSink`) into a FIFO 10,000-line capped `userData/logs/engine.log` and writes privacy-redacted diagnostic bundles into `userData/diagnostics/*.json`.
- **Atomic `userData` File Storage**: `createUserDataStorageManager` backs `window.broughtDesktop.storage` with strict key & symlink jailing, async `fs/promises` `realpath` normalization for Windows 8.3 short paths (e.g. `RUNNER~1` in temp/runner directories, commit `0e4f2b7`), per-key write serialization, temp-file + `fsync` + `.bak` rotation + atomic rename, and `readWithMeta`/`readBackup` for seamless `.bak` corruption recovery in `brought/save`.
- **Interactive Wall / Kiosk / Hub Support**: Configurable `display` (`'primary' | 'external' | number`), `kiosk`, `hideCursor` (serialized race-free via `createCursorVisibilityController`), `autoplayPolicy`, `backgroundThrottling`, `allowedPermissions`, `chromiumSwitches`, built-in TUIO 1.1 UDP receiver + optional WebSocket relay (`desktop.tuio`), and multi-game `desktop.hub` IPC.

---

## 4. Electron 45 Security Hardening & Sandboxed Preload

`createBroughtDesktopApp` enforces strict Electron 45 security defaults on every window:

- `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `webSecurity: true`, `allowRunningInsecureContent: false`, `autoHideMenuBar: true`.
- Navigation (`will-navigate`) and popup creation (`setWindowOpenHandler`) are locked strictly to `${scheme}://` and (in dev) `BROUGHT_DEV_URL`. External links go exclusively through allowlisted `openExternal(url)` (`https:` and `mailto:` only).

### Zero-Shim CJS Preload (`dist/electron/preload.cjs`)
Electron 45 removed legacy Node polyfill shims (`events`, `timers`, `url`) from sandboxed preload scripts. Brought compiles `src/electron/preload.ts` as a self-contained CommonJS file (`dist/electron/preload.cjs`) that imports **only** `electron` (`contextBridge`, `ipcRenderer`).

It exposes the frozen, typed `BroughtDesktopBridge` at `window.broughtDesktop` (accessible safely via `getDesktopBridge()` / `isDesktopRuntime()` from `brought/core`):
- Window & lifecycle: `getWindowMode()`, `setWindowMode(mode)`, `toggleWindowMode()`, `isFocused()`, `quit()`, `onWindowModeChange`, `onFocusChange`, `onPowerEvent`, `openExternal(url)`, `setCursorVisible(visible)` (serialized through `createCursorVisibilityController` in `src/electron/cursor.ts` — a single promise queue tracking `desiredCursorVisible`, `cursorCssKey`, and document generation across navigations/reloads so concurrent IPC, `did-finish-load`, and `onReady` calls can never race `insertCSS`/`removeInsertedCSS` or leak hidden-cursor stylesheets, commit `b78b53a`), `getDisplays()` (includes `displayFrequency`), `moveToDisplay(selector)`.
- Storage (`window.broughtDesktop.storage`): `read`, `readWithMeta`, `readBackup`, `write`, `remove`, `list`, `revealDir`.
- Logs & diagnostics (`window.broughtDesktop.logs`): `append`, `flush`, `readTail`, `writeDiagnosticBundle` / `saveDiagnosticBundle`, `revealDir` / `revealLogsDir` / `revealDiagnosticsDir`.
- Optional wall/hub bridges: `tuio` (`onFrame`, `getStatus`) and `hub` (`invoke`, `send`, `onMessage`).

### Windows GitHub Actions CI & Preload Purity Gate (`.github/workflows/ci.yml`)
Every push and pull request to `main` runs on `windows-latest` (`pnpm install --frozen-lockfile`, `pnpm run build`, `pnpm run check`) and executes an automated **Electron preload sandbox purity gate** against `dist/electron/preload.cjs` that fails CI if the bundle contains any `require()` other than `"electron"`, any dynamic `require(...)`, any ESM `import`, or any Node built-in module, or if `contextBridge.exposeInMainWorld` is missing.

---

## 5. Dev Mode, Strict Smoke Harness & Packaging

### Desktop Development (`brought dev --desktop`)
1. Starts Vite 8 dev server with HMR (`broughtViteConfig()`, preserving configured port unless `--port` is explicitly passed).
2. Auto-ensures the Electron 45 binary is downloaded (Electron 45 downloads lazily).
3. Launches Electron running `dist/electron/main.js` with `BROUGHT_DEV_URL` and `BROUGHT_PROJECT_DIR` (add `--devtools` or press `F12` in dev; `--source` enables `brought-dev` live engine TypeScript exports).

### Strict WebGPU Desktop Smoke Hook (`BROUGHT_SMOKE_MS`)
Run `pnpm exec brought dev --desktop --smoke 3000` (or set `BROUGHT_SMOKE_MS=3000`):
- Evaluates `navigator.gpu` / `requestAdapter()`, `window.isSecureContext`, `window.broughtDesktop`, canvas count, and collected renderer/main errors.
- Prints one structured `[BROUGHT_SMOKE]` JSON line and passes (`ok: true`, exit `0`) **only** when `errors.length === 0`, `isSecureContext === true`, `hasBroughtDesktop === true`, `hasNavigatorGpu === true`, `canvasCount > 0`, and (when `webgpuRequiredOnDesktop: true`) `hasWebGpuAdapter === true`.

### Building & Packaging
- **Standalone Web**: `pnpm exec brought build [--zip] [--base <path>] [--sourcemap]` -> `dist-web/` (and optional itch.io-ready ZIP in `release/`). Test subpath/COOP locally with `pnpm exec brought preview --base /subpath/ --coop`.
- **Desktop**: `pnpm exec brought build --desktop [--unpack] [--platform win,mac,linux] [--arch x64,arm64] [--publish never]`.
- **pnpm 12 + Windows Packaging**: Always keep `pnpm-workspace.yaml` with `allowBuilds: { electron: true, electron-winstaller: true }` and `nodeLinker: hoisted`, and keep `electron` + `electron-builder` directly in the game's `devDependencies`.

---

## 6. Standalone Web Portability Checklist

- Guard desktop-only UI (Quit button, Window Mode selector, Reveal Saves Folder) behind `isDesktopRuntime()` / `getDesktopBridge()`.
- Keep VSync on by default; do not expose a fake "VSync Off" toggle on Web.
- Self-host Draco decoders (`brought draco`) and use relative asset paths so `dist-web/` works under subpath hosts (itch.io, GitHub Pages) as well as Electron `brought://`.
- Use `brought/save` (`createAutoSaveStore` -> Desktop / IndexedDB / LocalStorage / Memory) and `brought/logging` (`downloadDiagnosticBundleInBrowser` on Web, `saveDiagnosticBundleToDesktop` on Electron).
- Verify subpath + COOP/COEP portability locally via `pnpm exec brought preview --base /subpath/ --coop` before publishing.
