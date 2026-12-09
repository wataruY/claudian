/** @vitest-environment jsdom */

import { axe } from '@test/helpers/accessibility';
import { fireEvent, waitFor, within } from '@testing-library/dom';
import { Notice } from 'obsidian';

import type { SessionToolAskFormArgs } from '@/core/session-tools/askFormSpec';
import { SessionInteractions } from '@/features/chat/interactions/SessionInteractions';
import { setLocale, t } from '@/i18n/i18n';

afterEach(() => { document.body.replaceChildren(); setLocale('en'); });

const FORM: SessionToolAskFormArgs = {
  title: 'Deploy options',
  components: [
    { id: 'root', component: 'Column', children: ['intro', 'card', 'when', 'level'] },
    { id: 'intro', component: 'Text', text: 'Pick a target', variant: 'h3' },
    { id: 'card', component: 'Card', child: 'fields' },
    { id: 'fields', component: 'Column', children: ['env', 'tags', 'name', 'ok'] },
    {
      id: 'env', component: 'ChoicePicker', label: 'Environment', value: { path: '/env' },
      options: [{ label: 'Staging', value: 'staging' }, { label: 'Prod', value: 'prod' }],
    },
    {
      id: 'tags', component: 'ChoicePicker', label: 'Tags', variant: 'multipleSelection', displayStyle: 'chips',
      options: [{ label: 'Fast', value: 'fast' }, { label: 'Safe', value: 'safe' }], value: { path: '/tags' },
    },
    {
      id: 'name', component: 'TextField', label: 'Release name', value: { path: '/name' },
      checks: [{ condition: { call: 'regex', args: { value: { path: '/name' }, pattern: '^[a-z]+$' } }, message: 'Lowercase letters only' }],
    },
    { id: 'ok', component: 'CheckBox', label: 'Notify the team', value: { path: '/ok' } },
    { id: 'when', component: 'DateTimeInput', label: 'Deploy on', value: { path: '/when' }, enableDate: true },
    { id: 'level', component: 'Slider', label: 'Replicas', min: 1, max: 9, value: { path: '/level' } },
  ],
  data: { env: ['staging'] },
};

/** A stand-in for the chat around the form: records what its Markdown renderer was given and released, and serves vault tags. */
function fakeHost(tags: Record<string, number> = {}) {
  const rendered: { el: HTMLElement; markdown: string }[] = [];
  const released: HTMLElement[] = [];
  return {
    rendered,
    released,
    host: {
      vaultTags: () => new Map(Object.entries(tags)),
      vaultFiles: () => [],
      render: (el: HTMLElement, markdown: string) => { rendered.push({ el, markdown }); el.setText(`[md] ${markdown}`); },
      release: (container: HTMLElement) => { released.push(container); },
    },
  };
}

function open(form: SessionToolAskFormArgs = FORM, signal?: AbortSignal, host?: ReturnType<typeof fakeHost>['host']) {
  const parent = document.body.createDiv();
  const prompts = new SessionInteractions({ getPromptParentEl: () => parent, formHost: host });
  const result = prompts.askForm('form-1', form, signal);
  const region = within(parent).getByRole('region', { name: form.title ?? t('chat.form.title') });
  return { parent, prompts, result, region };
}

const submit = (region: HTMLElement) => fireEvent.click(within(region).getByRole('button', { name: t('chat.form.submit') }));

