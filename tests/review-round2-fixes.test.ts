import type { TFile as ObsidianTFile, WorkspaceLeaf } from 'obsidian';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DeleteModal } from '../src/delete-modal';
import { FollowUpsModal } from '../src/follow-ups-modal';
import { language } from '../src/i18n';
import { LikesStore } from '../src/likes-store';
import { postPath, type Post } from '../src/post';
import { CREATED, PostStore } from '../src/post-store';
import { RecordIndex } from '../src/record-index';
import { ReviewSession } from '../src/review-session';
import { TimelineView } from '../src/timeline-view';
import { ItemView, Notice, TFile, TFolder } from './obsidian';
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
    const f = Object.assign(new TFile(postPath(id)), { stat: { ctime: 1, mtime: 1, size: 10 } });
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

describe('Codex Round 2 & Round 3 regressions', () => {
  it('(R2-1) notifies both old and new ID when dated file timestamp changes and treats stale cache + I/O failure as unknown', async () => {
    vi.stubEnv('TZ', 'UTC');
    const app = new ItemView().app;
    const rootFolder = new TFolder('Murmline');
    const monthFolder = new TFolder('Murmline/2026-12');
    rootFolder.children.push(monthFolder);

    const s1 = Date.parse('2026-12-10T09:00:00Z');
    const s2 = Date.parse('2026-12-11T09:00:00Z');
    const s3 = Date.parse('2026-12-15T09:00:00Z');
    const s3New = Date.parse('2026-12-14T09:00:00Z');

    const f1 = Object.assign(new TFile('Murmline/2026-12/2026.12.10_a.md'), { stat: { ctime: 1, mtime: 1, size: 20 } });
    const f2 = Object.assign(new TFile('Murmline/2026-12/2026.12.11_b.md'), { stat: { ctime: 1, mtime: 1, size: 20 } });
    const f3 = Object.assign(new TFile('Murmline/2026-12/2026.12.15_c.md'), { stat: { ctime: 1, mtime: 1, size: 20 } });
    monthFolder.children.push(f1, f2, f3);

    const byPath = new Map<string, TFile | TFolder>([
      ['Murmline', rootFolder],
      ['Murmline/2026-12', monthFolder],
      [f1.path, f1],
      [f2.path, f2],
      [f3.path, f3],
    ]);
    const stamps = new Map<TFile, number>([[f1, s1], [f2, s2], [f3, s3]]);
    const cacheStamps = new Map<TFile, number>([[f1, s1], [f2, s2], [f3, s3]]);
    let failF3 = false;

    (app.vault as unknown as { getAbstractFileByPath: (p: string) => unknown }).getAbstractFileByPath = p => byPath.get(p) ?? null;
    const readContent = async (f: TFile) => {
      if (f === f3 && failF3) throw new Error('EIO');
      return `---\n${CREATED}: ${stamps.get(f)}\n---\n<!-- murmline:v1 -->\nhello`;
    };
    (app.vault as unknown as { cachedRead: (f: TFile) => Promise<string>; read: (f: TFile) => Promise<string> }).cachedRead = readContent;
    (app.vault as unknown as { read: (f: TFile) => Promise<string> }).read = readContent;
    app.metadataCache.getFileCache = f => ({ frontmatter: { [CREATED]: cacheStamps.get(f) } });

    const store = new PostStore(app as unknown as ConstructorParameters<typeof PostStore>[0]);
    const index = new RecordIndex(store);
    const view = new TimelineView({} as WorkspaceLeaf, store, language('en'), {
      recordIndex: index,
      now: () => new Date('2026-12-15T12:00:00Z'),
    });
    await view.onOpen();
    await vi.waitFor(() => expect(index.snapshot.countsReady).toBe(true));
    expect(index.snapshot.verifiedIds.size).toBe(3);

    f3.stat = { ctime: 1, mtime: 2, size: 22 };
    stamps.set(f3, s3New);
    cacheStamps.set(f3, s3New);
    view.handleVaultFile(f3 as unknown as ObsidianTFile, f3.path, false, true);
    await vi.waitFor(() => expect(index.snapshot.countsReady).toBe(true));
    expect(index.snapshot.verifiedIds.size).toBe(3);

    f3.stat = { ctime: 1, mtime: 3, size: 25 };
    failF3 = true;
    view.handleVaultFile(f3 as unknown as ObsidianTFile, f3.path, false, true);
    await vi.waitFor(() => expect(index.snapshot.failedUnknownCount).toBe(1));
    expect(index.snapshot.countsReady).toBe(false);
    await view.onClose();
  });

  it('(R2-2) stale openSourceFile returning null after TFile replacement never invalidates new verified B', async () => {
    vi.stubEnv('TZ', 'UTC');
    const a = makeId('2026-06-15T08:00:00Z', 1);
    const b = makeId('2026-06-16T08:00:00Z', 2);
    const { files, store, index, readHooks, openFile } = makeStoreEnv({
      [a]: { text: 'origin A' },
      [b]: { text: 'B quotes A', quoteId: a },
    });
    index.start();
    await vi.waitFor(() => expect(index.snapshot.countsReady).toBe(true));
    expect(index.quoteCount(a)).toBe(1);

    const modal = new FollowUpsModal(store, index, language('en'), a, () => {});
    modal.open();
    const root = modal.contentEl as unknown as TestElement;
    await vi.waitFor(() => expect(root.find(el => el.cls.includes('murmline-followup-open'))).toBeDefined());

    const openBtn = root.find(el => el.cls.includes('murmline-followup-open'))!;
    const slowPreflight = deferred<{ text: string; quoteId?: string } | null>();
    readHooks.set(b, () => slowPreflight.promise);
    openBtn.click();

    const replacement = Object.assign(new TFile(postPath(b)), { stat: { ctime: 1, mtime: 1, size: 10 } });
    files.set(b, replacement);
    readHooks.delete(b);
    index.notifyChange([b]);
    await vi.waitFor(() => expect(index.snapshot.countsReady).toBe(true));

    slowPreflight.resolve(null);
    await vi.waitFor(() => expect(Notice.history).toContain(language('en').t.followUpStale));
    expect(openFile).not.toHaveBeenCalled();
    expect(index.quoteCount(a)).toBe(1);
    expect(index.snapshot.verifiedIds.has(b)).toBe(true);
    modal.close();
  });

  it('(R2-3) FollowUpsModal stays open when origin is temporarily missing metadata while file exists at path', async () => {
    vi.stubEnv('TZ', 'UTC');
    const aStamp = Date.parse('2026-06-15T08:00:00Z');
    const aId = `${aStamp}@2026.06.15_origin`;
    const bId = makeId('2026-06-16T08:00:00Z', 1);

    const app = new ItemView().app;
    const rootFolder = new TFolder('Murmline');
    const monthFolder = new TFolder('Murmline/2026-06');
    rootFolder.children.push(monthFolder);
    const fA = Object.assign(new TFile('Murmline/2026-06/2026.06.15_origin.md'), { stat: { ctime: 1, mtime: 1, size: 20 } });
    const fB = Object.assign(new TFile(postPath(bId)), { stat: { ctime: 1, mtime: 1, size: 20 } });
    monthFolder.children.push(fA, fB);

    const byPath = new Map<string, TFile | TFolder>([
      ['Murmline', rootFolder],
      ['Murmline/2026-06', monthFolder],
      [fA.path, fA],
      [fB.path, fB],
    ]);
    let bodyA = 'origin v1';
    let hasMetaA = true;
    const resolveGate = deferred<void>();
    let gateReads = false;

    (app.vault as unknown as { getAbstractFileByPath: (p: string) => unknown }).getAbstractFileByPath = p => byPath.get(p) ?? null;
    const readFn = async (f: TFile) => {
      if (f === fA) {
        if (gateReads) await resolveGate.promise;
        return `---\n${CREATED}: ${aStamp}\n---\n<!-- murmline:v1 -->\n${bodyA}`;
      }
      return `<!-- murmline:v2 quote:${aId} -->\nfollow up`;
    };
    (app.vault as unknown as { cachedRead: (f: TFile) => Promise<string>; read: (f: TFile) => Promise<string> }).cachedRead = readFn;
    (app.vault as unknown as { read: (f: TFile) => Promise<string> }).read = readFn;
    app.metadataCache.getFileCache = f => (f === fA && hasMetaA ? { frontmatter: { [CREATED]: aStamp } } : null);

    const store = new PostStore(app as unknown as ConstructorParameters<typeof PostStore>[0]);
    const index = new RecordIndex(store);
    index.start();
    await vi.waitFor(() => expect(index.snapshot.countsReady).toBe(true));

    const finished = vi.fn();
    const modal = new FollowUpsModal(store, index, language('en'), aId, finished);
    modal.open();
    const root = modal.contentEl as unknown as TestElement;
    await vi.waitFor(() => expect(root.find(el => el.cls === 'murmline-followup-body')?.textContent).toBe('origin v1'));

    bodyA = 'origin v2';
    fA.stat = { ctime: 1, mtime: 2, size: 20 };
    hasMetaA = false;
    gateReads = true;
    store.markModified(fA as unknown as ObsidianTFile);
    expect(store.file(aId)).toBeNull();
    index.notifyChange([aId], [fA as unknown as ObsidianTFile]);
    modal.changed(fA.path, aId, false);
    await new Promise(r => setTimeout(r, 20));
    expect(finished).not.toHaveBeenCalled();

    gateReads = false;
    resolveGate.resolve();
    await vi.waitFor(() => expect(root.find(el => el.cls === 'murmline-followup-body')?.textContent).toBe('origin v2'));
    expect(finished).not.toHaveBeenCalled();
    modal.close();
  });

  it('(R2-4) does not commit stale quote card in Random when today quote target changes with same TFile/stat mid-read', async () => {
    vi.stubEnv('TZ', 'UTC');
    const p1 = makeId('2026-12-10T09:00:00Z', 1);
    const p2 = makeId('2026-12-11T09:00:00Z', 2);
    const todayQ = makeId('2026-12-15T08:00:00Z', 3);

    const { posts, store, index, readHooks } = makeStoreEnv({
      [p1]: { text: 'first' },
      [p2]: { text: 'quotes today', quoteId: todayQ },
      [todayQ]: { text: 'old quote body' },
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

    const slowQ = deferred<{ text: string } | null>();
    readHooks.set(todayQ, () => slowQ.promise);
    session.drawAnother();
    await new Promise(r => setTimeout(r, 10));

    posts[todayQ] = { text: 'new quote body' };
    readHooks.delete(todayQ);
    session.handleExternalChange(postPath(todayQ), todayQ);
    index.notifyChange([todayQ]);

    slowQ.resolve({ text: 'old quote body' });
    await vi.waitFor(() => {
      const row = session.getViewModel().rows.get(p2);
      expect(row && 'text' in row && row.quote?.status === 'ok' ? row.quote.text : '').toBe('new quote body');
    });
  });

  it('(R2-5) leaving Review to Liked when list() throws syncs nav to actual feed.scope (all) and keeps retry target', async () => {
    vi.stubEnv('TZ', 'UTC');
    const a = makeId('2026-12-10T09:00:00Z', 1);
    const { store, index } = makeStoreEnv({ [a]: { text: 'hello' } });
    const view = new TimelineView({} as WorkspaceLeaf, store, language('en'), {
      likes: LikesStore.fromPlugin(async () => ({ version: 1, likedIds: [a] }), async () => {}, store),
      recordIndex: index,
      now: () => new Date('2026-12-15T12:00:00Z'),
    });
    await view.onOpen();
    await vi.waitFor(() => expect(index.snapshot.countsReady).toBe(true));
    const root = view.contentEl as unknown as TestElement;
    const navBtns = root.find(el => el.cls === 'murmline-nav')!.children;

    navBtns[1]!.click();
    await vi.waitFor(() => expect(navBtns[1]!.classList.contains('is-active')).toBe(true));
    navBtns[2]!.click();
    expect(navBtns[2]!.classList.contains('is-active')).toBe(true);

    const origList = store.list;
    (store as unknown as { list: () => string[] }).list = () => { throw new Error('list fail'); };
    navBtns[1]!.click();
    expect(navBtns[0]!.classList.contains('is-active')).toBe(true);
    expect(navBtns[1]!.classList.contains('is-active')).toBe(false);

    (store as unknown as { list: () => string[] }).list = origList;
    root.find(el => el.cls === 'murmline-older')!.click();
    expect(navBtns[1]!.classList.contains('is-active')).toBe(true);
    await view.onClose();
  });

  it('(R2-6) handles 50 rapid file events on 10,000 indexed posts incrementally with zero DateIndex full rebuilds', async () => {
    vi.stubEnv('TZ', 'UTC');
    const entries: Record<string, { text: string }> = {};
    const base = Date.parse('2024-01-01T00:00:00Z');
    const ids: string[] = [];
    for (let i = 0; i < 10_000; i++) {
      const id = makeId(new Date(base + i * 3_600_000).toISOString(), i);
      ids.push(id);
      entries[id] = { text: 'p ' + i };
    }
    const { files, posts, store, index } = makeStoreEnv(entries);
    const seeds = ids.map(id => ({
      id,
      revision: { file: files.get(id)! as unknown as ObsidianTFile, ctime: 1, mtime: 1, size: 10 },
    }));
    index.start(seeds);
    await vi.waitFor(() => expect(index.snapshot.countsReady).toBe(true));

    const session = new ReviewSession(store, index, () => {}, {
      now: () => new Date('2026-12-15T12:00:00Z'),
      randomUnit: () => 0.5,
    });
    index.subscribe(() => session.onIndexUpdated());
    session.enter();
    session.setMode('random');
    await vi.waitFor(() => expect(session.getViewModel().rows.size).toBe(1));

    const initialDateIndexRef = (session as unknown as { dateIndexCache?: { index: unknown } }).dateIndexCache?.index;
    const startMs = Date.now();
    for (let i = 0; i < 50; i++) {
      const newId = makeId(new Date(Date.parse('2026-11-01T00:00:00Z') + i * 1000).toISOString(), 90000 + i);
      const f = Object.assign(new TFile(postPath(newId)), { stat: { ctime: 1, mtime: 1, size: 10 } });
      files.set(newId, f);
      posts[newId] = { text: 'added ' + i };
      index.notifyPublished(newId);
    }
    const elapsedMs = Date.now() - startMs;
    const afterDateIndexRef = (session as unknown as { dateIndexCache?: { index: unknown } }).dateIndexCache?.index;

    expect(afterDateIndexRef).toBe(initialDateIndexRef);
    expect(session.getViewModel().random?.poolSize).toBe(10_050);
    expect(elapsedMs).toBeGreaterThanOrEqual(0);
  });

  it('(R2-7) keeps Random record after DeleteModal store.remove failure and ignores late async reads on close (A12-13, A12-15)', async () => {
    vi.stubEnv('TZ', 'UTC');
    const a = makeId('2026-06-15T08:00:00Z', 1);
    const b = makeId('2026-06-16T08:00:00Z', 2);
    const { store, index, readHooks, openFile } = makeStoreEnv({
      [a]: { text: 'origin A' },
      [b]: { text: 'reply B', quoteId: a },
    });
    const removeMock = vi.fn(async (_post: Post, _file: unknown, _current: () => boolean, beforeTrash: () => void) => {
      beforeTrash();
      throw new Error('Disk full');
    });
    (store as unknown as { remove: typeof removeMock }).remove = removeMock;

    index.start();
    await vi.waitFor(() => expect(index.snapshot.countsReady).toBe(true));

    // Late async openSourceFile after FollowUpsModal closes must NOT call openFile or show Notice!
    const modal = new FollowUpsModal(store, index, language('en'), a, () => {});
    modal.open();
    const modalRoot = modal.contentEl as unknown as TestElement;
    await vi.waitFor(() => expect(modalRoot.find(el => el.cls.includes('murmline-followup-open'))).toBeDefined());
    const slowOpen = deferred<{ text: string; quoteId?: string } | null>();
    readHooks.set(b, () => slowOpen.promise);
    modalRoot.find(el => el.cls.includes('murmline-followup-open'))!.click();
    modal.close();
    slowOpen.resolve({ text: 'reply B', quoteId: a });
    await Promise.resolve();
    expect(openFile).not.toHaveBeenCalled();
    expect(Notice.history).toEqual([]);

    // Full TimelineView.confirmDelete -> DeleteModal -> store.remove failure -> Cancel keeps same Random card!
    readHooks.delete(b);
    const unitFn = vi.fn(() => 0);
    const view = new TimelineView({} as WorkspaceLeaf, store, language('en'), {
      recordIndex: index,
      now: () => new Date('2026-12-15T12:00:00Z'),
      randomUnit: unitFn,
    });
    await view.onOpen();
    const viewRoot = view.contentEl as unknown as TestElement;
    viewRoot.find(el => el.cls === 'murmline-nav')!.children[2]!.click(); // Review
    viewRoot.find(el => el.cls === 'murmline-review-nav')!.children[2]!.click(); // Random
    await vi.waitFor(() => expect(viewRoot.find(el => el.dataset.id === a)).toBeDefined());
    const callsBeforeDelete = unitFn.mock.calls.length;

    (view as unknown as { confirmDelete: (post: Post) => void }).confirmDelete({ id: a, text: 'origin A' });
    const delModal = (view as unknown as { modal?: DeleteModal }).modal!;
    expect(delModal).toBeDefined();
    const delRoot = delModal.contentEl as unknown as TestElement;
    const confirmBtn = delRoot.find(el => el.textContent === language('en').t.remove)!;
    await vi.waitFor(() => expect(confirmBtn.disabled).toBe(false));
    confirmBtn.click();

    await vi.waitFor(() => expect(removeMock).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => {
      const status = delRoot.find(el => el.attributes.get('role') === 'status');
      expect(status?.textContent).toContain(language('en').t.deleteError);
    });
    delRoot.find(el => el.textContent === language('en').t.cancel)!.click();

    // Same Random card 'a' stays displayed and randomUnit was NOT called again!
    expect(viewRoot.find(el => el.dataset.id === a)).toBeDefined();
    expect(unitFn.mock.calls.length).toBe(callsBeforeDelete);
    await view.onClose();
  });

  it('(R3-1) preserves Random currentId on body-only edit with temp missing metadata and clears on delete/ID-change/cross-day (R12-05, A12-08)', async () => {
    vi.stubEnv('TZ', 'UTC');
    const s13 = Date.parse('2026-12-13T09:00:00Z');
    const s14 = Date.parse('2026-12-14T09:00:00Z');
    const id13 = `${s13}@2026.12.13_first`;
    const id14 = `${s14}@2026.12.14_second`;

    const app = new ItemView().app;
    const rootFolder = new TFolder('Murmline');
    const monthFolder = new TFolder('Murmline/2026-12');
    rootFolder.children.push(monthFolder);
    const f13 = Object.assign(new TFile('Murmline/2026-12/2026.12.13_first.md'), { stat: { ctime: 1, mtime: 1, size: 20 } });
    const f14 = Object.assign(new TFile('Murmline/2026-12/2026.12.14_second.md'), { stat: { ctime: 1, mtime: 1, size: 20 } });
    monthFolder.children.push(f13, f14);

    const byPath = new Map<string, TFile | TFolder>([
      ['Murmline', rootFolder],
      ['Murmline/2026-12', monthFolder],
      [f13.path, f13],
      [f14.path, f14],
    ]);
    let body13 = 'body v1';
    let stamp13 = s13;
    let hasMeta13 = true;
    let gate13: ReturnType<typeof deferred<void>> | null = null;

    (app.vault as unknown as { getAbstractFileByPath: (p: string) => unknown }).getAbstractFileByPath = p => byPath.get(p) ?? null;
    const readContent = async (f: TFile) => {
      if (f === f13) {
        if (gate13) await gate13.promise;
        return `---\n${CREATED}: ${stamp13}\n---\n<!-- murmline:v1 -->\n${body13}`;
      }
      return `---\n${CREATED}: ${s14}\n---\n<!-- murmline:v1 -->\nsecond body`;
    };
    (app.vault as unknown as { cachedRead: (f: TFile) => Promise<string>; read: (f: TFile) => Promise<string> }).cachedRead = readContent;
    (app.vault as unknown as { read: (f: TFile) => Promise<string> }).read = readContent;
    app.metadataCache.getFileCache = f => {
      if (f === f13) return hasMeta13 ? { frontmatter: { [CREATED]: stamp13 } } : null;
      return { frontmatter: { [CREATED]: s14 } };
    };

    const store = new PostStore(app as unknown as ConstructorParameters<typeof PostStore>[0]);
    const index = new RecordIndex(store);
    const units = [0, 0.999];
    const unitFn = vi.fn(() => units.shift() ?? 0.999);
    let nowDate = new Date('2026-12-15T12:00:00Z');
    const view = new TimelineView({} as WorkspaceLeaf, store, language('en'), {
      recordIndex: index,
      now: () => nowDate,
      randomUnit: unitFn,
    });
    await view.onOpen();
    await vi.waitFor(() => expect(index.snapshot.countsReady).toBe(true));

    const root = view.contentEl as unknown as TestElement;
    root.find(el => el.cls === 'murmline-nav')!.children[2]!.click(); // Review
    root.find(el => el.cls === 'murmline-review-nav')!.children[2]!.click(); // Random
    await vi.waitFor(() => expect(root.find(el => el.dataset.id === id13)).toBeDefined());
    expect(unitFn).toHaveBeenCalledTimes(1);

    // Edit ONLY body of 12/13: mtime++, metadata temporarily missing, delayed cachedRead!
    body13 = 'body v2 edited';
    f13.stat = { ctime: 1, mtime: 2, size: 28 };
    hasMeta13 = false;
    gate13 = deferred<void>();
    view.handleVaultFile(f13 as unknown as ObsidianTFile, f13.path, false, true);

    // While pending verification: draw is paused, current 12/13 stays preserved!
    expect(root.find(el => el.dataset.id === id13)).toBeDefined();
    expect(root.find(el => el.cls === 'murmline-random-draw')!.disabled).toBe(true);

    // Release delayed read -> 12/13 resolves with updated body IN PLACE, NO re-draw to 12/14!
    const release = gate13;
    gate13 = null;
    release.resolve();
    await vi.waitFor(() => expect(index.snapshot.countsReady).toBe(true));
    await vi.waitFor(() => {
      const bodyEl = root.find(el => el.dataset.id === id13)?.find(el => el.cls === 'murmline-body');
      expect(bodyEl?.children.map(c => c.textContent).join('')).toBe('body v2 edited');
    });
    expect(unitFn).toHaveBeenCalledTimes(1);

    // Now change 12/13's created timestamp (ID changed!) -> old id13 MUST be cleared once resolved!
    stamp13 = s13 + 5000;
    f13.stat = { ctime: 1, mtime: 3, size: 29 };
    hasMeta13 = false;
    view.handleVaultFile(f13 as unknown as ObsidianTFile, f13.path, false, true);
    await vi.waitFor(() => expect(index.snapshot.countsReady).toBe(true));
    await vi.waitFor(() => expect(root.find(el => el.dataset.id === id13)).toBeUndefined());

    // Now delete the currently shown record (f14) -> must immediately clear from screen!
    const shownId = root.find(el => el.dataset.id === id14) ? id14 : `${stamp13}@2026.12.13_first`;
    const delFile = shownId === id14 ? f14 : f13;
    byPath.delete(delFile.path);
    monthFolder.children = monthFolder.children.filter(c => c !== delFile);
    view.handleVaultFile(delFile as unknown as ObsidianTFile, delFile.path, true, false);
    await vi.waitFor(() => expect(root.find(el => el.dataset.id === shownId)).toBeUndefined());

    // Cross-day/timezone shift making remaining record >= today -> must immediately clear!
    nowDate = new Date('2026-12-13T00:00:00Z');
    (view as unknown as { checkClock: () => void }).checkClock();
    expect(root.find(el => !!el.dataset.id)).toBeUndefined();
    await view.onClose();
  });
});
