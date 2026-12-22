import { Modal, Notice, type TFile } from 'obsidian';
import { fileRevisionChanged, fileRevisionOf, type FileRevision } from './feed';
import type { Language } from './i18n';
import { createdAt, isPostId, postPath, ROOT } from './post';
import { PostError, type PostStore } from './post-store';
import type { RecordIndex } from './record-index';
import { formatDateTime } from './review';

const PAGE_SIZE = 50;

type LoadedFollowUp =
  | { id: string; text: string; revision?: FileRevision }
  | { id: string; error: unknown };

type RowDom = {
  el: HTMLElement;
  timeEl: HTMLElement;
  actionBtn: HTMLButtonElement;
  bodyEl: HTMLElement;
  rendered?: LoadedFollowUp;
  clockKey?: string;
};

type IndexLike = Pick<RecordIndex, 'snapshot' | 'directSources' | 'subscribe' | 'retry' | 'notifyChange'> & {
  reportInvalidOrMissing?: (id: string, readStamp?: FileRevision) => void;
  reportStale?: (id: string) => void;
};
type StoreLike = Pick<PostStore, 'app' | 'file' | 'readPost'> & Partial<Pick<PostStore, 'hasKnownStamp'>>;

export class FollowUpsModal extends Modal {
  private isOpen = false;
  private openedFile = false;
  private closedWithView = false;
  private requestGen = 0;
  private limit = PAGE_SIZE;
  private pendingLimit?: number;
  private loadingMore = false;
  private loadingSources = false;
  private openingSource = false;
  private clockSeq = 0;

  private originText?: string;
  private originRevision?: FileRevision;
  private originError = false;
  private originDirty = true;

  private items = new Map<string, LoadedFollowUp>();
  private orderedIds: string[] = [];
  private rowDoms = new Map<string, RowDom>();
  private dirtyIds = new Set<string>();
  private dirtyAll = false;
  private hasMore = false;
  private sourcesSignature = '';

  private unsubIndex?: () => void;

  private originMetaEl!: HTMLElement;
  private originBodyEl!: HTMLElement;
  private originErrorEl!: HTMLElement;
  private bannerEl!: HTMLElement;
  private listEl!: HTMLElement;
  private emptyEl!: HTMLElement;
  private moreBtn!: HTMLButtonElement;

  constructor(
    private readonly store: StoreLike,
    private readonly recordIndex: IndexLike,
    private readonly lang: Language,
    readonly targetId: string,
    private readonly onFinished: (opts: { openedFile: boolean; closedWithView: boolean; targetId: string }) => void,
  ) {
    super(store.app);
  }

  override onOpen() {
    const { t } = this.lang;
    this.isOpen = true;
    this.modalEl.addClass('murmline-followups-modal');
    this.contentEl.empty();
    this.contentEl.addClass('murmline-followups-content');

    const originEl = this.contentEl.createDiv({ cls: 'murmline-followup-origin' });
    const originHeader = originEl.createDiv({ cls: 'murmline-followup-origin-header' });
    originHeader.createSpan({ cls: 'murmline-followup-origin-label', text: t.originalThought });
    this.originMetaEl = originHeader.createEl('time', { cls: 'murmline-followup-time' });
    this.updateOriginTimestamp();
    this.originBodyEl = originEl.createDiv({ cls: 'murmline-followup-body' });
    this.originErrorEl = originEl.createDiv({ cls: 'murmline-followup-error' });
    this.originErrorEl.hidden = true;

    this.contentEl.createEl('hr', { cls: 'murmline-followup-divider' });

    this.bannerEl = this.contentEl.createDiv({
      cls: 'murmline-followup-banner',
      attr: { role: 'status', 'aria-live': 'polite' },
    });
    this.bannerEl.hidden = true;

    this.listEl = this.contentEl.createDiv({ cls: 'murmline-followup-list' });
    this.emptyEl = this.contentEl.createDiv({ cls: 'murmline-followup-empty', attr: { role: 'status' } });
    this.emptyEl.hidden = true;

    this.moreBtn = this.contentEl.createEl('button', {
      cls: 'murmline-followup-more',
      text: t.loadMoreFollowUps,
      attr: { type: 'button' },
    });
    this.moreBtn.hidden = true;
    this.moreBtn.onclick = () => this.loadMore();

    this.unsubIndex = this.recordIndex.subscribe(() => {
      if (!this.isOpen) return;
      this.onIndexChanged();
    });

    this.updateHeaderAndBanner();
    void this.refresh();
  }

