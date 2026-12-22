import {
  fileRevisionChanged, fileRevisionOf, readPostRowDetailed, readQuoteSnapshot,
  type FileRevision, type Row,
} from './feed';
import { isPostId, ROOT, type Post } from './post';
import type { PostStore } from './post-store';
import type { RecordIndex, RecordIndexSnapshot } from './record-index';
import {
  anniversaryCandidates, applyDateIndexDelta, buildCalendarCells, buildDateIndex, compareLocalDay,
  dayCandidates, evaluateScopeStatus, isMonthAfter, latestSelectableDayWithRecords,
  localDay, localDayFromId, localDayKey, onThisDay, sameLocalDay, shiftMonth,
  type CalendarCellModel, type CalendarSelection, type DateIndex,
  type LocalDay, type ReviewMode, type ScopeStatus,
} from './review';
import { ReviewRandomState, type RandomViewModel } from './review-random';

const PAGE_SIZE = 50;

export type { CalendarCellModel, RandomViewModel };
export type ScrollAnchor = { id: string; offset: number };
export type LoadMoreResult =
  | { status: 'ignored' | 'cancelled' }
  | { status: 'done'; firstAdded?: string };

export type ReviewViewModel = {
  mode: ReviewMode;
  today: LocalDay;
  rows: Map<string, Row>;
  loading: boolean;
  loadingMore: boolean;
  hasMore: boolean;
  scope: ScopeStatus;
  monthScope?: ScopeStatus;
  calendar?: {
    year: number;
    month: number;
    selected: LocalDay | null;
    canNextMonth: boolean;
    cells: CalendarCellModel[];
  };
  random?: RandomViewModel;
};

type RowRevisions = { file?: FileRevision; quote?: FileRevision };

type ListModeState = {
  limit: number;
  pendingLimit?: number;
  rows: Map<string, Row>;
  revisions: Map<string, RowRevisions>;
  dirtyIds: Set<string>;
  dirtyAll: boolean;
  hasMore: boolean;
  loading: boolean;
  loadingMore: boolean;
  anchor: ScrollAnchor | null;
};

function createListState(): ListModeState {
  return {
    limit: PAGE_SIZE, rows: new Map(), revisions: new Map(),
    dirtyIds: new Set(), dirtyAll: false, hasMore: false,
    loading: false, loadingMore: false, anchor: null,
  };
}

function resetListState(state: ListModeState) {
  state.limit = PAGE_SIZE;
  state.pendingLimit = undefined;
  state.rows.clear();
  state.revisions.clear();
  state.dirtyIds.clear();
  state.dirtyAll = false;
  state.hasMore = false;
  state.loading = false;
  state.loadingMore = false;
  state.anchor = null;
}

type IndexLike = Pick<RecordIndex, 'snapshot' | 'retry' | 'notifyChange'> & {
  reportInvalidOrMissing?: (id: string, readStamp?: FileRevision) => void;
};
type StoreLike = Pick<PostStore, 'readPost' | 'file'>;

export class ReviewSession {
  private live = true;
  private active = false;
  private entered = false;
  private currentMode: ReviewMode = 'anniversary';
  private requestGen = 0;

  private today: LocalDay;
  private tz: string;
  private anniversaryDayKey = '';
  private dateIndexCache?: { verifiedRevision: number; tz: string; index: DateIndex };

  private readonly anniversary = createListState();
  private readonly calendarList = createListState();
  private calendarSelection?: CalendarSelection;
  private readonly random: ReviewRandomState;
  private readonly now: () => Date;

  constructor(
    private readonly store: StoreLike,
    private readonly recordIndex: IndexLike,
    private readonly onChange: () => void,
    options?: { now?: () => Date; randomUnit?: () => number },
  ) {
    this.now = options?.now ?? (() => new Date());
    const initial = this.now();
    this.today = localDay(initial);
    this.tz = this.currentTz(initial);
    this.random = new ReviewRandomState(
      store,
      recordIndex,
      options?.randomUnit ?? (() => Math.random()),
      () => this.live && this.active && this.currentMode === 'random',
      onChange,
    );
  }

  get mode(): ReviewMode { return this.currentMode; }
  get isActive(): boolean { return this.active; }
  get currentToday(): LocalDay { return this.today; }
  get currentRows(): Map<string, Row> {
    if (this.currentMode === 'anniversary') return this.anniversary.rows;
    if (this.currentMode === 'calendar') return this.calendarList.rows;
    return this.random.currentRow ? new Map([[this.random.currentRow.id, this.random.currentRow]]) : new Map();
  }

