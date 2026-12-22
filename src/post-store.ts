import { App, getFrontMatterInfo, parseYaml, TFile, TFolder } from 'obsidian';
import { inspect, isPostId, parseHeader, pathId, Post, postPath, ROOT, serialize, slugify } from './post';

export class PostError extends Error {
  constructor(readonly reason: 'invalid' | 'occupied', readonly path: string) {
    super(reason + ': ' + path);
  }
}

export type ReadPost = { text: string; quoteId?: string };

export const CREATED = 'murmline-created';

export type ListResult = {
  ids: string[];
  unknownFiles: TFile[];
};

const DATED_FILE_PATH = /^Murmline\/\d{4}-\d{2}\/\d{4}\.(?:0[1-9]|1[0-2])\.(?:0[1-9]|[12]\d|3[01])_.+\.md$/u;

export function isDatedPostPath(path: string) {
  return DATED_FILE_PATH.test(path);
}

type FileStatKey = { ctime: number; mtime: number; size: number };
type CachedStamp = FileStatKey & { stamp: number };

function statKeyOf(file: TFile): FileStatKey {
  return {
    ctime: file.stat?.ctime ?? 0,
    mtime: file.stat?.mtime ?? 0,
    size: file.stat?.size ?? 0,
  };
}

function sameFileStat(a: FileStatKey, file: TFile) {
  return a.ctime === (file.stat?.ctime ?? 0)
    && a.mtime === (file.stat?.mtime ?? 0)
    && a.size === (file.stat?.size ?? 0);
}

export class PostStore {
  private readonly stamps = new WeakMap<TFile, CachedStamp>();
  private readonly unconfirmedModified = new WeakMap<TFile, FileStatKey>();
  private readonly stampVersions = new WeakMap<TFile, number>();

  private bumpStampVersion(file: TFile) {
    this.stampVersions.set(file, (this.stampVersions.get(file) ?? 0) + 1);
  }

  private rememberStamp(file: TFile, stamp: number) {
    const { ctime, mtime, size } = statKeyOf(file);
    this.unconfirmedModified.delete(file);
    const prev = this.stamps.get(file);
    if (!prev || prev.stamp !== stamp || prev.ctime !== ctime || prev.mtime !== mtime || prev.size !== size) {
      this.stamps.set(file, { stamp, ctime, mtime, size });
      this.bumpStampVersion(file);
    }
  }

  // Non-mutating lookup of the last confirmed cached ID for a file before re-evaluating.
  cachedIdAt(file: TFile, path = file.path) {
    if (!/^Murmline\/\d{4}-\d{2}\/\d{4}\./.test(path)) return pathId(path);
    return pathId(path, this.stamps.get(file)?.stamp);
  }

  // Mark a modified dated file as having an unconfirmed frontmatter timestamp until
  // metadataChanged or resolveDatedFile verifies the new file stat.
  markModified(file: TFile) {
    if (!isDatedPostPath(file.path)) return;
    const cached = this.stamps.get(file);
    if (cached && sameFileStat(cached, file)) return;
    this.unconfirmedModified.set(file, statKeyOf(file));
  }

  // The vault emits create/modify before its metadata index is ready. Remember local
  // writes bound to file stat, and keep the last known stamp for delete/rename events.
  idAt(file: TFile, path = file.path) {
    if (!/^Murmline\/\d{4}-\d{2}\/\d{4}\./.test(path)) return pathId(path);
    const cached = this.stamps.get(file);
    if (path !== file.path) {
      const stamp = cached?.stamp ?? this.app.metadataCache.getFileCache(file)?.frontmatter?.[CREATED];
      return pathId(path, stamp);
    }
    if (cached && sameFileStat(cached, file)) {
      return pathId(path, cached.stamp);
    }
    const unconfirmed = this.unconfirmedModified.get(file);
    if (unconfirmed && sameFileStat(unconfirmed, file)) {
      return null;
    }
    const metaStamp = this.app.metadataCache.getFileCache(file)?.frontmatter?.[CREATED];
    if (typeof metaStamp !== 'number') return null;
    // If file stat changed since cached confirmation, metadataCache may still hold the old stamp.
    if (cached && !sameFileStat(cached, file) && metaStamp === cached.stamp) return null;
    const id = pathId(path, metaStamp);
    if (id) this.rememberStamp(file, Number(id.slice(0, 13)));
    return id;
  }

