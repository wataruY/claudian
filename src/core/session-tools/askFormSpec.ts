/**
 * Pure decoding for the `claudian_ask_user_form` tool: a flat list of A2UI v0.9 basic-catalog
 * components (names and props copied from the catalog) with one-segment data bindings.
 * Errors are model-facing so the model can correct the form and retry.
 */

export type AskFormValue = string | number | boolean | readonly string[];

export interface AskFormBinding {
  readonly path: `/${string}`;
}

export type AskFormJustify = 'start' | 'center' | 'end' | 'spaceBetween' | 'spaceAround' | 'spaceEvenly' | 'stretch';
export type AskFormAlign = 'start' | 'center' | 'end' | 'stretch';
export type AskFormTextVariant = 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'caption' | 'body';

export interface AskFormOption {
  readonly label: string;
  readonly value: string;
}

export type AskFormComponent = { readonly id: string } & (
  | { readonly component: 'Column' | 'Row'; readonly children: readonly string[]; readonly justify?: AskFormJustify; readonly align?: AskFormAlign }
  | { readonly component: 'Card'; readonly child: string }
  | { readonly component: 'Divider'; readonly axis?: 'horizontal' | 'vertical' }
  | { readonly component: 'Text'; readonly text: string; readonly variant?: AskFormTextVariant }
  | {
    readonly component: 'TextField'; readonly label: string; readonly value: AskFormBinding;
    readonly variant?: 'longText' | 'number' | 'shortText' | 'obscured'; readonly validationRegexp?: string;
  }
  | { readonly component: 'CheckBox'; readonly label: string; readonly value: AskFormBinding }
  | {
    readonly component: 'ChoicePicker'; readonly label?: string; readonly options: readonly AskFormOption[];
    readonly value: AskFormBinding; readonly variant?: 'multipleSelection' | 'mutuallyExclusive';
    readonly displayStyle?: 'checkbox' | 'chips';
  }
  | { readonly component: 'Slider'; readonly label?: string; readonly min?: number; readonly max: number; readonly value: AskFormBinding }
  | {
    readonly component: 'DateTimeInput'; readonly label?: string; readonly value: AskFormBinding;
    readonly enableDate?: boolean; readonly enableTime?: boolean;
  }
);

export type AskFormInputComponent = Extract<AskFormComponent, { readonly value: AskFormBinding }>;

export interface SessionToolAskFormArgs {
  readonly title?: string;
  /** Flat list; exactly one component has id "root". */
  readonly components: readonly AskFormComponent[];
  /** Initial data model, top-level keys only. */
  readonly data?: Readonly<Record<string, AskFormValue>>;
}

export type SessionToolAskFormResult =
  | { readonly status: 'submitted'; readonly values: Readonly<Record<string, AskFormValue>> }
  | { readonly status: 'cancelled' };

export type AskFormDecodeResult =
  | { readonly ok: true; readonly args: SessionToolAskFormArgs }
  | { readonly ok: false; readonly error: string };

export const ASK_FORM_MAX_COMPONENTS = 60;
export const ASK_FORM_ROOT_ID = 'root';

const JUSTIFY = ['start', 'center', 'end', 'spaceBetween', 'spaceAround', 'spaceEvenly', 'stretch'] as const;
const ALIGN = ['start', 'center', 'end', 'stretch'] as const;
const TEXT_VARIANTS = ['h1', 'h2', 'h3', 'h4', 'h5', 'caption', 'body'] as const;
const BINDING_PATH = /^\/[A-Za-z0-9_-]+$/;

type PropKind = 'string' | 'number' | 'boolean' | 'stringList' | 'binding' | 'options' | readonly string[];

interface PropRule {
  readonly kind: PropKind;
  readonly required?: true;
}

const required = (kind: PropKind): PropRule => ({ kind, required: true });
const optional = (kind: PropKind): PropRule => ({ kind });

const COMPONENT_RULES: Readonly<Record<string, Readonly<Record<string, PropRule>>>> = {
  Column: { children: required('stringList'), justify: optional(JUSTIFY), align: optional(ALIGN) },
  Row: { children: required('stringList'), justify: optional(JUSTIFY), align: optional(ALIGN) },
  Card: { child: required('string') },
  Divider: { axis: optional(['horizontal', 'vertical']) },
  Text: { text: required('string'), variant: optional(TEXT_VARIANTS) },
  TextField: {
    label: required('string'),
    value: required('binding'),
    variant: optional(['longText', 'number', 'shortText', 'obscured']),
    validationRegexp: optional('string'),
  },
  CheckBox: { label: required('string'), value: required('binding') },
  ChoicePicker: {
    label: optional('string'),
    options: required('options'),
    value: required('binding'),
    variant: optional(['multipleSelection', 'mutuallyExclusive']),
    displayStyle: optional(['checkbox', 'chips']),
  },
  Slider: { label: optional('string'), min: optional('number'), max: required('number'), value: required('binding') },
  DateTimeInput: {
    label: optional('string'),
    value: required('binding'),
    enableDate: optional('boolean'),
    enableTime: optional('boolean'),
  },
};

