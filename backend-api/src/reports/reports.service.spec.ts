jest.mock('../ai/ai.service', () => ({ AiService: class {} }));
import { DashboardRevision } from '../dashboard-studio/entities/dashboard-revision.entity';
import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DataSource, EntityManager } from 'typeorm';
import { DuckDBService } from '../analysis/duckdb.service';
import { AiDashboardService } from '../ai/ai-dashboard.service';
import { StudioService } from '../dashboard-studio/studio.service';
import { SourceAccessService } from '../ownership/source-access.service';
import { Dashboard } from '../dashboard/entities/dashboard.entity';
import { DashboardShare } from '../dashboard/entities/dashboard_share.entity';
import { DashboardWidget } from '../dashboard/dashboard-widget/entities/dashboard-widget.entity';
import { UserMapping } from '../user/entities/user-mapping.entity';
import { Database } from '../database/entities/database.entity';
import { Dataset } from '../dataset/entities/dataset.entity';
import { Widget } from '../widget/entities/widget.entity';
import { Component } from '../component/entities/component.entity';
import { Metric } from '../metric/entities/metric.entity';
import { User } from '../user/entities/user.entity';
import { EnterpriseMembership } from '../enterprise/entities/enterprise-membership.entity';
import { SourceCatalogEntry } from '../bi/entities/source-catalog-entry.entity';
import { StudioState } from '../dashboard-studio/entities/studio-state.entity';
import { StudioRun } from '../dashboard-studio/entities/studio-run.entity';
import { studioDigest } from '../dashboard-studio/studio-legacy';
import { ReportsService } from './reports.service';
import {
  REPORT_ENTITIES,
  PrivateReport,
  PrivateReportRevision,
  PrivateReportChunk,
  PrivateReportRequest,
} from './report.entity';
import { REPORT_SHARING_ENTITIES } from './report-sharing.entity';
import { ReportSave } from './report-contract';
import {
  REPORT_COMMENT_ENTITIES,
  ArtifactCommentThread,
  ArtifactSuggestion,
} from './report-comment.entity';

