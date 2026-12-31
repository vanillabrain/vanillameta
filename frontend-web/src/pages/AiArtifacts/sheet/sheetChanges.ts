import type { Cell } from '../artifactDraft';
import { mapReferences, Reference, referencesIn, span, spanning } from './references';
import { amountIn, CALLS, FIRST_ROW, isFormula, SheetContent, Value } from './sheetCells';

type Axis = 'row' | 'column';
type At = { row: number; column: number };

/** Every formula with its references changed. `at` is the formula's own cell, counted as in a reference. */
const rewritten = (rows: Cell[][], change: (reference: Reference, at: At) => Reference | null): Cell[][] =>
  rows.map((cells, index) =>
    cells.map((cell, column) =>
      isFormula(cell)
        ? mapReferences(cell, reference => change(reference, { row: FIRST_ROW + index, column: column + 1 }))
        : cell,
    ),
  );

function grown(axis: Axis, place: number) {
  return (reference: Reference, at: At): Reference => {
    const cells = span(reference, axis);
    if (!cells) return reference;
    const [first, last] = cells;
    // A new line between a list and its total counts too: a total that skips it is wrong without a word.
    const joins = last >= place || (reference.range && last === place - 1 && at[axis] === place);
    if (!joins) return reference;
    return spanning(reference, axis, [first >= place ? first + 1 : first, last + 1]);
  };
}

function shrunk(axis: Axis, place: number) {
  return (reference: Reference): Reference | null => {
    const cells = span(reference, axis);
    if (!cells) return reference;
    const [first, last] = cells;
    if (first === place && last === place) return null;
    if (last < place) return reference;
    return spanning(reference, axis, [first > place ? first - 1 : first, last - 1]);
  };
}

const without = <T>(items: T[], index: number) => items.filter((_, at) => at !== index);
const withNew = <T>(items: T[], index: number, item: T) => [...items.slice(0, index), item, ...items.slice(index)];

/** `index` counts the rows of values from 0. The new row takes this place. */
export const insertRow = ({ columns, rows }: SheetContent, index: number): SheetContent => ({
  columns,
  rows: withNew(
    rewritten(rows, grown('row', FIRST_ROW + index)),
    index,
    columns.map(() => null),
  ),
});
export const removeRow = ({ columns, rows }: SheetContent, index: number): SheetContent => ({
  columns,
  rows: without(rewritten(rows, shrunk('row', FIRST_ROW + index)), index),
});
export const insertColumn = ({ columns, rows }: SheetContent, index: number, name: string): SheetContent => ({
  columns: withNew(columns, index, name),
  rows: rewritten(rows, grown('column', index + 1)).map(row => withNew(row, index, null)),
});
export const removeColumn = ({ columns, rows }: SheetContent, index: number): SheetContent => ({
  columns: without(columns, index),
  rows: rewritten(rows, shrunk('column', index + 1)).map(row => without(row, index)),
});