describe('A2UI form prompt', () => {
  it('renders every component with an accessible name and starts from the data model', async () => {
    const { parent, prompts, region } = open();

    expect(within(region).getByRole('heading', { level: 3, name: 'Pick a target' })).toBeTruthy();
    expect(within(region).getByRole('textbox', { name: 'Release name' })).toBeTruthy();
    expect(within(region).getByRole('checkbox', { name: 'Notify the team' })).toBeTruthy();
    expect(within(region).getByRole('radio', { name: 'Staging' })).toHaveProperty('checked', true);
    expect(within(region).getByRole('radio', { name: 'Prod' })).toHaveProperty('checked', false);
    expect(within(region).getByRole('button', { name: 'Fast' }).getAttribute('aria-pressed')).toBe('false');
    expect(within(region).getByLabelText('Deploy on')).toHaveProperty('type', 'date');
    expect(within(region).getByRole('slider', { name: 'Replicas' })).toHaveProperty('value', '1');
    for (const button of within(region).getAllByRole('button')) expect(button.getAttribute('type')).toBe('button');
    expect(await axe(parent)).toHaveNoViolations();
    prompts.dismissAll();
  });

  it('returns every bound key with what the user entered', async () => {
    const { prompts, result, region } = open();

    fireEvent.input(within(region).getByRole('textbox', { name: 'Release name' }), { target: { value: 'orca' } });
    fireEvent.click(within(region).getByRole('checkbox', { name: 'Notify the team' }));
    fireEvent.click(within(region).getByRole('radio', { name: 'Prod' }));
    fireEvent.click(within(region).getByRole('button', { name: 'Safe' }));
    fireEvent.click(within(region).getByRole('button', { name: 'Fast' }));
    fireEvent.input(within(region).getByLabelText('Deploy on'), { target: { value: '2026-12-25' } });
    fireEvent.input(within(region).getByRole('slider', { name: 'Replicas' }), { target: { value: '4' } });
    submit(region);

    await expect(result).resolves.toEqual({
      status: 'submitted',
      values: { env: ['prod'], tags: ['fast', 'safe'], name: 'orca', ok: true, when: '2026-12-25', level: 4 },
    });
    expect(region.isConnected).toBe(false);
    expect(prompts.pendingCount).toBe(0);
  });

  it('blocks submit while a field fails its regex check and accepts the corrected value', async () => {
    const { parent, prompts, result, region } = open();
    const field = within(region).getByRole('textbox', { name: 'Release name' });

    fireEvent.input(field, { target: { value: 'Not Valid 1' } });
    submit(region);

    expect(prompts.pendingCount).toBe(1);
    expect(region.isConnected).toBe(true);
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(within(region).getByText('Lowercase letters only').closest('[role="alert"]')).toBeTruthy();
    expect(document.activeElement).toBe(field);
    expect(await axe(parent)).toHaveNoViolations();

    fireEvent.input(field, { target: { value: 'valid' } });
    expect(field.getAttribute('aria-invalid')).toBeNull();
    submit(region);
    await expect(result).resolves.toMatchObject({ status: 'submitted', values: { name: 'valid' } });
  });

  it('takes Escape routed from the view only while focus is inside the form', async () => {
    const { prompts, result, region } = open();

    expect(prompts.handleEscape()).toBe(false);
    expect(region.isConnected).toBe(true);

    within(region).getAllByRole('textbox')[0].focus();
    expect(prompts.handleEscape()).toBe(true);
    await expect(result).resolves.toEqual({ status: 'cancelled' });
  });

  it.each([
    ['the Cancel button', (region: HTMLElement) => fireEvent.click(within(region).getByRole('button', { name: t('common.cancel') }))],
    ['Escape', (region: HTMLElement) => fireEvent.keyDown(region, { key: 'Escape' })],
  ])('resolves cancelled and closes the form on %s', async (_label, cancel) => {
    const { prompts, result, region } = open();

    cancel(region);

    await expect(result).resolves.toEqual({ status: 'cancelled' });
    expect(region.isConnected).toBe(false);
    expect(prompts.pendingCount).toBe(0);
  });

  it('resolves cancelled and removes the form when the call is aborted or the turn stops', async () => {
    const controller = new AbortController();
    const aborted = open(FORM, controller.signal);
    controller.abort();
    await expect(aborted.result).resolves.toEqual({ status: 'cancelled' });
    expect(aborted.region.isConnected).toBe(false);
    expect(aborted.prompts.pendingCount).toBe(0);

    const stopped = open();
    stopped.prompts.dismissAll();
    await expect(stopped.result).resolves.toEqual({ status: 'cancelled' });
    expect(stopped.region.isConnected).toBe(false);

    const parent = document.body.createDiv();
    const prompts = new SessionInteractions({ getPromptParentEl: () => parent });
    await expect(prompts.askForm('late', FORM, controller.signal)).resolves.toEqual({ status: 'cancelled' });
    expect(within(parent).queryByRole('region')).toBeNull();
  });

  it('snapshots a pending form for clients and refuses to answer it as a question', async () => {
    const { prompts, result } = open();

    expect(prompts.listPending()).toEqual([{
      interactionId: 'form-1', kind: 'form', questions: [], form: { title: 'Deploy options', componentCount: FORM.components.length },
      since: expect.any(Number), label: 'Deploy options',
    }]);
    await expect(prompts.answer('form-1', { any: 'thing' })).rejects.toThrow(/form/);
    expect(prompts.pendingCount).toBe(1);

    prompts.dismiss('form-1');
    await expect(result).resolves.toEqual({ status: 'cancelled' });
    expect(prompts.listPending()).toEqual([]);
  });

  it('keeps what was typed when the presentation is detached and mounted again', async () => {
    const { parent, prompts, result, region } = open();
    fireEvent.input(within(region).getByRole('textbox', { name: 'Release name' }), { target: { value: 'draft' } });

    prompts.detachPresentation();
    expect(region.isConnected).toBe(false);
    prompts.setActive(true);

    const remounted = within(parent).getByRole('region', { name: 'Deploy options' });
    await waitFor(() => expect(within(remounted).getByRole('textbox', { name: 'Release name' })).toHaveProperty('value', 'draft'));
    submit(remounted);
    await expect(result).resolves.toMatchObject({ values: { name: 'draft' } });
  });
});

