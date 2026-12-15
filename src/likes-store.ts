import { isPostId } from './post';
import type { PostStore } from './post-store';

export type ScopeName = 'all' | 'liked';

export type LikesData = {
  version: 1;
  likedIds: string[];
};

export type LikesStatus = 'loading' | 'ready' | 'unavailable';

export type LikesSnapshot = {
  status: LikesStatus;
  hasConfirmed: boolean;
  likedIds: ReadonlySet<string>;
  pendingIds: ReadonlySet<string>;
  cleanupFailedIds: ReadonlySet<string>;
};

export type LikesChange = {
  changedIds: Set<string>;
  snapshot: LikesSnapshot;
};

type LikeStoreDeps = {
  loadData: () => Promise<unknown>;
  saveData: (data: unknown) => Promise<void>;
  hasFile: (id: string) => boolean;
};

type ParseResult =
  | { ok: true; ids: Set<string>; extra: Record<string, unknown> }
  | { ok: false };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseLikesData(raw: unknown): ParseResult {
  if (raw === null || raw === undefined) {
    return { ok: true, ids: new Set(), extra: {} };
  }
  if (!isPlainObject(raw)) return { ok: false };
  if (raw.version !== 1 || !Array.isArray(raw.likedIds)) return { ok: false };
  const ids = new Set<string>();
  for (const item of raw.likedIds) {
    if (typeof item !== 'string' || !isPostId(item)) return { ok: false };
    ids.add(item);
  }
  const extra: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (key !== 'version' && key !== 'likedIds') extra[key] = value;
  }
  return { ok: true, ids, extra };
}

function diffSets(a: ReadonlySet<string>, b: ReadonlySet<string>): Set<string> {
  const diff = new Set<string>();
  for (const id of a) if (!b.has(id)) diff.add(id);
  for (const id of b) if (!a.has(id)) diff.add(id);
  return diff;
}

export class LikesStore {
  private status: LikesStatus = 'loading';
  private hasConfirmed = false;
  private liked = new Set<string>();
  private extra: Record<string, unknown> = {};
  private pending = new Set<string>();
  private cleanupFailed = new Set<string>();
  private frozen = false;
  private queue: Promise<void> = Promise.resolve();
  private listeners = new Set<(change: LikesChange) => void>();
  private initStarted = false;

  constructor(private readonly deps: LikeStoreDeps) {}

  static fromPlugin(
    loadData: () => Promise<unknown>,
    saveData: (data: unknown) => Promise<void>,
    store: Pick<PostStore, 'file'>,
  ) {
    return new LikesStore({
      loadData,
      saveData,
      hasFile: id => !!store.file(id),
    });
  }

  get snapshot(): LikesSnapshot {
    return {
      status: this.status,
      hasConfirmed: this.hasConfirmed,
      likedIds: this.liked,
      pendingIds: this.pending,
      cleanupFailedIds: this.cleanupFailed,
    };
  }

  isLiked(id: string): boolean {
    return this.liked.has(id);
  }

  isPending(id: string): boolean {
    return this.pending.has(id);
  }

  get isAvailable(): boolean {
    return this.status === 'ready' && !this.frozen;
  }

