import {
  BadRequestException,
  ConflictException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { DatabaseQuery } from '../connection/database-read';
import { DatabaseDialect, MYSQL, POSTGRES } from './database-dialect';
import { METRIC_ROWS, MetricPeriod } from './structured-widget';

export type DatabaseTable = { schemaName: string; tableName: string };
export type DatabaseColumn = { name: string; type: string; numeric: boolean; temporal: boolean };
export type DatabaseTableColumns = DatabaseTable & { name: string; columns: DatabaseColumn[] };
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
  source.engine === 'mysql2' || (source.engine === 'pg' && source.type !== 'redshift');

export const isDatabaseMetric = (definition: any): definition is DatabaseMetric =>
  typeof definition?.schemaName === 'string';

export const tableLabel = ({ schemaName, tableName }: DatabaseTable) =>
  `${schemaName}.${tableName}`;

/** What an AI is told of a metric of a company database, given the tables that can be read now. */
export function metricTable(metric: DatabaseMetric, tables: DatabaseTableColumns[]) {
  const table = tableLabel(metric);
  const columns = tables.find(({ name }) => name === table)?.columns;
  const readable =
    columns &&
    (metric.aggregation === 'COUNT' || columns.some(c => c.name === metric.column && c.numeric));
  return {
    table,
    ...(readable
      ? {}
      : { problem: 'This metric cannot be read now. Do not use it, and tell the person.' }),
  };
}

const dialectOf = ({ client }: DatabaseQuery) => (client === 'mysql2' ? MYSQL : POSTGRES);

/** The tables that the account of the connection can read. */
export async function readTables(query: DatabaseQuery): Promise<DatabaseTable[]> {
  const { tables, usable } = dialectOf(query);
  return (await query(tables))
    .filter(row => usable(row.schemaName) && usable(row.tableName))
    .map(({ schemaName, tableName }) => ({ schemaName, tableName }));
}

/** The columns of one table that a metric can add up or be grouped by, or null without a readable table. */
export async function readColumns(
  query: DatabaseQuery,
  { schemaName, tableName }: DatabaseTable,
): Promise<DatabaseColumn[] | null> {
  const { columns, numbers, dates, texts, usable } = dialectOf(query);
  if (!usable(schemaName) || !usable(tableName)) return null;
  const rows = await query(columns, [schemaName, tableName]);
  if (!rows.length) return null;
  return rows
    .filter(({ name, type }) => usable(name) && [...numbers, ...dates, ...texts].includes(type))
    .map(({ name, type }) => ({
      name,
      type,
      numeric: numbers.includes(type),
      temporal: dates.includes(type),
    }));
}

/** Named with the table, or MySQL takes a column called `value` for the value that is selected. */
const columnOf = ({ quote }: DatabaseDialect, name: string) => `t.${quote(name)}`;

function measureOf(
  dialect: DatabaseDialect,
  { aggregation, column }: DatabaseMetric,
  columns: DatabaseColumn[],
) {
  if (aggregation === 'COUNT') return 'COUNT(*)';
  const field = columns.find(({ name }) => name === column);
  if (!field?.numeric) throw changed();
  return dialect.measure(aggregation, columnOf(dialect, column), field.type);
}

/** MySQL answers NULL for a time zone it has no table of, which would put every row under no date. */
async function assertZone(query: DatabaseQuery, zone: string) {
  if (query.client !== 'mysql2') return;
  const [{ known }] = await query(
    "SELECT CONVERT_TZ('2026-01-01 00:00:00', '+00:00', ?) IS NOT NULL AS known",
    [zone],
  );
  if (!Number(known))
    throw new ConflictException({
      code: 'DATABASE_ZONE',
      message: `회사 DB가 시간대 ${zone}을(를) 몰라 날짜를 셀 수 없습니다. DB 관리자에게 시간대 표를 넣어 달라고 하세요.`,
    });
}

export const changed = () =>
  new ConflictException({
    code: 'DATABASE_CHANGED',
    message:
      '지표가 쓰는 표나 열을 회사 DB에서 찾을 수 없습니다. 이름이 바뀌었거나 연결한 계정이 읽을 수 없는 표입니다.',
  });

type Labelled = { name: string; label?: string };
const labelCount = (columns: Labelled[], label: string) =>
  columns.filter(column => column.label === label).length;

/** A column by its own name, or by what people call it when that is the name of no other one. */
export function columnNamed<T extends Labelled>(columns: T[], by: string): T {
  const own = columns.find(({ name }) => name === by);
  if (own) return own;
  if (labelCount(columns, by) !== 1) throw noSuchColumn(by, columns);
  return columns.find(({ label }) => label === by);
}

function noSuchColumn(by: string, columns: Labelled[]) {
  const isFree = (label: string) =>
    labelCount(columns, label) === 1 && !columns.some(({ name }) => name === label);
  const names = columns.map(({ name, label }) => (label && isFree(label) ? label : name));
  return new BadRequestException({
    code: 'COLUMN_UNKNOWN',
    message: `이름이 «${by}»인 열을 하나로 정할 수 없습니다. 쓸 수 있는 이름: ${names.join(', ')}`,
    columns: names,
  });
}

/** The groups of a metric as exact text, one more than a page gets: the largest values, or the newest dates. */
export async function readMetric(
  query: DatabaseQuery,
  metric: DatabaseMetric,
  { by, per, timeZone }: { by?: string; per?: MetricPeriod; timeZone: string },
): Promise<{
  dated: boolean;
  isInstant?: boolean;
  rows: { dimension?: string | null; value: string | null }[];
}> {
  const columns = await readColumns(query, metric);
  if (!columns) throw changed();
  const dialect = dialectOf(query);
  const { quote, text, nullsLast } = dialect;
  const measure = measureOf(dialect, metric, columns);
  const from = `FROM ${quote(metric.schemaName)}.${quote(metric.tableName)} t`;
  if (by === undefined)
    return {
      dated: false,
      rows: await rowsOf(query, `SELECT ${text(measure)} AS value ${from}`),
    };
  const column = columns.find(({ name }) => name === by);
  if (!column) throw noSuchColumn(by, columns);
  if (per && !column.temporal)
    throw new BadRequestException('기간으로 묶으려면 날짜 컬럼이 필요합니다.');
  const limit = `LIMIT ${METRIC_ROWS + 1}`;
  const name = columnOf(dialect, by);
  if (!column.temporal)
    return {
      dated: false,
      rows: await rowsOf(
        query,
        `SELECT ${text(name)} AS dimension, ${text(measure)} AS value ${from}
         GROUP BY ${name} ORDER BY ${measure} DESC${nullsLast}, 1 ${limit}`,
      ),
    };
  const isInstant = column.type === dialect.instant;
  const zone = dialect.timeZone(timeZone);
  if (isInstant) await assertZone(query, zone);
  const period = dialect.period(name, per ?? 'day', isInstant);
  return {
    dated: true,
    isInstant,
    rows: await rowsOf(
      query,
      `SELECT ${text('dimension')} AS dimension, value FROM (
         SELECT ${period} AS dimension, ${text(measure)} AS value ${from} GROUP BY 1
       ) g ORDER BY g.dimension DESC${nullsLast} ${limit}`,
      // PostgreSQL names the zone once, and a `?` in one of its names is escaped.
      isInstant ? period.match(/(?<!\\)\?/g).map(() => zone) : [],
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

/** PostgreSQL adds these up like numbers. They stay text, so that a group of them is neither a value nor empty. */
export const isNotNumber = (text: string | null) => text !== null && !/\d/.test(text);

export const notNumber = () =>
  new UnprocessableEntityException({
    code: 'DATABASE_NOT_NUMBER',
    message:
      '이 지표의 표에 숫자로 계산할 수 없는 값(NaN 또는 무한대)이 있어 값을 낼 수 없습니다. 지표를 만든 사람에게 알려 주세요.',
  });

/** What a number in JavaScript and a cell of a sheet both keep. */
const DIGITS = 15;

/**
 * A number where one shows the value rightly rounded to the decimal places of the metric, and otherwise the exact
 * digits as text: a number in JavaScript would quietly show other ones.
 */
export function exactValue(text: string | null, places: number): number | string | null {
  if (text === null || isNotNumber(text)) return text;
  // A sum of floats is a float at its source too, and only those come with an exponent.
  if (/e/i.test(text)) return Number(text);
  const shown = rounded(text, places);
  if (shown.replace(/\D/g, '').replace(/^0+/, '').length > DIGITS)
    return text.includes('.') ? text.replace(/\.?0+$/, '') : text;
  const value = Number(text);
  // The nearest number can lie on the other side of a half, and the two ways to show one differ there.
  const ways = [
    value.toFixed(places),
    value.toLocaleString('en', {
      useGrouping: false,
      minimumFractionDigits: places,
      maximumFractionDigits: places,
    }),
  ];
  return ways.every(way => rounded(way, places) === shown) ? value : Number(shown);
}