describe('A2UI form checks and bindings', () => {
  const CHECKED: SessionToolAskFormArgs = {
    title: 'Contact',
    components: [
      { id: 'root', component: 'Column', children: ['hello', 'name', 'email', 'terms'] },
      { id: 'hello', component: 'Text', text: { call: 'formatString', args: { value: 'Hello ${/user/name}' } } },
      { id: 'name', component: 'TextField', label: 'Your name', value: { path: '/user/name' } },
      {
        id: 'email', component: 'TextField', label: 'Email', value: { path: '/user/email' },
        checks: [
          { condition: { call: 'required', args: { value: { path: '/user/email' } } }, message: 'Email is required' },
          { condition: { call: 'email', args: { value: { path: '/user/email' } } }, message: 'Not an email address' },
        ],
      },
      {
        id: 'terms', component: 'CheckBox', label: 'I agree', value: { path: '/agree' },
        checks: [{ condition: { path: '/agree' }, message: 'Accept the terms' }],
      },
    ],
    data: { user: { name: 'Ann' } },
  };

  it('blocks submit with the message of each failed check and lets a corrected form through', async () => {
    const { parent, prompts, result, region } = open(CHECKED);
    const email = within(region).getByRole('textbox', { name: 'Email' });

    submit(region);

    expect(prompts.pendingCount).toBe(1);
    expect(email.getAttribute('aria-invalid')).toBe('true');
    expect(within(region).getByText('Email is required')).toBeTruthy();
    expect(within(region).getByText('Accept the terms')).toBeTruthy();
    expect(document.activeElement).toBe(email);
    expect(await axe(parent)).toHaveNoViolations();

    fireEvent.input(email, { target: { value: 'nope' } });
    expect(within(region).queryByText('Email is required')).toBeNull();
    expect(within(region).getByText('Not an email address')).toBeTruthy();

    fireEvent.input(email, { target: { value: 'ann@example.com' } });
    fireEvent.click(within(region).getByRole('checkbox', { name: 'I agree' }));
    expect(email.getAttribute('aria-invalid')).toBeNull();
    submit(region);

    await expect(result).resolves.toEqual({
      status: 'submitted',
      values: { user: { name: 'Ann', email: 'ann@example.com' }, agree: true },
    });
  });

  it('shows formatString text that follows the data it reads', () => {
    const { region } = open(CHECKED);
    expect(within(region).getByText('Hello Ann')).toBeTruthy();

    fireEvent.input(within(region).getByRole('textbox', { name: 'Your name' }), { target: { value: 'Bo' } });

    expect(within(region).getByText('Hello Bo')).toBeTruthy();
  });

  it('keeps shown problems and drafts across a detach and mount', async () => {
    const { parent, prompts, region } = open(CHECKED);
    fireEvent.input(within(region).getByRole('textbox', { name: 'Your name' }), { target: { value: 'Cy' } });

    prompts.detachPresentation();
    prompts.setActive(true);

    const remounted = within(parent).getByRole('region', { name: 'Contact' });
    await waitFor(() => expect(within(remounted).getByText('Hello Cy')).toBeTruthy());
    submit(remounted);
    expect(within(remounted).getByText('Email is required')).toBeTruthy();
  });

  it('renders a template list once per data item and writes each answer under its own item', async () => {
    const { prompts, result, region } = open({
      components: [
        { id: 'root', component: 'Column', children: { componentId: 'row', path: '/guests' } },
        { id: 'row', component: 'TextField', label: 'Guest', value: { path: 'name' } },
      ],
      data: { guests: [{ name: 'Ann' }, { name: 'Bo' }] },
    });
    const [first, second] = within(region).getAllByRole('textbox', { name: 'Guest' });
    expect(first).toHaveProperty('value', 'Ann');

    fireEvent.input(second!, { target: { value: 'Cy' } });
    submit(region);

    await expect(result).resolves.toEqual({ status: 'submitted', values: { guests: [{ name: 'Ann' }, { name: 'Cy' }] } });
    expect(prompts.pendingCount).toBe(0);
  });
});

