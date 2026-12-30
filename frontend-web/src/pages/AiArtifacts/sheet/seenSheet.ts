import type { Cell } from '../artifactDraft';
import { readsMetric } from './metricCells';
import { referencesIn } from './references';
import { FIRST_ROW, isFormula, SheetContent, Value } from './sheetCells';
import { copied } from './sheetChanges';
import { isError } from './shownSheet';

export type SeenSheet = SheetContent & { values: Value[][] | null };

const plain = (value: Value): Cell => (isError(value) ? value.error : value);

/**
 * The sheet as one person looks at it, for a file: the rows in `places`, in that order. A formula over other rows would
 * come to something else there, so it goes in as its value. So does a company metric, which Excel cannot read.
 */
export function seenSheet(
  { columns, rows }: SheetContent,
  values: Value[][] | null,
  places: number[],
  notes: string[],
): SeenSheet {
  if (!values) return { columns, rows, values };
  const asSaved = places.length === rows.length && places.every((place, index) => place === index);
  const cellAt = (place: number, column: number, index: number): Cell => {
    const cell = rows[place][column];
    if (!isFormula(cell)) return cell;
    if (readsMetric(cell)) return plain(values[place][column]);
    if (asSaved) return cell;
    const own = referencesIn(cell).every(({ from, range }) => !range && from.row === place + FIRST_ROW && !from.fixedRow);
    return own ? copied(cell, index - place, 0) : plain(values[place][column]);
  };
  const line = (text: string | null) => columns.map((_, column) => (column === 0 ? text : null));
  const after = notes.length ? [line(null), ...notes.map(line)] : [];
  return {
    columns,
    rows: [...places.map((place, index) => columns.map((_, column) => cellAt(place, column, index))), ...after],
    values: [...places.map(place => values[place]), ...after],
  };
}