  changed(path: string, id: string | null, moved = false) {
    if (!this.isOpen) return;
    const targetPath = postPath(this.targetId);
    let relevant = false;
    if (id === this.targetId || path === targetPath || targetPath.startsWith(path + '/')) {
      if (moved && !this.store.file(this.targetId) && !this.hasFileAtOriginPath()) {
        this.dismissOriginGone();
        return;
      }
      this.originDirty = true;
      relevant = true;
    }
    if (id && isPostId(id)) {
      if (this.items.has(id) || this.recordIndex.directSources(this.targetId).includes(id)) {
        this.dirtyIds.add(id);
        relevant = true;
      }
    } else if (path === ROOT || /^Murmline\/\d{4}-\d\d$/.test(path)) {
      this.originDirty = true;
      this.dirtyAll = true;
      relevant = true;
    }
    if (relevant) void this.refresh();
  }

  onClockChanged() {
    if (!this.isOpen) return;
    this.clockSeq++;
    this.updateOriginTimestamp();
    this.renderList();
  }
  closeWithView() { this.closedWithView = true; super.close(); }
  override onClose() {
    this.isOpen = false;
    this.requestGen++;
    this.unsubIndex?.();
    this.unsubIndex = undefined;
    this.rowDoms.clear();
    this.contentEl.empty();
    this.onFinished({ openedFile: this.openedFile, closedWithView: this.closedWithView, targetId: this.targetId });
  }
  private hasFileAtOriginPath(): boolean {
    const abs = this.store.app.vault.getAbstractFileByPath(postPath(this.targetId));
    return !!abs && typeof (abs as TFile).stat === 'object';
  }
  private isOriginPendingOrUnknown(): boolean {
    const snap = this.recordIndex.snapshot;
    if (snap.pendingIds?.has(this.targetId) || snap.failedIds?.has(this.targetId)) return true;
    const abs = this.store.app.vault.getAbstractFileByPath(postPath(this.targetId));
    if (!abs || typeof (abs as TFile).stat !== 'object') return false;
    if (!snap.listingComplete || snap.listingFailed || snap.pendingUnknownCount > 0 || snap.failedUnknownCount > 0) return true;
    return typeof this.store.hasKnownStamp === 'function' && !this.store.hasKnownStamp(abs as TFile);
  }
  private dismissOriginGone() {
    if (!this.isOpen) return;
    new Notice(this.lang.t.quoteDeleted);
    this.close();
  }
  private reportInvalid(id: string, readStamp?: FileRevision) {
    if (this.recordIndex.reportInvalidOrMissing) this.recordIndex.reportInvalidOrMissing(id, readStamp);
    else this.recordIndex.notifyChange([id]);
  }
  private reportStale(id: string) {
    if (this.recordIndex.reportStale) this.recordIndex.reportStale(id);
    else this.recordIndex.notifyChange([id]);
  }

  private onIndexChanged() {
    const snap = this.recordIndex.snapshot;
    const sources = this.recordIndex.directSources(this.targetId);
    const sig = sources.join('\n');
    const sourcesChanged = sig !== this.sourcesSignature;
    this.sourcesSignature = sig;

    const originKnownMissing = !snap.verifiedIds.has(this.targetId)
      && !this.store.file(this.targetId)
      && !this.isOriginPendingOrUnknown();
    if (originKnownMissing) {
      this.dismissOriginGone();
      return;
    }

    if (this.originRevision && fileRevisionChanged(this.originRevision, this.store.file(this.targetId))) {
      this.originDirty = true;
    }
    for (const [id, item] of this.items) {
      if ('text' in item && item.revision && fileRevisionChanged(item.revision, this.store.file(id))) {
        this.dirtyIds.add(id);
      }
    }

    if (sourcesChanged || this.originDirty || this.dirtyIds.size > 0 || this.dirtyAll) {
      void this.refresh();
    } else {
      this.updateHeaderAndBanner();
      this.renderEmpty();
    }
  }

  private loadMore() {
    if (!this.isOpen || this.loadingMore || !this.hasMore) return;
    this.loadingMore = true;
    const targetLimit = this.limit + PAGE_SIZE;
    this.pendingLimit = targetLimit;
    this.moreBtn.disabled = true;
    this.moreBtn.setText(this.lang.t.loading);
    void this.refresh(targetLimit);
  }

