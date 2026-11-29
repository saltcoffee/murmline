import { countGraphemes, splitGraphemes } from 'unicode-segmenter/grapheme';
import type { Language } from './i18n';

export const LIMIT = 140;
export const ROOT = 'Murmline';
export const MARKER = '<!-- murmline:v1 -->';
const LEGACY_MARKER = '<!-- murmur:v1 -->';
const V2_PREFIX = '<!-- murmline:v2';
// Legacy IDs are the original filename. New IDs pair the exact creation time
// with a local-date filename so a reference survives a change of time zone.
const ID_TIMESTAMP = /^\d{13}[_@]/;
const DATE_STEM = /^\d{4}\.(?:0[1-9]|1[0-2])\.(?:0[1-9]|[12]\d|3[01])_.+/u;
const FORBIDDEN_ID_CHARS = new Set('\\/:*?"<>|#^[]');
const TRAILING_NAME_CHARS = /[. ]$/;
const V2_QUOTE_PREFIX = '<!-- murmline:v2 quote:';
const V2_QUOTE_SUFFIX = ' -->';
const segmenter = typeof Intl.Segmenter === 'function'
  ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : undefined;

export function inspect(raw: string) {
  const text = raw.replace(/\r\n?/g, '\n');
  let count = 0;
  if (segmenter) {
    const segments = segmenter.segment(text)[Symbol.iterator]();
    while (!segments.next().done) count++;
  } else count = countGraphemes(text);
  return { text, count, valid: count <= LIMIT && text.trim().length > 0 };
}

export type Post = { id: string; text: string; quoteId?: string };

// Slugs keep the note title readable while staying valid as a file name and
// safe inside wikilinks. Reserved characters are collapsed to single spaces,
// the result is trimmed and cut to a short grapheme budget.
const MAX_SLUG = 20;
const MAX_SLUG_BYTES = 180;
let lastStamp = 0;

// Keep ids unique within one process even for identical text created in the
// same millisecond, without adding random characters to the title.
function nextStamp() {
  const now = Date.now();
  lastStamp = now > lastStamp ? now : lastStamp + 1;
  return lastStamp;
}

