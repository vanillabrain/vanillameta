import { randomBytes } from 'crypto';
import { createConnection } from 'mysql2/promise';
import { DataSource } from 'typeorm';
import { ConnectionService } from '../connection/connection.service';
import { DatabaseOptimizerFactory } from '../connection/database-optimizers/database-optimizer-factory';
import { MySQLOptimizer } from '../connection/database-optimizers/mysql-optimizer';
import { Database } from '../database/entities/database.entity';
import { DatabaseMetric, readColumns, readMetric, readTables } from './database-metric';
import type { MetricPeriod } from './structured-widget';

// Opt-in against a throwaway MySQL or MariaDB with its time zone tables loaded. Rights and rounding are the same
// for every database and tested in database-metric.postgres.spec.ts.
// VM_METRIC_MYSQL_PORT=3306 VM_METRIC_MYSQL_PASSWORD=... npm test -- database-metric.mysql
const suite = process.env.VM_METRIC_MYSQL_PORT ? describe : describe.skip;

/** branch, amount, beyond 2^53, float, date, instant (UTC), wall clock. */
const SALES = [
  [
    '서울',
    '10.10',
    '9007199254740993',
    0.1,
    '2026-02-28',
    '2026-03-01 14:59:59',
    '2026-03-01 23:59:59',
  ],
  ['서울', '0.20', '1', 0.2, '2026-03-01', '2026-03-01 15:00:00', '2026-03-02 00:00:00'],
  ['부산', '-3.35', '2', 0.3, '2026-03-02', '2026-03-08 14:59:59', '2026-03-08 12:00:00'],
  ['제주', null, '3', 0.4, null, '2026-03-08 15:00:00', '2026-03-09 00:00:00'],
  [null, '1000000.00', '4', 0.5, '2026-03-02', '2026-04-01 00:00:00', '2026-04-01 09:00:00'],
];