  private async readSourceBounded(sourceId: string, gen: number): Promise<
    | { kind: 'cancelled' } | { kind: 'ok'; item: LoadedFollowUp }
    | { kind: 'invalid'; rev?: FileRevision } | { kind: 'stale' }
  > {
    for (let attempt = 0; attempt < 2; attempt++) {
      const file = this.store.file(sourceId);
      const rev = file ? fileRevisionOf(file) : undefined;
      try {
        const post = await this.store.readPost(sourceId);
        if (!this.isOpen || gen !== this.requestGen) return { kind: 'cancelled' };
        const afterFile = this.store.file(sourceId);
        if (afterFile && rev && fileRevisionChanged(rev, afterFile)) continue;
        if (!post) return { kind: 'invalid', rev };
        if (post.quoteId !== this.targetId) return { kind: 'stale' };
        return { kind: 'ok', item: { id: sourceId, text: post.text, revision: rev } };
      } catch (error) {
        if (!this.isOpen || gen !== this.requestGen) return { kind: 'cancelled' };
        const afterFile = this.store.file(sourceId);
        if (afterFile && rev && fileRevisionChanged(rev, afterFile)) continue;
        if (error instanceof PostError && error.reason === 'invalid') return { kind: 'invalid', rev };
        if (!afterFile) return { kind: 'invalid', rev };
        return { kind: 'ok', item: { id: sourceId, error } };
      }
    }
    return { kind: 'ok', item: { id: sourceId, error: new Error('File changed during read') } };
  }

  private async refresh(targetLimit = this.pendingLimit ?? this.limit) {
    const gen = ++this.requestGen;
    this.loadingSources = true;
    this.updateHeaderAndBanner();
    this.renderEmpty();

    if (this.originDirty || this.originText === undefined) {
      const ok = await this.loadOrigin(gen);
      if (!ok || !this.isOpen || gen !== this.requestGen) return;
    }

    const sources = this.recordIndex.directSources(this.targetId);
    this.sourcesSignature = sources.join('\n');

    const nextItems = new Map<string, LoadedFollowUp>();
    const nextOrdered: string[] = [];
    const invalidFound: Array<{ id: string; rev?: FileRevision }> = [];
    const staleFound: string[] = [];
    let shownCount = 0;
    let hasMore = false;

    for (let i = 0; i < sources.length; i++) {
      if (!this.isOpen || gen !== this.requestGen) return;
      const sourceId = sources[i]!;
      if (shownCount >= targetLimit) {
        hasMore = true;
        break;
      }

      const existing = this.items.get(sourceId);
      const canReuse = !this.dirtyAll && !this.dirtyIds.has(sourceId) && existing && 'text' in existing
        && existing.revision && !fileRevisionChanged(existing.revision, this.store.file(sourceId));
      if (canReuse) {
        nextItems.set(sourceId, existing);
        nextOrdered.push(sourceId);
        shownCount++;
        continue;
      }

      const res = await this.readSourceBounded(sourceId, gen);
      if (res.kind === 'cancelled') return;
      if (res.kind === 'invalid') { invalidFound.push({ id: sourceId, rev: res.rev }); continue; }
      if (res.kind === 'stale') { staleFound.push(sourceId); continue; }
      nextItems.set(sourceId, res.item);
      nextOrdered.push(sourceId);
      shownCount++;
    }

    if (!this.isOpen || gen !== this.requestGen) return;
    this.items = nextItems;
    this.orderedIds = nextOrdered;
    this.limit = targetLimit;
    this.pendingLimit = undefined;
    this.hasMore = hasMore;
    this.loadingMore = false;
    this.loadingSources = false;
    this.dirtyAll = false;
    this.dirtyIds.clear();

    this.updateHeaderAndBanner();
    this.renderList();
    this.renderEmpty();
    this.renderMoreButton();

    for (const item of invalidFound) this.reportInvalid(item.id, item.rev);
    for (const id of staleFound) this.reportStale(id);
  }

