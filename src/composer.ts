import { Notice, setIcon, TFile, type App } from 'obsidian';
import type { ComposerChange, ComposerSession, ComposerSnapshot, PublishSource } from './composer-session';
import type { Language } from './i18n';
import { createNoteProvider, type NoteIndex } from './note-suggest';
import { createdAt, dayLabel, inspect, LIMIT, localTime, type Post } from './post';
import type { TagIndex } from './tag-index';
import { createTagProvider, InputSuggest } from './tag-suggest';

let labelSeq = 0;
const nextLabelId = (prefix: string) => 'murmline-' + prefix + '-' + (++labelSeq);

export type ComposerOptions = {
  app: App;
  host: HTMLElement;
  lang: Language;
  session: ComposerSession;
  tagIndex: TagIndex;
  noteIndex: NoteIndex;
  source: PublishSource;
  instanceId: string;
  onPublished?: (post: Post, text: string, cleanupFailed: boolean) => void;
};

export class Composer {
  readonly rootEl: HTMLElement;
  readonly input: HTMLTextAreaElement;
  readonly suggest: InputSuggest;

  private readonly quoteBar: HTMLElement;
  private readonly quoteBarLabel: HTMLElement;
  private readonly quoteBarText: HTMLElement;
  private readonly quoteBarRetry: HTMLButtonElement;
  private readonly quoteBarCancel: HTMLButtonElement;
  private readonly counter: HTMLElement;
  private readonly send: HTMLButtonElement;
  private readonly feedback: HTMLElement;
  private readonly unsubscribe: () => void;

  private composing = false;
  private destroyed = false;

  private readonly onCompositionStart = () => {
    this.composing = true;
    this.suggest.close();
  };
  private readonly onCompositionEnd = () => {
    this.composing = false;
    if (!this.isReadOnly(this.options.session.snapshot)) {
      this.options.session.setText(this.input.value, this.options.instanceId);
    }
    this.updateView(this.options.session.snapshot, true);
    if (this.rootEl.ownerDocument.activeElement === this.input) {
      this.suggest.refresh(true);
    }
  };
  private readonly onFocusOut = () => {
    if (this.composing) {
      this.composing = false;
      this.updateView(this.options.session.snapshot, true);
    }
    if (!this.destroyed && !this.isReadOnly(this.options.session.snapshot)) {
      this.options.session.flushSave();
    }
  };
  private readonly onVisibilityChange = () => {
    if (this.rootEl.ownerDocument.hidden && !this.destroyed) {
      this.options.session.flushSave();
    }
  };

  constructor(private readonly options: ComposerOptions) {
    const { host, lang, session, tagIndex, noteIndex, instanceId } = options;
    const { t } = lang;
    session.ensureInitialized();

    this.rootEl = host.createDiv({ cls: 'murmline-composer' });
    const composerBox = this.rootEl.createDiv({ cls: 'murmline-composer-box' });

    this.quoteBar = composerBox.createDiv({ cls: 'murmline-quote-bar' });
    this.quoteBar.hidden = true;
    const quoteBarBody = this.quoteBar.createDiv({ cls: 'murmline-quote-bar-body' });
    this.quoteBarLabel = quoteBarBody.createDiv({ cls: 'murmline-quote-bar-label' });
    this.quoteBarText = quoteBarBody.createDiv({ cls: 'murmline-quote-bar-text' });
    this.quoteBarRetry = this.quoteBar.createEl('button', {
      cls: 'murmline-quote-retry',
      text: t.retry,
      attr: { type: 'button' },
    });
    this.quoteBarRetry.hidden = true;
    this.quoteBarRetry.onclick = () => void session.refreshQuotePreview();
    this.quoteBarCancel = this.quoteBar.createEl('button', {
      cls: 'clickable-icon murmline-quote-cancel',
      attr: { 'aria-label': t.cancelQuote, type: 'button' },
    });
    setIcon(this.quoteBarCancel, 'x');
    this.quoteBarCancel.onclick = () => {
      session.clearQuote();
      this.input.focus();
    };

    const inputId = nextLabelId('input');
    composerBox.createEl('label', { cls: 'murmline-sr-only', text: t.input, attr: { for: inputId } });
    this.input = composerBox.createEl('textarea', {
      attr: { id: inputId, placeholder: t.placeholder, rows: '2' },
    });
    const controls = composerBox.createDiv({ cls: 'murmline-controls' });
    this.counter = controls.createSpan({ cls: 'murmline-count' });
    this.send = controls.createEl('button', { cls: 'mod-cta', attr: { type: 'button' } });
    this.feedback = this.rootEl.createDiv({ attr: { role: 'status' }, cls: 'murmline-feedback' });

    this.suggest = new InputSuggest({
      input: this.input,
      host: this.rootEl,
      isComposing: () => this.composing,
      isDisabled: () => this.isReadOnly(session.snapshot),
      providers: [
        createNoteProvider({ noteIndex, listLabel: t.noteSuggestions }),
        createTagProvider({
          allowCjkBreak: true,
          suppressInWikilink: true,
          listLabel: t.tagSuggestions,
          lookup: prefix => tagIndex.query(prefix),
        }),
      ],
      onSelect: result => {
        session.setText(result.value, instanceId, true);
        this.updateView(session.snapshot, true);
        this.input.focus();
      },
    });

    this.input.oninput = () => {
      if (this.isReadOnly(session.snapshot)) return;
      session.setText(this.input.value, instanceId);
      this.updateView(session.snapshot, true);
    };
    this.send.onclick = () => void this.submit();

    this.rootEl.addEventListener('compositionstart', this.onCompositionStart);
    this.rootEl.addEventListener('compositionend', this.onCompositionEnd);
    this.rootEl.addEventListener('focusout', this.onFocusOut);
    this.rootEl.ownerDocument.addEventListener?.('visibilitychange', this.onVisibilityChange);

    this.unsubscribe = session.subscribe(change => this.onSessionChange(change));
    this.input.value = session.snapshot.text;
    this.updateView(session.snapshot, false);
  }

