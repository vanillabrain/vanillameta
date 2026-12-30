// @vitest-environment node
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { initSync } from '@ironcalc/wasm';
import { calculate } from './calculate';
import { typedCell } from './sheetCells';

beforeAll(() => {
  const module = readFileSync(createRequire(import.meta.url).resolve('@ironcalc/wasm/wasm_bg.wasm'));
  initSync({ module });
});

const come = (columns: string[], rows: Parameters<typeof calculate>[0]['rows']) =>
  calculate({ columns, rows }, 'Asia/Seoul');
const one = (formula: string, a: string | number | boolean | null = null) => come(['a', 'b'], [[a, formula]])[0][1];

it('counts the column names as row 1 and leaves the cells without a formula', () => {
  const rows = [
    ['A', 2, 100, '=B2*C2'],
    ['B', 3, 50, '=B3*C3'],
    ['Total', null, null, '=SUM(D2:D3)'],
  ];
  expect(come(['item', 'count', 'price', 'amount'], rows)).toEqual([
    ['A', 2, 100, 200],
    ['B', 3, 50, 150],
    ['Total', null, null, 350],
  ]);
});

it('adds amounts that are kept as text, and no names that look like numbers', () => {
  expect(come(['a'], [['1,200'], ['1.50'], ['007'], ['12345678901234567890'], ['=SUM(A2:A5)']])[4]).toEqual([1201.5]);
});

it('gives numbers in full, dates in one order, texts and truth', () => {
  expect(one('=1/3')).toBeCloseTo(1 / 3, 14);
  expect(one('=12345678901234')).toBe(12345678901234);
  expect(one('=0.1+0.2')).toBe(0.3);
  expect(one('=DATE(2026,12,31)')).toBe('2026-12-31');
  expect(one('=A2&"!"', '원')).toBe('원!');
  expect(one('=A2', true)).toBe(true);
  expect(one('=IF(A2="","none","some")')).toBe('none');
});

it('says what is wrong instead of a number', () => {
  expect(one('=1/0')).toEqual({ error: '#DIV/0!' });
  expect(one('=NOSUCH(1)')).toEqual({ error: '#NAME?' });
  expect(one('=B2')).toEqual({ error: '#CIRC!' });
  expect(one('=SUM(')).toEqual({ error: '#ERROR!' });
});

it('does not take a text that starts with a quote or an equals sign alone for something else', () => {
  expect(come(['a'], [["'quoted"], ['='], ['=A2'], ['=A3']]).slice(2)).toEqual([["'quoted"], ['=']]);
});

it('stores a typed amount as a number and everything else as it was typed', () => {
  expect(['', '1200', '1,200', '-1,234,567.5', '1.50', '007', '1,20', '12%', '=A1', '1e3', 'TRUE'].map(typedCell)).toEqual([
    null,
    1200,
    1200,
    -1234567.5,
    '1.50',
    '007',
    '1,20',
    '12%',
    '=A1',
    '1e3',
    true,
  ]);
});
