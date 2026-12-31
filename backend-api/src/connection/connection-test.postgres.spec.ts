import { ConnectionService } from './connection.service';
import { DatabaseOptimizerFactory } from './database-optimizers/database-optimizer-factory';
import { PostgreSQLOptimizer } from './database-optimizers/postgresql-optimizer';
import { QueryAnalyzerService } from '../common/monitoring/query-analyzer.service';

// Opt-in against two throwaway PostgreSQL servers with one password, one with `ssl=on` and one without.
// VM_TLS_POSTGRES_PORT=55432 VM_PLAIN_POSTGRES_PORT=55433 VM_MIGRATE_PROD_POSTGRES_PASSWORD=... npm test -- connection-test.postgres
const PORTS = {
  tls: Number(process.env.VM_TLS_POSTGRES_PORT),
  plain: Number(process.env.VM_PLAIN_POSTGRES_PORT),
};
const suite = PORTS.tls && PORTS.plain ? describe : describe.skip;
const none = {} as any;
const USES_TLS = 'SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()';

suite('the encryption of a company PostgreSQL', () => {
  jest.setTimeout(60000);
  const environment = { ...process.env };
  beforeEach(() => {
    process.env = { ...environment, NODE_ENV: 'prod', ALLOWED_SOURCE_TYPES: '*' };
  });
  afterEach(() => {
    process.env = { ...environment };
  });

  /** What the connection test says, and how each way to read then is encrypted. */
  const outcome = async (server: keyof typeof PORTS, ssl?: unknown) => {
    const connection = {
      host: '127.0.0.1',
      port: PORTS[server],
      user: 'postgres',
      password: process.env.VM_MIGRATE_PROD_POSTGRES_PASSWORD,
      database: 'postgres',
      ssl,
    };
    const repository = {
      findOne: async () => ({
        engine: 'pg',
        connectionConfig: JSON.stringify({ client: 'pg', connection }),
      }),
    };
    const connections = new ConnectionService(
      repository as any,
      { emitTo: () => undefined } as any,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      new DatabaseOptimizerFactory(none, new PostgreSQLOptimizer(), none, none, none, none),
    );
    const test: any = await connections.testConnection({
      engine: 'pg',
      connectionConfig: connection,
    } as any);
    let analyzed: unknown;
    const analyzer = new QueryAnalyzerService(none, repository as any, none);
    jest.spyOn(analyzer as any, 'analyzePostgresQuery').mockImplementation(async (knex: any) => {
      analyzed = await knex.raw(USES_TLS).then(
        ({ rows }) => rows[0].ssl,
        () => 'refused',
      );
    });
    await (analyzer as any).analyzeExternalQuery('SELECT 1', 1);
    try {
      return {
        test: test.code ?? test.status,
        metric: await connections
          .readDatabase(1, query => query(USES_TLS))
          .then(
            rows => rows[0].ssl,
            error => error.getResponse().code,
          ),
        query: await connections
          .executeQuery({ id: 1, query: USES_TLS })
          .then(({ status, datas, message, ...rest }) =>
            status === 'SUCCESS'
              ? datas[0].ssl
              : /TLS.*사용 안 함/.test(message) && (rest as { code?: string }).code,
          ),
        analyzed,
      };
    } finally {
      await connections.removeKnex(1);
    }
  };

  it('is what the person chose, for the test and for every read', async () => {
    const encrypted = { test: 'SUCCESS', metric: true, query: true, analyzed: true };
    const plain = { test: 'SUCCESS', metric: false, query: false, analyzed: false };
    expect(await outcome('tls', 'no-verify')).toEqual(encrypted);
    expect(await outcome('tls', false)).toEqual(plain);
    expect(await outcome('plain', false)).toEqual(plain);
    // Saved before there was a choice.
    expect(await outcome('tls')).toEqual(encrypted);
    process.env.NODE_ENV = 'dev';
    expect(await outcome('tls')).toEqual(plain);
  });

  it('is never dropped for a server without TLS, and the test and the reads say what to choose', async () => {
    const refused = {
      test: 'DATABASE_NO_TLS',
      metric: 'DATABASE_NO_TLS',
      query: 'DATABASE_NO_TLS',
      analyzed: 'refused',
    };
    expect(await outcome('plain', 'no-verify')).toEqual(refused);
    expect(await outcome('plain')).toEqual(refused);
  });

  it('says soon that a password is wrong', async () => {
    const started = Date.now();
    const connections = new ConnectionService(none, none);
    const answer: any = await connections.testConnection({
      engine: 'pg',
      connectionConfig: {
        host: '127.0.0.1',
        port: PORTS.tls,
        user: 'postgres',
        password: 'wrong',
        database: 'postgres',
      },
    } as any);
    expect(answer.message).toContain('인증에 실패했습니다');
    expect(Date.now() - started).toBeLessThan(3000);
  });
});