  get isComposing() {
    return this.composing;
  }

  focus() {
    this.input.focus({ preventScroll: true });
  }

  refreshSuggest() {
    if (!this.destroyed && this.rootEl.ownerDocument.activeElement === this.input) {
      this.suggest.refresh(false);
    }
  }

  refreshClock() {
    if (!this.destroyed && this.options.session.snapshot.quote) {
      this.renderQuoteBar(this.options.session.snapshot);
    }
  }

  async submit() {
    if (this.destroyed || this.composing || this.isReadOnly(this.options.session.snapshot)) return;
    this.suggest.close();
    const result = await this.options.session.submit(this.options.source);
    if (result.status === 'published' && !this.destroyed) {
      this.options.onPublished?.(result.post, result.text, result.cleanupFailed);
    }
  }

  private isReadOnly(snapshot: ComposerSnapshot): boolean {
    if (snapshot.pendingState !== 'idle') return true;
    if (snapshot.activeOwner && snapshot.activeOwner !== this.options.instanceId) return true;
    return false;
  }

  private onSessionChange(change: ComposerChange) {
    if (this.destroyed) return;
    const fromSelf = change.sourceId === this.options.instanceId;
    if (!fromSelf && this.input.value !== change.snapshot.text) {
      this.input.value = change.snapshot.text;
    }
    this.updateView(change.snapshot, fromSelf);
  }

  private updateView(snapshot: ComposerSnapshot, fromSelf: boolean) {
    const { t } = this.options.lang;
    const readOnly = this.isReadOnly(snapshot);
    const { count, valid } = inspect(this.input.value);
    const over = count > LIMIT;

    this.counter.setText(over ? t.over(count - LIMIT) : count + ' / ' + LIMIT);
    this.counter.toggleClass('is-over', over);
    this.counter.setAttribute('aria-live', over ? 'polite' : 'off');
    this.input.setAttribute('aria-invalid', String(over));
    this.input.readOnly = readOnly;
    this.quoteBarCancel.disabled = readOnly;
    this.send.disabled = readOnly || !valid;
    const posting = snapshot.pendingState === 'submitting';
    this.send.setText(posting ? t.posting : t.post);
    if (readOnly) this.suggest.close();

    if (typeof this.input.setCssProps === 'function' && typeof this.input.scrollHeight === 'number') {
      this.input.setCssProps({ '--murmline-composer-height': 'auto' });
      const height = Math.min(220, Math.max(56, this.input.scrollHeight));
      this.input.setCssProps({ '--murmline-composer-height': height + 'px' });
    }

    if (!fromSelf) this.renderQuoteBar(snapshot);
    this.renderFeedback(snapshot);
  }

  private quoteLabel(id: string) {
    const date = createdAt(id);
    return dayLabel(date, new Date(), this.options.lang, 'compact') + ' ' + localTime(date);
  }

