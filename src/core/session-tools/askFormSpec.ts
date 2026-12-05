/**
 * The `claudian_ask_user_form` tool contract: a flat list of A2UI v0.9 basic-catalog components
 * with an optional initial data model. Component validation, bindings and checks belong to
 * `@a2ui/web_core` (see `askFormSurface.ts`); this module only decodes the outer envelope.
 * Errors are model-facing so the model can correct the form and retry.
 */
import { createAskFormSurface } from './AskFormSurface';

export type AskFormComponent = { readonly id: string; readonly component: string } & Readonly<Record<string, unknown>>;

export interface SessionToolAskFormArgs {
  readonly title?: string;
  /** Flat list; exactly one component has id "root". */
  readonly components: readonly AskFormComponent[];
  /** Initial data model; nested objects are addressed by JSON Pointer bindings such as "/user/name". */
  readonly data?: Readonly<Record<string, unknown>>;
}

export type SessionToolAskFormResult =
  | { readonly status: 'submitted'; readonly values: Readonly<Record<string, unknown>> }
  | { readonly status: 'cancelled' };

export type AskFormDecodeResult =
  | { readonly ok: true; readonly args: SessionToolAskFormArgs }
  | { readonly ok: false; readonly error: string };

export const ASK_FORM_MAX_COMPONENTS = 60;

const ARG_KEYS = ['title', 'components', 'data'] as const;

export function decodeAskFormArgs(record: Record<string, unknown>): AskFormDecodeResult {
  const unexpected = Object.keys(record).find(key => !(ARG_KEYS as readonly string[]).includes(key));
  if (unexpected !== undefined) return fail(`Unexpected argument "${unexpected}".`);

  // Null is accepted as omitted: some native harnesses send null for absent optionals.
  const title = record.title ?? undefined;
  if (title !== undefined && (typeof title !== 'string' || title.trim() === '')) {
    return fail('"title" must be a non-empty string.');
  }
  const { components } = record;
  if (!Array.isArray(components)) return fail('"components" must be an array of components.');
  if (components.length > ASK_FORM_MAX_COMPONENTS) {
    return fail(`"components" may hold at most ${ASK_FORM_MAX_COMPONENTS} components.`);
  }
  const malformed = components.findIndex(item => typeof item !== 'object' || item === null || Array.isArray(item));
  if (malformed >= 0) return fail(`components[${malformed}] must be an object.`);
  const untyped = (components as Record<string, unknown>[]).findIndex(item => typeof item.component !== 'string');
  if (untyped >= 0) return fail(missingComponent(untyped, components[untyped] as Record<string, unknown>));
  const data = record.data ?? undefined;
  if (data !== undefined && (typeof data !== 'object' || data === null || Array.isArray(data))) {
    return fail('"data" must be an object of initial values.');
  }

  const args: SessionToolAskFormArgs = {
    ...(title !== undefined ? { title } : {}),
    components: components as AskFormComponent[],
    ...(data !== undefined ? { data: data as Record<string, unknown> } : {}),
  };
  const surface = createAskFormSurface(args);
  if (!surface.ok) return fail(surface.error);
  surface.form.dispose();
  return { ok: true, args };
}

/**
 * web_core reports a missing type as "without a type", which agents read as a `type` key and retry
 * with the wrong field; this names the key and the components it may hold.
 */
function missingComponent(index: number, item: Record<string, unknown>): string {
  const name = typeof item.id === 'string' ? `components[${index}] (id "${item.id}")` : `components[${index}]`;
  const misplaced = typeof item.type === 'string' ? ` It has "type": "${item.type}"; the key is "component", not "type".` : '';
  return `${name} has no "component" key. Every component needs "component" set to its kind, e.g. {"id": "q1", "component": "ChoicePicker", ...}.${misplaced}`;
}

function fail(error: string): { readonly ok: false; readonly error: string } {
  return { ok: false, error };
}
