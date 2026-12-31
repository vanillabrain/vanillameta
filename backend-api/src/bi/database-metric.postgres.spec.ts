jest.mock('../ai/ai.service', () => ({ AiService: class {} }));
jest.mock('../ai/llm-gateway.service', () => ({ LlmGatewayService: class {} }));
jest.mock('../ai/ai-settings.service', () => ({ AiSettingsService: class {} }));

import { ForbiddenException } from '@nestjs/common';
import { randomBytes } from 'crypto';
import { AddressInfo, Socket, createServer } from 'net';
import { DataSource } from 'typeorm';
import { metricsBlock } from '../ai-artifacts/ai-artifact-metrics';
import { ConnectionService } from '../connection/connection.service';
import { DatabaseOptimizerFactory } from '../connection/database-optimizers/database-optimizer-factory';
import { PostgreSQLOptimizer } from '../connection/database-optimizers/postgresql-optimizer';
import { StudioCreationService } from '../dashboard-studio/studio-creation.service';
import { Database } from '../database/entities/database.entity';
import {
  COMPANY_SETTINGS_ID,
  CompanySettings,
} from '../enterprise/entities/company-settings.entity';
import { EnterpriseMembership } from '../enterprise/entities/enterprise-membership.entity';
import { EnterpriseResourceGrant } from '../enterprise/entities/enterprise-resource-grant.entity';
import { EnterpriseResourcePolicyService } from '../enterprise/resource-policy.service';
import { Metric } from '../metric/entities/metric.entity';
import { metricDeletionRevision } from '../metric/metric-deletion.service';
import { MetricService } from '../metric/metric.service';
import { SourceAccessService } from '../ownership/source-access.service';
import { User } from '../user/entities/user.entity';
import { encryptConnectionConfig } from '../utils/crypto.util';
import { BiService } from './bi.service';
import { metricProposal } from './metric-proposal';
import { BOUNDARY_ZONES, WEEK_BOUNDARIES, weeksIn } from './week-boundary.fixture';

// Opt-in against a throwaway PostgreSQL, same switches as artifacts.postgres.spec.ts.
// METADATA_DB_TYPE=postgres VM_MIGRATE_PROD_POSTGRES_PORT=55432 VM_MIGRATE_PROD_POSTGRES_PASSWORD=... npm test -- database-metric.postgres
const suite = process.env.VM_MIGRATE_PROD_POSTGRES_PORT ? describe : describe.skip;

const OWNER = 1;
const GRANTEE = 2;
const OUTSIDER = 3;

/** branch, amount, id-like number beyond 2^53, real, ordered on, paid at (an instant), wall clock. */
const SALES: [string | null, string | null, string, number, string | null, string, string][] = [
  [
    '서울',
    '10.10',
    '9007199254740993',
    0.1,
    '2026-02-28',
    '2026-03-01T14:59:59Z',
    '2026-03-01 23:59:59',
  ],
  ['서울', '0.20', '1', 0.2, '2026-03-01', '2026-03-01T15:00:00Z', '2026-03-02 00:00:00'],
  ['부산', '-3.35', '2', 0.3, '2026-03-02', '2026-03-08T14:59:59Z', '2026-03-08 12:00:00'],
  ['제주', null, '3', 0.4, null, '2026-03-08T15:00:00Z', '2026-03-09 00:00:00'],
  [null, '1000000.00', '4', 0.5, '2026-03-02', '2026-04-01T00:00:00Z', '2026-04-01 09:00:00'],
];

