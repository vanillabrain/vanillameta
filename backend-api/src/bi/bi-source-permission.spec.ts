import { Dashboard } from '../dashboard/entities/dashboard.entity';
import { EnterpriseGroupDelivery } from '../enterprise/entities/enterprise-group-delivery.entity';
import {
  EnterpriseGroup,
  EnterpriseGroupMember,
  EnterpriseGroupGrant,
} from '../enterprise/entities/enterprise-group.entity';
import { EnterpriseDashboardDelivery } from '../enterprise/entities/enterprise-dashboard-delivery.entity';
import { SourceLifecycleService } from '../enterprise/source-lifecycle.service';
jest.mock('../ai/ai.service', () => ({ AiService: class {} }));
jest.mock('../documents/documents.service', () => ({ DocumentsService: class {} }));
jest.mock('../mcp-oauth/mcp-oauth.service', () => ({ McpOAuthService: class {} }));

import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { DuckDBInstance } from '@duckdb/node-api';
import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DataSource } from 'typeorm';
import { AiDashboardService } from '../ai/ai-dashboard.service';
import { DuckDBService } from '../analysis/duckdb.service';
import { ConnectionService } from '../connection/connection.service';
import { Database } from '../database/entities/database.entity';
import { SourceDeleteReceipt } from '../database/entities/source-delete-receipt.entity';
import {
  COMPANY_SETTINGS_ID,
  CompanySettings,
} from '../enterprise/entities/company-settings.entity';
import { EnterpriseAuditEvent } from '../enterprise/entities/enterprise-audit-event.entity';
import { EnterpriseMembership } from '../enterprise/entities/enterprise-membership.entity';
import { EnterpriseResourceGrant } from '../enterprise/entities/enterprise-resource-grant.entity';
import { EnterpriseResourcePolicyService } from '../enterprise/resource-policy.service';
import { Metric } from '../metric/entities/metric.entity';
import { metricDeletionRevision } from '../metric/metric-deletion.service';
import { MetricController } from '../metric/metric.controller';
import { MetricService } from '../metric/metric.service';
import { McpReadService } from '../mcp-oauth/mcp-read.service';
import { SourceAccessService } from '../ownership/source-access.service';
import { User } from '../user/entities/user.entity';
import { BiExploreService } from './bi-explore.service';
import { BiService } from './bi.service';
import { metricProposal } from './metric-proposal';
import { SemanticProposalService } from './semantic-proposal.service';
import { SourceCatalogEntry } from './entities/source-catalog-entry.entity';
import { SourceCatalogService } from './source-catalog.service';
import { BOUNDARY_ZONES, WEEK_BOUNDARIES, weeksIn } from './week-boundary.fixture';

/** Source owner, same-organization recipient and an unrelated-organization account. */
const OWNER = 10;
const GRANTEE = 20;
const OUTSIDER = 30;

/**
 * UC051 source grants, proven against the real SQLite policy tables (membership + grant) and a
 * real DuckDB file. These tests are about the boundary, not the happy path: a read grant must
 * open Explore reads without also opening export, metric writes, metadata writes or the creation
 * of a new dashboard from someone else's source.
 */