function utf8Bytes(text: string) {
  let bytes = 0;
  for (const char of text) {
    const code = char.codePointAt(0)!;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return bytes;
}

function clampGraphemes(text: string, max: number, maxBytes: number) {
  const parts: string[] = [];
  let bytes = 0;
  const segments = segmenter
    ? (function* () { for (const { segment } of segmenter.segment(text)) yield segment; })()
    : splitGraphemes(text);
  for (const segment of segments) {
    const size = utf8Bytes(segment);
    if (parts.length >= max || bytes + size > maxBytes) break;
    parts.push(segment);
    bytes += size;
  }
  return parts.join('');
}

export function slugify(text: string) {
  let sanitized = '';
  for (const char of text) {
    const code = char.codePointAt(0)!;
    sanitized += code < 0x20 || code === 0x7f || FORBIDDEN_ID_CHARS.has(char) ? ' ' : char;
  }
  const collapsed = sanitized.replace(/\s+/gu, ' ').trim();
  return clampGraphemes(collapsed, MAX_SLUG, MAX_SLUG_BYTES).trim().replace(/[. ]+$/u, '') || 'post';
}

export function draft(text: string, quoteId?: string): Post {
  const stamp = nextStamp();
  const date = new Date(stamp);
  const day = [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map(n => String(n).padStart(2, '0')).join('.');
  const post: Post = { id: stamp + '@' + day + '_' + slugify(text), text };
  if (quoteId) post.quoteId = quoteId;
  return post;
}
export function createdAt(id: string) { return new Date(Number(id.slice(0, 13))); }
export function isPostId(id: string) {
  if (!ID_TIMESTAMP.test(id) || TRAILING_NAME_CHARS.test(id)) return false;
  const suffix = id.slice(14);
  if (!suffix || (id[13] === '@' && !DATE_STEM.test(suffix))) return false;
  for (const char of suffix) {
    const code = char.codePointAt(0)!;
    if (code < 0x20 || code === 0x7f || FORBIDDEN_ID_CHARS.has(char)) return false;
  }
  return true;
}
export function postPath(id: string) {
  if (!isPostId(id)) throw new Error('Invalid post ID');
  if (id[13] === '@') {
    const stem = id.slice(14);
    return ROOT + '/' + stem.slice(0, 7).replace('.', '-') + '/' + stem + '.md';
  }
  return ROOT + '/' + createdAt(id).toISOString().slice(0, 7) + '/' + id + '.md';
}
export function pathId(path: string, stamp?: unknown) {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const stem = name.slice(0, -3);
  const id = DATE_STEM.test(stem) && typeof stamp === 'number' ? stamp + '@' + stem : stem;
  return isPostId(id) && path === postPath(id) ? id : null;
}

// A header is the first line of a post file. v2 quotes a single earlier record;
// a v2 prefix with a malformed argument is reported as 'invalid' so the caller
// can keep the original file instead of silently ignoring it.
export type Header =
  | { version: 1 }
  | { version: 2; quoteId: string }
  | { version: 'invalid' };

export function parseHeader(header: string): Header | null {
  if (header === MARKER || header === LEGACY_MARKER) return { version: 1 };
  if (!header.startsWith(V2_PREFIX)) return null;
  if (!header.startsWith(V2_QUOTE_PREFIX) || !header.endsWith(V2_QUOTE_SUFFIX)
    || header.length <= V2_QUOTE_PREFIX.length + V2_QUOTE_SUFFIX.length) return { version: 'invalid' };
  const quoteId = header.slice(V2_QUOTE_PREFIX.length, header.length - V2_QUOTE_SUFFIX.length);
  return isPostId(quoteId) ? { version: 2, quoteId } : { version: 'invalid' };
}

export function serialize(text: string, quoteId?: string) {
  return (quoteId ? '<!-- murmline:v2 quote:' + quoteId + ' -->' : MARKER) + '\n' + text;
}

// Tag, URL, and wikilink lexing. A single left-to-right pass applies the
// precedence wikilink > url > tag so `#` inside links never becomes a tag.
const TAG_CHAR = /[\p{L}\p{N}_/-]/u;
const TAG_RUN = /^[\p{L}\p{N}_/-]+/u;
const ALL_DIGITS = /^\p{N}+$/u;
const CJK_BREAK = '，。！？；：（）【】「」『』、“”‘’《》';
const TAG_BREAK = new Set((CJK_BREAK + '(').split(''));
const URL_PRE_BREAK = new Set((CJK_BREAK + '([{<"\'').split(''));
const URL_STOP = new Set((CJK_BREAK + '<>"\'').split(''));
const URL_TRIM_PUNCT = new Set('.,;:!?'.split(''));
const URL_BRACKETS: ReadonlyArray<[string, string]> = [['(', ')'], ['[', ']'], ['{', '}']];

export function isValidTagBody(body: string) {
  if (!body) return false;
  for (const char of body) if (!TAG_CHAR.test(char)) return false;
  if (ALL_DIGITS.test(body)) return false;
  return !body.startsWith('/') && !body.endsWith('/') && !body.includes('//');
}

export type Token =
  | { type: 'text'; value: string }
  | { type: 'tag'; value: string }
  | { type: 'url'; value: string; href: string }
  | { type: 'wikilink'; value: string; linkpath: string; display: string };

function findWikilinkEnd(text: string, i: number) {
  let j = i + 2;
  while (j < text.length) {
    const ch = text[j]!;
    if (ch === '\n' || ch === '\r' || ch === '[') return -1;
    if (ch === ']') return text[j + 1] === ']' ? j + 2 : -1;
    j++;
  }
  return -1;
}

function parseWikilink(text: string, i: number, end: number) {
  const inner = text.slice(i + 2, end - 2);
  const pipe = inner.indexOf('|');
  const rawTarget = pipe < 0 ? inner : inner.slice(0, pipe);
  const rawAlias = pipe < 0 ? '' : inner.slice(pipe + 1);
  const linkpath = rawTarget.trim();
  if (!linkpath) return null;
  const display = rawAlias.trim() || linkpath;
  return { end, linkpath, display };
}

function countChar(text: string, target: string) {
  let count = 0;
  for (let i = 0; i < text.length; i++) if (text[i] === target) count++;
  return count;
}

function matchUrl(text: string, i: number) {
  if (text[i] !== 'h' && text[i] !== 'H') return null;
  if (i > 0) {
    const prev = text[i - 1]!;
    if (!(/\s/u.test(prev) || URL_PRE_BREAK.has(prev))) return null;
  }
  const head = text.slice(i, i + 8).toLowerCase();
  const protoLen = head.startsWith('https://') ? 8 : head.startsWith('http://') ? 7 : 0;
  if (!protoLen) return null;
  let end = i + protoLen;
  while (end < text.length) {
    const ch = text[end]!;
    const code = ch.charCodeAt(0);
    if (code < 0x20 || code === 0x7f || /\s/u.test(ch) || URL_STOP.has(ch)) break;
    end++;
  }
  let candidate = text.slice(i, end);
  while (candidate.length > protoLen) {
    const lastChar = candidate[candidate.length - 1]!;
    if (URL_TRIM_PUNCT.has(lastChar)) {
      candidate = candidate.slice(0, -1);
      continue;
    }
    const pair = URL_BRACKETS.find(([, close]) => close === lastChar);
    if (pair && countChar(candidate, pair[1]) > countChar(candidate, pair[0])) {
      candidate = candidate.slice(0, -1);
      continue;
    }
    break;
  }
  if (candidate.length <= protoLen) return null;
  try {
    const url = new URL(candidate);
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || !url.hostname) return null;
    return { end: i + candidate.length, value: candidate, href: url.href };
  } catch {
    return null;
  }
}

export function tokenizeBody(text: string): Token[] {
  const tokens: Token[] = [];
  let last = 0;
  let i = 0;
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === '[' && text[i + 1] === '[') {
      const end = findWikilinkEnd(text, i);
      if (end > 0) {
        if (i > 0 && text[i - 1] === '!') { i = end; continue; }
        const link = parseWikilink(text, i, end);
        if (link) {
          if (i > last) tokens.push({ type: 'text', value: text.slice(last, i) });
          tokens.push({
            type: 'wikilink', value: text.slice(i, link.end), linkpath: link.linkpath, display: link.display,
          });
          last = link.end;
        }
        i = end;
        continue;
      }
      i += i > 0 && text[i - 1] === '!' ? 2 : 1;
      continue;
    }
    if (ch === 'h' || ch === 'H') {
      const url = matchUrl(text, i);
      if (url) {
        if (i > last) tokens.push({ type: 'text', value: text.slice(last, i) });
        tokens.push({ type: 'url', value: url.value, href: url.href });
        last = url.end;
        i = url.end;
        continue;
      }
      i++;
      continue;
    }
    if (ch !== '#') { i++; continue; }
    const previous = i === 0 ? '' : text[i - 1]!;
    if (!(i === 0 || /\s/u.test(previous) || TAG_BREAK.has(previous))) { i++; continue; }
    // Match the body by code point (via a Unicode regex) so astral CJK
    // characters such as 𠮷 are not split across UTF-16 code units.
    const match = TAG_RUN.exec(text.slice(i + 1));
    const body = match ? match[0] : '';
    const end = i + 1 + body.length;
    if (isValidTagBody(body)) {
      if (i > last) tokens.push({ type: 'text', value: text.slice(last, i) });
      tokens.push({ type: 'tag', value: '#' + body });
      last = end;
      i = end;
    } else i = end;
  }
  if (last < text.length) tokens.push({ type: 'text', value: text.slice(last) });
  return tokens;
}

