import type { ComponentApi } from '@a2ui/web_core/catalog';
import { MessageProcessor, STRICT_VALIDATION } from '@a2ui/web_core/processing';
import { ComponentContext, GenericBinder } from '@a2ui/web_core/resolution';
import type { SurfaceModel } from '@a2ui/web_core/state';
import { PayloadValidator } from '@a2ui/web_core/validation';

import { isSafeRegex } from '../../../node_modules/@a2ui/web_core/src/v0_9/basic_catalog/functions/safe_regex.js';
import { ASK_FORM_CATALOG_ID, getAskFormCatalog, LIST_MAX_ROWS } from './askFormCatalog';
import { isRecord, listTemplateId, subtreeIds, templateMemberIds, valueAt } from './askFormLists';
import type { AskFormComponent, SessionToolAskFormArgs } from './askFormSpec';
import { isVaultFolder, isVaultPath, isWebUrl, vaultFolderPrefix } from './obsidianNote';
import { isValidTag, normalizeTag, tagKey } from './obsidianTag';

const SURFACE_ID = 'form';

/** The resolved props a component's binder exposes; which ones exist depends on the component. */
export type AskFormProps = Readonly<Record<string, unknown>>;

export type AskFormSurfaceResult =
  | { readonly ok: true; readonly form: AskFormSurface }
  | { readonly ok: false; readonly error: string };

/** A List as the surface runs it: where its rows live, how many they may be, and what an empty row holds. */
interface ListPlan {
  readonly path: string;
  readonly min: number;
  readonly max: number;
  /** Each input of the template: its path relative to the row, and the value a new row starts with. */
  readonly rowInputs: readonly { readonly path: string; readonly empty: unknown }[];
}

/** How many rows a List may hold; the renderer reads these instead of recomputing the defaults. */
export interface ListLimits {
  readonly min: number;
  readonly max: number;
}

/**
 * One form's A2UI surface: web_core owns the components, the data model and the checks. The
 * session keeps it for the life of the request so a re-mounted view continues from the same data.
 */
export class AskFormSurface {
  constructor(
    private readonly processor: MessageProcessor,
    private readonly surface: SurfaceModel<ComponentApi>,
    private readonly lists: ReadonlyMap<string, ListPlan>,
  ) {}

  /** The rows a List may hold, or undefined when the id is not a List. */
  listLimits(listId: string): ListLimits | undefined {
    const plan = this.lists.get(listId);
    return plan && { min: plan.min, max: plan.max };
  }

  /** Appends a row that holds each template input's empty value, never another row's or the data's. False at the maximum. */
  addRow(listId: string): boolean {
    const plan = this.lists.get(listId);
    if (!plan) return false;
    const rows = this.#rows(plan);
    if (rows.length >= plan.max) return false;
    this.surface.dataModel.set(plan.path, [...rows, emptyRow(plan.rowInputs)]);
    return true;
  }

  /** Drops the row at `index`. False when it does not exist or the List is at its minimum. */
  removeRow(listId: string, index: number): boolean {
    const plan = this.lists.get(listId);
    if (!plan) return false;
    const rows = this.#rows(plan);
    if (!Number.isInteger(index) || index < 0 || index >= rows.length || rows.length <= plan.min) return false;
    this.surface.dataModel.set(plan.path, rows.filter((_, position) => position !== index));
    return true;
  }

  #rows(plan: ListPlan): unknown[] {
    const rows = this.surface.dataModel.get<unknown>(plan.path);
    return Array.isArray(rows) ? rows : [];
  }

  /** The component's type name, or undefined when the id is unknown. */
  componentType(id: string): string | undefined {
    return this.surface.componentsModel.get(id)?.type;
  }

  /** Binds a component to the data model; `basePath` scopes relative paths for template children. */
  bind(id: string, basePath = '/'): GenericBinder<AskFormProps> {
    const type = this.componentType(id);
    const api = type === undefined ? undefined : getAskFormCatalog().components.get(type);
    if (!api) throw new Error(`Unknown form component "${id}".`);
    return new GenericBinder<AskFormProps>(new ComponentContext(this.surface, id, basePath), api.schema);
  }

  /** What the form returns on submit: a copy of the data model. */
  values(): Record<string, unknown> {
    return structuredClone(this.surface.dataModel.get<Record<string, unknown>>('/') ?? {});
  }

  dispose(): void {
    this.processor.dispose();
  }
}

