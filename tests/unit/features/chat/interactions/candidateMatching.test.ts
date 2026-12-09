import { fuzzyMatch, rankCandidates, type RankedCandidate } from '@/features/chat/interactions/candidateMatching';

const lower = (value: string) => value.toLowerCase();

const tag = (value: string, extra: Partial<RankedCandidate> = {}): RankedCandidate =>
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

describe('rankCandidates', () => {
  it('puts recommended and well-used tags first among equal matches and caps the list', () => {
    const ranked = rankCandidates('ag', [
      tag('agx', { count: 1 }), tag('agy', { count: 40 }), tag('agz', { suggested: true, recommended: true }),
      ...Array.from({ length: 10 }, (_, i) => tag(`ag${i}a`)),
    ], 8, lower);
    expect(ranked).toHaveLength(8);
    expect(ranked.slice(0, 3).map(match => match.candidate.value)).toEqual(['agz', 'agy', 'agx']);
  });

  it('lists the boosted tags for an empty query', () => {
    const ranked = rankCandidates('', [tag('plain'), tag('pick', { suggested: true })], 8, lower);
    expect(ranked[0].candidate.value).toBe('pick');
  });
});
