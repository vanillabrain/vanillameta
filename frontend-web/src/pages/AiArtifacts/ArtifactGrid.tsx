import React, { useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Plus, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Cell, cellOf, cellText, clipboardTable, Grid, pasteTable } from './artifactDraft';

/** A large sheet is edited a page at a time, so every keystroke redraws a bounded number of boxes. */
const PAGE = 50;
const box =
  'block w-full min-w-24 resize-none bg-transparent px-3 py-2 outline-none focus-visible:ring-2 focus-visible:ring-ring';

type Props = {
  grid: Grid;
  onChange: (grid: Grid) => void;
  limit: { rows: number; columns: number };
  /** Set for a chart: the first column holds labels, has this fixed heading and cannot be removed. */
  labelHeading?: string;
  columnName: (column: number) => string;
};

export default function ArtifactGrid({ grid, onChange, limit, labelHeading, columnName }: Props) {
  const { t } = useTranslation();
  const { columns, rows } = grid;
  const [from, setFrom] = useState(0);
  const [tooLarge, setTooLarge] = useState(false);
  const table = useRef<HTMLTableElement>(null);
  const start = Math.min(from, Math.max(0, Math.floor((rows.length - 1) / PAGE) * PAGE));
  const shown = rows.slice(start, start + PAGE);
  const fixed = labelHeading === undefined ? 0 : 1;

  const change = (next: Grid) => {
    setTooLarge(false);
    onChange(next);
  };
  const setCell = (row: number, column: number, value: Cell) =>
    change({
      columns,
      rows: rows.map((cells, index) => (index === row ? cells.map((cell, at) => (at === column ? value : cell)) : cells)),
    });
  const paste = (event: React.ClipboardEvent, row: number, column: number) => {
    const text = event.clipboardData.getData('text/plain');
    if (!/[\t\r\n]/.test(text)) return;
    event.preventDefault();
    const next = pasteTable(grid, { row, column }, clipboardTable(text), limit, columnName);
    if (next) change(next);
    else setTooLarge(true);
  };
  // Enter moves down as in a spreadsheet; Shift+Enter breaks the line. Enter that ends Korean input does neither.
  const down = (event: React.KeyboardEvent, row: number, column: number) => {
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    // The next row has to be on the page before it can take the focus.
    if (row + 1 === start + PAGE && row + 1 < rows.length) flushSync(() => setFrom(row + 1));
    table.current?.querySelector<HTMLElement>(`[data-cell="${row + 1}:${column}"]`)?.focus();
  };

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <p className="text-sm text-muted-foreground">{t('aiArtifact.edit.pasteHint')}</p>
      {tooLarge && (
        <p role="alert" className="text-destructive">
          {t('aiArtifact.edit.pasteCut', { rows: limit.rows, columns: limit.columns })}
        </p>
      )}
      <div className="overflow-x-auto rounded-xl border border-border bg-card">
        <table ref={table} className="w-full border-collapse text-sm">
          <thead>
            <tr>
              {columns.map((name, column) => (
                <th key={column} className="border border-border bg-muted p-0 text-left font-semibold">
                  {column < fixed ? (
                    <span className="block px-3 py-2">{labelHeading}</span>
                  ) : (
                    <div className="flex items-center">
                      <input
                        className={box}
                        aria-label={t('aiArtifact.edit.column', { column: column + 1 })}
                        value={name}
                        onChange={event =>
                          change({ rows, columns: columns.map((old, at) => (at === column ? event.target.value : old)) })
                        }
                        onPaste={event => paste(event, -1, column)}
                      />
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        disabled={columns.length <= fixed + 1}
                        aria-label={t('aiArtifact.edit.removeColumn', { column: column + 1 })}
                        onClick={() =>
                          change({
                            columns: columns.filter((_, at) => at !== column),
                            rows: rows.map(cells => cells.filter((_, at) => at !== column)),
                          })
                        }
                      >
                        <X />
                      </Button>
                    </div>
                  )}
                </th>
              ))}
              <th className="w-8" />
            </tr>
          </thead>
          <tbody>
            {shown.map((cells, index) => {
              const row = start + index;
              return (
                <tr key={row}>
                  {cells.map((cell, column) => (
                    <td key={column} className="border border-border p-0 align-top">
                      <textarea
                        rows={1}
                        className={`${box} field-sizing-content`}
                        data-cell={`${row}:${column}`}
                        aria-label={t('aiArtifact.edit.cell', { row: row + 1, column: column + 1 })}
                        value={cellText(cell)}
                        onChange={event => setCell(row, column, cellOf(event.target.value))}
                        onPaste={event => paste(event, row, column)}
                        onKeyDown={event => down(event, row, column)}
                      />
                    </td>
                  ))}
                  <td className="p-0">
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      aria-label={t('aiArtifact.edit.removeRow', { row: row + 1 })}
                      onClick={() => change({ columns, rows: rows.filter((_, at) => at !== row) })}
                    >
                      <X />
                    </Button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          size="sm"
          disabled={rows.length >= limit.rows}
          onClick={() => {
            change({ columns, rows: [...rows, columns.map(() => null)] });
            setFrom(Math.floor(rows.length / PAGE) * PAGE);
          }}
        >
          <Plus />
          {t('aiArtifact.edit.addRow')}
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={columns.length >= limit.columns}
          onClick={() =>
            change({ columns: [...columns, columnName(columns.length + 1)], rows: rows.map(cells => [...cells, null]) })
          }
        >
          <Plus />
          {t('aiArtifact.edit.addColumn')}
        </Button>
        {rows.length > PAGE && (
          <>
            <Button variant="outline" size="sm" disabled={start === 0} onClick={() => setFrom(start - PAGE)}>
              {t('aiArtifact.edit.previous')}
            </Button>
            <span className="text-sm text-muted-foreground">
              {t('aiArtifact.edit.range', { from: start + 1, to: start + shown.length, total: rows.length })}
            </span>
            <Button variant="outline" size="sm" disabled={start + PAGE >= rows.length} onClick={() => setFrom(start + PAGE)}>
              {t('aiArtifact.edit.next')}
            </Button>
          </>
        )}
      </div>
    </div>
  );
}