/** A component to check, named as messages name it: its id, or `components[i]` when it has none. */
export interface CheckedComponent {
  readonly name: string;
  readonly component: Readonly<Record<string, unknown>>;
}

/**
 * web_core's property check, one problem per component, through its own `PayloadValidator`, the
 * call `MessageProcessor` makes per component, so no schema is restated here. The caller passes only
 * components whose type the catalog knows. Child references and ids are checked by the structural
 * pass in `askFormSpec.ts`.
 */
export function componentPropertyProblems(components: readonly CheckedComponent[]): string[] {
  const validator = new PayloadValidator(getAskFormCatalog(), STRICT_VALIDATION);
  const problems: string[] = [];
  for (const { name, component } of components) {
    try {
      validator.validateComponent({ ...component, id: name }, undefined, {});
    } catch (error) {
      problems.push(explain(error));
    }
  }
  return problems;
}

/** Validates the form against the supported catalog and builds its surface; errors are model-facing. */
export function createAskFormSurface(args: SessionToolAskFormArgs): AskFormSurfaceResult {
  const catalog = getAskFormCatalog();
  const processor = new MessageProcessor([catalog], undefined, { validationConfig: STRICT_VALIDATION });
  try {
    processor.processMessages([
      { version: 'v0.9', createSurface: { surfaceId: SURFACE_ID, catalogId: ASK_FORM_CATALOG_ID } },
      { version: 'v0.9', updateComponents: { surfaceId: SURFACE_ID, components: args.components as never } },
      ...(args.data ? [{ version: 'v0.9' as const, updateDataModel: { surfaceId: SURFACE_ID, path: '/', value: args.data } }] : []),
    ]);
    const surface = processor.getSurface(SURFACE_ID)!;
    const lists = listPlans(args.components);
    const notArray = notArrayProblem(surface, lists);
    if (notArray) throw new Error(notArray);
    seedInputs(surface, args);
    seedLists(surface, lists);
    return { ok: true, form: new AskFormSurface(processor, surface, lists) };
  } catch (error) {
    processor.dispose();
    return { ok: false, error: explain(error) };
  }
}

/** What an input component holds before the user touches it; undefined for components that are not inputs. */
function emptyValue(component: Readonly<Record<string, unknown>>): unknown {
  switch (component.component) {
    case 'TextField':
    case 'DateTimeInput': return '';
    case 'CheckBox': return false;
    case 'ChoicePicker':
    case 'TagPicker':
    case 'NotePicker': return [];
    case 'Slider': return typeof component.min === 'number' ? component.min : 0;
    default: return undefined;
  }
}

function bindingPath(component: Readonly<Record<string, unknown>>): string | undefined {
  const { value } = component;
  return typeof value === 'object' && value !== null && 'path' in value && typeof value.path === 'string'
    ? value.path : undefined;
}

/** The absolute path a template List writes its rows to; undefined for anything else, which the structural pass reports. */
function listRowsPath(component: Readonly<Record<string, unknown>>): string | undefined {
  if (listTemplateId(component) === undefined) return undefined;
  const { path } = component.children as { path?: unknown };
  return typeof path === 'string' && path.startsWith('/') && path !== '/' ? path : undefined;
}

