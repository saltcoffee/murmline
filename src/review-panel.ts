import { setIcon } from 'obsidian';
import type { Language } from './i18n';
import {
  formatCalendarDayAria,
  formatMonthTitle,
  localDayKey,
  type LocalDay,
  type ReviewMode,
} from './review';
import type { CalendarCellModel, ReviewViewModel } from './review-session';

export type ReviewPanelHandlers = {
  onModeChange: (mode: ReviewMode) => void;
  onPrevMonth: () => void;
  onNextMonth: () => void;
  onGoToday: () => void;
  onSelectDay: (day: LocalDay) => void;
  onDrawAnother: () => void;
  onRetryRandomDraw: () => void;
  onRetryScope: () => void;
  onBackToAll: () => void;
};

export class ReviewPanel {
  readonly topEl: HTMLElement;
  readonly bottomEl: HTMLElement;

  private readonly subNavEl: HTMLElement;
  private readonly modeButtons: Record<ReviewMode, HTMLButtonElement>;
  private readonly calendarEl: HTMLElement;
  private readonly prevBtn: HTMLButtonElement;
  private readonly nextBtn: HTMLButtonElement;
  private readonly monthLabelEl: HTMLElement;
  private readonly monthLiveEl: HTMLElement;
  private readonly todayBtn: HTMLButtonElement;
  private readonly gridEl: HTMLElement;
  private readonly noticeEl: HTMLElement;

  private readonly emptyEl: HTMLElement;
  private readonly randomBarEl: HTMLElement;
  private readonly randomMetaEl: HTMLElement;
  private readonly randomRetryBtn: HTMLButtonElement;
  private readonly randomDrawBtn: HTMLButtonElement;

  private lastMonthKey = '';
  private lastMonthTitle = '';
  private focusedDayKey: string | null = null;
  private dayButtons = new Map<string, HTMLButtonElement>();
  private lastCells: CalendarCellModel[] = [];

