import { MetricPlaces, metricProposal, proposalPath } from './metric-proposal';

const amount = { name: '금액=합계', numeric: true };
const file: MetricPlaces = {
  sourceId: 3,
  columns: [amount, { name: 'rate', numeric: true, nonAdditive: true }, { name: 'branch' }],
  tables: null,
};
const sum = { label: ' 매출 ', aggregation: 'SUM', column: amount.name };

it('takes a metric on a file and fills in what may be left out', () => {
  const made = { sourceId: 3, label: '매출', aggregation: 'SUM', unit: '', decimalPlaces: 0 };
  expect(metricProposal({ ...sum, table: null }, file)).toEqual({ ...made, column: amount.name });
  expect(metricProposal({ ...sum, aggregation: 'COUNT', id: 7 }, file)).toEqual({
    ...made,
    aggregation: 'COUNT',
  });
});

it.each([
  ['column', { ...sum, column: 'secret' }],
  ['column', { ...sum, column: 'branch' }],
  ['column', { ...sum, column: 'rate' }],
  ['column', { ...sum, column: undefined }],
  ['aggregation', { ...sum, aggregation: 'MAX' }],
  ['label', { ...sum, label: ' ' }],
  ['unit', { ...sum, unit: 'x'.repeat(13) }],
  ['decimalPlaces', { ...sum, decimalPlaces: 7 }],
  ['metric', 'SUM'],
])('says that %s does not fit', (field, raw) => {
  expect(metricProposal(raw, file)).toMatch(new RegExp(`^${field}: `));
});

it('is written as a link with everything behind the #', () => {
  const orders = { name: 'shop.orders', schemaName: 'shop', tableName: 'orders' };
  const database = { sourceId: 3, columns: [], tables: [{ ...orders, columns: [amount as any] }] };
  const raw = { ...sum, label: '매출 & 세금 #1+2%', unit: '원', table: 'shop.orders' };
  const proposal = metricProposal(raw, database);
  if (typeof proposal === 'string') throw new Error(proposal);
  // The same address stands in the web app's metricProposal.test.ts.
  expect(proposalPath(proposal)).toBe(
    '/data/metric#sourceId=3&schemaName=shop&tableName=orders&label=%EB%A7%A4%EC%B6%9C+%26+%EC%84%B8%EA%B8%88+%231%2B2%25&unit=%EC%9B%90&aggregation=SUM&column=%EA%B8%88%EC%95%A1%3D%ED%95%A9%EA%B3%84&decimalPlaces=0',
  );
  expect(metricProposal({ ...raw, table: 'shop.salaries' }, database)).toMatch(/^table: /);
});