  subscribe(listener: (change: LikesChange) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private emit(changedIds: Set<string>) {
    const change: LikesChange = { changedIds, snapshot: this.snapshot };
    for (const listener of [...this.listeners]) listener(change);
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.then(() => undefined, () => undefined);
    return run;
  }

  ensureLoaded(): Promise<boolean> {
    if (!this.initStarted) {
      this.initStarted = true;
      return this.reload();
    }
    if (this.status === 'ready' && !this.frozen) return Promise.resolve(true);
    return this.queue.then(() => this.status === 'ready' && !this.frozen);
  }

  reload(): Promise<boolean> {
    this.initStarted = true;
    return this.enqueue(async () => {
      try {
        const raw = await this.deps.loadData();
        const parsed = parseLikesData(raw);
        if (!parsed.ok) {
          this.status = 'unavailable';
          this.emit(new Set());
          return false;
        }
        const diff = diffSets(this.liked, parsed.ids);
        this.liked = parsed.ids;
        this.extra = parsed.extra;
        this.hasConfirmed = true;
        this.status = 'ready';
        this.frozen = false;
        for (const id of [...this.cleanupFailed]) {
          if (!this.liked.has(id)) this.cleanupFailed.delete(id);
        }
        this.emit(diff);
        return true;
      } catch {
        this.status = 'unavailable';
        this.emit(new Set());
        return false;
      }
    });
  }

  setLiked(id: string, desired: boolean): Promise<'ok' | 'noop' | 'unavailable' | 'missing' | 'error'> {
    if (!isPostId(id) || this.pending.has(id)) return Promise.resolve('noop');
    if (this.status !== 'ready' || this.frozen) return Promise.resolve('unavailable');
    this.pending.add(id);
    this.emit(new Set([id]));

    return this.enqueue(async () => {
      try {
        if (this.status !== 'ready' || this.frozen) return 'unavailable';
        if (desired && !this.deps.hasFile(id)) return 'missing';
        if (this.liked.has(id) === desired) {
          if (!desired) this.cleanupFailed.delete(id);
          return 'noop';
        }
        const next = new Set(this.liked);
        if (desired) next.add(id);
        else next.delete(id);
        const payload: LikesData & Record<string, unknown> = {
          ...this.extra,
          version: 1,
          likedIds: [...next],
        };
        try {
          await this.deps.saveData(payload);
          this.liked = next;
          if (!desired) this.cleanupFailed.delete(id);
          this.emit(new Set([id]));
          return 'ok';
        } catch {
          return await this.reconcileAfterSaveError(id, desired);
        }
      } finally {
        this.pending.delete(id);
        this.emit(new Set([id]));
      }
    });
  }

  removeAfterDelete(id: string): Promise<'ok' | 'noop' | 'error'> {
    if (!isPostId(id)) return Promise.resolve('noop');
    return this.enqueue(async () => {
      if (this.status === 'loading') {
        try {
          const raw = await this.deps.loadData();
          const parsed = parseLikesData(raw);
          if (!parsed.ok) {
            this.status = 'unavailable';
            this.cleanupFailed.add(id);
            this.emit(new Set([id]));
            return 'error';
          }
          this.liked = parsed.ids;
          this.extra = parsed.extra;
          this.hasConfirmed = true;
          this.status = 'ready';
          this.frozen = false;
        } catch {
          this.status = 'unavailable';
          this.cleanupFailed.add(id);
          this.emit(new Set([id]));
          return 'error';
        }
      }
      if (this.status !== 'ready' || this.frozen) {
        this.cleanupFailed.add(id);
        this.emit(new Set([id]));
        return 'error';
      }
      if (!this.liked.has(id)) {
        this.cleanupFailed.delete(id);
        return 'noop';
      }
      const next = new Set(this.liked);
      next.delete(id);
      const payload: LikesData & Record<string, unknown> = {
        ...this.extra,
        version: 1,
        likedIds: [...next],
      };
      try {
        await this.deps.saveData(payload);
        this.liked = next;
        this.cleanupFailed.delete(id);
        this.emit(new Set([id]));
        return 'ok';
      } catch {
        const result = await this.reconcileAfterSaveError(id, false);
        if (result === 'ok') {
          this.cleanupFailed.delete(id);
          return 'ok';
        }
        this.cleanupFailed.add(id);
        this.emit(new Set([id]));
        return 'error';
      }
    });
  }

  async retryCleanup(id: string): Promise<'ok' | 'noop' | 'error'> {
    if (this.status !== 'ready' || this.frozen) {
      const loaded = await this.reload();
      if (!loaded) return 'error';
    }
    return this.removeAfterDelete(id);
  }

  private async reconcileAfterSaveError(id: string, desired: boolean): Promise<'ok' | 'error'> {
    try {
      const raw = await this.deps.loadData();
      const parsed = parseLikesData(raw);
      if (!parsed.ok) {
        this.frozen = true;
        this.status = 'unavailable';
        this.emit(new Set());
        return 'error';
      }
      const diff = diffSets(this.liked, parsed.ids);
      this.liked = parsed.ids;
      this.extra = parsed.extra;
      this.hasConfirmed = true;
      this.status = 'ready';
      this.frozen = false;
      if (diff.size) this.emit(diff);
      if (this.liked.has(id) === desired) {
        if (!desired) this.cleanupFailed.delete(id);
        return 'ok';
      }
      return 'error';
    } catch {
      this.frozen = true;
      this.status = 'unavailable';
      this.emit(new Set());
      return 'error';
    }
  }
}
