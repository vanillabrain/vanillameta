import { metricExpression } from './metric-expression';
import { pinMetricFormula } from './metric-formula';
import {
  conditionText,
  metricColumns,
  metricCondition,
  metricLabel,
  normalizeConditions,
} from './metric-condition';

const columns = [
  { name: '상태', type: 'VARCHAR' },
  { name: '금액', type: 'BIGINT', numeric: true },
  { name: '등급', type: 'BIGINT', numeric: true, businessType: 'category' },
  { name: '회원', type: 'BOOLEAN' },
  { name: '날짜', type: 'DATE', temporal: true },
];

describe('the condition of a metric', () => {
  it('is the same whatever order it is written in', () => {
    const one = normalizeConditions(
      [
        { column: '회원', only: [true] },
        { column: '상태', only: ['완료', '배송', '완료'] },
      ],
      columns,
    );
    expect(one).toEqual([
      { column: '상태', only: ['배송', '완료'] },
      { column: '회원', only: [true] },
    ]);
    expect(normalizeConditions([...one].reverse(), columns)).toEqual(one);
  });

  it.each([
    [[], '1개에서 3개'],
    [{ column: '상태', only: ['a'] }, '1개에서 3개'],
    [
      [
        { column: '상태', only: ['a'] },
        { column: '상태', except: ['b'] },
      ],
      '서로 다른 열',
    ],
    [[{ column: '상태', only: ['a'], except: ['b'] }], '형식'],
    [[{ column: '상태', like: 'a' }], '형식'],
    [[{ column: '없음', only: ['a'] }], '찾지 못했습니다'],
    [[{ column: '날짜', only: ['2026-01-01'] }], '조건을 걸 수 없습니다'],
    [[{ column: '상태', only: [] }], '1개에서 20개'],
    [[{ column: '상태', only: Array.from({ length: 21 }, (_, i) => `${i}`) }], '1개에서 20개'],
    [[{ column: '상태', only: [1] }], '형식과 맞지 않습니다'],
    [[{ column: '상태', only: [null] }], '형식과 맞지 않습니다'],
    [[{ column: '상태', only: ['a'.repeat(101)] }], '쓸 수 없는 값'],
    [[{ column: '상태', only: ['a -- b'] }], '쓸 수 없는 값'],
    [[{ column: '상태', only: ['/* a'] }], '쓸 수 없는 값'],
    [[{ column: '상태', only: [')('] }], '쓸 수 없는 값'],
    [[{ column: '상태', only: ['a\u0000'] }], '쓸 수 없는 값'],
    [[{ column: '등급', min: 1 }], '크기를 비교'],
    [[{ column: '금액', min: 2, max: 1 }], '이상·이하'],
    [[{ column: '금액', min: Infinity }], '이상·이하'],
  ])('is refused as %j', (where: any, reason) => {
    expect(() => normalizeConditions(where, columns)).toThrow(reason);
  });

  it('is said in words', () => {
    expect(
      conditionText([
        { column: '금액', min: 100000 },
        { column: '상태', only: ['배송', '완료'] },
      ]),
    ).toBe('금액이 100,000 이상 · 상태가 배송 또는 완료');
    expect(conditionText([{ column: '상태', except: ['취소'] }])).toBe('상태가 취소가 아닌 것');
    expect(conditionText([{ column: 'c1', only: [true] }], () => '회원')).toBe('회원이 참');
    const definition = {
      label: '매출',
      where: [{ column: '상태', only: ['완료'] }],
      businessBasis: { columns: [{ column: '상태', label: '주문상태' }] },
    };
    expect(metricCondition(definition)).toBe('주문상태가 완료');
    expect(metricLabel(definition)).toBe('매출 · 주문상태가 완료');
    expect(metricLabel({ label: '매출' })).toBe('매출');
  });

  it('has its columns among those that the metric reads', () => {
    const where = [{ column: '상태', only: ['완료'] }];
    expect(metricColumns({ aggregation: 'COUNT', column: '*', where })).toEqual(['상태']);
    expect(metricColumns({ aggregation: 'SUM', column: '*' })).toEqual(['*']);
    expect(metricColumns({ aggregation: 'FORMULA', column: '*' })).toEqual([]);
  });

  it('is not calculated with in a formula yet', () => {
    const definition = {
      schemaVersion: 1,
      definitionVersion: 1,
      sourceId: 1,
      tableName: 'uploaded_data',
      label: '매출',
      aggregation: 'SUM',
      column: '금액',
      unit: '',
      decimalPlaces: 0,
      numberNotation: 'plain',
      where: [{ column: '상태', only: ['완료'] }],
    };
    const reference = { metricId: 1, definitionVersion: 1 };
    expect(metricExpression(definition, { sourceId: 1, columns })).toBe(
      `SUM(CASE WHEN "상태" = '완료' THEN "금액" END)`,
    );
    expect(() =>
      pinMetricFormula(
        { op: 'add', left: reference, right: reference },
        [{ id: 1, definitionVersion: 1, definition }],
        { sourceId: 1, columns },
      ),
    ).toThrow('조건이 있는 지표는 아직 계산 지표에 넣을 수 없습니다.');
  });
});
