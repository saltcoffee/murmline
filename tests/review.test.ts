import { afterEach, describe, expect, it, vi } from 'vitest';
import { language } from '../src/i18n';
import type { RecordIndexSnapshot } from '../src/record-index';
import {
  anniversaryCandidates,
  buildDateIndex,
  buildMonthGrid,
  compareLocalDay,
  daysInMonth,
  evaluateScopeStatus,
  firstWeekdayOffset,
  formatAnniversaryDivider,
  isMonthAfter,
  latestSelectableDayWithRecords,
  localDay,
  localDayFromId,
  localDayKey,
  onThisDay,
  pickRandom,
  randomCandidates,
  shiftMonth,
} from '../src/review';

const idAt = (iso: string, suffix = '00000000-0000-4000-8000-000000000000') =>
  String(Date.parse(iso)) + '_' + suffix;

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('local date and anniversary matching', () => {
  it('matches 2025-12-14T16:05:00Z on 2026-12-15 in Asia/Shanghai but not in UTC', () => {
    const postId = idAt('2025-12-14T16:05:00Z');
    const today = { year: 2026, month: 12, day: 15 };

    vi.stubEnv('TZ', 'Asia/Shanghai');
    const shDay = localDayFromId(postId);
    expect(shDay).toEqual({ year: 2025, month: 12, day: 15 });
    expect(onThisDay(shDay, today)).toBe(true);
    expect(formatAnniversaryDivider(new Date(Date.parse('2025-12-14T16:05:00Z')), today, language('en')))
      .toContain('1 year ago');
    expect(formatAnniversaryDivider(new Date(Date.parse('2025-12-14T16:05:00Z')), today, language('zh-CN')))
      .toContain('1 年前');

    vi.stubEnv('TZ', 'UTC');
    const utcDay = localDayFromId(postId);
    expect(utcDay).toEqual({ year: 2025, month: 12, day: 14 });
    expect(onThisDay(utcDay, today)).toBe(false);
  });

  it('matches leap day 2024-02-29 only on real leap days', () => {
    vi.stubEnv('TZ', 'UTC');
    const leap = { year: 2024, month: 2, day: 29 };
    expect(onThisDay(leap, { year: 2028, month: 2, day: 29 })).toBe(true);
    expect(onThisDay(leap, { year: 2027, month: 2, day: 28 })).toBe(false);
    expect(onThisDay(leap, { year: 2027, month: 3, day: 1 })).toBe(false);
    expect(onThisDay(leap, { year: 2024, month: 2, day: 29 })).toBe(false);

    const dividerEn = formatAnniversaryDivider(
      new Date(Date.UTC(2024, 1, 29, 12)),
      { year: 2028, month: 2, day: 29 },
      language('en'),
    );
    expect(dividerEn).toContain('4 years ago');
  });

  it('switches matches accurately across year-end midnight', () => {
    vi.stubEnv('TZ', 'UTC');
    const dec31 = idAt('2025-12-31T10:00:00Z');
    const jan01 = idAt('2026-01-01T10:00:00Z');
    const index = buildDateIndex([dec31, jan01]);

    const beforeMidnight = localDay(new Date('2026-12-31T23:59:00Z'));
    const afterMidnight = localDay(new Date('2027-01-01T00:01:00Z'));
    expect(anniversaryCandidates(index, beforeMidnight)).toEqual([dec31]);
    expect(anniversaryCandidates(index, afterMidnight)).toEqual([jan01]);
  });

  it('keeps DST spring-forward timestamps on the same local day', () => {
    vi.stubEnv('TZ', 'America/Los_Angeles');
    const a = localDayFromId(idAt('2026-03-08T09:59:00Z'));
    const b = localDayFromId(idAt('2026-03-08T10:01:00Z'));
    expect(a).toEqual({ year: 2026, month: 3, day: 8 });
    expect(b).toEqual({ year: 2026, month: 3, day: 8 });
  });

  it('compares February and October numerically rather than by unpadded key string', () => {
    const feb = { year: 2026, month: 2, day: 5 };
    const oct = { year: 2026, month: 10, day: 1 };
    expect(localDayKey(feb)).toBe('2026-2-5');
    expect(localDayKey(oct)).toBe('2026-10-1');
    expect(compareLocalDay(feb, oct)).toBeLessThan(0);
  });

  it('attributes cross-midnight retry IDs to their original attempt timestamp', () => {
    vi.stubEnv('TZ', 'UTC');
    const retriedId = idAt('2026-12-14T23:59:50Z');
    expect(localDayFromId(retriedId)).toEqual({ year: 2026, month: 12, day: 14 });
  });
});