  private currentTz(date: Date): string {
    return Intl.DateTimeFormat().resolvedOptions().timeZone + '@' + date.getTimezoneOffset();
  }

  private getDateIndex(snap = this.recordIndex.snapshot): DateIndex {
    const vRev = snap.verifiedRevision ?? snap.revision;
    const cached = this.dateIndexCache;
    if (cached && cached.tz === this.tz) {
      if (cached.verifiedRevision === vRev) return cached.index;
      if (snap.verifiedDelta && snap.verifiedDelta.fromRevision === cached.verifiedRevision && snap.verifiedDelta.toRevision === vRev) {
        applyDateIndexDelta(cached.index, snap.verifiedDelta.added, snap.verifiedDelta.removed);
        cached.verifiedRevision = vRev;
        return cached.index;
      }
    }
    const index = buildDateIndex(snap.verifiedIds);
    this.dateIndexCache = { verifiedRevision: vRev, tz: this.tz, index };
    return index;
  }

  private ensureCalendarInitialized(): CalendarSelection {
    this.calendarSelection ??= { year: this.today.year, month: this.today.month, selected: this.today, followToday: true };
    return this.calendarSelection;
  }

  private clearInFlightFlags() {
    this.requestGen++;
    for (const s of [this.anniversary, this.calendarList]) {
      s.loading = false; s.loadingMore = false; s.pendingLimit = undefined;
    }
    this.random.cancelInFlight();
  }

  private rowNeedsRefresh(id: string, state: ListModeState): boolean {
    const row = state.rows.get(id);
    if (!row || !('text' in row)) return true;
    if (state.dirtyAll || state.dirtyIds.has(id)) return true;
    const rev = state.revisions.get(id);
    if (!rev?.file || fileRevisionChanged(rev.file, this.store.file(id))) return true;
    if (row.quote) {
      if (state.dirtyIds.has(row.quote.id) || row.quote.status === 'error') return true;
      const qFile = this.store.file(row.quote.id);
      if (rev.quote ? fileRevisionChanged(rev.quote, qFile) : !!qFile) return true;
    }
    return false;
  }

  private listReferencesId(state: ListModeState, id: string): boolean {
    if (state.rows.has(id)) return true;
    for (const row of state.rows.values()) {
      if ('text' in row && row.quote?.id === id) return true;
    }
    return false;
  }

  private markDirtyId(id: string) {
    if (this.listReferencesId(this.anniversary, id)) this.anniversary.dirtyIds.add(id);
    if (this.listReferencesId(this.calendarList, id)) this.calendarList.dirtyIds.add(id);
    this.random.markDirtyId(id);
  }
  private markDirtyAll() {
    if (this.anniversary.rows.size > 0) this.anniversary.dirtyAll = true;
    if (this.calendarList.rows.size > 0) this.calendarList.dirtyAll = true;
    this.random.markDirtyAll();
  }

  getAnchor(): ScrollAnchor | null {
    return this.currentMode === 'anniversary' ? this.anniversary.anchor
      : this.currentMode === 'calendar' ? this.calendarList.anchor : null;
  }
  saveAnchor(anchor: ScrollAnchor | null) {
    if (this.currentMode === 'anniversary') this.anniversary.anchor = anchor;
    else if (this.currentMode === 'calendar') this.calendarList.anchor = anchor;
  }
  enter() {
    if (!this.live) return;
    const first = !this.entered;
    this.entered = true;
    this.active = true;
    if (first) this.currentMode = 'anniversary';
    this.refreshClockInternal(this.now(), false);
    this.syncCurrent();
  }
  leave() {
    if (!this.active) return;
    this.active = false;
    this.clearInFlightFlags();
  }
  destroy() {
    this.live = false;
    this.active = false;
    this.requestGen++;
    this.random.cancelInFlight();
  }

  setMode(next: ReviewMode) {
    if (!this.live || !this.active || this.currentMode === next) return;
    this.currentMode = next;
    this.clearInFlightFlags();
    if (next === 'random') this.random.resetAutoBlock();
    if (next === 'calendar') this.ensureCalendarInitialized();
    this.syncCurrent();
  }

