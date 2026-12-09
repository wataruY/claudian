import { isValidTag, normalizeTag, tagKey } from '@/core/session-tools/obsidianTag';
import { type CandidateKind, CandidatePicker, type CandidateSuggestion, writeHighlighted } from '@/features/chat/interactions/CandidatePicker';
import { t } from '@/i18n/i18n';

export type TagSuggestion = CandidateSuggestion;

export interface TagPickerConfig {
  /** The input's id, so the field's label can point at it. */
  readonly id: string;
  readonly suggestions: readonly TagSuggestion[];
  /** Vault tags (no '#') with usage counts. */
  readonly vaultTags: ReadonlyMap<string, number>;
  readonly allowNew: boolean;
  readonly max?: number;
  readonly onChange: (tags: string[]) => void;
}

/** Tags: the vault's spelling wins over a suggested one, and a tag the vault lacks is added only when `allowNew`. */
function tagKind(allowNew: boolean): CandidateKind {
  return {
    messages: {
      placeholder: t('chat.form.tags.input'),
      suggestions: t('chat.form.tags.suggestions'),
      recommended: t('chat.form.tags.recommended'),
      removeLabel: tag => t('chat.form.tags.remove', { tag }),
      max: max => t('chat.form.tags.max', { max }),
    },
    // A tag has no spaces, so space and comma end one; normalizeTag turns spaces into '-'.
    commitKeys: [' ', ','],
    normalize: normalizeTag,
    key: tagKey,
    refusal(tag, item) {
      if (!isValidTag(tag)) return t('chat.form.tags.invalid');
      if (!item && !allowNew) return t('chat.form.tags.disallowed');
      return undefined;
    },
    createLabel: tag => (allowNew ? `+ ${t('chat.form.tags.create', { tag })}` : undefined),
    renderName: (el, tag, positions) => writeHighlighted(el, tag, positions, 0, '#'),
    renderMeta(el, item) {
      if (item.count > 0) el.createSpan({ cls: 'claudian-a2ui-tag-count', text: String(item.count), attr: { title: t('chat.form.tags.uses', { count: item.count }) } });
      else el.createSpan({ cls: 'claudian-a2ui-tag-count is-new', text: t('chat.form.tags.new') });
    },
    renderBadgeMark(el, _value, item) {
      if (item === undefined) el.createSpan({ cls: 'claudian-a2ui-tag-new', text: t('chat.form.tags.new') });
    },
  };
}

/** The tag field: the vault's tags and the agent's suggestions as completion, with tags written without '#'. */
export class TagPicker extends CandidatePicker {
  constructor(parentEl: HTMLElement, config: TagPickerConfig) {
    super(parentEl, {
      id: config.id,
      kind: tagKind(config.allowNew),
      suggestions: config.suggestions,
      vault: config.vaultTags,
      max: config.max,
      onChange: config.onChange,
    });
  }
}
