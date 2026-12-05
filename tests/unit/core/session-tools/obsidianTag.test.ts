import { isValidTag, normalizeTag } from '@/core/session-tools/obsidianTag';

describe('normalizeTag', () => {
  it.each([
    ['  #bug-report ', 'bug-report'],
    ['project x  y', 'project-x-y'],
    ['Project/Alpha', 'Project/Alpha'],
    ['##a', '#a'],
  ])('turns %j into %j', (raw, expected) => {
    expect(normalizeTag(raw)).toBe(expected);
  });
});

describe('isValidTag', () => {
  it.each(['bug', 'Bug_Report', 'a/b/c', 'y2024', '2024q1', '日本語/タグ', '-'])('accepts %j', (tag) => {
    expect(isValidTag(tag)).toBe(true);
  });

  it.each(['', '123', '1/2', '/a', 'a/', 'a b', 'a,b', 'a#b', 'a.b', '#a'])('rejects %j', (tag) => {
    expect(isValidTag(tag)).toBe(false);
  });
});
