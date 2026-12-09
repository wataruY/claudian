import { type AskFormSurface, createAskFormSurface } from '@/core/session-tools/AskFormSurface';

function surfaceOf(data?: Record<string, unknown>, list: Record<string, unknown> = {}): AskFormSurface {
  const result = createAskFormSurface({
    components: [
      { id: 'root', component: 'List', children: { componentId: 'row', path: '/atoms' }, ...list },
      { id: 'row', component: 'Column', children: ['type', 'note', 'level'] },
      { id: 'type', component: 'TextField', label: 'Type', value: { path: 'type' } },
      { id: 'note', component: 'TextField', label: 'Note', value: { path: 'detail/note' } },
      { id: 'level', component: 'Slider', label: 'Level', min: 2, max: 9, value: { path: 'level' } },
    ],
    ...(data ? { data } : {}),
  } as never);
  if (!result.ok) throw new Error(result.error);
  return result.form;
}

describe('A2UI form List rows', () => {
  it('seeds min empty rows when the data has no array at the List path', () => {
    const form = surfaceOf(undefined, { min: 2 });
    expect(form.values()).toEqual({
      atoms: [
        { type: '', detail: { note: '' }, level: 2 },
        { type: '', detail: { note: '' }, level: 2 },
      ],
    });
  });

  it('keeps the data rows and fills only the keys they lack', () => {
    const form = surfaceOf({ atoms: [{ type: 'Decision' }] });
    expect(form.values()).toEqual({ atoms: [{ type: 'Decision', detail: { note: '' }, level: 2 }] });
  });

  it('pads an array from the data up to min with empty rows, after its own rows', () => {
    expect(surfaceOf({ atoms: [] }, { min: 1 }).values()).toEqual({
      atoms: [{ type: '', detail: { note: '' }, level: 2 }],
    });
    expect(surfaceOf({ atoms: [{ type: 'Decision', detail: { note: 'keep' }, level: 7 }] }, { min: 3 }).values()).toEqual({
      atoms: [
        { type: 'Decision', detail: { note: 'keep' }, level: 7 },
        { type: '', detail: { note: '' }, level: 2 },
        { type: '', detail: { note: '' }, level: 2 },
      ],
    });
  });

  it('adds a row that starts empty and never copies another row or the data', () => {
    const form = surfaceOf({ atoms: [{ type: 'Decision', detail: { note: 'keep' }, level: 7 }] });
    expect(form.addRow('root')).toBe(true);
    const [first, added] = form.values().atoms as Record<string, unknown>[];
    expect(first).toEqual({ type: 'Decision', detail: { note: 'keep' }, level: 7 });
    expect(added).toEqual({ type: '', detail: { note: '' }, level: 2 });
  });

  it('refuses to add past the maximum and to remove below the minimum or a row that is not there', () => {
    const form = surfaceOf(undefined, { min: 1, max: 2 });
    expect(form.listLimits('root')).toEqual({ min: 1, max: 2 });
    expect(form.addRow('root')).toBe(true);
    expect(form.addRow('root')).toBe(false);
    expect(form.removeRow('root', 5)).toBe(false);
    expect(form.removeRow('root', 0)).toBe(true);
    expect(form.removeRow('root', 0)).toBe(false);
    expect(form.values().atoms).toHaveLength(1);
  });

  it('defaults the maximum to the 50-row ceiling and the minimum to none', () => {
    expect(surfaceOf().listLimits('root')).toEqual({ min: 0, max: 50 });
  });

  it('removes the row at the given index and keeps the order of the rest', () => {
    const form = surfaceOf({ atoms: [{ type: 'a' }, { type: 'b' }, { type: 'c' }] });
    expect(form.removeRow('root', 1)).toBe(true);
    expect(form.values().atoms).toEqual([
      { type: 'a', detail: { note: '' }, level: 2 },
      { type: 'c', detail: { note: '' }, level: 2 },
    ]);
  });

  it('reports a List whose data is not an array', () => {
    const result = createAskFormSurface({
      components: [
        { id: 'root', component: 'List', children: { componentId: 'row', path: '/atoms' } },
        { id: 'row', component: 'TextField', label: 'Type', value: { path: 'type' } },
      ],
      data: { atoms: 'Decision' },
    } as never);
    expect(result).toEqual({ ok: false, error: '"/atoms" holds a value that is not an array, but a List reads its rows from an array there.' });
  });
});
