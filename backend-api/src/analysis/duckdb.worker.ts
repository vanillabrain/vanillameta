import * as path from 'path';
import { parentPort } from 'worker_threads';
import { DuckDBInstance, DuckDBConnection, DuckDBTimestampTZValue } from '@duckdb/node-api';
import { importCommerce } from './commerce-import';
import { applyFileCorrection } from './file-correction';
import { buildFileLookup } from './file-lookup';
import { columnName } from '../utils/column-name.util';
import { removeDeletionImport, removeDeletionSqlite } from './source-file-deletion';

// The adapter defaults to the host offset independently of the connection's UTC setting.
DuckDBTimestampTZValue.timezoneOffsetInMinutes = 0;

const literal = (value: string) => `'${value.replace(/'/g, "''")}'`;
const identifier = (value: string) => `"${value.replace(/"/g, '""')}"`;
const normalize = (value: any): any => {
  if (typeof value === 'bigint') {
    const number = Number(value);
    return Number.isSafeInteger(number) ? number : value.toString();
  }
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(normalize);
  if (/^DuckDB(Decimal|Date|Time|Timestamp|Interval).*Value$/.test(value.constructor?.name || ''))
    return value.toString();
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, normalize(item)]));
};

const JSON_OPTIONS = "format='array', maximum_object_size=16777216";
const fileReader = (extension: string, source: string, sample = '') =>
  extension === '.parquet'
    ? `read_parquet(${source})`
    : extension === '.json'
    ? `read_json_auto(${source}, ${JSON_OPTIONS})`
    : `read_csv(${source}, header=true, ${sample}strict_mode=true)`;
const WITH_ZONE = String.raw`:\d\d(\.\d+)?(Z|[+-]\d\d(:?\d\d)?)$`;
/** The reader turns a JSON time with a zone into a TIMESTAMP in UTC, so whether it had one is read from the text. */
async function columnsWithZone(connection: DuckDBConnection, source: string, names: string[]) {
  if (!names.length) return new Set<string>();
  const texts = names.map(name => `${identifier(name)}: 'VARCHAR'`);
  const found = names.map(name => `bool_or(regexp_matches(${identifier(name)}, '${WITH_ZONE}'))`);
  const reader = await connection.runAndReadAll(
    `SELECT ${found.join(', ')}
     FROM read_json(${source}, ${JSON_OPTIONS}, columns={${texts.join(', ')}})`,
  );
  const [row] = reader.getRows();
  return new Set(names.filter((_, index) => row[index] === true));
}

/** The columns of the data and, when the data or the kept upload can tell, their headers in the file. */
async function fileColumns(connection: DuckDBConnection, sourcePath?: string) {
  const rows = async (sql: string) => (await connection.runAndReadAll(sql)).getRowObjects();
  const columns = (await rows('DESCRIBE uploaded_data')).map(column => ({
    name: String(column.column_name),
    type: String(column.column_type),
  }));
  const [stored] = await rows(
    "SELECT comment FROM duckdb_tables() WHERE table_name = 'uploaded_data' AND comment IS NOT NULL",
  );
  if (stored) {
    const headers: string[] = JSON.parse(String(stored.comment));
    return columns.map((column, i) => ({ ...column, header: headers[i] }));
  }
  if (sourcePath) {
    const reader = fileReader(path.extname(sourcePath), literal(sourcePath));
    // Data without stored headers is in the order of its file, so the columns of both match by position.
    const read = await rows(`DESCRIBE SELECT * FROM ${reader}`).catch(() => []);
    if (read.length === columns.length)
      return columns.map((column, i) => ({ ...column, header: String(read[i].column_name) }));
  }
  const comments = new Map(
    (
      await rows(
        "SELECT column_name, comment FROM duckdb_columns() WHERE table_name = 'uploaded_data' AND comment IS NOT NULL",
      )
    ).map(row => [String(row.column_name), String(row.comment)]),
  );
  if (!comments.size) return columns;
  return columns.map(column => ({ ...column, header: comments.get(column.name) ?? column.name }));
}

