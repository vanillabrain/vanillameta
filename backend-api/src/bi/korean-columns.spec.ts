jest.mock('../ai/llm-gateway.service', () => ({ LlmGateway: class {} }));
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DataSource } from 'typeorm';
import { AiDashboardService } from '../ai/ai-dashboard.service';
import { AiService } from '../ai/ai.service';
import { validateSourceSql } from '../ai/dashboard-draft';
import { DuckDBService } from '../analysis/duckdb.service';
import { Component } from '../component/entities/component.entity';
import { ConnectionService } from '../connection/connection.service';
import { DashboardWidget } from '../dashboard/dashboard-widget/entities/dashboard-widget.entity';
import { Dashboard } from '../dashboard/entities/dashboard.entity';
import { DashboardShare } from '../dashboard/entities/dashboard_share.entity';
import { Database } from '../database/entities/database.entity';
import { Dataset } from '../dataset/entities/dataset.entity';
import { CompanySettings } from '../enterprise/entities/company-settings.entity';
import { EnterpriseMembership } from '../enterprise/entities/enterprise-membership.entity';
import { Metric } from '../metric/entities/metric.entity';
import { MetricService } from '../metric/metric.service';
import { SourceAccessService } from '../ownership/source-access.service';
import { UserMapping } from '../user/entities/user-mapping.entity';
import { User } from '../user/entities/user.entity';
import { Widget } from '../widget/entities/widget.entity';
import { BiExploreService } from './bi-explore.service';
import { BiService } from './bi.service';
import { remapDashboard } from './dashboard-remap';
import { SourceCatalogEntry } from './entities/source-catalog-entry.entity';

const ME = 7;

