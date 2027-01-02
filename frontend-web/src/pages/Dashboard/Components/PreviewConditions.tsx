import React, { useEffect, useId, useState } from 'react';
import { X } from 'lucide-react';
import isEqual from 'lodash/isEqual';
import { useTranslation } from 'react-i18next';
import { canHaveCondition, metricCondition, MetricCondition } from '@/api/metricCondition';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { TextField } from '@/components/ui/text-field';
import { get } from '@/helpers/apiHelper';
import { errorMessage, responseData } from '../dashboardPreview';
import { ValueBoxes } from './ConditionChoices';

type Value = string | number | boolean;
type Column = { column: string; label: string };
type Values = Column & { values: { value: Value; count: number }[]; more?: true };
type Props = {
  proposal: any;
  /** The plan that the server made of the proposal: it has the definitions of reused metrics too. */
  measures: any[];
  labels: (column: string) => string | undefined;
  disabled: boolean;
  /** Whether the new numbers are shown. */
  onApply: (proposal: any) => Promise<boolean>;
};

/** A metric with other conditions is another metric, so a reused one is sent as its definition. */
const withWheres = (proposal: any, plan: any[], change: (where: MetricCondition[]) => MetricCondition[]) => ({
  ...proposal,
  measures: proposal.measures.map(measure => {
    const known = plan.find(({ key }) => key === measure.key)?.definition;
    if (!known || !canHaveCondition(known.aggregation)) return measure;
    const before = known.where ?? [];
    const after = change(before);
    if (isEqual(before, after)) return measure;
    const { businessBasis: _basis, where: _where, ...definition } = known;
    return { key: measure.key, definition: after.length ? { ...definition, where: after } : definition };
  }),
});

