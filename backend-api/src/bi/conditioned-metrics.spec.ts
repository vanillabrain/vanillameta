jest.mock('../ai/llm-gateway.service', () => ({ LlmGateway: class {} }));
import { ForbiddenException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DataSource } from 'typeorm';
import { metricsBlock } from '../ai-artifacts/ai-artifact-metrics';
import { AiDashboardService } from '../ai/ai-dashboard.service';
import { DuckDBService } from '../analysis/duckdb.service';
import { Component } from '../component/entities/component.entity';
import { ConnectionService } from '../connection/connection.service';
import { DashboardWidget } from '../dashboard/dashboard-widget/entities/dashboard-widget.entity';
import { Dashboard } from '../dashboard/entities/dashboard.entity';
import { DashboardShare } from '../dashboard/entities/dashboard_share.entity';
import { DashboardRevision } from '../dashboard-studio/entities/dashboard-revision.entity';
import { StudioRun } from '../dashboard-studio/entities/studio-run.entity';
import { StudioState } from '../dashboard-studio/entities/studio-state.entity';
import { StudioCreationService } from '../dashboard-studio/studio-creation.service';
import { sanitizeStudioSnapshot } from '../dashboard-studio/studio-snapshot';
import { StudioService } from '../dashboard-studio/studio.service';
import { Database } from '../database/entities/database.entity';
import { Dataset } from '../dataset/entities/dataset.entity';
import { CompanySettings } from '../enterprise/entities/company-settings.entity';
import { EnterpriseMembership } from '../enterprise/entities/enterprise-membership.entity';
import { Metric } from '../metric/entities/metric.entity';
import { metricDeletionRevision } from '../metric/metric-deletion.service';
import { MetricService } from '../metric/metric.service';
import { SourceAccessService } from '../ownership/source-access.service';
import { UserMapping } from '../user/entities/user-mapping.entity';
import { User } from '../user/entities/user.entity';
import { Widget } from '../widget/entities/widget.entity';
import { AnalysisCreationReceipt } from './analysis-creation-receipt.entity';
import { BiExploreService } from './bi-explore.service';
import { BiService } from './bi.service';
import { DashboardReuseService } from './dashboard-reuse.service';
import { SourceCatalogEntry } from './entities/source-catalog-entry.entity';
import { governedPlan } from './governed-query';
import { metricExpression } from './metric-expression';
import { buildReuseMetricGraph } from './reuse-metric-graph';
import { matchConditions } from './condition-values';
import { SemanticCreationService } from './semantic-creation.service';
import { SemanticProposalService } from './semantic-proposal.service';

const ME = 7;
const STRANGER = 8;
/** As nasty as a value may be: a quote, a placeholder, parentheses and words of the SQL around it. */
const NASTY = `a'b? AS value FROM source GROUP BY (x), "y"`;

