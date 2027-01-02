import type {
  BroughtDisplaySelector,
  BroughtPowerEvent,
  BroughtWindowMode,
} from '../shared/types.js';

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
  focusChanged: 'brought:window:focus-changed',
  powerEvent: 'brought:power:event',
  openExternal: 'brought:shell:open-external',
  setCursorVisible: 'brought:window:set-cursor-visible',
  getDisplays: 'brought:display:get-all',
  moveToDisplay: 'brought:display:move',
  storageRead: 'brought:storage:read',
  storageReadWithMeta: 'brought:storage:read-with-meta',
  storageReadBackup: 'brought:storage:read-backup',
  storageReadBytes: 'brought:storage:readBytes',
  storageReadBackupBytes: 'brought:storage:readBackupBytes',
  storageWrite: 'brought:storage:write',
  storageWriteBytes: 'brought:storage:writeBytes',
  storageRemove: 'brought:storage:remove',
  storageList: 'brought:storage:list',
  storageRevealDir: 'brought:storage:reveal-dir',
  logsAppend: 'brought:logs:append',
  logsFlush: 'brought:logs:flush',
  logsReadTail: 'brought:logs:read-tail',
  logsWriteDiagnosticBundle: 'brought:logs:write-diagnostic-bundle',
  logsRevealDir: 'brought:logs:reveal-dir',
  steamIsAvailable: 'brought:steam:is-available',
  steamGetUserInfo: 'brought:steam:get-user-info',
  steamIsSteamDeck: 'brought:steam:is-steam-deck',
  steamUnlockAchievement: 'brought:steam:unlock-achievement',
  steamClearAchievement: 'brought:steam:clear-achievement',
  steamGetAchievement: 'brought:steam:get-achievement',
  steamGetStatInt: 'brought:steam:get-stat-int',
  steamSetStatInt: 'brought:steam:set-stat-int',
  steamStoreStats: 'brought:steam:store-stats',
  steamSetRichPresence: 'brought:steam:set-rich-presence',
  steamCloudIsEnabled: 'brought:steam:cloud-is-enabled',
  steamCloudReadFile: 'brought:steam:cloud-read-file',
  steamCloudWriteFile: 'brought:steam:cloud-write-file',
  steamCloudDeleteFile: 'brought:steam:cloud-delete-file',
  steamCloudListFiles: 'brought:steam:cloud-list-files',
  steamShowGamepadTextInput: 'brought:steam:show-gamepad-text-input',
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

/**
 * Runtime type guard for {@link BroughtPowerEvent}.
 */
export function isBroughtPowerEvent(value: unknown): value is BroughtPowerEvent {
  return (
    value === 'suspend' ||
    value === 'resume' ||
    value === 'lock-screen' ||
    value === 'unlock-screen'
  );
}

/**
 * Validates whether a URL is permitted for `openExternal(url)`.
 *
 * Strictly allowlists ONLY `https:` (with a valid host and no embedded credentials)
 * and `mailto:` (with a non-empty recipient address). Rejects `http:`, `file:`,
 * `javascript:`, `data:`, custom schemes, control characters, and malformed URLs.
 */
export function isAllowedExternalUrl(url: unknown): url is string {
  if (typeof url !== 'string') {
    return false;
  }
  const trimmed = url.trim();
  if (trimmed.length === 0 || trimmed.length > 2048) {
    return false;
  }
  // Reject ASCII control chars (including NUL, CR, LF, TAB).
  for (let i = 0; i < trimmed.length; i++) {
    const code = trimmed.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return false;
    }
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }

  if (parsed.protocol === 'https:') {
    if (!parsed.hostname || parsed.username !== '' || parsed.password !== '') {
      return false;
    }
    return true;
  }

  if (parsed.protocol === 'mailto:') {
    const recipient = parsed.pathname.trim();
    if (recipient.length < 3 || /\s/.test(recipient)) {
      return false;
    }
    const parts = recipient.split('@');
    if (parts.length !== 2) {
      return false;
    }
    const [local, domain] = parts;
    if (!local || !domain || !domain.includes('.')) {
      return false;
    }
    const labels = domain.split('.');
    if (
      labels.length < 2 ||
      labels.some(
        (label) =>
          label.length === 0 ||
          !/^[a-zA-Z0-9-]+$/.test(label) ||
          label.startsWith('-') ||
          label.endsWith('-'),
      )
    ) {
      return false;
    }
    return true;
  }

  return false;
}
