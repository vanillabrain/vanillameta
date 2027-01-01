import type { Cell } from '../artifactDraft';
import { readsClock, readsMetric, showsMetrics } from './metricCells';
import { referencesIn, span } from './references';
import { FIRST_ROW, isFormula, SheetContent, Value } from './sheetCells';
import { copied, goesByPlace } from './sheetChanges';
import { amountColumns } from './shownSheet';

/**
 * `live` tells which formulas come to the same in the file. The others go in as their value. `amounts` are the columns
 * with a comma at every thousand: those of the whole sheet, as on screen, whatever rows are left.
 */
export type SeenSheet = SheetContent & { values: Value[][] | null; live?: boolean[][]; amounts: boolean[] };

/**
 * The sheet as one person looks at it, for a file: the rows in `places`, in that order, with `notes` under them. A
 * formula over other rows would come to something else there. So would one that counts the notes, and a company metric
 * is nothing that Excel can read.
 */
export function seenSheet(
  { columns, rows }: SheetContent,
  values: Value[][] | null,
  places: number[],
  notes: string[],
): SeenSheet {
  const amounts = amountColumns(columns, values ?? rows);
  if (!values) return { columns, rows, values, amounts };
  const asSaved = places.length === rows.length && places.every((place, index) => place === index);
  const end = FIRST_ROW + rows.length;
  const readsMetrics = showsMetrics({ rows });
  const isLive = (cell: Cell, place: number) => {
    if (!isFormula(cell) || readsMetric(cell)) return false;
    // The numbers stay as they were read, so the week beside them must not move on.
    if (readsMetrics && readsClock(cell)) return false;
    if (asSaved && !notes.length) return true;
    if (goesByPlace(cell)) return false;
    if (asSaved) return referencesIn(cell).every(reference => (span(reference, 'row')?.[1] ?? Infinity) < end);
    return referencesIn(cell).every(({ from, range }) => !range && from.row === place + FIRST_ROW && !from.fixedRow);
  };
  const line = (text: string | null) => columns.map((_, column) => (column === 0 ? text : null));
  const after = notes.length ? [line(null), ...notes.map(line)] : [];
  return {
    columns,
    amounts,
    rows: [...places.map((place, index) => rows[place].map(cell => copied(cell, index - place, 0))), ...after],
    values: [...places.map(place => values[place]), ...after],
    live: [
      ...places.map(place => rows[place].map(cell => isLive(cell, place))),
      ...after.map(cells => cells.map(() => false)),
    ],
  };
}
