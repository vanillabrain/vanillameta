import { useEffect, useMemo, useState } from 'react';
import SheetWorker from './sheet.worker?worker';
import type { FilledSheet } from './metricCells';
import type { Calculated } from './metricLookups';
import { hasFormula, Value } from './sheetCells';

const LIMIT_MS = 10_000;
const LOAD_MS = 60_000;

/**
 * Calculates in a worker, because one formula over a million cells takes many seconds, and whoever opens a sheet did
 * not always write it. Past the limit there are no values. Gives back a way to stop without an answer.
 */
function calculateApart(content: FilledSheet, timezone: string, onAnswer: (answer: Calculated | null) => void) {
  const worker = new SheetWorker();
  const stop = () => {
    clearTimeout(limit);
    worker.terminate();
    // An answer can already be on its way.
    worker.onmessage = null;
    worker.onerror = null;
  };
  const finish = (answer: Calculated | null) => {
    stop();
    onAnswer(answer);
  };
  let limit = setTimeout(() => finish(null), LOAD_MS);
  worker.onmessage = ({ data }: MessageEvent<'ready' | Calculated | null>) => {
    // The limit is for the formulas, not for a slow network that is still loading the engine.
    if (data === 'ready') {
      clearTimeout(limit);
      limit = setTimeout(() => finish(null), LIMIT_MS);
    } else finish(data);
  };
  worker.onerror = () => finish(null);
  worker.postMessage({ content, timezone });
  return stop;
}

type State = { of: string; answer: Calculated | null };
const NO_NAMES: Calculated['names'] = [];

/**
 * `values` is null until the formulas are calculated, and stays so when they cannot be. Nothing starts while `waiting`.
 */
export function useSheetValues(
  content: FilledSheet,
  waiting = false,
  timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone,
): { values: Value[][] | null; names: Calculated['names']; failed: boolean } {
  // The same cells in a new object, as after a reload, need no new calculation.
  const key = useMemo(() => {
    const { columns, rows, names, tables } = content;
    return hasFormula(content) ? JSON.stringify([{ columns, rows, names, tables }, timeZone]) : '';
  }, [content, timeZone]);
  const [state, setState] = useState<State | null>(null);
  useEffect(() => {
    if (!key || waiting) return undefined;
    const [filled, zone] = JSON.parse(key);
    return calculateApart(filled, zone, answer => setState({ of: key, answer }));
  }, [key, waiting]);
  if (!key) return { values: content.rows, names: NO_NAMES, failed: false };
  const done = !waiting && state?.of === key ? state : null;
  return {
    values: done?.answer?.values ?? null,
    names: done?.answer?.names ?? NO_NAMES,
    failed: !!done && !done.answer,
  };
}
