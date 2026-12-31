import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';
import { get, post } from '@/helpers/apiHelper';
import { commentFailure } from '@/components/comments/commentModel';

/** In step with METRIC_CALL in the backend's ai-artifact-metrics.ts, which tells an AI how to ask. */
const MAX_ASKED = 30;
/** As many as the server lets run on one company database, or a page would be refused because of itself. */
const AT_ONCE = 2;
/** The server computes on the whole table; the default client timeout is 10 s. */
const TIMEOUT_MS = 60_000;

const askSchema = z.object({ ask: z.number(), id: z.unknown(), by: z.unknown(), per: z.unknown() });
const questionSchema = z.object({
  id: z.number().int().positive(),
  by: z.string().min(1).max(255).optional(),
  per: z.string().max(10).optional(),
});
const valuesSchema = z.object({
  label: z.string(),
  unit: z.string().nullable(),
  decimalPlaces: z.number(),
  /** A value is text where a number in JavaScript could not hold its digits, and where it is none, like NaN. */
  rows: z.array(z.object({ name: z.string().nullable().optional(), value: z.union([z.number(), z.string()]).nullable() })),
  complete: z.boolean(),
  /** With `by`: whether that column is a date. */
  byDate: z.boolean().optional(),
  /** With `by`: what people call that column. */
  byLabel: z.string().optional(),
  /** With `per`: the name of the period that is running, by the clock of the server. */
  current: z.string().optional(),
  calculationChangedAt: z.string().nullable().optional(),
  /** Only for days and periods of points in time. */
  timeZone: z.string().optional(),
  timeZoneSet: z.boolean().optional(),
  /** Where the server takes `current` from, also when the values depend on no zone. */
  companyTimeZone: z.string().optional(),
  /** With `by`: the name that the source has for that column, when it was asked for by what people call it. */
  byName: z.string().optional(),
});
const sourceSchema = z.object({ id: z.number().int().positive(), name: z.string() });

export type Question = z.infer<typeof questionSchema>;
export type Values = z.infer<typeof valuesSchema>;
type Answer = { ask?: number; data?: Values; error?: string };
/** NaN, Infinity or -Infinity, which a company database gives for some data. */
export const isNotNumber = (value: number | string | null) => typeof value === 'string' && !/\d/.test(value);
/** The day a metric got another calculation, if that was after the artifact was made. */
export function changedOn({ calculationChangedAt: at }: Values, madeAt?: string): string | null {
  return at && madeAt && Date.parse(at) > Date.parse(madeAt) ? new Date(at).toLocaleDateString() : null;
}
export type MetricSource = z.infer<typeof sourceSchema>;

/** Sources with a saved metric that this person may read. */
export async function metricSources(signal: AbortSignal): Promise<MetricSource[]> {
  return z.array(sourceSchema).parse((await get('/bi/metric-sources', undefined, { signal })).data.data);
}

export async function valuesOf(question: Question): Promise<Values> {
  const response = await post('/bi/metrics/values', question, { timeout: TIMEOUT_MS });
  return valuesSchema.parse(response.data.data);
}

const REASONS: Record<number, Reason> = { 400: 'invalid', 403: 'denied', 404: 'denied' };
/** Why a value could not be read, by the code of the server. */
const CODE_REASONS: Record<string, Reason> = {
  SOURCE_DELETED: 'gone',
  DATABASE_BUSY: 'busy',
  DATABASE_SLOW: 'slow',
  DATABASE_CHANGED: 'changed',
  DATABASE_ZONE: 'zone',
  DATABASE_UNREACHABLE: 'unreachable',
  DATABASE_NO_TLS: 'noTls',
  DATABASE_NOT_NUMBER: 'notNumber',
};

type Reason =
  | 'invalid'
  | 'denied'
  | 'gone'
  | 'failed'
  | 'tooMany'
  | 'busy'
  | 'slow'
  | 'changed'
  | 'zone'
  | 'unreachable'
  | 'noTls'
  | 'notNumber';
/** `columns` are those that would do in the place of `by`. */
type NoColumn = { reason: 'column'; by: string; columns: string };
export type MetricAnswer = { data: Values } | { reason: Reason } | NoColumn;

const columnsSchema = z.object({
  response: z.object({ data: z.object({ data: z.object({ columns: z.array(z.string()) }) }) }),
});
const MAX_NAMED = 30;
function noColumn(cause: unknown, by = ''): NoColumn | null {
  const refused = columnsSchema.safeParse(cause);
  if (!refused.success) return null;
  const { columns } = refused.data.response.data.data;
  const more = columns.length > MAX_NAMED ? ', …' : '';
  return { reason: 'column', by, columns: columns.slice(0, MAX_NAMED).join(', ') + more };
}

export function reasonOf(cause: unknown): Reason {
  const { status, code } = commentFailure(cause);
  return REASONS[status ?? 0] ?? CODE_REASONS[code ?? ''] ?? 'failed';
}

/**
 * One thing that a page or a sheet asked. `dated`: `by` is a date column; null when the answer does not show it, and
 * for someone who may not see the metric.
 */
export type AskedMetric = {
  id: number;
  by?: string;
  dated: boolean | null;
  label?: string;
  byLabel?: string;
};
/** What a page or a sheet has asked so far, and the reader it asks through. */
export type MetricReads = { asked: AskedMetric[]; reader: MetricReader };

function datedBy({ by, per }: Question, answer: MetricAnswer, before?: boolean | null): boolean | null {
  if (by === undefined) return false;
  if ('data' in answer) return answer.data.byDate ?? null;
  if (answer.reason === 'denied') return null;
  // What was only not read now may still be reported.
  return per !== undefined && !['invalid', 'column', 'tooMany'].includes(answer.reason) ? true : before ?? null;
}

