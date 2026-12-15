import { expect, it, vi } from 'vitest';
import { DeleteModal } from '../src/delete-modal';
import { language } from '../src/i18n';
import { LikesStore } from '../src/likes-store';
import type { PostStore } from '../src/post-store';
import type { TFile } from 'obsidian';

const key = (n: number) => String(1760000000000 + n) + '_00000000-0000-4000-8000-000000000000';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

it('loads valid likes, deduplicates, and preserves unknown fields of v1', async () => {
  const a = key(1);
  const b = key(2);
  let disk: unknown = { version: 1, likedIds: [a, a], futureFlag: true };
  const store = new LikesStore({
    loadData: async () => disk,
    saveData: async data => { disk = data; },
    hasFile: () => true,
  });

  expect(await store.ensureLoaded()).toBe(true);
  expect([...store.snapshot.likedIds]).toEqual([a]);
  expect(await store.setLiked(b, true)).toBe('ok');
  expect(disk).toEqual({ version: 1, likedIds: [a, b], futureFlag: true });
});

it('rejects corrupt or unknown-version data without overwriting it', async () => {
  const a = key(1);
  const saveData = vi.fn(async () => {});
  const store = new LikesStore({
    loadData: async () => ({ version: 99, likedIds: [a] }),
    saveData,
    hasFile: () => true,
  });

  expect(await store.ensureLoaded()).toBe(false);
  expect(store.snapshot.status).toBe('unavailable');
  expect(store.snapshot.hasConfirmed).toBe(false);
  expect(await store.setLiked(a, true)).toBe('unavailable');
  expect(saveData).not.toHaveBeenCalled();
});

it('deduplicates rapid clicks on the same id and serializes writes', async () => {
  const a = key(1);
  const b = key(2);
  const firstSave = deferred<void>();
  const saved: unknown[] = [];
  const store = new LikesStore({
    loadData: async () => null,
    saveData: async data => {
      saved.push(data);
      if (saved.length === 1) await firstSave.promise;
    },
    hasFile: () => true,
  });
  await store.ensureLoaded();

  const p1 = store.setLiked(a, true);
  const pDup = store.setLiked(a, true);
  const p2 = store.setLiked(b, true);
  expect(await pDup).toBe('noop');
  expect(store.isPending(a)).toBe(true);
  expect(store.isPending(b)).toBe(true);

  firstSave.resolve();
  expect(await p1).toBe('ok');
  expect(await p2).toBe('ok');
  expect([...store.snapshot.likedIds]).toEqual([a, b]);
  expect(saved).toHaveLength(2);
});

it('reconciles save errors by re-reading and freezes writes if re-read also fails', async () => {
  const a = key(1);
  const b = key(2);
  let disk: unknown = { version: 1, likedIds: [] };
  let failSave = true;
  let failRead = false;
  const store = new LikesStore({
    loadData: async () => {
      if (failRead) throw new Error('disk offline');
      return disk;
    },
    saveData: async data => {
      if (failSave) throw new Error('write error');
      disk = data;
    },
    hasFile: () => true,
  });
  await store.ensureLoaded();

  // Save throws, but data actually landed on disk -> treated as ok.
  disk = { version: 1, likedIds: [a] };
  expect(await store.setLiked(a, true)).toBe('ok');
  expect(store.isLiked(a)).toBe(true);

  // Save throws and re-read also fails -> freezes queued writes until reload succeeds.
  failRead = true;
  const p1 = store.setLiked(b, true);
  const p2 = store.setLiked(a, false);
  expect(await p1).toBe('error');
  expect(await p2).toBe('unavailable');
  expect(store.snapshot.status).toBe('unavailable');
  expect(store.snapshot.hasConfirmed).toBe(true);
  expect(store.isLiked(a)).toBe(true);

  failRead = false;
  failSave = false;
  expect(await store.reload()).toBe(true);
  expect(await store.setLiked(b, true)).toBe('ok');
  expect(store.isLiked(b)).toBe(true);
});

it('runs removeAfterDelete after in-flight like and tracks independent cleanup failure', async () => {
  const a = key(1);
  const writeGate = deferred<void>();
  let disk: unknown = { version: 1, likedIds: [] };
  let failNext = false;
  const store = new LikesStore({
    loadData: async () => disk,
    saveData: async data => {
      if (writeGate) await writeGate.promise;
      if (failNext) throw new Error('cleanup write failed');
      disk = data;
    },
    hasFile: () => true,
  });
  await store.ensureLoaded();

  const likePromise = store.setLiked(a, true);
  const removePromise = store.removeAfterDelete(a);
  writeGate.resolve();
  expect(await likePromise).toBe('ok');
  expect(await removePromise).toBe('ok');
  expect(store.isLiked(a)).toBe(false);

  // Now simulate delete cleanup failure and retry without re-deleting.
  expect(await store.setLiked(a, true)).toBe('ok');
  failNext = true;
  expect(await store.removeAfterDelete(a)).toBe('error');
  expect(store.snapshot.cleanupFailedIds.has(a)).toBe(true);

  failNext = false;
  expect(await store.retryCleanup(a)).toBe('ok');
  expect(store.snapshot.cleanupFailedIds.size).toBe(0);
  expect(store.isLiked(a)).toBe(false);
});

it('invokes onDeleted before modal revision check even if view closes mid-trash', async () => {
  const id = key(10);
  const trashGate = deferred<void>();
  const target = {} as TFile;
  const onDeleted = vi.fn();
  const finished = vi.fn();
  const store = {
    file: () => target,
    readPost: async () => ({ text: 'bye' }),
    remove: async (_post: unknown, _file: TFile, _current: () => boolean, commit: () => void) => {
      commit();
      await trashGate.promise;
      return 'deleted' as const;
    },
  };
  const modal = new DeleteModal(
    store as unknown as PostStore,
    language('en'),
    { id, text: 'bye' },
    target,
    finished,
    onDeleted,
  );
  modal.onOpen();
  await vi.waitFor(() => expect(modal['confirm'].disabled).toBe(false));
  const submitting = modal['submit']();
  modal.closeWithView();
  trashGate.resolve();
  await submitting;
  expect(onDeleted).toHaveBeenCalledExactlyOnceWith(id);
});
