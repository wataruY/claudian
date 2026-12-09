/**
 * The `claudian_ask_user_form` tool contract: a flat list of A2UI v0.9 basic-catalog components
 * with an optional initial data model. This module decodes the envelope, gives ChoicePicker options
 * their label as value, and reports every problem in the component list in one message, so one
 * retry fixes them all. `@a2ui/web_core` builds the surface and runs the remaining checks (see
 * `AskFormSurface.ts`). Errors are model-facing so the model can correct the form and retry.
 */
import { getAskFormCatalog, LIST_MAX_ROWS } from './askFormCatalog';
import { childIds, isRecord, LIST_COMPONENT, listTemplateId, subtreeIds, valueAt } from './askFormLists';
import { type CheckedComponent, componentPropertyProblems, createAskFormSurface, heldValues, notePickerDataProblems, numberFieldDataProblems, unsupportedProblems } from './AskFormSurface';

export type AskFormComponent = { readonly id: string; readonly component: string } & Readonly<Record<string, unknown>>;

export interface SessionToolAskFormArgs {
  readonly title?: string;
  /** Flat list; exactly one component has id "root". */
  readonly components: readonly AskFormComponent[];
  /** Initial data model; nested objects are addressed by JSON Pointer bindings such as "/user/name". */
  readonly data?: Readonly<Record<string, unknown>>;
  /** Whether the user may ask the agent from the open form; the form then answers with `request`. */
  readonly allowRequests?: boolean;
}

export type SessionToolAskFormResult =
  | { readonly status: 'submitted'; readonly values: Readonly<Record<string, unknown>> }
  | { readonly status: 'cancelled' }
  /** The user asked the agent; the form stays open and waits for a continuation call with `formId`. */
  | { readonly status: 'request'; readonly formId: string; readonly request: string; readonly values: Readonly<Record<string, unknown>> };

/**
 * A call that continues an open form by its `formId`, with no components. `input` holds every other
 * argument; it is checked against the open form, not here, so one report can name all its problems.
 */
export interface SessionToolAskFormContinuation {
  readonly formId: string;
  readonly input: Readonly<Record<string, unknown>>;
}

export type SessionToolAskFormCall = SessionToolAskFormArgs | SessionToolAskFormContinuation;

export type AskFormDecodeResult =
  | { readonly ok: true; readonly args: SessionToolAskFormArgs }
  | { readonly ok: false; readonly error: string };

export type AskFormCallDecodeResult =
  | { readonly ok: true; readonly call: SessionToolAskFormCall }
  | { readonly ok: false; readonly error: string };

export const ASK_FORM_MAX_COMPONENTS = 60;

const ARG_KEYS = ['title', 'components', 'data', 'allowRequests'] as const;

/** Keys only a continuation takes; a new form drops them when a harness sends them as null. */
const CONTINUATION_KEYS: readonly string[] = ['formId', 'update', 'reply'];

/**
 * A new form when `formId` is absent, a continuation otherwise. Null counts as absent, so a harness
 * that sends null for every optional key gets the same decoding as one that omits them.
 */
export function decodeAskFormCall(record: Record<string, unknown>): AskFormCallDecodeResult {
  const formId = record.formId ?? undefined;
  if (formId !== undefined) {
    if (typeof formId !== 'string' || formId.trim() === '') return fail('"formId" must be a non-empty string.');
    return { ok: true, call: { formId, input: Object.fromEntries(Object.entries(record).filter(([key]) => key !== 'formId')) } };
  }
  const newForm = Object.fromEntries(Object.entries(record).filter(([key, value]) => value !== null || !CONTINUATION_KEYS.includes(key)));
  const decoded = decodeAskFormArgs(newForm);
  return decoded.ok ? { ok: true, call: decoded.args } : decoded;
}

export function decodeAskFormArgs(record: Record<string, unknown>): AskFormDecodeResult {
  const unexpected = Object.keys(record).find(key => !(ARG_KEYS as readonly string[]).includes(key));
  if (unexpected !== undefined) return fail(`Unexpected argument "${unexpected}".`);

  // Null is accepted as omitted: some native harnesses send null for absent optionals.
  const title = record.title ?? undefined;
  if (title !== undefined && (typeof title !== 'string' || title.trim() === '')) {
    return fail('"title" must be a non-empty string.');
  }
  const allowRequests = record.allowRequests ?? undefined;
  if (allowRequests !== undefined && typeof allowRequests !== 'boolean') {
    return fail('"allowRequests" must be a boolean.');
  }
  const { components: rawComponents } = record;
  if (!Array.isArray(rawComponents)) return fail('"components" must be an array of components.');
  if (rawComponents.length > ASK_FORM_MAX_COMPONENTS) {
    return fail(`"components" may hold at most ${ASK_FORM_MAX_COMPONENTS} components.`);
  }
  const components = withOptionValues(rawComponents);
  const data = record.data ?? undefined;
  const checked = checkedComponents(components);
  const problems = [
    ...structuralProblems(components),
    ...componentPropertyProblems(checked),
    ...unsupportedProblems(checked),
    ...(data === undefined || isRecord(data) ? [] : ['"data" must be an object of initial values.']),
    ...(isRecord(data) ? listDataProblems(components, data) : []),
    ...(isRecord(data) ? notePickerDataProblems(checked, data) : []),
    ...(isRecord(data) ? numberFieldDataProblems(heldValues(checked, data)) : []),
  ];
  if (problems.length > 0) return fail(formatProblems(problems));

  const args: SessionToolAskFormArgs = {
    ...(title !== undefined ? { title } : {}),
    components: components as AskFormComponent[],
    ...(data !== undefined ? { data: data as Record<string, unknown> } : {}),
    ...(allowRequests !== undefined ? { allowRequests } : {}),
  };
  const surface = createAskFormSurface(args);
  if (!surface.ok) return fail(surface.error);
  surface.form.dispose();
  return { ok: true, args };
}

