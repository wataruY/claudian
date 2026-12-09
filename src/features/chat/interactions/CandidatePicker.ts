import { type CandidateMatch, rankCandidates, type RankedCandidate } from '@/features/chat/interactions/candidateMatching';

const MAX_ROWS = 8;
let sequence = 0;
/** From this many entries the input moves to its own row under the badges, so typing keeps a full-width field. */
const STACK_AT = 4;

/** An entry the picker knows: from the vault, from the suggestions, or both. */
export interface CandidateItem extends RankedCandidate {
  /** The value as the form stores it: the vault's spelling when the vault has it. */
  readonly value: string;
  /** Whether the vault holds it. */
  readonly inVault: boolean;
  /** Why the agent suggests it; present only for suggested entries. */
  readonly reason?: string;
}

export interface CandidateSuggestion {
  readonly value: string;
  /** Why the agent suggests it. */
  readonly description?: string;
  readonly recommended?: boolean;
}

/** The labels a kind of entry shows; built per picker, so they can follow the locale. */
export interface CandidateMessages {
  readonly placeholder: string;
  readonly suggestions: string;
  readonly recommended: string;
  removeLabel(value: string): string;
  max(max: number): string;
}

/**
 * What one kind of entry decides: how typed text becomes an entry, which entries may be added, and
 * how an entry reads. `CandidatePicker` supplies the input, the badges, the listbox and the
 * suggestions, so a kind holds only its own rules and rendering.
 */
export interface CandidateKind {
  readonly messages: CandidateMessages;
  /** Keys that add the typed text besides Enter and Tab; any other key is typed as usual. */
  readonly commitKeys: readonly string[];
  /** The canonical form of typed text and of suggestions, before they are checked. Initial values are held as given. */
  normalize(raw: string): string;
  /**
   * What typed text names when Enter or a commit key adds it: the entry, or a refusal to show. Picks and
   * suggestions never pass through it. Without it, typed text is the entry as normalized.
   */
  resolveTyped?(text: string): string | { readonly refuse: string };
  /** Two values with the same key are the same entry. */
  key(value: string): string;
  /** Why a normalized entry cannot be added, or undefined; `item` is the entry the vault or a suggestion gives it. */
  refusal(value: string, item: CandidateItem | undefined): string | undefined;
  /** The text of the row that adds typed text no entry matches, or undefined when the kind offers no such row. */
  createLabel(value: string): string | undefined;
  /** Writes an entry's name into `el`, highlighting the characters at `positions` (indexes into the value). */
  renderName(el: HTMLElement, value: string, positions: readonly number[]): void;
  /** Writes what a listed row shows after its name: a usage count or a marker. */
  renderMeta(el: HTMLElement, item: CandidateItem): void;
  /** Writes the marker a badge for `value` shows; `item` is undefined for an entry neither the vault nor a suggestion has. */
  renderBadgeMark(el: HTMLElement, value: string, item: CandidateItem | undefined): void;
}

export interface CandidatePickerConfig {
  /** The input's id, so the field's label can point at it. */
  readonly id: string;
  readonly kind: CandidateKind;
  readonly suggestions: readonly CandidateSuggestion[];
  /** The vault's entries by raw value, with the number of notes using each (0 for files). */
  readonly vault: ReadonlyMap<string, number>;
  readonly max?: number;
  readonly onChange: (values: string[]) => void;
}

type Row =
  | { readonly kind: 'item'; readonly match: CandidateMatch<CandidateItem> }
  | { readonly kind: 'create'; readonly label: string; readonly value: string; readonly refused: string | undefined };

/**
 * The field for a list of entries: chosen entries as badges in front of a text input, a fuzzy
 * listbox while typing, and the suggestions with their reasons listed below. It holds no answer of
 * its own; the form writes each change to the data model and hands the value back through `setValue`.
 */
export class CandidatePicker {
  readonly inputEl: HTMLInputElement;
  readonly #config: CandidatePickerConfig;
  /** Every entry the picker knows, by key: the vault's spelling wins. */
  readonly #known = new Map<string, CandidateItem>();
  readonly #suggested: CandidateItem[] = [];
  readonly #suggestionRows: { item: CandidateItem; rowEl: HTMLElement; markEl: HTMLElement }[] = [];
  readonly #boxEl: HTMLElement;
  readonly #listEl: HTMLElement;
  readonly #noteEl: HTMLElement;
  readonly #suggestionsEl: HTMLElement;
  readonly #listId: string;
  #selected: string[] = [];
  #rows: Row[] = [];
  #active = 0;
  #open = false;

