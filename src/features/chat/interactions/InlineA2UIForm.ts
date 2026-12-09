import type { GenericBinder } from '@a2ui/web_core/resolution';

import type { SessionToolAskFormArgs } from '@/core/session-tools/askFormSpec';
import type { AskFormProps, AskFormSurface } from '@/core/session-tools/AskFormSurface';
import { type CandidatePicker } from '@/features/chat/interactions/CandidatePicker';
import { NotePicker, type NoteSuggestion } from '@/features/chat/interactions/NotePicker';
import { TagPicker, type TagSuggestion } from '@/features/chat/interactions/TagPicker';
import { t } from '@/i18n/i18n';

const DEFAULT_SLIDER_MIN = 0;
let fieldSequence = 0;

type Binder = GenericBinder<AskFormProps>;

/** A List row as the binder resolves it: the template and the data path that scopes it. */
interface TemplateRow {
  readonly id: string;
  readonly basePath: string;
}

/** A child as the binder resolves it: an id, or a template row whose data path scopes it. */
type ChildRef = string | TemplateRow;

/** An input whose checks can block submit, with where its problems show. */
interface FormField {
  readonly binder: Binder;
  readonly focusEl: HTMLElement;
  readonly errorsEl: HTMLElement;
  /** Problems stay hidden until a submit attempt fails, then follow the data live. */
  revealed: boolean;
}

/** One rendered row of a List: its element, its scope and its Remove button. */
interface ListRow {
  readonly el: HTMLElement;
  readonly scope: FormScope;
  readonly removeEl: HTMLButtonElement;
}

/** What the form needs from the chat around it: Markdown rendering and the vault's tags. */
export interface AskFormHost {
  /** Renders Markdown the agent wrote (text and vault embeds) into an element. */
  render(el: HTMLElement, markdown: string): void;
  /** Releases every render at or inside `container`. */
  release(container: HTMLElement): void;
  /** The vault's tags (without '#') with the number of notes using each. */
  vaultTags(): ReadonlyMap<string, number>;
  /** Every file in the vault, by its vault-relative path. */
  vaultFiles(): readonly string[];
}

const asString = (value: unknown): string => (typeof value === 'string' ? value : typeof value === 'number' || typeof value === 'boolean' ? String(value) : '');
const asStrings = (value: unknown): string[] => (Array.isArray(value) ? value.filter(item => typeof item === 'string') : []);

function write(props: AskFormProps, value: unknown): void {
  (props.setValue as ((next: unknown) => void) | undefined)?.(value);
}

/** The badge that marks a suggested option. The space before it is a text node, which keeps the label and badge apart in the accessible name. */
function appendSuggestedBadge(parentEl: HTMLElement, option: { suggested?: unknown }): void {
  if (option.suggested !== true) return;
  parentEl.append(' ');
  parentEl.createSpan({ cls: 'claudian-a2ui-suggested-badge', text: t('chat.form.suggestion.badge') });
}

/**
 * What one part of the form owns: its binders, the fields that can block submit and its tag
 * pickers. Each List row is a child scope, so removing a row drops its fields and binders with it.
 */
class FormScope {
  fields: FormField[] = [];
  pickers: CandidatePicker[] = [];
  private bound: { binder: Binder; unsubscribe: () => void }[] = [];
  private children: FormScope[] = [];

  /** A scope that ends with this one. */
  child(): FormScope {
    const child = new FormScope();
    this.children.push(child);
    return child;
  }

  /** Ends a child scope and forgets it, for example when its row is removed. */
  drop(child: FormScope): void {
    child.dispose();
    this.children = this.children.filter(candidate => candidate !== child);
  }

  /** Keeps a binder until this scope ends; `unsubscribe` ends its subscription first. */
  adopt(binder: Binder, unsubscribe: () => void): void {
    this.bound.push({ binder, unsubscribe });
  }

  /** The fields of this scope and of its live children. */
  allFields(): FormField[] {
    return [...this.fields, ...this.children.flatMap(child => child.allFields())];
  }

  allPickers(): CandidatePicker[] {
    return [...this.pickers, ...this.children.flatMap(child => child.allPickers())];
  }

