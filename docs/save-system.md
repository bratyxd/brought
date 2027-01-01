# Unified 3-Lane Crash-Safe Saving (`brought/save`)

Brought ships a Bring-Engine-inspired 3-lane persistence system built directly on top of `SaveStorageService`, `SaveSlotMeta`, `SaveSlotEnvelope`, and Electron's sandboxed `BroughtDesktopStorageBridge` — with **zero external dependencies**.

> **Mandatory Rule**: Never write game saves directly to raw `localStorage`. Always route settings, profiles, LiveOps state, and Ritmo world snapshots through `brought/save` (`createAutoSaveStore` + `createUnifiedSaveSystem` / `createGameSaveCoordinator`). `brought/save` is a host/view/meta subpath and is blocked in `src/sim/**`.

---

## 1. Storage Auto-Selection (`createAutoSaveStore`)

`createAutoSaveStore({ namespace })` automatically selects the safest available storage backend for the active runtime:

1. **Electron Desktop (`createDesktopBackupSaveStore`)**: Uses `window.broughtDesktop.storage` (`userData/storage/`), where Electron's `createUserDataStorageManager` writes to a sibling `.tmp`, calls `fsync`, rotates the prior valid file into `.bak`, and atomically renames into place — plus `readWithMeta` / `readBackup` for seamless `.bak` recovery.
2. **Browser IndexedDB (`createIndexedDbSaveStore`)**: Multi-MB native binary (`Uint8Array`) browser persistence with `.bak` rotation.
3. **Browser `localStorage` (`createLocalStorageSaveStore`)**: Fallback when IndexedDB is unavailable/restricted.
4. **Headless Memory (`createMemoryBackupStore`)**: Deterministic zero-DOM store for Node Vitest suites (note: `createMemorySaveStore` in `brought/core` / `brought/testing` also implements `SaveStorageService` and adapts cleanly via `adaptSaveStorageToBackupStore`).

---

## 2. The 3-Lane Decision Matrix (`createUnifiedSaveSystem`)

| Lane | API | Format & Integrity | Best For |
| --- | --- | --- | --- |
| **Lane A — `raw`** | `saveRaw` / `loadRaw` | Human-editable JSON + optional Zod validation + `.bak` backup | Settings (`settings.json`), key rebindings, display preferences |
| **Lane B — `envelope`** | `saveEnvelope` / `loadEnvelope` | `BSAV` 32-byte header + Web Streams `gzip`/`deflate` + IEEE CRC32 + `SaveSlotEnvelope` (`schemaVersion`, `schemaFingerprint`, `SaveSlotMeta`) + `.bak` auto-recovery | Save slots, Ritmo `Snapshot.save` / `Snapshot.restore`, LiveOps state |
| **Lane C — `chunked`** | `saveChunked` / `loadChunked` | `BSAV` header + compression + IEEE CRC32 + Bring-style 16-byte `[u64 chunkId][u16 ver][u16 flags][i32 len]` `SaveChunkWriter` / `SaveChunkReader` | Multi-MB open worlds, tile/voxel maps, SoA dumps (unknown chunks skipped cleanly, bounds-checked corruption detection) |

### Crash Safety, Path Hardening & `.bak` Corruption Recovery
- **Per-slot async FIFO write queue**: Concurrent autosaves and manual saves on the same slot never interleave or corrupt each other.
- **Path hardening (`sanitizeSaveKey`)**: Strips path traversal and drive prefixes, prefixes Windows reserved DOS device names (`CON`, `PRN`, `AUX`, `NUL`, `COM1`–`COM9`, `LPT1`–`LPT9`), caps segments at 224 UTF-8 bytes (headroom under Linux's 255B `NAME_MAX` for `.bak`/`.tmp`), and excludes `*.tmp`/`*.bak` from slot listings.
- **Streaming zip-bomb guard**: Decompression enforces `maxSaveBytes` (default 64 MiB) before buffering.
- **Automatic `.bak` recovery**: If primary is missing, truncated, fails Zod validation, or fails IEEE CRC32 verification, `UnifiedSaveSystem` automatically loads and verifies `.bak`:
  - Returns `{ ok: true, loadedFromBackup: true, ... }`, logs a `warn`, and increments `totalBackupRecoveries` (included in `getDiagnosticSummary()` for `exportDiagnosticBundle`).
  - If primary is missing AND `.bak` is corrupt, returns `{ ok: false, error: 'corrupted' }` — never silently returning `'not_found'`.

---

## 3. High-Level Coordinator (`createGameSaveCoordinator`)

For complete games combining settings, LiveOps meta state, and Ritmo ECS snapshots:

```ts
import { createAutoSaveStore, createUnifiedSaveSystem, createGameSaveCoordinator } from 'brought/save';

const store = createAutoSaveStore({ namespace: config.id });
const saveSystem = createUnifiedSaveSystem({
  store,
  logger: logger.child('save'),
  defaultCompression: 'gzip',
  createBackupByDefault: true,
});

const saves = createGameSaveCoordinator({
  saveSystem,
  logger: logger.child('save-coordinator'),
});

// Save & restore Ritmo ECS runtime (automatically uses Snapshot.save/restore + migrations)
await saves.saveRuntimeSlot('slot-1', runtime, {
  schemaVersion: 1,
  label: 'Chapter 2 — Harbor',
  playtimeSteps: time.step,
});
await saves.loadRuntimeSlot('slot-1', runtime);

// Portable CRC32-verified save export / import for player backups or support recovery
const exported = await saves.exportSlotTransfer('slot-1');
if (exported.ok) {
  await saves.importSlotTransfer('slot-2', exported.payload);
}
```

### Headless Migration Testing (`brought/testing`)
Verify backward compatibility of historical save fixtures in Node Vitest using `assertSaveMigrations` from `brought/testing` and `createMemoryBackupStore` from `brought/save`.
