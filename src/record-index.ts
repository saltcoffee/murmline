import type { TFile } from 'obsidian';
import type { VerifiedSeed } from './feed';
import { isPostId, postPath, ROOT } from './post';
import { isDatedPostPath, PostError, type PostStore } from './post-store';

export type VerifiedPost = { quoteId?: string };
export type VerifiedById = Map<string, VerifiedPost>;
export type SourcesByTarget = Map<string, Set<string>>;

export type VerifiedDelta = {
  fromRevision: number;
  toRevision: number;
  added: readonly string[];
  removed: readonly string[];
};

export type RecordIndexSnapshot = {
  revision: number;
  verifiedRevision?: number;
  verifiedDelta?: VerifiedDelta;
  verifiedIds: ReadonlySet<string>;
  sourcesByTarget: ReadonlyMap<string, ReadonlySet<string>>;
  pendingOrFailedIds: ReadonlySet<string>;
  pendingIds: ReadonlySet<string>;
  failedIds: ReadonlySet<string>;
  pendingUnknownCount: number;
  failedUnknownCount: number;
  listingComplete: boolean;
  hasUnknownIdentity: boolean;
  failedCount: number;
  listingFailed: boolean;
  countsReady: boolean;
};

type FileStamp = { file: TFile; ctime: number; mtime: number; size: number };

type Store = Pick<PostStore, 'list' | 'file' | 'readPost'> & Partial<Pick<PostStore, 'listWithUnknown' | 'resolveDatedFile' | 'idAt' | 'hasKnownStamp'>> & {
  app?: { vault: { getAbstractFileByPath: (path: string) => unknown } };
};

const BATCH_SIZE = 40;

function stampOf(file: TFile): FileStamp {
  const stat = file.stat;
  return { file, ctime: stat?.ctime ?? 0, mtime: stat?.mtime ?? 0, size: stat?.size ?? 0 };
}

function sameStamp(a: FileStamp, b: TFile): boolean {
  const stat = b.stat;
  return a.file === b
    && a.ctime === (stat?.ctime ?? 0)
    && a.mtime === (stat?.mtime ?? 0)
    && a.size === (stat?.size ?? 0);
}

function sameMetadata(a: FileStamp, b: TFile): boolean {
  const stat = b.stat;
  return a.file.path === b.path
    && a.ctime === (stat?.ctime ?? 0)
    && a.mtime === (stat?.mtime ?? 0)
    && a.size === (stat?.size ?? 0);
}

function inFolders(id: string, folders: Set<string>): boolean {
  if (folders.has(ROOT)) return true;
  const path = postPath(id);
  return folders.has(path.slice(0, path.lastIndexOf('/')));
}

export class RecordIndex {
  private readonly verifiedById: VerifiedById = new Map();
  private readonly sourcesByTarget: SourcesByTarget = new Map();
  private readonly fileStamps = new Map<string, FileStamp>();
  private readonly idRevisions = new Map<string, number>();
  private readonly pending = new Set<string>();
  private readonly failed = new Set<string>();
  private readonly unknownFiles = new Set<TFile>();
  private readonly failedUnknownFiles = new Set<TFile>();
  private readonly listeners = new Set<(snapshot: RecordIndexSnapshot) => void>();

  private active = false;
  private running = false;
  private inFlightId: string | null = null;
  private inFlightUnknown = false;
  private generation = 0;
  private revision = 0;
  private verifiedRevision = 0;
  private pendingAdded = new Set<string>();
  private pendingRemoved = new Set<string>();
  private lastVerifiedDelta?: VerifiedDelta;
  private listingComplete = false;
  private listingFailed = false;
  private needsRescan = false;
  private cachedSnapshot?: RecordIndexSnapshot;

  constructor(
    private readonly store: Store,
    private readonly onIdentityResolved?: (id: string, path: string) => void,
  ) {}

  get isActive() {
    return this.active;
  }

  get countsReady(): boolean {
    return this.listingComplete
      && !this.listingFailed
      && this.unknownFiles.size === 0
      && this.failedUnknownFiles.size === 0
      && !this.inFlightUnknown
      && this.pending.size === 0
      && this.inFlightId === null
      && this.failed.size === 0;
  }

  get failedCount(): number {
    return this.failed.size + this.failedUnknownFiles.size + (this.listingFailed ? 1 : 0);
  }