  constructor(
    topHost: HTMLElement,
    bottomHost: HTMLElement,
    private readonly lang: Language,
    private readonly handlers: ReviewPanelHandlers,
  ) {
    const { t } = lang;
    this.topEl = topHost.createDiv({ cls: 'murmline-review-top' });
    this.topEl.hidden = true;

    this.subNavEl = this.topEl.createEl('nav', {
      cls: 'murmline-review-nav',
      attr: { 'aria-label': t.reviewNavLabel },
    });
    const mkTab = (mode: ReviewMode, text: string) => {
      const btn = this.subNavEl.createEl('button', {
        cls: 'murmline-review-tab',
        text,
        attr: { type: 'button' },
      });
      btn.onclick = () => this.handlers.onModeChange(mode);
      return btn;
    };
    this.modeButtons = {
      anniversary: mkTab('anniversary', t.onThisDay),
      calendar: mkTab('calendar', t.calendar),
      random: mkTab('random', t.random),
    };

    this.calendarEl = this.topEl.createDiv({ cls: 'murmline-calendar' });
    this.calendarEl.hidden = true;

    const calHeader = this.calendarEl.createDiv({ cls: 'murmline-cal-header' });
    const navGroup = calHeader.createDiv({ cls: 'murmline-cal-nav' });
    this.prevBtn = navGroup.createEl('button', {
      cls: 'clickable-icon murmline-cal-nav-btn',
      attr: { type: 'button', 'aria-label': t.prevMonth },
    });
    setIcon(this.prevBtn, 'chevron-left');
    this.prevBtn.onclick = () => this.handlers.onPrevMonth();

    this.monthLabelEl = navGroup.createDiv({ cls: 'murmline-cal-title' });
    this.monthLiveEl = navGroup.createSpan({
      cls: 'murmline-sr-only',
      attr: { role: 'status', 'aria-live': 'polite' },
    });

    this.nextBtn = navGroup.createEl('button', {
      cls: 'clickable-icon murmline-cal-nav-btn',
      attr: { type: 'button', 'aria-label': t.nextMonth },
    });
    setIcon(this.nextBtn, 'chevron-right');
    this.nextBtn.onclick = () => {
      const hadFocus = this.topEl.ownerDocument.activeElement === this.nextBtn;
      this.handlers.onNextMonth();
      if (hadFocus && this.nextBtn.disabled) this.focusRovingDay();
    };

    this.todayBtn = calHeader.createEl('button', {
      cls: 'murmline-cal-today-btn',
      text: t.today,
      attr: { type: 'button' },
    });
    this.todayBtn.onclick = () => {
      this.focusedDayKey = null;
      this.handlers.onGoToday();
    };

    const weekdaysEl = this.calendarEl.createDiv({ cls: 'murmline-cal-weekdays', attr: { 'aria-hidden': 'true' } });
    for (const dayName of t.weekdays) {
      weekdaysEl.createSpan({ cls: 'murmline-cal-weekday', text: dayName });
    }

    this.gridEl = this.calendarEl.createDiv({
      cls: 'murmline-cal-grid',
      attr: { role: 'group', 'aria-label': t.calendarGridLabel },
    });

    this.noticeEl = this.topEl.createDiv({
      cls: 'murmline-review-notice',
      attr: { role: 'status', 'aria-live': 'polite' },
    });
    this.noticeEl.hidden = true;

    this.bottomEl = bottomHost.createDiv({ cls: 'murmline-review-bottom' });
    this.bottomEl.hidden = true;

    this.emptyEl = this.bottomEl.createDiv({ cls: 'murmline-review-empty', attr: { role: 'status' } });
    this.emptyEl.hidden = true;

    this.randomBarEl = this.bottomEl.createDiv({ cls: 'murmline-random-bar' });
    this.randomBarEl.hidden = true;
    const randomLeft = this.randomBarEl.createDiv({ cls: 'murmline-random-meta' });
    this.randomMetaEl = randomLeft.createSpan({ cls: 'murmline-random-hint' });
    this.randomRetryBtn = randomLeft.createEl('button', {
      cls: 'murmline-banner-action',
      text: t.retry,
      attr: { type: 'button' },
    });
    this.randomRetryBtn.hidden = true;
    this.randomRetryBtn.onclick = () => this.handlers.onRetryRandomDraw();

    this.randomDrawBtn = this.randomBarEl.createEl('button', {
      cls: 'murmline-random-draw',
      text: t.anotherThought,
      attr: { type: 'button' },
    });
    this.randomDrawBtn.onclick = () => this.handlers.onDrawAnother();
  }

  setVisible(visible: boolean) {
    this.topEl.hidden = !visible;
    this.bottomEl.hidden = !visible;
  }

  hasPartialErrorBanner(model: ReviewViewModel): boolean {
    if (model.scope.failed) return true;
    if (model.mode === 'calendar' && model.monthScope?.failed) return true;
    return false;
  }

  render(model: ReviewViewModel) {
    this.renderSubNav(model.mode);
    this.renderCalendar(model);
    this.renderNotice(model);
    this.renderEmpty(model);
    this.renderRandomBar(model);
  }

  private renderSubNav(mode: ReviewMode) {
    for (const key of ['anniversary', 'calendar', 'random'] as const) {
      const btn = this.modeButtons[key];
      const active = key === mode;
      btn.classList.toggle('is-active', active);
      if (active) btn.setAttribute('aria-current', 'page');
      else btn.removeAttribute('aria-current');
    }
  }