describe('calendar month grid and selection helpers', () => {
  it('builds 2026-12 starting Tuesday with 31 days and 5 full rows', () => {
    vi.stubEnv('TZ', 'UTC');
    expect(firstWeekdayOffset(2026, 12)).toBe(1);
    expect(daysInMonth(2026, 12)).toBe(31);
    const grid = buildMonthGrid(2026, 12);
    expect(grid.length).toBe(35);
    expect(grid[0]).toBeNull();
    expect(grid[1]).toEqual({ year: 2026, month: 12, day: 1 });
    expect(grid[31]).toEqual({ year: 2026, month: 12, day: 31 });
    expect(grid[32]).toBeNull();
    expect(grid[34]).toBeNull();
  });

  it('handles leap and non-leap February lengths and month shifting', () => {
    vi.stubEnv('TZ', 'UTC');
    expect(daysInMonth(2027, 2)).toBe(28);
    expect(daysInMonth(2028, 2)).toBe(29);
    expect(shiftMonth(2026, 1, -1)).toEqual({ year: 2025, month: 12 });
    expect(shiftMonth(2026, 12, 1)).toEqual({ year: 2027, month: 1 });
    expect(isMonthAfter(2027, 1, { year: 2026, month: 12, day: 15 })).toBe(true);
    expect(isMonthAfter(2026, 12, { year: 2026, month: 12, day: 15 })).toBe(false);
  });

  it('selects latest selectable day with records and ignores future days', () => {
    const today = { year: 2026, month: 12, day: 15 };
    const days = new Set(['2026-12-10', '2026-12-14', '2026-12-20']);
    expect(latestSelectableDayWithRecords(2026, 12, today, k => days.has(k)))
      .toEqual({ year: 2026, month: 12, day: 14 });
    expect(latestSelectableDayWithRecords(2026, 11, today, () => false)).toBeNull();
  });
});

describe('random candidate pool and uniform selection', () => {
  it('picks deterministically while skipping current when at least two exist', () => {
    const ids = ['A', 'B', 'C'];
    expect(pickRandom(ids, 'B', 0)).toBe('A');
    expect(pickRandom(ids, 'B', 0.499)).toBe('A');
    expect(pickRandom(ids, 'B', 0.5)).toBe('C');
    expect(pickRandom(ids, 'B', 0.999)).toBe('C');

    // Every selectable slot can be hit when current is absent or invalid.
    expect(pickRandom(ids, undefined, 0)).toBe('A');
    expect(pickRandom(ids, undefined, 0.34)).toBe('B');
    expect(pickRandom(ids, undefined, 0.67)).toBe('C');
    expect(pickRandom(ids, 'MISSING', 0.34)).toBe('B');

    expect(pickRandom([], undefined, 0.5)).toBeUndefined();
    expect(pickRandom(['ONLY'], 'ONLY', 0.5)).toBe('ONLY');
  });

  it('excludes today and future records from random pool', () => {
    vi.stubEnv('TZ', 'UTC');
    const past1 = idAt('2026-12-14T23:59:59Z');
    const past2 = idAt('2025-01-01T00:00:00Z');
    const todayId = idAt('2026-12-15T00:00:00Z');
    const index = buildDateIndex([past1, past2, todayId]);
    const pool = randomCandidates(index, { year: 2026, month: 12, day: 15 });
    expect(pool).toEqual([past2, past1]);
  });
});

describe('scope completeness evaluation', () => {
  function snap(partial: Partial<RecordIndexSnapshot>): RecordIndexSnapshot {
    return {
      revision: 1,
      verifiedIds: new Set(),
      sourcesByTarget: new Map(),
      pendingOrFailedIds: new Set(),
      pendingIds: new Set(),
      failedIds: new Set(),
      pendingUnknownCount: 0,
      failedUnknownCount: 0,
      listingComplete: true,
      hasUnknownIdentity: false,
      failedCount: 0,
      listingFailed: false,
      countsReady: true,
      ...partial,
    };
  }

  it('isolates known-date failures to affected scopes while unknown/listing failures affect all', () => {
    vi.stubEnv('TZ', 'UTC');
    const today = { year: 2026, month: 12, day: 15 };
    const todayId = idAt('2026-12-15T09:00:00Z');
    const pastId = idAt('2026-12-10T09:00:00Z');

    const todayFailed = snap({
      failedIds: new Set([todayId]),
      pendingOrFailedIds: new Set([todayId]),
      failedCount: 1,
      countsReady: false,
    });
    expect(evaluateScopeStatus(todayFailed, d => compareLocalDay(d, today) < 0))
      .toEqual({ complete: true, pending: false, failed: false });
    expect(evaluateScopeStatus(todayFailed, d => d.year === 2026 && d.month === 12))
      .toEqual({ complete: false, pending: false, failed: true });

    const pastFailed = snap({
      failedIds: new Set([pastId]),
      pendingOrFailedIds: new Set([pastId]),
      failedCount: 1,
      countsReady: false,
    });
    expect(evaluateScopeStatus(pastFailed, d => compareLocalDay(d, today) < 0))
      .toEqual({ complete: false, pending: false, failed: true });

    const unknownFailed = snap({
      failedUnknownCount: 1,
      hasUnknownIdentity: true,
      failedCount: 1,
      countsReady: false,
    });
    expect(evaluateScopeStatus(unknownFailed, d => compareLocalDay(d, today) < 0).failed).toBe(true);

    const listingFailed = snap({
      listingComplete: false,
      listingFailed: true,
      failedCount: 1,
      countsReady: false,
    });
    expect(evaluateScopeStatus(listingFailed, () => false).failed).toBe(true);
  });
});
