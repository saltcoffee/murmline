import { setIcon } from 'obsidian';
import { errorDetail, type QuoteSnapshot, type Row } from './feed';
import type { Language } from './i18n';
import { createdAt, dayKey, dayLabel, localTime, tokenizeBody, type Post } from './post';

type Handlers = {
  menu: (post: Post, button: HTMLButtonElement) => void;
  retry: (id: string) => void;
  quote: (id: string) => void;
  retryQuote: (id: string) => void;
  tag: (tag: string) => void;
  wikilink: (linkpath: string, sourceId: string) => void;
  toggleLike: (id: string, desired: boolean) => void;
  startQuote: (post: Post) => void;
};

export type RowMeta = {
  isLiked: (id: string) => boolean;
  isLikePending: (id: string) => boolean;
  likesAvailable: boolean;
  likesHasConfirmed: boolean;
  quoteCount: (id: string) => number | undefined;
  quoteDisabled: boolean;
};

type Item = {
  el: HTMLElement;
  divider: HTMLElement;
  time: HTMLElement;
  content: HTMLElement;
  body: HTMLElement;
  actions: HTMLElement;
  likeBtn: HTMLButtonElement;
  quoteBtn: HTMLButtonElement;
  quoteCount: HTMLElement;
  action: HTMLButtonElement;
  quote?: HTMLElement;
  quoteMeta?: HTMLElement;
  highlightTimer?: number;
  popTimer?: number;
  row?: Row;
  dateKey?: string;
  clock?: string;
  wasLiked?: boolean;
  wasUnknown?: boolean;
};

let countIdSeq = 0;

export class TimelineList {
  private items = new Map<string, Item>();
  constructor(private container: HTMLElement, private scroll: HTMLElement, private lang: Language,
    private handlers: Handlers) {}

  private create(): Item {
    const el = this.container.createEl('article', { cls: 'murmline-entry' });
    const divider = el.createEl('h3', { cls: 'murmline-divider' });
    const row = el.createDiv({ cls: 'murmline-row' });
    const time = row.createEl('time', { cls: 'murmline-time' });
    const rail = row.createDiv({ cls: 'murmline-rail', attr: { 'aria-hidden': 'true' } });
    rail.createSpan({ cls: 'murmline-dot' });
    const content = row.createDiv({ cls: 'murmline-content' });
    const body = content.createDiv({ cls: 'murmline-body' });
    const actions = content.createDiv({ cls: 'murmline-entry-bar' });
    const likeBtn = actions.createEl('button', {
      cls: 'clickable-icon murmline-like-btn',
      attr: { type: 'button' },
    });
    setIcon(likeBtn, 'heart');
    const quoteGroup = actions.createSpan({ cls: 'murmline-quote-group' });
    const quoteBtn = quoteGroup.createEl('button', {
      cls: 'clickable-icon murmline-quote-btn',
      attr: { type: 'button' },
    });
    setIcon(quoteBtn, 'corner-up-left');
    const countId = 'murmline-qcount-' + (++countIdSeq);
    const quoteCount = quoteGroup.createSpan({
      cls: 'murmline-quote-count',
      attr: { id: countId },
    });
    quoteCount.hidden = true;
    const action = row.createEl('button', { cls: 'clickable-icon murmline-action' });
    return { el, divider, time, content, body, actions, likeBtn, quoteBtn, quoteCount, action };
  }

