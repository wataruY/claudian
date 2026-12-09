/** @vitest-environment jsdom */

import { fireEvent, waitFor, within } from '@testing-library/dom';

import type { SessionToolAskFormArgs } from '@/core/session-tools/askFormSpec';
import type { LateFormAnswer, LateFormMessage } from '@/features/chat/interactions/FormLifecycle';
import { SessionInteractions } from '@/features/chat/interactions/SessionInteractions';
import { setLocale, t } from '@/i18n/i18n';

afterEach(() => { document.body.replaceChildren(); setLocale('en'); });

const FORM: SessionToolAskFormArgs = {
  title: 'Release',
  allowRequests: true,
  components: [
    { id: 'root', component: 'Column', children: ['name', 'env', 'ok'] },
    { id: 'name', component: 'TextField', label: 'Release name', value: { path: '/name' } },
    {
      id: 'env', component: 'ChoicePicker', label: 'Environment', value: { path: '/env' },
      options: [{ label: 'Staging', value: 'staging' }, { label: 'Prod', value: 'prod' }],
    },
    { id: 'ok', component: 'CheckBox', label: 'Notify the team', value: { path: '/ok' } },
  ],
  data: { env: ['staging'] },
};

/** The late channel the chat gives a form: its lifetime and harness cancellation, and every message it sends. */
function lateChannel(send: (message: LateFormMessage) => Promise<void> = async () => undefined) {
  const nativeCancel = new AbortController();
  const lifetime = new AbortController();
  const sent: LateFormMessage[] = [];
  const late: LateFormAnswer = { nativeCancel: nativeCancel.signal, lifetime: lifetime.signal, send: async message => { sent.push(message); await send(message); } };
  return { late, sent, nativeCancel, lifetime };
}

function openForm(send?: (message: LateFormMessage) => Promise<void>) {
  const parent = document.body.createDiv();
  const prompts = new SessionInteractions({ getPromptParentEl: () => parent });
  const run = new AbortController();
  const channel = lateChannel(send);
  const result = prompts.askForm('form-1', FORM, run.signal, channel.late);
  const region = () => within(parent).getByRole('region', { name: FORM.title! });
  return { parent, prompts, run, channel, result, region };
}

/** A send the test settles by hand, so a request stays in flight until `land` or `fail` runs. */
function heldSend() {
  let settle!: { resolve(): void; reject(error: Error): void };
  const send = () => new Promise<void>((resolve, reject) => { settle = { resolve, reject }; });
  return { send, land: () => settle.resolve(), fail: (error: Error) => settle.reject(error) };
}

/** Lets the promise chain of a settled send run. */
const flush = () => new Promise(resolve => setTimeout(resolve, 0));

/** The form's ask box: the textarea and the Ask button. */
const askBox = (region: HTMLElement) => ({
  input: within(region).getByRole('textbox', { name: t('chat.form.ask.label') }) as HTMLTextAreaElement,
  button: within(region).getByRole('button', { name: t('chat.form.ask.submit') }) as HTMLButtonElement,
});

function ask(region: HTMLElement, request: string) {
  const { input, button } = askBox(region);
  fireEvent.input(input, { target: { value: request } });
  fireEvent.click(button);
}

const submit = (region: HTMLElement) => fireEvent.click(within(region).getByRole('button', { name: t('chat.form.submit') }));