const TOTAL = /^\s*(총\s*)?(합계|총계|소계|누계|평균)|^\s*((grand\s+)?totals?|sub-?totals?|sum|average)\s*([:(].*)?$/i;

/** A formula that gathers several rows above its own. One that builds on a single row may be a running balance. */
function gathers(cell: Cell, row: number): boolean {
  if (!isFormula(cell)) return false;
  const above = referencesIn(cell).filter(reference => (span(reference, 'row')?.[1] ?? Infinity) < row);
  return above.some(({ range }) => range) || new Set(above.map(({ from }) => from.row)).size > 1;
}

/** How many rows from the top are the list. The totals under it keep their place when it is sorted or filtered. */
export function listLength(rows: Cell[][]): number {
  const named = (cells: Cell[]) => {
    const label = cells.find(cell => cell !== null && cell !== '');
    return label === undefined || (typeof label === 'string' && TOTAL.test(label));
  };
  const looksUp = (cells: Cell[], index: number) =>
    cells.some(
      cell =>
        isFormula(cell) &&
        referencesIn(cell).some(reference => (span(reference, 'row')?.[0] ?? Infinity) < FIRST_ROW + index),
    );
  // The same formula in the row above or below, moved by one, belongs to a column and is no total.
  const repeated = (index: number, column: number) =>
    (index > 0 && copied(rows[index - 1][column], 1, 0) === rows[index][column]) ||
    (index + 1 < rows.length && copied(rows[index][column], 1, 0) === rows[index + 1][column]);
  const isTotal = (index: number) =>
    named(rows[index]) || rows[index].some((cell, column) => gathers(cell, FIRST_ROW + index) && !repeated(index, column));
  let first = rows.length;
  while (first > 0 && (named(rows[first - 1]) || looksUp(rows[first - 1], first - 1))) first -= 1;
  // What stands under the first total builds on it, such as a tax.
  while (first < rows.length && !isTotal(first)) first += 1;
  return first || rows.length;
}

/** A formula as it reads in a cell further down or to the right, where a copy of it goes. */
export function copied(cell: Cell, down: number, right: number): Cell {
  if (!isFormula(cell)) return cell;
  let gone = false;
  const end = (at: Reference['from']) => {
    const row = at.row && !at.fixedRow ? at.row + down : at.row;
    const column = at.column && !at.fixedColumn ? at.column + right : at.column;
    if ((row !== undefined && row < 1) || (column !== undefined && column < 1)) gone = true;
    return { ...at, row, column };
  };
  return mapReferences(cell, reference => {
    gone = false;
    const next = { ...reference, from: end(reference.from), to: end(reference.to) };
    return gone ? null : next;
  });
}

const collator = new Intl.Collator(undefined, { numeric: true });
/** "₩3,000" goes by its amount. */
const sortable = (value: Value | undefined) => (typeof value === 'string' ? amountIn(value) ?? value : value);

export type Order = { column: number; descending: boolean };

const rank = (value: Value | undefined) => {
  if (value === null || value === undefined || value === '') return 3;
  if (typeof value === 'object') return 2;
  return typeof value === 'number' ? 0 : 1;
};

/** The places of the rows in this order. Empty cells and errors come last either way, and the totals stay below. */
export function sortedPlaces({ rows }: SheetContent, values: Value[][], { column, descending }: Order): number[] {
  const length = listLength(rows);
  const list = rows.slice(0, length).map((_, index) => index);
  list.sort((a, b) => {
    const [left, right] = [sortable(values[a][column]), sortable(values[b][column])];
    const [leftRank, rightRank] = [rank(left), rank(right)];
    if (leftRank !== rightRank)
      return leftRank >= 2 || rightRank >= 2 || !descending ? leftRank - rightRank : rightRank - leftRank;
    if (leftRank >= 2) return a - b;
    const order = leftRank === 0 ? Number(left) - Number(right) : collator.compare(String(left), String(right));
    return (descending ? -order : order) || a - b;
  });
  return [...list, ...rows.slice(length).map((_, index) => length + index)];
}

/** These come to something else when their own row or the rows around them move. */
const BY_PLACE = /^(ROW|OFFSET|INDIRECT|CELL|FORMULATEXT)$/i;
export const goesByPlace = (formula: string) => {
  let found = false;
  formula.replace(CALLS, (token, _text, name) => {
    if (BY_PLACE.test(name ?? '')) found = true;
    return token;
  });
  return found;
};

/** These come to the same for a range in any order. INDEX, MATCH, NPV or CONCAT do not. */
const ANY_ORDER =
  /^((SUM|COUNT|AVERAGE|MAX|MIN)(IFS?|A)?|COUNTBLANK|SUMPRODUCT|SUMSQ|PRODUCT|MEDIAN|(STDEV|VAR)(A|P|PA|\.P|\.S)?|LARGE|SMALL|RANK(\.EQ|\.AVG)?|PERCENTILE(\.INC|\.EXC)?|QUARTILE(\.INC|\.EXC)?|PERCENTRANK(\.INC|\.EXC)?|GEOMEAN|HARMEAN|AVEDEV|DEVSQ|ROWS|COLUMNS)$/i;
const TOKEN = new RegExp(`${CALLS.source}|[^"'()]+?(?=["'()]|(?<![\\w.])[A-Z][\\w.]*\\s*\\(|$)`, 'gi');

/** Whether each range stands only inside functions that do not mind the order of its rows. */
function mindsNoOrder(formula: string): boolean {
  const open: string[] = [];
  let safe = true;
  formula.replace(TOKEN, (token, _text, name) => {
    if (/^["']/.test(token)) return token;
    if (token === ')') open.pop();
    else if (token.slice(-1) === '(') open.push(name ?? '');
    else if (referencesIn(token).some(({ range }) => range)) {
      const inside = open.filter(Boolean);
      if (!inside.length || !inside.every(called => ANY_ORDER.test(called))) safe = false;
    }
    return token;
  });
  return safe;
}

/**
 * The rows put into another order so that every formula comes to what it did before: a reference to one row follows
 * the row, and a range over the whole list stays. Null when that cannot be: a range covers only a part of the list, so
 * that no range covers the same rows afterwards, or a formula goes by the place or the order of the rows.
 */
export function reordered({ columns, rows }: SheetContent, places: number[]): SheetContent | null {
  const moved = places.map((from, to) => (from === to ? -1 : to)).filter(to => to >= 0);
  if (!moved.length) return { columns, rows };
  const [top, bottom] = [FIRST_ROW + moved[0], FIRST_ROW + moved[moved.length - 1]];
  const newRow = new Map(places.map((from, to) => [FIRST_ROW + from, FIRST_ROW + to]));
  let torn = rows.some(row => row.some(cell => isFormula(cell) && (goesByPlace(cell) || !mindsNoOrder(cell))));
  const next = rewritten(rows, reference => {
    const cells = span(reference, 'row');
    if (!cells) return reference;
    const [first, last] = cells;
    if (last < top || first > bottom || (first <= top && last >= bottom)) return reference;
    if (first !== last) {
      torn = true;
      return reference;
    }
    const row = newRow.get(first) as number;
    return spanning(reference, 'row', [row, row]);
  });
  return torn ? null : { columns, rows: places.map(from => next[from]) };
}
