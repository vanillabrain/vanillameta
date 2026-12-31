import React, { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { AiArtifactWeekReport, AiArtifactWeekReports, aiArtifactService } from '@/api/aiArtifactService';
import { personalLibrarySessionScope } from '@/api/personalLibraryService';
import { commentFailure } from '@/components/comments/commentModel';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { formatMetric, localizedMetricSuffix } from '@/utils/formatMetric';
import { isNotNumber, MetricAnswer, MetricReader, MetricReads, reasonOf } from './artifactMetrics';
import { useSessionScope } from './useSessionScope';

/** A metric by a date column: what one report is about. */
type Line = Pick<AiArtifactWeekReport, 'metricId' | 'dateColumn' | 'dateColumnLabel'> & { label?: string };
/** `at`: which report was kept. */
type Result = 'waiting' | 'saving' | { kept: 'saved' | 'newer'; at: string } | { problem: string };
type Run = { week: string; lines: Line[]; results: Record<string, Result> };
/** Null for a week without data, undefined when the answer does not show it. */
type WeekValue = number | string | null | undefined;

const keyOf = ({ metricId, dateColumn }: Line) => JSON.stringify([metricId, dateColumn]);

function shiftDays(day: string, days: number) {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

const monthDay = (day: string) => `${Number(day.slice(5, 7))}/${Number(day.slice(8))}`;

function valueOfWeek(answer: MetricAnswer | null | undefined, week: string): WeekValue {
  if (!answer || 'reason' in answer) return undefined;
  const row = answer.data.rows.find(({ name }) => name === week);
  if (row) return row.value;
  return answer.data.complete ? null : undefined;
}

/** Why the value of a week cannot be reported, or null when it can. */
function whyLeftOut(answer: MetricAnswer, week: string) {
  if ('reason' in answer) return `metrics.${answer.reason === 'column' ? 'invalid' : answer.reason}`;
  const value = valueOfWeek(answer, week);
  if (value === undefined) return 'week.incomplete';
  return isNotNumber(value) ? 'metrics.notNumber' : null;
}

function problemOf(cause: unknown) {
  const { status, code } = commentFailure(cause);
  if (status === null) return 'week.unknown';
  if (code === 'WEEK_CLOSED') return 'week.closed';
  const reason = reasonOf(cause);
  return ['failed', 'denied', 'invalid'].includes(reason) ? `week.${reason}` : `metrics.${reason}`;
}

/** The weeks of each wanted line as they are now, read again once `stampOf` the line changes. */
function useValuesNow(reader: MetricReader, wanted: Line[], stampOf: (line: Line) => string) {
  const [known, setKnown] = useState<Record<string, { stamp: string; answer: MetricAnswer | null }>>({});
  const current = useRef(reader);
  current.current = reader;
  const latest = useRef<Record<string, number>>({});
  const read = async (line: Line, fresh: boolean) => {
    const [key, stamp] = [keyOf(line), stampOf(line)];
    const turn = (latest.current[key] ?? 0) + 1;
    latest.current[key] = turn;
    setKnown(values => ({ ...values, [key]: { stamp, answer: null } }));
    const question = { id: line.metricId, by: line.dateColumn, per: 'week' };
    const answer = await reader.read(question, { own: true, fresh });
    // The reader of a page that was replaced is closed, and a slow answer can come after a newer one.
    if (current.current === reader && latest.current[key] === turn)
      setKnown(values => ({ ...values, [key]: { stamp, answer } }));
  };
  useEffect(() => setKnown({}), [reader]);
  useEffect(() => {
    wanted.forEach(line => {
      const before = known[keyOf(line)];
      if (before?.stamp !== stampOf(line)) void read(line, !!before);
    });
  });
  return { answerOf: (line: Line) => known[keyOf(line)]?.answer, read };
}

/**
 * The numbers reported for a week, above the page or sheet that reads them. They never enter the page. A number is
 * computed by the server when it is reported, and shown beside the one of now when the two look different.
 */
export default function WeekReports({ id, reads }: { id: string; reads: MetricReads }) {
  const { t, i18n } = useTranslation();
  const language = i18n?.language;
  const say = (key: string, options?: Record<string, unknown>) => t(`aiArtifact.week.${key}`, options);
  const scope = useSessionScope();
  const queryClient = useQueryClient();
  const queryKey = ['ai-artifact', scope, id, 'week-reports'];
  const { asked, reader } = reads;
  const query = useQuery({
    queryKey,
    queryFn: async ({ signal }) => {
      const found = await aiArtifactService.weekReports(id, signal);
      if (scope !== personalLibrarySessionScope()) throw new Error('Session changed');
      return found;
    },
    enabled: asked.length > 0,
    retry: false,
    refetchOnWindowFocus: true,
  });
  const { data } = query;
  const [chosen, setChosen] = useState<string | null>(null);
  const [asking, setAsking] = useState<{ week: string; currentWeek: string; lines: Line[] } | null>(null);
  const [notice, setNotice] = useState<'meanwhile' | 'notChecked' | null>(null);
  const [checking, setChecking] = useState(false);
  const [run, setRun] = useState<Run | null>(null);
  const section = useRef<HTMLElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const lane = useRef(reader);
  lane.current = reader;

  const nameOf = (line: Line) => {
    const { metricId, dateColumn, label = say('unnamed', { id: metricId }) } = line;
    // A report can come without the name while the server is busy with a file.
    const read = asked.find(one => one.id === metricId && one.by === dateColumn);
    return `${label} (${line.dateColumnLabel ?? read?.byLabel ?? dateColumn})`;
  };
  // Answers come in any order, and a line keeps its place.
  const byName = (one: Line, other: Line) => nameOf(one).localeCompare(nameOf(other));

  const reports = data?.reports ?? [];
  const lastWeek = data ? shiftDays(data.currentWeek, -7) : '';
  const reported = [...reports.map(({ week }) => week), ...(run ? [run.week] : [])];
  const weeks = Array.from(new Set(data?.canReport ? [data.currentWeek, lastWeek, ...reported] : reported))
    .sort()
    .reverse();
  const week = chosen && weeks.includes(chosen) ? chosen : data?.canReport ? lastWeek : weeks[0];
  const reportOf = (line: Line, of: string, among = reports) =>
    among.find(report => report.week === of && keyOf(report) === keyOf(line));
  const isDeleted = (metricId: number) => reports.some(one => one.metricId === metricId && one.metricDeleted);
  const { lines: ran, results } = run && run.week === week ? run : { lines: [], results: {} as Run['results'] };
  const unreported = ran.filter(line => !reportOf(line, week) && results[keyOf(line)]);
  const shown: (Line & { report?: AiArtifactWeekReport })[] = [
    ...reports.filter(report => report.week === week).map(report => ({ ...report, report })),
    ...unreported,
  ].sort(byName);
  const isOpen = (of: string) => [data?.currentWeek, lastWeek].includes(of);
  const mayReport = !!data?.canReport && isOpen(week);
  const busy = !!run && Object.values(run.results).some(result => result === 'waiting' || result === 'saving');

  const byDate: Line[] = asked.flatMap(({ id: metricId, by, byLabel, dated, label }) =>
    dated && by !== undefined && !isDeleted(metricId) ? [{ metricId, dateColumn: by, dateColumnLabel: byLabel, label }] : [],
  );
  // The page got no answer for these, so it is not known whether this person may see them.
  const unknown = byDate.filter(line => !line.label && !shown.some(one => keyOf(one) === keyOf(line)));

  // What was just reported is the value of now, until someone reports again.
  const isCompared = ({ report: kept, ...line }: (typeof shown)[number]) => {
    const result = results[keyOf(line)];
    if (!kept || kept.metricDeleted || result === 'saving') return false;
    return !(typeof result === 'object' && 'kept' in result && result.at === kept.reportedAt);
  };
  const { answerOf, read } = useValuesNow(
    reader,
    asking ? asking.lines : [...shown.filter(isCompared), ...(data?.canReport ? unknown : [])],
    line =>
      reports.reduce((latest, one) => (keyOf(one) === keyOf(line) && one.reportedAt > latest ? one.reportedAt : latest), ''),
  );
  const dated = byDate
    .flatMap(line => {
      const answer = answerOf(line);
      if (answer && 'data' in answer) return [{ ...line, label: answer.data.label, dateColumnLabel: answer.data.byLabel }];
      const isRefused = answer && 'reason' in answer && ['denied', 'invalid', 'column'].includes(answer.reason);
      return line.label && !isRefused ? [line] : [];
    })
    .sort(byName);
  const missing = dated.filter(line => !shown.some(one => keyOf(one) === keyOf(line)));

  const text = (
    value: Exclude<WeekValue, undefined>,
    { unit, decimalPlaces }: Pick<AiArtifactWeekReport, 'unit' | 'decimalPlaces'>,
  ) => {
    if (value === null) return say('noData');
    if (isNotNumber(value)) return say('notNumber');
    return formatMetric(value, { decimalPlaces, suffix: localizedMetricSuffix(unit ?? '', language) }).text;
  };
  const range = (monday: string) => {
    const year = monday.slice(0, 4) < lastWeek.slice(0, 4) ? `${monday.slice(0, 4)}/` : '';
    return `${year}${monthDay(monday)}–${monthDay(shiftDays(monday, 6))}`;
  };
  const weekName = (monday: string) => {
    if (monday === data?.currentWeek) return say('running', { range: range(monday) });
    return monday === lastWeek ? say('last', { range: range(monday) }) : range(monday);
  };
  const who = ({ reportedBy, reportedAt }: AiArtifactWeekReport) => ({
    name: reportedBy ?? t('aiArtifact.writerLeft'),
    at: new Date(reportedAt).toLocaleString(language, { dateStyle: 'short', timeStyle: 'short' }),
  });

  const ask = () => {
    if (busy || !data) return;
    setNotice(null);
    // What this lists is what is saved, also when the page asks for more meanwhile.
    setAsking({ week, currentWeek: data.currentWeek, lines: dated });
    dated.forEach(line => void read(line, true));
    void query.refetch();
  };
  const report = async (of: string, lines: Line[], before?: Run) => {
    const settle = (line: Line, result: Result) =>
      setRun(known => known && { ...known, results: { ...known.results, [keyOf(line)]: result } });
    // The week that was reported stays in sight, also when a new one starts meanwhile.
    setChosen(of);
    setRun({
      week: of,
      lines: before?.lines ?? lines,
      results: { ...before?.results, ...Object.fromEntries(lines.map(line => [keyOf(line), 'waiting' as const])) },
    });
    for (const line of lines) {
      settle(line, 'saving');
      const { metricId, dateColumn } = line;
      try {
        const saved = await lane.current.inLane(() => {
          // Someone else signed in: the rest would be reported in their name.
          if (personalLibrarySessionScope() !== scope) throw new Error('Session changed');
          return aiArtifactService.reportWeek(id, of, { metricId, dateColumn });
        });
        await queryClient.cancelQueries({ queryKey, exact: true });
        queryClient.setQueryData<AiArtifactWeekReports>(
          queryKey,
          known =>
            known && {
              ...known,
              reports: [...known.reports.filter(one => one !== reportOf(line, of, known.reports)), saved.report],
            },
        );
        settle(line, { kept: saved.kept === 'newer' ? 'newer' : 'saved', at: saved.report.reportedAt });
      } catch (cause) {
        settle(line, { problem: problemOf(cause) });
      }
    }
    void queryClient.invalidateQueries({ queryKey, exact: true });
  };
  const ready =
    asking?.lines.filter(line => {
      const answer = answerOf(line);
      return !!answer && !whyLeftOut(answer, asking.week);
    }) ?? [];
  const reading = !!asking?.lines.some(line => !answerOf(line));
  const isClosed = !!asking && !isOpen(asking.week);
  const hasMoved = !!asking && asking.currentWeek !== data?.currentWeek;
  const told = isClosed ? 'weekClosed' : notice ?? (hasMoved ? 'weekMoved' : null);
  const confirm = async () => {
    if (!asking) return;
    const replaced = (among?: AiArtifactWeekReport[]) =>
      JSON.stringify(ready.map(line => reportOf(line, asking.week, among)?.reportedAt));
    const listed = replaced(reports);
    setChecking(true);
    const found = await query.refetch();
    setChecking(false);
    if (found.isError || !found.data) return setNotice('notChecked');
    if (found.data.currentWeek !== data?.currentWeek) return setNotice(null);
    if (replaced(found.data.reports) !== listed) return setNotice('meanwhile');
    setAsking(null);
    void report(asking.week, ready);
  };

  const readByDate = new Set(asked.filter(one => one.dated).map(one => one.id));
  const undated = Array.from(
    new Set(
      asked.flatMap(({ id: metricId, dated, label }) =>
        dated === false && label && !readByDate.has(metricId) ? [label] : [],
      ),
    ),
  );
  const outcomes = Object.values(results);
  const total = outcomes.length;
  const lost = outcomes.filter(result => typeof result === 'object' && 'problem' in result).length;
  const done = outcomes.filter(result => typeof result === 'object' && 'kept' in result).length;
  const outcome = !total
    ? ''
    : busy
    ? say('progress', { total, done })
    : lost
    ? say('someFailed', { total, failed: lost })
    : say('finished', { total });

  const isUsed = busy || !!asking;
  // Someone who may report but may read none of the metrics here has nothing to see.
  const hasToReport = !!data?.canReport && dated.length + undated.length + data.hidden > 0;
  const seesStrip = !!data && (hasToReport || reports.length > 0 || !!run || isUsed);
  // A new version of the page may read no metric any more.
  if (!asked.length && !isUsed) return null;
  if (!seesStrip && !query.isError) return null;
  return (
    <section
      ref={section}
      tabIndex={-1}
      aria-label={say('title')}
      className="mb-3 flex min-w-0 flex-col gap-2 rounded-xl border border-border bg-card p-3 text-sm outline-none sm:px-4 print:hidden"
    >
      {query.isError && (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-destructive">
          {say('loadFailed')}
          <Button variant="outline" size="sm" onClick={() => void query.refetch()}>
            {say('retry')}
          </Button>
        </div>
      )}
      {seesStrip && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
              {weeks.length > 1 ? (
                <NativeSelect
                  size="sm"
                  className="max-w-full"
                  aria-label={say('choose')}
                  value={week}
                  onChange={event => setChosen(event.target.value)}
                >
                  {weeks.map(monday => (
                    <NativeSelectOption key={monday} value={monday}>
                      {weekName(monday)}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              ) : (
                <span className="font-medium">{weekName(week)}</span>
              )}
              <span className="min-w-0 break-words text-muted-foreground">
                {data.timeZoneSet ? say('zone', { zone: data.timeZone }) : say('zoneNotSet')}
              </span>
            </div>
            {mayReport && dated.length > 0 && (
              // Not `disabled`, which would drop the focus that comes back from the dialog.
              <Button
                ref={opener}
                size="sm"
                variant="outline"
                aria-disabled={busy}
                className="aria-disabled:opacity-50"
                onClick={ask}
              >
                {say(reports.some(one => one.week === week) ? 'again' : 'report')}
              </Button>
            )}
          </div>
          {shown.length > 0 && (
            <ul className="flex flex-col divide-y divide-border">
              {shown.map(line => {
                const { report: kept } = line;
                const result = results[keyOf(line)];
                const answer = answerOf(line);
                const now = valueOfWeek(answer, week);
                const compares = isCompared(line);
                const differs = compares && now !== undefined && text(now, kept) !== text(kept.value, kept);
                return (
                  <li key={keyOf(line)} className="flex min-w-0 flex-col gap-0.5 py-2 first:pt-0 last:pb-0">
                    <div className="flex min-w-0 flex-wrap items-baseline gap-x-3">
                      <span className="min-w-0 break-words">{nameOf(line)}</span>
                      {kept && <span className="font-semibold break-all tabular-nums">{text(kept.value, kept)}</span>}
                      {differs && <span className="break-all tabular-nums">{say('now', { value: text(now, kept) })}</span>}
                      {kept && <span className="text-muted-foreground">{say('by', who(kept))}</span>}
                    </div>
                    <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground empty:hidden">
                      {kept?.inProgress && <span>{say('wasRunning')}</span>}
                      {kept?.metricDeleted && <span>{say('metricDeleted')}</span>}
                      {kept?.calculationChanged && <span>{say('changedSince')}</span>}
                      {kept && kept.timeZone !== data.timeZone && <span>{say('otherZone', { zone: kept.timeZone })}</span>}
                      {compares && !answer && <span>{say('reading')}</span>}
                      {compares && answer && now === undefined && <span>{say('nowUnknown')}</span>}
                      {typeof result === 'string' && <span>{say(result)}</span>}
                      {typeof result === 'object' && 'kept' in result && !compares && <span>{say(result.kept)}</span>}
                      {typeof result === 'object' && 'problem' in result && (
                        <>
                          <span className="min-w-0 break-words text-destructive">{t(`aiArtifact.${result.problem}`)}</span>
                          {mayReport && (
                            <Button
                              size="sm"
                              variant="outline"
                              aria-label={`${say('retry')}: ${nameOf(line)}`}
                              aria-disabled={busy}
                              className="aria-disabled:opacity-50"
                              onClick={() => {
                                if (busy) return;
                                // The button goes away with the problem.
                                section.current?.focus();
                                void report(week, [line], run ?? undefined);
                              }}
                            >
                              {say('retry')}
                            </Button>
                          )}
                        </>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          <p role="status" className="text-muted-foreground empty:sr-only">
            {outcome}
          </p>
          {mayReport && missing.length > 0 && (
            <p className="break-words text-muted-foreground">
              {say('notReported', { names: missing.map(nameOf).join(', ') })}
            </p>
          )}
          {data.canReport && undated.length > 0 && (
            <p className="break-words text-muted-foreground">{say('noDate', { names: undated.join(', ') })}</p>
          )}
          {data.hidden > 0 && <p className="text-muted-foreground">{say('hidden', { count: data.hidden })}</p>}
        </>
      )}
      <AlertDialog open={!!asking} onOpenChange={open => !open && setAsking(null)}>
        {asking && (
          <AlertDialogContent
            onCloseAutoFocus={() => opener.current?.focus()}
            className="max-h-[90dvh] grid-rows-[auto_minmax(0,1fr)_auto] data-[size=default]:max-w-[calc(100%-2rem)] data-[size=default]:sm:max-w-lg"
          >
            <AlertDialogHeader>
              <AlertDialogTitle>{say('ask', { week: weekName(asking.week) })}</AlertDialogTitle>
              <AlertDialogDescription>
                {say('askHint')}
                {asking.week === data?.currentWeek && ` ${say('askRunning')}`}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <ul
              aria-label={say('list')}
              tabIndex={0}
              className="flex min-w-0 flex-col divide-y divide-border overflow-y-auto text-sm"
            >
              {asking.lines.map(line => {
                const answer = answerOf(line);
                const now = valueOfWeek(answer, asking.week);
                const old = reportOf(line, asking.week);
                const why = answer && whyLeftOut(answer, asking.week);
                return (
                  <li key={keyOf(line)} className="flex min-w-0 flex-col gap-0.5 py-2">
                    <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3">
                      <span className="min-w-0 break-words">{nameOf(line)}</span>
                      {!answer && <span className="text-muted-foreground">{say('reading')}</span>}
                      {answer && 'data' in answer && !why && now !== undefined && (
                        <span className="font-semibold break-all tabular-nums">{text(now, answer.data)}</span>
                      )}
                    </div>
                    {why && (
                      <p className="break-words text-destructive">
                        {say('leftOut')} {t(`aiArtifact.${why}`)}
                      </p>
                    )}
                    {old && answer && !why && (
                      <p className="break-words text-muted-foreground">
                        {say('replaces', { ...who(old), value: text(old.value, old) })}
                      </p>
                    )}
                  </li>
                );
              })}
            </ul>
            <AlertDialogFooter className="flex-wrap">
              <p role="status" className="w-full text-sm text-destructive empty:sr-only">
                {told && say(told)}
              </p>
              <AlertDialogCancel>{say('cancel')}</AlertDialogCancel>
              <Button disabled={reading || checking || isClosed || !ready.length} onClick={() => void confirm()}>
                {say('confirm', { count: ready.length })}
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        )}
      </AlertDialog>
    </section>
  );
}
