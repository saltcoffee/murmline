import type { WorkspaceLeaf } from 'obsidian';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { language } from '../src/i18n';
import { LikesStore } from '../src/likes-store';
import { postPath } from '../src/post';
import type { PostStore } from '../src/post-store';
import { RecordIndex } from '../src/record-index';
import { TimelineView } from '../src/timeline-view';
import { Notice, Scope, TFile } from './obsidian';
import type { TestElement } from './ui-fixture';

const makeId = (iso: string, n = 0) =>
  String(Date.parse(iso)) + '_' + String(n).padStart(8, '0') + '-0000-4000-8000-000000000000';

async function setupView(
  entries: Record<string, { text: string; quoteId?: string }>,
  options?: { langCode?: string; now?: () => Date; likedIds?: string[]; randomUnit?: () => number },
) {
  const files = new Map<string, TFile>();
  const posts: Record<string, { text: string; quoteId?: string }> = { ...entries };
  for (const id of Object.keys(posts)) {
    const file = new TFile(postPath(id));
    file.stat = { ctime: 1, mtime: 1, size: 10 };
    files.set(id, file);
  }
  const openFile = vi.fn(async () => {});
  const store = {
    list: () => [...files.keys()],
    listWithUnknown: () => ({ ids: [...files.keys()], unknownFiles: [] as TFile[] }),
    file: (id: string) => files.get(id) ?? null,
    idAt: (file: TFile) => [...files.entries()].find(([, f]) => f === file)?.[0] ?? null,
    hasKnownStamp: () => true,
    readPost: vi.fn(async (id: string) => posts[id] ?? null),
    publish: vi.fn(async (post: { id: string; text: string; quoteId?: string }) => {
      const f = new TFile(postPath(post.id));
      f.stat = { ctime: 1, mtime: 1, size: post.text.length };
      files.set(post.id, f);
      posts[post.id] = { text: post.text, quoteId: post.quoteId };
    }),
  } as unknown as PostStore;

  const likes = LikesStore.fromPlugin(
    async () => ({ version: 1, likedIds: options?.likedIds ?? [] }),
    async () => {},
    store,
  );
  const recordIndex = new RecordIndex(store);
  const lang = language(options?.langCode ?? 'en');
  const view = new TimelineView({} as WorkspaceLeaf, store, lang, {
    likes,
    recordIndex,
    now: options?.now ?? (() => new Date('2026-12-15T12:00:00Z')),
    randomUnit: options?.randomUnit ?? (() => 0),
  });
  (store as unknown as { app: unknown }).app = view.app;
  (view.app.workspace as unknown as { getLeaf: () => { openFile: typeof openFile } }).getLeaf = () => ({ openFile });

  await view.onOpen();
  const root = view.contentEl as unknown as TestElement;
  await vi.waitFor(() => expect(recordIndex.snapshot.countsReady).toBe(true));
  return { view, root, store, files, posts, likes, recordIndex, lang, openFile };
}

afterEach(() => {
  Notice.history = [];
  vi.unstubAllEnvs();
});

