# Electron 45, Steam & Dual Desktop/Web Deployment

Brought compiles your game once with **Vite 8** into a lean static bundle (`dist-web/`) that ships natively to two primary targets without code forks:

1. **Steam / Electron 45 Desktop (Primary)** — WebGPU-enabled Electron 45 shell serving `dist-web/` over the privileged secure `brought://` protocol, with first-class Steamworks SDK integration (achievements, stats, rich presence, Steam Cloud, Steam Overlay safety, Steam Deck / Linux GameScope & OSK), unpacked SteamPipe depot builds (`brought build --steam`), crash logging, atomic `userData` storage, and window-state persistence.
2. **Standalone Web (Secondary)** — any static host (itch.io, Cloudflare Pages, GitHub Pages, Netlify, S3, including subpath mounts like `/games/my-game/`) where `brought/steam` and desktop hooks gracefully degrade to zero-throw no-ops.

---

## 1. WebGPU Top Priority & VSync Policy

WebGPU is Brought's top-priority backend across every platform:

| Target | Default Backend Resolution | What happens if WebGPU is unavailable? |
| --- | --- | --- |
| **Steam / Electron 45 Desktop** | WebGPU **always enabled** out of the box (Chromium 156 + Dawn: D3D12 on Windows, Metal on macOS, Vulkan on Linux / Steam Deck) over secure `brought://`. | If `webgpuRequiredOnDesktop: true`, fails fast with a diagnostic error. If `false` (default), logs a clear warning and falls back to **WebGL2**. |
| **Standalone Web (`dist-web/`)** | `preference: ['webgpu', 'webgl']` — always tries **WebGPU first**. | Automatically falls back to **WebGL2** ONLY when WebGPU is unavailable (unless `requireWebGpu: true`, which passes `['webgpu']`). |

> **Never `'canvas'`**: `BroughtRendererBackend` is strictly `'webgpu' | 'webgl'`. Brought never downgrades to the software 2D Canvas renderer.

### Electron Pre-Ready GPU & Steam Configuration (`configureWebGpuForElectron` + `configureElectronForSteam`)
Before `app.whenReady()`, `brought/electron` configures Chromium for reliable hardware WebGPU, Steam Overlay compatibility, and Steam Deck / Linux GameScope:
- Calls `app.disableDomainBlockingFor3DAPIs()` so WebGPU/WebGL contexts are not domain-blocked after driver hiccups.
- On Linux (`process.platform === 'linux'`), appends `enable-features=Vulkan` and `ozone-platform-hint=auto`; when Steam Deck / GameScope (`GAMESCOPE_WAYLAND_DISPLAY`, `SteamDeck=1`, or `STEAM_DECK=1`) is detected, `configureElectronForSteam` applies safe Wayland/X11/Vulkan presentation settings.
- When `steam.overlaySafe` is enabled (default `true`), keeps GPU presentation flags compatible with the Steam In-Game Overlay.
- When `desktop.webgpuUnsafe: true` or `BROUGHT_UNSAFE_WEBGPU=1` is set (CI SwiftShader or legacy GPU testing), appends `enable-unsafe-webgpu` and `ignore-gpu-blocklist`.
- When `desktop.autoplayPolicy === 'no-user-gesture-required'`, appends `autoplay-policy=no-user-gesture-required` so desktop/Steam games can play intro/menu audio immediately on launch.

### VSync On by Default (Web & Electron)
- **Keep VSync enabled by default**: `configureWebGpuForElectron` intentionally omits `--disable-gpu-vsync` and `--disable-frame-rate-limit` — never add either flag to default Electron Chromium flags, and always drive rendering via `requestAnimationFrame` / Ritmo `FixedLoop` (never `setTimeout`/`setInterval`).
- **`targetFps` vs. display refresh rate**: `targetFps` in `brought.config.json` (default `60` Hz) sets the fixed simulation tick rate; presentation remains VSync-locked to the monitor's refresh rate (60/90/120/144/240 Hz) with interpolated transforms (`RenderSync.interpolate`).
- **No fake Web VSync toggle**: Standard browsers cannot disable VSync from JavaScript — do not expose a fake "VSync Off" toggle in Web settings menus.

