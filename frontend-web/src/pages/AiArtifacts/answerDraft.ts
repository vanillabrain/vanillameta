import { useCallback, useEffect, useRef, useState } from 'react';
import type { AiArtifactDetail, AiArtifactDraft } from '@/api/aiArtifactService';
import { chartSchema } from './chartOption';
import { sheetSchema } from './sheetSchema';

/** An answer comes in thousands of pieces; the screen is drawn again this often at most. */
const REDRAW_MS = 250;

/** The answer being written, for the screen. `show(null)` takes it away at once. */
export function useAnswerDraft() {
  const [draft, setDraft] = useState<AiArtifactDraft | null>(null);
  const latest = useRef<AiArtifactDraft | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const stop = () => {
    clearTimeout(timer.current);
    timer.current = undefined;
  };
  useEffect(() => stop, []);
  const show = useCallback((next: AiArtifactDraft | null) => {
    latest.current = next;
    if (!next) {
      stop();
      setDraft(null);
    } else if (timer.current === undefined) {
      timer.current = setTimeout(() => {
        timer.current = undefined;
        setDraft(latest.current);
      }, REDRAW_MS);
    }
  }, []);
  return { draft, show };
}

/** The JSON up to the last array or object that is finished, with what is still open closed after it. */
export function finishedJson(text: string): string | null {
  const open: string[] = [];
  let quoted = false;
  let finished: string | null = null;
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at];
    if (quoted) {
      if (char === '\\') at += 1;
      else if (char === '"') quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === '{') open.unshift('}');
    else if (char === '[') open.unshift(']');
    else if (char === '}' || char === ']') {
      open.shift();
      finished = text.slice(0, at + 1) + open.join('');
    }
  }
  return finished;
}

/** What can be drawn of a sheet or a chart so far: whole rows, whole series. Null while there is nothing yet. */
export function drawable(kind: 'sheet' | 'chart', json: string | null): AiArtifactDetail['content'] | null {
  if (!json) return null;
  let value: object;
  try {
    value = JSON.parse(json);
  } catch {
    return null;
  }
  if (kind === 'sheet') {
    const sheet = sheetSchema.safeParse({ rows: [], ...value });
    if (!sheet.success) return null;
    const { columns, rows } = sheet.data;
    return { columns, rows: rows.filter(row => row.length === columns.length) };
  }
  const chart = chartSchema.safeParse({ series: [], ...value });
  if (!chart.success) return null;
  const series = chart.data.series.filter(item => item.data.length === chart.data.labels.length);
  return series.length ? { ...chart.data, series } : null;
}
