import { ItemView, Menu, Notice, Scope, setIcon, TFile, type TAbstractFile, type WorkspaceLeaf } from 'obsidian';
import { Composer } from './composer';
import { ComposerSession } from './composer-session';
import { DeleteModal } from './delete-modal';
import { errorDetail, Feed, type SearchBegin } from './feed';
import type { Language } from './i18n';
import { LikesStore, type LikesChange, type ScopeName } from './likes-store';
import { NoteIndex } from './note-suggest';
import { createdAt, dayKey, localTime, matchesQuery, parseQuery, Post, postPath, ROOT, splitLinkpath } from './post';
import { CREATED, isDatedPostPath, PostStore } from './post-store';
import { RecordIndex } from './record-index';
import { TagIndex } from './tag-index';
import { TagSuggest } from './tag-suggest';
import { TimelineList } from './timeline-list';

export const VIEW = 'murmline-timeline';

let labelSeq = 0;
const nextLabelId = (prefix: string) => 'murmline-' + prefix + '-' + (++labelSeq);

export type TimelineViewDeps = {
  likes?: LikesStore;
  recordIndex?: RecordIndex;
  session?: ComposerSession;
  noteIndex?: NoteIndex;
  onViewOpen?: (view: TimelineView) => void;
  onViewClose?: (view: TimelineView) => void;
  onDeleted?: (id: string) => void;
  centralEvents?: boolean;
};

export class TimelineView extends ItemView {
  private readonly feed: Feed;
  private readonly likes: LikesStore;
  private readonly recordIndex: RecordIndex;
  private readonly session: ComposerSession;
  private readonly noteIndex: NoteIndex;
  private readonly ownsLikes: boolean;
  private readonly ownsRecordIndex: boolean;
  private readonly ownsSession: boolean;
  private readonly instanceId = 'timeline-' + (++labelSeq);

  private tagIndex!: TagIndex;
  private composer!: Composer;
  private searchSuggest?: TagSuggest;
  private list!: TimelineList;
  private status!: HTMLElement;
  private older!: HTMLButtonElement;
  private navEl!: HTMLElement;
  private allBtn!: HTMLButtonElement;
  private likedBtn!: HTMLButtonElement;
  private noticeBar!: HTMLElement;
  private searchBar!: HTMLElement;
  private searchInput!: HTMLInputElement;
  private searchClear!: HTMLButtonElement;
  private searchStatus!: HTMLElement;
  private modal?: DeleteModal;
  private unsubLikes?: () => void;
  private unsubIndex?: () => void;
  private unsubSession?: () => void;

  private dirty = new Set<string>();
  private queuedChanges = false;
  private serial = Promise.resolve();
  private live = false;
  private timelineReady = false;
  private timelinePageInFlight = false;
  private filterReady = false;
  private indexStarted = false;
  private scopeName: ScopeName = 'all';
  private failedFilter?: { scope: ScopeName; query: string };
  private pendingUnlikeFocus?: { id: string; neighbors: Array<string | undefined>; sessionToken: number };
  private lastComposerLocked = false;
  private pageToken?: number;
  private pageFocus?: string | null;
  private searchComposing = false;
  private pageError = '';
  private flushError = '';
  private clock = '';
  private searchTimer?: number;
  private filterLoading = false;
  private filterError = false;