### Cross-Backend Shader Requirement
Because standalone Web builds fall back to WebGL2 on browsers/GPUs without WebGPU, **every custom shader MUST provide both `gpu` (WGSL) and `gl` (GLSL) programs** — use `createDualFilter` (`brought/render`) for 2D and `createDualShaderBit` / `createDualPostEffect` (`brought/render3d`) for 3D.

---

## 2. Steamworks Integration, Steam Overlay & Steam Deck (`brought/steam`, `brought/electron`)

### Configuration (`brought.config.json`)
```json
{
  "id": "star-drifter",
  "name": "Star Drifter",
  "steam": {
    "enabled": true,
    "appId": 480,
    "restartAppIfNecessary": false,
    "cloudSaves": true,
    "steamIdScopedStorage": true,
    "overlaySafe": true
  }
}
```
- `appId`: Numeric Steam App ID (use `480` Spacewar for local dev testing; swap to your real Steam App ID for release depots).
- `restartAppIfNecessary`: Set `false` during local dev; set `true` for shipped SteamPipe depots so direct `.exe` launches relaunch cleanly through Steam.
- `cloudSaves`: Enable Steam Cloud (`ISteamRemoteStorage`) sync via `createSteamCloudSaveStore`.
- `steamIdScopedStorage`: Default `true` — isolates local Electron `userData/storage/<steamId>/` per active Steam64 account on shared PCs.
- `overlaySafe`: Default `true` — preserves Steam Overlay compatibility (`Shift+Tab` / Steam Deck overlay).

### Sandboxed Steamworks Main Bridge (`createSteamMainBridge`)
In Electron's main process, `createSteamMainBridge` dynamically imports the optional peer `steamworks.js` (never bundled into `dist/electron/main.js` — `deps.neverBundle: ['electron', 'steamworks.js']`) and exposes a strictly typed IPC bridge at `window.broughtDesktop.steam`:
- If `steamworks.js` is not installed or the Steam client is not running, `createSteamMainBridge` gracefully returns an unavailable no-op bridge — local builds and Web builds never crash.
- **Renderer / Client usage (`brought/steam`)**:
  ```ts
  import { createSteamService, createSteamCloudSaveStore } from 'brought/steam';

  const steam = createSteamService(); // Reads getSteamBridge(), safe no-op on Web/offline
  if (await steam.isAvailable()) {
    const user = await steam.getUserInfo(); // { steamId, personaName, isSteamDeck, appId }
    await steam.setRichPresence('status', 'In Arena');
    await steam.unlockAchievement('FIRST_WIN');
    await steam.storeStats();
  }
  ```
- **Headless testing & non-Steam dev**: Pass `createMockSteamBridge({ isSteamDeck: true, cloudEnabled: true, ... })` into `createSteamService({ bridge })` or `createSteamCloudSaveStore({ bridge })` to test achievements, stats, rich presence, OSK text entry, and Steam Cloud round-trips deterministically in Vitest.

### Steam Deck & Controller Readiness
- **Gamepad + Keyboard by default**: Starter templates wire both `Gamepad` and `Keyboard` controls out of the box.
- **Steam Deck Prompt Glyphs**: `createInputPromptResolver` in `brought/render` includes the `'steamdeck'` device family (`STEAMDECK_GLYPHS`: ABXY, LB/RB/LT/RT, L4/L5/R4/R5 grip buttons, Menu/View/Steam/QAM, sticks/trackpads).
- **On-Screen Keyboard (OSK)**: Call `await steam.showGamepadTextInput({ description: 'Enter pilot name', maxLength: 24 })` to open the Steam Deck / Big Picture text input dialog cleanly.
- **Lifecycle Hooks**: Hook `visibilitychange` and `pagehide` alongside `beforeunload` in `src/main.ts` to pause audio/simulation and flush saves cleanly when the Steam Overlay opens, the player Alt-Tabs, or the Steam Deck sleeps.

---

## 3. Privileged `brought://` Scheme, Subpath Portability & Offline Draco