suite('saved metrics of a company PostgreSQL', () => {
  jest.setTimeout(60000);
  const tag = randomBytes(6).toString('hex');
  const [metadata, shop, hidden, reader] = ['meta', 'Shop ', 'hidden', 'reader'].map(
    name => `${name}_${tag}`,
  );
  const connection = {
    type: 'postgres' as const,
    host: process.env.VM_MIGRATE_PROD_POSTGRES_HOST || '127.0.0.1',
    port: Number(process.env.VM_MIGRATE_PROD_POSTGRES_PORT),
    username: process.env.VM_MIGRATE_PROD_POSTGRES_USER || 'postgres',
    password: process.env.VM_MIGRATE_PROD_POSTGRES_PASSWORD,
    database: process.env.VM_MIGRATE_PROD_POSTGRES_DB || 'postgres',
  };
  const odd = 'odd "name"? 1.0';
  let admin: DataSource, db: DataSource, connections: ConnectionService, bi: BiService;
  let source: number;

  const wrongly = async (work: Promise<unknown>) => {
    const error = await work.then(
      () => undefined,
      reason => reason,
    );
    if (!error?.getStatus) throw error ?? new Error('it did not fail');
    expect(JSON.stringify(error.getResponse())).not.toMatch(/select|127\.0\.0\.1|secret|_\w{12}/i);
    return { status: error.getStatus(), code: error.getResponse().code };
  };
  const make = async (body = {}, actor = OWNER) =>
    (
      await bi.createMetric(
        {
          sourceId: source,
          schemaName: shop,
          tableName: 'sales',
          label: '매출',
          aggregation: 'SUM',
          column: 'amount',
          unit: '원',
          decimalPlaces: 2,
          numberNotation: 'plain',
          ...body,
        },
        actor,
        0,
      )
    ).id;
  const rows = async (id: number, by = {}, actor = OWNER) =>
    (await bi.metricValues(id, by, actor, 0)).rows;
  const byName = async (id: number, by = {}) =>
    Object.fromEntries((await rows(id, by)).map(({ name, value }) => [String(name), value]));
  const grant = (rights = {}) =>
    db.getRepository(EnterpriseResourceGrant).save({
      resourceKind: 'source',
      resourceId: source,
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
  const companyZone = (timeZone: string | null) =>
    db.getRepository(CompanySettings).save({ id: COMPANY_SETTINGS_ID, timeZone });
  const running = async () =>
    (
      await admin.query(
        `SELECT count(*)::int AS count FROM pg_stat_activity WHERE usename = $1 AND state = 'active'`,
        [reader],
      )
    )[0].count;

  beforeAll(async () => {
    admin = await new DataSource(connection).initialize();
    for (const schema of [metadata, shop, hidden]) await admin.query(`CREATE SCHEMA "${schema}"`);
    await admin.query(`CREATE ROLE "${reader}" LOGIN PASSWORD 'secret'`);
    // An account can have its own way of writing dates.
    await admin.query(`ALTER ROLE "${reader}" SET DateStyle = 'German'`);
    await admin.query(`GRANT USAGE ON SCHEMA "${shop}" TO "${reader}"`);
    await admin.query(
      `CREATE TABLE "${shop}".sales (branch text, amount numeric(14,2), big bigint, approx real,
         ordered_on date, paid_at timestamptz, wall timestamp, note json)`,
    );
    for (const sale of SALES)
      await admin.query(`INSERT INTO "${shop}".sales VALUES ($1, $2, $3, $4, $5, $6, $7)`, sale);
    const oddColumn = `"${odd.replace(/"/g, '""')}"`;
    await admin.query(`CREATE TABLE "${shop}".${oddColumn} (${oddColumn} int, flag boolean)`);
    await admin.query(`INSERT INTO "${shop}".${oddColumn} VALUES (1, true), (2, true), (4, null)`);
    await admin.query(`CREATE TABLE "${shop}".weeks (at timestamptz)`);
    for (const { at } of WEEK_BOUNDARIES)
      await admin.query(`INSERT INTO "${shop}".weeks VALUES ($1)`, [at]);
    await admin.query(`CREATE TABLE "${shop}".nothing (amount numeric, branch text)`);
    await admin.query(
      `CREATE TABLE "${shop}".strange (name text, amount float8, day date, at timestamptz)`,
    );
    await admin.query(`INSERT INTO "${shop}".strange VALUES
      ('good', 1.5, '0044-03-15', '0044-03-15Z'), ('good', 2, '0044-03-15 BC', '0044-03-15 00:00Z BC'),
      ('none', NULL, NULL, NULL), ('nan', 'NaN', 'infinity', 'infinity'), ('nan', 1, '2026-03-02', '2026-03-02Z'),
      ('endless', '-Infinity', '-infinity', '-infinity')`);
    await admin.query(`CREATE TABLE "${shop}".many AS SELECT g AS n, DATE '2020-01-01' + g AS day
      FROM generate_series(1, 501) g`);
    await admin.query(`CREATE FUNCTION "${shop}".sleep(s float8) RETURNS SETOF int LANGUAGE plpgsql VOLATILE
      AS $$ BEGIN PERFORM pg_sleep(s); RETURN NEXT 1; END $$`);
    for (const seconds of [1, 3, 8])
      await admin.query(
        `CREATE VIEW "${shop}".slow${seconds} AS SELECT n FROM "${shop}".sleep(${seconds}) n`,
      );
    await admin.query(`GRANT SELECT ON ALL TABLES IN SCHEMA "${shop}" TO "${reader}"`);
    await admin.query(`CREATE TABLE "${shop}".salaries (amount numeric)`);
    await admin.query(`CREATE TABLE "${hidden}".sales (amount numeric)`);
    await admin.query(`GRANT SELECT ON "${hidden}".sales TO "${reader}"`);

    db = await new DataSource({
      ...connection,
      schema: metadata,
      uuidExtension: 'pgcrypto' as const,
      extra: { options: `-c search_path=${metadata},public` },
      entities: [__dirname + '/../**/*.entity.ts', __dirname + '/../**/*.entities.ts'],
      synchronize: true,
    }).initialize();
    await db.getRepository(User).save(
      [OWNER, GRANTEE, OUTSIDER].map(id => ({
        id,
        userId: 'account-' + id,
        email: `account-${id}@example.invalid`,
        password: 'hash',
        active: true,
        authVersion: 0,
      })),
    );
    await db.getRepository(EnterpriseMembership).save([
      { userId: OWNER, organizationId: 1, role: 'admin' as const, team: '' },
      { userId: GRANTEE, organizationId: 1, role: 'member' as const, team: '' },
      { userId: OUTSIDER, organizationId: 2, role: 'admin' as const, team: '' },
    ]);
    source = (
      await db.getRepository(Database).save({
        name: '매장 DB',
        engine: 'pg',
        type: 'postgres',
        ownerId: OWNER,
        timezone: 'Asia/Seoul',
        connectionConfig: JSON.stringify({
          client: 'pg',
          connection: {
            host: connection.host,
            port: connection.port,
            database: connection.database,
            user: reader,
            password: 'secret',
          },
        }),
      })
    ).id;
    const access = new SourceAccessService(db, new EnterpriseResourcePolicyService(db));
    connections = new ConnectionService(
      db.getRepository(Database),
      { emitTo: jest.fn() } as any,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      new DatabaseOptimizerFactory(
        {} as any,
        new PostgreSQLOptimizer(),
        {} as any,
        {} as any,
        {} as any,
        {} as any,
      ),
    );
    bi = new BiService(db, access, connections, {} as any);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    delete process.env.METRIC_QUERY_TIMEOUT_MS;
    delete process.env.ALLOWED_SOURCE_TYPES;
  });

  afterAll(async () => {
    if (source) await connections?.removeKnex(source);
    await db?.destroy();
    for (const schema of [metadata, shop, hidden])
      await admin?.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await admin?.query(`DROP ROLE IF EXISTS "${reader}"`);
    await admin?.destroy();
  });

  it('offers only the tables that the connection can read', async () => {
    const tables = (await bi.databaseTables(source, OWNER)).filter(({ schemaName }) =>
      schemaName.endsWith(tag),
    );
    expect(tables).toEqual(
      ['many', 'nothing', odd, 'sales', 'slow1', 'slow3', 'slow8', 'strange', 'weeks'].map(
        tableName => ({
          schemaName: shop,
          tableName,
        }),
      ),
    );
    const { columns } = await bi.databaseColumns(
      source,
      { schemaName: shop, tableName: 'sales' },
      OWNER,
    );
    expect(columns.filter(({ numeric }) => numeric).map(({ name }) => name)).toEqual([
      'amount',
      'big',
      'approx',
    ]);
    expect(columns.filter(({ temporal }) => temporal).map(({ name }) => name)).toEqual([
      'ordered_on',
      'paid_at',
      'wall',
    ]);
    expect(columns.map(({ name }) => name)).not.toContain('note');
    expect(await wrongly(make({ tableName: 'salaries' }))).toMatchObject({ status: 409 });
    expect(await wrongly(make({ schemaName: hidden }))).toMatchObject({ status: 409 });
    expect(await wrongly(make({ column: 'branch' }))).toMatchObject({ status: 400 });
    expect(await wrongly(make({ aggregation: 'MAX' }))).toMatchObject({ status: 400 });
    // As the form for formulas sends it, without a table.
    const formula = { sourceId: source, aggregation: 'FORMULA', label: '비율', expression: {} };
    await expect(bi.createMetric(formula, OWNER, 0)).rejects.toThrow(
      '계산식은 아직 쓸 수 없습니다',
    );
  });

  it('gives the numbers of the table, also past 2^53, and tells no value from zero', async () => {
    const cents = (group?: string | null) =>
      SALES.filter(([branch]) => group === undefined || branch === group)
        .map(([, amount]) => Number((amount ?? '0').replace('.', '')))
        .reduce((sum, amount) => sum + amount, 0) / 100;
    const sum = await make();
    expect(await bi.metricValues(sum, {}, OWNER, 0)).toEqual({
      label: '매출',
      unit: '원',
      decimalPlaces: 2,
      rows: [{ value: cents() }],
      complete: true,
      calculationChangedAt: null,
      companyTimeZone: 'UTC',
    });
    expect(await rows(sum, { by: 'branch' })).toEqual([
      { name: null, value: cents(null) },
      { name: '서울', value: cents('서울') },
      { name: '부산', value: cents('부산') },
      { name: '제주', value: null },
    ]);
    expect(await rows(await make({ column: 'big', decimalPlaces: 0 }))).toEqual([
      { value: '9007199254741003' },
    ]);
    // Four of the five rows have an amount.
    expect((await rows(await make({ aggregation: 'AVG' })))[0].value).toBeCloseTo(cents() / 4, 9);
    expect((await rows(await make({ column: 'approx' })))[0].value).toBeCloseTo(1.5, 6);
    expect(await rows(await make({ aggregation: 'COUNT' }))).toEqual([{ value: 5 }]);
    expect(await rows(await make({ tableName: odd, column: odd }), { by: 'flag' })).toEqual([
      { name: null, value: 4 },
      { name: 'true', value: 3 },
    ]);
    const empty = await make({ tableName: 'nothing' });
    expect(await rows(empty)).toEqual([{ value: null }]);
    expect(await rows(empty, { by: 'branch' })).toEqual([]);
    expect(await rows(await make({ tableName: 'nothing', aggregation: 'COUNT' }))).toEqual([
      { value: 0 },
    ]);
  });

  it('puts an instant on its day in the time zone of the company, in weeks from Monday', async () => {
    const count = await make({ aggregation: 'COUNT' });
    await companyZone('Asia/Seoul');
    expect(await rows(count, { by: 'paid_at', per: 'week' })).toEqual([
      { name: '2026-02-23', value: 1 },
      { name: '2026-03-02', value: 2 },
      { name: '2026-03-09', value: 1 },
      { name: '2026-03-30', value: 1 },
    ]);
    expect(await byName(count, { by: 'paid_at' })).toMatchObject({
      '2026-03-01': 1,
      '2026-03-02': 1,
      '2026-03-08': 1,
      '2026-03-09': 1,
    });
    // The source has a zone of its own, which decides nothing.
    await companyZone(null);
    expect(await byName(count, { by: 'paid_at', per: 'week' })).toEqual({
      '2026-02-23': 2,
      '2026-03-02': 2,
      '2026-03-30': 1,
    });
    // A date and a clock without a zone stay the day that is written there.
    const written = { '2026-02-28': 1, '2026-03-01': 1, '2026-03-02': 2, null: 1 };
    expect(await byName(count, { by: 'ordered_on' })).toEqual(written);
    const wall = await byName(count, { by: 'wall', per: 'week' });
    await companyZone('Asia/Seoul');
    expect(await byName(count, { by: 'ordered_on' })).toEqual(written);
    expect(await byName(count, { by: 'wall', per: 'week' })).toEqual(wall);
    expect(wall).toEqual({ '2026-02-23': 1, '2026-03-02': 2, '2026-03-09': 1, '2026-03-30': 1 });
    expect((await rows(count, { by: 'ordered_on', per: 'month' })).map(({ name }) => name)).toEqual(
      ['2026-02-01', '2026-03-01', null],
    );
    expect(Object.keys(await byName(count, { by: 'wall', per: 'quarter' }))).toEqual([
      '2026-01-01',
      '2026-04-01',
    ]);
    expect(await byName(count, { by: 'wall', per: 'year' })).toEqual({ '2026-01-01': 5 });
    for (const by of [{ by: 'no such' }, { by: 'branch', per: 'day' }])
      expect(await wrongly(rows(count, by))).toMatchObject({ status: 400 });
    await companyZone(null);
  });

  it.each(BOUNDARY_ZONES)('starts a week on Monday 00:00 in %s', async (timeZone, zone) => {
    const count = await make({ tableName: 'weeks', aggregation: 'COUNT' });
    await companyZone(timeZone);
    expect(await byName(count, { by: 'at', per: 'week' })).toEqual(weeksIn(zone));
    const { current } = await bi.metricValues(count, { by: 'at', per: 'week' }, OWNER, 0);
    expect(current).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    await companyZone(null);
  });

  it('says whether a column is a date, also where no zone is involved', async () => {
    const count = await make({ aggregation: 'COUNT' });
    const byDate = async (by: string) => (await bi.metricValues(count, { by }, OWNER, 0)).byDate;
    expect(await Promise.all(['ordered_on', 'wall', 'paid_at', 'branch'].map(byDate))).toEqual([
      true,
      true,
      true,
      false,
    ]);
    expect(await bi.metricValues(count, {}, OWNER, 0)).not.toHaveProperty('byDate');
  });

  it('says which zone the days were counted in, and whether an admin set it', async () => {
    const count = await make({ aggregation: 'COUNT' });
    const week = { by: 'paid_at', per: 'week' };
    const zoneOf = async (by: object) => {
      const { timeZone, timeZoneSet } = await bi.metricValues(count, by, OWNER, 0);
      return { timeZone, timeZoneSet };
    };
    expect(await zoneOf(week)).toEqual({ timeZone: 'UTC', timeZoneSet: false });
    await companyZone('Asia/Seoul');
    expect(await zoneOf(week)).toEqual({ timeZone: 'Asia/Seoul', timeZoneSet: true });
    // Nothing is counted by day there, and a day that is written is the same in every zone.
    for (const by of [
      { by: 'branch' },
      { by: 'ordered_on', per: 'week' },
      { by: 'wall', per: 'week' },
    ])
      expect(await zoneOf(by)).toEqual({});
    await companyZone(null);
  });

  it('says that a value is no number, and keeps the other groups', async () => {
    const sum = await make({ tableName: 'strange' });
    expect(await wrongly(rows(sum))).toEqual({ status: 422, code: 'DATABASE_NOT_NUMBER' });
    expect(await byName(sum, { by: 'name' })).toEqual({
      nan: 'NaN',
      good: 3.5,
      endless: '-Infinity',
      none: null,
    });
  });

  it('keeps no date, no end and the years before Christ apart, in order', async () => {
    const count = await make({ tableName: 'strange', aggregation: 'COUNT' });
    const names = async (by: object) => {
      const found = await rows(count, by);
      expect(found.every(({ value }) => value === 1)).toBe(true);
      return found.map(({ name }) => name);
    };
    const days = ['-infinity', '0044-03-15 BC', '0044-03-15', '2026-03-02', 'infinity', null];
    expect(await names({ by: 'day' })).toEqual(days);
    expect(await names({ by: 'at' })).toEqual(days);
    expect(await names({ by: 'at', per: 'year' })).toEqual([
      '-infinity',
      '0044-01-01 BC',
      '0044-01-01',
      '2026-01-01',
      'infinity',
      null,
    ]);
  });

  it('cuts at 500 groups and says so: the largest values, or the newest dates in order', async () => {
    const sum = await make({ tableName: 'many', column: 'n', decimalPlaces: 0 });
    const largest = await bi.metricValues(sum, { by: 'n' }, OWNER, 0);
    expect(largest.complete).toBe(false);
    expect(largest.rows).toHaveLength(500);
    expect(largest.rows[0]).toEqual({ name: '501', value: 501 });
    const dates = await bi.metricValues(sum, { by: 'day' }, OWNER, 0);
    expect(dates.complete).toBe(false);
    expect(dates.rows[0]).toEqual({ name: '2020-01-03', value: 2 });
    expect(dates.rows[499]).toEqual({ name: '2021-05-16', value: 501 });
    expect((await bi.metricValues(sum, { by: 'day', per: 'week' }, OWNER, 0)).complete).toBe(true);
  });

  it('is stopped by the server, reads only, and leaves the connection as it was', async () => {
    const slow = await make({ tableName: 'slow8', aggregation: 'COUNT' });
    const count = await make({ aggregation: 'COUNT' });
    const settings = async () =>
      (
        await (
          await connections.getKnex(source)
        )
          .raw(`SELECT current_setting('statement_timeout') AS stop, current_setting('TimeZone') AS zone,
          current_setting('extra_float_digits') AS digits, current_setting('transaction_read_only') AS read_only`)
      ).rows[0];
    await connections.removeKnex(source);
    process.env.KNEX_POOL_MAX = '1';
    try {
      const before = await settings();
      process.env.METRIC_QUERY_TIMEOUT_MS = '300';
      const started = Date.now();
      expect(await wrongly(rows(slow))).toEqual({ status: 504, code: 'DATABASE_SLOW' });
      expect(Date.now() - started).toBeLessThan(3000);
      expect(await running()).toBe(0);
      expect(await settings()).toEqual(before);
      expect(await rows(count)).toEqual([{ value: 5 }]);
      expect(await settings()).toEqual(before);
      expect(before).toMatchObject({ read_only: 'off' });
      expect(before.stop).not.toBe('300ms');
      const write = connections.readDatabase(source, query =>
        query('CREATE TEMP TABLE secret AS SELECT 1'),
      );
      expect(await wrongly(write)).toEqual({ status: 502, code: 'DATABASE_FAILED' });
    } finally {
      delete process.env.KNEX_POOL_MAX;
      await connections.removeKnex(source);
    }
  });

  it('runs two at a time for a source, and refuses the one that waited too long', async () => {
    const counting = (seconds: number, label: string) =>
      make({ tableName: `slow${seconds}`, aggregation: 'COUNT', label });
    const quick = await counting(1, 'a');
    const others = [quick, await counting(1, 'b'), await counting(1, 'c')];
    const slow = [await counting(8, 'a'), await counting(8, 'b')];
    // The third waits for a place and gets it.
    expect(await Promise.all(others.map(id => rows(id)))).toHaveLength(3);
    const both = Promise.all(slow.map(id => rows(id)));
    await new Promise(resolve => setTimeout(resolve, 500));
    const third = wrongly(rows(quick));
    await new Promise(resolve => setTimeout(resolve, 1500));
    expect(await running()).toBe(2);
    expect(await third).toEqual({ status: 503, code: 'DATABASE_BUSY' });
    expect(await both).toEqual([[{ value: 1 }], [{ value: 1 }]]);
    expect(await rows(quick)).toEqual([{ value: 1 }]);
  });

  it('reads the same once for people who open a page together, each with their own rights', async () => {
    const slow = await make({ tableName: 'slow3', aggregation: 'COUNT' });
    await grant();
    const reading = [OWNER, OWNER, OWNER, OWNER, OWNER, OWNER].map(actor => rows(slow, {}, actor));
    const leaving = rows(slow, {}, GRANTEE).catch(error => error);
    const outside = rows(slow, {}, OUTSIDER).catch(error => error);
    await new Promise(resolve => setTimeout(resolve, 1000));
    expect(await running()).toBe(1);
    await db.getRepository(EnterpriseResourceGrant).delete({ recipientId: GRANTEE });
    expect(await Promise.all(reading)).toEqual(reading.map(() => [{ value: 1 }]));
    expect(await leaving).toBeInstanceOf(ForbiddenException);
    expect(await outside).toBeInstanceOf(ForbiddenException);
    // What was read is not kept for the next one.
    const again = rows(slow);
    await new Promise(resolve => setTimeout(resolve, 1000));
    expect(await running()).toBe(1);
    await again;
  });

  it('says soon to everyone that the database cannot be reached, and not that it is busy', async () => {
    const open: Socket[] = [];
    const silent = createServer(socket => void open.push(socket));
    await new Promise<void>(resolve => silent.listen(0, '127.0.0.1', resolve));
    const { port } = silent.address() as AddressInfo;
    const { connectionConfig, ...saved } = await db
      .getRepository(Database)
      .findOneByOrFail({ id: source });
    const config = JSON.parse(connectionConfig);
    const made: number[] = [];
    try {
      for (const [change, limit] of [
        [{ password: 'wrong' }, 2000],
        [{ port: 1 }, 2000],
        [{ port }, 4900],
      ] as const) {
        const { id } = await db.getRepository(Database).save({
          ...saved,
          id: undefined,
          connectionConfig: JSON.stringify({
            ...config,
            connection: { ...config.connection, ...change },
          }),
        });
        made.push(id);
        const started = Date.now();
        const answers = await Promise.all(
          Array.from({ length: 5 }, () =>
            wrongly(connections.readDatabase(id, query => query('SELECT 1'))),
          ),
        );
        expect(answers).toEqual(answers.map(() => ({ status: 502, code: 'DATABASE_UNREACHABLE' })));
        expect(Date.now() - started).toBeLessThan(limit);
      }
    } finally {
      for (const id of made) void connections.removeKnex(id);
      open.forEach(socket => socket.destroy());
      silent.close();
    }
  });

  it('reads on with the connections it gets when the database gives no more, and else says busy', async () => {
    const reading = [
      await make({ aggregation: 'COUNT' }),
      await make({ tableName: 'slow1', aggregation: 'COUNT' }),
    ];
    const both = () => Promise.all(reading.map(id => rows(id)));
    await connections.removeKnex(source);
    await admin.query(`ALTER ROLE "${reader}" CONNECTION LIMIT 1`);
    let other: DataSource;
    try {
      // With no connection yet, and with one that is there already.
      expect(await both()).toEqual([[{ value: 5 }], [{ value: 1 }]]);
      expect(await both()).toEqual([[{ value: 5 }], [{ value: 1 }]]);
      await connections.removeKnex(source);
      other = await new DataSource({
        ...connection,
        username: reader,
        password: 'secret',
      }).initialize();
      const started = Date.now();
      expect(await wrongly(rows(reading[0]))).toEqual({ status: 503, code: 'DATABASE_BUSY' });
      expect(Date.now() - started).toBeGreaterThan(3500);
    } finally {
      await other?.destroy();
      await admin.query(`ALTER ROLE "${reader}" CONNECTION LIMIT -1`);
      await connections.removeKnex(source);
    }
  });

  it('keeps a value through a new name of the source, and says plainly that the connection changed', async () => {
    const slow = await make({ tableName: 'slow1', aggregation: 'COUNT' });
    const sources = db.getRepository(Database);
    const { connectionConfig } = await sources.findOneByOrFail({ id: source });
    const during = async (change: Partial<Database>) => {
      const reading = rows(slow).catch(error => error);
      await new Promise(resolve => setTimeout(resolve, 400));
      await sources.update(source, change);
      return reading;
    };
    const saved = (config: object) => encryptConnectionConfig(JSON.stringify(config));
    const { client, connection: details } = JSON.parse(connectionConfig);
    process.env.CONFIG_SECRET_KEY = tag;
    let changed: any;
    try {
      // The form sends the details again with a new name, in an order of its own.
      const again = saved({ connection: details, client });
      expect(await during({ name: '매장 DB 2', connectionConfig: again })).toEqual([{ value: 1 }]);
      const database = 'other';
      changed = await during({
        connectionConfig: saved({ client, connection: { ...details, database } }),
      });
    } finally {
      delete process.env.CONFIG_SECRET_KEY;
      await sources.update(source, { name: '매장 DB', connectionConfig });
    }
    expect(changed.getStatus()).toBe(409);
    expect(changed.message).toMatch(/^그 사이 이 데이터의 연결 정보가 바뀌었습니다/);
  });

  it('answers with the rights of whoever looks, also when they end during the query', async () => {
    const sum = await make();
    const slow = await make({ tableName: 'slow1', aggregation: 'COUNT' });
    const table = { schemaName: shop, tableName: 'sales' };
    expect(await wrongly(rows(sum, {}, GRANTEE))).toMatchObject({ status: 403 });
    await grant();
    expect(await rows(sum, {}, GRANTEE)).toEqual(await rows(sum));
    expect(await bi.metricSources(GRANTEE)).toEqual([{ id: source, name: '매장 DB' }]);
    // Reading does not open the rest of the database, nor making a metric there.
    expect((await bi.databaseColumns(source, table, GRANTEE)).columns).not.toHaveLength(0);
    const other = { schemaName: shop, tableName: 'salaries' };
    expect(await wrongly(bi.databaseColumns(source, other, GRANTEE))).toMatchObject({
      status: 403,
    });
    expect(await wrongly(bi.databaseTables(source, GRANTEE))).toMatchObject({ status: 403 });
    expect(await wrongly(make({}, GRANTEE))).toMatchObject({ status: 403 });
    expect(await wrongly(rows(sum, {}, OUTSIDER))).toMatchObject({ status: 403 });

    const reading = rows(slow, {}, GRANTEE).then(
      () => 'a value',
      error => error,
    );
    await new Promise(resolve => setTimeout(resolve, 400));
    await db.getRepository(EnterpriseResourceGrant).delete({ recipientId: GRANTEE });
    expect(await reading).toBeInstanceOf(ForbiddenException);

    process.env.ALLOWED_SOURCE_TYPES = 'file,sample';
    expect(await wrongly(rows(sum))).toMatchObject({ status: 403 });
    expect(await bi.metricSources(OWNER)).toEqual([]);
  });

  it('names the tables and columns to an AI, no value, and is not offered where it cannot be used', async () => {
    await make({ label: '이름만' });
    const {
      block: [block],
      places,
    } = await metricsBlock(bi, source, OWNER);
    expect(block).toContain(
      `"label":"이름만","unit":"원","aggregation":"SUM","table":"${shop}.sales"`,
    );
    expect(block).toContain('{"name":"paid_at","type":"date"}');
    expect(block).not.toMatch(/서울|1000000/);
    // A proposal is only for the tables that it was shown, and is made as it stands.
    const proposed = (table: string) =>
      metricProposal({ label: '평균', aggregation: 'AVG', column: 'amount', table }, places);
    expect(proposed(`${shop}.salaries`)).toMatch(/^table: /);
    expect(await rows(await make(proposed(`${shop}.sales`) as object))).toEqual([
      { value: 250001.7375 },
    ]);
    expect(await bi.metricMaking(source, OWNER)).toMatchObject({ canMake: true, columns: null });
    const { id } = await db.getRepository(Metric).findOneByOrFail({ description: '이름만' });
    expect(await StudioCreationService.prototype.specCatalog.call({ bi }, source, OWNER)).toEqual(
      [],
    );
    const listed = new MetricService(db.getRepository(Metric), connections);
    expect(await listed.evaluate(id)).toMatchObject({
      status: 'ERROR',
      message: '회사 DB의 지표는 여기서 평가하지 않습니다.',
    });
  });

  it('takes another table and calculation for a metric, and stays the same metric', async () => {
    const id = await make();
    const change = async (body: object) =>
      bi.changeMetric(
        id,
        {
          schemaName: shop,
          tableName: 'sales',
          label: '매출',
          aggregation: 'SUM',
          column: 'amount',
          unit: '원',
          decimalPlaces: 2,
          numberNotation: 'plain',
          expectedRevision: metricDeletionRevision(
            await db.getRepository(Metric).findOneByOrFail({ id }),
          ),
          ...body,
        },
        OWNER,
        0,
      );
    expect((await change({ label: '총매출' })).definitionVersion).toBe(1);
    expect((await bi.metricValues(id, {}, OWNER, 0)).calculationChangedAt).toBeNull();
    expect((await change({ aggregation: 'AVG' })).definitionVersion).toBe(2);
    expect(await rows(id)).toEqual([{ value: 250001.7375 }]);
    expect((await bi.metricValues(id, {}, OWNER, 0)).calculationChangedAt).not.toBeNull();
    await expect(change({ tableName: 'not_there' })).rejects.toMatchObject({
      response: { code: 'DATABASE_CHANGED' },
    });
    expect((await db.getRepository(Metric).findOneByOrFail({ id })).databaseId).toBe(source);
  });

  it('says that the table is gone, whatever the database calls it', async () => {
    await admin.query(`CREATE TABLE "${shop}".leaving (amount numeric)`);
    await admin.query(`GRANT SELECT ON "${shop}".leaving TO "${reader}"`);
    const sum = await make({ tableName: 'leaving' });
    const problems = async () =>
      (await metricsBlock(bi, source, OWNER)).block[0].match(/"table":"[^"]*","problem"/g);
    expect(await problems()).toBeNull();
    await admin.query(`ALTER TABLE "${shop}".leaving ALTER amount TYPE text`);
    expect(await wrongly(rows(sum))).toEqual({ status: 409, code: 'DATABASE_CHANGED' });
    expect(await problems()).toEqual([`"table":"${shop}.leaving","problem"`]);
    await admin.query(`ALTER TABLE "${shop}".leaving RENAME amount TO price`);
    expect(await wrongly(rows(sum))).toEqual({ status: 409, code: 'DATABASE_CHANGED' });
    // The table is there, but the metric adds up a column that is not.
    expect(await problems()).toEqual([`"table":"${shop}.leaving","problem"`]);
    await admin.query(`DROP TABLE "${shop}".leaving`);
    expect(await wrongly(rows(sum))).toEqual({ status: 409, code: 'DATABASE_CHANGED' });
  });
});
