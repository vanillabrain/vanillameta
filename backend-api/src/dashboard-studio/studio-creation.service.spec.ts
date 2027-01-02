import { applyStudioOperation } from './studio-operations';
import { DashboardRevision } from './entities/dashboard-revision.entity';
import { DuckDBInstance } from '@duckdb/node-api';
import { businessSchemaRevision } from '../bi/semantic-business-basis';
import { User } from '../user/entities/user.entity';
import { EnterpriseMembership } from '../enterprise/entities/enterprise-membership.entity';
import { SourceCatalogEntry } from '../bi/entities/source-catalog-entry.entity';
jest.mock('../ai/ai.service', () => ({ AiService: class {} }));
import { createHash } from 'crypto';
import { DataSource } from 'typeorm';
import { AiDashboardService } from '../ai/ai-dashboard.service';
import { DuckDBService } from '../analysis/duckdb.service';
import { Dashboard } from '../dashboard/entities/dashboard.entity';
import { DashboardShare } from '../dashboard/entities/dashboard_share.entity';
import { DashboardWidget } from '../dashboard/dashboard-widget/entities/dashboard-widget.entity';
import { UserMapping } from '../user/entities/user-mapping.entity';
import { Database } from '../database/entities/database.entity';
import { Dataset } from '../dataset/entities/dataset.entity';
import { Widget } from '../widget/entities/widget.entity';
import { Component } from '../component/entities/component.entity';
import { Metric } from '../metric/entities/metric.entity';
import { StudioState } from './entities/studio-state.entity';
import { StudioRun } from './entities/studio-run.entity';
import { studioDigest } from './studio-legacy';
import { StudioService } from './studio.service';
import { savedRefundDenominator, StudioCreationService } from './studio-creation.service';
import { studioDemoData } from './studio-demo-data';
import { BiService } from '../bi/bi.service';
import { SourceAccessService } from '../ownership/source-access.service';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

