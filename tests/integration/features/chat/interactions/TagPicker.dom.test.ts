/** @vitest-environment jsdom */

import { axe } from '@test/helpers/accessibility';
import { fireEvent, within } from '@testing-library/dom';

import type { SessionToolAskFormArgs } from '@/core/session-tools/askFormSpec';
import { type AskFormHost } from '@/features/chat/interactions/InlineA2UIForm';
import { SessionInteractions } from '@/features/chat/interactions/SessionInteractions';
import { renderAskFormContent } from '@/features/chat/rendering/tools/askFormContent';
import { t } from '@/i18n/i18n';

afterEach(() => { document.body.replaceChildren(); });

const VAULT = { paseo: 14, 'agent-memory': 9, 'agent-harness': 7, beads: 5, agent: 3, Obsidian: 21, daily: 40, idea: 8 };

const SUGGESTIONS = [
  { value: 'bug-report', description: 'The entry is a bug report form', recommended: true },
  { value: 'beads', description: 'The text mentions beads' },
  { value: 'app-dev', description: 'A new tag for app development notes' },
];

const form = (extra: Record<string, unknown> = {}, data: Record<string, unknown> = {}): SessionToolAskFormArgs => ({
  title: 'Tag it',
  components: [{ id: 'root', component: 'TagPicker', label: 'Tags', value: { path: '/tags' }, suggestions: SUGGESTIONS, ...extra }],
  data,
});

function host(tags: Record<string, number> = VAULT): AskFormHost {
  return { render: (el, markdown) => el.setText(markdown), release: () => undefined, vaultTags: () => new Map(Object.entries(tags)), vaultFiles: () => [] };
}

function open(args: SessionToolAskFormArgs, formHost: AskFormHost | null = host()) {
  const parent = document.body.createDiv();
  const prompts = new SessionInteractions({ getPromptParentEl: () => parent, formHost: formHost ?? undefined });
  const result = prompts.askForm('form-1', args);
  const region = within(parent).getByRole('region', { name: 'Tag it' });
  const input = within(region).getByRole('combobox', { name: 'Tags' });
  return { parent, prompts, result, region, input: input as HTMLInputElement };
}

const type = (input: HTMLInputElement, text: string) => fireEvent.input(input, { target: { value: text } });
const press = (input: HTMLElement, key: string) => fireEvent.keyDown(input, { key });
const submit = (region: HTMLElement) => fireEvent.click(within(region).getByRole('button', { name: t('chat.form.submit') }));
const badges = (region: HTMLElement) => [...region.querySelectorAll('.claudian-a2ui-tag')].map(el => el.firstElementChild!.textContent);
const optionNames = (region: HTMLElement) => within(region).queryAllByRole('option')
  .map(el => el.querySelector('.claudian-a2ui-tag-name')!.textContent!.replace(t('chat.form.tags.recommended'), ''));