  constructor(
    leaf: WorkspaceLeaf,
    private store: PostStore,
    private lang: Language,
    private readonly deps: TimelineViewDeps = {},
  ) {
    super(leaf);
    this.feed = new Feed(store);
    this.ownsLikes = !deps.likes;
    this.likes = deps.likes ?? LikesStore.fromPlugin(async () => null, async () => {}, store);
    this.ownsRecordIndex = !deps.recordIndex;
    this.recordIndex = deps.recordIndex ?? new RecordIndex(store);
    this.noteIndex = deps.noteIndex ?? new NoteIndex(this.app);
    this.ownsSession = !deps.session;
    this.session = deps.session ?? new ComposerSession({
      app: this.app,
      store,
      messages: lang.t,
      storage: { load: () => null, save: () => {} },
      onPublished: (post, text) => {
        this.handlePublished(post, text);
      },
    });

    this.scope = new Scope(this.app.scope);
    this.scope.register(['Mod'], 'Enter', event => {
      if (!this.composer || event.target !== this.composer.input || event.isComposing || this.composer.isComposing) return;
      event.stopPropagation();
      void this.composer.submit();
      return false;
    });
    this.scope.register(['Mod'], 'f', event => {
      if (!this.searchInput || this.searchBar.hidden) return;
      event.preventDefault();
      this.searchInput.focus();
      this.searchInput.select();
      return false;
    });
    this.scope.register([], 'Escape', event => {
      if (event.isComposing || this.searchComposing || this.composer?.isComposing) return;
      if (this.composer && event.target === this.composer.input && this.composer.suggest.isOpen) {
        event.stopPropagation();
        this.composer.suggest.close(true);
        return false;
      }
      if (event.target !== this.searchInput) return;
      event.stopPropagation();
      if (this.searchSuggest?.isOpen) {
        this.searchSuggest.close(true);
        return false;
      }
      if (this.searchInput.value) {
        this.searchInput.value = '';
        this.applyFilter(this.scopeName, '');
      } else this.focusComposer();
      return false;
    });
  }

  getViewType() { return VIEW; }
  getDisplayText() { return 'Murmline'; }
  override getIcon() { return 'feather'; }

