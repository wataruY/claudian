import type { ComponentApi } from '@a2ui/web_core/catalog';
import { MessageProcessor, STRICT_VALIDATION } from '@a2ui/web_core/processing';
import { ComponentContext, GenericBinder } from '@a2ui/web_core/resolution';
import type { SurfaceModel } from '@a2ui/web_core/state';
import { PayloadValidator } from '@a2ui/web_core/validation';

import { isSafeRegex } from '../../../node_modules/@a2ui/web_core/src/v0_9/basic_catalog/functions/safe_regex.js';
import { ASK_FORM_CATALOG_ID, getAskFormCatalog } from './askFormCatalog';
import type { SessionToolAskFormArgs } from './askFormSpec';
import { isValidTag, normalizeTag, tagKey } from './obsidianTag';

const SURFACE_ID = 'form';

/** The resolved props a component's binder exposes; which ones exist depends on the component. */
export type AskFormProps = Readonly<Record<string, unknown>>;

export type AskFormSurfaceResult =
  | { readonly ok: true; readonly form: AskFormSurface }
  | { readonly ok: false; readonly error: string };

/**
 * One form's A2UI surface: web_core owns the components, the data model and the checks. The
 * session keeps it for the life of the request so a re-mounted view continues from the same data.
 */
export class AskFormSurface {
  constructor(
    private readonly processor: MessageProcessor,
    private readonly surface: SurfaceModel<ComponentApi>,
  ) {}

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
    seedInputs(surface, args);
    return { ok: true, form: new AskFormSurface(processor, surface) };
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
    case 'TagPicker': return [];
    case 'Slider': return typeof component.min === 'number' ? component.min : 0;
    default: return undefined;
  }
}

function bindingPath(component: Readonly<Record<string, unknown>>): string | undefined {
  const { value } = component;
  return typeof value === 'object' && value !== null && 'path' in value && typeof value.path === 'string'
    ? value.path : undefined;
}

/** Rules web_core accepts but this renderer cannot honour, every instance of each. */
export function unsupportedProblems(components: readonly CheckedComponent[]): string[] {
  return components.flatMap(({ name, component }) => {
    const label = `Component "${name}" (${String(component.component)})`;
    const problems: string[] = [];
    if (component.validationRegexp !== undefined) {
      problems.push(`${label}: validationRegexp is not supported; use "checks" with the regex function.`);
    }
    if (emptyValue(component) !== undefined) {
      const path = bindingPath(component);
      if (path === undefined || path === '/') {
        problems.push(`${label}: "value" must be a binding like {"path": "/key"} below the root, so the answer reaches the data model.`);
      }
    }
    for (const problem of tagPickerProblems(component)) problems.push(`${label}: ${problem}`);
    for (const option of nonStringDescriptions(component)) {
      problems.push(`${label}: option ${JSON.stringify(option)} has a "description" that is not a string; it must be a Markdown string.`);
    }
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

/** The values of the ChoicePicker options whose `description` is present but not a string. */
function nonStringDescriptions(component: Readonly<Record<string, unknown>>): string[] {
  if (component.component !== 'ChoicePicker' || !Array.isArray(component.options)) return [];
  return (component.options as unknown[])
    .flatMap(candidate => (typeof candidate === 'object' && candidate !== null ? [candidate as Record<string, unknown>] : []))
    .filter(option => option.description !== undefined && typeof option.description !== 'string')
    .map(option => String(option.value));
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
