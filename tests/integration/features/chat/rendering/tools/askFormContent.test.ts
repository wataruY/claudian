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
  it('shows a request outcome with the question the user asked and the answers so far', () => {
    const card = cardFor(JSON.stringify({ status: 'request', formId: 'form:1', request: 'Why this type?', values: { when: '2026-12-09', atoms: [] } }));

    expect([...card.querySelectorAll('dt')].map(term => term.textContent)).toEqual(['Asked the agent', 'Recorded on', 'Atoms']);
    expect([...card.querySelectorAll('dd')].map(detail => detail.textContent)).toEqual(['Why this type?', '2026-12-09', '']);
  });

  describe('a continuation call', () => {
    const continuation = { formId: 'form:1', update: [{ id: 'name', suggestions: [{ value: 'orca' }] }], reply: 'Added one suggestion.' };
    // The user's answers stay out of the card: a continuation has no components to label them, and an obscured field would print in clear text.
    const answers = { name: 'orca-lab-7', token: 'hunter2', env: ['prod'], atoms: [{ type: ['decision'] }] };

    it('shows its reply and that the form was submitted, never the values', () => {
      const card = cardFor(JSON.stringify({ status: 'submitted', values: answers }), continuation);

      expect([...card.querySelectorAll('dt')].map(term => term.textContent)).toEqual(['Agent reply']);
      expect([...card.querySelectorAll('dd')].map(detail => detail.textContent)).toEqual(['Added one suggestion.']);
      expect(card.textContent).toContain('Submitted');
      for (const secret of ['orca-lab-7', 'hunter2', 'prod', 'decision']) expect(card.textContent).not.toContain(secret);
    });

    it('shows its reply and the request the user asked, never the values', () => {
      const card = cardFor(JSON.stringify({ status: 'request', formId: 'form:1', request: 'Why prod?', values: answers }), continuation);

      expect([...card.querySelectorAll('dt')].map(term => term.textContent)).toEqual(['Agent reply', 'Asked the agent']);
      expect([...card.querySelectorAll('dd')].map(detail => detail.textContent)).toEqual(['Added one suggestion.', 'Why prod?']);
      for (const secret of ['orca-lab-7', 'hunter2']) expect(card.textContent).not.toContain(secret);
    });

    it('shows its reply and the cancelled notice when the form was cancelled', () => {
      const card = cardFor(JSON.stringify({ status: 'cancelled' }), continuation);

      expect([...card.querySelectorAll('dd')].map(detail => detail.textContent)).toEqual(['Added one suggestion.']);
      expect(card.textContent).toContain('Cancelled');
    });

    it('shows only the reply while the continuation has no result yet', () => {
      const card = cardFor(undefined, continuation);

      expect([...card.querySelectorAll('dd')].map(detail => detail.textContent)).toEqual(['Added one suggestion.']);
    });
  });
});
