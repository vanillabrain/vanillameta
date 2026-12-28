import { describe, expect, it } from 'vitest';
import { Cell } from '../artifactDraft';
import { csvRows, plainText, summaryOf, tableText } from './tableText';

const SALES = [
  ['상반기 매출 현황'],
  ['지역', '날짜', '금액', '거래처코드'],
  ['서울', '2026-01-05', 100, 11],
  ['부산', '2026-01-20', '1,200', 12],
  ['서울', '2026-02-03', 0.1, 13],
  ['서울', '2026-02-09', 0.2, 14],
  ['합계', null, 1300.3, null],
];

describe('summaryOf', () => {
  it('adds up every numeric column, by group and by month, without the total row', () => {
    const text = summaryOf(SALES).join('\n');
    expect(text).toContain('[worked out from all rows: 4 data rows, left out as totals: 합계]');
    expect(text).toContain('금액: sum 1300.3, average 325.075, min 0.1, max 1200, 4 values');
    expect(text).toContain('sum of 금액 by 지역: 서울 100.3; 부산 1200');
    expect(text).toContain('sum of 금액 by 날짜: 2026-01 1300; 2026-02 0.3');
    expect(text).toContain('rows by 지역: 서울 3; 부산 1');
  });

  it('does not add up codes and years, and does add up a column for a month', () => {
    const rows = [['품목', '연도', '코드', '1월'], ...[1, 2, 3, 4].map(row => [`품목${row}`, 2026, row, row * 10])];
    const text = summaryOf(rows).join('\n');
    expect(text).toContain('1월: sum 100');
    expect(text).not.toMatch(/^(연도|코드): sum/m);
  });

  const three = (label: string[], ...more: Cell[][]) => [
    label,
    ['서울', '가', 100],
    ['서울', '나', 200],
    ['부산', '다', 300],
    ...more,
  ];
  const HEAD = ['지역', '담당', '금액'];
  it.each<[string, Cell[][]]>([
    ['a pivot table', three(HEAD, ['총합계', null, 600])],
    [
      'subtotals of Excel',
      [
        HEAD,
        ['서울', '가', 100],
        ['서울', '나', 200],
        ['서울 요약', null, 300],
        ['부산', '다', 300],
        ['부산 요약', null, 300],
        ['총합계', null, 600],
      ],
    ],
    ['an average below', three(HEAD, ['평균', null, 200])],
    ['a label in a later column', three(HEAD, [null, 'East Total', 600])],
  ])('leaves the total rows of %s out of the sum', (_, rows) => {
    expect(summaryOf(rows).join('\n')).toContain('금액: sum 600,');
  });

  const table = (text: string): Cell[][] =>
    text
      .split(' / ')
      .map((line, at) => line.split(',').map(cell => (at && cell !== '' && !Number.isNaN(+cell) ? +cell : cell || null)));

  it.each([
    ['a total on top', '지역,인구 / 전국,600 / 서울,100 / 부산,200 / 대구,300', '인구: sum 600,'],
    [
      'a price that is averaged',
      '품목,수량,단가,금액 / 가,1,100,100 / 나,2,200,400 / 다,3,300,900 / 합계(원),6,200,1400',
      '금액: sum 1400,',
    ],
    [
      'named subtotals',
      '지역,담당,금액 / 서울,가,100 / 서울,나,200 / 소계(서울),,300 / 부산,다,300 / 부산,라,50 / 소계(부산),,350 / 합계,,650',
      '금액: sum 650,',
    ],
    [
      'a total inside each group',
      '지역,성별,수 / 서울,전체,300 / 서울,남,140 / 서울,여,160 / 부산,전체,200 / 부산,남,90 / 부산,여,110',
      '수: sum 500,',
    ],
    [
      'an average, a highest and a lowest',
      '이름,점수 / 가,80 / 나,90 / 다,70 / 평균,80 / 최고,90 / 최저,70',
      '점수: sum 240,',
    ],
    ['months as dates', '지역,2026-01-01,2026-02-01 / 서울,10,20 / 부산,30,40 / 대구,70,5', '2026-02-01: sum 65,'],
    ['small counts', '이름,결석 / 가,0 / 나,0 / 다,1 / 라,1 / 마,0 / 바,2 / 사,1', '결석: sum 5,'],
  ])('adds up a table with %s', (_, text, sum) => {
    expect(summaryOf(table(text)).join('\n')).toContain(sum);
  });

  it.each([
    [
      'data that is called a sum',
      'Contract,Type,Amount / A,Lump sum,500 / B,Lump sum,310 / C,Unit price,100 / D,Unit price,250',
      1160,
    ],
    ['a title that ends like a total', '제목,조회수 / 1월 실적 요약,500 / 공지,100 / 안내,300 / 소식,250', 1150],
    ['a product named like a highest value', '품목,재고 / Phone,5 / Phone Max,5 / Tablet,2 / Watch,8', 20],
    [
      'a sum by name beside an equal row',
      'Contract,Type,Amount / A,Unit,500 / B,Lump sum,500 / C,Unit,100 / D,Unit,250',
      1350,
    ],
    ['a division above its teams', '조직,금액 / 영업본부,300 / 1팀,100 / 2팀,200 / 지원본부,90 / 3팀,40 / 4팀,50', 390],
    ['a division above its teams and a total', '조직,금액 / 영업본부,300 / 1팀,100 / 2팀,200 / 합계,300', 300],
    ['a header of two rows', '지역,담당,매출, / 지역,담당,2025,2026 / 서울,가,100,5 / 부산,나,250,6 / 대구,다,300,7', 650],
    ['two rows of names without merged cells', '지역,매출, / ,2025,2026 / 서울,100,5 / 부산,250,6 / 대구,300,7', 650],
  ])('gives the right sum of %s, or none', (_, text, right) => {
    const sum = /: sum ([\d.]+)/.exec(summaryOf(table(text)).join('\n'))?.[1];
    expect([undefined, String(right)]).toContain(sum);
  });

  it('does not take a ditto mark for a group', () => {
    const text = summaryOf(table('지역,금액 / 서울,100 / 〃,250 / 부산,300 / 〃,55')).join('\n');
    expect(text).toContain('금액: sum 705,');
    expect(text).not.toContain('by 지역');
  });

  it.each<[string, Cell[][]]>([
    ['has a last row without a label', three(HEAD, [null, null, 600])],
    ['ends in what the rows add up to, under a word it does not know', three(HEAD, ['우리 회사', '모두', 600])],
    [
      'has a data row where the names should be',
      [
        [1, '가', 100],
        ['부산', '이', 5],
        ['서울', '김', '-'],
        ['서울', '박', 6],
      ],
    ],
  ])('says nothing rather than something wrong when the table %s', (_, rows) => {
    expect(summaryOf(rows)).toEqual([]);
  });

  it('takes a year for the name of a column, and a dash and brackets for zero and minus', () => {
    const rows = [
      ['지역', '담당', 2026],
      ['부산', '이', 100],
      ['대구', '박', '(20)'],
      ['서울', '김', '-'],
      ['서울', '최', 300],
    ];
    expect(summaryOf(rows).join('\n')).toContain('2026: sum 380, average 126.66666666667, min -20, max 300, 3 values');
  });

  it('does not group by a column with blanks, which may mean "as above"', () => {
    const text = summaryOf([HEAD, ['서울', '가', 10], [null, '나', 25], ['부산', '다', 40], [null, '라', 7]]).join('\n');
    expect(text).toContain('금액: sum 82,');
    expect(text).not.toContain('by 지역');
  });

  it('names the columns it could not add up, and adds up all twelve months', () => {
    const months = Array.from({ length: 12 }, (_, at) => `${at + 1}월`);
    const row = (name: string, note: Cell) => [name, note, ...months.map((_, at) => at + 1)];
    const text = summaryOf([
      ['지역', '예산', ...months],
      row('서울', 1),
      row('부산', 2),
      row('대구', '미정'),
      row('광주', 9),
    ]).join('\n');
    expect(text).toContain('12월: sum 48');
    expect(text).toContain('some cells are not numbers: 예산');
  });

  it('says when hidden rows are not in the sums', () => {
    expect(summaryOf(SALES, 7)[0]).toContain(
      'all visible rows: 4 data rows, left out as totals: 합계, 7 hidden rows not included',
    );
  });

  it('says nothing about a table without a row of column names', () => {
    expect(
      summaryOf([
        [1, 2],
        [3, 4],
        [5, 6],
        [7, 8],
      ]),
    ).toEqual([]);
  });
});

