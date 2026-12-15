import { expect, it } from 'vitest';
import {
  buildNoteCandidates,
  findNoteTrigger,
  isInsideWikilink,
  rankNotes,
  replaceNoteTrigger,
} from '../src/note-suggest';
import { inspect } from '../src/post';

it('detects wikilink triggers at EOL and before closing brackets, and rejects invalid contexts', () => {
  // EOL
  expect(findNoteTrigger('读到 [[海', 6)).toEqual({ start: 3, end: 6, replaceEnd: 6, prefix: '海' });
  expect(findNoteTrigger('[[', 2)).toEqual({ start: 0, end: 2, replaceEnd: 2, prefix: '' });

  // Before existing ]]
  expect(findNoteTrigger('[[海]]', 3)).toEqual({ start: 0, end: 3, replaceEnd: 5, prefix: '海' });
  expect(findNoteTrigger('读到 [[海]] 之后', 6)).toEqual({ start: 3, end: 6, replaceEnd: 8, prefix: '海' });

  // Rejected contexts
  expect(findNoteTrigger('![[海', 4)).toBeNull(); // embed
  expect(findNoteTrigger('[[海#标题', 6)).toBeNull(); // heading
  expect(findNoteTrigger('[[海|别名', 6)).toBeNull(); // alias
  expect(findNoteTrigger('[[海边]]', 3)).toBeNull(); // caret in middle of target
  expect(findNoteTrigger('[[\n海', 4)).toBeNull(); // newline
  expect(findNoteTrigger('[[[海', 4)).toBeNull(); // nested
});

it('detects inside-wikilink positions to suppress tag suggestions', () => {
  expect(isInsideWikilink('[[海#标题', 6)).toBe(true);
  expect(isInsideWikilink('[[海', 3)).toBe(true);
  expect(isInsideWikilink('[[海]] #标签', 9)).toBe(false);
});

it('ranks notes by basename prefix, basename substring, path substring, mtime desc, and path asc', () => {
  const candidates = buildNoteCandidates([
    { path: '阅读/海边笔记.md', stat: { ctime: 1, mtime: 100, size: 1 } },
    { path: '旅行/海边笔记.md', stat: { ctime: 1, mtime: 200, size: 1 } },
    { path: '日记/看海边.md', stat: { ctime: 1, mtime: 500, size: 1 } },
    { path: '海边/总结.md', stat: { ctime: 1, mtime: 900, size: 1 } },
    { path: '独立笔记.md', stat: { ctime: 1, mtime: 50, size: 1 } },
    { path: 'bad[name].md', stat: { ctime: 1, mtime: 999, size: 1 } }, // skipped
  ]);

  // Empty prefix: sorted by mtime desc
  const emptyRanked = rankNotes(candidates, '');
  expect(emptyRanked.map(n => n.path)).toEqual([
    '海边/总结.md',
    '日记/看海边.md',
    '旅行/海边笔记.md',
    '阅读/海边笔记.md',
    '独立笔记.md',
  ]);

  // Non-empty prefix '海边':
  // group 0 (basename prefix): 旅行/海边笔记 (mtime 200), 阅读/海边笔记 (mtime 100)
  // group 1 (basename substr): 日记/看海边
  // group 2 (path substr): 海边/总结
  const ranked = rankNotes(candidates, '海边');
  expect(ranked.map(n => n.path)).toEqual([
    '旅行/海边笔记.md',
    '阅读/海边笔记.md',
    '日记/看海边.md',
    '海边/总结.md',
  ]);

  // Duplicate basename uses full path; unique basename uses short name.
  expect(ranked[0]!.linkTarget).toBe('旅行/海边笔记');
  expect(ranked[1]!.linkTarget).toBe('阅读/海边笔记');
  expect(ranked[2]!.linkTarget).toBe('看海边');
  expect(ranked[3]!.linkTarget).toBe('总结');
});

it('replaces wikilink trigger cleanly without duplicating brackets or adding trailing space (A11-11)', () => {
  const t1 = findNoteTrigger('[[海', 3)!;
  const r1 = replaceNoteTrigger('[[海', t1, '旅行/海边笔记');
  expect(r1).toEqual({ value: '[[旅行/海边笔记]]', caret: 11 });
  expect(inspect(r1.value).count).toBe(11);

  const t2 = findNoteTrigger('[[海]]', 3)!;
  const r2 = replaceNoteTrigger('[[海]]', t2, '旅行/海边笔记');
  expect(r2).toEqual({ value: '[[旅行/海边笔记]]', caret: 11 });
  expect(inspect(r2.value).count).toBe(11);
});
