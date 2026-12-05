/** @vitest-environment jsdom */

import { axe } from '@test/helpers/accessibility';
import { fireEvent, waitFor, within } from '@testing-library/dom';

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
    { id: 'name', component: 'TextField', label: 'Release name', value: { path: '/name' }, validationRegexp: '^[a-z]+$' },
    { id: 'ok', component: 'CheckBox', label: 'Notify the team', value: { path: '/ok' } },
    { id: 'when', component: 'DateTimeInput', label: 'Deploy on', value: { path: '/when' }, enableDate: true },
    { id: 'level', component: 'Slider', label: 'Replicas', min: 1, max: 9, value: { path: '/level' } },
  ],
  data: { env: ['staging'] },
};

function open(form: SessionToolAskFormArgs = FORM, signal?: AbortSignal) {
  const parent = document.body.createDiv();
  const prompts = new SessionInteractions({ getPromptParentEl: () => parent });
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

  it('blocks submit while a field does not match its validationRegexp and accepts the corrected value', async () => {
    const { parent, prompts, result, region } = open();
    const field = within(region).getByRole('textbox', { name: 'Release name' });

    fireEvent.input(field, { target: { value: 'Not Valid 1' } });
    submit(region);

    expect(prompts.pendingCount).toBe(1);
    expect(region.isConnected).toBe(true);
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(within(region).getByRole('alert').textContent).toBe(t('chat.form.invalid'));
    expect(document.activeElement).toBe(field);
    expect(await axe(parent)).toHaveNoViolations();

    fireEvent.input(field, { target: { value: 'valid' } });
    expect(field.getAttribute('aria-invalid')).toBeNull();
    submit(region);
    await expect(result).resolves.toMatchObject({ status: 'submitted', values: { name: 'valid' } });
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
