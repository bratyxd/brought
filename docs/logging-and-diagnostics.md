# Opt-In Structured Logging & Diagnostic Feedback Bundles (`brought/logging`)

> **Opt-In Subsystem**: `brought/logging` is an **optional, recommended helper** — enable it with `brought create <dir> --logging` or add it anytime a game needs rotating desktop file logs, structured crash diagnostics, or player bug-report bundles. Simple prototypes and minimal games do not need to wire `brought/logging`.

Brought's logging and diagnostics subsystem is Bring-Engine-inspired and built for **zero-friction bug troubleshooting** while preserving strict deterministic simulation purity (`src/sim/`).

---

## 1. Architecture & Strict `src/sim/` Boundary

- **`brought/logging`** is a **host/view-only** subpath. It is blocked in `src/sim/**` by `ritmo/keep-simulation-headless` in `.oxlintrc.json`.
- **Simulation logging (`SimLogEventSchema`)**: Deterministic simulation systems inside `src/sim/` NEVER log to consoles, clocks, or files directly. Instead, publish typed `SimLogEvent`s (`SimLogEventSchema` imported from `brought/core`) via `Game.System.writeEvent(...)` and drain them in host/view code via `drainSimLogEvents(source, logger)`:
  - Single-player: pass a Ritmo `Events.reader(runtime, SimLogEventDescriptor)`.
  - Rollback / lockstep netcode: pass `session.events(SimLogEventDescriptor)` — `drainSimLogEvents` strictly reads `.confirmed()` so rolled-back ticks **never double-log**.
- **Headless tests**: Use `createNoopLogger()` from `brought/core` or `brought/testing` (zero allocations; lazy data thunks are never invoked).

---

## 2. Logger Setup & High-Signal Discipline (When Opted In)

```ts
import {
  createBroughtLogger,
  createConsoleSink,
  createDesktopIpcSink,
  installGlobalErrorCapture,
} from 'brought/logging';

const logger = createBroughtLogger({
  level: import.meta.env.DEV ? 'debug' : 'info',
  category: 'my-game',
  maxEntries: 2000, // Bounded FIFO ring buffer
  redact: true,     // Strips tokens, passwords, emails & OS home paths
  worker: true,     // Optional: offload non-urgent redaction & formatting to inline Web Worker (default: false)
  sinks: [
    createConsoleSink({ minLevel: import.meta.env.DEV ? 'debug' : 'warn' }),
    createDesktopIpcSink(), // Batches to Electron `userData/logs/engine.log` (no-op on Web)
  ],
});

const uninstallGlobalErrors = installGlobalErrorCapture(logger);
```

### Background Web Worker Offload (`worker: true` / `createWorkerLogFormatter`)
- **Opt-in off-main-thread formatting & redaction**: Passing `worker: true` (or `{ workerFactory }` / a shared `createWorkerLogFormatter()`) to `createBroughtLogger` runs regex privacy redaction, deep sanitization, and Bring-style line formatting for `trace`/`debug`/`info`/`warn` inside a zero-dependency inline Blob Web Worker (`LOG_WORKER_SCRIPT`, works on Electron `brought://` and static Web without extra asset URLs).
- **Crash-safe & lossless**: `error`/`fatal` entries (and all `autoFlushLevels`) always format and flush **synchronously** on the calling thread so fatal crash logs survive abrupt exit. `await logger.flush()` and `await logger.dispose()` drain every queued and in-flight worker entry before flushing/disposing sinks and terminating the worker — zero logs dropped.
- **Automatic fallback**: Transparently falls back to main-thread `format.ts`/`redact.ts` in Node/Vitest, strict-CSP hosts, on uncloneable objects, or if a worker errors mid-flight.
- **Lean Electron IPC**: `createDesktopIpcSink` omits redundant structured `data` over IPC when `formatted` is already populated, and only calls disk `logs.flush()` on `error`/`fatal`, explicit `flush()`, or `dispose()` (never on regular 32-entry batches).

