import { getLanguage, Notice, Plugin, TFile, type TAbstractFile } from 'obsidian';
import { ComposerSession } from './composer-session';
import { language, type Language } from './i18n';
import { LikesStore } from './likes-store';
import { NoteIndex } from './note-suggest';
import { ROOT } from './post';
import { CREATED, isDatedPostPath, PostStore } from './post-store';
import { QuickCaptureModal } from './quick-capture-modal';
import { RecordIndex } from './record-index';
import { TimelineView, VIEW } from './timeline-view';

export default class Murmline extends Plugin {
  private opening?: Promise<void>;
  private lang!: Language;
  private store!: PostStore;
  private likes!: LikesStore;
  private noteIndex!: NoteIndex;
  private recordIndex!: RecordIndex;
  private session!: ComposerSession;
  private quickModal?: QuickCaptureModal;
  private readonly views = new Set<TimelineView>();
  private layoutReady = false;

  override onload() {
    this.lang = language(getLanguage());
    this.store = new PostStore(this.app);
    this.likes = LikesStore.fromPlugin(
      () => this.loadData(),
      data => this.saveData(data),
      this.store,
    );
    this.noteIndex = new NoteIndex(this.app);
    this.recordIndex = new RecordIndex(this.store, (id, path) => {
      this.session.quoteTargetChanged(path, false);
      for (const view of this.views) view.handleExternalChange(path, id);
    });
    this.session = new ComposerSession({
      app: this.app,
      store: this.store,
      messages: this.lang.t,
      isVaultReady: () => this.layoutReady,
      onPublished: (post, text, source, cleanupFailed) => {
        for (const view of this.views) view.handlePublished(post, text);
        this.recordIndex.notifyPublished(post.id, post.quoteId);
        if (source === 'verify' || (source === 'quick-modal' && !this.quickModal)) {
          new Notice(cleanupFailed ? this.lang.t.draftCleanupError : this.lang.t.publishedNotice);
        }
      },
    });

    this.registerView(VIEW, leaf => new TimelineView(leaf, this.store, this.lang, {
      likes: this.likes,
      recordIndex: this.recordIndex,
      session: this.session,
      noteIndex: this.noteIndex,
      centralEvents: true,
      onViewOpen: view => { this.views.add(view); },
      onViewClose: view => {
        this.views.delete(view);
        if (this.views.size === 0) this.recordIndex.stop();
      },
      onDeleted: id => { void this.likes.removeAfterDelete(id); },
    }));

    const capture = () => {
      this.opening ??= this.openTimeline().catch(() => { new Notice(this.lang.t.openError); })
        .finally(() => { this.opening = undefined; });
      return this.opening;
    };
    this.addCommand({ id: 'capture-thought', name: this.lang.t.capture, callback: capture });
    this.addCommand({ id: 'quick-capture', name: this.lang.t.quickCapture, callback: () => this.openQuickCapture() });
    this.addRibbonIcon('feather', this.lang.t.capture, capture);

    // Keep PostStore timestamp cache in sync even while no timeline view is open.
    this.registerEvent(this.app.metadataCache.on('changed', (file, _data, cache) => {
      const ids = this.store.metadataChanged(file, cache.frontmatter?.[CREATED]);
      if (ids.length) this.session.quoteTargetChanged(file.path, false);
      for (const view of this.views) {
        view.handleMetadataChanged(file, cache.frontmatter?.[CREATED]);
        for (const id of ids) view.handleExternalChange(file.path, id);
      }
      if (ids.length && this.recordIndex.isActive) {
        this.recordIndex.notifyChange(ids);
      }
    }));

    this.app.workspace.onLayoutReady(() => {
      this.layoutReady = true;
      if (this.session.snapshot.pendingState === 'needs-check') {
        void this.session.verifyPending();
      }
      const vault = this.app.vault;
      this.registerEvent(vault.on('create', file => this.dispatchFile(file, file.path)));
      this.registerEvent(vault.on('modify', file => this.dispatchFile(file, file.path, false, true)));
      this.registerEvent(vault.on('delete', file => this.dispatchFile(file, file.path, true)));
      this.registerEvent(vault.on('rename', (file, oldPath) => {
        this.dispatchFile(file, oldPath, true);
        this.dispatchFile(file, file.path);
      }));
      this.registerEvent(this.app.metadataCache.on('resolved', () => {
        for (const view of this.views) view.handleMetadataResolved();
        if (this.recordIndex.isActive) this.recordIndex.notifyMetadataResolved();
      }));
    });
  }

  override onExternalSettingsChange() {
    void this.likes.reload();
  }

  override onunload() {
    this.quickModal?.close();
    this.recordIndex?.stop();
    this.session?.dispose();
  }

  private dispatchFile(file: TAbstractFile, path: string, moved = false, modified = false) {
    if (file instanceof TFile && path.endsWith('.md')) this.noteIndex.invalidate();
    const prevId = file instanceof TFile ? this.store.cachedIdAt(file, path) : null;
    if (modified && file instanceof TFile) this.store.markModified(file);
    const id = file instanceof TFile ? this.store.idAt(file, path) : null;
    const fallbackId = !id && file instanceof TFile && isDatedPostPath(path) ? this.store.lastKnownIdAt(file, path) : null;
    const affectedIds = [prevId, id, fallbackId].filter((v, i, arr): v is string => !!v && arr.indexOf(v) === i);
    this.session.quoteTargetChanged(path, moved);
    if (this.recordIndex.isActive) {
      if (moved && file instanceof TFile && !id && isDatedPostPath(path)) {
        this.recordIndex.notifyRemovedFile(file, path);
      }
      const unknown = file instanceof TFile && !moved && !id && isDatedPostPath(path) ? [file] : undefined;
      if (affectedIds.length || path === ROOT || /^Murmline\/\d{4}-\d\d$/.test(path) || unknown) {
        this.recordIndex.notifyChange(affectedIds.length ? affectedIds : [path], unknown);
      }
    }
    if (affectedIds.length) {
      for (const view of this.views) {
        for (const affectedId of affectedIds) view.handleExternalChange(path, affectedId, moved);
      }
    } else {
      for (const view of this.views) view.handleExternalChange(path, null, moved);
    }
  }

  private openQuickCapture() {
    if (this.quickModal) {
      this.quickModal.focusInput();
      return;
    }
    const modal = new QuickCaptureModal({
      app: this.app,
      store: this.store,
      lang: this.lang,
      session: this.session,
      noteIndex: this.noteIndex,
      onClosed: () => {
        if (this.quickModal === modal) this.quickModal = undefined;
      },
    });
    this.quickModal = modal;
    modal.captureContext();
    modal.open();
  }

  private async openTimeline() {
    const workspace = this.app.workspace;
    let leaf = workspace.getLeavesOfType(VIEW)[0];
    if (!leaf) {
      leaf = workspace.getLeaf('tab');
      await leaf.setViewState({ type: VIEW, active: true });
    }
    await workspace.revealLeaf(leaf);
    if (leaf.view instanceof TimelineView) leaf.view.focusComposer();
  }
}
