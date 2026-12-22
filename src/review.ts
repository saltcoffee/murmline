import type { Language } from './i18n';
import { createdAt, localTime } from './post';
import type { RecordIndexSnapshot } from './record-index';

export type MainSection = 'all' | 'liked' | 'review';
export type ReviewMode = 'anniversary' | 'calendar' | 'random';
export type LocalDay = { year: number; month: number; day: number };

export type CalendarSelection = {
  year: number;
  month: number;
  selected: LocalDay | null;
  followToday: boolean;
};

export type ReviewState = {
  mode: ReviewMode;
  calendar?: CalendarSelection;
  randomId?: string;
};

export type ScopeStatus = {
  complete: boolean;
  pending: boolean;
  failed: boolean;
};

export type CalendarCellModel = {
  day: LocalDay | null;
  key: string | null;
  isToday: boolean;
  isFuture: boolean;
  isSelected: boolean;
  hasRecords: boolean;
  pending: boolean;
};

export type RandomPool = {
  todayKey: string;
  todayOrd: number;
  pool: string[];
  poolSet: ReadonlySet<string>;
};

export type DateIndex = {
  byDay: Map<string, string[]>;
  byMonthDay: Map<string, string[]>;
  idToDay: Map<string, LocalDay>;
  allIds: Set<string>;
  sortedDays: Set<string>;
  sortedMonthDays: Set<string>;
  randomCache?: { todayKey: string; todayOrd: number; pool: string[]; poolSet: Set<string> };
};

export function localDay(date: Date): LocalDay {
  return { year: date.getFullYear(), month: date.getMonth() + 1, day: date.getDate() };
}

export function localDayFromId(id: string): LocalDay {
  return localDay(createdAt(id));
}

export function localDayKey(day: LocalDay): string {
  return day.year + '-' + day.month + '-' + day.day;
}

export function monthDayKey(month: number, day: number): string {
  return month + '-' + day;
}

export function dayOrder(day: LocalDay): number {
  return day.year * 10000 + day.month * 100 + day.day;
}

export function compareLocalDay(a: LocalDay, b: LocalDay): number {
  return dayOrder(a) - dayOrder(b);
}

export function sameLocalDay(a: LocalDay, b: LocalDay): boolean {
  return a.year === b.year && a.month === b.month && a.day === b.day;
}

export function onThisDay(post: LocalDay, today: LocalDay): boolean {
  return post.year < today.year && post.month === today.month && post.day === today.day;
}

// Use local noon (12:00) so DST midnight transitions never shift the calendar day.
export function daysInMonth(year: number, month: number): number {
  return new Date(year, month, 0, 12).getDate();
}

export function firstWeekdayOffset(year: number, month: number): number {
  return (new Date(year, month - 1, 1, 12).getDay() + 6) % 7;
}

export function buildMonthGrid(year: number, month: number): Array<LocalDay | null> {
  const leading = firstWeekdayOffset(year, month);
  const total = daysInMonth(year, month);
  const cells: Array<LocalDay | null> = [];
  for (let i = 0; i < leading; i++) cells.push(null);
  for (let day = 1; day <= total; day++) cells.push({ year, month, day });
  const trailing = (7 - (cells.length % 7)) % 7;
  for (let i = 0; i < trailing; i++) cells.push(null);
  return cells;
}

export function shiftMonth(year: number, month: number, delta: number): { year: number; month: number } {
  const zeroBased = year * 12 + (month - 1) + delta;
  const nextYear = Math.floor(zeroBased / 12);
  const nextMonth = ((zeroBased % 12) + 12) % 12 + 1;
  return { year: nextYear, month: nextMonth };
}

export function isMonthAfter(year: number, month: number, today: LocalDay): boolean {
  return year > today.year || (year === today.year && month > today.month);
}

export function latestSelectableDayWithRecords(
  year: number,
  month: number,
  today: LocalDay,
  hasDay: (key: string) => boolean,
): LocalDay | null {
  if (isMonthAfter(year, month, today)) return null;
  const maxDay = year === today.year && month === today.month ? today.day : daysInMonth(year, month);
  for (let day = maxDay; day >= 1; day--) {
    const candidate: LocalDay = { year, month, day };
    if (hasDay(localDayKey(candidate))) return candidate;
  }
  return null;
}

function insertSortedAsc(arr: string[], id: string) {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (arr[mid]! < id) lo = mid + 1;
    else hi = mid;
  }
  if (arr[lo] !== id) arr.splice(lo, 0, id);
}

function removeSortedAsc(arr: string[], id: string) {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (arr[mid]! < id) lo = mid + 1;
    else hi = mid;
  }
  if (arr[lo] === id) arr.splice(lo, 1);
}

