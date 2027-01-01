/**
 * Wall-clock and deterministic fake clocks for LiveOps schedules, quests,
 * cooldowns, and audit timestamps.
 *
 * Strictly lives ABOVE deterministic Ritmo ECS (`src/sim/`). Simulation code
 * must continue using Ritmo `Clock` (`createBroughtClock`) exclusively.
 */

import { assertSafeInt } from './utils';

export const MS_PER_SECOND = 1_000;
export const MS_PER_MINUTE = 60 * MS_PER_SECOND;
export const MS_PER_HOUR = 60 * MS_PER_MINUTE;
export const MS_PER_DAY = 24 * MS_PER_HOUR;
export const MS_PER_WEEK = 7 * MS_PER_DAY;

/**
 * Minimal wall-clock contract injected into all LiveOps services.
 */
export interface LiveOpsClock {
  /** Returns current UTC Unix epoch time in integer milliseconds. */
  nowMs(): number;
}

/**
 * Production wall-clock implementation backed by `Date.now()`.
 */
export class SystemLiveOpsClock implements LiveOpsClock {
  nowMs(): number {
    return Date.now();
  }
}

/**
 * Parses either an integer UTC epoch millisecond value or an ISO-8601 date
 * string into UTC epoch milliseconds.
 */
export function parseTimestampMs(
  input: number | string,
  label = 'timestamp',
): number {
  if (typeof input === 'number') {
    return assertSafeInt(input, label);
  }
  const parsed = Date.parse(input);
  if (!Number.isSafeInteger(parsed)) {
    throw new RangeError(
      `${label} must be a valid ISO-8601 timestamp or safe integer ms, received ${String(input)}.`,
    );
  }
  return parsed;
}

/**
 * Formats UTC epoch milliseconds as an ISO-8601 string.
 */
export function formatUtcIso(ms: number): string {
  assertSafeInt(ms, 'timestampMs');
  return new Date(ms).toISOString();
}

/**
 * Deterministic manually-controlled clock for instant unit testing of
 * LiveOps event windows, daily/weekly/monthly rollovers, and quest resets.
 */
export class FakeLiveOpsClock implements LiveOpsClock {
  private currentMs: number;

  constructor(initialNow: number | string = Date.UTC(2026, 0, 1, 0, 0, 0)) {
    this.currentMs = parseTimestampMs(initialNow, 'initialNow');
  }

  nowMs(): number {
    return this.currentMs;
  }

  nowIso(): string {
    return formatUtcIso(this.currentMs);
  }

  setNowMs(ms: number): number {
    this.currentMs = assertSafeInt(ms, 'nowMs');
    return this.currentMs;
  }

  setNowIso(iso: string): number {
    this.currentMs = parseTimestampMs(iso, 'nowIso');
    return this.currentMs;
  }

  advanceMs(deltaMs: number): number {
    if (typeof deltaMs !== 'number' || !Number.isFinite(deltaMs) || deltaMs < 0) {
      throw new RangeError(
        `advanceMs delta must be a finite non-negative number, received ${String(deltaMs)}.`,
      );
    }
    const next = Math.trunc(this.currentMs + deltaMs);
    this.currentMs = assertSafeInt(next, 'advanced nowMs');
    return this.currentMs;
  }

  advanceSeconds(seconds: number): number {
    if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) {
      throw new RangeError(
        `advanceSeconds must be a finite non-negative number, received ${String(seconds)}.`,
      );
    }
    return this.advanceMs(Math.round(seconds * MS_PER_SECOND));
  }

  advanceMinutes(minutes: number): number {
    if (typeof minutes !== 'number' || !Number.isFinite(minutes) || minutes < 0) {
      throw new RangeError(
        `advanceMinutes must be a finite non-negative number, received ${String(minutes)}.`,
      );
    }
    return this.advanceMs(Math.round(minutes * MS_PER_MINUTE));
  }

  advanceHours(hours: number): number {
    if (typeof hours !== 'number' || !Number.isFinite(hours) || hours < 0) {
      throw new RangeError(
        `advanceHours must be a finite non-negative number, received ${String(hours)}.`,
      );
    }
    return this.advanceMs(Math.round(hours * MS_PER_HOUR));
  }

  advanceDays(days: number): number {
    if (typeof days !== 'number' || !Number.isFinite(days) || days < 0) {
      throw new RangeError(
        `advanceDays must be a finite non-negative number, received ${String(days)}.`,
      );
    }
    return this.advanceMs(Math.round(days * MS_PER_DAY));
  }
}

