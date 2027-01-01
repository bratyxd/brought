import { describe, expect, it } from 'vitest';
import {
  createCursorVisibilityController,
  HIDE_CURSOR_CSS,
  type CursorVisibilityWindowLike,
} from '../../src/electron/index.js';

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
  reject(err: unknown): void;
}

function createDeferred<T>(): Deferred<T> {
  let resolveFn!: (value: T) => void;
  let rejectFn!: (err: unknown) => void;
  const promise = new Promise<T>((resolve, reject) => {
    resolveFn = resolve;
    rejectFn = reject;
  });
  return {
    promise,
    resolve: resolveFn,
    reject: rejectFn,
  };
}

interface PendingCssOp {
  readonly kind: 'insert' | 'remove';
  readonly key: string;
  readonly css?: string;
  resolve(): void;
  reject(err: unknown): void;
}

interface MockCursorWindow {
  readonly window: CursorVisibilityWindowLike;
  readonly activeSheets: Set<string>;
  readonly insertedCss: string[];
  readonly pendingOps: PendingCssOp[];
  insertCount: number;
  removeCount: number;
  inFlightOps: number;
  maxConcurrentOps: number;
  destroyed: boolean;
  /** Clears active sheets as Chromium does on main-frame document replacement. */
  commitNavigation(): void;
  /** Resolves all currently pending CSS operations in FIFO order. */
  flushPending(): Promise<void>;
  /** Yields microtasks until at least one pending CSS operation is queued (bounded). */
  waitForPendingOp(): Promise<void>;
}

function createMockCursorWindow(options: { manual?: boolean; delayMs?: number } = {}): MockCursorWindow {
  const manual = options.manual ?? false;
  const delayMs = options.delayMs ?? 0;
  let nextKeyId = 0;

  const activeSheets = new Set<string>();
  const insertedCss: string[] = [];
  const pendingOps: PendingCssOp[] = [];

  const mock: MockCursorWindow = {
    activeSheets,
    insertedCss,
    pendingOps,
    insertCount: 0,
    removeCount: 0,
    inFlightOps: 0,
    maxConcurrentOps: 0,
    destroyed: false,
    commitNavigation() {
      activeSheets.clear();
    },
    async flushPending() {
      for (let tick = 0; tick < 16; tick += 1) {
        if (pendingOps.length === 0) {
          await Promise.resolve();
          if (pendingOps.length === 0) {
            break;
          }
        }
        while (pendingOps.length > 0) {
          const op = pendingOps.shift()!;
          op.resolve();
          for (let i = 0; i < 6; i += 1) {
            await Promise.resolve();
          }
        }
      }
    },
    async waitForPendingOp() {
      for (let i = 0; i < 16 && pendingOps.length === 0; i += 1) {
        await Promise.resolve();
      }
    },
    window: {
      isDestroyed: () => mock.destroyed,
      webContents: {
        async insertCSS(css: string): Promise<string> {
          mock.insertCount += 1;
          mock.inFlightOps += 1;
          mock.maxConcurrentOps = Math.max(mock.maxConcurrentOps, mock.inFlightOps);
          const key = `css-${++nextKeyId}`;

          try {
            if (manual) {
              const deferred = createDeferred<void>();
              pendingOps.push({
                kind: 'insert',
                key,
                css,
                resolve: () => deferred.resolve(),
                reject: (err) => deferred.reject(err),
              });
              await deferred.promise;
            } else if (delayMs > 0) {
              await new Promise<void>((resolve) => setTimeout(resolve, delayMs));
            } else {
              await Promise.resolve();
            }

            if (mock.destroyed) {
              throw new Error('Object has been destroyed');
            }
            insertedCss.push(css);
            activeSheets.add(key);
            return key;
          } finally {
            mock.inFlightOps -= 1;
          }
        },

        async removeInsertedCSS(key: string): Promise<void> {
          mock.removeCount += 1;
          mock.inFlightOps += 1;
          mock.maxConcurrentOps = Math.max(mock.maxConcurrentOps, mock.inFlightOps);

          try {
            if (manual) {
              const deferred = createDeferred<void>();
              pendingOps.push({
                kind: 'remove',
                key,
                resolve: () => deferred.resolve(),
                reject: (err) => deferred.reject(err),
              });
              await deferred.promise;
            } else if (delayMs > 0) {
              await new Promise<void>((resolve) => setTimeout(resolve, delayMs));
            } else {
              await Promise.resolve();
            }

            if (mock.destroyed) {
              throw new Error('Object has been destroyed');
            }
            activeSheets.delete(key);
          } finally {
            mock.inFlightOps -= 1;
          }
        },
      },
    },
  };

  return mock;
}

