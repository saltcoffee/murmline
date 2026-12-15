import type { TFile, WorkspaceLeaf } from 'obsidian';
import { afterEach, expect, it, vi } from 'vitest';
import { DeleteModal } from '../src/delete-modal';
import { language } from '../src/i18n';
import { LikesStore } from '../src/likes-store';
import { NoteIndex } from '../src/note-suggest';
import { PostError, type PostStore } from '../src/post-store';
import { postPath, ROOT, type Post } from '../src/post';
import { QuickCaptureModal } from '../src/quick-capture-modal';
import { RecordIndex } from '../src/record-index';
import { TimelineView } from '../src/timeline-view';
import { ComposerSession } from '../src/composer-session';
import { Notice, Scope, TFile as MockTFile } from './obsidian';
import { TestElement } from './ui-fixture';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

const key = (time: number) => time + '_00000000-0000-4000-8000-000000000000';
const start = Date.parse('2026-11-17T16:05:00Z');
const lang = language('en');
afterEach(() => vi.unstubAllEnvs());

it('allows dismissal during the final read, before deletion starts', async () => {
  const preflight = deferred<void>();
  const trash = vi.fn();
  const target = {} as TFile;
  const store = {
    file: () => target, readPost: async () => ({ text: 'test' }),
    remove: async (_post: unknown, _file: TFile, current: () => boolean, commit: () => void) => {
      await preflight.promise;
      if (!current()) return 'stale';
      commit();
      trash();
      return 'deleted';
    },
  };
  const finished = vi.fn();
  const modal = new DeleteModal(store as unknown as PostStore, lang, {id: key(start), text: 'test'}, target, finished);
  modal.onOpen();
  const root = modal.contentEl as unknown as TestElement;
  const confirm = root.find(el => el.textContent === lang.t.remove)!;
  await vi.waitFor(() => expect(confirm.disabled).toBe(false));
  confirm.click();
  root.find(el => el.textContent === lang.t.cancel)!.click();
  preflight.resolve();
  await preflight.promise;
  expect(trash).not.toHaveBeenCalled();
  expect(finished).toHaveBeenCalledExactlyOnceWith(false);
});

it.each(['success', 'failure'])('locks dismissal while trash is pending, then handles %s', async outcome => {
  const write = deferred<void>();
  const target = {} as TFile;
  const store = {
    file: () => target, readPost: async () => ({ text: 'test' }),
    remove: vi.fn(async (_post, _file, _current, commit) => {
      commit();
      await write.promise;
      return 'deleted';
    }),
  };
  const finished = vi.fn();
  const modal = new DeleteModal(store as unknown as PostStore, lang, {id: key(start), text: 'test'}, target, finished);
  modal.onOpen();
  const root = modal.contentEl as unknown as TestElement;
  const cancel = root.find(el => el.textContent === lang.t.cancel)!;
  const confirm = root.find(el => el.textContent === lang.t.remove)!;
  await vi.waitFor(() => expect(confirm.disabled).toBe(false));
  confirm.click();
  expect(cancel.disabled).toBe(true);
  expect(root.find(el => el.textContent === lang.t.deleting)).toBeDefined();
  cancel.click();
  modal.close(); // Esc, backdrop and close button all request close.
  expect(finished).not.toHaveBeenCalled();
  if (outcome === 'success') {
    write.resolve();
    await vi.waitFor(() => expect(finished).toHaveBeenCalledWith(true));
  } else {
    write.reject(new Error('Disk unavailable'));
    await vi.waitFor(() => expect(cancel.disabled).toBe(false));
    expect(confirm.disabled).toBe(false);
    cancel.click();
    expect(finished).toHaveBeenCalledWith(false);
  }
  expect(finished).toHaveBeenCalledTimes(1);
});

it('dismisses the delete dialog when the final preflight finds an invalid post', async () => {
  const target = {} as TFile;
  const id = key(start);
  const preflight = deferred<never>();
  const store = {
    file: () => target,
    readPost: async () => ({ text: 'test' }),
    remove: () => preflight.promise,
  };
  const finished = vi.fn();
  const modal = new DeleteModal(store as unknown as PostStore, lang, { id, text: 'test' }, target, finished);
  modal.onOpen();
  const confirm = modal['confirm'] as unknown as TestElement;
  await vi.waitFor(() => expect(confirm.disabled).toBe(false));

  const submitting = modal['submit']();
  preflight.reject(new PostError('invalid', postPath(id)));
  await submitting;

  expect(finished).toHaveBeenCalledExactlyOnceWith(false);
});

async function timeline(size: number) {
  const keys = Array.from({length: size}, (_, i) => key(start + i));
  const files = new Map(keys.map(id => [id, Object.assign(new MockTFile(postPath(id)), { stat: { ctime: 1, mtime: 1, size: 1 } })]));
  const store = { list: () => keys, file: (id: string) => files.get(id) ?? null, readPost: vi.fn(async (id: string) => ({ text: id })) };
  const idleIndex = {
    failedCount: 0,
    countsReady: true,
    snapshot: { revision: 0, verifiedIds: new Set<string>(), sourcesByTarget: new Map(), pendingOrFailedIds: new Set<string>(), listingComplete: true, hasUnknownIdentity: false, failedCount: 0, listingFailed: false, countsReady: true },
    quoteCount: () => 0,
    subscribe: () => () => {},
    start: () => {},
    stop: () => {},
    retry: () => {},
    notifyPublished: () => {},
    notifyChange: () => {},
    notifyMetadataResolved: () => {},
  } as unknown as RecordIndex;
  const view = new TimelineView({} as WorkspaceLeaf, store as unknown as PostStore, lang, { recordIndex: idleIndex });
  await view.onOpen();
  const root = view.contentEl as unknown as TestElement;
  const readyKey = keys.at(-1)!;
  await vi.waitFor(() => expect(root.find(el => el.dataset.id === readyKey)).toBeDefined());
  return { view, root, store, keys, older: root.find(el => el.cls === 'murmline-older')! };
}

