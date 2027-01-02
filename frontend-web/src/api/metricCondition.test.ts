import { expect, it } from 'vitest';
import { canHaveCondition, metricCondition, MetricCondition } from './metricCondition';

// The words of the server: conditionText in backend-api/src/bi/metric-condition.ts.
it.each<[MetricCondition, string]>([
  [{ column: '주문상태', only: ['완료', '배송'] }, '주문상태가 완료 또는 배송'],
  [{ column: '주문상태', except: ['취소'] }, '주문상태가 취소가 아닌 것'],
  [{ column: '지점', except: ['강남', '부산'] }, '지점이 강남, 부산이 아닌 것'],
  [{ column: '금액', min: 100000 }, '금액이 100,000 이상'],
  [{ column: '금액', min: 0, max: 5.25 }, '금액이 0 이상 5.25 이하'],
  [{ column: 'status', only: [' 완료', true, false, 1200] }, "status이(가) ' 완료' 또는 참 또는 거짓 또는 1,200"],
])('says a condition in the words of the server: %j', (condition, words) => {
  expect(metricCondition({ where: [condition] })).toBe(words);
});

it('calls a column as people do, and says nothing where there is no condition', () => {
  const where = [
    { column: '__', only: ['완료'] },
    { column: '___', min: 1 },
  ];
  const businessBasis = { columns: [{ column: '__', label: '주문상태' }] };
  expect(metricCondition({ where, businessBasis }, name => ({ __: '상태', ___: '금액' }[name]))).toBe(
    '주문상태가 완료 · 금액이 1 이상',
  );
  expect(metricCondition({})).toBeUndefined();
  expect(metricCondition(undefined)).toBeUndefined();
  expect(['SUM', 'RATIO_SUM', 'WEIGHTED_AVG', 'FORMULA'].filter(canHaveCondition)).toEqual(['SUM']);
});
