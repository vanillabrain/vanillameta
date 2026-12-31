import type { Model } from '@ironcalc/wasm';
import { At, calculate } from './calculate';
import type { FilledSheet, Lookups } from './metricCells';
import { isUnsure } from './ranges';
import { columnLetters, seenFrom } from './references';
import { Value, withDays } from './sheetCells';

export type Calculated = {
  values: Value[][];
  /** The name that each METRIC looked up; null for one that came to an error. */
  names: (string | null)[];
};

/** What a METRIC names, as a formula beside the sheet. There ROW() is another row, and INDIRECT reads other cells. */
function nameInput({ name, row, column }: Lookups['names'][number]): string {
  if (isUnsure(name) || /(?<![\w.])(INDIRECT|CELL)\s*\(/i.test(name)) return '=#VALUE!';
  const placed = name.replace(/"(?:[^"]|"")*"|(?<![\w.])(ROW|COLUMN)\s*\(\s*\)/gi, (token, called) => {
    if (!called) return token;
    return String(called.toUpperCase() === 'ROW' ? row : column);
  });
  return seenFrom(withDays(placed), 'Sheet1');
}

/**
 * Sheet2 holds what each METRIC names, that as a text, and its number, so that the engine finds the order and the
 * circles. The tables stand to the right. EXACT, because MATCH alone takes "seoul" for "Seoul" and reads "*".
 */
function setLookups(model: Model, { names, tables }: Lookups, asRows: (formula: string) => string): At[] {
  model.newSheet();
  const at = (table: number) => 5 + 2 * table;
  tables.forEach((table, index) => {
    table.forEach(([name, number], row) => {
      model.setUserInput(1, row + 1, at(index), asRows(`="${name.replace(/"/g, '""')}"`));
      model.setUserInput(1, row + 1, at(index) + 1, String(number));
    });
    // MATCH finds nothing in a table of one row, and an empty cell would be the name "" with the number 0.
    [1, 2].forEach(after => model.setUserInput(1, table.length + after, at(index), '=NA()'));
  });
  return names.map((named, index) => {
    const row = index + 1;
    const [from, to] = [at(named.table), at(named.table) + 1].map(columnLetters);
    const end = tables[named.table].length + 2;
    const place = `MATCH(TRUE,EXACT(${from}$1:${from}$${end},B${row}),0)`;
    model.setUserInput(1, row, 1, asRows(nameInput(named)));
    model.setUserInput(
      1,
      row,
      2,
      named.dated ? `=IF(ISNUMBER(A${row}),TEXT(A${row},"yyyy-mm-dd"),A${row}&"")` : `=A${row}&""`,
    );
    model.setUserInput(1, row, 3, `=IF(ISERROR(B${row}),B${row},INDEX(${to}$1:${to}$${end},${place}))`);
    return [1, row, 1];
  });
}

const TEXT = 2;

/** The sheet with its METRICs whose name has to be calculated. The engine has to be loaded. */
export function calculateFilled({ names = [], tables = [], ...content }: FilledSheet, timezone: string): Calculated {
  if (!names.length) return { values: calculate(content, timezone), names: [] };
  let found: Calculated['names'] | undefined;
  const values = calculate(content, timezone, (model, asRows) => ({
    formulas: setLookups(model, { names, tables }, asRows),
    calculated: () => {
      // The second time, the dates are moved.
      found ??= names.map((_, index) =>
        model.getCellType(1, index + 1, 2) === TEXT ? model.getFormattedCellValue(1, index + 1, 2) : null,
      );
    },
  }));
  return { values, names: found ?? [] };
}
