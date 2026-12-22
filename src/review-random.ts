import type { TFile } from 'obsidian';
import {
  fileRevisionChanged,
  fileRevisionOf,
  readPostRowDetailed,
  readQuoteSnapshot,
  type FileRevision,
  type Row,
} from './feed';
import { postPath } from './post';
import type { PostStore } from './post-store';
import type { RecordIndex, RecordIndexSnapshot } from './record-index';
import {
  compareLocalDay,
  evaluateScopeStatus,
  localDayFromId,
  pickRandom,
  randomCandidatePool,
  type DateIndex,
  type LocalDay,
  type ScopeStatus,
} from './review';

export type RandomViewModel = {
  poolSize: number;
  hasCurrent: boolean;
  canDraw: boolean;
  onlyOne: boolean;
  drawing: boolean;
  hasDrawError: boolean;
};

type RowRevisions = { file?: FileRevision; quote?: FileRevision };
type ReadTracker = { ids: Set<string>; all: boolean };
type IndexLike = Pick<RecordIndex, 'snapshot' | 'retry' | 'notifyChange'> & {
  reportInvalidOrMissing?: (id: string, readStamp?: FileRevision) => void;
};
type StoreLike = Pick<PostStore, 'readPost' | 'file'> & Partial<Pick<PostStore, 'app'>>;

export class ReviewRandomState {
  private currentId?: string;
  private row?: Row;
  private rev?: RowRevisions;
  private dirtyIds = new Set<string>();
  private dirtyAll = false;
  private readonly readTrackers = new Set<ReadTracker>();
  private inFlightId?: string;
  private retryCandidateId?: string;
  private drawError?: unknown;
  private loading = false;
  private blockedAtRevision?: number;
  private lastPoolSize = 0;
  private drawGen = 0;
  private refreshGen = 0;

  constructor(
    private readonly store: StoreLike,
    private readonly recordIndex: IndexLike,
    private readonly randomUnit: () => number,
    private readonly isActiveMode: () => boolean,
    private readonly onChange: () => void,
  ) {}

  get currentRow(): Row | undefined { return this.row; }
  get isLoading(): boolean { return this.loading; }

  markDirtyId(id: string) {
    for (const tracker of this.readTrackers) tracker.ids.add(id);
    const relevant = id === this.currentId
      || id === this.inFlightId
      || id === this.retryCandidateId
      || (this.row && 'text' in this.row && this.row.quote?.id === id);
    if (!relevant) return;
    this.dirtyIds.add(id);
  }

  markDirtyAll() {
    for (const tracker of this.readTrackers) tracker.all = true;
    if (this.currentId || this.inFlightId || this.retryCandidateId) {
      this.dirtyAll = true;
    }
  }

  resetAutoBlock() { this.blockedAtRevision = undefined; }

  cancelInFlight() {
    this.drawGen++;
    this.refreshGen++;
    this.loading = false;
    this.inFlightId = undefined;
  }

  handleDeleted(id: string) {
    this.markDirtyId(id);
    if (this.currentId === id) {
      this.currentId = undefined;
      this.row = undefined;
      this.rev = undefined;
      this.blockedAtRevision = undefined;
    }
    if (this.retryCandidateId === id) {
      this.retryCandidateId = undefined;
      this.drawError = undefined;
    }
    if (this.inFlightId === id) {
      this.drawGen++;
      this.loading = false;
      this.inFlightId = undefined;
    }
  }