suite('saved metrics of a company MySQL or MariaDB', () => {
  jest.setTimeout(60000);
  const tag = randomBytes(4).toString('hex');
  const [shop, hidden, reader] = [`shop ${tag}`, `hidden_${tag}`, `reader_${tag}`];
  const server = {
    host: process.env.VM_METRIC_MYSQL_HOST || '127.0.0.1',
    port: Number(process.env.VM_METRIC_MYSQL_PORT),
  };
  const odd = 'odd `name` 1.0';
  let admin: Awaited<ReturnType<typeof createConnection>>;
  let db: DataSource, connections: ConnectionService, source: number;

  const read = async (
    metric: Partial<DatabaseMetric> = {},
    group: { by?: string; per?: MetricPeriod; timeZone?: string } = {},
  ) =>
    (
      await connections.readDatabase(source, query =>
        readMetric(
          query,
          {
            sourceId: source,
            schemaName: shop,
            tableName: 'sales',
            aggregation: 'SUM',
            column: 'amount',
            label: '매출',
            unit: '',
            decimalPlaces: 2,
            ...metric,
          },
          { timeZone: 'Asia/Seoul', ...group },
        ),
      )
    ).rows;
  const counted = async (group: Parameters<typeof read>[1]) =>
    (await read({ aggregation: 'COUNT' }, group)).map(({ dimension, value }) => [dimension, value]);
  const wrongly = async (work: Promise<unknown>) => {
    const error = await work.then(
      () => undefined,
      reason => reason,
    );
    if (!error?.getStatus) throw error ?? new Error('it did not fail');
    expect(JSON.stringify(error.getResponse())).not.toMatch(/select|127\.0\.0\.1|secret/i);
    return { status: error.getStatus(), code: error.getResponse().code };
  };

  beforeAll(async () => {
    admin = await createConnection({
      ...server,
      user: process.env.VM_METRIC_MYSQL_USER || 'root',
      password: process.env.VM_METRIC_MYSQL_PASSWORD,
      charset: 'utf8mb4',
    });
    await admin.query("SET time_zone = '+00:00'");
    for (const name of [shop, hidden])
      await admin.query(`CREATE DATABASE \`${name}\` CHARACTER SET utf8mb4`);
    await admin.query(`CREATE TABLE \`${shop}\`.sales (branch varchar(20), amount decimal(14,2), big bigint,
      approx float, ordered_on date, paid_at timestamp NULL, wall datetime, note blob)`);
    for (const sale of SALES)
      await admin.query(
        `INSERT INTO \`${shop}\`.sales (branch, amount, big, approx, ordered_on, paid_at, wall)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        sale,
      );
    // An older table can hold such dates, and a mistyped year is not the year of this century.
    await admin.query("SET sql_mode = ''");
    await admin.query(`CREATE TABLE \`${shop}\`.strange (day date)`);
    await admin.query(`INSERT INTO \`${shop}\`.strange VALUES
      (NULL), ('0000-00-00'), ('2026-05-00'), ('0026-05-01'), ('2026-05-01')`);
    const oddName = '`odd ``name`` 1.0`';
    await admin.query(`CREATE TABLE \`${shop}\`.${oddName} (${oddName} int, value int)`);
    await admin.query(`INSERT INTO \`${shop}\`.${oddName} VALUES (1, 7), (2, 7), (4, 8)`);
    await admin.query(`CREATE TABLE \`${shop}\`.nothing (amount int)`);
    await admin.query(`CREATE TABLE \`${shop}\`.\`what?\` (amount int)`);
    await admin.query(`CREATE TABLE \`${shop}\`.many (n int)`);
    await admin.query(`INSERT INTO \`${shop}\`.many VALUES ?`, [
      Array.from({ length: 501 }, (_, i) => [i + 1]),
    ]);
    await admin.query(`CREATE VIEW \`${shop}\`.slow AS
      SELECT amount FROM \`${shop}\`.sales WHERE branch = '부산' AND SLEEP(8) = 0`);
    await admin.query(`CREATE TABLE \`${hidden}\`.salaries (amount int)`);
    await admin.query(`CREATE USER '${reader}'@'%' IDENTIFIED BY 'secret'`);
    for (const table of ['sales', 'strange', oddName, 'nothing', '`what?`', 'many', 'slow'])
      await admin.query(`GRANT SELECT ON \`${shop}\`.${table} TO '${reader}'@'%'`);
    await admin.query(`GRANT INSERT ON \`${shop}\`.nothing TO '${reader}'@'%'`);
    await admin.query(`CREATE TABLE \`${shop}\`.salaries (amount int)`);

    db = await new DataSource({
      type: 'sqlite',
      database: ':memory:',
      entities: [Database],
      synchronize: true,
    }).initialize();
    source = (
      await db.getRepository(Database).save({
        name: '매장 DB',
        engine: 'mysql2',
        type: 'mysql',
        ownerId: 1,
        connectionConfig: JSON.stringify({
          client: 'mysql2',
          connection: { ...server, user: reader, password: 'secret', database: shop },
        }),
      })
    ).id;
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
        new MySQLOptimizer(),
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
      ),
    );
  });

  afterEach(() => {
    delete process.env.METRIC_QUERY_TIMEOUT_MS;
  });

  afterAll(async () => {
    if (source) await connections?.removeKnex(source);
    await db?.destroy();
    for (const name of [shop, hidden]) await admin?.query(`DROP DATABASE IF EXISTS \`${name}\``);
    await admin?.query(`DROP USER IF EXISTS '${reader}'@'%'`);
    await admin?.end();
  });

  it('offers only the tables that the connection can read, and that a statement can name', async () => {
    const tables = await connections.readDatabase(source, readTables);
    expect(tables).toHaveLength(6);
    expect(new Set(tables.map(({ tableName }) => tableName))).toEqual(
      new Set(['many', 'nothing', odd, 'sales', 'slow', 'strange']),
    );
    const columns = (tableName: string, schemaName = shop) =>
      connections.readDatabase(source, query => readColumns(query, { schemaName, tableName }));
    const sales = await columns('sales');
    expect(sales.filter(({ numeric }) => numeric).map(({ name }) => name)).toEqual([
      'amount',
      'big',
      'approx',
    ]);
    expect(sales.filter(({ temporal }) => temporal).map(({ name }) => name)).toEqual([
      'ordered_on',
      'paid_at',
      'wall',
    ]);
    expect(sales.map(({ name }) => name)).not.toContain('note');
    expect(await columns('salaries')).toBeNull();
    expect(await columns('salaries', hidden)).toBeNull();
    expect(await columns('what?')).toBeNull();
  });

  it('gives the exact numbers of the table, and tells no value from zero', async () => {
    expect(await read()).toEqual([{ value: '1000006.95' }]);
    expect(await read({}, { by: 'branch' })).toEqual([
      { dimension: null, value: '1000000.00' },
      { dimension: '서울', value: '10.30' },
      { dimension: '부산', value: '-3.35' },
      { dimension: '제주', value: null },
    ]);
    expect(await read({ column: 'big' })).toEqual([{ value: '9007199254741003' }]);
    // More digits than the four that MySQL adds to those of the column by itself.
    const [{ value: third }] = await read({ tableName: odd, column: odd, aggregation: 'AVG' });
    expect(third).toMatch(/^2\.3{12}/);
    expect(Number((await read({ column: 'approx' }))[0].value)).toBeCloseTo(1.5, 6);
    // A column that has the name the result has.
    expect(await read({ tableName: odd, column: 'value' }, { by: 'value' })).toEqual([
      { dimension: '7', value: '14' },
      { dimension: '8', value: '8' },
    ]);
    expect(await read({ tableName: 'nothing' })).toEqual([{ value: null }]);
    expect(await read({ tableName: 'nothing', aggregation: 'COUNT' })).toEqual([{ value: '0' }]);
    expect(await read({ tableName: 'many', column: 'n' }, { by: 'n' })).toHaveLength(501);
  });

  it('puts an instant on its day in the time zone it is given, in weeks from Monday', async () => {
    expect(await counted({ by: 'paid_at', per: 'week' })).toEqual([
      ['2026-03-30', '1'],
      ['2026-03-09', '1'],
      ['2026-03-02', '2'],
      ['2026-02-23', '1'],
    ]);
    expect(await counted({ by: 'paid_at', per: 'week', timeZone: 'UTC' })).toEqual([
      ['2026-03-30', '1'],
      ['2026-03-02', '2'],
      ['2026-02-23', '2'],
    ]);
    expect(await counted({ by: 'paid_at', per: 'month' })).toEqual([
      ['2026-04-01', '1'],
      ['2026-03-01', '4'],
    ]);
    // A date and a clock without a zone stay the day that is written there.
    for (const timeZone of ['UTC', 'Asia/Seoul']) {
      expect(await counted({ by: 'ordered_on', timeZone })).toEqual([
        ['2026-03-02', '2'],
        ['2026-03-01', '1'],
        ['2026-02-28', '1'],
        [null, '1'],
      ]);
      expect(await counted({ by: 'wall', per: 'week', timeZone })).toEqual([
        ['2026-03-30', '1'],
        ['2026-03-09', '1'],
        ['2026-03-02', '2'],
        ['2026-02-23', '1'],
      ]);
    }
    expect(await counted({ by: 'wall', per: 'quarter' })).toEqual([
      ['2026-04-01', '1'],
      ['2026-01-01', '4'],
    ]);
    expect(await counted({ by: 'wall', per: 'year' })).toEqual([['2026-01-01', '5']]);
    const strange = async (per: MetricPeriod) =>
      (await read({ tableName: 'strange', aggregation: 'COUNT' }, { by: 'day', per })).map(
        ({ dimension }) => dimension,
      );
    expect(await strange('month')).toEqual([
      '2026-05-01',
      '2026-05-00',
      '0026-05-01',
      '0000-00-00',
      null,
    ]);
    expect(await strange('year')).toEqual([
      '2026-05-00',
      '2026-01-01',
      '0026-01-01',
      '0000-00-00',
      null,
    ]);
    expect(await wrongly(counted({ by: 'paid_at', timeZone: 'No/Where' }))).toEqual({
      status: 409,
      code: 'DATABASE_ZONE',
    });
  });

  it('is stopped by the server, reads only, and leaves the connection as it was', async () => {
    const running = async () =>
      (
        await admin.query(
          "SELECT COUNT(*) AS count FROM information_schema.processlist WHERE user = ? AND command = 'Query'",
          [reader],
        )
      )[0][0].count;
    const settings = async () => {
      const knex = await connections.getKnex(source);
      const [[{ version }]] = await knex.raw('SELECT VERSION() AS version');
      const stop = /mariadb/i.test(version) ? 'max_statement_time' : 'max_execution_time';
      return (
        await knex.raw(`SELECT CONNECTION_ID() AS id, @@session.time_zone AS zone,
          @@session.div_precision_increment AS places, @@session.${stop} AS stop`)
      )[0][0];
    };
    await connections.removeKnex(source);
    process.env.KNEX_POOL_MAX = '1';
    try {
      const before = await settings();
      expect(await read({ aggregation: 'COUNT' })).toEqual([{ value: '5' }]);
      expect(await settings()).toEqual(before);
      process.env.METRIC_QUERY_TIMEOUT_MS = '500';
      const started = Date.now();
      expect(await wrongly(read({ tableName: 'slow', aggregation: 'COUNT' }))).toEqual({
        status: 504,
        code: 'DATABASE_SLOW',
      });
      expect(Date.now() - started).toBeLessThan(4000);
      expect(await running()).toBe(0);
      expect(await settings()).toEqual(before);
      const write = connections.readDatabase(source, query =>
        query(`INSERT INTO \`${shop}\`.nothing VALUES (1)`),
      );
      expect(await wrongly(write)).toEqual({ status: 502, code: 'DATABASE_FAILED' });
      expect(await read({ tableName: 'nothing', aggregation: 'COUNT' })).toEqual([{ value: '0' }]);
    } finally {
      delete process.env.KNEX_POOL_MAX;
      await connections.removeKnex(source);
    }
  });
});