### Best-Practice Logging Discipline
1. **Single-line Bring format**: `[YYYY-MM-DD HH:MM:SS.mmm] [LEVEL] [category] <msg> <json>` — `\r`/`\n` are sanitized to spaces and long lines are truncated at UTF-8 code-point boundaries.
2. **Never spam hot loops at `info`+**: Per-tick/per-frame instrumentation belongs at `trace`/`debug` using lazy thunks (`logger.debug('Step metrics', () => ({ entities, dt }))`) so disabled levels allocate nothing.
3. **Log key lifecycle & error milestones**: Boot, renderer backend resolved, Steam connection status, save loaded or `.bak` recovered, level transitions, network state transitions, and unrecoverable faults.
4. **Scoped child loggers**: Pass `logger.child('save')`, `logger.child('audio')`, `logger.child('steam')` into host subsystems.
5. **Shutdown order**: Stop the `FixedLoop`, audio, and renderer **before** calling `uninstallGlobalErrors()` and `await logger.dispose()` so final teardown logs flush cleanly.

---

## 3. Async Electron Rotating Line-Capped File Logs (`brought/electron`)

On Steam / Electron desktop builds, `createBroughtDesktopApp` wires `createElectronLogManager` (`src/electron/logging.ts`) onto `window.broughtDesktop.logs`:
- **True Async `node:fs/promises` I/O**: `engine.log` appends, FIFO compaction/rotation, tail reads, and diagnostic bundle writes all execute asynchronously on a serialized FIFO queue with non-blocking `setTimeout` Windows rename retries (**zero `Atomics.wait`**), so logging never stalls the Electron main-process event loop.
- **`userData/logs/engine.log`**: FIFO 10,000-line rolling cap (configurable via `brought.config.json` `logging.maxFileLines`) with amortized compaction, startup line-count scan persisting caps across restarts, and exact trim on flush/quit or `error`/`fatal` auto-flush.
- **`userData/logs/crash.log`**: Synchronous, crash-safe production crash & GPU-loss log (`uncaughtException`, `unhandledRejection`, `render-process-gone`, `child-process-gone`, `did-fail-load`; `src/electron/crash.ts` stays synchronous so `uncaughtException` writes survive process exit).
- **`userData/diagnostics/`**: Sandboxed, path-jailed async atomic writer for player diagnostic bundles.

---

## 4. Diagnostic Feedback Bundles (Troubleshooting Player Reports)

Wire an optional in-game **"Report Bug / Copy Diagnostics"** button using `exportDiagnosticBundle`:

```ts
import {
  downloadDiagnosticBundleInBrowser,
  exportDiagnosticBundle,
  formatDiagnosticSummaryText,
  saveDiagnosticBundleToDesktop,
  uploadDiagnosticBundle,
} from 'brought/logging';
import { Snapshot } from 'brought/core';

const checksum = Snapshot.checksum(runtime);
const bundle = await exportDiagnosticBundle({
  game: { id: config.id, name: config.name, version: config.version, targetFps: config.targetFps },
  logger,
  renderer: { backend: view.backend },
  simulation: {
    tickStep: state.ticks,
    hz: config.targetFps,
    worldChecksum: checksum.ok ? checksum.value : undefined,
  },
  saves: await saveSystem?.getDiagnosticSummary(),
  userNote: playerEnteredDescription,
  worker: true, // Optional: offload large bundle redaction & JSON serialization to inline Web Worker
});

// 1. Compact copy-pasteable text for Discord/GitHub/Steam forum reports:
const summary = formatDiagnosticSummaryText(bundle);

// 2. Desktop / Steam: save into `userData/diagnostics/` & reveal folder:
await saveDiagnosticBundleToDesktop(bundle, undefined, { reveal: true });

// 3. Web: trigger browser JSON download:
downloadDiagnosticBundleInBrowser(bundle);

// 4. Optional HTTP POST to a feedback endpoint:
await uploadDiagnosticBundle(bundle, 'https://feedback.example.com/v1/report');
```

### Privacy Redaction (`redactDiagnosticData`)
Every bundle passes through `redactDiagnosticData` before Zod validation (`BroughtDiagnosticBundleSchema`), automatically scrubbing:
- Sensitive keys (`authorization`, `token`, `password`, `secret`, `cookie`, `apiKey`, `session`, etc.)
- Bearer tokens, JWTs, and email addresses embedded in strings/notes
- OS user home paths (`C:\Users\<name>\`, `/Users/<name>/`, `/home/<name>/` -> `<USER_HOME>/`)
- Circular object references, oversized strings, and deep nesting
