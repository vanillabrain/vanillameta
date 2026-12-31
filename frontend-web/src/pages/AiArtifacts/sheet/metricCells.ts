import type { Question, Values } from '../artifactMetrics';
import { FIRST_ROW, isFormula, SheetContent } from './sheetCells';

const TEXT = String.raw`"(?:[^"]|"")*"`;
const ANY_CALL = new RegExp(String.raw`${TEXT}|(?<![\w.])(METRIC)\s*\(`, 'gi');
/** What ends an argument or a call. Texts come first, so that nothing inside them is taken for one. */
const PARTS = new RegExp(String.raw`${TEXT}|'(?:[^']|'')*'|(?<![\w.])METRIC\s*\(|[(){},]`, 'gi');
const ID = /^[1-9]\d{0,8}$/;
const ONE_TEXT = new RegExp(`^${TEXT}$`);
const ONE_CELL = /^\$?([A-Z]{1,2})\$?([1-9]\d{0,3})$/i;

/** What the METRICs name by a formula, and the numbers to look up there. */
export type Lookups = {
  /** `row` and `column`, from 1, are those of the cell. `dated`: a date stands for its text. */
  names: { name: string; row: number; column: number; table: number; dated: boolean }[];
  tables: [name: string, number: number][][];
};
export type FilledSheet = SheetContent & Partial<Lookups>;

type Call = { from: number; end: number; args: string[] };
/** The METRIC calls of a formula that stand in no other one. */
function callsIn(formula: string): Call[] {
  const calls: Call[] = [];
  let open: { from: number; argument: number; depth: number; args: string[] } | null = null;
  Array.from(formula.matchAll(PARTS)).forEach(({ 0: token, index = 0 }) => {
    if (/^["']/.test(token)) return;
    if (!open) {
      if (/^M/i.test(token)) open = { from: index, argument: index + token.length, depth: 1, args: [] };
      return;
    }
    if (token === ')' || token === '}') open.depth -= 1;
    else if (token !== ',') open.depth += 1;
    if (open.depth > (token === ',' ? 1 : 0)) return;
    open.args.push(formula.slice(open.argument, index).trim());
    open.argument = index + 1;
    if (token === ',') return;
    calls.push({ from: open.from, end: index + 1, args: open.args });
    open = null;
  });
  return calls;
}

export const readsMetric = (cell: unknown) => {
  if (!isFormula(cell)) return false;
  let found = false;
  cell.replace(ANY_CALL, (token, call) => {
    found ||= !!call;
    return token;
  });
  return found;
};
export const showsMetrics = ({ rows }: Pick<SheetContent, 'rows'>) => rows.some(row => row.some(readsMetric));

const textOf = (quoted: string) => quoted.slice(1, -1).replace(/""/g, '"');

/** The name that is written in the call or in the cell it points to; undefined when it has to be calculated. */
function writtenName({ columns, rows }: SheetContent, argument: string): string | undefined {
  if (ONE_TEXT.test(argument)) return textOf(argument);
  const [, letters, row] = ONE_CELL.exec(argument) ?? [];
  if (!letters) return undefined;
  const column = Array.from(letters.toUpperCase()).reduce((sum, letter) => sum * 26 + letter.charCodeAt(0) - 64, 0) - 1;
  const cell = Number(row) < FIRST_ROW ? columns[column] : rows[Number(row) - FIRST_ROW]?.[column];
  return isFormula(cell) ? undefined : String(cell ?? '');
}

/**
 * =METRIC(12) or =METRIC(12, "branch", A2) or =METRIC(12, "order date", "2026-12-01", "month"), in step with
 * METRIC_CALL in the backend's ai-artifact-metrics.ts. Only the third argument can be calculated.
 */
function questionOf([id, by, name, per, ...more]: string[]): Question | null {
  if (!ID.test(id) || more.length) return null;
  if (by === undefined) return { id: Number(id) };
  if (!ONE_TEXT.test(by) || !name || (per !== undefined && !ONE_TEXT.test(per))) return null;
  return { id: Number(id), by: textOf(by), ...(per && { per: textOf(per).toLowerCase() }) };
}

/**
 * The sheet with the number in the place of every call. Without one it is #N/A, so that no total passes it by. A name
 * that has to be calculated is looked up while the sheet is: `asked` holds the question of each one in `names`.
 */
export function withMetrics(
  content: SheetContent,
  valuesOf: (question: Question) => Values | null,
  noted?: (question: Question, name: string | null) => void,
): { filled: FilledSheet; asked: Question[] } {
  const asked: Question[] = [];
  const names: Lookups['names'] = [];
  const tables = new Map<string, Lookups['tables'][number]>();
  const fill = (formula: string, row: number, column: number): string => {
    const parts: string[] = [];
    let from = 0;
    callsIn(formula).forEach(call => {
      const question = questionOf(call.args);
      if (!question) return;
      parts.push(formula.slice(from, call.from), answerTo(question, call.args[2], row, column));
      from = call.end;
    });
    return parts.join('') + formula.slice(from);
  };
  const answerTo = (question: Question, argument: string | undefined, row: number, column: number): string => {
    const values = valuesOf(question);
    const name = argument === undefined ? null : writtenName(content, argument);
    if (name !== undefined) {
      noted?.(question, name);
      const value = values && valueIn(values, name);
      return typeof value === 'number' ? `(${value})` : 'NA()';
    }
    // The name first: it can hold another METRIC.
    const formula = `=${fill(String(argument), row, column)}`;
    if (!values) {
      noted?.(question, null);
      return 'NA()';
    }
    const key = JSON.stringify(question);
    if (!tables.has(key))
      tables.set(
        key,
        values.rows.flatMap<[string, number]>(({ name: of, value }) =>
          typeof of === 'string' && typeof value === 'number' ? [[of, value]] : [],
        ),
      );
    names.push({ name: formula, row, column, table: Array.from(tables.keys()).indexOf(key), dated: !!values.byDate });
    asked.push(question);
    return `(Sheet2!C${names.length})`;
  };
  const rows = content.rows.map((cells, row) =>
    cells.map((cell, column) => (readsMetric(cell) ? fill(String(cell), row + FIRST_ROW, column + 1) : cell)),
  );
  return { filled: { ...content, rows, names, tables: Array.from(tables.values()) }, asked };
}

export function questionsIn(content: SheetContent): Question[] {
  const asked = new Map<string, Question>();
  withMetrics(content, question => {
    asked.set(JSON.stringify(question), question);
    return null;
  });
  return Array.from(asked.values());
}

const TODAY = new RegExp(String.raw`${TEXT}|(?<![\w.])(TODAY|NOW)\s*\(`, 'gi');
/** Whether a formula goes by the clock. */
export const readsClock = (cell: unknown) =>
  isFormula(cell) && Array.from(cell.matchAll(TODAY)).some(([, called]) => !!called);

/** Text is a value that a cell cannot calculate with: too many digits, or no number. */
export function valueIn({ rows }: Values, name: string | null): number | string | null {
  const row = name === null ? rows[0] : rows.find(item => item.name === name);
  return row?.value ?? null;
}
