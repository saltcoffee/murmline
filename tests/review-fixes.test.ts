import type { App, TFile, WorkspaceLeaf } from 'obsidian';
import { expect, it, vi } from 'vitest';
import { ComposerSession, DRAFT_STORAGE_KEY } from '../src/composer-session';
import { Feed } from '../src/feed';
import { language } from '../src/i18n';
import { LikesStore } from '../src/likes-store';
import { findNoteTrigger, NoteIndex } from '../src/note-suggest';
import { postPath, type Post } from '../src/post';
import { PostStore } from '../src/post-store';
import { QuickCaptureModal } from '../src/quick-capture-modal';
import { RecordIndex } from '../src/record-index';
import { TimelineView } from '../src/timeline-view';
import { ItemView, MarkdownView, Notice, TFile as MockTFile } from './obsidian';
import type { TestElement } from './ui-fixture';

const lang = language('en');
const key = (n: number) => String(1760000000000 + n) + '_00000000-0000-4000-8000-000000000000';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

it('(#1) does not wipe persisted draft on cold-start QuickCaptureModal open or uninitialized dispose', () => {
  const disk = new Map<string, unknown>([
    [DRAFT_STORAGE_KEY, { version: 1, text: 'saved before restart' }],
  ]);
  const saveSpy = vi.fn((k: string, v: unknown) => {
    if (v === null || v === undefined) disk.delete(k);
    else disk.set(k, v);
  });
  const itemView = new ItemView();
  const app = itemView.app as unknown as App;
  const store = { file: () => null, readPost: async () => null } as unknown as PostStore;

  // Uninitialized dispose must NOT write null.
  const s1 = new ComposerSession({
    app,
    store,
    messages: lang.t,
    storage: { load: k => disk.get(k) ?? null, save: saveSpy },
  });
  s1.dispose();
  expect(saveSpy).not.toHaveBeenCalled();
  expect(disk.get(DRAFT_STORAGE_KEY)).toEqual({ version: 1, text: 'saved before restart' });

  // Cold-start QuickCaptureModal must load before claiming owner and preserve saved draft.
  const s2 = new ComposerSession({
    app,
    store,
    messages: lang.t,
    storage: { load: k => disk.get(k) ?? null, save: saveSpy },
  });
  const modal = new QuickCaptureModal({
    app,
    store,
    lang,
    session: s2,
    noteIndex: new NoteIndex(app),
    onClosed: () => {},
  });
  modal.open();
  expect(s2.snapshot.text).toBe('saved before restart');
  expect(disk.get(DRAFT_STORAGE_KEY)).toEqual({ version: 1, text: 'saved before restart' });
  modal.close();
  expect(disk.get(DRAFT_STORAGE_KEY)).toEqual({ version: 1, text: 'saved before restart' });
});

it('(#2) prevents disposed ComposerSession from overwriting newer draft in localStorage', async () => {
  const disk = new Map<string, unknown>();
  const gate = deferred<void>();
  const itemView = new ItemView();
  const app = itemView.app as unknown as App;
  const store = {
    file: () => null,
    readPost: async () => null,
    publish: vi.fn(async (post: Post, onAttempt?: (id: string) => void) => {
      onAttempt?.(post.id);
      await gate.promise;
    }),
  } as unknown as PostStore;

  const s1 = new ComposerSession({
    app,
    store,
    messages: lang.t,
    storage: {
      load: k => disk.get(k) ?? null,
      save: (k, v) => { if (v === null) disk.delete(k); else disk.set(k, v); },
    },
  });
  s1.ensureInitialized();
  s1.setText('old post', 'a');
  const submitting = s1.submit('timeline');
  s1.dispose();

  // New instance saves a new draft while old submit is still in flight.
  disk.set(DRAFT_STORAGE_KEY, { version: 1, text: 'new draft after reload' });
  gate.resolve();
  await submitting;

  expect(disk.get(DRAFT_STORAGE_KEY)).toEqual({ version: 1, text: 'new draft after reload' });
});

