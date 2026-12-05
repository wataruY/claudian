import { fuzzyMatch, rankTags, type TagCandidate } from '@/features/chat/interactions/tagMatching';

const tag = (value: string, extra: Partial<TagCandidate> = {}): TagCandidate =>
  ({ value, count: 0, suggested: false, recommended: false, ...extra });

describe('fuzzyMatch', () => {
  it('matches a case-insensitive subsequence and reports where', () => {
    expect(fuzzyMatch('AM', 'agent-memory')?.positions).toEqual([0, 6]);
    expect(fuzzyMatch('xyz', 'agent')).toBeUndefined();
  });

  it('scores a consecutive match above a scattered one', () => {
    expect(fuzzyMatch('age', 'agent')!.score).toBeGreaterThan(fuzzyMatch('age', 'a-big-end')!.score);
  });
});

describe('rankTags', () => {
  it('puts recommended and well-used tags first among equal matches and caps the list', () => {
    const ranked = rankTags('ag', [
      tag('agx', { count: 1 }), tag('agy', { count: 40 }), tag('agz', { suggested: true, recommended: true }),
      ...Array.from({ length: 10 }, (_, i) => tag(`ag${i}a`)),
    ], 8);
    expect(ranked).toHaveLength(8);
    expect(ranked.slice(0, 3).map(match => match.candidate.value)).toEqual(['agz', 'agy', 'agx']);
  });

  it('lists the boosted tags for an empty query', () => {
    const ranked = rankTags('', [tag('plain'), tag('pick', { suggested: true })], 8);
    expect(ranked[0].candidate.value).toBe('pick');
  });
});
