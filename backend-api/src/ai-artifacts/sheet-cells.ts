export type Cell = string | number | boolean | null;

export type SheetContent = { columns: string[]; rows: Cell[][] };
/** What a cell shows: its own value, or what its formula comes to. */
export type Value = Cell | { error: string };

/** The column names are row 1, as in the Excel file, so the first row of values is row 2. */
export const FIRST_ROW = 2;

export const isFormula = (cell: unknown): cell is string =>
  typeof cell === 'string' && cell.length > 1 && cell[0] === '=';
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

const DAY =
  /^\s*(\d{4})(?:([-/])(\d{1,2})\2|\.\s*(\d{1,2})\.\s*)(\d{1,2})\.?(?:[ T](\d{1,2}):(\d\d)(?::(\d\d)(?:\.\d+)?)?)?\s*$/;

/**
 * The number of the day that a text stands for: "2026-01-05", "2026. 1. 5", "2026-01-05 09:30". As a text it would be
 * later than every date, and no total by month would count it.
 */
export function dayIn(text: string): number | null {
  const found = DAY.exec(text);
  if (!found) return null;
  const [year, month, day, hour, minute, second] = [
    found[1],
    found[3] ?? found[4],
    ...found.slice(5),
  ].map(part => Number(part ?? 0));
  const date = new Date(Date.UTC(year, month - 1, day));
  if (year <= 1900 || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  if (hour > 23 || minute > 59 || second > 59) return null;
  return (
    (date.getTime() - Date.UTC(1899, 11, 30)) / 86_400_000 +
    (hour * 3600 + minute * 60 + second) / 86_400
  );
}

/** What a person typed or pasted into a sheet, as it is stored. "1.50" keeps its zero, and still counts as 1.5. */
export function typedCell(text: string): Cell {
  if (text === '') return null;
  if (/^(true|false)$/i.test(text)) return text.toLowerCase() === 'true';
  const amount = amountIn(text);
  return amount !== null && (GROUPED.test(text.trim()) || String(amount) === text) ? amount : text;
}
