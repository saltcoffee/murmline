import type { App, TFile } from 'obsidian';
import type { SuggestProvider } from './tag-suggest';

export type NoteTrigger = {
  start: number;
  end: number;
  replaceEnd: number;
  prefix: string;
};

export type NoteCandidate = {
  path: string;
  pathWithoutExt: string;
  basename: string;
  folder: string;
  mtime: number;
  file?: TFile;
};

export type RankedNote = NoteCandidate & {
  linkTarget: string;
};

const FORBIDDEN_WIKILINK_CHARS = /[[\]|#\r\n]/;

function stripMdExt(path: string): string {
  return path.toLowerCase().endsWith('.md') ? path.slice(0, -3) : path;
}

function isEncodableTarget(target: string): boolean {
  if (!target || target.trim() !== target) return false;
  return !FORBIDDEN_WIKILINK_CHARS.test(target);
}

export function isInsideWikilink(text: string, caret: number): boolean {
  if (caret < 2 || caret > text.length) return false;
  let lineStart = caret;
  while (lineStart > 0 && text[lineStart - 1] !== '\n' && text[lineStart - 1] !== '\r') lineStart--;
  const before = text.slice(lineStart, caret);
  const open = before.lastIndexOf('[[');
  if (open < 0) return false;
  const inside = before.slice(open + 2);
  return !inside.includes(']') && !inside.includes('[');
}

export function findNoteTrigger(text: string, caret: number): NoteTrigger | null {
  if (caret < 2 || caret > text.length) return null;
  let lineStart = caret;
  while (lineStart > 0 && text[lineStart - 1] !== '\n' && text[lineStart - 1] !== '\r') lineStart--;

  let open = -1;
  for (let i = lineStart; i < caret; i++) {
    if (text[i] === '[' && text[i + 1] === '[') {
      if (open >= 0) return null; // nested [[ inside an unclosed [[
      open = i;
      i++;
      continue;
    }
    if (open >= 0 && text[i] === ']' && text[i + 1] === ']') {
      open = -1;
      i++;
    }
  }
  if (open < 0) return null;
  if (open > 0 && (text[open - 1] === '!' || text[open - 1] === '[')) return null;
  const prefix = text.slice(open + 2, caret);
  if (FORBIDDEN_WIKILINK_CHARS.test(prefix)) return null;

  const atLineEnd = caret === text.length || text[caret] === '\n' || text[caret] === '\r';
  const hasClosing = text.startsWith(']]', caret);
  if (!atLineEnd && !hasClosing) return null;

  return {
    start: open,
    end: caret,
    replaceEnd: hasClosing ? caret + 2 : caret,
    prefix,
  };
}

export function replaceNoteTrigger(text: string, trigger: NoteTrigger, linkTarget: string) {
  const inserted = '[[' + linkTarget + ']]';
  return {
    value: text.slice(0, trigger.start) + inserted + text.slice(trigger.replaceEnd),
    caret: trigger.start + inserted.length,
  };
}

export function buildNoteCandidates(files: Iterable<Pick<TFile, 'path' | 'stat'> & { basename?: string }>): NoteCandidate[] {
  const list: NoteCandidate[] = [];
  for (const file of files) {
    const path = file.path;
    const pathWithoutExt = stripMdExt(path);
    const slash = pathWithoutExt.lastIndexOf('/');
    const basename = file.basename ?? (slash < 0 ? pathWithoutExt : pathWithoutExt.slice(slash + 1));
    const folder = slash < 0 ? '' : pathWithoutExt.slice(0, slash + 1);
    if (!isEncodableTarget(basename) || !isEncodableTarget(pathWithoutExt)) continue;
    list.push({
      path,
      pathWithoutExt,
      basename,
      folder,
      mtime: file.stat?.mtime ?? 0,
      file: file as TFile,
    });
  }
  return list;
}

export function rankNotes(candidates: Iterable<NoteCandidate>, prefix: string, limit = 8): RankedNote[] {
  const all = Array.isArray(candidates) ? candidates : [...candidates];
  const baseCounts = new Map<string, number>();
  for (const c of all) {
    const key = c.basename.toLowerCase();
    baseCounts.set(key, (baseCounts.get(key) ?? 0) + 1);
  }
  const needle = prefix.toLowerCase();
  const scored: Array<{ candidate: NoteCandidate; group: number; lowerPath: string }> = [];
  for (const c of all) {
    const lowerBase = c.basename.toLowerCase();
    const lowerPath = c.pathWithoutExt.toLowerCase();
    let group = 0;
    if (needle) {
      if (lowerBase.startsWith(needle)) group = 0;
      else if (lowerBase.includes(needle)) group = 1;
      else if (lowerPath.includes(needle)) group = 2;
      else continue;
    }
    scored.push({ candidate: c, group, lowerPath });
  }
  scored.sort((a, b) => {
    if (a.group !== b.group) return a.group - b.group;
    if (a.candidate.mtime !== b.candidate.mtime) return b.candidate.mtime - a.candidate.mtime;
    if (a.lowerPath !== b.lowerPath) return a.lowerPath < b.lowerPath ? -1 : 1;
    return a.candidate.path < b.candidate.path ? -1 : a.candidate.path > b.candidate.path ? 1 : 0;
  });
  return scored.slice(0, limit).map(({ candidate }) => {
    const unique = (baseCounts.get(candidate.basename.toLowerCase()) ?? 0) === 1;
    return {
      ...candidate,
      linkTarget: unique ? candidate.basename : candidate.pathWithoutExt,
    };
  });
}

export class NoteIndex {
  private candidates: NoteCandidate[] | null = null;

  constructor(private readonly app: App) {}

  invalidate() {
    this.candidates = null;
  }

  query(prefix: string, limit = 8): RankedNote[] {
    if (!this.candidates) {
      const files = typeof this.app.vault.getMarkdownFiles === 'function'
        ? this.app.vault.getMarkdownFiles()
        : [];
      this.candidates = buildNoteCandidates(files);
    }
    return rankNotes(this.candidates, prefix, limit);
  }

  resolveTarget(entry: RankedNote): string | null {
    const current = this.app.vault.getAbstractFileByPath(entry.path);
    if (!current || (entry.file && current !== entry.file)) return null;
    const dest = this.app.metadataCache.getFirstLinkpathDest;
    if (typeof dest === 'function') {
      const shortMatch = dest.call(this.app.metadataCache, entry.linkTarget, '');
      if (shortMatch === current) return entry.linkTarget;
      if (entry.linkTarget !== entry.pathWithoutExt) {
        const fullMatch = dest.call(this.app.metadataCache, entry.pathWithoutExt, '');
        if (fullMatch === current) return entry.pathWithoutExt;
      }
      return null;
    }
    return entry.linkTarget;
  }
}

export function createNoteProvider(options: {
  noteIndex: NoteIndex;
  listLabel: string;
}): SuggestProvider {
  return {
    kind: 'note',
    listLabel: options.listLabel,
    findTrigger(text, caret) {
      const trigger = findNoteTrigger(text, caret);
      return trigger ? { kind: 'note', ...trigger } : null;
    },
    lookup(prefix) {
      return options.noteIndex.query(prefix).map(entry => ({
        primary: entry.basename,
        secondary: entry.folder || undefined,
        payload: entry,
      }));
    },
    apply(text, trigger, item) {
      const entry = item.payload as RankedNote;
      const target = options.noteIndex.resolveTarget(entry);
      if (!target) {
        options.noteIndex.invalidate();
        return null;
      }
      return replaceNoteTrigger(
        text,
        {
          start: trigger.start,
          end: trigger.end,
          replaceEnd: trigger.replaceEnd ?? trigger.end,
          prefix: trigger.prefix,
        },
        target,
      );
    },
  };
}