  dispose(): void {
    for (const child of this.children) child.dispose();
    this.children = [];
    for (const { binder, unsubscribe } of this.bound) {
      unsubscribe();
      binder.dispose();
    }
    this.bound = [];
    this.fields = [];
    this.pickers = [];
  }
}

/** What the form reports from its own controls: a submit or a cancel, or a question for the agent. */
export type InlineFormAction =
  | { readonly status: 'submitted' }
  | { readonly status: 'cancelled' }
  | { readonly status: 'asked'; readonly request: string };

/** What the session shows around the form's controls: the note follows the phase, the reply follows each continuation. */
export interface InlineFormView {
  /** Shown under the title, e.g. how the answer will go. */
  readonly note?: string;
  /** The agent's latest reply to a continuation, as Markdown; shown above the ask box. */
  readonly reply?: string;
  /** Whether the ask box shows: the form allows requests and a late channel can carry them. */
  readonly canAsk: boolean;
  /** Whether a question is sending: Ask stays off until it lands. */
  readonly askBusy: boolean;
}

/** Renders an A2UI form inline in the chat view; the surface owns the data and the checks, the session owns the surface. */
export class InlineA2UIForm {
  private containerEl: HTMLElement | null;
  private rootEl: HTMLElement | null = null;
  private noteEl: HTMLElement | null = null;
  private askInputEl: HTMLTextAreaElement | null = null;
  private askButtonEl: HTMLButtonElement | null = null;
  private askBusy: boolean;
  private readonly root = new FormScope();
  private readonly boundKeyDown: (event: KeyboardEvent) => void;

  constructor(
    containerEl: HTMLElement,
    private readonly form: SessionToolAskFormArgs,
    private readonly surface: AskFormSurface,
    private readonly onDone: (action: InlineFormAction) => void,
    private readonly view: InlineFormView,
    /** Without it, descriptions show as plain text and tag completion offers only the agent's suggestions. */
    private readonly host?: AskFormHost,
  ) {
    this.containerEl = containerEl;
    this.askBusy = view.askBusy;
    this.boundKeyDown = event => {
      if (event.key !== 'Escape') return;
      this.#escape();
      event.preventDefault();
      event.stopPropagation();
    };
  }

