import type { ComponentApi } from '@a2ui/web_core/catalog';
import { MessageProcessor, STRICT_VALIDATION } from '@a2ui/web_core/processing';
import { ComponentContext, GenericBinder } from '@a2ui/web_core/resolution';
import type { SurfaceModel } from '@a2ui/web_core/state';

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
    const unsupported = unsupportedUse(args);
    if (unsupported) throw new Error(unsupported);
    const surface = processor.getSurface(SURFACE_ID)!;
    seedInputs(surface, args);
    return { ok: true, form: new AskFormSurface(processor, surface) };
  } catch (error) {
    processor.dispose();
    return { ok: false, error: explain(error) };
  }
}

/** What an input component holds before the user touches it; undefined for components that are not inputs. */
function emptyValue(component: AskFormComponent): unknown {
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

type AskFormComponent = SessionToolAskFormArgs['components'][number];

function bindingPath(component: AskFormComponent): string | undefined {
  const { value } = component;
  return typeof value === 'object' && value !== null && 'path' in value && typeof value.path === 'string'
    ? value.path : undefined;
}

/** Rules web_core accepts but this renderer cannot honour. */
function unsupportedUse(args: SessionToolAskFormArgs): string | undefined {
  const shared = sharedChild(args);
  if (shared) return shared;
  for (const component of args.components) {
    const label = `Component "${component.id}" (${component.component})`;
    if (component.validationRegexp !== undefined) {
      return `${label}: validationRegexp is not supported; use "checks" with the regex function.`;
    }
    if (emptyValue(component) !== undefined) {
      const path = bindingPath(component);
      if (path === undefined || path === '/') {
        return `${label}: "value" must be a binding like {"path": "/key"} below the root, so the answer reaches the data model.`;
      }
    }
    const badTag = tagPickerProblem(component);
    if (badTag) return `${label}: ${badTag}`;
    const undescribed = nonStringDescription(component);
    if (undescribed !== undefined) {
      return `${label}: option ${JSON.stringify(undescribed)} has a "description" that is not a string; it must be a Markdown string.`;
    }
    const pattern = unsafeRegexPattern(component.checks);
    if (pattern !== undefined) {
      return `${label}: the regex check pattern ${JSON.stringify(pattern)} is invalid or unsafe (no backreferences or nested repetition).`;
    }
  }
  return undefined;
}

/** What is wrong with a TagPicker's suggestions: a value that cannot be a tag, or one listed twice. */
function tagPickerProblem(component: AskFormComponent): string | undefined {
  if (component.component !== 'TagPicker' || !Array.isArray(component.suggestions)) return undefined;
  const seen = new Set<string>();
  for (const suggestion of component.suggestions as readonly { value?: unknown }[]) {
    const tag = normalizeTag(String(suggestion.value));
    if (!isValidTag(tag)) {
      return `suggestion ${JSON.stringify(suggestion.value)} is not a valid Obsidian tag (letters, digits, _ - / only, not all digits).`;
    }
    if (seen.has(tagKey(tag))) return `suggestion "${tag}" is listed twice; tags compare case-insensitively.`;
    seen.add(tagKey(tag));
  }
  return undefined;
}

/** The value of the first ChoicePicker option whose `description` is present but not a string. */
function nonStringDescription(component: AskFormComponent): string | undefined {
  if (component.component !== 'ChoicePicker' || !Array.isArray(component.options)) return undefined;
  const option = (component.options as readonly Record<string, unknown>[])
    .find(candidate => candidate.description !== undefined && typeof candidate.description !== 'string');
  return option === undefined ? undefined : String(option.value);
}

/** The ids a container places: `child`, a `children` list, or a template's `componentId`. */
function childIds(component: AskFormComponent): string[] {
  const { child, children } = component;
  if (typeof child === 'string') return [child];
  if (Array.isArray(children)) return children.filter((id): id is string => typeof id === 'string');
  if (typeof children === 'object' && children !== null && 'componentId' in children && typeof children.componentId === 'string') {
    return [children.componentId];
  }
  return [];
}

/** The form is a tree: a component placed by two containers would render twice. */
function sharedChild(args: SessionToolAskFormArgs): string | undefined {
  const parents = new Map<string, string>();
  for (const component of args.components) {
    for (const id of childIds(component)) {
      const first = parents.get(id);
      if (first !== undefined) {
        return `Component "${id}" is placed by both "${first}" and "${component.id}"; each component has one parent. Place it in one container only (an Explained already shows its child).`;
      }
      parents.set(id, component.id);
    }
  }
  return undefined;
}

/** The first `regex` call pattern within `value` that web_core could never evaluate, found at any depth. */
function unsafeRegexPattern(value: unknown): string | undefined {
  if (Array.isArray(value)) return value.map(unsafeRegexPattern).find(found => found !== undefined);
  if (typeof value !== 'object' || value === null) return undefined;
  const record = value as Record<string, unknown>;
  const { args } = record;
  if (record.call === 'regex' && typeof args === 'object' && args !== null) {
    const { pattern } = args as { pattern?: unknown };
    if (typeof pattern === 'string' && !isSafeRegex(pattern)) return pattern;
  }
  return Object.values(record).map(unsafeRegexPattern).find(found => found !== undefined);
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

const COMPONENT_NAMES = (): string => [...getAskFormCatalog().components.keys()].join(', ');

/** web_core's message, with each schema alternative's repeat of the same complaint reduced to one. */
function explain(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const detail = /^([^]*?\)): ([^]*)$/.exec(message);
  const unique = detail ? `${detail[1]}: ${firstPerPath(detail[2])}` : message;
  return /^Unknown component type/.test(unique)
    ? `${unique.replace(` in catalog '${ASK_FORM_CATALOG_ID}'`, '')} Supported components: ${COMPONENT_NAMES()}.`
    : unique;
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
