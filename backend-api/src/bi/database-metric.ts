import { BadRequestException, ConflictException } from '@nestjs/common';
import type { DatabaseQuery } from '../connection/database-read';
import { METRIC_ROWS, MetricPeriod } from './structured-widget';

export type DatabaseTable = { schemaName: string; tableName: string };
export type DatabaseColumn = { name: string; type: string; numeric: boolean; temporal: boolean };
export type DatabaseTableColumns = { name: string; columns: DatabaseColumn[] };
export type DatabaseMetric = DatabaseTable & {
  sourceId: number;
  aggregation: 'SUM' | 'COUNT' | 'AVG';
  column: string;
  label: string;
  unit: string;
  decimalPlaces: number;
};

export const DATABASE_AGGREGATIONS = ['SUM', 'COUNT', 'AVG'];

/** Sources whose tables a metric can be made on. Redshift speaks through the same driver and is not PostgreSQL. */
export const hasDatabaseMetrics = (source: { engine: string; type?: string }) =>
  source.engine === 'pg' && source.type !== 'redshift';

export const isDatabaseMetric = (definition: any): definition is DatabaseMetric =>
  typeof definition?.schemaName === 'string';

export const tableLabel = ({ schemaName, tableName }: DatabaseTable) =>
  `${schemaName}.${tableName}`;

const NUMBERS = ['smallint', 'integer', 'bigint', 'numeric', 'real', 'double precision'];
const INSTANT = 'timestamp with time zone';
const DATES = ['date', 'timestamp without time zone', INSTANT];
const TEXTS = ['text', 'character varying', 'character', 'boolean', 'uuid', 'enum'];

// Tables, views and what stands for one, without the parts of a partitioned table.
const READABLE = `pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f') AND NOT c.relispartition
    AND n.nspname <> 'information_schema' AND n.nspname !~ '^pg_'
    AND has_schema_privilege(n.oid, 'USAGE') AND has_any_column_privilege(c.oid, 'SELECT')`;

/** The tables that the account of the connection can read. */
export async function readTables(query: DatabaseQuery): Promise<DatabaseTable[]> {
  const rows = await query(
    `SELECT n.nspname AS "schemaName", c.relname AS "tableName" FROM ${READABLE} ORDER BY 1, 2`,
  );
  return rows.map(({ schemaName, tableName }) => ({ schemaName, tableName }));
}

/** The columns of one table that a metric can add up or be grouped by, or null without a readable table. */
export async function readColumns(
  query: DatabaseQuery,
  { schemaName, tableName }: DatabaseTable,
): Promise<DatabaseColumn[] | null> {
  const rows = await query(
    `SELECT a.attname AS name, CASE WHEN t.typtype = 'e' THEN 'enum'
       ELSE format_type(CASE WHEN t.typtype = 'd' THEN t.typbasetype ELSE t.oid END, NULL) END AS type
     FROM pg_catalog.pg_attribute a JOIN pg_catalog.pg_type t ON t.oid = a.atttypid
     WHERE a.attnum > 0 AND NOT a.attisdropped AND has_column_privilege(a.attrelid, a.attnum, 'SELECT')
       AND a.attrelid = (SELECT c.oid FROM ${READABLE} AND n.nspname = ? AND c.relname = ?)
     ORDER BY a.attnum`,
    [schemaName, tableName],
  );
  if (!rows.length) return null;
  return rows
    .filter(({ type }) => [...NUMBERS, ...DATES, ...TEXTS].includes(type))
    .map(({ name, type }) => ({
      name,
      type,
      numeric: NUMBERS.includes(type),
      temporal: DATES.includes(type),
    }));
}

const quote = (name: string) => `"${name.replace(/"/g, '""').replace(/\?/g, '\\?')}"`;

/** The first day of the period a value is in. An instant is on the day it has in `timeZone`. */
function periodOf({ name, type }: DatabaseColumn, per: MetricPeriod, timeZone: string) {
  const at = type === INSTANT ? `${quote(name)} AT TIME ZONE ?` : `${quote(name)}::timestamp`;
  return {
    sql: `to_char(date_trunc('${per}', ${at}), 'YYYY-MM-DD')`,
    bindings: type === INSTANT ? [timeZone] : [],
  };
}