Packaged desktop apps NEVER load `file://index.html`. Instead, `brought/electron` registers a custom privileged scheme (default `brought`, configurable via `desktop.scheme`) with `standard`, `secure`, `supportFetchAPI`, `corsEnabled`, and `stream` privileges:
- **WebGPU Secure Context**: `brought://app/index.html` guarantees `window.isSecureContext === true` so `navigator.gpu` is always available.
- **Correct WASM & Streaming MIME Types**: Streams files via `protocol.handle` + `net.fetch(pathToFileURL(...))` with strict path & symlink jailing.
- **Dev + Prod COOP/COEP Parity**: Enabling `crossOriginIsolated: true` (in `broughtViteConfig()` and/or `brought.config.json` `desktop.crossOriginIsolated`) attaches `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` in Vite dev, Vite preview, and Electron `brought://` so `SharedArrayBuffer` behaves identically everywhere.
- **Relative Asset URLs**: Keep `web.base: './'` and relative asset URLs (`./assets/hero.png`) so `dist-web/` runs identically under Electron `brought://app/` and static Web subpath hosts (itch.io, GitHub Pages).
- **Offline Draco (3D Games Only)**: Pure 2D games using `brought/render` do NOT need Draco. For 3D games using `brought/render3d` with Draco-compressed `.glb`/`.gltf` models, run `pnpm exec brought draco` to self-host Draco 1.5.7 decoders in `public/draco/` and pass `dracoDecoderPath` to `createBroughtRenderer3D` (`resolveDracoDecoderUrl` resolves relative paths against `document.baseURI` so inline blob workers work on both `brought://` and Web subpath hosts).

---

## 4. Desktop Window Modes, Hardening & Sandboxed Preload

`DEFAULT_BROUGHT_DESKTOP_CONFIG` launches every desktop game in **borderless fullscreen** (`windowMode: 'borderless'`) with `F11` toggling to/from centered resizable `1280×720` windowed mode:
- **Window State Persistence & Multi-Monitor Clamping** (`persistWindowState: true`): Persists bounds/mode to `userData/window-state.json` and clamps back onto connected displays (`clampWindowBoundsToDisplays`) if a monitor is unplugged.
- **Single-Instance Lock** (`singleInstance: true`): Acquires `app.requestSingleInstanceLock()` and sets Windows AppUserModelId (`desktop.appId`).
- **Minimal macOS Production Menu**: Clean game-only Hide/Quit menu (`buildMacOsProductionMenuTemplate`).
- **Always-On Production Crash Logging**: Captures `uncaughtException`, `unhandledRejection`, `render-process-gone`, `child-process-gone` (GPU/Dawn crashes), and `did-fail-load` into `userData/logs/crash.log`.
- **Optional Async Rotating Engine Logs (`brought/logging`)**: `createElectronLogManager` backs `window.broughtDesktop.logs` with true async `node:fs/promises` serialized queues (zero `Atomics.wait`), a FIFO 10,000-line `userData/logs/engine.log`, synchronous crash-safe `crash.log`, and `userData/diagnostics/` atomic writes whenever a game opts into `brought/logging`.
- **Atomic Zero-Base64 `userData` File Storage (`brought/save`)**: `createUserDataStorageManager` backs `window.broughtDesktop.storage` with strict key/symlink jailing, async `fs/promises` `realpath` normalization (Windows 8.3 short paths such as `RUNNER~1`), per-key write serialization, temp-file + `fsync` + `.bak` rotation + atomic rename, native binary `readBytes`/`readBackupBytes`/`writeBytes` IPC (`brought:storage:readBytes`, `brought:storage:writeBytes` — zero Base64 CPU or 33% bloat for `BSAV` saves), optional Steam-ID directory scoping (`userData/storage/<steamId>/`), and `readWithMeta`/`readBackup` for `.bak` recovery.
- **Multi-Display & Cursor Controls**: `desktop.display` (`'primary' | 'external' | number`), `desktop.hideCursor`, `getDisplays()` (includes `displayFrequency`), `moveToDisplay(selector)`, and race-free serialized `setCursorVisible(visible)` (`createCursorVisibilityController`).