  render(): void {
    if (!this.containerEl) return;
    const title = this.form.title ?? t('chat.form.title');
    const rootEl = this.containerEl.createDiv({
      cls: 'claudian-ask-question-inline claudian-a2ui-form',
      attr: { role: 'region', 'aria-label': title },
    });
    this.rootEl = rootEl;
    rootEl.createDiv({ cls: 'claudian-ask-inline-title', text: title });
    this.noteEl = rootEl.createDiv({ cls: 'claudian-a2ui-form-note' });
    this.setNote(this.view.note);
    const bodyEl = rootEl.createDiv({ cls: 'claudian-a2ui-form-body' });
    this.#renderComponent(this.root, bodyEl, 'root', '/');
    if (this.view.reply !== undefined) {
      const replyEl = rootEl.createDiv({ cls: 'claudian-a2ui-form-reply', attr: { role: 'region', 'aria-label': t('chat.form.reply.label') } });
      this.#renderMarkdown(replyEl, this.view.reply);
    }
    if (this.view.canAsk) this.#renderAsk(rootEl);

    const actionsEl = rootEl.createDiv({ cls: 'claudian-a2ui-form-actions' });
    const cancelEl = actionsEl.createEl('button', { cls: 'claudian-a2ui-form-button', text: t('common.cancel'), attr: { type: 'button' } });
    cancelEl.addEventListener('click', () => this.#cancel());
    const submitEl = actionsEl.createEl('button', { cls: 'claudian-a2ui-form-button mod-cta', text: t('chat.form.submit'), attr: { type: 'button' } });
    submitEl.addEventListener('click', () => this.#submit());

    rootEl.addEventListener('keydown', this.boundKeyDown);
    window.requestAnimationFrame(() => {
      if (!this.rootEl || this.rootEl.hidden) return;
      this.rootEl.querySelector<HTMLElement>('input, textarea, select, button')?.focus();
      this.rootEl.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    });
  }

  setVisible(visible: boolean): void {
    if (this.rootEl) this.rootEl.hidden = !visible;
  }

  /** Shows how the answer will go under the title, or hides the note when there is none. */
  setNote(note: string | undefined): void {
    if (!this.noteEl) return;
    this.noteEl.setText(note ?? '');
    this.noteEl.hidden = note === undefined;
  }

  /** Turns Ask off while a question sends, and on again when it lands or fails. */
  setAskBusy(busy: boolean): void {
    this.askBusy = busy;
    this.#syncAskButton();
  }

  /** Empties the ask box once the question it holds went out; a draft typed meanwhile is not that question, so it stays. */
  clearRequest(request: string): void {
    if (this.askInputEl?.value.trim() !== request) return;
    this.askInputEl.value = '';
    this.#syncAskButton();
  }

  get element(): HTMLElement | null { return this.rootEl; }

  hasFocus(): boolean {
    return !!this.rootEl?.contains(this.rootEl.ownerDocument.activeElement);
  }

  /** Takes keyboard focus on the first control, as the form does when it first appears. */
  focus(): void {
    if (!this.rootEl || this.rootEl.hidden) return;
    this.rootEl.querySelector<HTMLElement>('input, textarea, select, button')?.focus();
    this.rootEl.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  /** Drops only this view; the data and the pending request stay with the session's surface. */
  disposePresentation(): void {
    this.rootEl?.removeEventListener('keydown', this.boundKeyDown);
    if (this.rootEl) this.host?.release(this.rootEl);
    this.rootEl?.remove();
    this.rootEl = null;
    this.noteEl = null;
    this.askInputEl = null;
    this.askButtonEl = null;
    this.containerEl = null;
    this.root.dispose();
  }

  /**
   * Escape while focus is in the form: an open tag listbox closes first, otherwise the form cancels.
   * Obsidian's keymap takes Escape before the form sees it, so the chat view routes it here.
   */
  handleEscape(): boolean {
    if (!this.hasFocus()) return false;
    this.#escape();
    return true;
  }

  #escape(): void {
    if (!this.root.allPickers().some(picker => picker.closeList())) this.#cancel();
  }

  #cancel(): void {
    this.onDone({ status: 'cancelled' });
  }

  /** The ask box: a question or extra context for the agent, sent without closing the form. */
  #renderAsk(rootEl: HTMLElement): void {
    const askEl = rootEl.createDiv({ cls: 'claudian-a2ui-form-ask' });
    const id = `claudian-a2ui-${fieldSequence++}`;
    askEl.createEl('label', { cls: 'claudian-a2ui-label', text: t('chat.form.ask.label'), attr: { for: id } });
    const inputEl = askEl.createEl('textarea', { cls: 'claudian-a2ui-input', attr: { id, rows: '2', placeholder: t('chat.form.ask.placeholder') } });
    const buttonEl = askEl.createEl('button', { cls: 'claudian-a2ui-form-button', text: t('chat.form.ask.submit'), attr: { type: 'button' } });
    this.askInputEl = inputEl;
    this.askButtonEl = buttonEl;
    this.#syncAskButton();
    inputEl.addEventListener('input', () => this.#syncAskButton());
    buttonEl.addEventListener('click', () => this.#ask(inputEl.value));
  }

  /** Ask is on only for a non-empty question while no question is sending. */
  #syncAskButton(): void {
    if (this.askButtonEl) this.askButtonEl.disabled = this.askBusy || (this.askInputEl?.value.trim() ?? '') === '';
  }

  #ask(text: string): void {
    const request = text.trim();
    if (request !== '') this.onDone({ status: 'asked', request });
  }

  #submit(): void {
    // Rows are walked after the fields around them, so put the problems back in document order.
    const failing = this.root.allFields()
      .filter(field => field.binder.snapshot.isValid === false)
      .sort((a, b) => (a.focusEl.compareDocumentPosition(b.focusEl) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
    for (const field of failing) {
      field.revealed = true;
      this.#showProblems(field, field.binder.snapshot);
    }
    if (failing.length > 0) {
      failing[0].focusEl.focus();
      return;
    }
    this.onDone({ status: 'submitted' });
  }

  #showProblems(field: FormField, props: AskFormProps): void {
    const messages = field.revealed && props.isValid === false ? asStrings(props.validationErrors) : [];
    field.errorsEl.replaceChildren();
    for (const message of messages) field.errorsEl.createDiv({ text: message });
    // Radios and buttons do not support aria-invalid; their problems show in the alert text.
    if (!field.focusEl.matches('textarea, input:not([type="radio"])')) return;
    if (messages.length > 0) field.focusEl.setAttribute('aria-invalid', 'true');
    else field.focusEl.removeAttribute('aria-invalid');
  }