  render(rows: Map<string, Row>, clock: string, meta?: RowMeta) {
    const ids = [...rows.keys()].sort().reverse();
    const top = this.scroll.getBoundingClientRect().top;
    const active = this.container.ownerDocument.activeElement;
    // Preserve a partly visible entry, including its offset above the viewport.
    let anchor: Item | undefined;
    let offset = 0;
    if (this.scroll.scrollTop > 0) {
      for (const el of this.container.children) {
        const item = this.items.get((el as HTMLElement).dataset.id!);
        if (!item?.row || !rows.has(item.row.id)) continue;
        const rect = el.getBoundingClientRect();
        if (rect.bottom > top) { anchor = item; offset = rect.top; break; }
      }
    }
    for (const [id, item] of this.items) {
      if (!rows.has(id)) {
        this.clearTimers(item);
        item.el.remove();
        this.items.delete(id);
      }
    }
    let next = this.container.firstElementChild;
    let previousDay = '';
    const now = new Date();
    const dates = ids.map(id => createdAt(id));
    const keys = dates.map(date => dayKey(date));
    for (let i = 0; i < ids.length; i++) {
      const id = ids[i]!;
      const row = rows.get(id)!;
      const item = this.items.get(id) ?? this.create();
      this.items.set(id, item);
      item.el.dataset.id = id;
      if (item.el !== next) this.container.insertBefore(item.el, next);
      next = item.el.nextElementSibling;
      const date = dates[i]!;
      const key = keys[i]!;
      const divider = key !== previousDay;
      const dayEnd = keys[i + 1] !== key;
      const time = localTime(date);
      const clockChanged = item.clock !== clock;
      item.el.classList.toggle('is-day-start', divider);
      item.el.classList.toggle('is-day-end', dayEnd);
      if ('text' in row && (item.row !== row || clockChanged)) {
        item.action.setAttribute('aria-label', this.lang.t.more + ' · ' + time);
      }
      if (clockChanged || item.divider.hidden === divider || item.dateKey !== key) {
        item.divider.hidden = !divider;
        if (divider) item.divider.setText(dayLabel(date, now, this.lang));
        item.time.setText(time);
        item.time.setAttribute('datetime', date.toISOString());
        item.dateKey = key;
        item.clock = clock;
      }
      previousDay = key;
      if (item.row === row) {
        if (clockChanged && 'text' in row && row.quote?.status === 'ok' && item.quoteMeta) {
          item.quoteMeta.setText(this.quoteLabel(row.quote.id, now));
        }
        this.updateActions(item, id, row, meta);
        continue;
      }
      item.row = row;
      const { t } = this.lang;
      if ('text' in row) {
        this.fillBody(item.body, id, row.text);
        item.action.empty();
        item.action.classList.remove('is-retry');
        setIcon(item.action, 'ellipsis');
        item.action.title = t.more;
        item.action.onclick = () => this.handlers.menu({ id, text: row.text, quoteId: row.quote?.id }, item.action);
        this.renderQuote(item, row, now);
      } else {
        item.body.setText([t.readError, errorDetail(row.error, t)].filter(Boolean).join(' '));
        item.action.setText(t.retry);
        item.action.classList.add('is-retry');
        item.action.setAttribute('aria-label', t.retry);
        item.action.title = t.retry;
        item.action.onclick = () => this.handlers.retry(id);
        item.quote?.remove();
        item.quote = undefined;
        item.quoteMeta = undefined;
        item.el.classList.remove('has-quote');
      }
      this.updateActions(item, id, row, meta);
    }
    if (active && this.container.contains(active) && active !== this.container.ownerDocument.activeElement)
      (active as HTMLElement).focus({ preventScroll: true });
    if (anchor) this.scroll.scrollTop += anchor.el.getBoundingClientRect().top - offset;
  }

  private updateActions(item: Item, id: string, row: Row, meta?: RowMeta) {
    if (!('text' in row) || !meta) {
      item.actions.hidden = true;
      return;
    }
    const { t } = this.lang;
    item.actions.hidden = false;

    const unknown = !meta.likesHasConfirmed && !meta.likesAvailable;
    const liked = !unknown && meta.isLiked(id);
    const pending = meta.isLikePending(id);
    const likeDisabled = !meta.likesAvailable || pending;

    if (item.wasLiked === false && liked) {
      this.triggerLikePop(item);
    }
    item.wasLiked = unknown ? undefined : liked;

    if (item.wasUnknown !== unknown) {
      item.likeBtn.empty();
      setIcon(item.likeBtn, unknown ? 'heart-off' : 'heart');
      item.wasUnknown = unknown;
    }

    item.likeBtn.classList.toggle('is-liked', liked);
    item.likeBtn.classList.toggle('is-unknown', unknown);
    item.likeBtn.disabled = false;
    item.likeBtn.setAttribute('aria-disabled', String(likeDisabled));
    if (unknown) {
      item.likeBtn.removeAttribute('aria-pressed');
      item.likeBtn.setAttribute('aria-label', t.likesUnavailable);
      item.likeBtn.title = t.likesUnavailable;
    } else {
      item.likeBtn.setAttribute('aria-pressed', String(liked));
      const label = liked ? t.unlike : t.like;
      item.likeBtn.setAttribute('aria-label', label);
      item.likeBtn.title = label;
    }
    item.likeBtn.onclick = () => {
      if (!likeDisabled) this.handlers.toggleLike(id, !liked);
    };

    const count = meta.quoteCount(id);
    const showCount = count !== undefined && count > 0;
    item.quoteBtn.disabled = meta.quoteDisabled;
    item.quoteBtn.title = t.quote;
    item.quoteBtn.setAttribute('aria-label', t.quote);
    if (showCount) {
      const countText = t.quoteCountLabel(count);
      const countId = item.quoteCount.getAttribute('id');
      if (countId) item.quoteBtn.setAttribute('aria-describedby', countId);
      item.quoteCount.hidden = false;
      item.quoteCount.setText(String(count));
      item.quoteCount.setAttribute('aria-label', countText);
    } else {
      item.quoteBtn.removeAttribute('aria-describedby');
      item.quoteCount.hidden = true;
      item.quoteCount.setText('');
      item.quoteCount.removeAttribute('aria-label');
    }
    item.quoteBtn.onclick = () => this.handlers.startQuote({ id, text: row.text, quoteId: row.quote?.id });
  }

  private triggerLikePop(item: Item) {
    if (item.popTimer !== undefined) {
      this.container.ownerDocument.defaultView?.clearTimeout(item.popTimer);
      item.popTimer = undefined;
    }
    item.likeBtn.classList.remove('is-pop');
    item.likeBtn.classList.add('is-pop');
    const win = this.container.ownerDocument.defaultView;
    if (win) {
      item.popTimer = win.setTimeout(() => {
        item.popTimer = undefined;
        item.likeBtn.classList.remove('is-pop');
      }, 240);
    }
  }

