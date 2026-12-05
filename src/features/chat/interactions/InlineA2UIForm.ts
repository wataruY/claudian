import {
  type AskFormComponent,
  type AskFormInputComponent,
  type AskFormValue,
  bindingKey,
  isInput,
  type SessionToolAskFormArgs,
  type SessionToolAskFormResult,
} from '@/core/session-tools/askFormSpec';
import { t } from '@/i18n/i18n';

/** The user's in-progress answers, keyed by binding key; owned by the session so drafts survive a re-mount. */
export type AskFormDraft = Map<string, AskFormValue>;

const DEFAULT_SLIDER_MIN = 0;
let fieldSequence = 0;

/** The draft a new form starts from: each bound key's `data` value, else its input's empty value. */
export function createFormDraft(form: SessionToolAskFormArgs): AskFormDraft {
  const draft: AskFormDraft = new Map();
  for (const component of form.components) {
    if (!isInput(component)) continue;
    const key = bindingKey(component.value);
    draft.set(key, form.data?.[key] ?? emptyValue(component));
  }
  return draft;
}

function emptyValue(input: AskFormInputComponent): AskFormValue {
  switch (input.component) {
    case 'CheckBox': return false;
    case 'Slider': return input.min ?? DEFAULT_SLIDER_MIN;
    case 'ChoicePicker': return [];
    default: return '';
  }
}

/** The message for a TextField whose draft does not satisfy its `validationRegexp`, else undefined. */
function textFieldProblem(component: AskFormComponent, draft: AskFormDraft): string | undefined {
  if (component.component !== 'TextField' || component.validationRegexp === undefined) return undefined;
  const value = draft.get(bindingKey(component.value));
  return typeof value === 'string' && new RegExp(component.validationRegexp).test(value) ? undefined : t('chat.form.invalid');
}

/** Renders a decoded A2UI form inline in the chat view; the session owns the draft and the result. */
export class InlineA2UIForm {
  private containerEl: HTMLElement | null;
  private rootEl: HTMLElement | null = null;
  private readonly byId: ReadonlyMap<string, AskFormComponent>;
  /** Validated fields by component id, with the element that shows their problem. */
  private readonly validated = new Map<string, { inputEl: HTMLElement; messageEl: HTMLElement }>();
  private readonly invalid = new Set<string>();
  private readonly boundKeyDown: (event: KeyboardEvent) => void;

  constructor(
    containerEl: HTMLElement,
    private readonly form: SessionToolAskFormArgs,
    private readonly draft: AskFormDraft,
    private readonly onDone: (result: SessionToolAskFormResult) => void,
  ) {
    this.containerEl = containerEl;
    this.byId = new Map(form.components.map(component => [component.id, component]));
    this.boundKeyDown = event => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      this.#cancel();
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
    const bodyEl = rootEl.createDiv({ cls: 'claudian-a2ui-form-body' });
    this.#renderComponent(bodyEl, 'root');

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

  /** Drops only this view; the draft and the pending request stay with the session. */
  disposePresentation(): void {
    this.rootEl?.removeEventListener('keydown', this.boundKeyDown);
    this.rootEl?.remove();
    this.rootEl = null;
    this.containerEl = null;
    this.invalid.clear();
    this.validated.clear();
  }

  #cancel(): void {
    this.onDone({ status: 'cancelled' });
  }

