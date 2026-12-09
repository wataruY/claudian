/**
 * What a continuation may change in an open form: suggestions, ChoicePicker option flags and
 * descriptions, Explained descriptions and Text. The table below is the whole rule. A continuation
 * that asks for anything else (a value, data, checks, a variant, an option added or removed, a
 * component added or removed) is refused in one numbered report, and a change that passes is
 * merged into the stored form and checked the way a new form is.
 */
import { isRecord } from './askFormLists';
import { decodeAskFormArgs, formatProblems, type SessionToolAskFormArgs } from './askFormSpec';

/** `replace` swaps the prop's value; `options` merges per option, keyed by the option's value. */
type Merge = 'replace' | 'options';

const UPDATABLE: Readonly<Record<string, Readonly<Record<string, Merge>>>> = {
  TextField: { suggestions: 'replace' },
  TagPicker: { suggestions: 'replace' },
  NotePicker: { suggestions: 'replace' },
  ChoicePicker: { options: 'options' },
  Explained: { description: 'replace' },
  Text: { text: 'replace' },
};

/** The keys of a ChoicePicker option entry that a continuation may give; `value` names the option. */
const OPTION_CHANGE_KEYS = ['suggested', 'description'];

/** The arguments a continuation takes next to `formId`. */
const CONTINUATION_KEYS = ['update', 'reply'];

const UPDATABLE_SUMMARY = 'Only TextField, TagPicker and NotePicker (suggestions), ChoicePicker (options), Explained (description) and Text (text) can.';

export type AskFormContinuationResult =
  | { readonly ok: true; readonly args: SessionToolAskFormArgs; readonly reply?: string }
  | { readonly ok: false; readonly error: string };

/**
 * The open form with a continuation applied. `form` is the stored form, `input` the continuation's
 * arguments without `formId`, and `values` the person's current answers, which become the data of
 * the rebuilt form so nothing they typed or chose is lost. Null counts as omitted.
 */
export function applyAskFormContinuation(
  form: SessionToolAskFormArgs,
  input: Readonly<Record<string, unknown>>,
  values: Readonly<Record<string, unknown>>,
): AskFormContinuationResult {
  const updates = new UpdateReader(form, input).read();
  if (updates.problems.length > 0) return fail(formatProblems(updates.problems, 'continuation'));

  const components = form.components.map(component => {
    const plan = updates.plans.get(component.id);
    return plan === undefined ? component : { ...component, ...mergedProps(component, plan) };
  });
  const decoded = decodeAskFormArgs({
    ...(form.title !== undefined ? { title: form.title } : {}),
    components,
    data: values,
    ...(form.allowRequests !== undefined ? { allowRequests: form.allowRequests } : {}),
  });
  if (!decoded.ok) return decoded;
  const reply = typeof input.reply === 'string' && input.reply !== '' ? input.reply : undefined;
  return { ok: true, args: decoded.args, ...(reply !== undefined ? { reply } : {}) };
}

/** Reads one continuation and collects every problem with it, in document order. */
class UpdateReader {
  readonly problems: string[] = [];
  /** Each updated component's validated entry, by component id. */
  readonly plans = new Map<string, Readonly<Record<string, unknown>>>();
  private readonly stored: ReadonlyMap<string, Readonly<Record<string, unknown>>>;
  private readonly firstEntry = new Map<string, number>();

  constructor(form: SessionToolAskFormArgs, private readonly input: Readonly<Record<string, unknown>>) {
    this.stored = new Map(form.components.map(component => [component.id, component]));
  }

