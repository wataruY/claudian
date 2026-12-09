/** @vitest-environment jsdom */

import type { ToolCallInfo } from '@/core/types';
import { renderAskFormContent } from '@/features/chat/rendering/tools/askFormContent';

const FORM = {
  title: 'Record',
  components: [
    { id: 'root', component: 'Column', children: ['when', 'atoms'] },
    { id: 'when', component: 'DateTimeInput', label: 'Recorded on', value: { path: '/when' }, enableDate: true },
    { id: 'atoms', component: 'List', label: 'Atoms', children: { componentId: 'row', path: '/atoms' } },
    { id: 'row', component: 'Column', children: ['type', 'body'] },
    { id: 'type', component: 'ChoicePicker', label: 'Type', variant: 'mutuallyExclusive', options: [{ label: 'Decision', value: 'decision' }, { label: 'Finding', value: 'finding' }], value: { path: 'type' } },
    { id: 'body', component: 'TextField', label: 'Body', value: { path: 'body' } },
  ],
};

function cardFor(result: string | undefined, input: unknown = FORM): HTMLElement {
  const container = document.body.createDiv();
  const tool: Pick<ToolCallInfo, 'input' | 'result' | 'status'> = { input: input as Record<string, unknown>, result, status: 'completed' };
  renderAskFormContent(container, tool);
  return container;
}

describe('askFormContent', () => {
  afterEach(() => { document.body.replaceChildren(); });

  it('shows each row of a List with its template inputs in order, not the template as separate entries', () => {
    const card = cardFor(JSON.stringify({
      status: 'submitted',
      values: { when: '2026-12-09', atoms: [{ type: ['decision'], body: 'Use the vault' }, { type: ['finding'], body: '' }] },
    }));

    const terms = [...card.querySelectorAll('dt')].map(term => term.textContent);
    const details = [...card.querySelectorAll('dd')].map(detail => detail.textContent);
    expect(terms).toEqual(['Recorded on', '1. Type', '1. Body', '2. Type', '2. Body']);
    expect(details).toEqual(['2026-12-09', 'Decision', 'Use the vault', 'Finding', '']);
  });

  it('shows the label alone for a List with no rows', () => {
    const card = cardFor(JSON.stringify({ status: 'submitted', values: { when: '', atoms: [] } }));

    expect([...card.querySelectorAll('dt')].map(term => term.textContent)).toEqual(['Recorded on', 'Atoms']);
  });

  it('shows only the cancelled notice for a cancelled form', () => {
    const card = cardFor(JSON.stringify({ status: 'cancelled' }));

    expect(card.querySelector('dt')).toBeNull();
    expect(card.textContent).toContain('Cancelled');
  });
});
