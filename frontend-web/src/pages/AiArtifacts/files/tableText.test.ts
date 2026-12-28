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
    [
      'a total under an unknown word and an average',
      '지점,매출,달성률 / 강남,100,97 / 종로,200,99 / 부산,300,98 / 전 지점,600,98 / 평균,200,98',
      600,
    ],
    [
      'quarters after their months',
      '월,매출 / 1월,10 / 2월,20 / 3월,30 / 1분기,60 / 4월,40 / 5월,50 / 6월,60 / 2분기,150',
      210,
    ],
    [
      'quarters, half years and a year',
      '기간,매출 / 1분기,10 / 2분기,40 / 상반기,50 / 3분기,90 / 4분기,70 / 하반기,160 / 연간,210',
      210,
    ],
    [
      'regions of a country',
      '지역,수 / 대한민국,600 / 수도권,200 / 서울,90 / 경기,110 / 영남권,400 / 부산,150 / 대구,250',
      600,
    ],
    [
      'a budget of three levels',
      '과목,금액 / 경상비,700 / 인건비,500 / 급여,300 / 상여,200 / 물건비,200 / 임차료,150 / 소모품,50 / 사업비,300 / 행사,180 / 홍보,120',
      1000,
    ],
    ['an invoice with tax', '항목,금액 / 볼트,400 / 너트,600 / 공급가액,1000 / 부가세,100 / 총액,1100', 1100],
    ['a cash book by month', '적요,금액 / 가,40 / 나,60 / 월계,100 / 다,150 / 라,50 / 월계,200', 300],
    [
      'subtotals joined to a name',
      '지역,담당,금액 / 서울,가,100 / 서울,나,200 / 서울계,,300 / 부산,다,300 / 부산,라,50 / 부산계,,350',
      650,
    ],
    [
      'totals joined to a name',
      '지역,담당,금액 / 서울,가,100 / 서울,나,200 / 서울합계,,300 / 부산,다,300 / 부산,라,50 / 부산합계,,350',
      650,
    ],
    [
      'income, spending and what is left',
      '항목,금액 / 급여,3500 / 이자,500 / 수입합계,4000 / 월세,900 / 식비,600 / 지출합계,1500 / 잔액,2500',
      null,
    ],
    ['an average joined to a name', '월,수 / 1월,10 / 2월,20 / 3월,35 / 월평균,21.7', 65],
    [
      'a grand total that only equals the last part',
      '지점,담당,반품 / 서울,가,3 / 서울 소계,,3 / 부산,다,3 / 호남,,3 / 합계,,6',
      6,
    ],
    ['a division above its teams', '조직,금액 / 영업본부,300 / 1팀,100 / 2팀,200 / 지원본부,90 / 3팀,40 / 4팀,50', 390],
    ['a division above its teams and a total', '조직,금액 / 영업본부,300 / 1팀,100 / 2팀,200 / 합계,300', 300],
    ['a header of two rows', '지역,담당,매출, / 지역,담당,2025,2026 / 서울,가,100,5 / 부산,나,250,6 / 대구,다,300,7', 650],
    ['two rows of names without merged cells', '지역,매출, / ,2025,2026 / 서울,100,5 / 부산,250,6 / 대구,300,7', 650],
  ])('gives the right sum of %s, or none', (_, text, right) => {
    const sum = /: sum ([\d.]+)/.exec(summaryOf(table(text)).join('\n'))?.[1];
    if (sum !== undefined) expect(sum).toBe(String(right));
  });

  it('gives no sum when a total says zero and the rows do not', () => {
    expect(summaryOf(table('지역,금액 / 가,100 / 나,250 / 다,400 / 합계,0'))).toEqual([]);
  });

  it.each([
    [
      'blank cells',
      '지점,담당,매출,반품 / 서울,가,100, / 서울,나,200, / 서울 소계,,300,0 / 부산,다,300,5 / 부산,라,50,7 / 부산 소계,,350,12 / 합계,,650,12',
      '반품: sum 12,',
    ],
    ['decimals that cancel out', '항목,매출,조정 / a,10,0.1 / b,20,0.2 / c,30,-0.3 / 합계,60,0', '조정: sum 0,'],
  ])('accepts a total of zero over %s', (_, text, sum) => {
    expect(summaryOf(table(text)).join('\n')).toContain(sum);
  });

  it.each([
    '지점,담당,매출,반품 / 서울,가,100, / 서울,나,200, / 서울 소계,,300,0 / 부산,다,300,5 / 부산,라,50,7 / 영남,,350,12 / 본부,,650,12',
    '지점,담당,매출,반품 / 서울,가,100, / 서울 소계,,100,0 / 부산,다,300,11 / 영남,,300,11',
  ])('is not led by a zero over blank cells to add up totals without a total word: %s', text => {
    expect(summaryOf(table(text)).join('\n')).not.toContain('반품: sum');
  });

  it('knows a total in one column by the same rows in another', () => {
    const text =
      '지점,담당,반품,매출 / 서울,가,8,259 / 서울,나,,331 / 수도권,,8,590 / 부산,다,,454 / 부산,라,7,244 / 영남,,7,698';
    expect(summaryOf(table(text))).toEqual([]);
    // Small numbers that happen to add up say nothing about another column.
    const plain = '상품,수량,매출 / 가,1,500 / 나,2,910 / 다,3,120 / 라,1,75 / 마,1,333 / 바,2,641';
    expect(summaryOf(table(plain)).join('\n')).toContain('매출: sum 2579,');
  });

  it.each([
    ['10000000000 / 나,-7000000000 / 다,-2999999995', 5],
    ['3000000000.5 / 나,-2000000000 / 다,-999999998.25', 2.25],
  ])('keeps a small difference between large amounts: %s', (amounts, sum) => {
    expect(summaryOf(table(`구분,금액 / 가,${amounts}`)).join('\n')).toContain(`금액: sum ${sum},`);
  });

  it.each([[[]], [[['합계', '', 0]]]])('finds nothing left where cents cancel out, in any order: %j', total => {
    const cents = Array.from({ length: 500 }, (_, at) => ((at * 48_271 * 7_919) % 1_000_003) / 100);
    const credits = cents.map((_, at) => -cents[(at * 7) % 500]);
    const rows = [...cents, ...credits].map((amount, at) => [`전표 ${at}`, at % 2 ? '가' : '나', amount]);
    expect(summaryOf([['전표', '구분', '금액'], ...rows, ...total]).join('\n')).toContain('금액: sum 0, average 0,');
  });

  it('adds up each group without a trace', () => {
    const text = '구분,금액 / 가,0.1 / 가,0.2 / 가,-0.3 / 나,5 / 나,6 / 나,8';
    expect(summaryOf(table(text)).join('\n')).toContain('sum of 금액 by 구분: 가 0; 나 19');
  });

  it('keeps every digit of a large whole number', () => {
    const text = summaryOf(table('지역,금액 / 가,123456789012345 / 나,2 / 다,4')).join('\n');
    expect(text).toContain('금액: sum 123456789012351,');
  });

  it('trusts each column for itself', () => {
    const budget =
      '과목,예산,건수 / 인건비,600, / 급여,400,3 / 상여,200,1 / 운영비,400, / 임차료,300,4 / 소모품,100,2 / 합계,1000,10';
    for (const text of [budget, budget.replace('합계,1000,10', '합계,,10')]) {
      const lines = summaryOf(table(text)).join('\n');
      expect(lines).toContain('건수: sum 10,');
      expect(lines).toContain('no totals, because rows seem to add up other rows: 예산');
      expect(lines).not.toContain('예산: sum');
    }
  });

  it.each([5, 20, 1000])('still adds up a long plain column of numbers up to %i', most => {
    let seed = 7;
    const next = () => (seed = (seed * 48271) % 2147483647);
    const rows: Cell[][] = Array.from({ length: 5000 }, (_, at) => [`품목 ${at}`, 1 + (next() % most)]);
    const sum = rows.reduce((all, row) => all + (row[1] as number), 0);
    expect(summaryOf([['품목', '수량'], ...rows]).join('\n')).toContain(`수량: sum ${sum},`);
  });

  it.each([
    [4, 7, 1000],
    [2, 15, 1000],
    [2, 15, 1],
    [3, 12, 1],
    [8, 9, 1],
  ])('finds %i departments above their %i teams', (departments, teams, unit) => {
    const rows = Array.from({ length: departments }, (_, group) => {
      const parts = Array.from({ length: teams }, (__, at) => unit * (1 + ((group * 37 + at * 53) % 97)));
      return [[`본부${group}`, parts.reduce((a, b) => a + b, 0)], ...parts.map((part, at) => [`팀${group}-${at}`, part])];
    }).flat();
    expect(summaryOf([['부서', '비용'], ...rows]).join('\n')).not.toContain('sum');
  });

  it.each(['below', 'above'])('finds a subtotal %s each product when few of them stand out', side => {
    let seed = 11;
    const next = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    // Mostly small quantities and now and then a large one.
    const quantity = () => Math.ceil(1 / (1 - next() * 0.98));
    for (let round = 0; round < 40; round += 1) {
      const rows = Array.from({ length: 30 }, (_, product) => {
        const parts = Array.from({ length: 2 + Math.floor(next() * 7) }, (__, at): Cell[] => [
          `${product}-${at}`,
          quantity(),
        ]);
        const total: Cell[] = [`상품 ${product}`, parts.reduce((all, part) => all + (part[1] as number), 0)];
        return side === 'below' ? [...parts, total] : [total, ...parts];
      }).flat();
      expect(summaryOf([['상품', '수량'], ...rows]).join('\n')).not.toContain('sum');
    }
  });

  it('adds up how many were ordered, mostly one at a time', () => {
    let seed = 3;
    const next = () => (seed = (seed * 48271) % 2147483647) % 100;
    const rows: Cell[][] = Array.from({ length: 200 }, (_, at) => {
      const chance = next();
      return [`주문 ${at}`, chance < 70 ? 1 : chance < 92 ? 2 : 3];
    });
    const sum = rows.reduce((all, row) => all + (row[1] as number), 0);
    expect(summaryOf([['주문', '수량'], ...rows]).join('\n')).toContain(`수량: sum ${sum},`);
  });

  it('finds subtotals under names of their own in a long column of small numbers', () => {
    const rows = Array.from({ length: 300 }, (_, group) => {
      const parts = Array.from({ length: 6 }, (__, at) => 1 + ((group * 7 + at * at * 3) % 9));
      return [...parts.map((part, at) => [`${group}-${at}`, part]), [`부서 ${group}`, parts.reduce((a, b) => a + b, 0)]];
    }).flat();
    expect(summaryOf([['조직', '인원'], ...rows]).join('\n')).not.toContain('sum');
  });

  it('does not add up balances, prices and rates', () => {
    const text = summaryOf(table('일자,입금,잔액,단가 / 가,10,10,5 / 나,25,35,5 / 다,40,75,6 / 라,8,83,7')).join('\n');
    expect(text).toContain('입금: sum 83,');
    expect(text).not.toMatch(/잔액|단가/);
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

it('sends the start of a first row that is too long by itself', () => {
  const { text, partial } = tableText([['가'.repeat(21_000)]], 20_000);
  expect(partial).toBe(true);
  expect(text.length).toBeLessThanOrEqual(20_000);
  expect(text).toMatch(/a part of row 1 of 1]\n가{1000}/);
});
