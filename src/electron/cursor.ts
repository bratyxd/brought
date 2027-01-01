/**
 * Stylesheet injected into the Electron main frame to hide the OS cursor.
 */
export const HIDE_CURSOR_CSS = 'html, body, * { cursor: none !important; }';

/**
 * Minimal Electron `WebContents` CSS injection surface used by
 * {@link createCursorVisibilityController}.
 */
export interface CursorVisibilityWebContentsLike {
  insertCSS(css: string): Promise<string>;
  removeInsertedCSS(key: string): Promise<void>;
}

/**
 * Minimal Electron `BrowserWindow` surface used by
 * {@link createCursorVisibilityController}.
 */
export interface CursorVisibilityWindowLike {
  isDestroyed(): boolean;
  readonly webContents: CursorVisibilityWebContentsLike;
}

/**
 * Options for {@link createCursorVisibilityController}.
 */
export interface CursorVisibilityControllerOptions {
  /** Initial desired cursor visibility (`true` = visible, `false` = hidden). Defaults to `true`. */
  readonly initialVisible?: boolean;
  /** Optional custom CSS injected when hiding the cursor. Defaults to {@link HIDE_CURSOR_CSS}. */
  readonly hideCss?: string;
}

/**
 * Serialized, race-free cursor visibility controller for an Electron BrowserWindow.
 *
 * Guarantees:
 * - All `insertCSS` and `removeInsertedCSS` operations execute sequentially through
 *   a single promise queue so overlapping calls from IPC, `did-finish-load`, and
 *   `onReady` can never both inject CSS and leak an earlier stylesheet key.
 * - Tracks the latest desired visibility (`desiredCursorVisible`) and the currently
 *   injected stylesheet key (`cursorCssKey`), resetting on main-frame navigation and
 *   re-applying on `did-finish-load` through the same queue.
 */
export interface CursorVisibilityController {
  /** Updates the desired cursor visibility and reconciles the window through the serialized queue. */
  setVisible(visible: boolean, win?: CursorVisibilityWindowLike | null): Promise<boolean>;
  /** Re-applies the latest desired cursor visibility (e.g. on `did-finish-load`) through the serialized queue. */
  reapply(win?: CursorVisibilityWindowLike | null): Promise<boolean>;
  /** Attaches (or detaches when `null`) the active window and resets tracked CSS key state. */
  attachWindow(win: CursorVisibilityWindowLike | null): void;
  /** Detaches `win` if it is still the active window (e.g. on `win.on('closed')`). */
  detachWindow(win: CursorVisibilityWindowLike): void;
  /** Resets tracked CSS key state when the main frame navigates to a new document. */
  handleMainFrameNavigation(win?: CursorVisibilityWindowLike | null): void;
  /** Latest desired cursor visibility state (`true` = visible, `false` = hidden). */
  getDesiredVisible(): boolean;
  /** Currently tracked injected CSS key, or `null` when none is active. */
  getInjectedCssKey(): string | null;
}

/**
 * Creates a serialized {@link CursorVisibilityController} that prevents concurrent
 * `insertCSS` / `removeInsertedCSS` races and stylesheet key leaks.
 */