const actor = { id: 7, authVersion: 0 };
describe('private reports with SQLite transactions and native aggregate capture', () => {
  let db: DataSource,
    worker: DuckDBService,
    root: string,
    connection: any,
    studio: StudioService,
    reports: ReportsService,
    aiMock: { generate: jest.Mock },
    dashboardId: number;
  let file: string, nextFile: string, currentFile: string, command: ReportSave, id: string;
  const previousRoot = process.env.FILE_UPLOAD_DIR;
  beforeAll(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'private-report-test-'));
    process.env.FILE_UPLOAD_DIR = root;
    worker = new DuckDBService();
    file = (
      await worker.importFile({
        originalname: 'sales.csv',
        buffer: Buffer.from('channel,amount\nSite,300\nMobile,200\n'),
      })
    ).filename;
    nextFile = (
      await worker.importFile({
        originalname: 'new-sales.csv',
        buffer: Buffer.from('channel,amount\nSite,900\nMobile,400\n'),
      })
    ).filename;
    db = await new DataSource({
      type: 'sqlite',
      database: ':memory:',
      synchronize: true,
      entities: [
        User,
        EnterpriseMembership,
        SourceCatalogEntry,
        Dashboard,
        DashboardShare,
        DashboardWidget,
        UserMapping,
        Database,
        Dataset,
        Widget,
        Component,
        Metric,
        StudioState,
        DashboardRevision,
        StudioRun,
        ...REPORT_ENTITIES,
        ...REPORT_SHARING_ENTITIES,
        ...REPORT_COMMENT_ENTITIES,
      ],
    }).initialize();
    await db.manager.insert(User, {
      id: 7,
      userId: 'report-owner',
      email: 'report-owner@example.invalid',
      password: 'synthetic',
    });
    await db.manager.insert(User, {
      id: 8,
      userId: 'other',
      email: 'other@example.invalid',
      password: 'synthetic',
    });
    await db.manager.insert(Database, {
      id: 1,
      ownerId: 7,
      name: 'Sales',
      engine: 'duckdb',
      type: 'FILE',
      connectionConfig: '{}',
    });
    for (const type of ['BOARD_NUMERIC', 'CHART_COLUMN'])
      await db.manager.insert(Component, { type, title: type, option: '{}', useYn: 'Y' });
    connection = {
      captureDuckDBSnapshot: jest.fn(async () => {
        const pinned = currentFile;
        return {
          run: async callback => {
            const old = activeFile;
            activeFile = pinned;
            try {
              return await callback();
            } finally {
              activeFile = old;
            }
          },
        };
      }),
      withDuckDBSnapshot: jest.fn((_id, callback) => callback()),
      duckDBVersion: jest.fn(async () => studioDigest(activeFile ?? currentFile)),
      isDuckDB: jest.fn().mockResolvedValue(true),
      queryDuckDB: jest.fn((_id, sql, bindings) =>
        worker.query(activeFile ?? currentFile, sql, bindings),
      ),
    };
    const access = new SourceAccessService(db);
    const ai = new AiDashboardService({} as any, connection, db.getRepository(Dashboard), access);
    studio = new StudioService(db, ai, connection, access);
    aiMock = { generate: jest.fn() };
    reports = new ReportsService(db, studio, access, aiMock as any);
    currentFile = file;
    const definition = {
      schemaVersion: 1,
      definitionVersion: 1,
      sourceId: 1,
      tableName: 'uploaded_data',
      label: 'Revenue',
      aggregation: 'SUM',
      column: 'amount',
      unit: 'USD',
      decimalPlaces: 2,
      numberNotation: 'plain',
    };
    const metric = await db.manager.save(Metric, {
      name: 'report-revenue',
      databaseId: 1,
      tableName: 'uploaded_data',
      aggregation: 'SUM' as any,
      expression: 'amount',
      definition: JSON.stringify(definition),
    });
    const widgets = [
      {
        title: 'Revenue',
        description: '상태가 완료',
        type: 'BOARD_NUMERIC',
        sql: 'SELECT SUM("amount") AS value FROM source',
        valueField: 'value',
        decimalPlaces: 2,
      },
      {
        title: 'Channels',
        description: '',
        type: 'CHART_COLUMN',
        sql: 'SELECT "channel" AS dimension, SUM("amount") AS value FROM source GROUP BY "channel" ORDER BY value DESC LIMIT 500',
        valueField: 'value',
        categoryField: 'dimension',
        decimalPlaces: 2,
      },
    ];
    const structured = {
      schemaVersion: 2,
      kind: 'structured-bi-dashboard',
      sourceId: 1,
      items: widgets.map((widget, index) => ({
        sourceId: 1,
        metricId: metric.id,
        definitionVersion: 1,
        definition,
        chart: index ? 'bar' : 'number',
        ...(index ? { dimension: 'channel' } : {}),
      })),
    };
    dashboardId = (
      await ai.save(
        { draft: { databaseId: 1, title: 'Sales', explanation: '', widgets } },
        7,
        structured,
      )
    ).data.id;
    const loaded = await studio.get(dashboardId, 7);
    await studio.save(
      dashboardId,
      {
        requestId: randomUUID(),
        expectedRevision: loaded.document.revision,
        expectedSourceRevision: loaded.sourceRevision,
        document: loaded.document,
      },
      7,
    );
  });
  let activeFile: string | undefined;
  beforeEach(async () => {
    await db.manager.update(User, 7, { active: true, authVersion: 0 });
    await db.manager.delete(EnterpriseMembership, { userId: 7 });
    await db.manager.update(Database, 1, {
      ownerId: 7,
      catalogActive: true,
      connectionConfig: '{}',
    });
    await db.manager.update(Dashboard, dashboardId, { assetActive: true, delYn: 'N' });
    currentFile = file;
    const options = await reports.rootOptions(dashboardId, actor);
    id = randomUUID();
    const capture = {
      dashboardId,
      expectedDashboardRevision: options.revision,
      kpiId: options.blocks[0].id,
      chartId: options.blocks[1].id,
    };
    const preview = await reports.preview(id, { expectedOrganizationId: null, capture }, actor);
    command = {
      requestId: randomUUID(),
      expectedOrganizationId: null,
      expectedRevision: null,
      title: 'Revenue report',
      body: '본문 A\n<script>alert("text only")</script>',
      data: { mode: 'capture', capture, previewDigest: preview.previewDigest },
    };
  });
  afterAll(async () => {
    await db?.destroy();
    await worker?.onModuleDestroy();
    if (root) fs.rmSync(root, { recursive: true, force: true });
    if (previousRoot === undefined) delete process.env.FILE_UPLOAD_DIR;
    else process.env.FILE_UPLOAD_DIR = previousRoot;
  });
  it('freezes independently known aggregates, preserves history on refresh and retains without SQL', async () => {
    const original = await reports.save(id, command, actor);
    expect(original.report.snapshot.rendered.blocks[0].datas).toEqual([{ value: 500 }]);
    expect(original.report.snapshot.rendered.blocks[1].datas).toEqual([
      { dimension: 'Site', value: 300 },
      { dimension: 'Mobile', value: 200 },
    ]);
    currentFile = nextFile;
    connection.queryDuckDB.mockClear();
    expect((await reports.get(id, actor)).revision).toBe(original.report.revision);
    expect((await reports.list(actor)).some(item => item.id === id)).toBe(true);
    const retained = await reports.save(
      id,
      {
        ...command,
        requestId: randomUUID(),
        expectedRevision: original.report.revision,
        body: '본문 B',
        data: { mode: 'retain', fromRevision: original.report.revision },
      },
      actor,
    );
    expect(retained.report.snapshot).toEqual(original.report.snapshot);
    expect(connection.queryDuckDB).not.toHaveBeenCalled();
    const replay = await reports.save(id, command, actor);
    expect(replay).toEqual({ ...original, replayed: true });
    expect((await reports.get(id, actor)).revision).toBe(retained.report.revision);
    expect(connection.queryDuckDB).not.toHaveBeenCalled();
    const options = await reports.rootOptions(dashboardId, actor);
    const capture = {
      dashboardId,
      expectedDashboardRevision: options.revision,
      kpiId: options.blocks[0].id,
      chartId: options.blocks[1].id,
    };
    const next = await reports.preview(id, { expectedOrganizationId: null, capture }, actor);
    expect(next.snapshot.rendered.blocks[0].datas).toEqual([{ value: 1300 }]);
    const updated = await reports.save(
      id,
      {
        ...command,
        requestId: randomUUID(),
        expectedRevision: retained.report.revision,
        data: { mode: 'capture', capture, previewDigest: next.previewDigest },
      },
      actor,
    );
    expect(updated.report.version).toBe(3);
    expect((await reports.outcome(id, command.requestId, dashboardId, actor)).status).toBe(
      'committed',
    );
    expect(await db.manager.count(PrivateReportRevision, { where: { reportId: id } })).toBe(3);
  });
  it('rejects different payload replay and concurrent head changes without extra revisions', async () => {
    const first = await reports.save(id, command, actor);
    connection.queryDuckDB.mockClear();
    await expect(reports.save(id, { ...command, body: 'different' }, actor)).rejects.toThrow(
      '같은 요청',
    );
    expect(connection.queryDuckDB).not.toHaveBeenCalled();
    const retain = {
      ...command,
      expectedRevision: first.report.revision,
      data: { mode: 'retain' as const, fromRevision: first.report.revision },
    };
    const results = await Promise.allSettled([
      reports.save(id, { ...retain, requestId: randomUUID(), body: 'one' }, actor),
      reports.save(id, { ...retain, requestId: randomUUID(), body: 'two' }, actor),
    ]);
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(await db.manager.count(PrivateReportRevision, { where: { reportId: id } })).toBe(2);
  });
  it('rolls back head, revision and chunks when receipt insertion fails, then retries once', async () => {
    const insert = EntityManager.prototype.insert;
    const spy = jest
      .spyOn(EntityManager.prototype, 'insert')
      .mockImplementation(function (target, value) {
        if (target === PrivateReportRequest) throw new Error('receipt fixture failure');
        return insert.call(this, target, value);
      });
    try {
      await expect(reports.save(id, command, actor)).rejects.toThrow('receipt fixture');
    } finally {
      spy.mockRestore();
    }
    expect(await db.manager.count(PrivateReport, { where: { id } })).toBe(0);
    expect(await db.manager.count(PrivateReportRevision, { where: { reportId: id } })).toBe(0);
    expect(await db.manager.count(PrivateReportChunk, { where: { reportId: id } })).toBe(0);
    expect((await reports.save(id, command, actor)).report.version).toBe(1);
  });
  it('denies current epoch, source ownership and lifecycle while preserving stored revisions; fresh login reopens', async () => {
    const original = await reports.save(id, command, actor);
    await expect(reports.get(id, { id: 8, authVersion: 0 })).rejects.toThrow();
    await db.manager.update(User, 7, { authVersion: 1 });
    await expect(reports.get(id, actor)).rejects.toThrow();
    await expect(reports.save(id, command, actor)).rejects.toThrow();
    expect((await reports.get(id, { id: 7, authVersion: 1 })).revision).toBe(
      original.report.revision,
    );
    await db.manager.update(User, 7, { authVersion: 0 });
    await db.manager.update(Database, 1, { ownerId: 8 });
    await expect(reports.outcome(id, command.requestId, dashboardId, actor)).rejects.toThrow();
    await expect(reports.get(id, actor)).rejects.toThrow();
    expect((await reports.list(actor)).some(item => item.id === id)).toBe(false);
    await db.manager.update(Database, 1, { ownerId: 7 });
    await db.manager.update(Dashboard, dashboardId, { assetActive: false });
    await expect(reports.get(id, actor)).rejects.toThrow();
    expect(await db.manager.count(PrivateReportRevision, { where: { reportId: id } })).toBe(1);
  });
  it('lists an owned report either to open or only to delete, and deletes both kinds', async () => {
    await reports.save(id, command, actor);
    const ids = (items: { id: string }[]) => items.map(item => item.id).filter(item => item === id);
    const unavailable = async () =>
      (await reports.unavailable(actor)).filter(item => item.id === id);
    expect(ids(await reports.list(actor))).toEqual([id]);
    expect(await unavailable()).toEqual([]);

    // The dashboard was archived: the title is still the person's own to see.
    await db.manager.update(Dashboard, dashboardId, { assetActive: false });
    expect(ids(await reports.list(actor))).toEqual([]);
    expect(await unavailable()).toEqual([expect.objectContaining({ title: 'Revenue report' })]);
    await db.manager.update(Dashboard, dashboardId, { assetActive: true });

    // The stored analysis cannot be read: the rest of the list must still load.
    const state = await db.manager.findOneByOrFail(StudioState, { dashboardId });
    await db.manager.update(StudioState, { dashboardId }, { document: '{"document":{}}' });
    expect(ids(await reports.list(actor))).toEqual([]);
    expect(await unavailable()).toHaveLength(1);
    await db.manager.update(StudioState, { dashboardId }, { document: state.document });

    // Another organization now: that title is not shown any more.
    await db.manager.insert(EnterpriseMembership, {
      userId: 7,
      organizationId: 3,
      role: 'member',
      team: 'Team',
    });
    expect(ids(await reports.list(actor))).toEqual([]);
    expect(await unavailable()).toEqual([expect.objectContaining({ title: null })]);

    await reports.remove(id, actor);
    expect(await unavailable()).toEqual([]);
    expect(await db.manager.count(PrivateReportChunk, { where: { reportId: id } })).toBe(0);
  });
  it('never returns a report with corrupt, missing or reordered chunks', async () => {
    await reports.save(id, command, actor);
    const chunk = await db.manager.findOneBy(PrivateReportChunk, {
      reportId: id,
      version: 1,
      ordinal: 0,
    });
    await db.manager.update(
      PrivateReportChunk,
      { reportId: id, version: 1, ordinal: 0 },
      { payload: chunk.payload + ' ' },
    );
    await expect(reports.get(id, actor)).rejects.toThrow('무결성');
    // One damaged report must not close the list; it is offered for deletion instead.
    expect((await reports.list(actor)).some(item => item.id === id)).toBe(false);
    expect((await reports.unavailable(actor)).map(item => item.id)).toContain(id);
    await db.manager.update(
      PrivateReportChunk,
      { reportId: id, version: 1, ordinal: 0 },
      { payload: chunk.payload, ordinal: 3 },
    );
    await expect(reports.get(id, actor)).rejects.toThrow('무결성');
    await db.manager.delete(PrivateReportChunk, { reportId: id });
  });
  it('rejects stale preview, unknown input and changed epoch after aggregation, with zero writes', async () => {
    currentFile = nextFile;
    await expect(reports.save(id, command, actor)).rejects.toThrow('미리보기');
    currentFile = file;
    await expect(reports.save(id, { ...command, datas: [{ value: 1 }] }, actor)).rejects.toThrow();
    const query = connection.queryDuckDB.getMockImplementation();
    let changed = false;
    connection.queryDuckDB.mockImplementation(async (...args) => {
      const result = await query(...args);
      if (!changed && /SELECT/i.test(args[1])) {
        changed = true;
        await db.manager.update(User, 7, { authVersion: 2 });
      }
      return result;
    });
    try {
      await expect(reports.save(id, command, actor)).rejects.toThrow();
    } finally {
      connection.queryDuckDB.mockImplementation(query);
    }
    expect(await db.manager.count(PrivateReport, { where: { id } })).toBe(0);
  });
  it('never upserts another owner report inserted after an absent-head read', async () => {
    const competing = {
      id,
      ownerId: 8,
      organizationKey: 0,
      dashboardId: 999,
      sourceId: 999,
      version: 1,
      revision: 'c'.repeat(64),
      title: 'Other owner',
      updatedAt: '2026-10-29T00:00:00Z',
    };
    await db.manager.insert(PrivateReport, competing);
    const find = EntityManager.prototype.findOne;
    const spy = jest
      .spyOn(EntityManager.prototype, 'findOne')
      .mockImplementation(function (target, options) {
        if (target === PrivateReport) return Promise.resolve(null);
        return find.call(this, target, options);
      });
    try {
      await expect(reports.save(id, command, actor)).rejects.toThrow('이미 사용');
    } finally {
      spy.mockRestore();
    }
    expect(await db.manager.findOneBy(PrivateReport, { id })).toEqual(competing);
    expect(await db.manager.count(PrivateReportRevision, { where: { reportId: id } })).toBe(0);
  });
  it('rejects a new revision at the owner retained-byte cap without pruning history', async () => {
    const reservedId = randomUUID();
    await db.manager.insert(PrivateReport, {
      id: reservedId,
      ownerId: 7,
      organizationKey: 0,
      dashboardId,
      sourceId: 1,
      version: 10,
      revision: 'd'.repeat(64),
      title: 'Reserved history',
      updatedAt: '2026-10-29T00:00:00Z',
    });
    for (let version = 1; version <= 10; version += 1)
      await db.manager.insert(PrivateReportRevision, {
        reportId: reservedId,
        version,
        ownerId: 7,
        revision: 'd'.repeat(64),
        bytes: 2 * 1024 * 1024,
        chunkCount: 1,
      });
    try {
      await expect(reports.save(id, command, actor)).rejects.toThrow('20MiB');
      expect(await db.manager.count(PrivateReport, { where: { id } })).toBe(0);
      expect(
        await db.manager.count(PrivateReportRevision, { where: { reportId: reservedId } }),
      ).toBe(10);
    } finally {
      await db.manager.delete(PrivateReportRevision, { reportId: reservedId });
      await db.manager.delete(PrivateReport, { id: reservedId });
    }
  });
  it('saves text and image blocks, derives the plain body and reopens the document', async () => {
    const image =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const saved = await reports.save(
      id,
      {
        ...command,
        body: 'ignored projection',
        blocks: [
          { id: 'b1', kind: 'TEXT', text: '첫 문단' },
          { id: 'b2', kind: 'IMAGE', dataUrl: image, alt: '차트 스냅샷', width: 'full' },
          { id: 'b3', kind: 'TEXT', text: '둘째 문단' },
        ],
      } as ReportSave,
      actor,
    );
    expect(saved.report.body).toBe('첫 문단\n\n둘째 문단');
    expect(saved.report.blocks).toHaveLength(3);
    expect((await reports.get(id, actor)).blocks).toEqual(saved.report.blocks);
  });
  it('lists every revision and reopens a past version', async () => {
    const first = await reports.save(id, command, actor);
    const second = await reports.save(
      id,
      {
        ...command,
        requestId: randomUUID(),
        expectedRevision: first.report.revision,
        body: '본문 B',
        data: { mode: 'retain', fromRevision: first.report.revision },
      },
      actor,
    );
    expect(second.report.version).toBe(2);
    const versions = await reports.versions(id, actor);
    expect(versions.map(item => item.version)).toEqual([2, 1]);
    expect(versions[0].current).toBe(true);
    expect((await reports.get(id, actor, 1)).body).toBe(command.body);
    await expect(reports.get(id, actor, 3)).rejects.toThrow('찾을 수 없습니다');
  });
  it('asks the injected AI for a draft built from the frozen numbers', async () => {
    await reports.save(id, command, actor);
    aiMock.generate.mockResolvedValue('  초안 본문  ');
    const result = await reports.suggest(id, {}, actor);
    expect(result.suggestion).toBe('초안 본문');
    const request = aiMock.generate.mock.calls[0][0];
    expect(request.caller).toMatchObject({ userId: 7, feature: 'report-body' });
    expect(request.prompt).toContain('- Revenue · 상태가 완료');
  });
  describe('applying suggestions on save', () => {
    const at = '2026-10-30T00:00:00.000Z';
    const thread = async (reportId: string) => {
      const threadId = randomUUID();
      await db.manager.insert(ArtifactCommentThread, {
        id: threadId,
        artifactKind: 'report',
        artifactId: reportId,
        version: 1,
        anchorKind: 'whole',
        anchorStart: null,
        anchorEnd: null,
        anchorQuote: null,
        anchorPrefix: null,
        anchorSuffix: null,
        anchorBlockId: null,
        status: 'open',
        statusVersion: 0,
        createdBy: 8,
        authorKind: 'user',
        aiGrantId: null,
        aiClientName: null,
        createdAt: at,
        resolvedBy: null,
        resolvedAt: null,
      });
      return threadId;
    };
    const suggestion = async (
      reportId: string,
      threadId: string,
      status: 'open' | 'dismissed' = 'open',
    ) => {
      const suggestionId = randomUUID();
      await db.manager.insert(ArtifactSuggestion, {
        id: suggestionId,
        threadId,
        artifactId: reportId,
        baseVersion: 1,
        anchorStart: 0,
        anchorEnd: 4,
        anchorQuote: '본문 A',
        anchorPrefix: '',
        anchorSuffix: '',
        replacement: '본문 C',
        rationale: null,
        status,
        statusVersion: status === 'open' ? 0 : 1,
        createdBy: 8,
        authorKind: 'user',
        aiGrantId: null,
        aiClientName: null,
        createdAt: at,
        decidedBy: status === 'open' ? null : 7,
        decidedAt: status === 'open' ? null : at,
        appliedVersion: null,
      });
      return suggestionId;
    };
    const retain = (report: { revision: string }, ids?: string[]) => ({
      ...command,
      requestId: randomUUID(),
      expectedRevision: report.revision,
      body: '본문 C',
      data: { mode: 'retain' as const, fromRevision: report.revision },
      ...(ids ? { appliedSuggestionIds: ids } : {}),
    });

    it('marks open suggestions applied in the new version and resolves a thread only when none is left open', async () => {
      const first = await reports.save(id, command, actor);
      expect(first.appliedSuggestionIds).toEqual([]);
      const threadId = await thread(id);
      const [one, two] = [await suggestion(id, threadId), await suggestion(id, threadId)];
      const second = await reports.save(id, retain(first.report, [one]), actor);
      expect(second.report.version).toBe(2);
      expect(second.appliedSuggestionIds).toEqual([one]);
      expect(await db.manager.findOneBy(ArtifactSuggestion, { id: one })).toMatchObject({
        status: 'applied',
        appliedVersion: 2,
        decidedBy: 7,
        statusVersion: 1,
      });
      expect(await db.manager.findOneBy(ArtifactCommentThread, { id: threadId })).toMatchObject({
        status: 'open',
      });
      const third = await reports.save(id, retain(second.report, [two]), actor);
      expect(third.appliedSuggestionIds).toEqual([two]);
      expect(await db.manager.findOneBy(ArtifactCommentThread, { id: threadId })).toMatchObject({
        status: 'resolved',
        resolvedBy: 7,
        statusVersion: 1,
      });
    });

    it('skips dismissed, already applied and unknown ids without failing the save', async () => {
      const first = await reports.save(id, command, actor);
      const threadId = await thread(id);
      const open = await suggestion(id, threadId);
      const dismissed = await suggestion(id, threadId, 'dismissed');
      const unknown = randomUUID();
      const saved = await reports.save(id, retain(first.report, [dismissed, open, unknown]), actor);
      expect(saved.report.version).toBe(2);
      expect(saved.appliedSuggestionIds).toEqual([open]);
      expect(await db.manager.findOneBy(ArtifactSuggestion, { id: dismissed })).toMatchObject({
        status: 'dismissed',
        appliedVersion: null,
      });
      const again = await reports.save(id, retain(saved.report, [open]), actor);
      expect(again.report.version).toBe(3);
      expect(again.appliedSuggestionIds).toEqual([]);
      expect(await db.manager.findOneBy(ArtifactSuggestion, { id: open })).toMatchObject({
        appliedVersion: 2,
      });
    });

    it('replays the same applied ids, hashes them into the request only and keeps outcome unchanged', async () => {
      const first = await reports.save(id, command, actor);
      const threadId = await thread(id);
      const open = await suggestion(id, threadId);
      const request = retain(first.report, [open]);
      const saved = await reports.save(id, request, actor);
      const replay = await reports.save(id, request, actor);
      expect(replay).toEqual({ ...saved, replayed: true });
      expect(replay.appliedSuggestionIds).toEqual([open]);
      await expect(
        reports.save(id, { ...request, appliedSuggestionIds: [] }, actor),
      ).rejects.toThrow('같은 요청');
      await expect(
        reports.save(id, { ...request, appliedSuggestionIds: undefined }, actor),
      ).rejects.toThrow('같은 요청');
      const chunks = await db.manager.find(PrivateReportChunk, {
        where: { reportId: id, version: saved.report.version },
      });
      expect(chunks.map(chunk => chunk.payload).join('')).not.toContain('appliedSuggestionIds');
      expect(saved.report).not.toHaveProperty('appliedSuggestionIds');
      const outcome = await reports.outcome(id, request.requestId, dashboardId, actor);
      expect(outcome).toEqual({ status: 'committed', report: saved.report });
    });

    it('rejects duplicate or too many ids before writing', async () => {
      const first = await reports.save(id, command, actor);
      const same = randomUUID();
      await expect(reports.save(id, retain(first.report, [same, same]), actor)).rejects.toThrow(
        '보고서 요청',
      );
      const many = Array.from({ length: 21 }, () => randomUUID());
      await expect(reports.save(id, retain(first.report, many), actor)).rejects.toThrow(
        '보고서 요청',
      );
      expect(await db.manager.count(PrivateReportRevision, { where: { reportId: id } })).toBe(1);
    });
  });
});
