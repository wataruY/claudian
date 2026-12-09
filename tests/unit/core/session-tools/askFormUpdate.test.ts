import type { SessionToolAskFormArgs } from '@/core/session-tools/askFormSpec';
import { applyAskFormContinuation } from '@/core/session-tools/askFormUpdate';

/** An open form with one component of each updatable kind, plus one that no continuation may change. */
const FORM: SessionToolAskFormArgs = {
  title: 'Plan',
  components: [
    { id: 'root', component: 'Column', children: ['intro', 'name', 'tags', 'source', 'env', 'explained'] },
    { id: 'intro', component: 'Text', text: 'Hello', variant: 'h3' },
    { id: 'name', component: 'TextField', label: 'Name', value: { path: '/name' }, suggestions: [{ value: 'orca' }] },
    { id: 'tags', component: 'TagPicker', label: 'Tags', value: { path: '/tags' }, suggestions: [{ value: 'beads' }] },
    { id: 'source', component: 'NotePicker', label: 'Source', value: { path: '/source' }, folder: 'notes/', suggestions: [{ value: 'notes/A.md' }] },
    {
      id: 'env', component: 'ChoicePicker', label: 'Env', value: { path: '/env' },
      options: [{ label: 'Staging', value: 'staging' }, { label: 'Prod', value: 'prod' }],
    },
    { id: 'explained', component: 'Explained', child: 'ok', description: 'Context' },
    { id: 'ok', component: 'CheckBox', label: 'OK', value: { path: '/ok' } },
  ],
  data: { env: ['staging'] },
  allowRequests: true,
};

const TYPED = { name: 'orca-draft', tags: ['beads'], source: [], env: ['staging'], ok: true };

function componentOf(args: SessionToolAskFormArgs, id: string) {
  return args.components.find(component => component.id === id)!;
}

describe('applyAskFormContinuation', () => {
  it('applies each allowed change, keeps the rest of the form, and returns the reply', () => {
    const result = applyAskFormContinuation(FORM, {
      update: [
        { id: 'name', suggestions: [{ value: 'Orca', description: 'From the note' }] },
        { id: 'tags', suggestions: [{ value: 'paseo' }] },
        { id: 'source', suggestions: [{ value: 'notes/B.md' }] },
        { id: 'env', options: [{ value: 'prod', suggested: true, description: 'Live traffic' }] },
        { id: 'explained', description: 'Two proposals below' },
        { id: 'intro', text: 'Pick a target' },
      ],
      reply: 'Added one suggestion.',
    }, TYPED);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.reply).toBe('Added one suggestion.');
    expect(result.args.data).toEqual(TYPED);
    expect(result.args.title).toBe('Plan');
    expect(result.args.allowRequests).toBe(true);
    expect(componentOf(result.args, 'name')).toMatchObject({ suggestions: [{ value: 'Orca', description: 'From the note' }], value: { path: '/name' } });
    expect(componentOf(result.args, 'tags')).toMatchObject({ suggestions: [{ value: 'paseo' }] });
    expect(componentOf(result.args, 'source')).toMatchObject({ suggestions: [{ value: 'notes/B.md' }] });
    expect(componentOf(result.args, 'env')).toMatchObject({
      options: [
        { label: 'Staging', value: 'staging' },
        { label: 'Prod', value: 'prod', suggested: true, description: 'Live traffic' },
      ],
    });
    expect(componentOf(result.args, 'explained')).toMatchObject({ description: 'Two proposals below', child: 'ok' });
    expect(componentOf(result.args, 'intro')).toMatchObject({ text: 'Pick a target', variant: 'h3' });
  });

  it('reports every disallowed part of a continuation in one numbered problem report', () => {
    const result = applyAskFormContinuation(FORM, {
      components: [],
      data: { name: 'x' },
      reply: 42,
      update: [
        { id: 'name', value: { path: '/other' } },
        { id: 'env', options: [{ value: 'dev', suggested: true }] },
        { id: 'ghost', suggestions: [] },
        { id: 'ok', checks: [] },
        { id: 'intro', text: 'Hi', variant: 'h1' },
      ],
    }, TYPED);

    expect(result).toEqual({ ok: false, error: [
      '8 problems in the continuation:',
      '1. Unexpected argument "components". A continuation takes only "formId", "update" and "reply"; to start a new form, call without formId.',
      '2. Unexpected argument "data". A continuation takes only "formId", "update" and "reply"; to start a new form, call without formId.',
      '3. "reply" must be Markdown text.',
      '4. update[0] (id "name", TextField) cannot change "value"; it accepts only "suggestions".',
      '5. update[1] (id "env") option 0 names "dev", which is not an option of the picker. Options cannot be added or removed.',
      '6. update[2] names "ghost", which no component of the form has. Continuations change existing components only; to add or remove one, call without formId.',
      '7. update[3] (id "ok", CheckBox) cannot be updated. Only TextField, TagPicker and NotePicker (suggestions), ChoicePicker (options), Explained (description) and Text (text) can.',
      '8. update[4] (id "intro", Text) cannot change "variant"; it accepts only "text".',
    ].join('\n') });
  });

  it('checks the merged form, so a suggestion the form would refuse is reported as a form problem', () => {
    const result = applyAskFormContinuation(FORM, { update: [{ id: 'tags', suggestions: [{ value: 'not a tag!' }] }] }, TYPED);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain('1 problem in the form:');
    expect(result.error).toContain('is not a valid Obsidian tag');
  });

  it('reports a component listed twice and a ChoicePicker option whose flags are not booleans or strings', () => {
    const result = applyAskFormContinuation(FORM, {
      update: [
        { id: 'name', suggestions: [] },
        { id: 'name', suggestions: [] },
        { id: 'env', options: [{ value: 'staging', suggested: 'yes' }, { value: 'prod', description: 3 }] },
      ],
    }, TYPED);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBe([
      '3 problems in the continuation:',
      '1. update[1] repeats id "name" from update[0]; give each component one entry.',
      '2. update[2] (id "env") option 0 has "suggested" that is not true or false.',
      '3. update[2] (id "env") option 1 has "description" that is not a string.',
    ].join('\n'));
  });

  it('treats null as omitted for every continuation key, as harnesses that send nulls do', () => {
    const result = applyAskFormContinuation(FORM, { update: null, reply: null, components: null, data: null, allowRequests: null, title: null }, TYPED);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.reply).toBeUndefined();
    expect(componentOf(result.args, 'name')).toMatchObject({ suggestions: [{ value: 'orca' }] });
  });
});