  lastKnownIdAt(file: TFile, path = file.path) {
    if (!/^Murmline\/\d{4}-\d{2}\/\d{4}\./.test(path)) return pathId(path);
    const cached = this.stamps.get(file);
    const metaStamp = this.app.metadataCache.getFileCache(file)?.frontmatter?.[CREATED];
    return pathId(path, cached?.stamp ?? metaStamp);
  }

  hasKnownStamp(file: TFile) {
    const cached = this.stamps.get(file);
    if (cached && sameFileStat(cached, file)) return true;
    const unconfirmed = this.unconfirmedModified.get(file);
    if (unconfirmed && sameFileStat(unconfirmed, file)) return false;
    const metaStamp = this.app.metadataCache.getFileCache(file)?.frontmatter?.[CREATED];
    if (typeof metaStamp !== 'number') return false;
    if (cached && !sameFileStat(cached, file) && metaStamp === cached.stamp) return false;
    return true;
  }

  metadataChanged(file: TFile, stamp: unknown) {
    this.unconfirmedModified.delete(file);
    const previous = pathId(file.path, this.stamps.get(file)?.stamp);
    const current = pathId(file.path, stamp);
    if (current && current[13] === '@') {
      this.rememberStamp(file, Number(current.slice(0, 13)));
    } else if (this.stamps.delete(file)) {
      this.bumpStampVersion(file);
    }
    if (previous === current) return [];
    return [previous, current].filter((id): id is string => !!id);
  }

  async resolveDatedFile(file: TFile, fresh = false): Promise<string | null> {
    const existing = this.idAt(file);
    if (existing) return existing;
    if (!isDatedPostPath(file.path)) return null;
    const path = file.path;
    const ctime = file.stat?.ctime ?? 0;
    const mtime = file.stat?.mtime ?? 0;
    const size = file.stat?.size ?? 0;
    const version = this.stampVersions.get(file) ?? 0;
    const raw = fresh ? await this.app.vault.read(file) : await this.app.vault.cachedRead(file);
    if (this.app.vault.getAbstractFileByPath(path) !== file) return null;
    if ((file.stat?.ctime ?? 0) !== ctime || (file.stat?.mtime ?? 0) !== mtime || (file.stat?.size ?? 0) !== size) {
      return this.idAt(file);
    }
    if ((this.stampVersions.get(file) ?? 0) !== version) {
      return this.idAt(file);
    }
    const info = getFrontMatterInfo(raw);
    if (!info.exists) return null;
    let frontmatter: Record<string, unknown> | null;
    try { frontmatter = parseYaml(info.frontmatter) as Record<string, unknown> | null; }
    catch { return null; }
    const stamp = frontmatter?.[CREATED];
    const id = pathId(path, stamp);
    if (id && id[13] === '@') {
      this.rememberStamp(file, Number(id.slice(0, 13)));
      return id;
    }
    return null;
  }

  constructor(readonly app: App) {}

  listWithUnknown(): ListResult {
    const folder = this.app.vault.getAbstractFileByPath(ROOT);
    if (!folder) return { ids: [], unknownFiles: [] };
    if (!(folder instanceof TFolder)) throw new PostError('occupied', ROOT);
    const ids: string[] = [];
    const unknownFiles: TFile[] = [];
    for (const month of folder.children) {
      if (!(month instanceof TFolder) || !/^\d{4}-\d\d$/.test(month.name)) continue;
      for (const child of month.children) {
        if (!(child instanceof TFile)) continue;
        const id = this.idAt(child);
        if (id) ids.push(id);
        else if (isDatedPostPath(child.path) && !this.hasKnownStamp(child)) unknownFiles.push(child);
      }
    }
    return { ids, unknownFiles };
  }

  list(): string[] {
    return this.listWithUnknown().ids;
  }

  file(id: string) {
    const file = this.app.vault.getAbstractFileByPath(postPath(id));
    return file instanceof TFile && this.idAt(file) === id ? file : null;
  }

