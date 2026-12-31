jest.mock('../bi/bi.service', () => ({ BiService: class {} }));
jest.mock('../documents/documents.service', () => ({ DocumentsService: class {} }));
jest.mock('./mcp-oauth.service', () => ({ McpOAuthService: class {} }));

import { ForbiddenException } from '@nestjs/common';
import { McpReadService } from './mcp-read.service';

const principal: any = { actorId: 20, organizationId: 1 };

function service(readable: boolean, ofBi = {}) {
  const db: any = {
    manager: {
      findOneBy: async (_entity, where) =>
        where.id ? { id: where.id, ownerId: 10 } : { organizationId: 1 },
    },
  };
  const access: any = {
    assert: async () => {
      if (!readable) throw new ForbiddenException();
    },
  };
  const bi: any = {
    profile: async () => ({
      name: '주문',
      engine: 'duckdb',
      supported: true,
      preview: [{ region: '비밀 지역' }],
      columns: [{ name: 'day', type: 'DATE', temporal: true, min: '2026-01-01' }],
    }),
    metricColumns: async () => ({ columns: [{ name: 'day', temporal: true }, { name: 'region' }] }),
    metrics: async () => [
      {
        id: 7,
        label: '매출',
        definition: { unit: '', aggregation: 'SUM', column: 'secret column' },
      },
    ],
    ...ofBi,
  };
  return new McpReadService(
    db,
    access,
    bi,
    {} as any,
    { revalidate: async () => undefined } as any,
  );
}

it('describes a readable source with its saved metrics and no value of the data', async () => {
  expect(await service(true).describe(principal, 3)).toEqual({
    sourceId: 3,
    name: '주문',
    engine: 'duckdb',
    supported: true,
    status: 'ready',
    columns: [{ name: 'day', type: 'DATE', numeric: false, temporal: true }],
    metrics: [{ id: 7, label: '매출', unit: null, aggregation: 'SUM' }],
    dateColumns: ['day'],
  });
});

it('names the table of each metric of a company database, and the columns to group it by', async () => {
  const ofDatabase = service(true, {
    metrics: async () => [
      {
        id: 8,
        label: '주문',
        definition: { schemaName: 'shop', tableName: 'orders', unit: '건', aggregation: 'COUNT' },
      },
      {
        id: 9,
        label: '급여',
        definition: { schemaName: 'shop', tableName: 'pay', unit: '원', aggregation: 'SUM' },
      },
      {
        id: 10,
        label: '글자가 된 금액',
        definition: {
          schemaName: 'shop',
          tableName: 'orders',
          column: 'branch',
          aggregation: 'SUM',
        },
      },
    ],
    metricTables: async () => [
      { name: 'shop.orders', columns: [{ name: 'branch' }, { name: 'paid_at', temporal: true }] },
    ],
  });
  expect(await ofDatabase.describe(principal, 3)).toMatchObject({
    metrics: [
      { id: 8, label: '주문', unit: '건', aggregation: 'COUNT', table: 'shop.orders' },
      { id: 9, table: 'shop.pay', problem: expect.stringContaining('cannot be read now') },
      { id: 10, table: 'shop.orders', problem: expect.stringContaining('cannot be read now') },
    ],
    tables: [{ name: 'shop.orders', columns: ['branch', 'paid_at'], dateColumns: ['paid_at'] }],
  });
  expect((await ofDatabase.describe(principal, 3)).metrics[0]).not.toHaveProperty('problem');
});

it('describes nothing of a source the person may not read', async () => {
  await expect(service(false).describe(principal, 3)).rejects.toBeInstanceOf(ForbiddenException);
});
