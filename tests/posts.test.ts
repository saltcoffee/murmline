import { afterEach, describe, expect, it, vi } from 'vitest';
import { language } from '../src/i18n';
import {
  dayKey, dayLabel, draft, findTagTrigger, isPostId, localTime, matchesQuery, parseHeader, parseQuery, pathId,
  postPath, rankTags, replaceTagTrigger, serialize, slugify, splitLinkpath, tokenizeBody,
} from '../src/post';

describe('140 visible characters', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });
  it.each([true, false])('uses grapheme boundaries (native Segmenter available: %s)', async native => {
    if (!native) vi.stubGlobal('Intl', { ...Intl, Segmenter: undefined });
    vi.resetModules();
    const { inspect } = await import('../src/post');
    expect(inspect('好'.repeat(139) + '👨‍👩‍👧‍👦')).toMatchObject({ count: 140, valid: true });
    expect(inspect('好'.repeat(139) + '👨‍👩‍👧‍👦！')).toMatchObject({ count: 141, valid: false });
    expect(inspect('🇨🇳e\u0301')).toMatchObject({ count: 2, valid: true });
    expect(inspect('  \r\n')).toEqual({ text: '  \n', count: 3, valid: false });
    expect(inspect(' A\rB ')).toEqual({ text: ' A\nB ', count: 5, valid: true });
  });
});