  prevMonth() {
    if (!this.live || !this.active) return;
    const sel = this.ensureCalendarInitialized();
    const moved = shiftMonth(sel.year, sel.month, -1);
    this.applyMonthChange(moved.year, moved.month);
  }
  nextMonth() {
    if (!this.live || !this.active) return;
    const sel = this.ensureCalendarInitialized();
    const moved = shiftMonth(sel.year, sel.month, 1);
    if (!isMonthAfter(moved.year, moved.month, this.today)) this.applyMonthChange(moved.year, moved.month);
  }
  private applyMonthChange(year: number, month: number) {
    this.calendarSelection = { year, month, selected: null, followToday: false };
    resetListState(this.calendarList);
    this.requestGen++;
    this.syncCurrent();
  }

  selectDay(day: LocalDay) {
    if (!this.live || !this.active || compareLocalDay(day, this.today) > 0) return;
    const sel = this.ensureCalendarInitialized();
    if (sel.selected && sameLocalDay(sel.selected, day)) {
      sel.followToday = false;
      this.onChange();
      return;
    }
    this.calendarSelection = { year: day.year, month: day.month, selected: day, followToday: false };
    resetListState(this.calendarList);
    this.requestGen++;
    this.syncCurrent();
  }

  goToday() {
    if (!this.live || !this.active) return;
    const sel = this.ensureCalendarInitialized();
    if (sel.year === this.today.year && sel.month === this.today.month && sel.selected && sameLocalDay(sel.selected, this.today)) {
      sel.followToday = true;
      this.onChange();
      return;
    }
    this.calendarSelection = { year: this.today.year, month: this.today.month, selected: this.today, followToday: true };
    resetListState(this.calendarList);
    this.requestGen++;
    this.syncCurrent();
  }

  loadMore(): Promise<LoadMoreResult> {
    if (!this.live || !this.active || this.currentMode === 'random') return Promise.resolve({ status: 'ignored' });
    const isAnn = this.currentMode === 'anniversary';
    const state = isAnn ? this.anniversary : this.calendarList;
    const sel = this.calendarSelection;
    if ((!isAnn && !sel?.selected) || state.loading || state.loadingMore || !state.hasMore) {
      return Promise.resolve({ status: 'ignored' });
    }
    const nextLimit = state.limit + PAGE_SIZE;
    state.pendingLimit = nextLimit;
    state.loadingMore = true;
    const gen = ++this.requestGen;
    this.onChange();
    const candidates = isAnn
      ? anniversaryCandidates(this.getDateIndex(), this.today)
      : dayCandidates(this.getDateIndex(), sel!.selected!);
    return this.loadListWindow(candidates, nextLimit, state, gen, true);
  }

  drawAnother() { this.random.drawAnother(() => this.today, snap => this.getDateIndex(snap)); }
  retryRandomDraw() { this.random.retryDraw(() => this.today, snap => this.getDateIndex(snap)); }

  retryScope() {
    if (!this.live) return;
    this.recordIndex.retry();
    if (this.active) this.syncCurrent();
  }
  async retryRow(id: string) {
    if (!this.live || !this.active) return;
    this.markDirtyId(id);
    if (this.currentMode === 'random') await this.random.retryRow(id);
    else this.syncCurrent();
  }

  async retryQuote(id: string) {
    if (!this.live || !this.active) return;
    if (this.currentMode === 'random') {
      await this.random.retryQuote(id);
      return;
    }
    const gen = this.requestGen;
    const state = this.currentMode === 'anniversary' ? this.anniversary : this.calendarList;
    const row = state.rows.get(id);
    if (!row || !('text' in row) || !row.quote) return;
    const quoteId = row.quote.id;
    const qFileBefore = this.store.file(quoteId);
    const qRevBefore = qFileBefore ? fileRevisionOf(qFileBefore) : undefined;
    const quote = await readQuoteSnapshot(this.store, quoteId);
    if (!this.live || !this.active || gen !== this.requestGen || state.rows.get(id) !== row) return;
    const qFileAfter = this.store.file(quoteId);
    if (qRevBefore ? fileRevisionChanged(qRevBefore, qFileAfter) : !!qFileAfter) {
      this.syncCurrent();
      return;
    }
    state.rows.set(id, { ...row, quote });
    const rev = state.revisions.get(id);
    if (rev) rev.quote = qRevBefore;
    state.dirtyIds.delete(quoteId);
    this.onChange();
  }

  isPostVisible(post: Post): boolean {
    if (!this.active || this.currentMode !== 'calendar') return false;
    const sel = this.calendarSelection;
    if (!sel?.selected || !sameLocalDay(localDayFromId(post.id), sel.selected)) return false;
    const candidates = dayCandidates(this.getDateIndex(), sel.selected);
    const idx = candidates.indexOf(post.id);
    if (idx >= 0) return idx < this.calendarList.limit;
    if (this.calendarList.rows.size < this.calendarList.limit) return true;
    const oldestVisible = [...this.calendarList.rows.keys()].sort()[0];
    return !oldestVisible || post.id >= oldestVisible;
  }

