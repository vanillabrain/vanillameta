import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { Cell } from '../artifactDraft';
import type { MetricReads } from '../artifactMetrics';
import { sheetSchema } from '../sheetSchema';
import { printsWide, table } from '../tableLook';
import ColumnMenu from './ColumnMenu';
import { isFormula, SheetContent } from './sheetCells';
import { listLength, Order, sortedPlaces } from './sheetChanges';
import { isError, shownSheet } from './shownSheet';
import { SeenSheet, seenSheet } from './seenSheet';
import { useCalculatedSheet } from './useCalculatedSheet';

/** How one person looks at a sheet. Nobody else sees it, and no value depends on it. */
type View = { of: string; order: Order | null; hidden: Record<number, ReadonlySet<string>> };

const formulaOf = (cell: Cell) => (isFormula(cell) ? cell : undefined);

type Props = {
  content: Record<string, unknown>;
  signedIn: boolean;
  /** When the artifact was made: a metric that got another calculation after it is told of. */
  madeAt?: string;
  /** Hears how to get the sheet as it is on the screen, and null while it is not there yet. */
  onSeen?: (seen: { sheet: () => SeenSheet } | null) => void;
  onReads?: (reads: MetricReads) => void;
};

export default function SheetBody({ content, signedIn, madeAt, onSeen, onReads }: Props) {
  const { t } = useTranslation();
  const sheet = useMemo(() => sheetSchema.parse(content) as SheetContent, [content]);
  const { columns, rows: cells } = sheet;
  const { values, failed, notes, reads } = useCalculatedSheet(sheet, signedIn, madeAt);
  useEffect(() => onReads?.(reads), [reads]);
  const { rows, numeric, shown } = useMemo(() => shownSheet(sheet, values, failed), [sheet, values, failed]);
  const list = useMemo(() => listLength(cells), [cells]);
  // A new version keeps the look as long as it has the same columns.
  const of = JSON.stringify(columns);
  const [kept, setView] = useState<View>({ of, order: null, hidden: {} });
  // One object until the columns change, or every render would tell `onSeen` of a new sheet.
  const untouched = useMemo<View>(() => ({ of, order: null, hidden: {} }), [of]);
  const view = kept.of === of ? kept : untouched;
  const texts = useMemo(
    () =>
      columns.map((_, column) => {
        const [names, places] = [shown.slice(0, list), sortedPlaces(sheet, rows, { column, descending: false })];
        return Array.from(new Set(places.filter(place => place < list).map(place => names[place][column])));
      }),
    [columns, shown, list, sheet, rows],
  );
  const places = useMemo(() => {
    const all = view.order ? sortedPlaces(sheet, rows, view.order) : cells.map((_, index) => index);
    const filters = Object.entries(view.hidden).filter(([, hidden]) => hidden.size);
    // The totals stay in sight, because they count every row.
    return all.filter(
      place => place >= list || filters.every(([column, hidden]) => !hidden.has(shown[place][Number(column)])),
    );
  }, [view.order, view.hidden, sheet, rows, cells, shown, list]);
  const left = cells.length - places.length;
  const tell = useRef(onSeen);
  tell.current = onSeen;
  useEffect(() => {
    // Whoever gets the file sees a total that is not the sum of its rows.
    const cut = left > 0 ? [t('aiArtifact.sheet.fileFiltered', { shown: list - left, total: list })] : [];
    if (values || failed) tell.current?.({ sheet: () => seenSheet(sheet, values, places, [...cut, ...notes]) });
    return () => tell.current?.(null);
  }, [sheet, values, failed, places, notes]);
  return (
    <div className="flex min-w-0 flex-col gap-3">
      {failed && (
        <p role="alert" className="text-destructive">
          {t('aiArtifact.sheet.notCalculated')}
        </p>
      )}
      {notes.map(note => (
        <p key={note} role="status" className="text-sm break-words text-muted-foreground">
          {note}
        </p>
      ))}
      {(view.order || left > 0) && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
          <p role="status">
            {left > 0
              ? t('aiArtifact.sheet.filtered', { shown: list - left, total: list })
              : t('aiArtifact.sheet.sortedForMe')}
          </p>
          <Button
            variant="outline"
            size="sm"
            className="print:hidden"
            onClick={() => setView({ of, order: null, hidden: {} })}
          >
            {t('aiArtifact.sheet.showAll')}
          </Button>
        </div>
      )}
      <div
        className={table.frame}
        role="region"
        tabIndex={0}
        aria-label={t('aiArtifact.new.sheet')}
        data-print-wide={printsWide(columns, shown)}
      >
        <table className="w-full border-separate border-spacing-0 text-sm">
          <thead>
            <tr>
              {columns.map((name, column) => (
                <th
                  key={column}
                  className={cn(table.head, numeric[column] && 'text-right')}
                  aria-sort={
                    view.order?.column === column ? (view.order.descending ? 'descending' : 'ascending') : undefined
                  }
                >
                  <ColumnMenu
                    name={name}
                    column={column}
                    texts={texts[column]}
                    order={view.order}
                    onOrder={order => setView({ ...view, order })}
                    hidden={view.hidden[column]}
                    onHide={hidden => setView({ ...view, hidden: { ...view.hidden, [column]: hidden } })}
                    waiting={!values && !failed}
                    right={numeric[column]}
                  />
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {places.map(row => (
              <tr key={row} className="group hover:bg-muted/60">
                {columns.map((_, column) => (
                  <td
                    key={column}
                    className={cn(
                      table.cell,
                      numeric[column] ? table.number : 'max-w-md break-words whitespace-pre-wrap',
                      isError(rows[row][column]) && 'text-destructive',
                    )}
                    title={formulaOf(cells[row][column])}
                  >
                    {shown[row][column]}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
