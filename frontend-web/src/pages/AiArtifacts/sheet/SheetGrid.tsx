import React, { useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowDownAZ, ArrowUpAZ, ChevronDown, Plus, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';
import { Cell, cellText, clipboardTable } from '../artifactDraft';
import { columnLetters } from './references';
import { FIRST_ROW, SheetContent, Value } from './sheetCells';
import { copied } from './sheetChanges';
import { isError } from './shownSheet';

/** Row -1 holds the column names. */
export type Place = { row: number; column: number };
export type Range = { from: Place; to: Place };
export type GridAction =
  | { do: 'write'; at: Place; text: string }
  /** Texts from elsewhere, or cells of this sheet with their formulas made for the new place. */
  | { do: 'paste'; at: Place; table: string[][] }
  | { do: 'clear'; range: Range }
  | { do: 'sort'; column: number; descending: boolean }
  | { do: 'insertRow' | 'removeRow' | 'insertColumn' | 'removeColumn'; index: number };

export type GridHandle = {
  /** Puts the keyboard back in the table. */
  focus: () => void;
  /** Stores what is being typed. */
  finish: () => void;
};

type Props = {
  sheet: SheetContent;
  shown: string[][];
  values: Value[][];
  numeric: boolean[];
  at: Place;
  onGo: (to: Place) => void;
  onAction: (action: GridAction) => void;
  /** What is typed so far, for the formula line; null when nothing is. */
  typed: string | null;
  onType: (text: string | null) => void;
  full: { rows: boolean; columns: boolean };
};

export const rangeOf = (a: Place, b: Place): Range => ({
  from: { row: Math.min(a.row, b.row), column: Math.min(a.column, b.column) },
  to: { row: Math.max(a.row, b.row), column: Math.max(a.column, b.column) },
});
const isIn = ({ from, to }: Range, row: number, column: number) =>
  row >= from.row && row <= to.row && column >= from.column && column <= to.column;

/** Safari ends the composition before it tells of the key that ended it, and marks that key with 229. */
export const isComposing = ({ nativeEvent }: React.KeyboardEvent) => nativeEvent.isComposing || nativeEvent.keyCode === 229;

const quoted = (text: string) => (/[\t\n"]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text);

type RowProps = {
  cells: string[];
  row: number;
  classes: string[];
};
/** Drawn again only when something in it changes: a sheet has up to a thousand of them. */
const Cells = React.memo(
  function Cells({ cells, row, classes }: RowProps) {
    return (
      <>
        {cells.map((text, column) => (
          <td key={column} role="gridcell" data-cell={`${row}:${column}`} className={classes[column]}>
            {text}
          </td>
        ))}
      </>
    );
  },
  (a, b) =>
    a.row === b.row &&
    a.cells.length === b.cells.length &&
    a.cells.every((text, index) => text === b.cells[index] && a.classes[index] === b.classes[index]),
);

const CELL =
  'h-9 min-w-24 max-w-md border-r border-b border-border px-3 py-1.5 align-top break-words whitespace-pre-wrap cursor-cell select-none';
const EDGE = 'border-r border-b border-border bg-muted text-center text-xs font-normal text-muted-foreground select-none';

/**
 * The table a person types in. One field lies over the chosen cell and always has the keyboard, so the first letter
 * of a Korean word is typed into it like the others.
 */
export default React.forwardRef<GridHandle, Props>(function SheetGrid(
  { sheet, shown, values, numeric, at, onGo, onAction, typed, onType, full },
  handle,
) {
  const { t } = useTranslation();
  const { columns, rows } = sheet;
  const scroll = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const taken = useRef<{ text: string; cells: Cell[][]; from: Place; cut: boolean } | null>(null);
  const [anchor, setAnchor] = useState<Place | null>(null);
  const [box, setBox] = useState({ left: 0, top: 0, width: 0, height: 0 });
  /** In a cell that is opened with F2 or a double click, the arrows move in its text. */
  const opened = useRef(false);
  // The keyboard leaving a cell also finishes it, sometimes before anything is drawn again: it is stored once.
  const unstored = useRef(typed);
  unstored.current = typed;
  const range = rangeOf(anchor ?? at, at);
  const cell = at.row < 0 ? columns[at.column] : rows[at.row][at.column];

  useLayoutEffect(() => {
    const place = scroll.current?.querySelector<HTMLElement>(`[data-cell="${at.row}:${at.column}"]`);
    if (!place) return;
    const { offsetLeft: left, offsetTop: top, offsetWidth: width, offsetHeight: height } = place;
    setBox(old =>
      old.left === left && old.top === top && old.width === width && old.height === height
        ? old
        : { left, top, width, height },
    );
  }, [at, sheet, shown]);
  useEffect(() => {
    scroll.current
      ?.querySelector(`[data-cell="${at.row}:${at.column}"]`)
      ?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [at]);

  const finish = () => {
    opened.current = false;
    const text = unstored.current;
    unstored.current = null;
    if (text === null) return;
    onType(null);
    if (text !== cellText(cell)) onAction({ do: 'write', at, text });
  };
  const latest = useRef({ finish, onAction });
  latest.current = { finish, onAction };
  // Back in the browser takes the field away without a blur. The editor around it saves after this.
  useLayoutEffect(() => () => latest.current.finish(), []);
  const open = () => {
    opened.current = true;
    onType(cellText(cell));
    // After the text is in the field.
    requestAnimationFrame(() => field.current?.setSelectionRange(field.current.value.length, field.current.value.length));
  };
  useImperativeHandle(handle, () => ({ focus: () => field.current?.focus({ preventScroll: true }), finish }));

  const go = (row: number, column: number, extend = false) => {
    finish();
    setAnchor(extend ? anchor ?? at : null);
    onGo({
      row: Math.max(-1, Math.min(rows.length - 1, row)),
      column: Math.max(0, Math.min(columns.length - 1, column)),
    });
  };
  const onKeyDown = (event: React.KeyboardEvent) => {
    // Enter that ends Korean input does nothing else.
    if (isComposing(event)) return;
    const { key, shiftKey } = event;
    const typing = typed !== null;
    const done = (work: () => void) => {
      event.preventDefault();
      work();
    };
    if (key === 'Enter' && typing && (event.altKey || (shiftKey && opened.current))) {
      const { selectionStart, selectionEnd } = event.target as HTMLTextAreaElement;
      done(() => onType(`${typed.slice(0, selectionStart)}\n${typed.slice(selectionEnd)}`));
    } else if (key === 'Enter') done(() => go(at.row + (shiftKey ? -1 : 1), at.column));
    else if (key === 'Tab') {
      // At either end the keyboard goes on to the rest of the page.
      const next = at.column + (shiftKey ? -1 : 1);
      if (next >= 0 && next < columns.length) done(() => go(at.row, next));
      else finish();
    } else if (key === 'Escape' && typing) {
      event.stopPropagation();
      done(() => {
        opened.current = false;
        onType(null);
      });
    } else if (key === 'F2') done(() => (typing ? undefined : open()));
    else if ((key === 'Delete' || key === 'Backspace') && !typing) done(() => onAction({ do: 'clear', range }));
    else if (/^Arrow/.test(key) && !opened.current) {
      const [down, right] = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }[key] as number[];
      const far = event.metaKey || event.ctrlKey ? Math.max(rows.length, columns.length) + 1 : 1;
      done(() => go(at.row + down * far, at.column + right * far, shiftKey && !typing));
    } else if (key === 'Home' && !typing) done(() => go(at.row, 0));
    else if (key === 'End' && !typing) done(() => go(at.row, columns.length - 1));
    else if (/^Page/.test(key)) done(() => go(at.row + (key === 'PageUp' ? -15 : 15), at.column));
  };
  /** The values, which is what another program can use. */
  const copy = (event: React.ClipboardEvent, cut = false) => {
    if (typed !== null) return;
    event.preventDefault();
    const { from, to } = range;
    const lines = Array.from({ length: to.row - from.row + 1 }, (_, down) =>
      Array.from({ length: to.column - from.column + 1 }, (_unused, right) => {
        const [row, column] = [from.row + down, from.column + right];
        if (row < 0) return quoted(columns[column]);
        const value = values[row]?.[column] ?? null;
        return quoted(isError(value) ? value.error : cellText(value));
      }).join('\t'),
    );
    const text = lines.join('\n');
    event.clipboardData.setData('text/plain', text);
    const cells = [columns, ...rows].slice(from.row + 1, to.row + 2).map(row => row.slice(from.column, to.column + 1));
    taken.current = { text, cells, from, cut };
  };
  /** What was copied here comes back as formulas. A single cell fills every chosen one. */
  const paste = (text: string) => {
    const { from, to } = range;
    if (text !== taken.current?.text) return onAction({ do: 'paste', at: from, table: clipboardTable(text) });
    const { cells, from: source, cut } = taken.current;
    const one = cells.length === 1 && cells[0].length === 1;
    const [height, width] = one ? [to.row - from.row + 1, to.column - from.column + 1] : [cells.length, cells[0].length];
    const table = Array.from({ length: height }, (_, down) =>
      Array.from({ length: width }, (_unused, right) => {
        const cell = one ? cells[0][0] : cells[down][right];
        const [rowsOn, columnsOn] = one ? [down, right] : [0, 0];
        return cellText(cut ? cell : copied(cell, from.row - source.row + rowsOn, from.column - source.column + columnsOn));
      }),
    );
    return onAction({ do: 'paste', at: from, table });
  };
  const placeOf = (target: EventTarget): Place | null => {
    const mark = (target as Element).closest?.('[data-cell]')?.getAttribute('data-cell');
    if (!mark) return null;
    const [row, column] = mark.split(':').map(Number);
    return { row, column };
  };
  const marked = anchor && range;
  // Not drawn again for every letter that is typed: a full sheet has 40,000 cells.
  const table = useMemo(() => {
    const act = (action: GridAction) => latest.current.onAction(action);
    const classesOf = (row: number) =>
      columns.map((_, column) =>
        cn(
          CELL,
          row < 0 ? 'bg-muted font-semibold' : 'bg-card',
          row >= 0 && numeric[column] && 'text-right tabular-nums whitespace-nowrap',
          row >= 0 && isError(values[row]?.[column]) && 'text-destructive',
          marked && isIn(marked, row, column) && 'bg-accent',
        ),
      );
    const menu = (label: string, items: React.ReactNode, face: React.ReactNode) => (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={label}
            className="flex h-full w-full items-center justify-center gap-0.5 px-1 py-1.5 hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset"
            onPointerDown={() => latest.current.finish()}
          >
            {face}
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          className="w-52"
          onCloseAutoFocus={event => {
            event.preventDefault();
            field.current?.focus({ preventScroll: true });
          }}
        >
          {items}
        </DropdownMenuContent>
      </DropdownMenu>
    );
    return (
      <table
        role="grid"
        aria-label={t('aiArtifact.new.sheet')}
        aria-rowcount={rows.length + 1}
        aria-colcount={columns.length}
        className="border-separate border-spacing-0 text-sm"
      >
        <thead>
          <tr>
            <th className={cn(EDGE, 'sticky top-0 left-0 z-20 w-12')} />
            {columns.map((column, index) => (
              <th key={index} scope="col" className={cn(EDGE, 'sticky top-0 z-10 p-0')}>
                {menu(
                  t('aiArtifact.sheet.columnMenu', { column: columnLetters(index + 1), name: column }),
                  <>
                    <DropdownMenuItem onSelect={() => act({ do: 'sort', column: index, descending: false })}>
                      <ArrowDownAZ />
                      {t('aiArtifact.sheet.sortUp')}
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => act({ do: 'sort', column: index, descending: true })}>
                      <ArrowUpAZ />
                      {t('aiArtifact.sheet.sortDown')}
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem disabled={full.columns} onSelect={() => act({ do: 'insertColumn', index })}>
                      <Plus />
                      {t('aiArtifact.sheet.columnBefore')}
                    </DropdownMenuItem>
                    <DropdownMenuItem disabled={full.columns} onSelect={() => act({ do: 'insertColumn', index: index + 1 })}>
                      <Plus />
                      {t('aiArtifact.sheet.columnAfter')}
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      variant="destructive"
                      disabled={columns.length === 1}
                      onSelect={() => act({ do: 'removeColumn', index })}
                    >
                      <Trash2 />
                      {t('aiArtifact.sheet.removeColumn')}
                    </DropdownMenuItem>
                  </>,
                  <>
                    {columnLetters(index + 1)}
                    <ChevronDown className="size-3" aria-hidden />
                  </>,
                )}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          <tr>
            <th scope="row" className={cn(EDGE, 'sticky left-0 z-10')}>
              1
            </th>
            <Cells cells={columns} row={-1} classes={classesOf(-1)} />
          </tr>
          {shown.map((cells, row) => (
            <tr key={row}>
              <th scope="row" className={cn(EDGE, 'sticky left-0 z-10 p-0')}>
                {menu(
                  t('aiArtifact.sheet.rowMenu', { row: row + FIRST_ROW }),
                  <>
                    <DropdownMenuItem disabled={full.rows} onSelect={() => act({ do: 'insertRow', index: row })}>
                      <Plus />
                      {t('aiArtifact.sheet.rowAbove')}
                    </DropdownMenuItem>
                    <DropdownMenuItem disabled={full.rows} onSelect={() => act({ do: 'insertRow', index: row + 1 })}>
                      <Plus />
                      {t('aiArtifact.sheet.rowBelow')}
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      variant="destructive"
                      disabled={rows.length === 1}
                      onSelect={() => act({ do: 'removeRow', index: row })}
                    >
                      <Trash2 />
                      {t('aiArtifact.sheet.removeRow')}
                    </DropdownMenuItem>
                  </>,
                  row + FIRST_ROW,
                )}
              </th>
              <Cells cells={cells} row={row} classes={classesOf(row)} />
            </tr>
          ))}
        </tbody>
      </table>
    );
  }, [sheet, shown, values, numeric, full.rows, full.columns, t, anchor, anchor && at]);
  const name = `${columnLetters(at.column + 1)}${at.row + FIRST_ROW}`;

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div
        ref={scroll}
        className="relative max-h-[var(--artifact-height)] overflow-auto rounded-xl border border-border bg-card"
        onMouseDown={event => {
          const place = placeOf(event.target);
          if (!place || event.button !== 0) return;
          // The field keeps the keyboard.
          event.preventDefault();
          go(place.row, place.column, event.shiftKey);
          field.current?.focus({ preventScroll: true });
        }}
        onDoubleClick={event => placeOf(event.target) && open()}
        onMouseOver={event => {
          const place = event.buttons === 1 && typed === null ? placeOf(event.target) : null;
          if (place) go(place.row, place.column, true);
        }}
      >
        {table}
        <textarea
          ref={field}
          rows={1}
          spellCheck={false}
          aria-label={t('aiArtifact.sheet.cell', {
            name,
            value: at.row < 0 ? columns[at.column] : shown[at.row][at.column],
          })}
          className={cn(
            'absolute resize-none overflow-hidden px-3 py-1.5 text-sm outline-2 -outline-offset-1 outline-primary',
            typed === null ? 'pointer-events-none bg-transparent caret-transparent' : 'z-10 bg-background shadow-lg',
          )}
          style={{
            left: box.left,
            top: box.top,
            height: typed === null ? box.height : Math.max(box.height, 12 + 20 * typed.split('\n').length),
            width: typed === null ? box.width : Math.max(box.width, 200),
          }}
          value={typed ?? ''}
          onChange={event => onType(event.target.value)}
          onKeyDown={onKeyDown}
          onBlur={finish}
          onCopy={event => copy(event)}
          onCut={event => {
            if (typed !== null) return;
            copy(event, true);
            onAction({ do: 'clear', range });
          }}
          onPaste={event => {
            if (typed !== null) return;
            event.preventDefault();
            paste(event.clipboardData.getData('text/plain'));
          }}
        />
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          size="sm"
          disabled={full.rows}
          onClick={() => onAction({ do: 'insertRow', index: rows.length })}
        >
          <Plus />
          {t('aiArtifact.edit.addRow')}
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={full.columns}
          onClick={() => onAction({ do: 'insertColumn', index: columns.length })}
        >
          <Plus />
          {t('aiArtifact.edit.addColumn')}
        </Button>
      </div>
    </div>
  );
});
