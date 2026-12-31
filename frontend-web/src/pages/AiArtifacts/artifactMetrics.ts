import { useEffect, useRef, useState } from 'react';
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
  /** With `per`: the name of the period that is running, by the clock of the server. */
  current: z.string().optional(),
  calculationChangedAt: z.string().nullable().optional(),
  /** Only for days and periods of points in time. */
  timeZone: z.string().optional(),
  timeZoneSet: z.boolean().optional(),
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
/** What a company database could not do now, by the code of the server. */
const DATABASE_REASONS: Record<string, Reason> = {
  DATABASE_BUSY: 'busy',
  DATABASE_SLOW: 'slow',
  DATABASE_CHANGED: 'changed',
  DATABASE_ZONE: 'zone',
  DATABASE_UNREACHABLE: 'unreachable',
  DATABASE_NOT_NUMBER: 'notNumber',
};

type Reason =
  | 'invalid'
  | 'denied'
  | 'failed'
  | 'tooMany'
  | 'busy'
  | 'slow'
  | 'changed'
  | 'zone'
  | 'unreachable'
  | 'notNumber';
export type MetricAnswer = { data: Values } | { reason: Reason };

/** Reads for one artifact on the screen: each thing once, a few at a time, and not without end. */
export function metricReader() {
  const asked = new Map<string, Promise<Values>>();
  const lanes: Promise<unknown>[] = Array.from({ length: AT_ONCE }, () => Promise.resolve());
  let count = 0;
  const reader = {
    closed: false,
    async read(asking: unknown): Promise<MetricAnswer> {
      const known = questionSchema.safeParse(asking);
      if (!known.success) return { reason: 'invalid' };
      const { id, by, per } = known.data;
      const key = JSON.stringify([id, by, per]);
      if (!asked.has(key)) {
        if (count >= MAX_ASKED) return { reason: 'tooMany' };
        const lane = count % AT_ONCE;
        count += 1;
        const values = lanes[lane].then(() => {
          if (reader.closed) throw new Error('The artifact was closed.');
          return valuesOf(known.data);
        });
        lanes[lane] = values.catch(() => undefined);
        asked.set(key, values);
      }
      try {
        return { data: await (asked.get(key) as Promise<Values>) };
      } catch (cause) {
        const { status, code } = commentFailure(cause);
        const reason = REASONS[status ?? 0];
        // It may be asked again for what only failed.
        if (!reason) asked.delete(key);
        return { reason: reason ?? DATABASE_REASONS[code ?? ''] ?? 'failed' };
      }
    },
  };
  return reader;
}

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
  const header = useRef<Promise<boolean>>();
  const reader = useRef<ReturnType<typeof metricReader>>();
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

  const reasonNot = async (sealed: unknown) => {
    if (!signedIn) return 'public';
    header.current ??= allowlisted();
    return sealed === true && (await header.current) ? null : 'browser';
  };
  const answer = async (message: { metric?: unknown; sealed?: unknown }): Promise<Answer> => {
    const asking = askSchema.safeParse(message.metric);
    if (!asking.success) return {};
    const { ask, ...rest } = asking.data;
    const refuse = (reason: string): Answer => {
      const error = t(`aiArtifact.metrics.${reason}`);
      setProblems(add(error));
      return { ask, error };
    };
    const withheld = await reasonNot(message.sealed);
    if (withheld) return refuse(withheld);
    const found = await (reader.current as ReturnType<typeof metricReader>).read(rest);
    if ('reason' in found) return refuse(found.reason);
    const { label, rows } = found.data;
    setRead(add(label));
    const date = changedOn(found.data, madeAt);
    if (date) setChanges(add(t('aiArtifact.metrics.calculationChanged', { label, date })));
    if (rows.some(({ value }) => isNotNumber(value))) setProblems(add(t('aiArtifact.metrics.notNumberIn', { label })));
    return { ask, data: found.data };
  };
  return { answer, read, changes, problems };
}