it('keeps input hints and accessible names without host hover tooltips', async () => {
  const { root } = await timeline(1);
  for (const hint of [lang.t.placeholder, lang.t.searchPlaceholder]) {
    const field = root.find(el => el.attributes.get('placeholder') === hint)!;
    const id = field.attributes.get('id');
    expect(id).toBeTruthy();
    expect(root.find(el => el.attributes.get('for') === id)?.textContent).toBeTruthy();
    expect(field.attributes.has('aria-label')).toBe(false);
    expect(field.attributes.has('title')).toBe(false);
  }
});

it.each([51, 101])('keeps keyboard focus through pagination with %i posts', async size => {
  const {root, store, keys, older} = await timeline(size);
  const gate = deferred<{ text: string }>();
  store.readPost.mockImplementationOnce(() => gate.promise);
  older.focus();
  older.click();
  older.click();
  expect(older.hidden).toBe(false);
  expect(older.attributes.get('aria-disabled')).toBe('true');
  expect(root.ownerDocument.activeElement).toBe(older);
  const next = keys[size - 51]!;
  gate.resolve({ text: next });
  await vi.waitFor(() => {
    const action = root.find(el => el.dataset.id === next)?.find(el => el.cls.includes('murmline-action'));
    expect(action).toBeDefined();
    expect(root.ownerDocument.activeElement).toBe(action);
  });
  expect(older.hidden).toBe(size === 51);
  expect(store.readPost).toHaveBeenCalledTimes(Math.min(size, 100));
});

it('preserves focus moved elsewhere during a keyboard page read', async () => {
  const {root, store, keys, older} = await timeline(51);
  const gate = deferred<{ text: string }>();
  store.readPost.mockImplementationOnce(() => gate.promise);
  older.focus();
  older.click();
  const other = root.find(el => el.attributes.has('placeholder'))!;
  other.focus();
  gate.resolve({ text: keys[0]! });
  await vi.waitFor(() => expect(older.hidden).toBe(true));
  expect(root.ownerDocument.activeElement).toBe(other);
});

it('refreshes the visible time and accessible action name on the same cached row', async () => {
  vi.stubEnv('TZ', 'UTC');
  const {view, root} = await timeline(1);
  const action = root.find(el => el.cls.includes('murmline-action'))!;
  for (const [zone, time] of [['Asia/Shanghai', '00:05'], ['UTC', '16:05']] as const) {
    vi.stubEnv('TZ', zone);
    view['checkClock']();
    expect(action.attributes.get('aria-label')).toBe('More · ' + time);
    expect(root.find(el => el.textContent === time)).toBeDefined();
  }
});

it('renders quote cards and clickable tags, and lazily reveals the search bar', async () => {
  const a = key(start);
  const b = key(start + 1);
  const data: Record<string, { text: string; quoteId?: string }> = {
    [a]: { text: '原想法' },
    [b]: { text: '回复 #标签', quoteId: a },
  };
  const store = { list: () => [a, b], file: () => ({ stat: { mtime: 1, size: 1 } }), readPost: vi.fn(async (id: string) => data[id] ?? null) };
  const view = new TimelineView({} as WorkspaceLeaf, store as unknown as PostStore, lang);
  await view.onOpen();
  const root = view.contentEl as unknown as TestElement;
  await vi.waitFor(() => expect(root.find(el => el.cls === 'murmline-quote')).toBeDefined());
  const quoteText = root.find(el => el.cls === 'murmline-quote-text');
  expect(quoteText?.textContent).toBe('原想法');
  const tag = root.find(el => el.cls === 'murmline-tag');
  expect(tag?.textContent).toBe('#标签');
  const search = root.find(el => el.cls === 'murmline-search')!;
  expect(search.hidden).toBe(false);
});

it('cancels a pending debounce when a filter is applied immediately (P1)', async () => {
  const { view } = await timeline(2);
  const v = view as unknown as {
    searchInput: TestElement; searchTimer?: number;
    scheduleSearch: (immediate: boolean) => void; applyFilter: (scope: 'all' | 'liked', value: string) => void;
  };
  v.searchInput.value = 'alpha';
  v.scheduleSearch(false);
  expect(v.searchTimer).toBeDefined();
  v.applyFilter('all', '');
  expect(v.searchTimer).toBeUndefined();
});

it('recovers a missing quote preview when the target returns (P2)', async () => {
  const a = key(start);
  const store = {
    list: () => [a],
    file: (id: string) => id === a ? ({ stat: { ctime: 1, mtime: 1, size: 1 } } as TFile) : null,
    readPost: vi.fn(async (id: string) => id === a ? { text: '原想法' } : null),
  };
  const view = new TimelineView({} as WorkspaceLeaf, store as unknown as PostStore, lang);
  await view.onOpen();
  view['startQuote']({ id: a, text: '原想法' });
  view['session'].quoteTargetChanged(postPath(a), true);
  expect(view['session'].snapshot.quote?.status).toBe('missing');
  view['session'].quoteTargetChanged(postPath(a), false);
  await vi.waitFor(() => expect(view['session'].snapshot.quote?.status).toBe('ok'));
});

it('discards a queued timeline page when a search starts before it runs', async () => {
  const { view, older } = await timeline(160);
  older.click();
  view['applyFilter']('all', '00000000');
  await view['serial'];
  expect(view['feed'].rows.size).toBe(50);
  expect(view['feed'].more).toBe(true);
});