describe('a metric with a condition', () => {
  let root: string;
  let worker: DuckDBService;
  let db: DataSource;
  let connection: ConnectionService;
  let dashboards: AiDashboardService;
  let bi: BiService;
  let explore: BiExploreService;
  let proposals: SemanticProposalService;
  let creation: SemanticCreationService;
  let reuse: DashboardReuseService;
  let studio: StudioService;
  let studioCreation: StudioCreationService;
  const ai = { callLlm: jest.fn() };
  const uploadRoot = process.env.FILE_UPLOAD_DIR;
  const provider = process.env.AI_PROVIDER;

  const addSource = async (id: number, csv: string) => {
    const { filename } = await worker.importFile({
      originalname: 'orders.csv',
      buffer: Buffer.from(csv),
    });
    await db.manager.save(Database, {
      id,
      ownerId: ME,
      name: '주문',
      engine: 'duckdb',
      type: 'FILE',
      connectionConfig: JSON.stringify({ client: 'duckdb', connection: { filename } }),
    });
  };
  const read = async (sql: string, sourceId = 1) =>
    (await connection.queryDuckDB(sourceId, sql)).datas;
  const definition = (changes: object = {}) => ({
    label: '매출',
    aggregation: 'SUM',
    column: '금액',
    unit: '원',
    decimalPlaces: 0,
    numberNotation: 'plain',
    ...changes,
  });
  const done = { where: [{ column: '주문상태', only: ['완료'] }] };
  const notCancelled = { where: [{ column: '주문상태', except: ['취소'] }] };

  /** What a model answers about 지점별 and 주별. */
  const answer = async (changes: object, sourceId = 1, more: object = {}) =>
    ai.callLlm.mockResolvedValueOnce(
      JSON.stringify({
        schemaVersion: 1,
        sourceId,
        sourceRevision: await revision(sourceId),
        title: '매출 현황',
        measures: [{ key: 'm', definition: definition(changes) }],
        dimensions: [
          { key: 'branch', column: '지점' },
          { key: 'day', column: '주문일' },
        ],
        blocks: [
          { key: 'total', measureKey: 'm', chart: 'number', title: '총 매출' },
          { key: 'by', measureKey: 'm', dimensionKey: 'branch', chart: 'bar', title: '지점별' },
          {
            key: 'week',
            measureKey: 'm',
            dimensionKey: 'day',
            chart: 'line',
            timeGrain: 'week',
            title: '주별',
          },
        ],
        ...more,
      }),
    );
  const revision = async (sourceId: number) => (await bi.profile(sourceId, ME)).dataVersion;
  const propose = (prompt: string, sourceId = 1): Promise<any> =>
    proposals.propose({ sourceId, prompt }, ME, undefined, 0);
  /** The rows of every chart, with a date as its day. */
  const rowsOf = ({ preview }: any) =>
    preview.widgets.map(({ datas }: any) =>
      datas.map((row: any) =>
        Object.values(row).map(value =>
          typeof value === 'string' ? value.replace('T00:00:00Z', '') : value,
        ),
      ),
    );
  const makeDashboard = async (changes: object, prompt: string) => {
    await answer(changes);
    const { proposal, previewDigest } = await propose(prompt);
    const { id } = await creation.save({ proposal, previewDigest, requestId: randomUUID() }, ME, 0);
    return id as number;
  };
  const addMetric = (changes: object = {}, sourceId = 1) =>
    bi.createMetric({ sourceId, ...definition(changes) }, ME, 0);

  beforeAll(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'conditioned-metrics-'));
    process.env.FILE_UPLOAD_DIR = root;
    process.env.AI_PROVIDER = 'codex';
    worker = new DuckDBService();
    db = await new DataSource({
      type: 'sqlite',
      database: ':memory:',
      synchronize: true,
      entities: [
        AnalysisCreationReceipt,
        CompanySettings,
        Component,
        Dashboard,
        DashboardRevision,
        DashboardShare,
        DashboardWidget,
        Database,
        Dataset,
        EnterpriseMembership,
        Metric,
        SourceCatalogEntry,
        StudioRun,
        StudioState,
        User,
        UserMapping,
        Widget,
      ],
    }).initialize();
    for (const id of [ME, STRANGER])
      await db.manager.insert(User, {
        id,
        userId: `user-${id}`,
        email: `user-${id}@example.invalid`,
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
    proposals = new SemanticProposalService(bi, db, ai as any, dashboards, connection);
    creation = new SemanticCreationService(db, bi, dashboards, connection);
    reuse = new DashboardReuseService(db, bi, dashboards, connection, access, undefined, explore);
    studio = new StudioService(db, dashboards, connection, access);
    studioCreation = new StudioCreationService(
      db,
      bi,
      ai as any,
      dashboards,
      connection,
      access,
      studio,
    );
    await addSource(
      1,
      [
        '지점,주문상태,금액,주문일,고객,등급',
        '강남,완료,10,2026-12-21,가,1',
        '강남,취소,20,2026-12-22,가,2',
        '강남,,5,2026-12-23,나,1',
        '온라인,완료,40,2026-12-28,다,1',
        '온라인,완료,,2026-12-29,다,3',
        `온라인,"${NASTY.replace(/"/g, '""')}",80,2026-12-30,라,2`,
        '부산,취소,160,2026-12-30,라,3\n',
      ].join('\n'),
    );
  });
  beforeEach(async () => {
    ai.callLlm.mockReset();
    await db.manager.clear(Metric);
  });
  afterAll(async () => {
    await worker?.onModuleDestroy();
    await db?.destroy();
    fs.rmSync(root, { recursive: true, force: true });
    if (uploadRoot === undefined) delete process.env.FILE_UPLOAD_DIR;
    else process.env.FILE_UPLOAD_DIR = uploadRoot;
    if (provider === undefined) delete process.env.AI_PROVIDER;
    else process.env.AI_PROVIDER = provider;
  });

  it.each([
    ['only', 'SUM', '금액', [{ column: '주문상태', only: ['완료'] }], 50],
    ['only', 'AVG', '금액', [{ column: '주문상태', only: ['완료'] }], 25],
    ['only', 'MIN', '금액', [{ column: '주문상태', only: ['완료'] }], 10],
    ['only', 'MAX', '금액', [{ column: '주문상태', only: ['완료'] }], 40],
    ['only', 'COUNT', '*', [{ column: '주문상태', only: ['완료'] }], 3],
    ['only', 'COUNT_DISTINCT', '고객', [{ column: '주문상태', only: ['완료'] }], 2],
    ['two values', 'SUM', '금액', [{ column: '주문상태', only: ['완료', '취소'] }], 230],
    ['except, with the rows that have no value', 'SUM', '금액', notCancelled.where, 135],
    ['except, with the rows that have no value', 'COUNT', '*', notCancelled.where, 5],
    ['a quote, ? and SQL', 'SUM', '금액', [{ column: '주문상태', only: [NASTY] }], 80],
    ['all but a quote, ? and SQL', 'COUNT', '*', [{ column: '주문상태', except: [NASTY] }], 6],
    ['a range', 'SUM', '금액', [{ column: '금액', min: 20, max: 80 }], 140],
    ['a range from below zero', 'COUNT', '*', [{ column: '금액', min: -0.5 }], 6],
    [
      'two columns',
      'SUM',
      '금액',
      [
        { column: '지점', except: ['강남'] },
        { column: '주문상태', only: ['완료'] },
      ],
      40,
    ],
    ['no row', 'SUM', '금액', [{ column: '주문상태', only: ['없음'] }], null],
    ['no row', 'COUNT', '*', [{ column: '주문상태', only: ['없음'] }], 0],
  ])('counts the right rows with %s: %s', async (_, aggregation, column, where, expected) => {
    const sql = metricExpression(
      { ...definition({ aggregation, column }), where },
      await bi.profile(1, ME),
    );
    const [{ value }] = await read(`SELECT ${sql} AS value FROM uploaded_data`);
    expect(value === null ? null : Number(value)).toBe(expected);
  });

  it('is made from a question, by branch and by week, and says its condition', async () => {
    await answer(done);
    const proposed = await propose('완료된 주문만 지점별 매출');
    expect(proposed.conditionChoices).toBeUndefined();
    expect(proposed.plan.measures[0].condition).toBe('주문상태가 완료');
    const shown = await proposals.preview({ proposal: proposed.proposal }, ME, 0);
    const [total, byBranch, byWeek] = rowsOf(shown);
    expect(total).toEqual([[50]]);
    expect(new Map(byBranch)).toEqual(
      new Map([
        ['강남', 10],
        ['온라인', 40],
        ['부산', null],
      ]),
    );
    expect(byWeek).toEqual([
      ['2026-12-21', 10],
      ['2026-12-28', 40],
    ]);
    expect(shown.preview.widgets.map(({ description }: any) => description)).toEqual(
      Array(3).fill('매출 · 주문상태가 완료'),
    );
  });

  it('leaves out 취소 by week and keeps the rows that have no status', async () => {
    await answer(notCancelled);
    const { proposal } = await propose('취소 빼고 주별 매출');
    expect(rowsOf(await proposals.preview({ proposal }, ME, 0))[2]).toEqual([
      ['2026-12-21', 15],
      ['2026-12-28', 120],
    ]);
  });

  it('sends no value of the file to the model, also not from a saved condition', async () => {
    await addMetric({ where: [{ column: '주문상태', only: ['취소', NASTY] }] });
    const plain = await addMetric({ label: '전체 매출' });
    await answer(done);
    await propose('완료된 주문만 지점별 매출');
    const [, context] = ai.callLlm.mock.calls[0];
    const { request, catalog, ...rest } = JSON.parse(context);
    expect(request).toBe('완료된 주문만 지점별 매출');
    expect(catalog.map(({ metricId }: any) => metricId)).toEqual([plain.id]);
    expect(JSON.stringify([catalog, rest])).not.toMatch(/취소|완료|강남|GROUP BY/);
  });

  it('is never saved without someone having seen it, whatever the words say', async () => {
    const intent = { saveRequested: true, publicationRequested: true };
    await answer(done, 1, intent);
    expect(await propose('완료된 주문만 지점별 매출을 만들어 저장해 줘')).not.toHaveProperty(
      'saveRequested',
    );
    await answer({}, 1, intent);
    expect(await propose('지점별 매출을 만들어 저장해 줘')).toMatchObject(intent);
  });

  it('is found again when the same condition is asked for', async () => {
    const id = await makeDashboard(done, '완료된 주문만 지점별 매출');
    await makeDashboard(done, '완료된 주문만 지점별 매출');
    expect(await db.manager.count(Metric)).toBe(1);
    await makeDashboard({}, '지점별 매출');
    expect(await db.manager.count(Metric)).toBe(2);
    const labels = (await bi.metrics(1, ME)).map(({ label }: any) => label).sort();
    expect(labels).toEqual(['매출', '매출 · 주문상태가 완료']);
    expect((await dashboards.analysis(id, ME, true)).data.widgets[2].timeGrain).toBe('week');
  });

  it('keeps its condition and its weeks when the dashboard is edited', async () => {
    const id = await makeDashboard(done, '완료된 주문만 지점별 매출');
    const editor = await bi.editor(id, ME);
    expect(editor.items.map(({ condition }: any) => condition)).toEqual(
      Array(3).fill('주문상태가 완료'),
    );
    const body = {
      title: '새 제목',
      expectedRevision: editor.revision,
      items: editor.items.map((item: any) => ({ ...item, title: `${item.title}!` })),
    };
    await bi.saveEditor(id, body, ME);
    const draft = (await dashboards.analysis(id, ME, true)).data;
    expect(draft.widgets[2]).toMatchObject({
      title: '주별!',
      description: '매출 · 주문상태가 완료',
      timeGrain: 'week',
    });
    const preview = (await dashboards.preview({ draft }, ME)).data;
    expect(rowsOf({ preview })[2]).toEqual([
      ['2026-12-21', 10],
      ['2026-12-28', 40],
    ]);
  });

  it('keeps its condition when it is renamed or calculates something else', async () => {
    const { id } = await addMetric(done);
    const now = async () =>
      metricDeletionRevision(await db.manager.findOneByOrFail(Metric, { id }));
    const sent = { ...definition(), label: '완료 매출' };
    const change = async (changes: object): Promise<any> =>
      bi.changeMetric(id, { ...sent, ...changes, expectedRevision: await now() }, ME, 0);
    const changed = await change({});
    expect(changed.definition).toMatchObject({ label: '완료 매출', ...done });
    const average = await change({ aggregation: 'AVG' });
    expect(average.definition).toMatchObject({ aggregation: 'AVG', ...done });
    expect(average.definition.definitionVersion).toBe(changed.definition.definitionVersion + 1);
    const other = await change({ aggregation: 'AVG', ...notCancelled });
    expect(other.definition).toMatchObject(notCancelled);
    expect(other.definition.definitionVersion).toBe(average.definition.definitionVersion + 1);
  });

  it('is read the same by every other reader of metrics', async () => {
    const { id } = await addMetric(done);
    const name = '매출 · 주문상태가 완료';
    const asked = {
      sourceId: 1,
      sourceRevision: await connection.duckDBVersion(1),
      measureIds: [id],
      rankingMeasureId: id,
      dimensionColumns: ['지점'],
    };
    const explored = await explore.query(asked, ME);
    expect(explored.kpis[0]).toMatchObject({ title: name, value: 50 });
    expect(new Map(explored.leaderboards[0].rows.map((r: any) => [r.category, r.value]))).toEqual(
      new Map([
        ['온라인', 40],
        ['강남', 10],
        ['부산', null],
      ]),
    );
    expect(explored.kpis[0].trend.points.map(({ value }: any) => value)).toContain(40);
    const filtered = await explore.query(
      { ...asked, filters: [{ column: '지점', values: ['강남'] }] },
      ME,
    );
    expect(filtered.kpis[0].value).toBe(10);

    const values: any = await bi.metricValues(id, { by: '주문일', per: 'week' }, ME, 0);
    expect(values.label).toBe(name);
    expect(values.rows.map(({ name, value }: any) => [name, value])).toEqual([
      ['2026-12-21', 10],
      ['2026-12-28', 40],
    ]);

    const evaluated: any = await new MetricService(db.getRepository(Metric), connection).evaluate(
      id,
    );
    expect(evaluated.data.result.map(({ value }: any) => Number(value))).toEqual([50]);
  });

  it('is told to what writes an artifact by the column of its condition, not by its value', async () => {
    await addMetric(done);
    const { block } = await metricsBlock(bi, 1, ME);
    expect(block[0]).toContain('"label":"매출","conditionOn":["주문상태"]');
    expect(block[0]).not.toContain('완료');
  });

  it('is shared with an organization by week, on the rows that it may see', async () => {
    const { columns } = await bi.profile(1, ME);
    const block = (kind: string, dimension?: string, timeGrain?: 'week') => ({
      id: kind,
      title: kind,
      kind,
      metric: {
        ...definition(done),
        schemaVersion: 1,
        definitionVersion: 1,
        sourceId: 1,
        tableName: 'uploaded_data',
      },
      ...(dimension ? { dimension } : {}),
      display: { decimalPlaces: 0, numberNotation: 'full' as const, timeGrain },
    });
    const { queries } = governedPlan(
      {
        sourceId: 1,
        columns,
        mandatory: [{ column: '지점', values: ['강남', '온라인'] }],
        blocks: [block('BOARD_NUMERIC'), block('CHART_LINE', '주문일', 'week')],
      },
      {},
    );
    const results = [];
    for (const { sql, bindings } of queries)
      results.push((await connection.queryDuckDB(1, sql, bindings)).datas.map(Object.values));
    expect(results[0].map(row => row.map(Number))).toEqual([[50]]);
    expect(results[1]).toEqual([
      ['2026-12-21', 10],
      ['2026-12-28', 40],
    ]);
  });

  it('follows its column to a file that calls it something else', async () => {
    const metric = await addMetric(done);
    const original = await bi.profile(1, ME);
    await addSource(2, '매장,상태,매출액,날짜\n서울,완료,7,2026-12-21\n서울,취소,9,2026-12-21\n');
    const target = await bi.profile(2, ME);
    const { nodes } = buildReuseMetricGraph({
      references: [{ id: metric.id, version: 1, definition: metric.definition }],
      originalProfile: original,
      targetProfile: target,
      columnMap: { 금액: '매출액', 주문상태: '상태' },
    });
    const [{ definition: mapped }] = nodes;
    expect(mapped.where).toEqual([{ column: '상태', only: ['완료'] }]);
    const sql = metricExpression(mapped, target);
    expect(Number((await read(`SELECT ${sql} AS value FROM uploaded_data`, 2))[0].value)).toBe(7);
  });

  it('goes with a copy of its dashboard to another file', async () => {
    const id = await makeDashboard(
      { where: [{ column: '지점', except: ['강남'] }, ...done.where] },
      '완료된 주문만, 지점이 강남인 것은 빼고 매출',
    );
    await addSource(
      12,
      '가게,상태,매출액,날짜\n온라인,완료,7,2026-12-21\n온라인,취소,9,2026-12-22\n강남,완료,1,2026-12-28\n',
    );
    const draft = await reuse.draft(id, ME);
    const { ticket } = await reuse.preview(
      id,
      {
        expectedRevision: draft.expectedRevision,
        sourceId: 12,
        sourceRevision: await revision(12),
        title: '복사본',
        unitConfirmation: 'same-unit',
        columnMap: { 지점: '가게', 주문상태: '상태', 금액: '매출액', 주문일: '날짜' },
      },
      ME,
    );
    const copy = await reuse.save(id, { ticket, requestId: randomUUID() }, ME);
    const copied = (await dashboards.analysis(copy.id, ME, true)).data;
    expect(copied.widgets[0].description).toBe('매출 · 가게가 강남이 아닌 것 · 상태가 완료');
    expect(copied.widgets[2].timeGrain).toBe('week');
    const preview = (await dashboards.preview({ draft: copied }, ME)).data;
    expect(rowsOf({ preview })[0]).toEqual([[7]]);
  });

  describe('on a dashboard', () => {
    const CONDITION = '주문상태가 완료';
    const shownOf = async (id: number) => {
      const { widgets } = (await dashboards.analysis(id, ME, true)).data;
      const links = await db.manager.find(DashboardWidget, { where: { dashboardId: id } });
      const stored = await Promise.all(
        links.map(({ widgetId }) => db.manager.findOneByOrFail(Widget, { id: widgetId })),
      );
      expect(stored.map(({ description }) => description)).toEqual(
        widgets.map(({ description }: any) => description),
      );
      return widgets.map(({ description, condition }: any) => [description, condition]);
    };
    const saveInStudio = async (id: number, description: string) => {
      const { document, sourceRevision } = await studio.get(id, ME);
      const changed = JSON.parse(JSON.stringify(document));
      changed.blocks[0].description = description;
      return studio.save(
        id,
        {
          requestId: randomUUID(),
          expectedRevision: document.revision,
          expectedSourceRevision: sourceRevision,
          document: changed,
        },
        ME,
      );
    };
    const generate = async (id: number, widgets: (now: any[]) => any[], more: object = {}) => {
      const now: any = (await dashboards.analysis(id, ME, true)).data;
      const currentDraft = {
        databaseId: 1,
        title: now.title,
        explanation: now.explanation,
        widgets: now.widgets,
      };
      ai.callLlm.mockResolvedValue(
        JSON.stringify({ ...currentDraft, widgets: widgets(now.widgets) }),
      );
      const asking = new AiDashboardService(
        { callLlm: ai.callLlm, getSchemaContext: async () => ({ schemaText: '' }) } as any,
        connection,
        db.getRepository(Dashboard),
        new SourceAccessService(db),
      );
      const { data } = (await asking.generate(
        { databaseId: 1, dashboardId: id, currentDraft, prompt: '설명을 바꿔 줘', ...more },
        ME,
        undefined,
        0,
      )) as any;
      return data.widgets;
    };

    it('says its condition beside what a person writes in the studio, or clears', async () => {
      const id = await makeDashboard(done, '완료된 주문만 지점별 매출');
      const { document } = await saveInStudio(id, '');
      expect(document.blocks[0].description).toBe(CONDITION);
      await saveInStudio(id, '지난주 보고용');
      const expected = `지난주 보고용 · ${CONDITION}`;
      expect((await shownOf(id))[0]).toEqual([expected, CONDITION]);
      await saveInStudio(id, expected);
      expect((await shownOf(id))[0]).toEqual([expected, CONDITION]);
      const viewed: any = await studio.get(id, ME);
      expect(viewed.document.blocks[0].description).toBe(expected);
      expect(viewed.preview.widgets[0]).toMatchObject({
        description: expected,
        condition: CONDITION,
      });
      const published = sanitizeStudioSnapshot(
        {
          ...viewed.document,
          blocks: viewed.document.blocks.map(b => ({ ...b, description: '' })),
        },
        viewed.preview,
      );
      expect(published.blocks[0]).toMatchObject({ description: CONDITION, condition: CONDITION });
    });

    it('says its condition whatever the model writes, and not that of a metric no longer used', async () => {
      const id = await makeDashboard(done, '완료된 주문만 지점별 매출');
      const plain = await addMetric({ label: '전체 매출' });
      const rewritten = await generate(id, now =>
        now.map(({ condition: _, ...widget }) => ({ ...widget, description: '지점별 매출입니다' })),
      );
      expect(rewritten.map(({ description }) => description)).toEqual(
        Array(3).fill(`지점별 매출입니다 · ${CONDITION}`),
      );
      const [total] = await generate(
        id,
        ([{ title, description }]) => [
          {
            title,
            description,
            type: 'BOARD_NUMERIC',
            sql: 'SELECT SUM("금액") AS value FROM source',
            valueField: 'value',
          },
        ],
        { selectedWidget: 0, selectedMetricId: plain.id },
      );
      expect(total).toMatchObject({ description: '매출' });
      expect(total).not.toHaveProperty('condition');
    });

    it('does not say 취소 is left out when the model counts only 취소', async () => {
      const id = await makeDashboard(notCancelled, '취소 빼고 지점별 매출');
      const sql = `SELECT SUM(CASE WHEN "주문상태" = '취소' THEN "금액" END) AS value FROM source`;
      const [total, ...others] = await generate(id, ([first, ...rest]) => [
        { ...first, title: '취소 매출', sql },
        ...rest,
      ]);
      expect(total).not.toHaveProperty('condition');
      expect(total.description).toBe('매출');
      expect(others[0].condition).toBe('주문상태가 취소가 아닌 것');
    });

    it('drops a false condition that the model adds beside the true one', async () => {
      const id = await makeDashboard(notCancelled, '취소 빼고 지점별 매출');
      await addMetric({ label: '취소 매출', where: [{ column: '주문상태', only: ['취소'] }] });
      const except = '주문상태가 취소가 아닌 것';
      const [total] = await generate(id, now =>
        now.map(one => ({ ...one, description: `매출 · 주문상태가 취소 · ${except}` })),
      );
      expect(total).toMatchObject({ description: `매출 · ${except}`, condition: except });
    });

    it('leaves what a person wrote about a chart of their own when another one is changed', async () => {
      const id = await makeDashboard({}, '매출');
      await addMetric({ label: '완료 매출', ...done });
      const now: any = (await dashboards.analysis(id, ME, true)).data;
      const own = {
        ...now.widgets[0],
        description: `매출 · ${CONDITION}`,
        sql: `SELECT SUM("금액") AS value FROM source WHERE "주문상태" = '완료'`,
      };
      await dashboards.save(
        {
          dashboardId: id,
          expectedRevision: now.revision,
          draft: {
            databaseId: 1,
            title: now.title,
            explanation: '',
            widgets: [own, ...now.widgets.slice(1)],
          },
        },
        ME,
      );
      const changed = await generate(id, ([first, second, ...rest]) => [
        first,
        { ...second, title: '지점' },
        ...rest,
      ]);
      expect(changed[0].description).toBe(`매출 · ${CONDITION}`);
    });

    it('keeps its condition when it is no longer linked to its metric', async () => {
      const id = await makeDashboard(done, '완료된 주문만 지점별 매출');
      await db.manager.update(Dashboard, id, { structuredDefinition: null });
      const { revision: expectedRevision, ...now }: any = (await dashboards.analysis(id, ME, true))
        .data;
      const draft = {
        databaseId: 1,
        title: now.title,
        explanation: now.explanation,
        widgets: now.widgets.map(({ condition: _, ...widget }) => ({
          ...widget,
          description: '',
        })),
      };
      await dashboards.save({ dashboardId: id, expectedRevision, draft }, ME);
      expect(await shownOf(id)).toEqual(Array(3).fill([CONDITION, CONDITION]));
    });
  });

  it('can be limited by a column that may not be added up, which still cannot be counted', async () => {
    await addSource(14, '등급,금액,주문일\n1,10,2026-12-21\n2,20,2026-12-22\n');
    const { connectionConfig } = await db.manager.findOneByOrFail(Database, { id: 14 });
    const fileModel = {
      type: 'lookup',
      grain: 'x',
      quality: {},
      nonAdditiveColumns: ['등급'],
      spec: {
        factSourceId: 1,
        lookupSourceId: 2,
        definition: { factKey: 'x', attributes: [{ alias: '등급' }] },
      },
    };
    await db.manager.update(Database, 14, {
      connectionConfig: JSON.stringify({ ...JSON.parse(connectionConfig), fileModel }),
    });
    const { id } = await addMetric({ where: [{ column: '등급', except: [1] }] }, 14);
    const { draft } = await bi.prepare(
      { sourceId: 14, metricId: id, chart: 'number', title: 't' },
      ME,
    );
    const { data } = await dashboards.preview({ draft }, ME);
    expect(rowsOf({ preview: data })).toEqual([[[20]]]);
    await expect(addMetric({ where: [{ column: '등급', min: 1 }] }, 14)).rejects.toThrow(
      '크기를 비교',
    );
    draft.widgets[0].sql = 'SELECT SUM("등급") AS value FROM source';
    await expect(dashboards.preview({ draft }, ME)).rejects.toThrow('사전의 숫자 속성');
  });

  it('is saved only with values that the file has, and renamed also without them', async () => {
    await addSource(15, '주문상태,금액\n완료,1\n취소,2\n');
    await expect(
      addMetric({ where: [{ column: '주문상태', only: ['환불'] }] }, 15),
    ).rejects.toThrow('«주문상태» 열에 없는 값입니다: «환불»');
    const { id } = await addMetric(done, 15);
    const metric = await db.manager.findOneByOrFail(Metric, { id });
    const where = [{ column: '주문상태', only: ['옛 값'] }];
    await db.manager.update(Metric, id, {
      definition: JSON.stringify({ ...JSON.parse(metric.definition), where }),
    });
    const change = async (changes: object) =>
      bi.changeMetric(
        id,
        {
          ...definition({ label: '새 이름' }),
          ...changes,
          expectedRevision: metricDeletionRevision(
            await db.manager.findOneByOrFail(Metric, { id }),
          ),
        },
        ME,
        0,
      );
    expect((await change({})).definition).toMatchObject({ label: '새 이름', where });
    await expect(change({ where: [{ column: '주문상태', only: ['환불'] }] })).rejects.toThrow(
      '없는 값입니다',
    );
  });

  describe('made in the studio', () => {
    const block = (changes: object, more: object = {}) => ({
      title: '주별',
      kind: 'CHART_LINE',
      presentation: 'visual',
      metric: definition(changes),
      dimension: { column: '주문일' },
      timeGrain: 'week',
      ...more,
    });
    const ask = (prompt: string, semanticProposal: object[], more: object = {}): Promise<any> => {
      ai.callLlm.mockResolvedValueOnce(
        JSON.stringify({ requiredFields: ['금액'], title: '매출', semanticProposal }),
      );
      return studioCreation.propose({ sourceId: 1, prompt, ...more }, ME, undefined, 0);
    };
    const told = () => JSON.parse(ai.callLlm.mock.calls[ai.callLlm.mock.calls.length - 1][1]);

    it('has the same rows, says its condition, and is saved with it', async () => {
      const proposed = await ask('취소 빼고 주별 매출', [block(notCancelled)]);
      expect(rowsOf(proposed)).toEqual([
        [
          ['2026-12-21', 15],
          ['2026-12-28', 120],
        ],
      ]);
      const { document } = await studioCreation.create(
        {
          proposalId: proposed.proposalId,
          expectedSourceRevision: proposed.sourceRevision,
          requestId: randomUUID(),
        },
        ME,
      );
      const loaded = await studio.get(document.dashboardId, ME);
      expect(loaded.document.blocks[0]).toMatchObject({
        description: '매출 · 주문상태가 취소가 아닌 것',
        display: { timeGrain: 'week' },
      });
      expect(rowsOf(loaded)[0]).toEqual([
        ['2026-12-21', 15],
        ['2026-12-28', 120],
      ]);
    });

    it('keeps its condition in a follow-up, without telling the model its value', async () => {
      const parent = await ask('취소 빼고 주별 매출', [block(notCancelled)]);
      const follow = (prompt: string, changes: object) =>
        ask(prompt, [block(changes, { timeGrain: 'month' })], {
          parentProposalId: parent.proposalId,
          targetBlockIndex: 0,
        });
      const where = ({ semanticProposal }: any) => semanticProposal[0].metric.where;
      const kept = await follow('월별로 바꿔 줘', {
        where: [{ column: '주문상태', keep: true }],
      });
      expect(JSON.stringify(told())).not.toContain('취소');
      expect(told().currentProposal.semanticProposal[0].metric.where).toEqual([
        { column: '주문상태', keep: true },
      ]);
      expect(where(kept)).toEqual(notCancelled.where);
      expect(rowsOf(kept)).toEqual([[['2026-12-01', 135]]]);
      expect(where(await follow('월별로 바꿔 줘', {}))).toEqual(notCancelled.where);
      expect(where(await follow('완료만 월별로 바꿔 줘', done))).toEqual(done.where);
      expect(where(await follow('조건을 빼고 월별로 바꿔 줘', { where: [] }))).toBeUndefined();
    });

    it('asks before a saved metric or a formula takes its place, unless the condition is removed', async () => {
      const plain = await addMetric({ label: '전체 매출' });
      const same = await addMetric(notCancelled);
      const parent = await ask('취소 빼고 주별 매출', [block(notCancelled)]);
      const follow = (metric: object) =>
        ask('월별로 바꿔 줘', [{ ...block({}), metric, timeGrain: 'month' }], {
          parentProposalId: parent.proposalId,
          targetBlockIndex: 0,
        });
      const reference = ({ id }: any) => ({ id, definitionVersion: 1 });
      const asked = await follow(reference(plain));
      expect(asked.preview).toBeUndefined();
      expect(asked.clarifications[0].question).toContain('«주문상태가 취소가 아닌 것» 조건');
      const formula = { label: '합', aggregation: 'FORMULA', expression: {} };
      expect((await follow(formula)).clarifications).toHaveLength(1);
      expect(rowsOf(await follow(reference(same)))).toEqual([[['2026-12-01', 135]]]);
      expect(rowsOf(await follow({ ...reference(plain), where: [] }))).toEqual([
        [['2026-12-01', 315]],
      ]);
    });

    it('is made by week from saved metrics alone, as an external AI does', async () => {
      const { id } = await addMetric(notCancelled);
      const { preview } = await studioCreation.previewSpec(
        {
          sourceId: 1,
          title: '주별',
          blocks: [{ ...block({}), metric: { id, definitionVersion: 1 } }],
        },
        ME,
        0,
      );
      expect(preview.widgets[0].condition).toBe('주문상태가 취소가 아닌 것');
      expect(rowsOf({ preview })[0]).toEqual([
        ['2026-12-21', 15],
        ['2026-12-28', 120],
      ]);
    });

    it('names the values of the file when the word is none, and takes one in quotes', async () => {
      const waiting = { where: [{ column: '주문상태', only: ['대기'] }] };
      const asked = await ask('대기 주문만 주별 매출', [block(waiting)]);
      expect(asked.preview).toBeUndefined();
      expect(asked.clarifications).toEqual([
        {
          id: 'missingColumns',
          question: expect.stringMatching(/«주문상태» 열에서 «대기».*"완료"/),
          choices: [],
          affectedBlockIds: [],
        },
      ]);
      const taken = await ask('"완료" 주문만 주별 매출', [block(done)]);
      expect(taken.semanticProposal[0].metric.where).toEqual(done.where);
    });

    it('has no weeks or months on a chart that is not a line', async () => {
      await expect(ask('주별 매출 막대', [block({}, { kind: 'CHART_COLUMN' })])).rejects.toThrow(
        '선 차트에서만',
      );
    });
  });

  describe('whose value is not clear', () => {
    const status = async (id: number, values: string[], branch = '강남') =>
      addSource(
        id,
        `지점,주문상태,금액,주문일\n${values
          .map(value => `${branch},"${value}",1,2026-12-21`)
          .join('\n')}\n`,
      );

    it('asks which of the values that have the word in them is meant', async () => {
      await status(3, ['결제완료', '배송완료', '취소']);
      await answer(done, 3, { saveRequested: true });
      const asked = await propose('완료된 주문만 지점별 매출', 3);
      expect(Object.keys(asked).sort()).toEqual(['conditionChoices', 'proposal']);
      expect(asked.conditionChoices).toEqual([
        {
          id: 'c1',
          column: '주문상태',
          label: '주문상태',
          kind: 'only',
          word: '완료',
          values: ['결제완료', '배송완료', '취소'],
          selected: [],
          measureKeys: ['m'],
        },
      ]);
      const [{ definition: open }] = asked.proposal.measures;
      expect(open.where).toEqual([{ column: '주문상태', only: [] }]);
      open.where[0].only = ['배송완료', '결제완료'];
      const shown = await proposals.preview({ proposal: asked.proposal }, ME, 0);
      expect(rowsOf(shown)[0]).toEqual([[2]]);
      expect(shown.plan.measures[0].condition).toBe('주문상태가 결제완료 또는 배송완료');
      open.where[0].only = ['환불'];
      await expect(proposals.preview({ proposal: asked.proposal }, ME, 0)).rejects.toThrow(
        '«주문상태» 열에 없는 값입니다: «환불»',
      );
    });

    it('asks when one value is the word and another has it in it', async () => {
      await status(4, ['완료', '배송완료']);
      await answer(done, 4);
      const { conditionChoices } = await propose('완료된 주문만 지점별 매출', 4);
      expect(conditionChoices[0]).toMatchObject({
        values: ['배송완료', '완료'],
        selected: ['완료'],
      });
    });

    it('has every spelling of the value chosen', async () => {
      await status(5, ['Done', 'done', '취소']);
      await answer({ where: [{ column: '주문상태', only: ['done'] }] }, 5);
      const { conditionChoices } = await propose('done 주문만 지점별 매출', 5);
      expect(conditionChoices[0]).toMatchObject({
        values: ['Done', 'done', '취소'],
        selected: ['Done', 'done'],
      });
    });

    it('asks about a word that the person did not write', async () => {
      await status(6, ['completed', 'cancelled']);
      await answer({ where: [{ column: '주문상태', only: ['completed'] }] }, 6);
      const { conditionChoices } = await propose('완료된 주문만 지점별 매출', 6);
      expect(conditionChoices[0]).toMatchObject({ word: 'completed', selected: ['completed'] });
    });

    it('takes the numbers and the yes or no that a word means', async () => {
      await addSource(
        13,
        '지점,등급,회원,금액,주문일\n강남,1,true,1,2026-12-21\n강남,10,false,2,2026-12-21\n',
      );
      await answer(
        {
          where: [
            { column: '등급', only: ['10'] },
            { column: '회원', only: ['거짓'] },
          ],
        },
        13,
      );
      const { proposal } = await propose('등급이 10이고 회원이 거짓인 매출', 13);
      expect(proposal.measures[0].definition.where).toEqual([
        { column: '등급', only: [10] },
        { column: '회원', only: [false] },
      ]);
      expect(rowsOf(await proposals.preview({ proposal }, ME, 0))[0]).toEqual([[2]]);
    });

    it('asks for the column when two have the word, unless one is named', async () => {
      await status(9, ['완료', '취소'], '완료');
      await answer(done, 9);
      const { clarification } = await propose('완료된 주문만 매출', 9);
      expect(clarification).toContain('«주문상태», «지점» 열에 있습니다');
      expect(clarification.length).toBeLessThanOrEqual(240);
      await answer(done, 9);
      expect(await propose('주문상태가 완료인 매출', 9)).toHaveProperty('plan');
    });

    it('asks about a word that stands only inside a longer one', async () => {
      await status(16, ['완료', '취소']);
      await answer(done, 16);
      const { conditionChoices } = await propose('미완료 주문만 지점별 매출', 16);
      expect(conditionChoices[0]).toMatchObject({ word: '완료', selected: ['완료'] });
      for (const prompt of ['완료된 주문만 매출', '미완료 말고 완료만 매출', '(완료)인 매출']) {
        await answer(done, 16);
        expect(await propose(prompt, 16)).toHaveProperty('plan');
      }
    });

    it('asks for the column also when two columns of codes have the number', async () => {
      await addSource(17, '창구,상담원,금액\n1,2,10\n2,1,20\n2,3,40\n');
      const { columns } = await bi.profile(17, ME);
      const match = (prompt: string, businessType: string) =>
        matchConditions({
          measures: [{ key: 'm', where: [{ column: '창구', only: ['2'] }] }],
          columns: columns.map((column: any) => ({
            ...column,
            label: column.name,
            ...(column.name === '금액' ? {} : { businessType }),
          })),
          prompt,
          query: (sql, bindings) => connection.queryDuckDB(17, sql, bindings),
        });
      expect((await match('2번만 매출', 'category')).question).toContain('«창구», «상담원» 열에');
      expect((await match('창구가 2번인 매출', 'category')).question).toBeUndefined();
      expect((await match('2번만 매출', 'number')).question).toBeUndefined();
    });

    it('takes only the very value from a column with more than 200', async () => {
      const values = Array.from({ length: 250 }, (_, i) => `상태${i}`);
      await status(10, [...values, '완료 ', '완료된것']);
      await answer(done, 10);
      expect(
        (await propose('완료된 주문만 매출', 10)).proposal.measures[0].definition.where,
      ).toEqual([{ column: '주문상태', only: ['완료 '] }]);
      await answer({ where: [{ column: '주문상태', only: ['반품'] }] }, 10);
      expect((await propose('반품 주문만 매출', 10)).clarification).toMatch(
        /^«주문상태» 열에서 «반품» 값을 찾지 못했습니다/,
      );
    });
  });

  it.each([
    ['a ratio', { aggregation: 'RATIO_SUM', denominatorColumn: '금액', scale: 1, ...done }, '비율'],
    ['a date', { where: [{ column: '주문일', only: ['2026-12-21'] }] }, '주문일'],
    ['text by size', { where: [{ column: '주문상태', min: 1 }] }, '크기를 비교'],
    ['a number as text', { where: [{ column: '금액', only: ['10'] }] }, '형식과 맞지 않습니다'],
    ['a value that ends SQL', { where: [{ column: '주문상태', only: ['a;b'] }] }, '쓸 수 없는 값'],
  ])('is refused on %s, with the reason', async (_, changes, reason) => {
    await expect(addMetric(changes)).rejects.toThrow(reason);
  });

  it('offers the columns and values to choose from, to who can read the file', async () => {
    const asked = (column?: string, who = ME) => proposals.conditionValues('1', column, who, 0);
    expect(await asked()).toEqual({
      columns: ['지점', '주문상태', '고객'].map(name => ({ column: name, label: name })),
    });
    expect(await asked('지점')).toEqual({
      column: '지점',
      label: '지점',
      values: [
        { value: '강남', count: 3 },
        { value: '온라인', count: 3 },
        { value: '부산', count: 1 },
      ],
    });
    await expect(asked('주문일')).rejects.toThrow('조건에 쓸 수 있는 열');
    await expect(asked('없는 열')).rejects.toThrow('조건에 쓸 수 있는 열');
    await expect(asked('지점', STRANGER)).rejects.toBeInstanceOf(ForbiddenException);
    await addSource(
      11,
      `이름\n${Array.from({ length: 60 }, (_, i) => `이름${i}`).join('\n')}\n이름7\n`,
    );
    const many: any = await proposals.conditionValues('11', '이름', ME, 0);
    expect(many.values).toHaveLength(50);
    expect(many.values[0]).toEqual({ value: '이름7', count: 2 });
    expect(many.more).toBe(true);
  });
});