describe('A2UI form request', () => {
  it('resolves the call with the request and keeps the form open with what was typed', async () => {
    const { prompts, run, region, result } = openForm();
    fireEvent.input(within(region()).getByRole('textbox', { name: 'Release name' }), { target: { value: 'orca' } });

    ask(region(), 'Why this name?');

    await expect(result).resolves.toEqual({
      status: 'request', formId: expect.any(String), request: 'Why this name?',
      values: expect.objectContaining({ name: 'orca', env: ['staging'] }),
    });
    expect(prompts.pendingCount).toBe(1);
    expect(prompts.blockingCount).toBe(0);
    expect(within(region()).getByRole('textbox', { name: 'Release name' })).toHaveProperty('value', 'orca');
    expect(askBox(region()).input.value).toBe('');

    // The run ending after the request must not close the form: it waits for a continuation.
    run.abort(new Error('turn ended'));
    expect(prompts.pendingCount).toBe(1);
    expect(within(region()).getByText(t('chat.form.awaitingNote'))).toBeTruthy();
    prompts.dismissAll();
  });

  it('continues the open form with a suggestion, keeps the typed values, and submits what Use wrote', async () => {
    const { prompts, region, result, channel } = openForm();
    fireEvent.input(within(region()).getByRole('textbox', { name: 'Release name' }), { target: { value: 'orca' } });
    ask(region(), 'Any ideas?');
    const { formId } = await result as { formId: string };

    const continued = prompts.continueForm({ formId, input: {
      update: [{ id: 'name', suggestions: [{ value: 'orca-lab', description: 'Matches the note' }] }],
      reply: 'Added one suggestion.',
    } }, undefined, channel.late);

    await waitFor(() => expect(within(region()).getByText('orca-lab')).toBeTruthy());
    expect(within(region()).getByText('Added one suggestion.')).toBeTruthy();
    expect(within(region()).getByRole('textbox', { name: 'Release name' })).toHaveProperty('value', 'orca');
    fireEvent.click(within(region()).getByRole('button', { name: t('chat.form.suggestion.use') }));
    expect(within(region()).getByRole('textbox', { name: 'Release name' })).toHaveProperty('value', 'orca-lab');

    submit(region());
    await expect(continued).resolves.toEqual({ status: 'submitted', values: expect.objectContaining({ name: 'orca-lab', env: ['staging'] }) });
    expect(prompts.pendingCount).toBe(0);
    expect(channel.sent).toEqual([]);
  });

  it('delivers a submit while awaiting through the late channel, as the answer message', async () => {
    const { prompts, region, result, channel } = openForm();
    ask(region(), 'Which env?');
    await result;

    fireEvent.click(within(region()).getByRole('radio', { name: 'Prod' }));
    submit(region());

    await waitFor(() => expect(prompts.pendingCount).toBe(0));
    expect(channel.sent).toEqual([{ kind: 'answer', title: 'Release', values: expect.objectContaining({ env: ['prod'] }) }]);
  });

  it('sends a second ask while awaiting as a request message, and the form stays open', async () => {
    const { prompts, region, result, channel } = openForm();
    ask(region(), 'First question');
    const { formId } = await result as { formId: string };

    ask(region(), 'Second question');

    await waitFor(() => expect(channel.sent).toHaveLength(1));
    expect(channel.sent[0]).toEqual({ kind: 'request', formId, title: 'Release', request: 'Second question', values: expect.any(Object) });
    expect(prompts.pendingCount).toBe(1);
    prompts.dismissAll();
  });

  it('sends one request while the last one is still sending, and Ask stays off until it lands', async () => {
    const held = heldSend();
    const { region, result, channel } = openForm(held.send);
    ask(region(), 'First question');
    await result;

    ask(region(), 'Second question');
    fireEvent.input(askBox(region()).input, { target: { value: 'Third question' } });
    fireEvent.click(askBox(region()).button);

    expect(channel.sent).toHaveLength(1);
    expect(channel.sent[0]).toMatchObject({ kind: 'request', request: 'Second question' });
    expect(askBox(region()).button.disabled).toBe(true);

    held.land();
    await flush();
    expect(within(region()).getByText(t('chat.form.awaitingNote'))).toBeTruthy();
    expect(channel.sent).toHaveLength(1);
  });

  it('turns Ask back on, and keeps the typed question, when the request fails to send', async () => {
    const held = heldSend();
    const { region, result } = openForm(held.send);
    ask(region(), 'First question');
    await result;

    ask(region(), 'Second question');
    held.fail(new Error('offline'));
    await flush();

    expect(askBox(region()).button.disabled).toBe(false);
    expect(askBox(region()).input.value).toBe('Second question');
  });

  it('leaves a draft in the ask box of a form shown again when a question from the old box lands', async () => {
    const held = heldSend();
    const { prompts, region, result, channel } = openForm(held.send);
    ask(region(), 'First question');
    await result;

    ask(region(), 'Second question');
    prompts.detachPresentation();
    prompts.setActive(true);
    fireEvent.input(askBox(region()).input, { target: { value: 'A new draft' } });

    held.land();
    await flush();
    expect(channel.sent).toHaveLength(1);
    expect(askBox(region()).input.value).toBe('A new draft');
  });

  it('refuses a continuation while the question of its form is still sending', async () => {
    const held = heldSend();
    const { prompts, region, result, channel } = openForm(held.send);
    ask(region(), 'First question');
    const { formId } = await result as { formId: string };

    ask(region(), 'Second question');
    await expect(prompts.continueForm({ formId, input: {} }, undefined, channel.late)).rejects.toThrow('its request is still being sent');
    held.land();
  });

  it('closes a form the user cancels while its question sends, and tells the agent it was cancelled', async () => {
    const held = heldSend();
    const { prompts, region, result, channel } = openForm(held.send);
    ask(region(), 'First question');
    const { formId } = await result as { formId: string };

    ask(region(), 'Second question');
    fireEvent.click(within(region()).getByRole('button', { name: t('common.cancel') }));
    expect(prompts.pendingCount).toBe(0);

    held.land();
    await flush();
    expect(channel.sent).toHaveLength(1);
    const message = await prompts.continueForm({ formId, input: {} }, undefined, channel.late).then(() => '', (error: Error) => error.message);
    expect(message).toContain('was cancelled by the user, so no answer will arrive');
  });

  it('ignores Cancel while an answer is sending, since the answer cannot be taken back', async () => {
    const held = heldSend();
    const { prompts, region, result } = openForm(held.send);
    ask(region(), 'Which env?');
    await result;

    fireEvent.click(within(region()).getByRole('radio', { name: 'Prod' }));
    submit(region());
    fireEvent.click(within(region()).getByRole('button', { name: t('common.cancel') }));
    expect(prompts.pendingCount).toBe(1);

    held.land();
    await waitFor(() => expect(prompts.pendingCount).toBe(0));
  });

  it('shows the note of the phase an answer was sent from, also after the form is shown again while it sends', async () => {
    const held = heldSend();
    const { prompts, region, result } = openForm(held.send);
    ask(region(), 'Which env?');
    await result;

    fireEvent.click(within(region()).getByRole('radio', { name: 'Prod' }));
    submit(region());
    prompts.detachPresentation();
    prompts.setActive(true);

    expect(within(region()).getByText(t('chat.form.awaitingNote'))).toBeTruthy();
    expect(within(region()).queryByText(t('chat.form.detachedNote'))).toBeNull();
    held.land();
  });

  it('sends an ask from a detached form as a request, and then the agent can continue that form', async () => {
    const { prompts, region, result, channel, run } = openForm();
    channel.nativeCancel.abort();
    run.abort(new Error('timed out'));
    await expect(result).resolves.toEqual({ status: 'cancelled' });

    ask(region(), 'Still there?');
    // The request is sent, and the form moves to awaiting once the send is accepted, so the agent may continue it.
    await waitFor(() => expect(within(region()).getByText(t('chat.form.awaitingNote'))).toBeTruthy());
    expect(channel.sent).toHaveLength(1);
    const [message] = channel.sent;
    expect(message).toMatchObject({ kind: 'request', request: 'Still there?' });
    const formId = (message as { formId: string }).formId;

    // The agent's continuation is a new call, with its own harness channel: the old one was given up.
    const continued = prompts.continueForm({ formId, input: { reply: 'Here.' } }, undefined, lateChannel().late);
    submit(region());
    await expect(continued).resolves.toEqual({ status: 'submitted', values: expect.objectContaining({ env: ['staging'] }) });
  });

  it('rejects a continuation that asks for several disallowed changes in one report, and keeps the form awaiting', async () => {
    const { prompts, region, result, channel } = openForm();
    ask(region(), 'Hm');
    const { formId } = await result as { formId: string };

    await expect(prompts.continueForm({ formId, input: { update: [
      { id: 'name', value: { path: '/other' } },
      { id: 'env', options: [{ value: 'dev' }] },
    ] } }, undefined, channel.late)).rejects.toThrow([
      '2 problems in the continuation:',
      '1. update[0] (id "name", TextField) cannot change "value"; it accepts only "suggestions".',
      '2. update[1] (id "env") option 0 names "dev", which is not an option of the picker. Options cannot be added or removed.',
    ].join('\n'));
    expect(prompts.pendingCount).toBe(1);
    expect(within(region()).getByText(t('chat.form.awaitingNote'))).toBeTruthy();
    prompts.dismissAll();
  });

  it('answers an unknown formId and a form that is not awaiting a continuation with a model-facing error', async () => {
    const { prompts, region, result, channel } = openForm();

    await expect(prompts.continueForm({ formId: 'form:nope', input: {} }, undefined, channel.late)).rejects.toThrow(
      'No open form "form:nope". It may already be submitted or cancelled, and then its answer arrives as <form_response>. To ask a new form, call claudian_ask_user_form with components.',
    );

    const attached = prompts.continueForm({ formId: 'form-1', input: {} }, undefined, channel.late);
    await expect(attached).rejects.toThrow('is not waiting for a continuation');
    submit(region());
    await expect(result).resolves.toEqual({ status: 'submitted', values: expect.any(Object) });
  });

  it('tells the agent a form the user cancelled will not answer, so it does not wait for one', async () => {
    const { prompts, region, result, channel } = openForm();
    ask(region(), 'Which env?');
    const { formId } = await result as { formId: string };
    fireEvent.click(within(region()).getByRole('button', { name: t('common.cancel') }));

    const message = await prompts.continueForm({ formId, input: {} }, undefined, channel.late).then(() => '', (error: Error) => error.message);
    expect(message).toContain('was cancelled by the user, so no answer will arrive. Do not wait for it.');
    expect(message).not.toContain('<form_response>');
  });

  it('tells the agent a form the session closed will not answer, so it does not wait for one', async () => {
    const { prompts, region, result, channel } = openForm();
    ask(region(), 'Which env?');
    const { formId } = await result as { formId: string };
    channel.lifetime.abort();
    await waitFor(() => expect(prompts.pendingCount).toBe(0));

    const message = await prompts.continueForm({ formId, input: {} }, undefined, channel.late).then(() => '', (error: Error) => error.message);
    expect(message).toContain('was closed without an answer, so none will arrive. Do not wait for it.');
    expect(message).not.toContain('<form_response>');
  });

  it('keeps a continued form attached to its new call, so Stop cancels it instead of detaching it', async () => {
    const { prompts, region, result, channel } = openForm();
    ask(region(), 'Q');
    const { formId } = await result as { formId: string };
    const next = lateChannel();
    const run = new AbortController();

    const continued = prompts.continueForm({ formId, input: {} }, run.signal, next.late);
    run.abort(new Error('stopped'));

    await expect(continued).resolves.toEqual({ status: 'cancelled' });
    expect(prompts.pendingCount).toBe(0);
    expect(channel.sent).toEqual([]);
  });

  it('closes a waiting form when the session lifetime ends', async () => {
    const { prompts, region, result, channel } = openForm();
    ask(region(), 'Q');
    await result;

    channel.lifetime.abort();

    await waitFor(() => expect(prompts.pendingCount).toBe(0));
  });

  it('lays the agent reply and the ask box out inside the form body, so they share its padding', async () => {
    const { prompts, region, result, channel } = openForm();
    ask(region(), 'Which env?');
    const { formId } = await result as { formId: string };
    const continued = prompts.continueForm({ formId, input: { reply: 'Ask away.' } }, undefined, channel.late);

    const body = region().querySelector<HTMLElement>('.claudian-a2ui-form-body');
    expect(body?.contains(within(region()).getByText('Ask away.'))).toBe(true);
    expect(body?.contains(askBox(region()).input)).toBe(true);
    submit(region());
    await expect(continued).resolves.toEqual({ status: 'submitted', values: expect.any(Object) });
  });

  it('shows the ask box only for a form that allows requests and has a late channel', () => {
    for (const [form, late] of [[{ ...FORM, allowRequests: undefined }, lateChannel().late], [FORM, undefined]] as const) {
      const parent = document.body.createDiv();
      const prompts = new SessionInteractions({ getPromptParentEl: () => parent });
      void prompts.askForm('form', form, undefined, late);
      expect(within(within(parent).getByRole('region', { name: FORM.title! })).queryByRole('textbox', { name: t('chat.form.ask.label') })).toBeNull();
      prompts.dismissAll();
    }
  });
});
