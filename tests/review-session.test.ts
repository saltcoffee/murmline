import { afterEach, describe, expect, it, vi } from 'vitest';
import { postPath } from '../src/post';
import { PostError, type PostStore } from '../src/post-store';
import { RecordIndex } from '../src/record-index';
import { ReviewSession } from '../src/review-session';
import { TFile } from './obsidian';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

const makeId = (ms: number, n = 0) =>
  String(ms) + '_' + String(n).padStart(8, '0') + '-0000-4000-8000-000000000000';

function makeEnv(
  entries: Record<string, { text: string; quoteId?: string } | Error>,
  options?: { now?: () => Date; randomUnit?: () => number },
) {
  const files = new Map<string, TFile>();
  const posts: Record<string, { text: string; quoteId?: string } | Error> = { ...entries };
  for (const id of Object.keys(posts)) {
    const file = new TFile(postPath(id));
    file.stat = { ctime: 1, mtime: 1, size: 10 };
    files.set(id, file);
  }
  const readHooks = new Map<string, () => Promise<{ text: string; quoteId?: string } | null>>();
  const readPost = vi.fn(async (id: string) => {
    const hook = readHooks.get(id);
    if (hook) return hook();
    const entry = posts[id];
    if (!entry) return null;
    if (entry instanceof Error) throw entry;
    return entry;
  });

  const store = {
    list: () => [...files.keys()],
    listWithUnknown: () => ({ ids: [...files.keys()], unknownFiles: [] as TFile[] }),
    file: (id: string) => files.get(id) ?? null,
    idAt: (file: TFile) => [...files.entries()].find(([, f]) => f === file)?.[0] ?? null,
    hasKnownStamp: () => true,
    readPost,
  } as unknown as PostStore;

  const index = new RecordIndex(store);
  const onChange = vi.fn();
  const session = new ReviewSession(store, index, onChange, {
    now: options?.now ?? (() => new Date('2026-12-15T12:00:00Z')),
    randomUnit: options?.randomUnit ?? (() => 0),
  });
  index.subscribe(() => session.onIndexUpdated());

  return { files, posts, store, index, session, onChange, readPost, readHooks };
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('ReviewSession: On This Day pagination and boundaries (A12-02)', () => {
  it('paginates 51 entries in 2025 + 1 in 2023 while excluding today and adjacent days', async () => {
    vi.stubEnv('TZ', 'UTC');
    const entries: Record<string, { text: string }> = {};
    const base2025 = Date.parse('2025-12-15T01:00:00Z');
    const ids2025: string[] = [];
    for (let i = 0; i < 51; i++) {
      const id = makeId(base2025 + i * 1000, i);
      ids2025.push(id);
      entries[id] = { text: '2025-' + i };
    }
    const id2023 = makeId(Date.parse('2023-12-15T08:00:00Z'), 1);
    const idToday = makeId(Date.parse('2026-12-15T08:00:00Z'), 2);
    const idAdjacent = makeId(Date.parse('2025-12-14T23:59:59Z'), 3);
    entries[id2023] = { text: '2023-snow' };
    entries[idToday] = { text: 'today' };
    entries[idAdjacent] = { text: 'adjacent' };

    const { index, session } = makeEnv(entries);
    index.start();
    await vi.waitFor(() => expect(index.snapshot.countsReady).toBe(true));

    session.enter();
    await vi.waitFor(() => expect(session.getViewModel().loading).toBe(false));

    const first = session.getViewModel();
    expect(first.rows.size).toBe(50);
    expect(first.hasMore).toBe(true);
    expect(first.rows.has(ids2025[50]!)).toBe(true);
    expect(first.rows.has(ids2025[1]!)).toBe(true);
    expect(first.rows.has(ids2025[0]!)).toBe(false);
    expect(first.rows.has(id2023)).toBe(false);
    expect(first.rows.has(idToday)).toBe(false);
    expect(first.rows.has(idAdjacent)).toBe(false);

    // Double loadMore while in flight should not skip a page.
    const p1 = session.loadMore();
    const p2 = session.loadMore();
    await Promise.all([p1, p2]);

    const second = session.getViewModel();
    expect(second.rows.size).toBe(52);
    expect(second.hasMore).toBe(false);
    expect(second.rows.has(ids2025[0]!)).toBe(true);
    expect(second.rows.has(id2023)).toBe(true);
  });

  it('handles 0, 1, 49, 50, and 101 anniversary records cleanly', async () => {
    vi.stubEnv('TZ', 'UTC');
    for (const count of [0, 1, 49, 50, 101]) {
      const entries: Record<string, { text: string }> = {};
      const base = Date.parse('2025-12-15T01:00:00Z');
      for (let i = 0; i < count; i++) entries[makeId(base + i * 1000, i)] = { text: 'p' + i };
      const { index, session } = makeEnv(entries);
      index.start();
      await vi.waitFor(() => expect(index.snapshot.countsReady).toBe(true));
      session.enter();
      await vi.waitFor(() => expect(session.getViewModel().loading).toBe(false));
      const vm = session.getViewModel();
      expect(vm.rows.size).toBe(Math.min(count, 50));
      expect(vm.hasMore).toBe(count > 50);
    }
  });
});

describe('ReviewSession: Calendar selection, sync, races, and timezone (A12-04, A12-05, A12-06, A12-18)', () => {
  it('selects today initially, picks latest day on month switch, handles empty month sync vs manual day', async () => {
    vi.stubEnv('TZ', 'UTC');
    const nov10 = makeId(Date.parse('2026-11-10T10:00:00Z'));
    const nov20 = makeId(Date.parse('2026-11-20T10:00:00Z'));
    const { files, posts, index, session } = makeEnv({
      [nov10]: { text: 'nov10' },
      [nov20]: { text: 'nov20' },
    });
    index.start();
    await vi.waitFor(() => expect(index.snapshot.countsReady).toBe(true));

    session.enter();
    session.setMode('calendar');
    await vi.waitFor(() => expect(session.getViewModel().loading).toBe(false));
    expect(session.getViewModel().calendar?.selected).toEqual({ year: 2026, month: 12, day: 15 });
    expect(session.getViewModel().calendar?.canNextMonth).toBe(false);

    // Previous month -> November -> auto-selects latest day with records (20th)
    session.prevMonth();
    await vi.waitFor(() => expect(session.getViewModel().rows.has(nov20)).toBe(true));
    expect(session.getViewModel().calendar?.selected).toEqual({ year: 2026, month: 11, day: 20 });

    // Previous month -> October (empty month) -> selected is null
    session.prevMonth();
    expect(session.getViewModel().calendar?.selected).toBeNull();
    expect(session.getViewModel().rows.size).toBe(0);

    // Sync brings first record in October while user has NOT picked a day -> auto-selects it (A12-18)
    const oct12 = makeId(Date.parse('2026-10-12T08:00:00Z'));
    const octFile = new TFile(postPath(oct12));
    octFile.stat = { ctime: 1, mtime: 1, size: 10 };
    files.set(oct12, octFile);
    posts[oct12] = { text: 'oct12' };
    index.notifyChange([oct12]);
    await vi.waitFor(() => expect(session.getViewModel().rows.has(oct12)).toBe(true));
    expect(session.getViewModel().calendar?.selected).toEqual({ year: 2026, month: 10, day: 12 });

    // Previous month -> September (empty), user manually selects empty day 5 -> sync adds day 18 -> keeps day 5 (A12-18)
    session.prevMonth();
    expect(session.getViewModel().calendar?.selected).toBeNull();
    session.selectDay({ year: 2026, month: 9, day: 5 });
    const sep18 = makeId(Date.parse('2026-09-18T08:00:00Z'));
    const sepFile = new TFile(postPath(sep18));
    sepFile.stat = { ctime: 1, mtime: 1, size: 10 };
    files.set(sep18, sepFile);
    posts[sep18] = { text: 'sep18' };
    index.notifyChange([sep18]);
    await vi.waitFor(() => expect(index.snapshot.countsReady).toBe(true));
    expect(session.getViewModel().calendar?.selected).toEqual({ year: 2026, month: 9, day: 5 });
    expect(session.getViewModel().rows.size).toBe(0);

    // Go back to today
    session.goToday();
    expect(session.getViewModel().calendar?.year).toBe(2026);
    expect(session.getViewModel().calendar?.month).toBe(12);
    expect(session.getViewModel().calendar?.selected).toEqual({ year: 2026, month: 12, day: 15 });
  });

  it('prevents stale slow reads from overwriting latest day selection and handles timezone shift (A12-06)', async () => {
    vi.stubEnv('TZ', 'UTC');
    const dec10 = makeId(Date.parse('2026-12-10T10:00:00Z'));
    const dec12 = makeId(Date.parse('2026-12-12T10:00:00Z'));
    const slow = deferred<{ text: string } | null>();
    let nowDate = new Date('2026-12-15T01:00:00Z');
    const { index, session, readHooks } = makeEnv(
      { [dec10]: { text: 'slow-10' }, [dec12]: { text: 'fast-12' } },
      { now: () => nowDate },
    );
    index.start();
    await vi.waitFor(() => expect(index.snapshot.countsReady).toBe(true));

    session.enter();
    session.setMode('calendar');
    readHooks.set(dec10, () => slow.promise);
    session.selectDay({ year: 2026, month: 12, day: 10 });
    session.selectDay({ year: 2026, month: 12, day: 12 });
    await vi.waitFor(() => expect(session.getViewModel().rows.has(dec12)).toBe(true));

    // Late response from dec10 must not overwrite dec12.
    slow.resolve({ text: 'slow-10' });
    await Promise.resolve();
    expect(session.getViewModel().calendar?.selected).toEqual({ year: 2026, month: 12, day: 12 });
    expect([...session.getViewModel().rows.keys()]).toEqual([dec12]);

    // Select 2026-12-15 manually, then shift timezone backward so local today becomes 2026-12-14 -> 15th becomes future -> resets to today!
    session.selectDay({ year: 2026, month: 12, day: 15 });
    expect(session.getViewModel().calendar?.selected).toEqual({ year: 2026, month: 12, day: 15 });
    vi.stubEnv('TZ', 'America/Los_Angeles');
    nowDate = new Date('2026-12-15T01:00:00Z'); // Dec 14, 17:00 PST
    session.onClockChanged(nowDate);
    expect(session.getViewModel().calendar?.selected).toEqual({ year: 2026, month: 12, day: 14 });
  });

  it('retains selected day after deleting all its records and restores when synced back (A12-05)', async () => {
    vi.stubEnv('TZ', 'UTC');
    const dec14 = makeId(Date.parse('2026-12-14T10:00:00Z'));
    const { files, posts, index, session } = makeEnv({ [dec14]: { text: 'only' } });
    index.start();
    await vi.waitFor(() => expect(index.snapshot.countsReady).toBe(true));

    session.enter();
    session.setMode('calendar');
    session.selectDay({ year: 2026, month: 12, day: 14 });
    await vi.waitFor(() => expect(session.getViewModel().rows.has(dec14)).toBe(true));

    // Delete the record
    const savedFile = files.get(dec14)!;
    files.delete(dec14);
    delete posts[dec14];
    index.notifyChange([dec14]);
    await vi.waitFor(() => expect(session.getViewModel().rows.size).toBe(0));
    expect(session.getViewModel().calendar?.selected).toEqual({ year: 2026, month: 12, day: 14 });

    // Sync it back
    files.set(dec14, savedFile);
    posts[dec14] = { text: 'restored' };
    index.notifyChange([dec14]);
    await vi.waitFor(() => expect(session.getViewModel().rows.has(dec14)).toBe(true));
  });
});

describe('ReviewSession: Random roaming edge cases (A12-07, A12-08, A12-15, A12-16)', () => {
  it('handles 0 -> midnight auto-draw -> add second record -> retry same candidate -> delete (A12-07, A12-08, A12-15)', async () => {
    vi.stubEnv('TZ', 'UTC');
    let nowDate = new Date('2026-12-15T12:00:00Z');
    const unitFn = vi.fn(() => 0);
    const dec15 = makeId(Date.parse('2026-12-15T09:00:00Z'));
    const { files, posts, index, session, readHooks } = makeEnv(
      { [dec15]: { text: 'written-on-15' } },
      { now: () => nowDate, randomUnit: unitFn },
    );
    index.start();
    await vi.waitFor(() => expect(index.snapshot.countsReady).toBe(true));

    session.enter();
    session.setMode('random');
    expect(session.getViewModel().rows.size).toBe(0);
    expect(session.getViewModel().random?.poolSize).toBe(0);
    expect(unitFn).not.toHaveBeenCalled();

    // Cross midnight to Dec 16 -> dec15 becomes yesterday -> auto-draws without consuming random (poolSize === 1)
    nowDate = new Date('2026-12-16T00:05:00Z');
    session.onClockChanged(nowDate);
    await vi.waitFor(() => expect(session.getViewModel().rows.has(dec15)).toBe(true));
    expect(session.getViewModel().random?.onlyOne).toBe(true);
    expect(session.getViewModel().random?.canDraw).toBe(false);
    expect(unitFn).not.toHaveBeenCalled();

    // Sync a second past record -> keeps dec15 displayed, enables Another thought!
    const dec10 = makeId(Date.parse('2026-12-10T09:00:00Z'));
    const f10 = new TFile(postPath(dec10));
    f10.stat = { ctime: 1, mtime: 1, size: 10 };
    files.set(dec10, f10);
    posts[dec10] = { text: 'dec10' };
    index.notifyChange([dec10]);
    await vi.waitFor(() => expect(session.getViewModel().random?.canDraw).toBe(true));
    expect(session.getViewModel().rows.has(dec15)).toBe(true);

    // Draw another fails transiently -> keeps dec15 valid on screen, retry reads SAME candidate without calling randomUnit again!
    readHooks.set(dec10, async () => { throw new Error('temp I/O'); });
    session.drawAnother();
    await vi.waitFor(() => expect(session.getViewModel().random?.hasDrawError).toBe(true));
    expect(session.getViewModel().rows.has(dec15)).toBe(true);
    const callsBeforeRetry = unitFn.mock.calls.length;

    readHooks.delete(dec10);
    session.retryRandomDraw();
    await vi.waitFor(() => expect(session.getViewModel().rows.has(dec10)).toBe(true));
    expect(unitFn.mock.calls.length).toBe(callsBeforeRetry);

    // Confirmed deletion of dec10 draws from remaining (dec15)
    files.delete(dec10);
    delete posts[dec10];
    index.notifyChange([dec10]);
    session.handleDeleted(dec10);
    await vi.waitFor(() => expect(session.getViewModel().rows.has(dec15)).toBe(true));
  });

  it('allows random draws when only today fails, pauses when a past record fails, and resumes on recovery (A12-16)', async () => {
    vi.stubEnv('TZ', 'UTC');
    const past1 = makeId(Date.parse('2026-12-10T09:00:00Z'));
    const past2 = makeId(Date.parse('2026-12-11T09:00:00Z'));
    const todayId = makeId(Date.parse('2026-12-15T09:00:00Z'));
    const { files, posts, index, session } = makeEnv({
      [past1]: { text: 'p1' },
      [past2]: { text: 'p2' },
      [todayId]: new Error('today I/O fail'),
    });

    index.start();
    await vi.waitFor(() => expect(index.snapshot.failedCount).toBe(1));
    // Quote counts must be hidden while today fails.
    expect(index.quoteCount(past1)).toBeUndefined();

    // Random pool IS complete because failure is on today!
    session.enter();
    session.setMode('random');
    await vi.waitFor(() => expect(session.getViewModel().rows.size).toBe(1));
    expect(session.getViewModel().scope.complete).toBe(true);
    expect(session.getViewModel().random?.canDraw).toBe(true);

    // Recover today, then fail past2
    posts[todayId] = { text: 'today-ok' };
    index.retry();
    await vi.waitFor(() => expect(index.snapshot.countsReady).toBe(true));

    posts[past2] = new Error('past2 fail');
    files.get(past2)!.stat.mtime++;
    index.notifyChange([past2]);
    await vi.waitFor(() => expect(index.snapshot.failedCount).toBe(1));

    // Past failure pauses new draws and hides quote counts!
    expect(index.quoteCount(past1)).toBeUndefined();
    expect(session.getViewModel().scope.failed).toBe(true);
    expect(session.getViewModel().random?.canDraw).toBe(false);

    // Recover past2 -> draws resume
    posts[past2] = { text: 'p2-ok' };
    session.retryScope();
    await vi.waitFor(() => expect(index.snapshot.countsReady).toBe(true));
    expect(session.getViewModel().random?.canDraw).toBe(true);
  });

  it('handles 10,000 indexed posts without scanning bodies when entering review or drawing random', async () => {
    vi.stubEnv('TZ', 'UTC');
    const entries: Record<string, { text: string }> = {};
    const base = Date.parse('2024-01-01T00:00:00Z');
    const ids: string[] = [];
    for (let i = 0; i < 10_000; i++) {
      const id = makeId(base + i * 3_600_000, i);
      ids.push(id);
      entries[id] = { text: 'post ' + i };
    }
    const fakeIndex = {
      snapshot: {
        revision: 1,
        verifiedIds: new Set(ids),
        sourcesByTarget: new Map(),
        pendingOrFailedIds: new Set<string>(),
        pendingIds: new Set<string>(),
        failedIds: new Set<string>(),
        pendingUnknownCount: 0,
        failedUnknownCount: 0,
        listingComplete: true,
        hasUnknownIdentity: false,
        failedCount: 0,
        listingFailed: false,
        countsReady: true,
      },
      retry: vi.fn(),
      notifyChange: vi.fn(),
    };
    const files = new Map(ids.map(id => {
      const f = new TFile(postPath(id));
      f.stat = { ctime: 1, mtime: 1, size: 10 };
      return [id, f];
    }));
    const readPost = vi.fn(async (id: string) => entries[id] ?? null);
    const store = { file: (id: string) => files.get(id) ?? null, readPost } as unknown as PostStore;

    const session = new ReviewSession(store, fakeIndex, () => {}, {
      now: () => new Date('2026-12-15T12:00:00Z'),
      randomUnit: () => 0.5,
    });
    session.enter();
    await vi.waitFor(() => expect(session.getViewModel().loading).toBe(false));
    const readsAfterAnniversary = readPost.mock.calls.length;
    expect(readsAfterAnniversary).toBeLessThanOrEqual(50);

    readPost.mockClear();
    session.setMode('random');
    await vi.waitFor(() => expect(session.getViewModel().rows.size).toBe(1));
    expect(readPost).toHaveBeenCalledTimes(1);

    readPost.mockClear();
    session.drawAnother();
    await vi.waitFor(() => expect(session.getViewModel().random?.drawing).toBe(false));
    expect(readPost).toHaveBeenCalledTimes(1);
  });

  it('excludes invalid candidates on disk without infinite random draw loops', async () => {
    vi.stubEnv('TZ', 'UTC');
    const past1 = makeId(Date.parse('2026-12-10T09:00:00Z'));
    const { posts, index, session } = makeEnv({ [past1]: { text: 'ok' } });
    index.start();
    await vi.waitFor(() => expect(index.snapshot.countsReady).toBe(true));

    // File becomes invalid right before Random reads it.
    posts[past1] = new PostError('invalid', postPath(past1));
    session.enter();
    session.setMode('random');
    await vi.waitFor(() => expect(session.getViewModel().random?.drawing).toBe(false));
    await vi.waitFor(() => expect(index.snapshot.verifiedIds.has(past1)).toBe(false));
    expect(session.getViewModel().rows.size).toBe(0);
  });
});