  get snapshot(): RecordIndexSnapshot {
    if (this.cachedSnapshot && this.cachedSnapshot.revision === this.revision) {
      return this.cachedSnapshot;
    }
    const pendingIds = new Set<string>(this.pending);
    if (this.inFlightId) pendingIds.add(this.inFlightId);
    const failedIds = new Set<string>(this.failed);
    const pendingOrFailedIds = new Set<string>([...pendingIds, ...failedIds]);
    const pendingUnknownCount = this.unknownFiles.size + (this.inFlightUnknown ? 1 : 0);
    const failedUnknownCount = this.failedUnknownFiles.size;
    const hasUnknownIdentity = pendingUnknownCount > 0 || failedUnknownCount > 0;
    const snap: RecordIndexSnapshot = {
      revision: this.revision,
      verifiedRevision: this.verifiedRevision,
      verifiedDelta: this.lastVerifiedDelta,
      verifiedIds: new Set(this.verifiedById.keys()),
      sourcesByTarget: this.sourcesByTarget,
      pendingOrFailedIds,
      pendingIds,
      failedIds,
      pendingUnknownCount,
      failedUnknownCount,
      listingComplete: this.listingComplete,
      hasUnknownIdentity,
      failedCount: this.failedCount,
      listingFailed: this.listingFailed,
      countsReady: this.countsReady,
    };
    this.cachedSnapshot = snap;
    return snap;
  }

  quoteCount(targetId: string): number | undefined {
    if (!this.countsReady) return undefined;
    return this.sourcesByTarget.get(targetId)?.size ?? 0;
  }

  directSources(targetId: string): string[] {
    const sources = this.sourcesByTarget.get(targetId);
    return sources ? [...sources].sort() : [];
  }

  reportInvalidOrMissing(id: string, readStamp?: FileStamp) {
    if (!this.active) return;
    const latest = this.store.file(id);
    if (!latest) {
      this.bumpId(id);
      const hadPending = this.pending.delete(id);
      const hadFailed = this.failed.delete(id);
      const hadVerified = this.removeVerified(id);
      if (hadPending || hadFailed || hadVerified) this.emit();
      return;
    }
    // Require exact TFile object identity and stat match before removing a verified ID.
    if (readStamp && sameStamp(readStamp, latest)) {
      this.bumpId(id);
      const hadPending = this.pending.delete(id);
      const hadFailed = this.failed.delete(id);
      const hadVerified = this.removeVerified(id);
      if (hadPending || hadFailed || hadVerified) this.emit();
      return;
    }
    if (this.pending.has(id) || this.inFlightId === id) return;
    const existingStamp = this.fileStamps.get(id);
    if (existingStamp && sameStamp(existingStamp, latest) && this.verifiedById.has(id)) return;
    this.bumpId(id);
    this.failed.delete(id);
    this.pending.add(id);
    this.emit();
    this.scheduleRun();
  }

  reportStale(id: string) {
    if (!this.active || this.pending.has(id) || this.inFlightId === id) return;
    this.notifyChange([id]);
  }

