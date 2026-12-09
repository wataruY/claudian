/**
 * Structure of a form's List components: which components each container places, and which ones
 * sit inside a List's template. Shared by the decoder, the surface and the post-submit card, so
 * none of them imports the others for it.
 */
export const LIST_COMPONENT = 'List';

/** The ids a container places: `child`, a `children` list, or a template's `componentId`. */
export function childIds(item: Readonly<Record<string, unknown>>): string[] {
  const { child, children } = item;
  if (typeof child === 'string') return [child];
  if (Array.isArray(children)) return children.filter((id): id is string => typeof id === 'string');
  if (isRecord(children) && typeof children.componentId === 'string') return [children.componentId];
  return [];
}

/** The template a List repeats, or undefined when `children` is not the template form. */
export function listTemplateId(item: Readonly<Record<string, unknown>>): string | undefined {
  const { children } = item;
  return item.component === LIST_COMPONENT && isRecord(children) && typeof children.componentId === 'string'
    ? children.componentId : undefined;
}

/** The ids reachable from `rootId` by child references, `rootId` included. */
export function subtreeIds(components: readonly Readonly<Record<string, unknown>>[], rootId: string): Set<string> {
  const byId = new Map(components.map(item => [String(item.id), item] as const));
  const found = new Set<string>();
  const pending = [rootId];
  while (pending.length > 0) {
    const id = pending.pop()!;
    if (found.has(id)) continue;
    found.add(id);
    const item = byId.get(id);
    if (item !== undefined) pending.push(...childIds(item));
  }
  return found;
}

/** Every component that a List template places, the template roots included. */
export function templateMemberIds(components: readonly Readonly<Record<string, unknown>>[]): Set<string> {
  const members = new Set<string>();
  for (const item of components) {
    const templateId = listTemplateId(item);
    if (templateId !== undefined) for (const id of subtreeIds(components, templateId)) members.add(id);
  }
  return members;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
