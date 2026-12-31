jest.mock('../ai/ai.service', () => ({ AiService: class {} }));
jest.mock('../ai/llm-gateway.service', () => ({ LlmGatewayService: class {} }));
jest.mock('../ai/ai-settings.service', () => ({ AiSettingsService: class {} }));
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { ServiceUnavailableException } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { BiService } from '../bi/bi.service';
import { metadataTransaction } from '../common/metadata-work';
import { Database } from '../database/entities/database.entity';
import {
  COMPANY_SETTINGS_ID,
  CompanySettings,
} from '../enterprise/entities/company-settings.entity';
import { EnterpriseMembership } from '../enterprise/entities/enterprise-membership.entity';
import { EnterpriseOrganization } from '../enterprise/entities/enterprise-organization.entity';
import { EnterpriseResourceGrant } from '../enterprise/entities/enterprise-resource-grant.entity';
import { EnterpriseResourcePolicyService } from '../enterprise/resource-policy.service';
import { McpScope } from '../mcp-oauth/config';
import { buildMcpServer, McpServerDeps } from '../mcp-oauth/mcp-server';
import { McpWeekReportService } from '../mcp-oauth/mcp-week-report.service';
import { Metric } from '../metric/entities/metric.entity';
import { MetricDeletionService } from '../metric/metric-deletion.service';
import { SourceAccessService } from '../ownership/source-access.service';
import { User } from '../user/entities/user.entity';
import { UserService } from '../user/user.service';
import { hashPassword } from '../utils/password.util';
import { copyArtifact } from './ai-artifact-copy';
import { AiArtifactShare } from './ai-artifact-share.entity';
import { AiArtifactSharingService } from './ai-artifact-sharing.service';
import { AiArtifactWeekReport } from './ai-artifact-week-report.entity';
import { AiArtifactWeekReportService } from './ai-artifact-week-report.service';
import { AiArtifactWeek } from './ai-artifact-week.entity';
import { AiArtifact } from './ai-artifact.entity';
import { AiArtifactsService } from './ai-artifacts.service';

const ORG = 7;
const SECRET = 987654321;
/** Thursday in Seoul and still Wednesday in UTC. */
const NOW = new Date('2026-12-30T20:00:00Z');
const THIS_WEEK = '2026-12-28';
const LAST_WEEK = '2026-12-21';