/** Two paths overlap when they are equal or one holds the other, so writing either one rewrites the other. */
function overlaps(a: string, b: string): boolean {
  return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

/** Rules web_core accepts but this renderer cannot honour, every instance of each. */
export function unsupportedProblems(components: readonly CheckedComponent[]): string[] {
  const inTemplate = templateMemberIds(components.map(({ component }) => component));
  const isTemplateMember = (component: Readonly<Record<string, unknown>>) => typeof component.id === 'string' && inTemplate.has(component.id);
  const lists = components.flatMap(({ name, component }) => {
    const path = listRowsPath(component);
    return path !== undefined && !isTemplateMember(component) ? [{ name, path }] : [];
  });
  return components.flatMap(({ name, component }) => {
    const label = `Component "${name}" (${String(component.component)})`;
    const problems: string[] = [];
    if (component.validationRegexp !== undefined) {
      problems.push(`${label}: validationRegexp is not supported; use "checks" with the regex function.`);
    }
    if (emptyValue(component) !== undefined) {
      const path = bindingPath(component);
      if (isTemplateMember(component)) {
        if (path === undefined || path === '') problems.push(`${label}: "value" must be a binding like {"path": "name"}, relative to its List row.`);
      } else if (path === undefined || path === '' || path === '/') {
        problems.push(`${label}: "value" must be a binding like {"path": "/key"} below the root, so the answer reaches the data model.`);
      } else {
        const list = lists.find(candidate => overlaps(candidate.path, path));
        if (list) problems.push(`${label}: "value" binds "${path}", which overlaps the rows of List "${list.name}" at "${list.path}"; bind a path outside that List.`);
      }
    }
    const rowsPath = listRowsPath(component);
    if (rowsPath !== undefined && !isTemplateMember(component)) {
      const earlier = lists.slice(0, lists.findIndex(list => list.name === name)).find(list => overlaps(list.path, rowsPath));
      if (earlier) problems.push(`${label}: its path "${rowsPath}" overlaps the rows of List "${earlier.name}" at "${earlier.path}"; each List needs its own path.`);
    }
    for (const problem of [...tagPickerProblems(component), ...notePickerProblems(component), ...numberSuggestionProblems(component)]) problems.push(`${label}: ${problem}`);
    for (const pattern of unsafeRegexPatterns(component.checks)) {
      problems.push(`${label}: the regex check pattern ${JSON.stringify(pattern)} is invalid or unsafe (no backreferences or nested repetition).`);
    }
    return problems;
  });
}

/** What is wrong with a TagPicker's suggestions: a value that cannot be a tag, or one listed twice. */
function tagPickerProblems(component: Readonly<Record<string, unknown>>): string[] {
  if (component.component !== 'TagPicker' || !Array.isArray(component.suggestions)) return [];
  const seen = new Set<string>();
  return component.suggestions.flatMap((suggestion: unknown) => {
    if (typeof suggestion !== 'object' || suggestion === null) return [];
    const { value } = suggestion as { value?: unknown };
    const tag = normalizeTag(String(value));
    if (!isValidTag(tag)) {
      return [`suggestion ${JSON.stringify(value)} is not a valid Obsidian tag (letters, digits, _ - / only, not all digits).`];
    }
    if (seen.has(tagKey(tag))) return [`suggestion "${tag}" is listed twice; tags compare case-insensitively.`];
    seen.add(tagKey(tag));
    return [];
  });
}

/** The prefix a NotePicker's folder limits its paths to; undefined when there is no valid folder. */
function folderPrefix(folder: unknown): string | undefined {
  return typeof folder === 'string' && isVaultFolder(folder) ? vaultFolderPrefix(folder) : undefined;
}

/** Why a NotePicker may not offer or hold a value: a link without allowUrls, a path that is not a vault path, or one outside the folder. */
type NoteRefusal = 'link' | 'notVaultPath' | 'outsideFolder';

function noteRefusal(value: string, allowUrls: unknown, prefix: string | undefined): NoteRefusal | undefined {
  if (isWebUrl(value)) return allowUrls === true ? undefined : 'link';
  if (!isVaultPath(value)) return 'notVaultPath';
  return prefix !== undefined && !value.startsWith(prefix) ? 'outsideFolder' : undefined;
}

function noteRefusalReason(refusal: NoteRefusal, value: string, prefix: string | undefined): string {
  switch (refusal) {
    case 'link': return `${JSON.stringify(value)} is a link; set "allowUrls": true to offer links.`;
    case 'notVaultPath': return `${JSON.stringify(value)} is not a vault path such as "records/note.md".`;
    case 'outsideFolder': return `${JSON.stringify(value)} is outside the folder "${prefix}".`;
  }
}

/** What is wrong with a NotePicker's folder or suggestions: a value the picker refuses, or one listed twice. */
function notePickerProblems(component: Readonly<Record<string, unknown>>): string[] {
  if (component.component !== 'NotePicker') return [];
  const { folder, allowUrls, suggestions } = component;
  const problems: string[] = [];
  if (folder !== undefined && (typeof folder !== 'string' || !isVaultFolder(folder))) {
    problems.push(`"folder" must be a vault folder such as "records/", relative to the vault root.`);
  }
  const prefix = folderPrefix(folder);
  const seen = new Set<string>();
  if (!Array.isArray(suggestions)) return problems;
  for (const suggestion of suggestions as unknown[]) {
    if (typeof suggestion !== 'object' || suggestion === null) continue;
    const value = String((suggestion as { value?: unknown }).value).trim();
    if (seen.has(value)) {
      problems.push(`suggestion ${JSON.stringify(value)} is listed twice.`);
      continue;
    }
    seen.add(value);
    const refusal = noteRefusal(value, allowUrls, prefix);
    if (refusal !== undefined) problems.push(`suggestion ${noteRefusalReason(refusal, value, prefix)}`);
  }
  return problems;
}

/**
 * A NotePicker's initial value is held as given, so it meets the rules its suggestions meet. That holds
 * for a root binding and for each List row's, which is checked at the row.
 */
export function notePickerDataProblems(components: readonly CheckedComponent[], data: Readonly<Record<string, unknown>>): string[] {
  return heldValues(components, data).flatMap(({ name, component, where, value }) => {
    if (component.component !== 'NotePicker' || !Array.isArray(value)) return [];
    const prefix = folderPrefix(component.folder);
    return value.flatMap((item: unknown) => {
      if (typeof item !== 'string') return [];
      const refusal = noteRefusal(item, component.allowUrls, prefix);
      return refusal === undefined ? [] : [`Component "${name}" (NotePicker)${where}: initial value ${noteRefusalReason(refusal, item, prefix)}`];
    });
  });
}

/**
 * What Chromium's `input type=number` keeps: the empty value, or a number in the HTML floating-point
 * grammar (an optional minus, digits with an optional fraction or a leading-point fraction, an optional
 * exponent) that is finite as a double. "1e309" overflows to Infinity and is dropped, while "1e308" and
 * "1e-400", which rounds to zero, are kept. Anything else, such as "5." or " 5", is dropped too, so the
 * field shows it empty.
 */
const NUMBER_INPUT_PATTERN = /^-?(\d+(\.\d+)?|\.\d+)([eE][+-]?\d+)?$/;

function isNumberInputValue(value: unknown): boolean {
  if (typeof value === 'number') return Number.isFinite(value);
  return typeof value === 'string' && (value === '' || (NUMBER_INPUT_PATTERN.test(value) && Number.isFinite(Number(value))));
}

function isNumberField(component: Readonly<Record<string, unknown>>): boolean {
  return component.component === 'TextField' && component.variant === 'number';
}

const NUMBER_FIELD_RULE = 'A TextField with "variant": "number" shows only numbers such as "12", "-3.5" or "1e3"';

/** A suggestion Use writes into a number field that the input would drop, so the field shows it empty while submit returns it. */
function numberSuggestionProblems(component: Readonly<Record<string, unknown>>): string[] {
  if (!isNumberField(component) || !Array.isArray(component.suggestions)) return [];
  return component.suggestions.flatMap((suggestion: unknown) => {
    const value = isRecord(suggestion) ? suggestion.value : undefined;
    return typeof value === 'string' && !isNumberInputValue(value)
      ? [`suggestion ${JSON.stringify(value)} is not a number. ${NUMBER_FIELD_RULE}, so Use would leave the field empty while submit returns the suggestion.`]
      : [];
  });
}

/** An input's initial value in the data, and where it sits: `where` is empty for a root binding, or names the List row it is in. */
export interface HeldValue {
  readonly name: string;
  readonly component: Readonly<Record<string, unknown>>;
  readonly where: string;
  readonly value: unknown;
}

/**
 * Every input's initial value in `data`: a component bound at an absolute path once, and each List
 * template input once per data row, read at its path relative to that row. Template members are
 * never read at the root, where their relative bindings name nothing.
 */
export function heldValues(components: readonly CheckedComponent[], data: Readonly<Record<string, unknown>>): HeldValue[] {
  const all = components.map(({ component }) => component);
  const templated = templateMemberIds(all);
  const root = components.flatMap(({ name, component }): HeldValue[] => {
    if (typeof component.id === 'string' && templated.has(component.id)) return [];
    const path = bindingPath(component);
    return path?.startsWith('/') ? [{ name, component, where: '', value: valueAt(data, path) }] : [];
  });
  const rows = components.flatMap(({ component: list }): HeldValue[] => {
    const templateId = listTemplateId(list);
    const rowsPath = listRowsPath(list);
    const rowData = rowsPath === undefined ? undefined : valueAt(data, rowsPath);
    if (templateId === undefined || rowsPath === undefined || !Array.isArray(rowData)) return [];
    const memberIds = subtreeIds(all, templateId);
    const members = components.filter(({ component }) => typeof component.id === 'string' && memberIds.has(component.id));
    return rowData.flatMap((row: unknown, position: number) => (isRecord(row) ? members.flatMap(({ name, component }) => {
      const relative = bindingPath(component);
      return relative === undefined || relative === '' || relative.startsWith('/')
        ? []
        : [{ name, component, where: ` at "${rowsPath}/${position}"`, value: valueAt(row, `/${relative}`) }];
    }) : []));
  });
  return [...root, ...rows];
}

/** A number field's initial value that the input would drop. A value the data does not hold is not checked. */
export function numberFieldDataProblems(held: readonly HeldValue[]): string[] {
  return held.flatMap(({ name, component, where, value }) => (
    isNumberField(component) && value !== undefined && !isNumberInputValue(value)
      ? [`Component "${name}" (TextField)${where}: initial value ${JSON.stringify(value)} is not a number. ${NUMBER_FIELD_RULE}, so the field would show it empty while submit still returns it.`]
      : []
  ));
}

/** Every `regex` call pattern within `value`, at any depth, that web_core could never evaluate. */
function unsafeRegexPatterns(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(unsafeRegexPatterns);
  if (typeof value !== 'object' || value === null) return [];
  const record = value as Record<string, unknown>;
  const { args } = record;
  const found: string[] = [];
  if (record.call === 'regex' && typeof args === 'object' && args !== null) {
    const { pattern } = args as { pattern?: unknown };
    if (typeof pattern === 'string' && !isSafeRegex(pattern)) found.push(pattern);
  }
  return [...found, ...Object.values(record).flatMap(unsafeRegexPatterns)];
}

/** Gives every input bound to an absolute path a value so the result holds each key even when the user leaves it alone. */
function seedInputs(surface: SurfaceModel<ComponentApi>, args: SessionToolAskFormArgs): void {
  for (const component of args.components) {
    const path = bindingPath(component);
    const empty = emptyValue(component);
    if (!path?.startsWith('/') || empty === undefined || surface.dataModel.get(path) !== undefined) continue;
    surface.dataModel.set(path, empty);
  }
}

/** Each List's template, read from the components: the row path, the bounds and the inputs a row holds. */
function listPlans(components: readonly AskFormComponent[]): Map<string, ListPlan> {
  const plans = new Map<string, ListPlan>();
  for (const list of components) {
    const templateId = listTemplateId(list);
    if (templateId === undefined) continue;
    const { path } = list.children as { path: string };
    const members = subtreeIds(components, templateId);
    const rowInputs = components.flatMap((component) => {
      const empty = emptyValue(component);
      const rowPath = bindingPath(component);
      return members.has(component.id) && empty !== undefined && rowPath !== undefined ? [{ path: rowPath, empty }] : [];
    });
    plans.set(list.id, {
      path,
      min: typeof list.min === 'number' ? list.min : 0,
      max: typeof list.max === 'number' ? list.max : LIST_MAX_ROWS,
      rowInputs,
    });
  }
  return plans;
}

/** A List reads its rows from an array; the agent's data may not put anything else there. */
function notArrayProblem(surface: SurfaceModel<ComponentApi>, lists: ReadonlyMap<string, ListPlan>): string | undefined {
  for (const plan of lists.values()) {
    const rows = surface.dataModel.get<unknown>(plan.path);
    if (rows !== undefined && !Array.isArray(rows)) return `"${plan.path}" holds a value that is not an array, but a List reads its rows from an array there.`;
  }
  return undefined;
}

/** A row holding each input's empty value; nested relative paths such as "a/b" make nested objects. */
function emptyRow(rowInputs: readonly { readonly path: string; readonly empty: unknown }[]): Record<string, unknown> {
  const row: Record<string, unknown> = {};
  for (const { path, empty } of rowInputs) setRelative(row, path, structuredClone(empty));
  return row;
}

function setRelative(target: Record<string, unknown>, path: string, value: unknown): void {
  const steps = path.split('/');
  const last = steps.pop()!;
  let node = target;
  for (const step of steps) {
    if (!isRecord(node[step])) node[step] = {};
    node = node[step] as Record<string, unknown>;
  }
  node[last] = value;
}

function getRelative(source: Record<string, unknown>, path: string): unknown {
  let node: unknown = source;
  for (const step of path.split('/')) {
    if (!isRecord(node)) return undefined;
    node = node[step];
  }
  return node;
}

/** Creates each List's rows: `min` empty rows when the data has no array there, empty rows after the data's own up to `min`, and empty values for keys the data's rows lack. */
function seedLists(surface: SurfaceModel<ComponentApi>, lists: ReadonlyMap<string, ListPlan>): void {
  for (const plan of lists.values()) {
    const rows = surface.dataModel.get<unknown>(plan.path);
    if (rows === undefined) {
      surface.dataModel.set(plan.path, Array.from({ length: plan.min }, () => emptyRow(plan.rowInputs)));
      continue;
    }
    if (!Array.isArray(rows)) continue;
    let changed = rows.length < plan.min;
    const filled = rows.map((row: unknown) => {
      if (!isRecord(row)) return row;
      const copy = structuredClone(row);
      for (const { path, empty } of plan.rowInputs) {
        if (getRelative(copy, path) !== undefined) continue;
        setRelative(copy, path, structuredClone(empty));
        changed = true;
      }
      return copy;
    });
    while (filled.length < plan.min) filled.push(emptyRow(plan.rowInputs));
    if (changed) surface.dataModel.set(plan.path, filled);
  }
}

/** web_core's message, with each schema alternative's repeat of the same complaint reduced to one. */
function explain(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const detail = /^([^]*?\)): ([^]*)$/.exec(message);
  return detail ? `${detail[1]}: ${firstPerPath(detail[2])}` : message;
}

function firstPerPath(issues: string): string {
  const seen = new Set<string>();
  return issues.split('; ').filter((issue) => {
    const path = issue.slice(0, issue.indexOf(':'));
    if (seen.has(path)) return false;
    seen.add(path);
    return true;
  }).join('; ');
}