it('clears a recovered vault error and preserves a separate search error', async () => {
  const { view, store, keys, older } = await timeline(1);
  const list = vi.spyOn(store, 'list');
  list.mockImplementationOnce(() => { throw new PostError('occupied', ROOT); });
  view['change'](ROOT, null);
  await view['serial'];
  expect(view['status'].textContent).toContain(lang.t.occupied);
  expect(older.textContent).toBe(lang.t.retry);

  const newId = key(start + 1);
  keys.push(newId);
  view['change'](ROOT, null);
  await view['serial'];
  expect(view['feed'].rows.has(newId)).toBe(true);
  expect(view['status'].textContent).toBe('');
  expect(older.hidden).toBe(true);

  list.mockImplementationOnce(() => { throw new Error('Search unavailable'); });
  view['searchInput'].value = 'test';
  view['applyFilter']('all', 'test');
  view['change'](ROOT, null);
  await view['serial'];
  expect(view['status'].textContent).toBe(lang.t.loadError);
  expect(older.textContent).toBe(lang.t.retry);
});

it('keeps the same pending draft when quote actions are attempted while publishing', async () => {
  const { view, store, keys, root } = await timeline(2);
  const write = deferred<void>();
  const publish = vi.fn<(post: Post) => Promise<void>>().mockResolvedValue(undefined)
    .mockImplementationOnce(() => write.promise);
  Object.assign(store, { publish });
  const original = { id: keys[0]!, text: 'first' };
  view['startQuote'](original);
  view['composer'].input.value = 'reply';
  view['session'].setText('reply', 'test');

  const publishing = view['composer'].submit();
  const firstDraft = publish.mock.calls[0]![0];
  const cancel = root.find(el => el.cls.includes('murmline-quote-cancel'))!;
  expect(cancel.disabled).toBe(true);
  cancel.click();
  view['session'].clearQuote();
  view['startQuote']({ id: keys[1]!, text: 'second' });
  expect(view['session'].snapshot.quote?.id).toBe(original.id);
  write.reject(new Error('Lost acknowledgement'));
  await publishing;

  expect(cancel.disabled).toBe(false);
  expect(view['session'].snapshot.pendingId).toBe(firstDraft.id);
  await view['composer'].submit();
  expect(publish.mock.calls[1]![0].id).toBe(firstDraft.id);
  expect(publish.mock.calls[1]![0].quoteId).toBe(original.id);
  await view['serial'];
});

it('keeps the newest draft preview through out-of-order reads, invalid markers and moves', async () => {
  const { view, store, keys } = await timeline(1);
  const id = keys[0]!;
  Object.assign(store, { file: () => ({}) });
  view['startQuote']({ id, text: 'original' });
  const slow = deferred<{ text: string }>();
  store.readPost.mockImplementationOnce(() => slow.promise).mockResolvedValueOnce({ text: 'latest' });
  view['session'].quoteTargetChanged(postPath(id), false);
  view['session'].quoteTargetChanged(postPath(id), false);
  await vi.waitFor(() => expect(view['session'].snapshot.quote?.text).toBe('latest'));
  slow.resolve({ text: 'older' });
  await slow.promise;
  expect(view['session'].snapshot.quote?.text).toBe('latest');

  store.readPost.mockRejectedValueOnce(new PostError('invalid', postPath(id)));
  view['session'].quoteTargetChanged(postPath(id), false);
  await vi.waitFor(() => expect(view['session'].snapshot.quote?.status).toBe('missing'));
  const moved = deferred<{ text: string }>();
  store.readPost.mockImplementationOnce(() => moved.promise);
  view['session'].quoteTargetChanged(postPath(id), false);
  view['session'].quoteTargetChanged(postPath(id), true);
  moved.resolve({ text: 'restored too late' });
  await moved.promise;
  expect(view['session'].snapshot.quote?.status).toBe('missing');
});

it('stacks quote preview label and text inside a dedicated body wrapper', async () => {
  const { view, root, keys } = await timeline(1);
  view['startQuote']({ id: keys[0]!, text: 'preview text' });
  const bar = root.find(el => el.cls === 'murmline-quote-bar')!;
  const body = bar.children.find(el => el.cls === 'murmline-quote-bar-body');
  expect(body).toBeDefined();
  expect(body?.find(el => el.cls === 'murmline-quote-bar-label')).toBeDefined();
  expect(body?.find(el => el.cls === 'murmline-quote-bar-text')?.textContent).toBe('preview text');
  expect(bar.children.some(el => el.cls.includes('murmline-quote-cancel'))).toBe(true);
});

it('hides the earlier button while initial search is loading and preserves search page on retry', async () => {
  const { view, root, store, older } = await timeline(120);
  const gate = deferred<{ text: string }>();
  store.readPost.mockImplementationOnce(() => gate.promise);
  const v = view as unknown as {
    searchInput: TestElement;
    applyFilter: (scope: 'all' | 'liked', value: string) => void;
    olderAction: (keyboard: boolean) => void;
    pageError: string;
    render: () => void;
  };
  v.searchInput.value = '00000000';
  v.applyFilter('all', '00000000');
  expect(older.hidden).toBe(true);
  older.click();
  gate.resolve({ text: '00000000' });
  await view['serial'];
  expect(view['feed'].rows.size).toBe(50);
  expect(older.hidden).toBe(false);

  // When a page error occurs during active search, retry advances the page rather than resetting to page 1.
  v.pageError = lang.t.loadError;
  v.render();
  v.olderAction(false);
  await view['serial'];
  expect(view['feed'].rows.size).toBe(100);

  // When a search has 0 results and a page error, do not show the contradictory "No matching thoughts." status.
  v.searchInput.value = 'absent';
  v.applyFilter('all', 'absent');
  await view['serial'];
  expect(view['feed'].rows.size).toBe(0);
  const searchStatus = root.find(el => el.cls === 'murmline-search-status')!;
  expect(searchStatus.textContent).toBe(lang.t.noResults);
  v.pageError = lang.t.loadError;
  v.render();
  expect(searchStatus.textContent).toBe('');

  // When switching from an active search to a new query fails in begin(), retry runs the new query.
  const list = vi.spyOn(store, 'list');
  list.mockImplementationOnce(() => { throw new Error('Unavailable'); });
  v.searchInput.value = '00000000';
  v.applyFilter('all', '00000000');
  expect(view['feed'].searching).toBe(true);
  expect(view['feed'].rows.size).toBe(0);
  v.olderAction(false);
  await view['serial'];
  expect(view['feed'].rows.size).toBe(50);
});