function measureOf({ aggregation, column }: DatabaseMetric, columns: DatabaseColumn[]) {
  if (aggregation === 'COUNT') return 'COUNT(*)';
  const field = columns.find(({ name }) => name === column);
  if (!field?.numeric) throw changed();
  // PostgreSQL adds a real up in real, which keeps six digits.
  return `${aggregation}(${quote(column)}${field.type === 'real' ? '::float8' : ''})`;
}

export const changed = () =>
  new ConflictException({
    code: 'DATABASE_CHANGED',
    message:
      '지표가 쓰는 표나 열을 회사 DB에서 찾을 수 없습니다. 이름이 바뀌었거나 연결한 계정이 읽을 수 없는 표입니다.',
  });

/** The groups of a metric as exact text, one more than a page gets: the largest values, or the newest dates. */
export async function readMetric(
  query: DatabaseQuery,
  metric: DatabaseMetric,
  { by, per, timeZone }: { by?: string; per?: MetricPeriod; timeZone: string },
): Promise<{ dated: boolean; rows: { dimension?: string | null; value: string | null }[] }> {
  const columns = await readColumns(query, metric);
  if (!columns) throw changed();
  const measure = measureOf(metric, columns);
  const from = `FROM ${quote(metric.schemaName)}.${quote(metric.tableName)}`;
  if (by === undefined)
    return { dated: false, rows: await rowsOf(query, `SELECT ${measure}::text AS value ${from}`) };
  const column = columns.find(({ name }) => name === by);
  if (!column) throw new BadRequestException('by: a column of the table of this metric is needed');
  if (per && !column.temporal)
    throw new BadRequestException('기간으로 묶으려면 날짜 컬럼이 필요합니다.');
  const limit = `LIMIT ${METRIC_ROWS + 1}`;
  if (!column.temporal)
    return {
      dated: false,
      rows: await rowsOf(
        query,
        `SELECT ${quote(by)}::text AS dimension, ${measure}::text AS value ${from}
         GROUP BY ${quote(by)} ORDER BY ${measure} DESC NULLS LAST, 1 ${limit}`,
      ),
    };
  const period = periodOf(column, per ?? 'day', timeZone);
  return {
    dated: true,
    rows: await rowsOf(
      query,
      `SELECT ${period.sql} AS dimension, ${measure}::text AS value ${from}
       GROUP BY 1 ORDER BY 1 DESC NULLS LAST ${limit}`,
      period.bindings,
    ),
  };
}

const rowsOf = (query: DatabaseQuery, sql: string, bindings: unknown[] = []) =>
  query(sql, bindings) as Promise<{ dimension?: string | null; value: string | null }[]>;

/** Rounded half away from zero to `places`, as the text of all its digits. */
function rounded(text: string, places: number): string {
  const [, sign, whole, part = ''] = /^(-?)(\d+)(?:\.(\d+))?$/.exec(text);
  const cut = BigInt(whole + part.padEnd(places + 1, '0').slice(0, places + 1));
  const digits = String((cut + BigInt(5)) / BigInt(10)).padStart(places + 1, '0');
  const number = places ? `${digits.slice(0, -places)}.${digits.slice(-places)}` : digits;
  return /[1-9]/.test(digits) ? sign + number : number;
}

/**
 * A number where one shows every digit of the value at the decimal places of the metric, and otherwise the
 * exact digits as text: a number in JavaScript would quietly show other ones.
 */
export function exactValue(text: string | null, places: number): number | string | null {
  if (text === null) return null;
  const value = Number(text);
  if (!Number.isFinite(value))
    throw new BadRequestException('이 지표의 계산 결과는 숫자가 아닙니다(NaN 또는 무한대).');
  // A sum of floats is a float at its source too, and only those come with an exponent.
  if (/e/i.test(text)) return value;
  const shown = rounded(text, places);
  if (Number(shown).toFixed(places) === shown) return value;
  return text.includes('.') ? text.replace(/\.?0+$/, '') : text;
}