  private renderCalendar(model: ReviewViewModel) {
    const cal = model.calendar;
    this.calendarEl.hidden = !cal;
    if (!cal) return;

    const title = formatMonthTitle(cal.year, cal.month, this.lang);
    this.monthLabelEl.setText(title);
    if (this.lastMonthTitle && this.lastMonthTitle !== title) {
      this.monthLiveEl.setText(title);
    }
    this.lastMonthTitle = title;
    this.nextBtn.disabled = !cal.canNextMonth;

    const monthKey = cal.year + '-' + cal.month;
    const monthChanged = monthKey !== this.lastMonthKey;
    this.lastMonthKey = monthKey;
    this.lastCells = cal.cells;

    if (monthChanged) {
      this.focusedDayKey = null;
      this.dayButtons.clear();
      this.gridEl.empty();
      for (const cell of cal.cells) {
        if (!cell.day || !cell.key) {
          this.gridEl.createSpan({ cls: 'murmline-cal-empty', attr: { 'aria-hidden': 'true' } });
          continue;
        }
        const day = cell.day;
        const btn = this.gridEl.createEl('button', {
          cls: 'murmline-cal-day',
          attr: { type: 'button' },
        });
        btn.dataset.day = cell.key;
        btn.createSpan({ cls: 'murmline-cal-num', text: String(day.day) });
        btn.createSpan({ cls: 'murmline-cal-dot', attr: { 'aria-hidden': 'true' } });
        btn.onclick = () => {
          this.focusedDayKey = cell.key;
          this.handlers.onSelectDay(day);
        };
        btn.addEventListener('keydown', event => this.onDayKeyDown(event as KeyboardEvent, day));
        this.dayButtons.set(cell.key, btn);
      }
    }

    const rovingKey = this.pickRovingKey(cal.cells, cal.selected);
    for (const cell of cal.cells) {
      if (!cell.day || !cell.key) continue;
      const btn = this.dayButtons.get(cell.key);
      if (!btn) continue;
      btn.disabled = cell.isFuture;
      btn.classList.toggle('is-today', cell.isToday);
      btn.classList.toggle('is-selected', cell.isSelected);
      btn.classList.toggle('has-records', cell.hasRecords);
      btn.classList.toggle('is-future', cell.isFuture);
      btn.setAttribute('tabindex', !cell.isFuture && cell.key === rovingKey ? '0' : '-1');
      if (cell.isToday) btn.setAttribute('aria-current', 'date');
      else btn.removeAttribute('aria-current');
      if (cell.isFuture) btn.removeAttribute('aria-pressed');
      else btn.setAttribute('aria-pressed', String(cell.isSelected));
      btn.setAttribute('aria-label', formatCalendarDayAria(cell.day, {
        hasRecords: cell.hasRecords,
        pending: cell.pending,
        isToday: cell.isToday,
        isSelected: cell.isSelected,
      }, this.lang));
    }
  }

  private pickRovingKey(cells: CalendarCellModel[], selected: LocalDay | null): string | null {
    if (this.focusedDayKey) {
      const focused = cells.find(c => c.key === this.focusedDayKey && !c.isFuture);
      if (focused?.key) return focused.key;
    }
    if (selected) {
      const selKey = localDayKey(selected);
      const match = cells.find(c => c.key === selKey && !c.isFuture);
      if (match?.key) return match.key;
    }
    const first = cells.find(c => c.day && !c.isFuture);
    return first?.key ?? null;
  }

  private onDayKeyDown(event: KeyboardEvent, day: LocalDay) {
    let delta: number;
    if (event.key === 'ArrowLeft') delta = -1;
    else if (event.key === 'ArrowRight') delta = 1;
    else if (event.key === 'ArrowUp') delta = -7;
    else if (event.key === 'ArrowDown') delta = 7;
    else return;

    event.preventDefault();
    const targetDay = day.day + delta;
    const targetCell = this.lastCells.find(c => c.day && c.day.day === targetDay && !c.isFuture);
    if (!targetCell?.key) return;
    const prevKey = localDayKey(day);
    const prevBtn = this.dayButtons.get(prevKey);
    const nextBtn = this.dayButtons.get(targetCell.key);
    if (!nextBtn) return;
    this.focusedDayKey = targetCell.key;
    prevBtn?.setAttribute('tabindex', '-1');
    nextBtn.setAttribute('tabindex', '0');
    nextBtn.focus();
  }