const ARG_KEYS = ['title', 'components', 'data'] as const;

export function decodeAskFormArgs(record: Record<string, unknown>): AskFormDecodeResult {
  const unexpected = Object.keys(record).find(key => !(ARG_KEYS as readonly string[]).includes(key));
  if (unexpected !== undefined) return fail(`Unexpected argument "${unexpected}".`);

  const title = record.title ?? undefined;
  if (title !== undefined && (typeof title !== 'string' || title.trim() === '')) {
    return fail('"title" must be a non-empty string.');
  }
  if (!Array.isArray(record.components)) return fail('"components" must be an array of components.');
  if (record.components.length > ASK_FORM_MAX_COMPONENTS) {
    return fail(`"components" may hold at most ${ASK_FORM_MAX_COMPONENTS} components.`);
  }

  const components: AskFormComponent[] = [];
  const ids = new Set<string>();
  for (const [index, raw] of record.components.entries()) {
    const decoded = decodeComponent(raw, index);
    if (typeof decoded === 'string') return fail(decoded);
    if (ids.has(decoded.id)) return fail(`Duplicate id "${decoded.id}"; ids must be unique.`);
    ids.add(decoded.id);
    components.push(decoded);
  }

  const structureError = checkStructure(components, ids);
  if (structureError) return fail(structureError);

  const inputs = components.filter(isInput);
  if (inputs.length === 0) return fail('The form needs at least one input component (TextField, CheckBox, ChoicePicker, Slider or DateTimeInput).');

  const byPath = new Map<string, AskFormInputComponent>();
  for (const input of inputs) {
    const { path } = input.value;
    const other = byPath.get(path);
    if (other) return fail(`Binding path "${path}" is bound by more than one input ("${other.id}" and "${input.id}"); give each input its own key.`);
    byPath.set(path, input);
  }

  const regexpError = components.map(regexpProblem).find(Boolean);
  if (regexpError) return fail(regexpError);

  const data = decodeData(record.data ?? undefined, byPath);
  if (typeof data === 'string') return fail(data);

  return { ok: true, args: {
    ...(title !== undefined ? { title } : {}),
    components,
    ...(data ? { data } : {}),
  } };
}

/** The data key an input is bound to. */
export function bindingKey(binding: AskFormBinding): string {
  return binding.path.slice(1);
}

export function isInput(component: AskFormComponent): component is AskFormInputComponent {
  return 'value' in component;
}