  override async onOpen() {
    this.live = true;
    const { t } = this.lang;
    this.tagIndex = new TagIndex(
      this.app,
      this.store,
      () => this.feed.cachedRows,
      () => this.refreshOpenSuggest(),
      () => this.live,
    );

    const root = this.contentEl;
    root.empty();
    root.addClass('murmline-view');
    const column = root.createDiv({ cls: 'murmline-column' });
    const header = column.createDiv({ cls: 'murmline-header' });
    const brand = header.createDiv({ cls: 'murmline-brand' });
    const brandIcon = brand.createSpan({ cls: 'murmline-brand-icon', attr: { 'aria-hidden': 'true' } });
    setIcon(brandIcon, 'feather');
    brand.createEl('h2', { cls: 'murmline-brand-title', text: 'Murmline' });

    this.searchBar = header.createDiv({ cls: 'murmline-search' });
    this.searchBar.hidden = true;
    const searchIcon = this.searchBar.createSpan({ cls: 'murmline-search-icon', attr: { 'aria-hidden': 'true' } });
    setIcon(searchIcon, 'search');
    const searchId = nextLabelId('search');
    this.searchBar.createEl('label', { cls: 'murmline-sr-only', text: t.searchPlaceholder, attr: { for: searchId } });
    this.searchInput = this.searchBar.createEl('input', {
      cls: 'murmline-search-input',
      attr: { id: searchId, role: 'searchbox', inputmode: 'search', placeholder: t.searchPlaceholder },
    });
    this.searchClear = this.searchBar.createEl('button', {
      cls: 'clickable-icon murmline-search-clear', attr: { 'aria-label': t.clearSearch, type: 'button' },
    });
    setIcon(this.searchClear, 'x');
    this.searchClear.hidden = true;
    this.searchClear.onclick = () => {
      this.searchSuggest?.close();
      this.searchInput.value = '';
      this.updateSearchClear();
      this.searchInput.focus();
      this.applyFilter(this.scopeName, '');
    };
    this.searchSuggest = new TagSuggest({
      input: this.searchInput,
      host: this.searchBar,
      allowCjkBreak: false,
      isComposing: () => this.searchComposing,
      listLabel: t.tagSuggestions,
      lookup: prefix => this.tagIndex.query(prefix),
      onSelect: () => {
        this.updateSearchClear();
        this.applyFilter(this.scopeName, this.searchInput.value);
        this.searchInput.focus();
      },
    });
    this.searchInput.oninput = () => { this.updateSearchClear(); this.scheduleSearch(false); };
    this.registerDomEvent(this.searchBar, 'compositionstart', () => {
      this.searchComposing = true;
      this.searchSuggest?.close();
    });
    this.registerDomEvent(this.searchBar, 'compositionend', () => {
      this.searchComposing = false;
      if (this.contentEl.ownerDocument.activeElement === this.searchInput) this.searchSuggest?.refresh();
    });
    this.registerDomEvent(this.searchBar, 'focusout', () => {
      if (this.searchComposing) this.searchComposing = false;
    });

    this.composer = new Composer({
      app: this.app,
      host: column,
      lang: this.lang,
      session: this.session,
      tagIndex: this.tagIndex,
      noteIndex: this.noteIndex,
      source: 'timeline',
      instanceId: this.instanceId,
      onPublished: (post, text) => {
        this.notifyPublishVisibility(post, text);
        this.focusComposer();
      },
    });

    this.navEl = column.createEl('nav', { cls: 'murmline-nav', attr: { 'aria-label': t.navLabel } });
    this.allBtn = this.navEl.createEl('button', {
      cls: 'murmline-nav-btn is-active',
      text: t.all,
      attr: { type: 'button', 'aria-current': 'page' },
    });
    this.likedBtn = this.navEl.createEl('button', {
      cls: 'murmline-nav-btn',
      text: t.likes,
      attr: { type: 'button' },
    });
    this.allBtn.onclick = () => this.switchScope('all');
    this.likedBtn.onclick = () => this.switchScope('liked');

    this.noticeBar = column.createDiv({ cls: 'murmline-banners', attr: { role: 'status', 'aria-live': 'polite' } });
    this.noticeBar.hidden = true;

    this.searchStatus = column.createDiv({ cls: 'murmline-search-status', attr: { role: 'status', 'aria-live': 'polite' } });
    this.searchStatus.hidden = true;

    this.list = new TimelineList(column.createDiv(), root, this.lang, {
      menu: (post, button) => this.menu(post, button),
      retry: id => void this.run(async () => { await this.feed.reload(id); this.tagIndex.invalidate(); }),
      quote: id => this.revealQuote(id),
      retryQuote: id => void this.run(async () => { await this.feed.retryQuote(id); }),
      tag: tag => this.toggleTag(tag),
      wikilink: (linkpath, sourceId) => void this.openWikilink(linkpath, sourceId),
      toggleLike: (id, desired) => void this.toggleLike(id, desired),
      startQuote: post => this.startQuote(post),
    });

    this.status = column.createDiv({ cls: 'murmline-status', attr: { role: 'status' } });
    this.older = column.createEl('button', { cls: 'murmline-older', attr: { type: 'button' } });
    this.older.hidden = true;
    this.older.onclick = event => this.olderAction(event.detail === 0);

    this.unsubLikes = this.likes.subscribe(change => this.onLikesChanged(change));
    this.unsubIndex = this.recordIndex.subscribe(() => { if (this.live) this.render(); });
    this.lastComposerLocked = this.session.isLocked;
    this.unsubSession = this.session.subscribe(() => {
      const locked = this.session.isLocked;
      if (this.live && locked !== this.lastComposerLocked) {
        this.lastComposerLocked = locked;
        this.render();
      }
    });

    const win = root.ownerDocument.defaultView!;
    this.registerDomEvent(win, 'focus', () => this.checkClock());
    this.registerDomEvent(root.ownerDocument, 'visibilitychange', () => this.checkClock());
    this.registerInterval(win.setInterval(() => this.checkClock(), 30_000));
    this.checkClock();
    this.deps.onViewOpen?.(this);

    void this.likes.ensureLoaded();

    this.app.workspace.onLayoutReady(() => {
      if (!this.live) return;
      if (!this.deps.centralEvents) {
        const vault = this.app.vault;
        this.registerEvent(vault.on('create', file => this.handleVaultFile(file, file.path)));
        this.registerEvent(vault.on('modify', file => this.handleVaultFile(file, file.path)));
        this.registerEvent(vault.on('delete', file => this.handleVaultFile(file, file.path, true)));
        this.registerEvent(vault.on('rename', (file, oldPath) => {
          this.handleVaultFile(file, oldPath, true);
          this.handleVaultFile(file, file.path);
        }));
        this.registerEvent(this.app.metadataCache.on('changed', (file, _data, cache) => {
          this.handleMetadataChanged(file, cache.frontmatter?.[CREATED]);
        }));
        this.registerEvent(this.app.metadataCache.on('resolved', () => {
          this.handleMetadataResolved();
        }));
      }
      this.page();
    });
  }

