# Opt-In 3-Lane Crash-Safe & Steam Cloud Saving (`brought/save`)

> **Opt-In Subsystem**: `brought/save` is an **optional, recommended helper** — enable it with `brought create <dir> --save` or add it whenever a game needs persistent settings, progression, or Steam Cloud-synced save slots. Simple prototypes without persistence do not need to wire `brought/save`.
>
> **Best Practice When Saving**: Whenever your game persists player saves or settings, route them through `brought/save` (`createAutoSaveStore` or `createSteamCloudSaveStore` + `createUnifiedSaveSystem` / `createGameSaveCoordinator`) instead of writing directly to raw `localStorage`. `brought/save` is a host/view-only subpath and is blocked in `src/sim/**`.

Brought's save system builds directly on `SaveStorageService`, `SaveSlotMeta`, `SaveSlotEnvelope`, Electron's sandboxed `BroughtDesktopStorageBridge`, and Steam Cloud (`BroughtSteamBridge`) — with **zero external dependencies**.

---

## 1. Storage Auto-Selection & Steam Cloud (`createAutoSaveStore`, `createSteamCloudSaveStore`)

### Local / Desktop / Web Auto-Selection (`createAutoSaveStore`)
`createAutoSaveStore({ namespace })` automatically selects the safest available storage backend for the active runtime:

1. **Electron Desktop (`createDesktopBackupSaveStore`)**: Uses `window.broughtDesktop.storage` (`userData/storage/`, or `userData/storage/<steamId>/` when `steam.steamIdScopedStorage: true`), where Electron's `createUserDataStorageManager` writes to a sibling `.tmp`, calls `fsync`, rotates the prior valid file into `.bak`, and atomically renames into place. Uses native **zero-Base64 binary IPC** (`readBytes`, `readBackupBytes`, `writeBytes` over `brought:storage:readBytes` / `brought:storage:writeBytes`) so `BSAV` containers write raw `Uint8Array` bytes directly to disk without Base64 CPU or 33% bloat (while seamlessly reading legacy `BSAV_B64:` files and falling back to string `read`/`write` for custom mocks).
2. **Browser IndexedDB (`createIndexedDbSaveStore`)**: Multi-MB native binary (`Uint8Array`) browser persistence with `.bak` rotation.
3. **Browser `localStorage` (`createLocalStorageSaveStore`)**: Fallback when IndexedDB is unavailable/restricted.
4. **Headless Memory (`createMemoryBackupStore`)**: Deterministic zero-DOM store for Node Vitest suites (note: `createMemorySaveStore` in `brought/core` / `brought/testing` also implements `SaveStorageService` and adapts cleanly via `adaptSaveStorageToBackupStore`).

### Steam Cloud Saving (`createSteamCloudSaveStore` from `brought/steam`)
For Steam games with cloud saves enabled (`steam.cloudSaves: true`), plug `createSteamCloudSaveStore` directly into `createUnifiedSaveSystem` — it implements `BackupSaveStore` (backend `'steam-cloud'`), encodes binary `Uint8Array` payloads cleanly over `BroughtSteamBridge.cloud*`, maintains `.bak` backups, mirrors raw `Uint8Array` bytes directly to the local fallback when `writeThroughLocal: true` (zero double Base64 on Electron binary storage or IndexedDB!), and **automatically falls back to `createAutoSaveStore()` on Web or when Steam Cloud is offline/disabled**:

```ts
import { createSteamCloudSaveStore, scopeStorageNamespaceForSteam } from 'brought/steam';
import { createAutoSaveStore, createUnifiedSaveSystem } from 'brought/save';

const localFallback = createAutoSaveStore({
  namespace: scopeStorageNamespaceForSteam(config.id, steamUser?.steamId),
});

const store = createSteamCloudSaveStore({
  fallback: localFallback,
  prefix: 'saves/',
  writeThroughLocal: true,
});

const saveSystem = createUnifiedSaveSystem({
  store,
  defaultCompression: 'gzip',
  createBackupByDefault: true,
});
```

---

## 2. The 3-Lane Decision Matrix (`createUnifiedSaveSystem`)

| Lane | API | Format & Integrity | Best For |
| --- | --- | --- | --- |
| **Lane A — `raw`** | `saveRaw` / `loadRaw` | Human-editable JSON + optional Zod validation + `.bak` backup | Settings (`settings.json`), key rebindings, display preferences |
| **Lane B — `envelope`** | `saveEnvelope` / `loadEnvelope` | `BSAV` 32-byte header + Web Streams `gzip`/`deflate` (auto-fallback to `'none'` when unavailable) + IEEE CRC32 + `SaveSlotEnvelope` (`schemaVersion`, `schemaFingerprint`, `SaveSlotMeta`) + `.bak` auto-recovery | Save slots, player progression, Ritmo `Snapshot.save` / `Snapshot.restore` |
| **Lane C — `chunked`** | `saveChunked` / `loadChunked` | `BSAV` header + compression + IEEE CRC32 + Bring-style 16-byte `[u64 chunkId][u16 ver][u16 flags][i32 len]` `SaveChunkWriter` / `SaveChunkReader` | Multi-MB open worlds, tile/voxel maps, SoA dumps (unknown chunks skipped cleanly, bounds-checked corruption detection) |

