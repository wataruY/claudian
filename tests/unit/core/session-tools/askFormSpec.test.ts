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
    {
      id: 'notes', component: 'TextField', label: 'Notes', value: { path: '/notes' },
      checks: [{ condition: { call: 'regex', args: { value: { path: '/notes' }, pattern: '^[a-z ]*$' } }, message: 'Lowercase only' }],
    },
    { id: 'ok', component: 'CheckBox', label: 'Confirm', value: { path: '/ok' } },
  ],
  data: { env: ['staging'], ok: true },
});

function decode(args: unknown) {
  return decodeSessionToolCall(TOOL, args);
}

/** The model-facing error for arguments the decoder must reject; empty when it accepted them. */
function errorOf(args: unknown): string {
  const result = decode(args);
  return result.ok ? '' : result.error;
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
    expect(spec.description).toContain('TagPicker');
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
    ['unknown component', { id: 'x', component: 'Button', text: 'hi' }, /Button/],
    ['unknown prop', { id: 'x', component: 'Text', text: 'hi', color: 'red' }, /color/],
  ])('rejects %s', (_label, extra, pattern) => {
    expect(errorOf(withComponents([
      { id: 'root', component: 'Column', children: ['x', 'c'] },
      extra,
      { id: 'c', component: 'CheckBox', label: 'C', value: { path: '/c' } },
    ]))).toMatch(pattern);
  });

  it('names the missing "component" key instead of web_core\'s "without a type"', () => {
    const error = errorOf(withComponents([
      { id: 'root', component: 'Column', children: ['q1'] },
      { id: 'q1', type: 'ChoicePicker', label: 'Pick', value: { path: '/p' }, options: [{ label: 'A', value: 'a' }] },
    ]));
    expect(error).toMatch(/components\[1\] \(id "q1"\) has no "component" key/);
    expect(error).toMatch(/the key is "component", not "type"/);
  });

  describe('Explained', () => {
    const explained = (extra: Record<string, unknown> = {}) => withComponents([
      { id: 'root', component: 'Explained', child: 'pick', description: 'Look at ![[shot.png]]', ...extra },
      { id: 'pick', component: 'CheckBox', label: 'OK', value: { path: '/ok' } },
    ]);

    it('accepts a description bound to the data model', () => {
      expect(decode(explained()).ok).toBe(true);
      expect(decode(explained({ description: { path: '/note' } })).ok).toBe(true);
    });

    it('rejects a child that does not resolve', () => {
      expect(errorOf(explained({ child: 'missing' }))).toMatch(/'missing'/);
    });

    it('rejects an unknown key', () => {
      expect(errorOf(explained({ color: 'red' }))).toMatch(/color/);
    });

    it('requires a description', () => {
      expect(errorOf(explained({ description: undefined }))).toMatch(/description/);
    });

    it('rejects a child that a Column also places, which would render it twice', () => {
      expect(errorOf(withComponents([
        { id: 'root', component: 'Column', children: ['ex', 'pick'] },
        { id: 'ex', component: 'Explained', child: 'pick', description: 'Why' },
        { id: 'pick', component: 'CheckBox', label: 'OK', value: { path: '/ok' } },
      ]))).toMatch(/"pick" is placed by both "root" and "ex"/);
    });

    it('accepts the child placed only by the Explained', () => {
      expect(decode(withComponents([
        { id: 'root', component: 'Column', children: ['ex'] },
        { id: 'ex', component: 'Explained', child: 'pick', description: 'Why' },
        { id: 'pick', component: 'CheckBox', label: 'OK', value: { path: '/ok' } },
      ])).ok).toBe(true);
    });
  });

  describe('ChoicePicker option descriptions', () => {
    const picker = (options: unknown[]) => withComponents([
      { id: 'root', component: 'ChoicePicker', label: 'Pick', value: { path: '/pick' }, options },
    ]);

    it('accepts a string description', () => {
      expect(decode(picker([{ label: 'A', value: 'a', description: 'Shown as ![[a.png]]' }, { label: 'B', value: 'b' }])).ok).toBe(true);
    });

    it('rejects a description that is not a string', () => {
      expect(errorOf(picker([{ label: 'A', value: 'a', description: { path: '/x' } }]))).toMatch(/description.*string/i);
    });
  });

  describe('TagPicker', () => {
    const tags = (extra: Record<string, unknown> = {}) => withComponents([
      { id: 'root', component: 'TagPicker', label: 'Tags', value: { path: '/tags' }, ...extra },
    ], { data: { tags: ['idea'] } });
    const suggestion = (value: string, extra: Record<string, unknown> = {}) => ({ value, ...extra });

    it('accepts suggestions with a reason, allowNew and max', () => {
      expect(decode(tags({
        suggestions: [suggestion('bug-report', { description: 'The entry is a bug report', recommended: true }), suggestion('#Idea/new')],
        allowNew: false,
        max: 3,
        checks: [{ condition: { call: 'required', args: { value: { path: '/tags' } } }, message: 'Pick one' }],
      })).ok).toBe(true);
      expect(decode(tags()).ok).toBe(true);
    });

    it.each([
      ['an unknown key', { color: 'red' }, /color/],
      ['options', { options: [{ label: 'A', value: 'a' }] }, /options/],
      ['more than 5 suggestions', { suggestions: ['a', 'b', 'c', 'd', 'e', 'f'].map(value => suggestion(value)) }, /suggestions/],
      ['a suggestion that is not an object', { suggestions: ['a'] }, /suggestions/],
      ['a suggestion with a non-string reason', { suggestions: [suggestion('a', { description: { path: '/x' } })] }, /description/],
      ['an unknown suggestion key', { suggestions: [suggestion('a', { label: 'A' })] }, /label/],
      ['a non-integer max', { max: 1.5 }, /max/],
      ['a suggestion that is not a valid tag', { suggestions: [suggestion('2024')] }, /"2024".*valid Obsidian tag/],
      ['a suggestion with a forbidden character', { suggestions: [suggestion('a.b')] }, /"a\.b".*valid Obsidian tag/],
      ['a duplicate suggestion', { suggestions: [suggestion('idea'), suggestion('#Idea')] }, /"Idea" is listed twice/],
      ['a value without a binding', { value: ['a'] }, /"root".*binding/],
      ['a value bound to the root', { value: { path: '/' } }, /"root".*binding/],
    ])('rejects %s', (_label, extra, pattern) => {
      expect(errorOf(tags(extra))).toMatch(pattern);
    });

    it('seeds the answer with an empty list when the data does not hold the key', () => {
      const result = decode(withComponents([{ id: 'root', component: 'TagPicker', value: { path: '/t' } }]));
      expect(result.ok).toBe(true);
    });
  });

  it('rejects duplicate ids', () => {
    expect(errorOf(withComponents([
      { id: 'root', component: 'Column', children: ['c'] },
      { id: 'c', component: 'CheckBox', label: 'C', value: { path: '/c' } },
      { id: 'c', component: 'Text', text: 'again' },
    ]))).toMatch(/duplicate.*'c'/i);
  });

  it('requires exactly one root', () => {
    expect(errorOf(withComponents([
      { id: 'a', component: 'CheckBox', label: 'C', value: { path: '/c' } },
    ]))).toMatch(/root/);
  });

  it('rejects a child reference that does not resolve', () => {
    expect(errorOf(withComponents([
      { id: 'root', component: 'Column', children: ['missing'] },
    ]))).toMatch(/'missing'/);
  });

  it('rejects cycles', () => {
    expect(errorOf(withComponents([
      { id: 'root', component: 'Column', children: ['a'] },
      { id: 'a', component: 'Card', child: 'root' },
    ]))).toMatch(/circular/i);
  });

  it('rejects components not reachable from root', () => {
    expect(errorOf(withComponents([
      { id: 'root', component: 'Column', children: ['c'] },
      { id: 'c', component: 'CheckBox', label: 'C', value: { path: '/c' } },
      { id: 'orphan', component: 'Text', text: 'lost' },
    ]))).toMatch(/'orphan'.*reachable/i);
  });

  it('rejects more than 60 components', () => {
    const items = Array.from({ length: 60 }, (_, index) => ({ id: `t${index}`, component: 'Text', text: 'x' }));
    expect(errorOf(withComponents([
      { id: 'root', component: 'Column', children: [...items.map(item => item.id), 'c'] },
      ...items,
      { id: 'c', component: 'CheckBox', label: 'C', value: { path: '/c' } },
    ]))).toMatch(/at most 60/i);
  });





  it('rejects a validationRegexp that does not compile', () => {
    expect(errorOf(withComponents([
      { id: 'root', component: 'TextField', label: 'T', value: { path: '/t' }, validationRegexp: '(' },
    ]))).toMatch(/validationRegexp/);
  });

  it('rejects non-object arguments and a missing component list', () => {
    expect(errorOf({})).toMatch(/components/);
    expect(errorOf({ components: 'nope' })).toMatch(/components/);
    expect(errorOf({ components: [], extra: 1 })).toMatch(/unexpected argument "extra"/i);
  });
});

