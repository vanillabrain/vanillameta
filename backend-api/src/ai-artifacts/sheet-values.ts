import { existsSync } from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { Logger } from '@nestjs/common';
import { FIRST_ROW, hasFormula, isFormula, SheetContent, Value } from './sheet-cells';

/** How a sheet calculates. Both the AI in the app and the one behind MCP are told about it in these words. */
export const SHEET_FORMULAS = [
  'A cell that starts with = is a formula and is calculated when the sheet is shown, as in Excel: "=B2*C2", "=SUM(D2:D4)".',
  'The column names are row 1, so the first row of values is row 2 and the first column is A.',
  'Write totals, shares and whatever follows from other cells as formulas, never as a number you worked out, and use the English function names with commas.',
  'A total goes into the last row. After adding, removing or moving rows, make every formula match the new rows.',
  'Cells have no number format: for a percentage name the unit in the column and multiply, as in "=ROUND(D2/D$6*100,1)" under "Share (%)".',
  'A cell such as "2026-01-05" is a real date: compare and subtract it directly, take parts with YEAR(), MONTH() or TEXT(A2,"yyyy-mm-dd"), and do not use LEFT() or DATEVALUE() on it.',
  'Every formula gives one value: UNIQUE, FILTER, SORT and SEQUENCE only work inside another function such as SUM or COUNTA.',
  'Only the cells of the same sheet can be used, and TODAY() and NOW() are allowed.',
].join(' ');

/** A formula can fill the memory or never end, and anyone who shares a sheet can write one. */
const TIMEOUT_MS = 3_000;
const MEMORY_BYTES = 256 * 1024 * 1024;
const MAX_WAITING = 8;

export type SheetValues =
  | { values: Record<string, string | number | boolean | null> }
  | { valuesError: string };

export function addressOf(row: number, column: number): string {
  let letters = '';
  for (let left = column + 1; left > 0; left = Math.floor((left - 1) / 26))
    letters = String.fromCharCode(65 + ((left - 1) % 26)) + letters;
  return letters + (row + FIRST_ROW);
}

function calculateApart(content: SheetContent): Promise<Value[][]> {
  const compiled = path.join(__dirname, 'sheet.worker.js');
  const worker = existsSync(compiled)
    ? new Worker(compiled, { workerData: content })
    : new Worker(path.join(__dirname, 'sheet.worker.ts'), {
        workerData: content,
        execArgv: [
          '-r',
          path.join(__dirname, '../../scripts/typescript-api-compat.cjs'),
          '-r',
          require.resolve('ts-node/register/transpile-only'),
        ],
      });
  return new Promise<Value[][]>((resolve, reject) => {
    let before = process.memoryUsage().rss;
    const memory = setInterval(() => {
      if (process.memoryUsage().rss - before > MEMORY_BYTES) stop(new Error('too much memory'));
    }, 50);
    // The clock starts when the engine is ready, so a slow start is not taken for a slow sheet.
    let clock = setTimeout(() => stop(new Error('no start')), 10 * TIMEOUT_MS);
    let settled = false;
    const stop = (error: Error | null, values?: Value[][]) => {
      if (settled) return;
      settled = true;
      clearInterval(memory);
      clearTimeout(clock);
      // The next one starts only when this one has given its memory back.
      void worker.terminate().then(() => (error ? reject(error) : resolve(values)));
    };
    worker.on('message', message => {
      if (message !== 'ready') return stop(null, message);
      before = process.memoryUsage().rss;
      clearTimeout(clock);
      clock = setTimeout(() => stop(new Error('timeout')), TIMEOUT_MS);
    });
    worker.on('error', stop);
    worker.on('exit', () => stop(new Error('the worker stopped')));
  });
}

const logger = new Logger('SheetValues');
let waiting = 0;
let last: Promise<unknown> = Promise.resolve();

/** What the formulas of a sheet come to, by address; null for what has none. Times are in UTC. */
export async function sheetValues(artifact: {
  kind: string;
  content: Record<string, unknown>;
}): Promise<SheetValues | null> {
  const content = artifact.content as SheetContent;
  if (artifact.kind !== 'sheet' || !hasFormula(content)) return null;
  // What a person reads with their own rights is not for an AI, nor is a total that gives it away.
  if (content.rows.some(row => row.some(cell => isFormula(cell) && /METRIC\s*\(/i.test(cell))))
    return {
      valuesError:
        'This sheet reads company metrics, whose values are shown only on the screen and are never sent to an AI.',
    };
  const failed = { valuesError: 'The formulas could not be calculated here.' };
  if (waiting >= MAX_WAITING)
    return {
      valuesError:
        'Too many sheets are being calculated right now. Read this one again in a moment.',
    };
  waiting += 1;
  const turn = last.then(() => calculateApart(content));
  last = turn.catch(() => undefined);
  try {
    const rows = await turn;
    const values = {};
    content.rows.forEach((row, index) =>
      row.forEach((cell, column) => {
        if (!isFormula(cell)) return;
        const value = rows[index][column];
        values[addressOf(index, column)] =
          value !== null && typeof value === 'object' ? value.error : value;
      }),
    );
    return { values };
  } catch (error) {
    logger.warn(`A sheet was not calculated: ${error instanceof Error ? error.message : error}`);
    return failed;
  } finally {
    waiting -= 1;
  }
}