  reconcile(
    getToday: () => LocalDay,
    getDateIndex: (snap?: RecordIndexSnapshot) => DateIndex,
    snap = this.recordIndex.snapshot,
  ) {
    const today = getToday();
    const { pool, poolSet } = randomCandidatePool(getDateIndex(snap), today);
    const scope = evaluateScopeStatus(snap, d => compareLocalDay(d, today) < 0);

    if (this.lastPoolSize === 0 && pool.length > 0) this.blockedAtRevision = undefined;
    this.lastPoolSize = pool.length;

    if (this.currentId !== undefined && !poolSet.has(this.currentId)) {
      if (!this.isCurrentPendingOrUnknown(this.currentId, today, snap)) {
        this.currentId = undefined;
        this.row = undefined;
        this.rev = undefined;
      }
    }

    if (this.retryCandidateId !== undefined && !this.loading && !poolSet.has(this.retryCandidateId)) {
      this.retryCandidateId = undefined;
      this.drawError = undefined;
    }

    if (this.loading) {
      if (this.inFlightId && (!scope.complete || !poolSet.has(this.inFlightId))) {
        this.drawGen++;
        this.loading = false;
        this.inFlightId = undefined;
      } else {
        this.onChange();
        return;
      }
    }

    if (this.currentId !== undefined) {
      if (poolSet.has(this.currentId) && this.needsRefresh(this.currentId)) {
        void this.refreshCurrent(++this.refreshGen, 0);
      } else {
        this.onChange();
      }
      return;
    }

    const blocked = this.blockedAtRevision !== undefined && this.blockedAtRevision === snap.revision;
    if (this.retryCandidateId === undefined && !blocked && scope.complete && pool.length > 0) {
      const candidate = pool.length === 1 ? pool[0]! : pickRandom(pool, undefined, this.randomUnit())!;
      void this.loadCandidate(candidate, getToday, getDateIndex, 0);
      return;
    }

    this.onChange();
  }

  drawAnother(getToday: () => LocalDay, getDateIndex: (snap?: RecordIndexSnapshot) => DateIndex) {
    if (!this.isActiveMode() || this.loading) return;
    const today = getToday();
    const snap = this.recordIndex.snapshot;
    const scope = evaluateScopeStatus(snap, d => compareLocalDay(d, today) < 0);
    if (!scope.complete) return;
    const { pool } = randomCandidatePool(getDateIndex(snap), today);
    if (pool.length === 0 || (pool.length === 1 && this.currentId === pool[0])) return;
    const candidate = pool.length === 1 ? pool[0]! : pickRandom(pool, this.currentId, this.randomUnit())!;
    this.blockedAtRevision = undefined;
    this.retryCandidateId = undefined;
    this.drawError = undefined;
    void this.loadCandidate(candidate, getToday, getDateIndex, 0);
  }

  retryDraw(getToday: () => LocalDay, getDateIndex: (snap?: RecordIndexSnapshot) => DateIndex) {
    if (!this.isActiveMode() || this.loading) return;
    const today = getToday();
    const snap = this.recordIndex.snapshot;
    const scope = evaluateScopeStatus(snap, d => compareLocalDay(d, today) < 0);
    if (!scope.complete) {
      this.recordIndex.retry();
      return;
    }
    const candidate = this.retryCandidateId;
    if (!candidate) {
      this.drawError = undefined;
      this.reconcile(getToday, getDateIndex, snap);
      return;
    }
    if (!randomCandidatePool(getDateIndex(snap), today).poolSet.has(candidate)) {
      this.retryCandidateId = undefined;
      this.drawError = undefined;
      this.onChange();
      return;
    }
    void this.loadCandidate(candidate, getToday, getDateIndex, 0);
  }

  async retryRow(id: string) {
    this.markDirtyId(id);
    if (this.currentId === id) await this.refreshCurrent(++this.refreshGen, 0);
  }

  async retryQuote(id: string) {
    const currentRow = this.row;
    if (!currentRow || currentRow.id !== id || !('text' in currentRow) || !currentRow.quote) return;
    const gen = this.refreshGen;
    const quoteId = currentRow.quote.id;
    const tracker: ReadTracker = { ids: new Set(), all: false };
    this.readTrackers.add(tracker);
    const qFileBefore = this.store.file(quoteId);
    const qRevBefore = qFileBefore ? fileRevisionOf(qFileBefore) : undefined;
    let quote;
    try {
      quote = await readQuoteSnapshot(this.store, quoteId);
    } finally {
      this.readTrackers.delete(tracker);
    }
    if (!this.isActiveMode() || gen !== this.refreshGen || this.row !== currentRow) return;
    const qFileAfter = this.store.file(quoteId);
    const qChanged = tracker.all || tracker.ids.has(quoteId)
      || (qRevBefore ? fileRevisionChanged(qRevBefore, qFileAfter) : !!qFileAfter);
    if (qChanged) {
      void this.refreshCurrent(++this.refreshGen, 0);
      return;
    }
    this.row = { ...currentRow, quote };
    if (this.rev) this.rev.quote = qRevBefore;
    this.dirtyIds.delete(quoteId);
    this.onChange();
  }