describe('claudian_ask_user_form checks, expressions and model-facing errors', () => {
  const field = (extra: Record<string, unknown>) => ({
    id: 'root', component: 'TextField', label: 'Email', value: { path: '/user/email' }, ...extra,
  });

  it('accepts checks, formatString text bound to data, and nested binding paths', () => {
    const result = decode({
      components: [
        { id: 'root', component: 'Column', children: ['hello', 'email'] },
        { id: 'hello', component: 'Text', text: { call: 'formatString', args: { value: 'Hi ${/user/name}' } } },
        field({
          id: 'email',
          checks: [
            { condition: { call: 'required', args: { value: { path: '/user/email' } } }, message: 'Required' },
            { condition: { call: 'email', args: { value: { path: '/user/email' } } }, message: 'Not an email' },
          ],
        }),
      ],
      data: { user: { name: 'Ann' } },
    });
    expect(result.ok).toBe(true);
  });

  it('names the supported components when one is unknown', () => {
    const error = errorOf(withComponents([{ id: 'root', component: 'Button', child: 'x' }]));
    expect(error).toContain('Button');
    for (const name of ['Column', 'TextField', 'ChoicePicker']) expect(error).toContain(name);
  });

  it('states a missing property once instead of once per schema alternative', () => {
    const error = errorOf(withComponents([{ id: 'root', component: 'Text' }]));
    expect(error).toContain('root');
    expect(error.match(/text:/g)).toHaveLength(1);
  });

  it('rejects a function outside the supported set', () => {
    const error = errorOf(withComponents([field({
      checks: [{ condition: { call: 'openUrl', args: { url: 'https://example.com' } }, message: 'x' }],
    })]));
    expect(error).toContain('openUrl');
  });

  it.each(['(', '(a)\\1', '(a+)+$'])('rejects the regex check pattern %s that could never evaluate safely', (pattern) => {
    const error = errorOf(withComponents([field({
      checks: [{ condition: { call: 'regex', args: { value: { path: '/user/email' }, pattern } }, message: 'x' }],
    })]));
    expect(error).toMatch(/regex/i);
    expect(error).toContain('"root"');
  });

  it('points validationRegexp users at checks', () => {
    expect(errorOf(withComponents([field({ validationRegexp: '^a$' })]))).toMatch(/checks/);
  });

  it.each([
    ['a literal value', 'hello'],
    ['the root path', { path: '/' }],
    ['a function call', { call: 'formatString', args: { value: 'x' } }],
  ])('rejects an input whose value is %s instead of a binding below the root', (_label, value) => {
    expect(errorOf(withComponents([field({ value })]))).toMatch(/"root".*(binding|path)/i);
  });
});
