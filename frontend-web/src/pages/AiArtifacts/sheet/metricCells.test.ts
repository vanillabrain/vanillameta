import { expect, it } from 'vitest';
import { questionsIn, readsMetric, showsMetrics, valueIn, withMetrics } from './metricCells';
import { seenSheet } from './seenSheet';
import { isFormula } from './sheetCells';

const sheet = {
  columns: ['지점', '매출', '비고'],
  rows: [
    ['서울', '=METRIC(7,"지점",A2)', '="METRIC(9)"'],
    ['부산', '=metric( 7 , "지점" , $A$3 )/1000', null],
    ['12월', '=METRIC(7,"주문일","2026-12-01","Month")', null],
    ['합계', '=SUM(B2:B3)-METRIC(8)', '=METRIC(x)'],
  ],
};

it('asks for each thing once, whatever name is picked out of it', () => {
  expect(questionsIn(sheet)).toEqual([{ id: 7, by: '지점' }, { id: 7, by: '주문일', per: 'month' }, { id: 8 }]);
  expect(readsMetric('="METRIC(9)"')).toBe(false);
  expect(showsMetrics({ rows: [['=MYMETRIC(1)', 'METRIC(1)']] })).toBe(false);
});

it('puts the numbers in, and #N/A where there is none, never a zero', () => {
  const rows = [
    { name: '서울', value: -5 },
    { name: '부산', value: null },
  ];
  const values = { label: '매출', unit: null, decimalPlaces: 0, rows, complete: true };
  const filled = withMetrics(sheet, ({ by }, name) => (by === '지점' ? (valueIn(values, name) as number | null) : null));
  expect(filled.rows.map(row => row[1])).toEqual(['=(-5)', '=NA()/1000', '=NA()', '=SUM(B2:B3)-NA()']);
  expect(filled.rows.map(row => row[2])).toEqual(['="METRIC(9)"', null, null, '=METRIC(x)']);
});

it('makes the file of what one person sees: row formulas move, totals and metrics are values', () => {
  const costs = {
    columns: ['a', 'b', 'c'],
    rows: [
      [1, 2, '=A2*B2'],
      [3, 4, '=A3*B3'],
      ['', '=METRIC(7)', '=SUM(C2:C3)'],
    ],
  };
  const values = [
    [1, 2, 2],
    [3, 4, 12],
    ['', 50, 14],
  ];
  const files = (places: number[], notes: string[], sheet = costs) => {
    const seen = seenSheet(sheet, values, places, notes);
    return seen.rows.map((cells, row) =>
      cells.map((cell, column) => (isFormula(cell) && !seen.live?.[row][column] ? seen.values?.[row][column] : cell)),
    );
  };
  expect(files([0, 1, 2], [])[2]).toEqual(['', 50, '=SUM(C2:C3)']);
  expect(files([1, 2], ['읽은 때'])).toEqual([
    [3, 4, '=A2*B2'],
    ['', 50, 14],
    [null, null, null],
    ['읽은 때', null, null],
  ]);
  // The notes stand under the rows, so what reads a whole column would count them.
  const counting = { ...costs, rows: [[1, '=COUNTA(A:A)', '=SUM(A2:A4)'], [3, '=ROW()', '=SUM(A2:A5)'], costs.rows[2]] };
  expect(files([0, 1, 2], ['읽은 때'], counting).slice(0, 2)).toEqual([
    [1, 2, '=SUM(A2:A4)'],
    [3, 4, 12],
  ]);
  expect(files([1, 0, 2], [], counting)[0]).toEqual([3, 4, 12]);
});