  handleVaultFile(file: TAbstractFile, path: string, moved = false) {
    if (!this.live) return;
    if (file instanceof TFile && path.endsWith('.md')) this.noteIndex.invalidate();
    const id = file instanceof TFile ? this.store.idAt(file, path) : null;
    this.change(path, id, moved);
    if (!this.deps.centralEvents) {
      const unknown = file instanceof TFile && !moved && !id && isDatedPostPath(path) ? [file] : undefined;
      if (id || path === ROOT || /^Murmline\/\d{4}-\d\d$/.test(path) || unknown) {
        this.recordIndex.notifyChange(id ? [id] : [path], unknown);
      }
    }
  }

  handleMetadataChanged(file: TFile, stamp: unknown) {
    if (!this.live) return;
    if (file.path.startsWith(ROOT + '/')) this.tagIndex.invalidate();
    const ids = this.deps.centralEvents ? [] : this.store.metadataChanged(file, stamp);
    for (const id of ids) this.change(file.path, id);
    if (!this.deps.centralEvents && ids.length) this.recordIndex.notifyChange(ids);
  }

  handleMetadataResolved() {
    if (!this.live) return;
    this.tagIndex.invalidate();
    if (!this.deps.centralEvents) this.recordIndex.notifyMetadataResolved();
  }

  handlePublished(post: Post, text: string) {
    if (!this.live) return;
    this.tagIndex.remember(post.id, text);
    this.change(postPath(post.id), post.id);
    if (!this.deps.centralEvents) this.recordIndex.notifyPublished(post.id, post.quoteId);
  }

  handleExternalChange(path: string, id: string | null, moved = false) {
    this.change(path, id, moved);
  }

  private notifyPublishVisibility(post: Post, text: string) {
    const { t } = this.lang;
    const query = parseQuery(this.searchInput.value);
    const matchesSearch = !query || matchesQuery(text, query);
    if (this.scopeName === 'liked') {
      new Notice(matchesSearch ? t.publishedInAll : t.publishedClearSearch);
    } else if (!matchesSearch) {
      new Notice(t.publishedClearSearch);
    }
    void post;
  }

  private switchScope(next: ScopeName) {
    if (this.scopeName === next) return;
    this.applyFilter(next, this.searchInput.value);
  }

  private async toggleLike(id: string, desired: boolean) {
    const sessionToken = this.feed.session;
    const ids = [...this.feed.rows.keys()].sort().reverse();
    const idx = ids.indexOf(id);
    const neighbors = [ids[idx + 1], ids[idx - 1]];
    if (!desired && this.scopeName === 'liked') {
      this.pendingUnlikeFocus = { id, neighbors, sessionToken };
    }

    const result = await this.likes.setLiked(id, desired);
    if (!this.live) return;
    if (result !== 'ok') {
      if (this.pendingUnlikeFocus?.id === id) this.pendingUnlikeFocus = undefined;
    }
    if (result === 'error' || result === 'unavailable') {
      new Notice(this.lang.t.likeSaveError);
    }
  }

  private onLikesChanged(change: LikesChange) {
    if (!this.live) return;
    if (this.scopeName === 'liked' && change.changedIds.size) {
      const token = this.feed.session;
      const changedIds = new Set(change.changedIds);
      const likedIds = new Set(change.snapshot.likedIds);
      const focusPlan = this.pendingUnlikeFocus;
      const shouldRestoreFocus = !!focusPlan
        && focusPlan.sessionToken === token
        && changedIds.has(focusPlan.id)
        && !likedIds.has(focusPlan.id)
        && this.list.hasFocusIn(focusPlan.id);
      if (focusPlan && changedIds.has(focusPlan.id) && !likedIds.has(focusPlan.id)) {
        this.pendingUnlikeFocus = undefined;
      }

      void this.run(async () => {
        if (token !== this.feed.session || this.scopeName !== 'liked') return;
        await this.feed.likesChanged(changedIds, likedIds, () => this.live && token === this.feed.session);
      }, token).then(() => {
        if (!shouldRestoreFocus || !focusPlan || !this.live || this.scopeName !== 'liked' || this.feed.session !== token) return;
        if (!focusPlan.neighbors.some(nid => nid && this.list.focusLike(nid))) {
          this.likedBtn.focus({ preventScroll: true });
        }
      });
      return;
    }
    this.render();
  }

