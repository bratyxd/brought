import { contextBridge, ipcRenderer } from 'electron';
import type { IpcRendererEvent } from 'electron';
import type {
  BroughtDesktopBridge,
  BroughtDisplayInfo,
  BroughtDisplaySelector,
  BroughtHubMessage,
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
      return ipcRenderer.invoke(BROUGHT_IPC_CHANNELS.hubInvoke, String(channel), payload) as Promise<T>;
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
