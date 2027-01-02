import { dashboardStarters } from './dashboard-starters';

const number = (name: string, distinct = 80, more = {}) => ({
  name,
  type: 'BIGINT',
  numeric: true,
  distinct,
  ...more,
});
const text = (name: string, distinct: number) => ({ name, type: 'VARCHAR', distinct });
const date = (name: string, distinct = 60, type = 'DATE') => ({
  name,
  type,
  temporal: true,
  distinct,
});
const made = (columns: any[], rows = 100) =>
  dashboardStarters({ sourceId: 1, sourceRevision: 'r', name: '표', rows, columns });
const titles = (columns: any[], rows?: number) =>
  made(columns, rows).starters.map(({ title }) => title);

describe('questions for someone who does not know what to ask', () => {
  it('asks how much, how many, when and where', () => {
    expect(
      made([date('주문일'), text('지점', 4), text('상품', 8), number('수량'), number('금액')])
        .starters,
    ).toEqual([
      { key: 'b1', chart: 'number', title: '금액 합계', question: '금액 합계는 얼마인가요?' },
      { key: 'b2', chart: 'number', title: '건수', question: '모두 몇 건인가요?' },
      {
        key: 'b3',
        chart: 'line',
        title: '주문일별 금액 합계',
        question: '주문일에 따라 금액 합계가 어떻게 달라졌나요?',
      },
      {
        key: 'b4',
        chart: 'bar',
        title: '지점별 금액 합계',
        question: '지점별 금액 합계는 어떻게 다른가요?',
      },
      {
        key: 'b5',
        chart: 'bar',
        title: '상품별 금액 합계',
        question: '상품별 금액 합계는 어떻게 다른가요?',
      },
      {
        key: 'b6',
        chart: 'bar',
        title: '지점별 수량 합계',
        question: '지점별 수량 합계는 어떻게 다른가요?',
      },
    ]);
  });

  it.each(['나이', '단가', '할인율(%)', '현재고', 'bounce_rate', 'unitPrice', '처음 보는 말'])(
    'never adds up %s',
    name => {
      expect(titles([number(name)])).toEqual([`${name} 평균`, '건수']);
    },
  );

  it.each(['주문번호', '우편번호', 'customer_id', 'accountNo', '연도', 'year', '누적생산수량'])(
    'does not calculate with %s',
    name => {
      expect(titles([number(name)])).toEqual(['건수']);
    },
  );

  it('takes a yes and a no for no amount', () => {
    expect(titles([number('지연여부', 2)])).toEqual(['건수']);
  });

  it('does not add up what the owner of the data says does not add up', () => {
    expect(titles([number('금액', 80, { nonAdditive: true })])).toContain('금액 평균');
  });

  it('only counts where there is nothing to calculate', () => {
    expect(titles([date('신청일'), text('부서', 5), text('이름', 9), text('회사', 70)])).toEqual([
      '건수',
      '신청일별 건수',
      '부서별 건수',
    ]);
  });

  it('draws no line of every minute, of birthdays, or longer than a chart can show', () => {
    expect(titles([date('측정시각', 90, 'TIMESTAMP'), date('생년월일'), number('금액')])).toEqual([
      '금액 합계',
      '건수',
    ]);
  });

  it('has nothing to ask of an empty table', () => {
    expect(made([text('지점', 0), number('금액', 0)], 0).starters).toEqual([]);
    expect(titles([date('기준일', 501), number('금액')], 1000)).toEqual(['금액 합계', '건수']);
  });

  it('keeps apart two columns that people call the same', () => {
    const same = [
      number('a', 80, { label: '금액' }),
      number('b', 80, { label: '금액' }),
      text('지점', 4),
    ];
    const { measures } = made(same).proposal;
    expect(measures.map(({ definition }) => definition.column)).toEqual(['a', '*', 'b']);
  });
});
