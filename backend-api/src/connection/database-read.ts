import {
  BadGatewayException,
  GatewayTimeoutException,
  HttpException,
  ServiceUnavailableException,
} from '@nestjs/common';

/** Runs one statement with bound values. For PostgreSQL a `?` in a quoted name is written `\?`. */
export type DatabaseQuery = {
  (sql: string, bindings?: unknown[]): Promise<Record<string, any>[]>;
  client: 'pg' | 'mysql2';
};

const AT_ONCE = 2;
const WAIT_MS = 5_000;

export function metricTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
  const set = Number(env.METRIC_QUERY_TIMEOUT_MS);
  return Number.isSafeInteger(set) && set > 0 ? set : 10_000;
}

/** Of the whole process: the connection service is made in more than one module. */
const lines = new Map<number, { running: number; waiting: (() => void)[] }>();

/** Waits for one of the two places of a source, and gives back what frees it. */
export async function databaseTurn(id: number): Promise<() => void> {
  const line = lines.get(id) ?? { running: 0, waiting: [] };
  lines.set(id, line);
  if (line.running < AT_ONCE) line.running += 1;
  else
    await new Promise<void>((resolve, reject) => {
      const turn = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        line.waiting.splice(line.waiting.indexOf(turn), 1);
        reject(
          new ServiceUnavailableException({
            code: 'DATABASE_BUSY',
            message:
              '이 회사 DB에서 다른 지표를 계산하고 있어 읽지 못했습니다. 잠시 뒤 다시 시도해 주세요.',
          }),
        );
      }, WAIT_MS);
      line.waiting.push(turn);
    });
  return () => {
    const next = line.waiting.shift();
    if (next) next();
    else {
      line.running -= 1;
      if (!line.running) lines.delete(id);
    }
  };
}

/** What a person is told. The driver's own words name hosts, tables and SQL, so they stay here. */
export function databaseFailure(error: any): HttpException {
  if (error instanceof HttpException) return error;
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
