import { TFile, type App } from 'obsidian';
import { errorDetail } from './feed';
import type { Messages } from './i18n';
import { draft, inspect, isPostId, postPath, type Post } from './post';
import { PostError, type PostStore } from './post-store';

export const DRAFT_STORAGE_KEY = 'murmline:draft:v1';
const SAVE_DEBOUNCE_MS = 250;

export type LocalDraft = { version: 1; text: string; quoteId?: string; pendingId?: string };
export type QuotePreview = { id: string; status: 'loading' | 'ok' | 'missing' | 'error'; text?: string };
export type PendingState = 'idle' | 'submitting' | 'checking' | 'needs-check' | 'conflict';
export type PublishSource = 'timeline' | 'quick-modal' | 'verify';
export type ComposerChange = { sourceId?: string; snapshot: ComposerSnapshot };
type StorageAdapter = { load: (key: string) => unknown; save: (key: string, data: unknown) => void };
type TimerAdapter = {
  setTimeout: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimeout: (id: ReturnType<typeof setTimeout>) => void;
};
type CleanupTarget = {
  draftRevision: number;
  pendingId: string;
  text: string;
  quoteId?: string;
  hadSavedPending: boolean;
};

export type ComposerSnapshot = {
  text: string;
  quote?: QuotePreview;
  pendingId?: string;
  pendingState: PendingState;
  conflictPath?: string;
  saveError: boolean;
  loadError: boolean;
  submitError: string;
  pendingLimited: boolean;
  cleanupFailed: boolean;
  activeOwner?: string;
  draftRevision: number;
};

