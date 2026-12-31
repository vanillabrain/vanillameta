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
    numberColumns: [],
  });
});

it('tells columns apart by the names that people gave them, and says which ones are numbers', async () => {
  const columns = [
    { name: '___________', label: '금액 & 세금', numeric: true },
    { name: '____', label: '할인율', numeric: true, nonAdditive: true },
    { name: 'branch', label: 'branch' },
  ];
  const named = service(true, {
    profile: async () => ({ name: '주문', columns: columns.map(({ name }) => ({ name })) }),
    metricColumns: async () => ({ columns }),
  });
  const described = await named.describe(principal, 3);
  expect(described.columns.map(({ name, label }: any) => [name, label])).toEqual([
    ['___________', '금액 & 세금'],
    ['____', '할인율'],
    ['branch', undefined],
  ]);
  expect(described.numberColumns).toEqual(['___________']);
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
      {
        name: 'shop.orders',
        columns: [
          { name: 'branch' },
          { name: 'paid_at', temporal: true },
          { name: '금액 & 세금', numeric: true },
        ],
      },
    ],
  });
  expect(await ofDatabase.describe(principal, 3)).toMatchObject({
    metrics: [
      { id: 8, label: '주문', unit: '건', aggregation: 'COUNT', table: 'shop.orders' },
      { id: 9, table: 'shop.pay', problem: expect.stringContaining('cannot be read now') },
      { id: 10, table: 'shop.orders', problem: expect.stringContaining('cannot be read now') },
    ],
    tables: [
      {
        name: 'shop.orders',
        columns: ['branch', 'paid_at', '금액 & 세금'],
        dateColumns: ['paid_at'],
        numberColumns: ['금액 & 세금'],
      },
    ],
  });
  expect((await ofDatabase.describe(principal, 3)).metrics[0]).not.toHaveProperty('problem');
});

it('says that a company database works, and who makes its first metric', async () => {
  const database = (metrics: object[]) =>
    service(true, {
      profile: async () => ({
        name: '영업 DB',
        engine: 'pg',
        supported: false,
        databaseMetrics: true,
        columns: [],
      }),
      metrics: async () => metrics,
      metricTables: async () => [],
    });
  const first: any = await database([]).describe(principal, 3);
  expect(first).toMatchObject({ supported: true, status: 'ready' });
  expect(first.note).toMatch(/not in dashboards.*데이터 > 메트릭/);
  const definition = { schemaName: 'shop', tableName: 'orders', aggregation: 'COUNT' };
  const { note }: any = await database([{ id: 8, label: '주문', definition }]).describe(
    principal,
    3,
  );
  expect(note).not.toContain('메트릭');
});

describe('a metric that is missing', () => {
  const making = { owner: 'kim', supported: true, canMake: false };
  const file = service(true, {
    metricMaking: async () => ({ ...making, columns: [{ name: '금액 & 세금', numeric: true }] }),
  });
  const metric = { label: '매출', aggregation: 'SUM', column: '금액 & 세금' };

  it('comes back as a link that holds it, with whom to ask', async () => {
    const proposed = await file.proposeMetric(principal, { sourceId: 3, unit: '원', ...metric });
    expect(proposed).toMatchObject({ canConfirm: false, sourceOwner: 'kim' });
    const [path, fields] = proposed.path.split('#');
    expect(path).toBe('/data/metric');
    expect(Object.fromEntries(new URLSearchParams(fields))).toEqual({
      sourceId: '3',
      ...metric,
      unit: '원',
      decimalPlaces: '0',
    });
  });

  it('is refused for a column that is not there, and for a source the person may not read', async () => {
    const ask = (from: McpReadService, input = {}) =>
      from.proposeMetric(principal, { sourceId: 3, ...metric, ...input });
    await expect(ask(file, { column: 'region' })).rejects.toThrow('a number column');
    await expect(ask(service(false))).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('is told the name of a column when it gives its label', async () => {
    const columns = [{ name: '____', label: '금액', numeric: true }];
    const labelled = service(true, { metricMaking: async () => ({ ...making, columns }) });
    await expect(
      labelled.proposeMetric(principal, { sourceId: 3, ...metric, column: '금액' }),
    ).rejects.toThrow(/Use the name, which is ____$/);
  });

  it('is refused for a source that no metric can be saved on', async () => {
    const other = service(true, {
      metricMaking: async () => ({ ...making, supported: false, columns: [] }),
    });
    const count = { sourceId: 3, label: '건수', aggregation: 'COUNT' };
    await expect(other.proposeMetric(principal, count)).rejects.toThrow('no metric can be saved');
  });

  it('is only for tables of a company database that a metric uses already', async () => {
    const amount = { name: 'amount', numeric: true };
    const database = service(true, {
      metricMaking: async () => ({ ...making, columns: null }),
      metricTables: async () => [
        { name: 'shop.orders', schemaName: 'shop', tableName: 'orders', columns: [amount] },
      ],
    });
    const ask = (table?: string) =>
      database.proposeMetric(principal, { sourceId: 3, ...metric, column: 'amount', table });
    expect((await ask('shop.orders')).path).toContain('schemaName=shop&tableName=orders&');
    await expect(
      service(true, {
        metricMaking: async () => ({ ...making, columns: null }),
        metricTables: async () => [],
      }).proposeMetric(principal, { sourceId: 3, ...metric, table: 'shop.salaries' }),
    ).rejects.toThrow(/^table: (?!.*vm_describe_source).*데이터 > 메트릭/);
    for (const table of ['shop.salaries', undefined])
      await expect(ask(table)).rejects.toThrow(
        /one of the tables that vm_describe_source lists.*another table a person.*데이터 > 메트릭/,
      );
  });
});

it('describes nothing of a source the person may not read', async () => {
  await expect(service(false).describe(principal, 3)).rejects.toBeInstanceOf(ForbiddenException);
});
