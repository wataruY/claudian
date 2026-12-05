import { isValidTag, normalizeTag, tagKey } from '@/core/session-tools/obsidianTag';
import { rankTags, type TagCandidate, type TagMatch } from '@/features/chat/interactions/tagMatching';
import { t } from '@/i18n/i18n';

const MAX_ROWS = 8;
let sequence = 0;

export interface TagSuggestion {
  readonly value: string;
  /** Why the agent suggests it. */
  readonly description?: string;
  readonly recommended?: boolean;
}

export interface TagPickerConfig {
  /** The input's id, so the field's label can point at it. */
  readonly id: string;
  readonly suggestions: readonly TagSuggestion[];
  /** Vault tags (no '#') with usage counts. */
  readonly vaultTags: ReadonlyMap<string, number>;
  readonly allowNew: boolean;
  readonly max?: number;
  onChange(tags: string[]): void;
}

type Row =
  | { readonly kind: 'tag'; readonly match: TagMatch }
  | { readonly kind: 'create'; readonly tag: string; readonly valid: boolean };

/**
 * The tag field: chosen tags as badges in front of a text input, a fuzzy listbox while typing, and
 * the agent's suggestions with their reasons listed below. It holds no answer of its own; the form
 * writes each change to the data model and hands the value back through `setValue`.
 */
/** From this many tags the input moves to its own row under the badges, so typing keeps a full-width field. */
const STACK_AT = 4;

export class TagPicker {
  readonly inputEl: HTMLInputElement;
  readonly #config: TagPickerConfig;
  /** Every tag the picker knows, by case-insensitive key: the vault's spelling wins. */
  readonly #known = new Map<string, TagCandidate>();
  readonly #suggested: TagCandidate[] = [];
  readonly #suggestionRows: { candidate: TagCandidate; rowEl: HTMLElement; markEl: HTMLElement }[] = [];
  readonly #boxEl: HTMLElement;
  readonly #listEl: HTMLElement;
  readonly #noteEl: HTMLElement;
  readonly #suggestionsEl: HTMLElement;
  readonly #listId: string;
  #selected: string[] = [];
  #rows: Row[] = [];
  #active = 0;
  #open = false;