  private async loadOrigin(gen: number): Promise<boolean> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const file = this.store.file(this.targetId);
      const rev = file ? fileRevisionOf(file) : undefined;
      try {
        const post = await this.store.readPost(this.targetId);
        if (!this.isOpen || gen !== this.requestGen) return false;
        const afterFile = this.store.file(this.targetId);
        if (afterFile && rev && fileRevisionChanged(rev, afterFile)) continue;
        if (!post) {
          if (this.isOriginPendingOrUnknown()) {
            const snap = this.recordIndex.snapshot;
            this.originError = snap.failedUnknownCount > 0 || snap.listingFailed || !!snap.failedIds?.has(this.targetId);
            this.originDirty = true;
            this.renderOrigin();
            return true;
          }
          this.dismissOriginGone();
          return false;
        }
        this.originText = post.text;
        this.originRevision = rev;
        this.originError = false;
        this.originDirty = false;
        this.renderOrigin();
        return true;
      } catch (error) {
        if (!this.isOpen || gen !== this.requestGen) return false;
        const afterFile = this.store.file(this.targetId);
        if (afterFile && rev && fileRevisionChanged(rev, afterFile)) continue;
        if (error instanceof PostError && error.reason === 'invalid') {
          this.dismissOriginGone();
          return false;
        }
        if (!afterFile && !this.isOriginPendingOrUnknown()) {
          this.dismissOriginGone();
          return false;
        }
        this.originError = true;
        this.renderOrigin();
        return true;
      }
    }
    this.originError = true;
    this.originDirty = true;
    this.renderOrigin();
    return true;
  }

  private updateOriginTimestamp() {
    const date = createdAt(this.targetId);
    this.originMetaEl.setText(formatDateTime(date, this.lang));
    this.originMetaEl.setAttribute('datetime', date.toISOString());
  }

  private renderOrigin() {
    const { t } = this.lang;
    this.originBodyEl.setText(this.originText ?? '');
    this.originErrorEl.empty();
    if (this.originError) {
      this.originErrorEl.createSpan({ text: t.readError });
      const retry = this.originErrorEl.createEl('button', {
        cls: 'murmline-banner-action',
        text: t.retry,
        attr: { type: 'button' },
      });
      retry.onclick = () => {
        this.originDirty = true;
        this.recordIndex.retry();
        void this.refresh();
      };
      this.originErrorEl.hidden = false;
    } else {
      this.originErrorEl.hidden = true;
    }
  }

  private updateHeaderAndBanner() {
    const { t } = this.lang;
    const snap = this.recordIndex.snapshot;
    const total = this.recordIndex.directSources(this.targetId).length;
    this.titleEl.setText(snap.countsReady ? t.followUpsTitle(total) : t.followUps);

    this.bannerEl.empty();
    if (!snap.countsReady) {
      if (snap.failedCount > 0) {
        const row = this.bannerEl.createDiv({ cls: 'murmline-banner' });
        row.createSpan({ text: t.reviewPartialError });
        const retry = row.createEl('button', {
          cls: 'murmline-banner-action',
          text: t.retry,
          attr: { type: 'button' },
        });
        retry.onclick = () => this.recordIndex.retry();
        this.bannerEl.hidden = false;
      } else {
        this.bannerEl.createDiv({ cls: 'murmline-status', text: t.reviewOrganizing });
        this.bannerEl.hidden = false;
      }
    } else {
      this.bannerEl.hidden = true;
    }
  }

  private createRowDom(id: string): RowDom {
    const el = this.listEl.createEl('article', { cls: 'murmline-followup-item' });
    el.dataset.id = id;
    const head = el.createDiv({ cls: 'murmline-followup-head' });
    const timeEl = head.createEl('time', { cls: 'murmline-followup-time' });
    const actionBtn = head.createEl('button', { cls: 'murmline-followup-open', attr: { type: 'button' } });
    const bodyEl = el.createDiv({ cls: 'murmline-followup-body' });
    return { el, timeEl, actionBtn, bodyEl };
  }

  private renderList() {
    const { t } = this.lang;
    const listTop = this.listEl.getBoundingClientRect().top;
    const active = this.listEl.ownerDocument.activeElement;
    let anchorId: string | null = null;
    let anchorOffset = 0;
    if (this.listEl.scrollTop > 0) {
      for (const child of this.listEl.children) {
        const id = (child as HTMLElement).dataset.id;
        if (!id || !this.items.has(id)) continue;
        const rect = child.getBoundingClientRect();
        if (rect.bottom > listTop) {
          anchorId = id;
          anchorOffset = rect.top;
          break;
        }
      }
    }

    const keep = new Set(this.orderedIds);
    for (const [id, dom] of this.rowDoms) {
      if (!keep.has(id)) {
        dom.el.remove();
        this.rowDoms.delete(id);
      }
    }

    let next = this.listEl.firstElementChild;
    let anchorEl: HTMLElement | null = null;
    const clockKey = String(this.clockSeq);

    for (const id of this.orderedIds) {
      const item = this.items.get(id);
      if (!item) continue;
      const dom = this.rowDoms.get(id) ?? this.createRowDom(id);
      this.rowDoms.set(id, dom);
      if (dom.el !== next) this.listEl.insertBefore(dom.el, next);
      next = dom.el.nextElementSibling;
      if (id === anchorId) anchorEl = dom.el;

      if (dom.clockKey !== clockKey) {
        const date = createdAt(id);
        dom.timeEl.setText(formatDateTime(date, this.lang));
        dom.timeEl.setAttribute('datetime', date.toISOString());
        dom.clockKey = clockKey;
      }

      if (dom.rendered === item) continue;
      dom.rendered = item;

      if ('text' in item) {
        dom.actionBtn.classList.remove('murmline-banner-action');
        dom.actionBtn.classList.add('murmline-followup-open');
        dom.actionBtn.setText(t.openSource);
        dom.actionBtn.onclick = () => void this.openSourceFile(id, dom.actionBtn);
        dom.bodyEl.classList.remove('is-error');
        dom.bodyEl.setText(item.text);
      } else {
        dom.actionBtn.classList.remove('murmline-followup-open');
        dom.actionBtn.classList.add('murmline-banner-action');
        dom.actionBtn.setText(t.retry);
        dom.actionBtn.onclick = () => {
          this.dirtyIds.add(id);
          void this.refresh();
        };
        dom.bodyEl.classList.add('is-error');
        dom.bodyEl.setText(t.readError);
      }
    }

    if (active && this.listEl.contains(active) && active !== this.listEl.ownerDocument.activeElement) {
      (active as HTMLElement).focus({ preventScroll: true });
    }
    if (anchorEl) {
      this.listEl.scrollTop += anchorEl.getBoundingClientRect().top - anchorOffset;
    }
  }

  private renderEmpty() {
    const { t } = this.lang;
    const snap = this.recordIndex.snapshot;
    const sources = this.recordIndex.directSources(this.targetId);
    const showEmpty = snap.countsReady && !this.loadingSources && sources.length === 0 && this.orderedIds.length === 0;
    this.emptyEl.hidden = !showEmpty;
    if (showEmpty) this.emptyEl.setText(t.followUpsEmpty);
  }

  private renderMoreButton() {
    const { t } = this.lang;
    this.moreBtn.hidden = !this.hasMore && !this.loadingMore;
    this.moreBtn.disabled = this.loadingMore;
    this.moreBtn.setText(this.loadingMore ? t.loading : t.loadMoreFollowUps);
  }

  private async openSourceFile(sourceId: string, button: HTMLButtonElement) {
    if (!this.isOpen || this.openingSource) return;
    const { t } = this.lang;
    const originalFile = this.store.file(sourceId);
    if (!originalFile) {
      new Notice(t.followUpStale);
      this.dirtyIds.add(sourceId);
      void this.refresh();
      return;
    }

    this.openingSource = true;
    button.disabled = true;
    const gen = this.requestGen;
    const startRev = fileRevisionOf(originalFile);
    try {
      const fresh = await this.store.readPost(sourceId, true);
      if (!this.isOpen) return;
      const latestFile = this.store.file(sourceId);
      const unchanged = latestFile === originalFile && !fileRevisionChanged(startRev, latestFile);
      if (gen !== this.requestGen || !unchanged) {
        // Stale preflight for an older modal generation or replaced file: never invalidate the new record.
        new Notice(t.followUpStale);
        if (gen === this.requestGen) {
          this.dirtyIds.add(sourceId);
          void this.refresh();
        }
        return;
      }
      const stillDirectSource = this.recordIndex.directSources(this.targetId).includes(sourceId);
      if (!stillDirectSource || !fresh || fresh.quoteId !== this.targetId) {
        new Notice(t.followUpStale);
        this.dirtyIds.add(sourceId);
        if (!fresh) this.reportInvalid(sourceId, startRev);
        else if (fresh.quoteId !== this.targetId) this.reportStale(sourceId);
        void this.refresh();
        return;
      }
      await this.store.app.workspace.getLeaf('tab').openFile(originalFile);
      if (!this.isOpen) return;
      this.openedFile = true;
      this.close();
    } catch (error) {
      if (!this.isOpen) return;
      const latestFile = this.store.file(sourceId);
      const unchanged = latestFile === originalFile && !fileRevisionChanged(startRev, latestFile);
      if (error instanceof PostError && error.reason === 'invalid') {
        new Notice(t.followUpStale);
        if (gen === this.requestGen && unchanged) {
          this.dirtyIds.add(sourceId);
          this.reportInvalid(sourceId, startRev);
          void this.refresh();
        }
        return;
      }
      new Notice(t.followUpOpenError);
    } finally {
      this.openingSource = false;
      if (this.isOpen) button.disabled = false;
    }
  }
}
