import { afterEach, describe, expect, it, vi } from 'vitest';
import { FollowUpsModal } from '../src/follow-ups-modal';
import { language } from '../src/i18n';
import { postPath } from '../src/post';
import type { PostStore } from '../src/post-store';
import { RecordIndex } from '../src/record-index';
import { ItemView, Notice, TFile } from './obsidian';
import type { TestElement } from './ui-fixture';

const makeId = (ms: number, n = 0) =>
  String(ms) + '_' + String(n).padStart(8, '0') + '-0000-4000-8000-000000000000';

function makeStore(entries: Record<string, { text: string; quoteId?: string } | Error>) {
  const files = new Map<string, TFile>();
  const posts: Record<string, { text: string; quoteId?: string } | Error> = { ...entries };
  for (const id of Object.keys(posts)) {
    const file = new TFile(postPath(id));
    file.stat = { ctime: 1, mtime: 1, size: 10 };
    files.set(id, file);
  }
  const openFile = vi.fn(async () => {});
  const app = new ItemView().app;
  app.workspace.getLeaf = () => ({ openFile });

  const readPost = vi.fn(async (id: string) => {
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
    hasKnownStamp: () => true,
    readPost,
  } as unknown as PostStore;

  const index = new RecordIndex(store);
  return { files, posts, store, index, openFile, readPost };
}

afterEach(() => {
  Notice.history = [];
  vi.unstubAllEnvs();
});

describe('FollowUpsModal', () => {
  it('shows only direct quotes in ascending order and excludes indirect quotes and wikilinks (A12-09)', async () => {
    vi.stubEnv('TZ', 'UTC');
    const a = makeId(Date.parse('2026-06-15T08:00:00Z'), 1);
    const b = makeId(Date.parse('2026-06-16T09:12:00Z'), 2);
    const c = makeId(Date.parse('2026-07-15T18:30:00Z'), 3);
    const d = makeId(Date.parse('2026-07-16T10:00:00Z'), 4);
    const e = makeId(Date.parse('2026-07-17T10:00:00Z'), 5);

    const { store, index } = makeStore({
      [a]: { text: 'Start biking to work' },
      [c]: { text: 'One month!', quoteId: a },
      [b]: { text: 'First ride', quoteId: a },
      [d]: { text: 'Reply to B', quoteId: b },
      [e]: { text: 'Link [[' + a + ']]' },
    });
    index.start();
    await vi.waitFor(() => expect(index.snapshot.countsReady).toBe(true));

    const finished = vi.fn();
    const modal = new FollowUpsModal(store, index, language('en'), a, finished);
    modal.open();

    const root = modal.contentEl as unknown as TestElement;
    const title = modal.titleEl as unknown as TestElement;
    await vi.waitFor(() => {
      const list = root.find(el => el.cls === 'murmline-followup-list');
      expect(list?.children.length).toBe(2);
    });
    expect(title.textContent).toBe('Follow-ups · 2');
    const list = root.find(el => el.cls === 'murmline-followup-list')!;
    expect(list.children.map(el => el.dataset.id)).toEqual([b, c]);
    expect(root.find(el => el.cls === 'murmline-followup-origin')?.find(el => el.cls === 'murmline-followup-body')?.textContent)
      .toBe('Start biking to work');
    modal.close();
    expect(finished).toHaveBeenCalledWith({ openedFile: false, closedWithView: false, targetId: a });
  });

  it('paginates 51 direct follow-ups (50 + 1), updates on deletion, and closes when origin disappears (A12-10)', async () => {
    vi.stubEnv('TZ', 'UTC');
    const base = Date.parse('2026-06-15T08:00:00Z');
    const origin = makeId(base, 0);
    const entries: Record<string, { text: string; quoteId?: string }> = {
      [origin]: { text: 'Origin' },
    };
    const sources: string[] = [];
    for (let i = 1; i <= 51; i++) {
      const id = makeId(base + i * 1000, i);
      sources.push(id);
      entries[id] = { text: 'Follow ' + i, quoteId: origin };
    }

    const { files, posts, store, index } = makeStore(entries);
    index.start();
    await vi.waitFor(() => expect(index.snapshot.countsReady).toBe(true));

    const finished = vi.fn();
    const modal = new FollowUpsModal(store, index, language('en'), origin, finished);
    modal.open();

    const root = modal.contentEl as unknown as TestElement;
    const title = modal.titleEl as unknown as TestElement;
    await vi.waitFor(() => {
      expect(root.find(el => el.cls === 'murmline-followup-list')?.children.length).toBe(50);
    });
    expect(title.textContent).toBe('Follow-ups · 51');

    const more = root.find(el => el.cls === 'murmline-followup-more')!;
    expect(more.hidden).toBe(false);
    more.click();

    await vi.waitFor(() => {
      expect(root.find(el => el.cls === 'murmline-followup-list')?.children.length).toBe(51);
    });
    expect(more.hidden).toBe(true);
    const renderedIds = root.find(el => el.cls === 'murmline-followup-list')!.children.map(el => el.dataset.id);
    expect(renderedIds).toEqual(sources);

    // Delete all sources -> keep origin visible and show empty message
    for (const id of sources) {
      files.delete(id);
      delete posts[id];
    }
    index.notifyChange(sources);
    await vi.waitFor(() => {
      expect(root.find(el => el.cls === 'murmline-followup-empty')?.hidden).toBe(false);
    });
    expect(title.textContent).toBe('Follow-ups · 0');
    expect(finished).not.toHaveBeenCalled();

    // Delete origin -> closes modal with notice
    files.delete(origin);
    delete posts[origin];
    index.notifyChange([origin]);
    await vi.waitFor(() => expect(finished).toHaveBeenCalledTimes(1));
    expect(Notice.history.at(-1)).toBe(language('en').t.quoteDeleted);
  });

  it('updates when source retargets while total stays 1 and blocks opening stale source (A12-17)', async () => {
    vi.stubEnv('TZ', 'UTC');
    const a = makeId(Date.parse('2026-06-15T08:00:00Z'), 1);
    const other = makeId(Date.parse('2026-06-15T09:00:00Z'), 2);
    const b = makeId(Date.parse('2026-06-16T08:00:00Z'), 3);
    const c = makeId(Date.parse('2026-06-17T08:00:00Z'), 4);

    const { files, posts, store, index, openFile } = makeStore({
      [a]: { text: 'Origin A' },
      [other]: { text: 'Other' },
      [b]: { text: 'B quotes A', quoteId: a },
      [c]: { text: 'C plain' },
    });
    index.start();
    await vi.waitFor(() => expect(index.snapshot.countsReady).toBe(true));

    const modal = new FollowUpsModal(store, index, language('en'), a, () => {});
    modal.open();
    const root = modal.contentEl as unknown as TestElement;
    await vi.waitFor(() => {
      expect(root.find(el => el.cls === 'murmline-followup-list')?.children.map(el => el.dataset.id)).toEqual([b]);
    });

    // Grab B's open button BEFORE retargeting, then retarget B -> other and C -> a (total stays 1)
    const staleOpenBtn = root.find(el => el.cls === 'murmline-followup-open')!;
    posts[b] = { text: 'B now quotes other', quoteId: other };
    files.get(b)!.stat.mtime++;

    // Clicking stale B button before index even updates must re-read fresh, see quoteId !== a, and NOT open!
    staleOpenBtn.click();
    await vi.waitFor(() => expect(Notice.history).toContain(language('en').t.followUpStale));
    expect(openFile).not.toHaveBeenCalled();

    // Now C quotes A -> list updates to [c] while total stays 1
    posts[c] = { text: 'C now quotes A', quoteId: a };
    files.get(c)!.stat.mtime++;
    index.notifyChange([b, c]);
    await vi.waitFor(() => {
      expect(root.find(el => el.cls === 'murmline-followup-list')?.children.map(el => el.dataset.id)).toEqual([c]);
    });
    expect((modal.titleEl as unknown as TestElement).textContent).toBe('Follow-ups · 1');

    // Opening valid C succeeds and closes modal with openedFile = true
    const validOpenBtn = root.find(el => el.cls === 'murmline-followup-open')!;
    validOpenBtn.click();
    await vi.waitFor(() => expect(openFile).toHaveBeenCalledWith(files.get(c)));
  });

  it('hides unconfirmed total when index has failures and handles same-millisecond + cycle ordering', async () => {
    vi.stubEnv('TZ', 'UTC');
    const ms = Date.parse('2026-06-15T08:00:00Z');
    const a = makeId(ms, 1);
    const b1 = makeId(ms + 1000, 1);
    const b2 = makeId(ms + 1000, 2);
    const broken = makeId(ms + 2000, 3);

    const { store, index } = makeStore({
      [a]: { text: 'A', quoteId: b1 }, // cycle A -> b1 -> A
      [b2]: { text: 'B2', quoteId: a },
      [b1]: { text: 'B1', quoteId: a },
      [broken]: new Error('disk failure'),
    });
    index.start();
    await vi.waitFor(() => expect(index.snapshot.failedCount).toBe(1));

    const modal = new FollowUpsModal(store, index, language('en'), a, () => {});
    modal.open();
    const root = modal.contentEl as unknown as TestElement;
    const title = modal.titleEl as unknown as TestElement;
    await vi.waitFor(() => {
      expect(root.find(el => el.cls === 'murmline-followup-list')?.children.map(el => el.dataset.id)).toEqual([b1, b2]);
    });
    // Unconfirmed total must be hidden in title!
    expect(title.textContent).toBe('Follow-ups');
    expect(root.find(el => el.cls === 'murmline-followup-banner')?.hidden).toBe(false);
    modal.close();
  });
});