/**
 * Half-open UTC time window `[startMs, endMs)` with a deterministic period key.
 */
export interface UtcPeriodBounds {
  readonly startMs: number;
  readonly endMs: number;
  readonly key: string;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function pad4(n: number): string {
  return String(n).padStart(4, '0');
}

/**
 * Computes the UTC calendar day window `[00:00:00.000Z, +24h)` containing `nowMs`.
 * Key format: `YYYY-MM-DD`.
 */
export function getUtcDayBounds(nowMs: number): UtcPeriodBounds {
  assertSafeInt(nowMs, 'nowMs');
  const d = new Date(nowMs);
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth();
  const day = d.getUTCDate();
  const startMs = Date.UTC(year, month, day, 0, 0, 0, 0);
  const endMs = startMs + MS_PER_DAY;
  const key = `${pad4(year)}-${pad2(month + 1)}-${pad2(day)}`;
  return { startMs, endMs, key };
}

/**
 * Computes the UTC week window `[startMs, startMs + 7d)` containing `nowMs`.
 *
 * `weekStartsOn` follows JS `getUTCDay()` numbering (`0` = Sunday, `1` = Monday).
 * Defaults to `1` (ISO-8601 Monday) with key `YYYY-Www`. When a non-Monday
 * start day is chosen, key uses the UTC start date `W:YYYY-MM-DD`.
 */
export function getUtcWeekBounds(
  nowMs: number,
  weekStartsOn = 1,
): UtcPeriodBounds {
  assertSafeInt(nowMs, 'nowMs');
  if (
    !Number.isSafeInteger(weekStartsOn) ||
    weekStartsOn < 0 ||
    weekStartsOn > 6
  ) {
    throw new RangeError(
      `weekStartsOn must be an integer between 0 and 6, received ${String(weekStartsOn)}.`,
    );
  }
  const d = new Date(nowMs);
  const dayStartMs = Date.UTC(
    d.getUTCFullYear(),
    d.getUTCMonth(),
    d.getUTCDate(),
    0,
    0,
    0,
    0,
  );
  const utcDay = d.getUTCDay();
  const diffDays = (utcDay - weekStartsOn + 7) % 7;
  const startMs = dayStartMs - diffDays * MS_PER_DAY;
  const endMs = startMs + MS_PER_WEEK;

  if (weekStartsOn === 1) {
    // ISO-8601 week number: Thursday of this Monday-based week determines ISO year.
    const thursdayMs = startMs + 3 * MS_PER_DAY;
    const thursday = new Date(thursdayMs);
    const isoYear = thursday.getUTCFullYear();
    const jan4Ms = Date.UTC(isoYear, 0, 4, 0, 0, 0, 0);
    const jan4Day = (new Date(jan4Ms).getUTCDay() + 6) % 7; // Mon=0..Sun=6
    const isoWeek1StartMs = jan4Ms - jan4Day * MS_PER_DAY;
    const weekNumber = Math.floor((startMs - isoWeek1StartMs) / MS_PER_WEEK) + 1;
    const key = `${pad4(isoYear)}-W${pad2(weekNumber)}`;
    return { startMs, endMs, key };
  }

  const s = new Date(startMs);
  const key = `W:${pad4(s.getUTCFullYear())}-${pad2(s.getUTCMonth() + 1)}-${pad2(s.getUTCDate())}`;
  return { startMs, endMs, key };
}

/**
 * Computes the UTC calendar month window `[YYYY-MM-01T00:00:00Z, nextMonth)` containing `nowMs`.
 * Key format: `YYYY-MM`.
 */
export function getUtcMonthBounds(nowMs: number): UtcPeriodBounds {
  assertSafeInt(nowMs, 'nowMs');
  const d = new Date(nowMs);
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth();
  const startMs = Date.UTC(year, month, 1, 0, 0, 0, 0);
  const endMs = Date.UTC(year, month + 1, 1, 0, 0, 0, 0);
  const key = `${pad4(year)}-${pad2(month + 1)}`;
  return { startMs, endMs, key };
}
