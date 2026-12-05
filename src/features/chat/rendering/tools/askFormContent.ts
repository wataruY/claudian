import { type AskFormInputComponent, bindingKey, decodeAskFormArgs, isInput } from '@/core/session-tools/askFormSpec';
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

function formatValue(input: AskFormInputComponent, value: unknown): string {
  if (input.component === 'CheckBox') return value === true ? '✓' : '✗';
  if (input.component === 'TextField' && input.variant === 'obscured') return value ? '••••' : '';
  if (input.component === 'ChoicePicker' && Array.isArray(value)) {
    return value.map(item => input.options.find(option => option.value === item)?.label ?? String(item)).join(', ');
  }
  return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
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
  const fields = root.createEl('dl', { cls: 'claudian-session-tool-fields' });
  for (const component of decoded.args.components.filter(isInput)) {
    fields.createEl('dt', { text: component.label ?? component.id });
    const value = outcome ? outcome.values[bindingKey(component.value)] : undefined;
    fields.createEl('dd', { text: formatValue(component, value) });
  }
}