describe('Electron cursor visibility controller', () => {
  it('serializes concurrent setVisible(false) / reapply calls so insertCSS never overlaps or leaks keys', async () => {
    const mock = createMockCursorWindow({ manual: true });
    const controller = createCursorVisibilityController({ initialVisible: true });
    controller.attachWindow(mock.window);

    // Simulate overlapping IPC + onReady + did-finish-load calls while the first insertCSS is in flight.
    const p1 = controller.setVisible(false, mock.window);
    await Promise.resolve();
    expect(mock.pendingOps).toHaveLength(1);
    expect(mock.pendingOps[0]!.kind).toBe('insert');

    const p2 = controller.setVisible(false, mock.window);
    const p3 = controller.reapply(mock.window);
    await Promise.resolve();

    // Overlapping calls must NOT start a second insertCSS while the first is in flight.
    expect(mock.pendingOps).toHaveLength(1);
    expect(mock.insertCount).toBe(1);
    expect(mock.maxConcurrentOps).toBe(1);

    await mock.flushPending();
    const results = await Promise.all([p1, p2, p3]);
    expect(results).toEqual([false, false, false]);
    expect(mock.insertCount).toBe(1);
    expect(mock.insertedCss).toEqual([HIDE_CURSOR_CSS]);
    expect(mock.activeSheets.size).toBe(1);
    expect(controller.getInjectedCssKey()).toBe('css-1');

    // Showing the cursor removes the single stylesheet cleanly, leaving 0 leaked sheets.
    const pShow = controller.setVisible(true, mock.window);
    await Promise.resolve();
    await mock.flushPending();
    expect(await pShow).toBe(true);
    expect(mock.removeCount).toBe(1);
    expect(mock.activeSheets.size).toBe(0);
    expect(controller.getInjectedCssKey()).toBeNull();
    expect(mock.maxConcurrentOps).toBe(1);
  });

  it('converges cleanly when setVisible(true) races with an in-flight insertCSS from setVisible(false)', async () => {
    const mock = createMockCursorWindow({ manual: true });
    const controller = createCursorVisibilityController({ initialVisible: true });
    controller.attachWindow(mock.window);

    const pHide = controller.setVisible(false, mock.window);
    await Promise.resolve();
    expect(mock.pendingOps).toHaveLength(1);
    expect(mock.pendingOps[0]!.kind).toBe('insert');

    // Flip desired visibility back to visible while insertCSS is still awaiting.
    const pShow = controller.setVisible(true, mock.window);
    expect(controller.getDesiredVisible()).toBe(true);
    expect(mock.pendingOps).toHaveLength(1);

    // Resolve insertCSS -> controller must immediately serialize removeInsertedCSS for that key.
    mock.pendingOps.shift()!.resolve();
    await mock.waitForPendingOp();
    expect(mock.pendingOps).toHaveLength(1);
    expect(mock.pendingOps[0]!.kind).toBe('remove');
    expect(mock.pendingOps[0]!.key).toBe('css-1');

    mock.pendingOps.shift()!.resolve();
    const [hideResult, showResult] = await Promise.all([pHide, pShow]);
    expect(hideResult).toBe(true);
    expect(showResult).toBe(true);
    expect(mock.insertCount).toBe(1);
    expect(mock.removeCount).toBe(1);
    expect(mock.activeSheets.size).toBe(0);
    expect(controller.getInjectedCssKey()).toBeNull();
    expect(mock.maxConcurrentOps).toBe(1);
  });

  it('coalesces same-tick setVisible(false) + setVisible(true) without injecting any CSS', async () => {
    const mock = createMockCursorWindow({ delayMs: 2 });
    const controller = createCursorVisibilityController({ initialVisible: true });
    controller.attachWindow(mock.window);

    const results = await Promise.all([
      controller.setVisible(false, mock.window),
      controller.setVisible(true, mock.window),
    ]);

    expect(results).toEqual([true, true]);
    expect(mock.insertCount).toBe(0);
    expect(mock.removeCount).toBe(0);
    expect(mock.activeSheets.size).toBe(0);
    expect(controller.getInjectedCssKey()).toBeNull();
  });

  it('handles rapid false -> true -> false and true -> false flips during in-flight CSS operations', async () => {
    const mock = createMockCursorWindow({ manual: true });
    const controller = createCursorVisibilityController({ initialVisible: true });
    controller.attachWindow(mock.window);

    // Start hide -> while insertCSS is pending, toggle true then false again.
    const p1 = controller.setVisible(false, mock.window);
    await Promise.resolve();
    expect(mock.pendingOps).toHaveLength(1);

    const p2 = controller.setVisible(true, mock.window);
    const p3 = controller.setVisible(false, mock.window);
    await mock.flushPending();
    expect(await Promise.all([p1, p2, p3])).toEqual([false, false, false]);
    expect(mock.insertCount).toBe(1);
    expect(mock.removeCount).toBe(0);
    expect(mock.activeSheets.size).toBe(1);

    // Start show -> while removeInsertedCSS is pending, toggle back to false.
    const p4 = controller.setVisible(true, mock.window);
    await Promise.resolve();
    expect(mock.pendingOps).toHaveLength(1);
    expect(mock.pendingOps[0]!.kind).toBe('remove');

    const p5 = controller.setVisible(false, mock.window);
    mock.pendingOps.shift()!.resolve();
    await mock.waitForPendingOp();
    expect(mock.pendingOps).toHaveLength(1);
    expect(mock.pendingOps[0]!.kind).toBe('insert');

    mock.pendingOps.shift()!.resolve();
    expect(await Promise.all([p4, p5])).toEqual([false, false]);
    expect(mock.insertCount).toBe(2);
    expect(mock.removeCount).toBe(1);
    expect(mock.activeSheets.size).toBe(1);
    expect(mock.maxConcurrentOps).toBe(1);

    // Final show clears the remaining stylesheet.
    const pFinal = controller.setVisible(true, mock.window);
    await Promise.resolve();
    await mock.flushPending();
    expect(await pFinal).toBe(true);
    expect(mock.activeSheets.size).toBe(0);
    expect(controller.getInjectedCssKey()).toBeNull();
  });

  it('resets cursorCssKey on main-frame navigation and re-applies cleanly on did-finish-load without leaks', async () => {
    const mock = createMockCursorWindow({ manual: true });
    const controller = createCursorVisibilityController({ initialVisible: true });
    controller.attachWindow(mock.window);

    // Page 1: hide cursor.
    const pHide = controller.setVisible(false, mock.window);
    await Promise.resolve();
    await mock.flushPending();
    await pHide;
    expect(mock.activeSheets).toEqual(new Set(['css-1']));
    expect(controller.getInjectedCssKey()).toBe('css-1');

    // Main-frame navigation commits Page 2 -> Page 1 styles are gone and key resets.
    mock.commitNavigation();
    controller.handleMainFrameNavigation(mock.window);
    expect(controller.getInjectedCssKey()).toBeNull();
    expect(controller.getDesiredVisible()).toBe(false);

    // did-finish-load races with another setVisible(false) call on Page 2.
    const pReapply = controller.reapply(mock.window);
    const pHideAgain = controller.setVisible(false, mock.window);
    await Promise.resolve();
    expect(mock.pendingOps).toHaveLength(1);
    await mock.flushPending();
    await Promise.all([pReapply, pHideAgain]);

    expect(mock.activeSheets).toEqual(new Set(['css-2']));
    expect(controller.getInjectedCssKey()).toBe('css-2');
    expect(mock.maxConcurrentOps).toBe(1);

    // Show cursor on Page 2 removes css-2 cleanly.
    const pShow = controller.setVisible(true, mock.window);
    await Promise.resolve();
    await mock.flushPending();
    await pShow;
    expect(mock.activeSheets.size).toBe(0);
    expect(controller.getInjectedCssKey()).toBeNull();
  });

  it('cleans up a stale in-flight insertCSS that resolves after main-frame navigation', async () => {
    const mock = createMockCursorWindow({ manual: true });
    const controller = createCursorVisibilityController({ initialVisible: true });
    controller.attachWindow(mock.window);

    // Start insertCSS on Page 1.
    const pHide = controller.setVisible(false, mock.window);
    await Promise.resolve();
    expect(mock.pendingOps).toHaveLength(1);
    const staleInsert = mock.pendingOps.shift()!;

    // Before Page 1's insertCSS resolves, main frame navigates to Page 2 and did-finish-load fires.
    mock.commitNavigation();
    controller.handleMainFrameNavigation(mock.window);
    const pReapply = controller.reapply(mock.window);

    // Stale insertCSS finally resolves (and even if Chromium applied it to the new document,
    // controller must remove it before letting did-finish-load inject a fresh tracked key).
    staleInsert.resolve();
    await mock.waitForPendingOp();
    expect(mock.pendingOps).toHaveLength(1);
    expect(mock.pendingOps[0]!.kind).toBe('remove');
    expect(mock.pendingOps[0]!.key).toBe('css-1');

    mock.pendingOps.shift()!.resolve();
    await mock.waitForPendingOp();
    expect(mock.pendingOps).toHaveLength(1);
    expect(mock.pendingOps[0]!.kind).toBe('insert');

    mock.pendingOps.shift()!.resolve();
    await Promise.all([pHide, pReapply]);

    expect(mock.activeSheets).toEqual(new Set(['css-2']));
    expect(controller.getInjectedCssKey()).toBe('css-2');
    expect(mock.maxConcurrentOps).toBe(1);

    const pShow = controller.setVisible(true, mock.window);
    await Promise.resolve();
    await mock.flushPending();
    await pShow;
    expect(mock.activeSheets.size).toBe(0);
  });

  it('does not let did-finish-load reapply clobber a concurrent setVisible(true)', async () => {
    const mock = createMockCursorWindow({ manual: true });
    const controller = createCursorVisibilityController({ initialVisible: false });
    controller.attachWindow(mock.window);

    const pReapply = controller.reapply(mock.window);
    await Promise.resolve();
    expect(mock.pendingOps).toHaveLength(1);
    expect(mock.pendingOps[0]!.kind).toBe('insert');

    // User opens settings overlay -> cursor becomes visible while did-finish-load reapply is in flight.
    const pShow = controller.setVisible(true, mock.window);
    await mock.flushPending();
    await Promise.all([pReapply, pShow]);

    expect(controller.getDesiredVisible()).toBe(true);
    expect(controller.getInjectedCssKey()).toBeNull();
    expect(mock.activeSheets.size).toBe(0);
  });

  it('recovers cleanly from transient insertCSS failures, pre-window calls, and window detach/re-attach', async () => {
    const mock1 = createMockCursorWindow({ manual: true });
    const controller = createCursorVisibilityController({ initialVisible: true });

    // Setting visibility before a window exists still records desired state.
    expect(await controller.setVisible(false, null)).toBe(false);
    expect(controller.getDesiredVisible()).toBe(false);

    controller.attachWindow(mock1.window);

    // First insertCSS rejects transiently (e.g. frame tearing down) -> queue stays healthy.
    const pFail = controller.reapply(mock1.window);
    await Promise.resolve();
    expect(mock1.pendingOps).toHaveLength(1);
    mock1.pendingOps.shift()!.reject(new Error('Navigation interrupted'));
    await expect(pFail).resolves.toBe(false);
    expect(controller.getInjectedCssKey()).toBeNull();

    // Retry succeeds cleanly.
    const pRetry = controller.reapply(mock1.window);
    await Promise.resolve();
    await mock1.flushPending();
    await expect(pRetry).resolves.toBe(false);
    expect(mock1.activeSheets).toEqual(new Set(['css-2']));

    // Detaching window 1 prevents late events on window 1 from affecting window 2.
    controller.detachWindow(mock1.window);
    mock1.destroyed = true;
    const mock2 = createMockCursorWindow({ delayMs: 1 });
    controller.attachWindow(mock2.window);

    await controller.reapply(mock2.window);
    expect(mock2.activeSheets.size).toBe(1);

    // Late navigation/reapply events for detached window 1 must be ignored.
    controller.handleMainFrameNavigation(mock1.window);
    await controller.reapply(mock1.window);
    expect(controller.getInjectedCssKey()).not.toBeNull();
    expect(mock2.activeSheets.size).toBe(1);

    await controller.setVisible(true, mock2.window);
    expect(mock2.activeSheets.size).toBe(0);
  });

  it('maintains zero concurrency overlap and zero leaked stylesheets under heavy concurrent stress', async () => {
    const mock = createMockCursorWindow({ delayMs: 1 });
    const controller = createCursorVisibilityController({ initialVisible: true });
    controller.attachWindow(mock.window);

    const ops: Promise<boolean>[] = [];
    for (let i = 0; i < 40; i += 1) {
      const targetVisible = i % 3 === 0;
      ops.push(controller.setVisible(targetVisible, mock.window));
      if (i % 5 === 0) {
        ops.push(controller.reapply(mock.window));
      }
      if (i % 11 === 0) {
        await new Promise<void>((resolve) => setTimeout(resolve, 1));
      }
    }

    await Promise.all(ops);
    expect(mock.maxConcurrentOps).toBe(1);
    expect(mock.activeSheets.size).toBe(controller.getDesiredVisible() ? 0 : 1);

    // Final show must leave 0 leaked stylesheets.
    await controller.setVisible(true, mock.window);
    expect(mock.activeSheets.size).toBe(0);
    expect(controller.getInjectedCssKey()).toBeNull();
  });
});
