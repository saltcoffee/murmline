import type { App, TFile } from 'obsidian';
import type { Row } from './feed';
import { isValidTagBody, rankTags, tokenizeBody, type TagEntry } from './post';
import { PostError, type PostStore } from './post-store';

type Store = Pick<PostStore, 'list' | 'file' | 'readPost'>;
type FileStamp = { file: TFile; ctime: number; mtime: number; size: number };
type ValidatedEntry = { stamp: FileStamp; tags: string[] | null };

function stampOf(file: TFile): FileStamp {
  const { ctime, mtime, size } = file.stat;
  return { file, ctime, mtime, size };
}

function sameStamp(a: FileStamp, b: TFile) {
  return a.file === b && a.ctime === b.stat.ctime && a.mtime === b.stat.mtime && a.size === b.stat.size;
}

function extractTags(text: string): string[] {
  const tags: string[] = [];
  for (const token of tokenizeBody(text)) {
    if (token.type === 'tag') tags.push(token.value);
  }
  return tags;
}

export class TagIndex {
  private entries: TagEntry[] = [];
  private dirty = true;
  private recent = new Map<string, string>();
  private validated = new Map<string, ValidatedEntry>();
  private pending = new Map<string, TFile>();
  private validating = false;
  private generation = 0;

  constructor(
    private app: App,
    private store: Store,
    private loadedRows: () => Iterable<Row>,
    private onUpdate?: () => void,
    private isAlive: () => boolean = () => true,
  ) {}

  remember(id: string, text: string) {
    this.recent.set(id, text);
    this.dirty = true;
  }

  invalidate() {
    this.dirty = true;
  }

  query(prefix: string, limit = 8): TagEntry[] {
    if (this.dirty) this.rebuild();
    return rankTags(this.entries, prefix, limit);
  }

  private rebuild() {
    const byKey = new Map<string, TagEntry>();
    const seenIds = new Set<string>();
    const toValidate = new Map<string, TFile>();

    const record = (id: string, rawTags: Iterable<string>) => {
      const perPost = new Map<string, string>();
      for (const raw of rawTags) {
        if (!raw.startsWith('#') || !isValidTagBody(raw.slice(1))) continue;
        const key = raw.toLowerCase();
        if (!perPost.has(key)) perPost.set(key, raw);
      }
      for (const [key, tag] of perPost) {
        const existing = byKey.get(key);
        if (!existing) {
          byKey.set(key, { tag, count: 1, latestId: id });
        } else {
          existing.count += 1;
          if (id > existing.latestId) {
            existing.latestId = id;
            existing.tag = tag;
          }
        }
      }
    };

    for (const row of this.loadedRows()) {
      if (!('text' in row) || seenIds.has(row.id)) continue;
      seenIds.add(row.id);
      this.recent.delete(row.id);
      const tags = extractTags(row.text);
      const file = this.store.file(row.id);
      if (file) this.validated.set(row.id, { stamp: stampOf(file), tags });
      record(row.id, tags);
    }

    for (const [id, text] of this.recent) {
      if (seenIds.has(id)) continue;
      if (!this.store.file(id)) { this.recent.delete(id); continue; }
      seenIds.add(id);
      record(id, extractTags(text));
    }

    let ids: string[];
    let listed = false;
    try { ids = this.store.list(); listed = true; }
    catch { ids = []; }

    const activeIds = listed ? new Set(ids) : null;
    if (activeIds) {
      for (const id of this.validated.keys()) {
        if (!activeIds.has(id)) this.validated.delete(id);
      }
    }

    for (const id of ids) {
      if (seenIds.has(id)) continue;
      seenIds.add(id);
      const file = this.store.file(id);
      if (!file) continue;
      const cached = this.validated.get(id);
      if (cached && sameStamp(cached.stamp, file)) {
        if (cached.tags?.length) record(id, cached.tags);
        continue;
      }
      const meta = this.app.metadataCache.getFileCache(file);
      if (!meta?.tags?.length) continue;
      toValidate.set(id, file);
    }

    this.entries = [...byKey.values()];
    this.dirty = !listed;
    if (toValidate.size) this.scheduleValidation(toValidate);
  }

  private scheduleValidation(items: Map<string, TFile>) {
    for (const [id, file] of items) this.pending.set(id, file);
    if (this.validating) return;
    this.validating = true;
    const gen = ++this.generation;
    void this.runValidation(gen);
  }

  private async runValidation(gen: number) {
    let changed = false;
    try {
      while (this.pending.size && this.isAlive() && gen === this.generation) {
        const next = this.pending.entries().next().value as [string, TFile];
        const [id, file] = next;
        this.pending.delete(id);
        const current = this.store.file(id);
        if (!current || current !== file) continue;
        const stamp = stampOf(current);
        const existing = this.validated.get(id);
        if (existing && sameStamp(existing.stamp, current)) continue;
        try {
          const post = await this.store.readPost(id);
          if (!this.isAlive() || gen !== this.generation) return;
          const latest = this.store.file(id);
          if (!latest || !sameStamp(stamp, latest)) continue;
          const tags = post ? extractTags(post.text) : null;
          this.validated.set(id, { stamp, tags });
          if (tags?.length) changed = true;
        } catch (error) {
          if (!this.isAlive() || gen !== this.generation) return;
          if (error instanceof PostError && error.reason === 'invalid') {
            const latest = this.store.file(id);
            if (latest && sameStamp(stamp, latest)) {
              this.validated.set(id, { stamp, tags: null });
            }
          }
        }
      }
    } finally {
      this.validating = false;
    }
    if (changed && this.isAlive()) {
      this.dirty = true;
      this.onUpdate?.();
    }
  }
}
