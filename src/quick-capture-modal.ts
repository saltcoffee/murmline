import { MarkdownView, Modal, Notice, Scope, type App, type Editor, type EventRef, type TFile, type WorkspaceLeaf } from 'obsidian';
import { Composer } from './composer';
import type { ComposerSession } from './composer-session';
import type { Language } from './i18n';
import type { NoteIndex } from './note-suggest';
import type { PostStore } from './post-store';
import { TagIndex } from './tag-index';

export const QUICK_MODAL_OWNER = 'quick-capture-modal';

type EditorRange = {
  anchor: { line: number; ch: number };
  head: { line: number; ch: number };
};

type SavedEditorContext = {
  leaf: WorkspaceLeaf;
  view: MarkdownView;
  file: TFile | null;
  editor: Editor;
  selections?: EditorRange[];
};

export type QuickCaptureModalOptions = {
  app: App;
  store: PostStore;
  lang: Language;
  session: ComposerSession;
  noteIndex: NoteIndex;
  onClosed: () => void;
};

export class QuickCaptureModal extends Modal {
  private composer?: Composer;
  private tagIndex?: TagIndex;
  private live = false;
  private previousLeaf: WorkspaceLeaf | null = null;
  private previousFocus: HTMLElement | null = null;
  private savedEditor?: SavedEditorContext;
  private eventRefs: EventRef[] = [];

  constructor(private readonly options: QuickCaptureModalOptions) {
    super(options.app);
    this.scope = new Scope(this.app.scope);
    this.scope.register(['Mod'], 'Enter', event => {
      if (!this.composer || event.isComposing || this.composer.isComposing) return;
      if (event.target !== this.composer.input) return;
      event.stopPropagation();
      void this.composer.submit();
      return false;
    });
    this.scope.register([], 'Escape', event => {
      if (!this.composer || event.isComposing || this.composer.isComposing) return;
      event.stopPropagation();
      if (this.composer.suggest.isOpen) {
        this.composer.suggest.close(true);
        return false;
      }
      this.close();
      return false;
    });
  }

  captureContext() {
    const workspace = this.app.workspace;
    this.previousLeaf = workspace.activeLeaf ?? null;
    const activeEl = this.contentEl.ownerDocument.activeElement;
    this.previousFocus = typeof HTMLElement !== 'undefined' && activeEl instanceof HTMLElement ? activeEl : null;
    this.savedEditor = undefined;
    if (this.previousLeaf && this.previousLeaf.view instanceof MarkdownView) {
      const view = this.previousLeaf.view;
      const editor = view.editor;
      if (editor) {
        let selections: EditorRange[] | undefined;
        try {
          if (typeof editor.listSelections === 'function') {
            selections = editor.listSelections().map(s => ({
              anchor: { line: s.anchor.line, ch: s.anchor.ch },
              head: { line: s.head.line, ch: s.head.ch },
            }));
          } else if (typeof editor.getCursor === 'function') {
            const anchor = editor.getCursor('anchor');
            const head = editor.getCursor('head');
            if (anchor && head) {
              selections = [{ anchor: { line: anchor.line, ch: anchor.ch }, head: { line: head.line, ch: head.ch } }];
            }
          }
        } catch {
          // Ignore if editor is not in source/live-preview mode.
        }
        this.savedEditor = {
          leaf: this.previousLeaf,
          view,
          file: view.file ?? null,
          editor,
          selections,
        };
      }
    }
  }

  focusInput() {
    this.composer?.focus();
  }

  override onOpen() {
    this.live = true;
    const { app, store, lang, session, noteIndex } = this.options;
    this.titleEl.setText(lang.t.quickCapture);
    this.modalEl?.addClass?.('murmline-quick-modal');
    this.contentEl.empty();
    this.contentEl.addClass('murmline-quick-modal-content');

    session.ensureInitialized();
    session.claimOwner(QUICK_MODAL_OWNER);

    this.tagIndex = new TagIndex(
      app,
      store,
      () => [],
      () => this.composer?.refreshSuggest(),
      () => this.live,
    );

    const invalidateTags = () => {
      this.tagIndex?.invalidate();
      this.composer?.refreshSuggest();
    };
    const vault = app.vault;
    this.eventRefs.push(
      vault.on('create', invalidateTags),
      vault.on('modify', invalidateTags),
      vault.on('delete', invalidateTags),
      vault.on('rename', invalidateTags),
      app.metadataCache.on('changed', invalidateTags),
      app.metadataCache.on('resolved', invalidateTags),
    );

    this.composer = new Composer({
      app,
      host: this.contentEl,
      lang,
      session,
      tagIndex: this.tagIndex,
      noteIndex,
      source: 'quick-modal',
      instanceId: QUICK_MODAL_OWNER,
      onPublished: (_post, _text, cleanupFailed) => {
        if (!this.live) return;
        new Notice(cleanupFailed ? lang.t.draftCleanupError : lang.t.publishedNotice);
        if (!cleanupFailed) this.close();
      },
    });
    this.composer.focus();
  }

  override onClose() {
    this.live = false;
    for (const ref of this.eventRefs) {
      this.app.vault.offref?.(ref);
      this.app.metadataCache.offref?.(ref);
    }
    this.eventRefs = [];
    this.composer?.destroy();
    this.composer = undefined;
    this.tagIndex = undefined;
    this.options.session.releaseOwner(QUICK_MODAL_OWNER);
    this.contentEl.empty();
    this.restoreContext();
    this.options.onClosed();
  }

  private restoreContext() {
    const workspace = this.app.workspace;
    if (!this.previousLeaf || workspace.activeLeaf !== this.previousLeaf) return;
    const saved = this.savedEditor;
    if (saved
      && this.previousLeaf.view === saved.view
      && saved.view.file === saved.file
      && saved.view.editor === saved.editor) {
      try {
        saved.editor.focus?.();
        if (saved.selections?.length) {
          if (typeof saved.editor.setSelections === 'function') {
            saved.editor.setSelections(saved.selections);
          } else if (typeof saved.editor.setSelection === 'function') {
            saved.editor.setSelection(saved.selections[0]!.anchor, saved.selections[0]!.head);
          }
        }
        return;
      } catch {
        // Fall through to DOM focus restoration.
      }
    }
    if (this.previousFocus && this.previousFocus.isConnected) {
      this.previousFocus.focus({ preventScroll: true });
    }
  }
}