  read(): this {
    for (const key of Object.keys(this.input)) {
      if (this.input[key] === null || CONTINUATION_KEYS.includes(key)) continue;
      this.problems.push(`Unexpected argument "${key}". A continuation takes only "formId", "update" and "reply"; to start a new form, call without formId.`);
    }
    const { reply } = this.input;
    if (reply !== undefined && reply !== null && typeof reply !== 'string') this.problems.push('"reply" must be Markdown text.');
    const updates = this.input.update ?? undefined;
    if (updates === undefined) return this;
    if (!Array.isArray(updates)) {
      this.problems.push('"update" must be an array of {"id": ..., ...} entries.');
      return this;
    }
    updates.forEach((entry: unknown, index: number) => this.#entry(entry, index));
    return this;
  }

  #entry(entry: unknown, index: number): void {
    const where = `update[${index}]`;
    if (!isRecord(entry)) {
      this.problems.push(`${where} must be an object such as {"id": "name", "suggestions": [...]}.`);
      return;
    }
    if (typeof entry.id !== 'string' || entry.id === '') {
      this.problems.push(`${where} has no string "id".`);
      return;
    }
    const { id } = entry;
    const component = this.stored.get(id);
    if (component === undefined) {
      this.problems.push(`${where} names "${id}", which no component of the form has. Continuations change existing components only; to add or remove one, call without formId.`);
      return;
    }
    const first = this.firstEntry.get(id);
    if (first !== undefined) {
      this.problems.push(`${where} repeats id "${id}" from update[${first}]; give each component one entry.`);
      return;
    }
    this.firstEntry.set(id, index);
    const type = String(component.component);
    const props = Object.hasOwn(UPDATABLE, type) ? UPDATABLE[type] : undefined;
    if (props === undefined) {
      this.problems.push(`${where} (id "${id}", ${type}) cannot be updated. ${UPDATABLE_SUMMARY}`);
      return;
    }
    const accepts = Object.keys(props).map(prop => `"${prop}"`).join(', ');
    let valid = true;
    for (const key of Object.keys(entry)) {
      if (key === 'id') continue;
      if (!Object.hasOwn(props, key)) {
        valid = false;
        this.problems.push(`${where} (id "${id}", ${type}) cannot change "${key}"; it accepts only ${accepts}.`);
      } else if (props[key] === 'options') {
        valid = this.#options(where, id, component, entry[key]) && valid;
      }
    }
    if (valid) this.plans.set(id, entry);
  }

  /** Each option names one existing option by value and may change only its flags and description. */
  #options(where: string, id: string, component: Readonly<Record<string, unknown>>, options: unknown): boolean {
    const stored = Array.isArray(component.options) ? component.options as { value: unknown }[] : [];
    if (!Array.isArray(options)) {
      this.problems.push(`${where} (id "${id}") has "options" that is not an array of options.`);
      return false;
    }
    const seen = new Set<string>();
    let valid = true;
    options.forEach((option: unknown, position: number) => {
      const at = `${where} (id "${id}") option ${position}`;
      if (!isRecord(option)) {
        this.problems.push(`${at} must be an object such as {"value": "prod", "suggested": true}.`);
        valid = false;
        return;
      }
      if (typeof option.value !== 'string') {
        this.problems.push(`${at} has no string "value" naming an option of the picker.`);
        valid = false;
        return;
      }
      const { value } = option;
      if (!stored.some(candidate => candidate.value === value)) {
        this.problems.push(`${at} names "${value}", which is not an option of the picker. Options cannot be added or removed.`);
        valid = false;
        return;
      }
      if (seen.has(value)) {
        this.problems.push(`${where} (id "${id}") option "${value}" is listed twice.`);
        valid = false;
        return;
      }
      seen.add(value);
      for (const key of Object.keys(option)) {
        if (key === 'value' || OPTION_CHANGE_KEYS.includes(key)) continue;
        this.problems.push(`${at} cannot change "${key}"; only "suggested" and "description" can change, and "value" picks the option.`);
        valid = false;
      }
      if (option.suggested !== undefined && typeof option.suggested !== 'boolean') {
        this.problems.push(`${at} has "suggested" that is not true or false.`);
        valid = false;
      }
      if (option.description !== undefined && typeof option.description !== 'string') {
        this.problems.push(`${at} has "description" that is not a string.`);
        valid = false;
      }
    });
    return valid;
  }
}

/** The props a validated entry sets on a stored component, with each option merged into its stored option. */
function mergedProps(component: Readonly<Record<string, unknown>>, entry: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const props = UPDATABLE[String(component.component)];
  const patch: Record<string, unknown> = {};
  for (const key of Object.keys(entry)) {
    if (key === 'id') continue;
    if (props[key] === 'options') patch[key] = mergeOptions(component.options, entry[key]);
    else patch[key] = entry[key];
  }
  return patch;
}

function mergeOptions(stored: unknown, changes: unknown): unknown[] {
  const storedOptions = Array.isArray(stored) ? stored as Record<string, unknown>[] : [];
  const changed = changes as { value: unknown }[];
  return storedOptions.map(option => {
    const change = changed.find(candidate => candidate.value === option.value);
    if (change === undefined) return option;
    const { value: _value, ...flags } = change;
    return { ...option, ...flags };
  });
}

function fail(error: string): { readonly ok: false; readonly error: string } {
  return { ok: false, error };
}
