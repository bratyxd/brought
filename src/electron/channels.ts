import type { BroughtDisplaySelector, BroughtWindowMode } from '../shared/types.js';

/**
 * IPC channel constants shared between the Electron main process and the
 * sandboxed preload script.
 *
 * Keep this module 100% pure (ZERO Node.js or Electron imports) so it can be
 * bundled cleanly into the sandboxed CJS preload (`dist/electron/preload.cjs`).
 */
export const BROUGHT_IPC_CHANNELS = {
  getWindowMode: 'brought:window:get-mode',
  setWindowMode: 'brought:window:set-mode',
  toggleWindowMode: 'brought:window:toggle-mode',
  isFocused: 'brought:window:is-focused',
  quit: 'brought:app:quit',
  windowModeChanged: 'brought:window:mode-changed',
  setCursorVisible: 'brought:window:set-cursor-visible',
  getDisplays: 'brought:display:get-all',
  moveToDisplay: 'brought:display:move',
  tuioFrame: 'brought:tuio:frame',
  tuioGetStatus: 'brought:tuio:get-status',
  hubInvoke: 'brought:hub:invoke',
  hubSend: 'brought:hub:send',
  hubMessage: 'brought:hub:message',
} as const;

/**
 * Runtime type guard for {@link BroughtWindowMode}.
 */
export function isBroughtWindowMode(value: unknown): value is BroughtWindowMode {
  return value === 'borderless' || value === 'windowed' || value === 'fullscreen';
}

/**
 * Runtime type guard for {@link BroughtDisplaySelector}.
 */
export function isBroughtDisplaySelector(value: unknown): value is BroughtDisplaySelector {
  if (value === 'primary' || value === 'external') {
    return true;
  }
  return typeof value === 'number' && Number.isSafeInteger(value);
}
