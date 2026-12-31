import {
  BadGatewayException,
  GatewayTimeoutException,
  HttpException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { Knex } from 'knex';

/** Runs one statement with bound values. For PostgreSQL a `?` in a quoted name is written `\?`. */
export type DatabaseQuery = {
  (sql: string, bindings?: unknown[]): Promise<Record<string, any>[]>;
  client: 'pg' | 'mysql2';
};

const AT_ONCE = 2;
const WAIT_MS = 5_000;
/** Shorter than WAIT_MS, so that whoever waits is told that the database is down and not that it is busy. */
const CONNECT_MS = 4_000;

export function metricTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
  const set = Number(env.METRIC_QUERY_TIMEOUT_MS);
  return Number.isSafeInteger(set) && set > 0 ? set : 10_000;
}

const busy = () =>
  new ServiceUnavailableException({
    code: 'DATABASE_BUSY',
    message: '회사 DB가 지금 바빠서 읽지 못했습니다. 잠시 뒤 다시 시도해 주세요.',
  });

type Waiting = { start: () => void; fail: (failure: HttpException) => void };
/** Of the whole process: the connection service is made in more than one module. */
const lines = new Map<number, { running: number; waiting: Waiting[] }>();

/**
 * Waits for one of the two places of a source, and gives back what frees it. Given why the database cannot be
 * reached, that also tells everyone who waits.
 */
export async function databaseTurn(id: number): Promise<(unreachable?: HttpException) => void> {
  const line = lines.get(id) ?? { running: 0, waiting: [] };
  lines.set(id, line);
  if (line.running < AT_ONCE) line.running += 1;
  else
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        line.waiting.splice(line.waiting.indexOf(turn), 1);
        reject(busy());
      }, WAIT_MS);
      const turn: Waiting = {
        start: () => {
          clearTimeout(timer);
          resolve();
        },
        fail: failure => {
          clearTimeout(timer);
          reject(failure);
        },
      };
      line.waiting.push(turn);
    });
  return unreachable => {
    if (unreachable) line.waiting.splice(0).forEach(({ fail }) => fail(unreachable));
    const next = line.waiting.shift();
    if (next) next.start();
    else {
      line.running -= 1;
      if (!line.running) lines.delete(id);
    }
  };
}

/** Too many connections, of PostgreSQL and of MySQL and MariaDB. The pool tries again until one is free. */
const isFull = (error: any) => error?.code === '53300' || [1040, 1203, 1226].includes(error?.errno);

/** Takes a connection of the pool, which by itself tries for 30 s and then does not say why it has none. */
export function databaseConnection(knex: Knex): Promise<any> {
  const { pool } = knex.client;
  const asked = pool.acquire();
  let full = false;
  const refused = (_event: number, error: any) => {
    if (isFull(error)) full = true;
    else asked.reject(error);
  };
  pool.on('createFail', refused);
  const timer = setTimeout(
    // Without a connection on its way, all of the pool are in use.
    () => asked.reject(full || !pool.numPendingCreates() ? busy() : new Error('connect timeout')),
    CONNECT_MS,
  );
  return asked.promise.finally(() => {
    clearTimeout(timer);
    pool.removeListener('createFail', refused);
  });
}

/** A query that is told at once when the server has no TLS; the pool by itself tries for 30 s and then does not say why. */
export async function unlessNoTls<T>(knex: Knex, query: PromiseLike<T>): Promise<T> {
  const { pool } = knex.client;
  let refused: (event: number, error: any) => void;
  const noTls = new Promise<never>((_, reject) => {
    refused = (_event, error) => hasNoTls(error) && reject(error);
  });
  pool?.on('createFail', refused);
  try {
    return await Promise.race([query, noTls]);
  } finally {
    pool?.removeListener('createFail', refused);
  }
}

type Shared<T> = { answer: T; startedAt: Date };
const reads = new Map<string, Promise<Shared<unknown>>>();

/** Whoever asks for the same while it is being read gets that answer. Callers check the rights of each. */
export function sharedRead<T>(key: string, read: () => Promise<T>): Promise<Shared<T>> {
  const running = reads.get(key) as Promise<Shared<T>> | undefined;
  if (running) return running;
  const startedAt = new Date();
  const started = read()
    .then(answer => ({ answer, startedAt }))
    .finally(() => reads.delete(key));
  reads.set(key, started);
  return started;
}

/** The server offers no encryption. Neither driver goes on without it. */
export const hasNoTls = (error: any): boolean =>
  error?.message === 'The server does not support SSL connections' ||
  error?.code === 'HANDSHAKE_NO_SSL_SUPPORT';

/** The server takes no plain connection. PostgreSQL gives one answer for this and for an account it does not let in. */
export const needsTls = (error: any): boolean => error?.code === 'ER_SECURE_TRANSPORT_REQUIRED';

export const NO_TLS = {
  code: 'DATABASE_NO_TLS',
  message:
    '회사 DB가 암호화(TLS)를 지원하지 않아 연결하지 못했습니다. 데이터를 연결한 사람이 연결 정보에서 암호화를 «사용 안 함»으로 바꾸면 암호화 없이 연결합니다.',
};

/** What a person is told. The driver's own words name hosts, tables and SQL, so they stay here. */
export function databaseFailure(error: any, connected: boolean): HttpException {
  if (error instanceof HttpException) return error;
  if (!connected && hasNoTls(error)) return new BadGatewayException(NO_TLS);
  if (!connected)
    return new BadGatewayException({
      code: 'DATABASE_UNREACHABLE',
      message:
        '회사 DB에 연결하지 못했습니다. DB가 꺼져 있거나 연결 정보가 바뀌었을 수 있습니다. 데이터를 연결한 사람에게 알려 주세요.',
    });
  // PostgreSQL, MySQL and MariaDB.
  if (error?.code === '57014' || [3024, 1969].includes(error?.errno))
    return new GatewayTimeoutException({
      code: 'DATABASE_SLOW',
      message: `계산이 ${
        metricTimeoutMs() / 1000
      }초 안에 끝나지 않아 회사 DB에서 멈췄습니다. 더 작은 표나 뷰로 지표를 만들어 주세요.`,
    });
  return new BadGatewayException({
    code: 'DATABASE_FAILED',
    message: '회사 DB에서 값을 읽지 못했습니다. 연결 상태를 확인해 주세요.',
  });
}

/** The time zone, the digits of a division and the time limit of a MySQL or MariaDB session. */
export async function mysqlSettings(query: DatabaseQuery, limitMs: number) {
  const [{ version }] = await query('SELECT VERSION() AS version');
  const mariadb = /mariadb/i.test(version);
  const stop = mariadb ? 'max_statement_time' : 'max_execution_time';
  const [before] = await query(
    `SELECT @@session.time_zone AS zone, @@session.div_precision_increment AS places, @@session.${stop} AS stop`,
  );
  const set = (zone: string, places: number, ms: number) =>
    query(`SET SESSION time_zone = ?, div_precision_increment = ?, ${stop} = ?`, [
      zone,
      places,
      ms,
    ]);
  return {
    // An average keeps only four more digits than its column unless it is told to.
    apply: () => set('+00:00', 16, mariadb ? limitMs / 1000 : limitMs),
    restore: () => set(before.zone, Number(before.places), Number(before.stop)),
  };
}