  handlePublished(post: Post) {
    this.markDirtyId(post.id);
    if (post.quoteId) this.markDirtyId(post.quoteId);
    if (this.active) this.syncCurrent();
  }
  handleDeleted(id: string) {
    this.markDirtyId(id);
    this.random.handleDeleted(id);
    if (this.active) this.syncCurrent();
  }
  handleExternalChange(path: string, id: string | null) {
    if (id && isPostId(id)) this.markDirtyId(id);
    else if (path === ROOT || /^Murmline\/\d{4}-\d\d$/.test(path)) this.markDirtyAll();
    else return;
    if (this.active) this.syncCurrent();
  }
  onIndexUpdated() { if (this.live && this.active) this.syncCurrent(); }
  onClockChanged(now: Date) { if (this.live) this.refreshClockInternal(now, true); }

  private refreshClockInternal(now: Date, emitIfActive: boolean) {
    const nextToday = localDay(now);
    const nextTz = this.currentTz(now);
    const dayChanged = !sameLocalDay(nextToday, this.today);
    const tzChanged = nextTz !== this.tz;
    if (!dayChanged && !tzChanged) return;

    this.today = nextToday;
    this.tz = nextTz;
    if (tzChanged) this.dateIndexCache = undefined;

    const todayKey = localDayKey(nextToday);
    if (this.anniversaryDayKey && this.anniversaryDayKey !== todayKey) {
      resetListState(this.anniversary);
      this.anniversaryDayKey = todayKey;
    }
    if (this.calendarSelection) {
      const sel = this.calendarSelection;
      const becameFuture = isMonthAfter(sel.year, sel.month, nextToday)
        || (!!sel.selected && compareLocalDay(sel.selected, nextToday) > 0);
      if (sel.followToday || becameFuture) {
        const selectedChanged = !sel.selected || !sameLocalDay(sel.selected, nextToday);
        this.calendarSelection = { year: nextToday.year, month: nextToday.month, selected: nextToday, followToday: true };
        if (selectedChanged) resetListState(this.calendarList);
      }
    }
    if (dayChanged) this.random.resetAutoBlock();

    if (emitIfActive && this.active) {
      this.clearInFlightFlags();
      this.syncCurrent();
    }
  }

  private syncCurrent() {
    if (!this.live || !this.active) return;
    const snap = this.recordIndex.snapshot;
    const todayKey = localDayKey(this.today);
    if (!this.anniversaryDayKey) this.anniversaryDayKey = todayKey;

    if (this.currentMode === 'anniversary') {
      if (this.anniversaryDayKey !== todayKey) {
        resetListState(this.anniversary);
        this.anniversaryDayKey = todayKey;
      }
      const targetLimit = this.anniversary.pendingLimit ?? this.anniversary.limit;
      const gen = ++this.requestGen;
      void this.loadListWindow(
        anniversaryCandidates(this.getDateIndex(snap), this.today),
        targetLimit,
        this.anniversary,
        gen,
        this.anniversary.loadingMore,
      );
      return;
    }

    if (this.currentMode === 'calendar') {
      this.reconcileCalendar(snap);
      return;
    }

    this.random.reconcile(() => this.today, s => this.getDateIndex(s), snap);
  }

  private reconcileCalendar(snap: RecordIndexSnapshot) {
    const sel = this.ensureCalendarInitialized();
    const dateIndex = this.getDateIndex(snap);
    const monthScope = evaluateScopeStatus(snap, d => d.year === sel.year && d.month === sel.month);

    if (sel.selected === null && monthScope.complete) {
      const latest = latestSelectableDayWithRecords(sel.year, sel.month, this.today, key => dateIndex.byDay.has(key));
      if (latest) {
        sel.selected = latest;
        resetListState(this.calendarList);
      }
    }

    if (sel.selected === null) {
      resetListState(this.calendarList);
      this.onChange();
      return;
    }

    const targetLimit = this.calendarList.pendingLimit ?? this.calendarList.limit;
    const gen = ++this.requestGen;
    void this.loadListWindow(
      dayCandidates(dateIndex, sel.selected),
      targetLimit,
      this.calendarList,
      gen,
      this.calendarList.loadingMore,
    );
  }

  private reportInvalid(id: string, readStamp?: FileRevision) {
    if (this.recordIndex.reportInvalidOrMissing) this.recordIndex.reportInvalidOrMissing(id, readStamp);
    else this.recordIndex.notifyChange([id]);
  }