  private checkClock() {
    if (!this.live || this.contentEl.ownerDocument.hidden) return;
    const clock = Intl.DateTimeFormat().resolvedOptions().timeZone + '/' + dayKey(new Date());
    if (clock !== this.clock) {
      this.clock = clock;
      this.composer?.refreshClock();
      this.render();
    }
  }

  private describeLoadError(error: unknown) {
    return [this.lang.t.loadError, errorDetail(error, this.lang.t)].filter(Boolean).join(' ');
  }

  private run(task: () => Promise<void>, token?: number) {
    this.serial = this.serial.then(async () => {
      if (!this.live) return;
      try { await task(); }
      catch (error) {
        if (token === undefined || token === this.feed.session) this.pageError = this.describeLoadError(error);
      }
      if (this.live) this.render();
    });
    return this.serial;
  }

  private change(path: string, id: string | null, moved = false) {
    if (!this.live || !(path === ROOT || /^Murmline\/\d{4}-\d\d$/.test(path) || id)) return;
    this.tagIndex.invalidate();
    this.dirty.add(id ?? path);
    if (!this.queuedChanges) {
      this.queuedChanges = true;
      void this.run(async () => {
        this.queuedChanges = false;
        await this.flush();
      });
    }
    if (!this.deps.centralEvents) this.session.quoteTargetChanged(path, moved);
    this.modal?.changed(path, moved);
  }

  private async flush() {
    const paths = this.dirty;
    this.dirty = new Set();
    try { await this.feed.changed(paths, () => this.live); }
    catch (error) {
      for (const path of paths) this.dirty.add(path);
      this.flushError = this.describeLoadError(error);
      return false;
    }
    this.tagIndex.invalidate();
    this.flushError = '';
    this.refreshOpenSuggest();
    return true;
  }

  private refreshOpenSuggest() {
    if (!this.live) return;
    const active = this.contentEl.ownerDocument.activeElement;
    if (this.composer && active === this.composer.input) this.composer.refreshSuggest();
    else if (active === this.searchInput) this.searchSuggest?.refresh(false);
  }

  private ensureIndexStarted() {
    if (this.indexStarted || !this.live) return;
    this.indexStarted = true;
    this.recordIndex.start(this.feed.verifiedSeeds);
  }

  private page(keyboard = false) {
    const token = this.feed.session;
    if (this.pageToken === token || this.filterLoading) return;
    const isInitialTimeline = !this.feed.filtered && !this.timelineReady;
    if (isInitialTimeline && this.timelinePageInFlight) return;
    this.pageToken = token;
    this.pageError = '';
    if (isInitialTimeline) this.timelinePageInFlight = true;
    this.render();
    void this.run(async () => {
      try {
        if (token !== this.feed.session) return;
        if (this.dirty.size && (!await this.flush() || token !== this.feed.session)) return;
        const isFiltered = this.feed.filtered;
        const needPage = isFiltered ? this.feed.more : (!this.timelineReady || this.feed.more);
        const first = needPage ? await this.feed.page(() => this.live, token) : undefined;
        if (!isFiltered && this.live) this.timelineReady = true;
        if (token === this.feed.session) {
          if (isFiltered) this.filterReady = true;
          this.ensureIndexStarted();
        }
        this.tagIndex.invalidate();
        if (keyboard && token === this.feed.session) {
          this.pageFocus = first ?? [...this.feed.rows.keys()].sort()[0] ?? null;
        }
      } finally {
        if (isInitialTimeline) this.timelinePageInFlight = false;
        if (this.pageToken === token) this.pageToken = undefined;
      }
    }, token);
  }

  private olderAction(keyboard: boolean) {
    if (this.pageError && this.filterError && this.failedFilter) {
      const target = this.failedFilter;
      this.applyFilter(target.scope, target.query);
      return;
    }
    this.page(keyboard);
  }

