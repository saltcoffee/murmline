import type { App } from 'obsidian';
import { expect, it, vi } from 'vitest';
import { ComposerSession, DRAFT_STORAGE_KEY } from '../src/composer-session';
import { language } from '../src/i18n';
import { postPath, type Post } from '../src/post';
import type { PostStore } from '../src/post-store';
import { ItemView, TFile } from './obsidian';

const lang = language('en');

function makeHarness() {
  const storageMap = new Map<string, unknown>();
  let failSave = false;
  let failLoad = false;
  const pendingTimers = new Map<number, () => void>();
  let nextTimerId = 1;
  const itemView = new ItemView();
  const app = itemView.app as unknown as App;
  const files = new Map<string, TFile>();
  const posts = new Map<string, { text: string; quoteId?: string }>();
  const adapterFiles = new Set<string>();

  itemView.app.vault.getAbstractFileByPath = (path: string) => files.get(path) ?? null;
  itemView.app.vault.adapter.exists = async (path: string, sensitive = false) => {
    if (sensitive) return adapterFiles.has(path);
    const lower = path.toLowerCase();
    return [...adapterFiles].some(p => p.toLowerCase() === lower);
  };

  const store = {
    file: (id: string) => files.get(postPath(id)) ?? null,
    readPost: vi.fn(async (id: string) => posts.get(id) ?? null),
    resolveDatedFile: vi.fn(async () => null),
    publish: vi.fn(async (post: Post, onAttempt?: (id: string) => void | Promise<void>) => {
      await onAttempt?.(post.id);
      const path = postPath(post.id);
      files.set(path, new TFile(path));
      adapterFiles.add(path);
      posts.set(post.id, { text: post.text, quoteId: post.quoteId });
    }),
  };

  const onPublished = vi.fn();
  const session = new ComposerSession({
    app,
    store: store as unknown as PostStore,
    messages: lang.t,
    storage: {
      load: key => {
        if (failLoad) throw new Error('storage read error');
        return storageMap.get(key) ?? null;
      },
      save: (key, data) => {
        if (failSave) throw new Error('storage write error');
        if (data === null || data === undefined) storageMap.delete(key);
        else storageMap.set(key, data);
      },
    },
    timers: {
      setTimeout: fn => {
        const id = nextTimerId++;
        pendingTimers.set(id, fn);
        return id as unknown as ReturnType<typeof setTimeout>;
      },
      clearTimeout: id => {
        pendingTimers.delete(id as unknown as number);
      },
    },
    onPublished,
  });

  return {
    app,
    store,
    files,
    posts,
    adapterFiles,
    storageMap,
    session,
    onPublished,
    setFailSave(v: boolean) { failSave = v; },
    setFailLoad(v: boolean) { failLoad = v; },
    flushTimers() {
      for (const [id, fn] of [...pendingTimers]) {
        pendingTimers.delete(id);
        fn();
      }
    },
  };
}

it('saves draft with debounce, flushes immediately on quote/clear, and clears key when empty', () => {
  const h = makeHarness();
  h.session.ensureInitialized();
  h.session.setText('hello\nworld', 'a');
  expect(h.storageMap.has(DRAFT_STORAGE_KEY)).toBe(false);
  h.flushTimers();
  expect(h.storageMap.get(DRAFT_STORAGE_KEY)).toEqual({ version: 1, text: 'hello\nworld' });

  const qid = '1760000000000@2025.10.09_orig';
  h.session.setQuote(qid, 'orig');
  expect(h.storageMap.get(DRAFT_STORAGE_KEY)).toEqual({ version: 1, text: 'hello\nworld', quoteId: qid });

  h.session.setText('', 'a', true);
  expect(h.storageMap.get(DRAFT_STORAGE_KEY)).toEqual({ version: 1, text: '', quoteId: qid });

  h.session.clearQuote();
  expect(h.storageMap.has(DRAFT_STORAGE_KEY)).toBe(false);
});

