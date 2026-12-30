import type { Cell } from '../artifactDraft';

export type { Cell };

export type SheetContent = { columns: string[]; rows: Cell[][] };
/** What a cell shows: its own value, or what its formula comes to. */
export type Value = Cell | { error: string };

/** The column names are row 1, as in the Excel file, so the first row of values is row 2. */
export const FIRST_ROW = 2;

export const isFormula = (cell: unknown): cell is string => typeof cell === 'string' && cell.length > 1 && cell[0] === '=';
export const hasFormula = ({ rows }: SheetContent) => rows.some(row => row.some(isFormula));

const GROUPED = /^[-+]?\d{1,3}(,\d{3})+(\.\d+)?$/;
const DECIMAL = /^[-+]?(0|[1-9]\d*)(\.\d+)?$/;

/**
 * The amount that a text stands for: "1,200", "1.50" and "₩3,000" are ones, "007" is a name. A total that skipped them would be
 * wrong without a word. Past 15 digits a number changes, so a long id is a text too.
 */
export function amountIn(text: string): number | null {
  const typed = text
    .trim()
    .replace(/^([-+]?)[₩￦$€£¥]\s*(?=\d)/, '$1')
    .replace(/(\d)\s*원$/, '$1');
  if (!GROUPED.test(typed) && !DECIMAL.test(typed)) return null;
  const digits = typed.replace(/[-+,]/g, '');
  return digits.replace('.', '').length > 15 ? null : Number(typed.replace(/,/g, ''));
}

/** The number of the day that a text stands for: "2026-01-05". As a text it would be later than every date. */
export function dayIn(text: string): number | null {
  const [, year, , month, day] = /^\s*(\d{4})([-/.])(\d{1,2})\2(\d{1,2})\s*$/.exec(text)?.map(Number) ?? [];
  const date = new Date(Date.UTC(year, month - 1, day));
  if (!(year > 1900) || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return (date.getTime() - Date.UTC(1899, 11, 30)) / 86_400_000;
}

/** What a person typed or pasted into a sheet, as it is stored. "1.50" keeps its zero, and still counts as 1.5. */
export function typedCell(text: string): Cell {
  if (text === '') return null;
  if (/^(true|false)$/i.test(text)) return text.toLowerCase() === 'true';
  const amount = amountIn(text);
  return amount !== null && (GROUPED.test(text.trim()) || String(amount) === text) ? amount : text;
}