describe('TimelineView: Review navigation, search handoff, tags, shortcuts, and quote publishing (A12-01, A12-11, A12-12, A12-14)', () => {
  it('switches from filtered Likes to Review, remembers mode, restores search and keeps draft (A12-01)', async () => {
    vi.stubEnv('TZ', 'UTC');
    const a2025 = makeId('2025-12-15T09:00:00Z', 1);
    const today = makeId('2026-12-15T10:00:00Z', 2);

    const { root, lang } = await setupView(
      {
        [a2025]: { text: 'Last year #snow' },
        [today]: { text: 'Today #work' },
      },
      { likedIds: [today] },
    );

    const navBtns = root.find(el => el.cls === 'murmline-nav')!.children;
    expect(navBtns.map(b => b.textContent)).toEqual([lang.t.all, lang.t.likes, lang.t.review]);

    // Write a draft in composer and filter Likes with '#work'
    const composerInput = root.find(el => el.attributes.get('placeholder') === lang.t.placeholder)!;
    composerInput.value = 'Draft stays intact';
    (composerInput as unknown as { oninput?: () => void }).oninput?.();

    const searchInput = root.find(el => el.cls === 'murmline-search-input')!;
    navBtns[1]!.click(); // Likes
    searchInput.value = '#work';
    (searchInput as unknown as { oninput?: () => void }).oninput?.();
    await vi.waitFor(() => expect(root.find(el => el.dataset.id === today)).toBeDefined());

    // Enter Review -> search hidden, defaults to On this day, ignores Likes + '#work' filter!
    navBtns[2]!.click(); // Review
    expect(root.find(el => el.cls === 'murmline-search')!.hidden).toBe(true);
    await vi.waitFor(() => expect(root.find(el => el.dataset.id === a2025)).toBeDefined());
    expect(root.find(el => el.dataset.id === today)).toBeUndefined();
    expect(composerInput.value).toBe('Draft stays intact');

    // Switch Review sub-tab to Calendar, then leave back to Likes -> search restored!
    const reviewTabs = root.find(el => el.cls === 'murmline-review-nav')!.children;
    reviewTabs[1]!.click(); // Calendar
    expect(root.find(el => el.cls === 'murmline-calendar')!.hidden).toBe(false);

    navBtns[1]!.click(); // Back to Likes
    expect(searchInput.value).toBe('#work');
    expect(composerInput.value).toBe('Draft stays intact');

    // Return to Review -> remembers Calendar mode!
    navBtns[2]!.click();
    expect(root.find(el => el.cls === 'murmline-calendar')!.hidden).toBe(false);
  });

  it('clicks tag in Review to jump to All with that tag and supports Mod+F even when vault is empty (A12-12)', async () => {
    vi.stubEnv('TZ', 'UTC');
    const a2025 = makeId('2025-12-15T09:00:00Z', 1);
    const { view, root } = await setupView({ [a2025]: { text: 'Winter #snow' } });

    // Pre-populate saved search with '#snow' to verify clicking #snow in Review does NOT toggle it to empty!
    const searchInput = root.find(el => el.cls === 'murmline-search-input')!;
    searchInput.value = '#snow';

    const navBtns = root.find(el => el.cls === 'murmline-nav')!.children;
    navBtns[2]!.click(); // Review
    await vi.waitFor(() => expect(root.find(el => el.dataset.id === a2025)).toBeDefined());

    const tagBtn = root.find(el => el.cls === 'murmline-tag' && el.textContent === '#snow')!;
    tagBtn.click();
    expect(navBtns[0]!.classList.contains('is-active')).toBe(true);
    expect(searchInput.value).toBe('#snow');
    expect(root.find(el => el.cls === 'murmline-search')!.hidden).toBe(false);

    // Go back to Review and press Mod+F -> returns to All and focuses search input!
    navBtns[2]!.click();
    const modF = (view.scope as unknown as Scope).handlers.find(h => h.modifiers.includes('Mod') && h.key === 'f')!;
    modF.callback({ preventDefault: vi.fn() });
    expect(navBtns[0]!.classList.contains('is-active')).toBe(true);
    expect(root.ownerDocument.activeElement).toBe(searchInput);
  });

  it('quotes a past record in Review, increments its follow-up count, opens follow-ups and restores focus (A12-11, A12-12)', async () => {
    vi.stubEnv('TZ', 'UTC');
    const a2025 = makeId('2025-12-15T09:00:00Z', 1);
    const { view, root, lang, recordIndex } = await setupView({
      [a2025]: { text: 'Old wish' },
    });

    const navBtns = root.find(el => el.cls === 'murmline-nav')!.children;
    navBtns[2]!.click(); // Review -> On this day
    await vi.waitFor(() => expect(root.find(el => el.dataset.id === a2025)).toBeDefined());

    // Quote the 2025 post from Review and publish
    const entry = root.find(el => el.dataset.id === a2025)!;
    entry.find(el => el.cls.includes('murmline-quote-btn'))!.click();
    const composerInput = root.find(el => el.attributes.get('placeholder') === lang.t.placeholder)!;
    composerInput.value = 'Wish came true!';
    (composerInput as unknown as { oninput?: () => void }).oninput?.();

    const postBtn = root.find(el => el.cls === 'mod-cta')!;
    postBtn.click();

    await vi.waitFor(() => {
      const countBtn = root.find(el => el.dataset.id === a2025)?.find(el => el.cls === 'murmline-quote-count');
      expect(countBtn?.hidden).toBe(false);
      expect(countBtn?.textContent).toBe('1');
    });
    // Still in Review, and notice informs that new post is in All
    expect(navBtns[2]!.classList.contains('is-active')).toBe(true);
    expect(Notice.history).toContain(lang.t.publishedInAll);

    // Click count button -> opens FollowUpsModal; Mod+Enter must NOT submit in background
    const countBtn = root.find(el => el.dataset.id === a2025)!.find(el => el.cls === 'murmline-quote-count')!;
    expect(countBtn.attributes.get('aria-label')).toBe(lang.t.viewFollowUps(1));
    countBtn.click();
    const modal = (view as unknown as { followUpsModal?: { close: () => void } }).followUpsModal;
    expect(modal).toBeDefined();

    composerInput.value = 'Should not publish while modal is open';
    (composerInput as unknown as { oninput?: () => void }).oninput?.();
    const modEnter = (view.scope as unknown as Scope).handlers.find(h => h.modifiers.includes('Mod') && h.key === 'Enter')!;
    const publishCallsBefore = (view as unknown as { store: { publish: ReturnType<typeof vi.fn> } }).store.publish.mock.calls.length;
    modEnter.callback({ target: composerInput, isComposing: false, stopPropagation: vi.fn() });
    expect((view as unknown as { store: { publish: ReturnType<typeof vi.fn> } }).store.publish.mock.calls.length).toBe(publishCallsBefore);

    modal!.close();
    expect(root.ownerDocument.activeElement).toBe(countBtn);
    expect(recordIndex.quoteCount(a2025)).toBe(1);
  });

  it('supports calendar keyboard navigation, aria attributes, and Chinese localization (A12-14)', async () => {
    vi.stubEnv('TZ', 'UTC');
    const dec14 = makeId('2026-12-14T08:00:00Z', 1);
    const { root, lang } = await setupView(
      { [dec14]: { text: '昨天写了条想法' } },
      { langCode: 'zh-CN' },
    );

    const navBtns = root.find(el => el.cls === 'murmline-nav')!.children;
    expect(navBtns.map(b => b.textContent)).toEqual([lang.t.all, lang.t.likes, lang.t.review]);

    navBtns[2]!.click(); // 回顾
    const reviewTabs = root.find(el => el.cls === 'murmline-review-nav')!.children;
    reviewTabs[1]!.click(); // 日历

    const day15 = root.find(el => el.dataset.day === '2026-12-15')!;
    const day14 = root.find(el => el.dataset.day === '2026-12-14')!;
    const day16 = root.find(el => el.dataset.day === '2026-12-16')!;

    expect(day15.attributes.get('aria-current')).toBe('date');
    expect(day15.attributes.get('aria-pressed')).toBe('true');
    expect(day15.attributes.get('tabindex')).toBe('0');
    expect(day14.classList.contains('has-records')).toBe(true);
    expect(day14.attributes.get('aria-label')).toContain(lang.t.calendarHasRecords);
    expect(day16.disabled).toBe(true);

    // ArrowLeft moves focus from 15 -> 14 without changing selection
    day15.focus();
    day15.dispatch('keydown', { key: 'ArrowLeft' });
    expect(root.ownerDocument.activeElement).toBe(day14);
    expect(day14.attributes.get('tabindex')).toBe('0');
    expect(day15.attributes.get('tabindex')).toBe('-1');
    expect(day15.attributes.get('aria-pressed')).toBe('true'); // still selected until Enter/click

    // ArrowRight back to 15, then ArrowRight again stays on 15 because 16 is future
    day14.dispatch('keydown', { key: 'ArrowRight' });
    expect(root.ownerDocument.activeElement).toBe(day15);
    day15.dispatch('keydown', { key: 'ArrowRight' });
    expect(root.ownerDocument.activeElement).toBe(day15);

    // Clicking day14 selects it and shows dec14
    day14.click();
    await vi.waitFor(() => expect(root.find(el => el.dataset.id === dec14)).toBeDefined());
    expect(day14.attributes.get('aria-pressed')).toBe('true');
  });

  it('invalidates divider headings when switching between All and Review for the same record', async () => {
    vi.stubEnv('TZ', 'UTC');
    const a2025 = makeId('2025-12-15T09:00:00Z', 1);
    const { root } = await setupView({ [a2025]: { text: 'Same record' } });

    const allDivider = root.find(el => el.dataset.id === a2025)!.find(el => el.cls === 'murmline-divider')!.textContent;
    expect(allDivider).not.toContain('1 year ago');

    // Switch to Review -> On this day -> divider must update to include '1 year ago'
    const navBtns = root.find(el => el.cls === 'murmline-nav')!.children;
    navBtns[2]!.click();
    await vi.waitFor(() => {
      const divider = root.find(el => el.dataset.id === a2025)?.find(el => el.cls === 'murmline-divider')?.textContent;
      expect(divider).toContain('1 year ago');
    });
  });
});