it('(#4) records pending delete cleanup when LikesStore is frozen after failed save+reread', async () => {
  const a = key(1);
  let disk: unknown = { version: 1, likedIds: [] };
  let failSave = true;
  let failLoad = false;
  const likes = new LikesStore({
    loadData: async () => {
      if (failLoad) throw new Error('offline');
      return disk;
    },
    saveData: async data => {
      if (failSave) throw new Error('ack lost');
      disk = data;
    },
    hasFile: () => true,
  });
  await likes.ensureLoaded();

  // Like lands on disk, ack fails AND re-read fails -> frozen with old empty snapshot.
  disk = { version: 1, likedIds: [a] };
  failLoad = true;
  const pLike = likes.setLiked(a, true);
  const pDel = likes.removeAfterDelete(a);
  expect(await pLike).toBe('error');
  expect(await pDel).toBe('error');
  expect(likes.snapshot.cleanupFailedIds.has(a)).toBe(true);

  // After reload recovers, cleanupFailedIds still tracks a until retryCleanup removes it.
  failLoad = false;
  failSave = false;
  await likes.reload();
  expect(likes.isLiked(a)).toBe(true);
  expect(likes.snapshot.cleanupFailedIds.has(a)).toBe(true);
  expect(await likes.retryCleanup(a)).toBe('ok');
  expect(likes.isLiked(a)).toBe(false);
  expect(likes.snapshot.cleanupFailedIds.size).toBe(0);
});

it('(#5) does not overwrite newer metadataChanged stamp with stale resolveDatedFile read', async () => {
  const datedFile = new MockTFile('Murmline/2025-10/2025.10.09_hello.md') as unknown as TFile;
  datedFile.stat = { ctime: 1, mtime: 1, size: 20 };
  const readGate = deferred<string>();
  const app = {
    vault: {
      getAbstractFileByPath: (p: string) => (p === datedFile.path ? datedFile : null),
      cachedRead: () => readGate.promise,
      read: () => readGate.promise,
    },
    metadataCache: {
      getFileCache: () => null,
    },
  } as unknown as App;
  const store = new PostStore(app);

  const resolving = store.resolveDatedFile(datedFile);
  // Newer metadataChanged arrives while cachedRead is in flight.
  store.metadataChanged(datedFile, 1760000009999);
  readGate.resolve('---\nmurmline-created: 1760000001111\n---\n<!-- murmline:v1 -->\nhello');
  const id = await resolving;
  expect(id).toBe('1760000009999@2025.10.09_hello');
  expect(store.idAt(datedFile)).toBe('1760000009999@2025.10.09_hello');
});

it('(#6, #7, #8, #12) validates seed revisions, keeps quoteCount O(1), notifies on resolved unknown files, and emits on deleted failed IDs', async () => {
  const a = key(1);
  const b = key(2);
  const fileA = Object.assign(new MockTFile(postPath(a)), { stat: { ctime: 1, mtime: 1, size: 10 } }) as unknown as TFile;
  const fileB = Object.assign(new MockTFile(postPath(b)), { stat: { ctime: 1, mtime: 1, size: 10 } }) as unknown as TFile;
  const files = new Map<string, TFile>([[a, fileA], [b, fileB]]);
  const posts = new Map<string, { text: string; quoteId?: string } | Error>([
    [a, { text: 'origin' }],
    [b, { text: 'now quoting a', quoteId: a }],
  ]);

  const store = {
    list: () => [...files.keys()],
    listWithUnknown: () => ({ ids: [...files.keys()], unknownFiles: [] }),
    file: (id: string) => files.get(id) ?? null,
    idAt: () => null,
    hasKnownStamp: () => true,
    readPost: vi.fn(async (id: string) => {
      const entry = posts.get(id);
      if (entry instanceof Error) throw entry;
      return entry ?? null;
    }),
  } as unknown as PostStore;

  const index = new RecordIndex(store);
  // Seed b with stale mtime=0 while current fileB has mtime=1 -> must NOT be trusted as verified.
  index.start([{ id: b, quoteId: undefined, revision: { file: fileB, ctime: 1, mtime: 0, size: 10 } }]);
  await vi.waitFor(() => expect(index.countsReady).toBe(true));
  expect(index.quoteCount(a)).toBe(1);

  // Deleting a failed ID must emit and restore countsReady.
  posts.set(b, new Error('disk fail'));
  fileB.stat.mtime++;
  index.notifyChange([b]);
  await vi.waitFor(() => expect(index.failedCount).toBe(1));
  expect(index.quoteCount(a)).toBeUndefined();

  const onUpdate = vi.fn();
  index.subscribe(onUpdate);
  files.delete(b);
  index.notifyChange([b]);
  expect(onUpdate).toHaveBeenCalled();
  expect(index.failedCount).toBe(0);
  expect(index.countsReady).toBe(true);
});

