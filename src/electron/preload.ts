import { contextBridge, ipcRenderer } from 'electron';
import type { IpcRendererEvent } from 'electron';
import type {
  BroughtDesktopBridge,
  BroughtDesktopLogEntry,
  BroughtDesktopStorageReadMeta,
  BroughtDisplayInfo,
  BroughtDisplaySelector,
  BroughtHubMessage,
  BroughtPowerEvent,
  BroughtWindowMode,
  TuioBridgeStatus,
  TuioFrame,
} from '../shared/types.js';
import { BROUGHT_IPC_CHANNELS } from './channels.js';

/**
 * Sandboxed Electron 45 preload script (`dist/electron/preload.cjs`).
 *
 * Security invariants:
 * - Runs with `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`.
 * - ZERO Node.js built-in imports or legacy Electron shims (`events`, `timers`, `url`, `fs`, `path`).
 * - Exposes only the frozen, narrowly typed {@link BroughtDesktopBridge} on `window.broughtDesktop`.
 */
const desktopBridge: BroughtDesktopBridge = Object.freeze({
  isDesktop: true as const,
  platform: process.platform,
  versions: Object.freeze({
    electron: process.versions.electron ?? '',
    chrome: process.versions.chrome ?? '',
    node: process.versions.node ?? '',
  }),
  getWindowMode(): Promise<BroughtWindowMode> {
    return ipcRenderer.invoke(BROUGHT_IPC_CHANNELS.getWindowMode) as Promise<BroughtWindowMode>;
  },
  setWindowMode(mode: BroughtWindowMode): Promise<BroughtWindowMode> {
    return ipcRenderer.invoke(
      BROUGHT_IPC_CHANNELS.setWindowMode,
      mode,
    ) as Promise<BroughtWindowMode>;
  },
  toggleWindowMode(): Promise<BroughtWindowMode> {
    return ipcRenderer.invoke(BROUGHT_IPC_CHANNELS.toggleWindowMode) as Promise<BroughtWindowMode>;
  },
  isFocused(): Promise<boolean> {
    return ipcRenderer.invoke(BROUGHT_IPC_CHANNELS.isFocused) as Promise<boolean>;
  },
  quit(): Promise<void> {
    return ipcRenderer.invoke(BROUGHT_IPC_CHANNELS.quit) as Promise<void>;
  },
  onWindowModeChange(listener: (mode: BroughtWindowMode) => void): () => void {
    if (typeof listener !== 'function') {
      return () => {};
    }
    const handler = (_event: IpcRendererEvent, mode: BroughtWindowMode): void => {
      listener(mode);
    };
    ipcRenderer.on(BROUGHT_IPC_CHANNELS.windowModeChanged, handler);
    return () => {
      ipcRenderer.removeListener(BROUGHT_IPC_CHANNELS.windowModeChanged, handler);
    };
  },
  onFocusChange(listener: (focused: boolean) => void): () => void {
    if (typeof listener !== 'function') {
      return () => {};
    }
    const handler = (_event: IpcRendererEvent, focused: boolean): void => {
      listener(Boolean(focused));
    };
    ipcRenderer.on(BROUGHT_IPC_CHANNELS.focusChanged, handler);
    return () => {
      ipcRenderer.removeListener(BROUGHT_IPC_CHANNELS.focusChanged, handler);
    };
  },
  onPowerEvent(listener: (event: BroughtPowerEvent) => void): () => void {
    if (typeof listener !== 'function') {
      return () => {};
    }
    const handler = (_event: IpcRendererEvent, powerEvent: BroughtPowerEvent): void => {
      listener(powerEvent);
    };
    ipcRenderer.on(BROUGHT_IPC_CHANNELS.powerEvent, handler);
    return () => {
      ipcRenderer.removeListener(BROUGHT_IPC_CHANNELS.powerEvent, handler);
    };
  },
  openExternal(url: string): Promise<boolean> {
    return ipcRenderer.invoke(
      BROUGHT_IPC_CHANNELS.openExternal,
      String(url),
    ) as Promise<boolean>;
  },
  setCursorVisible(visible: boolean): Promise<boolean> {
    return ipcRenderer.invoke(
      BROUGHT_IPC_CHANNELS.setCursorVisible,
      Boolean(visible),
    ) as Promise<boolean>;
  },
  getDisplays(): Promise<readonly BroughtDisplayInfo[]> {
    return ipcRenderer.invoke(BROUGHT_IPC_CHANNELS.getDisplays) as Promise<
      readonly BroughtDisplayInfo[]
    >;
  },
  moveToDisplay(selector: BroughtDisplaySelector): Promise<BroughtDisplayInfo | null> {
    return ipcRenderer.invoke(
      BROUGHT_IPC_CHANNELS.moveToDisplay,
      selector,
    ) as Promise<BroughtDisplayInfo | null>;
  },
  storage: Object.freeze({
    read(key: string): Promise<string | null> {
      return ipcRenderer.invoke(BROUGHT_IPC_CHANNELS.storageRead, String(key)) as Promise<
        string | null
      >;
    },
    readWithMeta(key: string): Promise<BroughtDesktopStorageReadMeta> {
      return ipcRenderer.invoke(
        BROUGHT_IPC_CHANNELS.storageReadWithMeta,
        String(key),
      ) as Promise<BroughtDesktopStorageReadMeta>;
    },
    readBackup(key: string): Promise<string | null> {
      return ipcRenderer.invoke(BROUGHT_IPC_CHANNELS.storageReadBackup, String(key)) as Promise<
        string | null
      >;
    },
    write(key: string, data: string): Promise<void> {
      return ipcRenderer.invoke(
        BROUGHT_IPC_CHANNELS.storageWrite,
        String(key),
        String(data),
      ) as Promise<void>;
    },
    remove(key: string): Promise<void> {
      return ipcRenderer.invoke(BROUGHT_IPC_CHANNELS.storageRemove, String(key)) as Promise<void>;
    },
    list(prefix?: string): Promise<readonly string[]> {
      return ipcRenderer.invoke(
        BROUGHT_IPC_CHANNELS.storageList,
        prefix === undefined ? undefined : String(prefix),
      ) as Promise<readonly string[]>;
    },
    revealDir(): Promise<boolean> {
      return ipcRenderer.invoke(BROUGHT_IPC_CHANNELS.storageRevealDir) as Promise<boolean>;
    },
  }),
  logs: Object.freeze({
    append(entries: readonly (BroughtDesktopLogEntry | string)[]): Promise<void> {
      return ipcRenderer.invoke(
        BROUGHT_IPC_CHANNELS.logsAppend,
        Array.isArray(entries) ? entries : [],
      ) as Promise<void>;
    },
    flush(): Promise<void> {
      return ipcRenderer.invoke(BROUGHT_IPC_CHANNELS.logsFlush) as Promise<void>;
    },
    readTail(fileName: string, maxLines?: number): Promise<readonly string[]> {
      return ipcRenderer.invoke(
        BROUGHT_IPC_CHANNELS.logsReadTail,
        String(fileName),
        maxLines,
      ) as Promise<readonly string[]>;
    },
    writeDiagnosticBundle(fileName: string, jsonContent: string): Promise<string | null> {
      return ipcRenderer.invoke(
        BROUGHT_IPC_CHANNELS.logsWriteDiagnosticBundle,
        String(fileName),
        String(jsonContent),
      ) as Promise<string | null>;
    },
    saveDiagnosticBundle(fileName: string, jsonContent: string): Promise<string | null> {
      return ipcRenderer.invoke(
        BROUGHT_IPC_CHANNELS.logsWriteDiagnosticBundle,
        String(fileName),
        String(jsonContent),
      ) as Promise<string | null>;
    },
    revealDir(kind?: 'logs' | 'diagnostics'): Promise<boolean> {
      return ipcRenderer.invoke(
        BROUGHT_IPC_CHANNELS.logsRevealDir,
        kind === 'diagnostics' ? 'diagnostics' : 'logs',
      ) as Promise<boolean>;
    },
    revealLogsDir(): Promise<boolean> {
      return ipcRenderer.invoke(BROUGHT_IPC_CHANNELS.logsRevealDir, 'logs') as Promise<boolean>;
    },
    revealDiagnosticsDir(): Promise<boolean> {
      return ipcRenderer.invoke(
        BROUGHT_IPC_CHANNELS.logsRevealDir,
        'diagnostics',
      ) as Promise<boolean>;
    },
  }),
  tuio: Object.freeze({
    onFrame(listener: (frame: TuioFrame) => void): () => void {
      if (typeof listener !== 'function') {
        return () => {};
      }
      const handler = (_event: IpcRendererEvent, frame: TuioFrame): void => {
        listener(frame);
      };
      ipcRenderer.on(BROUGHT_IPC_CHANNELS.tuioFrame, handler);
      return () => {
        ipcRenderer.removeListener(BROUGHT_IPC_CHANNELS.tuioFrame, handler);
      };
    },
    getStatus(): Promise<TuioBridgeStatus> {
      return ipcRenderer.invoke(BROUGHT_IPC_CHANNELS.tuioGetStatus) as Promise<TuioBridgeStatus>;
    },
  }),
  hub: Object.freeze({
    invoke<T = unknown>(channel: string, payload?: unknown): Promise<T> {
      return ipcRenderer.invoke(
        BROUGHT_IPC_CHANNELS.hubInvoke,
        String(channel),
        payload,
      ) as Promise<T>;
    },
    send(channel: string, payload?: unknown): void {
      ipcRenderer.send(BROUGHT_IPC_CHANNELS.hubSend, String(channel), payload);
    },
    onMessage(listener: (message: BroughtHubMessage) => void): () => void {
      if (typeof listener !== 'function') {
        return () => {};
      }
      const handler = (_event: IpcRendererEvent, message: BroughtHubMessage): void => {
        listener(message);
      };
      ipcRenderer.on(BROUGHT_IPC_CHANNELS.hubMessage, handler);
      return () => {
        ipcRenderer.removeListener(BROUGHT_IPC_CHANNELS.hubMessage, handler);
      };
    },
  }),
});

contextBridge.exposeInMainWorld('broughtDesktop', desktopBridge);
