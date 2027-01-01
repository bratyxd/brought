/**
 * Maximum UTF-8 byte length for a sanitized save key / filename segment.
 *
 * Matches Bring Engine's `PlatformPaths.MaxSegmentUtf8Bytes` (224 bytes),
 * leaving 31 bytes of headroom under Linux's 255-byte `NAME_MAX` for suffixes
 * such as `.bak` (+4 B), `.trim.tmp` (+9 B), and `.<seq>.tmp` (up to +24 B).
 */
export const MAX_SAVE_KEY_UTF8_BYTES = 224;

const WINDOWS_RESERVED_STEMS = new Set([
  'CON',
  'PRN',
  'AUX',
  'NUL',
  'COM1',
  'COM2',
  'COM3',
  'COM4',
  'COM5',
  'COM6',
  'COM7',
  'COM8',
  'COM9',
  'LPT1',
  'LPT2',
  'LPT3',
  'LPT4',
  'LPT5',
  'LPT6',
  'LPT7',
  'LPT8',
  'LPT9',
]);

/**
 * Returns `true` when `stem` (without extension) matches a Windows reserved
 * DOS device name (`CON`, `PRN`, `AUX`, `NUL`, `COM1`–`COM9`, `LPT1`–`LPT9`).
 */
export function isWindowsReservedDeviceName(stem: string): boolean {
  const normalized = stem.trim().toUpperCase();
  return WINDOWS_RESERVED_STEMS.has(normalized);
}

/**
 * Returns `true` when `key` is a backup (`*.bak`) or temporary (`*.tmp` / `*.brought-tmp.*`)
 * internal file that MUST be excluded from player-facing save slot listings.
 */
export function isBackupOrTempKey(key: string): boolean {
  const lower = key.trim().toLowerCase();
  return (
    lower.endsWith('.bak') ||
    lower.endsWith('.tmp') ||
    lower.includes('.brought-tmp.')
  );
}

/**
 * Derives the companion backup key (`<key>.bak`) for a sanitized primary save key.
 */
export function getBackupSaveKey(primaryKey: string): string {
  return `${primaryKey}.bak`;
}

/**
 * Derives an atomic temporary write key (`<key>.<seq>.tmp`) for a sanitized primary save key.
 */
export function getTempSaveKey(primaryKey: string, seq: number): string {
  return `${primaryKey}.${Math.max(0, Math.floor(seq))}.tmp`;
}

function truncateUtf8RuneBoundary(input: string, maxBytes: number): string {
  if (maxBytes <= 0 || input.length === 0) {
    return '';
  }
  let usedBytes = 0;
  let endIndex = 0;

  for (let i = 0; i < input.length; ) {
    const cp = input.codePointAt(i);
    if (cp === undefined) {
      break;
    }
    const charBytes =
      cp <= 0x7f ? 1 : cp <= 0x7ff ? 2 : cp <= 0xffff ? 3 : 4;
    if (usedBytes + charBytes > maxBytes) {
      break;
    }
    usedBytes += charBytes;
    const step = cp > 0xffff ? 2 : 1;
    i += step;
    endIndex = i;
  }

  return input.slice(0, endIndex);
}

function extractSafeBaseSegment(raw: string): string {
  // Strip Windows drive letter prefix like "C:" or "d:"
  const withoutDrive = raw.replace(/^[A-Za-z]:/, '');
  // Split on both POSIX and Windows path separators and pick the last meaningful segment
  const segments = withoutDrive.split(/[/\\]+/);
  for (let i = segments.length - 1; i >= 0; i--) {
    const seg = segments[i]!.trim();
    if (seg.length === 0 || seg === '.' || seg === '..') {
      continue;
    }
    return seg;
  }
  return '';
}

function neutralizeInternalSuffixes(segment: string): string {
  let out = segment.replace(/\.brought-tmp\./gi, '_brought-tmp_');
  while (/\.(?:bak|tmp)$/i.test(out)) {
    out = out.replace(/\.(bak|tmp)$/i, '_$1');
  }
  return out;
}

