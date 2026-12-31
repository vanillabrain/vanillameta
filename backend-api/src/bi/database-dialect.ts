import type { MetricPeriod } from './structured-widget';

type Aggregation = 'SUM' | 'COUNT' | 'AVG';

/** What differs between the company databases that a metric can be read from. */
export type DatabaseDialect = {
  /** Lists what the account of the connection can read. */
  tables: string;
  /** The readable columns of the table that is bound as schema and name. */
  columns: string;
  numbers: string[];
  dates: string[];
  texts: string[];
  /** The one of `dates` that is a point in time, whose day depends on a time zone. */
  instant: string;
  /** Whether a statement can hold the name; the drivers take a `?` for a bound value. */
  usable: (name: string) => boolean;
  quote: (name: string) => string;
  text: (sql: string) => string;
  measure: (aggregation: Aggregation, column: string, type: string) => string;
  /**
   * The first day of the period a column is in, which reads YYYY-MM-DD as text. What has none, like infinity, stays
   * as the database writes it, apart from no date. Every `?` in it is the time zone.
   */
  period: (column: string, per: MetricPeriod, isInstant: boolean) => string;
  nullsLast: string;
  timeZone: (name: string) => string;
};

// Tables, views and what stands for one, without the parts of a partitioned table.
const POSTGRES_TABLES = `pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f') AND NOT c.relispartition
    AND n.nspname <> 'information_schema' AND n.nspname !~ '^pg_'
    AND has_schema_privilege(n.oid, 'USAGE') AND has_any_column_privilege(c.oid, 'SELECT')`;

export const POSTGRES: DatabaseDialect = {
  tables: `SELECT n.nspname AS "schemaName", c.relname AS "tableName" FROM ${POSTGRES_TABLES} ORDER BY 1, 2`,
  columns: `SELECT a.attname AS name, CASE WHEN t.typtype = 'e' THEN 'enum'
      ELSE format_type(CASE WHEN t.typtype = 'd' THEN t.typbasetype ELSE t.oid END, NULL) END AS type
    FROM pg_catalog.pg_attribute a JOIN pg_catalog.pg_type t ON t.oid = a.atttypid
    WHERE a.attnum > 0 AND NOT a.attisdropped AND has_column_privilege(a.attrelid, a.attnum, 'SELECT')
      AND a.attrelid = (SELECT c.oid FROM ${POSTGRES_TABLES} AND n.nspname = ? AND c.relname = ?)
    ORDER BY a.attnum`,
  numbers: ['smallint', 'integer', 'bigint', 'numeric', 'real', 'double precision'],
  dates: ['date', 'timestamp without time zone', 'timestamp with time zone'],
  texts: ['text', 'character varying', 'character', 'boolean', 'uuid', 'enum'],
  instant: 'timestamp with time zone',
  usable: () => true,
  quote: name => `"${name.replace(/"/g, '""').replace(/\?/g, '\\?')}"`,
  text: sql => `${sql}::text`,
  // PostgreSQL adds a real up in real, which keeps six digits.
  measure: (aggregation, column, type) =>
    `${aggregation}(${column}${type === 'real' ? '::float8' : ''})`,
  period: (column, per, isInstant) =>
    `date_trunc('${per}', ${column}${isInstant ? ' AT TIME ZONE ?' : '::timestamp'})::date`,
  nullsLast: ' NULLS LAST',
  timeZone: name => name,
};

/** MySQL and MariaDB. A schema is what they call a database, and the session runs in UTC. */
export const MYSQL: DatabaseDialect = {
  tables: `SELECT DISTINCT table_schema AS schemaName, table_name AS tableName FROM information_schema.columns
    WHERE table_schema NOT IN ('mysql', 'information_schema', 'performance_schema', 'sys')
      AND FIND_IN_SET('select', privileges) > 0 ORDER BY 1, 2`,
  columns: `SELECT column_name AS name, data_type AS type FROM information_schema.columns
    WHERE table_schema NOT IN ('mysql', 'information_schema', 'performance_schema', 'sys')
      AND FIND_IN_SET('select', privileges) > 0 AND table_schema = ? AND table_name = ?
    ORDER BY ordinal_position`,
  numbers: ['tinyint', 'smallint', 'mediumint', 'int', 'bigint', 'decimal', 'float', 'double'],
  dates: ['date', 'datetime', 'timestamp'],
  texts: ['char', 'varchar', 'tinytext', 'text', 'mediumtext', 'longtext', 'enum', 'uuid', 'year'],
  instant: 'timestamp',
  usable: name => !name.includes('?'),
  quote: name => `\`${name.replace(/`/g, '``')}\``,
  text: sql => `CAST(${sql} AS CHAR)`,
  measure: (aggregation, column) => `${aggregation}(${column})`,
  period: (column, per, isInstant) => {
    const day = isInstant ? `DATE(CONVERT_TZ(${column}, '+00:00', ?))` : `DATE(${column})`;
    // Not MAKEDATE, which takes the year 26 for 2026.
    const year = `DATE_SUB(${day}, INTERVAL (DAYOFYEAR(${day}) - 1) DAY)`;
    const first = {
      day,
      week: `DATE_SUB(${day}, INTERVAL (WEEKDAY(${day})) DAY)`,
      month: `DATE_SUB(${day}, INTERVAL (DAYOFMONTH(${day}) - 1) DAY)`,
      quarter: `DATE_ADD(${year}, INTERVAL (QUARTER(${day}) - 1) QUARTER)`,
      year,
    }[per];
    // MySQL can hold 0000-00-00 and 2026-05-00, which are in no week or month.
    return `CASE WHEN MONTH(${column}) * DAYOFMONTH(${column}) > 0 THEN DATE_FORMAT(${first}, '%Y-%m-%d')
      ELSE LEFT(CAST(${column} AS CHAR), 10) END`;
  },
  // Already so when the largest comes first.
  nullsLast: '',
  // Known to a server without time zone tables.
  timeZone: name => (name === 'UTC' ? '+00:00' : name),
};
