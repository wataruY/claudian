/** @vitest-environment jsdom */
import '@/providers';

import { axe } from '@test/helpers/accessibility';
import { approvalDecisionOptions } from '@test/helpers/features/chat/approvalDecisionOptions';
import { testDate } from '@test/helpers/testClock';
import { fireEvent, waitFor, within } from '@testing-library/dom';

import type { SessionToolAskFormArgs } from '@/core/session-tools/askFormSpec';
import { SessionInteractions } from '@/features/chat/interactions/SessionInteractions';
import { setLocale, t } from '@/i18n/i18n';

afterEach(() => { vi.useRealTimers(); document.body.replaceChildren(); setLocale('en'); });

const FORM: SessionToolAskFormArgs = {
  title: 'Deploy options',
  components: [
    { id: 'root', component: 'Column', children: ['intro'] },
    { id: 'intro', component: 'Text', text: 'Pick a target' },
  ],
};

function setup() {
  const parent = document.body.createDiv();
  const prompts = new SessionInteractions({ getPromptParentEl: () => parent });
  const approve = (interactionId: string, toolName = 'Bash', description = 'Run it') =>
    prompts.requestApproval({ interactionId, toolName, description, decisionOptions: approvalDecisionOptions() });
  const ask = (interactionId: string, question: string) =>
    prompts.askUserQuestion(interactionId, { questions: [{ question, options: [{ label: 'Yes', description: '' }] }] });
  /** Regions the user can see, in document order. */
  const visibleRegions = () => within(parent).queryAllByRole('region')
    .filter(region => !region.parentElement?.closest('[role="region"]') && !region.classList.contains('claudian-ask-approval-desc'))
    .map(region => region.getAttribute('aria-label'));
  const pager = () => within(parent).queryByRole('group', { name: t('chat.pending.pagerLabel') });
  const next = () => fireEvent.click(within(pager()!).getByRole('button', { name: t('chat.pending.next') }));
  const previous = () => fireEvent.click(within(pager()!).getByRole('button', { name: t('chat.pending.previous') }));
  /** Whether the prompt showing `text` is the one the user sees. */
  const isShown = (text: string) => !within(parent).getByText(text).closest<HTMLElement>('.claudian-ask-question-inline')!.hidden;
  return { parent, prompts, approve, ask, visibleRegions, pager, next, previous, isShown };
}

