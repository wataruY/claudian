/** Obsidian tags as the form handles them: no leading '#', case preserved (Obsidian compares them case-insensitively). */

/** Trims, drops one leading '#', and turns whitespace runs into '-'. The result may still be invalid; check it with `isValidTag`. */
export function normalizeTag(raw: string): string {
  return raw.trim().replace(/^#/, '').replace(/\s+/g, '-');
}

/**
 * Whether Obsidian accepts the (normalized) tag: letters, digits, `_`, `-` and `/` only, at least one
 * character that is neither a digit nor `/`, and no leading or trailing `/`.
 */
export function isValidTag(tag: string): boolean {
  return /^[\p{L}\p{N}_\-/]+$/u.test(tag)
    && /[^\p{Nd}/]/u.test(tag)
    && !tag.startsWith('/')
    && !tag.endsWith('/');
}

/** The tag's identity for comparing: Obsidian treats `Project` and `project` as one tag. */
export function tagKey(tag: string): string {
  return tag.toLowerCase();
}