### Electron 45 Security & Zero-Shim CJS Preload (`dist/electron/preload.cjs`)
- Enforces `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `webSecurity: true`, `allowRunningInsecureContent: false`, and strict navigation/popup allowlisting (`openExternal` allows only `https:` and `mailto:`).
- Compiles `src/electron/preload.ts` as a self-contained CommonJS file importing **only** `electron` (`contextBridge`, `ipcRenderer`), enforced on every push/PR by CI's preload sandbox purity gate.
- Exposes `window.broughtDesktop` (read safely via `getDesktopBridge()` / `isDesktopRuntime()` and `getSteamBridge()` / `isSteamRuntime()` from `brought/core`): window/lifecycle/display/cursor APIs, `storage`, `logs`, and `steam`.

---

## 5. Dev Mode, Smoke Harness & SteamPipe / Web Builds

### Desktop Development & Strict Smoke Check
- Run `pnpm exec brought dev --desktop` to launch Vite 8 HMR + Electron 45 (`--devtools` or `F12` opens DevTools; `--source` uses live `brought-dev` engine sources).
- Run `pnpm exec brought dev --desktop --smoke 3000` (or set `BROUGHT_SMOKE_MS=3000`) to verify `[BROUGHT_SMOKE]` passes (`ok: true`, exit `0`) with `errors: []`, `isSecureContext: true`, `hasBroughtDesktop: true`, `hasNavigatorGpu: true`, `canvasCount >= 1`, and (when `webgpuRequiredOnDesktop: true`) `hasWebGpuAdapter: true`.

### SteamPipe Unpacked Depot Build (`brought build --steam`)
SteamPipe distributes game files directly from an unpacked directory (Steam handles delta compression and installation natively — do NOT ship an NSIS/DMG installer inside a Steam depot):
```sh
# 1. Build lean Vite bundle + unpacked SteamPipe-ready Electron depot folder
pnpm exec brought build --steam

# 2. Verify no dev steam_appid.txt leaked into the unpacked depot (CLI warns automatically)
# 3. Point your SteamPipe depot .vdf ContentRoot at the unpacked release folder
```
- Enable `steam.restartAppIfNecessary: true` in `brought.config.json` for release builds (and keep `steam_appid.txt` strictly out of shipped depots).
- Keep `pnpm-workspace.yaml` with `allowBuilds: { electron: true, electron-winstaller: true }` and `nodeLinker: hoisted`, and keep `electron` + `electron-builder` in the game's `devDependencies`.

### Standalone Web & General Desktop Packaging
- **Standalone Web (itch.io / Static Host)**: `pnpm exec brought build --web --zip` (or `brought build --zip`) builds `dist-web/` and packages an itch.io-ready ZIP in `release/`. Verify subpath + COOP/COEP locally via `pnpm exec brought preview --base /subpath/ --coop`.
- **Direct Desktop Installers (Non-Steam)**: `pnpm exec brought build --desktop [--unpack] [--platform win,mac,linux] [--arch x64,arm64] [--publish never]`.

---

## 6. Standalone Web Portability Checklist

- Guard desktop/Steam-only UI (Quit button, Window Mode selector, Reveal Saves Folder, Steam Deck OSK) behind `isDesktopRuntime()` / `isSteamRuntime()` (`brought/core`).
- Use `createSteamService()` (`brought/steam`) so Steam calls become zero-throw no-ops on Web.
- Keep VSync on by default; do not expose a fake "VSync Off" toggle on Web.
- Hook `visibilitychange` + `pagehide` alongside `beforeunload` for clean audio/save pause across Steam Overlay, Electron close, and Web tabs.
- For 2D games, import only `brought/render` so Web and Steam bundles carry **0 B of `@pixi/3d`**. For 3D games (`brought/render3d`), self-host Draco decoders (`brought draco`) and use relative asset paths.
- When opting into `brought/save` / `brought/logging`, use `createAutoSaveStore` (or `createSteamCloudSaveStore` with automatic fallback) and `downloadDiagnosticBundleInBrowser` on Web / `saveDiagnosticBundleToDesktop` on Electron.
