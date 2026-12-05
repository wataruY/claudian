import { decodeSessionToolCall, SESSION_TOOL_SPECS } from '@/core/session-tools/sessionToolSpecs';

const TOOL = 'claudian_ask_user_form';

const validForm = () => ({
  title: 'Deploy options',
  components: [
    { id: 'root', component: 'Column', children: ['intro', 'env', 'notes', 'ok'] },
    { id: 'intro', component: 'Text', text: 'Pick a target', variant: 'h3' },
    {
      id: 'env', component: 'ChoicePicker', label: 'Environment', value: { path: '/env' },
      options: [{ label: 'Staging', value: 'staging' }, { label: 'Prod', value: 'prod' }],
    },
    { id: 'notes', component: 'TextField', label: 'Notes', value: { path: '/notes' }, validationRegexp: '^[a-z ]*$' },
    { id: 'ok', component: 'CheckBox', label: 'Confirm', value: { path: '/ok' } },
  ],
  data: { env: ['staging'], ok: true },
});

function decode(args: unknown) {
  return decodeSessionToolCall(TOOL, args);
}

function expectError(args: unknown, pattern: RegExp) {
  const result = decode(args);
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.error).toMatch(pattern);
}

function withComponents(components: unknown[], extra: Record<string, unknown> = {}) {
  return { components, ...extra };
}

describe('claudian_ask_user_form decoding', () => {
  it('is registered as a session tool with a compact description', () => {
    const spec = SESSION_TOOL_SPECS.find(item => item.name === TOOL)!;
    expect(spec).toBeDefined();
    expect(spec.inputSchema.required).toEqual(['components']);
    expect(spec.description.length).toBeLessThan(2500);
    expect(spec.description).toContain('root');
  });

  it('decodes a valid form', () => {
    const result = decode(validForm());
    expect(result).toEqual({ ok: true, call: { tool: TOOL, args: validForm() } });
  });

  it('decodes every supported component', () => {
    const result = decode(withComponents([
      { id: 'root', component: 'Card', child: 'row' },
      { id: 'row', component: 'Row', children: ['d', 'n', 's', 'dt', 'ch'], justify: 'start', align: 'center' },
      { id: 'd', component: 'Divider', axis: 'vertical' },
      { id: 'n', component: 'TextField', label: 'N', variant: 'number', value: { path: '/n' } },
      { id: 's', component: 'Slider', label: 'S', min: 1, max: 5, value: { path: '/s' } },
      { id: 'dt', component: 'DateTimeInput', value: { path: '/dt' }, enableDate: true, enableTime: false },
      { id: 'ch', component: 'ChoicePicker', variant: 'mutuallyExclusive', displayStyle: 'chips',
        options: [{ label: 'A', value: 'a' }], value: { path: '/ch' } },
    ]));
    expect(result.ok).toBe(true);
  });

  it.each([
    ['unknown component', { id: 'x', component: 'Button', text: 'hi' }, /unknown component "Button"/i],
    ['unknown prop', { id: 'x', component: 'Text', text: 'hi', color: 'red' }, /unknown (prop|property).*"color"/i],
  ])('rejects %s', (_label, extra, pattern) => {
    expectError(withComponents([
      { id: 'root', component: 'Column', children: ['x', 'c'] },
      extra,
      { id: 'c', component: 'CheckBox', label: 'C', value: { path: '/c' } },
    ]), pattern);
  });

  it('rejects duplicate ids', () => {
    expectError(withComponents([
      { id: 'root', component: 'Column', children: ['c'] },
      { id: 'c', component: 'CheckBox', label: 'C', value: { path: '/c' } },
      { id: 'c', component: 'Text', text: 'again' },
    ]), /duplicate id "c"/i);
  });

  it('requires exactly one root', () => {
    expectError(withComponents([
      { id: 'a', component: 'CheckBox', label: 'C', value: { path: '/c' } },
    ]), /"root"/);
  });

  it('rejects a child reference that does not resolve', () => {
    expectError(withComponents([
      { id: 'root', component: 'Column', children: ['missing'] },
    ]), /"missing"/);
  });

  it('rejects cycles', () => {
    expectError(withComponents([
      { id: 'root', component: 'Column', children: ['a'] },
      { id: 'a', component: 'Card', child: 'root' },
    ]), /cycle/i);
  });

  it('rejects components not reachable from root', () => {
    expectError(withComponents([
      { id: 'root', component: 'Column', children: ['c'] },
      { id: 'c', component: 'CheckBox', label: 'C', value: { path: '/c' } },
      { id: 'orphan', component: 'Text', text: 'lost' },
    ]), /"orphan".*reachable/i);
  });

  it('rejects more than 60 components', () => {
    const items = Array.from({ length: 60 }, (_, index) => ({ id: `t${index}`, component: 'Text', text: 'x' }));
    expectError(withComponents([
      { id: 'root', component: 'Column', children: [...items.map(item => item.id), 'c'] },
      ...items,
      { id: 'c', component: 'CheckBox', label: 'C', value: { path: '/c' } },
    ]), /at most 60/i);
  });

  it('requires at least one input component', () => {
    expectError(withComponents([
      { id: 'root', component: 'Text', text: 'nothing to answer' },
    ]), /input component/i);
  });

  it.each(['/a/b', 'a', '/', '/a b', '/a.b'])('rejects binding path %s', (path) => {
    expectError(withComponents([
      { id: 'root', component: 'CheckBox', label: 'C', value: { path } },
    ]), /binding path/i);
  });

  it('rejects a path bound by two inputs', () => {
    expectError(withComponents([
      { id: 'root', component: 'Column', children: ['a', 'b'] },
      { id: 'a', component: 'CheckBox', label: 'A', value: { path: '/x' } },
      { id: 'b', component: 'CheckBox', label: 'B', value: { path: '/x' } },
    ]), /"\/x".*(more than one|bound)/i);
  });

  it.each([
    ['TextField', { component: 'TextField', label: 'T', value: { path: '/k' } }, 5],
    ['DateTimeInput', { component: 'DateTimeInput', value: { path: '/k' } }, true],
    ['CheckBox', { component: 'CheckBox', label: 'C', value: { path: '/k' } }, 'yes'],
    ['Slider', { component: 'Slider', max: 10, value: { path: '/k' } }, '3'],
    ['ChoicePicker', { component: 'ChoicePicker', options: [{ label: 'A', value: 'a' }], value: { path: '/k' } }, 'a'],
  ])('rejects data of the wrong type for %s', (_name, component, wrong) => {
    expectError({ components: [{ id: 'root', ...component }], data: { k: wrong } }, /data.*"k"/i);
  });

  it('rejects a validationRegexp that does not compile', () => {
    expectError(withComponents([
      { id: 'root', component: 'TextField', label: 'T', value: { path: '/t' }, validationRegexp: '(' },
    ]), /validationRegexp/);
  });

  it('rejects non-object arguments and a missing component list', () => {
    expectError({}, /components/);
    expectError({ components: 'nope' }, /components/);
    expectError({ components: [], extra: 1 }, /unexpected argument "extra"/i);
  });
});
