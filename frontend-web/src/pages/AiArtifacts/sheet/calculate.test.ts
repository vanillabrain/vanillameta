// @vitest-environment node
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { initSync } from '@ironcalc/wasm';
import { calculate } from './calculate';
import { NEWER, OLDER } from './excelFormula';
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

it('tells a date from a number of days, whatever the formula', () => {
  const formulas: [string, unknown][] = [
    ['=B2-A2', 365],
    ['=(B2-A2)/365*2', 2],
    ['=B2-A2+1', 366],
    ['=SUM(E2:E2)', 365],
    ['=D2-C2', 365],
    ['=B2-C2', 365],
    ['=D2-DATE(YEAR(C2),MONTH(C2),1)', 369],
    ['=YEAR(A2)', 2025],
    ['=MONTH(A2)', 1],
    ['=DAYS(B2,A2)', 365],
    ['=A2+30', '2025-02-04'],
    ['=D2+1', '2026-01-06'],
    ['=MAX(A2:B2)', '2026-01-05'],
    ['=IF(B2>A2,B2,A2)', '2026-01-05'],
    ['=EDATE(A2,1)', '2025-02-05'],
    ['=EOMONTH(B2,1)', '2026-02-28'],
    ['=DATE(YEAR(A2)+1,MONTH(A2),1)', '2026-01-01'],
    ['=DATEVALUE("2026-01-05")', '2026-01-05'],
    ['=EOMONTH("2026-03"&"-01",0)', '2026-03-31'],
    ['=DATE (2026,1,5)+1', '2026-01-06'],
    ['=DATE(2026,1,5)+0.5', '2026-01-05 12:00'],
    ['=COUNTIF(A2:B2,">2025-06-01")', 1],
    ['=100*2', 200],
    ['=46027+0', 46027],
  ];
  const row = ['=DATE(2025,1,5)', '=DATE(2026,1,5)', '2025-01-05', '2026-01-05', ...formulas.map(([formula]) => formula)];
  const names = row.map((_, index) => `c${index}`);
  expect(come(names, [row])[0].slice(4)).toEqual(formulas.map(([, value]) => value));
  // Also when what it refers to comes later.
  expect(
    come(
      ['a', 'b'],
      [
        ['=A3', '=B3-A3'],
        ['=DATE(2025,1,5)', '=DATE(2026,1,5)'],
      ],
    )[0],
  ).toEqual(['2025-01-05', 365]);
});

it('counts amounts with a currency', () => {
  expect(come(['a'], [['1,200원'], ['₩3,000'], ['-$2.5'], ['3개'], ['=SUM(A2:A5)']])[4]).toEqual([4197.5]);
  expect(['1,200원', '₩3,000'].map(typedCell)).toEqual(['1,200원', '₩3,000']);
});

it('compares a typed date as a date', () => {
  const rows = [
    ['2026-01-05', 100, '=IF(A2<DATE(2026,6,1),"early","late")'],
    ['2026-12-10', 200, '=SUMIFS(B2:B4,A2:A4,">=2026-12-01")'],
    ['2027/2/1', 400, '=SUMPRODUCT((A2:A4>=DATE(2026,12,1))*B2:B4)'],
    ['2026-02-30', null, '=MAX(A2:A4)'],
  ];
  const values = come(['due', 'cost', 'x'], rows);
  expect(values.map(row => row[2])).toEqual(['early', 600, 600, '2027-02-01']);
  // The cells themselves show what was typed.
  expect(values.map(row => row[0])).toEqual(['2026-01-05', '2026-12-10', '2027/2/1', '2026-02-30']);
});

it('counts days from a date that only the engine can read, also from a month', () => {
  const [[, short, month, end]] = come(
    ['a', 'b', 'c', 'd'],
    [['2026-03', '=DATE(2026,12,31)-"1/5/26"', '=DATE(2026,12,31)-DATEVALUE(A2&"-01")', '=EOMONTH(DATEVALUE(A2&"-01"),0)']],
  );
  expect([short, month]).toEqual([360, 305]);
  expect(end).toBe('2026-03-31');
});

it('refuses a formula whose other values nobody would see', () => {
  const values = come(
    ['a', 'b'],
    [
      ['x', '=UNIQUE(A2:A4)'],
      ['y', '=COUNTA(UNIQUE(A2:A4))'],
      ['x', null],
    ],
  );
  expect(values.map(row => row[1])).toEqual([{ error: '#SPILL!' }, 2, null]);
});

