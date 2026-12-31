import { Model } from '@ironcalc/wasm';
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

const PARTS = /"(?:[^"]|"")*"|'(?:[^']|'')*'|(?:(?<![\w.])([A-Z][\w.]*)\s*)?\(|[),:]/gi;
/** Where the engine takes one value only: with a range there it counts nothing, and says 0 without an error. */
const ONE_VALUE: [RegExp, (argument: number) => boolean][] = [
  [/^(COUNT|AVERAGE|SUM)IF$/, argument => argument === 1],
  [/^COUNTIFS$/, argument => argument % 2 === 1],
  [/^(SUM|AVERAGE|MAX|MIN)IFS$/, argument => argument > 0 && argument % 2 === 0],
  [/^SWITCH$/, () => true],
];
/** Around a range these still give one value for each of its cells. */
const EACH =
  /^(|IF|IFERROR|LEFT|RIGHT|MID|TRIM|UPPER|LOWER|TEXT|VALUE|ABS|ROUND|INT|YEAR|MONTH|DAY)$/;

function comesToZero(formula: string): boolean {
  const open: { name: string; argument: number }[] = [];
  let found = false;
  formula.replace(PARTS, (token, name) => {
    if (token === ')') open.pop();
    else if (token === ',') {
      if (open.length) open[open.length - 1].argument += 1;
    } else if (token === ':') {
      const call = open
        .slice()
        .reverse()
        .find(around => !EACH.test(around.name));
      if (
        call &&
        ONE_VALUE.some(([called, takes]) => called.test(call.name) && takes(call.argument))
      )
        found = true;
    } else if (token.slice(-1) === '(')
      open.push({ name: String(name ?? '').toUpperCase(), argument: 0 });
    return token;
  });
  return found;
}

function input(cell: unknown) {
  if (typeof cell === 'boolean') return cell ? 'TRUE' : 'FALSE';
  if (typeof cell === 'number') return String(cell);
  if (isFormula(cell)) return comesToZero(cell) ? '=#VALUE!' : withDays(cell);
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

/** What every formula comes to, with a date as the number of its day. */
function run({ columns, rows }: SheetContent, timezone: string): Value[][] {
  const model = new Model('sheet', 'en', timezone, 'en');
  try {
    model.pauseEvaluation();
    columns.forEach((name, column) => model.setUserInput(0, 1, column + 1, `'${name}`));
    rows.forEach((row, index) =>
      row.forEach((cell, column) => {
        if (cell !== null) model.setUserInput(0, FIRST_ROW + index, column + 1, input(cell));
      }),
    );
    model.resumeEvaluation();
    model.evaluate();
    // Only its first value would show, while a total counts them all. As an error it counts nowhere.
    for (let spilled = true; spilled; ) {
      spilled = false;
      rows.forEach((row, index) =>
        row.forEach((cell, column) => {
          if (!isFormula(cell)) return;
          const at = [FIRST_ROW + index, column + 1] as const;
          const { DynamicAnchor: [width, height] = [1, 1] } = Object(
            model.getCellArrayStructure(0, ...at),
          );
          if (width * height <= 1) return;
          model.setUserInput(0, ...at, '=#SPILL!');
          spilled = true;
        }),
      );
      if (spilled) model.evaluate();
    }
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
export function calculate(content: SheetContent, timezone: string): Value[][] {
  if (!hasFormula(content)) return content.rows;
  const values = run(content, timezone);
  const rows = content.rows.map(row => row.map(later));
  if (rows.every((row, index) => row.every((cell, column) => cell === content.rows[index][column])))
    return values;
  const moved = run({ columns: content.columns, rows }, timezone);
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
