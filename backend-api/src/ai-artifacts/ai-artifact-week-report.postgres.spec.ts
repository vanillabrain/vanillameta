jest.mock('../ai/ai.service', () => ({ AiService: class {} }));
jest.mock('../ai/llm-gateway.service', () => ({ LlmGatewayService: class {} }));
jest.mock('../ai/ai-settings.service', () => ({ AiSettingsService: class {} }));
import { randomBytes, randomUUID } from 'crypto';
import { DataSource, EntityManager } from 'typeorm';
import { BiService } from '../bi/bi.service';
import { ConnectionService } from '../connection/connection.service';
import { DatabaseOptimizerFactory } from '../connection/database-optimizers/database-optimizer-factory';
import { PostgreSQLOptimizer } from '../connection/database-optimizers/postgresql-optimizer';
import { Database } from '../database/entities/database.entity';
import { lockSourceActor, sourceWriteTransaction } from '../database/source-write-lock';
import {
  COMPANY_SETTINGS_ID,
  CompanySettings,
} from '../enterprise/entities/company-settings.entity';
import { EnterpriseMembership } from '../enterprise/entities/enterprise-membership.entity';
import { EnterpriseResourceGrant } from '../enterprise/entities/enterprise-resource-grant.entity';
import { EnterpriseResourcePolicyService } from '../enterprise/resource-policy.service';
import { Metric } from '../metric/entities/metric.entity';
import { MetricDeletionService } from '../metric/metric-deletion.service';
import { lockMetricSources, lockMetricWrite } from '../metric/metric-write-lock';
import { SourceAccessService } from '../ownership/source-access.service';
import { User } from '../user/entities/user.entity';
import { UserService } from '../user/user.service';
import { hashPassword } from '../utils/password.util';
import { AiArtifactShare } from './ai-artifact-share.entity';
import { AiArtifactSharingService } from './ai-artifact-sharing.service';
import { AiArtifactWeekReport } from './ai-artifact-week-report.entity';
import { AiArtifactWeekReportService } from './ai-artifact-week-report.service';
import { AiArtifact } from './ai-artifact.entity';
import { AiArtifactsService } from './ai-artifacts.service';

// Opt-in against a throwaway PostgreSQL, same switches as ai-artifact-sharing.postgres.spec.ts.
// METADATA_DB_TYPE=postgres VM_MIGRATE_PROD_POSTGRES_PORT=55432 VM_MIGRATE_PROD_POSTGRES_PASSWORD=... npm test -- ai-artifact-week-report.postgres
const suite = process.env.VM_MIGRATE_PROD_POSTGRES_PORT ? describe : describe.skip;
const ORG = 7;

