import type { LateFormMessage } from '@/features/chat/interactions/FormLifecycle';

/**
 * The user message a late form message arrives as. The title and formId are XML attributes, so quotes
 * and markup are escaped. A request names the formId, which the agent continues the form by.
 */
export function lateFormText(message: LateFormMessage): string {
  const title = message.title === undefined ? '' : ` title="${escapeAttribute(message.title)}"`;
  if (message.kind === 'answer') return `<form_response${title}>${JSON.stringify({ values: message.values })}</form_response>`;
  const formId = ` formId="${escapeAttribute(message.formId)}"`;
  return `<form_request${formId}${title}>${JSON.stringify({ request: message.request, values: message.values })}</form_request>`;
}

function escapeAttribute(value: string): string {
  return value.replace(/[&"<>]/g, char => ({ '&': '&amp;', '"': '&quot;', '<': '&lt;', '>': '&gt;' })[char]!);
}