export function splitLinkpath(linkpath: string) {
  const hash = linkpath.indexOf('#');
  if (hash < 0) return { path: linkpath, subpath: '' };
  return { path: linkpath.slice(0, hash), subpath: linkpath.slice(hash) };
}

export type TagTrigger = { start: number; end: number; prefix: string };
export type TagEntry = { tag: string; count: number; latestId: string };

function prevCodePoint(text: string, pos: number) {
  const code = text.charCodeAt(pos - 1);
  if (code >= 0xdc00 && code <= 0xdfff && pos >= 2) {
    const high = text.charCodeAt(pos - 2);
    if (high >= 0xd800 && high <= 0xdbff) return { char: text.slice(pos - 2, pos), start: pos - 2 };
  }
  return { char: text[pos - 1]!, start: pos - 1 };
}

export function findTagTrigger(text: string, caret: number, allowCjkBreak: boolean): TagTrigger | null {
  if (caret < 0 || caret > text.length) return null;
  if (caret < text.length) {
    const nextCode = text.codePointAt(caret);
    if (nextCode !== undefined && TAG_CHAR.test(String.fromCodePoint(nextCode))) return null;
  }
  let pos = caret;
  while (pos > 0) {
    const prev = prevCodePoint(text, pos);
    if (prev.char === '#') {
      const before = prev.start === 0 ? '' : prevCodePoint(text, prev.start).char;
      if (prev.start === 0 || /\s/u.test(before) || (allowCjkBreak && TAG_BREAK.has(before))) {
        return { start: prev.start, end: caret, prefix: text.slice(pos, caret) };
      }
      return null;
    }
    if (!TAG_CHAR.test(prev.char)) return null;
    pos = prev.start;
  }
  return null;
}