it('hides the earlier button when search starts during timeline paging', async () => {
  const { view, store, older } = await timeline(120);
  const gate = deferred<{ text: string }>();
  store.readPost.mockImplementationOnce(() => gate.promise);
  older.click();
  await vi.waitFor(() => expect(store.readPost).toHaveBeenCalledTimes(51));
  expect(older.hidden).toBe(false);

  view['searchInput'].value = '00000000';
  view['applyFilter']('all', '00000000');
  const hiddenDuringPaging = older.hidden;
  gate.resolve({ text: '00000000' });
  await view['serial'];

  expect(hiddenDuringPaging).toBe(true);
  expect(view['feed'].rows.size).toBe(50);
  expect(older.hidden).toBe(false);
});

it('immediately restores a complete timeline when clearing a paginating search', async () => {
  const { view, store, older } = await timeline(80);
  older.click(1);
  await view['serial'];
  view['searchInput'].value = '00000000';
  view['applyFilter']('all', '00000000');
  await view['serial'];
  const read = deferred<{ text: string }>();
  store.readPost.mockClear();
  store.readPost.mockImplementationOnce(() => read.promise);
  older.click(1);
  await vi.waitFor(() => expect(store.readPost).toHaveBeenCalledTimes(1));

  (view['searchClear'] as unknown as TestElement).click();
  const state = { rows: view['feed'].rows.size, status: view['status'].textContent, hidden: older.hidden };
  read.resolve({ text: '00000000' });
  await view['serial'];

  expect(state).toEqual({ rows: 80, status: '', hidden: true });
});

it('keeps a newer page pending when paging from the timeline again after a search', async () => {
  const { view, store, keys, older } = await timeline(120);
  const previous = deferred<{ text: string }>();
  const current = deferred<{ text: string }>();
  const nextId = keys[19]!;
  store.readPost.mockImplementation(async id => id === nextId ? current.promise : { text: id });
  store.readPost.mockImplementationOnce(() => previous.promise);
  older.click(1);
  await vi.waitFor(() => expect(store.readPost).toHaveBeenCalledTimes(51));
  view['searchInput'].value = '00000000';
  view['applyFilter']('all', '00000000');
  (view['searchClear'] as unknown as TestElement).click();
  const state = { status: view['status'].textContent, hidden: older.hidden, label: older.textContent };
  older.click(1);
  previous.resolve({ text: keys[69]! });
  expect(state).toEqual({ status: '', hidden: false, label: lang.t.earlier });
  await vi.waitFor(() => expect(store.readPost).toHaveBeenCalledWith(nextId));
  expect(older.attributes.get('aria-disabled')).toBe('true');
  expect(older.textContent).toBe(lang.t.loading);
  current.resolve({ text: nextId });
  await view['serial'];
  expect(view['feed'].rows.size).toBe(120);
  expect(older.hidden).toBe(true);
});

it('refreshes quote card timestamps when the clock changes, toggles tags case-insensitively, and resets composing on focusout', async () => {
  vi.stubEnv('TZ', 'UTC');
  const a = key(start);
  const b = key(start + 1);
  const data: Record<string, { text: string; quoteId?: string }> = {
    [a]: { text: 'origin #Todo' },
    [b]: { text: 'reply #todo', quoteId: a },
  };
  const store = { list: () => [a, b], file: () => ({ stat: { mtime: 1, size: 1 } }), readPost: vi.fn(async (id: string) => data[id] ?? null) };
  const view = new TimelineView({} as WorkspaceLeaf, store as unknown as PostStore, lang);
  await view.onOpen();
  const root = view.contentEl as unknown as TestElement;
  await vi.waitFor(() => expect(root.find(el => el.cls === 'murmline-quote-meta')).toBeDefined());
  const quoteMeta = root.find(el => el.cls === 'murmline-quote-meta')!;
  expect(quoteMeta.textContent).toContain('16:05');

  vi.stubEnv('TZ', 'Asia/Shanghai');
  view['checkClock']();
  expect(quoteMeta.textContent).toContain('00:05');

  // An active text selection blocks pointer clicks but allows keyboard activation.
  const win = root.ownerDocument.defaultView as unknown as {
    getSelection?: () => { isCollapsed: boolean; toString: () => string; anchorNode: unknown; focusNode: unknown };
  };
  const card = root.find(el => el.cls === 'murmline-quote')!;
  const reveal = vi.spyOn(view['list'], 'reveal').mockReturnValue(true);
  win.getSelection = () => ({ isCollapsed: false, toString: () => 'origin', anchorNode: card, focusNode: card });
  card.click(1);
  expect(reveal).not.toHaveBeenCalled();
  card.click(0);
  expect(reveal).toHaveBeenCalledExactlyOnceWith(a);
  reveal.mockRestore();

  const tag = root.find(el => el.cls === 'murmline-tag')!;
  win.getSelection = () => ({ isCollapsed: false, toString: () => '#todo', anchorNode: tag, focusNode: tag });
  tag.click(1);
  expect(view['searchInput'].value).toBe('');
  tag.click(0);
  expect(view['searchInput'].value).toBe('#todo');
  win.getSelection = undefined;
  view['toggleTag']('#Todo');
  expect(view['searchInput'].value).toBe('');

  // Clear stuck composing state on focusout.
  const composerEl = root.find(el => el.cls === 'murmline-composer')!;
  composerEl.dispatch('compositionstart');
  expect(view['composer'].isComposing).toBe(true);
  composerEl.dispatch('focusout');
  expect(view['composer'].isComposing).toBe(false);

  // Repeated reveal cancels the previous highlight timer instead of leaking/racing.
  const cleared: number[] = [];
  let nextTimer = 10;
  root.ownerDocument.defaultView.setTimeout = () => ++nextTimer;
  root.ownerDocument.defaultView.clearTimeout = (id?: number) => { if (id !== undefined) cleared.push(id); };
  view['list'].reveal(a);
  view['list'].reveal(a);
  expect(cleared).toEqual([11]);
  await view.onClose();
  expect(cleared).toEqual([11, 12]);
});