describe('tableText', () => {
  it('gives a small table whole', () => {
    const { text, partial } = tableText(SALES, 20_000);
    expect(partial).toBe(false);
    expect(text).toContain('부산\t2026-01-20\t1,200\t12');
  });

  it('cuts a long table within the limit, says so, and still totals every row', () => {
    const rows = [['지역', '금액'], ...Array.from({ length: 5000 }, (_, row) => [row % 2 ? '서울' : '부산', 1])];
    const { text, partial } = tableText(rows, 2000);
    expect(partial).toBe(true);
    expect(text.length).toBeLessThanOrEqual(2000);
    expect(text).toMatch(/only the beginning is given: rows 1 to \d+ of 5001/);
    expect(text).toContain('금액: sum 5000');
    expect(text).toContain('sum of 금액 by 지역: 부산 2500; 서울 2500');
  });
});

it('cuts long text within the limit and says so', () => {
  const { text, partial } = plainText('가'.repeat(500), 200);
  expect(partial).toBe(true);
  expect(text.length).toBeLessThanOrEqual(200);
  expect(text).toContain('200 of 500 characters');
  expect(plainText('짧은 글', 200)).toEqual({ text: '짧은 글', partial: false });
});

describe('csvRows', () => {
  it('reads quotes, separators and line breaks inside a cell', () => {
    expect(csvRows('이름,메모\r\n"김, 하나","첫 줄\n둘째 ""줄"""\r\n')).toEqual([
      ['이름', '메모'],
      ['김, 하나', '첫 줄\n둘째 "줄"'],
      [''],
    ]);
  });
  it.each([
    ['상반기, 매출\n지역\t금액\n서울\t1,200', ['서울', '1,200']],
    ['a;b\n1;2\n3;4,5', ['3', '4,5']],
  ])('finds the separator of %j', (text, cells) => {
    expect(csvRows(text)[2]).toEqual(cells);
  });
});