  private async loadListWindow(
    candidates: readonly string[],
    targetLimit: number,
    state: ListModeState,
    gen: number,
    isLoadMore: boolean,
  ): Promise<LoadMoreResult> {
    if (!isLoadMore) state.loading = true;
    // Synchronously drop rows no longer belonging to the current candidate set.
    const candidateSet = new Set(candidates);
    for (const id of [...state.rows.keys()]) {
      if (!candidateSet.has(id)) {
        state.rows.delete(id);
        state.revisions.delete(id);
        state.dirtyIds.delete(id);
      }
    }
    const previousIds = new Set(state.rows.keys());
    this.onChange();

    const nextRows = new Map<string, Row>();
    const nextRevs = new Map<string, RowRevisions>();
    const removed: Array<{ id: string; rev?: FileRevision }> = [];
    let shownCount = 0;
    let hasMore = false;
    let firstAdded: string | undefined;

    for (let i = 0; i < candidates.length; i++) {
      if (!this.live || !this.active || gen !== this.requestGen) return { status: 'cancelled' };
      const id = candidates[i]!;
      if (shownCount >= targetLimit) {
        hasMore = true;
        break;
      }
      if (!this.rowNeedsRefresh(id, state)) {
        nextRows.set(id, state.rows.get(id)!);
        const rev = state.revisions.get(id);
        if (rev) nextRevs.set(id, rev);
        shownCount++;
        continue;
      }

      const result = await readPostRowDetailed(this.store, id, { treatInvalidAsMissing: true });
      if (!this.live || !this.active || gen !== this.requestGen) return { status: 'cancelled' };

      if (result.row === null) {
        removed.push({ id, rev: result.fileRevision });
        continue;
      }
      if (!previousIds.has(id)) firstAdded ??= id;
      nextRows.set(id, result.row);
      if ('text' in result.row) {
        nextRevs.set(id, { file: result.fileRevision, quote: result.quoteRevision });
      }
      // Transient I/O error rows occupy their page slot so bulk failures stay bounded.
      shownCount++;
    }

    if (!this.live || !this.active || gen !== this.requestGen) return { status: 'cancelled' };
    state.rows = nextRows;
    state.revisions = nextRevs;
    state.limit = targetLimit;
    state.pendingLimit = undefined;
    state.hasMore = hasMore;
    state.loading = false;
    state.loadingMore = false;
    state.dirtyAll = false;
    state.dirtyIds.clear();
    for (const item of removed) this.reportInvalid(item.id, item.rev);
    this.onChange();
    return { status: 'done', firstAdded };
  }

  getViewModel(): ReviewViewModel {
    const snap = this.recordIndex.snapshot;
    const dateIndex = this.getDateIndex(snap);

    if (this.currentMode === 'anniversary') {
      return {
        mode: 'anniversary',
        today: this.today,
        rows: this.anniversary.rows,
        loading: this.anniversary.loading,
        loadingMore: this.anniversary.loadingMore,
        hasMore: this.anniversary.hasMore,
        scope: evaluateScopeStatus(snap, d => onThisDay(d, this.today)),
      };
    }

    if (this.currentMode === 'calendar') {
      const sel = this.ensureCalendarInitialized();
      const monthScope = evaluateScopeStatus(snap, d => d.year === sel.year && d.month === sel.month);
      const dayScope = sel.selected ? evaluateScopeStatus(snap, d => sameLocalDay(d, sel.selected!)) : monthScope;
      const nextMoved = shiftMonth(sel.year, sel.month, 1);
      return {
        mode: 'calendar',
        today: this.today,
        rows: this.calendarList.rows,
        loading: this.calendarList.loading,
        loadingMore: this.calendarList.loadingMore,
        hasMore: this.calendarList.hasMore,
        scope: dayScope,
        monthScope,
        calendar: {
          year: sel.year,
          month: sel.month,
          selected: sel.selected,
          canNextMonth: !isMonthAfter(nextMoved.year, nextMoved.month, this.today),
          cells: buildCalendarCells(sel.year, sel.month, this.today, sel.selected, dateIndex, snap),
        },
      };
    }

    const { scope, random } = this.random.getViewModel(this.today, dateIndex, snap);
    return {
      mode: 'random',
      today: this.today,
      rows: this.currentRows,
      loading: this.random.isLoading && !random.hasCurrent,
      loadingMore: false,
      hasMore: false,
      scope,
      random,
    };
  }
}
