import type { Question, Values } from '../artifactMetrics';
import { FIRST_ROW, isFormula, SheetContent } from './sheetCells';

const TEXT = String.raw`"(?:[^"]|"")*"`;
const CELL = String.raw`\$?[A-Z]{1,2}\$?[1-9]\d{0,3}`;
/**
 * =METRIC(12) or =METRIC(12, "branch", A2) or =METRIC(12, "order date", "2026-12-01", "month"), in step with
 * METRIC_CALL in the backend's ai-artifact-metrics.ts. Texts come first, so that nothing inside them is taken for one.
 */
const CALLS = new RegExp(
  String.raw`${TEXT}|(?<![\w.])METRIC\(\s*([1-9]\d{0,8})\s*(?:,\s*(${TEXT})\s*,\s*(${TEXT}|${CELL})\s*(?:,\s*(${TEXT})\s*)?)?\)`,
  'gi',
);
const ANY_CALL = new RegExp(String.raw`${TEXT}|(?<![\w.])(METRIC)\s*\(`, 'gi');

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

function nameIn({ columns, rows }: SheetContent, argument: string): string {
  if (argument[0] === '"') return textOf(argument);
  const [, letters, row] = /^\$?([A-Z]+)\$?(\d+)$/i.exec(argument) as RegExpExecArray;
  const column = Array.from(letters.toUpperCase()).reduce((sum, letter) => sum * 26 + letter.charCodeAt(0) - 64, 0) - 1;
  const cell = Number(row) < FIRST_ROW ? columns[column] : rows[Number(row) - FIRST_ROW]?.[column];
  // What another formula comes to is not known yet.
  return isFormula(cell) ? '' : String(cell ?? '');
}

/** The sheet with `numberOf` in the place of every call. Without a number it is #N/A, so that no total passes it by. */
export function withMetrics(
  content: SheetContent,
  numberOf: (question: Question, name: string | null) => number | null,
): SheetContent {
  const fill = (formula: string) =>
    formula.replace(CALLS, (token, id, by, name, per) => {
      if (!id) return token;
      const question = { id: Number(id), ...(by && { by: textOf(by) }), ...(per && { per: textOf(per).toLowerCase() }) };
      const number = numberOf(question, name ? nameIn(content, name) : null);
      return number === null ? 'NA()' : `(${number})`;
    });
  return { ...content, rows: content.rows.map(row => row.map(cell => (readsMetric(cell) ? fill(String(cell)) : cell))) };
}

export function questionsIn(content: SheetContent): Question[] {
  const asked = new Map<string, Question>();
  withMetrics(content, question => {
    asked.set(JSON.stringify(question), question);
    return null;
  });
  return Array.from(asked.values());
}

/** Text is a value that a cell cannot calculate with: too many digits, or no number. */
export function valueIn({ rows }: Values, name: string | null): number | string | null {
  const row = name === null ? rows[0] : rows.find(item => item.name === name);
  return row?.value ?? null;
}