  private render() {
    const likesSnap = this.likes.snapshot;
    this.list.render(this.feed.rows, this.clock, {
      isLiked: id => this.likes.isLiked(id),
      isLikePending: id => this.likes.isPending(id),
      likesAvailable: this.likes.isAvailable,
      likesHasConfirmed: likesSnap.hasConfirmed,
      quoteCount: id => this.recordIndex.quoteCount(id),
      quoteDisabled: this.session.isLocked,
    });

    this.renderNav();
    this.renderBanners(likesSnap, this.recordIndex.failedCount);

    const { t } = this.lang;
    const filtered = this.feed.filtered;
    const hasQuery = this.feed.hasQuery;
    const paging = this.pageToken === this.feed.session || (!filtered && this.timelinePageInFlight);
    const ready = filtered ? this.filterReady : this.timelineReady;
    const likesWaiting = this.scopeName === 'liked' && likesSnap.status === 'loading';
    const likesFailedUnconfirmed = this.scopeName === 'liked' && likesSnap.status === 'unavailable' && !likesSnap.hasConfirmed;
    const partialErrors = filtered ? this.feed.searchErrorCount : 0;
    const loading = paging || !ready || this.filterLoading || likesWaiting;
    const error = this.pageError || (paging ? '' : this.flushError);

    let message = '';
    if (error) message = error;
    else if (!hasQuery && !likesFailedUnconfirmed) {
      if (loading) message = t.loading;
      else if (!this.feed.rows.size && partialErrors === 0) message = this.scopeName === 'liked' ? t.likesEmpty : t.empty;
    }
    if (this.status.textContent !== message) this.status.setText(message);

    this.renderSearch(filtered, hasQuery, loading, error, likesFailedUnconfirmed, partialErrors);

    if (!paging) {
      if (this.pageFocus !== undefined && this.contentEl.ownerDocument.activeElement === this.older) {
        if (this.pageFocus) this.list.focus(this.pageFocus, false);
        else this.focusComposer();
      }
      this.pageFocus = undefined;
    }
    if (this.filterLoading || likesWaiting) this.older.hidden = true;
    else if (!paging) this.older.hidden = !error && (!ready || !this.feed.more);
    this.older.setAttribute('aria-disabled', String(paging));
    this.older.setText(paging ? t.loading : error ? t.retry : t.earlier);
  }

  private renderNav() {
    const isAll = this.scopeName === 'all';
    this.allBtn.classList.toggle('is-active', isAll);
    this.likedBtn.classList.toggle('is-active', !isAll);
    if (isAll) {
      this.allBtn.setAttribute('aria-current', 'page');
      this.likedBtn.removeAttribute('aria-current');
    } else {
      this.likedBtn.setAttribute('aria-current', 'page');
      this.allBtn.removeAttribute('aria-current');
    }
  }

  private renderBanners(likesSnap: LikesChange['snapshot'], indexFailedCount: number) {
    const { t } = this.lang;
    this.noticeBar.empty();
    let count = 0;

    if (likesSnap.status === 'unavailable') {
      const row = this.noticeBar.createDiv({ cls: 'murmline-banner' });
      row.createSpan({ text: t.likesLoadError });
      const retry = row.createEl('button', { cls: 'murmline-banner-action', text: t.retry, attr: { type: 'button' } });
      retry.onclick = () => void this.likes.reload();
      count++;
    }

    if (likesSnap.cleanupFailedIds.size > 0) {
      const ids = [...likesSnap.cleanupFailedIds];
      const row = this.noticeBar.createDiv({ cls: 'murmline-banner' });
      row.createSpan({ text: t.deleteLikeCleanupError });
      const retry = row.createEl('button', { cls: 'murmline-banner-action', text: t.retry, attr: { type: 'button' } });
      retry.onclick = () => { for (const id of ids) void this.likes.retryCleanup(id); };
      count++;
    }

    if (indexFailedCount > 0) {
      const row = this.noticeBar.createDiv({ cls: 'murmline-banner' });
      row.createSpan({ text: t.quoteIndexError });
      const retry = row.createEl('button', { cls: 'murmline-banner-action', text: t.retry, attr: { type: 'button' } });
      retry.onclick = () => this.recordIndex.retry();
      count++;
    }

    this.noticeBar.hidden = count === 0;
  }