suite('numbers reported for a week, on PostgreSQL', () => {
  jest.setTimeout(60000);
  const schema = 'vm_week_report_' + randomBytes(8).toString('hex');
  const connection = {
    type: 'postgres' as const,
    host: process.env.VM_MIGRATE_PROD_POSTGRES_HOST || '127.0.0.1',
    port: Number(process.env.VM_MIGRATE_PROD_POSTGRES_PORT),
    username: process.env.VM_MIGRATE_PROD_POSTGRES_USER || 'postgres',
    password: process.env.VM_MIGRATE_PROD_POSTGRES_PASSWORD,
    database: process.env.VM_MIGRATE_PROD_POSTGRES_DB || 'postgres',
  };
  let admin: DataSource, db: DataSource, connections: ConnectionService, bi: BiService;
  let artifacts: AiArtifactsService, sharing: AiArtifactSharingService;
  let reports: AiArtifactWeekReportService;
  let maker: number, mate: number, sourceId: number;
  let id: string, metricId: number, week: string;

  const as = (actor: number) => ({ id: actor, authVersion: 0 });
  const person = async (name: string) => {
    const user = await db.getRepository(User).save({
      userId: name,
      email: `${name}@example.com`,
      password: hashPassword('Leaver!1'),
    });
    await db
      .getRepository(EnterpriseMembership)
      .insert({ userId: user.id, organizationId: ORG, role: 'editor' as never, team: '' });
    return user.id;
  };
  const grant = (recipientId: number) =>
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
  const makeMetric = async () =>
    (
      await bi.createMetric(
        {
          sourceId,
          schemaName: schema,
          tableName: 'sales',
          label: `매출 ${randomUUID()}`,
          aggregation: 'SUM',
          column: 'amount',
          unit: '원',
          decimalPlaces: 2,
          numberNotation: 'plain',
        },
        maker,
        0,
      )
    ).id;
  const makeArtifact = async (ownerId: number) =>
    (
      await artifacts.create({ actorId: ownerId }, ORG, {
        kind: 'html',
        title: 'Weekly',
        content: { html: '<script>vanillameta.metric(pick())</script>' },
      })
    ).id;
  const answer = (value: number | null, readAt = new Date()) => ({
    values: {
      label: '',
      unit: null,
      decimalPlaces: 0,
      rows: [{ name: week, value }],
      complete: true,
      calculationChangedAt: null,
      companyTimeZone: 'Asia/Seoul',
    },
    readAt,
  });
  const report = (actor = mate, artifactId = id) =>
    reports.report(artifactId, week, { metricId, dateColumn: 'ordered_on' }, as(actor));
  const rows = () => db.getRepository(AiArtifactWeekReport).find();
  const outcome = (work: Promise<unknown>) =>
    work.then(
      () => 'done',
      error => error.getStatus?.() ?? error,
    );
  const removeMetric = async () => {
    const service = new MetricDeletionService(db);
    const { data } = await service.impact(metricId, maker);
    return () =>
      service.remove(metricId, maker, {
        requestId: randomUUID(),
        expectedRevision: data.revision,
        expectedActorId: maker,
        expectedOrganizationId: ORG,
      });
  };
  /** Waits until `count` connections of this spec wait for a lock. */
  const waiting = async (count: number) => {
    for (let attempt = 0; attempt < 200; attempt++) {
      const [{ blocked }] = await admin.query(
        `SELECT count(*)::int AS blocked FROM pg_stat_activity
         WHERE application_name = $1 AND cardinality(pg_blocking_pids(pid)) > 0`,
        [schema],
      );
      if (blocked >= count) return;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    throw new Error(`${count} connections never waited`);
  };
  /** Runs `lock` in a transaction of its own and keeps what it took until the returned function is called. */
  const holding = async (lock: (manager: EntityManager) => Promise<unknown>) => {
    const runner = db.createQueryRunner();
    await runner.startTransaction();
    await lock(runner.manager);
    return async () => {
      await runner.commitTransaction();
      await runner.release();
    };
  };
  const lockTheArtifact = (manager: EntityManager) =>
    manager.query('SELECT 1 FROM ai_artifact WHERE id = $1 FOR UPDATE', [id]);
  const lockTheSource = (manager: EntityManager) =>
    manager.query('SELECT 1 FROM database WHERE id = $1 FOR UPDATE', [sourceId]);

  beforeAll(async () => {
    admin = await new DataSource(connection).initialize();
    await admin.query(`CREATE SCHEMA "${schema}"`);
    await admin.query(`CREATE TABLE "${schema}".sales (amount numeric(20,2), ordered_on date)`);
    db = await new DataSource({
      ...connection,
      schema,
      uuidExtension: 'pgcrypto' as const,
      applicationName: schema,
      extra: {
        options: `-c search_path=${schema},public -c enable_seqscan=off -c enable_bitmapscan=off`,
      },
      entities: [__dirname + '/../**/*.entity.ts', __dirname + '/../**/*.entities.ts'],
      synchronize: true,
    }).initialize();
    await db
      .getRepository(CompanySettings)
      .save({ id: COMPANY_SETTINGS_ID, timeZone: 'Asia/Seoul' });
    maker = await person('maker');
    mate = await person('mate');
    sourceId = (
      await db.getRepository(Database).save({
        name: 'shop',
        engine: 'pg',
        type: 'postgres',
        ownerId: maker,
        connectionConfig: JSON.stringify({
          client: 'pg',
          connection: {
            host: connection.host,
            port: connection.port,
            database: connection.database,
            user: connection.username,
            password: connection.password,
          },
        }),
      } as never as Database)
    ).id;
    await grant(mate);
    connections = new ConnectionService(
      db.getRepository(Database),
      { emitTo: jest.fn() } as never,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      new DatabaseOptimizerFactory(
        {} as never,
        new PostgreSQLOptimizer(),
        {} as never,
        {} as never,
        {} as never,
        {} as never,
      ),
    );
    const access = new SourceAccessService(db, new EnterpriseResourcePolicyService(db));
    bi = new BiService(db, access, connections, {} as never);
    reports = new AiArtifactWeekReportService(db, bi);
    artifacts = new AiArtifactsService(db.getRepository(AiArtifact));
    sharing = new AiArtifactSharingService(db.getRepository(AiArtifactShare), bi);
    week = (await reports.weeks()).previous;
    await admin.query(
      `INSERT INTO "${schema}".sales VALUES (90071992547409.91, $1), (0.02, $1::date + 6), (5, $1::date + 7)`,
      [week],
    );
  });
  beforeEach(async () => {
    metricId = await makeMetric();
    id = await makeArtifact(maker);
    await sharing.share(maker, id, { recipientId: mate, permission: 'edit' });
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    await db.getRepository(AiArtifactWeekReport).clear();
  });
  afterAll(async () => {
    if (sourceId) await connections?.removeKnex(sourceId);
    await db?.destroy();
    await admin?.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await admin?.destroy();
  });

  it('keeps the number of the week from the company database, digit for digit', async () => {
    const { report: made } = await report();
    expect(made).toMatchObject({ week, timeZone: 'Asia/Seoul', reportedBy: 'mate' });
    expect(String(made.value)).toBe('90071992547409.93');
    await admin.query(`INSERT INTO "${schema}".sales VALUES (1, $1)`, [week]);
    expect((await reports.list(id, as(maker))).reports).toEqual([made]);
  });

  it('gives a report that joins a running read the time at which that read began', async () => {
    let start: () => void;
    const gate = new Promise<void>(resolve => (start = resolve));
    const readDatabase = connections.readDatabase.bind(connections);
    const read = jest.spyOn(connections, 'readDatabase').mockImplementation(async (source, run) => {
      const answer = await readDatabase(source, run);
      await gate;
      return answer;
    });
    const first = report();
    while (!read.mock.calls.length) await new Promise(resolve => setTimeout(resolve, 5));
    const running = new Date().toISOString();
    await new Promise(resolve => setTimeout(resolve, 20));
    const second = report(maker);
    await new Promise(resolve => setTimeout(resolve, 300));
    start();
    const [one, two] = await Promise.all([first, second]);
    expect(read).toHaveBeenCalledTimes(1);
    expect(one.report.reportedAt <= running).toBe(true);
    expect(two.report.reportedAt).toBe(one.report.reportedAt);
    expect([one.kept, two.kept]).toEqual(['this', 'this']);
  });

  it('keeps the number read last when two reports save in the reverse order', async () => {
    let finish: (value: unknown) => void;
    const begun = new Date();
    const read = jest
      .spyOn(bi, 'readMetricValues')
      .mockReturnValueOnce(new Promise(resolve => (finish = resolve)) as never)
      .mockImplementationOnce(async () => answer(2));
    const early = report();
    while (!read.mock.calls.length) await new Promise(resolve => setTimeout(resolve, 5));
    await new Promise(resolve => setTimeout(resolve, 5));
    expect(await report(maker)).toMatchObject({ kept: 'this', report: { value: 2 } });
    finish(answer(1, begun));
    expect(await early).toMatchObject({
      kept: 'newer',
      report: { value: 2, reportedBy: 'maker' },
    });
    expect(await rows()).toEqual([expect.objectContaining({ value: '2' })]);
  });

  it('keeps the number read last when two saves meet at the same artifact', async () => {
    const release = await holding(lockTheArtifact);
    jest
      .spyOn(bi, 'readMetricValues')
      .mockResolvedValueOnce(answer(1, new Date(Date.now() - 1000)))
      .mockResolvedValueOnce(answer(2));
    const first = report();
    await waiting(1);
    const second = report(maker);
    await waiting(2);
    await release();
    expect(await Promise.all([outcome(first), outcome(second)])).toEqual(['done', 'done']);
    expect(await rows()).toEqual([expect.objectContaining({ value: '2', reportedBy: maker })]);
  });

  /** Each change waits at the lock first and the report behind it, and then the other way around. */
  const race = async (
    lock: (manager: EntityManager) => Promise<unknown>,
    change: () => Promise<unknown>,
    isChangeFirst: boolean,
    actor = mate,
  ) => {
    jest.spyOn(bi, 'readMetricValues').mockResolvedValue(answer(1));
    const release = await holding(lock);
    const start = [() => outcome(change()), () => outcome(report(actor))];
    if (!isChangeFirst) start.reverse();
    const first = start[0]();
    await waiting(1);
    const second = start[1]();
    await waiting(2);
    await release();
    const done = await Promise.all([first, second]);
    return isChangeFirst
      ? { changed: done[0], reported: done[1] }
      : { changed: done[1], reported: done[0] };
  };

  it('leaves no new number of a metric that was deleted first, and keeps one that was reported first', async () => {
    const remove = await removeMetric();
    expect(await race(lockTheSource, remove, true)).toEqual({ changed: 'done', reported: 403 });
    expect(await rows()).toEqual([]);

    metricId = await makeMetric();
    const removeNext = await removeMetric();
    expect(await race(lockTheSource, removeNext, false)).toEqual({
      changed: 'done',
      reported: 'done',
    });
    expect((await reports.list(id, as(mate))).reports).toEqual([
      expect.objectContaining({ metricId, value: 1, metricDeleted: true }),
    ]);
  });

  it('never keeps a number under a calculation it was not read with', async () => {
    // As a change of the calculation saves it: the account, the source, the metric.
    const redefine = () =>
      sourceWriteTransaction(db, async manager => {
        await lockSourceActor(manager, maker, 0);
        await lockMetricSources(manager, [sourceId]);
        const metric = await lockMetricWrite(manager, metricId);
        const definition = { ...JSON.parse(metric.definition), definitionVersion: 2 };
        await manager.update(Metric, metricId, { definition: JSON.stringify(definition) });
      });
    expect(await race(lockTheSource, redefine, true)).toEqual({ changed: 'done', reported: 409 });
    expect(await rows()).toEqual([]);

    metricId = await makeMetric();
    expect(await race(lockTheSource, redefine, false)).toEqual({
      changed: 'done',
      reported: 'done',
    });
    expect((await reports.list(id, as(maker))).reports).toEqual([
      expect.objectContaining({ calculationChanged: true }),
    ]);
  });

  it('takes nothing from a person whose share ended first', async () => {
    const revoke = () => sharing.revoke(maker, id, String(mate));
    expect(await race(lockTheArtifact, revoke, true)).toEqual({ changed: 'done', reported: 404 });
    expect(await rows()).toEqual([]);

    await sharing.share(maker, id, { recipientId: mate, permission: 'edit' });
    expect(await race(lockTheArtifact, revoke, false)).toEqual({
      changed: 'done',
      reported: 'done',
    });
    await expect(reports.list(id, as(mate))).rejects.toMatchObject({ status: 404 });
  });

  it('leaves no number behind when the artifact is deleted, whoever is first', async () => {
    const remove = () => artifacts.delete({ actorId: maker }, { id, expectedRevision: 1 });
    expect(await race(lockTheArtifact, remove, true)).toEqual({ changed: 'done', reported: 404 });
    expect(await rows()).toEqual([]);

    id = await makeArtifact(maker);
    await sharing.share(maker, id, { recipientId: mate, permission: 'edit' });
    expect(await race(lockTheArtifact, remove, false)).toEqual({
      changed: 'done',
      reported: 'done',
    });
    expect(await rows()).toEqual([]);
  });

  const leave = async (name: string, actor: number) => {
    // An account leaves its organization before it can be deleted.
    await db.getRepository(EnterpriseMembership).delete({ userId: actor });
    return () =>
      new UserService(db.getRepository(User), {} as never, {} as never).deleteUser(
        name,
        'Leaver!1',
      );
  };

  it('leaves no number of an account that is deleted while it reports', async () => {
    for (const isChangeFirst of [true, false]) {
      const name = `leaver${isChangeFirst}`;
      const leaver = await person(name);
      await grant(leaver);
      id = await makeArtifact(leaver);
      const lockTheLeaver = (manager: EntityManager) =>
        manager.query('SELECT 1 FROM "user" WHERE id = $1 FOR UPDATE', [leaver]);
      const { changed, reported } = await race(
        lockTheLeaver,
        await leave(name, leaver),
        isChangeFirst,
        leaver,
      );
      expect(changed).toBe('done');
      // Outside the organization its own source is closed to it too.
      expect(reported).toBe(403);
      expect(await rows()).toEqual([]);
    }
  });

  it('lets an artifact and the account that reported in it be deleted at the same time', async () => {
    const reporter = await person('reporter');
    const stays = await makeArtifact(maker);
    // Written from the last key to the first, so that reading by key and by table meet in the middle.
    for (const artifactId of [id, stays])
      await db.query(
        `INSERT INTO ai_artifact_week_report ("artifactId", "metricId", "dateColumn", week, "timeZone", "readAt", "reportedBy")
         SELECT $1, n, 'day', $2, 'UTC', '2026', $3 FROM generate_series(9, 1, -1) n`,
        [artifactId, week, reporter],
      );
    const deleteAccount = await leave('reporter', reporter);
    const release = await holding(manager =>
      manager.query(
        'SELECT 1 FROM ai_artifact_week_report WHERE "artifactId" = $1 AND "metricId" = 5 FOR UPDATE',
        [id],
      ),
    );
    const account = outcome(deleteAccount());
    await waiting(1);
    const artifact = outcome(artifacts.delete({ actorId: maker }, { id, expectedRevision: 1 }));
    await waiting(2);
    await release();
    expect(await Promise.all([account, artifact])).toEqual(['done', 'done']);
    const left = await rows();
    expect(left).toHaveLength(9);
    expect(left.every(row => row.artifactId === stays && row.reportedBy === null)).toBe(true);
  });
});
