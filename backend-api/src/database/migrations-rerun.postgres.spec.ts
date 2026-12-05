import { randomBytes } from 'crypto';
import { DataSource } from 'typeorm';
import { migrateProd } from './migrate-prod';
import { POSTGRES_MIGRATIONS } from '../migrations/postgres';
import productionDataSource from '../data-source';

// Opt-in against a throwaway PostgreSQL, same switches as migrate-prod.postgres.spec.ts.
// METADATA_DB_TYPE=postgres VM_MIGRATE_PROD_POSTGRES_PORT=55432 VM_MIGRATE_PROD_POSTGRES_PASSWORD=... npm test -- migrations-rerun
const enabled = Boolean(process.env.VM_MIGRATE_PROD_POSTGRES_PORT);
const suite = enabled ? describe : describe.skip;

suite('PostgreSQL migrations rerun safely and refuse rollback', () => {
  jest.setTimeout(300000);
  const schema = 'vm_rerun_' + randomBytes(8).toString('hex');
  const connection = {
    type: 'postgres' as const,
    host: process.env.VM_MIGRATE_PROD_POSTGRES_HOST || '127.0.0.1',
    port: Number(process.env.VM_MIGRATE_PROD_POSTGRES_PORT),
    username: process.env.VM_MIGRATE_PROD_POSTGRES_USER || 'postgres',
    password: process.env.VM_MIGRATE_PROD_POSTGRES_PASSWORD,
    database: process.env.VM_MIGRATE_PROD_POSTGRES_DB || 'postgres',
  };
  let admin: DataSource;
  let db: DataSource;

  // Columns, indexes and constraints of the schema, in a stable order, so two states compare as text.
  const shape = async () => ({
    columns: await admin.query(
      `SELECT table_name, column_name, data_type, is_nullable, column_default
         FROM information_schema.columns WHERE table_schema = $1
        ORDER BY table_name, column_name`,
      [schema],
    ),
    indexes: (
      await admin.query(
        'SELECT tablename, indexname, indexdef FROM pg_indexes WHERE schemaname = $1 ORDER BY tablename, indexname',
        [schema],
      )
    ).map((row: { indexdef: string }) => ({
      ...row,
      indexdef: row.indexdef.split(schema).join('S'),
    })),
    constraints: await admin.query(
      `SELECT con.conname, rel.relname, pg_get_constraintdef(con.oid) AS definition
         FROM pg_constraint con
         JOIN pg_class rel ON rel.oid = con.conrelid
         JOIN pg_namespace ns ON ns.oid = rel.relnamespace
        WHERE ns.nspname = $1
        ORDER BY rel.relname, con.conname`,
      [schema],
    ),
  });

  beforeAll(async () => {
    admin = await new DataSource(connection).initialize();
    await admin.query(`CREATE SCHEMA "${schema}"`);
    db = await new DataSource({
      ...connection,
      schema,
      extra: { options: `-c search_path=${schema},public` },
      uuidExtension: 'pgcrypto' as const,
      // Some modules keep several entities in one *.entities.ts file; the app loads both.
      entities: [__dirname + '/../**/*.entity.ts', __dirname + '/../**/*.entities.ts'],
      migrations: POSTGRES_MIGRATIONS,
      synchronize: false,
    }).initialize();
  });

  afterAll(async () => {
    await db?.destroy();
    await admin?.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await admin?.destroy();
  });

  it('covers the same migrations the production migrate-prod loads from the directory', () => {
    expect(productionDataSource.options.migrations).toEqual(POSTGRES_MIGRATIONS);
  });

  it('reruns every migration on an installed schema without changing it', async () => {
    expect(await migrateProd(db)).toEqual({
      mode: 'bootstrapped',
      recordedMigrations: POSTGRES_MIGRATIONS.length,
    });
    const installed = await shape();

    // Bootstrap builds the current schema and records the migrations without running their DDL, so
    // this checks that a current schema which lost its history reruns without change: every up()
    // must notice its change is there and do nothing. It does not replay an upgrade from the baseline.
    const after = POSTGRES_MIGRATIONS.length - 1;
    await db.query("DELETE FROM migrations WHERE name <> 'PostgresBaseline1793500000000'");
    expect(await migrateProd(db)).toEqual({ mode: 'migrated', ranMigrations: after });
    expect(await shape()).toEqual(installed);
    expect(await migrateProd(db)).toEqual({ mode: 'migrated', ranMigrations: 0 });
  });

  it('refuses every rollback and leaves the schema and history as they were', async () => {
    const installed = await shape();
    const [{ count: before }] = await db.query('SELECT COUNT(*) AS count FROM migrations');
    // Forward-only policy: a rollback is a backup restore, so each down() must refuse outright.
    for (const Migration of [...POSTGRES_MIGRATIONS].reverse()) {
      const runner = db.createQueryRunner();
      try {
        await expect(new Migration().down(runner)).rejects.toThrow();
      } finally {
        await runner.release();
      }
    }
    await expect(db.undoLastMigration({ transaction: 'each' })).rejects.toThrow();
    const [{ count }] = await db.query('SELECT COUNT(*) AS count FROM migrations');
    expect(Number(count)).toBe(Number(before));
    expect(await shape()).toEqual(installed);
  });
});