  private renderSearch(
    filtered: boolean,
    hasQuery: boolean,
    loading: boolean,
    error: string,
    likesFailedUnconfirmed: boolean,
    partialErrors: number,
  ) {
    const { t } = this.lang;
    const hasContent = this.feed.rows.size > 0 || (this.timelineReady && this.feed.more) || this.scopeName === 'liked';
    this.searchBar.hidden = !hasQuery && !hasContent;
    if (this.searchBar.hidden) this.searchSuggest?.close();
    let status = '';
    if (hasQuery && !error && !likesFailedUnconfirmed) {
      if (loading) status = t.searching;
      else if (!this.feed.rows.size && partialErrors === 0) status = t.noResults;
    }
    if (filtered && partialErrors) status = [status, t.searchPartial(partialErrors)].filter(Boolean).join(' ');
    if (filtered && partialErrors && !loading) {
      this.searchStatus.empty();
      this.searchStatus.createSpan({ text: status });
      const retry = this.searchStatus.createEl('button', {
        cls: 'murmline-banner-action',
        text: t.retry,
        attr: { type: 'button' },
      });
      retry.onclick = () => this.applyFilter(this.scopeName, this.searchInput.value);
    } else if (this.searchStatus.children.length || this.searchStatus.textContent !== status) {
      this.searchStatus.empty();
      this.searchStatus.setText(status);
    }
    this.searchStatus.hidden = !status;
    this.updateSearchClear();
  }

  private updateSearchClear() {
    this.searchClear.hidden = this.searchInput.value.length === 0;
  }

  private scheduleSearch(immediate: boolean) {
    const win = this.contentEl.ownerDocument.defaultView!;
    if (this.searchTimer !== undefined) { win.clearTimeout(this.searchTimer); this.searchTimer = undefined; }
    const value = this.searchInput.value;
    this.searchTimer = win.setTimeout(() => {
      this.searchTimer = undefined;
      this.applyFilter(this.scopeName, value);
    }, immediate ? 0 : 180);
  }

  private applyFilter(nextScope: ScopeName, value: string) {
    this.pageError = '';
    this.filterError = false;
    this.failedFilter = undefined;
    if (this.searchTimer !== undefined) {
      this.contentEl.ownerDocument.defaultView?.clearTimeout(this.searchTimer);
      this.searchTimer = undefined;
    }
    let result: SearchBegin;
    try {
      result = this.feed.begin(value, nextScope, this.likes.snapshot.likedIds);
    } catch (error) {
      this.filterLoading = false;
      this.filterError = true;
      this.failedFilter = { scope: nextScope, query: value };
      this.pageError = this.describeLoadError(error);
      this.render();
      return;
    }
    this.scopeName = nextScope;
    const token = result.token;
    this.pageToken = undefined;
    this.filterLoading = result.filtered;
    this.filterReady = !result.filtered;
    this.render();

    if (!result.filtered) {
      if (!this.timelineReady && !this.timelinePageInFlight) this.page();
      return;
    }

    void this.run(async () => {
      let activeToken = token;
      try {
        if (nextScope === 'liked' && this.likes.snapshot.status === 'loading') {
          await this.likes.ensureLoaded();
          if (this.feed.session !== token || !this.live) return;
          const refreshed = this.feed.begin(value, nextScope, this.likes.snapshot.likedIds);
          activeToken = refreshed.token;
          await this.feed.page(() => this.live && this.feed.session === activeToken, activeToken);
          if (this.feed.session === activeToken) {
            this.filterReady = true;
            this.ensureIndexStarted();
          }
          return;
        }
        await this.feed.page(() => this.live && this.feed.session === activeToken, activeToken);
        if (this.feed.session === activeToken) {
          this.filterReady = true;
          this.ensureIndexStarted();
        }
      } finally {
        if (this.feed.session === activeToken) this.filterLoading = false;
      }
    }, token);
  }

  private toggleTag(value: string) {
    this.searchSuggest?.close();
    const next = this.searchInput.value.trim().toLowerCase() === value.toLowerCase() ? '' : value;
    this.searchInput.value = next;
    this.updateSearchClear();
    this.searchInput.focus();
    this.applyFilter(this.scopeName, next);
  }

  focusComposer() {
    this.contentEl.scrollTop = 0;
    this.composer?.focus();
  }

  private startQuote(post: Post) {
    if (this.session.isLocked) return;
    this.session.setQuote(post.id, post.text);
    this.focusComposer();
  }

  private revealQuote(id: string) {
    if (this.list.reveal(id)) return;
    const file = this.store.file(id);
    if (file) void this.openFile(file);
    else new Notice(this.lang.t.gone);
  }

