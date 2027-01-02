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

it('takes a field that is left empty as one that is left out', () => {
  const rows = { label: '건수', table: '', aggregation: 'COUNT', column: '' };
  expect(metricProposal(rows, file)).toMatchObject({ label: '건수', aggregation: 'COUNT' });
  expect(metricProposal({ ...sum, table: '' }, file)).toMatchObject({ column: amount.name });
});

it('keeps what people call the column for the chat, and leaves it out of the link', () => {
  const columns = [
    { name: '____', label: '할인율', numeric: true },
    { name: '__', label: '__', numeric: true },
  ];
  const proposed = (column: string) => metricProposal({ ...sum, column }, { ...file, columns });
  const proposal = proposed('____');
  if (typeof proposal === 'string') throw new Error(proposal);
  expect(proposal).toMatchObject({ column: '____', columnLabel: '할인율' });
  expect(proposalPath(proposal)).toContain('&column=____&');
  expect(proposalPath(proposal)).not.toContain('columnLabel');
  expect(proposed('__')).toMatchObject({ columnLabel: undefined });
  expect(proposed('할인율')).toMatch(/^column: /);
});

it('shows the stored name of a column only where it says something or tells two apart', () => {
  const labels = (columns: { name: string; label?: string }[]) =>
    columns.map(({ name }) => {
      const all = columns.map(column => ({ ...column, numeric: true }));
      const proposal = metricProposal({ ...sum, column: name }, { ...file, columns: all });
      return typeof proposal === 'string' ? proposal : proposal.columnLabel;
    });
  expect(
    labels([
      { name: '____', label: '문의수' },
      { name: 'amt_2', label: '금액' },
    ]),
  ).toEqual(['문의수', '금액 · amt_2']);
  expect(
    labels([
      { name: '__', label: '금액' },
      { name: '__2', label: '금액' },
    ]),
  ).toEqual(['금액 · __', '금액 · __2']);
  expect(labels([{ name: '금액_원_', label: '금액(원)' }])).toEqual(['금액(원)']);
  expect(labels([{ name: '__', label: 'amount' }, { name: 'amount' }])).toEqual([
    'amount · __',
    undefined,
  ]);
});

it.each([
  ['column', { ...sum, column: '' }],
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

describe('with a condition', () => {
  const status = { name: '주문상태', type: 'VARCHAR' };
  const source: MetricPlaces = { ...file, columns: [amount, status] };
  const where = [{ column: '주문상태', only: ['완료', '배송 완료'] }];

  it('puts it into the link as JSON, in its one spelling', () => {
    const proposal = metricProposal({ ...sum, where }, source);
    if (typeof proposal === 'string') throw new Error(proposal);
    const sorted = [{ column: '주문상태', only: ['배송 완료', '완료'] }];
    expect(proposal.where).toEqual(sorted);
    const fields = new URLSearchParams(proposalPath(proposal).split('#')[1]);
    expect(JSON.parse(fields.get('where'))).toEqual(sorted);
    expect(metricProposal({ ...sum, where: null }, source)).not.toHaveProperty('where');
  });

  it('says why it cannot be proposed', () => {
    const proposed = (condition: object) => metricProposal({ ...sum, where: [condition] }, source);
    expect(proposed({ column: 'secret', only: ['a'] })).toMatch(/^where: .*열을 찾지 못했습니다/);
    expect(proposed({ column: '주문상태', only: [1] })).toMatch(/^where: .*형식과 맞지/);
    const long = Array.from({ length: 20 }, (_, i) => `${i}${'가'.repeat(90)}`);
    expect(proposed({ column: '주문상태', only: long })).toMatch(/^where: the link would be too/);
    const orders = {
      name: 'orders',
      schemaName: 's',
      tableName: 'orders',
      columns: [amount as any],
    };
    const database = { sourceId: 3, columns: [], tables: [orders] };
    expect(metricProposal({ ...sum, table: 'orders', where }, database)).toMatch(
      /^where: .*company database/,
    );
  });
});