it('completes tags across composer and search with keyboard, IME, and cache invalidation (A25-A29)', async () => {
  const keys = Array.from({ length: 55 }, (_, i) => key(start + i));
  const files = new Map(keys.map(id => [id, new MockTFile(postPath(id))]));
  const posts = new Map<string, { text: string }>();
  for (let i = 0; i < 5; i++) posts.set(keys[54 - i]!, { text: '笔记 #读书' });
  for (let i = 5; i < 7; i++) posts.set(keys[54 - i]!, { text: '摘抄 #读书/摘录' });
  posts.set(keys[54 - 7]!, { text: '散步 #日常' });
  // Unloaded valid post (>50) and invalid post (no Murmline marker) both indexed in metadataCache.
  const oldId = keys[0]!;
  const invalidId = keys[1]!;
  posts.set(oldId, { text: '旧笔记 #历史标签' });
  const store = {
    list: vi.fn(() => keys),
    file: (id: string) => files.get(id) ?? null,
    readPost: vi.fn(async (id: string) => {
      if (id === invalidId) return null;
      return posts.get(id) ?? { text: '普通内容' };
    }),
    publish: vi.fn(async (post: Post) => {
      keys.push(post.id);
      files.set(post.id, new MockTFile(postPath(post.id)));
      posts.set(post.id, { text: post.text });
    }),
  };
  const view = new TimelineView({} as WorkspaceLeaf, store as unknown as PostStore, lang);
  const app = view.app as unknown as {
    metadataCache: {
      listeners: Map<string, Array<(...args: unknown[]) => void>>;
      getFileCache: (file: TFile) => { tags?: Array<{ tag: string }> } | null;
    };
  };
  app.metadataCache.getFileCache = (file: TFile) => {
    if (file === files.get(oldId)) return { tags: [{ tag: '#历史标签' }] };
    if (file === files.get(invalidId)) return { tags: [{ tag: '#ghost' }] };
    return null;
  };

  await view.onOpen();
  const root = view.contentEl as unknown as TestElement;
  await vi.waitFor(() => expect(root.find(el => el.dataset.id === keys[54])).toBeDefined());

  const composer = root.find(el => el.cls === 'murmline-composer')!;
  const input = view['composer'].input as unknown as TestElement;
  const suggest = composer.find(el => el.cls === 'murmline-suggest')!;

  // Typing '#' opens ranked suggestions; valid unread posts appear after lazy validation, invalid ones (#ghost) never do.
  input.focus();
  input.value = '今晚 #';
  input.dispatch('input');
  expect(suggest.hidden).toBe(false);
  await vi.waitFor(() => expect(
    suggest.children.map(el => el.find(c => c.cls === 'murmline-suggest-tag')?.textContent),
  ).toEqual(['#读书', '#读书/摘录', '#日常', '#历史标签']));
  expect(suggest.children.some(el => el.find(c => c.cls === 'murmline-suggest-tag')?.textContent === '#ghost')).toBe(false);

  // ArrowDown + Enter selects second item and pads a trailing space.
  input.dispatch('keydown', { key: 'ArrowDown' });
  expect(suggest.children[1]?.classList.contains('is-active')).toBe(true);
  input.dispatch('keydown', { key: 'Enter' });
  expect(input.value).toBe('今晚 #读书/摘录 ');
  expect(suggest.hidden).toBe(true);
  expect(composer.find(el => el.cls === 'murmline-count')?.textContent).toBe('10 / 140');

  // Deleting '#' hides the popover; unmatched prefix also hides it.
  input.value = '今晚 ';
  input.dispatch('input');
  expect(suggest.hidden).toBe(true);
  input.value = '#不存在';
  input.dispatch('input');
  expect(suggest.hidden).toBe(true);

  // IME composition suppresses Enter/Escape on suggest and refreshes on compositionend.
  input.value = '#';
  input.dispatch('input');
  expect(suggest.hidden).toBe(false);
  composer.dispatch('compositionstart');
  expect(suggest.hidden).toBe(true);
  input.value = '#夜';
  input.dispatch('input');
  expect(suggest.hidden).toBe(true);
  const enterWhileComposing = input.dispatch('keydown', { key: 'Enter' });
  expect(enterWhileComposing.defaultPrevented).toBe(false);

  // Publish new tag #夜跑 and verify immediate availability in both composer and search.
  input.value = '去跑步 #夜跑';
  composer.dispatch('compositionend');
  await view['composer'].submit();
  await view['serial'];
  input.value = '#夜';
  input.dispatch('input');
  expect(suggest.hidden).toBe(false);
  expect(suggest.children[0]?.find(c => c.cls === 'murmline-suggest-tag')?.textContent).toBe('#夜跑');

  // Search box suggest: Esc closes suggest first, second Esc clears search; Enter runs search immediately.
  const searchBar = root.find(el => el.cls === 'murmline-search')!;
  const searchInput = view['searchInput'] as unknown as TestElement;
  const searchSuggest = searchBar.find(el => el.cls === 'murmline-suggest')!;
  searchInput.focus();
  searchInput.value = '#夜';
  searchInput.dispatch('input');
  expect(searchSuggest.hidden).toBe(false);

  const scope = view.scope as unknown as Scope;
  const escapeScope = scope.handlers.find(h => h.key === 'Escape')!.callback;
  escapeScope({ target: searchInput, isComposing: false, stopPropagation() {} });
  expect(searchSuggest.hidden).toBe(true);
  expect(searchInput.value).toBe('#夜');

  searchInput.dispatch('input');
  expect(searchSuggest.hidden).toBe(false);
  searchInput.dispatch('keydown', { key: 'Enter' });
  await view['serial'];
  expect(searchInput.value).toBe('#夜跑 ');
  expect(view['feed'].searching).toBe(true);
  expect(view['feed'].rows.size).toBe(1);

  escapeScope({ target: searchInput, isComposing: false, stopPropagation() {} });
  expect(searchInput.value).toBe('');
  expect(view['feed'].searching).toBe(false);

  // Modifier keyup after Escape does not reopen a dismissed suggest popup, and event.isComposing is respected.
  input.value = '#读';
  input.dispatch('input');
  expect(suggest.hidden).toBe(false);
  expect(input.dispatch('keydown', { key: 'Enter', isComposing: true }).defaultPrevented).toBe(false);
  expect(suggest.hidden).toBe(false);
  input.dispatch('keydown', { key: 'Escape' });
  expect(suggest.hidden).toBe(true);
  input.dispatch('keyup', { key: 'Meta' });
  input.dispatch('keyup', { key: 'Shift' });
  expect(suggest.hidden).toBe(true);

  // Selecting all text (Mod+A) while suggest is open invalidates completion and passes Enter through.
  input.focus();
  input.value = '今晚 #读';
  input.dispatch('input');
  expect(suggest.hidden).toBe(false);
  input.setSelectionRange(0, input.value.length);
  const enterWithSelection = input.dispatch('keydown', { key: 'Enter' });
  expect(enterWithSelection.defaultPrevented).toBe(false);
  expect(suggest.hidden).toBe(true);
  expect(input.value).toBe('今晚 #读');

  // store.list error degrades safely to loaded rows and stays dirty so the next query recovers automatically.
  const oldFile = files.get(oldId)!;
  oldFile.stat.mtime += 1;
  posts.set(oldId, { text: '更新旧笔记 #新缓存标签' });
  app.metadataCache.getFileCache = (file: TFile) =>
    file === oldFile ? { tags: [{ tag: '#新缓存标签' }] } : null;
  store.list.mockImplementationOnce(() => { throw new PostError('occupied', ROOT); });
  for (const cb of app.metadataCache.listeners.get('resolved') ?? []) cb();
  input.focus();
  input.value = '#';
  input.dispatch('input');
  expect(suggest.hidden).toBe(false);
  expect(suggest.children[0]?.find(c => c.cls === 'murmline-suggest-tag')?.textContent).toBe('#读书');

  // Next query retries store.list() automatically and lazily validates the updated unread file.
  input.value = '#新缓存';
  input.dispatch('input');
  await vi.waitFor(() => {
    expect(suggest.hidden).toBe(false);
    expect(suggest.children[0]?.find(c => c.cls === 'murmline-suggest-tag')?.textContent).toBe('#新缓存标签');
  });

  // Immediately after publish(), the new tag is available in both composer and search even before flush reads it back.
  const gate = deferred<{ text: string }>();
  store.readPost.mockImplementationOnce(() => gate.promise);
  input.value = '夜深 #晚安';
  view['session'].setText('夜深 #晚安', 'test');
  await view['composer'].submit();
  input.focus();
  input.value = '#晚';
  input.dispatch('input');
  expect(suggest.hidden).toBe(false);
  expect(suggest.children[0]?.find(c => c.cls === 'murmline-suggest-tag')?.textContent).toBe('#晚安');

  searchInput.focus();
  searchInput.value = '#晚';
  searchInput.dispatch('input');
  expect(searchSuggest.hidden).toBe(false);
  expect(searchSuggest.children[0]?.find(c => c.cls === 'murmline-suggest-tag')?.textContent).toBe('#晚安');

  gate.resolve({ text: '夜深 #晚安' });
  await view['serial'];
});