  /** Runs `apply` now and whenever the component's resolved props change. */
  #watch(scope: FormScope, binder: Binder, apply: (props: AskFormProps) => void): void {
    apply(binder.snapshot);
    const subscription = binder.subscribe(apply);
    scope.adopt(binder, () => subscription.unsubscribe());
  }

  #watchField(scope: FormScope, binder: Binder, focusEl: HTMLElement, errorsEl: HTMLElement, apply: (props: AskFormProps) => void): void {
    const field: FormField = { binder, focusEl, errorsEl, revealed: false };
    scope.fields.push(field);
    this.#watch(scope, binder, (props) => {
      apply(props);
      this.#showProblems(field, props);
    });
  }

  #renderComponent(scope: FormScope, parentEl: HTMLElement, id: string, basePath: string): void {
    const type = this.surface.componentType(id);
    if (type === undefined) return;
    const binder = this.surface.bind(id, basePath);
    const props = binder.snapshot;
    switch (type) {
      case 'Column':
      case 'Row': {
        const el = parentEl.createDiv({ cls: `claudian-a2ui-${type.toLowerCase()}` });
        if (typeof props.justify === 'string') el.dataset.justify = props.justify;
        if (typeof props.align === 'string') el.dataset.align = props.align;
        this.#renderChildren(scope, el, binder, props.children as readonly ChildRef[] | undefined, basePath);
        return;
      }
      case 'Card': {
        this.#renderChildren(scope, parentEl.createDiv({ cls: 'claudian-a2ui-card' }), binder, [props.child as string], basePath);
        return;
      }
      case 'Explained': {
        const el = parentEl.createDiv({ cls: 'claudian-a2ui-explained' });
        const descriptionEl = el.createDiv({ cls: 'claudian-a2ui-explained-description' });
        let shown: string | undefined;
        this.#watch(scope, binder, (next) => {
          const markdown = asString(next.description);
          if (markdown === shown) return;
          shown = markdown;
          this.#renderMarkdown(descriptionEl, markdown);
        });
        this.#renderComponent(scope, el, props.child as string, basePath);
        return;
      }
      case 'Divider':
        binder.dispose();
        parentEl.createEl('hr', { cls: `claudian-a2ui-divider is-${props.axis === 'vertical' ? 'vertical' : 'horizontal'}` });
        return;
      case 'Text': return this.#renderText(scope, parentEl, binder);
      case 'TextField': return this.#renderTextField(scope, parentEl, binder, id);
      case 'CheckBox': return this.#renderCheckBox(scope, parentEl, binder);
      case 'ChoicePicker': return this.#renderChoicePicker(scope, parentEl, binder, id);
      case 'TagPicker': return this.#renderTagPicker(scope, parentEl, binder, id);
      case 'NotePicker': return this.#renderNotePicker(scope, parentEl, binder, id);
      case 'Slider': return this.#renderSlider(scope, parentEl, binder, id);
      case 'DateTimeInput': return this.#renderDateTime(scope, parentEl, binder, id);
      case 'List': return this.#renderList(scope, parentEl, binder, id);
    }
  }

  #renderMarkdown(el: HTMLElement, markdown: string): void {
    if (this.host) this.host.render(el, markdown);
    else el.setText(markdown);
  }

  #renderChildren(scope: FormScope, el: HTMLElement, binder: Binder, children: readonly ChildRef[] | undefined, basePath: string): void {
    binder.dispose();
    for (const child of children ?? []) {
      if (typeof child === 'string') this.#renderComponent(scope, el, child, basePath);
      else this.#renderComponent(scope, el, child.id, child.basePath);
    }
  }

  #fieldEl(parentEl: HTMLElement): { fieldEl: HTMLElement; id: string; labelEl: HTMLElement } {
    const id = `claudian-a2ui-${fieldSequence++}`;
    const fieldEl = parentEl.createDiv({ cls: 'claudian-a2ui-field' });
    const labelEl = fieldEl.createEl('label', { cls: 'claudian-a2ui-label', attr: { for: id } });
    return { fieldEl, id, labelEl };
  }

  /** Shows the label, or hides its element and names the control by its component id when there is none. */
  #setLabel(labelEl: HTMLElement, controlEl: HTMLElement, label: unknown, componentId: string): void {
    const text = asString(label);
    labelEl.setText(text);
    labelEl.hidden = text === '';
    if (text === '') controlEl.setAttribute('aria-label', componentId);
    else controlEl.removeAttribute('aria-label');
  }

  #errorsEl(parentEl: HTMLElement, id: string): HTMLElement {
    return parentEl.createDiv({ cls: 'claudian-a2ui-error', attr: { id: `${id}-error`, role: 'alert' } });
  }

  #renderText(scope: FormScope, parentEl: HTMLElement, binder: Binder): void {
    const variant = typeof binder.snapshot.variant === 'string' ? binder.snapshot.variant : 'body';
    const tag = /^h[1-5]$/.test(variant) ? variant as 'h1' : 'div';
    const el = parentEl.createEl(tag, { cls: `claudian-a2ui-text is-${variant}` });
    this.#watch(scope, binder, props => el.setText(asString(props.text)));
  }

  #renderTextField(scope: FormScope, parentEl: HTMLElement, binder: Binder, componentId: string): void {
    const { fieldEl, id, labelEl } = this.#fieldEl(parentEl);
    const { variant } = binder.snapshot;
    const common = { id, 'aria-describedby': `${id}-error` };
    let inputEl: HTMLInputElement | HTMLTextAreaElement;
    if (variant === 'longText') {
      inputEl = fieldEl.createEl('textarea', { cls: 'claudian-a2ui-input', attr: { ...common, rows: '4' } });
    } else {
      const type = variant === 'number' ? 'number' : variant === 'obscured' ? 'password' : 'text';
      inputEl = fieldEl.createEl('input', { cls: 'claudian-a2ui-input', attr: { ...common, type } });
    }
    inputEl.addEventListener('input', () => write(binder.snapshot, inputEl.value));
    this.#watchField(scope, binder, inputEl, this.#errorsEl(fieldEl, id), (props) => {
      this.#setLabel(labelEl, inputEl, props.label, componentId);
      const value = asString(props.value);
      if (inputEl.value !== value) inputEl.value = value;
    });
    this.#renderSuggestions(fieldEl, id, binder, inputEl);
  }

  /** The agent's proposals under a field. Each shows its value and reason; only Use writes the value into the field. */
  #renderSuggestions(fieldEl: HTMLElement, id: string, binder: Binder, inputEl: HTMLInputElement | HTMLTextAreaElement): void {
    const suggestions = (binder.snapshot.suggestions as readonly { value: string; description?: string }[] | undefined) ?? [];
    if (suggestions.length === 0) return;
    const labelEl = fieldEl.createDiv({ cls: 'claudian-a2ui-suggestions-label', text: t('chat.form.suggestion.label'), attr: { id: `${id}-suggestions` } });
    const groupEl = fieldEl.createDiv({ cls: 'claudian-a2ui-suggestions', attr: { role: 'group', 'aria-labelledby': labelEl.id } });
    suggestions.forEach((suggestion, index) => {
      const rowEl = groupEl.createDiv({ cls: 'claudian-a2ui-suggestion' });
      const valueEl = rowEl.createDiv({ cls: 'claudian-a2ui-suggestion-value', text: suggestion.value, attr: { id: `${id}-suggestion-${index}` } });
      if (suggestion.description) rowEl.createDiv({ cls: 'claudian-a2ui-suggestion-reason', text: suggestion.description });
      const useEl = rowEl.createEl('button', {
        cls: 'claudian-a2ui-form-button claudian-a2ui-suggestion-use',
        text: t('chat.form.suggestion.use'),
        attr: { type: 'button', 'aria-describedby': valueEl.id },
      });
      useEl.addEventListener('click', () => {
        write(binder.snapshot, suggestion.value);
        inputEl.focus();
      });
    });
  }

  #renderCheckBox(scope: FormScope, parentEl: HTMLElement, binder: Binder): void {
    const id = `claudian-a2ui-${fieldSequence++}`;
    const fieldEl = parentEl.createDiv({ cls: 'claudian-a2ui-field' });
    const labelEl = fieldEl.createEl('label', { cls: 'claudian-a2ui-check' });
    const inputEl = labelEl.createEl('input', { attr: { type: 'checkbox', 'aria-describedby': `${id}-error` } });
    const textEl = labelEl.createSpan();
    inputEl.addEventListener('change', () => write(binder.snapshot, inputEl.checked));
    this.#watchField(scope, binder, inputEl, this.#errorsEl(fieldEl, id), (props) => {
      textEl.setText(asString(props.label));
      inputEl.checked = props.value === true;
    });
  }

  #renderChoicePicker(scope: FormScope, parentEl: HTMLElement, binder: Binder, componentId: string): void {
    const { variant, displayStyle } = binder.snapshot;
    const options = (binder.snapshot.options as readonly { label: unknown; value: string; description?: unknown; suggested?: unknown }[] | undefined) ?? [];
    const multiple = variant === 'multipleSelection';
    const cards = options.some(option => typeof option.description === 'string');
    const chips = displayStyle === 'chips' && !cards;
    const id = `claudian-a2ui-${fieldSequence++}`;
    const fieldsetEl = parentEl.createEl('fieldset', { cls: 'claudian-a2ui-field claudian-a2ui-choices', attr: { 'aria-describedby': `${id}-error` } });
    const legendEl = fieldsetEl.createEl('legend', { cls: 'claudian-a2ui-label' });
    const optionsEl = fieldsetEl.createDiv({ cls: chips ? 'claudian-a2ui-chips' : cards ? 'claudian-a2ui-options has-descriptions' : 'claudian-a2ui-options' });
    const controls: { value: string; el: HTMLInputElement | HTMLButtonElement; cardEl?: HTMLElement }[] = [];
    const choose = (value: string, on: boolean) => {
      const current = new Set(multiple ? asStrings(binder.snapshot.value) : []);
      if (on) current.add(value);
      else current.delete(value);
      // Keep the options' own order so the result does not depend on click order.
      write(binder.snapshot, options.map(option => option.value).filter(candidate => current.has(candidate)));
    };

    for (const option of options) {
      if (chips) {
        const el = optionsEl.createEl('button', { cls: 'claudian-a2ui-chip', text: asString(option.label), attr: { type: 'button' } });
        appendSuggestedBadge(el, option);
        controls.push({ value: option.value, el });
        el.addEventListener('click', () => choose(option.value, !asStrings(binder.snapshot.value).includes(option.value) || !multiple));
      } else if (cards) {
        const cardEl = optionsEl.createEl('label', { cls: 'claudian-a2ui-option-card' });
        const el = cardEl.createEl('input', { attr: { type: multiple ? 'checkbox' : 'radio', name: id, value: option.value } });
        const titleEl = cardEl.createSpan({ cls: 'claudian-a2ui-option-title', text: asString(option.label), attr: { id: `${id}-${controls.length}` } });
        appendSuggestedBadge(titleEl, option);
        el.setAttribute('aria-labelledby', titleEl.id);
        if (typeof option.description === 'string' && option.description !== '') {
          const descriptionEl = cardEl.createDiv({ cls: 'claudian-a2ui-option-description', attr: { id: `${titleEl.id}-description` } });
          el.setAttribute('aria-describedby', descriptionEl.id);
          this.#renderMarkdown(descriptionEl, option.description);
        }
        controls.push({ value: option.value, el, cardEl });
        el.addEventListener('change', () => choose(option.value, el.checked));
      } else {
        const labelEl = optionsEl.createEl('label', { cls: 'claudian-a2ui-check' });
        const el = labelEl.createEl('input', { attr: { type: multiple ? 'checkbox' : 'radio', name: id, value: option.value } });
        labelEl.createSpan({ text: asString(option.label) });
        appendSuggestedBadge(labelEl, option);
        controls.push({ value: option.value, el });
        el.addEventListener('change', () => choose(option.value, el.checked));
      }
    }

    this.#watchField(scope, binder, controls[0]?.el ?? fieldsetEl, this.#errorsEl(fieldsetEl, id), (props) => {
      this.#setLabel(legendEl, fieldsetEl, props.label, componentId);
      const selected = new Set(asStrings(props.value));
      for (const { value, el, cardEl } of controls) {
        if (el instanceof HTMLButtonElement) el.setAttribute('aria-pressed', String(selected.has(value)));
        else el.checked = selected.has(value);
        cardEl?.classList.toggle('is-selected', selected.has(value));
      }
    });
  }

  /** A completion field: `build` makes its picker inside the field; the form shows the picker's problems and keeps its value. */
  #renderPicker(scope: FormScope, parentEl: HTMLElement, binder: Binder, componentId: string, build: (fieldEl: HTMLElement, id: string, onChange: (values: string[]) => void) => CandidatePicker): void {
    const { fieldEl, id, labelEl } = this.#fieldEl(parentEl);
    const picker = build(fieldEl, id, values => write(binder.snapshot, values));
    scope.pickers.push(picker);
    picker.inputEl.setAttribute('aria-describedby', `${id}-error`);
    this.#watchField(scope, binder, picker.inputEl, this.#errorsEl(fieldEl, id), (props) => {
      this.#setLabel(labelEl, picker.inputEl, props.label, componentId);
      picker.setValue(asStrings(props.value));
    });
  }

  #renderTagPicker(scope: FormScope, parentEl: HTMLElement, binder: Binder, componentId: string): void {
    this.#renderPicker(scope, parentEl, binder, componentId, (fieldEl, id, onChange) => {
      const { suggestions, allowNew, max } = binder.snapshot;
      return new TagPicker(fieldEl, {
        id,
        suggestions: Array.isArray(suggestions) ? suggestions as TagSuggestion[] : [],
        vaultTags: this.host?.vaultTags() ?? new Map(),
        allowNew: allowNew !== false,
        max: typeof max === 'number' ? max : undefined,
        onChange,
      });
    });
  }

  #renderNotePicker(scope: FormScope, parentEl: HTMLElement, binder: Binder, componentId: string): void {
    this.#renderPicker(scope, parentEl, binder, componentId, (fieldEl, id, onChange) => {
      const { suggestions, folder, allowUrls, max } = binder.snapshot;
      return new NotePicker(fieldEl, {
        id,
        suggestions: Array.isArray(suggestions) ? suggestions as NoteSuggestion[] : [],
        vaultFiles: this.host?.vaultFiles(),
        folder: typeof folder === 'string' ? folder : undefined,
        allowUrls: allowUrls === true,
        max: typeof max === 'number' ? max : undefined,
        onChange,
      });
    });
  }

  #renderSlider(scope: FormScope, parentEl: HTMLElement, binder: Binder, componentId: string): void {
    const { fieldEl, id, labelEl } = this.#fieldEl(parentEl);
    const { min, max } = binder.snapshot;
    const rowEl = fieldEl.createDiv({ cls: 'claudian-a2ui-slider' });
    const inputEl = rowEl.createEl('input', {
      cls: 'claudian-a2ui-input',
      attr: {
        id, type: 'range', 'aria-describedby': `${id}-error`,
        min: String(typeof min === 'number' ? min : DEFAULT_SLIDER_MIN), max: String(max),
      },
    });
    const outputEl = rowEl.createEl('output', { cls: 'claudian-a2ui-slider-value', attr: { for: id } });
    inputEl.addEventListener('input', () => write(binder.snapshot, Number(inputEl.value)));
    this.#watchField(scope, binder, inputEl, this.#errorsEl(fieldEl, id), (props) => {
      this.#setLabel(labelEl, inputEl, props.label, componentId);
      inputEl.value = typeof props.value === 'number' ? String(props.value) : inputEl.min;
      outputEl.setText(inputEl.value);
    });
  }

  /**
   * One template row per array item, each with its own Remove button, and an Add button below. The
   * binder also fires for every edit inside a row, so rows are synced only when their count changes.
   * An Add appends the new row. A Remove rebuilds the rows from the removed one on, since their indices
   * shift; the rows before it keep their DOM, so their focus, drafts and shown problems survive.
   */
  #renderList(scope: FormScope, parentEl: HTMLElement, binder: Binder, componentId: string): void {
    const fieldsetEl = parentEl.createEl('fieldset', { cls: 'claudian-a2ui-field claudian-a2ui-list' });
    const legendEl = fieldsetEl.createEl('legend', { cls: 'claudian-a2ui-label' });
    const rowsEl = fieldsetEl.createDiv({ cls: 'claudian-a2ui-list-rows' });
    const actionsEl = fieldsetEl.createDiv({ cls: 'claudian-a2ui-list-actions' });
    const addEl = actionsEl.createEl('button', { cls: 'claudian-a2ui-form-button', attr: { type: 'button' } });
    const rows: ListRow[] = [];
    /** The index a Remove is taking out, set only while the data model still holds that row. */
    let removedAt: number | undefined;

    const focusFirstControl = (el: HTMLElement | undefined): void => {
      el?.querySelector<HTMLElement>('input, textarea, select, button')?.focus();
    };
    const removeAt = (index: number): void => {
      removedAt = index;
      const removed = this.surface.removeRow(componentId, index);
      removedAt = undefined;
      if (!removed) return;
      focusFirstControl(rows[index]?.el);
      if (rows[index] === undefined && !addEl.hidden) addEl.focus();
    };
    const renderRow = (child: TemplateRow, index: number): ListRow => {
      const rowScope = scope.child();
      const el = rowsEl.createDiv({ cls: 'claudian-a2ui-list-row' });
      this.#renderComponent(rowScope, el.createDiv({ cls: 'claudian-a2ui-list-row-body' }), child.id, child.basePath);
      const removeEl = el.createEl('button', {
        cls: 'claudian-a2ui-form-button claudian-a2ui-list-remove',
        text: t('chat.form.list.remove', { row: index + 1 }),
        attr: { type: 'button' },
      });
      removeEl.addEventListener('click', () => removeAt(index));
      return { el, scope: rowScope, removeEl };
    };
    const syncRows = (children: readonly TemplateRow[]): void => {
      const from = removedAt ?? Math.min(rows.length, children.length);
      for (const row of rows.splice(from)) this.#dropRow(scope, row);
      for (let index = from; index < children.length; index++) rows.push(renderRow(children[index], index));
    };

    addEl.addEventListener('click', () => {
      if (!this.surface.addRow(componentId)) return;
      focusFirstControl(rows.at(-1)?.el);
    });

    this.#watch(scope, binder, (props) => {
      this.#setLabel(legendEl, fieldsetEl, props.label, componentId);
      const children = (props.children as readonly TemplateRow[] | undefined) ?? [];
      if (children.length !== rows.length) syncRows(children);
      addEl.setText(asString(props.addLabel) || t('chat.form.list.add'));
      const limits = this.surface.listLimits(componentId);
      addEl.hidden = limits === undefined || rows.length >= limits.max;
      for (const row of rows) row.removeEl.disabled = limits === undefined || rows.length <= limits.min;
    });
  }

  /** Ends a row's scope and removes its elements, releasing what its Markdown rendered. */
  #dropRow(scope: FormScope, row: ListRow): void {
    this.host?.release(row.el);
    scope.drop(row.scope);
    row.el.remove();
  }

  #renderDateTime(scope: FormScope, parentEl: HTMLElement, binder: Binder, componentId: string): void {
    const { fieldEl, id, labelEl } = this.#fieldEl(parentEl);
    const { enableDate, enableTime } = binder.snapshot;
    const type = enableDate && enableTime ? 'datetime-local' : enableTime ? 'time' : 'date';
    const inputEl = fieldEl.createEl('input', { cls: 'claudian-a2ui-input', attr: { id, type, 'aria-describedby': `${id}-error` } });
    inputEl.addEventListener('input', () => write(binder.snapshot, inputEl.value));
    this.#watchField(scope, binder, inputEl, this.#errorsEl(fieldEl, id), (props) => {
      this.#setLabel(labelEl, inputEl, props.label, componentId);
      const value = asString(props.value);
      if (inputEl.value !== value) inputEl.value = value;
    });
  }
}
