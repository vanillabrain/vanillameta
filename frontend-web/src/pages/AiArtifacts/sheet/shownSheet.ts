import type { Cell } from '../artifactDraft';
import { amount } from '../chartOption';
import { amountIn, isFormula, SheetContent, Value } from './sheetCells';

/** Numbers that name something: neither an order nor the year 2026 is an amount. */
const NAMES_THINGS = /(번호|코드|사번|학번|(\b|_)(id|code|number|no\.?))\s*(\([^)]*\))?$/i;
const CAMEL_CASE = /(?<=[a-z])(?=(Id|Code|Number|No)$)/;
const isYear = (value: Cell) => Number.isInteger(value) && Number(value) >= 1900 && Number(value) <= 2100;

const isMoney = (value: Value) => /[₩￦$€£¥원]/.test(String(value)) && amountIn(String(value)) !== null;

export const isError = (value: Value | undefined): value is { error: string } => typeof value === 'object' && value !== null;

/** One divided by three would fill the cell. What was typed shows every digit, and a file keeps them all. */
export const rounded = (value: number) => Number(Math.abs(value) < 1 ? value.toPrecision(4) : value.toFixed(4));

/** Numbers line up on the right only when the whole column is numbers. "₩3,000" is one: a total counts it. */
const numericColumns = (columns: string[], rows: Value[][]) =>
  columns.map((_, column) => {
    const values = rows.map(row => row[column]).filter(value => value !== null && value !== '…' && !isError(value));
    return values.length > 0 && values.every(value => typeof value === 'number' || isMoney(value));
  });

/** The columns whose numbers are amounts, which are read with a comma at every thousand. */
export function amountColumns(columns: string[], rows: Value[][], numeric = numericColumns(columns, rows)) {
  return columns.map((name, column) => {
    const values = rows.map(row => row[column]).filter(value => typeof value === 'number');
    return numeric[column] && !NAMES_THINGS.test(name.trim().replace(CAMEL_CASE, ' ')) && !values.every(isYear);
  });
}

/** What every cell shows. `values` is null until the formulas are calculated. */
export function shownSheet({ columns, rows: cells }: SheetContent, values: Value[][] | null, failed: boolean) {
  // Until they are calculated, and when they cannot be, the formulas themselves are no values to read.
  const rows: Value[][] = values ?? cells.map(row => row.map(cell => (isFormula(cell) ? (failed ? cell : '…') : cell)));
  const numeric = numericColumns(columns, rows);
  const grouped = amountColumns(columns, rows, numeric);
  const shown = rows.map((row, index) =>
    row.map((found, column) => {
      if (isError(found)) return found.error;
      const value = typeof found === 'number' && isFormula(cells[index][column]) ? rounded(found) : found;
      if (value === null) return '';
      return grouped[column] && typeof value === 'number' ? amount(value) : String(value);
    }),
  );
  return { rows, numeric, shown };
}
