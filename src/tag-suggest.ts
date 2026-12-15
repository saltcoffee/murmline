import { isInsideWikilink } from './note-suggest';
import { findTagTrigger, replaceTagTrigger, type TagEntry, type TagTrigger } from './post';

export type SuggestTrigger = {
  kind: string;
  start: number;
  end: number;
  prefix: string;
  replaceEnd?: number;
};

export type SuggestItem = {
  primary: string;
  secondary?: string;
  payload: unknown;
};

export type SuggestProvider = {
  kind: string;
  listLabel: string;
  findTrigger: (text: string, caret: number) => SuggestTrigger | null;
  lookup: (prefix: string) => SuggestItem[];
  apply: (text: string, trigger: SuggestTrigger, item: SuggestItem) => { value: string; caret: number } | null;
};

export type InputSuggestOptions = {
  input: HTMLTextAreaElement | HTMLInputElement;
  host: HTMLElement;
  isComposing: () => boolean;
  isDisabled?: () => boolean;
  providers: SuggestProvider[];
  onSelect: (result: { value: string; caret: number }) => void;
};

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

export function createTagProvider(options: {
  allowCjkBreak: boolean;
  listLabel: string;
  lookup: (prefix: string) => TagEntry[];
  suppressInWikilink?: boolean;
}): SuggestProvider {
  return {
    kind: 'tag',
    listLabel: options.listLabel,
    findTrigger(text, caret) {
      if (options.suppressInWikilink && isInsideWikilink(text, caret)) return null;
      const trigger: TagTrigger | null = findTagTrigger(text, caret, options.allowCjkBreak);
      return trigger ? { kind: 'tag', ...trigger } : null;
    },
    lookup(prefix) {
      return options.lookup(prefix).map(entry => ({
        primary: entry.tag,
        secondary: String(entry.count),
        payload: entry,
      }));
    },
    apply(text, trigger, item) {
      const entry = item.payload as TagEntry;
      return replaceTagTrigger(text, { start: trigger.start, end: trigger.end, prefix: trigger.prefix }, entry.tag);
    },
  };
}

export class InputSuggest {
  private readonly listEl: HTMLElement;
  private readonly listboxId: string;
  private items: SuggestItem[] = [];
  private optionEls: HTMLButtonElement[] = [];
  private activeProvider?: SuggestProvider;
  private trigger?: SuggestTrigger;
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

  constructor(private readonly options: InputSuggestOptions) {
    this.listboxId = 'murmline-suggest-' + (++suggestSeq);
    this.listEl = options.host.createDiv({
      cls: 'murmline-suggest',
      attr: {
        role: 'listbox',
        'aria-label': options.providers[0]?.listLabel ?? '',
        id: this.listboxId,
      },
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

  private findActive(): { provider: SuggestProvider; trigger: SuggestTrigger } | null {
    const { input, isComposing, isDisabled, providers } = this.options;
    if (isComposing() || isDisabled?.()) return null;
    const start = input.selectionStart;
    const end = input.selectionEnd;
    if (start === null || end === null || start !== end) return null;
    for (const provider of providers) {
      const trigger = provider.findTrigger(input.value, start);
      if (trigger) return { provider, trigger };
    }
    return null;
  }

  private matchesTrigger(found: { provider: SuggestProvider; trigger: SuggestTrigger } | null): boolean {
    if (!found || !this.trigger || !this.activeProvider) return false;
    return found.provider === this.activeProvider
      && found.trigger.kind === this.trigger.kind
      && found.trigger.start === this.trigger.start
      && found.trigger.end === this.trigger.end
      && found.trigger.replaceEnd === this.trigger.replaceEnd
      && found.trigger.prefix === this.trigger.prefix;
  }

  refresh(userAction = true) {
    if (userAction) this.dismissed = false;
    else if (this.dismissed) return;
    const found = this.findActive();
    if (!found) {
      this.close();
      return;
    }
    const entries = found.provider.lookup(found.trigger.prefix);
    if (!entries.length) {
      this.close();
      return;
    }
    let nextIndex = 0;
    if (!userAction && this.open && this.activeProvider === found.provider) {
      const prev = this.items[this.activeIndex];
      if (prev) {
        const preserved = entries.findIndex(e => e.primary === prev.primary && e.secondary === prev.secondary);
        if (preserved >= 0) nextIndex = preserved;
      }
    }
    this.activeProvider = found.provider;
    this.trigger = found.trigger;
    this.items = entries;
    this.activeIndex = nextIndex;
    this.open = true;
    this.listEl.setAttribute('aria-label', found.provider.listLabel);
    this.render();
  }

  close(dismissed = false) {
    if (dismissed) this.dismissed = true;
    if (!this.open) return;
    this.open = false;
    this.activeProvider = undefined;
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
      item.createSpan({ cls: 'murmline-suggest-tag', text: entry.primary });
      if (entry.secondary) {
        item.createSpan({ cls: 'murmline-suggest-count', text: entry.secondary });
      }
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
    const found = this.findActive();
    if (!entry || !this.matchesTrigger(found)) {
      this.close();
      return;
    }
    const { input, onSelect } = this.options;
    const result = found!.provider.apply(input.value, found!.trigger, entry);
    if (!result) {
      this.refresh(false);
      return;
    }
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
    if (!this.matchesTrigger(this.findActive())) {
      this.close();
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      this.move(event.key === 'ArrowDown' ? 1 : -1);
      return;
    }
    if (((event.key === 'Enter' || event.key === 'Tab')
      && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey)) {
      event.preventDefault();
      event.stopPropagation();
      this.select(this.activeIndex);
    }
  }
}

export class TagSuggest extends InputSuggest {
  constructor(options: TagSuggestOptions) {
    super({
      input: options.input,
      host: options.host,
      isComposing: options.isComposing,
      isDisabled: options.isDisabled,
      providers: [createTagProvider({
        allowCjkBreak: options.allowCjkBreak,
        listLabel: options.listLabel,
        lookup: options.lookup,
      })],
      onSelect: options.onSelect,
    });
  }
}
