import { tagKey } from '@/core/session-tools/obsidianTag';

/** A tag the picker can offer: from the vault, from the agent's suggestions, or both. */
export interface TagCandidate {
  readonly value: string;
  /** Notes using it in the vault; 0 for a tag the vault does not have. */
  readonly count: number;
  /** Why the agent suggests it; present only for suggested tags. */
  readonly reason?: string;
  readonly suggested: boolean;
  readonly recommended: boolean;
}

export interface TagMatch {
  readonly candidate: TagCandidate;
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
  // Shorter tags first among equal matches.
  return { score: score - value.length * 0.05, positions };
}

/** The candidates that match `query`, best first: suggestions, recommended ones and well-used tags rank higher. */
export function rankTags(query: string, candidates: readonly TagCandidate[], limit: number): TagMatch[] {
  const matches: TagMatch[] = [];
  for (const candidate of candidates) {
    const found = fuzzyMatch(query, candidate.value);
    if (!found) continue;
    const exact = tagKey(candidate.value) === tagKey(query) ? 100 : 0;
    const boost = exact + (candidate.recommended ? 2 : 0) + (candidate.suggested ? 1 : 0) + Math.log2(candidate.count + 1) / 2;
    matches.push({ candidate, positions: found.positions, score: found.score + boost });
  }
  return matches.sort((a, b) => b.score - a.score).slice(0, limit);
}