it('renders external links and wikilinks safely and validates targets before opening (A30-A34)', async () => {
  Notice.history = [];
  const a = key(start);
  const targetFile = new MockTFile('Notes/笔记A.md');
  const sourceFile = new MockTFile(postPath(a));
  const store = {
    list: () => [a],
    file: (id: string) => id === a ? sourceFile : null,
    readPost: vi.fn(async () => ({
      text: '看 https://example.com/a，参考 [[笔记A]]、[[笔记B#小节|别名]]、[[#本地]] 和 [[缺失笔记]]',
    })),
  };
  const view = new TimelineView({} as WorkspaceLeaf, store as unknown as PostStore, lang);
  const openLinkText = vi.fn(async () => {});
  const app = view.app as unknown as {
    workspace: { openLinkText: typeof openLinkText };
    metadataCache: { getFirstLinkpathDest: (linkpath: string, sourcePath: string) => TFile | null };
  };
  app.workspace.openLinkText = openLinkText;
  app.metadataCache.getFirstLinkpathDest = (linkpath: string) =>
    linkpath === '笔记A' || linkpath === '笔记B' ? (targetFile as unknown as TFile) : null;

  await view.onOpen();
  const root = view.contentEl as unknown as TestElement;
  await vi.waitFor(() => expect(root.find(el => el.cls === 'murmline-link')).toBeDefined());

  const urlEl = root.find(el => el.cls === 'murmline-link')!;
  expect(urlEl.textContent).toBe('https://example.com/a');
  expect(urlEl.attributes.get('href')).toBe('https://example.com/a');
  expect(urlEl.attributes.get('target')).toBe('_blank');

  const wikilinks = root.children.flatMap(function walk(el): TestElement[] {
    return [
      ...(el.cls === 'murmline-wikilink' ? [el] : []),
      ...el.children.flatMap(walk),
    ];
  });
  expect(wikilinks.map(el => el.textContent)).toEqual(['笔记A', '别名', '#本地', '缺失笔记']);
  expect(wikilinks[1]?.attributes.get('title')).toBe('笔记B#小节');

  // Selection blocks pointer clicks on both external links and wikilinks, but keyboard still works.
  const win = root.ownerDocument.defaultView as unknown as {
    getSelection?: () => { isCollapsed: boolean; toString: () => string; anchorNode: unknown; focusNode: unknown };
  };
  win.getSelection = () => ({ isCollapsed: false, toString: () => 'https', anchorNode: urlEl, focusNode: urlEl });
  expect(urlEl.click(1)).toBe(false);
  expect(urlEl.click(0)).toBe(true);

  const linkA = wikilinks[0]!;
  win.getSelection = () => ({ isCollapsed: false, toString: () => '笔记A', anchorNode: linkA, focusNode: linkA });
  linkA.click(1);
  expect(openLinkText).not.toHaveBeenCalled();
  linkA.click(0);
  await vi.waitFor(() => expect(openLinkText).toHaveBeenCalledWith('笔记A', postPath(a), 'tab'));
  win.getSelection = undefined;

  // Same-file anchor uses store.file(sourceId).
  wikilinks[2]!.click(1);
  await vi.waitFor(() => expect(openLinkText).toHaveBeenCalledWith('#本地', postPath(a), 'tab'));

  // Missing wikilink shows Notice without creating a blank note via openLinkText.
  openLinkText.mockClear();
  wikilinks[3]!.click(1);
  expect(openLinkText).not.toHaveBeenCalled();
  expect(Notice.history).toContain(lang.t.linkMissing);
});