function removeFromBucket(map: Map<string, string[]>, sorted: Set<string>, key: string, id: string) {
  const list = map.get(key);
  if (!list) return;
  const idx = list.indexOf(id);
  if (idx >= 0) list.splice(idx, 1);
  if (list.length === 0) {
    map.delete(key);
    sorted.delete(key);
  }
}

export function buildDateIndex(verifiedIds: Iterable<string>): DateIndex {
  const byDay = new Map<string, string[]>();
  const byMonthDay = new Map<string, string[]>();
  const idToDay = new Map<string, LocalDay>();
  const allIds = new Set<string>();

  for (const id of verifiedIds) {
    if (idToDay.has(id)) continue;
    const day = localDayFromId(id);
    idToDay.set(id, day);
    allIds.add(id);

    const dKey = localDayKey(day);
    let dayList = byDay.get(dKey);
    if (!dayList) {
      dayList = [];
      byDay.set(dKey, dayList);
    }
    dayList.push(id);

    const mdKey = monthDayKey(day.month, day.day);
    let mdList = byMonthDay.get(mdKey);
    if (!mdList) {
      mdList = [];
      byMonthDay.set(mdKey, mdList);
    }
    mdList.push(id);
  }

  return {
    byDay,
    byMonthDay,
    idToDay,
    allIds,
    sortedDays: new Set(),
    sortedMonthDays: new Set(),
  };
}

export function applyDateIndexDelta(
  index: DateIndex,
  added: readonly string[],
  removed: readonly string[],
) {
  for (const id of removed) {
    const day = index.idToDay.get(id);
    if (!day) continue;
    index.idToDay.delete(id);
    index.allIds.delete(id);
    removeFromBucket(index.byDay, index.sortedDays, localDayKey(day), id);
    removeFromBucket(index.byMonthDay, index.sortedMonthDays, monthDayKey(day.month, day.day), id);
    if (index.randomCache && index.randomCache.poolSet.delete(id)) {
      removeSortedAsc(index.randomCache.pool, id);
    }
  }
  for (const id of added) {
    if (index.idToDay.has(id)) continue;
    const day = localDayFromId(id);
    index.idToDay.set(id, day);
    index.allIds.add(id);

    const dKey = localDayKey(day);
    let dayList = index.byDay.get(dKey);
    if (!dayList) {
      dayList = [];
      index.byDay.set(dKey, dayList);
    }
    dayList.push(id);
    index.sortedDays.delete(dKey);

    const mdKey = monthDayKey(day.month, day.day);
    let mdList = index.byMonthDay.get(mdKey);
    if (!mdList) {
      mdList = [];
      index.byMonthDay.set(mdKey, mdList);
    }
    mdList.push(id);
    index.sortedMonthDays.delete(mdKey);

    if (index.randomCache && dayOrder(day) < index.randomCache.todayOrd) {
      index.randomCache.poolSet.add(id);
      insertSortedAsc(index.randomCache.pool, id);
    }
  }
}

export function anniversaryCandidates(index: DateIndex, today: LocalDay): string[] {
  const mdKey = monthDayKey(today.month, today.day);
  const list = index.byMonthDay.get(mdKey);
  if (!list?.length) return [];
  if (!index.sortedMonthDays.has(mdKey)) {
    list.sort().reverse();
    index.sortedMonthDays.add(mdKey);
  }
  const result: string[] = [];
  for (const id of list) {
    const day = index.idToDay.get(id);
    if (day && onThisDay(day, today)) result.push(id);
  }
  return result;
}

export function dayCandidates(index: DateIndex, day: LocalDay): readonly string[] {
  const dKey = localDayKey(day);
  const list = index.byDay.get(dKey);
  if (!list?.length) return [];
  if (!index.sortedDays.has(dKey)) {
    list.sort().reverse();
    index.sortedDays.add(dKey);
  }
  return list;
}

export function randomCandidatePool(index: DateIndex, today: LocalDay): RandomPool {
  const todayKey = localDayKey(today);
  if (index.randomCache?.todayKey === todayKey) return index.randomCache;
  const todayOrd = dayOrder(today);
  const pool: string[] = [];
  const poolSet = new Set<string>();
  for (const id of index.allIds) {
    const day = index.idToDay.get(id);
    if (day && dayOrder(day) < todayOrd) {
      pool.push(id);
      poolSet.add(id);
    }
  }
  pool.sort();
  index.randomCache = { todayKey, todayOrd, pool, poolSet };
  return index.randomCache;
}

export function randomCandidates(index: DateIndex, today: LocalDay): readonly string[] {
  return randomCandidatePool(index, today).pool;
}

export function pickRandom(
  ids: readonly string[],
  current: string | undefined,
  unit: number,
): string | undefined {
  if (ids.length < 2) return ids[0];
  const skip = current === undefined ? -1 : ids.indexOf(current);
  const size = ids.length - (skip < 0 ? 0 : 1);
  const clamped = Math.min(Math.max(unit, 0), 1 - Number.EPSILON);
  const slot = Math.floor(clamped * size);
  return ids[skip >= 0 && slot >= skip ? slot + 1 : slot];
}

