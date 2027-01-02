import { metricExpression } from './metric-expression';
import { compileSemanticProposal, metricIdentity, semanticDigest } from './semantic-proposal';

/** The literals were taken from the code before metrics could have conditions: saved rows depend on them. */
const column = (name: string, type: string) => ({
  name,
  type,
  numeric: /BIGINT|DOUBLE/.test(type),
  temporal: type === 'DATE',
});
const profile = {
  sourceId: 7,
  supported: true,
  dataVersion: 'v1',
  columns: [column('금액', 'DOUBLE'), column('수량', 'BIGINT'), column('지점', 'VARCHAR')].concat(
    column('결제일', 'DATE'),
  ),
};
const metric = (aggregation: string, name: string, extra = {}) => ({
  label: '지표',
  aggregation,
  column: name,
  ...extra,
  unit: '원',
  decimalPlaces: 0,
  numberNotation: 'plain',
});
const proposal = {
  schemaVersion: 1,
  sourceId: 7,
  sourceRevision: 'v1',
  title: '매출',
  measures: [
    { key: 'sum', definition: metric('SUM', '금액') },
    { key: 'rows', definition: metric('COUNT', '*') },
  ],
  dimensions: [
    { key: 'branch', column: '지점' },
    { key: 'day', column: '결제일' },
  ],
  blocks: [
    { key: 'total', measureKey: 'sum', chart: 'number', title: '합계' },
    { key: 'branches', measureKey: 'rows', dimensionKey: 'branch', chart: 'bar', title: '지점' },
    { key: 'days', measureKey: 'sum', dimensionKey: 'day', chart: 'line', title: '추이' },
  ],
};

describe('a metric without a condition', () => {
  it.each([
    [
      'SUM',
      '금액',
      {},
      'SUM("금액")',
      '7269f1686ce5da8bd880a11b2beebd024a1abf2f5c2193ae96d72c07eb89a9b8',
    ],
    [
      'AVG',
      '금액',
      {},
      'AVG("금액")',
      'fadc4178a0692494b4499e5dabbf29b692a34a2ef003559aaff95b9623e6692d',
    ],
    [
      'MIN',
      '금액',
      {},
      'MIN("금액")',
      'afcb21504f76c92c1158bfad340316f9ba5ace9d09de9cedc93039146ffc083e',
    ],
    [
      'MAX',
      '금액',
      {},
      'MAX("금액")',
      'ac8777ba063e2398f094aa69bbdc4589b6b0c1b315632a8e0d52c458df84e0ca',
    ],
    [
      'COUNT',
      '*',
      {},
      'COUNT(*)',
      '7aaec6c5b17c74da88be66baecea0e4a715b9a17f39f2d88b8650476a004ea3d',
    ],
    [
      'COUNT_DISTINCT',
      '지점',
      {},
      'COUNT(DISTINCT "지점")',
      '82827bfd30bce4054623b06718133083775c639fe055f93381e131ecc949eb5e',
    ],
    [
      'RATIO_SUM',
      '금액',
      { denominatorColumn: '수량', scale: 100 },
      'SUM(CAST("금액" AS DOUBLE)) / NULLIF(SUM(CAST("수량" AS DOUBLE)), 0) * 100',
      'd37f617863c7863376924a2e2d70fcaa20403637459a5d7e8d77b4495ea72c2b',
    ],
    [
      'WEIGHTED_AVG',
      '금액',
      { weightColumn: '수량' },
      'CASE WHEN MIN("수량") < 0 THEN NULL ELSE SUM(CAST("금액" AS DOUBLE) * CAST("수량" AS DOUBLE)) / NULLIF(SUM(CASE WHEN "금액" IS NOT NULL THEN CAST("수량" AS DOUBLE) END), 0) END',
      '09ceeefd44434c95edab08f473334b5bb14fb749b75bc1addd13c44b79a33e8e',
    ],
  ])('keeps the SQL and identity of %s', (aggregation, name, extra, sql, identity) => {
    const definition = metric(aggregation, name, extra);
    expect(metricExpression(definition, profile)).toBe(sql);
    expect(metricIdentity(definition, 7)).toBe(identity);
  });

  it('keeps the SQL, plan and digest of a proposal', () => {
    const compiled = compileSemanticProposal(proposal, profile, []);
    expect({
      sql: compiled.draft.widgets.map(({ sql }) => sql),
      draft: semanticDigest(compiled.draft),
      bytes: JSON.stringify(compiled).length,
      previewDigest: compiled.previewDigest,
    }).toEqual({
      sql: [
        'SELECT SUM("금액") AS value FROM source',
        'SELECT "지점" AS dimension, COUNT(*) AS value FROM source GROUP BY "지점" ORDER BY value DESC LIMIT 500',
        'SELECT "결제일" AS dimension, SUM("금액") AS value FROM source GROUP BY "결제일" ORDER BY dimension LIMIT 500',
      ],
      draft: '1e371d8d055eb04a6c1b3b158a3a0b2659dbc02ca614c56071ecfa1fc907561f',
      bytes: 2396,
      previewDigest: 'b20840cd1cdef00c367ff1c99d71e71a1c3ac1f932add79e7dfd0a1d99958c0d',
    });
  });
});
