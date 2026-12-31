// @vitest-environment node
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { initSync } from '@ironcalc/wasm';
import { beforeAll, expect, it, vi } from 'vitest';
import { questionsIn, readsMetric, showsMetrics, withMetrics } from './metricCells';
import { calculateFilled } from './metricLookups';
import { seenSheet } from './seenSheet';
import { isFormula } from './sheetCells';

beforeAll(() => {
  const module = readFileSync(createRequire(import.meta.url).resolve('@ironcalc/wasm/wasm_bg.wasm'));
  initSync({ module });
});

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
  const { filled } = withMetrics(sheet, ({ by }) => (by === '지점' ? values : null));
  expect(filled.rows.map(row => row[1])).toEqual(['=(-5)', '=NA()/1000', '=NA()', '=SUM(B2:B3)-NA()']);
  expect(filled.rows.map(row => row[2])).toEqual(['="METRIC(9)"', null, null, '=METRIC(x)']);
});

const answered = (rows: { name: string | null; value: number | string | null }[], byDate = false) => ({
  label: '매출',
  unit: null,
  decimalPlaces: 0,
  rows,
  complete: true,
  byDate,
});
const WEEKS = answered(
  [
    { name: '2026-12-21', value: 7 },
    { name: '2026-12-28', value: 9 },
    { name: '2027-01-04', value: 11 },
  ],
  true,
);
const BRANCHES = answered([
  { name: 'seoul', value: 1 },
  { name: 'Seoul', value: 2 },
  { name: 'a*', value: 3 },
  { name: '7', value: 4 },
  { name: '빈 값', value: null },
]);
const come = (rows: (string | number | null)[][], timeZone = 'Asia/Seoul') => {
  const content = { columns: rows[0].map((_, column) => `c${column}`), rows };
  const { filled } = withMetrics(content, ({ per }) => (per ? WEEKS : BRANCHES));
  return calculateFilled(filled, timeZone);
};

it('moves on to the week of today, by the clock of the zone it is given', () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-03T16:00:00Z') });
  const monday = 'TODAY()-WEEKDAY(TODAY(),3)';
  const rows = [
    [`=TEXT(${monday},"yyyy-mm-dd")`, '=METRIC(2,"접수일",A2,"week")'],
    [`=${monday}`, '=METRIC(2,"접수일",A3,"week")'],
    ['=A3-7', '=METRIC(2,"접수일",A4,"week")'],
    ['합계', `=SUM(B2:B4)+METRIC(2,"접수일",TEXT(${monday},"yyyy-mm-dd"),"week")`],
  ];
  expect(come(rows).values).toEqual([
    ['2027-01-04', 11],
    ['2027-01-04', 11],
    ['2026-12-28', 9],
    ['합계', 42],
  ]);
  expect(come(rows, 'UTC').values.map(row => row[1])).toEqual([9, 9, 7, 34]);
  vi.useRealTimers();
});

// In step with METRIC_CALL of the backend, which tells AIs to write such a cell.
it('has no value for a week without data, which IFERROR can say in words and a total of raw cells still shows', () => {
  const next = (cell: string) => come([[cell, '=A2+1', '=SUM(A2,1)']]).values[0];
  const week = '=METRIC(2,"접수일","2027-01-11","week")';
  const missing = { error: '#N/A' };
  expect(next(week)).toEqual([missing, missing, missing]);
  expect(next(`=IFERROR(${week.slice(1)},"no value")`)).toEqual(['no value', { error: '#VALUE!' }, 1]);
  expect(next('=IFERROR(METRIC(2,"접수일","2027-01-04","week"),"no value")')).toEqual([11, 12, 12]);
});

it('takes a calculated name to the letter, and gives an error where nothing has it', () => {
  const by = (name: string) => come([[`=METRIC(1,"지점",${name})`, 6]]);
  expect(by('"Se"&"oul"').values[0][0]).toBe(2);
  expect(by('"a"&"*"').values[0][0]).toBe(3);
  expect(by('B2+1').values[0][0]).toBe(4);
  expect(by('"SEOUL"&""')).toEqual({ values: [[{ error: '#N/A' }, 6]], names: ['SEOUL'] });
  expect(by('"빈 "&"값"').values[0][0]).toEqual({ error: '#N/A' });
  expect(by('1/0')).toEqual({ values: [[{ error: '#DIV/0!' }, 6]], names: [null] });
  expect(by('""&""')).toEqual({ values: [[{ error: '#N/A' }, 6]], names: [''] });
  // Read beside the sheet, this would be another cell.
  expect(by('INDIRECT("B2")').values[0][0]).toEqual({ error: '#VALUE!' });
  expect(
    come([
      ['x', null],
      ['y', '=METRIC(1,"지점",IF(ROW()=3,"Seoul","seoul"))'],
    ]).values[1][1],
  ).toBe(2);
});

it('calculates in the order that the cells need, and ends in an error for a circle', () => {
  const rows = [
    ['=IF(B3=2,"seoul","a*")', '=METRIC(1,"지점",A2)'],
    ['="Seoul"', '=METRIC(1,"지점",A3)'],
    ['=METRIC(1,"지점",IF(METRIC(1,"지점",A3)=2,"a*","seoul"))', '=METRIC(1,"지점",A4+4)'],
    ['=IFERROR(B5,"Seoul")', '=METRIC(1,"지점",A5)'],
  ];
  expect(come(rows).values).toEqual([
    ['seoul', 1],
    ['Seoul', 2],
    [3, 4],
    [{ error: '#CIRC!' }, { error: '#CIRC!' }],
  ]);
});

it('keeps the week in a file as it was read', () => {
  const content = {
    columns: ['주', '값'],
    rows: [
      ['=TEXT(TODAY(),"yyyy-mm-dd")', '=METRIC(2,"접수일",A2,"week")'],
      ['=1+1', '="TODAY()"'],
    ],
  };
  expect(
    seenSheet(
      content,
      [
        ['2026-12-28', 9],
        [2, 'TODAY()'],
      ],
      [0, 1],
      [],
    ).live,
  ).toEqual([
    [false, false],
    [true, true],
  ]);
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