it.each([
  ['2026-01-05 09:30', '2026-12-10 10:00', '2027-02-01 11:00', '2027-02-01 11:00'],
  ['2026-01-05T09:30:00', '2026-12-10T10:00:00', '2027-02-01T11:00:00', '2027-02-01 11:00'],
  ['2026. 1. 5', '2026. 12. 10', '2027. 2. 1', '2027-02-01'],
  ['2026. 1. 5.', '2026.12.10.', '2027.2.1', '2027-02-01'],
  [' 2026-01-05', '2026/12/10 ', '9999-12-31', '9999-12-31'],
])('reads dates as people write them: %s', (first, second, third, last) => {
  const rows = [
    [first, 100, '=SUMIFS(B2:B4,A2:A4,">=2026-12-01")'],
    [second, 200, '=IF(A2<DATE(2026,6,1),"early","late")'],
    [third, 400, '=MAX(A2:A4)'],
    [null, null, '=INT(A3)-INT(A2)'],
    [null, null, '=COUNT(A2:A4)'],
  ];
  expect(come(['due', 'cost', 'x'], rows).map(row => row[2])).toEqual([600, 'early', last, 339, 3]);
});

it('takes no version, impossible time or longer text for a date', () => {
  const texts = ['2026.13.1', '2026-01-05 25:00', '1.2.3', '2026-01-05 상반기'];
  expect(come(['a'], [...texts.map(text => [text]), ['=COUNT(A2:A5)']])[4]).toEqual([0]);
});

it.each([
  ['2026. 1. 5', '2026. 12. 10', '2027. 2. 1', '2026. 12. 1', '2026. 12. 31', '2026-12-10'],
  ['2026-01-05 09:30', '2026-12-10 10:00', '2027-02-01 11:00', '2026-12-10 09:00', '2026-12-10 12:00', '2026-12-10 10:00'],
])('finds dates by a condition written like the cells: %s', (first, second, third, from, to, found) => {
  const between = `A2:A4,">=${from}",A2:A4,"<=${to}"`;
  const rows = [
    [first, 100, `=SUMIFS(B2:B4,${between})`],
    [second, 200, `=COUNTIF(A2:A4,"${second}")`],
    [third, 400, `=MAXIFS(A2:A4,${between})`],
    [null, null, `=IF(COUNTIF(A2:A4,"<${to}")=2,"${to}","")`],
  ];
  expect(come(['due', 'cost', 'x'], rows).map(row => row[2])).toEqual([200, 1, found, to]);
});

it('counts nothing of a formula that would fill several cells', () => {
  const sheet = {
    columns: ['a', 'b', 'c'],
    rows: [
      ['=SEQUENCE(2)', '=SUM(A2:A3)', '=SUM(SEQUENCE(2))'],
      [null, 1, '=B2'],
    ],
  };
  const spill = { error: '#SPILL!' };
  expect(calculate(sheet, 'UTC')).toEqual([
    [spill, spill, 3],
    [null, 1, spill],
  ]);
});

it('sends to Excel only functions that the engine knows', () => {
  const unknown = (name: string) => {
    const [[value]] = calculate({ columns: ['a'], rows: [[`=${name}()`]] }, 'UTC');
    return JSON.stringify(value) === '{"error":"#NAME?"}' || JSON.stringify(value) === '{"error":"#N/IMPL!"}';
  };
  expect([...OLDER, ...NEWER].filter(unknown)).toEqual([]);
  expect(['WEBSERVICE', 'IMAGE', 'RTD', 'STOCKHISTORY'].every(unknown)).toBe(true);
});

it('says that it cannot count for many conditions at once, instead of 0', () => {
  const rows = ['a', 'b', 'a'];
  const last = (formula: string) =>
    come(
      ['a', 'b'],
      rows.map((name, row) => [name, row ? null : formula]),
    )[0][1];
  const wrong = { error: '#VALUE!' };
  expect(last('=SUM(COUNTIF(A2:A4,A2:A4))')).toEqual(wrong);
  expect(last('=IFERROR(SUM(1/COUNTIF(A2:A4,LEFT(A2:A4,1))),0)')).toEqual(wrong);
  expect(last('=SUM(SWITCH(A2:A4,"a",1,0))')).toEqual(wrong);
  expect(last('=COUNTIF(A2:A4,MAX(A2:A4)&"a:b")+COUNTIF(A2:A4,"a")')).toBe(2);
  expect(last('=COUNTIFS(A2:A4,"a",A2:A4,"<>b")')).toBe(2);
  const unsure = [
    '=SUM(COUNTIF(A2:A4,{"a","b"}))',
    '=COUNT(IF(A2:A4="a",1))',
    '=COUNT(UNIQUE(A2:A4))',
    '=SUM(COUNTIF(A2:A4,UNIQUE(A2:A4)))',
    '=SUMPRODUCT(ISNUMBER(MATCH(A2:A4,A2:A3,0))*1)',
    '=SUM(IFERROR(MOD(A2:A4,2),0))',
  ];
  expect(unsure.map(last)).toEqual(unsure.map(() => wrong));
  const sure = {
    '=SUM(IF(A2:A4="a",1,0))': 2,
    '=SUMPRODUCT((A2:A4="a")*(LEN(A2:A4)=1))': 2,
    '=COUNTA(UNIQUE(A2:A4))': 2,
    '=MATCH("b",A2:A4,0)': 2,
    '=ROUND(SUM(LEN(A2:A4))/2,1)': 1.5,
  };
  expect(Object.keys(sure).map(last)).toEqual(Object.values(sure));
});