it('round-trips only canonical paths for this UTC month and timestamp', () => {
  const post = { id: '1795138832796_hello' };
  expect(pathId(postPath(post.id))).toBe(post.id);
  expect(pathId(postPath(post.id).replace(/\/\d{4}-\d{2}\//, '/2000-01/'))).toBeNull();
  expect(pathId('Another/' + postPath(post.id))).toBeNull();
  expect(pathId(postPath(post.id) + 'x')).toBeNull();
  expect(() => postPath('../note')).toThrow();
});

describe('content-derived file names', () => {
  it('uses a local calendar date and the excerpt for the physical filename', () => {
    const post = draft('今天天气真不错，但是周老师不理我。');
    const date = new Date(Number(post.id.slice(0, 13)));
    const day = [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(n => String(n).padStart(2, '0')).join('.');
    expect(postPath(post.id)).toBe('Murmline/' + day.slice(0, 7).replace('.', '-') + '/' + day + '_今天天气真不错，但是周老师不理我。.md');
    expect(pathId(postPath(post.id), date.getTime())).toBe(post.id);
    expect(isPostId(post.id)).toBe(true);
  });

  it('strips path/link characters and bounds the slug length', () => {
    const post = draft('a/b\\c:d*e?f"g<h>i|j#k^l[m]n '.repeat(5));
    const forbidden = '\\/:*?"<>|#^[]';
    for (const char of post.id.slice(25)) expect(forbidden.includes(char)).toBe(false);
    expect([...post.id.slice(25)].length).toBeLessThanOrEqual(20);
    expect([...post.id.slice(25)].length).toBeGreaterThan(0);
  });

  it('falls back to a stable slug and keeps legacy UUID ids valid', () => {
    expect(slugify('###  ')).toBe('post');
    expect(isPostId('1794969720000_9ff8b1a2-7f60-4d65-9a5d-4485b82f80d')).toBe(true);
    expect(isPostId('1794969720000_bad/id')).toBe(false);
  });

  it('bounds slug byte length for multi-byte emoji and keeps grapheme clusters intact without Intl.Segmenter', async () => {
    const emojiSlug = slugify('👨‍👩‍👧‍👦'.repeat(20));
    expect(Buffer.byteLength(emojiSlug, 'utf8')).toBeLessThanOrEqual(180);
    expect(emojiSlug.length).toBeGreaterThan(0);
    vi.stubGlobal('Intl', { ...Intl, Segmenter: undefined });
    try {
      vi.resetModules();
      const mod = await import('../src/post');
      expect(mod.slugify('a'.repeat(19) + '👨‍👩‍👧‍👦')).toBe('a'.repeat(19) + '👨‍👩‍👧‍👦');
      expect(mod.slugify('a'.repeat(19) + 'e\u0301x')).toBe('a'.repeat(19) + 'e\u0301');
    } finally {
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });
});

it('selects the host language for both commands and feedback', () => {
  for (const code of ['zh', 'zh-CN', 'zh_TW']) expect(language(code).t.capture).toBe('记录想法');
  for (const code of ['en', 'de', '']) expect(language(code).t.capture).toBe('Capture a thought');
  expect(language('zh').t.over(2)).toBe('已超出 2 字');
  expect(language('en').t.over(1)).toBe('1 character over the limit');
});

it('groups A12 by the device calendar and labels yesterday across years', () => {
  const dates = ['2026-11-17T16:05Z', '2026-11-17T15:55Z'].map(s => new Date(s));
  try {
    for (const zone of ['UTC', 'Asia/Shanghai', 'UTC']) {
      vi.stubEnv('TZ', zone);
      expect(dates.map(localTime)).toEqual(zone === 'UTC' ? ['16:05', '15:55'] : ['00:05', '23:55']);
      expect(new Set(dates.map(dayKey)).size).toBe(zone === 'UTC' ? 1 : 2);
    }
    const label = dayLabel(new Date(2025, 11, 31), new Date(2026, 0, 1), language('zh'));
    expect(label).toMatch(/昨天.*2025/);
  } finally { vi.unstubAllEnvs(); }
});

describe('tag tokens and search', () => {
  it('renders only valid tags and preserves the rest as text (A19)', () => {
    const source = 'https://a.com#top [link](https://a.com#top) #2026 散步，#灵感 （#日常/晨间） (#work) “#想法” 《#书单》';
    const tokens = tokenizeBody(source);
    expect(tokens.filter(token => token.type === 'tag').map(token => token.value))
      .toEqual(['#灵感', '#日常/晨间', '#work', '#想法', '#书单']);
    expect(tokens.map(token => token.value).join('')).toBe(source);
  });

  it('rejects all-digit, slash-edged and doubled-slash bodies', () => {
    expect(tokenizeBody('#123 #a/ /b #c//d').filter(token => token.type === 'tag')).toEqual([]);
    expect(tokenizeBody('读书/摘录 #读书/摘录').filter(token => token.type === 'tag').map(token => token.value))
      .toEqual(['#读书/摘录']);
  });

  it('parses AND queries and matches nested parent tags (A18)', () => {
    const query = parseQuery('海边 #阅读');
    expect(query).toEqual({ tags: ['#阅读'], texts: ['海边'] });
    expect(matchesQuery('海边的 #阅读/笔记', query!)).toBe(true);
    expect(matchesQuery('山里的 #阅读', query!)).toBe(false);
    expect(parseQuery('   ')).toBeNull();
    expect(matchesQuery('#阅读', parseQuery('#阅读')!)).toBe(true);
    expect(matchesQuery('#阅读/摘录', parseQuery('#阅读')!)).toBe(true);
    expect(matchesQuery('#阅读笔记', parseQuery('#阅读')!)).toBe(false);
  });

  it('only matches the supplied body, never a quote card (A23)', () => {
    const query = parseQuery('星河')!;
    expect(matchesQuery('同感', query)).toBe(false);
    expect(matchesQuery('星河', query)).toBe(true);
  });
});

it('serializes and parses v1 and v2 headers', () => {
  const target = draft('x');
  expect(serialize('body')).toBe('<!-- murmline:v1 -->\nbody');
  expect(serialize('body', target.id)).toBe(`<!-- murmline:v2 quote:${target.id} -->\nbody`);
  expect(parseHeader('<!-- murmline:v1 -->')).toEqual({ version: 1 });
  expect(parseHeader('<!-- murmur:v1 -->')).toEqual({ version: 1 });
  expect(parseHeader(`<!-- murmline:v2 quote:${target.id} -->`)).toEqual({ version: 2, quoteId: target.id });
  expect(parseHeader('<!-- murmline:v2 -->')).toEqual({ version: 'invalid' });
  expect(parseHeader('<!-- murmline:v2 quote:not-an-id -->')).toEqual({ version: 'invalid' });
  expect(parseHeader('<!-- murmline:v2 quote:2026-11-18 -->')).toEqual({ version: 'invalid' });
  expect(parseHeader('ordinary note')).toBeNull();
});

it('tokenizes and matches astral CJK tags such as #𠮷野家 (P2)', () => {
  const tokens = tokenizeBody('晚饭 #𠮷野家 很好吃');
  expect(tokens.filter(token => token.type === 'tag').map(token => token.value)).toEqual(['#𠮷野家']);
  expect(matchesQuery('晚饭 #𠮷野家 很好吃', parseQuery('#𠮷野家')!)).toBe(true);
});

it('uses just the relative day in quote previews and keeps absolute dates for older posts', () => {
  const now = new Date(2026, 10, 18, 12);
  const zh = language('zh');
  const preview = (date: Date) => zh.t.quoteOf(dayLabel(date, now, zh, 'compact') + ' ' + localTime(date));
  expect(preview(new Date(2026, 10, 18, 8, 5))).toBe('正在引用 · 今天 08:05');
  expect(preview(new Date(2026, 10, 17, 21, 3))).toBe('正在引用 · 昨天 21:03');
  for (const date of [new Date(2026, 10, 12), new Date(2025, 10, 17)]) {
    expect(dayLabel(date, now, zh, 'compact')).toBe(dayLabel(date, now, zh));
  }
  expect(preview(new Date(2025, 10, 17))).toContain('2025');
  expect(dayLabel(new Date(2025, 11, 31), new Date(2026, 0, 1), language('en'), 'compact')).toBe('Yesterday');
});

describe('links, wikilinks, and tag suggestions', () => {
  it('tokenizes http/https URLs with punctuation and bracket balancing (A30)', () => {
    const source = '看文章 https://example.com/a，以及 (https://en.wikipedia.org/wiki/Rust_(programming_language)). 和 [http://example.com/x[1]]；忽略 javascript:alert(1) file:///a data:text/plain,hi https://';
    const tokens = tokenizeBody(source);
    expect(tokens.map(token => token.value).join('')).toBe(source);
    expect(tokens.filter(token => token.type === 'url').map(token => token.value)).toEqual([
      'https://example.com/a',
      'https://en.wikipedia.org/wiki/Rust_(programming_language)',
      'http://example.com/x[1]',
    ]);
  });

  it('tokenizes wikilinks and ignores embeds or empty targets (A31)', () => {
    const source = '参考 [[笔记A]]、[[笔记B#小节|小节摘录]]、[[#本地]]、![[封面.png]]、[[|空目标]]、[[]]、[[a\nb]]';
    const tokens = tokenizeBody(source);
    expect(tokens.map(token => token.value).join('')).toBe(source);
    expect(tokens.filter(token => token.type === 'wikilink')).toEqual([
      { type: 'wikilink', value: '[[笔记A]]', linkpath: '笔记A', display: '笔记A' },
      { type: 'wikilink', value: '[[笔记B#小节|小节摘录]]', linkpath: '笔记B#小节', display: '小节摘录' },
      { type: 'wikilink', value: '[[#本地]]', linkpath: '#本地', display: '#本地' },
    ]);
    expect(splitLinkpath('笔记B#小节')).toEqual({ path: '笔记B', subpath: '#小节' });
    expect(splitLinkpath('#本地')).toEqual({ path: '', subpath: '#本地' });
    expect(splitLinkpath('笔记A')).toEqual({ path: '笔记A', subpath: '' });
  });

  it('enforces wikilink > url > tag precedence so link anchors do not leak as tags (A33)', () => {
    const source = 'https://a.com#top [[笔记#章节]] [[https://b.com#sub]] ![[封面 #内部]] [[| #别名]] #真实标签';
    const tokens = tokenizeBody(source);
    expect(tokens.map(token => token.value).join('')).toBe(source);
    expect(tokens.filter(token => token.type === 'tag').map(token => token.value)).toEqual(['#真实标签']);
    expect(matchesQuery(source, parseQuery('#top')!)).toBe(false);
    expect(matchesQuery(source, parseQuery('#章节')!)).toBe(false);
    expect(matchesQuery(source, parseQuery('#内部')!)).toBe(false);
    expect(matchesQuery(source, parseQuery('#别名')!)).toBe(false);
    expect(matchesQuery(source, parseQuery('#真实标签')!)).toBe(true);
  });

  it('detects and replaces tag triggers only at tag tail and valid boundaries', () => {
    expect(findTagTrigger('今晚 #读', 5, true)).toEqual({ start: 3, end: 5, prefix: '读' });
    expect(findTagTrigger('#', 1, true)).toEqual({ start: 0, end: 1, prefix: '' });
    expect(findTagTrigger('（#读', 3, true)).toEqual({ start: 1, end: 3, prefix: '读' });
    expect(findTagTrigger('（#读', 3, false)).toBeNull();
    expect(findTagTrigger('https://a.com#top', 17, true)).toBeNull();
    expect(findTagTrigger('#读书/摘录', 3, true)).toBeNull();
    expect(findTagTrigger('#𠮷野', 4, true)).toEqual({ start: 0, end: 4, prefix: '𠮷野' });

    const endTrigger = findTagTrigger('今晚 #读', 5, true)!;
    expect(replaceTagTrigger('今晚 #读', endTrigger, '#读书')).toEqual({ value: '今晚 #读书 ', caret: 7 });

    const beforeSpace = findTagTrigger('今晚 #读 笔记', 5, true)!;
    expect(replaceTagTrigger('今晚 #读 笔记', beforeSpace, '#读书')).toEqual({ value: '今晚 #读书 笔记', caret: 6 });
  });

  it('ranks tag suggestions by prefix priority, count, recency, and limit (A25, A26)', () => {
    const entries = [
      { tag: '#日常', count: 1, latestId: '1795000000003_a' },
      { tag: '#读书/摘录', count: 2, latestId: '1795000000002_b' },
      { tag: '#读书', count: 5, latestId: '1795000000001_c' },
      { tag: '#摘录', count: 1, latestId: '1795000000000_d' },
    ];
    expect(rankTags(entries, '').map(e => e.tag)).toEqual(['#读书', '#读书/摘录', '#日常', '#摘录']);
    expect(rankTags(entries, '摘录').map(e => e.tag)).toEqual(['#摘录', '#读书/摘录']);
    expect(rankTags(entries, '读').map(e => e.tag)).toEqual(['#读书', '#读书/摘录']);
    expect(rankTags(entries, '不存在')).toEqual([]);
  });
});
