import { Model } from '@ironcalc/wasm';
import { amountIn, FIRST_ROW, hasFormula, isFormula, SheetContent, Value } from './sheet-cells';

const NUMBER = 1;
const TEXT = 2;
const BOOLEAN = 4;
const ERROR = 16;

function input(cell: unknown) {
  if (typeof cell === 'boolean') return cell ? 'TRUE' : 'FALSE';
  if (typeof cell === 'number' || isFormula(cell)) return String(cell);
  const amount = amountIn(String(cell));
  // After a quote the engine takes a text as it is: it would read "007" as 7.
  return amount === null ? `'${cell}` : String(amount);
}

/** The engine gives numbers only as they look in a cell, and there cuts them to 9 digits or writes a US date. */
function number(model: Model, row: number, column: number): Value {
  const { num_fmt } = model.getCellStyle(0, row, column).style;
  const date = /[ymd]/i.test(num_fmt);
  const format = date
    ? /h/i.test(num_fmt)
      ? 'yyyy-mm-dd hh:mm'
      : 'yyyy-mm-dd'
    : '0.################';
  model.updateRangeStyle({ sheet: 0, row, column, width: 1, height: 1 }, 'num_fmt', format);
  const text = model.getFormattedCellValue(0, row, column);
  return date ? text : Number(text);
}

/** The rows with what their formulas come to. The engine has to be loaded. */
export function calculate(content: SheetContent, timezone: string): Value[][] {
  if (!hasFormula(content)) return content.rows;
  const model = new Model('sheet', 'en', timezone, 'en');
  try {
    model.pauseEvaluation();
    content.columns.forEach((name, column) => model.setUserInput(0, 1, column + 1, `'${name}`));
    content.rows.forEach((row, index) =>
      row.forEach((cell, column) => {
        if (cell !== null) model.setUserInput(0, FIRST_ROW + index, column + 1, input(cell));
      }),
    );
    model.resumeEvaluation();
    model.evaluate();
    // A changed look needs no new calculation.
    model.pauseEvaluation();
    return content.rows.map((row, index) =>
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