export function evaluateScopeStatus(
  snapshot: RecordIndexSnapshot,
  matches: (day: LocalDay) => boolean,
): ScopeStatus {
  const pendingUnknown = snapshot.pendingUnknownCount
    ?? (snapshot.hasUnknownIdentity && snapshot.failedCount === 0 ? 1 : 0);
  const failedUnknown = snapshot.failedUnknownCount ?? 0;

  let failed = snapshot.listingFailed || failedUnknown > 0;
  let pending = (!snapshot.listingComplete && !snapshot.listingFailed) || pendingUnknown > 0;

  const failedIds = snapshot.failedIds;
  const pendingIds = snapshot.pendingIds;
  if (failedIds && pendingIds) {
    if (!failed) {
      for (const id of failedIds) {
        if (matches(localDayFromId(id))) { failed = true; break; }
      }
    }
    if (!pending) {
      for (const id of pendingIds) {
        if (matches(localDayFromId(id))) { pending = true; break; }
      }
    }
  } else {
    // Fallback for minimal test snapshots that only expose pendingOrFailedIds.
    for (const id of snapshot.pendingOrFailedIds) {
      if (matches(localDayFromId(id))) {
        if (snapshot.failedCount > 0) failed = true;
        else pending = true;
      }
    }
  }

  return { complete: !failed && !pending, pending, failed };
}

export function buildCalendarCells(
  year: number,
  month: number,
  today: LocalDay,
  selected: LocalDay | null,
  dateIndex: DateIndex,
  snapshot: RecordIndexSnapshot,
): CalendarCellModel[] {
  const globalIncomplete = snapshot.listingFailed
    || (!snapshot.listingComplete && !snapshot.listingFailed)
    || (snapshot.pendingUnknownCount ?? 0) > 0
    || (snapshot.failedUnknownCount ?? 0) > 0
    || (snapshot.hasUnknownIdentity && snapshot.pendingUnknownCount === undefined);

  const uncertainDays = new Set<string>();
  if (!globalIncomplete) {
    for (const id of snapshot.pendingOrFailedIds) {
      const day = localDayFromId(id);
      if (day.year === year && day.month === month) uncertainDays.add(localDayKey(day));
    }
  }

  return buildMonthGrid(year, month).map(day => {
    if (!day) {
      return {
        day: null,
        key: null,
        isToday: false,
        isFuture: false,
        isSelected: false,
        hasRecords: false,
        pending: false,
      };
    }
    const key = localDayKey(day);
    const isToday = sameLocalDay(day, today);
    const isFuture = compareLocalDay(day, today) > 0;
    const isSelected = !!selected && sameLocalDay(day, selected);
    const hasRecords = dateIndex.byDay.has(key);
    return {
      day,
      key,
      isToday,
      isFuture,
      isSelected,
      hasRecords,
      pending: !isFuture && !hasRecords && (globalIncomplete || uncertainDays.has(key)),
    };
  });
}

export function formatFullDate(date: Date, { locale }: Language): string {
  return date.toLocaleDateString(locale, { year: 'numeric', month: 'long', day: 'numeric' });
}

export function formatAnniversaryDivider(date: Date, today: LocalDay, lang: Language): string {
  const diff = Math.max(1, today.year - date.getFullYear());
  return formatFullDate(date, lang) + ' · ' + lang.t.yearsAgo(diff);
}

export function formatCalendarDivider(date: Date, today: LocalDay, { locale }: Language): string {
  return date.toLocaleDateString(locale, {
    month: 'long',
    day: 'numeric',
    year: date.getFullYear() === today.year ? undefined : 'numeric',
  });
}

export function formatMonthTitle(year: number, month: number, { locale }: Language): string {
  return new Date(year, month - 1, 15, 12).toLocaleDateString(locale, { year: 'numeric', month: 'long' });
}

export function formatDateTime(date: Date, lang: Language): string {
  return formatFullDate(date, lang) + ' ' + localTime(date);
}

export function formatCalendarDayAria(
  day: LocalDay,
  opts: { hasRecords: boolean; pending: boolean; isToday: boolean; isSelected: boolean },
  lang: Language,
): string {
  const { t } = lang;
  const dateStr = formatFullDate(new Date(day.year, day.month - 1, day.day, 12), lang);
  const parts = [dateStr];
  if (opts.hasRecords) parts.push(t.calendarHasRecords);
  else if (opts.pending) parts.push(t.calendarPending);
  else parts.push(t.calendarNoRecords);
  if (opts.isToday) parts.push(t.today);
  if (opts.isSelected) parts.push(t.calendarSelected);
  return parts.join(', ');
}
