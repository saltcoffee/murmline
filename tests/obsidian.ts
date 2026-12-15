import { TestDocument, TestElement } from './ui-fixture';

export class Entry {
  constructor(public path: string) {}
  get name() { return this.path.split('/').pop()!; }
  get basename() {
    const name = this.name;
    return name.toLowerCase().endsWith('.md') ? name.slice(0, -3) : name;
  }
}
export class TFile extends Entry {
  stat = { ctime: 1, mtime: 1, size: 1 };
}
export class TFolder extends Entry {
  children: Entry[] = [];
}

export class MarkdownView {
  file: TFile | null = null;
  editor?: {
    getCursor?: (which?: 'from' | 'to' | 'anchor' | 'head') => { line: number; ch: number };
    listSelections?: () => Array<{ anchor: { line: number; ch: number }; head: { line: number; ch: number } }>;
    setSelection?: (from: { line: number; ch: number }, to: { line: number; ch: number }) => void;
    setSelections?: (ranges: Array<{ anchor: { line: number; ch: number }; head: { line: number; ch: number } }>) => void;
    focus?: () => void;
  };
}

export class Modal {
  modalEl = new TestElement(new TestDocument());
  contentEl = new TestElement(this.modalEl.ownerDocument);
  titleEl = new TestElement(this.contentEl.ownerDocument);
  scope?: Scope;
  app: ItemView['app'];
  constructor(app?: ItemView['app']) {
    this.app = app ?? new ItemView().app;
  }
  open() { this.onOpen(); }
  onOpen() {}
  close() { this.onClose(); }
  onClose() {}
}
export class Notice {
  static history: string[] = [];
  constructor(readonly message: string) { Notice.history.push(message); }
}
export class Scope {
  handlers: Array<{ modifiers: string[]; key: string; callback: (event: unknown) => unknown }> = [];
  register(modifiers: string[], key: string, callback: (event: unknown) => unknown) {
    this.handlers.push({ modifiers, key, callback });
  }
}
export class ItemView {
  contentEl = new TestElement(new TestDocument());
  domEvents: Array<{ target: unknown; type: string; handler: () => void }> = [];
  scope?: Scope;
  app = {
    scope: new Scope(),
    localStorage: new Map<string, unknown>(),
    loadLocalStorage(key: string) { return this.localStorage.get(key) ?? null; },
    saveLocalStorage(key: string, data: unknown) {
      if (data === null || data === undefined) this.localStorage.delete(key);
      else this.localStorage.set(key, data);
    },
    workspace: {
      activeLeaf: null as unknown,
      onLayoutReady(callback: () => void) { callback(); },
      openLinkText: async (_linktext: string, _sourcePath: string, _newLeaf?: unknown) => {},
      getLeaf: () => ({ openFile: async () => {} }),
    },
    vault: {
      on() { return {}; },
      offref() {},
      getMarkdownFiles: () => [] as TFile[],
      getAbstractFileByPath: (_path: string) => null as Entry | null,
      adapter: {
        exists: async (_path: string, _sensitive?: boolean) => false,
      },
    },
    metadataCache: {
      listeners: new Map<string, Array<(...args: unknown[]) => void>>(),
      on(event: string, callback: (...args: unknown[]) => void) {
        const list = this.listeners.get(event) ?? [];
        list.push(callback);
        this.listeners.set(event, list);
        return {};
      },
      offref() {},
      getFileCache: (_file: TFile) => null as { tags?: Array<{ tag: string }>; frontmatter?: Record<string, unknown> } | null,
      getFirstLinkpathDest: (_linkpath: string, _sourcePath: string) => null as TFile | null,
    },
  };
  registerDomEvent(target: unknown, type: string, handler: () => void) {
    this.domEvents.push({ target, type, handler });
  }
  registerEvent() {}
  registerInterval() {}
}
export function setIcon() {}

export function getFrontMatterInfo(raw: string) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(raw);
  return { exists: !!match, contentStart: match?.[0].length ?? 0, frontmatter: match?.[1] ?? '' };
}
export function parseYaml(source: string) {
  if (/:\s*\[[^\]]*$/m.test(source)) throw new Error('Invalid YAML');
  const match = /^murmline-created: (\d+)$/m.exec(source);
  return match ? { 'murmline-created': Number(match[1]) } : {};
}