function fail(error: string): { readonly ok: false; readonly error: string } {
  return { ok: false, error };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A component, or the error message for why it is not one. */
function decodeComponent(raw: unknown, index: number): AskFormComponent | string {
  if (!isRecord(raw)) return `components[${index}] must be an object.`;
  const { id, component } = raw;
  if (typeof id !== 'string' || id.trim() === '') return `components[${index}] needs a non-empty string "id".`;
  const label = `Component "${id}"`;
  if (typeof component !== 'string' || !Object.hasOwn(COMPONENT_RULES, component)) {
    const supported = Object.keys(COMPONENT_RULES).join(', ');
    return `${label}: unknown component ${JSON.stringify(component)}; use one of ${supported}.`;
  }
  const rules = COMPONENT_RULES[component];
  const out: Record<string, unknown> = { id, component };
  for (const key of Object.keys(raw)) {
    if (key === 'id' || key === 'component') continue;
    if (!Object.hasOwn(rules, key)) return `${label} (${component}): unknown property "${key}".`;
  }
  for (const [key, rule] of Object.entries(rules)) {
    // Null is accepted as omitted: some native harnesses send null for absent optionals.
    const value = raw[key] ?? undefined;
    if (value === undefined) {
      if (rule.required) return `${label} (${component}): "${key}" is required.`;
      continue;
    }
    const problem = propProblem(value, rule.kind);
    if (problem) return `${label} (${component}): "${key}" ${problem}.`;
    out[key] = value;
  }
  return out as unknown as AskFormComponent;
}

function propProblem(value: unknown, kind: PropKind): string | undefined {
  if (Array.isArray(kind)) {
    return typeof value === 'string' && kind.includes(value) ? undefined : `must be one of ${kind.join(', ')}`;
  }
  switch (kind) {
    case 'string': return typeof value === 'string' ? undefined : 'must be a string';
    case 'number': return typeof value === 'number' && Number.isFinite(value) ? undefined : 'must be a number';
    case 'boolean': return typeof value === 'boolean' ? undefined : 'must be a boolean';
    case 'stringList':
      return Array.isArray(value) && value.every(item => typeof item === 'string')
        ? undefined : 'must be an array of component ids';
    case 'binding':
      if (!isRecord(value) || typeof value.path !== 'string' || !BINDING_PATH.test(value.path)
        || Object.keys(value).length !== 1) {
        return 'must be a binding path like {"path":"/key"} where key uses letters, digits, "_" or "-" (one segment only)';
      }
      return undefined;
    case 'options':
      return Array.isArray(value) && value.length > 0 && value.every(isOption)
        ? undefined : 'must be a non-empty array of {label, value} string pairs';
    default: return undefined;
  }
}

function isOption(value: unknown): boolean {
  return isRecord(value) && Object.keys(value).length === 2
    && typeof value.label === 'string' && typeof value.value === 'string';
}

function childIds(component: AskFormComponent): readonly string[] {
  if (component.component === 'Column' || component.component === 'Row') return component.children;
  if (component.component === 'Card') return [component.child];
  return [];
}

function checkStructure(components: readonly AskFormComponent[], ids: ReadonlySet<string>): string | undefined {
  if (!ids.has(ASK_FORM_ROOT_ID)) return `Exactly one component must have id "${ASK_FORM_ROOT_ID}".`;
  const byId = new Map(components.map(component => [component.id, component]));
  for (const component of components) {
    for (const child of childIds(component)) {
      if (!byId.has(child)) return `Component "${component.id}" refers to "${child}", which is not in "components".`;
    }
  }
  const visiting = new Set<string>();
  const reached = new Set<string>();
  const visit = (id: string): string | undefined => {
    if (visiting.has(id)) return `Component "${id}" is part of a cycle; the layout must be a tree.`;
    if (reached.has(id)) return `Component "${id}" is used as a child more than once; each component may appear once.`;
    reached.add(id);
    visiting.add(id);
    for (const child of childIds(byId.get(id)!)) {
      const problem = visit(child);
      if (problem) return problem;
    }
    visiting.delete(id);
    return undefined;
  };
  const problem = visit(ASK_FORM_ROOT_ID);
  if (problem) return problem;
  const orphan = components.find(component => !reached.has(component.id));
  return orphan ? `Component "${orphan.id}" is not reachable from "${ASK_FORM_ROOT_ID}"; add it to a parent's children or remove it.` : undefined;
}

function regexpProblem(component: AskFormComponent): string | undefined {
  if (component.component !== 'TextField' || component.validationRegexp === undefined) return undefined;
  try {
    new RegExp(component.validationRegexp);
    return undefined;
  } catch {
    return `Component "${component.id}": "validationRegexp" is not a valid regular expression.`;
  }
}

function expectedDataType(input: AskFormInputComponent): string {
  switch (input.component) {
    case 'CheckBox': return 'boolean';
    case 'Slider': return 'number';
    case 'ChoicePicker': return 'array of strings';
    default: return 'string';
  }
}

function dataMatches(input: AskFormInputComponent, value: unknown): boolean {
  switch (input.component) {
    case 'CheckBox': return typeof value === 'boolean';
    case 'Slider': return typeof value === 'number' && Number.isFinite(value);
    case 'ChoicePicker': return Array.isArray(value) && value.every(item => typeof item === 'string');
    default: return typeof value === 'string';
  }
}

function decodeData(
  raw: unknown,
  byPath: ReadonlyMap<string, AskFormInputComponent>,
): Record<string, AskFormValue> | undefined | string {
  if (raw === undefined) return undefined;
  if (!isRecord(raw)) return '"data" must be an object of top-level keys to initial values.';
  for (const [key, value] of Object.entries(raw)) {
    const input = byPath.get(`/${key}`);
    if (!input) return `"data" key "${key}" is not bound by any input.`;
    if (!dataMatches(input, value)) {
      return `"data" key "${key}" must be a ${expectedDataType(input)} to match ${input.component} "${input.id}".`;
    }
  }
  return raw as Record<string, AskFormValue>;
}
