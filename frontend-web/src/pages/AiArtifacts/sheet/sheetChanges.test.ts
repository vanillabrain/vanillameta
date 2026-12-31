// @vitest-environment node
import { readFileSync } from 'node:fs';
import { initSync } from '@ironcalc/wasm';
import { calculate } from './calculate';
import { columnLetters, mapReferences } from './references';
import type { SheetContent, Value } from './sheetCells';
import {
  copied,
  insertColumn,
  insertRow,
  listLength,
  removeColumn,
  removeRow,
  reordered,
  sortedPlaces,
} from './sheetChanges';

beforeAll(() => void initSync({ module: readFileSync('node_modules/@ironcalc/wasm/wasm_bg.wasm') }));

const costs: SheetContent = {
  columns: ['item', 'count', 'price', 'amount', 'share'],
  rows: [
    ['b', 2, 10, '=B2*C2', '=D2/D$5'],
    ['a', 3, 5, '=B3*C3', '=D3/D$5'],
    ['c', 1, 7, '=B4*C4', '=D4/D$5'],
    ['합계', null, null, '=SUM(D2:D4)', '=SUM(E2:E4)'],
    ['VAT', null, null, '=ROUND(D5*0.1,0)', null],
  ],
};
const values = (sheet: SheetContent) => calculate(sheet, 'UTC');
const formulas = (sheet: SheetContent, column: number) => sheet.rows.map(row => row[column]);

it('finds references, but not in texts, functions and names', () => {
  const next = (formula: string) => mapReferences(formula, () => null);
  expect(next('=LOG10(A1)&"B2"&TAX2024X+$C$3:D4')).toBe('=LOG10(#REF!)&"B2"&TAX2024X+#REF!');
  expect(next('=SUM(B:B)+sum(2:3)+1.5+a1')).toBe('=SUM(#REF!)+sum(#REF!)+1.5+#REF!');
  expect([1, 26, 27, 52, 703].map(columnLetters)).toEqual(['A', 'Z', 'AA', 'AZ', 'AAA']);
});

it('keeps the formulas on their cells when a row comes or goes', () => {
  const more = insertRow(costs, 1);
  expect(formulas(more, 3)).toEqual(['=B2*C2', null, '=B4*C4', '=B5*C5', '=SUM(D2:D5)', '=ROUND(D6*0.1,0)']);
  expect(removeRow(more, 1)).toEqual(costs);
  expect(formulas(removeRow(costs, 0), 3)).toEqual(['=B2*C2', '=B3*C3', '=SUM(D2:D3)', '=ROUND(D4*0.1,0)']);
  expect(formulas(removeRow(costs, 3), 4)[0]).toBe('=D2/#REF!');
});

it('counts a row put between a list and its total', () => {
  expect(formulas(insertRow(costs, 3), 3).slice(3)).toEqual([null, '=SUM(D2:D5)', '=ROUND(D6*0.1,0)']);
});

it('keeps the formulas on their cells when a column comes or goes', () => {
  const more = insertColumn(costs, 1, 'team');
  expect(more.rows[0]).toEqual(['b', null, 2, 10, '=C2*D2', '=E2/E$5']);
  expect(removeColumn(more, 1)).toEqual(costs);
  expect(removeColumn(costs, 2).rows[0]).toEqual(['b', 2, '=B2*#REF!', '=C2/C$5']);
});

it('moves the references of a copy, except the fixed ones', () => {
  expect(copied('=B2*$C$1+SUM(A$2:A2)', 2, 1)).toBe('=C4*$C$1+SUM(B$2:B4)');
  expect(copied('=A1', -1, 0)).toBe('=#REF!');
  expect(copied('A1', 1, 1)).toBe('A1');
});

it('sorts the list and leaves the totals below it', () => {
  expect(listLength(costs.rows)).toBe(3);
  const places = sortedPlaces(costs, values(costs), { column: 3, descending: false });
  expect(places).toEqual([2, 1, 0, 3, 4]);
  expect(formulas(reordered(costs, places) as SheetContent, 3)).toEqual([
    '=B2*C2',
    '=B3*C3',
    '=B4*C4',
    '=SUM(D2:D4)',
    '=ROUND(D5*0.1,0)',
  ]);
});

it('puts empty cells and errors last in both directions', () => {
  const sheet = { columns: ['a'], rows: [[null], ['x'], ['=1/0'], [2], ['x10'], ['x9'], [10], ['y']] };
  const order = (descending: boolean) =>
    sortedPlaces(sheet, values(sheet), { column: 0, descending }).map(place => sheet.rows[place][0]);
  expect(order(false)).toEqual([2, 10, 'x', 'x9', 'x10', 'y', '=1/0', null]);
  expect(order(true)).toEqual(['y', 'x10', 'x9', 'x', 10, 2, '=1/0', null]);
});

