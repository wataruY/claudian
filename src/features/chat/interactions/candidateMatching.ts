import { tagKey } from '@/core/session-tools/obsidianTag';

/** The fields ranking reads; a candidate from the vault, from the suggestions, or both. */
export interface RankedCandidate {
  readonly value: string;
  /** Notes using it in the vault; 0 for an entry the vault does not hold. */
  readonly count: number;
  readonly suggested: boolean;
  readonly recommended: boolean;
}

export interface CandidateMatch<T extends RankedCandidate> {
  readonly candidate: T;
  /** Indexes into `candidate.value` of the characters the query matched. */
  readonly positions: readonly number[];
  readonly score: number;
}

const SEPARATORS = new Set(['-', '_', '/']);

/** Subsequence match, case-insensitive; consecutive characters and segment starts score higher. */
export function fuzzyMatch(query: string, value: string): { score: number; positions: number[] } | undefined {
  const needle = tagKey(query);
  const hay = tagKey(value);
  const positions: number[] = [];
  let score = 0;
  let from = 0;
  for (const ch of needle) {
    const at = hay.indexOf(ch, from);
    if (at < 0) return undefined;
    const consecutive = positions.length > 0 && positions[positions.length - 1] === at - 1;
    const segmentStart = at === 0 || SEPARATORS.has(hay[at - 1]);
    score += 1 + (consecutive ? 3 : 0) + (segmentStart ? 2 : 0);
    positions.push(at);
    from = at + 1;
  }
  // Shorter values first among equal matches.
  return { score: score - value.length * 0.05, positions };
}

/**
 * The candidates that match `query`, best first: suggestions, recommended ones and well-used entries
 * rank higher. `key` decides when the query is the candidate itself, which ranks it first.
 */
export function rankCandidates<T extends RankedCandidate>(
  query: string,
  candidates: readonly T[],
  limit: number,
  key: (value: string) => string,
): CandidateMatch<T>[] {
  const matches: CandidateMatch<T>[] = [];
  for (const candidate of candidates) {
    const found = fuzzyMatch(query, candidate.value);
    if (!found) continue;
    const exact = key(candidate.value) === key(query) ? 100 : 0;
    const boost = exact + (candidate.recommended ? 2 : 0) + (candidate.suggested ? 1 : 0) + Math.log2(candidate.count + 1) / 2;
    matches.push({ candidate, positions: found.positions, score: found.score + boost });
  }
  return matches.sort((a, b) => b.score - a.score).slice(0, limit);
}
