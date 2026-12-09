import { isRecord, listTemplateId, subtreeIds, templateMemberIds } from '@/core/session-tools/askFormLists';
import { type AskFormComponent, decodeAskFormArgs } from '@/core/session-tools/askFormSpec';
import type { ToolCallInfo } from '@/core/types';
import { renderLinesExpanded } from '@/features/chat/rendering/tools/toolContentPrimitives';
import { t } from '@/i18n/i18n';

type ToolSnapshot = Pick<ToolCallInfo, 'input' | 'result'> & Partial<Pick<ToolCallInfo, 'status'>>;

type FormOutcome =
  | { readonly status: 'cancelled' }
  | { readonly status: 'submitted'; readonly values: Readonly<Record<string, unknown>> };

function parseOutcome(tool: ToolSnapshot): FormOutcome | null {
  if (tool.status === 'error' || tool.status === 'blocked' || !tool.result) return null;
  try {
    const result: unknown = JSON.parse(tool.result);
    if (typeof result !== 'object' || result === null) return null;
    const { status, values } = result as { status?: unknown; values?: unknown };
    if (status === 'cancelled') return { status };
    if (status === 'submitted' && typeof values === 'object' && values !== null && !Array.isArray(values)) {
      return { status, values: values as Record<string, unknown> };
    }
  } catch {
    // Unparseable results fall back to the raw text.
  }
  return null;
}

/** The form's heading for headers and labels: its title, else the first displayed text. */
export function getAskFormSummary(input: Record<string, unknown>): string {
  if (typeof input.title === 'string' && input.title.trim()) return input.title;
  const components: unknown[] = Array.isArray(input.components) ? input.components : [];
  for (const item of components) {
    const text = typeof item === 'object' && item !== null ? (item as { text?: unknown }).text : undefined;
    if (typeof text === 'string' && text.trim()) return text;
  }
  return '';
}

/** The value a JSON Pointer such as "/user/name" addresses, or undefined when any step is missing. */
function valueAt(values: Readonly<Record<string, unknown>>, pointer: string): unknown {
  let current: unknown = values;
  for (const step of pointer.split('/').slice(1)) {
    if (typeof current !== 'object' || current === null) return undefined;
    current = (current as Record<string, unknown>)[step.replace(/~1/g, '/').replace(/~0/g, '~')];
  }
  return current;
}

/** The pointer an input component writes its answer to; undefined for layout and display components. */
function boundPath(component: AskFormComponent): string | undefined {
  const { value } = component;
  return typeof value === 'object' && value !== null && typeof (value as { path?: unknown }).path === 'string'
    ? (value as { path: string }).path : undefined;
}

function formatValue(component: AskFormComponent, value: unknown): string {
  if (component.component === 'CheckBox') return value === true ? '✓' : '✗';
  if (component.component === 'TextField' && component.variant === 'obscured') return value ? '••••' : '';
  if (component.component === 'TagPicker' && Array.isArray(value)) {
    return value.filter((tag): tag is string => typeof tag === 'string').map(tag => `#${tag}`).join(' ');
  }
  if (component.component === 'ChoicePicker' && Array.isArray(value)) {
    const options = Array.isArray(component.options) ? component.options as { label?: unknown; value?: unknown }[] : [];
    return value.map(item => String(options.find(option => option.value === item)?.label ?? item)).join(', ');
  }
  return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
}

function labelOf(component: AskFormComponent): string {
  return typeof component.label === 'string' ? component.label : component.id;
}

/** One pair per template input for each row of a List, numbered; a List with no rows shows its label alone. */
function renderListRows(fields: HTMLElement, components: readonly AskFormComponent[], list: AskFormComponent, values: Readonly<Record<string, unknown>> | undefined): void {
  const templateId = listTemplateId(list);
  const { path } = list.children as { path: string };
  const found = values === undefined ? undefined : valueAt(values, path);
  const rows: unknown[] = Array.isArray(found) ? found : [];
  if (templateId === undefined || rows.length === 0) {
    fields.createEl('dt', { text: labelOf(list) });
    fields.createEl('dd', { text: '' });
    return;
  }
  const members = subtreeIds(components, templateId);
  const inputs = components.filter(component => members.has(component.id) && boundPath(component) !== undefined);
  rows.forEach((row, index) => {
    const rowValues = isRecord(row) ? row : {};
    for (const input of inputs) {
      fields.createEl('dt', { text: `${index + 1}. ${labelOf(input)}` });
      fields.createEl('dd', { text: formatValue(input, valueAt(rowValues, `/${boundPath(input)!}`)) });
    }
  });
}

/** What was asked and answered, read from the stored call so a reloaded session shows the same card. */
export function renderAskFormContent(container: HTMLElement, tool: ToolSnapshot): void {
  const decoded = decodeAskFormArgs(tool.input);
  const outcome = parseOutcome(tool);
  const root = container.createDiv({ cls: 'claudian-session-tool' });
  if (!decoded.ok || (tool.result && !outcome)) {
    renderLinesExpanded(root, tool.result ?? '', 20);
    return;
  }
  if (outcome?.status === 'cancelled') {
    root.createDiv({ cls: 'claudian-tool-empty', text: t('chat.form.cancelled') });
    return;
  }
  const { components } = decoded.args;
  // A List template's components show as its rows, not as entries of their own.
  const inTemplate = templateMemberIds(components);
  const fields = root.createEl('dl', { cls: 'claudian-session-tool-fields' });
  for (const component of components) {
    if (inTemplate.has(component.id)) continue;
    if (component.component === 'List') {
      renderListRows(fields, components, component, outcome?.values);
      continue;
    }
    const path = boundPath(component);
    if (path === undefined) continue;
    fields.createEl('dt', { text: labelOf(component) });
    fields.createEl('dd', { text: formatValue(component, outcome ? valueAt(outcome.values, path) : undefined) });
  }
}