it('changes no value when it changes the order, and refuses where it would', () => {
  // The same row of random numbers in every run.
  let seed = 7;
  const random = (below: number) => (seed = (seed * 48271) % 2147483647) % below;
  let refused = 0;
  for (let round = 0; round < 300; round += 1) {
    const length = 3 + random(6);
    const last = length + 1;
    const cell = (row: number) =>
      [
        random(50),
        `=A${row}*2`,
        `=$A$${2 + random(length)}+A${row}`,
        `=SUM(A${row}:A${row})`,
        `=A${row}/A$${last + 1}`,
        round % 5 ? `=B${row - 1}+A${row}` : [`=INDEX(A2:A${last},2)`, `=ROW()`, `=RANK(A${row},A$2:A$${last})`][random(3)],
        round % 3 ? 1 : `=SUM(A2:A${2 + random(length)})`,
      ][random(7)];
    const rows = Array.from({ length }, (_, index) => [random(50), cell(index + 2), index]);
    const sheet: SheetContent = {
      columns: ['a', 'b', 'id'],
      rows: [...rows, [`=SUM(A2:A${last})`, `=MAX(B2:B${last})`, 'end']],
    };
    const before = values(sheet);
    const places = [...rows.map((_, index) => index).sort(() => random(3) - 1), length];
    const after = reordered(sheet, places);
    if (!after) {
      refused += 1;
      continue;
    }
    const byId = (all: Value[][]) => new Map(all.map(row => [row[2], row]));
    expect(byId(values(after))).toEqual(byId(before));
  }
  expect(refused).toBeGreaterThan(5);
  expect(refused).toBeLessThan(200);
});

it('sorts amounts with a currency by the amount, and takes no company called Total for a total', () => {
  const rows = [['₩3,000'], ['900원'], ['1,200원']];
  expect(sortedPlaces({ columns: ['a'], rows }, rows, { column: 0, descending: false })).toEqual([1, 2, 0]);
  const last = (name: string) =>
    listLength([
      ['a', 1],
      ['b', 2],
      [name, 3],
    ]);
  expect(['Total Energy Ltd.', 'Average Joe', 'Summer'].map(last)).toEqual([3, 3, 3]);
  expect(['Total', 'Grand total:', 'Total (KRW)', '합계(원)', '총 합계'].map(last)).toEqual([2, 2, 2, 2, 2]);
});

it('refuses an order that would change what a formula comes to', () => {
  const swapped = (formula: string) =>
    reordered(
      {
        columns: ['a', 'b'],
        rows: [
          [2, formula],
          [1, null],
          ['합계', formula.replace(/A2:A3/g, 'A2:A4')],
        ],
      },
      [1, 0, 2],
    );
  const refused = [
    '=ROW()',
    '=INDEX(A2:A3,1)',
    '=INDEX(A:A,2)',
    '=SUM(INDEX(A2:A3,1))',
    '=OFFSET(A2,1,0)',
    '=MATCH(1,A2:A3,0)',
    '=SUMPRODUCT(A2:A3,{1;2})',
    '=INDEX(SUMIF(A2:A3,A2:A3),1)',
    '=ROUND(A2:A3,0)',
    '=SUM(A2:INDEX(A2:A3,2))',
    '=SUMPRODUCT(A2:A3,SEQUENCE(2))',
    '=SUMPRODUCT(--(A2:A3>A1:A3))',
    '=SUMIF(A1:A3,"a",A2:A4)',
  ];
  expect(refused.map(swapped)).toEqual(refused.map(() => null));
  const taken = [
    '=ROUND(SUM(A2:A3)*1.1,0)',
    '=IFERROR(A2/SUM(A$2:A$3),0)',
    '=IF(SUM(A2:A3)=0,0,SUM(A2:A3)/COUNT(A2:A3))',
    '=ROUND(SUM(A2:B2),0)',
    '=TEXTJOIN("-",TRUE,A2:B2)',
    '=SUBTOTAL(9,A2:A3)',
    '=SUM(IF(ROUND(A2:A3,0)=1,A2:A3,0))',
    '=SUM(A2:A3)',
    '=SUM(A2:A3)/COUNTA(A1:A4)',
    '=ROUND(1,0)+SUMPRODUCT((A2:A3>1)*(A2:A3))',
    '=COUNTIF(A2:A3,"INDEX(A2:A3)")',
    '=A3*2',
  ];
  expect(taken.filter(formula => !swapped(formula))).toEqual([]);
});

it('takes a running balance for rows of the list, and what gathers rows for a total', () => {
  expect(
    listLength([
      ['b', 100],
      ['a', '=B2+10'],
      ['c', '=B3+20'],
    ]),
  ).toBe(3);
  expect(
    listLength([
      ['b', 100],
      ['a', '=B2+10'],
      ['합계', '=B3'],
    ]),
  ).toBe(2);
  expect(
    listLength([
      ['b', 1, null],
      ['a', 2, '=SUM(B$2:B2)'],
      ['c', 3, '=SUM(B$2:B3)'],
    ]),
  ).toBe(3);
  expect(
    listLength([
      ['b', 1],
      ['a', 2],
      ['모두', '=B2+B3'],
      ['세금', '=B4*0.1'],
    ]),
  ).toBe(2);
});
