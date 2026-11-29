import { findTagTrigger, replaceTagTrigger, type TagEntry, type TagTrigger } from './post';

export type TagSuggestOptions = {
  input: HTMLTextAreaElement | HTMLInputElement;
  host: HTMLElement;
  allowCjkBreak: boolean;
  isComposing: () => boolean;
  isDisabled?: () => boolean;
  listLabel: string;
  lookup: (prefix: string) => TagEntry[];
  onSelect: (result: { value: string; caret: number }) => void;
};

let suggestSeq = 0;
const CARET_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown']);

export class TagSuggest {
  private readonly listEl: HTMLElement;
  private readonly listboxId: string;
  private items: TagEntry[] = [];
  private optionEls: HTMLButtonElement[] = [];
  private trigger?: TagTrigger;
  private activeIndex = 0;
  private open = false;
  private dismissed = false;

  private readonly onInput = () => this.refresh(true);
  private readonly onKeyUp = (event: Event) => {
    if (CARET_KEYS.has((event as KeyboardEvent).key)) this.refresh(true);
  };
  private readonly onClick = () => this.refresh(true);
  private readonly onBlur = () => this.close();
  private readonly onKeyDown = (event: Event) => this.handleKeyDown(event as KeyboardEvent);

  constructor(private readonly options: TagSuggestOptions) {
    this.listboxId = 'murmline-suggest-' + (++suggestSeq);
    this.listEl = options.host.createDiv({
      cls: 'murmline-suggest',
      attr: { role: 'listbox', 'aria-label': options.listLabel, id: this.listboxId },
    });
    this.listEl.hidden = true;
    this.listEl.onmousedown = event => { event.preventDefault(); };

    const { input } = options;
    input.setAttribute('aria-autocomplete', 'list');
    input.setAttribute('aria-controls', this.listboxId);
    input.setAttribute('aria-expanded', 'false');

    input.addEventListener('input', this.onInput);
    input.addEventListener('keyup', this.onKeyUp);
    input.addEventListener('click', this.onClick);
    input.addEventListener('blur', this.onBlur);
    input.addEventListener('keydown', this.onKeyDown);
  }

  get isOpen() {
    return this.open;
  }

  private currentTrigger(): TagTrigger | null {
    const { input, allowCjkBreak, isComposing, isDisabled } = this.options;
    if (isComposing() || isDisabled?.()) return null;
    const start = input.selectionStart;
    const end = input.selectionEnd;
    if (start === null || end === null || start !== end) return null;
    return findTagTrigger(input.value, start, allowCjkBreak);
  }

  private hasValidTrigger(trigger: TagTrigger | null): trigger is TagTrigger {
    return !!trigger && !!this.trigger
      && trigger.start === this.trigger.start
      && trigger.end === this.trigger.end
      && trigger.prefix === this.trigger.prefix;
  }

  refresh(userAction = true) {
    if (userAction) this.dismissed = false;
    else if (this.dismissed) return;
    const trigger = this.currentTrigger();
    if (!trigger) {
      this.close();
      return;
    }
    const entries = this.options.lookup(trigger.prefix);
    if (!entries.length) {
      this.close();
      return;
    }
    this.trigger = trigger;
    this.items = entries;
    this.activeIndex = 0;
    this.open = true;
    this.render();
  }

  close(dismissed = false) {
    if (dismissed) this.dismissed = true;
    if (!this.open) return;
    this.open = false;
    this.trigger = undefined;
    this.items = [];
    this.optionEls = [];
    this.activeIndex = 0;
    this.listEl.hidden = true;
    this.listEl.empty();
    this.options.input.setAttribute('aria-expanded', 'false');
    this.options.input.removeAttribute('aria-activedescendant');
  }

  destroy() {
    this.close();
    const { input } = this.options;
    input.removeEventListener('input', this.onInput);
    input.removeEventListener('keyup', this.onKeyUp);
    input.removeEventListener('click', this.onClick);
    input.removeEventListener('blur', this.onBlur);
    input.removeEventListener('keydown', this.onKeyDown);
    this.listEl.remove();
  }

  private render() {
    this.listEl.empty();
    this.optionEls = [];
    for (let i = 0; i < this.items.length; i++) {
      const entry = this.items[i]!;
      const optionId = this.listboxId + '-opt-' + i;
      const active = i === this.activeIndex;
      const item = this.listEl.createEl('button', {
        cls: active ? 'murmline-suggest-item is-active' : 'murmline-suggest-item',
        attr: {
          type: 'button',
          role: 'option',
          id: optionId,
          tabindex: '-1',
          'aria-selected': String(active),
        },
      });
      item.createSpan({ cls: 'murmline-suggest-tag', text: entry.tag });
      item.createSpan({ cls: 'murmline-suggest-count', text: String(entry.count) });
      item.onclick = () => this.select(i);
      this.optionEls.push(item);
    }
    this.listEl.hidden = false;
    this.options.input.setAttribute('aria-expanded', 'true');
    this.syncActive();
  }

  private syncActive() {
    const { input } = this.options;
    for (let i = 0; i < this.optionEls.length; i++) {
      const el = this.optionEls[i]!;
      const active = i === this.activeIndex;
      el.classList.toggle('is-active', active);
      el.setAttribute('aria-selected', String(active));
    }
    const activeEl = this.optionEls[this.activeIndex];
    if (activeEl) {
      input.setAttribute('aria-activedescendant', activeEl.id);
      activeEl.scrollIntoView({ block: 'nearest' });
    } else {
      input.removeAttribute('aria-activedescendant');
    }
  }

  private move(delta: number) {
    if (!this.items.length) return;
    this.activeIndex = (this.activeIndex + delta + this.items.length) % this.items.length;
    this.syncActive();
  }

  private select(index: number) {
    const entry = this.items[index];
    const trigger = this.currentTrigger();
    if (!entry || !this.hasValidTrigger(trigger)) {
      this.close();
      return;
    }
    const { input, onSelect } = this.options;
    const result = replaceTagTrigger(input.value, trigger, entry.tag);
    input.value = result.value;
    input.setSelectionRange?.(result.caret, result.caret);
    this.close();
    onSelect(result);
  }

  private handleKeyDown(event: KeyboardEvent) {
    if (!this.open || event.isComposing || this.options.isComposing() || this.options.isDisabled?.()) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      this.close(true);
      return;
    }
    if (!this.hasValidTrigger(this.currentTrigger())) {
      this.close();
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      this.move(event.key === 'ArrowDown' ? 1 : -1);
      return;
    }
    if ((event.key === 'Enter' && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey)
      || event.key === 'Tab') {
      event.preventDefault();
      event.stopPropagation();
      this.select(this.activeIndex);
    }
  }
}
