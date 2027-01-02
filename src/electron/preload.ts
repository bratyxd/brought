import { contextBridge, ipcRenderer } from 'electron';
import type { IpcRendererEvent } from 'electron';
import type {
  BroughtDesktopBridge,
  BroughtDesktopLogEntry,
  BroughtDesktopStorageReadMeta,
  BroughtDisplayInfo,
  BroughtDisplaySelector,
  BroughtGamepadTextInputOptions,
  BroughtPowerEvent,
  BroughtSteamCloudFileInfo,
  BroughtSteamUserInfo,
  BroughtWindowMode,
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
    readBytes(key: string): Promise<Uint8Array | null> {
      return ipcRenderer
        .invoke(BROUGHT_IPC_CHANNELS.storageReadBytes, String(key))
        .then((result: unknown) => {
          if (result === null || result === undefined) {
            return null;
          }
          if (result instanceof Uint8Array) {
            return result;
          }
          if (result instanceof ArrayBuffer) {
            return new Uint8Array(result);
          }
          if (ArrayBuffer.isView(result)) {
            return new Uint8Array(result.buffer, result.byteOffset, result.byteLength);
          }
          return null;
        });
    },
    readBackupBytes(key: string): Promise<Uint8Array | null> {
      return ipcRenderer
        .invoke(BROUGHT_IPC_CHANNELS.storageReadBackupBytes, String(key))
        .then((result: unknown) => {
          if (result === null || result === undefined) {
            return null;
          }
          if (result instanceof Uint8Array) {
            return result;
          }
          if (result instanceof ArrayBuffer) {
            return new Uint8Array(result);
          }
          if (ArrayBuffer.isView(result)) {
            return new Uint8Array(result.buffer, result.byteOffset, result.byteLength);
          }
          return null;
        });
    },
    write(key: string, data: string): Promise<void> {
      return ipcRenderer.invoke(
        BROUGHT_IPC_CHANNELS.storageWrite,
        String(key),
        String(data),
      ) as Promise<void>;
    },
    writeBytes(key: string, data: Uint8Array): Promise<void> {
      const raw: unknown = data;
      const payload =
        raw instanceof Uint8Array
          ? raw
          : raw instanceof ArrayBuffer
            ? new Uint8Array(raw)
            : ArrayBuffer.isView(raw)
              ? new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)
              : new Uint8Array(0);
      return ipcRenderer.invoke(
        BROUGHT_IPC_CHANNELS.storageWriteBytes,
        String(key),
        payload,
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
  steam: Object.freeze({
    isAvailable(): Promise<boolean> {
      return ipcRenderer.invoke(BROUGHT_IPC_CHANNELS.steamIsAvailable) as Promise<boolean>;
    },
    getUserInfo(): Promise<BroughtSteamUserInfo | null> {
      return ipcRenderer.invoke(
        BROUGHT_IPC_CHANNELS.steamGetUserInfo,
      ) as Promise<BroughtSteamUserInfo | null>;
    },
    isSteamDeck(): Promise<boolean> {
      return ipcRenderer.invoke(BROUGHT_IPC_CHANNELS.steamIsSteamDeck) as Promise<boolean>;
    },
    unlockAchievement(name: string): Promise<boolean> {
      return ipcRenderer.invoke(
        BROUGHT_IPC_CHANNELS.steamUnlockAchievement,
        String(name),
      ) as Promise<boolean>;
    },
    clearAchievement(name: string): Promise<boolean> {
      return ipcRenderer.invoke(
        BROUGHT_IPC_CHANNELS.steamClearAchievement,
        String(name),
      ) as Promise<boolean>;
    },
    getAchievement(name: string): Promise<boolean> {
      return ipcRenderer.invoke(
        BROUGHT_IPC_CHANNELS.steamGetAchievement,
        String(name),
      ) as Promise<boolean>;
    },
    getStatInt(name: string): Promise<number | null> {
      return ipcRenderer.invoke(
        BROUGHT_IPC_CHANNELS.steamGetStatInt,
        String(name),
      ) as Promise<number | null>;
    },
    setStatInt(name: string, value: number): Promise<boolean> {
      return ipcRenderer.invoke(
        BROUGHT_IPC_CHANNELS.steamSetStatInt,
        String(name),
        Number(value),
      ) as Promise<boolean>;
    },
    storeStats(): Promise<boolean> {
      return ipcRenderer.invoke(BROUGHT_IPC_CHANNELS.steamStoreStats) as Promise<boolean>;
    },
    setRichPresence(key: string, value: string | null): Promise<boolean> {
      return ipcRenderer.invoke(
        BROUGHT_IPC_CHANNELS.steamSetRichPresence,
        String(key),
        value === null ? null : String(value),
      ) as Promise<boolean>;
    },
    cloudIsEnabled(): Promise<boolean> {
      return ipcRenderer.invoke(BROUGHT_IPC_CHANNELS.steamCloudIsEnabled) as Promise<boolean>;
    },
    cloudReadFile(name: string): Promise<string | null> {
      return ipcRenderer.invoke(
        BROUGHT_IPC_CHANNELS.steamCloudReadFile,
        String(name),
      ) as Promise<string | null>;
    },
    cloudWriteFile(name: string, data: string): Promise<boolean> {
      return ipcRenderer.invoke(
        BROUGHT_IPC_CHANNELS.steamCloudWriteFile,
        String(name),
        String(data),
      ) as Promise<boolean>;
    },
    cloudDeleteFile(name: string): Promise<boolean> {
      return ipcRenderer.invoke(
        BROUGHT_IPC_CHANNELS.steamCloudDeleteFile,
        String(name),
      ) as Promise<boolean>;
    },
    cloudListFiles(): Promise<readonly BroughtSteamCloudFileInfo[]> {
      return ipcRenderer.invoke(BROUGHT_IPC_CHANNELS.steamCloudListFiles) as Promise<
        readonly BroughtSteamCloudFileInfo[]
      >;
    },
    showGamepadTextInput(
      options?: BroughtGamepadTextInputOptions,
    ): Promise<string | null> {
      return ipcRenderer.invoke(
        BROUGHT_IPC_CHANNELS.steamShowGamepadTextInput,
        options,
      ) as Promise<string | null>;
    },
  }),
});

contextBridge.exposeInMainWorld('broughtDesktop', desktopBridge);
