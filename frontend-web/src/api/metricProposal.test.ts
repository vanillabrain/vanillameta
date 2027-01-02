import { expect, it } from 'vitest';
import { proposalIn, proposalPath } from './metricProposal';

const metric = {
  sourceId: 3,
  schemaName: 'shop',
  tableName: 'orders',
  label: '매출 & 세금 #1+2%',
  unit: '원',
  aggregation: 'SUM' as const,
  column: '금액=합계',
  decimalPlaces: 0,
};

it('reads the link that the backend writes for an external AI', () => {
  // The same address stands in the backend's metric-proposal.spec.ts.
  const written =
    '/data/metric#sourceId=3&schemaName=shop&tableName=orders&label=%EB%A7%A4%EC%B6%9C+%26+%EC%84%B8%EA%B8%88+%231%2B2%25&unit=%EC%9B%90&aggregation=SUM&column=%EA%B8%88%EC%95%A1%3D%ED%95%A9%EA%B3%84&decimalPlaces=0';
  expect(proposalIn(written.slice(written.indexOf('#')))).toEqual(metric);
  expect(proposalPath(metric)).toBe(written);
});

it('takes no field that a proposal does not have, and nothing for no link', () => {
  const read = proposalIn('#sourceId=3&label=a&unit=&aggregation=COUNT&decimalPlaces=0&numberNotation=x&__proto__=y');
  expect(read).toEqual({ sourceId: 3, label: 'a', unit: '', aggregation: 'COUNT', decimalPlaces: 0 });
  expect(proposalIn('')).toBeNull();
  expect(proposalIn('#%')).toBe('broken');
});

it('keeps which rows count, and breaks rather than lose it', () => {
  const where = [
    { column: '상태', only: ['완료 & #1', true] },
    { column: '금액', min: 1 },
  ];
  const file = { sourceId: 3, label: '매출', unit: '원', aggregation: 'SUM' as const, column: '금액', decimalPlaces: 0 };
  const path = proposalPath({ ...file, where });
  expect(path).toContain(`&${new URLSearchParams({ where: JSON.stringify(where) })}`);
  expect(proposalIn(path.slice(path.indexOf('#')))).toEqual({ ...file, where });
  const link = (text: string, fields: object = file) =>
    proposalIn(`${proposalPath(fields as typeof file).split('/data/metric')[1]}&where=${encodeURIComponent(text)}`);
  ['', '[', '[]', '{}', '[{"column":"상태"}]', '[{"column":"상태","only":[]}]', '[{"column":"상태","is":1}]'].forEach(text =>
    expect(link(text)).toBe('broken'),
  );
  // A company database takes no condition yet.
  expect(link(JSON.stringify(where), metric)).toBe('broken');
});