it('renders header search bar and day-scoped timeline rail state classes', async () => {
  const day1 = new Date(2026, 10, 20, 10, 18).getTime();
  const day2Morning = new Date(2026, 10, 24, 10, 27).getTime();
  const day2Noon = new Date(2026, 10, 24, 13, 24).getTime();
  const id1 = key(day1);
  const id2a = key(day2Morning);
  const id2b = key(day2Noon);
  const posts = new Map<string, { text: string; quoteId?: string }>([
    [id1, { text: 'older thought', quoteId: key(day1 - 1000) }],
    [id2a, { text: 'morning thought' }],
    [id2b, { text: 'noon thought' }],
  ]);
  const store = {
    list: () => [id1, id2a, id2b],
    file: (id: string) => (posts.has(id) ? { stat: { mtime: 1, size: 1 } } : null),
    readPost: vi.fn(async (id: string) => posts.get(id) ?? null),
  };
  const view = new TimelineView({} as WorkspaceLeaf, store as unknown as PostStore, lang);
  await view.onOpen();
  const root = view.contentEl as unknown as TestElement;
  await vi.waitFor(() => expect(root.find(el => el.dataset.id === id1)).toBeDefined());

  const header = root.find(el => el.cls === 'murmline-header')!;
  expect(header.find(el => el.cls === 'murmline-brand-title')?.textContent).toBe('Murmline');
  expect(header.find(el => el.cls === 'murmline-search')).toBeDefined();

  const entry2b = root.find(el => el.dataset.id === id2b)!;
  const entry2a = root.find(el => el.dataset.id === id2a)!;
  const entry1 = root.find(el => el.dataset.id === id1)!;

  expect(entry2b.classList.contains('is-day-start')).toBe(true);
  expect(entry2b.classList.contains('is-day-end')).toBe(false);
  expect(entry2a.classList.contains('is-day-start')).toBe(false);
  expect(entry2a.classList.contains('is-day-end')).toBe(true);
  expect(entry1.classList.contains('is-day-start')).toBe(true);
  expect(entry1.classList.contains('is-day-end')).toBe(true);
  expect(entry1.classList.contains('has-quote')).toBe(true);
  expect(entry1.find(el => el.cls === 'murmline-content')?.find(el => el.cls.includes('murmline-quote'))).toBeDefined();
});

