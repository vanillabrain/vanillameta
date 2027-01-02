import { spokenColumns } from './spoken-columns';

const columns = (...names: string[]) => names.map(name => ({ name }));

describe('spokenColumns', () => {
  it('renames the columns inside a definition both ways, and nothing else', () => {
    const spoken = spokenColumns(
      columns('__', '___', 'paid'),
      new Map([
        ['__', '금액'],
        ['___', '할인액'],
      ]),
    );
    const stored = {
      label: '__',
      column: '__',
      businessBasis: { columns: [{ column: '___' }, { column: 'paid' }] },
      formula: [{ denominatorColumn: '___', weightColumn: 'paid', scale: 1 }],
    };
    const read = spoken.toModel(stored);
    expect(read).toEqual({
      label: '__',
      column: '금액',
      businessBasis: { columns: [{ column: '할인액' }, { column: 'paid' }] },
      formula: [{ denominatorColumn: '할인액', weightColumn: 'paid', scale: 1 }],
    });
    expect(spoken.fromModel(read)).toEqual(stored);
    expect(spoken.fromModel({ column: '*' })).toEqual({ column: '*' });
  });

  it('tells two columns apart whose headers say the same', () => {
    const spoken = spokenColumns(
      columns('__', 'memo', '____', 'Total_Amount', '_', '_____'),
      new Map([
        ['__', '메모'],
        ['memo', '메모'],
        ['____', '지점이름'],
        ['Total_Amount', 'Total Amount'],
        ['_', '%'],
        ['_____', '*'],
      ]),
    );
    expect([...spoken.labels]).toEqual([
      ['__', '메모 (1번째 열)'],
      ['memo', '메모 (2번째 열)'],
      ['____', '지점이름'],
      ['_', '%'],
      ['_____', '* (6번째 열)'],
    ]);
    expect(spoken.fromModel({ aggregation: 'COUNT', column: '*' })).toMatchObject({ column: '*' });
    expect(spoken.fromModel({ column: '메모 (2번째 열)' })).toEqual({ column: 'memo' });
    // Neither is taken for one of the columns: the compiler refuses a name that the data has not.
    expect(spoken.fromModel([{ column: '메모' }, { column: '메모 (3번째 열)' }])).toEqual([
      { column: '메모' },
      { column: '메모 (3번째 열)' },
    ]);
  });
});