/** Conditions for the whole preview, chosen from the values of the file. No model is called. */
export default function PreviewConditions({ proposal, measures, labels, disabled, onApply }: Props) {
  const { t } = useTranslation();
  const id = useId();
  const [isOpen, setIsOpen] = useState(false);
  const [columns, setColumns] = useState<Column[]>();
  const [column, setColumn] = useState('');
  const [values, setValues] = useState<Values>();
  const [kind, setKind] = useState<'only' | 'except'>('only');
  const [picked, setPicked] = useState<Value[]>([]);
  const [error, setError] = useState('');
  const sourceId = proposal.sourceId;
  const able = measures.filter(({ definition }) => canHaveCondition(definition.aggregation));
  const unable = measures.filter(measure => !able.includes(measure)).map(({ definition }) => definition.label);
  const applied: MetricCondition[] = able
    .reduce((all, { definition }) => [...all, ...(definition.where ?? [])], [])
    .filter((condition, i, all) => all.findIndex(other => isEqual(other, condition)) === i);

  useEffect(() => {
    if (!isOpen) return;
    let current = true;
    setError('');
    get('/bi/analysis-proposals/condition-values', { sourceId, ...(column ? { column } : {}) }, { timeout: 60000 })
      .then(response => {
        if (!current) return;
        const data = responseData(response);
        if (!Array.isArray(column ? data?.values : data?.columns)) throw new Error('Invalid values');
        if (column) setValues(data);
        else setColumns(data.columns);
      })
      .catch(err => current && setError(errorMessage(err)));
    return () => {
      current = false;
    };
  }, [isOpen, column, sourceId]);

  const pickColumn = (next: string) => {
    setColumn(next);
    setValues(undefined);
    setPicked([]);
  };
  const apply = async () => {
    const chosen = { column, [kind]: picked } as MetricCondition;
    const isShown = await onApply(
      withWheres(proposal, measures, where => [...where.filter(other => other.column !== column), chosen]),
    );
    if (!isShown) return;
    setIsOpen(false);
    pickColumn('');
  };

  if (!able.length)
    return (
      <p className="text-xs text-muted-foreground">
        {t('ai.conditionNotHere', { defaultValue: 'Ratios, weighted averages and formulas cannot take a condition.' })}
      </p>
    );
  return (
    <section aria-label={t('ai.conditionTitle', { defaultValue: 'Only this condition' })} className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        {applied.map(condition => {
          const text = metricCondition({ where: [condition] }, labels);
          return (
            <span
              key={JSON.stringify(condition)}
              className="inline-flex max-w-full items-center gap-1 rounded-md bg-secondary pl-3 text-sm"
            >
              <span className="min-w-0 [overflow-wrap:anywhere]">{text}</span>
              <Button
                variant="ghost"
                size="icon"
                disabled={disabled}
                aria-label={t('ai.conditionRemove', { condition: text, defaultValue: 'Remove condition: {{condition}}' })}
                onClick={() =>
                  onApply(withWheres(proposal, measures, where => where.filter(other => !isEqual(other, condition))))
                }
              >
                <X aria-hidden className="size-4" />
              </Button>
            </span>
          );
        })}
        <Button variant="outline" disabled={disabled} aria-expanded={isOpen} onClick={() => setIsOpen(now => !now)}>
          {t('ai.conditionTitle', { defaultValue: 'Only this condition' })}
        </Button>
      </div>
      {isOpen && (
        <div className="flex flex-col gap-3 rounded-lg border border-border p-3 sm:p-4">
          <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
            {t('ai.conditionHelp', { defaultValue: 'Every number below counts only these rows. No AI is used.' })}
            {!!unable.length &&
              ` ${t('ai.conditionUnable', {
                names: unable.join(', '),
                defaultValue: 'Except {{names}}: ratios, weighted averages and formulas cannot take a condition.',
              })}`}
          </p>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          {!columns ? (
            !error && (
              <p role="status" className="text-sm text-muted-foreground">
                {t('ai.conditionLoading', { defaultValue: 'Reading the values…' })}
              </p>
            )
          ) : !columns.length ? (
            <p className="text-sm">
              {t('ai.conditionNoColumns', { defaultValue: 'No column has few enough values to pick from.' })}
            </p>
          ) : (
            <TextField
              select
              className="sm:max-w-xs"
              label={t('ai.conditionColumn', { defaultValue: 'Column' })}
              value={column}
              disabled={disabled}
              onChange={event => pickColumn(event.target.value)}
            >
              <option value="">{t('ai.conditionPickColumn', { defaultValue: 'Pick a column' })}</option>
              {columns.map(one => (
                <option key={one.column} value={one.column}>
                  {one.label}
                </option>
              ))}
            </TextField>
          )}
          {column && !values && !error && (
            <p role="status" className="text-sm text-muted-foreground">
              {t('ai.conditionLoading', { defaultValue: 'Reading the values…' })}
            </p>
          )}
          {values && (
            <>
              <RadioGroup
                aria-label={t('ai.conditionKind', { defaultValue: 'How to use the values' })}
                value={kind}
                disabled={disabled}
                onValueChange={next => setKind(next as 'only' | 'except')}
                className="flex flex-wrap gap-x-6"
              >
                <div className="flex min-h-11 items-center gap-2 sm:min-h-8">
                  <RadioGroupItem value="only" id={`${id}-only`} />
                  <Label htmlFor={`${id}-only`}>{t('ai.conditionOnly', { defaultValue: 'Only these values' })}</Label>
                </div>
                <div className="flex min-h-11 items-center gap-2 sm:min-h-8">
                  <RadioGroupItem value="except" id={`${id}-except`} />
                  <Label htmlFor={`${id}-except`}>{t('ai.conditionExcept', { defaultValue: 'All but these values' })}</Label>
                </div>
              </RadioGroup>
              <fieldset className="min-w-0">
                <legend className="text-sm [overflow-wrap:anywhere]">{values.label}</legend>
                <ValueBoxes
                  values={values.values.map(({ value }) => value)}
                  counts={values.values.map(({ count }) => count)}
                  picked={picked}
                  disabled={disabled}
                  onPick={setPicked}
                />
              </fieldset>
              {values.more && (
                <p className="text-xs text-muted-foreground">
                  {t('ai.conditionMore', { defaultValue: 'Only the 50 most frequent values are listed.' })}
                </p>
              )}
              <Button className="self-stretch sm:self-start" disabled={disabled || !picked.length} onClick={apply}>
                {t('ai.conditionApply', { defaultValue: 'Show with this condition' })}
              </Button>
            </>
          )}
        </div>
      )}
    </section>
  );
}