describe('a file with Korean headers', () => {
  let root: string;
  let worker: DuckDBService;
  let db: DataSource;
  let connection: ConnectionService;
  let dashboards: AiDashboardService;
  let bi: BiService;
  let explore: BiExploreService;
  let revision: string;
  let metric: any;
  const uploadRoot = process.env.FILE_UPLOAD_DIR;

  const addSource = async (id: number, csv: string) => {
    const { filename } = await worker.importFile({
      originalname: 'sales.csv',
      buffer: Buffer.from(csv),
    });
    const connectionConfig = JSON.stringify({ client: 'duckdb', connection: { filename } });
    const source = { id, ownerId: ME, name: '매출', engine: 'duckdb', type: 'FILE' };
    await db.manager.save(Database, { ...source, connectionConfig });
  };
  const names = async (id: number) =>
    (await bi.profile(id, ME)).columns.map(({ name }: { name: string }) => name);

  beforeAll(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'korean-columns-'));
    process.env.FILE_UPLOAD_DIR = root;
    worker = new DuckDBService();
    db = await new DataSource({
      type: 'sqlite',
      database: ':memory:',
      synchronize: true,
      entities: [
        CompanySettings,
        Component,
        Dashboard,
        DashboardShare,
        DashboardWidget,
        Database,
        Dataset,
        EnterpriseMembership,
        Metric,
        SourceCatalogEntry,
        User,
        UserMapping,
        Widget,
      ],
    }).initialize();
    await db.manager.insert(User, {
      id: ME,
      userId: 'korean',
      email: 'korean@example.invalid',
      password: 'unused',
      active: true,
      authVersion: 0,
    });
    for (const type of ['BOARD_NUMERIC', 'CHART_COLUMN', 'CHART_LINE'])
      await db.manager.save(Component, { type, title: type, option: '{}', useYn: 'Y' });
    connection = new ConnectionService(
      db.getRepository(Database),
      { emitTo: jest.fn() } as any,
      worker,
    );
    const access = new SourceAccessService(db);
    dashboards = new AiDashboardService({} as any, connection, db.getRepository(Dashboard), access);
    bi = new BiService(db, access, connection, dashboards);
    explore = new BiExploreService(bi, dashboards, connection);
    await addSource(
      1,
      [
        '금액,지점,결제일,call수',
        '10,강남,2026-12-21,1',
        '20,온라인,2026-12-22,2',
        '40,강남,2026-12-28,3',
        '80,온라인,2026-12-29,4\n',
      ].join('\n'),
    );
    revision = await connection.duckDBVersion(1);
    metric = await bi.createMetric(
      {
        sourceId: 1,
        label: '매출',
        aggregation: 'SUM',
        column: '금액',
        unit: '원',
        decimalPlaces: 0,
        numberNotation: 'plain',
      },
      ME,
      0,
    );
  });
  afterAll(async () => {
    await worker?.onModuleDestroy();
    await db?.destroy();
    fs.rmSync(root, { recursive: true, force: true });
    if (uploadRoot === undefined) delete process.env.FILE_UPLOAD_DIR;
    else process.env.FILE_UPLOAD_DIR = uploadRoot;
  });

  const conditions = () => ({
    sourceRevision: revision,
    definition: {
      include: { kind: 'predicate', column: '지점', operator: 'eq', values: ['강남'] },
      exclude: null,
    },
  });
  const draft = (quoted = false) => {
    const [amount, branch, day] = ['금액', '지점', '결제일'].map(name =>
      quoted ? `"${name}"` : name,
    );
    return {
      databaseId: 1,
      title: '매출 현황',
      explanation: '',
      widgets: [
        {
          title: '총 매출',
          description: '',
          type: 'BOARD_NUMERIC',
          sql: `SELECT sum(${amount}) AS 합계 FROM source`,
          valueField: '합계',
        },
        {
          title: '지점별',
          description: '',
          type: 'CHART_COLUMN',
          sql: `SELECT ${branch}, sum(${amount}) AS 합계 FROM source GROUP BY ${branch} ORDER BY 합계 DESC`,
          valueField: '합계',
          categoryField: '지점',
        },
        {
          title: '추이',
          description: '',
          type: 'CHART_LINE',
          sql: `SELECT strftime(date_trunc('week', ${day}), '%Y-%m-%d') AS 주, sum(${amount}) AS 합계 FROM source GROUP BY 주 ORDER BY 주`,
          valueField: '합계',
          categoryField: '주',
        },
      ],
    };
  };

  it('keeps the headers as names, and keeps apart the ones that would be the same', async () => {
    expect(await names(1)).toEqual(['금액', '지점', '결제일', 'call수']);
    await addSource(
      2,
      `점수(원),점수[원],ÉTÉ,été,${'금액'.normalize('NFD')},금액,2026년,\u3164,,a b\n${'1,'.repeat(
        9,
      )}1\n`,
    );
    expect(await names(2)).toEqual([
      '점수_원_',
      '점수_원__',
      'ÉTÉ',
      'été_',
      '금액',
      '금액_',
      '_2026년',
      '_',
      'column8',
      'a_b',
    ]);
    const { businessColumns } = await bi.businessBasis({ sourceId: 2 }, ME, 0);
    expect(businessColumns.map(({ label }) => label).slice(0, 2)).toEqual(['점수(원)', '점수[원]']);
  });

  it('is explored by its names', async () => {
    const asked = {
      sourceId: 1,
      sourceRevision: revision,
      measureIds: [metric.id],
      rankingMeasureId: metric.id,
      dimensionColumns: ['지점'],
      includeRows: true,
    };
    const all = await explore.query(asked, ME);
    expect(all.leaderboards[0]).toMatchObject({
      column: '지점',
      rows: [
        { category: '온라인', value: 100 },
        { category: '강남', value: 50 },
      ],
    });
    const scoped = await explore.query(
      {
        ...asked,
        conditions: conditions(),
        filters: [{ column: '금액', range: { min: 15 } }],
        dateRange: { column: '결제일', start: '2026-12-28', end: '2026-12-29' },
      },
      ME,
    );
    expect(scoped.kpis[0].value).toBe(40);
    expect(scoped.details.rows).toEqual([
      { 금액: 40, 지점: '강남', 결제일: '2026-12-28', call수: 3 },
    ]);
  });

  it('has metrics that are read by week', async () => {
    const values = await bi.metricValues(metric.id, { by: '결제일', per: 'week' }, ME, 0);
    expect(values.rows.map(({ name, value }: any) => [name, value])).toEqual([
      ['2026-12-21', 30],
      ['2026-12-28', 120],
    ]);
  });

  it.each([
    ['bare', false],
    ['quoted', true],
  ])('has dashboards whose SQL has the names %s', async (_, quoted) => {
    const made = draft(quoted);
    const { widgets } = (
      await dashboards.preview(
        {
          draft: made,
          filters: [{ column: '지점', values: ['강남'] }],
          dateRange: { column: '결제일', start: '2026-12-28', end: '2026-12-28' },
          comparePrevious: true,
          includeTrends: true,
        },
        ME,
      )
    ).data;
    expect(widgets[0].datas).toEqual([{ 합계: 40 }]);
    expect(widgets[0].trend.points.map(({ value }: any) => value)).toEqual([40]);
    expect(widgets[1].datas).toEqual([{ 지점: '강남', 합계: 40 }]);
    expect(widgets[2].datas).toEqual([{ 주: '2026-12-28', 합계: 40 }]);

    const { id } = (await dashboards.save({ draft: made }, ME)).data;
    const saved = (await dashboards.analysis(id, ME, true)).data;
    const shown = (await dashboards.preview({ draft: saved }, ME)).data;
    const { datas } = (
      await dashboards.details(
        {
          dashboardId: id,
          draft: saved,
          sourceRevision: revision,
          contribution: {
            widgetIndex: 1,
            expectedRevision: saved.revision,
            category: '온라인',
            groupFingerprint: shown.widgets[1].contribution.groupFingerprint,
          },
        },
        ME,
      )
    ).data;
    expect(datas.map((row: any) => row.금액).sort()).toEqual([20, 80]);
  });

  it('has metrics that someone adds by typing the name of a column', async () => {
    const metrics = new MetricService(db.getRepository(Metric), connection);
    const made: any = await metrics.create(
      {
        name: '강남 금액',
        databaseId: 1,
        tableName: 'uploaded_data',
        aggregation: 'SUM',
        expression: '금액',
        groupBy: '지점',
        filters: [{ column: '금액', op: '>', value: 0 }],
      } as any,
      ME,
      0,
    );
    expect(made).toMatchObject({ status: 'SUCCESS' });
    const { data }: any = await metrics.evaluate(made.data.id);
    const [total] = (
      await connection.queryDuckDB(1, 'SELECT sum(금액) AS v FROM uploaded_data WHERE 금액 > 0')
    ).datas;
    expect(data.result.length).toBeGreaterThan(1);
    expect(data.result.reduce((sum: number, { value }: any) => sum + Number(value), 0)).toBe(
      Number(total.v),
    );
  });

  it('has widgets that the company-wide query guard lets through, also with a keyword in a Korean word', async () => {
    const query = 'SELECT sum("call수") AS 건수, sum(call수) AS 합계 FROM uploaded_data';
    const { datas }: any = await connection.executeQuery({ id: 1, query } as any);
    expect(datas).toEqual([{ 건수: 10, 합계: 10 }]);
  });

  it('is told to an AI that writes SQL by its names', async () => {
    const ai = new (AiService as any)(connection);
    expect((await ai.getSchemaContext(1)).schemaText).toBe(
      '- uploaded_data(금액 BIGINT, 지점 VARCHAR, 결제일 DATE, call수 BIGINT)',
    );
  });

  it('is changed for another file, whose columns have other names', () => {
    const profile = (sourceId: number, columns: [string, string][]) => ({
      sourceId,
      columns: columns.map(([name, type]) => ({ name, type })),
    });
    const widgets = draft().widgets.slice(0, 2);
    const remapped = remapDashboard(
      { ...draft(), widgets },
      profile(1, [
        ['금액', 'BIGINT'],
        ['지점', 'VARCHAR'],
      ]),
      profile(3, [
        ['매출액', 'BIGINT'],
        ['매장', 'VARCHAR'],
      ]),
      { 금액: '매출액', 지점: '매장' },
    );
    expect(remapped.widgets.map(({ sql }) => sql)).toEqual([
      'SELECT sum("매출액") AS 합계 FROM source',
      'SELECT "매장" AS "지점", sum("매출액") AS 합계 FROM source GROUP BY "매장" ORDER BY 합계 DESC',
    ]);
  });

  it.each([
    ['a function that is not allowed', 'SELECT 합계(금액) AS v FROM source'],
    ['a space that is not ASCII, after a name', 'SELECT 금액\u200b AS v FROM source'],
    ['a filler that nobody sees', 'SELECT 금액\u3164 AS v FROM source'],
    ['a letter that looks like a quote', 'SELECT ʼ금액ʼ AS v FROM source'],
    ['quotes that only look like ones', 'SELECT “금액” AS v FROM source'],
    ['full-width punctuation', 'SELECT 금액；DROP TABLE a FROM source'],
    ['another table', 'SELECT 금액 FROM 원본'],
    ['an alias of the source', 'SELECT 금액 FROM source 원본'],
    ['a variable', 'SELECT 금액$1 FROM source'],
  ])('does not let SQL have %s', (_, sql) => {
    expect(() => validateSourceSql(sql)).toThrow();
  });
});
