import { TestDocument, TestElement } from './ui-fixture';

export class Entry {
  constructor(public path: string) {}
  get name() { return this.path.split('/').pop()!; }
}
export class TFile extends Entry {
  stat = { ctime: 1, mtime: 1, size: 1 };
}
export class TFolder extends Entry {
  children: Entry[] = [];
}

export class Modal {
  contentEl = new TestElement(new TestDocument());
  titleEl = new TestElement(this.contentEl.ownerDocument);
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
    workspace: {
      onLayoutReady(callback: () => void) { callback(); },
      openLinkText: async (_linktext: string, _sourcePath: string, _newLeaf?: unknown) => {},
    },
    vault: { on() {} },
    metadataCache: {
      listeners: new Map<string, Array<(...args: unknown[]) => void>>(),
      on(event: string, callback: (...args: unknown[]) => void) {
        const list = this.listeners.get(event) ?? [];
        list.push(callback);
        this.listeners.set(event, list);
        return {};
      },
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
