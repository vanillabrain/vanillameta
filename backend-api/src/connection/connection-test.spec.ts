import * as mysql from 'mysql2';
import { AddressInfo } from 'net';
import { ConnectionService } from './connection.service';
import { MySQLOptimizer } from './database-optimizers/mysql-optimizer';
import { PostgreSQLOptimizer } from './database-optimizers/postgresql-optimizer';
import { DatabaseOptimizerFactory } from './database-optimizers/database-optimizer-factory';
import { DatabaseService } from '../database/database.service';
import { encryptConnectionConfig } from '../utils/crypto.util';

const none = {} as any;
const optimizers = () =>
  new DatabaseOptimizerFactory(
    new MySQLOptimizer(),
    new PostgreSQLOptimizer(),
    none,
    none,
    none,
    none,
  );
const service = (repository = none) =>
  new ConnectionService(
    repository,
    none,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    optimizers(),
  );
const environment = { ...process.env };
afterEach(() => {
  process.env = { ...environment };
});

/** The server of mysql2 itself, which speaks no TLS. */
const mysqlServer = async (refusal: unknown = null) => {
  const server = (mysql as any).createServer();
  server.on('connection', connection => {
    connection.on('error', () => undefined);
    connection.serverHandshake({
      protocolVersion: 10,
      serverVersion: '8.0.0',
      connectionId: 1,
      statusFlags: 2,
      characterSet: 33,
      capabilityFlags: 0xffffff & ~2048 & ~32,
      authCallback: (_: unknown, done: (error: unknown, refusal: unknown) => void) =>
        done(null, refusal),
    });
    const answer = () => {
      connection.sequenceId = 1;
      connection.writeOk();
    };
    // It takes a SET for a prepared statement.
    connection.on('query', answer);
    connection.on('stmt_prepare', answer);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  return { server, port: (server._server.address() as AddressInfo).port };
};

it('tests a MySQL server through the real pool, and says when it has no TLS', async () => {
  const { server, port } = await mysqlServer();
  const test = (ssl?: unknown) =>
    service().testConnection({
      engine: 'mysql2',
      connectionConfig: { host: '127.0.0.1', port, user: 'u', password: 'p', database: 'd', ssl },
    } as any);
  try {
    expect(await test(false)).toMatchObject({ status: 'SUCCESS' });
    expect(await test()).toMatchObject({ status: 'SUCCESS' });
    expect(await test('no-verify')).toMatchObject({ status: 'ERROR', code: 'DATABASE_NO_TLS' });
  } finally {
    server.close();
  }
}, 20000);

it('says when a MySQL server takes no plain connection, and says nothing of TLS for a wrong password', async () => {
  const refusedWith = async (code: number, message: string) => {
    const { server, port } = await mysqlServer({ code, message });
    try {
      return await service().testConnection({
        engine: 'mysql2',
        connectionConfig: { host: '127.0.0.1', port, user: 'u', password: 'p', ssl: false },
      } as any);
    } finally {
      server.close();
    }
  };
  const plain = 'Connections using insecure transport are prohibited';
  expect(await refusedWith(3159, plain)).toMatchObject({ code: 'DATABASE_NEEDS_TLS' });
  expect(await refusedWith(1045, 'Access denied for user')).not.toHaveProperty('code');
}, 20000);

it.each([
  ['prod', 'pg', undefined, 'no-verify'],
  ['dev', 'pg', undefined, false],
  ['prod', 'pg', false, false],
  ['prod', 'pg', true, true],
  ['prod', 'mysql2', undefined, false],
  ['prod', 'mysql2', 'no-verify', 'no-verify'],
  ['prod', 'mssql', undefined, undefined],
])('in %s shows the encryption a saved %s source with %s has', async (env, engine, ssl, shown) => {
  process.env.NODE_ENV = env;
  process.env.CONFIG_SECRET_KEY = 'unit-key-of-the-connection-test-0123456789';
  const repository = {
    manager: { connection: { options: { type: 'sqlite' } } },
    findOne: async () => ({
      engine,
      connectionConfig: encryptConnectionConfig(
        JSON.stringify({ client: engine, connection: { host: 'h', ssl } }),
      ),
    }),
  };
  const database = new DatabaseService(repository as any, none, none, none, none);
  const { data } = await database.findOneInfo(1);
  expect(data.databaseInfo.connectionConfig.ssl).toBe(shown);
});
