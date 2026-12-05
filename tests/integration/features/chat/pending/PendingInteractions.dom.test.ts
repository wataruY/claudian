/** @vitest-environment jsdom */
import '@/providers';

import { approvalDecisionOptions } from '@test/helpers/features/chat/approvalDecisionOptions';
import { testDate } from '@test/helpers/testClock';
import { fireEvent, waitFor, within } from '@testing-library/dom';
import type { App } from 'obsidian';

import { SessionInteractions } from '@/features/chat/interactions/SessionInteractions';
import { PendingInteractions, type PendingInteractionsSession } from '@/features/chat/pending/PendingInteractions';
import { setLocale, t } from '@/i18n/i18n';

afterEach(() => { vi.useRealTimers(); document.body.replaceChildren(); setLocale('en'); });

/** A session with a real interaction store shown in its own prompt parent. */
function session(conversationId: string | null) {
  const parent = document.body.createDiv();
  const inlinePrompts = new SessionInteractions({ getPromptParentEl: () => parent });
  const runtime: PendingInteractionsSession = { conversationId, peekModel: { inlinePrompts } };
  const ask = (interactionId: string, question: string) =>
    inlinePrompts.askUserQuestion(interactionId, { questions: [{ question, options: [{ label: 'Yes', description: '' }] }] });
  return { parent, inlinePrompts, runtime, ask };
}

function setup(sessions: Record<string, ReturnType<typeof session>>, reveal = vi.fn(async (_id: string) => undefined)) {
  const app = { keymap: { pushScope: vi.fn(), popScope: vi.fn() } } as unknown as App;
  const pending = new PendingInteractions({
    app,
    sessions: {
      getAll: () => Object.values(sessions).map(entry => entry.runtime),
      get: id => sessions[id]?.runtime ?? null,
    },
    titleOf: id => `Title of ${id}`,
    reveal,
  });
  return { pending, reveal };
}

describe('pending requests across sessions', () => {
  it('lists every pending request of every session with its title, kind, label and age, oldest first', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const one = session('one');
    const two = session('two');
    const draft = session(null);
    const { pending } = setup({ one, two, draft });
    vi.setSystemTime(testDate());
    const first = two.ask('q2', 'Which tag?');
    vi.setSystemTime(testDate({ minutes: 3 }));
    const second = one.inlinePrompts.requestApproval({ interactionId: 'a1', toolName: 'Bash', description: 'Run tests', decisionOptions: approvalDecisionOptions() });
    const third = one.ask('q1', 'Which branch?');
    // A draft has no conversation to go to.
    const unreachable = draft.ask('d', 'Draft question?');

    expect(pending.list()).toEqual([
      { sessionId: 'two', sessionTitle: 'Title of two', interactionId: 'q2', kind: 'question', label: 'Which tag?', since: testDate().getTime() },
      { sessionId: 'one', sessionTitle: 'Title of one', interactionId: 'a1', kind: 'approval', label: 'Bash: Run tests', since: testDate({ minutes: 3 }).getTime() },
      { sessionId: 'one', sessionTitle: 'Title of one', interactionId: 'q1', kind: 'question', label: 'Which branch?', since: testDate({ minutes: 3 }).getTime() },
    ]);
    for (const entry of [one, two, draft]) entry.inlinePrompts.dismissAll();
    await Promise.all([first, second, third, unreachable]);
    expect(pending.list()).toEqual([]);
  });

  it('opens a list in the modal, and choosing an entry reveals its session and then focuses that request', async () => {
    const one = session('one');
    const two = session('two');
    const order: string[] = [];
    const { pending, reveal } = setup({ one, two }, vi.fn(async (id: string) => { order.push(`reveal:${id}`); }));
    const first = one.ask('q1', 'Which branch?');
    const second = one.ask('q2', 'Which tag?');
    const third = two.ask('q3', 'Which file?');
    const focus = vi.spyOn(one.inlinePrompts, 'focus').mockImplementation(id => { order.push(`focus:${id}`); });

    pending.createCommand().callback!();
    const list = within(document.body.querySelector<HTMLElement>('.prompt-results')!);
    expect(list.getAllByRole('option')).toHaveLength(3);
    expect(list.getByText('Title of two · now', { exact: false })).toBeTruthy();
    fireEvent.input(document.body.querySelector('.prompt-input')!, { target: { value: 'tag' } });
    await waitFor(() => expect(list.getAllByRole('option')).toHaveLength(1));
    fireEvent.click(list.getByRole('option'));

    await waitFor(() => expect(focus).toHaveBeenCalledWith('q2'));
    expect(reveal).toHaveBeenCalledWith('one');
    expect(order).toEqual(['reveal:one', 'focus:q2']);
    expect(document.body.querySelector('.prompt-results')).toBeNull();
    for (const entry of [one, two]) entry.inlinePrompts.dismissAll();
    await Promise.all([first, second, third]);
  });

  it('shows the chosen request in its session, in front of the others', async () => {
    const one = session('one');
    const { pending } = setup({ one });
    const first = one.ask('q1', 'Which branch?');
    const second = one.ask('q2', 'Which tag?');

    await pending.choose(pending.list()[1]);

    expect(within(one.parent).getByRole('group', { name: t('chat.pending.pagerLabel') })).toBeTruthy();
    expect(within(one.parent).getByText('Which tag?').closest<HTMLElement>('.claudian-ask-question-inline')!.hidden).toBe(false);
    expect(within(one.parent).getByText('Which branch?').closest<HTMLElement>('.claudian-ask-question-inline')!.hidden).toBe(true);
    one.inlinePrompts.dismissAll();
    await Promise.all([first, second]);
  });

  it('says so when nothing is pending', () => {
    const { pending } = setup({});
    pending.open();
    expect(within(document.body).getByText(t('chat.pending.empty'))).toBeTruthy();
  });

  it('counts every pending request in a status bar item that is hidden at zero and opens the list', async () => {
    const one = session('one');
    const two = session('two');
    const { pending } = setup({ one, two });
    const statusEl = document.body.createDiv();
    pending.mountStatusItem(statusEl);
    expect(statusEl.classList.contains('claudian-hidden')).toBe(true);

    const first = one.ask('q1', 'Which branch?');
    const second = two.ask('q2', 'Which tag?');
    pending.refresh();
    expect(statusEl.classList.contains('claudian-hidden')).toBe(false);
    expect(statusEl.textContent).toBe(t('chat.pending.statusBar', { count: 2 }));
    expect(statusEl.getAttribute('aria-label')).toBe(t('chat.pending.statusBarLabel', { count: 2 }));

    fireEvent.keyDown(statusEl, { key: 'Enter' });
    expect(document.body.querySelectorAll('.suggestion-item')).toHaveLength(2);

    one.inlinePrompts.dismissAll();
    two.inlinePrompts.dismissAll();
    await Promise.all([first, second]);
    pending.refresh();
    expect(statusEl.classList.contains('claudian-hidden')).toBe(true);
  });
});
