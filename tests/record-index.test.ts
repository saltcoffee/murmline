import { expect, it, vi } from 'vitest';
import { postPath } from '../src/post';
import { PostError, type PostStore } from '../src/post-store';
import { RecordIndex } from '../src/record-index';
import { TFile } from './obsidian';

const key = (n: number) => String(1760000000000 + n) + '_00000000-0000-4000-8000-000000000000';

function makeStore(posts: Record<string, { text: string; quoteId?: string } | Error>) {
  const files = new Map<string, TFile>();
  for (const id of Object.keys(posts)) {
    const file = new TFile(postPath(id));
    file.stat = { ctime: 1, mtime: 1, size: 10 };
    files.set(id, file);
  }
  return {
    files,
    posts,
    store: {
      list: () => [...files.keys()],
      listWithUnknown: () => ({ ids: [...files.keys()], unknownFiles: [] as TFile[] }),
      file: (id: string) => files.get(id) ?? null,
      idAt: (file: TFile) => [...files.entries()].find(([, f]) => f === file)?.[0] ?? null,
      hasKnownStamp: () => true,
      readPost: vi.fn(async (id: string) => {
        const entry = posts[id];
        if (!entry) return null;
        if (entry instanceof Error) throw entry;
        return entry;
      }),
    } as unknown as PostStore,
  };
}

it('counts only direct quotes, ignores indirect quotes, wikilinks, tags, and handles cycles safely', async () => {
  const a = key(1);
  const b = key(2);
  const c = key(3);
  const d = key(4);
  const e = key(5);
  const { store } = makeStore({
    [a]: { text: 'root #tag [[other]]', quoteId: e },
    [b]: { text: 'reply 1', quoteId: a },
    [c]: { text: 'reply 2', quoteId: a },
    [d]: { text: 'reply to b', quoteId: b },
    [e]: { text: 'cycle with a', quoteId: a },
  });

  const index = new RecordIndex(store);
  index.start();
  await vi.waitFor(() => expect(index.snapshot.countsReady).toBe(true));

  expect(index.quoteCount(a)).toBe(3); // b, c, e
  expect(index.quoteCount(b)).toBe(1); // d
  expect(index.quoteCount(c)).toBe(0);
  expect(index.quoteCount(d)).toBe(0);
  expect(index.quoteCount(e)).toBe(1); // a (cycle counts direct edge only)
});

it('updates counts on delete, restore, and quote target change', async () => {
  const a = key(1);
  const b = key(2);
  const c = key(3);
  const { files, posts, store } = makeStore({
    [a]: { text: 'origin' },
    [b]: { text: 'q1', quoteId: a },
    [c]: { text: 'q2', quoteId: a },
  });

  const index = new RecordIndex(store);
  index.start();
  await vi.waitFor(() => expect(index.quoteCount(a)).toBe(2));

  // Delete c
  const savedFile = files.get(c)!;
  files.delete(c);
  delete posts[c];
  index.notifyChange([c]);
  expect(index.quoteCount(a)).toBe(1);

  // Restore c
  files.set(c, savedFile);
  posts[c] = { text: 'q2', quoteId: a };
  index.notifyChange([c]);
  await vi.waitFor(() => expect(index.quoteCount(a)).toBe(2));

  // Invalid file removes edge without marking index failed
  posts[b] = new PostError('invalid', postPath(b));
  files.get(b)!.stat.mtime++;
  index.notifyChange([b]);
  await vi.waitFor(() => expect(index.quoteCount(a)).toBe(1));
  expect(index.snapshot.failedCount).toBe(0);
});

it('hides all counts when any record fails to read and restores after retry', async () => {
  const a = key(1);
  const b = key(2);
  const c = key(3);
  const { posts, store } = makeStore({
    [a]: { text: 'origin' },
    [b]: { text: 'q1', quoteId: a },
    [c]: new Error('I/O timeout'),
  });

  const index = new RecordIndex(store);
  index.start();
  await vi.waitFor(() => expect(index.snapshot.failedCount).toBe(1));
  expect(index.snapshot.countsReady).toBe(false);
  expect(index.quoteCount(a)).toBeUndefined();

  posts[c] = { text: 'recovered', quoteId: a };
  index.retry();
  await vi.waitFor(() => expect(index.snapshot.countsReady).toBe(true));
  expect(index.snapshot.failedCount).toBe(0);
  expect(index.quoteCount(a)).toBe(2);
});

it('resolves unknown-identity dated files and notifies listeners', async () => {
  const datedId = '1760000000001@2025.10.09_hello';
  const datedFile = new TFile('Murmline/2025-10/2025.10.09_hello.md');
  datedFile.stat = { ctime: 1, mtime: 1, size: 20 };
  let resolved = false;
  const onResolved = vi.fn();

  const store = {
    list: () => (resolved ? [datedId] : []),
    listWithUnknown: () => ({ ids: resolved ? [datedId] : [], unknownFiles: resolved ? [] : [datedFile] }),
    file: (id: string) => (resolved && id === datedId ? datedFile : null),
    idAt: (file: TFile) => (resolved && file === datedFile ? datedId : null),
    hasKnownStamp: () => resolved,
    resolveDatedFile: vi.fn(async (file: TFile) => {
      if (file === datedFile) {
        resolved = true;
        return datedId;
      }
      return null;
    }),
    readPost: vi.fn(async (id: string) => (id === datedId ? { text: 'hello' } : null)),
  };

  const index = new RecordIndex(store as unknown as PostStore, onResolved);
  index.start();
  await vi.waitFor(() => expect(index.snapshot.countsReady).toBe(true));
  expect(onResolved).toHaveBeenCalledWith(datedId, datedFile.path);
  expect(index.snapshot.verifiedIds.has(datedId)).toBe(true);
});