  subscribe(listener: (snapshot: RecordIndexSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private emit() {
    this.revision++;
    if (this.pendingAdded.size || this.pendingRemoved.size) {
      const fromRevision = this.verifiedRevision;
      this.verifiedRevision++;
      this.lastVerifiedDelta = {
        fromRevision,
        toRevision: this.verifiedRevision,
        added: [...this.pendingAdded],
        removed: [...this.pendingRemoved],
      };
      this.pendingAdded.clear();
      this.pendingRemoved.clear();
    } else {
      this.lastVerifiedDelta = undefined;
    }
    this.cachedSnapshot = undefined;
    const snap = this.snapshot;
    for (const listener of [...this.listeners]) listener(snap);
  }

  seedRows(seeds: Iterable<VerifiedSeed>) {
    let changed = false;
    for (const seed of seeds) {
      if (this.pending.has(seed.id) || this.failed.has(seed.id)) continue;
      const file = this.store.file(seed.id);
      if (!file || !sameStamp(seed.revision, file)) continue;
      const existing = this.fileStamps.get(seed.id);
      if (existing && sameStamp(existing, file) && this.verifiedById.has(seed.id)) continue;
      this.setVerified(seed.id, seed.quoteId, seed.revision);
      changed = true;
    }
    if (changed && this.active) this.emit();
  }

  start(seed?: Iterable<VerifiedSeed>) {
    if (this.active) {
      if (seed) this.seedRows(seed);
      return;
    }
    this.active = true;
    this.generation++;
    if (seed) this.seedRows(seed);
    this.scanAll();
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    this.generation++;
    this.running = false;
    this.inFlightId = null;
    this.inFlightUnknown = false;
    this.pending.clear();
    this.failed.clear();
    this.unknownFiles.clear();
    this.failedUnknownFiles.clear();
    this.listingComplete = false;
    this.listingFailed = false;
    this.needsRescan = false;
    this.lastVerifiedDelta = undefined;
    this.cachedSnapshot = undefined;
  }

  retry() {
    if (!this.active) return;
    if (this.listingFailed || !this.listingComplete) {
      this.scanAll();
      return;
    }
    let queued = false;
    for (const id of [...this.failed]) {
      this.failed.delete(id);
      this.bumpId(id);
      this.pending.add(id);
      queued = true;
    }
    for (const file of [...this.failedUnknownFiles]) {
      this.failedUnknownFiles.delete(file);
      this.unknownFiles.add(file);
      queued = true;
    }
    if (queued) {
      this.emit();
      this.scheduleRun();
    }
  }

  notifyPublished(id: string, quoteId?: string) {
    if (!this.active) return;
    this.bumpId(id);
    this.pending.delete(id);
    this.failed.delete(id);
    const file = this.store.file(id);
    if (file) {
      this.unknownFiles.delete(file);
      this.failedUnknownFiles.delete(file);
      this.setVerified(id, quoteId, stampOf(file));
      this.emit();
    } else {
      this.pending.add(id);
      this.emit();
      this.scheduleRun();
    }
  }

  notifyChange(paths: Iterable<string>, unknownCandidates?: Iterable<TFile>) {
    if (!this.active) return;
    const folders = new Set<string>();
    const ids = new Set<string>();
    for (const path of paths) {
      if (path === ROOT || /^Murmline\/\d{4}-\d\d$/.test(path)) folders.add(path);
      else if (isPostId(path)) ids.add(path);
    }
    let changed = false;
    if (unknownCandidates) {
      for (const file of unknownCandidates) {
        if (isDatedPostPath(file.path) && !this.store.idAt?.(file)) {
          this.unknownFiles.add(file);
          this.failedUnknownFiles.delete(file);
          changed = true;
        }
      }
    }
    if (folders.size) {
      if (this.reconcileFolders(folders)) changed = true;
    }
    for (const id of ids) {
      this.bumpId(id);
      const hadFailed = this.failed.delete(id);
      const file = this.store.file(id);
      if (file) {
        this.unknownFiles.delete(file);
        this.failedUnknownFiles.delete(file);
        this.pending.add(id);
        changed = true;
      } else {
        const hadPending = this.pending.delete(id);
        const hadVerified = this.removeVerified(id);
        if (hadFailed || hadPending || hadVerified) changed = true;
      }
    }
    if (changed) {
      this.emit();
      this.scheduleRun();
    }
  }

  notifyRemovedFile(file: TFile, path = file.path) {
    if (!this.active) return;
    let changed = false;
    if (this.unknownFiles.delete(file)) changed = true;
    if (this.failedUnknownFiles.delete(file)) changed = true;
    for (const candidate of [...this.unknownFiles]) {
      if (candidate.path === path) { this.unknownFiles.delete(candidate); changed = true; }
    }
    for (const candidate of [...this.failedUnknownFiles]) {
      if (candidate.path === path) { this.failedUnknownFiles.delete(candidate); changed = true; }
    }
    if (changed) this.emit();
  }

  notifyMetadataResolved() {
    if (!this.active) return;
    let changed = false;
    for (const file of [...this.unknownFiles, ...this.failedUnknownFiles]) {
      const id = this.store.idAt?.(file);
      if (id) {
        this.unknownFiles.delete(file);
        this.failedUnknownFiles.delete(file);
        this.bumpId(id);
        this.pending.add(id);
        this.onIdentityResolved?.(id, file.path);
        changed = true;
      }
    }
    if (changed) {
      this.emit();
      this.scheduleRun();
    }
  }

  private listStore() {
    return typeof this.store.listWithUnknown === 'function'
      ? this.store.listWithUnknown()
      : { ids: this.store.list(), unknownFiles: [] as TFile[] };
  }

  private scanAll() {
    this.needsRescan = false;
    let listed;
    try {
      listed = this.listStore();
    } catch {
      this.listingFailed = true;
      this.listingComplete = false;
      this.emit();
      return;
    }
    this.listingFailed = false;
    this.listingComplete = true;
    const activeIds = new Set(listed.ids);
    for (const id of [...this.verifiedById.keys()]) {
      if (!activeIds.has(id)) this.removeVerified(id);
    }
    for (const id of [...this.pending]) {
      if (!activeIds.has(id)) this.pending.delete(id);
    }
    for (const id of [...this.failed]) {
      if (!activeIds.has(id)) this.failed.delete(id);
    }
    this.unknownFiles.clear();
    this.failedUnknownFiles.clear();
    for (const file of listed.unknownFiles) this.unknownFiles.add(file);

    for (const id of listed.ids) {
      const file = this.store.file(id);
      if (!file) continue;
      const existing = this.fileStamps.get(id);
      if (existing && sameStamp(existing, file) && this.verifiedById.has(id)) continue;
      this.pending.add(id);
    }
    this.emit();
    this.scheduleRun();
  }

  private reconcileFolders(folders: Set<string>): boolean {
    let listed;
    try {
      listed = this.listStore();
    } catch {
      this.listingFailed = true;
      this.listingComplete = false;
      return true;
    }
    let changed = this.listingFailed || !this.listingComplete;
    this.listingFailed = false;
    this.listingComplete = true;
    const activeIds = new Set(listed.ids);
    for (const id of [...this.verifiedById.keys()]) {
      if (!activeIds.has(id)) {
        this.bumpId(id);
        this.removeVerified(id);
        changed = true;
      }
    }
    for (const id of [...this.pending]) {
      if (!activeIds.has(id)) { this.pending.delete(id); changed = true; }
    }
    for (const id of [...this.failed]) {
      if (!activeIds.has(id)) { this.failed.delete(id); changed = true; }
    }
    const nextUnknown = new Set(listed.unknownFiles);
    for (const file of [...this.unknownFiles]) {
      if (!nextUnknown.has(file)) { this.unknownFiles.delete(file); changed = true; }
    }
    for (const file of [...this.failedUnknownFiles]) {
      if (!nextUnknown.has(file)) { this.failedUnknownFiles.delete(file); changed = true; }
    }
    for (const file of nextUnknown) {
      if (!this.unknownFiles.has(file) && !this.failedUnknownFiles.has(file)) {
        this.unknownFiles.add(file);
        changed = true;
      }
    }
    for (const id of listed.ids) {
      const file = this.store.file(id);
      if (!file) continue;
      const existing = this.fileStamps.get(id);
      if (!existing || !this.verifiedById.has(id) || (inFolders(id, folders) && !sameStamp(existing, file))) {
        this.bumpId(id);
        this.failed.delete(id);
        this.pending.add(id);
        changed = true;
      }
    }
    return changed;
  }

  private bumpId(id: string): number {
    const next = (this.idRevisions.get(id) ?? 0) + 1;
    this.idRevisions.set(id, next);
    return next;
  }

  private setVerified(id: string, quoteId: string | undefined, stamp: FileStamp) {
    const prev = this.verifiedById.get(id);
    if (!prev) {
      this.pendingRemoved.delete(id);
      this.pendingAdded.add(id);
    }
    if (prev?.quoteId && prev.quoteId !== quoteId) {
      const set = this.sourcesByTarget.get(prev.quoteId);
      if (set) {
        set.delete(id);
        if (!set.size) this.sourcesByTarget.delete(prev.quoteId);
      }
    }
    this.verifiedById.set(id, quoteId ? { quoteId } : {});
    if (quoteId) {
      let set = this.sourcesByTarget.get(quoteId);
      if (!set) {
        set = new Set();
        this.sourcesByTarget.set(quoteId, set);
      }
      set.add(id);
    }
    this.fileStamps.set(id, stamp);
  }

  private removeVerified(id: string): boolean {
    const prev = this.verifiedById.get(id);
    this.fileStamps.delete(id);
    if (!prev) return false;
    this.verifiedById.delete(id);
    this.pendingAdded.delete(id);
    this.pendingRemoved.add(id);
    if (prev.quoteId) {
      const set = this.sourcesByTarget.get(prev.quoteId);
      if (set) {
        set.delete(id);
        if (!set.size) this.sourcesByTarget.delete(prev.quoteId);
      }
    }
    return true;
  }

  private scheduleRun() {
    if (!this.active || this.running) return;
    if (!this.pending.size && !this.unknownFiles.size) return;
    this.running = true;
    const gen = this.generation;
    void this.runLoop(gen);
  }

  private async runLoop(gen: number) {
    try {
      while (this.active && gen === this.generation) {
        if (this.needsRescan) {
          this.scanAll();
          continue;
        }
        if (this.pending.size) {
          let processed = 0;
          let batchChanged = false;
          while (this.pending.size && processed < BATCH_SIZE && this.active && gen === this.generation) {
            const id = this.pending.values().next().value as string;
            this.pending.delete(id);
            this.inFlightId = id;
            processed++;
            let changed = false;
            try { changed = await this.verifyOne(id, gen); }
            finally { if (gen === this.generation && this.inFlightId === id) this.inFlightId = null; }
            if (changed) batchChanged = true;
          }
          if (!this.active || gen !== this.generation) return;
          if (batchChanged || (!this.pending.size && !this.unknownFiles.size)) this.emit();
          if (this.pending.size || this.unknownFiles.size) {
            await new Promise(resolve => setTimeout(resolve, 0));
          }
          continue;
        }
        if (this.unknownFiles.size) {
          let processed = 0;
          let batchChanged = false;
          while (this.unknownFiles.size && processed < BATCH_SIZE && this.active && gen === this.generation) {
            const file = this.unknownFiles.values().next().value as TFile;
            this.unknownFiles.delete(file);
            this.inFlightUnknown = true;
            processed++;
            let changed = false;
            try { changed = await this.resolveUnknownOne(file, gen); }
            finally { if (gen === this.generation) this.inFlightUnknown = false; }
            if (changed) batchChanged = true;
          }
          if (!this.active || gen !== this.generation) return;
          if (batchChanged || (!this.pending.size && !this.unknownFiles.size)) this.emit();
          if (this.pending.size || this.unknownFiles.size) {
            await new Promise(resolve => setTimeout(resolve, 0));
          }
          continue;
        }
        break;
      }
    } finally {
      if (gen === this.generation) this.running = false;
    }
  }

  private async verifyOne(id: string, gen: number): Promise<boolean> {
    const rev = this.idRevisions.get(id) ?? 0;
    const file = this.store.file(id);
    if (!file) {
      // Check if a dated file exists at the path without metadata ready yet.
      const abs = this.store.app?.vault.getAbstractFileByPath(postPath(id));
      if (abs && typeof (abs as TFile).stat === 'object' && isDatedPostPath((abs as TFile).path)
        && !this.store.hasKnownStamp?.(abs as TFile)) {
        this.failed.delete(id);
        this.removeVerified(id);
        this.unknownFiles.add(abs as TFile);
        return true;
      }
      this.failed.delete(id);
      return this.removeVerified(id);
    }
    const stamp = stampOf(file);
    try {
      const post = await this.store.readPost(id);
      if (!this.active || gen !== this.generation) return false;
      if ((this.idRevisions.get(id) ?? 0) !== rev) {
        if (this.store.file(id)) this.pending.add(id);
        return false;
      }
      const latest = this.store.file(id);
      if (!latest || !sameMetadata(stamp, latest)) {
        if (latest) this.pending.add(id);
        return false;
      }
      this.failed.delete(id);
      if (!post) {
        return this.removeVerified(id);
      }
      this.setVerified(id, post.quoteId, stamp);
      return true;
    } catch (error) {
      if (!this.active || gen !== this.generation) return false;
      if ((this.idRevisions.get(id) ?? 0) !== rev) {
        if (this.store.file(id)) this.pending.add(id);
        return false;
      }
      if (error instanceof PostError && error.reason === 'invalid') {
        this.failed.delete(id);
        return this.removeVerified(id);
      }
      if (this.store.file(id)) {
        this.removeVerified(id);
        this.failed.add(id);
        return true;
      }
      this.failed.delete(id);
      return this.removeVerified(id);
    }
  }

  private async resolveUnknownOne(file: TFile, gen: number): Promise<boolean> {
    const existingId = this.store.idAt?.(file);
    if (existingId) {
      this.failedUnknownFiles.delete(file);
      this.pending.add(existingId);
      this.onIdentityResolved?.(existingId, file.path);
      return true;
    }
    if (typeof this.store.resolveDatedFile !== 'function') return true;
    const path = file.path;
    const stamp = stampOf(file);
    try {
      const id = await this.store.resolveDatedFile(file);
      if (!this.active || gen !== this.generation) return false;
      const abs = this.store.app?.vault.getAbstractFileByPath(path);
      if (abs !== undefined && abs !== file) return true;
      if (!sameMetadata(stamp, file)) {
        const currentId = this.store.idAt?.(file);
        if (currentId) {
          this.pending.add(currentId);
          this.onIdentityResolved?.(currentId, file.path);
        } else if (isDatedPostPath(file.path)) {
          this.unknownFiles.add(file);
        }
        return true;
      }
      if (id) {
        const currentId = this.store.idAt?.(file) ?? id;
        this.pending.add(currentId);
        this.onIdentityResolved?.(currentId, path);
        return true;
      }
      return true;
    } catch {
      if (!this.active || gen !== this.generation) return false;
      const abs = this.store.app?.vault.getAbstractFileByPath(path);
      if (abs === undefined || abs === file) {
        this.failedUnknownFiles.add(file);
        return true;
      }
      return true;
    }
  }
}
