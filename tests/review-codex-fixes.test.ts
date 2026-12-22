import type { TFile as ObsidianTFile, WorkspaceLeaf } from 'obsidian';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ComposerSession } from '../src/composer-session';
import { FollowUpsModal } from '../src/follow-ups-modal';
import { language } from '../src/i18n';
import { LikesStore } from '../src/likes-store';
import { draft, postPath } from '../src/post';
import { CREATED, PostError, PostStore } from '../src/post-store';
import { RecordIndex } from '../src/record-index';
import { ReviewSession } from '../src/review-session';
import { TimelineView } from '../src/timeline-view';
import { ItemView, Notice, Scope, TFile, TFolder } from './obsidian';
import type { TestElement } from './ui-fixture';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

const makeId = (iso: string, n = 0) =>
  String(Date.parse(iso)) + '_' + String(n).padStart(8, '0') + '-0000-4000-8000-000000000000';

function makeStoreEnv(entries: Record<string, { text: string; quoteId?: string } | Error>) {
  const files = new Map<string, TFile>();
  const posts: Record<string, { text: string; quoteId?: string } | Error> = { ...entries };
  for (const id of Object.keys(posts)) {
    const f = new TFile(postPath(id));
    f.stat = { ctime: 1, mtime: 1, size: 10 };
    files.set(id, f);
  }
  const readHooks = new Map<string, () => Promise<{ text: string; quoteId?: string } | null>>();
  const openFile = vi.fn(async () => {});
  const app = new ItemView().app;
  app.workspace.getLeaf = () => ({ openFile });

  const readPost = vi.fn(async (id: string) => {
    const hook = readHooks.get(id);
    if (hook) return hook();
    const entry = posts[id];
    if (!entry) return null;
    if (entry instanceof Error) throw entry;
    return entry;
  });

  const store = {
    app,
    list: () => [...files.keys()],
    listWithUnknown: () => ({ ids: [...files.keys()], unknownFiles: [] as TFile[] }),
    file: (id: string) => files.get(id) ?? null,
    idAt: (file: TFile) => [...files.entries()].find(([, f]) => f === file)?.[0] ?? null,
    lastKnownIdAt: (file: TFile) => [...files.entries()].find(([, f]) => f === file)?.[0] ?? null,
    hasKnownStamp: () => true,
    readPost,
  } as unknown as PostStore;

  const index = new RecordIndex(store);
  return { files, posts, store, index, readPost, readHooks, openFile };
}

afterEach(() => {
  Notice.history = [];
  vi.unstubAllEnvs();
});

