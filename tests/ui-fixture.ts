// Only the host operations used by the timeline. Hiding or disabling a focused
// button clears focus so a test cannot pass by focusing a detached control.
export class TestDocument {
  activeElement: TestElement | null = null;
  hidden = false;
  defaultView = { setInterval: () => 0, setTimeout: () => 0, clearTimeout: () => {} };
  private listeners = new Map<string, Set<(event: unknown) => void>>();
  addEventListener(type: string, handler: (event: unknown) => void) {
    let set = this.listeners.get(type);
    if (!set) { set = new Set(); this.listeners.set(type, set); }
    set.add(handler);
  }
  removeEventListener(type: string, handler: (event: unknown) => void) {
    this.listeners.get(type)?.delete(handler);
  }
  dispatch(type: string, event: Record<string, unknown> = {}) {
    for (const fn of this.listeners.get(type) ?? []) fn(event);
  }
}
type Options = { cls?: string; text?: string; attr?: Record<string, string> };
export class TestElement {
  children: TestElement[] = [];
  parent?: TestElement;
  attributes = new Map<string, string>();
  dataset: Record<string, string> = {};
  textContent = '';
  scrollTop = 0;
  onclick?: (event: { detail: number; defaultPrevented?: boolean; preventDefault: () => void }) => void;
  onmousedown?: (event: { preventDefault: () => void }) => void;
  private classes = new Set<string>();
  classList = {
    add: (name: string) => { this.classes.add(name); },
    remove: (name: string) => { this.classes.delete(name); },
    toggle: (name: string, force?: boolean) => {
      const next = force ?? !this.classes.has(name);
      if (next) this.classes.add(name);
      else this.classes.delete(name);
      return next;
    },
    contains: (name: string) => this.classes.has(name),
  };
  private textValue = '';
  private caretStart: number | null = null;
  private caretEnd: number | null = null;
  private listeners = new Map<string, Set<(event: unknown) => void>>();
  private invisible = false;
  private inactive = false;

  constructor(readonly ownerDocument: TestDocument, readonly cls = '') {
    for (const part of cls.split(/\s+/).filter(Boolean)) this.classes.add(part);
  }
  get value() { return this.textValue; }
  set value(v: string) {
    this.textValue = v;
    this.caretStart = v.length;
    this.caretEnd = v.length;
  }
  get selectionStart() { return this.caretStart ?? this.textValue.length; }
  set selectionStart(n: number | null) { this.caretStart = n; }
  get selectionEnd() { return this.caretEnd ?? this.textValue.length; }
  set selectionEnd(n: number | null) { this.caretEnd = n; }
  setSelectionRange(start: number, end: number) { this.caretStart = start; this.caretEnd = end; }
  get hidden() { return this.invisible; }
  set hidden(value: boolean) {
    this.invisible = value;
    if (value && this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = null;
  }
  get disabled() { return this.inactive; }
  set disabled(value: boolean) {
    this.inactive = value;
    if (value && this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = null;
  }
  focus() { if (!this.hidden && !this.disabled) this.ownerDocument.activeElement = this; }
  select() { this.focus(); }
  scrollIntoView() {}
  click(detail = 0) {
    if (this.hidden || this.disabled) return false;
    const event = { detail, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
    this.onclick?.(event);
    return !event.defaultPrevented;
  }
  addEventListener(type: string, handler: (event: unknown) => void) {
    let set = this.listeners.get(type);
    if (!set) { set = new Set(); this.listeners.set(type, set); }
    set.add(handler);
  }
  removeEventListener(type: string, handler: (event: unknown) => void) {
    this.listeners.get(type)?.delete(handler);
  }
  dispatch(type: string, event: Record<string, unknown> = {}) {
    const payload = {
      defaultPrevented: false,
      propagationStopped: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() { this.propagationStopped = true; },
      target: this,
      ...event,
    };
    for (const fn of this.listeners.get(type) ?? []) fn(payload);
    return payload;
  }
  createEl(_tag: string, options: Options = {}) {
    const child = new TestElement(this.ownerDocument, options.cls);
    child.textContent = options.text ?? '';
    child.attributes = new Map(Object.entries(options.attr ?? {}));
    this.insertBefore(child, null);
    return child;
  }
  createDiv(options?: Options) { return this.createEl('div', options); }
  createSpan(options?: Options) { return this.createEl('span', options); }
  addClass() {}
  toggleClass() {}
  empty() { this.children = []; this.textContent = ''; }
  setText(value: string) { this.textContent = value; }
  setAttribute(key: string, value: string) { this.attributes.set(key, value); }
  getAttribute(key: string) { return this.attributes.get(key) ?? null; }
  removeAttribute(key: string) { this.attributes.delete(key); }
  readOnly = false;
  isConnected = true;
  getBoundingClientRect() { return { top: 0, bottom: 20 }; }
  get firstElementChild(): TestElement | null { return this.children[0] ?? null; }
  get nextElementSibling(): TestElement | null {
    return this.parent?.children[this.parent.children.indexOf(this) + 1] ?? null;
  }
  insertBefore(child: TestElement, next: TestElement | null) {
    if (child === next) return;
    child.remove();
    child.parent = this;
    this.children.splice(next ? this.children.indexOf(next) : this.children.length, 0, child);
  }
  remove() {
    if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this), 1);
    this.parent = undefined;
  }
  contains(node: TestElement | null): boolean {
    return this === node || this.children.some(child => child.contains(node));
  }
  find(predicate: (el: TestElement) => boolean): TestElement | undefined {
    if (predicate(this)) return this;
    for (const child of this.children) {
      const match = child.find(predicate);
      if (match) return match;
    }
  }
}