  private hasSelection(el: HTMLElement) {
    const selection = this.container.ownerDocument.defaultView?.getSelection?.();
    if (!selection || selection.isCollapsed || !selection.toString()) return false;
    return (!!selection.anchorNode && el.contains(selection.anchorNode))
      || (!!selection.focusNode && el.contains(selection.focusNode));
  }

  private fillBody(body: HTMLElement, id: string, text: string) {
    body.empty();
    for (const token of tokenizeBody(text)) {
      if (token.type === 'tag') {
        const tag = body.createEl('button', { cls: 'murmline-tag', text: token.value, attr: { type: 'button' } });
        tag.onclick = event => {
          if (event.detail === 0 || !this.hasSelection(tag)) this.handlers.tag(token.value);
        };
      } else if (token.type === 'url') {
        const link = body.createEl('a', {
          cls: 'murmline-link',
          text: token.value,
          attr: { href: token.href, target: '_blank', rel: 'noopener noreferrer' },
        });
        link.onclick = event => {
          if (event.detail !== 0 && this.hasSelection(link)) event.preventDefault();
        };
      } else if (token.type === 'wikilink') {
        const link = body.createEl('button', {
          cls: 'murmline-wikilink',
          text: token.display,
          attr: { type: 'button', title: token.linkpath },
        });
        link.onclick = event => {
          if (event.detail === 0 || !this.hasSelection(link)) this.handlers.wikilink(token.linkpath, id);
        };
      } else {
        body.createSpan({ text: token.value });
      }
    }
  }

  private quoteLabel(id: string, now: Date) {
    const date = createdAt(id);
    return dayLabel(date, now, this.lang) + ' ' + localTime(date);
  }

  private renderQuote(item: Item, row: { id: string; text: string; quote?: QuoteSnapshot }, now: Date) {
    item.quote?.remove();
    item.quote = undefined;
    item.quoteMeta = undefined;
    const quote = row.quote;
    item.el.classList.toggle('has-quote', !!quote);
    if (!quote) return;
    const { t } = this.lang;
    let card: HTMLElement;
    if (quote.status === 'ok') {
      const btn = item.content.createEl('button', { cls: 'murmline-quote', attr: { type: 'button' } });
      item.quoteMeta = btn.createDiv({ cls: 'murmline-quote-meta', text: this.quoteLabel(quote.id, now) });
      btn.createDiv({ cls: 'murmline-quote-text', text: quote.text });
      btn.onclick = event => {
        if (event.detail === 0 || !this.hasSelection(btn)) this.handlers.quote(quote.id);
      };
      card = btn;
    } else if (quote.status === 'missing') {
      card = item.content.createDiv({ cls: 'murmline-quote is-missing' });
      card.createSpan({ cls: 'murmline-quote-meta', text: t.quoteDeleted });
    } else {
      card = item.content.createDiv({ cls: 'murmline-quote is-error' });
      card.createSpan({ cls: 'murmline-quote-meta', text: t.quoteFailed });
      const retry = card.createEl('button', { cls: 'murmline-quote-retry', text: t.retry, attr: { type: 'button' } });
      retry.onclick = () => this.handlers.retryQuote(row.id);
    }
    item.content.insertBefore(card, item.actions);
    item.quote = card;
  }

  private clearTimers(item: Item) {
    const win = this.container.ownerDocument.defaultView;
    if (item.highlightTimer !== undefined) {
      win?.clearTimeout(item.highlightTimer);
      item.highlightTimer = undefined;
    }
    if (item.popTimer !== undefined) {
      win?.clearTimeout(item.popTimer);
      item.popTimer = undefined;
    }
  }

  focus(id: string, preventScroll = true) {
    const item = this.items.get(id);
    item?.action.focus({ preventScroll });
    return !!item;
  }

  focusLike(id: string, preventScroll = true) {
    const item = this.items.get(id);
    if (!item || item.actions.hidden || item.likeBtn.getAttribute('aria-disabled') === 'true') return false;
    item.likeBtn.focus({ preventScroll });
    return true;
  }

  hasFocusIn(id: string): boolean {
    const item = this.items.get(id);
    const active = this.container.ownerDocument.activeElement;
    return !!item && !!active && item.el.contains(active);
  }

  reveal(id: string) {
    const item = this.items.get(id);
    if (!item) return false;
    this.clearTimers(item);
    const win = this.container.ownerDocument.defaultView;
    const reduced = win?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ?? false;
    item.el.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'center' });
    item.el.classList.remove('is-highlighted');
    void item.el.offsetWidth;
    item.el.classList.add('is-highlighted');
    if (win) {
      item.highlightTimer = win.setTimeout(() => {
        item.highlightTimer = undefined;
        item.el.classList.remove('is-highlighted');
      }, 1200);
    }
    item.action.focus({ preventScroll: true });
    return true;
  }

  clear() {
    for (const item of this.items.values()) this.clearTimers(item);
  }
}