describe('numbers reported for a week in an artifact', () => {
  let db: DataSource, bi: BiService, reports: AiArtifactWeekReportService;
  let artifacts: AiArtifactsService, sharing: AiArtifactSharingService;
  /** maker owns the artifact and the source; mate may read the source; blind may not; low is a viewer. */
  let maker: number, mate: number, blind: number, low: number, stranger: number;
  let id: string, sourceId: number, sales: number, visits: number;
  let answers: jest.SpyInstance;
  const sessions: (() => Promise<void>)[] = [];

  const as = (actor: number) => ({ id: actor, authVersion: 0 });
  const person = async (name: string, role = 'editor') => {
    const user = await db.getRepository(User).save({
      userId: name,
      email: `${name}@example.com`,
      password: hashPassword('Leaver!1'),
    });
    await db
      .getRepository(EnterpriseMembership)
      .insert({ userId: user.id, organizationId: ORG, role: role as never, team: '' });
    return user.id;
  };
  const mayRead = (recipientId: number) =>
    db.getRepository(EnterpriseResourceGrant).save({
      resourceKind: 'source',
      resourceId: sourceId,
      recipientId,
      organizationId: ORG,
      ownerId: maker,
      version: 1,
      read: true,
      edit: false,
      publish: false,
      export: false,
    });
  const metric = async (label: string, definition = {}) =>
    (
      await db.getRepository(Metric).save({
        name: label,
        tableName: 'sales',
        expression: 'amount',
        aggregation: 'SUM',
        databaseId: sourceId,
        useYn: 'Y',
        definition: JSON.stringify({
          label,
          unit: '원',
          decimalPlaces: 2,
          definitionVersion: 1,
          ...definition,
        }),
      } as never as Metric)
    ).id;
  const values = (value: number | string | null, week = LAST_WEEK, complete = true) => ({
    values: {
      label: 'x',
      unit: null,
      decimalPlaces: 0,
      rows: [
        { name: '2026-12-14', value: 1 },
        { name: week, value },
      ],
      complete,
      calculationChangedAt: null,
      companyTimeZone: 'Asia/Seoul',
    },
    readAt: new Date(),
  });
  const report = (actor = maker, patch: { metricId?: number; week?: string } = {}) =>
    reports.report(
      id,
      patch.week ?? LAST_WEEK,
      { metricId: patch.metricId ?? sales, dateColumn: 'paid_at' },
      as(actor),
    );
  const list = (actor = maker, artifactId = id) => reports.list(artifactId, as(actor));
  const kept = () => db.getRepository(AiArtifactWeekReport).find();
  const share = (recipientId: number, permission: 'view' | 'edit' = 'view') =>
    sharing.share(maker, id, { recipientId, permission });
  const deleteMetric = async (metricId: number) => {
    const service = new MetricDeletionService(db);
    const { data } = await service.impact(metricId, maker);
    await service.remove(metricId, maker, {
      requestId: '3f2b8a52-6c1e-4a57-9d3a-1f0c6f6a9b10',
      expectedRevision: data.revision,
      expectedActorId: maker,
      expectedOrganizationId: ORG,
    });
    return data;
  };

  const connect = async (actorId: number, scopes: McpScope[], organizationId = ORG) => {
    const auth = {
      revalidate: jest.fn(),
      assertGrant: jest.fn(),
      runAuthorized: (_: unknown, run: (manager: EntityManager) => Promise<unknown>) =>
        metadataTransaction(db, run),
    };
    const server = buildMcpServer(
      { grantId: 'grant', actorId, authVersion: 0, organizationId, clientName: 'Spec', scopes },
      {
        auth,
        weekReports: new McpWeekReportService(db, reports, auth as never),
        webBase: 'http://web.test',
      } as unknown as McpServerDeps,
    );
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'spec', version: '1.0.0' });
    await server.connect(serverSide);
    await client.connect(clientSide);
    sessions.push(async () => {
      await client.close();
      await server.close();
    });
    return async (name: string, args: Record<string, unknown>) => {
      const result = (await client.callTool({ name, arguments: args })) as any;
      const text = result.content[0].text as string;
      return {
        isError: !!result.isError,
        text,
        json: result.isError ? tryJson(text) : JSON.parse(text),
      };
    };
  };
  const tryJson = (text: string) => {
    try {
      return JSON.parse(text);
    } catch {
      return undefined;
    }
  };
  const letExternalAiRead = (mcpReportedNumbers: boolean) =>
    db.getRepository(CompanySettings).update(COMPANY_SETTINGS_ID, { mcpReportedNumbers });

  beforeEach(async () => {
    process.env.BOOTSTRAP_ADMIN_USER_ID = 'maker';
    db = await new DataSource({
      type: 'sqlite',
      database: ':memory:',
      entities: [__dirname + '/../**/*.entity.ts', __dirname + '/../**/*.entities.ts'],
      synchronize: true,
    }).initialize();
    // Only now: TypeORM knows a column of dates by the Date class it was declared with.
    jest.useFakeTimers({
      now: NOW,
      doNotFake: [
        'hrtime',
        'nextTick',
        'performance',
        'queueMicrotask',
        'setImmediate',
        'clearImmediate',
        'setInterval',
        'clearInterval',
        'setTimeout',
        'clearTimeout',
      ],
    });
    await db.getRepository(EnterpriseOrganization).save({ id: ORG, name: 'Company' } as never);
    await db
      .getRepository(CompanySettings)
      .save({ id: COMPANY_SETTINGS_ID, timeZone: 'Asia/Seoul', mcpReportedNumbers: false });
    [maker, mate, blind] = [await person('maker'), await person('mate'), await person('blind')];
    [low, stranger] = [await person('low', 'viewer'), await person('stranger')];
    sourceId = (
      await db.getRepository(Database).save({
        name: 'shop',
        engine: 'pg',
        type: 'postgres',
        ownerId: maker,
        connectionConfig: '{}',
      } as never as Database)
    ).id;
    await mayRead(mate);
    await mayRead(low);
    [sales, visits] = [await metric('매출'), await metric('방문')];
    bi = new BiService(
      db,
      new SourceAccessService(db, new EnterpriseResourcePolicyService(db)),
      {} as never,
      {} as never,
    );
    answers = jest.spyOn(bi, 'readMetricValues').mockResolvedValue(values(SECRET));
    reports = new AiArtifactWeekReportService(db, bi);
    artifacts = new AiArtifactsService(db.getRepository(AiArtifact));
    sharing = new AiArtifactSharingService(db.getRepository(AiArtifactShare), bi);
    ({ id } = await artifacts.create({ actorId: maker }, ORG, {
      kind: 'html',
      title: 'Weekly',
      content: { html: `<script>[${sales}, ${visits}].map(id => vanillameta.metric(id))</script>` },
    }));
  });
  afterEach(async () => {
    for (const close of sessions.splice(0)) await close();
    await db.destroy();
    delete process.env.BOOTSTRAP_ADMIN_USER_ID;
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it('keeps the number of the week as it was, and shows it when the data has changed', async () => {
    const made = await report();
    expect(answers).toHaveBeenCalledWith(sales, { by: 'paid_at', per: 'week' }, maker, 0);
    answers.mockResolvedValue(values(1));
    expect(made).toEqual({
      kept: 'this',
      report: {
        metricId: sales,
        dateColumn: 'paid_at',
        week: LAST_WEEK,
        label: '매출',
        unit: '원',
        decimalPlaces: 2,
        value: SECRET,
        inProgress: false,
        reportedAt: NOW.toISOString(),
        reportedBy: 'maker',
        timeZone: 'Asia/Seoul',
        calculationChanged: false,
        metricDeleted: false,
      },
    });
    answers.mockClear();
    expect(await list()).toEqual({
      currentWeek: THIS_WEEK,
      timeZone: 'Asia/Seoul',
      timeZoneSet: true,
      canReport: true,
      reports: [made.report],
      hidden: 0,
    });
    expect(answers).not.toHaveBeenCalled();
  });

  it('tells a number, exact digits, zero and no data apart', async () => {
    for (const value of [0, '9007199254740993.10', null, -1.5]) {
      jest.setSystemTime(Date.now() + 1000);
      answers.mockResolvedValue(values(value));
      expect((await report()).report.value).toBe(value);
      expect((await list()).reports).toEqual([expect.objectContaining({ value })]);
    }
    jest.setSystemTime(Date.now() + 1000);
    answers.mockResolvedValue(values(5, '2026-12-07'));
    expect((await report()).report.value).toBeNull();
  });

  it('keeps nothing when the week could not be read', async () => {
    answers.mockResolvedValue(values(5, '2026-12-07', false));
    await expect(report()).rejects.toMatchObject({ status: 409 });
    answers.mockResolvedValue(values(NaN));
    await expect(report()).rejects.toMatchObject({ status: 422 });
    answers.mockRejectedValue(new ServiceUnavailableException());
    await expect(report()).rejects.toMatchObject({ status: 503 });
    expect(await kept()).toEqual([]);
  });

  it('takes this week and the one before in the zone of the company, and no value from the caller', async () => {
    // Monday in Seoul, still Sunday in UTC.
    jest.setSystemTime(new Date('2027-01-03T16:00:00Z'));
    answers.mockResolvedValue(values(3, '2027-01-04'));
    expect((await report(maker, { week: '2027-01-04' })).report.inProgress).toBe(true);
    await report(maker, { week: THIS_WEEK });
    for (const week of [LAST_WEEK, '2027-01-11', '2027-01-05', 'last'])
      await expect(report(maker, { week })).rejects.toMatchObject({ status: 400 });
    await expect(
      reports.report(
        id,
        THIS_WEEK,
        { metricId: sales, dateColumn: 'paid_at', value: 1 },
        as(maker),
      ),
    ).rejects.toMatchObject({ status: 400 });
    expect(await kept()).toHaveLength(2);
    // The mark is about when the number was read, so it stays after the week ends.
    jest.setSystemTime(new Date('2027-01-12T00:00:00Z'));
    expect((await list()).reports.map(({ week, inProgress }) => [week, inProgress])).toEqual([
      ['2027-01-04', true],
      [THIS_WEEK, false],
    ]);
  });

  it('refuses a day that is not a Monday and names the Monday that is meant', async () => {
    await report(maker, { week: THIS_WEEK });
    const refusal = {
      status: 400,
      message: expect.stringMatching(/2026-12-30.* 2026-12-28/),
    };
    await expect(report(maker, { week: '2026-12-30' })).rejects.toMatchObject(refusal);
    await expect(reports.list(id, as(maker), { week: '2026-12-30' })).rejects.toMatchObject(
      refusal,
    );
    for (const week of ['2026-02-30', '2026-13-01'])
      await expect(report(maker, { week })).rejects.toMatchObject({ status: 400 });
    expect(await kept()).toHaveLength(1);
  });

  it('keeps the number that was read last when an earlier read finishes later', async () => {
    let finish: (value: unknown) => void;
    answers.mockReturnValueOnce(new Promise(resolve => (finish = resolve)));
    const early = report();
    while (!finish || !answers.mock.calls.length)
      await new Promise(resolve => setImmediate(resolve));
    jest.setSystemTime(NOW.getTime() + 5000);
    answers.mockResolvedValue(values(2));
    expect(await report()).toMatchObject({ kept: 'this', report: { value: 2 } });
    finish({ ...values(1), readAt: NOW });
    expect(await early).toMatchObject({ kept: 'newer', report: { value: 2 } });
    expect(await kept()).toEqual([expect.objectContaining({ value: '2' })]);
  });

  it('lets only the owner or a teammate who may edit report, with a grade that writes and a right to the metric', async () => {
    await expect(report(stranger)).rejects.toMatchObject({ status: 404 });
    await share(mate, 'view');
    await expect(report(mate)).rejects.toMatchObject({ status: 403 });
    expect((await list(mate)).canReport).toBe(false);
    await share(mate, 'edit');
    expect((await list(mate)).canReport).toBe(true);
    expect((await report(mate)).report.reportedBy).toBe('mate');

    await share(blind, 'edit');
    await expect(report(blind)).rejects.toMatchObject({ status: 403 });
    await share(low, 'edit');
    expect((await list(low)).canReport).toBe(false);
    await expect(report(low)).rejects.toMatchObject({ status: 403 });
    expect(await kept()).toEqual([expect.objectContaining({ reportedBy: mate })]);
  });

  it('refuses what ended while the number was being read', async () => {
    await share(mate, 'edit');
    const during = async (change: () => Promise<unknown>) => {
      answers.mockImplementationOnce(async () => {
        await change();
        return values(SECRET);
      });
      return report(mate).then(
        () => 'kept',
        error => error.getStatus(),
      );
    };
    expect(await during(() => sharing.revoke(maker, id, String(mate)))).toBe(404);
    await share(mate, 'edit');
    const members = db.getRepository(EnterpriseMembership);
    const grade = (role: string) => members.update({ userId: mate }, { role: role as never });
    expect(await during(() => grade('viewer'))).toBe(403);
    await grade('editor');
    const grants = db.getRepository(EnterpriseResourceGrant);
    expect(await during(() => grants.delete({ recipientId: mate }))).toBe(403);
    await mayRead(mate);
    const metrics = db.getRepository(Metric);
    const definition = JSON.stringify({ label: '매출', decimalPlaces: 2, definitionVersion: 2 });
    expect(await during(() => metrics.update(sales, { definition }))).toBe(409);
    const settings = db.getRepository(CompanySettings);
    expect(await during(() => settings.update(COMPANY_SETTINGS_ID, { timeZone: 'UTC' }))).toBe(409);
    expect(await during(() => deleteMetric(sales))).toBe(403);
    expect(await kept()).toEqual([]);
  });

  it('never gives a reported value to a person without the right to the metric', async () => {
    await report();
    await expect(list(stranger)).rejects.toMatchObject({ status: 404 });
    await share(blind);
    const seen = await list(blind);
    expect(seen).toMatchObject({ reports: [], hidden: 1 });
    expect(JSON.stringify(seen)).not.toMatch(/매출|987654321/);

    await share(mate);
    expect((await list(mate)).reports).toHaveLength(1);
    await db.getRepository(EnterpriseResourceGrant).delete({ recipientId: mate });
    expect(await list(mate)).toMatchObject({ reports: [], hidden: 1 });
  });

  it('puts nothing of a report in a public link, in the artifact itself or in a copy', async () => {
    await report();
    await share(mate);
    const { token } = await sharing.createLink(maker, 0, id, { expiresAt: null });
    expect(JSON.stringify(await sharing.readLink(token))).not.toContain(String(SECRET));
    expect(JSON.stringify(await sharing.view(mate, id))).not.toContain(String(SECRET));
    await expect(reports.list(token, as(mate))).rejects.toMatchObject({ status: 400 });

    const copy = await metadataTransaction(db, manager =>
      copyArtifact(manager, { id: mate, kind: 'user', clientName: null }, { id }),
    );
    expect(await list(mate, copy.id)).toMatchObject({ reports: [], hidden: 0 });
    expect(await kept()).toHaveLength(1);
  });

  it('marks a number that was counted in another way', async () => {
    await report();
    await db.getRepository(Metric).update(sales, {
      definition: JSON.stringify({
        label: '순매출',
        unit: '',
        decimalPlaces: 0,
        definitionVersion: 2,
      }),
    });
    expect((await list()).reports).toEqual([
      expect.objectContaining({ value: SECRET, label: '순매출', calculationChanged: true }),
    ]);
  });

  it('keeps one number for a column, by whichever of its names it is reported', async () => {
    await report();
    const read = values(5);
    answers.mockResolvedValue({ ...read, values: { ...read.values, byName: 'paid_at' } });
    const named = { metricId: sales, dateColumn: '결제일' };
    const made = await reports.report(id, LAST_WEEK, named, as(maker));
    expect(made.report).toMatchObject({ dateColumn: 'paid_at', value: 5 });
    expect((await list()).reports).toHaveLength(1);
  });

  it('keeps the numbers of a deleted metric for those who may read its source, and takes no more', async () => {
    await report();
    await share(mate);
    await share(blind);
    expect((await deleteMetric(sales)).weekReports).toBe(1);
    expect((await list(mate)).reports).toEqual([
      expect.objectContaining({
        label: '매출',
        unit: '원',
        decimalPlaces: 2,
        value: SECRET,
        metricDeleted: true,
      }),
    ]);
    const unseen = await list(blind);
    expect(unseen).toMatchObject({ reports: [], hidden: 1 });
    expect(JSON.stringify(unseen)).not.toContain('매출');
    await expect(report()).rejects.toMatchObject({ status: 403 });
    expect(await kept()).toHaveLength(1);
  });

  it('names the date column as people do, also for a deleted metric, and only to who may read the source', async () => {
    const columns = [{ name: 'paid_at', label: '결제일', type: 'DATE' }];
    const names = jest.spyOn(bi, 'metricColumns').mockResolvedValue({ name: 'shop', columns });
    const read = values(SECRET);
    answers.mockResolvedValue({ ...read, values: { ...read.values, byLabel: '결제일' } });
    expect((await report()).report.dateColumnLabel).toBe('결제일');
    await share(mate);
    await share(blind);
    await deleteMetric(sales);
    expect((await list(mate)).reports).toEqual([
      expect.objectContaining({ dateColumnLabel: '결제일', metricDeleted: true }),
    ]);
    expect(JSON.stringify(await list(blind))).not.toContain('결제일');
    // The file was replaced by one without that column.
    names.mockResolvedValue({ name: 'shop', columns: [] });
    const [kept] = (await list(mate)).reports;
    expect(kept).toMatchObject({ dateColumn: 'paid_at', value: SECRET });
    expect(kept.dateColumnLabel).toBeUndefined();
  });

  it('goes with the artifact and with the account of its owner, and loses the name of a reporter who left', async () => {
    const users = new UserService(db.getRepository(User), {} as never, {} as never);
    const leave = async (actor: number, name: string) => {
      await db.getRepository(EnterpriseMembership).delete({ userId: actor });
      expect(await users.deleteUser(name, 'Leaver!1')).toBe('success');
    };
    await share(mate, 'edit');
    await report(mate);
    const other = await artifacts.create({ actorId: mate }, ORG, {
      kind: 'html',
      title: 'Of mate',
      content: { html: `<script>vanillameta.metric(${sales})</script>` },
    });
    await reports.report(other.id, LAST_WEEK, { metricId: sales, dateColumn: 'paid_at' }, as(mate));
    await leave(mate, 'mate');
    expect((await list()).reports).toEqual([
      expect.objectContaining({ value: SECRET, reportedBy: null }),
    ]);
    expect(await kept()).toEqual([expect.objectContaining({ artifactId: id, reportedBy: null })]);

    await artifacts.delete({ actorId: maker }, { id, expectedRevision: 1 });
    expect(await kept()).toEqual([]);
  });

  it('counts as a delivery of the week while the artifact is shared or linked', async () => {
    const events = async () =>
      (await db.getRepository(AiArtifactWeek).findBy({ artifactId: id }))
        .map(({ week, event }) => `${week} ${event}`)
        .filter(row => row.startsWith('2027'))
        .sort();
    await share(mate);
    const { token } = await sharing.createLink(maker, 0, id, { expiresAt: null });
    expect(token).toBeTruthy();
    // Monday in Seoul, still Sunday of the week before in UTC, which this record counts in.
    jest.setSystemTime(new Date('2027-01-11T16:00:00Z'));
    answers.mockResolvedValue(values(1, '2027-01-04'));
    await report(maker, { week: '2027-01-04' });
    expect(await events()).toEqual(['2027-01-11 shared']);

    await sharing.revoke(maker, id, String(mate));
    jest.setSystemTime(new Date('2027-01-18T16:00:00Z'));
    await report(maker, { week: '2027-01-11' });
    expect(await events()).toEqual(['2027-01-11 shared', '2027-01-18 linked']);

    await sharing.revokeLink(maker, id);
    jest.setSystemTime(new Date('2027-01-25T16:00:00Z'));
    await report(maker, { week: '2027-01-18' });
    expect(await events()).toHaveLength(2);
  });

  describe('through MCP', () => {
    const metrics = () => [sales, visits].map(metricId => ({ metricId, dateColumn: 'paid_at' }));

    it('reports the week before by default, each metric with its own outcome and no value', async () => {
      const call = await connect(maker, ['week-reports:write']);
      answers.mockImplementation(async metricId => {
        if (metricId === visits) throw new Error('password=hunter2');
        return values(SECRET);
      });
      const { json, text } = await call('vm_report_week', { id, metrics: metrics() });
      expect(json).toEqual({
        id,
        week: LAST_WEEK,
        metrics: [
          {
            metricId: sales,
            dateColumn: 'paid_at',
            label: '매출',
            inProgress: false,
            outcome: 'reported',
          },
          {
            metricId: visits,
            dateColumn: 'paid_at',
            outcome: 'failed',
            reason: expect.any(String),
          },
        ],
        url: `http://web.test/ai-artifacts/${id}`,
      });
      expect(text).not.toMatch(/987654321|hunter2/);
      expect((await list()).reports).toHaveLength(1);
    });

    it('answers before a proxy gives up: after two minutes it tries no other metric and says so', async () => {
      const call = await connect(maker, ['week-reports:write']);
      answers.mockImplementation(async () => {
        jest.setSystemTime(Date.now() + 121_000);
        return values(SECRET);
      });
      const { json } = await call('vm_report_week', { id, metrics: metrics() });
      expect(json.metrics).toMatchObject([
        { metricId: sales, outcome: 'reported' },
        { metricId: visits, outcome: 'failed', reason: expect.stringContaining('Not tried') },
      ]);
      expect((await list()).reports).toHaveLength(1);
    });

    it('refuses the whole call for a grade that may not write, another organization or no edit right', async () => {
      await share(low, 'edit');
      await share(mate, 'view');
      const args = { id, metrics: metrics() };
      const failure = async (actor: number, organizationId = ORG) =>
        (
          await (
            await connect(actor, ['week-reports:write'], organizationId)
          )('vm_report_week', args)
        ).json.error.code;
      expect(await failure(low)).toBe('FORBIDDEN');
      expect(await failure(mate)).toBe('FORBIDDEN');
      expect(await failure(stranger)).toBe('NOT_FOUND');
      expect(await failure(maker, 8)).toBe('FORBIDDEN');
      expect(await kept()).toEqual([]);
    });

    it('says why in words that an AI can act on, and keeps nothing', async () => {
      await share(mate, 'view');
      const [own, other] = [
        await connect(maker, ['week-reports:write']),
        await connect(mate, ['week-reports:write']),
      ];
      const { error } = (await other('vm_report_week', { id, metrics: metrics() })).json;
      expect(error.message).toMatch(/needs the right to edit/);
      const closed = await own('vm_report_week', { id, week: '2026-12-14', metrics: metrics() });
      expect(closed.json.error).toMatchObject({
        code: 'INVALID',
        message: expect.stringMatching(/^week: .*\(2026-12-21\).*\(2026-12-28\)/),
      });
      const unread = await metric('비용');
      const { json } = await own('vm_report_week', {
        id,
        metrics: [{ metricId: unread, dateColumn: 'paid_at' }],
      });
      expect(json.metrics).toMatchObject([
        { outcome: 'failed', reason: expect.stringContaining('does not read this metric') },
      ]);
      expect(await kept()).toEqual([]);
    });

    it('never gives an AI a reported value while the switch is off, and says who can turn it on', async () => {
      await report();
      const call = await connect(maker, ['week-reports:read']);
      const off = await call('vm_read_week_reports', { id });
      expect(off.isError).toBe(true);
      expect(off.json.error).toMatchObject({
        code: 'FORBIDDEN',
        message: expect.stringContaining(
          'an administrator must turn this on, on the organization page',
        ),
      });
      expect(off.text).not.toMatch(/987654321|매출/);

      await letExternalAiRead(true);
      expect((await call('vm_read_week_reports', { id, week: LAST_WEEK })).json).toMatchObject({
        currentWeek: THIS_WEEK,
        reports: [{ label: '매출', value: SECRET, week: LAST_WEEK, metricDeleted: false }],
        hidden: 0,
      });
      expect((await call('vm_read_week_reports', { id, week: THIS_WEEK })).json.reports).toEqual(
        [],
      );

      await letExternalAiRead(false);
      expect((await call('vm_read_week_reports', { id })).text).not.toMatch(/987654321|매출/);
    });

    it('refuses a day that is not a Monday, for a report and for a read, and names the Monday', async () => {
      await letExternalAiRead(true);
      await report(maker, { week: THIS_WEEK });
      const call = await connect(maker, ['week-reports:write', 'week-reports:read']);
      for (const [tool, args] of [
        ['vm_report_week', { id, week: '2026-12-30', metrics: metrics() }],
        ['vm_read_week_reports', { id, week: '2026-12-30' }],
      ] as const)
        expect((await call(tool, args)).json.error).toMatchObject({
          code: 'INVALID',
          detail: expect.stringContaining(THIS_WEEK),
        });
      expect(await kept()).toHaveLength(1);
    });

    it('gives the AI of a person the same as that person sees', async () => {
      await report();
      await letExternalAiRead(true);
      await share(blind);
      const seen = await (
        await connect(blind, ['week-reports:read'])
      )('vm_read_week_reports', { id });
      expect(seen.json).toMatchObject({ reports: [], hidden: 1 });
      expect(seen.text).not.toMatch(/987654321|매출/);
      for (const [actor, organizationId] of [
        [stranger, ORG],
        [maker, 8],
      ]) {
        const call = await connect(actor, ['week-reports:read'], organizationId);
        expect((await call('vm_read_week_reports', { id })).json.error.code).toBe('NOT_FOUND');
      }
    });
  });
});
