import { Model } from '@ironcalc/wasm';
import { isUnsure } from './sheet-ranges';
import {
  amountIn,
  CALLS,
  Cell,
  dayIn,
  FIRST_ROW,
  hasFormula,
  isFormula,
  SheetContent,
  Value,
  withDays,
} from './sheet-cells';

const NUMBER = 1;
const TEXT = 2;
const BOOLEAN = 4;
const ERROR = 16;

function input(cell: unknown) {
  if (typeof cell === 'boolean') return cell ? 'TRUE' : 'FALSE';
  if (typeof cell === 'number') return String(cell);
  if (isFormula(cell)) return isUnsure(cell) ? '=#VALUE!' : withDays(cell);
  const amount = amountIn(String(cell)) ?? dayIn(String(cell));
  // After a quote the engine takes a text as it is: it would read "007" as 7.
  return amount === null ? `'${cell}` : String(amount);
}

/** The engine gives numbers only as they look in a cell, and there cuts them to 9 digits. */
function number(model: Model, row: number, column: number): number {
  model.updateRangeStyle(
    { sheet: 0, row, column, width: 1, height: 1 },
    'num_fmt',
    '0.################',
  );
  return Number(model.getFormattedCellValue(0, row, column));
}

/** The place of a cell, with the sheet from 0. */
export type At = readonly [sheet: number, row: number, column: number];
/**
 * What is calculated with the rows, but on a sheet of its own. Every formula goes through `asRows`, which moves its
 * dates when those of the rows are moved. Gives back where it put formulas, and what to do once they are calculated.
 */
export type Beside = (
  model: Model,
  asRows: (formula: string) => string,
) => { formulas: At[]; calculated: () => void };

/** What every formula comes to, with a date as the number of its day. */
function run(
  { columns, rows }: SheetContent,
  timezone: string,
  beside?: Beside,
  asRows = (formula: string) => formula,
): Value[][] {
  const model = new Model('sheet', 'en', timezone, 'en');
  try {
    model.pauseEvaluation();
    columns.forEach((name, column) => model.setUserInput(0, 1, column + 1, `'${name}`));
    rows.forEach((row, index) =>
      row.forEach((cell, column) => {
        if (cell !== null) model.setUserInput(0, FIRST_ROW + index, column + 1, input(cell));
      }),
    );
    const added = beside?.(model, asRows);
    const formulas: At[] = [...(added?.formulas ?? [])];
    rows.forEach((row, index) =>
      row.forEach((cell, column) => {
        if (isFormula(cell)) formulas.push([0, FIRST_ROW + index, column + 1]);
      }),
    );
    model.resumeEvaluation();
    model.evaluate();
    // Only its first value would show, while a total counts them all. As an error it counts nowhere.
    for (let spilled = true; spilled; ) {
      spilled = false;
      formulas.forEach(at => {
        const { DynamicAnchor: [width, height] = [1, 1] } = Object(
          model.getCellArrayStructure(...at),
        );
        if (width * height <= 1) return;
        model.setUserInput(...at, '=#SPILL!');
        spilled = true;
      });
      if (spilled) model.evaluate();
    }
    added?.calculated();
    // A changed look needs no new calculation.
    model.pauseEvaluation();
    return rows.map((row, index) =>
      row.map((cell, column) => {
        if (!isFormula(cell)) return cell;
        const at = [FIRST_ROW + index, column + 1] as const;
        const type = model.getCellType(0, ...at);
        if (type === NUMBER) return number(model, ...at);
        const text = model.getFormattedCellValue(0, ...at);
        if (type === BOOLEAN) return text === 'TRUE';
        return type === TEXT ? text : { error: type === ERROR ? text : '#VALUE!' };
      }),
    );
  } finally {
    model.free();
  }
}

/** The calendar repeats after 400 years to the day: the same months, days of the week and leap years. */
const YEARS = 400;
const DAYS = 146_097;
const YEAR_FIRST =
  /^([<>=]*)(\d{4})(?=[-/]\d{1,2}$|([-/.])\d{1,2}\3\d{1,2}(?:[ T].*)?$|\.\s*\d{1,2}\.\s*\d{1,2}\.?(?:[ T].*)?$)/;
const YEAR_LAST = /^([<>=]*\d{1,2}([-/])\d{1,2}\2)(\d{4})$/;
const textLater = (text: string) =>
  text
    .replace(YEAR_FIRST, (_, sign, year) => sign + (Number(year) + YEARS))
    .replace(YEAR_LAST, (_, days, _mark, year) => days + (Number(year) + YEARS));

/** The cell with every date in it moved on by 400 years. YEAR( still gives the number it gave. */
function later(cell: Cell): Cell {
  if (typeof cell !== 'string') return cell;
  if (!isFormula(cell)) {
    const day = dayIn(cell);
    return day === null ? textLater(cell) : day + DAYS;
  }
  const open: string[] = [];
  return cell.replace(CALLS, (token, text, name) => {
    if (token[0] === "'") return token;
    if (token[0] === '"') return `"${textLater(text)}"`;
    if (token === ')') {
      const moved = open.pop();
      return moved ? `)${moved})` : token;
    }
    const called = String(name ?? '').toUpperCase();
    const moved = /^(DATE|TODAY|NOW)$/.test(called)
      ? `+${DAYS}`
      : called === 'YEAR'
      ? `-${YEARS}`
      : '';
    open.push(moved);
    return moved ? `(${token}` : token;
  });
}

const dayText = (day: number) => {
  const text = new Date(Date.UTC(1899, 11, 30) + Math.round(day * 86_400) * 1000).toISOString();
  return Number.isInteger(day) ? text.slice(0, 10) : text.slice(0, 16).replace('T', ' ');
};

/**
 * The rows with what their formulas come to. The engine has to be loaded. A date is a number to it, and it does not
 * say which numbers are dates. So the sheet is calculated again with every date moved on: a date moves along, and the
 * days between two dates stay.
 */
export function calculate(content: SheetContent, timezone: string, beside?: Beside): Value[][] {
  if (!hasFormula(content)) return content.rows;
  const values = run(content, timezone, beside);
  const rows = content.rows.map(row => row.map(later));
  if (rows.every((row, index) => row.every((cell, column) => cell === content.rows[index][column])))
    return values;
  const moved = run({ columns: content.columns, rows }, timezone, beside, formula =>
    String(later(formula)),
  );
  return values.map((row, index) =>
    row.map((value, column) => {
      const other = moved[index][column];
      if (
        !isFormula(content.rows[index][column]) ||
        typeof value !== 'number' ||
        typeof other !== 'number'
      )
        return value;
      // A count of days from a date that the engine read in some other way moves too, but is small: 10,000 is in 1927.
      // NOW() went on between the two, perhaps past midnight.
      return value >= 10_000 && Math.abs(other - value - DAYS) < 1.5 ? dayText(value) : value;
    }),
  );
}