### Background Web Worker Offload (`worker: true` Default)
- **Off-main-thread by default**: `createUnifiedSaveSystem` defaults to `worker: true` (`createWorkerSaveCodec`), running `JSON.stringify`/`JSON.parse`, UTF-8 encoding, IEEE CRC32, `CompressionStream`/`DecompressionStream`, `BSAV` container framing, and Base64 conversion inside a zero-dependency **inline Blob Web Worker** (`SAVE_WORKER_SCRIPT`) with zero-copy `ArrayBuffer` transfers so multi-MB autosaves never hitch 60/144 Hz gameplay frames.
- **Bundler-free & CSP-safe**: Works identically under Electron `brought://`, Vite `base: './'`, and static Web subpath hosts with zero extra worker asset URLs, and automatically falls back to main-thread `codec.ts` in Node/Vitest, strict-CSP environments, uncloneable payloads, or worker failure.
- **Lifecycle**: Call `await saveSystem.dispose()` on shutdown to flush queued slots and terminate the worker cleanly (pass `worker: false` to disable, or `{ workerFactory }` to inject a custom/test worker).

### Crash Safety, `CompressionStream` Fallback & `.bak` Corruption Recovery
- **Graceful `CompressionStream` fallback**: When `defaultCompression` (or a requested `'gzip'`/`'deflate'` codec) is unavailable because `CompressionStream` is absent in the host runtime, writes cleanly fall back to `'none'` instead of throwing `SaveCodecError('unsupported')` or failing with `io_error`. Strict error checking is preserved when *reading* a compressed payload in a runtime lacking `DecompressionStream`.
- **Per-slot async FIFO write queue**: Concurrent autosaves and manual saves on the same slot never interleave or corrupt each other.
- **Path hardening (`sanitizeSaveKey`)**: Strips path traversal and drive prefixes, prefixes Windows reserved DOS device names (`CON`, `PRN`, `AUX`, `NUL`, `COM1`–`COM9`, `LPT1`–`LPT9`), caps segments at 224 UTF-8 bytes (headroom under Linux's 255B `NAME_MAX` for `.bak`/`.tmp`), and excludes `*.tmp`/`*.bak` from slot listings.
- **Streaming zip-bomb guard**: Decompression enforces `maxSaveBytes` (default 64 MiB) before buffering.
- **Automatic `.bak` recovery**: If primary is missing, truncated, fails Zod validation, or fails IEEE CRC32 verification, `UnifiedSaveSystem` automatically loads and verifies `.bak`:
  - Returns `{ ok: true, loadedFromBackup: true, ... }`, logs a `warn` (when a logger is attached), and increments `totalBackupRecoveries`.
  - If primary is missing AND `.bak` is corrupt, returns `{ ok: false, error: 'corrupted' }` — never silently returning `'not_found'`.

---

## 3. High-Level Coordinator (`createGameSaveCoordinator`)

For games combining settings and Ritmo ECS snapshots:

```ts
import {
  createAutoSaveStore,
  createGameSaveCoordinator,
  createUnifiedSaveSystem,
} from 'brought/save';

const store = createAutoSaveStore({ namespace: config.id });
const saveSystem = createUnifiedSaveSystem({
  store,
  defaultCompression: 'gzip',
  createBackupByDefault: true,
});

const saves = createGameSaveCoordinator({
  gameId: config.id,
  saveSystem,
});

// Save & restore Ritmo ECS runtime (automatically uses Snapshot.save/restore + migrations).
// Pass `includeChecksum: false` on frequent autosaves to skip Ritmo's second ECS traversal
// (`Snapshot.checksum`) while keeping full BSAV IEEE CRC32 container verification.
await saves.saveRuntimeSlot('slot-1', runtime, {
  label: 'Chapter 2 — Harbor',
  playtimeSteps: time.step,
  includeChecksum: true,
});
await saves.loadRuntimeSlot('slot-1', runtime);

// Portable CRC32-verified save export / import for player backups or support recovery
const exported = await saves.exportTransferBundle({ slotIds: ['slot-1'] });
await saves.importTransferBundle(exported.json);
```

### Headless Migration & Cloud Testing (`brought/testing`, `brought/steam`)
Verify backward compatibility of historical save fixtures in Node Vitest using `assertSaveMigrations` from `brought/testing` with `createMemoryBackupStore` (`brought/save`), and verify Steam Cloud fallback & `.bak` recovery headlessly using `createMockSteamBridge` + `createSteamCloudSaveStore` (`brought/steam`).
