import { useEffect, useMemo, useState } from 'react';
import SheetWorker from './sheet.worker?worker';
import { hasFormula, SheetContent, Value } from './sheetCells';

const LIMIT_MS = 10_000;

/**
 * Calculates in a worker, because one formula over a million cells takes many seconds, and whoever opens a sheet did
 * not always write it. Past the limit there are no values. Gives back a way to stop without an answer.
 */
export function calculateApart(content: SheetContent, onAnswer: (values: Value[][] | null) => void) {
  const worker = new SheetWorker();
  let limit: ReturnType<typeof setTimeout>;
  const stop = () => {
    clearTimeout(limit);
    worker.terminate();
    // An answer can already be on its way.
    worker.onmessage = null;
    worker.onerror = null;
  };
  const finish = (values: Value[][] | null) => {
    stop();
    onAnswer(values);
  };
  worker.onmessage = ({ data }: MessageEvent<'ready' | { values: Value[][] | null }>) => {
    // The limit is for the formulas, not for a slow network that is still loading the engine.
    if (data === 'ready') limit = setTimeout(() => finish(null), LIMIT_MS);
    else finish(data.values);
  };
  worker.onerror = () => finish(null);
  worker.postMessage({ content, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone });
  return stop;
}

export const sheetValues = (content: SheetContent) =>
  hasFormula(content)
    ? new Promise<Value[][] | null>(resolve => void calculateApart(content, resolve))
    : Promise.resolve<Value[][]>(content.rows);

type State = { of: string; values: Value[][] | null };

/** `values` is null until the formulas are calculated, and stays so when they cannot be. */
export function useSheetValues(content: SheetContent): { values: Value[][] | null; failed: boolean } {
  // The same cells in a new object, as after a reload, need no new calculation.
  const key = useMemo(() => (hasFormula(content) ? JSON.stringify([content.columns, content.rows]) : ''), [content]);
  const [state, setState] = useState<State | null>(null);
  useEffect(() => {
    if (!key) return undefined;
    const [columns, rows] = JSON.parse(key);
    return calculateApart({ columns, rows }, values => setState({ of: key, values }));
  }, [key]);
  if (!key) return { values: content.rows, failed: false };
  const done = state?.of === key ? state : null;
  return { values: done?.values ?? null, failed: !!done && !done.values };
}