  getViewModel(today: LocalDay, dateIndex: DateIndex, snap: RecordIndexSnapshot): { scope: ScopeStatus; random: RandomViewModel } {
    const { pool } = randomCandidatePool(dateIndex, today);
    const scope = evaluateScopeStatus(snap, d => compareLocalDay(d, today) < 0);
    const hasCurrent = this.row !== undefined;
    const onlyOne = scope.complete && pool.length === 1 && this.currentId === pool[0];
    return {
      scope,
      random: {
        poolSize: pool.length,
        hasCurrent,
        canDraw: scope.complete && !this.loading && pool.length > 0 && !onlyOne,
        onlyOne,
        drawing: this.loading,
        hasDrawError: this.drawError !== undefined,
      },
    };
  }

  private isCurrentPendingOrUnknown(id: string, today: LocalDay, snap: RecordIndexSnapshot): boolean {
    if (compareLocalDay(localDayFromId(id), today) >= 0) return false;
    if ((snap.pendingIds?.has(id) || snap.failedIds?.has(id)) && this.store.file(id)) return true;
    const vault = this.store.app?.vault;
    if (!vault) return false;
    const abs = vault.getAbstractFileByPath(postPath(id));
    if (!abs || typeof (abs as TFile).stat !== 'object') return false;
    return snap.pendingUnknownCount > 0
      || snap.failedUnknownCount > 0
      || !snap.listingComplete
      || snap.listingFailed;
  }

  private reportInvalid(id: string, readStamp?: FileRevision) {
    if (this.recordIndex.reportInvalidOrMissing) this.recordIndex.reportInvalidOrMissing(id, readStamp);
    else this.recordIndex.notifyChange([id]);
  }

  private needsRefresh(id: string): boolean {
    if (!this.row || this.row.id !== id || !('text' in this.row)) return true;
    if (this.dirtyAll || this.dirtyIds.has(id)) return true;
    if (!this.rev?.file || fileRevisionChanged(this.rev.file, this.store.file(id))) return true;
    if (this.row.quote) {
      if (this.dirtyIds.has(this.row.quote.id) || this.row.quote.status === 'error') return true;
      const qFile = this.store.file(this.row.quote.id);
      if (this.rev.quote ? fileRevisionChanged(this.rev.quote, qFile) : !!qFile) return true;
    }
    return false;
  }

  private async refreshCurrent(gen: number, attempt: number) {
    const id = this.currentId;
    if (!id) return;
    const tracker: ReadTracker = { ids: new Set(), all: false };
    this.readTrackers.add(tracker);
    let result;
    try {
      result = await readPostRowDetailed(this.store, id, { treatInvalidAsMissing: true });
    } finally {
      this.readTrackers.delete(tracker);
    }
    if (!this.isActiveMode() || gen !== this.refreshGen || this.currentId !== id) return;

    const quoteId = result.row && 'text' in result.row ? result.row.quote?.id : undefined;
    const raced = !!result.stale
      || tracker.all
      || tracker.ids.has(id)
      || (!!quoteId && tracker.ids.has(quoteId));
    if (raced) {
      if (attempt < 1) {
        void this.refreshCurrent(++this.refreshGen, attempt + 1);
      } else {
        this.row = { id, error: new Error('Record changed during read') };
        this.onChange();
      }
      return;
    }

    this.dirtyIds.clear();
    this.dirtyAll = false;
    if (result.row === null) {
      const snap = this.recordIndex.snapshot;
      const abs = this.store.app?.vault?.getAbstractFileByPath(postPath(id));
      const pendingUnknown = !!abs && typeof (abs as TFile).stat === 'object'
        && (snap.pendingUnknownCount > 0 || snap.failedUnknownCount > 0);
      if (pendingUnknown) {
        this.onChange();
        return;
      }
      this.currentId = undefined;
      this.row = undefined;
      this.rev = undefined;
      this.reportInvalid(id, result.fileRevision);
      this.onChange();
      return;
    }
    this.row = result.row;
    this.rev = { file: result.fileRevision, quote: result.quoteRevision };
    this.onChange();
  }

