import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';
import { get, post } from '@/helpers/apiHelper';
import { commentFailure } from '@/components/comments/commentModel';

/** In step with METRIC_CALL in the backend's ai-artifact-metrics.ts, which tells an AI how to ask. */
const MAX_ASKED = 30;
/** The server computes one at a time and refuses when too many wait. */
const AT_ONCE = 4;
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
  rows: z.array(z.object({ name: z.string().nullable().optional(), value: z.number().nullable() })),
  complete: z.boolean(),
});
const sourceSchema = z.object({ id: z.number().int().positive(), name: z.string() });

type Question = z.infer<typeof questionSchema>;
type Values = z.infer<typeof valuesSchema>;
type Answer = { ask?: number; data?: Values; error?: string };
export type MetricSource = z.infer<typeof sourceSchema>;

/** Sources with a saved metric that this person may read. */
export async function metricSources(signal: AbortSignal): Promise<MetricSource[]> {
  return z.array(sourceSchema).parse((await get('/bi/metric-sources', undefined, { signal })).data.data);
}

async function valuesOf(question: Question): Promise<Values> {
  const response = await post('/bi/metrics/values', question, { timeout: TIMEOUT_MS });
  return valuesSchema.parse(response.data.data);
}

const REASONS: Record<number, string> = { 400: 'invalid', 403: 'denied', 404: 'denied' };

/**
 * Answers what an html artifact asks through vanillameta.metric. The page is not trusted: it can ask for any
 * metric this person may see, so it gets a number only where the browser is known to keep the page from
 * sending it on (`sealed` from the frame, and `allowlisted` from the header). The server checks the person's
 * rights for every read, and the screen names what was read.
 */
export function useArtifactMetrics(signedIn: boolean, allowlisted: () => Promise<boolean>) {
  const { t } = useTranslation();
  const [read, setRead] = useState<string[]>([]);
  const [problems, setProblems] = useState<string[]>([]);
  const header = useRef<Promise<boolean>>();
  const asked = useRef(new Map<string, Promise<Values>>());
  const count = useRef(0);
  const running = useRef<Promise<unknown>[]>(Array.from({ length: AT_ONCE }, () => Promise.resolve()));
  const closed = useRef(false);
  useEffect(() => {
    closed.current = false;
    return () => {
      closed.current = true;
    };
  }, []);
  const inTurn = (question: Question) => {
    const lane = count.current % AT_ONCE;
    count.current += 1;
    const values = running.current[lane].then(() => {
      if (closed.current) throw new Error('The page was closed.');
      return valuesOf(question);
    });
    running.current[lane] = values.catch(() => undefined);
    return values;
  };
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
    const question = questionSchema.safeParse(rest);
    if (!question.success) return refuse('invalid');
    const { id, by, per } = question.data;
    const key = JSON.stringify([id, by, per]);
    if (!asked.current.has(key)) {
      if (count.current >= MAX_ASKED) return refuse('tooMany');
      asked.current.set(key, inTurn(question.data));
    }
    try {
      const data = await (asked.current.get(key) as Promise<Values>);
      setRead(add(data.label));
      return { ask, data };
    } catch (cause) {
      const reason = REASONS[commentFailure(cause).status ?? 0];
      // The page may ask again for what only failed.
      if (!reason) asked.current.delete(key);
      return refuse(reason ?? 'failed');
    }
  };
  return { answer, read, problems };
}