  private focusRovingDay() {
    for (const btn of this.dayButtons.values()) {
      if (btn.getAttribute('tabindex') === '0' && !btn.disabled) {
        btn.focus();
        return;
      }
    }
  }

  private renderNotice(model: ReviewViewModel) {
    const { t } = this.lang;
    const hasFailure = this.hasPartialErrorBanner(model);
    const hasPending = model.scope.pending || (model.mode === 'calendar' && !!model.monthScope?.pending);

    this.noticeEl.empty();
    if (hasFailure) {
      const row = this.noticeEl.createDiv({ cls: 'murmline-banner' });
      row.createSpan({ text: t.reviewPartialError });
      const retry = row.createEl('button', {
        cls: 'murmline-banner-action',
        text: t.retry,
        attr: { type: 'button' },
      });
      retry.onclick = () => this.handlers.onRetryScope();
      this.noticeEl.hidden = false;
      return;
    }

    if (hasPending) {
      this.noticeEl.createDiv({ cls: 'murmline-status', text: t.reviewOrganizing });
      this.noticeEl.hidden = false;
      return;
    }

    if (model.loading && model.rows.size === 0) {
      this.noticeEl.createDiv({ cls: 'murmline-status', text: t.loading });
      this.noticeEl.hidden = false;
      return;
    }

    this.noticeEl.hidden = true;
  }

  private renderEmpty(model: ReviewViewModel) {
    const { t } = this.lang;
    this.emptyEl.empty();

    if (model.loading || !model.scope.complete || model.rows.size > 0) {
      this.emptyEl.hidden = true;
      return;
    }

    if (model.mode === 'anniversary') {
      this.emptyEl.createDiv({ cls: 'murmline-review-empty-text', text: t.anniversaryEmpty });
      const actions = this.emptyEl.createDiv({ cls: 'murmline-review-empty-actions' });
      const calBtn = actions.createEl('button', { text: t.openCalendar, attr: { type: 'button' } });
      calBtn.onclick = () => this.handlers.onModeChange('calendar');
      const randBtn = actions.createEl('button', { text: t.random, attr: { type: 'button' } });
      randBtn.onclick = () => this.handlers.onModeChange('random');
      this.emptyEl.hidden = false;
      return;
    }

    if (model.mode === 'calendar') {
      const text = model.calendar?.selected ? t.calendarEmptyDay : t.calendarEmptyMonth;
      this.emptyEl.createDiv({ cls: 'murmline-review-empty-text', text });
      this.emptyEl.hidden = false;
      return;
    }

    if (model.mode === 'random') {
      if (model.random && model.random.poolSize === 0 && !model.random.hasDrawError) {
        this.emptyEl.createDiv({ cls: 'murmline-review-empty-text', text: t.randomEmpty });
        const actions = this.emptyEl.createDiv({ cls: 'murmline-review-empty-actions' });
        const allBtn = actions.createEl('button', { text: t.backToAll, attr: { type: 'button' } });
        allBtn.onclick = () => this.handlers.onBackToAll();
        this.emptyEl.hidden = false;
        return;
      }
    }

    this.emptyEl.hidden = true;
  }

  private renderRandomBar(model: ReviewViewModel) {
    const { t } = this.lang;
    const rand = model.random;
    if (!rand || (!rand.hasCurrent && !rand.hasDrawError && !rand.drawing && rand.poolSize === 0)) {
      this.randomBarEl.hidden = true;
      return;
    }
    this.randomBarEl.hidden = false;
    if (rand.hasDrawError) {
      this.randomMetaEl.setText(t.readError);
      this.randomRetryBtn.hidden = false;
    } else if (rand.onlyOne) {
      this.randomMetaEl.setText(t.randomOnlyOne);
      this.randomRetryBtn.hidden = true;
    } else {
      this.randomMetaEl.setText('');
      this.randomRetryBtn.hidden = true;
    }
    this.randomDrawBtn.disabled = !rand.canDraw;
    this.randomDrawBtn.setText(rand.drawing ? t.loading : t.anotherThought);
  }
}