  constructor(parentEl: HTMLElement, config: TagPickerConfig) {
    this.#config = config;
    const base = `claudian-a2ui-tags-${sequence++}`;
    this.#listId = `${base}-list`;
    for (const [value, count] of config.vaultTags) {
      this.#known.set(tagKey(value), { value, count, suggested: false, recommended: false });
    }
    for (const suggestion of config.suggestions) {
      const value = normalizeTag(suggestion.value);
      const vault = this.#known.get(tagKey(value));
      const candidate: TagCandidate = {
        value: vault?.value ?? value, count: vault?.count ?? 0, suggested: true,
        recommended: suggestion.recommended === true, reason: suggestion.description || undefined,
      };
      this.#known.set(tagKey(value), candidate);
      this.#suggested.push(candidate);
    }

    const rootEl = parentEl.createDiv({ cls: 'claudian-a2ui-tags' });
    this.#boxEl = rootEl.createDiv({ cls: 'claudian-a2ui-tags-box' });
    this.inputEl = this.#boxEl.createEl('input', {
      cls: 'claudian-a2ui-tags-input',
      attr: {
        id: config.id, type: 'text', role: 'combobox', autocomplete: 'off', spellcheck: 'false',
        placeholder: t('chat.form.tags.input'), 'aria-autocomplete': 'list', 'aria-haspopup': 'listbox',
        'aria-controls': this.#listId, 'aria-expanded': 'false',
      },
    });
    this.#listEl = rootEl.createDiv({ cls: 'claudian-a2ui-tags-list', attr: { id: this.#listId, role: 'listbox' } });
    this.#listEl.hidden = true;
    this.#noteEl = rootEl.createDiv({ cls: 'claudian-a2ui-tags-note', attr: { role: 'status' } });
    this.#suggestionsEl = rootEl.createDiv({ cls: 'claudian-a2ui-tags-suggestions', attr: { role: 'group', 'aria-label': t('chat.form.tags.suggestions') } });

    this.#boxEl.addEventListener('click', () => this.inputEl.focus());
    // A click on a row must not blur the input, which would close the listbox before the click lands.
    this.#listEl.addEventListener('mousedown', event => event.preventDefault());
    this.inputEl.addEventListener('input', () => { this.#active = 0; this.#note(''); this.#show(this.inputEl.value.trim() !== ''); });
    this.inputEl.addEventListener('blur', () => this.#show(false));
    this.inputEl.addEventListener('keydown', event => this.#onKeyDown(event));
    this.#buildSuggestions();
    this.#render();
  }

  /** The tags the data model holds; rebuilds everything that shows them. */
  setValue(tags: readonly string[]): void {
    this.#selected = [...tags];
    this.#render();
  }

  #has(tag: string): boolean {
    return this.#selected.some(chosen => tagKey(chosen) === tagKey(tag));
  }

  #note(message: string): void {
    this.#noteEl.setText(message);
  }

  /** Adds the tag typed or picked; false (with a note saying why) when it cannot be added. */
  #add(raw: string): boolean {
    const typed = normalizeTag(raw);
    if (!isValidTag(typed)) return this.#refuse(t('chat.form.tags.invalid'));
    const known = this.#known.get(tagKey(typed));
    if (!known && !this.#config.allowNew) return this.#refuse(t('chat.form.tags.disallowed'));
    if (!this.#has(typed)) {
      if (this.#maxReached()) return this.#refuse(t('chat.form.tags.max', { max: this.#config.max ?? 0 }));
      this.#selected.push(known?.value ?? typed);
      this.#config.onChange([...this.#selected]);
    }
    this.inputEl.value = '';
    this.#note('');
    this.#active = 0;
    this.#open = false;
    this.#render();
    return true;
  }

  #refuse(message: string): false {
    this.#note(message);
    return false;
  }

  #remove(tag: string): void {
    this.#selected = this.#selected.filter(chosen => tagKey(chosen) !== tagKey(tag));
    this.#config.onChange([...this.#selected]);
    this.#note('');
    this.#render();
  }

  #maxReached(): boolean {
    return this.#config.max !== undefined && this.#selected.length >= this.#config.max;
  }

  #onKeyDown(event: KeyboardEvent): void {
    // Keys that confirm an IME composition must not add a tag.
    if (event.isComposing || event.key === 'Process') return;
    const text = this.inputEl.value;
    switch (event.key) {
      case 'ArrowDown':
      case 'ArrowUp': {
        event.preventDefault();
        if (!this.#open) { this.#show(true); return; }
        const step = event.key === 'ArrowDown' ? 1 : -1;
        this.#active = (this.#active + step + this.#rows.length) % this.#rows.length;
        this.#paintActive();
        return;
      }
      case 'Enter':
      case 'Tab': {
        const row = this.#open ? this.#rows[this.#active] : undefined;
        if (event.key === 'Tab' && !row) return;
        event.preventDefault();
        if (row) this.#pick(row);
        else if (text.trim() !== '') this.#add(text);
        return;
      }
      case ',':
      case ' ':
        event.preventDefault();
        if (text.trim() !== '') this.#add(text);
        return;
      case 'Backspace':
        if (text === '' && this.#selected.length > 0) {
          event.preventDefault();
          this.#remove(this.#selected[this.#selected.length - 1]);
        }
        return;
    }
  }

  /** Closes the listbox; returns whether it was open, so the form's Escape closes it before cancelling. */
  closeList(): boolean {
    if (!this.#open) return false;
    this.#show(false);
    return true;
  }

  #pick(row: Row): void {
    if (row.kind === 'create' && !row.valid) { this.#note(t('chat.form.tags.invalid')); return; }
    this.#add(row.kind === 'tag' ? row.match.candidate.value : row.tag);
  }

  #show(open: boolean): void {
    this.#open = open;
    this.#renderList();
  }

  #render(): void {
    this.#renderBadges();
    this.#paintSuggestions();
    this.#renderList();
  }

  #renderBadges(): void {
    this.#boxEl.querySelectorAll('.claudian-a2ui-tag').forEach(el => el.remove());
    this.#boxEl.toggleClass('is-stacked', this.#selected.length >= STACK_AT);
    for (const tag of this.#selected) {
      const known = this.#known.get(tagKey(tag));
      const badgeEl = this.#boxEl.createDiv({ cls: 'claudian-a2ui-tag', attr: known?.reason ? { title: known.reason } : {} });
      badgeEl.createSpan({ text: `#${tag}` });
      if (!known) badgeEl.createSpan({ cls: 'claudian-a2ui-tag-new', text: t('chat.form.tags.new') });
      const removeEl = badgeEl.createEl('button', {
        cls: 'claudian-a2ui-tag-remove', text: '×', attr: { type: 'button', tabindex: '-1', 'aria-label': t('chat.form.tags.remove', { tag }) },
      });
      removeEl.addEventListener('click', (event) => { event.stopPropagation(); this.#remove(tag); this.inputEl.focus(); });
      this.#boxEl.insertBefore(badgeEl, this.inputEl); // createDiv appended it; move it ahead of the input
    }
  }

  /** One row per suggestion, built once so toggling keeps keyboard focus on the row. */
  #buildSuggestions(): void {
    this.#suggestionsEl.hidden = this.#suggested.length === 0;
    for (const candidate of this.#suggested) {
      const rowEl = this.#suggestionsEl.createDiv({
        cls: 'claudian-a2ui-tag-suggestion', attr: { role: 'checkbox', tabindex: '0' },
      });
      const markEl = rowEl.createSpan({ cls: 'claudian-a2ui-tag-mark', attr: { 'aria-hidden': 'true' } });
      const nameEl = rowEl.createSpan({ cls: 'claudian-a2ui-tag-name', text: `#${candidate.value}` });
      if (candidate.recommended) nameEl.createSpan({ cls: 'claudian-a2ui-tag-recommended', text: t('chat.form.tags.recommended') });
      this.#usage(rowEl, candidate);
      if (candidate.reason) rowEl.createDiv({ cls: 'claudian-a2ui-tag-reason', text: candidate.reason });
      const toggle = () => { if (this.#has(candidate.value)) this.#remove(candidate.value); else this.#add(candidate.value); };
      rowEl.addEventListener('click', toggle);
      rowEl.addEventListener('keydown', (event) => {
        if (event.key !== ' ' && event.key !== 'Enter') return;
        event.preventDefault();
        toggle();
      });
      this.#suggestionRows.push({ candidate, rowEl, markEl });
    }
  }

  #paintSuggestions(): void {
    for (const { candidate, rowEl, markEl } of this.#suggestionRows) {
      const on = this.#has(candidate.value);
      rowEl.setAttribute('aria-checked', String(on));
      rowEl.classList.toggle('is-selected', on);
      markEl.setText(on ? '✓' : '+');
    }
  }

  #usage(rowEl: HTMLElement, candidate: TagCandidate): void {
    if (candidate.count > 0) rowEl.createSpan({ cls: 'claudian-a2ui-tag-count', text: String(candidate.count), attr: { title: t('chat.form.tags.uses', { count: candidate.count }) } });
    else rowEl.createSpan({ cls: 'claudian-a2ui-tag-count is-new', text: t('chat.form.tags.new') });
  }

  #renderList(): void {
    this.#listEl.replaceChildren();
    this.#rows = this.#open ? this.#buildRows() : [];
    const shown = this.#rows.length > 0;
    this.#listEl.hidden = !shown;
    this.inputEl.setAttribute('aria-expanded', String(shown));
    this.#open = shown;
    this.#active = Math.min(this.#active, Math.max(this.#rows.length - 1, 0));
    this.#rows.forEach((row, index) => this.#renderRow(row, index));
    this.#paintActive();
  }

  #buildRows(): Row[] {
    const query = normalizeTag(this.inputEl.value);
    const typedKey = tagKey(query);
    const offerCreate = this.#config.allowNew && query !== '' && !this.#known.has(typedKey) && !this.#has(query);
    const candidates = [...this.#known.values()].filter(candidate => !this.#has(candidate.value));
    const rows: Row[] = rankTags(query, candidates, MAX_ROWS - (offerCreate ? 1 : 0)).map(match => ({ kind: 'tag', match }));
    if (offerCreate) rows.push({ kind: 'create', tag: query, valid: isValidTag(query) });
    return rows;
  }

  #renderRow(row: Row, index: number): void {
    const disabled = row.kind === 'create' && !row.valid;
    const rowEl = this.#listEl.createDiv({
      cls: `claudian-a2ui-tags-row${row.kind === 'create' ? ' is-create' : ''}`,
      attr: { id: `${this.#listId}-${index}`, role: 'option', 'aria-selected': 'false', ...(disabled ? { 'aria-disabled': 'true' } : {}) },
    });
    const nameEl = rowEl.createSpan({ cls: 'claudian-a2ui-tag-name' });
    if (row.kind === 'create') {
      nameEl.setText(`+ ${t('chat.form.tags.create', { tag: row.tag })}`);
      if (disabled) rowEl.createDiv({ cls: 'claudian-a2ui-tag-reason', text: t('chat.form.tags.invalid') });
    } else {
      const { candidate, positions } = row.match;
      nameEl.appendText('#');
      [...candidate.value].forEach((ch, at) => {
        if (positions.includes(at)) nameEl.createEl('mark', { text: ch });
        else nameEl.appendText(ch);
      });
      if (candidate.recommended) nameEl.createSpan({ cls: 'claudian-a2ui-tag-recommended', text: t('chat.form.tags.recommended') });
      this.#usage(rowEl, candidate);
      if (candidate.reason) rowEl.createDiv({ cls: 'claudian-a2ui-tag-reason', text: candidate.reason });
    }
    rowEl.addEventListener('click', () => this.#pick(row));
  }

  #paintActive(): void {
    [...this.#listEl.children].forEach((el, index) => {
      el.setAttribute('aria-selected', String(index === this.#active));
      el.classList.toggle('is-active', index === this.#active);
    });
    const activeId = this.#rows.length > 0 ? `${this.#listId}-${this.#active}` : '';
    if (activeId) this.inputEl.setAttribute('aria-activedescendant', activeId);
    else this.inputEl.removeAttribute('aria-activedescendant');
    this.#listEl.children[this.#active]?.scrollIntoView?.({ block: 'nearest' });
  }
}