let runningConnection: DuckDBConnection;
let cancellationRequested = false;
let interrupting: NodeJS.Timeout;
parentPort.on('message', async task => {
  if (task.kind === 'cancel') {
    cancellationRequested = true;
    // The engine drops an interrupt that arrives before a statement starts executing, and the
    // parent waits for this task to answer. Keep asking until the thread is terminated.
    runningConnection?.interrupt();
    interrupting = setInterval(() => runningConnection?.interrupt(), 10);
    return;
  }
  clearInterval(interrupting);
  cancellationRequested = false;
  let instance: DuckDBInstance;
  let connection: DuckDBConnection;
  try {
    if (task.kind === 'remove') throw new Error('managed import deletion validation failed');
    if (task.kind === 'remove-sqlite') {
      await removeDeletionSqlite(task.root, task.filename, task.sourceId, task.proof);
      parentPort.postMessage({ id: task.id, result: {} });
      return;
    }
    if (task.kind === 'remove-owned') {
      await removeDeletionImport(task.root, task.filename, task.sourceId, task.proof);
      parentPort.postMessage({ id: task.id, result: {} });
      return;
    }
    instance = await DuckDBInstance.create(task.filename, {
      access_mode: ['import', 'commerce-import', 'file-correction', 'file-lookup'].includes(
        task.kind,
      )
        ? 'READ_WRITE'
        : 'READ_ONLY',
      memory_limit: task.memoryLimit,
      threads: String(task.threads),
      temp_directory: task.tempDirectory,
      max_temp_directory_size: task.tempLimit,
      enable_external_access: [
        'import',
        'commerce-import',
        'file-correction',
        'file-lookup',
        'file-columns',
      ].includes(task.kind)
        ? 'true'
        : 'false',
      autoinstall_known_extensions: 'false',
      autoload_known_extensions: 'false',
      allow_unsigned_extensions: 'false',
    });
    connection = await instance.connect();
    if (cancellationRequested) throw new Error('analysis task cancelled');
    await connection.run("SET TimeZone = 'UTC'");
    runningConnection = connection;
    if (cancellationRequested) throw new Error('analysis task cancelled');
    let result: any;
    if (task.kind === 'file-columns') {
      result = await fileColumns(connection, task.sourcePath);
    } else if (task.kind === 'file-lookup') {
      result = normalize(
        await buildFileLookup(
          connection,
          task.factFilename,
          task.lookupFilename,
          task.definition,
          task.materialize,
          task.maxResultBytes,
        ),
      );
      if (Buffer.byteLength(JSON.stringify(result)) > task.maxResultBytes)
        throw Object.assign(
          new Error(
            '연결 미리보기 결과가 큽니다. 큰 텍스트 열을 줄인 뒤 다시 확인해 주세요. 원본은 유지됩니다.',
          ),
          { code: 'FILE_LOOKUP_INVALID' },
        );
    } else if (task.kind === 'file-correction') {
      result = await applyFileCorrection(connection, task.retainedFilename, task.settings);
      await connection.run('CHECKPOINT');
    } else if (task.kind === 'commerce-import') {
      result = await importCommerce(connection, {
        files: {
          orders: task.sourcePaths[0],
          payments: task.sourcePaths[1],
          refunds: task.sourcePaths[2],
          ...(task.sourcePaths[3] ? { customers: task.sourcePaths[3] } : {}),
        },
        sampleType: task.sampleType,
      });
      if (task.analytical && result.valid) {
        // One row per order: independently aggregate events before joining, avoiding payment/refund fanout.
        // Time grouping is explicitly an order-date cohort, not payment/refund cash-flow event time.
        await connection.run(`CREATE TABLE uploaded_data AS
          WITH payments AS (
            SELECT order_id, SUM(amount) AS revenue FROM commerce_payments
            WHERE payment_status='succeeded' GROUP BY order_id
          ), refunds AS (
            SELECT order_id, SUM(amount) AS refund_amount, COUNT(*) AS refund_count
            FROM commerce_refunds GROUP BY order_id
          )
          SELECT o.ordered_at, o.channel, o.currency,
            CAST(COALESCE(p.revenue,0) AS DECIMAL(18,2)) AS revenue,
            CAST(COALESCE(r.refund_amount,0) AS DECIMAL(18,2)) AS refund_amount,
            CAST(COALESCE(p.revenue,0)-COALESCE(r.refund_amount,0) AS DECIMAL(18,2)) AS net_amount,
            CASE WHEN p.order_id IS NOT NULL THEN 1 ELSE 0 END AS paid_orders,
            CASE WHEN r.order_id IS NOT NULL THEN 1 ELSE 0 END AS refunded_orders
          FROM commerce_orders o LEFT JOIN payments p USING(order_id)
          LEFT JOIN refunds r USING(order_id)`);
      }
      await connection.run('CHECKPOINT');
    } else if (task.kind === 'import') {
      const source = literal(task.sourcePath);
      const reader = fileReader(task.extension, source, 'sample_size=-1, ');
      if (task.extension === '.json') {
        const invalid = await connection.runAndReadAll(
          `SELECT count(*) AS n FROM read_json_objects(${source}, format='array') WHERE json_type(json) <> 'OBJECT'`,
        );
        if (Number(invalid.getRowObjects()[0].n))
          throw new Error('json file must contain an array of objects');
      }
      await connection.run(`CREATE VIEW imported AS SELECT * FROM ${reader}`);
      const schema = await connection.runAndReadAll('DESCRIBE imported');
      const columns = schema.getRowObjects();
      const replaced: { name: string; header?: string }[] = task.replaced ?? [];
      const known = replaced.filter(({ header }) => header !== undefined);
      // Names from before they kept Korean, and no headers to match them by: the same file has to get them again.
      // That cannot be told from names that were ASCII in the file, which then also go on as before.
      const isUnreadable =
        known.length < replaced.length && replaced.every(({ name }) => /^\w+$/.test(name));
      const tidy = (header: string) => header.trim().normalize('NFC');
      // A blank at either end of a header, or how its Korean is composed, is no change, unless only that tells two
      // columns apart.
      const trims = [
        known.map(({ header }) => header),
        columns.map(column => String(column.column_name)),
      ].every(list => new Set(list.map(tidy)).size === list.length);
      const key = (header: string) => (trims ? tidy(header) : header);
      const kept = new Map(known.map(({ name, header }) => [key(header), name]));
      const seen = new Set(known.map(({ name }) => name.toLowerCase()));
      const times = columns.filter(column => column.column_type === 'TIMESTAMP');
      const zoned = await columnsWithZone(
        connection,
        source,
        task.extension === '.json' ? times.map(column => String(column.column_name)) : [],
      );
      const headers = new Map<string, string>();
      const projection = columns.map((column: any, index) => {
        const name = String(column.column_name);
        let safe = kept.get(key(name));
        if (!safe) {
          safe =
            columnName(isUnreadable ? name.trim().replace(/\W/g, '_') : name) || `col_${index + 1}`;
          while (seen.has(safe.toLowerCase())) safe += '_';
          seen.add(safe.toLowerCase());
        }
        if (safe !== tidy(name)) headers.set(safe, tidy(name).slice(0, 100));
        const type = String(column.column_type);
        const expression = /STRUCT|MAP|\[/.test(type)
          ? `to_json(${identifier(name)})`
          : zoned.has(name) && !task.withoutZone.includes(safe)
          ? `CAST(${identifier(name)} AS TIMESTAMP WITH TIME ZONE)`
          : identifier(name);
        return { name, safe, sql: `${expression} AS ${identifier(safe)}` };
      });
      // Business names and metrics hold on to the order of the columns, so the replaced data sets it.
      const places = new Map(replaced.map(({ name }, index) => [name, index]));
      const place = ({ safe }: { safe: string }) => places.get(safe) ?? places.size;
      projection.sort((a, b) => place(a) - place(b));
      await connection.run(
        `CREATE TABLE uploaded_data AS SELECT ${projection
          .map(({ sql }) => sql)
          .join(', ')} FROM imported`,
      );
      // Every header, in the order of the table, for the file that replaces this one.
      await connection.run(
        `COMMENT ON TABLE uploaded_data IS ${literal(
          JSON.stringify(projection.map(({ name }) => name)),
        )}`,
      );
      // What the column was called in the file, for people and an AI: 금액(원) is 금액_원_ here.
      for (const [column, header] of headers)
        await connection.run(
          `COMMENT ON COLUMN uploaded_data.${identifier(column)} IS ${literal(header)}`,
        );
      await connection.run('DROP VIEW imported');
      const count = await connection.runAndReadAll('SELECT count(*) AS rows FROM uploaded_data');
      const rows = Number(count.getRowObjects()[0].rows);
      if (!rows) throw new Error('no rows found in the uploaded file');
      await connection.run('CHECKPOINT');
      result = { rows };
    } else {
      // Stream only a bounded result; do not materialize SELECT * into the API's heap.
      const reader = await connection.streamAndReadUntil(task.sql, task.maxRows + 1, task.bindings);
      if (reader.currentRowCount > task.maxRows || !reader.done) {
        throw new Error(
          `query result exceeds ${task.maxRows} rows; add LIMIT or aggregate the data`,
        );
      }
      let bytes = 0;
      const maxBytes = task.maxResultBytes;
      // Validate variable-width cells before building row objects and cloning across threads.
      for (let row = 0; row < reader.currentRowCount; row++) {
        for (let column = 0; column < reader.columnCount; column++) {
          const value = reader.value(column, row);
          const size = typeof value === 'string' ? Buffer.byteLength(value) : 32;
          bytes += size;
          if (size > 1024 * 1024 || bytes > maxBytes)
            throw new Error('query result too large; aggregate or select fewer columns');
        }
      }
      const datas = reader.getRowObjects().map(normalize);
      if (Buffer.byteLength(JSON.stringify(datas)) > maxBytes)
        throw new Error('query result too large');
      const fields = reader.columnNames().map((name, index) => {
        const type = reader.columnType(index).toString();
        return {
          columnName: name,
          columnType:
            /^(U?TINYINT|U?SMALLINT|U?INTEGER|U?BIGINT|U?HUGEINT|FLOAT|DOUBLE|DECIMAL)/.test(type)
              ? 'number'
              : /^(DATE|TIME|TIMESTAMP)/.test(type)
              ? 'date'
              : 'string',
        };
      });
      result = { datas, fields };
    }
    runningConnection = undefined;
    connection.closeSync();
    connection = undefined;
    instance.closeSync();
    instance = undefined;
    parentPort.postMessage({ id: task.id, result });
  } catch (error) {
    runningConnection = undefined;
    connection?.closeSync();
    instance?.closeSync();
    const message =
      task.kind === 'remove-sqlite'
        ? 'managed SQLite deletion validation failed'
        : ['remove-owned', 'remove'].includes(task.kind)
        ? 'managed import deletion validation failed'
        : /Expected top-level JSON array/.test(error.message)
        ? 'json file must contain an array of objects'
        : error.message
            .replaceAll(task.sourcePath || '\0', '<uploaded file>')
            .replaceAll(task.sourcePaths?.[0] || '\0', '<orders CSV>')
            .replaceAll(task.sourcePaths?.[1] || '\0', '<payments CSV>')
            .replaceAll(task.sourcePaths?.[2] || '\0', '<refunds CSV>');
    parentPort.postMessage({
      id: task.id,
      error: message
        .replaceAll(task.retainedFilename || '\0', '<retained file>')
        .replaceAll(task.factFilename || '\0', '<fact file>')
        .replaceAll(task.lookupFilename || '\0', '<lookup file>'),
      ...(['file-correction', 'file-lookup'].includes(task.kind) && error.code
        ? { errorCode: error.code }
        : {}),
    });
  }
});