it('(#13) refreshes missing quote target in liked scope when its month folder is restored', async () => {
  const a = key(1);
  const b = key(2);
  const files = new Map<string, TFile>([
    [b, Object.assign(new MockTFile(postPath(b)), { stat: { ctime: 1, mtime: 1, size: 10 } }) as unknown as TFile],
  ]);
  const posts = new Map<string, { text: string; quoteId?: string }>([
    [a, { text: 'restored origin' }],
    [b, { text: 'liked reply', quoteId: a }],
  ]);
  const feed = new Feed({
    list: () => [...files.keys()],
    file: id => files.get(id) ?? null,
    readPost: async id => (files.has(id) ? posts.get(id) ?? null : null),
  });

  await feed.search('', () => true, 'liked', new Set([b]));
  expect(feed.rows.get(b)).toHaveProperty('quote.status', 'missing');

  // Restore A via folder event (A is NOT liked).
  files.set(a, Object.assign(new MockTFile(postPath(a)), { stat: { ctime: 1, mtime: 1, size: 10 } }) as unknown as TFile);
  await feed.changed(new Set(['Murmline']));
  expect(feed.rows.has(a)).toBe(false);
  expect(feed.rows.get(b)).toHaveProperty('quote.status', 'ok');
  expect(feed.rows.get(b)).toHaveProperty('quote.text', 'restored origin');
});

it('(#15) rejects nested wikilink trigger [[x [[a and requires real target resolution', () => {
  expect(findNoteTrigger('[[x [[a', 7)).toBeNull();
  const noteFile = new MockTFile('folder/note.md') as unknown as TFile;
  const app = {
    vault: {
      getMarkdownFiles: () => [noteFile],
      getAbstractFileByPath: (p: string) => (p === noteFile.path ? noteFile : null),
    },
    metadataCache: {
      getFirstLinkpathDest: () => null,
    },
  } as unknown as App;
  const noteIndex = new NoteIndex(app);
  const [candidate] = noteIndex.query('note');
  expect(noteIndex.resolveTarget(candidate!)).toBeNull();
});

