import { strFromU8, unzipSync } from 'fflate';
import { expect, it } from 'vitest';
import { excelFile, excelTable } from './artifactExcel';
import { exportFileName } from './exportFile';

const open = (title: string, grid: Parameters<typeof excelFile>[1]) => {
  const files = unzipSync(excelFile(title, grid));
  const xml = (name: string) => {
    const page = new DOMParser().parseFromString(strFromU8(files[name]), 'application/xml');
    expect(page.querySelector('parsererror')).toBeNull();
    return page;
  };
  const cells = Array.from(xml('xl/worksheets/sheet1.xml').querySelectorAll('c')).map(cell => [
    cell.getAttribute('r'),
    cell.getAttribute('t') ?? 'n',
    cell.textContent,
  ]);
  return { cells, sheet: xml('xl/workbook.xml').querySelector('sheet')?.getAttribute('name') };
};

it('writes numbers as numbers, text as text and leaves empty cells out', () => {
  const { cells } = open('매출', {
    columns: ['지역', '금액'],
    rows: [
      ['서울 & <부산>', -1200.5],
      ['=1+1', null],
      ['007', true],
    ],
  });
  expect(cells).toEqual([
    ['A1', 'inlineStr', '지역'],
    ['B1', 'inlineStr', '금액'],
    ['A2', 'inlineStr', '서울 & <부산>'],
    ['B2', 'n', '-1200.5'],
    ['A3', 'inlineStr', '=1+1'],
    ['A4', 'inlineStr', '007'],
    ['B4', 'b', '1'],
  ]);
});

it('stays a readable file with characters XML or Excel would misread, and past column Z', () => {
  const { cells } = open('x', {
    columns: Array.from({ length: 28 }, (_, i) => `c${i}`),
    rows: [['a\u0000b_x0041_', '_x004\u00011_']],
  });
  expect(cells[27][0]).toBe('AB1');
  expect(cells[28][2]).toBe('ab_x005F_x0041_');
  expect(cells[29][2]).toBe('_x005F_x0041_');
});

it('shows every digit of a long whole number', () => {
  const files = unzipSync(excelFile('x', { columns: ['a'], rows: [[123456789012], [1200], [0.5]] }));
  const read = (name: string) => new DOMParser().parseFromString(strFromU8(files[name]), 'application/xml');
  const formats = Array.from(read('xl/styles.xml').querySelectorAll('cellXfs > xf')).map(xf => xf.getAttribute('numFmtId'));
  const cells = Array.from(read('xl/worksheets/sheet1.xml').querySelectorAll('c')).slice(1);
  // 1 is Excel's built-in "0": a whole number with all its digits.
  expect(cells.map(cell => formats[Number(cell.getAttribute('s'))])).toEqual(['1', null, null]);
});

it('gives the sheet a name Excel accepts', () => {
  const name = (title: string) => open(title, { columns: ['a'], rows: [] }).sheet;
  expect(name('2026/12: [매출] "표"?')).toBe('2026 12   매출  "표"');
  expect(name('가'.repeat(40))).toHaveLength(31);
  expect(name('???')).toBe('Sheet1');
  expect(name('History')).toBe('Sheet1');
  expect(name("'인용'")).toBe('인용');
});

it('names the file after the title', () => {
  expect(exportFileName('12월: 매출/환불', 'xlsx')).toBe('12월  매출 환불.xlsx');
  expect(exportFileName('///', 'xlsx')).toBe('artifact.xlsx');
});

it('gives the values of a chart, and nothing for a document', () => {
  const content = { chartType: 'bar', labels: ['1월', '2월'], series: [{ name: '매출', data: [3, 5] }] };
  expect(excelTable({ kind: 'chart', content }, '구분')).toEqual({
    columns: ['구분', '매출'],
    rows: [
      ['1월', 3],
      ['2월', 5],
    ],
  });
  expect(excelTable({ kind: 'document', content: { markdown: '# a' } }, '구분')).toBeNull();
});
