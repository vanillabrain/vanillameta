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
import { FilledSheet, questionsIn, readsClock, showsMetrics, valueIn, withMetrics } from './metricCells';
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
type Written = { question: Question; name: string | null };
const NO_QUESTIONS: Question[] = [];
const NO_WRITTEN: Written[] = [];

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

  const { filled, asked, written, timeZone } = useMemo(() => {
    const keys: string[] = JSON.parse(questions).map((question: object) => JSON.stringify(question));
    const none = { filled: content as FilledSheet, asked: NO_QUESTIONS, written: NO_WRITTEN, timeZone: undefined };
    if (!keys.length) return none;
    if (signedIn && keys.some(key => !answers[key])) return { ...none, filled: null };
    const written: Written[] = [];
    const answered = keys.map(key => answers[key]).find(answer => answer && 'data' in answer);
    return {
      ...withMetrics(
        content,
        question => {
          const answer = signedIn ? answers[JSON.stringify(question)] : null;
          return answer && 'data' in answer ? answer.data : null;
        },
        (question, name) => written.push({ question, name }),
      ),
      written,
      timeZone: signedIn && answered && 'data' in answered ? answered.data.companyTimeZone : undefined,
    };
  }, [content, questions, answers, signedIn]);
  const { values, names, failed } = useSheetValues(filled ?? content, !filled, timeZone);
  const notes = useMemo(() => {
    if (!filled) return [];
    const read = new Set<string>();
    const changes = new Set<string>();
    const missing = new Set<string>();
    const note = (question: Question, name?: string | null) => {
      const answer = signedIn ? answers[JSON.stringify(question)] : { reason: 'public' };
      if ('reason' in answer) {
        missing.add(t(`aiArtifact.metrics.${answer.reason}`, answer));
        return;
      }
      const { label, complete } = answer.data;
      read.add(label);
      const date = changedOn(answer.data, madeAt);
      if (date) changes.add(t('aiArtifact.metrics.calculationChanged', { label, date }));
      // Not calculated yet, or an error that the cell shows.
      if (name === undefined) return;
      const value = valueIn(answer.data, name);
      if (value === null)
        missing.add(t(`aiArtifact.metrics.${complete ? 'noValue' : 'notAmong'}`, { label, name: name ?? '' }));
      else if (isNotNumber(value)) missing.add(t('aiArtifact.metrics.notNumberIn', { label }));
      else if (typeof value === 'string') missing.add(t('aiArtifact.metrics.tooLong', { label, value }));
    };
    written.forEach(({ question, name }) => note(question, name));
    asked.forEach((question, index) => note(question, names[index] ?? undefined));
    const labels = Array.from(read).join(', ');
    const readAt = labels ? [t('aiArtifact.metrics.readAt', { names: labels, at })] : [];
    const today =
      timeZone && content.rows.some(row => row.some(readsClock)) ? [t('aiArtifact.metrics.today', { zone: timeZone })] : [];
    return [...readAt, ...today, ...Array.from(changes), ...Array.from(missing)];
  }, [filled, asked, written, timeZone, names, content, answers, at, signedIn, madeAt]);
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