export function replaceTagTrigger(text: string, trigger: TagTrigger, tag: string) {
  const after = text.slice(trigger.end);
  const pad = !after || !/^\s/u.test(after) ? ' ' : '';
  const inserted = tag + pad;
  return {
    value: text.slice(0, trigger.start) + inserted + after,
    caret: trigger.start + inserted.length,
  };
}

export function rankTags(entries: Iterable<TagEntry>, prefix: string, limit = 8): TagEntry[] {
  const needle = prefix.toLowerCase();
  const list: Array<{ entry: TagEntry; body: string; starts: boolean }> = [];
  for (const entry of entries) {
    const body = entry.tag.slice(1).toLowerCase();
    if (needle && !body.includes(needle)) continue;
    list.push({ entry, body, starts: needle ? body.startsWith(needle) : false });
  }
  list.sort((a, b) => {
    if (needle && a.starts !== b.starts) return a.starts ? -1 : 1;
    if (a.entry.count !== b.entry.count) return b.entry.count - a.entry.count;
    if (a.entry.latestId !== b.entry.latestId) return a.entry.latestId > b.entry.latestId ? -1 : 1;
    return a.body < b.body ? -1 : a.body > b.body ? 1 : 0;
  });
  return list.slice(0, limit).map(item => item.entry);
}

export type ParsedQuery = { tags: string[]; texts: string[] };

export function parseQuery(raw: string): ParsedQuery | null {
  const words = raw.split(/\s+/u).filter(Boolean);
  if (!words.length) return null;
  const tags: string[] = [];
  const texts: string[] = [];
  for (const word of words) {
    if (word.charAt(0) === '#' && isValidTagBody(word.slice(1))) tags.push(word.toLowerCase());
    else texts.push(word.toLowerCase());
  }
  return { tags, texts };
}

export function matchesQuery(text: string, query: ParsedQuery) {
  if (query.tags.length) {
    const tags = new Set<string>();
    for (const token of tokenizeBody(text)) if (token.type === 'tag') tags.add(token.value.toLowerCase());
    for (const want of query.tags) {
      let hit = false;
      for (const tag of tags) if (tag === want || tag.startsWith(want + '/')) { hit = true; break; }
      if (!hit) return false;
    }
  }
  if (query.texts.length) {
    const lower = text.toLowerCase();
    for (const want of query.texts) if (!lower.includes(want)) return false;
  }
  return true;
}

export function dayKey(date: Date) {
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].join('-');
}
export function localTime(date: Date) {
  return [date.getHours(), date.getMinutes()].map(n => String(n).padStart(2, '0')).join(':');
}
export function dayLabel(date: Date, now: Date, { locale, t }: Language, format: 'full' | 'compact' = 'full') {
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const key = dayKey(date);
  const prefix = key === dayKey(now) ? t.today : key === dayKey(yesterday) ? t.yesterday : '';
  if (format === 'compact' && prefix) return prefix;
  const label = date.toLocaleDateString(locale, {
    month: 'short', day: 'numeric', year: date.getFullYear() === now.getFullYear() ? undefined : 'numeric',
  });
  return prefix ? prefix + ' · ' + label : label;
}