/** A ChoicePicker option that names no `value` takes its `label` as the value. */
function withOptionValues(components: readonly unknown[]): unknown[] {
  return components.map(item => {
    if (!isRecord(item) || item.component !== 'ChoicePicker' || !Array.isArray(item.options)) return item;
    const options = item.options.map((option: unknown) => (
      isRecord(option) && option.value === undefined && typeof option.label === 'string'
        ? { ...option, value: option.label }
        : option
    ));
    return { ...item, options };
  });
}

/** The components whose type the catalog knows: the ones web_core can check and the renderer can use. */
function checkedComponents(components: readonly unknown[]): CheckedComponent[] {
  return components.flatMap((item, index) => (
    isRecord(item) && isKnownType(item) ? [{ name: checkName({ index, item }), component: item }] : []
  ));
}

interface Entry {
  readonly index: number;
  readonly item: Record<string, unknown>;
}

type StructuralCheck = (entries: readonly Entry[]) => string[];

/** Each check returns every instance it finds, so a form with several mistakes reports them together. */
const STRUCTURAL_CHECKS: readonly StructuralCheck[] = [
  missingTypeKeys,
  unknownTypes,
  missingIds,
  optionsWithoutValue,
  duplicateIds,
  undefinedChildren,
  sharedChildren,
  missingRoot,
  listProblems,
];

function structuralProblems(components: readonly unknown[]): string[] {
  const entries: Entry[] = [];
  const problems: string[] = [];
  components.forEach((item, index) => {
    if (isRecord(item)) entries.push({ index, item });
    else problems.push(`components[${index}] must be an object.`);
  });
  for (const check of STRUCTURAL_CHECKS) problems.push(...check(entries));
  return problems;
}

/** Agents often write `type` where the key is `component`, so this names the key instead of web_core's "without a type". */
function missingTypeKeys(entries: readonly Entry[]): string[] {
  return entries
    .filter(({ item }) => typeof item.component !== 'string')
    .map(entry => {
      const { item } = entry;
      const misplaced = typeof item.type === 'string' ? ` It has "type": "${item.type}"; the key is "component", not "type".` : '';
      return `${describe(entry)} has no "component" key. Every component needs "component" set to its kind, e.g. {"id": "q1", "component": "ChoicePicker", ...}.${misplaced}`;
    });
}

function unknownTypes(entries: readonly Entry[]): string[] {
  const supported = [...getAskFormCatalog().components.keys()].join(', ');
  return entries
    .filter(({ item }) => typeof item.component === 'string' && !isKnownType(item))
    .map(entry => `${describe(entry)} has an unknown component "${String(entry.item.component)}". Supported components: ${supported}.`);
}

function missingIds(entries: readonly Entry[]): string[] {
  return entries
    .filter(({ item }) => idOf(item) === undefined)
    .map(entry => `${describe(entry)} has no string "id"; every component needs its own unique "id".`);
}

/** `value` is filled from `label` only for a string label; web_core's message for the other case never mentions `value`. */
function optionsWithoutValue(entries: readonly Entry[]): string[] {
  return entries.flatMap(entry => {
    if (entry.item.component !== 'ChoicePicker' || !Array.isArray(entry.item.options)) return [];
    return entry.item.options.flatMap((option: unknown, index: number) => (
      isRecord(option) && option.value === undefined && typeof option.label !== 'string'
        ? [`${describe(entry)} option ${index} has no "value", and "value" takes the "label" only when the label is a string; set "value" to a string.`]
        : []
    ));
  });
}

function duplicateIds(entries: readonly Entry[]): string[] {
  const first = new Map<string, Entry>();
  const problems: string[] = [];
  for (const entry of entries) {
    const id = idOf(entry.item);
    if (id === undefined) continue;
    const earlier = first.get(id);
    if (earlier === undefined) first.set(id, entry);
    else problems.push(`duplicate id '${id}' on components[${earlier.index}] and components[${entry.index}].`);
  }
  return problems;
}

function undefinedChildren(entries: readonly Entry[]): string[] {
  const ids = new Set(entries.map(({ item }) => idOf(item)));
  return entries.flatMap(entry => childIds(entry.item)
    .filter(child => !ids.has(child))
    .map(child => `${describe(entry)} refers to child '${child}', which no component defines.`));
}

