import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Redo2, Undo2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { AiArtifactDetail } from '@/api/aiArtifactService';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cellText, GRID_LIMITS, MAX_CELL, MAX_NAME, nameOf, pasteTable } from '../artifactDraft';
import ArtifactToolbar from '../ArtifactToolbar';
import { Form, Saved, STUCK, useAutosave } from '../autosave';
import { keptDraft } from '../keptDrafts';
import { sheetSchema } from '../sheetSchema';
import { columnLetters } from './references';
import { showsMetrics } from './metricCells';
import { FIRST_ROW, isFormula, SheetContent, typedCell } from './sheetCells';
import { insertColumn, insertRow, removeColumn, removeRow, reordered, sortedPlaces } from './sheetChanges';
import SheetGrid, { GridAction, GridHandle, isComposing, Place, Range } from './SheetGrid';
import { shownSheet } from './shownSheet';
import { useCalculatedSheet } from './useCalculatedSheet';

type Props = {
  artifact: AiArtifactDetail;
  keepAs: string;
  /** What the bar offers besides editing. */
  actions: React.ReactNode;
  /** Reads the artifact again. */
  onReload: () => Promise<unknown>;
  onSaved?: (saved: Saved) => void;
  onClose: () => void;
};
type Step = { sheet: SheetContent; at: Place };

const STEPS = 200;
/** The database may give the keys back in another order. */
const textOf = (content: Record<string, unknown>) => JSON.stringify({ columns: content.columns, rows: content.rows });
function read(text: string): SheetContent {
  const { columns, rows } = sheetSchema.parse(JSON.parse(text)) as SheetContent;
  // There is always a cell to stand on.
  return { columns, rows: rows.length ? rows : [columns.map(() => null)] };
}
const SHEET: Form = {
  textOf,
  contentOf: text => JSON.parse(text),
  draftOf: text => ({ kind: 'sheet', grid: read(text) }),
  limit: Infinity,
};

