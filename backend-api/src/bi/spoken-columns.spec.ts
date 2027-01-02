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

  it('keeps the name of a column whose header could mean another one', () => {
    const spoken = spokenColumns(
      columns('__', '___', '____', 'Total_Amount'),
      new Map([
        ['__', '금액'],
        ['___', '금액'],
        ['____', '지점이름'],
        ['Total_Amount', 'Total Amount'],
      ]),
    );
    expect(['__', '___', '____', 'Total_Amount'].map(spoken.nameOf)).toEqual([
      '__',
      '___',
      '지점이름',
      'Total_Amount',
    ]);
  });
});