export type ComposerSessionOptions = {
  app: App;
  store: PostStore;
  messages: Messages;
  storage?: StorageAdapter;
  timers?: TimerAdapter;
  isVaultReady?: () => boolean;
  onPublished?: (post: Post, text: string, source: PublishSource, cleanupFailed: boolean) => void;
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseLocalDraft(raw: unknown): { ok: true; draft: LocalDraft | null } | { ok: false } {
  if (raw === null || raw === undefined) return { ok: true, draft: null };
  if (!isPlainObject(raw)) return { ok: false };
  if (raw.version !== 1 || typeof raw.text !== 'string') return { ok: false };
  if (raw.quoteId !== undefined && (typeof raw.quoteId !== 'string' || !isPostId(raw.quoteId))) return { ok: false };
  if (raw.pendingId !== undefined && (typeof raw.pendingId !== 'string' || !isPostId(raw.pendingId))) return { ok: false };
  if (raw.quoteId !== undefined && raw.pendingId !== undefined && raw.quoteId === raw.pendingId) return { ok: false };
  return {
    ok: true,
    draft: {
      version: 1,
      text: raw.text,
      ...(raw.quoteId !== undefined ? { quoteId: raw.quoteId } : {}),
      ...(raw.pendingId !== undefined ? { pendingId: raw.pendingId } : {}),
    },
  };
}

export class ComposerSession {
  private readonly storage: StorageAdapter;
  private readonly timers: TimerAdapter;
  private readonly isVaultReady: () => boolean;
  private readonly listeners = new Set<(change: ComposerChange) => void>();

  private initialized = false;
  private disposed = false;
  private dirty = false;
  private text = '';
  private quote?: QuotePreview;
  private pendingId?: string;
  private pendingState: PendingState = 'idle';
  private conflictPath?: string;
  private saveError = false;
  private loadError = false;
  private corruptedOnDisk = false;
  private submitError = '';
  private pendingLimited = false;
  private cleanupFailed?: CleanupTarget;
  private activeOwner?: string;
  private draftRevision = 0;
  private quoteRevision = 0;
  private saveTimer?: ReturnType<typeof setTimeout>;

  constructor(private readonly options: ComposerSessionOptions) {
    this.storage = options.storage ?? {
      load: key => options.app.loadLocalStorage(key),
      save: (key, data) => options.app.saveLocalStorage(key, data),
    };
    this.timers = options.timers ?? {
      setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
      clearTimeout: id => globalThis.clearTimeout(id),
    };
    this.isVaultReady = options.isVaultReady ?? (() => true);
  }

  get snapshot(): ComposerSnapshot {
    return {
      text: this.text,
      quote: this.quote ? { ...this.quote } : undefined,
      pendingId: this.pendingId,
      pendingState: this.pendingState,
      conflictPath: this.conflictPath,
      saveError: this.saveError,
      loadError: this.loadError,
      submitError: this.submitError,
      pendingLimited: this.pendingLimited,
      cleanupFailed: !!this.cleanupFailed,
      activeOwner: this.activeOwner,
      draftRevision: this.draftRevision,
    };
  }

  get isLocked(): boolean {
    return this.pendingState !== 'idle';
  }

  subscribe(listener: (change: ComposerChange) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private emit(sourceId?: string) {
    if (this.disposed) return;
    const change: ComposerChange = { sourceId, snapshot: this.snapshot };
    for (const listener of [...this.listeners]) listener(change);
  }

  ensureInitialized() {
    if (this.initialized || this.disposed) return;
    this.initialized = true;
    try {
      const raw = this.storage.load(DRAFT_STORAGE_KEY);
      const parsed = parseLocalDraft(raw);
      if (!parsed.ok) {
        this.loadError = true;
        this.corruptedOnDisk = true;
        this.emit();
        return;
      }
      const loaded = parsed.draft;
      if (!loaded) return;
      this.text = loaded.text;
      if (loaded.quoteId) {
        this.quote = { id: loaded.quoteId, status: 'loading' };
        void this.refreshQuotePreview();
      }
      if (loaded.pendingId && loaded.pendingId[13] === '@' && inspect(loaded.text).valid) {
        this.pendingId = loaded.pendingId;
        this.emit();
        void this.verifyPending('verify');
      } else {
        this.emit();
      }
    } catch {
      this.loadError = true;
      this.corruptedOnDisk = true;
      this.emit();
    }
  }

  claimOwner(ownerId: string) {
    this.ensureInitialized();
    this.flushSave();
    this.activeOwner = ownerId;
    this.emit();
  }

  releaseOwner(ownerId: string) {
    if (this.activeOwner !== ownerId) return;
    this.flushSave();
    this.activeOwner = undefined;
    this.emit();
  }

  private markEdited() {
    this.pendingId = undefined;
    this.submitError = '';
    this.pendingLimited = false;
    this.loadError = false;
    this.corruptedOnDisk = false;
    this.cleanupFailed = undefined;
    this.dirty = true;
    this.draftRevision++;
  }

  setText(value: string, sourceId?: string, immediate = false) {
    if (this.disposed || this.isLocked) return;
    this.ensureInitialized();
    if (value === this.text) {
      if (immediate) this.flushSave();
      return;
    }
    this.text = value;
    this.markEdited();
    if (immediate) this.flushSave();
    else this.scheduleSave();
    this.emit(sourceId);
  }

  setQuote(id: string, knownText?: string) {
    if (this.disposed || this.isLocked || !isPostId(id)) return;
    this.ensureInitialized();
    this.quoteRevision++;
    this.quote = knownText !== undefined
      ? { id, status: 'ok', text: knownText }
      : { id, status: 'loading' };
    this.markEdited();
    this.flushSave();
    this.emit();
    if (knownText === undefined) void this.refreshQuotePreview();
  }

  clearQuote() {
    if (this.disposed || this.isLocked || !this.quote) return;
    this.ensureInitialized();
    this.quoteRevision++;
    this.quote = undefined;
    this.markEdited();
    this.flushSave();
    this.emit();
  }

  async refreshQuotePreview() {
    const current = this.quote;
    if (!current || this.disposed) return;
    const rev = ++this.quoteRevision;
    const id = current.id;
    try {
      const post = await this.options.store.readPost(id, true);
      if (this.disposed || this.quoteRevision !== rev || this.quote?.id !== id) return;
      this.quote = post
        ? { id, status: 'ok', text: post.text }
        : { id, status: 'missing' };
      this.emit();
    } catch (error) {
      if (this.disposed || this.quoteRevision !== rev || this.quote?.id !== id) return;
      if (error instanceof PostError && error.reason === 'invalid') {
        this.quote = { id, status: 'missing' };
      } else {
        this.quote = this.options.store.file(id)
          ? { id, status: 'error' }
          : { id, status: 'missing' };
      }
      this.emit();
    }
  }

  quoteTargetChanged(path: string, moved: boolean) {
    const current = this.quote;
    if (!current || this.disposed) return;
    const qpath = postPath(current.id);
    if (path !== qpath && !qpath.startsWith(path + '/')) return;
    if (moved || !this.options.store.file(current.id)) {
      this.quoteRevision++;
      if (current.status !== 'missing') {
        this.quote = { id: current.id, status: 'missing' };
        this.emit();
      }
    } else {
      void this.refreshQuotePreview();
    }
  }

  private cancelTimer() {
    if (this.saveTimer !== undefined) {
      this.timers.clearTimeout(this.saveTimer);
      this.saveTimer = undefined;
    }
  }

  private scheduleSave() {
    this.cancelTimer();
    const rev = this.draftRevision;
    this.saveTimer = this.timers.setTimeout(() => {
      this.saveTimer = undefined;
      if (!this.disposed && this.draftRevision === rev) this.persistNow();
    }, SAVE_DEBOUNCE_MS);
  }

  flushSave(): boolean {
    this.cancelTimer();
    if (!this.initialized || this.disposed || !this.dirty || this.corruptedOnDisk || this.cleanupFailed) {
      return !this.saveError;
    }
    return this.persistNow();
  }

  retrySave(): boolean {
    this.cancelTimer();
    if (!this.initialized || this.disposed) return false;
    this.corruptedOnDisk = false;
    this.dirty = true;
    return this.persistNow();
  }

  private persistNow(): boolean {
    if (!this.initialized || this.disposed) return false;
    const payload: LocalDraft | null = this.text === '' && !this.quote && !this.pendingId
      ? null
      : {
          version: 1,
          text: this.text,
          ...(this.quote ? { quoteId: this.quote.id } : {}),
          ...(this.pendingId ? { pendingId: this.pendingId } : {}),
        };
    try {
      this.storage.save(DRAFT_STORAGE_KEY, payload);
      const changed = this.saveError;
      this.saveError = false;
      this.dirty = false;
      if (changed) this.emit();
      return true;
    } catch {
      const changed = !this.saveError;
      this.saveError = true;
      if (changed) this.emit();
      return false;
    }
  }

  async submit(source: PublishSource): Promise<{ status: 'published'; post: Post; text: string; cleanupFailed: boolean } | { status: 'failed' | 'blocked' }> {
    if (this.disposed || this.isLocked) return { status: 'blocked' };
    this.ensureInitialized();
    const body = inspect(this.text);
    if (!body.valid) return { status: 'blocked' };

    const rev = this.draftRevision;
    const rawText = this.text;
    const quoteId = this.quote?.id;
    const post: Post = this.pendingId
      ? { id: this.pendingId, text: body.text, ...(quoteId ? { quoteId } : {}) }
      : draft(body.text, quoteId);

    this.pendingState = 'submitting';
    this.submitError = '';
    this.pendingLimited = false;
    this.conflictPath = undefined;
    this.emit();

    let attemptedId = post.id;
    let hadSavedPending = false;

    try {
      await this.options.store.publish(post, id => {
        if (this.disposed) return;
        this.cancelTimer();
        attemptedId = id;
        this.pendingId = id;
        this.dirty = true;
        const ok = this.persistNow();
        if (ok) hadSavedPending = true;
        else this.pendingLimited = true;
      });
    } catch (error) {
      if (this.disposed) return { status: 'failed' };
      this.pendingId = post.id || attemptedId;
      if (error instanceof PostError && error.reason === 'invalid') {
        this.pendingState = 'idle';
        this.submitError = [this.options.messages.saveError, errorDetail(error, this.options.messages)]
          .filter(Boolean).join(' ');
        this.emit();
        return { status: 'failed' };
      }
      this.submitError = [this.options.messages.saveError, errorDetail(error, this.options.messages)]
        .filter(Boolean).join(' ');
      const verified = await this.verifyPending(source, hadSavedPending);
      if (verified === 'published') {
        return { status: 'published', post, text: body.text, cleanupFailed: !!this.cleanupFailed };
      }
      return { status: 'failed' };
    }

    if (this.disposed) return { status: 'published', post, text: body.text, cleanupFailed: false };
    this.pendingState = 'idle';
    const cleanupFailed = this.clearAfterPublish(rev, post.id, rawText, quoteId, hadSavedPending);
    this.options.onPublished?.(post, body.text, source, cleanupFailed);
    return { status: 'published', post, text: body.text, cleanupFailed };
  }

  private diskMatchesTarget(target: { pendingId: string; text: string; quoteId?: string; hadSavedPending: boolean }): boolean {
    const raw = this.storage.load(DRAFT_STORAGE_KEY);
    if (raw === null || raw === undefined) return true;
    const parsed = parseLocalDraft(raw);
    if (!parsed.ok || !parsed.draft) return false;
    const disk = parsed.draft;
    if (disk.pendingId !== undefined) {
      return disk.pendingId === target.pendingId;
    }
    if (!target.hadSavedPending) {
      return disk.text === target.text && disk.quoteId === target.quoteId;
    }
    return false;
  }

  private clearAfterPublish(
    expectedRev: number,
    publishedId: string,
    submittedText: string,
    submittedQuoteId: string | undefined,
    hadSavedPending: boolean,
  ): boolean {
    if (this.disposed || this.draftRevision !== expectedRev) return false;
    this.cancelTimer();
    this.text = '';
    this.quote = undefined;
    this.pendingId = undefined;
    this.pendingLimited = false;
    this.submitError = '';
    this.conflictPath = undefined;
    this.loadError = false;
    this.corruptedOnDisk = false;
    this.dirty = false;
    this.draftRevision++;
    const clearedRev = this.draftRevision;
    const target: CleanupTarget = {
      draftRevision: clearedRev,
      pendingId: publishedId,
      text: submittedText,
      quoteId: submittedQuoteId,
      hadSavedPending,
    };
    try {
      if (this.diskMatchesTarget(target)) {
        this.storage.save(DRAFT_STORAGE_KEY, null);
      }
      this.saveError = false;
      this.cleanupFailed = undefined;
      this.emit();
      return false;
    } catch {
      this.saveError = false;
      this.cleanupFailed = target;
      this.emit();
      return true;
    }
  }

  retryCleanup(): boolean {
    const target = this.cleanupFailed;
    if (!target || this.disposed) return true;
    if (this.draftRevision !== target.draftRevision) {
      this.cleanupFailed = undefined;
      this.emit();
      return true;
    }
    try {
      if (!this.diskMatchesTarget(target)) {
        this.cleanupFailed = undefined;
        this.emit();
        return true;
      }
      this.storage.save(DRAFT_STORAGE_KEY, null);
      this.cleanupFailed = undefined;
      this.emit();
      return true;
    } catch {
      return false;
    }
  }

  async verifyPending(
    origin: PublishSource = 'verify',
    hadSavedPending = true,
  ): Promise<'published' | 'absent' | 'needs-check' | 'conflict' | 'stale'> {
    if (this.disposed) return 'stale';
    const id = this.pendingId;
    const rev = this.draftRevision;
    const rawText = this.text;
    const quoteId = this.quote?.id;
    if (!id || !isPostId(id) || id[13] !== '@') {
      this.pendingState = 'idle';
      this.pendingId = undefined;
      this.emit();
      return 'stale';
    }
    const body = inspect(rawText);
    if (!body.valid) {
      this.pendingState = 'idle';
      this.pendingId = undefined;
      this.emit();
      return 'stale';
    }

    this.pendingState = 'checking';
    this.conflictPath = undefined;
    this.emit();

    if (!this.isVaultReady()) {
      if (this.disposed || this.draftRevision !== rev || this.pendingId !== id) return 'stale';
      this.pendingState = 'needs-check';
      this.emit();
      return 'needs-check';
    }

    const targetPath = postPath(id);
    const vault = this.options.app.vault;
    const existing = vault.getAbstractFileByPath(targetPath);

    if (existing) {
      if (!(existing instanceof TFile)) {
        if (this.disposed || this.draftRevision !== rev || this.pendingId !== id) return 'stale';
        this.pendingState = 'conflict';
        this.conflictPath = targetPath;
        this.emit();
        return 'conflict';
      }
      try {
        await this.options.store.resolveDatedFile(existing, true);
        if (this.disposed || this.draftRevision !== rev || this.pendingId !== id) return 'stale';
        const found = await this.options.store.readPost(id, true);
        if (this.disposed || this.draftRevision !== rev || this.pendingId !== id) return 'stale';
        if (found && found.text === body.text && found.quoteId === quoteId) {
          this.pendingState = 'idle';
          const post: Post = quoteId ? { id, text: body.text, quoteId } : { id, text: body.text };
          const cleanupFailed = this.clearAfterPublish(rev, id, rawText, quoteId, hadSavedPending);
          this.options.onPublished?.(post, body.text, origin, cleanupFailed);
          return 'published';
        }
        this.pendingState = 'conflict';
        this.conflictPath = targetPath;
        this.emit();
        return 'conflict';
      } catch (error) {
        if (this.disposed || this.draftRevision !== rev || this.pendingId !== id) return 'stale';
        if (error instanceof PostError && error.reason === 'invalid') {
          this.pendingState = 'conflict';
          this.conflictPath = targetPath;
          this.emit();
          return 'conflict';
        }
        this.pendingState = 'needs-check';
        this.emit();
        return 'needs-check';
      }
    }

    try {
      const adapter = vault.adapter;
      const caseInsensitive = await adapter.exists(targetPath, false);
      if (this.disposed || this.draftRevision !== rev || this.pendingId !== id) return 'stale';
      if (caseInsensitive) {
        const exact = await adapter.exists(targetPath, true);
        if (this.disposed || this.draftRevision !== rev || this.pendingId !== id) return 'stale';
        if (exact) {
          this.pendingState = 'needs-check';
          this.emit();
          return 'needs-check';
        }
      }
      this.pendingState = 'idle';
      this.emit();
      return 'absent';
    } catch {
      if (this.disposed || this.draftRevision !== rev || this.pendingId !== id) return 'stale';
      this.pendingState = 'needs-check';
      this.emit();
      return 'needs-check';
    }
  }

  keepAsNewDraft() {
    if (this.disposed) return;
    if (this.pendingState !== 'needs-check' && this.pendingState !== 'conflict') return;
    this.pendingId = undefined;
    this.pendingState = 'idle';
    this.conflictPath = undefined;
    this.submitError = '';
    this.pendingLimited = false;
    this.dirty = true;
    this.draftRevision++;
    this.flushSave();
    this.emit();
  }

  dispose() {
    this.flushSave();
    this.disposed = true;
    this.cancelTimer();
    this.listeners.clear();
  }
}
