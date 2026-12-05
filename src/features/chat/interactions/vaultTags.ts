import type { App } from 'obsidian';

/**
 * The vault's tags with the number of notes using each, keys without '#'. `getTags` is
 * Obsidian's own tag index but is not in its typings, so it is read defensively.
 */
export function vaultTagCounts(app: App): ReadonlyMap<string, number> {
  const cache = app.metadataCache as typeof app.metadataCache & { getTags?: () => Record<string, number> };
  const counts = new Map<string, number>();
  for (const [tag, count] of Object.entries(cache.getTags?.() ?? {})) {
    counts.set(tag.replace(/^#/, ''), count);
  }
  return counts;
}
