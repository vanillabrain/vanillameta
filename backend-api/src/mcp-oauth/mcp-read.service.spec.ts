jest.mock('../bi/bi.service', () => ({ BiService: class {} }));
jest.mock('../documents/documents.service', () => ({ DocumentsService: class {} }));
jest.mock('./mcp-oauth.service', () => ({ McpOAuthService: class {} }));

import { ForbiddenException } from '@nestjs/common';
import { McpReadService } from './mcp-read.service';

const principal: any = { actorId: 20, organizationId: 1 };

function service(readable: boolean) {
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

it('describes nothing of a source the person may not read', async () => {
  await expect(service(false).describe(principal, 3)).rejects.toBeInstanceOf(ForbiddenException);
});