describe('UC051 source grants across Explore, catalog and export', () => {
  /**
   * Nine rows with a deliberate NULL region. Independent oracles used below:
   * SUM(amount) = 12+18+36+20+40+50+60+70+5 = 311; region 'A' = 12+18+20+70 = 120.
   */
  const mainRows: Array<Array<string | number | null>> = [
    ['A', 'web', 12, 2, '2026-01-01'],
    ['A', 'web', 18, 4, '2026-01-01'],
    [null, 'web', 36, 6, '2026-01-01'],
    ['A', 'app', 20, 0, '2026-01-02'],
    ['B', 'app', 40, 5, '2026-01-02'],
    ['B', 'app', 50, 3, '2026-01-03'],
    ['C', 'app', 60, 1, '2026-01-03'],
    ['A', 'app', 70, 2, '2026-01-04'],
    ['D', 'bulk', 5, 0, '2026-01-04'],
  ];
  const literal = (value: string | number | null) =>
    value === null ? 'NULL' : typeof value === 'number' ? String(value) : "'" + value + "'";
  const mainSql =
    'CREATE TABLE uploaded_data AS SELECT ' +
    'CAST("column0" AS VARCHAR) AS region, CAST("column1" AS VARCHAR) AS channel, ' +
    'CAST("column2" AS DOUBLE) AS amount, CAST("column3" AS DOUBLE) AS weight, ' +
    'CAST("column4" AS DATE) AS day FROM (VALUES ' +
    mainRows.map(values => '(' + values.map(literal).join(', ') + ')').join(', ') +
    ') t(column0, column1, column2, column3, column4)';

  const metricDefinition = JSON.stringify({
    schemaVersion: 1,
    definitionVersion: 1,
    sourceId: 1,
    tableName: 'uploaded_data',
    label: 'Revenue',
    aggregation: 'SUM',
    column: 'amount',
    unit: '',
    decimalPlaces: 0,
    numberNotation: 'plain',
  });
  const metricBody = () => ({
    sourceId: 1,
    label: 'Revenue',
    aggregation: 'SUM',
    column: 'amount',
    unit: '$',
    decimalPlaces: 2,
    numberNotation: 'plain',
  });

  const previousRoot = process.env.FILE_UPLOAD_DIR;
  let root: string;
  let worker: DuckDBService;
  let sourceFile: string;
  let db: DataSource;
  let policy: EnterpriseResourcePolicyService;
  let bi: BiService;
  let explore: BiExploreService;
  let catalog: SourceCatalogService;
  let saveDashboard: jest.Mock;

  const writeSource = async (sql: string) => {
    const directory = path.join(root, randomUUID());
    fs.mkdirSync(directory, { recursive: true });
    const filename = path.join(directory, 'data.duckdb');
    const instance = await DuckDBInstance.create(filename, { access_mode: 'READ_WRITE' });
    const connection = await instance.connect();
    await connection.run(sql);
    await connection.run('CHECKPOINT');
    connection.closeSync();
    instance.closeSync();
    return filename;
  };

  /** The grant row is the only thing that makes a foreign source readable; version stays at 1. */
  const grant = (rights: Partial<Record<'read' | 'edit' | 'publish' | 'export', boolean>> = {}) =>
    db.getRepository(EnterpriseResourceGrant).save({
      resourceKind: 'source',
      resourceId: 1,
      recipientId: GRANTEE,
      organizationId: 1,
      ownerId: OWNER,
      version: 1,
      read: true,
      edit: false,
      publish: false,
      export: false,
      ...rights,
    });

  const revisionFor = async (actor: number) =>
    (await explore.catalog({ sourceId: 1 }, actor)).sourceRevision;
  const exploreQuery = (sourceRevision: string) => ({
    sourceId: 1,
    sourceRevision,
    measureIds: [1],
    rankingMeasureId: 1,
    dimensionColumns: ['region'],
    filters: [],
    trendGrain: 'auto',
    comparePrevious: false,
    includeRows: false,
  });

  beforeAll(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'vm-bi-source-grant-'));
    process.env.FILE_UPLOAD_DIR = root;
    worker = new DuckDBService();
    sourceFile = await writeSource(mainSql);
  });

  afterAll(async () => {
    await worker?.onModuleDestroy();
    if (root) fs.rmSync(root, { recursive: true, force: true });
    if (previousRoot === undefined) delete process.env.FILE_UPLOAD_DIR;
    else process.env.FILE_UPLOAD_DIR = previousRoot;
  });

  beforeEach(async () => {
    db = await new DataSource({
      type: 'sqlite',
      database: ':memory:',
      entities: [
        Dashboard,
        Database,
        Metric,
        SourceCatalogEntry,
        User,
        EnterpriseMembership,
        EnterpriseResourceGrant,
        EnterpriseGroup,
        EnterpriseGroupMember,
        EnterpriseGroupGrant,
        EnterpriseDashboardDelivery,
        EnterpriseGroupDelivery,
        EnterpriseAuditEvent,
        CompanySettings,
        SourceDeleteReceipt,
      ],
      synchronize: true,
    }).initialize();
    await db.getRepository(User).save(
      [OWNER, GRANTEE, OUTSIDER].map(id => ({
        id,
        userId: 'account-' + id,
        email: 'account-' + id + '@example.invalid',
        password: 'hash-' + id,
        active: true,
        authVersion: 0,
      })),
    );
    await db.getRepository(EnterpriseMembership).save([
      { userId: OWNER, organizationId: 1, role: 'admin' as const, team: '' },
      { userId: GRANTEE, organizationId: 1, role: 'member' as const, team: '' },
      { userId: OUTSIDER, organizationId: 2, role: 'admin' as const, team: '' },
    ]);
    await db.getRepository(Database).save([
      {
        id: 1,
        name: 'Owner source',
        engine: 'duckdb',
        type: 'file',
        ownerId: OWNER,
        connectionConfig: JSON.stringify({
          client: 'duckdb',
          connection: { filename: sourceFile },
        }),
      },
      {
        id: 2,
        name: 'Grantee source',
        engine: 'duckdb',
        type: 'file',
        ownerId: GRANTEE,
        connectionConfig: JSON.stringify({
          client: 'duckdb',
          connection: { filename: sourceFile },
        }),
      },
    ]);
    await db.getRepository(Metric).save({
      id: 1,
      name: 'bi_revenue',
      databaseId: 1,
      tableName: 'uploaded_data',
      aggregation: 'SUM' as any,
      expression: 'amount',
      description: 'Revenue',
      definition: metricDefinition,
      useYn: 'Y',
    });
    policy = new EnterpriseResourcePolicyService(db);
    const access = new SourceAccessService(db, policy);
    const connection = new ConnectionService(db.getRepository(Database), {} as any, worker);
    saveDashboard = jest.fn(async () => ({ data: { id: 42 } }));
    bi = new BiService(db, access, connection, { save: saveDashboard } as any);
    explore = new BiExploreService(
      bi,
      new AiDashboardService({} as any, connection, db.getRepository(Dashboard)),
      connection,
    );
    catalog = new SourceCatalogService(db, access, bi);
  });

  afterEach(async () => await db?.destroy());

  it('resolves capabilities and ownership per request instead of caching one actor rights', async () => {
    await grant();
    const ownerBefore = await bi.profile(1, OWNER);
    expect(ownerBefore.access).toEqual({ read: true, edit: true, publish: false, export: true });
    expect(ownerBefore.owned).toBe(true);
    const shared = await bi.profile(1, GRANTEE);
    expect(shared.access).toEqual({ read: true, edit: false, publish: false, export: false });
    expect(shared.owned).toBe(false);
    // The same snapshot cache entry is reused, but the rights are resolved for the new actor.
    const ownerAfter = await bi.profile(1, OWNER);
    expect(ownerAfter.access).toEqual({ read: true, edit: true, publish: false, export: true });
    expect(ownerAfter.owned).toBe(true);
  });

  it('lists own plus granted sources per current grant and never another organization', async () => {
    await grant();
    expect(await bi.sources(GRANTEE)).toEqual([
      { id: 1, name: 'Owner source', engine: 'duckdb' },
      { id: 2, name: 'Grantee source', engine: 'duckdb' },
    ]);
    expect((await bi.sources(GRANTEE, true)).map(source => source.id)).toEqual([1, 2]);
    expect(await bi.sources(OWNER)).toEqual([{ id: 1, name: 'Owner source', engine: 'duckdb' }]);
    expect((await bi.sources(OWNER, true)).map(source => source.id)).toEqual([1]);
    // No grant and no membership in the owner's organization.
    expect(await bi.sources(OUTSIDER)).toEqual([]);
    expect(await bi.sources(OUTSIDER, true)).toEqual([]);
  });

  it('opens the numbers of a source, and nothing more, when its owner lets a colleague read it, and closes them again', async () => {
    const change = (expectedVersion: number) => ({ recipientId: GRANTEE, expectedVersion });
    const revision = await revisionFor(OWNER);
    // An external AI that the colleague connected before the right was given.
    const running = { actorId: GRANTEE, organizationId: 1 } as any;
    const mcp = new McpReadService(
      db,
      new SourceAccessService(db, policy),
      bi,
      {} as any,
      { revalidate: async () => undefined } as any,
    );
    const reads = [
      () => mcp.describe(running, 1),
      () => bi.metricValues(1, {}, GRANTEE, 0),
      () => explore.query(exploreQuery(revision), GRANTEE),
      () => bi.profile(1, GRANTEE),
    ];
    const closed = async () => {
      for (const read of reads) await expect(read()).rejects.toBeInstanceOf(ForbiddenException);
      expect(await bi.canReadMetric(1, GRANTEE)).toBe(false);
      expect(await bi.canReadKeptNumber(1, GRANTEE)).toBe(false);
      expect(await listed(GRANTEE)).toEqual([]);
      expect((await bi.sources(GRANTEE)).map(({ id }) => id)).toEqual([2]);
      expect((await mcp.sources(running, 0)).sources.map(({ id }) => id)).toEqual([2]);
    };
    await closed();

    await policy.giveRead(1, OWNER, change(0));
    for (const read of reads) await expect(read()).resolves.toBeDefined();
    expect(await bi.canReadMetric(1, GRANTEE)).toBe(true);
    expect(await bi.canReadKeptNumber(1, GRANTEE)).toBe(true);
    expect((await bi.profile(1, GRANTEE)).access).toEqual({
      read: true,
      edit: false,
      publish: false,
      export: false,
    });
    await expect(bi.createMetric(metricBody(), GRANTEE, 0)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(await bi.canReadMetric(1, OUTSIDER)).toBe(false);

    await policy.takeRead(1, OWNER, change(1));
    await closed();
  });

  it('attaches per-actor capabilities to the Explore catalog and reads real numbers', async () => {
    await grant();
    const sharedCatalog = await explore.catalog({ sourceId: 1 }, GRANTEE);
    expect(sharedCatalog.access).toEqual({
      read: true,
      edit: false,
      publish: false,
      export: false,
    });
    expect(sharedCatalog.owned).toBe(false);
    const ownCatalog = await explore.catalog({ sourceId: 1 }, OWNER);
    expect(ownCatalog.access).toEqual({
      read: true,
      edit: true,
      publish: false,
      export: true,
    });
    expect(ownCatalog.owned).toBe(true);
    // The per-actor fields stay out of the view revision, so a grant change cannot invalidate a
    // stored Explore view snapshot.
    expect(sharedCatalog.viewRevision).toBe(ownCatalog.viewRevision);
    const result: any = await explore.query(exploreQuery(await revisionFor(GRANTEE)), GRANTEE);
    expect(result.kpis[0]).toMatchObject({ id: 1, title: 'Revenue', value: 311 });
    expect(result.leaderboards[0].rows.find((entry: any) => entry.category === 'A')).toEqual({
      category: 'A',
      value: 120,
    });
  });

  it('says who may make a metric that is missing, and whom to ask, and takes the proposal as it is', async () => {
    const making = (actor: number) => bi.metricMaking('1', actor);
    await expect(making(GRANTEE)).rejects.toBeInstanceOf(ForbiddenException);
    await grant();
    const reader = await making(GRANTEE);
    expect(reader).toMatchObject({ name: 'Owner source', owner: 'account-10', canMake: false });
    expect(reader.columns.map(({ name }) => name)).toContain('amount');
    const proposal = metricProposal(
      { label: '주문 수', aggregation: 'COUNT', unit: '건' },
      { sourceId: 1, columns: reader.columns, tables: null },
    );
    const make = () =>
      bi.createMetric({ ...(proposal as object), numberNotation: 'plain' }, GRANTEE, 0);
    await expect(make()).rejects.toBeInstanceOf(ForbiddenException);

    await db
      .getRepository(EnterpriseResourceGrant)
      .update({ recipientId: GRANTEE }, { edit: true });
    expect(await making(GRANTEE)).toMatchObject({ supported: true, canMake: true });
    expect(await bi.metricValues((await make()).id, {}, GRANTEE, 0)).toMatchObject({
      label: '주문 수',
      unit: '건',
      rows: [{ value: 9 }],
    });

    // The route that makes a metric refuses this grade, whoever owns the source.
    await db.getRepository(EnterpriseMembership).update({ userId: OWNER }, { role: 'viewer' });
    expect(await making(OWNER)).toMatchObject({ canMake: false });
  });

  /** A file from before the import kept Korean: 금액 is __ in its data, also after its next upload. */
  const importOld = (csv: string, columns: Record<string, string>) =>
    worker.importFile(
      { originalname: 'orders.csv', buffer: Buffer.from(csv) },
      [],
      Object.entries(columns).map(([name, header]) => ({ name, header, type: '' })),
    );

  it('names the columns of a file as people do: as in the catalog, or else as in the file', async () => {
    const { filename } = await worker.importFile({
      originalname: 'orders.csv',
      buffer: Buffer.from("금액 & 세금,할인's 율,plain\n1.5,0.1,2\n"),
    });
    await db.getRepository(Database).update(
      { id: 1 },
      {
        connectionConfig: JSON.stringify({ client: 'duckdb', connection: { filename } }),
      },
    );
    const names = async () =>
      (await bi.metricMaking(1, OWNER)).columns.map(({ name, label = name }) => [name, label]);
    expect(await names()).toEqual([
      ['금액___세금', '금액 & 세금'],
      ['할인_s_율', "할인's 율"],
      ['plain', 'plain'],
    ]);
    const { sourceRevision, version, columns } = await catalog.read({ sourceId: 1 }, OWNER);
    const draft = { sourceId: 1, sourceRevision, version, label: 'Orders', description: '' };
    const named = columns.map(({ column }: any) => ({
      column,
      label: column === '할인_s_율' ? '할인율' : column,
      description: '',
      unit: '',
    }));
    await catalog.save({ ...draft, columns: named }, OWNER);
    expect(await names()).toEqual([
      ['금액___세금', '금액 & 세금'],
      ['할인_s_율', '할인율 · 할인_s_율'],
      ['plain', 'plain'],
    ]);
  });

  it('talks with the model about a dashboard in the headers of the file, and compiles the columns of the data', async () => {
    const { filename } = await importOld(
      '금액,지점,점수(점),점수[점],Total Amount\n1500,강남,1,2,3\n500,온라인,1,2,3\n',
      { __: '금액', ___: '지점' },
    );
    const connectionConfig = JSON.stringify({ client: 'duckdb', connection: { filename } });
    await db.getRepository(Database).update({ id: 1 }, { connectionConfig });
    const saved = await bi.createMetric({ ...metricBody(), column: '__' }, OWNER, 0);
    const { dataVersion } = await bi.profile(1, OWNER);
    const definition = {
      label: '지점별 평균',
      aggregation: 'AVG',
      column: '금액',
      unit: '원',
      decimalPlaces: 0,
      numberNotation: 'plain',
    };
    const callLlm = jest.fn().mockResolvedValue(
      JSON.stringify({
        schemaVersion: 1,
        sourceId: 1,
        sourceRevision: dataVersion,
        title: '매출',
        measures: [{ key: 'm', definition }],
        dimensions: [{ key: 'd', column: '지점' }],
        blocks: [{ key: 'b', measureKey: 'm', dimensionKey: 'd', chart: 'bar', title: '지점별' }],
      }),
    );
    const preview = async ({ draft }: any) => {
      const sql = `WITH source AS (SELECT * FROM uploaded_data) ${draft.widgets[0].sql}`;
      return { data: (await worker.query(filename, sql)).datas };
    };
    const proposals = new SemanticProposalService(
      bi,
      db,
      { callLlm } as any,
      { preview } as any,
      (bi as any).connection,
    );
    const proposed: any = await proposals.propose(
      { sourceId: 1, prompt: '지점별 평균 금액' },
      OWNER,
      undefined,
      0,
    );
    const told = JSON.parse(callLlm.mock.calls[0][1]);
    expect(told.columns.map(({ name }: any) => name)).toEqual([
      '금액',
      '지점',
      '점수(점)',
      '점수[점]',
      'Total_Amount',
    ]);
    expect(told.catalog).toMatchObject([{ metricId: saved.id, definition: { column: '금액' } }]);
    expect(proposed.proposal.measures[0].definition.column).toBe('__');
    expect(proposed.proposal.dimensions).toEqual([{ key: 'd', column: '___' }]);
    const shown: any = await proposals.preview({ proposal: proposed.proposal }, OWNER, 0);
    expect(shown.previewDigest).toBe(proposed.previewDigest);
    expect(shown.columnLabels).toMatchObject({ __: '금액', ___: '지점' });
    expect(shown.preview).toEqual([
      { dimension: '강남', value: 1500 },
      { dimension: '온라인', value: 500 },
    ]);
  });

  it('suggests a dashboard from a file without a model, and previews all of it', async () => {
    const { filename } = await worker.importFile({
      originalname: 'orders.csv',
      buffer: Buffer.from(
        '주문번호,주문일,지점,금액\n' +
          [...Array(12)]
            .map(
              (_, i) => `${1001 + i},2026-12-0${1 + (i % 4)},${i % 3 ? '강남,100' : '온라인,50'}`,
            )
            .join('\n'),
      ),
    });
    const connectionConfig = JSON.stringify({ client: 'duckdb', connection: { filename } });
    await db.getRepository(Database).update({ id: 1 }, { connectionConfig });
    const preview = async ({ draft }: any) => {
      const run = ({ sql }: any) =>
        worker.query(filename, `WITH source AS (SELECT * FROM uploaded_data) ${sql}`);
      const widgets = [];
      for (const widget of draft.widgets)
        widgets.push([widget.title, (await run(widget)).datas.map(({ value }) => Number(value))]);
      return { data: widgets };
    };
    const callLlm = jest.fn();
    const proposals = new SemanticProposalService(
      bi,
      db,
      { callLlm } as any,
      { preview } as any,
      (bi as any).connection,
    );
    const { proposal } = await proposals.starters('1', OWNER, 0);
    const shown: any = await proposals.preview({ proposal }, OWNER, 0);
    expect(shown.preview).toEqual([
      ['금액 합계', [1000]],
      ['건수', [12]],
      ['주문일별 금액 합계', [250, 250, 250, 250]],
      ['지점별 금액 합계', [800, 200]],
      ['지점별 건수', [8, 4]],
    ]);
    expect(callLlm).not.toHaveBeenCalled();
    await expect(proposals.starters('1', OUTSIDER, 0)).rejects.toBeInstanceOf(ForbiddenException);
  });

  const listed = async (id: number) => {
    const metrics = new MetricService(db.getRepository(Metric), {} as any);
    const access = new SourceAccessService(db, policy);
    const request = { user: { accessKeyData: { id } } };
    const { data } = await new MetricController(metrics, access, bi).findAll(request);
    return data.map((metric: any) => [metric.id, metric.columnLabel, metric.groupByLabel]);
  };

  it('lists the saved metrics with the headers of their columns, to who has the source, also while a file is gone', async () => {
    const { filename } = await importOld('금액,결제일\n1.5,2026-12-21\n', {
      __: '금액',
      ___: '결제일',
    });
    const connectionConfig = JSON.stringify({ client: 'duckdb', connection: { filename } });
    await db.getRepository(Database).update({ id: 1 }, { connectionConfig });
    const saved = await bi.createMetric({ ...metricBody(), column: '__' }, OWNER, 0);
    await bi.createMetric({ ...metricBody(), sourceId: 2 }, GRANTEE, 0);
    const lost = JSON.stringify({ client: 'duckdb', connection: { filename: filename + '.gone' } });
    await db.getRepository(Database).save({
      ...(await db.getRepository(Database).findOneByOrFail({ id: 1 })),
      id: 3,
      connectionConfig: lost,
    });
    await db.getRepository(Metric).update({ id: 1 }, { databaseId: 3 });
    await db.getRepository(Metric).update({ id: saved.id }, { groupBy: '___' });
    expect(await listed(OWNER)).toEqual([
      [1, undefined, undefined],
      [saved.id, '금액', '결제일'],
    ]);
    expect(await listed(OUTSIDER)).toEqual([]);
    expect(await bi.metricValues(saved.id, { by: '___' }, OWNER, 0)).toMatchObject({
      byLabel: '결제일',
    });
  });

  it('lists the metrics soon while the file worker is busy, and asks it no more on another load', async () => {
    const { filename } = await importOld('금액\n1.5\n', { __: '금액' });
    const connectionConfig = JSON.stringify({ client: 'duckdb', connection: { filename } });
    const [first] = await db.getRepository(Database).findBy({ id: 1 });
    await db
      .getRepository(Database)
      .save([3, 4, 5].map(id => ({ ...first, id, connectionConfig })));
    const metric = await db.getRepository(Metric).findOneByOrFail({ id: 1 });
    await db
      .getRepository(Metric)
      .save(
        [3, 4, 5].map(id => ({ ...metric, id, name: `m${id}`, databaseId: id, expression: '__' })),
      );
    await bi.profile(5, OWNER);
    let finish: () => void;
    const imported = new Promise<void>(resolve => (finish = resolve));
    const real = worker.query.bind(worker);
    const query = jest.spyOn(worker, 'query').mockImplementation(async (...asked) => {
      await imported;
      return real(...asked);
    });
    try {
      const startedAt = Date.now();
      const soon = [
        [1, undefined, undefined],
        [3, undefined, undefined],
        [4, undefined, undefined],
        [5, '금액', undefined],
      ];
      expect(await listed(OWNER)).toEqual(soon);
      expect(Date.now() - startedAt).toBeLessThan(3000);
      expect(await Promise.all([listed(OWNER), listed(OWNER)])).toEqual([soon, soon]);
      expect(query).toHaveBeenCalledTimes(1);
      finish();
      expect(await listed(OWNER)).toEqual([
        [1, undefined, undefined],
        [3, '금액', undefined],
        [4, '금액', undefined],
        [5, '금액', undefined],
      ]);
    } finally {
      finish();
      query.mockRestore();
    }
  });

  it('lets nobody make a metric on a source that no metric can be saved on', async () => {
    await db.getRepository(Database).update({ id: 1 }, { engine: 'oracledb', type: 'oracle' });
    expect(await bi.metricMaking(1, OWNER)).toMatchObject({ supported: false, canMake: false });
  });

  it('offers a file to an AI before it has a metric, so that the first one can be proposed', async () => {
    await db.getRepository(Metric).clear();
    expect(await bi.metricSources(OWNER)).toContainEqual({ id: 1, name: 'Owner source' });
  });

  it('gives the value of a metric to whoever may read its source, computed as a dashboard block is', async () => {
    const ask = (actor: number, by = {}) => bi.metricValues('1', by, actor, 0);
    await expect(ask(GRANTEE)).rejects.toBeInstanceOf(ForbiddenException);
    const own = { id: 2, name: 'Grantee source' };
    expect(await bi.metricSources(GRANTEE)).toEqual([own]);
    await grant();
    expect(await bi.metricSources(GRANTEE)).toEqual([{ id: 1, name: 'Owner source' }, own]);
    expect(await ask(GRANTEE)).toEqual({
      label: 'Revenue',
      unit: null,
      decimalPlaces: 0,
      rows: [{ value: 311 }],
      complete: true,
      calculationChangedAt: null,
      companyTimeZone: 'UTC',
    });
    const { rows: byRegion, byDate } = await ask(GRANTEE, { by: 'region' });
    expect(byDate).toBe(false);
    expect((await ask(GRANTEE, { by: 'day' })).byDate).toBe(true);
    expect(byRegion).toHaveLength(5);
    expect(byRegion[0]).toEqual({ name: 'A', value: 120 });
    expect(byRegion).toContainEqual({ name: null, value: 36 });
    expect((await ask(OWNER, { by: 'day' })).rows).toEqual([
      { name: '2026-01-01', value: 66 },
      { name: '2026-01-02', value: 60 },
      { name: '2026-01-03', value: 110 },
      { name: '2026-01-04', value: 75 },
    ]);
    expect((await ask(OWNER, { by: 'day', per: 'month' })).rows).toEqual([
      { name: '2026-01-01', value: 311 },
    ]);
    await expect(ask(OUTSIDER)).rejects.toBeInstanceOf(ForbiddenException);
    await db.getRepository(EnterpriseResourceGrant).clear();
    await expect(ask(GRANTEE)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('says that the data is gone to who had it, and to nobody else', async () => {
    await grant();
    await db
      .getRepository(EnterpriseResourceGrant)
      .update({ recipientId: GRANTEE }, { read: false });
    const ask = (actor: number, id = 1) => bi.metricValues(id, {}, actor, 0);
    // While the data is there, a right that was taken away is only that.
    await expect(ask(GRANTEE)).rejects.toMatchObject({ status: 403 });
    await db.getRepository(Metric).update(1, { useYn: 'N' });
    await db.getRepository(Database).delete(1);
    await db.getRepository(SourceDeleteReceipt).save({
      actorId: OWNER,
      sourceId: 1,
      requestId: randomUUID(),
      expectedRevision: '',
      digest: '',
      filePlan: '',
      managedFiles: 0,
      cleanupStatus: 'complete',
    });
    const gone = { status: 410, response: { code: 'SOURCE_DELETED' } };
    await expect(ask(OWNER)).rejects.toMatchObject(gone);
    await expect(ask(GRANTEE)).rejects.toMatchObject(gone);
    await expect(ask(OUTSIDER)).rejects.toMatchObject({ status: 403 });
    await expect(ask(GRANTEE, 99)).rejects.toMatchObject({ status: 403 });
    await db.getRepository(EnterpriseResourceGrant).clear();
    await expect(ask(GRANTEE)).rejects.toMatchObject({ status: 403 });
    const { id } = await db
      .getRepository(EnterpriseGroup)
      .save({ organizationId: 1, name: 'Team', nameKey: 'team', version: 1 });
    await db.getRepository(EnterpriseGroupMember).save({ groupId: id, userId: GRANTEE });
    await db.getRepository(EnterpriseGroupGrant).save({
      groupId: id,
      resourceKind: 'source',
      resourceId: 1,
      organizationId: 1,
      ownerId: OWNER,
      version: 2,
      read: false,
      edit: false,
      publish: false,
      export: false,
    });
    await expect(ask(GRANTEE)).rejects.toMatchObject(gone);
  });

  it('tells whether a person may read a metric now, with the checks a read of its value makes', async () => {
    expect(await bi.canReadMetric(1, GRANTEE)).toBe(false);
    await grant();
    expect(await bi.canReadMetric(1, GRANTEE)).toBe(true);
    expect(await bi.canReadMetric(1, OUTSIDER)).toBe(false);
    // Metric 99 does not exist, and the next one counts.
    expect(await bi.sharedSourceOf([99, 1], [OWNER, GRANTEE])).toBe(1);
    expect(await bi.sharedSourceOf([1], [OWNER, OUTSIDER])).toBeNull();
    await db.getRepository(EnterpriseResourceGrant).clear();
    expect(await bi.canReadMetric(1, GRANTEE)).toBe(false);
  });

  it.each([{ useYn: 'N' }, { definition: null }])(
    'says that nobody may read a metric that a read refuses: %j',
    async change => {
      await db.getRepository(Metric).update(1, change);
      await expect(bi.metricValues(1, {}, OWNER, 0)).rejects.toBeInstanceOf(BadRequestException);
      expect(await bi.canReadMetric(1, OWNER)).toBe(false);
    },
  );

  it('tells a value that is not a number from a group without one, in a file too', async () => {
    const file = await writeSource(
      `CREATE TABLE uploaded_data AS SELECT CAST(n AS DOUBLE) AS amount, region
       FROM (VALUES ('nan', 'A'), ('1', 'B'), (NULL, 'C'), ('inf', 'D')) t(n, region)`,
    );
    const connectionConfig = JSON.stringify({ client: 'duckdb', connection: { filename: file } });
    await db.getRepository(Database).update(1, { connectionConfig });
    const { rows } = await bi.metricValues(1, { by: 'region' }, OWNER, 0);
    expect(Object.fromEntries(rows.map(({ name, value }) => [name, value]))).toEqual({
      A: 'NaN',
      B: 1,
      C: null,
      D: 'Infinity',
    });
  });

  it('keeps every digit of a sum that a number cannot hold, in a file too', async () => {
    const file = await writeSource(
      `CREATE TABLE uploaded_data AS SELECT n AS amount, region
       FROM (VALUES (9007199254740992::BIGINT, 'A'), (1, 'A'), (2, 'B')) t(n, region)`,
    );
    const connectionConfig = JSON.stringify({ client: 'duckdb', connection: { filename: file } });
    await db.getRepository(Database).update(1, { connectionConfig });
    const { rows } = await bi.metricValues(1, { by: 'region' }, OWNER, 0);
    expect(rows).toEqual([
      { name: 'A', value: '9007199254740993' },
      { name: 'B', value: 2 },
    ]);
  });

  it('groups by what the catalog declares: a date that is a category there comes largest first', async () => {
    const read = await catalog.read({ sourceId: 1 }, OWNER);
    await catalog.save(
      {
        sourceId: 1,
        sourceRevision: read.sourceRevision,
        version: read.version,
        label: 'Orders',
        description: '',
        columns: read.columns.map(({ column }: any) => ({
          column,
          label: column,
          description: '',
          unit: '',
          ...(column === 'day' ? { businessType: 'category', dateFormat: '' } : {}),
        })),
      },
      OWNER,
    );
    const { rows, byDate } = await bi.metricValues(1, { by: 'day' }, OWNER, 0);
    expect(rows.map(({ value }) => value)).toEqual([110, 75, 66, 60]);
    // It cannot be counted by week then, and the answer says so.
    expect(byDate).toBe(false);
    await expect(bi.metricValues(1, { by: 'day', per: 'month' }, OWNER, 0)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  describe('points in time in a file', () => {
    let timesFile: string;
    beforeAll(async () => {
      const rows = WEEK_BOUNDARIES.map(({ at }) => `(1, TIMESTAMPTZ '${at}')`);
      timesFile = await writeSource(
        `CREATE TABLE uploaded_data AS SELECT CAST(n AS DOUBLE) AS amount, paid_at,
           paid_at AT TIME ZONE 'UTC' AS wall, CAST(paid_at AT TIME ZONE 'UTC' AS DATE) AS day
         FROM (VALUES ${rows.join(', ')}) t(n, paid_at)`,
      );
    });
    beforeEach(() =>
      db.getRepository(Database).update(1, {
        connectionConfig: JSON.stringify({
          client: 'duckdb',
          connection: { filename: timesFile },
        }),
      }),
    );
    const companyZone = (timeZone: string | null) =>
      db.getRepository(CompanySettings).save({ id: COMPANY_SETTINGS_ID, timeZone });
    const read = async (by: object) => {
      const { rows, timeZone, timeZoneSet } = await bi.metricValues(1, by, OWNER, 0);
      const byName = Object.fromEntries(rows.map(({ name, value }) => [name, value]));
      return { rows: byName, timeZone, timeZoneSet };
    };
    /** As the source catalog does it when somebody says that the column is a date. */
    const declareDate = async (labels: Record<string, string> = {}) => {
      const known = await catalog.read({ sourceId: 1 }, OWNER);
      await catalog.save(
        {
          sourceId: 1,
          sourceRevision: known.sourceRevision,
          version: known.version,
          label: 'Orders',
          description: '',
          columns: known.columns.map(({ column }: any) => ({
            column,
            label: labels[column] ?? column,
            description: '',
            unit: '',
            ...(column === 'paid_at' ? { businessType: 'date', dateFormat: 'native' } : {}),
          })),
        },
        OWNER,
      );
    };

    it.each(BOUNDARY_ZONES)('start their weeks on Monday 00:00 in %s', async (timeZone, zone) => {
      await companyZone(timeZone);
      const weeks = { rows: weeksIn(zone), timeZone, timeZoneSet: true };
      expect(await read({ by: 'paid_at', per: 'week' })).toEqual(weeks);
      await declareDate();
      expect(await read({ by: 'paid_at', per: 'week' })).toEqual(weeks);
    });

    it('are found by what people call the column', async () => {
      await declareDate({ paid_at: '접수일' });
      const { byName, byLabel, companyTimeZone, rows } = await bi.metricValues(
        1,
        { by: '접수일', per: 'week' },
        OWNER,
        0,
      );
      expect({ byName, byLabel, companyTimeZone }).toEqual({
        byName: 'paid_at',
        byLabel: '접수일',
        companyTimeZone: 'UTC',
      });
      const own = await bi.metricValues(1, { by: 'paid_at', per: 'week' }, OWNER, 0);
      expect(own.rows).toEqual(rows);
      expect(own).not.toHaveProperty('byName');
      await expect(bi.metricValues(1, { by: '없는 열' }, OWNER, 0)).rejects.toMatchObject({
        status: 400,
        response: {
          code: 'COLUMN_UNKNOWN',
          columns: expect.arrayContaining(['접수일', 'wall', 'day']),
        },
      });
    });

    it('fall in the same weeks when they come from a JSON file', async () => {
      const orders = WEEK_BOUNDARIES.map(({ at }) => ({ amount: 1.5, paid_at: at }));
      const { filename } = await worker.importFile({
        originalname: 'orders.json',
        buffer: Buffer.from(JSON.stringify(orders)),
      });
      await db.getRepository(Database).update(1, {
        connectionConfig: JSON.stringify({ client: 'duckdb', connection: { filename } }),
      });
      await companyZone('Asia/Seoul');
      const weeks = Object.entries(weeksIn('seoul')).map(([week, count]) => [week, count * 1.5]);
      expect(await read({ by: 'paid_at', per: 'week' })).toEqual({
        rows: Object.fromEntries(weeks),
        timeZone: 'Asia/Seoul',
        timeZoneSet: true,
      });
    });

    it('are counted in UTC until an admin sets a zone, and the answer says so', async () => {
      const inUtc = { rows: weeksIn('utc'), timeZone: 'UTC', timeZoneSet: false };
      expect(await read({ by: 'paid_at', per: 'week' })).toEqual(inUtc);
    });

    it('go by the day of the company where the catalog says that they are dates', async () => {
      await declareDate();
      await companyZone('Asia/Seoul');
      const { rows, timeZone } = await read({ by: 'paid_at' });
      expect(rows).toEqual({ '2026-03-02': 2, '2026-03-08': 1, '2026-03-09': 5, '2026-11-02': 2 });
      expect(timeZone).toBe('Asia/Seoul');
    });

    it('leave dates and times without a zone as they are written, with no word of a zone', async () => {
      const written = { rows: weeksIn('utc'), timeZone: undefined, timeZoneSet: undefined };
      for (const timeZone of [null, 'Asia/Seoul']) {
        await companyZone(timeZone);
        for (const by of ['day', 'wall']) expect(await read({ by, per: 'week' })).toEqual(written);
      }
      // One row for each point in time, not for each day.
      expect(await read({ by: 'paid_at' })).toMatchObject({ timeZone: undefined });
    });

    it('do not move in a dashboard block that is made from the same metric', async () => {
      await declareDate();
      const block = {
        sourceId: 1,
        metricId: 1,
        chart: 'line',
        dimension: 'paid_at',
        title: 'Paid',
      };
      const before = [await bi.preview(block, OWNER, 0), (await bi.prepare(block, OWNER)).draft];
      await companyZone('Asia/Seoul');
      expect([await bi.preview(block, OWNER, 0), (await bi.prepare(block, OWNER)).draft]).toEqual(
        before,
      );
    });
  });

  it('names the period that runs now where the company is, and only for a read by period', async () => {
    const current = async (by: object) => (await bi.metricValues(1, by, OWNER, 0)).current;
    // Monday 00:30 in Seoul.
    jest.useFakeTimers({
      now: new Date('2026-12-27T15:30:00Z'),
      doNotFake: ['performance', 'nextTick', 'setImmediate', 'setTimeout'],
    });
    try {
      expect(await current({ by: 'day', per: 'week' })).toBe('2026-12-21');
      await db
        .getRepository(CompanySettings)
        .save({ id: COMPANY_SETTINGS_ID, timeZone: 'Asia/Seoul' });
      expect(await current({ by: 'day', per: 'week' })).toBe('2026-12-28');
      expect(await current({ by: 'day' })).toBeUndefined();
      expect(await current({ by: 'region' })).toBeUndefined();
    } finally {
      jest.useRealTimers();
    }
  });

  it('tells when the calculation of a metric changed', async () => {
    const calculationChangedAt = '2026-12-20T01:02:03.000Z';
    await db.getRepository(Metric).update(1, { calculationChangedAt });
    expect(await bi.metricValues(1, {}, OWNER, 0)).toMatchObject({ calculationChangedAt });
  });

  it('keeps the newest dates in order when there are too many, and says that others were cut off', async () => {
    const days = Array.from({ length: 501 }, (_, i) =>
      new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10),
    );
    const connection = (bi as any).connection;
    const query = connection.queryDuckDB.bind(connection);
    const spy = jest.spyOn(connection, 'queryDuckDB').mockImplementation((...args: any[]) =>
      args.some(arg => typeof arg === 'string' && arg.includes('AS dimension'))
        ? Promise.resolve({
            datas: [...days].reverse().map(dimension => ({ dimension, value: 1 })),
          })
        : query(...args),
    );
    try {
      const { rows, complete } = await bi.metricValues(1, { by: 'day' }, OWNER, 0);
      expect(rows.map(({ name }) => name)).toEqual(days.slice(1));
      expect(complete).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });

  it.each([
    { by: 'no such column' },
    { by: 'region" FROM uploaded_data; --' },
    { by: ['region'] },
    { by: 'region', per: 'month' },
    { by: 'day', per: "month', day); --" },
    { per: 'month' },
  ])('refuses a grouping that the source does not have: %j', async by => {
    await expect(bi.metricValues(1, by, OWNER, 0)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('requires the separate export right and denies it again after a CAS revocation', async () => {
    await grant();
    const query = exploreQuery(await revisionFor(GRANTEE));
    await expect(explore.exportCsv({ mode: 'explore', query }, GRANTEE)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    // The export right is checked before the query contract: an incomplete query still returns
    // 403 for a grantee that may read, which proves the guard precedes query validation.
    await expect(
      explore.exportCsv({ mode: 'explore', query: { sourceId: 1 } }, GRANTEE),
    ).rejects.toBeInstanceOf(ForbiddenException);
    const aggregateQuery = jest.spyOn(explore, 'query');
    const aggregatePivot = jest.spyOn(explore, 'pivot');
    try {
      for (const mode of ['explore', 'pivot']) {
        const malformed = { mode, query: { sourceId: 1 } };
        await expect(explore.exportCsv(malformed, GRANTEE)).rejects.toBeInstanceOf(
          ForbiddenException,
        );
        await expect(explore.exportCsv(malformed, OWNER)).rejects.toBeInstanceOf(
          BadRequestException,
        );
      }
      expect(aggregateQuery).not.toHaveBeenCalled();
      expect(aggregatePivot).not.toHaveBeenCalled();
    } finally {
      aggregateQuery.mockRestore();
      aggregatePivot.mockRestore();
    }
    // Owner control: the same payload still exports for the source owner.
    const ownerExport: any = await explore.exportCsv({ mode: 'explore', query }, OWNER);
    expect(ownerExport.filename).toBe('bi-explore-1.csv');
    await grant({ export: true });
    const grantedExport: any = await explore.exportCsv({ mode: 'explore', query }, GRANTEE);
    expect(grantedExport.filename).toBe('bi-explore-1.csv');
    expect(grantedExport.rowCount).toBeGreaterThan(0);
    // A versioned tombstone written through the real policy CAS closes every path again.
    const revoked = await policy.set('source', 1, OWNER, {
      recipientId: GRANTEE,
      expectedVersion: 1,
      rights: { read: false, edit: false, publish: false, export: false },
    });
    expect(revoked).toMatchObject({ resourceId: 1, recipientId: GRANTEE, version: 2 });
    await expect(explore.exportCsv({ mode: 'explore', query }, GRANTEE)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(explore.catalog({ sourceId: 1 }, GRANTEE)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(await bi.sources(GRANTEE)).toEqual([
      { id: 2, name: 'Grantee source', engine: 'duckdb' },
    ]);
  });

  it('needs edit for metric creation and keeps a read grant read-only without writes', async () => {
    await grant();
    await expect(bi.createMetric(metricBody(), GRANTEE)).rejects.toBeInstanceOf(ForbiddenException);
    expect(await db.getRepository(Metric).count()).toBe(1);
    await grant({ edit: true });
    const created = await bi.createMetric(metricBody(), GRANTEE);
    expect(created).toMatchObject({ label: 'Revenue', definitionVersion: 1 });
    const stored = await db.getRepository(Metric).findOneByOrFail({ id: created.id });
    expect(stored.databaseId).toBe(1);
    expect(await db.getRepository(Metric).count()).toBe(2);
  });

  describe('changing a metric', () => {
    const stored = () => db.getRepository(Metric).findOneByOrFail({ id: 1 });
    const change = async (body: object, actor = OWNER, id = 1) =>
      bi.changeMetric(
        id,
        { ...metricBody(), expectedRevision: metricDeletionRevision(await stored()), ...body },
        actor,
        0,
      );

    it('gives it another calculation, which everything that reads it says from then on', async () => {
      expect(await change({ aggregation: 'AVG', sourceId: 2 })).toMatchObject({
        id: 1,
        definitionVersion: 2,
        definition: { sourceId: 1, aggregation: 'AVG', column: 'amount' },
      });
      const { calculationChangedAt, rows } = await bi.metricValues(1, {}, OWNER, 0);
      expect(Date.now() - Date.parse(calculationChangedAt)).toBeLessThan(60_000);
      expect(rows[0].value).toBeCloseTo(311 / 9);
      expect(await stored()).toMatchObject({
        databaseId: 1,
        aggregation: 'AVG',
        expression: 'amount',
      });
      expect(await db.getRepository(Metric).count()).toBe(1);
      await change({ aggregation: 'COUNT', column: undefined });
      expect((await bi.metricValues(1, {}, OWNER, 0)).rows).toEqual([{ value: 9 }]);
      expect(await stored()).toMatchObject({ aggregation: 'COUNT', expression: 'count_rows' });
      expect((await change({ aggregation: 'COUNT', column: 'amount' })).definitionVersion).toBe(3);
    });

    it('takes a new name, unit and number of decimals as no new calculation', async () => {
      const saved = await change({ label: 'Income', unit: '원', decimalPlaces: 1 });
      expect(saved.definitionVersion).toBe(1);
      expect(await bi.metricValues(1, {}, OWNER, 0)).toEqual({
        label: 'Income',
        unit: '원',
        decimalPlaces: 1,
        rows: [{ value: 311 }],
        complete: true,
        calculationChangedAt: null,
        companyTimeZone: 'UTC',
      });
    });

    it('is refused over the change of someone else, without the right, and for another kind', async () => {
      const before = metricDeletionRevision(await stored());
      await change({ label: 'Income' });
      await expect(change({ expectedRevision: before })).rejects.toMatchObject({
        status: 409,
        response: { code: 'METRIC_CHANGED' },
      });
      await expect(change({ expectedRevision: undefined })).rejects.toMatchObject({ status: 409 });
      await grant();
      await expect(change({ label: 'Mine' }, GRANTEE)).rejects.toMatchObject({ status: 403 });
      await expect(change({ label: 'Mine' }, OUTSIDER)).rejects.toMatchObject({ status: 403 });
      await expect(change({ aggregation: 'MAX' })).rejects.toMatchObject({ status: 400 });
      await expect(change({ column: 'region' })).rejects.toMatchObject({ status: 400 });
      expect(JSON.parse((await stored()).definition).label).toBe('Income');
      await grant({ edit: true });
      await change({ label: 'Ours' }, GRANTEE);
      expect(JSON.parse((await stored()).definition).label).toBe('Ours');
      await db.getRepository(Metric).update(1, { aggregation: 'MAX' as any });
      await expect(change({})).rejects.toMatchObject({ status: 400 });
    });
  });

  it('needs edit for catalog preview/save while catalog read and history stay read', async () => {
    await grant();
    const read = await catalog.read({ sourceId: 1 }, GRANTEE);
    expect(read).toMatchObject({ sourceId: 1, version: 0 });
    const draft = {
      sourceId: 1,
      sourceRevision: read.sourceRevision,
      version: read.version,
      label: '업무 설명',
      description: '',
      columns: read.columns.map((column: any) => ({
        column: column.column,
        label: column.column,
        description: '',
        unit: '',
      })),
    };
    await expect(catalog.preview(draft, GRANTEE)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(catalog.save(draft, GRANTEE)).rejects.toBeInstanceOf(ForbiddenException);
    expect(await db.getRepository(SourceCatalogEntry).count()).toBe(0);
    expect(await catalog.history({ sourceId: 1 }, GRANTEE)).toEqual({
      sourceId: 1,
      entries: [],
      nextBeforeVersion: null,
    });
    await grant({ edit: true });
    const preview = await catalog.preview(draft, GRANTEE);
    expect(preview.draft).toMatchObject({ sourceId: 1, label: '업무 설명' });
  });

  it('keeps new-dashboard creation source-owner only even for an edit grant', async () => {
    await grant({ edit: true });
    const body = { sourceId: 1, metricId: 1, title: 'Revenue', chart: 'number' };
    saveDashboard.mockClear();
    await expect(bi.save(body, GRANTEE)).rejects.toBeInstanceOf(ForbiddenException);
    expect(saveDashboard).not.toHaveBeenCalled();
    await expect(bi.save(body, OWNER)).resolves.toEqual({ id: 42 });
    expect(saveDashboard).toHaveBeenCalledTimes(1);
  });
  it('blocks cached profile, catalog, query, CSV and creation on inactive source and restores unchanged data', async () => {
    await grant({ read: true, edit: true, export: true });
    const before = await bi.profile(1, GRANTEE);
    const selected = await explore.catalog({ sourceId: 1 }, GRANTEE);
    const lifecycle = new SourceLifecycleService(db, policy);
    const grants = await db.getRepository(EnterpriseResourceGrant).find();
    const sourceQueries = jest.spyOn((bi as any).connection, 'queryDuckDB');
    sourceQueries.mockClear();
    await lifecycle.set(1, OWNER, { expectedVersion: 0, active: false });
    for (const actor of [OWNER, GRANTEE]) {
      await expect(bi.profile(1, actor)).rejects.toMatchObject({ status: 403 });
      await expect(catalog.read({ sourceId: 1 }, actor)).rejects.toMatchObject({ status: 403 });
      await expect(explore.catalog({ sourceId: 1 }, actor)).rejects.toMatchObject({ status: 403 });
      await expect(
        explore.query(exploreQuery(selected.sourceRevision), actor),
      ).rejects.toMatchObject({ status: 403 });
      await expect(
        explore.exportCsv({ mode: 'explore', query: exploreQuery(selected.sourceRevision) }, actor),
      ).rejects.toMatchObject({ status: 403 });
      await expect(
        bi.save({ sourceId: 1, metricId: 1, title: 'blocked', chart: 'number' }, actor),
      ).rejects.toMatchObject({ status: 403 });
    }
    expect(sourceQueries).not.toHaveBeenCalled();
    expect((await bi.sources(GRANTEE)).map(s => s.id)).not.toContain(1);
    expect((await bi.sources(GRANTEE, true)).map(s => s.id)).not.toContain(1);
    expect(await lifecycle.read(1, OWNER)).toEqual({ sourceId: 1, active: false, version: 1 });
    await lifecycle.set(1, OWNER, { expectedVersion: 1, active: true });
    expect((await bi.profile(1, GRANTEE)).rowCount).toBe(before.rowCount);
    expect(await db.getRepository(EnterpriseResourceGrant).find()).toEqual(grants);
    expect(
      (
        await explore.query(
          exploreQuery((await explore.catalog({ sourceId: 1 }, GRANTEE)).sourceRevision),
          GRANTEE,
        )
      ).kpis[0],
    ).toMatchObject({ id: 1, value: 311 });
  });
});
