import { isRecord, LIST_COMPONENT, listTemplateId, subtreeIds, templateMemberIds, valueAt } from '@/core/session-tools/askFormLists';
import { type AskFormComponent, decodeAskFormCall } from '@/core/session-tools/askFormSpec';
import { isWebUrl, notePathWithoutMd } from '@/core/session-tools/obsidianNote';
import type { ToolCallInfo } from '@/core/types';
import { renderLinesExpanded } from '@/features/chat/rendering/tools/toolContentPrimitives';
import { t } from '@/i18n/i18n';

type ToolSnapshot = Pick<ToolCallInfo, 'input' | 'result'> & Partial<Pick<ToolCallInfo, 'status'>>;

type FormOutcome =
  | { readonly status: 'cancelled' }
  | { readonly status: 'submitted'; readonly values: Readonly<Record<string, unknown>> }
  | { readonly status: 'request'; readonly request: string; readonly values: Readonly<Record<string, unknown>> };

function parseOutcome(tool: ToolSnapshot): FormOutcome | null {
  if (tool.status === 'error' || tool.status === 'blocked' || !tool.result) return null;
  try {
    const result: unknown = JSON.parse(tool.result);
    if (typeof result !== 'object' || result === null) return null;
    const { status, values, request } = result as { status?: unknown; values?: unknown; request?: unknown };
    if (status === 'cancelled') return { status };
    if (typeof values !== 'object' || values === null || Array.isArray(values)) return null;
    if (status === 'submitted') return { status, values: values as Record<string, unknown> };
    if (status === 'request' && typeof request === 'string') return { status, request, values: values as Record<string, unknown> };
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
  if (component.component === 'NotePicker' && Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === 'string').map(item => (isWebUrl(item) ? item : `[[${notePathWithoutMd(item)}]]`)).join(' ');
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
  const { path } = list.children as { path: string };
  const found = values === undefined ? undefined : valueAt(values, path);
  const rows: unknown[] = Array.isArray(found) ? found : [];
  if (rows.length === 0) {
    fields.createEl('dt', { text: labelOf(list) });
    fields.createEl('dd', { text: '' });
    return;
  }
  // The decoder accepts a List only with its template, so the template id is always there.
  const members = subtreeIds(components, listTemplateId(list)!);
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
  const decoded = decodeAskFormCall(tool.input);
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
  if ('formId' in decoded.call) {
    renderContinuation(root, decoded.call.input, outcome);
    return;
  }
  const { components } = decoded.call;
  // A List template's components show as its rows, not as entries of their own.
  const inTemplate = templateMemberIds(components);
  const fields = root.createEl('dl', { cls: 'claudian-session-tool-fields' });
  if (outcome?.status === 'request') appendRequest(fields, outcome.request);
  for (const component of components) {
    if (inTemplate.has(component.id)) continue;
    if (component.component === LIST_COMPONENT) {
      renderListRows(fields, components, component, outcome?.values);
      continue;
    }
    const path = boundPath(component);
    if (path === undefined) continue;
    fields.createEl('dt', { text: labelOf(component) });
    fields.createEl('dd', { text: formatValue(component, outcome ? valueAt(outcome.values, path) : undefined) });
  }
}

function appendRequest(fields: HTMLElement, request: string): void {
  fields.createEl('dt', { text: t('chat.form.requested') });
  fields.createEl('dd', { text: request });
}

/**
 * A continuation names its form by formId and carries no components, so nothing labels its answers:
 * each key is its label, and the reply that came with the update shows first.
 */
function renderContinuation(root: HTMLElement, input: Readonly<Record<string, unknown>>, outcome: FormOutcome | null): void {
  const fields = root.createEl('dl', { cls: 'claudian-session-tool-fields' });
  if (typeof input.reply === 'string' && input.reply !== '') {
    fields.createEl('dt', { text: t('chat.form.reply.label') });
    fields.createEl('dd', { text: input.reply });
  }
  if (outcome?.status === 'request') appendRequest(fields, outcome.request);
  if (outcome?.status === 'submitted' || outcome?.status === 'request') {
    for (const [key, value] of Object.entries(outcome.values)) appendAnswer(fields, key, value);
  }
}

/** A List's rows read as "1. type" pairs; every other value is shown as plain text. */
function appendAnswer(fields: HTMLElement, label: string, value: unknown): void {
  if (Array.isArray(value) && value.some(isRecord)) {
    value.forEach((row: unknown, index: number) => {
      if (!isRecord(row)) return;
      for (const [key, inner] of Object.entries(row)) appendAnswer(fields, `${index + 1}. ${key}`, inner);
    });
    return;
  }
  fields.createEl('dt', { text: label });
  fields.createEl('dd', { text: answerText(value) });
}

function answerText(value: unknown): string {
  if (value === true) return '✓';
  if (value === false) return '✗';
  if (typeof value === 'string' || typeof value === 'number') return String(value);
  return Array.isArray(value) ? value.map(answerText).join(', ') : '';
}
