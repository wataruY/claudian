/** @vitest-environment jsdom */

import { axe } from '@test/helpers/accessibility';
import { fireEvent, within } from '@testing-library/dom';

import type { SessionToolAskFormArgs } from '@/core/session-tools/askFormSpec';
import { type AskFormHost } from '@/features/chat/interactions/InlineA2UIForm';
import { SessionInteractions } from '@/features/chat/interactions/SessionInteractions';
import { renderAskFormContent } from '@/features/chat/rendering/tools/askFormContent';
import { t } from '@/i18n/i18n';

afterEach(() => { document.body.replaceChildren(); });

const FILES = [
  'records/rec-agent-view.md',
  'records/rec-memo-base.md',
  'records/sub/rec-deep.md',
  'daily/2026-12-09.md',
];

const SUGGESTIONS = [
  { value: 'records/rec-memo-base.md', description: 'The earlier record of the same decision', recommended: true },
];

const form = (extra: Record<string, unknown> = {}, data: Record<string, unknown> = {}): SessionToolAskFormArgs => ({
  title: 'Sources',
  components: [{ id: 'root', component: 'NotePicker', label: 'Sources', value: { path: '/sources' }, suggestions: SUGGESTIONS, ...extra }],
  data,
});

function host(files: readonly string[] = FILES): AskFormHost {
  return { render: (el, markdown) => el.setText(markdown), release: () => undefined, vaultTags: () => new Map(), vaultFiles: () => files };
}

function open(args: SessionToolAskFormArgs, formHost: AskFormHost | null = host()) {
  const parent = document.body.createDiv();
  const prompts = new SessionInteractions({ getPromptParentEl: () => parent, formHost: formHost ?? undefined });
  const result = prompts.askForm('form-1', args);
  const region = within(parent).getByRole('region', { name: 'Sources' });
  const input = within(region).getByRole('combobox', { name: 'Sources' }) as HTMLInputElement;
  return { parent, prompts, result, region, input };
}

const type = (input: HTMLInputElement, text: string) => fireEvent.input(input, { target: { value: text } });
const press = (input: HTMLElement, key: string) => fireEvent.keyDown(input, { key });
/** Types one key at a time. jsdom has no default action for a key, so this inserts the character unless the picker prevented it, as a browser does. */
function keystrokes(input: HTMLInputElement, text: string): void {
  for (const key of text) {
    if (!fireEvent.keyDown(input, { key })) continue;
    input.value += key;
    fireEvent.input(input);
  }
}
const submit = (region: HTMLElement) => fireEvent.click(within(region).getByRole('button', { name: t('chat.form.submit') }));
/** The text a name shows: its matched characters, without the folder dimmed after a note's name or the recommended marker. */
const shownName = (nameEl: Element) => [...nameEl.childNodes]
  .filter(node => !(node instanceof HTMLElement && node.matches('.claudian-a2ui-note-folder, .claudian-a2ui-tag-recommended')))
  .map(node => node.textContent)
  .join('');
const badges = (region: HTMLElement) => [...region.querySelectorAll('.claudian-a2ui-tag')].map(el => shownName(el.firstElementChild!));
const listed = (region: HTMLElement) => within(region).queryAllByRole('option');
/** The basename a row shows (matched characters included), and the folder it is dimmed with. */
const rowName = (row: HTMLElement) => {
  const nameEl = row.querySelector('.claudian-a2ui-tag-name')!;
  return { name: shownName(nameEl), folder: nameEl.querySelector('.claudian-a2ui-note-folder')?.textContent ?? '' };
};