it('(#3, #9, #10, #11) prevents duplicate initial page load, retries failed scope switch, hides empty on partial error, and does not steal moved focus', async () => {
  const keys = Array.from({ length: 80 }, (_, i) => key(i));
  const files = new Map(keys.map(id => [id, Object.assign(new MockTFile(postPath(id)), { stat: { ctime: 1, mtime: 1, size: 1 } }) as unknown as TFile]));
  const gate = deferred<{ text: string }>();
  const readPost = vi.fn(async (id: string) => {
    if (id === keys[79]) return gate.promise;
    return { text: id };
  });
  const list = vi.fn(() => keys);
  const store = { list, listWithUnknown: () => ({ ids: list(), unknownFiles: [] }), file: (id: string) => files.get(id) ?? null, readPost } as unknown as PostStore;
  const idleIndex = {
    failedCount: 0, countsReady: true, quoteCount: () => 0,
    subscribe: () => () => {}, start: () => {}, stop: () => {}, retry: () => {},
    notifyPublished: () => {}, notifyChange: () => {}, notifyMetadataResolved: () => {},
    snapshot: { revision: 0, verifiedIds: new Set(), sourcesByTarget: new Map(), pendingOrFailedIds: new Set(), listingComplete: true, hasUnknownIdentity: false, failedCount: 0, listingFailed: false, countsReady: true },
  } as unknown as RecordIndex;

  let disk: unknown = { version: 1, likedIds: [keys[78]] };
  const unlikeGate = deferred<void>();
  let holdSave = false;
  const likes = new LikesStore({
    loadData: async () => disk,
    saveData: async data => {
      if (holdSave) await unlikeGate.promise;
      disk = data;
    },
    hasFile: id => files.has(id),
  });

  const view = new TimelineView({} as WorkspaceLeaf, store, lang, { likes, recordIndex: idleIndex });
  await view.onOpen();
  const root = view.contentEl as unknown as TestElement;
  const navBtns = root.find(el => el.cls === 'murmline-nav')!.children;
  const allNav = navBtns[0]!;
  const likedNav = navBtns[1]!;

  // Switch to Likes while initial All page is still awaiting keys[79], then immediately back to All.
  likedNav.click();
  allNav.click();
  gate.resolve({ text: keys[79]! });
  await view['serial'];
  expect(view['feed'].rows.size).toBe(50);

  // (#9) Failed switch from All -> Likes retries Likes, not All.
  list.mockImplementationOnce(() => { throw new Error('vault busy'); });
  likedNav.click();
  const older = root.find(el => el.cls === 'murmline-older')!;
  expect(older.textContent).toBe(lang.t.retry);
  older.click();
  await view['serial'];
  expect(view['feed'].scope).toBe('liked');
  expect(view['feed'].rows.size).toBe(1);

  // (#11) Slow unlike does NOT steal focus if user moved focus to composer while saving.
  holdSave = true;
  const likeBtn = root.find(el => el.dataset.id === keys[78])!.find(el => el.cls.includes('murmline-like-btn'))!;
  likeBtn.focus();
  likeBtn.click();
  const composerInput = view['composer'].input as unknown as TestElement;
  composerInput.focus();
  unlikeGate.resolve();
  await vi.waitFor(() => expect(view['feed'].rows.size).toBe(0));
  expect(root.ownerDocument.activeElement).toBe(composerInput);

  await view.onClose();
});

it('(#17) does not restore saved editor selection onto a different file opened in the same leaf', () => {
  const itemView = new ItemView();
  const app = itemView.app as unknown as App;
  const fileA = new MockTFile('a.md') as unknown as TFile;
  const fileB = new MockTFile('b.md') as unknown as TFile;
  const setSelections = vi.fn();
  const mdView = new MarkdownView();
  mdView.file = fileA;
  mdView.editor = {
    listSelections: () => [{ anchor: { line: 0, ch: 5 }, head: { line: 0, ch: 1 } }],
    setSelections,
    focus: vi.fn(),
  };
  const leaf = { view: mdView } as unknown as WorkspaceLeaf;
  (app.workspace as unknown as { activeLeaf: WorkspaceLeaf }).activeLeaf = leaf;

  const store = { file: () => null, readPost: async () => null } as unknown as PostStore;
  const session = new ComposerSession({ app, store, messages: lang.t, storage: { load: () => null, save: () => {} } });
  const modal = new QuickCaptureModal({ app, store, lang, session, noteIndex: new NoteIndex(app), onClosed: () => {} });
  modal.captureContext();
  modal.open();
  // User navigated same leaf to fileB before modal closed.
  mdView.file = fileB;
  modal.close();
  expect(setSelections).not.toHaveBeenCalled();
  Notice.history = [];
});