  async readPost(id: string, fresh = false): Promise<ReadPost | null> {
    const file = this.file(id);
    if (!file) return null;
    const vault = this.app.vault;
    let raw = fresh ? await vault.read(file) : await vault.cachedRead(file);
    if (this.file(id) !== file) return null;
    if (id[13] === '@') {
      const info = getFrontMatterInfo(raw);
      if (!info.exists) return null;
      let frontmatter: Record<string, unknown> | null;
      try { frontmatter = parseYaml(info.frontmatter) as Record<string, unknown> | null; }
      catch { return null; }
      if (frontmatter?.[CREATED] !== Number(id.slice(0, 13))) return null;
      raw = raw.slice(info.contentStart);
    }
    const newline = raw.indexOf('\n');
    const header = (newline < 0 ? raw : raw.slice(0, newline)).replace(/\r$/, '');
    const parsed = parseHeader(header);
    if (!parsed) return null;
    if (parsed.version === 'invalid') throw new PostError('invalid', file.path);
    if (newline < 0) throw new PostError('invalid', file.path);
    if (parsed.version === 2 && parsed.quoteId === id) throw new PostError('invalid', file.path);
    const body = inspect(raw.slice(newline + 1));
    if (!body.valid) throw new PostError('invalid', file.path);
    return parsed.version === 2
      ? { text: body.text, quoteId: parsed.quoteId }
      : { text: body.text };
  }

  async read(id: string, fresh = false): Promise<string | null> {
    const post = await this.readPost(id, fresh);
    return post ? post.text : null;
  }

  private async ensureFolder(path: string) {
    const vault = this.app.vault;
    if (!vault.getAbstractFileByPath(path)) {
      try { await vault.createFolder(path); }
      catch (error) { if (!vault.getAbstractFileByPath(path)) throw error; }
    }
    if (!(vault.getAbstractFileByPath(path) instanceof TFolder)) throw new PostError('occupied', path);
  }

  async publish(post: Post, onAttempt?: (id: string) => void | Promise<void>) {
    const vault = this.app.vault;
    const path = postPath(post.id);
    const body = inspect(post.text);
    if (!body.valid) throw new PostError('invalid', path);
    if (post.quoteId !== undefined && (!isPostId(post.quoteId) || post.quoteId === post.id))
      throw new PostError('invalid', path);
    const dated = post.id[13] === '@';
    const stamp = Number(post.id.slice(0, 13));
    const prefix = dated ? '---\n' + CREATED + ': ' + stamp + '\n---\n' : '';
    const data = prefix + serialize(body.text, post.quoteId);
    await this.ensureFolder(ROOT);
    await this.ensureFolder(path.slice(0, path.lastIndexOf('/')));
    const baseId = dated ? post.id.slice(0, post.id.indexOf('_') + 1) + slugify(body.text) : post.id;
    const attemptedId = post.id;
    for (let n = 1; ; n++) {
      const id = n === 1 ? attemptedId : baseId + ' (' + n + ')';
      if (n > 1 && id === attemptedId) continue;
      // Keep the attempted destination if a write succeeds but its acknowledgement fails.
      post.id = id;
      await onAttempt?.(id);
      const candidate = postPath(id);
      let file;
      try { file = await vault.create(candidate, data); }
      catch (error) {
        const existing = vault.getAbstractFileByPath(candidate);
        if (!existing) {
          // A file written at the exact path may still be waiting for the vault index.
          const occupied = await vault.adapter.exists(candidate, false);
          if (!occupied || await vault.adapter.exists(candidate, true)) throw error;
        }
        if (!(existing instanceof TFile) || existing.path !== candidate) {
          if (dated) continue;
          throw new PostError('occupied', candidate);
        }
        const raw = await vault.read(existing);
        if (raw !== data) {
          if (!dated || this.idAt(existing) === id || raw.startsWith(prefix))
            throw new PostError('occupied', candidate);
          continue;
        }
        file = existing;
      }
      if (dated) {
        this.rememberStamp(file, stamp);
      }
      return;
    }
  }

  // The caller invalidates its preview synchronously on vault events and modal close.
  async remove(post: Post, target: TFile, current: () => boolean, beforeTrash: () => void) {
    const found = await this.readPost(post.id, true);
    if (!current()) return 'stale';
    if (found === null || this.file(post.id) !== target) return 'gone';
    if (found.text !== post.text || found.quoteId !== post.quoteId) return 'changed';
    beforeTrash();
    await this.app.fileManager.trashFile(target);
    return 'deleted';
  }
}
