import type { Cell } from '../artifactDraft';
import { mapReferences, Reference, referencesIn, span, spanning } from './references';
import { amountIn, FIRST_ROW, isFormula, SheetContent, Value } from './sheetCells';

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

/** How many rows from the top are the list. The totals under it keep their place when it is sorted or filtered. */
export function listLength(rows: Cell[][]): number {
  const closes = (cells: Cell[], index: number) => {
    const label = cells.find(cell => cell !== null && cell !== '');
    if (label === undefined || (typeof label === 'string' && TOTAL.test(label))) return true;
    return cells.some(
      cell =>
        isFormula(cell) &&
        referencesIn(cell).some(reference => (span(reference, 'row')?.[0] ?? Infinity) < FIRST_ROW + index),
    );
  };
  let length = rows.length;
  while (length > 0 && closes(rows[length - 1], length - 1)) length -= 1;
  // Every row builds on the one above, as in a running balance: then there is no total to tell apart.
  return length || rows.length;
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

/**
 * The rows put into another order so that every formula comes to what it did before: a reference to one row follows
 * the row, and a range over the whole list stays. Null when a range covers only a part of the list, because then no
 * range covers the same rows afterwards.
 */
export function reordered({ columns, rows }: SheetContent, places: number[]): SheetContent | null {
  const moved = places.map((from, to) => (from === to ? -1 : to)).filter(to => to >= 0);
  if (!moved.length) return { columns, rows };
  const [top, bottom] = [FIRST_ROW + moved[0], FIRST_ROW + moved[moved.length - 1]];
  const newRow = new Map(places.map((from, to) => [FIRST_ROW + from, FIRST_ROW + to]));
  let torn = false;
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