  private renderQuoteBar(snapshot: ComposerSnapshot) {
    const { t } = this.options.lang;
    const quote = snapshot.quote;
    if (!quote) {
      this.quoteBar.hidden = true;
      return;
    }
    this.quoteBar.hidden = false;
    this.quoteBarRetry.hidden = quote.status !== 'error';
    if (quote.status === 'missing') {
      this.quoteBarLabel.setText(t.quoteDeleted);
      this.quoteBarText.setText('');
      this.quoteBarText.hidden = true;
    } else if (quote.status === 'error') {
      this.quoteBarLabel.setText(t.quoteFailed);
      this.quoteBarText.setText('');
      this.quoteBarText.hidden = true;
    } else if (quote.status === 'loading') {
      this.quoteBarLabel.setText(t.quoteOf(this.quoteLabel(quote.id)));
      this.quoteBarText.setText(t.loading);
      this.quoteBarText.hidden = false;
    } else {
      this.quoteBarLabel.setText(t.quoteOf(this.quoteLabel(quote.id)));
      this.quoteBarText.setText(quote.text ?? '');
      this.quoteBarText.hidden = false;
    }
  }

  private renderFeedback(snapshot: ComposerSnapshot) {
    const { t } = this.options.lang;
    const { session } = this.options;
    this.feedback.empty();

    if (snapshot.pendingState === 'checking') {
      this.feedback.createSpan({ text: t.pendingChecking });
      return;
    }

    if (snapshot.pendingState === 'needs-check') {
      this.feedback.createSpan({ text: t.pendingNeedsCheck });
      const checkBtn = this.feedback.createEl('button', {
        cls: 'murmline-feedback-action',
        text: t.checkAgain,
        attr: { type: 'button' },
      });
      checkBtn.onclick = () => void session.verifyPending();
      const keepBtn = this.feedback.createEl('button', {
        cls: 'murmline-feedback-action',
        text: t.keepAsNewDraft,
        attr: { type: 'button' },
      });
      keepBtn.onclick = () => session.keepAsNewDraft();
      return;
    }

    if (snapshot.pendingState === 'conflict') {
      this.feedback.createSpan({ text: t.pendingConflict });
      if (snapshot.conflictPath) {
        const openBtn = this.feedback.createEl('button', {
          cls: 'murmline-feedback-action',
          text: t.openConflictFile,
          attr: { type: 'button' },
        });
        openBtn.onclick = () => void this.openConflictFile(snapshot.conflictPath!);
      }
      const keepBtn = this.feedback.createEl('button', {
        cls: 'murmline-feedback-action',
        text: t.keepAsNewDraft,
        attr: { type: 'button' },
      });
      keepBtn.onclick = () => session.keepAsNewDraft();
      return;
    }

    if (snapshot.cleanupFailed) {
      this.feedback.createSpan({ text: t.draftCleanupError });
      const retryBtn = this.feedback.createEl('button', {
        cls: 'murmline-feedback-action',
        text: t.retry,
        attr: { type: 'button' },
      });
      retryBtn.onclick = () => { session.retryCleanup(); };
      return;
    }

    if (snapshot.submitError) {
      this.feedback.createSpan({ text: snapshot.submitError });
      if (snapshot.pendingLimited) {
        this.feedback.createSpan({ text: ' ' + t.draftPendingLimited });
      }
      return;
    }

    if (snapshot.saveError) {
      this.feedback.createSpan({ text: t.draftSaveError });
      const retryBtn = this.feedback.createEl('button', {
        cls: 'murmline-feedback-action',
        text: t.retry,
        attr: { type: 'button' },
      });
      retryBtn.onclick = () => { session.retrySave(); };
      return;
    }

    if (snapshot.loadError) {
      this.feedback.createSpan({ text: t.draftLoadError });
    }
  }

  private async openConflictFile(path: string) {
    const file = this.options.app.vault.getAbstractFileByPath(path);
    if (file instanceof TFile) {
      try { await this.options.app.workspace.getLeaf('tab').openFile(file); }
      catch { new Notice(this.options.lang.t.gone); }
    } else {
      new Notice(this.options.lang.t.gone);
    }
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.unsubscribe();
    this.suggest.destroy();
    this.rootEl.removeEventListener('compositionstart', this.onCompositionStart);
    this.rootEl.removeEventListener('compositionend', this.onCompositionEnd);
    this.rootEl.removeEventListener('focusout', this.onFocusOut);
    this.rootEl.ownerDocument.removeEventListener?.('visibilitychange', this.onVisibilityChange);
  }
}