it('updates heart and quote count on cached rows, manages focus on unlike, and shows publish visibility notices', async () => {
  Notice.history = [];
  const a = key(start);
  const b = key(start + 1);
  const c = key(start + 2);
  const files = new Map<string, MockTFile>([
    [a, Object.assign(new MockTFile(postPath(a)), { stat: { ctime: 1, mtime: 1, size: 1 } })],
    [b, Object.assign(new MockTFile(postPath(b)), { stat: { ctime: 1, mtime: 1, size: 1 } })],
    [c, Object.assign(new MockTFile(postPath(c)), { stat: { ctime: 1, mtime: 1, size: 1 } })],
  ]);
  const posts = new Map<string, { text: string; quoteId?: string }>([
    [a, { text: 'origin' }],
    [b, { text: 'reply 1', quoteId: a }],
    [c, { text: 'reply 2', quoteId: a }],
  ]);
  const store = {
    list: () => [...files.keys()],
    listWithUnknown: () => ({ ids: [...files.keys()], unknownFiles: [] }),
    file: (id: string) => files.get(id) ?? null,
    idAt: (file: MockTFile) => [...files.entries()].find(([, f]) => f === file)?.[0] ?? null,
    hasKnownStamp: () => true,
    readPost: vi.fn(async (id: string) => posts.get(id) ?? null),
    publish: vi.fn(async (post: Post, onAttempt?: (id: string) => void) => {
      onAttempt?.(post.id);
      files.set(post.id, Object.assign(new MockTFile(postPath(post.id)), { stat: { ctime: 1, mtime: 1, size: 1 } }));
      posts.set(post.id, { text: post.text, quoteId: post.quoteId });
    }),
  };
  let disk: unknown = { version: 1, likedIds: [a, b] };
  const likes = new LikesStore({
    loadData: async () => disk,
    saveData: async data => { disk = data; },
    hasFile: id => files.has(id),
  });
  const recordIndex = new RecordIndex(store as unknown as PostStore);
  const view = new TimelineView({} as WorkspaceLeaf, store as unknown as PostStore, lang, { likes, recordIndex });
  await view.onOpen();
  const root = view.contentEl as unknown as TestElement;

  // Wait for quote counts to finish on the already-rendered cached rows.
  await vi.waitFor(() => {
    const entryA = root.find(el => el.dataset.id === a);
    expect(entryA?.find(el => el.cls === 'murmline-quote-count')?.textContent).toBe('2');
  });

  // Switch to Likes scope, verify focus moves to neighbor heart on unlike, then nav button when empty.
  const navBtns = root.find(el => el.cls === 'murmline-nav')!.children;
  const likedNav = navBtns[1]!;
  likedNav.click();
  await vi.waitFor(() => expect(view['feed'].rows.size).toBe(2));

  const likeBtnB = root.find(el => el.dataset.id === b)!.find(el => el.cls.includes('murmline-like-btn'))!;
  likeBtnB.focus();
  likeBtnB.click();
  await vi.waitFor(() => expect(view['feed'].rows.size).toBe(1));
  const likeBtnA = root.find(el => el.dataset.id === a)!.find(el => el.cls.includes('murmline-like-btn'))!;
  expect(root.ownerDocument.activeElement).toBe(likeBtnA);

  // Publishing from Likes scope notifies user that post can be viewed in All.
  const input = view['composer'].input as unknown as TestElement;
  input.value = 'new thought from likes';
  view['session'].setText('new thought from likes', 'test');
  await view['composer'].submit();
  expect(Notice.history).toContain(lang.t.publishedInAll);

  // Unliking last liked item focuses active nav button and shows empty state.
  likeBtnA.focus();
  likeBtnA.click();
  await vi.waitFor(() => expect(view['feed'].rows.size).toBe(0));
  expect(root.ownerDocument.activeElement).toBe(likedNav);
  expect(view['status'].textContent).toBe(lang.t.likesEmpty);

  await view.onClose();
});

it('supports QuickCaptureModal with layered Escape and shared draft sync', async () => {
  Notice.history = [];
  const viewStub = new TimelineView({} as WorkspaceLeaf, {
    list: () => [],
    file: () => null,
    readPost: async () => null,
  } as unknown as PostStore, lang);
  const app = viewStub.app;
  const noteFile = new MockTFile('旅行/海边笔记.md') as unknown as TFile;
  noteFile.stat = { ctime: 1, mtime: 500, size: 10 };
  app.vault.getMarkdownFiles = () => [noteFile];
  app.vault.getAbstractFileByPath = (p: string) => (p === noteFile.path ? noteFile : null);
  app.metadataCache.getFirstLinkpathDest = (link: string) => (link === '海边笔记' || link === '旅行/海边笔记' ? noteFile : null);

  const published: Post[] = [];
  const store = {
    list: () => [],
    file: () => null,
    readPost: async () => null,
    publish: vi.fn(async (post: Post, onAttempt?: (id: string) => void) => {
      onAttempt?.(post.id);
      published.push(post);
    }),
  };
  const session = new ComposerSession({
    app: app as unknown as import('obsidian').App,
    store: store as unknown as PostStore,
    messages: lang.t,
    storage: { load: () => null, save: () => {} },
  });
  const noteIndex = new NoteIndex(app as unknown as import('obsidian').App);
  const onClosed = vi.fn();
  const modal = new QuickCaptureModal({
    app: app as unknown as import('obsidian').App,
    store: store as unknown as PostStore,
    lang,
    session,
    noteIndex,
    onClosed,
  });
  modal.open();

  const modalRoot = modal.contentEl as unknown as TestElement;
  const input = modalRoot.find(el => el.attributes.get('placeholder') === lang.t.placeholder)!;
  const suggest = modalRoot.find(el => el.cls === 'murmline-suggest')!;

  input.focus();
  input.value = '读到 [[海';
  input.dispatch('input');
  expect(suggest.hidden).toBe(false);

  // First Escape closes suggest without closing modal.
  const escHandler = (modal.scope as unknown as Scope).handlers.find(h => h.key === 'Escape')!.callback;
  escHandler({ target: input, isComposing: false, stopPropagation() {} });
  expect(suggest.hidden).toBe(true);
  expect(onClosed).not.toHaveBeenCalled();

  // Trigger again and select with Enter -> inserts wikilink, then publish closes modal with Notice.
  input.dispatch('input');
  expect(suggest.hidden).toBe(false);
  input.dispatch('keydown', { key: 'Enter' });
  expect(input.value).toBe('读到 [[海边笔记]]');

  const modEnter = (modal.scope as unknown as Scope).handlers.find(h => h.key === 'Enter')!.callback;
  modEnter({ target: input, isComposing: false, stopPropagation() {} });
  await vi.waitFor(() => expect(onClosed).toHaveBeenCalledTimes(1));
  expect(published).toHaveLength(1);
  expect(Notice.history).toContain(lang.t.publishedNotice);
});
