import { isVaultPath, isWebUrl, noteBaseName, vaultFolderPrefix } from '@/core/session-tools/obsidianNote';
import { type CandidateKind, CandidatePicker, type CandidateSuggestion, writeHighlighted } from '@/features/chat/interactions/CandidatePicker';
import { t } from '@/i18n/i18n';

export type NoteSuggestion = CandidateSuggestion;

export interface NotePickerConfig {
  /** The input's id, so the field's label can point at it. */
  readonly id: string;
  readonly suggestions: readonly NoteSuggestion[];
  /** Vault file paths from the host, or undefined without one; the folder limit is applied here. */
  readonly vaultFiles: readonly string[] | undefined;
  readonly folder?: string;
  readonly allowUrls: boolean;
  readonly max?: number;
  readonly onChange: (values: string[]) => void;
}

/** A note's name for a badge or a row: its basename without ".md"; a link stays whole. */
function noteName(value: string): string {
  return isWebUrl(value) ? value : noteBaseName(value);
}

/**
 * The vault paths typed text names, by the first tier with any match: the exact path; with a folder in
 * the text, the path in any case without ".md"; otherwise the basename in any case without ".md". A bare
 * name therefore stays ambiguous when a note of that name sits at the root and another in a folder.
 */
function notesNamed(typed: string, files: readonly string[]): string[] {
  const exact = files.filter(path => path === typed);
  if (exact.length > 0) return exact;
  const name = typed.replace(/\.md$/i, '').toLowerCase();
  const byPath = typed.includes('/') ? files.filter(path => path.replace(/\.md$/i, '').toLowerCase() === name) : [];
  if (byPath.length > 0) return byPath;
  return files.filter(path => noteBaseName(path).toLowerCase() === name);
}

/**
 * Vault paths, plus http(s) links when `allowUrls`. A path must be one the vault holds, so a suggested
 * path that is missing cannot be added; a link is any URL the user types.
 */
function noteKind(allowUrls: boolean, files: readonly string[], vaultKnown: boolean): CandidateKind {
  return {
    messages: {
      placeholder: t('chat.form.notes.input'),
      suggestions: t('chat.form.notes.suggestions'),
      recommended: t('chat.form.notes.recommended'),
      removeLabel: value => t('chat.form.notes.remove', { note: noteName(value) }),
      max: max => t('chat.form.notes.max', { max }),
    },
    // Names and links hold spaces and commas, so only Enter and Tab add them.
    commitKeys: [],
    normalize: raw => raw.trim(),
    // Only typed text on Enter names a note. A suggestion or an initial value is never resolved to one; it stays as its author gave it.
    resolveTyped(text) {
      const named = notesNamed(text, files);
      // Two notes share the name, so no one is picked; the person types the path.
      if (named.length > 1) return { refuse: t('chat.form.notes.ambiguous', { name: text }) };
      return named.length === 1 ? named[0] : text;
    },
    key: value => value,
    refusal(value, item) {
      if (isWebUrl(value)) return allowUrls ? undefined : t('chat.form.notes.urlNotAllowed');
      if (!isVaultPath(value)) return t('chat.form.notes.invalid');
      if (item?.inVault) return undefined;
      return t('chat.form.notes.notInVault');
    },
    createLabel: value => (allowUrls && isWebUrl(value) ? `+ ${t('chat.form.notes.addUrl', { url: value })}` : undefined),
    renderName(el, value, positions) {
      if (isWebUrl(value)) {
        writeHighlighted(el, value, positions, 0);
        return;
      }
      const cut = value.lastIndexOf('/') + 1;
      writeHighlighted(el, noteName(value), positions, cut);
      if (cut > 0) el.createSpan({ cls: 'claudian-a2ui-note-folder', text: value.slice(0, cut) });
    },
    renderMeta(el, item) {
      if (!item.inVault && !isWebUrl(item.value)) el.createSpan({ cls: 'claudian-a2ui-note-missing', text: t('chat.form.notes.missing') });
    },
    // A badge the vault cannot confirm is marked, as a suggestion row is; without a host nothing is known, so nothing is.
    renderBadgeMark(el, value, item) {
      if (vaultKnown && !isWebUrl(value) && item?.inVault !== true) el.createSpan({ cls: 'claudian-a2ui-note-missing', text: t('chat.form.notes.missing') });
    },
  };
}

/** The note field: vault files as completion, optionally limited to one folder, with the agent's suggestions beside it. */
export class NotePicker extends CandidatePicker {
  constructor(parentEl: HTMLElement, config: NotePickerConfig) {
    const prefix = config.folder === undefined ? '' : vaultFolderPrefix(config.folder);
    const files = (config.vaultFiles ?? []).filter(path => path.startsWith(prefix));
    super(parentEl, {
      id: config.id,
      kind: noteKind(config.allowUrls, files, config.vaultFiles !== undefined),
      suggestions: config.suggestions,
      vault: new Map(files.map((path): [string, number] => [path, 0])),
      max: config.max,
      onChange: config.onChange,
    });
  }
}