function sanitizeSegmentCore(raw: string): string {
  const base = extractSafeBaseSegment(raw);
  if (base.length === 0) {
    return '';
  }

  // Strip ASCII control characters, null bytes, and Windows/POSIX forbidden filename chars
  let cleaned = '';
  for (let i = 0; i < base.length; ) {
    const cp = base.codePointAt(i);
    if (cp === undefined) {
      break;
    }
    const step = cp > 0xffff ? 2 : 1;
    const ch = base.slice(i, i + step);
    i += step;

    if (cp < 0x20 || cp === 0x7f) {
      continue;
    }
    if (
      ch === '/' ||
      ch === '\\' ||
      ch === ':' ||
      ch === '*' ||
      ch === '?' ||
      ch === '"' ||
      ch === '<' ||
      ch === '>' ||
      ch === '|'
    ) {
      continue;
    }
    cleaned += ch;
  }

  // Collapse any embedded ".." traversal sequences into single "."
  cleaned = cleaned.replace(/\.{2,}/g, '.');
  // Trim leading/trailing dots and whitespace (Windows forbids trailing dots/spaces)
  cleaned = cleaned.replace(/^[\s.]+|[\s.]+$/g, '');

  if (cleaned.length === 0) {
    return '';
  }

  // Neutralize internal backup/temp sidecar suffixes (`.bak`, `.tmp`, `.brought-tmp.`)
  // so user-supplied slot names can never collide with sidecar filters or Electron's guard.
  cleaned = neutralizeInternalSuffixes(cleaned);

  // Prefix Windows reserved device names (checked on stem before first '.')
  const dotIdx = cleaned.indexOf('.');
  const stem = (dotIdx >= 0 ? cleaned.slice(0, dotIdx) : cleaned).trimEnd();
  if (isWindowsReservedDeviceName(stem)) {
    cleaned = `_${cleaned}`;
  }

  // Enforce 224-byte UTF-8 rune-boundary cap (safe under Linux 255B NAME_MAX with .bak/.tmp)
  cleaned = truncateUtf8RuneBoundary(cleaned, MAX_SAVE_KEY_UTF8_BYTES);
  cleaned = cleaned.replace(/^[\s.]+|[\s.]+$/g, '');
  cleaned = neutralizeInternalSuffixes(cleaned);

  if (cleaned.length === 0) {
    return '';
  }

  // Re-verify reserved Windows stem in case truncation exposed one
  const finalDotIdx = cleaned.indexOf('.');
  const finalStem = (
    finalDotIdx >= 0 ? cleaned.slice(0, finalDotIdx) : cleaned
  ).trimEnd();
  if (isWindowsReservedDeviceName(finalStem)) {
    cleaned = truncateUtf8RuneBoundary(`_${cleaned}`, MAX_SAVE_KEY_UTF8_BYTES);
    cleaned = cleaned.replace(/^[\s.]+|[\s.]+$/g, '');
  }

  return cleaned;
}

/**
 * Sanitizes an untrusted save slot/file key into a hardened, single-segment,
 * cross-platform filename key with Bring `PlatformPaths` parity:
 * - Strips path traversal (`..`, `/`, `\`, Windows drive prefixes) and control characters
 * - Prefixes Windows reserved device names (`CON`, `PRN`, `AUX`, `NUL`, `COM1`–`COM9`, `LPT1`–`LPT9`) with `_`
 * - Enforces a 224-byte UTF-8 rune-boundary cap so `.bak` and `.<seq>.tmp` suffixes stay within Linux's 255-byte `NAME_MAX`
 * - Falls back to `fallback` (default `'save'`) when the input produces an empty key
 */
export function sanitizeSaveKey(key: string, fallback: string = 'save'): string {
  const sanitized = sanitizeSegmentCore(key);
  if (sanitized.length > 0) {
    return sanitized;
  }
  const safeFallback = sanitizeSegmentCore(fallback);
  return safeFallback.length > 0 ? safeFallback : 'save';
}

/**
 * Filters raw storage keys to primary save keys (excluding `*.tmp` and `*.bak`),
 * optionally filtered by `prefix`, deduplicated, and sorted deterministically.
 */
export function filterPrimarySaveKeys(
  keys: readonly string[],
  prefix?: string,
): readonly string[] {
  const unique = new Set<string>();
  for (const key of keys) {
    if (key.length === 0 || isBackupOrTempKey(key)) {
      continue;
    }
    if (prefix !== undefined && prefix.length > 0 && !key.startsWith(prefix)) {
      continue;
    }
    unique.add(key);
  }
  return [...unique].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}