describe('TagPicker', () => {
  it('shows the initial tags as badges, with the suggestion reason as the badge title and a marker on new tags', () => {
    const { region } = open(form({}, {}), host());
    expect(badges(region)).toEqual([]);

    const seeded = open(form({}, { tags: ['beads', 'Brand-new', 'idea'] }));
    expect(badges(seeded.region)).toEqual(['#beads', '#Brand-new', '#idea']);
    const [beads, brandNew] = [...seeded.region.querySelectorAll<HTMLElement>('.claudian-a2ui-tag')];
    expect(beads.title).toBe('The text mentions beads');
    expect(beads.querySelector('.claudian-a2ui-tag-new')).toBeNull();
    expect(brandNew.querySelector('.claudian-a2ui-tag-new')?.textContent).toBe('new');
  });

  it('lists every suggestion with its reason, usage and recommendation, and keeps them visible once chosen', () => {
    const { region } = open(form());
    const group = within(region).getByRole('group', { name: t('chat.form.tags.suggestions') });
    const rows = within(group).getAllByRole('checkbox');
    expect(rows.map(row => row.querySelector('.claudian-a2ui-tag-name')!.firstChild!.textContent)).toEqual(['#bug-report', '#beads', '#app-dev']);
    expect(rows[0].textContent).toContain(t('chat.form.tags.recommended'));
    expect(rows[0].textContent).toContain('The entry is a bug report form');
    expect(rows[0].textContent).toContain(t('chat.form.tags.new'));
    expect(rows[1].querySelector('.claudian-a2ui-tag-count')!.textContent).toBe('5');

    fireEvent.click(rows[1]);
    expect(rows[1].getAttribute('aria-checked')).toBe('true');
    expect(rows[1].textContent).toContain('The text mentions beads');
    expect(badges(region)).toEqual(['#beads']);

    fireEvent.click(rows[1]);
    expect(rows[1].getAttribute('aria-checked')).toBe('false');
    expect(badges(region)).toEqual([]);
  });

  it('toggles a suggestion from the keyboard without losing focus', () => {
    const { region } = open(form());
    const row = within(region).getAllByRole('checkbox')[2];
    row.focus();
    press(row, ' ');
    expect(row.getAttribute('aria-checked')).toBe('true');
    expect(document.activeElement).toBe(row);
    press(row, 'Enter');
    expect(row.getAttribute('aria-checked')).toBe('false');
  });

  it('opens a fuzzy listbox of vault tags and suggestions with counts, highlights and reasons', () => {
    const { region, input } = open(form());
    expect(input.getAttribute('aria-expanded')).toBe('false');

    type(input, 'ag');

    expect(input.getAttribute('aria-expanded')).toBe('true');
    const names = optionNames(region);
    expect(names).toEqual(['#agent-memory', '#agent-harness', '#agent', `+ ${t('chat.form.tags.create', { tag: 'ag' })}`]);
    const options = within(region).getAllByRole('option');
    const memory = options.find(option => option.textContent?.startsWith('#agent-memory'))!;
    expect(memory.querySelector('.claudian-a2ui-tag-count')!.textContent).toBe('9');
    expect([...memory.querySelectorAll('mark')].map(mark => mark.textContent)).toEqual(['a', 'g']);
    expect(input.getAttribute('aria-activedescendant')).toBe(options[0].id);

    type(input, 'dev');
    const appDev = within(region).getAllByRole('option')[0];
    expect(appDev.textContent).toContain('#app-dev');
    expect(appDev.textContent).toContain('A new tag for app development notes');
    expect(appDev.querySelector('.claudian-a2ui-tag-count')!.textContent).toBe(t('chat.form.tags.new'));
  });

  it('matches a subsequence, ignores case and ranks well-used tags first', () => {
    const { region, input } = open(form({ suggestions: [] }));
    type(input, 'AMEM');
    expect(optionNames(region)[0]).toBe('#agent-memory');
    type(input, 'e');
    const names = optionNames(region);
    expect(names.indexOf('#paseo')).toBeLessThan(names.indexOf('#idea')); // 14 notes against 8, same match quality
  });

  it('adds the active row on Enter, adopting the vault spelling, and writes the answer in order', async () => {
    const { region, input, result } = open(form());
    type(input, 'obsid');
    press(input, 'Enter');
    expect(badges(region)).toEqual(['#Obsidian']);
    expect(input.value).toBe('');
    expect(input.getAttribute('aria-expanded')).toBe('false');

    type(input, 'ag');
    press(input, 'ArrowDown');
    press(input, 'Tab');
    type(input, 'bug');
    press(input, 'Enter');
    expect(badges(region)).toHaveLength(3);

    submit(region);
    const submitted = await result;
    expect(submitted).toMatchObject({ status: 'submitted', values: { tags: [expect.stringMatching(/^Obsidian$/), expect.any(String), expect.any(String)] } });
  });

  it('offers a create row for text that is not an existing tag and adds it as a new tag', async () => {
    const { region, input, result } = open(form());
    type(input, 'brand new');
    const rows = within(region).getAllByRole('option');
    const create = rows[rows.length - 1];
    expect(create.textContent).toContain(t('chat.form.tags.create', { tag: 'brand-new' }));

    fireEvent.click(create);

    expect(badges(region)).toEqual(['#brand-new']);
    expect(region.querySelector('.claudian-a2ui-tag-new')).toBeTruthy();
    submit(region);
    await expect(result).resolves.toEqual({ status: 'submitted', values: { tags: ['brand-new'] } });
  });

  it('adds typed text on comma or space, and does not offer a create row for an existing tag', () => {
    const { region, input } = open(form());
    type(input, 'daily');
    expect(within(region).getAllByRole('option').some(option => option.classList.contains('is-create'))).toBe(false);
    press(input, ',');
    type(input, '#Project x');
    press(input, ' ');
    expect(badges(region)).toEqual(['#daily', '#Project-x']);
  });

  it('does not add a tag on the Enter that confirms an IME composition', () => {
    const { region, input } = open(form());
    type(input, 'にほん');
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    expect(badges(region)).toEqual([]);
    expect(input.value).toBe('にほん');
  });

  it('refuses an invalid tag with a disabled create row and a message', () => {
    const { region, input } = open(form());
    type(input, 'a.b');
    const create = within(region).getByRole('option');
    expect(create.getAttribute('aria-disabled')).toBe('true');
    expect(create.textContent).toContain(t('chat.form.tags.invalid'));
    press(input, 'Enter');
    expect(badges(region)).toEqual([]);
    expect(within(region).getByRole('status').textContent).toBe(t('chat.form.tags.invalid'));
  });

  it('hides the create row and refuses unknown tags when allowNew is false', () => {
    const { region, input } = open(form({ allowNew: false }));
    type(input, 'zzzz');
    expect(within(region).queryAllByRole('option')).toHaveLength(0);
    press(input, ',');
    expect(badges(region)).toEqual([]);
    expect(within(region).getByRole('status').textContent).toBe(t('chat.form.tags.disallowed'));
    type(input, 'paseo');
    press(input, ',');
    expect(badges(region)).toEqual(['#paseo']);
  });

  it('removes the last badge on Backspace in an empty input and any badge with its ×', () => {
    const { region, input } = open(form({}, { tags: ['daily', 'idea', 'paseo'] }));
    press(input, 'Backspace');
    expect(badges(region)).toEqual(['#daily', '#idea']);
    type(input, 'x');
    press(input, 'Backspace');
    expect(badges(region)).toEqual(['#daily', '#idea']);
    type(input, '');
    fireEvent.click(within(region).getByRole('button', { name: t('chat.form.tags.remove', { tag: 'daily' }) }));
    expect(badges(region)).toEqual(['#idea']);
  });

  it('stops adding at max and says so', () => {
    const { region, input } = open(form({ max: 2 }, { tags: ['daily'] }));
    type(input, 'idea');
    press(input, 'Enter');
    expect(badges(region)).toEqual(['#daily', '#idea']);
    type(input, 'paseo');
    press(input, 'Enter');
    expect(badges(region)).toEqual(['#daily', '#idea']);
    expect(within(region).getByRole('status').textContent).toBe(t('chat.form.tags.max', { max: 2 }));
    fireEvent.click(within(region).getAllByRole('checkbox')[0]);
    expect(badges(region)).toEqual(['#daily', '#idea']);
  });

  it('closes the listbox on the first Escape and cancels the form on the second', async () => {
    const { region, input, result } = open(form());
    type(input, 'ag');
    expect(input.getAttribute('aria-expanded')).toBe('true');

    press(input, 'Escape');
    expect(input.getAttribute('aria-expanded')).toBe('false');
    expect(region.isConnected).toBe(true);

    press(input, 'Escape');
    await expect(result).resolves.toEqual({ status: 'cancelled' });
  });

  it('closes the listbox before cancelling when Escape is routed from the view', async () => {
    const { prompts, input, result, region } = open(form());
    input.focus();
    type(input, 'ag');

    expect(prompts.handleEscape()).toBe(true);
    expect(input.getAttribute('aria-expanded')).toBe('false');
    expect(region.isConnected).toBe(true);

    expect(prompts.handleEscape()).toBe(true);
    await expect(result).resolves.toEqual({ status: 'cancelled' });
  });

  it('gives the field its own row under the badges from the fourth tag', () => {
    const { input } = open(form());
    const box = input.parentElement!;
    for (const tag of ['paseo', 'beads', 'idea']) { type(input, tag); press(input, 'Enter'); }
    expect(box.classList.contains('is-stacked')).toBe(false);

    type(input, 'daily');
    press(input, 'Enter');
    expect(box.classList.contains('is-stacked')).toBe(true);

    press(input, 'Backspace');
    expect(box.classList.contains('is-stacked')).toBe(false);
  });

  it('completes from the suggestions alone when there is no host', () => {
    const { region, input } = open(form(), null);
    type(input, 'b');
    expect(optionNames(region)).toEqual(['#bug-report', '#beads', `+ ${t('chat.form.tags.create', { tag: 'b' })}`]);
  });

  it('blocks submit on a failed check', () => {
    const { region, prompts, input } = open(form({
      checks: [{ condition: { call: 'required', args: { value: { path: '/tags' } } }, message: 'Pick at least one tag' }],
    }));
    submit(region);
    expect(prompts.pendingCount).toBe(1);
    expect(within(region).getByText('Pick at least one tag')).toBeTruthy();
    expect(input.getAttribute('aria-invalid')).toBe('true');
  });

  it('has no accessibility violations while the listbox is open', async () => {
    const { parent, input } = open(form({}, { tags: ['idea'] }));
    type(input, 'ag');
    expect(await axe(parent)).toHaveNoViolations();
  });
});

describe('TagPicker in the transcript', () => {
  it('shows the answer as hash tags', () => {
    const container = document.body.createDiv();
    renderAskFormContent(container, {
      input: form() as unknown as Record<string, unknown>,
      result: JSON.stringify({ status: 'submitted', values: { tags: ['a', 'b/c'] } }),
    });
    expect(container.querySelector('dd')!.textContent).toBe('#a #b/c');
  });
});