describe('A2UI form after the harness gives up on the call', () => {
  /** A form whose call is bound to a run signal, a harness cancellation, and a late-answer path. */
  function openLate(send: (values: Record<string, unknown>) => Promise<void> = async () => undefined) {
    const run = new AbortController();
    const nativeCancel = new AbortController();
    const lifetime = new AbortController();
    const parent = document.body.createDiv();
    const prompts = new SessionInteractions({ getPromptParentEl: () => parent });
    const sent: Record<string, unknown>[] = [];
    const result = prompts.askForm('form-1', FORM, run.signal, {
      nativeCancel: nativeCancel.signal, lifetime: lifetime.signal,
      send: async message => { sent.push(message.values as Record<string, unknown>); await send(message.values as Record<string, unknown>); },
    });
    const region = () => within(parent).getByRole('region', { name: FORM.title! });
    /** What the harness timing out does: the native signal aborts and, merged in, so does the run signal. */
    const harnessGivesUp = () => { nativeCancel.abort(); run.abort(); };
    return { run, lifetime, parent, prompts, result, region, sent, harnessGivesUp };
  }

  it('keeps the form open and pending, with a note that the answer goes as a new message', async () => {
    const { prompts, result, region, harnessGivesUp } = openLate();

    harnessGivesUp();

    await expect(result).resolves.toEqual({ status: 'cancelled' });
    expect(prompts.pendingCount).toBe(1);
    expect(within(region()).getByText(t('chat.form.detachedNote'))).toBeTruthy();
    prompts.dismissAll();
  });

  it('delivers the submitted values once and closes the form', async () => {
    const { prompts, region, sent, harnessGivesUp } = openLate();
    harnessGivesUp();

    fireEvent.input(within(region()).getByRole('textbox', { name: 'Release name' }), { target: { value: 'orca' } });
    submit(region());

    await waitFor(() => expect(prompts.pendingCount).toBe(0));
    expect(sent).toEqual([{ env: ['staging'], tags: [], name: 'orca', ok: false, when: '', level: 1 }]);
  });

  it('survives the run ending and the turn being aborted after the harness gave up', async () => {
    const { prompts, parent, run, harnessGivesUp } = openLate();
    harnessGivesUp();
    run.abort(new Error('turn ended'));
    await Promise.resolve();

    expect(prompts.pendingCount).toBe(1);
    expect(within(parent).getByRole('region', { name: FORM.title! }).isConnected).toBe(true);
    prompts.dismissAll();
  });

  it('cancels when Stop aborts the run without a native cancellation', async () => {
    const { prompts, result, run, parent } = openLate();

    run.abort();

    await expect(result).resolves.toEqual({ status: 'cancelled' });
    expect(prompts.pendingCount).toBe(0);
    expect(within(parent).queryByRole('region')).toBeNull();
  });

  it('cancels a detached form when its binding is released', async () => {
    const { prompts, lifetime, parent, harnessGivesUp } = openLate();
    harnessGivesUp();

    lifetime.abort();

    expect(prompts.pendingCount).toBe(0);
    expect(within(parent).queryByRole('region')).toBeNull();
  });

  it('closes without sending when the user cancels a detached form', async () => {
    const { prompts, region, sent, harnessGivesUp } = openLate();
    harnessGivesUp();

    fireEvent.click(within(region()).getByRole('button', { name: t('common.cancel') }));

    expect(prompts.pendingCount).toBe(0);
    expect(sent).toEqual([]);
  });

  it('tells the user when delivery fails and keeps the form open for another try', async () => {
    vi.mocked(Notice).mockClear();
    let fail = true;
    const { prompts, region, sent, harnessGivesUp } = openLate(async () => { if (fail) throw new Error('Mailbox full'); });
    harnessGivesUp();

    fireEvent.input(within(region()).getByRole('textbox', { name: 'Release name' }), { target: { value: 'orca' } });
    submit(region());
    await waitFor(() => expect(Notice).toHaveBeenCalledWith(t('chat.form.sendFailed', { error: 'Mailbox full' })));
    expect(prompts.pendingCount).toBe(1);

    fail = false;
    submit(region());
    await waitFor(() => expect(prompts.pendingCount).toBe(0));
    expect(sent).toHaveLength(2);
  });

  it('stops blocking the session once detached, while still counting as pending until it is answered', async () => {
    let finishSend!: () => void;
    const { prompts, region, harnessGivesUp } = openLate(() => new Promise<void>(resolve => { finishSend = resolve; }));
    expect(prompts.blockingCount).toBe(1);

    harnessGivesUp();
    expect(prompts.pendingCount).toBe(1);
    expect(prompts.blockingCount).toBe(0);

    fireEvent.input(within(region()).getByRole('textbox', { name: 'Release name' }), { target: { value: 'orca' } });
    submit(region());
    // Delivering is the same wait as detached, with a send in flight.
    expect(prompts.blockingCount).toBe(0);
    expect(prompts.pendingCount).toBe(1);
    finishSend();
    await waitFor(() => expect(prompts.pendingCount).toBe(0));
  });
});