/** A sheet changed in its own table, and saved as one goes. */
export default function SheetEditor({ artifact, keepAs, actions, onReload, onSaved, onClose }: Props) {
  const { t } = useTranslation();
  const [earlier] = useState(() => {
    const draft = keptDraft(keepAs);
    return draft?.draft.kind === 'sheet' ? { ...draft, sheet: draft.draft.grid } : undefined;
  });
  const [title, setTitle] = useState(earlier?.title ?? artifact.title);
  const [now, setNow] = useState<Step>(() => ({
    sheet: read(textOf(earlier?.sheet ?? artifact.content)),
    at: { row: 0, column: 0 },
  }));
  // One press may end the typing and then do its own work, before anything is drawn again.
  const latest = useRef(now);
  const past = useRef<Step[]>([]);
  const future = useRef<Step[]>([]);
  const [typed, setTyped] = useState<string | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);
  const grid = useRef<GridHandle>(null);
  const save = useAutosave({
    form: SHEET,
    artifact,
    keepAs,
    onSaved,
    kept: earlier && {
      written: { title: earlier.title, text: textOf(earlier.sheet) },
      base: earlier.base ?? artifact.revision,
      images: [],
    },
  });
  useEffect(() => grid.current?.focus(), []);

  const { sheet, at } = now;
  const { values, failed, notes } = useCalculatedSheet(sheet, true);
  // What the formulas came to last stays in sight until the new values are there.
  const before = useRef(values);
  if (values) before.current = values;
  const known = useMemo(() => {
    const old = before.current;
    if (values || failed || old?.length !== sheet.rows.length || old[0].length !== sheet.columns.length) return values;
    return sheet.rows.map((row, index) => row.map((value, column) => (isFormula(value) ? old[index][column] : value)));
  }, [values, failed, sheet]);
  const { rows, numeric, shown } = useMemo(() => shownSheet(sheet, known, failed), [sheet, known, failed]);

  const show = (step: Step, name = title) => {
    latest.current = step;
    setNow(step);
    save.write({ title: name, text: textOf(step.sheet) });
  };
  const change = (next: SheetContent, to = latest.current.at) => {
    past.current = [...past.current, latest.current].slice(-STEPS);
    future.current = [];
    setRefused(null);
    const row = Math.min(to.row, next.rows.length - 1);
    show({ sheet: next, at: { row, column: Math.min(to.column, next.columns.length - 1) } });
  };
  const undo = (redo: boolean) => {
    const [from, to] = redo ? [future, past] : [past, future];
    const step = from.current[from.current.length - 1];
    if (!step) return;
    from.current = from.current.slice(0, -1);
    to.current = [...to.current, latest.current];
    setRefused(null);
    show(step);
  };
  const columnName = (column: number) => t('aiArtifact.edit.defaultColumn', { column });
  const cleared = ({ columns, rows: cells }: SheetContent, { from, to }: Range): SheetContent => ({
    columns: columns.map((name, column) =>
      from.row < 0 && column >= from.column && column <= to.column ? columnName(column + 1) : name,
    ),
    rows: cells.map((row, index) =>
      index < from.row || index > to.row
        ? row
        : row.map((cell, column) => (column >= from.column && column <= to.column ? null : cell)),
    ),
  });
  const written = ({ columns, rows: cells }: SheetContent, { row, column }: Place, text: string): SheetContent => {
    if (row < 0) {
      const name = nameOf(text) || columnName(column + 1);
      return { columns: columns.map((old, index) => (index === column ? name : old)), rows: cells };
    }
    const cell = typedCell(text.slice(0, MAX_CELL));
    return {
      columns,
      rows: cells.map((old, index) => (index === row ? old.map((value, place) => (place === column ? cell : value)) : old)),
    };
  };
  const tellCut = (table: string[][], row: number) => {
    const isCut = table.some((cells, down) => cells.some(text => text.length > (row + down < 0 ? MAX_NAME : MAX_CELL)));
    if (isCut) setRefused(t('aiArtifact.sheet.cellCut', { cell: MAX_CELL.toLocaleString(), name: MAX_NAME }));
  };
  const act = (action: GridAction) => {
    const { sheet: current, at: here } = latest.current;
    switch (action.do) {
      case 'write':
        change(written(current, action.at, action.text));
        return tellCut([[action.text]], action.at.row);
      case 'clear':
        return change(cleared(current, action.range));
      case 'insertRow':
        return change(insertRow(current, action.index), { ...here, row: action.index });
      case 'removeRow':
        return change(removeRow(current, action.index));
      case 'insertColumn':
        return change(insertColumn(current, action.index, columnName(current.columns.length + 1)), {
          ...here,
          column: action.index,
        });
      case 'removeColumn':
        return change(removeColumn(current, action.index));
      case 'paste': {
        const next = pasteTable(current, action.at, action.table, GRID_LIMITS.sheet, columnName, text =>
          typedCell(text.slice(0, MAX_CELL)),
        );
        if (!next) return setRefused(t('aiArtifact.edit.pasteCut', GRID_LIMITS.sheet));
        change(next);
        return tellCut(action.table, action.at.row);
      }
      default: {
        // The saved order would tell whoever may not read the metric which row has more.
        if (showsMetrics(current) && current.rows.some(row => isFormula(row[action.column])))
          return setRefused(t('aiArtifact.sheet.sortMetric'));
        // Without the values the order would be a guess.
        if (!values) return setRefused(t('aiArtifact.sheet.sortWaits'));
        const next = reordered(current, sortedPlaces(current, values, action));
        if (!next) return setRefused(t('aiArtifact.sheet.sortTorn'));
        // The old values belong to other rows now.
        before.current = null;
        return change(next);
      }
    }
  };

  const place = useRef<HTMLElement>(null);
  const undoKey = (event: KeyboardEvent) => {
    const key = event.key.toLowerCase();
    if (!(event.metaKey || event.ctrlKey) || !['z', 'y'].includes(key) || typed !== null) return;
    if (event.target !== document.body && !place.current?.contains(event.target as Node)) return;
    // The title has its own undo.
    if ((event.target as Element).tagName === 'INPUT') return;
    event.preventDefault();
    undo(event.shiftKey || key === 'y');
  };
  const onUndoKey = useRef(undoKey);
  onUndoKey.current = undoKey;
  useEffect(() => {
    const listen = (event: KeyboardEvent) => onUndoKey.current(event);
    document.addEventListener('keydown', listen);
    return () => document.removeEventListener('keydown', listen);
  }, []);

  const close = async () => {
    grid.current?.finish();
    setLeaving(true);
    if (await save.flush()) {
      await onReload();
      onClose();
    } else setLeaving(false);
  };
  const drop = async () => {
    save.discard();
    await onReload();
    onClose();
  };

  const stuck = STUCK.includes(save.state);
  const cell = at.row < 0 ? sheet.columns[at.column] : sheet.rows[at.row][at.column];
  const problem = stuck
    ? t(`aiArtifact.sheet.state.${save.state}Why`)
    : failed
    ? t('aiArtifact.sheet.notCalculated')
    : refused;
  return (
    <section ref={place} aria-label={t('aiArtifact.new.sheet')} className="flex min-w-0 flex-col">
      <ArtifactToolbar
        editing
        title={
          <Input
            aria-label={t('aiArtifact.edit.title')}
            placeholder={t('aiArtifact.edit.title')}
            className="max-w-2xl text-base font-semibold"
            value={title}
            maxLength={200}
            onChange={event => {
              setTitle(event.target.value);
              show(latest.current, event.target.value);
            }}
          />
        }
        notice={
          <>
            <div className="flex items-center gap-2 border-t border-border px-5 py-2">
              <span className="w-12 shrink-0 text-center text-xs text-muted-foreground tabular-nums">
                {columnLetters(at.column + 1)}
                {at.row + FIRST_ROW}
              </span>
              {/* The whole text of the cell, which may be a long formula. */}
              <Input
                aria-label={t('aiArtifact.sheet.formulaLine')}
                className="font-mono text-sm"
                spellCheck={false}
                value={typed ?? cellText(cell)}
                onChange={event => setTyped(event.target.value)}
                onBlur={() => grid.current?.finish()}
                onKeyDown={event => {
                  if (isComposing(event)) return;
                  if (event.key === 'Escape') setTyped(null);
                  else if (event.key === 'Enter') grid.current?.finish();
                  else return;
                  event.preventDefault();
                  grid.current?.focus();
                }}
              />
            </div>
            {notes.map(note => (
              <p key={note} role="status" className="border-t border-border px-5 py-2 text-muted-foreground">
                {note}
              </p>
            ))}
            {problem && (
              <div
                role="alert"
                className="flex flex-wrap items-center gap-2 border-t border-border px-5 py-2 text-destructive"
              >
                <p className="min-w-0 flex-1 basis-60">{problem}</p>
                {save.state === 'conflict' && (
                  <Button size="sm" onClick={() => void save.overwrite()}>
                    {t('aiArtifact.edit.overwrite')}
                  </Button>
                )}
                {stuck && (
                  <Button size="sm" variant="outline" onClick={() => void drop()}>
                    {t(save.state === 'conflict' ? 'aiArtifact.slides.takeNewer' : 'aiArtifact.slides.leaveUnsaved')}
                  </Button>
                )}
              </div>
            )}
          </>
        }
      >
        <span role="status" className="text-xs text-muted-foreground max-sm:sr-only">
          {t(`aiArtifact.slides.state.${save.state}`)}
        </span>
        <Button
          variant="ghost"
          size="icon"
          aria-label={t('aiArtifact.slides.undo')}
          title={t('aiArtifact.slides.undo')}
          disabled={!past.current.length}
          onClick={() => undo(false)}
        >
          <Undo2 />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          aria-label={t('aiArtifact.slides.redo')}
          title={t('aiArtifact.slides.redo')}
          disabled={!future.current.length}
          onClick={() => undo(true)}
        >
          <Redo2 />
        </Button>
        {actions}
        <Button disabled={leaving} onClick={() => void close()}>
          {t('aiArtifact.slides.done')}
        </Button>
      </ArtifactToolbar>
      <div className="mx-auto w-full min-w-0 max-w-[1440px] p-3 sm:p-6">
        <SheetGrid
          ref={grid}
          sheet={sheet}
          shown={shown}
          values={rows}
          numeric={numeric}
          at={at}
          onGo={to => {
            latest.current = { ...latest.current, at: to };
            setNow(latest.current);
          }}
          onAction={act}
          typed={typed}
          onType={setTyped}
          full={{
            rows: sheet.rows.length >= GRID_LIMITS.sheet.rows,
            columns: sheet.columns.length >= GRID_LIMITS.sheet.columns,
          }}
        />
      </div>
    </section>
  );
}