it('preserves corrupted localStorage without overwriting until user edits', () => {
  const h = makeHarness();
  h.storageMap.set(DRAFT_STORAGE_KEY, { version: 99, text: 123 });
  h.session.ensureInitialized();
  expect(h.session.snapshot.loadError).toBe(true);
  h.session.flushSave();
  expect(h.storageMap.get(DRAFT_STORAGE_KEY)).toEqual({ version: 99, text: 123 });

  h.session.setText('fresh', 'a', true);
  expect(h.session.snapshot.loadError).toBe(false);
  expect(h.storageMap.get(DRAFT_STORAGE_KEY)).toEqual({ version: 1, text: 'fresh' });
});

it('verifies a lost acknowledgement when the file was actually written and does not duplicate it', async () => {
  const h = makeHarness();
  h.session.ensureInitialized();
  h.session.setText('written but ack lost', 'a');

  h.store.publish.mockImplementationOnce(async (post, onAttempt) => {
    await onAttempt?.(post.id);
    const path = postPath(post.id);
    h.files.set(path, new TFile(path));
    h.adapterFiles.add(path);
    h.posts.set(post.id, { text: post.text });
    throw new Error('Lost acknowledgement');
  });

  const result = await h.session.submit('timeline');
  expect(result.status).toBe('published');
  expect(h.onPublished).toHaveBeenCalledTimes(1);
  expect(h.session.snapshot.text).toBe('');
  expect(h.storageMap.has(DRAFT_STORAGE_KEY)).toBe(false);
});

it('blocks resubmit on unindexed exact file and allows keepAsNewDraft without auto-publishing', async () => {
  const h = makeHarness();
  const pendingId = '1760000000001@2025.10.09_pending';
  h.adapterFiles.add(postPath(pendingId));
  h.storageMap.set(DRAFT_STORAGE_KEY, { version: 1, text: 'pending text', pendingId });

  h.session.ensureInitialized();
  await vi.waitFor(() => expect(h.session.snapshot.pendingState).toBe('needs-check'));
  expect(await h.session.submit('timeline')).toEqual({ status: 'blocked' });

  h.session.keepAsNewDraft();
  expect(h.session.snapshot.pendingState).toBe('idle');
  expect(h.session.snapshot.pendingId).toBeUndefined();
  expect(h.session.snapshot.text).toBe('pending text');
  expect(h.store.publish).not.toHaveBeenCalled();
});

it('reuses pendingId across retries when confirmed absent, and handles conflict + cleanup failure safely', async () => {
  const h = makeHarness();
  h.session.ensureInitialized();
  h.session.setText('retry me', 'a');

  // First attempt fails and file is confirmed absent -> unlocks with same pendingId.
  h.store.publish.mockImplementationOnce(async (post, onAttempt) => {
    await onAttempt?.(post.id);
    throw new Error('Network error');
  });
  const first = await h.session.submit('timeline');
  expect(first.status).toBe('failed');
  const savedId = h.session.snapshot.pendingId!;
  expect(savedId).toBeTruthy();
  expect(h.session.snapshot.pendingState).toBe('idle');

  // Retry succeeds with same id, but cleanup fails.
  h.store.publish.mockImplementationOnce(async (post, onAttempt) => {
    expect(post.id).toBe(savedId);
    await onAttempt?.(post.id);
    h.setFailSave(true);
  });
  const second = await h.session.submit('timeline');
  expect(second.status).toBe('published');
  expect(h.session.snapshot.cleanupFailed).toBe(true);

  // User starts typing a new draft -> old cleanup retry must NOT wipe the new draft.
  h.setFailSave(false);
  h.session.setText('brand new draft', 'a', true);
  expect(h.session.snapshot.cleanupFailed).toBe(false);
  expect(h.storageMap.get(DRAFT_STORAGE_KEY)).toEqual({ version: 1, text: 'brand new draft' });
});

it('detects file conflict at exact target path', async () => {
  const h = makeHarness();
  const pendingId = '1760000000002@2025.10.09_conflict';
  const path = postPath(pendingId);
  h.files.set(path, new TFile(path));
  h.posts.set(pendingId, { text: 'different content' });
  h.storageMap.set(DRAFT_STORAGE_KEY, { version: 1, text: 'my draft', pendingId });

  h.session.ensureInitialized();
  await vi.waitFor(() => expect(h.session.snapshot.pendingState).toBe('conflict'));
  expect(h.session.snapshot.conflictPath).toBe(path);
});