export function createCursorVisibilityController(
  options: CursorVisibilityControllerOptions = {},
): CursorVisibilityController {
  const hideCss = options.hideCss ?? HIDE_CURSOR_CSS;

  let desiredCursorVisible = Boolean(options.initialVisible ?? true);
  let activeWindow: CursorVisibilityWindowLike | null = null;
  let cursorCssKey: string | null = null;
  let documentGeneration = 0;
  let queue: Promise<void> = Promise.resolve();
  const detachedWindows = new WeakSet<CursorVisibilityWindowLike>();

  const bindWindowIfUnattached = (
    explicitWin: CursorVisibilityWindowLike | null | undefined,
  ): void => {
    if (explicitWin === undefined || explicitWin === null) {
      return;
    }
    if (detachedWindows.has(explicitWin)) {
      return;
    }
    if (activeWindow === null) {
      activeWindow = explicitWin;
      cursorCssKey = null;
      documentGeneration += 1;
    }
  };

  const resolveTargetWindow = (
    explicitWin: CursorVisibilityWindowLike | null | undefined,
  ): CursorVisibilityWindowLike | null => {
    if (explicitWin === null) {
      return null;
    }
    if (explicitWin !== undefined) {
      if (detachedWindows.has(explicitWin) || activeWindow !== explicitWin) {
        return null;
      }
      return explicitWin;
    }
    return activeWindow;
  };

  const reconcile = async (
    explicitWin: CursorVisibilityWindowLike | null | undefined,
  ): Promise<boolean> => {
    const win = resolveTargetWindow(explicitWin);
    if (!win || win.isDestroyed()) {
      return desiredCursorVisible;
    }

    while (true) {
      if (win !== activeWindow || win.isDestroyed()) {
        return desiredCursorVisible;
      }

      const wantVisible = desiredCursorVisible;
      const startGen = documentGeneration;

      if (!wantVisible) {
        if (cursorCssKey !== null) {
          return desiredCursorVisible;
        }

        let insertedKey: string;
        try {
          insertedKey = await win.webContents.insertCSS(hideCss);
        } catch {
          // Ignore if the window closed or navigated while insertCSS was in flight.
          return desiredCursorVisible;
        }

        if (win !== activeWindow || win.isDestroyed() || documentGeneration !== startGen) {
          // Best-effort cleanup in case the late CSS landed in the newly committed document.
          if (!win.isDestroyed()) {
            try {
              await win.webContents.removeInsertedCSS(insertedKey);
            } catch {
              // Ignore if the previous document was already torn down.
            }
          }
          return desiredCursorVisible;
        }

        cursorCssKey = insertedKey;
        // Loop once more in case desiredCursorVisible flipped to `true` while insertCSS was awaiting.
      } else {
        if (cursorCssKey === null) {
          return desiredCursorVisible;
        }

        const keyToRemove = cursorCssKey;
        cursorCssKey = null;
        try {
          await win.webContents.removeInsertedCSS(keyToRemove);
        } catch {
          // Ignore if page navigated away and invalidated the CSS key.
        }
        // Loop once more in case desiredCursorVisible flipped to `false` while removeInsertedCSS was awaiting.
      }
    }
  };

  const enqueue = (
    explicitWin: CursorVisibilityWindowLike | null | undefined,
  ): Promise<boolean> => {
    const result = queue.then(() => reconcile(explicitWin));
    queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  };

  return {
    setVisible(visible: boolean, win?: CursorVisibilityWindowLike | null): Promise<boolean> {
      desiredCursorVisible = Boolean(visible);
      bindWindowIfUnattached(win);
      return enqueue(win);
    },

    reapply(win?: CursorVisibilityWindowLike | null): Promise<boolean> {
      bindWindowIfUnattached(win);
      return enqueue(win);
    },

    attachWindow(win: CursorVisibilityWindowLike | null): void {
      if (win === activeWindow) {
        return;
      }
      if (win !== null) {
        detachedWindows.delete(win);
      }
      activeWindow = win;
      cursorCssKey = null;
      documentGeneration += 1;
    },

    detachWindow(win: CursorVisibilityWindowLike): void {
      detachedWindows.add(win);
      if (activeWindow === win) {
        activeWindow = null;
        cursorCssKey = null;
        documentGeneration += 1;
      }
    },

    handleMainFrameNavigation(win?: CursorVisibilityWindowLike | null): void {
      if (win !== undefined && win !== null) {
        if (detachedWindows.has(win)) {
          return;
        }
        if (activeWindow !== null && win !== activeWindow) {
          return;
        }
      }
      cursorCssKey = null;
      documentGeneration += 1;
    },

    getDesiredVisible(): boolean {
      return desiredCursorVisible;
    },

    getInjectedCssKey(): string | null {
      return cursorCssKey;
    },
  };
}