/** The form is a tree: a component placed by two containers would render twice. */
function sharedChildren(entries: readonly Entry[]): string[] {
  const parents = new Map<string, Entry>();
  const problems: string[] = [];
  for (const entry of entries) {
    for (const child of childIds(entry.item)) {
      const first = parents.get(child);
      if (first === undefined) {
        parents.set(child, entry);
        continue;
      }
      problems.push(`Component "${child}" is placed by both "${checkName(first)}" and "${checkName(entry)}"; each component has one parent. Place it in one container only (an Explained already shows its child).`);
    }
  }
  return problems;
}

function missingRoot(entries: readonly Entry[]): string[] {
  return entries.some(({ item }) => idOf(item) === 'root')
    ? []
    : ['no component has id "root"; exactly one component must be the root.'];
}

export function formatProblems(problems: readonly string[], subject = 'form'): string {
  const noun = problems.length === 1 ? 'problem' : 'problems';
  const lines = problems.map((problem, index) => `${index + 1}. ${problem}`);
  return [`${problems.length} ${noun} in the ${subject}:`, ...lines].join('\n');
}

function describe({ index, item }: Entry): string {
  const id = idOf(item);
  if (id !== undefined) return `components[${index}] (id "${id}")`;
  return typeof item.component === 'string' ? `components[${index}] (${item.component})` : `components[${index}]`;
}

function checkName({ index, item }: Entry): string {
  return idOf(item) ?? `components[${index}]`;
}

function idOf(item: Record<string, unknown>): string | undefined {
  return typeof item.id === 'string' && item.id !== '' ? item.id : undefined;
}

function isKnownType(item: Record<string, unknown>): boolean {
  return typeof item.component === 'string' && getAskFormCatalog().components.has(item.component);
}

/** The rules of a List that web_core's schema cannot state: the template form, the path, the bounds and what the template holds. */
function listProblems(entries: readonly Entry[]): string[] {
  const components = entries.map(({ item }) => item);
  const problems: string[] = [];
  for (const entry of entries) {
    const { item } = entry;
    if (item.component !== LIST_COMPONENT) continue;
    const { children, min, max } = item;
    if (Array.isArray(children)) {
      problems.push(`${describe(entry)} has a fixed "children" array; a List repeats one template, so use Column for a fixed set of children.`);
      continue;
    }
    if (listTemplateId(item) === undefined) continue;
    const { path } = children as { path?: unknown };
    if (typeof path !== 'string' || !path.startsWith('/') || path === '/') {
      problems.push(`${describe(entry)} needs "children.path" as an absolute array path such as "/atoms".`);
    }
    const ceiling = typeof max === 'number' ? max : LIST_MAX_ROWS;
    if (typeof min === 'number' && min > ceiling) {
      problems.push(`${describe(entry)} has min ${min} above its most rows, ${ceiling}.`);
    }
  }
  for (const entry of entries) {
    const templateId = listTemplateId(entry.item);
    if (templateId === undefined) continue;
    for (const memberId of subtreeIds(components, templateId)) {
      const member = entries.find(candidate => idOf(candidate.item) === memberId);
      if (member === undefined) continue;
      problems.push(...templateMemberProblems(entry, member));
    }
  }
  return problems;
}

/** Every row that the data holds at a List's path must be an object: a row that is a string or a number cannot take the template's answers. */
function listDataProblems(components: readonly unknown[], data: Record<string, unknown>): string[] {
  return components.flatMap((item, index) => {
    if (!isRecord(item) || item.component !== LIST_COMPONENT || listTemplateId(item) === undefined) return [];
    const { path } = item.children as { path?: unknown };
    if (typeof path !== 'string' || !path.startsWith('/') || path === '/') return [];
    const rows = valueAt(data, path);
    if (!Array.isArray(rows)) return [];
    const where = describe({ index, item });
    return rows.flatMap((row: unknown, position: number) => (
      isRecord(row) ? [] : [`${where} reads its rows from "${path}", but "${path}/${position}" is not an object; every row must be an object of field values, such as {"type": "Decision"}.`]
    ));
  });
}

/** What a List template's member may not be: another List, a repeating template, or an input bound to the data root. */
function templateMemberProblems(list: Entry, member: Entry): string[] {
  const { item } = member;
  const where = `${describe(member)} inside the template of ${describe(list)}`;
  if (item.component === LIST_COMPONENT) {
    return [`${where}: a List inside a List template is not supported, because its absolute path would be shared by every row.`];
  }
  if (listTemplateId(item) !== undefined || (isRecord(item.children) && typeof item.children.componentId === 'string')) {
    return [`${where}: a repeating template inside a List template is not supported; a row holds fixed children only.`];
  }
  const { value } = item;
  if (isRecord(value) && typeof value.path === 'string' && value.path.startsWith('/')) {
    return [`${where}: "value" binds ${JSON.stringify(value.path)}, shared by every row; bind a path relative to the row, such as {"path": "name"}.`];
  }
  return [];
}

function fail(error: string): { readonly ok: false; readonly error: string } {
  return { ok: false, error };
}