  constructor(parentEl: HTMLElement, config: CandidatePickerConfig) {
    this.#config = config;
    const { kind } = config;
    const base = `claudian-a2ui-tags-${sequence++}`;
    this.#listId = `${base}-list`;
    for (const [value, count] of config.vault) {
      this.#known.set(kind.key(value), { value, count, inVault: true, suggested: false, recommended: false });
    }
    for (const suggestion of config.suggestions) {
      const value = kind.normalize(suggestion.value);
      const vault = this.#known.get(kind.key(value));
      const item: CandidateItem = {
        value: vault?.value ?? value, count: vault?.count ?? 0, inVault: vault?.inVault ?? false, suggested: true,
        recommended: suggestion.recommended === true, reason: suggestion.description || undefined,
      };
      this.#known.set(kind.key(value), item);
      this.#suggested.push(item);
    }

    const rootEl = parentEl.createDiv({ cls: 'claudian-a2ui-tags' });
    this.#boxEl = rootEl.createDiv({ cls: 'claudian-a2ui-tags-box' });
    this.inputEl = this.#boxEl.createEl('input', {
      cls: 'claudian-a2ui-tags-input',
      attr: {
        id: config.id, type: 'text', role: 'combobox', autocomplete: 'off', spellcheck: 'false',
        placeholder: kind.messages.placeholder, 'aria-autocomplete': 'list', 'aria-haspopup': 'listbox',
        'aria-controls': this.#listId, 'aria-expanded': 'false',
      },
    });
    this.#listEl = rootEl.createDiv({ cls: 'claudian-a2ui-tags-list', attr: { id: this.#listId, role: 'listbox' } });
    this.#listEl.hidden = true;
    this.#noteEl = rootEl.createDiv({ cls: 'claudian-a2ui-tags-note', attr: { role: 'status' } });
    this.#suggestionsEl = rootEl.createDiv({ cls: 'claudian-a2ui-tags-suggestions', attr: { role: 'group', 'aria-label': kind.messages.suggestions } });

    this.#boxEl.addEventListener('click', () => this.inputEl.focus());
    // A click on a row must not blur the input, which would close the listbox before the click lands.
    this.#listEl.addEventListener('mousedown', event => event.preventDefault());
    this.inputEl.addEventListener('input', () => { this.#active = 0; this.#note(''); this.#show(this.inputEl.value.trim() !== ''); });
    this.inputEl.addEventListener('blur', () => this.#show(false));
    this.inputEl.addEventListener('keydown', event => this.#onKeyDown(event));
    this.#buildSuggestions();
    this.#render();
  }

  /** The values the data model holds; rebuilds everything that shows them. */
  setValue(values: readonly string[]): void {
    this.#selected = [...values];
    this.#render();
  }

  #has(value: string): boolean {
    return this.#selected.some(chosen => this.#config.kind.key(chosen) === this.#config.kind.key(value));
  }

  #note(message: string): void {
    this.#noteEl.setText(message);
  }

  /** Adds what typed text names; false (with a note saying why) when it cannot be added. */
  #addTyped(text: string): boolean {
    const { kind } = this.#config;
    const typed = kind.normalize(text);
    const resolved = kind.resolveTyped?.(typed) ?? typed;
    return typeof resolved === 'string' ? this.#add(resolved) : this.#refuse(resolved.refuse);
  }

  /** Adds an entry already normalized, as a pick or a suggestion gives it; false (with a note saying why) when it cannot be added. */
  #add(value: string): boolean {
    const item = this.#known.get(this.#config.kind.key(value));
    const refused = this.#config.kind.refusal(value, item);
    if (refused !== undefined) return this.#refuse(refused);
    if (!this.#has(value)) {
      if (this.#maxReached()) return this.#refuse(this.#config.kind.messages.max(this.#config.max ?? 0));
      this.#selected.push(item?.value ?? value);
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

  #remove(value: string): void {
    this.#selected = this.#selected.filter(chosen => this.#config.kind.key(chosen) !== this.#config.kind.key(value));
    this.#config.onChange([...this.#selected]);
    this.#note('');
    this.#render();
  }

  #maxReached(): boolean {
    return this.#config.max !== undefined && this.#selected.length >= this.#config.max;
  }

  #onKeyDown(event: KeyboardEvent): void {
    // Keys that confirm an IME composition must not add an entry.
    if (event.isComposing || event.key === 'Process') return;
    const text = this.inputEl.value;
    if (this.#config.kind.commitKeys.includes(event.key)) {
      event.preventDefault();
      if (text.trim() !== '') this.#addTyped(text);
      return;
    }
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
        else if (text.trim() !== '') this.#addTyped(text);
        return;
      }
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
    if (row.kind === 'create' && row.refused !== undefined) { this.#note(row.refused); return; }
    this.#add(row.kind === 'item' ? row.match.candidate.value : row.value);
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
    for (const value of this.#selected) {
      const item = this.#known.get(this.#config.kind.key(value));
      const badgeEl = this.#boxEl.createDiv({ cls: 'claudian-a2ui-tag', attr: item?.reason ? { title: item.reason } : {} });
      this.#config.kind.renderName(badgeEl.createSpan(), value, []);
      this.#config.kind.renderBadgeMark(badgeEl, value, item);
      const removeEl = badgeEl.createEl('button', {
        cls: 'claudian-a2ui-tag-remove', text: '×', attr: { type: 'button', tabindex: '-1', 'aria-label': this.#config.kind.messages.removeLabel(value) },
      });
      removeEl.addEventListener('click', (event) => { event.stopPropagation(); this.#remove(value); this.inputEl.focus(); });
      this.#boxEl.insertBefore(badgeEl, this.inputEl); // createDiv appended it; move it ahead of the input
    }
  }

  /** One row per suggestion, built once so toggling keeps keyboard focus on the row. */
  #buildSuggestions(): void {
    this.#suggestionsEl.hidden = this.#suggested.length === 0;
    for (const item of this.#suggested) {
      const rowEl = this.#suggestionsEl.createDiv({
        cls: 'claudian-a2ui-tag-suggestion', attr: { role: 'checkbox', tabindex: '0' },
      });
      if (this.#config.kind.refusal(item.value, item) !== undefined) rowEl.setAttribute('aria-disabled', 'true');
      const markEl = rowEl.createSpan({ cls: 'claudian-a2ui-tag-mark', attr: { 'aria-hidden': 'true' } });
      const nameEl = rowEl.createSpan({ cls: 'claudian-a2ui-tag-name' });
      this.#config.kind.renderName(nameEl, item.value, []);
      if (item.recommended) nameEl.createSpan({ cls: 'claudian-a2ui-tag-recommended', text: this.#config.kind.messages.recommended });
      this.#config.kind.renderMeta(rowEl, item);
      if (item.reason) rowEl.createDiv({ cls: 'claudian-a2ui-tag-reason', text: item.reason });
      const toggle = () => { if (this.#has(item.value)) this.#remove(item.value); else this.#add(item.value); };
      rowEl.addEventListener('click', toggle);
      rowEl.addEventListener('keydown', (event) => {
        if (event.key !== ' ' && event.key !== 'Enter') return;
        event.preventDefault();
        toggle();
      });
      this.#suggestionRows.push({ item, rowEl, markEl });
    }
  }

  #paintSuggestions(): void {
    for (const { item, rowEl, markEl } of this.#suggestionRows) {
      const on = this.#has(item.value);
      rowEl.setAttribute('aria-checked', String(on));
      rowEl.classList.toggle('is-selected', on);
      markEl.setText(on ? '✓' : '+');
    }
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
    const query = this.#config.kind.normalize(this.inputEl.value);
    const label = this.#config.kind.createLabel(query);
    const offerCreate = label !== undefined && query !== '' && !this.#known.has(this.#config.kind.key(query)) && !this.#has(query);
    // An entry that could not be added (a suggestion the vault lacks) is not offered; its suggestion row still says why.
    const candidates = [...this.#known.values()]
      .filter(candidate => !this.#has(candidate.value) && this.#config.kind.refusal(candidate.value, candidate) === undefined);
    const key = (value: string) => this.#config.kind.key(value);
    const rows: Row[] = rankCandidates(query, candidates, MAX_ROWS - (offerCreate ? 1 : 0), key)
      .map((match): Row => ({ kind: 'item', match }));
    if (offerCreate) rows.push({ kind: 'create', label, value: query, refused: this.#config.kind.refusal(query, undefined) });
    return rows;
  }

  #renderRow(row: Row, index: number): void {
    const disabled = row.kind === 'create' && row.refused !== undefined;
    const rowEl = this.#listEl.createDiv({
      cls: `claudian-a2ui-tags-row${row.kind === 'create' ? ' is-create' : ''}`,
      attr: { id: `${this.#listId}-${index}`, role: 'option', 'aria-selected': 'false', ...(disabled ? { 'aria-disabled': 'true' } : {}) },
    });
    const nameEl = rowEl.createSpan({ cls: 'claudian-a2ui-tag-name' });
    if (row.kind === 'create') {
      nameEl.setText(row.label);
      if (row.refused !== undefined) rowEl.createDiv({ cls: 'claudian-a2ui-tag-reason', text: row.refused });
    } else {
      const { candidate, positions } = row.match;
      this.#config.kind.renderName(nameEl, candidate.value, positions);
      if (candidate.recommended) nameEl.createSpan({ cls: 'claudian-a2ui-tag-recommended', text: this.#config.kind.messages.recommended });
      this.#config.kind.renderMeta(rowEl, candidate);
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

/**
 * Writes `text` into `el` with the characters at `positions` marked. `start` is where `text` begins
 * in the entry's value, so the positions index the whole value; `lead` is shown before the text.
 */
export function writeHighlighted(el: HTMLElement, text: string, positions: readonly number[], start: number, lead = ''): void {
  let plain = lead;
  [...text].forEach((ch, index) => {
    if (!positions.includes(start + index)) {
      plain += ch;
      return;
    }
    if (plain !== '') el.appendText(plain);
    plain = '';
    el.createEl('mark', { text: ch });
  });
  if (plain !== '') el.appendText(plain);
}
