import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AskedMetric,
  changedOn,
  isNotNumber,
  MetricAnswer,
  MetricReader,
  metricReader,
  MetricReads,
  Question,
  withAsked,
} from '../artifactMetrics';
import { questionsIn, showsMetrics, valueIn, withMetrics } from './metricCells';
import type { SheetContent, Value } from './sheetCells';
import { useSheetValues } from './useSheetValues';

export type CalculatedSheet = {
  /** Null until the metrics are read and the formulas are calculated, and stays so when they cannot be. */
  values: Value[][] | null;
  failed: boolean;
  /** What to tell about the company metrics in the sheet: which were read and when, and what is missing. */
  notes: string[];
  reads: MetricReads;
};

const two = (value: number) => String(value).padStart(2, '0');
const minute = (at: Date) =>
  `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}:${two(at.getMinutes())}`;

const NO_ANSWERS: Record<string, MetricAnswer> = {};

/** The metrics are read with the rights of whoever looks, and their values are never stored in the sheet. */
export function useCalculatedSheet(content: SheetContent, signedIn: boolean, madeAt?: string): CalculatedSheet {
  const { t } = useTranslation();
  const [answers, setAnswers] = useState(NO_ANSWERS);
  const [at, setAt] = useState('');
  const reader = useRef<MetricReader>();
  reader.current ??= metricReader();
  const questions = useMemo(() => JSON.stringify(showsMetrics(content) ? questionsIn(content) : []), [content]);
  useEffect(() => {
    if (!signedIn) return undefined;
    let wanted = true;
    JSON.parse(questions).forEach(async question => {
      const answer = await reader.current?.read(question);
      if (!wanted || !answer) return;
      setAnswers(known => ({ ...known, [JSON.stringify(question)]: answer }));
      setAt(minute(new Date()));
    });
    return () => {
      wanted = false;
    };
  }, [questions, signedIn]);

  const { filled, notes } = useMemo(() => {
    const asked: string[] = JSON.parse(questions).map((question: object) => JSON.stringify(question));
    if (!asked.length) return { filled: content, notes: [] };
    if (signedIn && asked.some(key => !answers[key])) return { filled: null, notes: [] };
    const read = new Set<string>();
    const changes = new Set<string>();
    const missing = new Set<string>();
    const filled = withMetrics(content, (question, name) => {
      const answer = signedIn ? answers[JSON.stringify(question)] : { reason: 'public' };
      if ('reason' in answer) {
        missing.add(t(`aiArtifact.metrics.${answer.reason}`));
        return null;
      }
      const { label, complete } = answer.data;
      read.add(label);
      const date = changedOn(answer.data, madeAt);
      if (date) changes.add(t('aiArtifact.metrics.calculationChanged', { label, date }));
      const value = valueIn(answer.data, name);
      if (typeof value === 'number') return value;
      if (value === null)
        missing.add(t(`aiArtifact.metrics.${complete ? 'noValue' : 'notAmong'}`, { label, name: name ?? '' }));
      else if (isNotNumber(value)) missing.add(t('aiArtifact.metrics.notNumberIn', { label }));
      else missing.add(t('aiArtifact.metrics.tooLong', { label, value }));
      return null;
    });
    const names = Array.from(read).join(', ');
    const readAt = names ? [t('aiArtifact.metrics.readAt', { names, at })] : [];
    return { filled, notes: [...readAt, ...Array.from(changes), ...Array.from(missing)] };
  }, [content, questions, answers, at, signedIn, madeAt]);
  const { values, failed } = useSheetValues(filled ?? content, !filled);
  const reads = useMemo<MetricReads>(
    () => ({
      asked: (JSON.parse(questions) as Question[]).reduce<AskedMetric[]>((known, question) => {
        const answer = answers[JSON.stringify(question)];
        return answer ? withAsked(known, question, answer) : known;
      }, []),
      reader: reader.current as MetricReader,
    }),
    [questions, answers],
  );
  return { values, failed, notes, reads };
}