  private async loadCandidate(
    candidate: string,
    getToday: () => LocalDay,
    getDateIndex: (snap?: RecordIndexSnapshot) => DateIndex,
    attempt: number,
  ) {
    const drawGen = ++this.drawGen;
    this.inFlightId = candidate;
    this.drawError = undefined;
    this.loading = true;
    this.onChange();

    const tracker: ReadTracker = { ids: new Set(), all: false };
    this.readTrackers.add(tracker);
    let result;
    try {
      result = await readPostRowDetailed(this.store, candidate, { treatInvalidAsMissing: true });
    } finally {
      this.readTrackers.delete(tracker);
    }
    if (!this.isActiveMode() || drawGen !== this.drawGen) return;

    const latestFile = this.store.file(candidate);
    const quoteId = result.row && 'text' in result.row ? result.row.quote?.id : undefined;
    const qFile = quoteId ? this.store.file(quoteId) : null;
    const quoteChanged = !!quoteId && (
      tracker.ids.has(quoteId)
      || (result.quoteRevision ? fileRevisionChanged(result.quoteRevision, qFile) : !!qFile)
    );
    const modifiedDuringRead = !!result.stale
      || tracker.all
      || tracker.ids.has(candidate)
      || quoteChanged
      || (result.fileRevision ? fileRevisionChanged(result.fileRevision, latestFile) : !!latestFile);
    if (modifiedDuringRead) {
      const snap = this.recordIndex.snapshot;
      const today = getToday();
      const scope = evaluateScopeStatus(snap, d => compareLocalDay(d, today) < 0);
      const { poolSet } = randomCandidatePool(getDateIndex(snap), today);
      if (attempt < 1 && scope.complete && poolSet.has(candidate)) {
        void this.loadCandidate(candidate, getToday, getDateIndex, attempt + 1);
        return;
      }
      this.loading = false;
      this.inFlightId = undefined;
      if (scope.complete && poolSet.has(candidate)) {
        this.retryCandidateId = candidate;
        this.drawError = new Error('Record changed during read');
      }
      this.onChange();
      return;
    }

    this.loading = false;
    this.inFlightId = undefined;
    if (result.row === null) {
      this.retryCandidateId = undefined;
      this.drawError = undefined;
      this.blockedAtRevision = this.recordIndex.snapshot.revision;
      this.reportInvalid(candidate, result.fileRevision);
      this.onChange();
      return;
    }
    if (!('text' in result.row)) {
      this.retryCandidateId = candidate;
      this.drawError = result.row.error;
      this.onChange();
      return;
    }

    const snap = this.recordIndex.snapshot;
    const today = getToday();
    const scope = evaluateScopeStatus(snap, d => compareLocalDay(d, today) < 0);
    const { poolSet } = randomCandidatePool(getDateIndex(snap), today);
    if (!scope.complete || !poolSet.has(candidate)) {
      this.retryCandidateId = undefined;
      this.drawError = undefined;
      this.onChange();
      return;
    }

    this.currentId = candidate;
    this.row = result.row;
    this.rev = { file: result.fileRevision, quote: result.quoteRevision };
    this.retryCandidateId = undefined;
    this.drawError = undefined;
    this.blockedAtRevision = undefined;
    this.dirtyIds.clear();
    this.dirtyAll = false;
    this.onChange();
  }
}