describe('T6 semantic creation with real DuckDB and transactional metadata', () => {
  let db: DataSource,
    worker: DuckDBService,
    dashboards: AiDashboardService,
    bi: BiService,
    service: StudioCreationService,
    studio: StudioService,
    root: string,
    marginDigest: string,
    connection: any;
  const llm = { callLlm: jest.fn() };
  const previous = process.env.FILE_UPLOAD_DIR;
  const provider = process.env.AI_PROVIDER;
  const semantics = () => ({
    requiredFields: ['amount', 'channel'],
    title: 'Revenue',
    semanticProposal: [
      {
        title: 'Revenue',
        kind: 'BOARD_NUMERIC',
        metric: {
          label: 'Revenue',
          aggregation: 'SUM',
          column: 'amount',
          unit: 'USD',
          decimalPlaces: 2,
          numberNotation: 'plain',
        },
      },
      {
        title: 'Channels',
        kind: 'CHART_COLUMN',
        metric: {
          label: 'Revenue',
          aggregation: 'SUM',
          column: 'amount',
          unit: 'USD',
          decimalPlaces: 2,
          numberNotation: 'plain',
        },
        dimension: { column: 'channel' },
      },
    ],
  });
  beforeAll(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-t6-'));
    process.env.FILE_UPLOAD_DIR = root;
    process.env.AI_PROVIDER = 'codex';
    worker = new DuckDBService();
    const file = await worker.importFile({
      originalname: 'studio.csv',
      buffer: Buffer.from(
        'channel,amount,refund_amount,paid_orders,refunded_orders,event_time\nSite,300,30,1,1,2026-01-01T00:00:00Z\nMobile,200,0,1,0,2026-01-02T00:00:00Z\n',
      ),
    });
    db = await new DataSource({
      type: 'sqlite',
      database: ':memory:',
      synchronize: true,
      entities: [
        SourceCatalogEntry,
        User,
        EnterpriseMembership,
        Dashboard,
        DashboardRevision,
        DashboardShare,
        DashboardWidget,
        UserMapping,
        Database,
        Dataset,
        Widget,
        Component,
        Metric,
        StudioState,
        StudioRun,
      ],
    }).initialize();
    await db.manager.save(User, {
      id: 7,
      userId: 'studio-owner',
      email: 'studio-owner@example.invalid',
      password: 'not-a-login-credential',
      active: true,
      authVersion: 0,
    });
    await db.manager.save(Database, {
      id: 1,
      ownerId: 7,
      name: 'Source',
      connectionConfig: JSON.stringify({
        client: 'duckdb',
        connection: { filename: 'fixture.duckdb' },
      }),
      engine: 'duckdb',
      type: 'FILE',
    });
    const margin = studioDemoData('margin');
    const marginFile = await worker.importFile({
      originalname: margin.filename,
      buffer: margin.csv,
    });
    marginDigest = createHash('sha256').update(margin.csv).digest('hex');
    await db.manager.save(Database, {
      id: 2,
      ownerId: 7,
      name: 'VM margin demo',
      description: 'studio-sample:vm-margin-v1-' + marginDigest,
      connectionConfig: JSON.stringify({
        client: 'duckdb',
        connection: { filename: 'vm-margin.duckdb' },
        fileVersions: [
          {
            id: path.basename(path.dirname(marginFile.filename)),
            filename: 'vm-margin.duckdb',
            originalname: margin.filename,
            rows: margin.rows,
            uploadedAt: new Date().toISOString(),
            sha256: marginDigest,
          },
        ],
      }),
      engine: 'duckdb',
      type: 'FILE',
      timezone: 'UTC',
    });
    for (const type of ['BOARD_NUMERIC', 'CHART_COLUMN', 'CHART_LINE'])
      await db.manager.save(Component, { type, title: type, option: '{}', useYn: 'Y' });
    // Source 1 keeps its legacy sentinel filename. Each pinned source resolves to the real imported
    // file, and its recorded revision stays fixed, so metadata tampering still exercises the real
    // revision checks instead of being mirrored back by the mock.
    const pinned: Record<number, { file: string; filename: string }> = {
      1: { file: file.filename, filename: 'fixture.duckdb' },
      2: { file: marginFile.filename, filename: 'vm-margin.duckdb' },
    };
    const recordedFilename = async (id: number) =>
      pinned[id]?.filename ??
      JSON.parse((await db.manager.findOneByOrFail(Database, { id })).connectionConfig).connection
        .filename;
    const recordedFile = async (id: number) => pinned[id]?.file ?? (await recordedFilename(id));
    connection = {
      withDuckDBSnapshot: jest.fn((_id, cb) => cb()),
      captureDuckDBSnapshot: jest.fn(async () => ({ run: async cb => cb() })),
      duckDBVersion: jest.fn(async (id: number) =>
        createHash('sha256')
          .update(await recordedFilename(id))
          .digest('hex'),
      ),
      isDuckDB: jest.fn().mockResolvedValue(true),
      queryDuckDB: jest.fn(async (id: number, sql: string, bindings: any[]) =>
        worker.query(await recordedFile(id), sql, bindings),
      ),
    };
    const access = new SourceAccessService(db);
    dashboards = new AiDashboardService({} as any, connection, db.getRepository(Dashboard));
    bi = new BiService(db, access, connection, dashboards);
    studio = new StudioService(db, dashboards, connection, access);
    service = new StudioCreationService(db, bi, llm as any, dashboards, connection, access, studio);
  });
  beforeEach(() => {
    // Each case owns its proposal cache. Limits within a case remain unchanged.
    service = new StudioCreationService(
      db,
      bi,
      llm as any,
      dashboards,
      connection,
      new SourceAccessService(db),
      studio,
    );
    llm.callLlm.mockReset().mockResolvedValue(JSON.stringify(semantics()));
  });
  afterAll(async () => {
    await worker?.onModuleDestroy();
    await db?.destroy();
    fs.rmSync(root, { recursive: true, force: true });
    if (previous === undefined) delete process.env.FILE_UPLOAD_DIR;
    else process.env.FILE_UPLOAD_DIR = previous;
    if (provider === undefined) delete process.env.AI_PROVIDER;
    else process.env.AI_PROVIDER = provider;
  });
  const propose = (extra = {}) =>
    service.propose(
      { sourceId: 1, prompt: 'Show revenue and channels', ...extra },
      7,
      undefined,
      0,
    );
  const save = (p: any, requestId = 'create-' + p.proposalId) =>
    service.create(
      { proposalId: p.proposalId, expectedSourceRevision: p.sourceRevision, requestId },
      7,
    );
  it('passes the connected categorical meaning without private origin IDs or configuration to the model', async () => {
    const profile = service.profile.bind(service);
    const spy = jest.spyOn(service, 'profile').mockImplementation(async (...args) => ({
      ...(await profile(...args)),
      modelInfo: {
        type: 'lookup',
        factKey: 'channel',
        lookupAttributes: ['channel'],
        quality: { unmatchedFactRows: 1 },
        nonAdditiveColumns: [],
        factSourceId: 9999,
        lookupSourceId: 8888,
        filename: '/private/model-origin',
        sql: 'private-sql',
      },
    }));
    try {
      await propose();
      const user = JSON.parse(llm.callLlm.mock.calls[0][1]);
      expect(user.source.modelContext).toEqual({
        grain: 'one output row per original fact row',
        factKey: 'channel',
        lookupAttributes: ['channel'],
        unmatchedFactRows: 1,
        nonAdditiveColumns: [],
      });
      expect(JSON.stringify(user)).not.toMatch(/9999|8888|private-sql|private\/model-origin/);
    } finally {
      spy.mockRestore();
    }
  });
  it('previews and atomically stores real table/summary presentations without altering queries or source', async () => {
    const response = semantics();
    response.semanticProposal.forEach(block => {
      block.metric.label = 'Report aggregate';
    });
    Object.assign(response.semanticProposal[0], { presentation: 'summary' });
    Object.assign(response.semanticProposal[1], { presentation: 'table' });
    llm.callLlm.mockResolvedValueOnce(JSON.stringify(response));
    const proposal = await propose();
    expect(proposal.preview.widgets.map(w => w.presentation)).toEqual(['summary', 'table']);
    expect(proposal.preview.widgets[0].datas[0].value).toBe(500);
    const saved = await save(proposal);
    const loaded = await studio.get(saved.document.dashboardId, 7);
    expect(loaded.document.blocks.map(b => b.display.presentation)).toEqual(['summary', 'table']);
    expect(loaded.preview.widgets.map(w => w.presentation)).toEqual(['summary', 'table']);
    expect(loaded.preview.widgets[0].datas[0].value).toBe(500);
    expect(loaded.preview.widgets[1].datas.map(r => r.value).sort()).toEqual([200, 300]);
    expect(loaded.document.blocks[0].measureRefs).toEqual(loaded.document.blocks[1].measureRefs);
    expect((await save(proposal)).document.dashboardId).toBe(saved.document.dashboardId);
    const basis = {
      blockId: loaded.document.blocks[1].id,
      expectedRevision: loaded.document.revision,
      expectedSourceRevision: loaded.sourceRevision,
    };
    const handoff = await studio.exploreHandoff(saved.document.dashboardId, basis, 7);
    expect(handoff.state.dimensionColumns).toEqual(['channel']);
    expect(handoff.state.measureIds).toEqual([loaded.document.blocks[1].measureRefs[0].id]);
    expect(JSON.stringify(handoff)).not.toMatch(/sql|password|filename|datas/);
    await expect(studio.exploreHandoff(saved.document.dashboardId, basis, 9)).rejects.toMatchObject(
      { status: 403 },
    );
    await expect(
      studio.exploreHandoff(
        saved.document.dashboardId,
        { ...basis, expectedRevision: 'f'.repeat(64) },
        7,
      ),
    ).rejects.toMatchObject({ status: 409 });
    const metric = await db.manager.findOneByOrFail(Metric, { id: handoff.state.measureIds[0] });
    const original = metric.definition;
    await db.manager.update(Metric, metric.id, {
      definition: JSON.stringify({ ...JSON.parse(original), label: 'Same version replacement' }),
    });
    try {
      await expect(
        studio.exploreHandoff(saved.document.dashboardId, basis, 7),
      ).rejects.toMatchObject({ status: 409 });
    } finally {
      await db.manager.update(Metric, metric.id, { definition: original });
    }
  });
  it.each(['table', '<script>'])(
    'rejects unsupported numeric report presentation %s before any write',
    async presentation => {
      const response = semantics();
      Object.assign(response.semanticProposal[0], { presentation });
      const before = await db.manager.count(Dashboard);
      llm.callLlm.mockResolvedValueOnce(JSON.stringify(response));
      await expect(propose()).rejects.toThrow();
      expect(await db.manager.count(Dashboard)).toBe(before);
    },
  );
  it.each(['KRW', 'USD'])(
    'sends pinned Commerce %s context without rewriting the user question',
    async currency => {
      const original = await db.manager.findOneByOrFail(Database, { id: 1 });
      const config = JSON.parse(original.connectionConfig),
        digest = 'a'.repeat(64);
      await db.manager.update(Database, 1, {
        description: `commerce-studio:order-cohort-v1:12:3:${digest}`,
        connectionConfig: JSON.stringify({
          ...config,
          commerceSnapshot: {
            projectId: 12,
            version: 3,
            digest,
            currency,
            timeBasis: 'order-cohort',
          },
          fileVersions: [{ filename: config.connection.filename }],
        }),
      });
      try {
        await propose();
        const [system, user] = llm.callLlm.mock.calls[0],
          payload = JSON.parse(user);
        expect(payload.prompt).toBe('Show revenue and channels');
        expect(payload.source.analysisContext).toEqual({
          currency,
          timezone: 'UTC',
          timeBasis: 'order-cohort',
          dateColumn: 'ordered_at',
          scope: 'all-time',
          grain: 'one row per order',
          revenue: 'successful payments per order',
          refunds: 'recorded refunds per order within this bundle',
        });
        expect(JSON.stringify(payload.source.analysisContext)).not.toMatch(
          /filename|digest|projectId|connection/,
        );
        expect(system).toContain('Do not convert currencies');
        llm.callLlm.mockClear();
        await propose({ prompt: '환불률 보여줘' });
        expect(llm.callLlm).not.toHaveBeenCalled();
        await db.manager.update(Database, 1, {
          connectionConfig: JSON.stringify({
            ...config,
            commerceSnapshot: {
              projectId: 12,
              version: 3,
              digest,
              currency,
              timeBasis: 'order-cohort',
            },
            fileVersions: [{ filename: 'replaced.duckdb' }],
          }),
        });
        await propose();
        expect(JSON.parse(llm.callLlm.mock.calls[0][1]).source.analysisContext).toBeUndefined();
      } finally {
        await db.manager.update(Database, 1, {
          description: original.description,
          connectionConfig: original.connectionConfig,
        });
      }
    },
  );
  it.each([
    ['wrong currency', 'SUM', 'refund_amount', 'USD', 0, undefined, undefined, false],
    ['missing money unit', 'SUM', 'refund_amount', '', 0, undefined, undefined, false],
    ['money as percentage', 'SUM', 'refund_amount', '%', 0, undefined, undefined, false],
    ['fractional won display', 'SUM', 'refund_amount', 'KRW', 2, undefined, undefined, false],
    ['count as money', 'SUM', 'paid_orders', 'KRW', 0, undefined, undefined, false],
    ['row count as money', 'COUNT', '*', 'KRW', 0, undefined, undefined, false],
    ['percentage as count', 'RATIO_SUM', 'refunded_orders', 'count', 2, 'paid_orders', 100, false],
    // Was paid_orders/paid_orders: now a two-column ratio, so the unit (not the self-ratio guard) is what fails.
    ['fraction as percentage', 'RATIO_SUM', 'refunded_orders', '%', 2, 'paid_orders', 1, false],
    ['valid won', 'SUM', 'refund_amount', 'KRW', 0, undefined, undefined, true],
    ['valid count', 'SUM', 'paid_orders', 'count', 0, undefined, undefined, true],
    ['valid percentage', 'RATIO_SUM', 'refunded_orders', '%', 2, 'paid_orders', 100, true],
    // Ratios over the same column were valid here and showed the same value for every group (paid_orders/
    // paid_orders, refund_amount/refund_amount). They are refused now, so the rows below compare two columns.
    // The former "money share" row (refund_amount/refund_amount) moved to the Commerce self-ratio test below:
    // this source has no second money column such as revenue to divide by.
    ['valid fraction', 'RATIO_SUM', 'refunded_orders', '', 3, 'paid_orders', 1, true],
    ['unsupported inverse unit', 'RATIO_SUM', 'paid_orders', 'count', 0, 'refund_amount', 1, false],
    ['money per order', 'RATIO_SUM', 'refund_amount', 'KRW', 0, 'paid_orders', 1, true],
  ])(
    'checks Commerce units before preview: %s',
    async (_label, aggregation, column, unit, decimalPlaces, denominatorColumn, scale, valid) => {
      const original = await db.manager.findOneByOrFail(Database, { id: 1 });
      const config = JSON.parse(original.connectionConfig),
        digest = 'b'.repeat(64);
      await db.manager.update(Database, 1, {
        description: `commerce-studio:order-cohort-v1:12:3:${digest}`,
        connectionConfig: JSON.stringify({
          ...config,
          commerceSnapshot: {
            projectId: 12,
            version: 3,
            digest,
            currency: 'KRW',
            timeBasis: 'order-cohort',
          },
          fileVersions: [{ filename: config.connection.filename }],
        }),
      });
      const preview = jest.spyOn(dashboards, 'preview');
      const counts = await Promise.all(
        [Dashboard, Metric, StudioRun].map(entity => db.manager.count(entity)),
      );
      const metric = {
        label: 'Value',
        aggregation,
        column,
        unit,
        decimalPlaces,
        ...(denominatorColumn ? { denominatorColumn, scale } : {}),
      };
      llm.callLlm.mockResolvedValueOnce(
        JSON.stringify({
          requiredFields:
            column === '*' ? [] : [column, ...(denominatorColumn ? [denominatorColumn] : [])],
          title: 'Units',
          semanticProposal: [{ title: 'Value', kind: 'BOARD_NUMERIC', metric }],
        }),
      );
      try {
        if (valid) {
          const proposal = await propose({ prompt: '지표를 보여 줘' });
          expect(proposal.semanticProposal[0].metric.unit).toBe(unit);
          expect(preview).toHaveBeenCalledTimes(1);
        } else {
          await expect(propose({ prompt: '지표를 보여 줘' })).rejects.toThrow('단위');
          expect(preview).not.toHaveBeenCalled();
        }
        expect(
          await Promise.all([Dashboard, Metric, StudioRun].map(entity => db.manager.count(entity))),
        ).toEqual(counts);
      } finally {
        preview.mockRestore();
        await db.manager.update(Database, 1, {
          description: original.description,
          connectionConfig: original.connectionConfig,
        });
      }
    },
  );
  it.each([
    ['KRW', 'KRW', true],
    ['KRW', 'USD', false],
    ['USD', 'USD', true],
    ['USD', 'KRW', false],
  ])(
    'checks reused Commerce %s metric unit %s without rewriting it',
    async (currency, unit, valid) => {
      const original = await db.manager.findOneByOrFail(Database, { id: 1 });
      const config = JSON.parse(original.connectionConfig),
        digest = 'c'.repeat(64);
      const m = await bi.createMetric(
        {
          sourceId: 1,
          label: 'Pinned refund',
          aggregation: 'SUM',
          column: 'refund_amount',
          unit,
          decimalPlaces: currency === 'KRW' ? 0 : 2,
          numberNotation: 'plain',
        },
        7,
      );
      const before = await db.manager.findOneByOrFail(Metric, { id: m.id });
      await db.manager.update(Database, 1, {
        description: `commerce-studio:order-cohort-v1:12:3:${digest}`,
        connectionConfig: JSON.stringify({
          ...config,
          commerceSnapshot: {
            projectId: 12,
            version: 3,
            digest,
            currency,
            timeBasis: 'order-cohort',
          },
          fileVersions: [{ filename: config.connection.filename }],
        }),
      });
      llm.callLlm.mockResolvedValueOnce(
        JSON.stringify({
          requiredFields: ['refund_amount'],
          title: 'Reuse',
          semanticProposal: [
            {
              title: 'Value',
              kind: 'BOARD_NUMERIC',
              metric: { id: m.id, definitionVersion: m.definitionVersion },
            },
          ],
        }),
      );
      try {
        if (valid) {
          const proposal = await propose({ prompt: '금액 지표', selectedMetricIds: [m.id] });
          expect(proposal.semanticProposal[0].metric.id).toBe(m.id);
          expect(proposal.semanticProposal[0].metric.unit).toBe(unit);
        } else
          await expect(propose({ prompt: '금액 지표', selectedMetricIds: [m.id] })).rejects.toThrow(
            '단위',
          );
        expect((await db.manager.findOneByOrFail(Metric, { id: m.id })).definition).toBe(
          before.definition,
        );
      } finally {
        await db.manager.delete(Metric, m.id);
        await db.manager.update(Database, 1, {
          description: original.description,
          connectionConfig: original.connectionConfig,
        });
      }
    },
  );
  it('rejects a Commerce money share over its own column before preview and writes', async () => {
    const original = await db.manager.findOneByOrFail(Database, { id: 1 });
    const config = JSON.parse(original.connectionConfig),
      digest = 'b'.repeat(64);
    await db.manager.update(Database, 1, {
      description: `commerce-studio:order-cohort-v1:12:3:${digest}`,
      connectionConfig: JSON.stringify({
        ...config,
        commerceSnapshot: {
          projectId: 12,
          version: 3,
          digest,
          currency: 'KRW',
          timeBasis: 'order-cohort',
        },
        fileVersions: [{ filename: config.connection.filename }],
      }),
    });
    const preview = jest.spyOn(dashboards, 'preview');
    llm.callLlm.mockResolvedValueOnce(
      JSON.stringify({
        requiredFields: ['refund_amount'],
        title: 'Share',
        semanticProposal: [
          {
            title: 'Share',
            kind: 'BOARD_NUMERIC',
            metric: {
              label: 'Share',
              aggregation: 'RATIO_SUM',
              column: 'refund_amount',
              denominatorColumn: 'refund_amount',
              scale: 100,
              unit: '%',
              decimalPlaces: 2,
              numberNotation: 'plain',
            },
          },
        ],
      }),
    );
    try {
      await expect(propose({ prompt: '환불액 지표' })).rejects.toThrow('같은 열');
      expect(preview).not.toHaveBeenCalled();
    } finally {
      preview.mockRestore();
      await db.manager.update(Database, 1, {
        description: original.description,
        connectionConfig: original.connectionConfig,
      });
    }
  });
  it('rechecks cached Commerce units and preserves source-version checks before writes', async () => {
    const original = await db.manager.findOneByOrFail(Database, { id: 1 });
    const config = JSON.parse(original.connectionConfig),
      digest = 'd'.repeat(64);
    const pin = currency =>
      db.manager.update(Database, 1, {
        description: `commerce-studio:order-cohort-v1:12:3:${digest}`,
        connectionConfig: JSON.stringify({
          ...config,
          commerceSnapshot: {
            projectId: 12,
            version: 3,
            digest,
            currency,
            timeBasis: 'order-cohort',
          },
          fileVersions: [{ filename: config.connection.filename }],
        }),
      });
    await pin('KRW');
    llm.callLlm.mockResolvedValueOnce(
      JSON.stringify({
        requiredFields: ['refund_amount'],
        title: 'Amount',
        semanticProposal: [
          {
            title: 'Value',
            kind: 'BOARD_NUMERIC',
            metric: {
              label: 'Value',
              aggregation: 'SUM',
              column: 'refund_amount',
              unit: 'KRW',
              decimalPlaces: 0,
            },
          },
        ],
      }),
    );
    try {
      const proposal = await propose({ prompt: '금액 지표' });
      const counts = await Promise.all(
        [Dashboard, Metric, StudioRun].map(entity => db.manager.count(entity)),
      );
      // Internal cache fault injection: create requests never accept client metric definitions.
      const cached = (service as any).proposals.get(proposal.proposalId).value;
      cached.semanticProposal[0].metric.unit = 'USD';
      await expect(save(proposal)).rejects.toThrow('단위');
      cached.semanticProposal[0].metric.unit = 'KRW';
      await pin('USD');
      await expect(save(proposal)).rejects.toThrow(/데이터 소스가 변경|지표 단위/);
      expect(
        await Promise.all([Dashboard, Metric, StudioRun].map(entity => db.manager.count(entity))),
      ).toEqual(counts);
    } finally {
      await db.manager.update(Database, 1, {
        description: original.description,
        connectionConfig: original.connectionConfig,
      });
    }
  });
  it('does not guess Commerce semantics for ordinary files', async () => {
    await propose();
    expect(JSON.parse(llm.callLlm.mock.calls[0][1]).source.analysisContext).toBeUndefined();
  });
  const marginRow = () => db.manager.findOneByOrFail(Database, { id: 2 });
  const marginPatch = (config: any, description?: string) =>
    db.manager.update(Database, 2, {
      ...(description ? { description } : {}),
      connectionConfig: JSON.stringify(config),
    });
  it('sends the pinned VM margin context and accepts USD amounts and the margin percentage', async () => {
    llm.callLlm.mockResolvedValueOnce(
      JSON.stringify({
        requiredFields: ['revenue', 'cost', 'profit', 'company'],
        title: 'Margin',
        semanticProposal: [
          {
            title: 'Revenue',
            kind: 'BOARD_NUMERIC',
            metric: {
              label: 'Revenue',
              aggregation: 'SUM',
              column: 'revenue',
              unit: 'USD',
              decimalPlaces: 2,
            },
          },
          {
            title: 'Margin',
            kind: 'BOARD_NUMERIC',
            metric: {
              label: 'Margin',
              aggregation: 'RATIO_SUM',
              column: 'profit',
              denominatorColumn: 'revenue',
              scale: 100,
              unit: '%',
              decimalPlaces: 2,
            },
          },
        ],
      }),
    );
    const proposal = await propose({ sourceId: 2, prompt: '고객사별 매출과 마진' });
    const [system, user] = llm.callLlm.mock.calls[0],
      payload = JSON.parse(user);
    expect(payload.source.analysisContext).toEqual({
      currency: 'USD',
      timezone: 'UTC',
      timeBasis: 'daily-demo',
      dateColumn: 'day',
      scope: 'all-time',
      grain: 'one row per customer/day',
      amounts:
        'revenue, cost and profit are recorded USD amounts; profit is the fixture profit column, not a stored metric definition',
    });
    expect(JSON.stringify(payload.source.analysisContext)).not.toMatch(
      /filename|sha256|digest|fileVersions|uploadedAt|studio-sample|uploads/,
    );
    expect(system).toContain('not Commerce');
    expect(system).not.toContain('server-verified Commerce snapshot semantics');
    expect(proposal.semanticProposal.map(b => b.metric.unit)).toEqual(['USD', '%']);
    expect(Number(proposal.preview.widgets[0].datas[0].value)).toBeCloseTo(14937.49, 6);
    expect(Number(proposal.preview.widgets[1].datas[0].value)).toBeCloseTo(17.7911416, 6);
  });
  it.each([
    ['wrong currency on an amount sum', 'SUM', 'revenue', 'KRW', 0, undefined, undefined, false],
    ['percentage label on an amount sum', 'SUM', 'profit', '%', 2, undefined, undefined, false],
    ['count label on an amount sum', 'SUM', 'cost', 'count', 2, undefined, undefined, false],
    ['USD amount', 'SUM', 'revenue', 'USD', 2, undefined, undefined, true],
    ['margin percentage', 'RATIO_SUM', 'profit', '%', 2, 'revenue', 100, true],
    ['cost share fraction', 'RATIO_SUM', 'cost', '', 3, 'revenue', 1, true],
  ])(
    'checks VM margin units before preview: %s',
    async (_label, aggregation, column, unit, decimalPlaces, denominatorColumn, scale, valid) => {
      const preview = jest.spyOn(dashboards, 'preview');
      const counts = await Promise.all(
        [Dashboard, Metric, StudioRun].map(entity => db.manager.count(entity)),
      );
      const metric = {
        label: 'Value',
        aggregation,
        column,
        unit,
        decimalPlaces,
        ...(denominatorColumn ? { denominatorColumn, scale } : {}),
      };
      llm.callLlm.mockResolvedValueOnce(
        JSON.stringify({
          requiredFields: [column, ...(denominatorColumn ? [denominatorColumn] : [])],
          title: 'Units',
          semanticProposal: [{ title: 'Value', kind: 'BOARD_NUMERIC', metric }],
        }),
      );
      try {
        if (valid) {
          const proposal = await propose({ sourceId: 2, prompt: '마진 지표' });
          expect(proposal.semanticProposal[0].metric.unit).toBe(unit);
          expect(preview).toHaveBeenCalledTimes(1);
        } else {
          await expect(propose({ sourceId: 2, prompt: '마진 지표' })).rejects.toThrow('단위');
          expect(preview).not.toHaveBeenCalled();
        }
        expect(
          await Promise.all([Dashboard, Metric, StudioRun].map(entity => db.manager.count(entity))),
        ).toEqual(counts);
      } finally {
        preview.mockRestore();
      }
    },
  );
  it.each([
    [
      'a replaced active file version',
      (config: any) => ({
        config: {
          ...config,
          fileVersions: [{ ...config.fileVersions[0], filename: 'replaced.duckdb' }],
        },
      }),
    ],
    [
      'an extra recorded version',
      (config: any) => ({
        config: {
          ...config,
          fileVersions: [
            config.fileVersions[0],
            { ...config.fileVersions[0], filename: 'replaced.duckdb' },
          ],
        },
      }),
    ],
    [
      'a version checksum that no longer matches the fixture',
      (config: any) => ({
        config: {
          ...config,
          fileVersions: [{ ...config.fileVersions[0], sha256: 'e'.repeat(64) }],
        },
      }),
    ],
    [
      'a description tag for another fixture digest',
      (config: any) => ({ config, description: 'studio-sample:vm-margin-v1-' + 'f'.repeat(64) }),
    ],
  ] as Array<[string, (config: any) => { config: any; description?: string }]>)(
    'drops the VM margin contract for %s and never infers units from an ordinary file',
    async (_label, replace) => {
      const original = await marginRow();
      const { config, description } = replace(JSON.parse(original.connectionConfig));
      await marginPatch(config, description);
      llm.callLlm.mockResolvedValueOnce(
        JSON.stringify({
          requiredFields: ['revenue'],
          title: 'Units',
          semanticProposal: [
            {
              title: 'Value',
              kind: 'BOARD_NUMERIC',
              metric: {
                label: 'Value',
                aggregation: 'SUM',
                column: 'revenue',
                unit: 'KRW',
                decimalPlaces: 2,
              },
            },
          ],
        }),
      );
      try {
        const proposal = await propose({ sourceId: 2, prompt: '매출 금액' });
        expect(JSON.parse(llm.callLlm.mock.calls[0][1]).source.analysisContext).toBeUndefined();
        expect(proposal.semanticProposal[0].metric.unit).toBe('KRW');
      } finally {
        await marginPatch(JSON.parse(original.connectionConfig), original.description);
      }
    },
  );
  it('rechecks cached VM margin units before writing', async () => {
    llm.callLlm.mockResolvedValueOnce(
      JSON.stringify({
        requiredFields: ['revenue'],
        title: 'Margin revenue',
        semanticProposal: [
          {
            title: 'Revenue',
            kind: 'BOARD_NUMERIC',
            metric: {
              label: 'Revenue',
              aggregation: 'SUM',
              column: 'revenue',
              unit: 'USD',
              decimalPlaces: 2,
            },
          },
        ],
      }),
    );
    const proposal = await propose({ sourceId: 2, prompt: '매출 금액' });
    const counts = await Promise.all(
      [Dashboard, Metric, StudioRun].map(entity => db.manager.count(entity)),
    );
    // Internal cache fault injection: create requests never accept client metric definitions.
    const cached = (service as any).proposals.get(proposal.proposalId).value;
    cached.semanticProposal[0].metric.unit = 'KRW';
    await expect(save(proposal)).rejects.toThrow('단위');
    expect(
      await Promise.all([Dashboard, Metric, StudioRun].map(entity => db.manager.count(entity))),
    ).toEqual(counts);
    cached.semanticProposal[0].metric.unit = 'USD';
    expect((await save(proposal)).document.blocks[0].measureRefs).toBeDefined();
  });
  it('T15 reads only owned live proposals and restores the exact committed creation journal', async () => {
    const unique = semantics();
    unique.semanticProposal.forEach(b => {
      b.metric.label = 'T15 receipt revenue';
    });
    llm.callLlm.mockResolvedValueOnce(JSON.stringify(unique));
    const p = await propose();
    expect((await service.proposal(p.proposalId, 1, 7)).proposalId).toBe(p.proposalId);
    await expect(service.proposal(p.proposalId, 1, 8)).rejects.toThrow();
    await expect(service.proposal('expired', 1, 7)).rejects.toThrow('만료');
    const request = {
      proposalId: p.proposalId,
      expectedSourceRevision: p.sourceRevision,
      requestId: 't15-receipt',
    };
    expect(await service.receipt(request, 7)).toBeUndefined();
    const first = await service.create(request, 7);
    expect((await service.create(request, 7)).dashboardId).toBe(first.dashboardId);
    expect((await service.receipt(request, 7)).dashboardId).toBe(first.dashboardId);
    await expect(service.receipt({ ...request, proposalId: 'other' }, 7)).rejects.toThrow();
    expect(await service.receipt(request, 8)).toBeUndefined();
    await expect(service.proposal(p.proposalId, 1, 7)).rejects.toThrow('만료');
  });
  it('T15 separates physical file revision from metadata profile revision and rejects stale files before the model', async () => {
    await expect(propose({ expectedFileRevision: '0'.repeat(64) })).rejects.toThrow('원본 파일');
    expect(llm.callLlm).not.toHaveBeenCalled();
    const physical = await connection.duckDBVersion(1);
    const p = await propose({ expectedFileRevision: physical });
    expect(p.sourceRevision).not.toBe(physical);
    expect(p.preview.widgets[0].datas).toEqual([{ value: 500 }]);
  });
  it('T15 expires a real cached proposal without implicitly calling the model again', async () => {
    const p = await propose();
    const clock = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 600001);
    try {
      await expect(service.proposal(p.proposalId, 1, 7)).rejects.toThrow('만료');
    } finally {
      clock.mockRestore();
    }
    expect(llm.callLlm).toHaveBeenCalledTimes(1);
  });
  it('A6 reports definitive missing proposal only after checking for an existing receipt', async () => {
    const before = await db.manager.count(Dashboard);
    const p = await propose();
    const clock = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 600001);
    try {
      await expect(save(p)).rejects.toMatchObject({
        response: { code: 'STUDIO_CREATION_REPROPOSE_REQUIRED' },
      });
    } finally {
      clock.mockRestore();
    }
    expect(await db.manager.count(Dashboard)).toBe(before);
  });
  it('keeps the original question in the permission-scoped cached clarification', async () => {
    const p = await propose({ prompt: '환불률을 알려줘' });
    expect((await service.proposal(p.proposalId, 1, 7)).requestPrompt).toBe('환불률을 알려줘');
    expect(llm.callLlm).not.toHaveBeenCalled();
  });
  it('T15 caches clarification as read-only and refuses saving it before resolving meaning', async () => {
    const p = await propose({ prompt: '환불률 새 대시보드' });
    expect((await service.proposal(p.proposalId, 1, 7)).clarifications[0].id).toBe(
      'refundDenominator',
    );
    await expect(save(p)).rejects.toThrow('업무 의미');
    expect(llm.callLlm).not.toHaveBeenCalled();
  });
  it('returns validated semantics and calculated preview without writing anything', async () => {
    const before = await db.manager.count(Metric);
    const p = await propose();
    expect(p.sourceRevision).toBe((await bi.profile(1, 7)).dataVersion);
    expect(p.preview.widgets[0].datas).toEqual([{ value: 500 }]);
    expect(p.semanticProposal[1].dimension).toEqual({
      column: 'channel',
      type: 'VARCHAR',
      schemaVersion: expect.any(String),
    });
    expect(await db.manager.count(Metric)).toBe(before);
    expect(p.semanticProposal[0].metric.definitionVersion).toBe(1);
  });
  it('clarifies refund denominator before model, metric lookup or preview and refuses saving it', async () => {
    const metrics = jest.spyOn(bi, 'metrics');
    const preview = jest.spyOn(dashboards, 'preview');
    const p = await propose({ prompt: '환불률과 매출을 보여줘' });
    expect(p.clarifications[0].id).toBe('refundDenominator');
    expect(p.preview).toBeUndefined();
    expect(llm.callLlm).not.toHaveBeenCalled();
    expect(metrics).not.toHaveBeenCalled();
    expect(preview).not.toHaveBeenCalled();
    await expect(save(p)).rejects.toThrow();
    metrics.mockRestore();
    preview.mockRestore();
  });
  it.each(['orders', 'amount'])(
    'compiles explicit refund denominator %s from the clarification',
    async answer => {
      llm.callLlm.mockResolvedValue(
        JSON.stringify({
          requiredFields:
            answer === 'orders' ? ['refunded_orders', 'paid_orders'] : ['refund_amount', 'amount'],
          title: 'Refund',
          semanticProposal: [
            {
              title: '환불률',
              kind: 'BOARD_NUMERIC',
              metric: {
                label: '환불률',
                aggregation: 'RATIO_SUM',
                column: answer === 'orders' ? 'refunded_orders' : 'refund_amount',
                denominatorColumn: answer === 'orders' ? 'paid_orders' : 'amount',
                scale: 100,
              },
            },
          ],
        }),
      );
      const p = await propose({
        prompt: '환불률',
        clarificationAnswers: { refundDenominator: answer },
      });
      expect(p.preview.widgets[0].datas[0].value).toBe(answer === 'orders' ? 50 : 6);
    },
  );
  it('creates deduplicated canonical metrics, dashboard, StudioState and replay journal atomically', async () => {
    const p = await propose();
    const n = await db.manager.count(Metric);
    const r = await save(p);
    expect(await db.manager.count(Metric)).toBe(n + 1);
    expect(r.document.blocks[0].measureRefs).toEqual(r.document.blocks[1].measureRefs);
    expect(Object.keys(r.idMap)).toHaveLength(2);
    expect((await studio.get(r.dashboardId, 7)).document).toEqual(r.document);
    expect(await save(p)).toEqual(r);
    await expect(
      service.create(
        {
          proposalId: p.proposalId,
          requestId: 'create-' + p.proposalId,
          expectedSourceRevision: studioDigest('other'),
        },
        7,
      ),
    ).rejects.toThrow();
  });
  it('locks explicitly selected canonical IDs and versions and never rewrites them', async () => {
    const m = await bi.createMetric(
      {
        sourceId: 1,
        label: 'Canonical',
        aggregation: 'SUM',
        column: 'amount',
        unit: 'USD',
        decimalPlaces: 2,
        numberNotation: 'plain',
      },
      7,
    );
    llm.callLlm.mockResolvedValue(
      JSON.stringify({
        requiredFields: ['amount'],
        title: 'Reuse',
        semanticProposal: [
          {
            title: 'Reuse',
            kind: 'BOARD_NUMERIC',
            metric: { id: m.id, definitionVersion: m.definitionVersion },
          },
        ],
      }),
    );
    const p = await propose({ selectedMetricIds: [m.id] });
    expect(p.semanticProposal[0].metric.id).toBe(m.id);
    const n = await db.manager.count(Metric);
    await save(p);
    expect(await db.manager.count(Metric)).toBe(n);
    llm.callLlm.mockResolvedValue(JSON.stringify(semantics()));
    await expect(propose({ selectedMetricIds: [m.id] })).rejects.toThrow();
  });
  it('rolls back new metrics and dashboard when journal insertion fails', async () => {
    const p = await propose();
    const n = await db.manager.count(Metric),
      d = await db.manager.count(Dashboard);
    await db.query(
      "CREATE TRIGGER fail_t6 BEFORE INSERT ON studio_run BEGIN SELECT RAISE(ABORT,'journal unavailable'); END",
    );
    try {
      await expect(save(p)).rejects.toThrow('journal unavailable');
      expect(await db.manager.count(Metric)).toBe(n);
      expect(await db.manager.count(Dashboard)).toBe(d);
    } finally {
      await db.query('DROP TRIGGER fail_t6');
    }
  });
  it('source swaps and cross actor proposals cannot create rows', async () => {
    const p = await propose();
    connection.duckDBVersion.mockResolvedValueOnce(studioDigest('changed'));
    await expect(save(p)).rejects.toThrow();
    await expect(
      service.create(
        {
          requestId: 'foreign',
          proposalId: p.proposalId,
          expectedSourceRevision: p.sourceRevision,
        },
        8,
      ),
    ).rejects.toThrow();
  });
  it('rejects stale canonical metric definitions at save', async () => {
    const m = await bi.createMetric(
      {
        sourceId: 1,
        label: 'Stale',
        aggregation: 'SUM',
        column: 'amount',
        unit: '',
        decimalPlaces: 0,
        numberNotation: 'plain',
      },
      7,
    );
    llm.callLlm.mockResolvedValue(
      JSON.stringify({
        requiredFields: ['amount'],
        title: 'Stale',
        semanticProposal: [
          { title: 'Stale', kind: 'BOARD_NUMERIC', metric: { id: m.id, definitionVersion: 1 } },
        ],
      }),
    );
    const p = await propose({ selectedMetricIds: [m.id] });
    await db.manager.update(Metric, m.id, {
      definition: JSON.stringify({ ...m.definition, definitionVersion: 2 }),
    });
    await expect(save(p)).rejects.toThrow();
  });
  it.each([
    { sql: 'SELECT 1' },
    { semanticProposal: [] },
    {
      semanticProposal: [
        { title: 'X', kind: 'HTML', metric: { aggregation: 'SUM', column: 'amount' } },
      ],
    },
    {
      semanticProposal: [
        { title: 'X', kind: 'BOARD_NUMERIC', metric: { aggregation: 'SUM', column: 'missing' } },
      ],
    },
    {
      semanticProposal: [
        {
          title: 'X',
          kind: 'CHART_LINE',
          metric: { aggregation: 'SUM', column: 'amount' },
          dimension: { column: 'channel' },
        },
      ],
    },
  ])('rejects unsafe or unsupported model output %j', async patch => {
    llm.callLlm.mockResolvedValue(JSON.stringify({ ...semantics(), ...patch }));
    await expect(propose()).rejects.toThrow();
  });
  it('expires actor-bound immutable proposals', async () => {
    const p = await propose();
    p.semanticProposal[0].metric.column = 'refund_amount';
    const r = await save(p);
    expect((await studio.get(r.dashboardId, 7)).preview.widgets[0].datas).toEqual([{ value: 500 }]);
    const q = await propose();
    const now = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 601000);
    try {
      await expect(save(q)).rejects.toThrow();
    } finally {
      now.mockRestore();
    }
  });
  it('cancels before inference and never retains a proposal cancelled during inference', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      (service.propose as any)({ sourceId: 1, prompt: 'revenue' }, 7, controller.signal),
    ).rejects.toThrow();
    expect(llm.callLlm).not.toHaveBeenCalled();
    const count = (service as any).proposals.size;
    const pending = new AbortController();
    llm.callLlm.mockImplementation(async (_s, _u, _j, signal) => {
      expect(signal).toBeInstanceOf(AbortSignal);
      pending.abort();
      return JSON.stringify(semantics());
    });
    await expect(
      service.propose({ sourceId: 1, prompt: 'revenue' }, 7, pending.signal, 0),
    ).rejects.toThrow();
    expect((service as any).proposals.size).toBe(count);
  });
  it('answers a client stop during inference as a cancellation, not a logged 503', async () => {
    const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const stop = new AbortController();
    llm.callLlm.mockImplementationOnce(async () => {
      stop.abort();
      throw new Error('LLM_REQUEST_ABORTED');
    });
    const error: any = await service
      .propose({ sourceId: 1, prompt: 'Show revenue and channels' }, 7, stop.signal, 0)
      .catch(e => e);
    expect(error.getStatus()).toBe(400);
    expect(error.message).toBe('AI 요청을 취소했습니다.');
    expect(log).not.toHaveBeenCalled();
    log.mockRestore();
  });
  it('still answers a real inference failure with a logged 503 when nobody stopped the request', async () => {
    const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    llm.callLlm.mockRejectedValueOnce(new Error('provider unavailable'));
    const error: any = await service
      .propose(
        { sourceId: 1, prompt: 'Show revenue and channels' },
        7,
        new AbortController().signal,
        0,
      )
      .catch(e => e);
    expect(error.getStatus()).toBe(503);
    expect(log.mock.calls).toEqual([['AI call failed: Error']]);
    log.mockRestore();
  });
  it('serializes concurrent same-request saves and replays after ephemeral proposal expiry', async () => {
    const p = await propose();
    const before = await db.manager.count(Dashboard);
    const [a, b] = await Promise.all([save(p), save(p)]);
    expect(a).toEqual(b);
    expect(await db.manager.count(Dashboard)).toBe(before + 1);
    const now = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 601000);
    try {
      expect(await save(p)).toEqual(a);
    } finally {
      now.mockRestore();
    }
  });
  it('refuses contradictory refund denominator semantics', async () => {
    llm.callLlm.mockResolvedValue(
      JSON.stringify({
        requiredFields: ['refund_amount', 'amount'],
        title: 'Refund',
        semanticProposal: [
          {
            title: 'Refund rate',
            kind: 'BOARD_NUMERIC',
            metric: {
              label: 'Refund rate',
              aggregation: 'RATIO_SUM',
              column: 'refund_amount',
              denominatorColumn: 'amount',
              scale: 100,
            },
          },
        ],
      }),
    );
    await expect(
      propose({ prompt: 'refund rate', clarificationAnswers: { refundDenominator: 'orders' } }),
    ).rejects.toThrow();
  });
  it('does not create new metrics at invented definition versions', async () => {
    const data = semantics();
    (data.semanticProposal[0].metric as any).definitionVersion = 9;
    llm.callLlm.mockResolvedValue(JSON.stringify(data));
    await expect(propose()).rejects.toThrow();
  });

  it('UC055 completes real creation SQL before the source/metric persistence fences', async () => {
    const p = await propose();
    const query = connection.queryDuckDB.getMockImplementation();
    let calls = 0;
    connection.queryDuckDB.mockImplementation(async (...args) => {
      expect(db.createQueryRunner().isTransactionActive).toBe(false);
      calls++;
      return query(...args);
    });
    try {
      await save(p);
      expect(calls).toBeGreaterThan(0);
    } finally {
      connection.queryDuckDB.mockImplementation(query);
    }
  });
  it('detects a source swap during the save preview and rolls back every created row', async () => {
    const p = await propose();
    const before = await db.manager.count(Dashboard);
    const original = dashboards.prepareSave.bind(dashboards);
    const spy = jest.spyOn(dashboards, 'prepareSave').mockImplementation(async (...args) => {
      const prepared = await original(...args);
      return {
        ...prepared,
        persist: async (...values) => {
          const result = await prepared.persist(...values);
          await db.manager.update(Database, 1, {
            connectionConfig: JSON.stringify({
              client: 'duckdb',
              connection: { filename: 'swapped.duckdb' },
            }),
          });
          return result;
        },
      };
    });
    try {
      await expect(save(p)).rejects.toMatchObject({ status: 409 });
      expect(await db.manager.count(Dashboard)).toBe(before);
    } finally {
      spy.mockRestore();
      await db.manager.update(Database, 1, {
        connectionConfig: JSON.stringify({
          client: 'duckdb',
          connection: { filename: 'fixture.duckdb' },
        }),
      });
    }
  });
  it.each(['AVG', 'SUM'])(
    'rejects refund-rate %s bypass while retaining legitimate refund amount SUM',
    async aggregation => {
      llm.callLlm.mockResolvedValue(
        JSON.stringify({
          requiredFields: ['refund_amount'],
          title: 'Refund',
          semanticProposal: [
            {
              title: '환불률',
              kind: 'BOARD_NUMERIC',
              metric: { label: '환불률', aggregation, column: 'refund_amount', unit: '%' },
            },
          ],
        }),
      );
      await expect(
        propose({
          prompt: '매출과 환불액 및 환불률',
          clarificationAnswers: { refundDenominator: 'amount' },
        }),
      ).rejects.toMatchObject({ status: 400 });
    },
  );
  it('releases a consumed proposal only after commit and replays from the durable journal', async () => {
    const before = (service as any).proposals.size;
    const p = await propose();
    expect((service as any).proposals.size).toBe(before + 1);
    const result = await save(p);
    expect((service as any).proposals.size).toBe(before);
    expect(await save(p)).toEqual(result);
  });
  it.each([100, 1])(
    'previews all four actual commerce columns with confirmed amount denominator and percentage scale %s',
    async scale => {
      const files = Object.fromEntries(
        ['orders', 'payments', 'refunds', 'customers'].map(key => {
          const destination = path.join(root, 'four-kpi-' + scale + '-' + key + '.csv');
          fs.copyFileSync(path.join(__dirname, '../commerce/samples', key + '.csv'), destination);
          return [key, destination];
        }),
      );
      const imported = await worker.importCommerce({ files: files as any, analytical: true });
      const sourceId = 100 + scale;
      await db.manager.save(Database, {
        id: sourceId,
        ownerId: 7,
        name: 'Commerce 37 order cohort',
        engine: 'duckdb',
        type: 'FILE',
        connectionConfig: JSON.stringify({
          client: 'duckdb',
          connection: { filename: imported.filename },
        }),
      });
      const oldQuery = connection.queryDuckDB.getMockImplementation();
      const oldVersion = connection.duckDBVersion.getMockImplementation();
      connection.queryDuckDB.mockImplementation((id, sql, bindings) =>
        id === sourceId
          ? worker.query(imported.filename, sql, bindings)
          : oldQuery(id, sql, bindings),
      );
      connection.duckDBVersion.mockImplementation(id =>
        id === sourceId
          ? Promise.resolve(createHash('sha256').update(imported.filename).digest('hex'))
          : oldVersion(id),
      );
      llm.callLlm.mockResolvedValue(
        JSON.stringify({
          requiredFields: ['revenue', 'refund_amount', 'net_amount'],
          title: '매출·환불',
          semanticProposal: [
            ...[
              ['매출', 'revenue'],
              ['환불액', 'refund_amount'],
              ['순수취액', 'net_amount'],
            ].map(([title, column]) => ({
              title,
              kind: 'BOARD_NUMERIC',
              metric: { label: title, aggregation: 'SUM', column, unit: 'USD' },
            })),
            {
              title: '환불률',
              kind: 'BOARD_NUMERIC',
              metric: {
                label: '환불률',
                aggregation: 'RATIO_SUM',
                column: 'refund_amount',
                denominatorColumn: 'revenue',
                scale,
                unit: '%',
              },
            },
          ],
        }),
      );
      try {
        const p = await service.propose(
          {
            sourceId,
            prompt: '총 매출, 환불액, 순수취액, 환불률 KPI 4개',
            clarificationAnswers: { refundDenominator: 'amount' },
          },
          7,
          undefined,
          0,
        );
        expect(p.preview.widgets.map(w => Number(w.datas[0].value))).toEqual([
          20994.61,
          4457.6,
          16537.01,
          expect.any(Number),
        ]);
        expect(p.preview.widgets[3].datas[0].value).toBeCloseTo((4457.6 / 20994.61) * 100, 10);
        expect(p.semanticProposal[3].metric.scale).toBe(100);
      } finally {
        connection.queryDuckDB.mockImplementation(oldQuery);
        connection.duckDBVersion.mockImplementation(oldVersion);
      }
    },
  );
  it.each([
    '존재하지 않는 revenue 매출 총합과 환불액을 계산해줘. 없는 열을 추측하지 마.',
    'Calculate the missing gross_profit column; do not substitute a different metric.',
    'Sum column: nonexistent_field',
    'Sum `nonexistent_field`',
  ])(
    'clarifies explicit missing raw fields without querying substitute metrics: %s',
    async prompt => {
      const preview = jest.spyOn(dashboards, 'preview');
      try {
        const p = await propose({ prompt });
        expect(p.clarifications).toEqual([
          { id: 'missingColumns', question: expect.any(String), choices: [], affectedBlockIds: [] },
        ]);
        expect(p.preview).toBeUndefined();
        expect(p.semanticProposal).toEqual([]);
        expect(llm.callLlm).not.toHaveBeenCalled();
        expect(preview).not.toHaveBeenCalled();
        await expect(save(p)).rejects.toMatchObject({
          status: 400,
          message: '업무 의미와 필수 열을 확인한 뒤 다시 제안해 주세요.',
        });
      } finally {
        preview.mockRestore();
      }
    },
  );
  // Requests the contract cannot express yet are refused before the model. The regex is literal, so a label
  // or column that contains one of these words (for example a column named 월별) is refused too.
  it.each([
    '가장 많이 팔린 카테고리 상위 3개와 전체 대비 비중을 보여줘',
    '월별 매출 추이를 보여줘',
    '제품별 매출 상위 5개 막대 차트',
    '카테고리별 매출 점유율을 보여줘',
    'top 5 categories by revenue',
    '분기별 주문 수를 보여줘',
  ])(
    'refuses a request the contract cannot express before the model, metric lookup or preview: %s',
    async prompt => {
      const preview = jest.spyOn(dashboards, 'preview');
      try {
        const p = await propose({ prompt });
        expect(p.clarifications).toEqual([
          {
            id: 'unsupportedRequest',
            question: expect.any(String),
            choices: [],
            affectedBlockIds: [],
          },
        ]);
        expect(p.semanticProposal).toEqual([]);
        expect(p.preview).toBeUndefined();
        expect(llm.callLlm).not.toHaveBeenCalled();
        expect(preview).not.toHaveBeenCalled();
        await expect(save(p)).rejects.toMatchObject({
          status: 400,
          message: '업무 의미와 필수 열을 확인한 뒤 다시 제안해 주세요.',
        });
      } finally {
        preview.mockRestore();
      }
    },
  );
  it.each(['카테고리별 매출 합계를 보여줘', '일별 매출 추이'])(
    'still asks the model for an ordinary request: %s',
    async prompt => {
      const p = await propose({ prompt });
      expect(llm.callLlm).toHaveBeenCalledTimes(1);
      expect(p.clarifications).toBeUndefined();
      expect(p.preview).toBeDefined();
    },
  );
  describe('DAILY date guidance and model response boundaries', () => {
    const withDateSource = async (
      nativeType: 'DATE' | 'TIMESTAMP' | 'VARCHAR',
      declaration: 'date' | 'category' | undefined,
      check: (sourceId: number) => Promise<void>,
      csv = 'event_day,amount\n2026-01-01,100\n2026-01-01,200\n2026-01-02,50\n',
    ) => {
      const sourceId = 91;
      const imported = await worker.importFile({
        originalname: 'ordinary-daily.csv',
        buffer: Buffer.from(csv),
      });
      const native = await DuckDBInstance.create(imported.filename);
      const connection = await native.connect();
      try {
        await connection.run(`ALTER TABLE uploaded_data ALTER COLUMN event_day TYPE ${nativeType}`);
      } finally {
        connection.closeSync();
        native.closeSync();
      }
      await db.manager.save(Database, {
        id: sourceId,
        ownerId: 7,
        name: 'Ordinary daily source',
        engine: 'duckdb',
        type: 'FILE',
        connectionConfig: JSON.stringify({
          client: 'duckdb',
          connection: { filename: imported.filename },
        }),
      });
      try {
        if (declaration) {
          const profile = await service.profile(sourceId, 7);
          await db.manager.save(SourceCatalogEntry, {
            sourceId,
            version: 1,
            actorId: 7,
            sourceRevision: profile.dataVersion,
            schemaRevision: businessSchemaRevision(profile),
            metadata: JSON.stringify({
              label: 'Ordinary daily source',
              description: '',
              columns: profile.columns.map(column => ({
                column: column.name,
                label: column.name,
                description: '',
                unit: '',
                classification: '',
                businessType: column.name === 'event_day' ? declaration : 'number',
                dateFormat:
                  column.name === 'event_day' && declaration === 'date'
                    ? nativeType === 'VARCHAR'
                      ? 'YYYY-MM-DD'
                      : 'native'
                    : '',
              })),
            }),
          });
        }
        await check(sourceId);
      } finally {
        await db.manager.delete(SourceCatalogEntry, { sourceId });
        await db.manager.delete(Database, { id: sourceId });
      }
    };
    const dailyResponse = () => ({
      requiredFields: ['event_day', 'amount'],
      title: 'Daily sales',
      semanticProposal: [
        {
          title: 'Daily sales',
          kind: 'CHART_LINE',
          presentation: 'visual',
          metric: { label: 'Sales', aggregation: 'SUM', column: 'amount' },
          dimension: { column: 'event_day' },
        },
      ],
    });
    it.each([
      ['DATE', undefined, true],
      ['VARCHAR', 'date', true],
      ['TIMESTAMP', undefined, false],
      ['VARCHAR', undefined, false],
      ['DATE', 'category', false],
    ] as const)(
      'notice recommends daily only with a usable date basis: %s / %s',
      async (nativeType, declaration, canRecommendDaily) => {
        await withDateSource(nativeType, declaration, async sourceId => {
          const preview = jest.spyOn(dashboards, 'preview');
          const before = await Promise.all([
            db.manager.count(Metric),
            db.manager.count(Dashboard),
            db.manager.count(StudioState),
            db.manager.count(StudioRun),
          ]);
          try {
            const proposal = await propose({ sourceId, prompt: '월별 매출 추이를 보여줘' });
            expect(proposal.clarifications).toEqual([
              expect.objectContaining({ id: 'unsupportedRequest' }),
            ]);
            expect(proposal.semanticProposal).toEqual([]);
            expect(proposal.preview).toBeUndefined();
            expect(llm.callLlm).not.toHaveBeenCalled();
            expect(preview).not.toHaveBeenCalled();
            expect(
              await Promise.all([
                db.manager.count(Metric),
                db.manager.count(Dashboard),
                db.manager.count(StudioState),
                db.manager.count(StudioRun),
              ]),
            ).toEqual(before);
            const notice = proposal.clarifications[0].question;
            if (canRecommendDaily) expect(notice).toMatch(/일\s*(?:단위|별)\s*추이/);
            else {
              expect(notice).not.toMatch(/(?:나|또는|혹은)\s*일\s*(?:단위|별)\s*추이/);
              expect(notice).toMatch(/날짜/);
              expect(notice).toMatch(/업무/);
              expect(notice).toMatch(/형식/);
            }
          } finally {
            preview.mockRestore();
          }
        });
      },
    );
    it('server rejects a mocked CHART_LINE over real VARCHAR before preview or writes', async () => {
      await withDateSource('VARCHAR', undefined, async sourceId => {
        const preview = jest.spyOn(dashboards, 'preview');
        const before = await Promise.all([db.manager.count(Metric), db.manager.count(Dashboard)]);
        llm.callLlm.mockResolvedValueOnce(JSON.stringify(dailyResponse()));
        try {
          await expect(
            propose({ sourceId, prompt: 'event_day별 amount 매출 추이' }),
          ).rejects.toMatchObject({
            status: 400,
            message: '분류 열의 타입을 확인해 주세요.',
          });
          expect(llm.callLlm).toHaveBeenCalledTimes(1);
          expect(JSON.parse(llm.callLlm.mock.calls[0][1]).source.columns[0]).toMatchObject({
            name: 'event_day',
            type: 'VARCHAR',
            temporal: false,
          });
          expect(preview).not.toHaveBeenCalled();
          expect(
            await Promise.all([db.manager.count(Metric), db.manager.count(Dashboard)]),
          ).toEqual(before);
        } finally {
          preview.mockRestore();
        }
      });
    });
    it('CALC rejects same native DATE distinct count even with a declared native date projection', async () => {
      // The helper already keeps VARCHAR at YYYY-MM-DD and uses native for DATE/TIMESTAMP.
      await withDateSource('DATE', 'date', async sourceId => {
        llm.callLlm.mockResolvedValueOnce(
          JSON.stringify({
            requiredFields: ['event_day'],
            title: 'Same date distinct count',
            semanticProposal: [
              {
                title: 'Same date distinct count',
                kind: 'CHART_LINE',
                presentation: 'visual',
                metric: {
                  label: 'Distinct dates',
                  aggregation: 'COUNT_DISTINCT',
                  column: 'event_day',
                },
                dimension: { column: 'event_day' },
              },
            ],
          }),
        );
        const preview = jest.spyOn(dashboards, 'preview');
        const before = await Promise.all([db.manager.count(Metric), db.manager.count(Dashboard)]);
        try {
          await expect(
            propose({ sourceId, prompt: 'event_day 날짜별 event_day 고유 날짜 개수를 보여줘' }),
          ).rejects.toMatchObject({ status: 400 });
          expect(llm.callLlm).toHaveBeenCalledTimes(1);
          const user = JSON.parse(llm.callLlm.mock.calls[0][1]);
          expect(user.source.columns.find(column => column.name === 'event_day')).toMatchObject({
            type: 'DATE',
            businessType: 'date',
            dateFormat: 'native',
            temporal: true,
          });
          expect(preview).not.toHaveBeenCalled();
          expect(
            await Promise.all([db.manager.count(Metric), db.manager.count(Dashboard)]),
          ).toEqual(before);
        } finally {
          preview.mockRestore();
        }
      });
    });
    it('CALC counts distinct raw timestamp instants within each declared native date group', async () => {
      await withDateSource(
        'TIMESTAMP',
        'date',
        async sourceId => {
          llm.callLlm.mockResolvedValueOnce(
            JSON.stringify({
              requiredFields: ['event_day'],
              title: 'Daily distinct instants',
              semanticProposal: [
                {
                  title: 'Daily distinct instants',
                  kind: 'CHART_LINE',
                  presentation: 'visual',
                  metric: {
                    label: 'Distinct instants',
                    aggregation: 'COUNT_DISTINCT',
                    column: 'event_day',
                  },
                  dimension: { column: 'event_day' },
                },
              ],
            }),
          );
          const proposal = await propose({
            sourceId,
            prompt: 'event_day 날짜별 고유 시각 개수를 보여줘',
          });
          expect(proposal.clarifications).toBeUndefined();
          expect(proposal.preview.widgets[0].datas).toEqual([
            { dimension: '2026-01-01', value: 2 },
            { dimension: '2026-01-02', value: 1 },
          ]);
        },
        'event_day,amount\n2026-01-01T09:00:00,100\n2026-01-01T11:00:00,200\n2026-01-01T11:00:00,200\n2026-01-02T09:00:00,50\n',
      );
    });
    it.each([
      ['RATIO_SUM', { denominatorColumn: 'paid_orders', scale: 1 }, [50, 150]],
      ['SUM', {}, [200, 300]],
    ] as const)(
      'CALC accepts %s grouped by its numerator amount with exact aggregates',
      async (aggregation, extra, values) => {
        await withDateSource(
          'DATE',
          undefined,
          async sourceId => {
            llm.callLlm.mockResolvedValueOnce(
              JSON.stringify({
                requiredFields:
                  aggregation === 'RATIO_SUM' ? ['amount', 'paid_orders'] : ['amount'],
                title: 'Amount groups',
                semanticProposal: [
                  {
                    title: 'Amount groups',
                    kind: 'CHART_BAR',
                    presentation: 'visual',
                    metric: { label: 'Amount aggregate', aggregation, column: 'amount', ...extra },
                    dimension: { column: 'amount' },
                  },
                ],
              }),
            );
            const before = await Promise.all([
              db.manager.count(Metric),
              db.manager.count(Dashboard),
            ]);
            const proposal = await propose({ sourceId, prompt: 'amount별 집계값을 보여줘' });
            expect(proposal.clarifications).toBeUndefined();
            expect(proposal.preview.widgets[0].datas).toEqual([
              { dimension: 300, value: values[1] },
              { dimension: 100, value: values[0] },
            ]);
            expect(
              await Promise.all([db.manager.count(Metric), db.manager.count(Dashboard)]),
            ).toEqual(before);
          },
          'event_day,amount,paid_orders\n2026-01-01,100,1\n2026-01-01,100,3\n2026-01-02,300,2\n',
        );
      },
    );
    it.each(['일별 매출 추이', '`event_day`별 `amount` 합계를 선 차트로 보여줘'])(
      'DATE daily numeric oracle executes model-shaped line semantics: %s',
      async prompt => {
        await withDateSource('DATE', undefined, async sourceId => {
          llm.callLlm.mockResolvedValueOnce(JSON.stringify(dailyResponse()));
          const before = await Promise.all([db.manager.count(Metric), db.manager.count(Dashboard)]);
          const proposal = await propose({ sourceId, prompt });
          expect(llm.callLlm).toHaveBeenCalledTimes(1);
          expect(proposal.clarifications).toBeUndefined();
          expect(proposal.semanticProposal).toEqual([
            expect.objectContaining({
              kind: 'CHART_LINE',
              metric: expect.objectContaining({ aggregation: 'SUM', column: 'amount' }),
              dimension: expect.objectContaining({ column: 'event_day', type: 'DATE' }),
            }),
          ]);
          expect(proposal.preview.widgets[0].datas).toEqual([
            { dimension: '2026-01-01', value: 300 },
            { dimension: '2026-01-02', value: 50 },
          ]);
          expect(JSON.parse(llm.callLlm.mock.calls[0][1]).source.columns[0]).toMatchObject({
            name: 'event_day',
            type: 'DATE',
            temporal: true,
          });
          expect(
            await Promise.all([db.manager.count(Metric), db.manager.count(Dashboard)]),
          ).toEqual(before);
        });
      },
    );
  });
  // Negative boundaries of the pre-model gate: each prompt below names a span, a column or a quoted label
  // that merely contains a gated word, so it must still reach the model. Synonyms (월간, 주간, 점유 등 다른 표현)
  // are intentionally not covered by the gate yet, so no positive spec pins them.
  it.each([
    '가장 최근 3개월 매출을 channel별로 보여줘',
    'monthly_revenue 대신 amount 합계를 channel별로 보여줘',
    '"월별 매출" 이름은 쓰지 말고 channel별 amount 합계를 보여줘',
    "'전체 대비 비중' 문구를 빼고 channel별 amount 합계를 보여줘",
    '`전체 대비 비중` 열은 쓰지 말고 channel별 amount 합계를 보여줘',
  ])('does not gate a new request that only mentions a boundary term: %s', async prompt => {
    const p = await propose({ prompt });
    expect(llm.callLlm).toHaveBeenCalledTimes(1);
    expect(p.clarifications).toBeUndefined();
    expect(p.preview).toBeDefined();
  });
  it('still gates an English grain word that stands alone (not inside an identifier)', async () => {
    const p = await propose({ prompt: 'monthly 추이를 보여줘' });
    expect(p.clarifications[0].id).toBe('unsupportedRequest');
    expect(llm.callLlm).not.toHaveBeenCalled();
  });
  it('lets a refund rate with an explicit denominator reach the model', async () => {
    llm.callLlm.mockResolvedValue(
      JSON.stringify({
        requiredFields: ['refunded_orders', 'paid_orders'],
        title: 'Refund',
        semanticProposal: [
          {
            title: '환불률',
            kind: 'BOARD_NUMERIC',
            metric: {
              label: '환불률',
              aggregation: 'RATIO_SUM',
              column: 'refunded_orders',
              denominatorColumn: 'paid_orders',
              scale: 100,
            },
          },
        ],
      }),
    );
    const p = await propose({
      prompt: '환불률을 알려줘',
      clarificationAnswers: { refundDenominator: 'orders' },
    });
    expect(llm.callLlm).toHaveBeenCalledTimes(1);
    expect(p.clarifications).toBeUndefined();
    expect(p.preview).toBeDefined();
  });
  it('rejects a new ratio over its own column before preview, so every group never shows the same value', async () => {
    llm.callLlm.mockResolvedValueOnce(
      JSON.stringify({
        requiredFields: ['amount'],
        title: '금액 비율',
        semanticProposal: [
          {
            title: '금액 비율',
            kind: 'BOARD_NUMERIC',
            metric: {
              label: '금액 비율',
              aggregation: 'RATIO_SUM',
              column: 'amount',
              denominatorColumn: 'amount',
              scale: 100,
              unit: '%',
              decimalPlaces: 2,
              numberNotation: 'plain',
            },
          },
        ],
      }),
    );
    const preview = jest.spyOn(dashboards, 'preview');
    try {
      await expect(propose({ prompt: '금액 비율을 보여 줘' })).rejects.toThrow('같은 열');
      expect(preview).not.toHaveBeenCalled();
    } finally {
      preview.mockRestore();
    }
  });
  it.each([['COUNT_DISTINCT', { aggregation: 'COUNT_DISTINCT', column: 'channel' }, 'channel']])(
    'CALC rejects a new raw %s measure grouped by its unchanged column before preview',
    async (_label, metric, dimension) => {
      llm.callLlm.mockResolvedValueOnce(
        JSON.stringify({
          requiredFields: [metric.column],
          title: '자기 그룹',
          semanticProposal: [
            {
              title: '자기 그룹',
              kind: 'CHART_BAR',
              metric: {
                label: '자기 그룹',
                ...metric,
                unit: '',
                decimalPlaces: 0,
                numberNotation: 'plain',
              },
              dimension: { column: dimension },
              presentation: 'visual',
            },
          ],
        }),
      );
      const preview = jest.spyOn(dashboards, 'preview');
      try {
        await expect(propose({ prompt: '채널별 집계' })).rejects.toThrow(
          '같은 분류 값의 고유 개수',
        );
        expect(preview).not.toHaveBeenCalled();
      } finally {
        preview.mockRestore();
      }
    },
  );
  it('keeps a row count per grouping column valid', async () => {
    llm.callLlm.mockResolvedValueOnce(
      JSON.stringify({
        requiredFields: ['channel'],
        title: '채널별 건수',
        semanticProposal: [
          {
            title: '채널별 건수',
            kind: 'CHART_BAR',
            metric: {
              label: '채널별 건수',
              aggregation: 'COUNT',
              column: '*',
              unit: '건',
              decimalPlaces: 0,
              numberNotation: 'plain',
            },
            dimension: { column: 'channel' },
            presentation: 'visual',
          },
        ],
      }),
    );
    const p = await propose({ prompt: '채널별 건수' });
    expect(p.preview).toBeDefined();
  });
  it('takes a Korean column by its name or header, and still asks for one that is missing', async () => {
    const { filename } = await worker.importFile({
      originalname: 'branches.csv',
      buffer: Buffer.from('지점,sales_합계,총 금액\n강남,1,2\n온라인,3,4\n'),
    });
    await db.manager.save(Database, {
      id: 3,
      ownerId: 7,
      name: 'Branches',
      connectionConfig: JSON.stringify({ client: 'duckdb', connection: { filename } }),
      engine: 'duckdb',
      type: 'FILE',
    });
    const [total, branches] = semantics().semanticProposal;
    const metric = { ...total.metric, column: 'sales_합계' };
    const answer = {
      requiredFields: ['sales_합계', '지점'],
      title: '지점별 매출',
      semanticProposal: [
        { ...total, metric },
        { ...branches, metric, dimension: { column: '지점' } },
      ],
    };
    llm.callLlm.mockResolvedValue(JSON.stringify(answer));
    try {
      const ask = (prompt: string) => propose({ sourceId: 3, prompt });
      const made = await ask('컬럼 sales_합계를 열 `지점`으로 나눠 줘. 열 "총 금액"은 빼고');
      expect(made.clarifications ?? []).toEqual([]);
      expect(made.preview.widgets.map(({ datas }: any) => datas.length)).toEqual([1, 2]);
      expect(made.preview.widgets[0].datas).toEqual([{ value: 4 }]);
      for (const name of ['SALES_합계', 'sales_합계'.normalize('NFD')])
        expect((await ask(`컬럼 ${name}를 더해 줘`)).clarifications ?? []).toEqual([]);
      for (const prompt of ['컬럼 sales를 더해 줘', '열 `할인`을 더해 줘'])
        expect((await ask(prompt)).clarifications[0].id).toBe('missingColumns');
    } finally {
      await db.manager.delete(Database, 3);
    }
  });
  it('turns declared required fields absent from the source into clarification instead of substituted preview', async () => {
    llm.callLlm.mockResolvedValue(
      JSON.stringify({ ...semantics(), requiredFields: ['revenue', 'refund_amount'] }),
    );
    const preview = jest.spyOn(dashboards, 'preview');
    try {
      const p = await propose();
      expect(p.clarifications[0].id).toBe('missingColumns');
      expect(p.clarifications[0].question).toContain('revenue');
      expect(p.preview).toBeUndefined();
      expect(preview).not.toHaveBeenCalled();
    } finally {
      preview.mockRestore();
    }
  });
  it('accepts declared existing raw dependencies without changing semantic fixtures', async () => {
    llm.callLlm.mockResolvedValue(
      JSON.stringify({ ...semantics(), requiredFields: ['amount', 'channel'] }),
    );
    const p = await propose({ prompt: 'Show sum of `amount` by column: channel' });
    expect(p.preview.widgets[0].datas).toEqual([{ value: 500 }]);
  });
  it.each(['inventedQuestion', 'refundDenominator'])(
    'rejects model clarification ID %s outside missingColumns',
    async id => {
      llm.callLlm.mockResolvedValue(
        JSON.stringify({
          clarifications: [{ id, question: 'Missing fields?', choices: [], affectedBlockIds: [] }],
        }),
      );
      await expect(propose()).rejects.toMatchObject({ status: 400 });
    },
  );
  it('UC034 retains only the confirmed denominator with a cached missing-field question', async () => {
    llm.callLlm.mockResolvedValueOnce(
      JSON.stringify({
        clarifications: [
          { id: 'missingColumns', question: 'Missing field', choices: [], affectedBlockIds: [] },
        ],
      }),
    );
    const result = await propose({
      prompt: 'refund rate',
      clarificationAnswers: { refundDenominator: 'amount' },
    });
    expect(result.clarifications[0].id).toBe('missingColumns');
    const cached = await service.proposal(result.proposalId, result.sourceId, 7);
    expect(cached.requestAnswers).toEqual({ refundDenominator: 'amount' });
    expect(cached.requestPrompt).toBe('refund rate');
  });
  it('accepts a model missingColumns clarification without persisting or previewing it', async () => {
    llm.callLlm.mockResolvedValue(
      JSON.stringify({
        requiredFields: ['missing_column'],
        clarifications: [
          {
            id: 'missingColumns',
            question: 'Choose a source with the requested field.',
            choices: [],
            affectedBlockIds: [],
          },
        ],
      }),
    );
    const p = await propose();
    expect(p.clarifications[0].id).toBe('missingColumns');
    expect(p.preview).toBeUndefined();
    await expect(save(p)).rejects.toThrow();
  });
  it.each([undefined, null])(
    'rejects successful semantic responses with missing/null requiredFields (%s) before preview',
    async declaration => {
      const response: any = { ...semantics() };
      if (declaration === undefined) delete response.requiredFields;
      else response.requiredFields = declaration;
      llm.callLlm.mockResolvedValue(JSON.stringify(response));
      const preview = jest.spyOn(dashboards, 'preview');
      const count = (service as any).proposals.size;
      try {
        await expect(propose()).rejects.toMatchObject({ status: 400 });
        expect(preview).not.toHaveBeenCalled();
        expect((service as any).proposals.size).toBe(count);
      } finally {
        preview.mockRestore();
      }
    },
  );
  it('allows omitted requiredFields only for a validated missingColumns clarification', async () => {
    llm.callLlm.mockResolvedValue(
      JSON.stringify({
        clarifications: [
          {
            id: 'missingColumns',
            question: 'The requested field is unavailable. Choose a source containing it.',
            choices: [],
            affectedBlockIds: [],
          },
        ],
      }),
    );
    const p = await propose();
    expect(p.clarifications[0].id).toBe('missingColumns');
    expect(p.preview).toBeUndefined();
  });
  it('rejects null requiredFields even in a missingColumns clarification', async () => {
    llm.callLlm.mockResolvedValue(
      JSON.stringify({
        requiredFields: null,
        clarifications: [
          { id: 'missingColumns', question: 'Missing field', choices: [], affectedBlockIds: [] },
        ],
      }),
    );
    await expect(propose()).rejects.toMatchObject({ status: 400 });
  });
  const refine = (p: any, target: number | 'append', extra = {}, actor = 7) =>
    service.propose(
      {
        sourceId: 1,
        prompt: 'Change selected chart to event_time',
        parentProposalId: p.proposalId,
        targetBlockIndex: target,
        expectedSourceRevision: p.sourceRevision,
        ...extra,
      },
      actor,
      undefined,
      0,
    );
  it('UC035 keeps a confirmed refund denominator during title-only refinement', async () => {
    const block = {
      title: '환불률',
      kind: 'BOARD_NUMERIC',
      metric: {
        label: '환불률',
        aggregation: 'RATIO_SUM',
        column: 'refund_amount',
        denominatorColumn: 'amount',
        scale: 100,
      },
    };
    llm.callLlm.mockResolvedValueOnce(
      JSON.stringify({
        requiredFields: ['refund_amount', 'amount'],
        title: 'Refund',
        semanticProposal: [block],
      }),
    );
    const parent = await propose({ prompt: '매출 금액 기준 환불률' });
    llm.callLlm.mockResolvedValueOnce(
      JSON.stringify({
        requiredFields: ['refund_amount', 'amount'],
        title: 'ignored',
        semanticProposal: [{ ...block, title: '환불 비율' }],
      }),
    );
    const next = await refine(parent, 0, { prompt: '제목만 환불 비율로 바꿔 줘' });
    expect(next.preview.widgets[0].datas).toEqual([{ value: 6 }]);
    expect(next.semanticProposal[0].metric).toEqual(parent.semanticProposal[0].metric);
    expect(next.requestAnswers).toEqual({ refundDenominator: 'amount' });
  });
  it.each([
    ["제목만 '월별 매출'로 바꿔 줘", '월별 매출'],
    ["제목만 '전체 대비 비중'으로 바꿔 줘", '전체 대비 비중'],
    ["제목만 '상위 3개'로 바꿔 줘", '상위 3개'],
  ])(
    'CALC accepts quoted title-only refinement without changing calculations: %s',
    async (prompt, title) => {
      const parent = await propose();
      const block = semantics().semanticProposal[1];
      block.title = title;
      llm.callLlm.mockResolvedValueOnce(
        JSON.stringify({
          requiredFields: ['amount', 'channel'],
          title: 'ignored',
          semanticProposal: [block],
        }),
      );
      const next = await refine(parent, 1, { prompt });
      expect(llm.callLlm).toHaveBeenCalledTimes(2);
      expect(next.clarifications).toBeUndefined();
      expect(next.parentProposalId).toBe(parent.proposalId);
      expect(next.semanticProposal[1].title).toBe(title);
      expect(next.semanticProposal[1].metric).toEqual(parent.semanticProposal[1].metric);
      expect(next.preview.widgets.map(widget => widget.datas)).toEqual(
        parent.preview.widgets.map(widget => widget.datas),
      );
      expect(await service.proposal(parent.proposalId, 1, 7)).toEqual(
        JSON.parse(JSON.stringify(parent)),
      );
    },
  );
  it.each([
    [1, '선택한 블록을 월별 추이로 바꿔 줘'],
    [1, '선택한 블록을 전체 대비 비중으로 바꿔 줘'],
    [1, '선택한 블록을 상위 3개로 바꿔 줘'],
    ['append', '새 블록 추가: 월별 추이'],
    ['append', '새 블록 추가: 전체 대비 비중'],
    ['append', '새 블록 추가: 상위 3개'],
  ] as const)(
    'CALC refuses unsupported refinement or append before extra model/preview: %s / %s',
    async (target, prompt) => {
      const parent = await propose();
      const parentSnapshot = JSON.parse(JSON.stringify(parent));
      const before = await Promise.all([db.manager.count(Metric), db.manager.count(Dashboard)]);
      llm.callLlm.mockClear().mockResolvedValueOnce(
        JSON.stringify({
          requiredFields: ['amount', 'channel'],
          title: 'ignored',
          semanticProposal: [{ ...semantics().semanticProposal[1], title: 'Requested change' }],
        }),
      );
      const preview = jest.spyOn(dashboards, 'preview');
      try {
        const refused = await refine(parent, target, { prompt });
        expect(await service.proposal(parent.proposalId, 1, 7)).toEqual(parentSnapshot);
        expect(parent.preview).toEqual(parentSnapshot.preview);
        expect(await Promise.all([db.manager.count(Metric), db.manager.count(Dashboard)])).toEqual(
          before,
        );
        expect(llm.callLlm.mock.calls.length).toBe(0);
        expect(preview).not.toHaveBeenCalled();
        expect(refused.clarifications).toEqual([
          expect.objectContaining({ id: 'unsupportedRequest' }),
        ]);
        expect(refused.semanticProposal).toEqual([]);
        expect(refused.preview).toBeUndefined();
      } finally {
        preview.mockRestore();
      }
    },
  );
  it('REFINE-01 replaces only selected block, preserving parent, IDs and metadata until explicit save', async () => {
    const p = await propose();
    const baseline = await Promise.all([db.manager.count(Dashboard), db.manager.count(Metric)]);
    const block = semantics().semanticProposal[1];
    block.kind = 'CHART_LINE';
    block.dimension = { column: 'event_time' };
    llm.callLlm.mockResolvedValueOnce(
      JSON.stringify({
        requiredFields: ['amount', 'event_time'],
        title: 'ignored',
        semanticProposal: [block],
      }),
    );
    const next = await refine(p, 1);
    expect(next.proposalId).not.toBe(p.proposalId);
    expect(next.parentProposalId).toBe(p.proposalId);
    expect(next.title).toBe(p.title);
    expect(next.semanticProposal[0]).toEqual(p.semanticProposal[0]);
    expect(next.semanticProposal[1].blockId).toBe(p.semanticProposal[1].blockId);
    expect(next.semanticProposal[1].dimension.column).toBe('event_time');
    expect(next.preview.widgets[0].datas).toEqual([{ value: 500 }]);
    expect(await service.proposal(p.proposalId, 1, 7)).toEqual(JSON.parse(JSON.stringify(p)));
    expect(await Promise.all([db.manager.count(Dashboard), db.manager.count(Metric)])).toEqual(
      baseline,
    );
    expect(JSON.parse(llm.callLlm.mock.calls[1][1]).currentProposal.semanticProposal).toEqual(
      p.semanticProposal,
    );
    const saved = await save(next, 'refine-save-' + next.proposalId);
    expect((await save(next, 'refine-save-' + next.proposalId)).dashboardId).toBe(
      saved.dashboardId,
    );
    const state = await db.manager.findOneByOrFail(StudioState, { dashboardId: saved.dashboardId });
    expect((await studio.get(saved.dashboardId, 7)).document.blocks).toHaveLength(2);
    expect(state.dashboardId).toBe(saved.dashboardId);
  });
  it('REFINE title-only follow-up preserves the entire target definition except its title', async () => {
    const parent = await propose();
    const block = semantics().semanticProposal[1];
    block.title = 'Renamed block';
    block.metric.label = 'Unrequested metric rename';
    block.metric.aggregation = 'AVG';
    block.metric.decimalPlaces = 0;
    llm.callLlm.mockResolvedValueOnce(
      JSON.stringify({
        requiredFields: ['amount', 'channel'],
        title: 'ignored',
        semanticProposal: [block],
      }),
    );
    const next = await refine(parent, 1, {
      prompt: '선택한 블록 제목만 Renamed block으로 변경해 줘.',
    });
    expect(next.semanticProposal[1]).toEqual({
      ...parent.semanticProposal[1],
      title: 'Renamed block',
    });
    expect(next.semanticProposal[0]).toEqual(parent.semanticProposal[0]);
    expect(next.title).toBe(parent.title);
  });
  it('KRW title-only refinement preserves won precision through private save and reload', async () => {
    const won = semantics();
    won.semanticProposal.forEach(block => {
      block.metric.unit = 'KRW';
      block.metric.decimalPlaces = 0;
    });
    llm.callLlm.mockResolvedValueOnce(JSON.stringify(won));
    const parent = await propose({ prompt: 'KRW 원화 금액 소수0자리로 만들어 줘' });
    const attemptedChange = semantics().semanticProposal[0];
    attemptedChange.title = '원화 결제 성공액';
    attemptedChange.metric.aggregation = 'AVG';
    llm.callLlm.mockResolvedValueOnce(
      JSON.stringify({
        requiredFields: ['amount'],
        title: 'ignored',
        semanticProposal: [attemptedChange],
      }),
    );
    const next = await refine(parent, 0, {
      prompt: '선택한 블록 제목만 원화 결제 성공액으로 변경해 줘',
    });
    expect(next.semanticProposal[0]).toEqual({
      ...parent.semanticProposal[0],
      title: '원화 결제 성공액',
    });
    expect(next.semanticProposal[1]).toEqual(parent.semanticProposal[1]);
    const saved = await save(next);
    const firstRead = await studio.get(saved.dashboardId, 7);
    const reloaded = await studio.get(saved.dashboardId, 7);
    expect(reloaded.document).toEqual(firstRead.document);
    expect(reloaded.document.blocks[0]).toMatchObject({
      title: '원화 결제 성공액',
      display: { suffix: ' KRW', decimalPlaces: 0 },
    });
    expect(reloaded.document.blocks[1].display).toMatchObject({ suffix: ' KRW', decimalPlaces: 0 });
  });

  it('REFINE-02 appends one block and rejects a seventh before calling AI', async () => {
    let p = await propose();
    for (let i = 0; i < 4; i++) {
      const block = semantics().semanticProposal[0];
      block.title = 'Extra ' + i;
      llm.callLlm.mockResolvedValueOnce(
        JSON.stringify({ requiredFields: ['amount'], title: 'ignored', semanticProposal: [block] }),
      );
      const next = await refine(p, 'append');
      expect(next.semanticProposal.slice(0, -1)).toEqual(p.semanticProposal);
      p = next;
    }
    const calls = llm.callLlm.mock.calls.length;
    await expect(refine(p, 'append')).rejects.toThrow('최대 6개');
    expect(llm.callLlm).toHaveBeenCalledTimes(calls);
  });
  it('REFINE-03 keeps parent after failure, cancellation, unchanged output or multiple returned blocks', async () => {
    const p = await propose();
    llm.callLlm.mockRejectedValueOnce(new Error('provider unavailable'));
    await expect(refine(p, 1)).rejects.toThrow('준비하지 못');
    await expect(refine(p, 1)).rejects.toThrow('하나만');
    llm.callLlm.mockResolvedValueOnce(
      JSON.stringify({ ...semantics(), semanticProposal: [semantics().semanticProposal[1]] }),
    );
    await expect(refine(p, 1)).rejects.toThrow('변경된 내용이 없습니다');
    const controller = new AbortController();
    controller.abort();
    await expect(
      service.propose(
        { sourceId: 1, prompt: 'change', parentProposalId: p.proposalId, targetBlockIndex: 1 },
        7,
        controller.signal,
        0,
      ),
    ).rejects.toThrow('취소');
    expect(await service.proposal(p.proposalId, 1, 7)).toEqual(JSON.parse(JSON.stringify(p)));
  });
  it.each([
    ['LLM_TIMEOUT', 504, 'LLM_TIMEOUT'],
    ['LLM_OUTPUT_TRUNCATED', 502, 'LLM_OUTPUT_TRUNCATED'],
    ['LLM_API_ERROR_500', 502, 'LLM_UNAVAILABLE'],
    ['AI_NOT_CONFIGURED', 503, 'AI_NOT_CONFIGURED'],
  ])(
    'answers the gateway failure %s with %s and its code, not a generic 503',
    async (message, status, code) => {
      const p = await propose();
      const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);
      llm.callLlm.mockRejectedValueOnce(new Error(message));
      const error: any = await refine(p, 1).catch(e => e);
      expect(error.getStatus()).toBe(status);
      expect(error.getResponse()).toMatchObject({ error: code, message: expect.any(String) });
      // The operator can tell which failure it was (a revoked key is not an outage), and the gateway's own
      // failure travels as the cause (its message is a fixed code).
      expect(log.mock.calls).toEqual([[`AI call failed: ${message}`]]);
      expect(error.cause).toBeInstanceOf(Error);
      log.mockRestore();
      // Whatever the model did, the saved parent proposal is untouched.
      expect(await service.proposal(p.proposalId, 1, 7)).toEqual(JSON.parse(JSON.stringify(p)));
    },
  );
  it('logs only the class of an unknown model failure, never its text, and still answers 503', async () => {
    const p = await propose();
    const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    llm.callLlm.mockRejectedValueOnce(new Error('connect ECONNREFUSED 10.0.0.5 password=hunter2'));
    const error: any = await refine(p, 1).catch(e => e);
    expect(error.getStatus()).toBe(503);
    expect(log.mock.calls).toEqual([['AI call failed: Error']]);
    expect(JSON.stringify(error.getResponse())).not.toContain('hunter2');
    // Not even as a cause: error reports follow causes.
    expect(error.cause).toBeUndefined();
    log.mockRestore();
  });
  it('REFINE-04 rejects expired, foreign, mismatched-source and invalid target before AI', async () => {
    const p = await propose();
    const calls = llm.callLlm.mock.calls.length;
    await expect(refine(p, -1)).rejects.toThrow('블록');
    await expect(refine(p, 2)).rejects.toThrow('블록');
    await expect(refine(p, 0, {}, 8)).rejects.toThrow();
    await expect(refine(p, 0, { sourceId: 99 })).rejects.toThrow();
    await expect(refine(p, 0, { expectedSourceRevision: '0'.repeat(64) })).rejects.toThrow('변경');
    await expect(refine(p, 0, { selectedMetricIds: [1] })).rejects.toThrow('기존 제안');
    const profile = jest.spyOn(service, 'profile');
    profile.mockResolvedValueOnce({ ...p.profile, dataVersion: 'f'.repeat(64) });
    await expect(refine(p, 0, { expectedSourceRevision: undefined })).rejects.toThrow(
      '데이터가 변경',
    );
    profile.mockRestore();
    const clock = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 600001);
    try {
      await expect(refine(p, 0)).rejects.toThrow('만료');
    } finally {
      clock.mockRestore();
    }
    expect(llm.callLlm).toHaveBeenCalledTimes(calls);
  });

  describe('AI saved-measure composition', () => {
    const bases = async () => {
      const metrics = [];
      for (const column of ['revenue', 'cost'])
        metrics.push(
          await bi.createMetric(
            {
              sourceId: 2,
              label: 'Formula ' + column,
              aggregation: 'SUM',
              column,
              unit: 'USD',
              decimalPlaces: 2,
              numberNotation: 'plain',
            },
            7,
          ),
        );
      return metrics;
    };
    const response = (revenue: any, cost: any, override = {}) => ({
      requiredFields: ['revenue', 'cost'],
      title: 'Cost ratio',
      semanticProposal: [
        {
          title: 'Cost ratio',
          kind: 'BOARD_NUMERIC',
          metric: {
            label: 'Composed cost ratio',
            aggregation: 'FORMULA',
            decimalPlaces: 2,
            numberNotation: 'plain',
            expression: {
              op: 'ratio',
              left: { metricId: cost.id, definitionVersion: 1 },
              right: { metricId: revenue.id, definitionVersion: 1 },
              scale: 100,
            },
            ...override,
          },
        },
      ],
    });
    const counts = () => Promise.all([db.manager.count(Dashboard), db.manager.count(Metric)]);
    it('previews without writes, pins selected operands and atomically saves/reloads one formula', async () => {
      const [revenue, cost] = await bases(),
        before = await counts();
      llm.callLlm.mockResolvedValueOnce(JSON.stringify(response(revenue, cost)));
      const proposal = await propose({
        sourceId: 2,
        prompt: '저장 지표로 비용률',
        selectedMetricIds: [revenue.id, cost.id],
      });
      expect(await counts()).toEqual(before);
      expect(proposal.preview.widgets[0].datas[0].value).toBeCloseTo(82.20885838249933, 8);
      expect(proposal.semanticProposal[0].metric).toMatchObject({
        aggregation: 'FORMULA',
        unit: '%',
        formula: {
          operands: expect.arrayContaining([
            { id: revenue.id, definitionVersion: 1, definition: revenue.definition },
            { id: cost.id, definitionVersion: 1, definition: cost.definition },
          ]),
        },
      });
      const saved = await save(proposal),
        reloaded = await studio.get(saved.dashboardId, 7);
      expect(await counts()).toEqual([before[0] + 1, before[1] + 1]);
      expect(reloaded.preview.widgets[0].sql).toContain('NULLIF');
      expect(reloaded.preview.widgets[0].datas[0].value).toBeCloseTo(82.20885838249933, 8);
      expect((await save(proposal)).dashboardId).toBe(saved.dashboardId);
      expect(await counts()).toEqual([before[0] + 1, before[1] + 1]);
      expect((await db.manager.findOneByOrFail(Metric, { id: revenue.id })).definition).toBe(
        JSON.stringify(revenue.definition),
      );
    });
    it.each(['version', 'definition', 'inactive'])(
      'rejects changed %s before any save writes',
      async change => {
        const [revenue, cost] = await bases();
        llm.callLlm.mockResolvedValueOnce(JSON.stringify(response(revenue, cost)));
        const proposal = await propose({ sourceId: 2 });
        const definition = {
          ...cost.definition,
          ...(change === 'version' ? { definitionVersion: 2 } : { column: 'profit' }),
        };
        await db.manager.update(
          Metric,
          cost.id,
          change === 'inactive' ? { useYn: 'N' } : { definition: JSON.stringify(definition) },
        );
        const before = await counts();
        await expect(save(proposal)).rejects.toThrow('참조');
        expect(await counts()).toEqual(before);
      },
    );
    it('rejects model snapshots, unit overrides, raw SQL and cross-source leaves without writes', async () => {
      const [revenue, cost] = await bases(),
        foreign = await bi.createMetric(
          {
            sourceId: 1,
            label: 'Foreign',
            aggregation: 'SUM',
            column: 'amount',
            unit: 'USD',
            decimalPlaces: 2,
            numberNotation: 'plain',
          },
          7,
        );
      const before = await counts();
      for (const override of [
        { unit: 'KRW' },
        { formula: { operands: [] } },
        { expression: 'SUM(revenue)' },
        {
          expression: {
            op: 'ratio',
            left: { metricId: cost.id, definitionVersion: 1 },
            right: { metricId: foreign.id, definitionVersion: 1 },
            scale: 100,
          },
        },
      ]) {
        llm.callLlm.mockResolvedValueOnce(JSON.stringify(response(revenue, cost, override)));
        await expect(propose({ sourceId: 2 })).rejects.toThrow();
        expect(await counts()).toEqual(before);
      }
    });
  });

  describe('creation from saved metrics, with no model and no proposal in memory', () => {
    const storedMetric = async () => {
      // Saving one proposal registers its metrics, which a spec can then reference by id.
      await save(await propose());
      const catalog = (await bi.metrics(1, 7)).filter(
        m => m.definition?.schemaVersion === 1 && m.definition.sourceId === 1,
      );
      expect(catalog.length).toBeGreaterThan(0);
      return catalog[0];
    };
    const specOf = (m: any, extra: Record<string, unknown> = {}) => ({
      sourceId: 1,
      title: 'From a spec',
      blocks: [
        {
          title: 'Value',
          kind: 'BOARD_NUMERIC',
          metric: { id: m.id, definitionVersion: m.definitionVersion },
        },
      ],
      ...extra,
    });
    const createSpec = (spec: any, preview: any, requestId: string) =>
      service.createFromSpec(
        {
          ...spec,
          previewDigest: preview.previewDigest,
          expectedSourceRevision: preview.sourceRevision,
          requestId,
        },
        7,
        0,
      );

    it('previews a saved metric without calling a model, with a digest that does not change between calls', async () => {
      const m = await storedMetric();
      llm.callLlm.mockClear();
      const first = await service.previewSpec(specOf(m), 7, 0);
      const second = await service.previewSpec(specOf(m), 7, 0);
      expect(first.previewDigest).toMatch(/^[a-f0-9]{64}$/);
      expect(second.previewDigest).toBe(first.previewDigest);
      expect(first.preview).toBeTruthy();
      expect(llm.callLlm).not.toHaveBeenCalled();
      // A different title is a different creation.
      expect(
        (await service.previewSpec(specOf(m, { title: 'Other' }), 7, 0)).previewDigest,
      ).not.toBe(first.previewDigest);
    });

    it('creates the dashboard and its Studio state once, creates no metric and replays a retry', async () => {
      const m = await storedMetric();
      llm.callLlm.mockClear();
      const preview = await service.previewSpec(specOf(m), 7, 0);
      const dashboardsBefore = await db.manager.count(Dashboard);
      const metricsBefore = await db.manager.count(Metric);

      const created = await createSpec(specOf(m), preview, 'spec-create-1');
      expect(created.dashboardId).toBeGreaterThan(0);
      expect(await db.manager.count(Dashboard)).toBe(dashboardsBefore + 1);
      expect(await db.manager.count(Metric)).toBe(metricsBefore);
      expect(
        await db.manager.findOneBy(StudioState, { dashboardId: created.dashboardId }),
      ).toBeTruthy();
      expect(llm.callLlm).not.toHaveBeenCalled();

      const retried = await createSpec(specOf(m), preview, 'spec-create-1');
      expect(retried.dashboardId).toBe(created.dashboardId);
      expect(await db.manager.count(Dashboard)).toBe(dashboardsBefore + 1);

      // The creation left one history row, written with it, and the retry added none.
      const history = await db.manager.findBy(DashboardRevision, {
        dashboardId: created.dashboardId,
      });
      expect(history).toHaveLength(1);
      expect(history[0]).toMatchObject({
        operation: 'create',
        authorKind: 'human',
        actorId: 7,
        requestId: 'spec-create-1',
        revision: created.document.revision,
        title: 'From a spec',
      });
      const state = await db.manager.findOneByOrFail(StudioState, {
        dashboardId: created.dashboardId,
      });
      expect(history[0].studioDocument).toBe(state.document);
    });

    it('records a creation by an external AI under its connection, and a refusing beforeAccess saves nothing', async () => {
      const m = await storedMetric();
      const preview = await service.previewSpec(specOf(m), 7, 0);
      const body = (requestId: string) => ({
        ...specOf(m),
        previewDigest: preview.previewDigest,
        expectedSourceRevision: preview.sourceRevision,
        requestId,
      });
      const dashboardsBefore = await db.manager.count(Dashboard);
      await expect(
        service.createFromSpec(body('spec-ai-refused'), 7, 0, {
          author: { kind: 'external-ai', grantId: 'grant-1', clientName: 'Synthetic AI' },
          beforeAccess: async () => {
            throw new Error('grant revoked');
          },
        }),
      ).rejects.toThrow('grant revoked');
      expect(await db.manager.count(Dashboard)).toBe(dashboardsBefore);
      expect(await db.manager.findOneBy(StudioRun, { requestId: 'spec-ai-refused' })).toBeNull();

      const seen: unknown[] = [];
      const created = await service.createFromSpec(body('spec-ai-created'), 7, 0, {
        author: { kind: 'external-ai', grantId: 'grant-1', clientName: 'Synthetic AI' },
        beforeAccess: async manager => {
          seen.push(manager.queryRunner?.isTransactionActive);
        },
      });
      // The hook ran inside the save's transaction.
      expect(seen).toEqual([true]);
      const [row] = await db.manager.findBy(DashboardRevision, {
        dashboardId: created.dashboardId,
      });
      expect(row).toMatchObject({
        operation: 'create',
        authorKind: 'external-ai',
        aiGrantId: 'grant-1',
        aiClientName: 'Synthetic AI',
        requestId: 'spec-ai-created',
      });
    });

    it('restores a block an external AI removed from a dashboard made of saved metrics', async () => {
      await save(await propose());
      const catalog = (await bi.metrics(1, 7)).filter(
        m => m.definition?.schemaVersion === 1 && m.definition.sourceId === 1,
      );
      expect(catalog.length).toBeGreaterThan(0);
      const [m] = catalog;
      // One metric as a number and as a chart by channel: two blocks that calculate differently.
      const spec = {
        sourceId: 1,
        title: 'Two values',
        blocks: [
          {
            title: 'Value',
            kind: 'BOARD_NUMERIC',
            metric: { id: m.id, definitionVersion: m.definitionVersion },
          },
          {
            title: 'By channel',
            kind: 'CHART_COLUMN',
            metric: { id: m.id, definitionVersion: m.definitionVersion },
            dimension: { column: 'channel' },
          },
        ],
      };
      const created = await createSpec(spec, await service.previewSpec(spec, 7, 0), 'spec-two');
      const dashboardId = created.dashboardId;
      const author = {
        kind: 'external-ai' as const,
        grantId: 'grant-1',
        clientName: 'Synthetic AI',
      };
      const first = await studio.get(dashboardId, 7);
      expect(first.document.blocks).toHaveLength(2);
      const second = first.document.blocks[1];
      const removed = applyStudioOperation(first.document, {
        type: 'removeBlock',
        blockId: second.id,
      });
      await studio.save(
        dashboardId,
        {
          requestId: 'spec-two-remove',
          expectedRevision: first.document.revision,
          expectedSourceRevision: first.sourceRevision,
          document: removed,
        },
        7,
        undefined,
        { author },
      );
      const history = await db.manager.find(DashboardRevision, {
        where: { dashboardId },
        order: { seq: 'ASC' },
      });
      // The creation row equals the dashboard the AI changed, so no baseline row was needed.
      expect(history.map(r => [r.operation, r.authorKind])).toEqual([
        ['create', 'human'],
        ['save', 'external-ai'],
      ]);
      const now = await studio.readDocument(dashboardId, 7);
      expect(now.document.blocks).toHaveLength(1);
      const restored = await studio.restore(
        dashboardId,
        {
          requestId: 'spec-two-restore',
          revisionId: history[0].revisionId,
          expectedRevision: now.document.revision,
        },
        7,
        { author },
      );
      const after = await studio.get(dashboardId, 7);
      expect(after.document.revision).toBe(restored.document.revision);
      expect(after.document.blocks.map(b => [b.title, b.definitionKey, b.measureRefs])).toEqual(
        first.document.blocks.map(b => [b.title, b.definitionKey, b.measureRefs]),
      );
      expect(after.document.blocks[0].id).toBe(first.document.blocks[0].id);
      expect(after.document.blocks[1].id).not.toBe(second.id);
      const valuesOf = (state: typeof first) =>
        state.preview.widgets.map(w => w.datas.map(row => JSON.stringify(row)).sort());
      expect(valuesOf(after)).toEqual(valuesOf(first));
      const rows = await db.manager.find(DashboardRevision, {
        where: { dashboardId },
        order: { seq: 'ASC' },
      });
      expect(rows.map(r => r.operation)).toEqual(['create', 'save', 'restore']);
    });

    it('refuses a preview that returns more rows than a spec may, rather than cutting it', async () => {
      const m = await storedMetric();
      const dashboards = (service as any).dashboards;
      const real = dashboards.preview.bind(dashboards);
      const spy = jest.spyOn(dashboards, 'preview').mockImplementation(async (...args: any[]) => {
        const result = await real(...args);
        result.data.widgets[0].datas = Array.from({ length: 501 }, (_, i) => ({ value: i }));
        return result;
      });
      try {
        await expect(service.previewSpec(specOf(m), 7, 0)).rejects.toMatchObject({
          response: { code: 'CARDINALITY_LIMIT' },
        });
      } finally {
        spy.mockRestore();
      }
      await expect(service.previewSpec(specOf(m), 7, 0)).resolves.toBeDefined();
    });

    it('refuses a changed spec under the digest of another preview, and a reused request ID with other input', async () => {
      const m = await storedMetric();
      const preview = await service.previewSpec(specOf(m), 7, 0);
      const dashboardsBefore = await db.manager.count(Dashboard);
      await expect(
        createSpec(specOf(m, { title: 'Changed after preview' }), preview, 'spec-stale'),
      ).rejects.toMatchObject({ response: { code: 'PREVIEW_STALE' } });
      expect(await db.manager.count(Dashboard)).toBe(dashboardsBefore);

      await createSpec(specOf(m), preview, 'spec-reused');
      const other = await service.previewSpec(specOf(m, { title: 'Other' }), 7, 0);
      await expect(
        createSpec(specOf(m, { title: 'Other' }), other, 'spec-reused'),
      ).rejects.toMatchObject({
        response: { code: 'REQUEST_REUSED' },
      });
    });

    it('stores the same dashboard whether a proposal or a spec produced the blocks', async () => {
      const m = await storedMetric();
      // The same one block, once through the proposal path (a model answer) and once through a spec.
      llm.callLlm.mockResolvedValueOnce(
        JSON.stringify({
          requiredFields: ['amount'],
          title: 'Same shape',
          semanticProposal: [
            {
              title: 'Value',
              kind: 'BOARD_NUMERIC',
              metric: { id: m.id, definitionVersion: m.definitionVersion },
            },
          ],
        }),
      );
      const proposed = await save(
        await propose({ prompt: '금액 지표', selectedMetricIds: [m.id] }),
      );
      const specSpec = specOf(m, { title: 'Same shape' });
      const fromSpec = await createSpec(
        specSpec,
        await service.previewSpec(specSpec, 7, 0),
        'spec-equivalence',
      );
      // Ids, hashes and the per-block random definition key differ per dashboard; everything else must match.
      const strip = (value: unknown) =>
        JSON.parse(
          JSON.stringify(value, (key, v) =>
            ['id', 'revision', 'dashboardId', 'definitionKey', 'createdAt', 'updatedAt'].includes(
              key,
            )
              ? undefined
              : v,
          ),
        );
      expect(strip(fromSpec.document)).toEqual(strip(proposed.document));
      const stateOf = async (id: number) =>
        strip(
          JSON.parse((await db.manager.findOneByOrFail(StudioState, { dashboardId: id })).document),
        );
      expect(await stateOf(fromSpec.dashboardId)).toEqual(await stateOf(proposed.dashboardId));
    });

    it('answers a refund-rate saved metric with the denominator it already encodes, and no other', () => {
      expect(savedRefundDenominator({ denominatorColumn: 'paid_orders' })).toBe('orders');
      for (const column of ['revenue', 'amount', 'payment_amount'])
        expect(savedRefundDenominator({ denominatorColumn: column })).toBe('amount');
      for (const definition of [{}, { denominatorColumn: 'qty' }, undefined, null])
        expect(savedRefundDenominator(definition)).toBeUndefined();
    });

    it('passes that denominator to the block check for a saved metric', async () => {
      const m = await storedMetric();
      const spy = jest.spyOn(service as any, 'validateBlock');
      try {
        await service.previewSpec(specOf(m), 7, 0);
        // The saved metric has no denominator column, so the answer is "none", never a guessed one.
        expect(spy.mock.calls[0][3]).toBeUndefined();
        expect(spy.mock.calls[0][4]).toBe(false);
      } finally {
        spy.mockRestore();
      }
    });

    it('refuses a creation when a saved metric changed after its preview, whatever the title says', async () => {
      const m = await storedMetric();
      const preview = await service.previewSpec(specOf(m), 7, 0);
      const row = await db.manager.findOneByOrFail(Metric, { id: m.id });
      const definition = JSON.parse(row.definition);
      await db.manager.update(Metric, m.id, {
        definition: JSON.stringify({ ...definition, label: 'Renamed after the preview' }),
      });
      try {
        const dashboardsBefore = await db.manager.count(Dashboard);
        await expect(createSpec(specOf(m), preview, 'spec-metric-changed')).rejects.toMatchObject({
          response: { code: 'PREVIEW_STALE' },
        });
        expect(await db.manager.count(Dashboard)).toBe(dashboardsBefore);
      } finally {
        await db.manager.update(Metric, m.id, { definition: row.definition });
      }
    });

    it('accepts saved metrics only: a new definition or a formula never reaches the metric tables', async () => {
      const m = await storedMetric();
      const metricsBefore = await db.manager.count(Metric);
      const newDefinition = {
        sourceId: 1,
        title: 'New metric',
        blocks: [
          {
            title: 'Revenue',
            kind: 'BOARD_NUMERIC',
            metric: {
              label: 'Revenue',
              aggregation: 'SUM',
              column: 'amount',
              definitionVersion: 1,
            },
          },
        ],
      };
      const formula = specOf(m, {
        blocks: [
          {
            title: 'Formula',
            kind: 'BOARD_NUMERIC',
            metric: { id: m.id, definitionVersion: m.definitionVersion, aggregation: 'FORMULA' },
          },
        ],
      });
      for (const spec of [newDefinition, formula])
        await expect(service.previewSpec(spec, 7, 0)).rejects.toMatchObject({
          response: { code: 'UNSUPPORTED_CHANGE' },
        });
      await expect(service.previewSpec(specOf(m, { blocks: [] }), 7, 0)).rejects.toThrow(
        '블록 수는 1~6개',
      );
      expect(await db.manager.count(Metric)).toBe(metricsBefore);
    });
  });
});