describe('A2UI form Markdown descriptions', () => {
  it('shows an Explained description above its child and writes the child\'s answer', async () => {
    const md = fakeHost();
    const { prompts, result, region } = open({
      components: [
        { id: 'root', component: 'Explained', child: 'ok', description: 'Look at ![[shot.png]]' },
        { id: 'ok', component: 'CheckBox', label: 'Looks fine', value: { path: '/ok' } },
      ],
    }, undefined, md.host);

    expect(md.rendered.map(item => item.markdown)).toEqual(['Look at ![[shot.png]]']);
    const description = md.rendered[0].el;
    expect(description.classList.contains('claudian-a2ui-explained-description')).toBe(true);
    const checkbox = within(region).getByRole('checkbox', { name: 'Looks fine' });
    expect(description.compareDocumentPosition(checkbox) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    fireEvent.click(checkbox);
    submit(region);
    await expect(result).resolves.toEqual({ status: 'submitted', values: { ok: true } });
    prompts.dismissAll();
  });

  it('renders a description again when the data it reads changes', () => {
    const md = fakeHost();
    const { prompts, region } = open({
      components: [
        { id: 'root', component: 'Explained', child: 'name', description: { call: 'formatString', args: { value: 'Hello ${/name}' } } },
        { id: 'name', component: 'TextField', label: 'Name', value: { path: '/name' } },
      ],
    }, undefined, md.host);

    fireEvent.input(within(region).getByRole('textbox', { name: 'Name' }), { target: { value: 'orca' } });
    expect(md.rendered.map(item => item.markdown)).toEqual(['Hello ', 'Hello orca']);
    prompts.dismissAll();
  });

  it('releases what it rendered when the presentation is dropped', () => {
    const md = fakeHost();
    const { parent, prompts } = open({
      components: [
        { id: 'root', component: 'Explained', child: 'ok', description: 'Hi' },
        { id: 'ok', component: 'CheckBox', label: 'OK', value: { path: '/ok' } },
      ],
    }, undefined, md.host);
    const root = parent.querySelector<HTMLElement>('.claudian-a2ui-form')!;

    prompts.detachPresentation();
    expect(md.released).toContain(root);
    expect(parent.querySelector('.claudian-a2ui-form')).toBeNull();
    prompts.dismissAll();
  });

  const OPTIONS: SessionToolAskFormArgs = {
    components: [
      {
        id: 'root', component: 'ChoicePicker', label: 'Layout', variant: 'multipleSelection', displayStyle: 'chips',
        value: { path: '/layout' },
        options: [
          { label: 'Grid', value: 'grid', description: '![[grid.png]] Even columns' },
          { label: 'List', value: 'list', description: 'One per row' },
        ],
      },
    ],
  };

  it('renders options with descriptions as cards that are chosen by clicking anywhere on them', async () => {
    const md = fakeHost();
    const { prompts, result, region } = open(OPTIONS, undefined, md.host);

    expect(md.rendered.map(item => item.markdown).sort()).toEqual(['![[grid.png]] Even columns', 'One per row']);
    expect(within(region).queryAllByRole('button', { name: /Grid|List/ })).toHaveLength(0);
    const cards = region.querySelectorAll('label.claudian-a2ui-option-card');
    expect(cards).toHaveLength(2);

    fireEvent.click(md.rendered.find(item => item.markdown === 'One per row')!.el);
    fireEvent.click(within(region).getByRole('checkbox', { name: 'Grid' }));
    expect(within(region).getByRole('checkbox', { name: 'List' })).toHaveProperty('checked', true);
    expect(cards[0].classList.contains('is-selected')).toBe(true);

    submit(region);
    await expect(result).resolves.toEqual({ status: 'submitted', values: { layout: ['grid', 'list'] } });
    prompts.dismissAll();
  });

  it('releases the option descriptions when the presentation is dropped', () => {
    const md = fakeHost();
    const { parent, prompts } = open(OPTIONS, undefined, md.host);
    const root = parent.querySelector<HTMLElement>('.claudian-a2ui-form')!;

    prompts.detachPresentation();
    expect(md.released).toContain(root);
    prompts.dismissAll();
  });
});

describe('A2UI form List rows', () => {
  const atomsWith = (list: Record<string, unknown> = {}, data?: Record<string, unknown>): SessionToolAskFormArgs => ({
    title: 'Atoms',
    components: [
      { id: 'root', component: 'Column', children: ['atoms'] },
      { id: 'atoms', component: 'List', label: 'Atoms', addLabel: 'Add an Atom', children: { componentId: 'row', path: '/atoms' }, ...list },
      { id: 'row', component: 'Column', children: ['type', 'body'] },
      { id: 'type', component: 'TextField', label: 'Type', value: { path: 'type' } },
      { id: 'body', component: 'TextField', label: 'Body', value: { path: 'body' }, variant: 'longText' },
    ],
    ...(data ? { data } : {}),
  });
  const ATOMS = atomsWith();
  const types = (region: HTMLElement) => within(region).queryAllByRole('textbox', { name: 'Type' }) as HTMLInputElement[];
  const bodies = (region: HTMLElement) => within(region).queryAllByRole('textbox', { name: 'Body' }) as HTMLInputElement[];
  const addAtom = (region: HTMLElement) => fireEvent.click(within(region).getByRole('button', { name: 'Add an Atom' }));
  const removeRow = (region: HTMLElement, row: number) => fireEvent.click(within(region).getByRole('button', { name: `Remove row ${row}` }));
  const typeAt = (region: HTMLElement, index: number, value: string) => fireEvent.input(types(region)[index]!, { target: { value } });
  const bodyAt = (region: HTMLElement, index: number, value: string) => fireEvent.input(bodies(region)[index]!, { target: { value } });

  it('adds two rows that start empty, removes the first, and submits the rest with their values', async () => {
    const { parent, prompts, result, region } = open(ATOMS);
    addAtom(region);
    addAtom(region);
    expect(types(region).map(input => input.value)).toEqual(['', '']);
    typeAt(region, 0, 'Decision');
    bodyAt(region, 0, 'Use the vault');
    typeAt(region, 1, 'Finding');
    removeRow(region, 1);
    expect(types(region)).toHaveLength(1);
    expect(await axe(parent)).toHaveNoViolations();

    submit(region);

    await expect(result).resolves.toEqual({ status: 'submitted', values: { atoms: [{ type: 'Finding', body: '' }] } });
    expect(prompts.pendingCount).toBe(0);
  });

  it('keeps the rows in order when a middle row is removed', async () => {
    const { result, region } = open(ATOMS);
    addAtom(region);
    addAtom(region);
    addAtom(region);
    typeAt(region, 0, 'A');
    bodyAt(region, 0, 'a1');
    typeAt(region, 1, 'B');
    typeAt(region, 2, 'C');
    bodyAt(region, 2, 'c1');

    removeRow(region, 2);
    submit(region);

    await expect(result).resolves.toEqual({
      status: 'submitted',
      values: { atoms: [{ type: 'A', body: 'a1' }, { type: 'C', body: 'c1' }] },
    });
  });

  it('starts a new row from empty values and never from the rows the agent proposed', () => {
    const { region } = open(atomsWith({}, { atoms: [{ type: 'Decision', body: 'keep' }] }));

    addAtom(region);

    expect(types(region).map(input => input.value)).toEqual(['Decision', '']);
    expect(bodies(region).map(input => input.value)).toEqual(['keep', '']);
  });

  it('moves focus to the new row on Add and to the row that moved up on Remove', () => {
    const { region } = open(ATOMS);
    addAtom(region);
    expect(document.activeElement).toBe(types(region)[0]);
    addAtom(region);
    expect(document.activeElement).toBe(types(region)[1]);
    typeAt(region, 0, 'A');
    typeAt(region, 1, 'B');

    removeRow(region, 1);

    expect(document.activeElement).toBe(types(region)[0]);
    expect(types(region)[0]).toHaveProperty('value', 'B');
    removeRow(region, 1);
    expect(document.activeElement).toBe(within(region).getByRole('button', { name: 'Add an Atom' }));
  });

  it('keeps the focused input and its element when a row is typed in', () => {
    const { region } = open(atomsWith({}, { atoms: [{ type: 'a' }, { type: 'b' }] }));
    const [first] = types(region);
    first!.focus();

    typeAt(region, 0, 'Decision');
    typeAt(region, 0, 'Decisions');

    expect(types(region)[0]).toBe(first);
    expect(document.activeElement).toBe(first);
    expect(first).toHaveProperty('value', 'Decisions');
  });

  it('disables Remove at min and hides Add at max', () => {
    const { region } = open(atomsWith({ min: 1, max: 2 }));
    expect(types(region)).toHaveLength(1);
    expect(within(region).getByRole('button', { name: 'Remove row 1' })).toHaveProperty('disabled', true);

    addAtom(region);

    expect(within(region).getByRole('button', { name: 'Remove row 1' })).toHaveProperty('disabled', false);
    expect(within(region).queryByRole('button', { name: 'Add an Atom' })).toBeNull();
  });

  it('blocks submit for a row that fails its check and stops blocking once that row is removed', async () => {
    const { prompts, result, region } = open({
      components: [
        { id: 'root', component: 'Column', children: ['atoms'] },
        { id: 'atoms', component: 'List', addLabel: 'Add an Atom', children: { componentId: 'row', path: '/atoms' } },
        {
          id: 'row', component: 'TextField', label: 'Type', value: { path: 'type' },
          checks: [{ condition: { call: 'required', args: { value: { path: 'type' } } }, message: 'Type is required' }],
        },
      ],
    });
    addAtom(region);

    submit(region);
    expect(within(region).getByText('Type is required')).toBeTruthy();
    expect(prompts.pendingCount).toBe(1);

    removeRow(region, 1);
    submit(region);

    await expect(result).resolves.toEqual({ status: 'submitted', values: { atoms: [] } });
  });

  describe('keeps the rows it does not change', () => {
    const withTags = (): SessionToolAskFormArgs => ({
      title: 'Atoms',
      components: [
        { id: 'root', component: 'Column', children: ['atoms'] },
        { id: 'atoms', component: 'List', addLabel: 'Add an Atom', children: { componentId: 'row', path: '/atoms' } },
        { id: 'row', component: 'Column', children: ['type', 'tags'] },
        {
          id: 'type', component: 'TextField', label: 'Type', value: { path: 'type' },
          checks: [{ condition: { call: 'required', args: { value: { path: 'type' } } }, message: 'Type is required' }],
        },
        { id: 'tags', component: 'TagPicker', label: 'Tags', value: { path: 'tags' } },
      ],
    });
    const types = (region: HTMLElement) => within(region).queryAllByRole('textbox', { name: 'Type' }) as HTMLInputElement[];
    const tagInputs = (region: HTMLElement) => within(region).queryAllByRole('combobox', { name: 'Tags' }) as HTMLInputElement[];
    const addAtom = (region: HTMLElement) => fireEvent.click(within(region).getByRole('button', { name: 'Add an Atom' }));
    const removeRow = (region: HTMLElement, row: number) => fireEvent.click(within(region).getByRole('button', { name: `Remove row ${row}` }));

    it('leaves the rows before an Add with their uncommitted tag draft and their shown problem', () => {
      const { region } = open(withTags());
      addAtom(region);
      submit(region);
      expect(within(region).getByText('Type is required')).toBeTruthy();
      fireEvent.input(tagInputs(region)[0]!, { target: { value: 'draft' } });

      addAtom(region);

      expect(types(region)).toHaveLength(2);
      expect(within(region).getByText('Type is required')).toBeTruthy();
      expect(tagInputs(region)[0]).toHaveProperty('value', 'draft');
    });

    it('leaves the rows before a Remove with their draft, and rebuilds the rows from the removed one on', () => {
      const { region } = open(withTags());
      addAtom(region);
      addAtom(region);
      addAtom(region);
      fireEvent.input(types(region)[0]!, { target: { value: 'A' } });
      fireEvent.input(types(region)[1]!, { target: { value: 'B' } });
      fireEvent.input(types(region)[2]!, { target: { value: 'C' } });
      fireEvent.input(tagInputs(region)[0]!, { target: { value: 'draft' } });

      removeRow(region, 2);

      expect(types(region).map(input => input.value)).toEqual(['A', 'C']);
      expect(tagInputs(region)[0]).toHaveProperty('value', 'draft');
    });
  });
});

describe('A2UI form suggestions', () => {
  const NOTE: SessionToolAskFormArgs = {
    title: 'Note',
    components: [
      { id: 'root', component: 'Column', children: ['summary'] },
      {
        id: 'summary', component: 'TextField', label: 'Summary', variant: 'longText', value: { path: '/summary' },
        suggestions: [{ value: 'Line one\nLine two', description: 'Covers both points' }, { value: 'Short', description: 'One word' }],
      },
    ],
  };
  const summaryOf = (region: HTMLElement) => within(region).getByRole('textbox', { name: 'Summary' }) as HTMLTextAreaElement;
  const useButtons = (region: HTMLElement) => within(region).getAllByRole('button', { name: 'Use' });

  it('shows each suggestion with its reason under the field, and leaves the field empty', async () => {
    const { parent, region } = open(NOTE);

    expect(summaryOf(region).value).toBe('');
    const group = within(region).getByRole('group', { name: 'Suggested by the agent' });
    expect(within(region).getByText('Suggested by the agent')).toBeTruthy();
    expect(within(group).getByText('Covers both points')).toBeTruthy();
    expect(within(group).getByText('One word')).toBeTruthy();
    expect(useButtons(region)).toHaveLength(2);
    expect(await axe(parent)).toHaveNoViolations();
  });

  it('writes the value in on Use, replacing what was typed, and submits it', async () => {
    const { result, region } = open(NOTE);
    fireEvent.input(summaryOf(region), { target: { value: 'Mine' } });

    fireEvent.click(useButtons(region)[0]!);

    expect(summaryOf(region).value).toBe('Line one\nLine two');
    expect(document.activeElement).toBe(summaryOf(region));
    submit(region);
    await expect(result).resolves.toEqual({ status: 'submitted', values: { summary: 'Line one\nLine two' } });
  });

  it('writes a List row\'s suggestion into that row only', async () => {
    const { result, region } = open({
      components: [
        { id: 'root', component: 'Column', children: { componentId: 'row', path: '/guests' } },
        { id: 'row', component: 'TextField', label: 'Guest', value: { path: 'name' }, suggestions: [{ value: 'Bo' }] },
      ],
      data: { guests: [{ name: '' }, { name: '' }] },
    });
    const [first, second] = within(region).getAllByRole('textbox', { name: 'Guest' }) as HTMLInputElement[];

    fireEvent.click(useButtons(region)[1]!);

    expect(first).toHaveProperty('value', '');
    expect(second).toHaveProperty('value', 'Bo');
    submit(region);
    await expect(result).resolves.toEqual({ status: 'submitted', values: { guests: [{ name: '' }, { name: 'Bo' }] } });
  });
});

describe('A2UI form suggested options', () => {
  const OPTIONS = [{ label: 'Staging', value: 'staging', suggested: true }, { label: 'Prod', value: 'prod' }];
  const picker = (extra: Record<string, unknown> = {}, options: unknown[] = OPTIONS): SessionToolAskFormArgs => ({
    title: 'Env',
    components: [
      { id: 'root', component: 'Column', children: ['env'] },
      { id: 'env', component: 'ChoicePicker', label: 'Environment', value: { path: '/env' }, options, ...extra },
    ],
  });

  it('marks a suggested option in a list with a badge and leaves it unchecked', async () => {
    const { parent, result, region } = open(picker());

    expect(within(region).getByRole('radio', { name: 'Staging Suggested' })).toHaveProperty('checked', false);
    expect(within(region).getByRole('radio', { name: 'Prod' })).toHaveProperty('checked', false);
    expect(within(region).getAllByText('Suggested')).toHaveLength(1);
    expect(await axe(parent)).toHaveNoViolations();

    fireEvent.click(within(region).getByRole('radio', { name: 'Staging Suggested' }));
    submit(region);
    await expect(result).resolves.toEqual({ status: 'submitted', values: { env: ['staging'] } });
  });

  it('marks a suggested card, keeping its reason, and leaves it unchecked', () => {
    const { region } = open(picker({}, [
      { label: 'Staging', value: 'staging', description: 'Safe default', suggested: true },
      { label: 'Prod', value: 'prod', description: 'Live traffic' },
    ]));

    expect(within(region).getByRole('radio', { name: 'Staging Suggested' })).toHaveProperty('checked', false);
    expect(within(region).getByText('Safe default')).toBeTruthy();
    expect(within(region).getAllByText('Suggested')).toHaveLength(1);
  });

  it('marks a suggested chip and leaves it unpressed', () => {
    const { region } = open(picker({ variant: 'multipleSelection', displayStyle: 'chips' }));

    expect(within(region).getByRole('button', { name: 'Staging Suggested' }).getAttribute('aria-pressed')).toBe('false');
    expect(within(region).getByRole('button', { name: 'Prod' }).getAttribute('aria-pressed')).toBe('false');
  });

  it('marks a suggested option inside each List row and leaves it unchecked there', () => {
    const { region } = open({
      title: 'Env',
      components: [
        { id: 'root', component: 'Column', children: { componentId: 'row', path: '/envs' } },
        { id: 'row', component: 'ChoicePicker', label: 'Environment', value: { path: 'env' }, options: OPTIONS },
      ],
      data: { envs: [{ env: [] }, { env: [] }] },
    });

    const radios = within(region).getAllByRole('radio', { name: 'Staging Suggested' });
    expect(radios).toHaveLength(2);
    expect(radios.every(radio => (radio as HTMLInputElement).checked === false)).toBe(true);
  });
});