describe('Codex review P1 regressions', () => {
  it('(P1-01) does not enter an infinite read loop when an invalid record is seen by review before index finishes', async () => {
    vi.stubEnv('TZ', 'UTC');
    const id = makeId('2025-12-15T09:00:00Z', 1);
    const { files, posts, store, index, readPost } = makeStoreEnv({ [id]: { text: 'valid' } });
    index.start();
    await vi.waitFor(() => expect(index.snapshot.countsReady).toBe(true));

    const session = new ReviewSession(store, index, () => {}, {
      now: () => new Date('2026-12-15T12:00:00Z'),
    });
    index.subscribe(() => session.onIndexUpdated());
    session.enter();
    await vi.waitFor(() => expect(session.getViewModel().rows.has(id)).toBe(true));

    // File turns invalid externally; index begins re-verifying AND review refreshes.
    readPost.mockClear();
    posts[id] = new PostError('invalid', postPath(id));
    files.get(id)!.stat.mtime++;
    index.notifyChange([id]);
    session.handleExternalChange(postPath(id), id);

    await vi.waitFor(() => {
      expect(index.snapshot.countsReady).toBe(true);
      expect(index.snapshot.verifiedIds.has(id)).toBe(false);
    });
    expect(readPost.mock.calls.length).toBeLessThanOrEqual(4);
    expect(session.getViewModel().rows.size).toBe(0);
  });

  it('(P1-02) recovers cleanly when initial random draw is cancelled by switching modes and returning', async () => {
    vi.stubEnv('TZ', 'UTC');
    const p1 = makeId('2026-12-10T09:00:00Z', 1);
    const p2 = makeId('2026-12-11T09:00:00Z', 2);
    const { store, index, readHooks } = makeStoreEnv({ [p1]: { text: 'one' }, [p2]: { text: 'two' } });
    index.start();
    await vi.waitFor(() => expect(index.snapshot.countsReady).toBe(true));

    const session = new ReviewSession(store, index, () => {}, {
      now: () => new Date('2026-12-15T12:00:00Z'),
      randomUnit: () => 0,
    });
    index.subscribe(() => session.onIndexUpdated());

    const slow = deferred<{ text: string } | null>();
    readHooks.set(p1, () => slow.promise);

    session.enter();
    session.setMode('random');
    expect(session.getViewModel().random?.drawing).toBe(true);

    // Cancel initial draw by switching to calendar, resolve slow read, then return to random.
    session.setMode('calendar');
    slow.resolve({ text: 'one' });
    await Promise.resolve();

    readHooks.delete(p1);
    session.setMode('random');
    await vi.waitFor(() => expect(session.getViewModel().rows.has(p1)).toBe(true));
    expect(session.getViewModel().random?.hasCurrent).toBe(true);
  });

  it('(P1-03) does not commit stale text when a random candidate is modified while being read', async () => {
    vi.stubEnv('TZ', 'UTC');
    const p1 = makeId('2026-12-10T09:00:00Z', 1);
    const p2 = makeId('2026-12-11T09:00:00Z', 2);
    const { files, posts, store, index, readHooks } = makeStoreEnv({
      [p1]: { text: 'first' },
      [p2]: { text: 'old body' },
    });
    index.start();
    await vi.waitFor(() => expect(index.snapshot.countsReady).toBe(true));

    const session = new ReviewSession(store, index, () => {}, {
      now: () => new Date('2026-12-15T12:00:00Z'),
      randomUnit: () => 0,
    });
    index.subscribe(() => session.onIndexUpdated());

    session.enter();
    session.setMode('random');
    await vi.waitFor(() => expect(session.getViewModel().rows.has(p1)).toBe(true));

    const staleRead = deferred<{ text: string } | null>();
    readHooks.set(p2, () => staleRead.promise);
    session.drawAnother();

    // Case A: file updates in-place (mtime changes) while slow read is in flight.
    posts[p2] = { text: 'fresh body' };
    files.get(p2)!.stat.mtime++;
    readHooks.delete(p2);
    session.handleExternalChange(postPath(p2), p2);

    // Late stale read resolves; session must detect revision change and re-read fresh body, NEVER commit 'old body'!
    staleRead.resolve({ text: 'old body' });
    await vi.waitFor(() => {
      const row = session.getViewModel().rows.get(p2);
      expect(row && 'text' in row ? row.text : '').toBe('fresh body');
    });
  });

  it('(P1-04) blocks opening a follow-up that retargets with identical file/stat while readPost is in flight', async () => {
    vi.stubEnv('TZ', 'UTC');
    const a = makeId('2026-06-15T08:00:00Z', 1);
    const other = makeId('2026-06-15T09:00:00Z', 2);
    const b = makeId('2026-06-16T08:00:00Z', 3);
    const { posts, store, index, readHooks, openFile } = makeStoreEnv({
      [a]: { text: 'origin A' },
      [other]: { text: 'other' },
      [b]: { text: 'B quotes A', quoteId: a },
    });
    index.start();
    await vi.waitFor(() => expect(index.snapshot.countsReady).toBe(true));

    const modal = new FollowUpsModal(store, index, language('en'), a, () => {});
    modal.open();
    const root = modal.contentEl as unknown as TestElement;
    await vi.waitFor(() => expect(root.find(el => el.cls.includes('murmline-followup-open'))).toBeDefined());

    const openBtn = root.find(el => el.cls.includes('murmline-followup-open'))!;
    const slowPreflight = deferred<{ text: string; quoteId?: string } | null>();
    readHooks.set(b, () => slowPreflight.promise);
    openBtn.click();

    // While preflight read is pending, B retargets to other with the SAME TFile & SAME stat!
    readHooks.delete(b);
    posts[b] = { text: 'B quotes other', quoteId: other };
    index.notifyChange([b]);
    await vi.waitFor(() => expect(index.directSources(a)).toEqual([]));

    // Now the stale preflight returns old quoteId: a -> must NOT openFile!
    slowPreflight.resolve({ text: 'B quotes A', quoteId: a });
    await vi.waitFor(() => expect(Notice.history).toContain(language('en').t.followUpStale));
    expect(openFile).not.toHaveBeenCalled();
    modal.close();
  });

  it('(P1-05) stops background search scanning when entering Review so sync events do not scan the vault', async () => {
    vi.stubEnv('TZ', 'UTC');
    const entries: Record<string, { text: string }> = {};
    const base = Date.parse('2026-10-01T00:00:00Z');
    for (let i = 0; i < 200; i++) {
      entries[makeId(new Date(base + i * 1000).toISOString(), i)] = { text: 'entry ' + i };
    }
    const { files, store, index, readPost } = makeStoreEnv(entries);
    const view = new TimelineView({} as WorkspaceLeaf, store, language('en'), {
      recordIndex: index,
      now: () => new Date('2026-12-15T12:00:00Z'),
    });
    await view.onOpen();
    await vi.waitFor(() => expect(index.snapshot.countsReady).toBe(true));

    // Actually start an unmatched search and pause on item #40 so a partial queue remains before entering Review.
    const root = view.contentEl as unknown as TestElement;
    const searchInput = root.find(el => el.cls === 'murmline-search-input')!;
    searchInput.value = 'never-matches-anything';
    const feed = (view as unknown as { feed: { queue: string[]; searching: boolean } }).feed;
    const sortedDesc = [...files.keys()].sort().reverse();
    const gate = deferred<{ text: string } | null>();
    const gateId = sortedDesc[39]!;
    readPost.mockClear();
    // Pause the 40th search read so we deterministically inspect the active mid-scan queue.
    const origReadPost = store.readPost;
    (store as unknown as { readPost: typeof store.readPost }).readPost = vi.fn(async (id: string) => {
      if (id === gateId) return gate.promise;
      return origReadPost(id);
    });
    (view as unknown as { applyFilter: (s: 'all', q: string) => boolean }).applyFilter('all', 'never-matches-anything');
    await vi.waitFor(() => expect((store.readPost as unknown as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThanOrEqual(40));
    expect(feed.searching).toBe(true);
    expect(feed.queue.length).toBeGreaterThan(0);

    const navBtns = root.find(el => el.cls === 'murmline-nav')!.children;
    navBtns[2]!.click(); // Enter Review -> ends hidden search session and drops search queue!
    expect(feed.searching).toBe(false);
    expect(feed.queue.length).toBe(0);
    gate.resolve({ text: 'late' });
    await new Promise(r => setTimeout(r, 20));
    (store as unknown as { readPost: typeof store.readPost }).readPost = origReadPost;
    readPost.mockClear();

    // Modify one file while in Review -> must NOT scan the remaining search queue!
    const firstId = [...files.keys()][0]!;
    files.get(firstId)!.stat.mtime++;
    view.handleExternalChange(postPath(firstId), firstId);
    await new Promise(r => setTimeout(r, 30));
    expect(readPost.mock.calls.length).toBeLessThan(5);
  });

  it('(P1-06) bounds pagination to 50 rows when all candidates fail I/O', async () => {
    vi.stubEnv('TZ', 'UTC');
    const entries: Record<string, { text: string }> = {};
    const base = Date.parse('2025-12-15T01:00:00Z');
    for (let i = 0; i < 101; i++) {
      entries[makeId(new Date(base + i * 1000).toISOString(), i)] = { text: 'p' + i };
    }
    const { store, index, readPost, readHooks } = makeStoreEnv(entries);
    index.start();
    await vi.waitFor(() => expect(index.snapshot.countsReady).toBe(true));

    // Now simulate I/O error on all body reads during review load.
    readPost.mockClear();
    for (const id of Object.keys(entries)) {
      readHooks.set(id, async () => { throw new Error('EIO'); });
    }
    const session = new ReviewSession(store, index, () => {}, {
      now: () => new Date('2026-12-15T12:00:00Z'),
    });
    session.enter();
    await vi.waitFor(() => expect(session.getViewModel().loading).toBe(false));
    expect(readPost.mock.calls.length).toBe(50);
    expect(session.getViewModel().rows.size).toBe(50);
    expect(session.getViewModel().hasMore).toBe(true);
  });

  it('(P1-07) treats modified dated file with missing metadata and I/O error as unknown identity blocking Random', async () => {
    vi.stubEnv('TZ', 'UTC');
    const app = new ItemView().app;
    const rootFolder = new TFolder('Murmline');
    const monthFolder = new TFolder('Murmline/2026-12');
    rootFolder.children.push(monthFolder);

    const pastStamp = Date.parse('2026-12-10T09:00:00Z');
    const pastFile = new TFile('Murmline/2026-12/2026.12.10_past.md');
    pastFile.stat = { ctime: 1, mtime: 1, size: 20 };

    const todayStamp = Date.parse('2026-12-15T09:00:00Z');
    const todayFile = new TFile('Murmline/2026-12/2026.12.15_today.md');
    todayFile.stat = { ctime: 1, mtime: 1, size: 20 };
    monthFolder.children.push(pastFile, todayFile);

    const byPath = new Map<string, TFile | TFolder>([
      ['Murmline', rootFolder],
      ['Murmline/2026-12', monthFolder],
      [pastFile.path, pastFile],
      [todayFile.path, todayFile],
    ]);
    const frontmatterByFile = new Map<TFile, Record<string, unknown>>([
      [pastFile, { [CREATED]: pastStamp }],
      [todayFile, { [CREATED]: todayStamp }],
    ]);
    let failTodayRead = false;
    (app.vault as unknown as { getAbstractFileByPath: (p: string) => unknown }).getAbstractFileByPath = p => byPath.get(p) ?? null;
    (app.vault as unknown as { cachedRead: (f: TFile) => Promise<string> }).cachedRead = async f => {
      if (f === todayFile && failTodayRead) throw new Error('I/O timeout');
      const stamp = f === pastFile ? pastStamp : todayStamp;
      return `---\n${CREATED}: ${stamp}\n---\n<!-- murmline:v1 -->\nhello`;
    };
    app.metadataCache.getFileCache = f => {
      const fm = frontmatterByFile.get(f);
      return fm ? { frontmatter: fm } : null;
    };

    const store = new PostStore(app as unknown as ConstructorParameters<typeof PostStore>[0]);
    const index = new RecordIndex(store);
    index.start();
    await vi.waitFor(() => expect(index.snapshot.countsReady).toBe(true));

    // Modify todayFile externally: stat changes, metadata cleared, read fails!
    todayFile.stat = { ctime: 1, mtime: 2, size: 25 };
    frontmatterByFile.delete(todayFile);
    failTodayRead = true;

    const todayObsFile = todayFile as unknown as ObsidianTFile;
    expect(store.idAt(todayObsFile)).toBeNull();
    expect(store.hasKnownStamp(todayObsFile)).toBe(false);
    const prevId = store.lastKnownIdAt(todayObsFile);
    expect(prevId).toBeTruthy();

    index.notifyChange([prevId!], [todayObsFile]);
    await vi.waitFor(() => expect(index.snapshot.failedUnknownCount).toBe(1));

    const session = new ReviewSession(store, index, () => {}, {
      now: () => new Date('2026-12-15T12:00:00Z'),
    });
    session.enter();
    session.setMode('random');
    expect(session.getViewModel().scope.complete).toBe(false);
    expect(session.getViewModel().random?.canDraw).toBe(false);
  });
});

describe('Codex review P2 & acceptance regressions', () => {
  it('(P2-01, P2-02, P2-03, P2-07) caches snapshots, keeps dirtyIds bounded, prunes stale rows at midnight, and keeps calendar page on DST shift', async () => {
    vi.stubEnv('TZ', 'America/Los_Angeles');
    const entries: Record<string, { text: string }> = {};
    const dec15_2025 = makeId('2025-12-15T18:00:00Z', 1);
    entries[dec15_2025] = { text: 'anniv' };
    // 51 posts on 2026-03-08 (US DST spring-forward day in America/Los_Angeles)
    const dstBase = Date.parse('2026-03-08T08:05:00Z'); // 00:05 PST
    for (let i = 0; i < 51; i++) {
      entries[makeId(new Date(dstBase + i * 1000).toISOString(), i)] = { text: 'dst-' + i };
    }
    const { store, index } = makeStoreEnv(entries);
    index.start();
    await vi.waitFor(() => expect(index.snapshot.countsReady).toBe(true));

    // P2-02: repeated snapshot reads at same revision return cached object without recopying
    const s1 = index.snapshot;
    const s2 = index.snapshot;
    expect(s1).toBe(s2);

    // P2-03: unrelated external changes do not accumulate inside review dirtyIds
    const session = new ReviewSession(store, index, () => {}, {
      now: () => new Date('2026-03-08T09:30:00Z'), // 01:30 PST (offset +480)
    });
    for (let i = 0; i < 100; i++) {
      session.handleExternalChange(postPath(makeId('2024-01-01T00:00:00Z', i)), makeId('2024-01-01T00:00:00Z', i));
    }
    expect((session as unknown as { anniversary: { dirtyIds: Set<string> } }).anniversary.dirtyIds.size).toBe(0);

    // P2-07: in Calendar on DST day, paginate to 51 rows, then cross DST spring-forward (same local day, offset +480 -> +420) -> keeps 51 rows!
    session.enter();
    session.setMode('calendar');
    await vi.waitFor(() => expect(session.getViewModel().rows.size).toBe(50));
    await session.loadMore();
    expect(session.getViewModel().rows.size).toBe(51);
    session.onClockChanged(new Date('2026-03-08T10:30:00Z')); // 03:30 PDT (same local date 2026-03-08!)
    await vi.waitFor(() => expect(session.getViewModel().loading).toBe(false));
    expect(session.getViewModel().rows.size).toBe(51);

    // P2-01: midnight immediately clears stale anniversary rows even before new read completes
    vi.stubEnv('TZ', 'UTC');
    const annSession = new ReviewSession(store, index, () => {}, {
      now: () => new Date('2026-12-15T12:00:00Z'),
    });
    annSession.enter();
    await vi.waitFor(() => expect(annSession.getViewModel().rows.has(dec15_2025)).toBe(true));
    annSession.onClockChanged(new Date('2026-12-16T00:01:00Z'));
    expect(annSession.getViewModel().rows.has(dec15_2025)).toBe(false);
  });

  it('(P2-04, P2-05, A12-02, A12-12) keeps nav synced on begin error, deduplicates cross-page dividers, and allows Mod+F in empty vault', async () => {
    vi.stubEnv('TZ', 'UTC');
    // Empty vault Mod+F from Review (A12-12)
    const emptyEnv = makeStoreEnv({});
    const emptyView = new TimelineView({} as WorkspaceLeaf, emptyEnv.store, language('en'), {
      recordIndex: emptyEnv.index,
      now: () => new Date('2026-12-15T12:00:00Z'),
    });
    await emptyView.onOpen();
    const emptyRoot = emptyView.contentEl as unknown as TestElement;
    const emptyNav = emptyRoot.find(el => el.cls === 'murmline-nav')!.children;
    emptyNav[2]!.click(); // Review
    const modF = (emptyView.scope as unknown as Scope).handlers.find(h => h.modifiers.includes('Mod') && h.key === 'f')!;
    modF.callback({ preventDefault: vi.fn() });
    expect(emptyNav[0]!.classList.contains('is-active')).toBe(true);
    expect(emptyRoot.find(el => el.cls === 'murmline-search')!.hidden).toBe(false);

    // P2-04: store.list() throws when switching to Liked -> nav must remain on All
    (emptyEnv.store as unknown as { list: () => string[] }).list = () => { throw new Error('list fail'); };
    emptyNav[1]!.click(); // Try switching to Likes
    expect(emptyNav[0]!.classList.contains('is-active')).toBe(true);
    expect(emptyNav[1]!.classList.contains('is-active')).toBe(false);

    // A12-02 + P2-05: 51 entries in 2025-12-15 + 1 in 2023-12-15 -> only 2 visible dividers total, keyboard loadMore moves focus to first added!
    const entries: Record<string, { text: string }> = {};
    const base2025 = Date.parse('2025-12-15T01:00:00Z');
    for (let i = 0; i < 51; i++) entries[makeId(new Date(base2025 + i * 1000).toISOString(), i)] = { text: 'y25-' + i };
    const id2023 = makeId('2023-12-15T08:00:00Z', 99);
    entries[id2023] = { text: 'y23' };
    const env = makeStoreEnv(entries);
    const view = new TimelineView({} as WorkspaceLeaf, env.store, language('en'), {
      likes: LikesStore.fromPlugin(async () => null, async () => {}, env.store),
      recordIndex: env.index,
      now: () => new Date('2026-12-15T12:00:00Z'),
    });
    await view.onOpen();
    await vi.waitFor(() => expect(env.index.snapshot.countsReady).toBe(true));
    const root = view.contentEl as unknown as TestElement;
    root.find(el => el.cls === 'murmline-nav')!.children[2]!.click(); // Review -> On this day
    await vi.waitFor(() => expect(root.find(el => el.cls === 'murmline-older')!.hidden).toBe(false));

    const older = root.find(el => el.cls === 'murmline-older')!;
    older.focus();
    older.click(0); // keyboard activation on last page
    await vi.waitFor(() => expect(root.find(el => el.dataset.id === id2023)).toBeDefined());

    // Only 2 visible dividers (one for 2025-12-15, one for 2023-12-15)!
    const visibleDividers: string[] = [];
    const walk = (el: TestElement) => {
      if (el.cls === 'murmline-divider' && !el.hidden) visibleDividers.push(el.textContent);
      for (const c of el.children) walk(c);
    };
    walk(root);
    expect(visibleDividers.length).toBe(2);
    // Focus transferred to newly added row instead of being lost when older button hid!
    expect(root.ownerDocument.activeElement).not.toBeNull();
    expect(root.ownerDocument.activeElement).not.toBe(older);
  });

  it('(P2-06) FollowUpsModal ignores unrelated file changes and preserves focus on open button', async () => {
    vi.stubEnv('TZ', 'UTC');
    const a = makeId('2026-06-15T08:00:00Z', 1);
    const b = makeId('2026-06-16T08:00:00Z', 2);
    const unrelated = makeId('2026-06-17T08:00:00Z', 3);
    const { store, index } = makeStoreEnv({
      [a]: { text: 'origin' },
      [b]: { text: 'reply', quoteId: a },
      [unrelated]: { text: 'unrelated' },
    });
    index.start();
    await vi.waitFor(() => expect(index.snapshot.countsReady).toBe(true));

    const modal = new FollowUpsModal(store, index, language('en'), a, () => {});
    modal.open();
    const root = modal.contentEl as unknown as TestElement;
    await vi.waitFor(() => expect(root.find(el => el.cls.includes('murmline-followup-open'))).toBeDefined());

    const openBtn = root.find(el => el.cls.includes('murmline-followup-open'))!;
    openBtn.focus();
    expect(root.ownerDocument.activeElement).toBe(openBtn);

    modal.changed(postPath(unrelated), unrelated, false);
    await new Promise(r => setTimeout(r, 20));
    expect(root.ownerDocument.activeElement).toBe(openBtn);
    expect(root.contains(openBtn)).toBe(true);
    modal.close();
  });

  it('(A12-18) attributes a cross-midnight retried publish to its original attempt date', async () => {
    vi.stubEnv('TZ', 'UTC');
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-14T23:59:50Z'));
      let failPublish = true;
      let publishedId = '';
      const app = new ItemView().app;
      const store = {
        app,
        file: () => null,
        readPost: async () => null,
        publish: vi.fn(async (post: { id: string }, onAttempt?: (id: string) => void) => {
          await onAttempt?.(post.id);
          if (failPublish) throw new Error('offline');
          publishedId = post.id;
        }),
      } as unknown as PostStore;

      const session = new ComposerSession({
        app: app as unknown as ConstructorParameters<typeof PostStore>[0],
        store,
        messages: language('en').t,
        storage: { load: () => null, save: () => {} },
        onPublished: () => {},
      });
      session.setText('Retry across midnight');
      const firstResult = await session.submit('timeline');
      expect(firstResult.status).toBe('failed');

      // Cross midnight into Dec 15 and retry unchanged draft -> keeps original Dec 14 attempt ID!
      vi.setSystemTime(new Date('2026-12-15T00:05:00Z'));
      failPublish = false;
      const retryResult = await session.submit('timeline');
      expect(retryResult.status).toBe('published');
      expect(publishedId).toBeTruthy();
      expect(new Date(Number(publishedId.slice(0, 13))).getUTCDate()).toBe(14);
      // Confirm draft() on Dec 15 would have produced Dec 15, proving retry kept Dec 14!
      expect(new Date(Number(draft('fresh').id.slice(0, 13))).getUTCDate()).toBe(15);
    } finally {
      vi.useRealTimers();
    }
  });
});