describe('NotePicker', () => {
  it('picks a note by typing and completion, and one suggestion, and submit returns both paths in pick order', async () => {
    const { region, input, result } = open(form());

    type(input, 'agent');
    const [match] = listed(region);
    expect(rowName(match)).toEqual({ name: 'rec-agent-view', folder: 'records/' });
    press(input, 'Enter');
    expect(badges(region)).toEqual(['rec-agent-view']);
    expect(region.querySelector('.claudian-a2ui-tag')!.getAttribute('title')).toBeNull();

    fireEvent.click(within(region).getByRole('checkbox', { name: /rec-memo-base/ }));
    expect(badges(region)).toEqual(['rec-agent-view', 'rec-memo-base']);

    submit(region);
    await expect(result).resolves.toEqual({
      status: 'submitted',
      values: { sources: ['records/rec-agent-view.md', 'records/rec-memo-base.md'] },
    });
  });

  it('types a note name with a space, and Enter adds the note', async () => {
    const { region, input, result } = open(form({ suggestions: [] }), host(['notes/Design A.md', ...FILES]));
    keystrokes(input, 'Design A');
    expect(input.value).toBe('Design A');
    expect(listed(region).map(row => rowName(row).name)).toEqual(['Design A']);
    press(input, 'Enter');
    expect(badges(region)).toEqual(['Design A']);

    submit(region);
    await expect(result).resolves.toEqual({ status: 'submitted', values: { sources: ['notes/Design A.md'] } });
  });

  it('lists every note the typed words match, not only the one a name resolves to', () => {
    const { region, input } = open(form({ suggestions: [] }), host(['notes/Design A.md', 'other/Design A copy.md', ...FILES]));
    type(input, 'Design A');
    expect(listed(region).map(row => `${rowName(row).folder}${rowName(row).name}`).sort()).toEqual(['notes/Design A', 'other/Design A copy']);
  });

  it('does not add a note again when a suggestion has the name of an initial value', async () => {
    const { region, result } = open(form({ suggestions: [{ value: 'Design A' }] }, { sources: ['Design A'] }), host(['notes/Design A.md', ...FILES]));
    fireEvent.click(within(region).getByRole('checkbox', { name: /Design A/ }));
    submit(region);
    await expect(result).resolves.toEqual({ status: 'submitted', values: { sources: [] } });
  });

  it('lists a suggestion the vault lacks as its own disabled row, beside the note of the same name', () => {
    const { region } = open(form({ suggestions: [{ value: 'Design A' }, { value: 'notes/Design A.md' }] }), host(['notes/Design A.md', ...FILES]));
    const rows = within(region).getAllByRole('checkbox');
    expect(rows.map(row => [row.getAttribute('aria-disabled') === 'true', `${rowName(row).folder}${rowName(row).name}`])).toEqual([
      [true, 'Design A'],
      [false, 'notes/Design A'],
    ]);
    expect(rows[0].textContent).toContain(t('chat.form.notes.missing'));
  });

  it('resolves a typed note name on Enter after the listbox closed, to the one note it names', async () => {
    const { region, input, result } = open(form({ suggestions: [] }), host(['notes/Design A.md', ...FILES]));
    keystrokes(input, 'Design A');
    fireEvent.blur(input);
    input.focus();
    press(input, 'Enter');
    expect(badges(region)).toEqual(['Design A']);
    expect(within(region).getByRole('status').textContent).toBe('');

    submit(region);
    await expect(result).resolves.toEqual({ status: 'submitted', values: { sources: ['notes/Design A.md'] } });
  });

  it('refuses a note name two folders share on Enter, and says it is ambiguous', () => {
    const { region, input } = open(form({ suggestions: [] }), host(['a/Design A.md', 'b/Design A.md', ...FILES]));
    keystrokes(input, 'Design A');
    fireEvent.blur(input);
    press(input, 'Enter');
    expect(badges(region)).toEqual([]);
    expect(within(region).getByRole('status').textContent).toBe(t('chat.form.notes.ambiguous', { name: 'Design A' }));
    expect(input.value).toBe('Design A');
  });

  it.each(['design a', 'Design A.md', 'DESIGN A.MD', 'notes/design a'])('resolves the typed name %j on Enter to the one note it names, as Obsidian does', async typed => {
    const { region, input, result } = open(form({ suggestions: [] }), host(['notes/Design A.md', ...FILES]));
    keystrokes(input, typed);
    fireEvent.blur(input);
    input.focus();
    press(input, 'Enter');
    expect(badges(region)).toEqual(['Design A']);

    submit(region);
    await expect(result).resolves.toEqual({ status: 'submitted', values: { sources: ['notes/Design A.md'] } });
  });

  it.each(['design a', 'Design A.md'])('refuses the typed name %j on Enter when two folders share the note, and says it is ambiguous', typed => {
    const { region, input } = open(form({ suggestions: [] }), host(['a/Design A.md', 'b/Design A.md', ...FILES]));
    keystrokes(input, typed);
    fireEvent.blur(input);
    press(input, 'Enter');
    expect(badges(region)).toEqual([]);
    expect(within(region).getByRole('status').textContent).toBe(t('chat.form.notes.ambiguous', { name: typed }));
    expect(input.value).toBe(typed);
  });

  it('resolves a typed name only among the notes in the folder limit', async () => {
    const { region, input, result } = open(form({ folder: 'notes/', suggestions: [] }), host(['notes/Design A.md', 'other/Design A.md', ...FILES]));
    keystrokes(input, 'Design A');
    fireEvent.blur(input);
    input.focus();
    press(input, 'Enter');
    expect(badges(region)).toEqual(['Design A']);

    submit(region);
    await expect(result).resolves.toEqual({ status: 'submitted', values: { sources: ['notes/Design A.md'] } });
  });

  it('resolves a typed path that is exactly a vault path, though a note of that name sits in another folder', async () => {
    const { region, input, result } = open(form({ suggestions: [] }), host(['README.md', 'docs/README.md', ...FILES]));
    keystrokes(input, 'README.md');
    fireEvent.blur(input);
    input.focus();
    press(input, 'Enter');
    expect(badges(region)).toEqual(['README']);

    submit(region);
    await expect(result).resolves.toEqual({ status: 'submitted', values: { sources: ['README.md'] } });
  });

  it('refuses a bare name that two folders share, even when one of them is at the root', () => {
    const { region, input } = open(form({ suggestions: [] }), host(['README.md', 'docs/README.md', ...FILES]));
    keystrokes(input, 'README');
    fireEvent.blur(input);
    press(input, 'Enter');
    expect(badges(region)).toEqual([]);
    expect(within(region).getByRole('status').textContent).toBe(t('chat.form.notes.ambiguous', { name: 'README' }));
  });

  it('resolves a typed folder path in any case to the one note at that path', async () => {
    const { region, input, result } = open(form({ suggestions: [] }), host(['README.md', 'docs/README.md', ...FILES]));
    keystrokes(input, 'docs/readme');
    fireEvent.blur(input);
    input.focus();
    press(input, 'Enter');
    expect(badges(region)).toEqual(['README']);

    submit(region);
    await expect(result).resolves.toEqual({ status: 'submitted', values: { sources: ['docs/README.md'] } });
  });

  it('resolves a typed path to the file spelled exactly that way when a case-insensitive twin exists', async () => {
    const { region, input, result } = open(form({ suggestions: [] }), host(['notes/Design A.md', 'notes/design a.md', ...FILES]));
    keystrokes(input, 'notes/Design A.md');
    fireEvent.blur(input);
    input.focus();
    press(input, 'Enter');

    submit(region);
    await expect(result).resolves.toEqual({ status: 'submitted', values: { sources: ['notes/Design A.md'] } });
  });

  it('types a link with a comma when allowUrls is set, and Enter adds it', async () => {
    const { region, input, result } = open(form({ allowUrls: true, suggestions: [] }));
    keystrokes(input, 'https://example.com/a,b');
    expect(input.value).toBe('https://example.com/a,b');
    press(input, 'Enter');
    expect(badges(region)).toEqual(['https://example.com/a,b']);

    submit(region);
    await expect(result).resolves.toEqual({ status: 'submitted', values: { sources: ['https://example.com/a,b'] } });
  });

  it('matches the full path, so a folder name narrows the completion', () => {
    const { region, input } = open(form({ suggestions: [] }));
    type(input, 'records/rec-memo');
    expect(listed(region).map(row => rowName(row).name)).toEqual(['rec-memo-base']);
  });

  it('offers only files under the folder when one is set', () => {
    const { region, input } = open(form({ folder: 'records/', suggestions: [] }));
    type(input, '2026');
    expect(listed(region)).toHaveLength(0);
    type(input, 'rec');
    // Ranked by fit, so compare the folders as a set: the file under daily/ is never offered.
    expect(listed(region).map(row => rowName(row).folder).sort()).toEqual(['records/', 'records/', 'records/sub/']);
  });

  it('refuses a vault path that is not a note in the vault, and a link without allowUrls', () => {
    const { region, input } = open(form({ suggestions: [] }));
    type(input, 'https://example.com/session/1');
    expect(listed(region).some(row => row.classList.contains('is-create'))).toBe(false);
    press(input, 'Enter');
    expect(badges(region)).toEqual([]);
    expect(within(region).getByRole('status').textContent).toBe(t('chat.form.notes.urlNotAllowed'));

    type(input, 'nope');
    press(input, 'Enter');
    expect(within(region).getByRole('status').textContent).toBe(t('chat.form.notes.notInVault'));
  });

  it('accepts a link typed with allowUrls and submits it with the notes', async () => {
    const { region, input, result } = open(form({ allowUrls: true, suggestions: [] }));
    type(input, 'https://example.com/session/1');
    const create = listed(region).at(-1)!;
    expect(create.classList.contains('is-create')).toBe(true);
    expect(create.textContent).toContain(t('chat.form.notes.addUrl', { url: 'https://example.com/session/1' }));
    fireEvent.click(create);
    expect(badges(region)).toEqual(['https://example.com/session/1']);

    submit(region);
    await expect(result).resolves.toEqual({ status: 'submitted', values: { sources: ['https://example.com/session/1'] } });
  });

  it('leaves a suggestion the vault lacks out of the list, and Enter on its name only says so', () => {
    const { region, input } = open(form({ suggestions: [{ value: 'records/gone.md', description: 'Deleted since' }] }));
    type(input, 'gone');
    expect(listed(region)).toHaveLength(0);
    press(input, 'Enter');
    expect(badges(region)).toEqual([]);
    expect(within(region).getByRole('status').textContent).toBe(t('chat.form.notes.notInVault'));
  });

  it('marks a suggestion the vault lacks as missing, and does not add it', () => {
    const { region, input } = open(form({ suggestions: [{ value: 'records/gone.md', description: 'Deleted since' }] }));
    const row = within(region).getByRole('checkbox', { name: /gone/ });
    expect(row.getAttribute('aria-disabled')).toBe('true');
    expect(row.textContent).toContain(t('chat.form.notes.missing'));
    fireEvent.click(row);
    expect(badges(region)).toEqual([]);
    expect(within(region).getByRole('status').textContent).toBe(t('chat.form.notes.notInVault'));
    expect(input.value).toBe('');
  });

  it('marks an initial value the vault lacks, and submits it as the data gave it', async () => {
    const { region, result } = open(form({ suggestions: [] }, { sources: ['records/gone.md', 'records/rec-agent-view.md'] }));
    const badge = (name: string) => [...region.querySelectorAll('.claudian-a2ui-tag')].find(el => shownName(el.firstElementChild!) === name)!;
    expect(badge('gone').querySelector('.claudian-a2ui-note-missing')?.textContent).toBe(t('chat.form.notes.missing'));
    expect(badge('rec-agent-view').querySelector('.claudian-a2ui-note-missing')).toBeNull();

    submit(region);
    await expect(result).resolves.toEqual({ status: 'submitted', values: { sources: ['records/gone.md', 'records/rec-agent-view.md'] } });
  });

  it('does not mark an initial value without a host, because the vault is unknown', () => {
    const { region } = open(form({ suggestions: [] }, { sources: ['records/gone.md'] }), null);
    expect(badges(region)).toEqual(['gone']);
    expect(region.querySelector('.claudian-a2ui-tag .claudian-a2ui-note-missing')).toBeNull();
  });

  it('offers no completion without a host, and shows the suggestion as missing because the vault files are unknown', () => {
    const { region, input } = open(form(), null);
    type(input, 'rec');
    expect(listed(region)).toHaveLength(0);
    expect(within(region).getByRole('checkbox', { name: /rec-memo-base/ }).getAttribute('aria-disabled')).toBe('true');
  });

  it('closes the listbox on the first Escape and cancels the form on the second', async () => {
    const { region, input, result, prompts } = open(form());
    input.focus();
    type(input, 'agent');
    expect(input.getAttribute('aria-expanded')).toBe('true');
    expect(prompts.handleEscape()).toBe(true);
    expect(input.getAttribute('aria-expanded')).toBe('false');
    expect(region.isConnected).toBe(true);
    expect(prompts.handleEscape()).toBe(true);
    await expect(result).resolves.toEqual({ status: 'cancelled' });
  });

  it('has no accessibility violations while the listbox is open', async () => {
    const { parent, input } = open(form());
    type(input, 'agent');
    expect(await axe(parent)).toHaveNoViolations();
  });
});

describe('NotePicker in the transcript', () => {
  it('writes each note as [[its path without .md]] and each link as typed', () => {
    const container = document.body.createDiv();
    renderAskFormContent(container, {
      input: form() as unknown as Record<string, unknown>,
      result: JSON.stringify({ status: 'submitted', values: { sources: ['records/rec-agent-view.md', 'https://example.com/s/1'] } }),
    });
    expect(container.querySelector('dd')!.textContent).toBe('[[records/rec-agent-view]] https://example.com/s/1');
  });

  it('keeps two notes with the same basename apart', () => {
    const container = document.body.createDiv();
    renderAskFormContent(container, {
      input: form() as unknown as Record<string, unknown>,
      result: JSON.stringify({ status: 'submitted', values: { sources: ['a/README.md', 'b/README.md'] } }),
    });
    expect(container.querySelector('dd')!.textContent).toBe('[[a/README]] [[b/README]]');
  });
});