/** `known` with one more question. The same metric by the same column is there once. */
export function withAsked(known: AskedMetric[], question: Question, answer: MetricAnswer): AskedMetric[] {
  const data = 'data' in answer ? answer.data : undefined;
  const { id } = question;
  // A report is kept under the name that the source has for the column.
  const by = data?.byName ?? question.by;
  const at = known.findIndex(one => one.id === id && one.by === by);
  if (at < 0 && known.length >= MAX_ASKED) return known;
  const before = known[at];
  const now: AskedMetric = {
    id,
    by,
    dated: datedBy(question, answer, before?.dated),
    label: data?.label ?? before?.label,
    byLabel: data?.byLabel ?? before?.byLabel,
  };
  if (JSON.stringify(now) === JSON.stringify(before)) return known;
  return before ? known.map((one, index) => (index === at ? now : one)) : [...known, now];
}

/** Reads for one artifact on the screen: each thing once, a few at a time, and not without end. */
export function metricReader() {
  const asked = new Map<string, Promise<Values>>();
  const lanes: Promise<unknown>[] = Array.from({ length: AT_ONCE }, () => Promise.resolve());
  let count = 0;
  let turn = 0;
  const reader = {
    closed: false,
    /** Runs what computes a metric on the server when its turn comes. */
    inLane<T>(task: () => Promise<T>): Promise<T> {
      const lane = turn % AT_ONCE;
      turn += 1;
      const done = lanes[lane].then(task);
      lanes[lane] = done.catch(() => undefined);
      return done;
    },
    /** `own`: the app asks and not the page, whose number of questions is limited. `fresh`: not what was read before. */
    async read(asking: unknown, { own = false, fresh = false } = {}): Promise<MetricAnswer> {
      const known = questionSchema.safeParse(asking);
      if (!known.success) return { reason: 'invalid' };
      const { id, by, per } = known.data;
      const key = JSON.stringify([id, by, per]);
      let values = fresh ? undefined : asked.get(key);
      if (!values) {
        if (!own && count >= MAX_ASKED) return { reason: 'tooMany' };
        if (!own) count += 1;
        values = reader.inLane(async () => {
          if (reader.closed) throw new Error('The artifact was closed.');
          return valuesOf(known.data);
        });
        asked.set(key, values);
      }
      try {
        return { data: await values };
      } catch (cause) {
        const reason = reasonOf(cause);
        // It may be asked again for what only failed.
        if (!['invalid', 'denied'].includes(reason) && asked.get(key) === values) asked.delete(key);
        return noColumn(cause, by) ?? { reason };
      }
    },
  };
  return reader;
}
export type MetricReader = ReturnType<typeof metricReader>;

/**
 * Answers what an html artifact asks through vanillameta.metric. The page is not trusted: it can ask for any
 * metric this person may see, so it gets a number only where the browser is known to keep the page from
 * sending it on (`sealed` from the frame, and `allowlisted` from the header). The server checks the person's
 * rights for every read, and the screen names what was read.
 */
export function useArtifactMetrics(signedIn: boolean, allowlisted: () => Promise<boolean>, madeAt?: string) {
  const { t } = useTranslation();
  const [read, setRead] = useState<string[]>([]);
  const [changes, setChanges] = useState<string[]>([]);
  const [problems, setProblems] = useState<string[]>([]);
  const [asked, setAsked] = useState<AskedMetric[]>([]);
  const header = useRef<Promise<boolean>>();
  const reader = useRef<MetricReader>();
  reader.current ??= metricReader();
  useEffect(() => {
    const { current } = reader;
    if (!current) return undefined;
    current.closed = false;
    return () => {
      current.closed = true;
    };
  }, []);
  const add = (value: string) => (known: string[]) => known.includes(value) ? known : [...known, value];
  const note = (question: unknown, answer: MetricAnswer) => {
    const checked = questionSchema.safeParse(question);
    if (checked.success) setAsked(known => withAsked(known, checked.data, answer));
  };

  const reasonNot = async (sealed: unknown) => {
    if (!signedIn) return 'public';
    header.current ??= allowlisted();
    return sealed === true && (await header.current) ? null : 'browser';
  };
  const answer = async (message: { metric?: unknown; sealed?: unknown }): Promise<Answer> => {
    const asking = askSchema.safeParse(message.metric);
    if (!asking.success) return {};
    const { ask, ...rest } = asking.data;
    const refuse = (reason: string, named?: Record<string, unknown>): Answer => {
      const error = t(`aiArtifact.metrics.${reason}`, named);
      setProblems(add(error));
      return { ask, error };
    };
    const withheld = await reasonNot(message.sealed);
    if (withheld) {
      if (signedIn) note(rest, { reason: 'failed' });
      return refuse(withheld);
    }
    const found = await (reader.current as MetricReader).read(rest);
    note(rest, found);
    if ('reason' in found) return refuse(found.reason, found);
    const { label, rows } = found.data;
    setRead(add(label));
    const date = changedOn(found.data, madeAt);
    if (date) setChanges(add(t('aiArtifact.metrics.calculationChanged', { label, date })));
    if (rows.some(({ value }) => isNotNumber(value))) setProblems(add(t('aiArtifact.metrics.notNumberIn', { label })));
    return { ask, data: found.data };
  };
  const reads = useMemo<MetricReads>(() => ({ asked, reader: reader.current as MetricReader }), [asked]);
  return { answer, read, changes, problems, reads };
}
