import { expect, it } from 'vitest';
import { cellOf, clipboardTable, contentOf, draftOf, pasteTable } from './artifactDraft';

const limit = { rows: 5, columns: 3 };
const name = (column: number) => `C${column}`;

it('gives back exactly what it was given when nothing was edited', () => {
  const sheet = {
    columns: ['a', 'b'],
    rows: [
      ['123', 1],
      ['', null],
      [true, 'x\ny'],
    ],
  };
  const chart = { chartType: 'line', labels: ['1', '2'], series: [{ name: 's', data: [1.5, -2] }] };

  expect(contentOf(draftOf('sheet', sheet))).toEqual({ content: sheet });
  expect(contentOf(draftOf('chart', chart))).toEqual({ content: chart });
  expect(contentOf(draftOf('document', { markdown: ' # a\n' }))).toEqual({ content: { markdown: ' # a\n' } });
});

it('turns typed text into a number only when nothing of it is lost', () => {
  expect(['12', '-3.5', '007', '1.50', '1e5', '', ' ', 'NaN', 'Infinity', '12345678901234567890'].map(cellOf)).toEqual([
    12,
    -3.5,
    '007',
    '1.50',
    '1e5',
    null,
    ' ',
    'NaN',
    'Infinity',
    '12345678901234567890',
  ]);
});

const chart = (rows: (string | number | null)[][], chartType: 'bar' | 'pie' = 'bar') =>
  contentOf({ kind: 'chart', chartType, grid: { columns: ['', ...rows[0].slice(1).map((_, i) => `s${i}`)], rows } });

it('reads chart values as people write them and names the cell it cannot read', () => {
  expect(
    chart([
      ['a', '1,200'],
      ['b', '12.5%'],
      ['c', ' -3 '],
      [null, null],
    ]).content,
  ).toMatchObject({
    labels: ['a', 'b', 'c'],
    series: [{ data: [1200, 12.5, -3] }],
  });
  expect(
    chart([
      ['a', 1],
      ['b', null],
    ]).problem,
  ).toEqual({ key: 'notNumber', row: 2, column: 2 });
  expect(chart([['a', '1,2,3']]).problem?.key).toBe('notNumber');
  expect(chart([[null, null]]).problem?.key).toBe('noRows');
});

it('names the cell or column that is longer than the server takes', () => {
  const sheet = (columns: string[], rows: string[][]) => contentOf({ kind: 'sheet', grid: { columns, rows } }).problem;
  expect(sheet(['a', 'b'.repeat(201)], [])).toEqual({ key: 'longColumn', column: 2, max: 200 });
  expect(
    sheet(
      ['a', 'b'],
      [
        ['', ''],
        ['', 'x'.repeat(10_001)],
      ],
    ),
  ).toEqual({
    key: 'longCell',
    row: 2,
    column: 2,
    max: 10_000,
  });
  expect(sheet(['b'.repeat(200)], [['x'.repeat(10_000)]])).toBeUndefined();
  expect(chart([['x'.repeat(201), 1]]).problem).toEqual({ key: 'longCell', row: 1, column: 1, max: 200 });
  expect(
    contentOf({ kind: 'chart', chartType: 'bar', grid: { columns: ['', 's'.repeat(101)], rows: [['a', 1]] } }).problem,
  ).toEqual({ key: 'longColumn', column: 2, max: 100 });
});

it('refuses a pie the server would refuse', () => {
  expect(chart([['a', 1, 2]], 'pie').problem?.key).toBe('pieValues');
  expect(
    chart(
      [
        ['a', 1],
        ['b', -1],
      ],
      'pie',
    ).problem?.key,
  ).toBe('pieValues');
  expect(chart([['a', 0]], 'pie').problem?.key).toBe('pieValues');
  expect(
    chart(
      [
        ['a', 1],
        ['b', 0],
      ],
      'pie',
    ).content,
  ).toBeTruthy();
});

it('reads a copied table with quoted tabs, line breaks and quotes', () => {
  expect(clipboardTable('a\tb\r\n"x\ty"\t"say ""hi""\nnow"\r\n\t5" pipe\r\n')).toEqual([
    ['a', 'b'],
    ['x\ty', 'say "hi"\nnow'],
    ['', '5" pipe'],
  ]);
});

it('grows the grid for a pasted table, and leaves it alone when the table does not fit', () => {
  const grid = { columns: ['a'], rows: [['1'], ['2']] };

  expect(
    pasteTable(
      grid,
      { row: 1, column: 0 },
      [
        ['x', '9'],
        ['y', '8'],
      ],
      limit,
      name,
    ),
  ).toEqual({
    columns: ['a', 'C2'],
    rows: [
      ['1', null],
      ['x', 9],
      ['y', 8],
    ],
  });
  expect(pasteTable(grid, { row: 0, column: 0 }, [['1', '2', '3', '4']], limit, name)).toBeNull();
  expect(pasteTable(grid, { row: 0, column: 0 }, Array(6).fill(['1']), limit, name)).toBeNull();
  expect(pasteTable(grid, { row: 0, column: 0 }, Array(300_000).fill(['1']), limit, name)).toBeNull();
});