  private async openFile(file: TFile) {
    try { await this.app.workspace.getLeaf('tab').openFile(file); }
    catch { new Notice(this.lang.t.gone); }
  }

  private async openWikilink(linkpath: string, sourceId: string) {
    const { path } = splitLinkpath(linkpath);
    const sourcePath = postPath(sourceId);
    const dest = path
      ? this.app.metadataCache.getFirstLinkpathDest(path, sourcePath)
      : this.store.file(sourceId);
    if (!dest) {
      new Notice(this.lang.t.linkMissing);
      return;
    }
    try {
      await this.app.workspace.openLinkText(linkpath, sourcePath, 'tab');
    } catch {
      new Notice(this.lang.t.linkMissing);
    }
  }

  private stamp(id: string) {
    const date = createdAt(id);
    const pad = (n: number) => String(n).padStart(2, '0');
    return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) + ' ' + localTime(date);
  }

  private async copyText(post: Post) {
    const { t } = this.lang;
    try { await navigator.clipboard.writeText(post.text); new Notice(t.copiedText); }
    catch { new Notice(t.copyError); }
  }

  private async copyLink(post: Post) {
    const { t } = this.lang;
    const file = this.store.file(post.id);
    if (!file) { new Notice(t.gone); return; }
    const alias = this.stamp(post.id);
    try {
      const link = this.app.fileManager.generateMarkdownLink(file, '', undefined, alias);
      await navigator.clipboard.writeText(link);
      new Notice(t.copiedLink);
    } catch { new Notice(t.copyError); }
  }

  private async openSource(post: Post) {
    const { t } = this.lang;
    const file = this.store.file(post.id);
    if (!file) { new Notice(t.gone); return; }
    try { await this.app.workspace.getLeaf('tab').openFile(file); }
    catch { new Notice(t.gone); }
  }

  private menu(post: Post, button: HTMLButtonElement) {
    const { t } = this.lang;
    const menu = new Menu();
    menu.addItem(item => item.setTitle(t.copyText).setIcon('copy').onClick(() => void this.copyText(post)));
    menu.addItem(item => item.setTitle(t.copyLink).setIcon('link').onClick(() => void this.copyLink(post)));
    menu.addItem(item => item.setTitle(t.openSource).setIcon('file-text').onClick(() => void this.openSource(post)));
    menu.addSeparator();
    menu.addItem(item => item.setTitle(t.remove).setIcon('trash-2').onClick(() => this.confirmDelete(post)));
    const rect = button.getBoundingClientRect();
    menu.showAtPosition({ x: rect.left, y: rect.bottom }, button.ownerDocument);
  }

  private confirmDelete(post: Post) {
    const target = this.store.file(post.id);
    if (!target) { new Notice(this.lang.t.gone); return; }
    const ids = [...this.feed.rows.keys()].sort().reverse();
    const index = ids.indexOf(post.id);
    const neighbors = [ids[index + 1], ids[index - 1]];
    this.modal = new DeleteModal(
      this.store,
      this.lang,
      post,
      target,
      deleted => {
        this.modal = undefined;
        if (!this.live) return;
        if (deleted) this.change(postPath(post.id), post.id, true);
        void this.serial.then(() => {
          if (!this.live) return;
          const candidates = deleted ? neighbors : [post.id, ...neighbors];
          if (!candidates.some(id => id && this.list.focus(id))) this.focusComposer();
        });
      },
      id => {
        if (this.deps.onDeleted) this.deps.onDeleted(id);
        else void this.likes.removeAfterDelete(id);
      },
    );
    this.modal.open();
  }

  override async onClose() {
    this.live = false;
    if (this.searchTimer !== undefined) {
      this.contentEl.ownerDocument.defaultView?.clearTimeout(this.searchTimer);
      this.searchTimer = undefined;
    }
    this.unsubLikes?.();
    this.unsubIndex?.();
    this.unsubSession?.();
    this.session.flushSave();
    this.composer?.destroy();
    this.searchSuggest?.destroy();
    this.list?.clear();
    this.modal?.closeWithView();
    if (this.ownsRecordIndex) this.recordIndex.stop();
    if (this.ownsSession) this.session.dispose();
    if (this.ownsLikes) { /* no-op */ }
    this.deps.onViewClose?.(this);
    this.contentEl.empty();
  }
}