  #submit(): void {
    this.#markInvalidFields();
    const [first] = this.invalid;
    if (first !== undefined) {
      this.validated.get(first)?.inputEl.focus();
      return;
    }
    const values: Record<string, AskFormValue> = {};
    for (const [key, value] of this.draft) values[key] = typeof value === 'object' ? Array.from(value) : value;
    this.onDone({ status: 'submitted', values });
  }

  #markInvalidFields(): void {
    for (const id of this.invalid) this.#clearProblem(id);
    for (const component of this.form.components) {
      const problem = textFieldProblem(component, this.draft);
      const field = this.validated.get(component.id);
      if (!problem || !field) continue;
      field.inputEl.setAttribute('aria-invalid', 'true');
      field.messageEl.setText(problem);
      this.invalid.add(component.id);
    }
  }

  #clearProblem(id: string): void {
    const field = this.validated.get(id);
    field?.inputEl.removeAttribute('aria-invalid');
    field?.messageEl.setText('');
    this.invalid.delete(id);
  }

  #renderComponent(parentEl: HTMLElement, id: string): void {
    const component = this.byId.get(id);
    if (!component) return;
    switch (component.component) {
      case 'Column':
      case 'Row': {
        const el = parentEl.createDiv({ cls: `claudian-a2ui-${component.component.toLowerCase()}` });
        if (component.justify) el.dataset.justify = component.justify;
        if (component.align) el.dataset.align = component.align;
        for (const child of component.children) this.#renderComponent(el, child);
        return;
      }
      case 'Card':
        this.#renderComponent(parentEl.createDiv({ cls: 'claudian-a2ui-card' }), component.child);
        return;
      case 'Divider':
        parentEl.createEl('hr', { cls: `claudian-a2ui-divider is-${component.axis ?? 'horizontal'}` });
        return;
      case 'Text': {
        const tag = component.variant && /^h[1-5]$/.test(component.variant) ? component.variant as 'h1' : 'div';
        parentEl.createEl(tag, { cls: `claudian-a2ui-text is-${component.variant ?? 'body'}`, text: component.text });
        return;
      }
      case 'TextField': return this.#renderTextField(parentEl, component);
      case 'CheckBox': return this.#renderCheckBox(parentEl, component);
      case 'ChoicePicker': return this.#renderChoicePicker(parentEl, component);
      case 'Slider': return this.#renderSlider(parentEl, component);
      case 'DateTimeInput': return this.#renderDateTime(parentEl, component);
    }
  }

  #fieldEl(parentEl: HTMLElement, label: string | undefined): { fieldEl: HTMLElement; id: string } {
    const id = `claudian-a2ui-${fieldSequence++}`;
    const fieldEl = parentEl.createDiv({ cls: 'claudian-a2ui-field' });
    if (label) fieldEl.createEl('label', { cls: 'claudian-a2ui-label', text: label, attr: { for: id } });
    return { fieldEl, id };
  }

  #renderTextField(parentEl: HTMLElement, component: Extract<AskFormComponent, { component: 'TextField' }>): void {
    const { fieldEl, id } = this.#fieldEl(parentEl, component.label);
    const key = bindingKey(component.value);
    const errorId = `${id}-error`;
    const common = { id, 'aria-describedby': errorId };
    const current = String(this.draft.get(key) ?? '');
    let inputEl: HTMLInputElement | HTMLTextAreaElement;
    if (component.variant === 'longText') {
      inputEl = fieldEl.createEl('textarea', { cls: 'claudian-a2ui-input', attr: { ...common, rows: '4' } });
    } else {
      const type = component.variant === 'number' ? 'number' : component.variant === 'obscured' ? 'password' : 'text';
      inputEl = fieldEl.createEl('input', { cls: 'claudian-a2ui-input', attr: { ...common, type } });
    }
    inputEl.value = current;
    inputEl.addEventListener('input', () => {
      this.draft.set(key, inputEl.value);
      if (this.invalid.has(component.id)) this.#clearProblem(component.id);
    });
    const messageEl = fieldEl.createDiv({ cls: 'claudian-a2ui-error', attr: { id: errorId, role: 'alert' } });
    this.validated.set(component.id, { inputEl, messageEl });
  }

  #renderCheckBox(parentEl: HTMLElement, component: Extract<AskFormComponent, { component: 'CheckBox' }>): void {
    const key = bindingKey(component.value);
    const labelEl = parentEl.createEl('label', { cls: 'claudian-a2ui-field claudian-a2ui-check' });
    const inputEl = labelEl.createEl('input', { attr: { type: 'checkbox' } });
    inputEl.checked = this.draft.get(key) === true;
    labelEl.createSpan({ text: component.label });
    inputEl.addEventListener('change', () => this.draft.set(key, inputEl.checked));
  }

  #renderChoicePicker(parentEl: HTMLElement, component: Extract<AskFormComponent, { component: 'ChoicePicker' }>): void {
    const key = bindingKey(component.value);
    const multiple = component.variant === 'multipleSelection';
    const chips = component.displayStyle === 'chips';
    const groupName = `claudian-a2ui-${fieldSequence++}`;
    const fieldsetEl = parentEl.createEl('fieldset', { cls: 'claudian-a2ui-field claudian-a2ui-choices' });
    fieldsetEl.setAttribute('aria-label', component.label ?? component.id);
    if (component.label) fieldsetEl.createEl('legend', { cls: 'claudian-a2ui-label', text: component.label });
    const selected = () => new Set(this.draft.get(key) as readonly string[]);
    const store = (set: Set<string>) => {
      // Keep the options' own order so the result does not depend on click order.
      this.draft.set(key, component.options.map(option => option.value).filter(value => set.has(value)));
    };
    const optionsEl = fieldsetEl.createDiv({ cls: chips ? 'claudian-a2ui-chips' : 'claudian-a2ui-options' });

    if (chips) {
      const buttons: { value: string; el: HTMLButtonElement }[] = [];
      const sync = () => {
        const current = selected();
        for (const { value, el } of buttons) el.setAttribute('aria-pressed', String(current.has(value)));
      };
      for (const option of component.options) {
        const el = optionsEl.createEl('button', { cls: 'claudian-a2ui-chip', text: option.label, attr: { type: 'button' } });
        buttons.push({ value: option.value, el });
        el.addEventListener('click', () => {
          const current = selected();
          if (multiple) {
            if (!current.delete(option.value)) current.add(option.value);
          } else {
            current.clear();
            current.add(option.value);
          }
          store(current);
          sync();
        });
      }
      sync();
      return;
    }

    for (const option of component.options) {
      const labelEl = optionsEl.createEl('label', { cls: 'claudian-a2ui-check' });
      const inputEl = labelEl.createEl('input', { attr: { type: multiple ? 'checkbox' : 'radio', name: groupName, value: option.value } });
      inputEl.checked = selected().has(option.value);
      labelEl.createSpan({ text: option.label });
      inputEl.addEventListener('change', () => {
        const current = multiple ? selected() : new Set<string>();
        if (inputEl.checked) current.add(option.value);
        else current.delete(option.value);
        store(current);
      });
    }
  }

  #renderSlider(parentEl: HTMLElement, component: Extract<AskFormComponent, { component: 'Slider' }>): void {
    const { fieldEl, id } = this.#fieldEl(parentEl, component.label);
    const key = bindingKey(component.value);
    const rowEl = fieldEl.createDiv({ cls: 'claudian-a2ui-slider' });
    const inputEl = rowEl.createEl('input', {
      cls: 'claudian-a2ui-input',
      attr: {
        id, type: 'range', 'aria-label': component.label ?? component.id,
        min: String(component.min ?? DEFAULT_SLIDER_MIN), max: String(component.max),
      },
    });
    const outputEl = rowEl.createEl('output', { cls: 'claudian-a2ui-slider-value', attr: { for: id } });
    const current = this.draft.get(key);
    inputEl.value = String(current);
    outputEl.setText(inputEl.value);
    inputEl.addEventListener('input', () => {
      this.draft.set(key, Number(inputEl.value));
      outputEl.setText(inputEl.value);
    });
  }

  #renderDateTime(parentEl: HTMLElement, component: Extract<AskFormComponent, { component: 'DateTimeInput' }>): void {
    const { fieldEl, id } = this.#fieldEl(parentEl, component.label);
    const key = bindingKey(component.value);
    const type = component.enableDate && component.enableTime ? 'datetime-local' : component.enableTime ? 'time' : 'date';
    const inputEl = fieldEl.createEl('input', {
      cls: 'claudian-a2ui-input',
      attr: { id, type, ...(component.label ? {} : { 'aria-label': component.id }) },
    });
    inputEl.value = String(this.draft.get(key) ?? '');
    inputEl.addEventListener('input', () => this.draft.set(key, inputEl.value));
  }
}