describe('pending prompt pager', () => {
  it('shows no pager and no change for a lone prompt', async () => {
    const { prompts, approve, visibleRegions, pager } = setup();
    const answer = approve('a');

    expect(pager()).toBeNull();
    expect(visibleRegions()).toEqual([t('chat.approval.title')]);
    prompts.dismiss('a');
    await answer;
  });

  it('shows one prompt at a time and pages between them in arrival order', async () => {
    const { parent, prompts, approve, ask, visibleRegions, pager, next, previous, isShown } = setup();
    const first = approve('a');
    const second = ask('q', 'Which branch?');
    const third = approve('b', 'Write', 'Edit notes.md');

    expect(visibleRegions()).toEqual([t('chat.approval.title')]);
    expect(within(pager()!).getByText('1/3')).toBeTruthy();
    expect(isShown('Which branch?')).toBe(false);

    next();
    expect(visibleRegions()).toEqual([t('chat.questions.title')]);
    expect(isShown('Which branch?')).toBe(true);
    expect(within(pager()!).getByText('2/3')).toBeTruthy();

    next();
    expect(isShown('Edit notes.md')).toBe(true);
    expect(within(pager()!).getByText('3/3')).toBeTruthy();

    // The ends wrap, so both buttons always work.
    next();
    expect(within(pager()!).getByText('1/3')).toBeTruthy();
    previous();
    expect(within(pager()!).getByText('3/3')).toBeTruthy();
    expect(await axe(parent)).toHaveNoViolations();

    prompts.dismissAll();
    await Promise.all([first, second, third]);
    expect(pager()).toBeNull();
  });

  it('keeps an unfocused prompt\'s draft while another one is shown', async () => {
    const { parent, prompts, ask, next, previous, isShown } = setup();
    const first = ask('q1', 'First?');
    const second = ask('q2', 'Second?');
    fireEvent.click(within(parent).getByRole('button', { name: /Yes/ }));

    next();
    previous();

    expect(isShown('First?')).toBe(true);
    prompts.dismissAll();
    await Promise.all([first, second]);
  });

  it('does not take focus for a later arrival, and focuses the first one when nothing was focused', async () => {
    const { prompts, approve, ask, visibleRegions, pager } = setup();
    const first = approve('a');
    const second = ask('q', 'Which branch?');

    expect(visibleRegions()).toEqual([t('chat.approval.title')]);
    expect(within(pager()!).getByText('1/2')).toBeTruthy();
    prompts.dismissAll();
    await Promise.all([first, second]);

    // Nothing is focused after the last one settles, so the next arrival is.
    const third = ask('q2', 'Again?');
    expect(visibleRegions()).toEqual([t('chat.questions.title')]);
    prompts.dismissAll();
    await third;
  });

  it('moves focus to the next remaining prompt in arrival order when the focused one settles', async () => {
    const { parent, prompts, approve, ask, pager, next, isShown } = setup();
    const first = approve('a');
    const second = ask('q', 'Which branch?');
    const third = ask('r', 'Which tag?');
    next();

    prompts.dismiss('q');
    await second;

    expect(isShown('Which tag?')).toBe(true);
    expect(within(pager()!).getByText('2/2')).toBeTruthy();

    // The last one settling leaves the nearest earlier one.
    prompts.dismiss('r');
    await third;
    expect(pager()).toBeNull();
    expect(within(parent).getByRole('region', { name: t('chat.approval.title') })).toHaveProperty('hidden', false);
    prompts.dismissAll();
    await first;
  });

  it('keeps the focus where it is when another prompt settles', async () => {
    const { parent, prompts, approve, ask, pager } = setup();
    const first = approve('a');
    const second = ask('q', 'Which branch?');

    prompts.dismiss('q');
    await second;

    expect(pager()).toBeNull();
    expect(within(parent).getByRole('region', { name: t('chat.approval.title') })).toHaveProperty('hidden', false);
    prompts.dismissAll();
    await first;
  });

  it('focuses a prompt by id, moving keyboard focus into it', async () => {
    const { parent, prompts, approve, ask, pager } = setup();
    const first = approve('a');
    const second = ask('q', 'Which branch?');

    prompts.focus('q');

    expect(within(pager()!).getByText('2/2')).toBeTruthy();
    const region = within(parent).getByRole('region', { name: t('chat.questions.title') });
    expect(region.hidden).toBe(false);
    await waitFor(() => expect(document.activeElement).toBe(region));
    expect(() => prompts.focus('missing')).not.toThrow();
    expect(within(pager()!).getByText('2/2')).toBeTruthy();
    prompts.dismissAll();
    await Promise.all([first, second]);
  });

  it('pages detached forms like any other prompt', async () => {
    const parent = document.body.createDiv();
    const prompts = new SessionInteractions({ getPromptParentEl: () => parent });
    const nativeCancel = new AbortController();
    const run = new AbortController();
    const form = prompts.askForm('f', FORM, run.signal, {
      nativeCancel: nativeCancel.signal, lifetime: new AbortController().signal, send: async () => undefined,
    });
    const approval = prompts.requestApproval({ interactionId: 'a', toolName: 'Bash', description: 'Run it', decisionOptions: approvalDecisionOptions() });
    nativeCancel.abort(); run.abort();
    await form;

    expect(within(parent).getByRole('group', { name: t('chat.pending.pagerLabel') })).toBeTruthy();
    expect(within(parent).getByRole('region', { name: 'Deploy options' })).toHaveProperty('hidden', false);
    prompts.dismissAll();
    await approval;
  });
});

describe('pending snapshots', () => {
  it('stamp when each request became pending and carry a short label per kind', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { prompts, approve, ask } = setup();
    vi.setSystemTime(testDate());
    const since = Date.now();
    const approval = approve('a', 'Bash', `npm   test\n${'x'.repeat(200)}`);
    vi.setSystemTime(testDate({ minutes: 5 }));
    const question = ask('q', 'Which branch?');
    const form = prompts.askForm('f', FORM);
    const untitled = prompts.askForm('g', { components: FORM.components });
    const noText = prompts.askForm('h', { components: [{ id: 'root', component: 'Column', children: [] }] });

    const [a, q, f, g, h] = prompts.listPending();
    expect(a.since).toBe(since);
    expect(q.since).toBe(since + 5 * 60_000);
    expect(a.label.startsWith('Bash: npm test xxx')).toBe(true);
    expect(a.label.length).toBeLessThanOrEqual(80);
    expect(a.label.endsWith('…')).toBe(true);
    expect(q.label).toBe('Which branch?');
    expect(f.label).toBe('Deploy options');
    expect(g.label).toBe('Pick a target');
    expect(h.label).toBe(t('chat.form.title'));
    expect(f).toMatchObject({ kind: 'form', form: { title: 'Deploy options', componentCount: 2 } });
    prompts.dismissAll();
    await Promise.all([approval, question, form, untitled, noText]);
  });
});
