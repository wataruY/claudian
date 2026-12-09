import { decodeAskFormArgs } from '@/core/session-tools/askFormSpec';
import { decodeSessionToolCall, SESSION_TOOL_SPECS } from '@/core/session-tools/sessionToolSpecs';

import form0 from '../../../fixtures/a2ui/retrial-form-0.json';
import form1 from '../../../fixtures/a2ui/retrial-form-1.json';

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
    expect(spec.inputSchema.required).toBeUndefined();
    expect(spec.description.length).toBeLessThan(3000);
    expect(spec.description).toContain('root');
    expect(spec.description).toContain('TagPicker');
    expect(spec.description).toContain('NotePicker');
    expect(spec.description).toContain('List {children');
    expect(spec.description).toContain('(place child only here)');
  });

  it('keeps the rules the model acts on: cancel ends the turn, embeds, checks block submit, formatString follows the data', () => {
    const { description } = SESSION_TOOL_SPECS.find(item => item.name === TOOL)!;
    expect(description).toContain('on a timeout or harness cancel, end the turn');
    expect(description).toContain('![[Note#heading]]');
    expect(description).toContain('submit is blocked with the message until it holds');
    expect(description).toContain('which follows the data');
    expect(description).not.toContain('}}, (also');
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

    it('accepts suggested on an option, with or without a description', () => {
      expect(decode(picker([{ label: 'A', value: 'a', suggested: true, description: 'Why' }, { label: 'B', value: 'b', suggested: false }])).ok).toBe(true);
    });

    it.each([
      ['a suggested that is not a boolean', { label: 'A', value: 'a', suggested: 'yes' }, /suggested/],
      ['a recommended key, which is not an option key', { label: 'A', value: 'a', recommended: true }, /recommended/],
    ])('rejects %s', (_label, option, pattern) => {
      expect(errorOf(picker([option]))).toMatch(pattern);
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

  describe('TextField suggestions', () => {
    const field = (extra: Record<string, unknown> = {}) => withComponents([
      { id: 'root', component: 'TextField', label: 'Notes', value: { path: '/notes' }, ...extra },
    ]);
    const suggestion = (value: unknown, extra: Record<string, unknown> = {}) => ({ value, ...extra });

    it('accepts suggestions with a plain reason, multi-line values included', () => {
      expect(decode(field({
        variant: 'longText',
        suggestions: [suggestion('First line\nSecond line', { description: 'Fits the note' }), suggestion('Short')],
      })).ok).toBe(true);
      expect(decode(field({ suggestions: [] })).ok).toBe(true);
    });

    it.each([
      ['more than 5 suggestions', { suggestions: ['a', 'b', 'c', 'd', 'e', 'f'].map(value => suggestion(value)) }, /suggestions.*at most 5/],
      ['a suggestion that is not an object', { suggestions: ['a'] }, /suggestions/],
      ['an empty value', { suggestions: [suggestion('')] }, /value/],
      ['a non-string reason', { suggestions: [suggestion('a', { description: { path: '/x' } })] }, /description/],
      ['an unknown key in a suggestion', { suggestions: [suggestion('a', { recommended: true })] }, /recommended/],
      ['an unknown key on the field', { color: 'red' }, /color/],
    ])('rejects %s', (_label, extra, pattern) => {
      expect(errorOf(field(extra))).toMatch(pattern);
    });
  });

  describe('number TextField', () => {
    const number = (extra: Record<string, unknown> = {}, data?: Record<string, unknown>) => ({
      ...withComponents([{ id: 'root', component: 'TextField', label: 'Count', variant: 'number', value: { path: '/n' }, ...extra }]),
      ...(data ? { data } : {}),
    });

    it.each([
      ['an integer', '12'],
      ['a negative decimal', '-3.5'],
      ['an exponent', '1e3'],
      ['a fraction without a leading digit', '.5'],
      ['an upper-case exponent with a sign', '2E-4'],
      ['the largest exponent a double holds', '1e308'],
      ['the empty value', ''],
      ['a number', 7],
    ])('accepts initial data that is %s, which an input keeps', (_label, value) => {
      expect(decode(number({}, { n: value })).ok).toBe(true);
    });

    it.each([
      ['prose', 'about 5'],
      ['a trailing point', '5.'],
      ['a leading plus', '+5'],
      ['a space', ' 5'],
      ['a thousands separator', '1,000'],
      ['a word the number grammar lacks', 'Infinity'],
      ['an exponent past the largest double', '1e309'],
      ['a boolean', true],
    ])('rejects initial data that is %s, which the input drops', (_label, value) => {
      expect(errorOf(number({}, { n: value }))).toContain(`Component "root" (TextField): initial value ${JSON.stringify(value)} is not a number`);
    });

    it('rejects a suggestion the input would drop, and names the value', () => {
      expect(errorOf(number({ suggestions: [{ value: 'about 5' }] })))
        .toContain('Component "root" (TextField): suggestion "about 5" is not a number');
    });

    it('accepts a numeric suggestion', () => {
      expect(decode(number({ suggestions: [{ value: '5' }] })).ok).toBe(true);
    });

    it('checks each List row against the row-relative binding, and names the row', () => {
      const result = errorOf(withComponents([
        { id: 'root', component: 'List', children: { componentId: 'row', path: '/atoms' } },
        { id: 'row', component: 'Column', children: ['level'] },
        { id: 'level', component: 'TextField', label: 'Level', variant: 'number', value: { path: 'detail/level' } },
      ], { data: { atoms: [{ detail: { level: '3' } }, { detail: { level: 'high' } }] } }));
      expect(result).toContain('Component "level" (TextField) at "/atoms/1": initial value "high" is not a number');
      expect(result).not.toContain('/atoms/0');
    });
  });

  describe('NotePicker', () => {
    const notes = (extra: Record<string, unknown> = {}) => withComponents([
      { id: 'root', component: 'NotePicker', label: 'Sources', value: { path: '/sources' }, ...extra },
    ], { data: { sources: ['records/a.md'] } });
    const suggestion = (value: string, extra: Record<string, unknown> = {}) => ({ value, ...extra });

    it('accepts suggested vault paths with a reason, a folder, allowUrls and max', () => {
      expect(decode(notes({
        suggestions: [suggestion('records/rec-b.md', { description: 'Same decision', recommended: true }), suggestion('https://example.com/s/1')],
        folder: 'records/',
        allowUrls: true,
        max: 3,
      })).ok).toBe(true);
      expect(decode(notes()).ok).toBe(true);
    });

    it('accepts a folder given without its trailing slash', () => {
      expect(decode(notes({ folder: 'records', suggestions: [suggestion('records/rec-b.md')] })).ok).toBe(true);
    });

    // The picker holds an initial value as given, so it must meet the rules a suggestion meets.
    it.each([
      ['outside its folder', { folder: 'records/' }, 'daily/a.md', /Component "root" \(NotePicker\): initial value "daily\/a\.md".*outside the folder "records\/"/],
      ['a link without allowUrls', {}, 'https://example.com/s/1', /Component "root" \(NotePicker\): initial value "https:\/\/example\.com\/s\/1".*allowUrls/],
      ['not a vault path', {}, '/records/a.md', /Component "root" \(NotePicker\): initial value "\/records\/a\.md".*not a vault path/],
    ])('rejects an initial value %s', (_label, extra, value, pattern) => {
      expect(errorOf({ ...notes(extra), data: { sources: [value] } })).toMatch(pattern);
    });

    it('accepts initial values under the folder, and links when allowUrls is set', () => {
      expect(decode({
        ...notes({ folder: 'records/', allowUrls: true }),
        data: { sources: ['records/a.md', 'https://example.com/s/1'] },
      }).ok).toBe(true);
    });

    // A NotePicker in a List template holds each row's initial value under the same rules, read at its row-relative path.
    const rowNotes = (extra: Record<string, unknown> = {}, rows: unknown[] = [{ sources: ['records/a.md'] }]) => withComponents([
      { id: 'root', component: 'List', children: { componentId: 'row', path: '/atoms' } },
      { id: 'row', component: 'Column', children: ['src'] },
      { id: 'src', component: 'NotePicker', label: 'Source', value: { path: 'sources' }, folder: 'records/', ...extra },
    ], { data: { atoms: rows } });

    it('checks each row of a List against the NotePicker rules and names the row it is in', () => {
      expect(errorOf(rowNotes({}, [{ sources: ['records/a.md'] }, { sources: ['records/b.md', 'daily/c.md'] }])))
        .toContain('Component "src" (NotePicker) at "/atoms/1": initial value "daily/c.md" is outside the folder "records/".');
      expect(errorOf(rowNotes({}, [{ sources: ['https://example.com/s/1'] }])))
        .toContain('Component "src" (NotePicker) at "/atoms/0": initial value "https://example.com/s/1" is a link; set "allowUrls": true');
    });

    it('accepts row values that meet the rules, and rows without the key', () => {
      expect(decode(rowNotes({ allowUrls: true }, [{ sources: ['records/a.md', 'https://example.com/s/1'] }, {}])).ok).toBe(true);
    });

    it.each([
      ['an unknown key', { color: 'red' }, /color/],
      ['options', { options: [{ label: 'A', value: 'a' }] }, /options/],
      ['more than 5 suggestions', { suggestions: ['a', 'b', 'c', 'd', 'e', 'f'].map(value => suggestion(`records/${value}.md`)) }, /suggestions/],
      ['a non-integer max', { max: 1.5 }, /max/],
      ['a link suggestion without allowUrls', { suggestions: [suggestion('https://example.com/s/1')] }, /"https:\/\/example\.com\/s\/1".*allowUrls/],
      ['an absolute suggestion', { suggestions: [suggestion('/records/a.md')] }, /"\/records\/a\.md".*not a vault path/],
      ['a suggestion with a ".." segment', { suggestions: [suggestion('records/../a.md')] }, /"records\/\.\.\/a\.md".*not a vault path/],
      ['a suggestion outside the folder', { folder: 'records/', suggestions: [suggestion('daily/a.md')] }, /"daily\/a\.md".*outside the folder "records\/"/],
      ['a duplicate suggestion', { suggestions: [suggestion('records/a.md'), suggestion(' records/a.md ')] }, /"records\/a\.md" is listed twice/],
      ['an absolute folder', { folder: '/records/' }, /"folder".*vault folder/],
      ['a value without a binding', { value: ['a'] }, /"root".*binding/],
    ])('rejects %s', (_label, extra, pattern) => {
      expect(errorOf(notes(extra))).toMatch(pattern);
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

describe('claudian_ask_user_form structural problems and option values', () => {
  const structuralError = (args: unknown): string => {
    const result = decodeAskFormArgs(args as Record<string, unknown>);
    return result.ok ? '' : result.error;
  };
  const pickerOptions = (args: unknown) => (args as { components: { component: string; options?: { label: string; value?: unknown }[] }[] })
    .components.filter(item => item.component === 'ChoicePicker')
    .flatMap(item => item.options ?? []);

  it('gives a ChoicePicker option without a value the value of its label', () => {
    const result = decodeAskFormArgs({
      components: [
        { id: 'root', component: 'ChoicePicker', label: 'Pick', value: { path: '/pick' }, options: [{ label: 'Staging' }, { label: 'Prod', value: 'production' }] },
      ],
    });
    expect(result.ok).toBe(true);
    expect(pickerOptions(result.ok ? result.args : undefined).map(option => option.value)).toEqual(['Staging', 'production']);
  });

  it('decodes retrial-form-0 once its shared children are placed by one container only', () => {
    expect(pickerOptions(form0).some(option => option.value === undefined)).toBe(true);
    const cleaned = structuredClone(form0) as { components: { id: string; children?: string[] }[] };
    const root = cleaned.components.find(item => item.id === 'root')!;
    root.children = root.children!.filter(id => !['theme', 'what', 'atoms'].includes(id));
    const result = decodeAskFormArgs(cleaned);
    expect(result.ok).toBe(true);
    const options = pickerOptions(result.ok ? result.args : undefined);
    expect(options).toHaveLength(pickerOptions(form0).length);
    for (const option of options) expect(option.value).toBe(option.label);
  });

  it('reports the three shared children of retrial-form-0 in one message, without the option values', () => {
    const error = structuralError(form0);
    expect(error).toMatch(/^3 problems in the form:/);
    for (const id of ['theme', 'what', 'atoms']) {
      expect(error).toContain(`Component "${id}" is placed by both "root" and`);
    }
    expect(error).not.toMatch(/Expected string|options\./);
  });

  it('reports the missing id, the shared children and the stray path keys of retrial-form-1 in one message', () => {
    const error = structuralError(form1);
    expect(error).toMatch(/^11 problems in the form:/);
    expect(error).toContain('components[2] (id "themeBox") refers to child \'theme\'');
    expect(error).toContain('components[3] (TextField) has no string "id"');
    expect(error).toContain('components[0] (id "root") refers to child \'theme\', which no component defines.');
    for (const id of ['theme', 'what', 'atoms']) {
      expect(error).toContain(`Component "${id}" is placed by both "root" and`);
    }
    for (const [type, id] of [['TextField', 'components\\[3\\]'], ['TextField', 'what'], ['CheckBox', 'draftOk'], ['TextField', 'atomsOther'], ['CheckBox', 'noGrounding']]) {
      expect(error).toMatch(new RegExp(`component '${type}' \\(${id}\\): [^\\n]*'path'`));
    }
  });

  it('decodes retrial-form-1 once every problem in its first message is fixed', () => {
    const fixed = structuredClone(form1) as { components: Record<string, unknown>[] };
    const root = fixed.components.find(item => item.id === 'root')!;
    root.children = (root.children as string[]).filter(id => !['theme', 'what', 'atoms'].includes(id));
    fixed.components.find(item => item.id === undefined)!.id = 'theme';
    for (const item of fixed.components) delete item.path;
    expect(decodeAskFormArgs(fixed).ok).toBe(true);
  });

  it('reports unsupported literal values together with a missing id', () => {
    const error = structuralError({
      components: [
        { id: 'root', component: 'Column', children: ['a', 'b'] },
        { id: 'a', component: 'TextField', label: 'A', value: 'hello' },
        { id: 'b', component: 'Slider', label: 'B', min: 0, max: 5, value: 3 },
        { component: 'CheckBox', label: 'C', value: { path: '/c' } },
      ],
    });
    expect(error).toMatch(/^3 problems in the form:/);
    expect(error).toContain('Component "a" (TextField): "value" must be a binding');
    expect(error).toContain('Component "b" (Slider): "value" must be a binding');
    expect(error).toContain('components[3] (CheckBox) has no string "id"');
  });

  it('says a label-only option takes its value from the label only when the label is a string', () => {
    const error = structuralError({
      components: [{ id: 'root', component: 'ChoicePicker', label: 'Pick', value: { path: '/pick' }, options: [{ label: 5 }] }],
    });
    expect(error).toMatch(/components\[0\] \(id "root"\) option 0 has no "value", and "value" takes the "label" only when the label is a string/);
  });

  it('reports the property errors of every component together, not only the first one', () => {
    const error = structuralError({
      components: [
        { id: 'root', component: 'Column', children: ['a', 'b'] },
        { id: 'a', component: 'TextField', label: 'A', value: { path: '/a' }, path: '/a' },
        { id: 'b', component: 'CheckBox', label: 'B', value: { path: '/b' }, path: '/b' },
      ],
    });
    expect(error).toMatch(/^2 problems in the form:/);
    expect(error).toMatch(/'TextField' \(a\): [^\n]*'path'/);
    expect(error).toMatch(/'CheckBox' \(b\): [^\n]*'path'/);
  });

  it('reports every structural problem of a form at once, listing the supported components with each unknown type', () => {
    const error = structuralError({
      components: [
        { id: 'top', component: 'Column', children: ['a', 'ghost'] },
        { id: 'a', component: 'Text', text: 'x' },
        { id: 'a', component: 'Text', text: 'y' },
        { component: 'CheckBox', label: 'C', value: { path: '/c' } },
        { id: 'b', component: 'Button', text: 'hi' },
        { id: 'd', type: 'ChoicePicker', label: 'Pick' },
        { id: 'e', component: 'Frobnicator' },
        { id: 'holder', component: 'Card', child: 'a' },
        'a string',
      ],
    });
    expect(error).toMatch(/^9 problems in the form:/);
    const planted = [
      'components[8] must be an object.',
      'no component has id "root"',
      'refers to child \'ghost\', which no component defines.',
      'duplicate id \'a\' on components[1] and components[2].',
      'components[3] (CheckBox) has no string "id"',
      'components[4] (id "b") has an unknown component "Button".',
      'components[5] (id "d") has no "component" key.',
      'components[6] (id "e") has an unknown component "Frobnicator".',
      'Component "a" is placed by both "top" and "holder"',
    ];
    for (const problem of planted) expect(error).toContain(problem);
    expect(error.match(/Supported components:/g)).toHaveLength(2);
  });
});

describe('claudian_ask_user_form List', () => {
  const ROW = { id: 'row', component: 'TextField', label: 'Type', value: { path: 'type' } };
  const listOf = (overrides: Record<string, unknown> = {}, extra: unknown[] = [ROW]) => withComponents([
    { id: 'root', component: 'List', children: { componentId: 'row', path: '/atoms' }, ...overrides },
    ...extra,
  ]);

  it('decodes a template List with its label, add label and row bounds', () => {
    const result = decode(listOf({ label: 'Atoms', addLabel: 'Add an Atom', min: 1, max: 20 }));
    expect(result.ok).toBe(true);
  });

  it('rejects a fixed children array and says to use Column', () => {
    expect(errorOf(listOf({ children: ['row'] }))).toMatch(/fixed "children" array.*use Column/);
  });

  it('rejects max above the 50-row ceiling', () => {
    expect(errorOf(listOf({ max: 51 }))).toMatch(/max/);
    expect(errorOf(listOf({ max: 51 }))).toMatch(/50/);
  });

  it('rejects a path that is not an absolute array path', () => {
    expect(errorOf(listOf({ children: { componentId: 'row', path: 'atoms' } }))).toMatch(/absolute array path such as "\/atoms"/);
    expect(errorOf(listOf({ children: { componentId: 'row', path: '/' } }))).toMatch(/absolute array path/);
  });

  it('rejects a min above the most rows', () => {
    expect(errorOf(listOf({ min: 5, max: 3 }))).toMatch(/min 5 above its most rows, 3/);
  });

  it('rejects a List inside a List template', () => {
    const error = errorOf(withComponents([
      { id: 'root', component: 'List', children: { componentId: 'row', path: '/atoms' } },
      { id: 'row', component: 'List', children: { componentId: 'cell', path: '/tags' } },
      { id: 'cell', component: 'TextField', label: 'Tag', value: { path: 'name' } },
    ]));
    expect(error).toMatch(/List inside a List template is not supported/);
  });

  it('rejects a repeating template inside a List template', () => {
    const error = errorOf(withComponents([
      { id: 'root', component: 'List', children: { componentId: 'row', path: '/atoms' } },
      { id: 'row', component: 'Column', children: { componentId: 'cell', path: 'tags' } },
      { id: 'cell', component: 'TextField', label: 'Tag', value: { path: 'name' } },
    ]));
    expect(error).toMatch(/repeating template inside a List template/);
  });

  it('rejects an input in a template that binds an absolute path shared by every row', () => {
    expect(errorOf(listOf({}, [{ id: 'row', component: 'TextField', label: 'Type', value: { path: '/type' } }])))
      .toMatch(/"\/type", shared by every row; bind a path relative to the row/);
  });

  it('rejects a data row at a List path that is not an object, at any depth of the path', () => {
    const error = errorOf({ ...listOf(), data: { atoms: ['x', { type: 'ok' }, 5] } });
    expect(error).toContain('"/atoms/0" is not an object');
    expect(error).toContain('"/atoms/2" is not an object');
    expect(error).not.toContain('"/atoms/1"');
    const nested = withComponents([
      { id: 'root', component: 'List', children: { componentId: 'row', path: '/memo/atoms' } },
      ROW,
    ]);
    expect(errorOf({ ...nested, data: { memo: { atoms: [null] } } })).toContain('"/memo/atoms/0" is not an object');
  });

  it('rejects an empty path, which would make typing replace the whole row or the whole data', () => {
    expect(errorOf(listOf({}, [{ id: 'row', component: 'TextField', label: 'Type', value: { path: '' } }])))
      .toContain('"value" must be a binding like {"path": "name"}, relative to its List row.');
    expect(errorOf(withComponents([
      { id: 'root', component: 'Column', children: ['type'] },
      { id: 'type', component: 'TextField', label: 'Type', value: { path: '' } },
    ]))).toContain('"value" must be a binding like {"path": "/key"} below the root');
  });

  describe('paths that overlap a List', () => {
    const withInput = (listPath: string, inputPath: string) => withComponents([
      { id: 'root', component: 'Column', children: ['atoms', 'note'] },
      { id: 'atoms', component: 'List', children: { componentId: 'row', path: listPath } },
      { id: 'row', component: 'TextField', label: 'Type', value: { path: 'type' } },
      { id: 'note', component: 'TextField', label: 'Note', value: { path: inputPath } },
    ]);

    it('rejects an input outside the template that writes the List path, a row under it, or an object above it', () => {
      expect(errorOf(withInput('/atoms', '/atoms'))).toContain('"value" binds "/atoms", which overlaps the rows of List "atoms" at "/atoms"');
      expect(errorOf(withInput('/atoms', '/atoms/0/type'))).toContain('"value" binds "/atoms/0/type", which overlaps the rows of List "atoms"');
      expect(errorOf(withInput('/memo/atoms', '/memo'))).toContain('"value" binds "/memo", which overlaps the rows of List "atoms" at "/memo/atoms"');
    });

    it('rejects two Lists whose paths overlap', () => {
      const error = errorOf(withComponents([
        { id: 'root', component: 'Column', children: ['atoms', 'more'] },
        { id: 'atoms', component: 'List', children: { componentId: 'row', path: '/atoms' } },
        { id: 'more', component: 'List', children: { componentId: 'cell', path: '/atoms' } },
        { id: 'row', component: 'TextField', label: 'Type', value: { path: 'type' } },
        { id: 'cell', component: 'TextField', label: 'Tag', value: { path: 'name' } },
      ]));
      expect(error).toContain('its path "/atoms" overlaps the rows of List "atoms" at "/atoms"; each List needs its own path.');
    });

    it('lets a check read the path of a List, which only writes its rows', () => {
      expect(decode(withComponents([
        { id: 'root', component: 'Column', children: ['atoms', 'note'] },
        { id: 'atoms', component: 'List', children: { componentId: 'row', path: '/atoms' } },
        { id: 'row', component: 'TextField', label: 'Type', value: { path: 'type' } },
        {
          id: 'note', component: 'TextField', label: 'Note', value: { path: '/note' },
          checks: [{ condition: { call: 'length', args: { value: { path: '/atoms' }, min: 1 } }, message: 'Add an Atom first' }],
        },
      ])).ok).toBe(true);
    });
  });

  it('reports a template input whose value is a literal rather than a binding to its row', () => {
    expect(errorOf(listOf({}, [{ id: 'row', component: 'TextField', label: 'Type', value: 'x' }])))
      .toContain('"value" must be a binding like {"path": "name"}, relative to its List row.');
  });

  it('lets a Column hold a List and a fixed Column hold template-free rows', () => {
    const result = decode(withComponents([
      { id: 'root', component: 'Column', children: ['intro', 'atoms'] },
      { id: 'intro', component: 'Text', text: 'Record the Atoms' },
      { id: 'atoms', component: 'List', children: { componentId: 'row', path: '/atoms' } },
      { id: 'row', component: 'Row', children: ['type', 'body'] },
      { id: 'type', component: 'ChoicePicker', label: 'Type', options: [{ label: 'Decision' }], value: { path: 'type' }, variant: 'mutuallyExclusive' },
      { id: 'body', component: 'TextField', label: 'Body', value: { path: 'body' }, variant: 'longText' },
    ]));
    expect(result.ok).toBe(true);
  });
});

describe('claudian_ask_user_form allowRequests and continuation calls', () => {
  it('documents the request contract within the description cap', () => {
    const spec = SESSION_TOOL_SPECS.find(item => item.name === TOOL)!;
    expect(spec.description).toContain('allowRequests: true lets the user ask you mid-form');
    expect(spec.description).toContain('{status:"request", formId, request, values}');
    expect(spec.description).toContain('{formId, update?, reply?}');
    expect(spec.description).toContain('<form_request formId="');
    expect(spec.description.length).toBeLessThan(3000);
    expect(Object.keys(spec.inputSchema.properties)).toEqual(expect.arrayContaining(['allowRequests', 'formId', 'update', 'reply']));
  });

  it('accepts allowRequests on a new form and rejects a non-boolean', () => {
    expect(decode({ ...validForm(), allowRequests: true })).toEqual({ ok: true, call: { tool: TOOL, args: expect.objectContaining({ allowRequests: true }) } });
    expect(errorOf({ ...validForm(), allowRequests: 'yes' })).toContain('"allowRequests" must be a boolean.');
  });

  it('decodes a continuation by formId, with no components', () => {
    expect(decode({ formId: 'form:1', update: [{ id: 'name', suggestions: [{ value: 'orca' }] }], reply: 'Added one.' })).toEqual({
      ok: true,
      call: { tool: TOOL, args: { formId: 'form:1', input: { update: [{ id: 'name', suggestions: [{ value: 'orca' }] }], reply: 'Added one.' } } },
    });
  });

  it('treats null as omitted on both paths, as harnesses that send nulls for absent optionals do', () => {
    expect(decode({ ...validForm(), formId: null, update: null, reply: null, allowRequests: null }).ok).toBe(true);
    expect(decode({ formId: 'form:1', components: null, update: null, reply: null, allowRequests: null }).ok).toBe(true);
  });

  it('rejects a formId that is empty or not a string', () => {
    expect(errorOf({ formId: '  ' })).toBe('"formId" must be a non-empty string.');
    expect(errorOf({ formId: 3 })).toBe('"formId" must be a non-empty string.');
  });
});
