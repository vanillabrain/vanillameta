import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';

import {
  CompanyMetric,
  CompanyTable,
  ListedMetric,
  companyColumns,
  companySources,
  companyTables,
  metricFailure,
  saveCompanyMetric,
  savedMetrics,
} from '@/api/companyMetricService';
import { withCondition } from '@/api/metricCondition';
import { MetricMaking, MetricProposal, calculationOf } from '@/api/metricProposal';
import { Button } from '@/components/ui/button';
import { DialogFooter } from '@/components/ui/dialog';
import { Notice } from '@/components/ui/notice';
import { TextField } from '@/components/ui/text-field';
import { fileReplacementPath } from '@/utils/fileReplacement';

const CALCULATIONS: CompanyMetric['aggregation'][] = ['SUM', 'COUNT', 'AVG'];
const once = { retry: false, refetchOnWindowFocus: false, gcTime: 0 } as const;

type Props = {
  scope: string | null;
  /** A proposal, or a metric as it is now, to start from. Its source stays, and `columns` are there when that is a file. */
  given?: { proposal: MetricProposal; condition?: string } & Pick<MetricMaking, 'name' | 'columns'>;
  /** The metric that is changed, instead of one more being made. */
  change?: { id: number; expectedRevision: string };
  onClose: () => void;
  onMade: (metric: ListedMetric) => void;
  /** Shows a metric that is already there, in the place of making the proposed one. */
  onShow?: (metric: ListedMetric) => void;
};

/** A saved metric on one table of a company database: pick the source, a table its account can read, and a column. */
const CompanyMetricForm = ({ scope, given, change, onClose, onMade, onShow }: Props) => {
  const { t } = useTranslation();
  const proposal = given?.proposal;
  const file = given?.columns;
  const [sourceId, setSourceId] = useState(proposal?.sourceId ?? 0);
  /** The place in the list of tables; null for the proposed table, which the list may not have. */
  const [place, setPlace] = useState<string | null>(proposal ? null : '');
  const [aggregation, setAggregation] = useState<CompanyMetric['aggregation']>(proposal?.aggregation ?? 'SUM');
  const [column, setColumn] = useState(proposal?.column ?? '');
  const [label, setLabel] = useState(proposal?.label ?? '');
  const [unit, setUnit] = useState(proposal?.unit ?? '');
  const [decimalPlaces, setDecimalPlaces] = useState(proposal?.decimalPlaces ?? 0);

  const sources = useQuery({
    ...once,
    queryKey: ['company-metric', scope, 'sources'],
    queryFn: ({ signal }) => companySources(signal),
    enabled: !given,
  });
  const tables = useQuery({
    ...once,
    queryKey: ['company-metric', scope, sourceId, 'tables'],
    queryFn: ({ signal }) => companyTables(sourceId, signal),
    enabled: !!sourceId && !file,
  });
  const proposed = tables.data?.findIndex(
    ({ schemaName, tableName }) => schemaName === proposal?.schemaName && tableName === proposal?.tableName,
  );
  const at = place === null ? proposed ?? -1 : place === '' ? -1 : Number(place);
  const table = tables.data?.[at];
  const columns = useQuery({
    ...once,
    queryKey: ['company-metric', scope, sourceId, table],
    queryFn: ({ signal }) => companyColumns(sourceId, table as CompanyTable, signal),
    enabled: !!table,
  });
  const known: MetricMaking['columns'] = file ?? columns.data?.columns ?? null;
  const numbers = known?.filter(({ numeric, nonAdditive }) => numeric && !nonAdditive) ?? [];
  const create = useMutation({
    mutationFn: (metric: CompanyMetric) => saveCompanyMetric(metric, change),
    onSuccess: onMade,
  });
  const saved = useQuery({
    ...once,
    queryKey: ['company-metric', scope, sourceId, 'saved'],
    queryFn: ({ signal }) => savedMetrics(sourceId, signal),
    enabled: !!onShow,
  });

  const unread = [sources, tables, columns, saved].find(({ isError }) => isError);
  const error = unread?.error ?? create.error;
  const counts = aggregation === 'COUNT';
  const chosen = numbers.find(({ name }) => name === column);
  const calculated = !!known && (counts || !!chosen);
  const ready = calculated && !!label.trim() && !create.isPending;
  const same = calculated
    ? saved.data?.find(
        ({ definition }) =>
          definition.aggregation === aggregation &&
          // Another condition counts other rows.
          JSON.stringify(definition.where) === JSON.stringify(proposal?.where) &&
          (counts || definition.column === column) &&
          definition.schemaName === table?.schemaName &&
          (!table || definition.tableName === table.tableName),
      )
    : undefined;
  // Nothing takes the place of a proposed table or column that is not there: the person picks one.
  const missing = !!proposal && ((place === null && proposed === -1) || (!!known && !counts && !!column && !calculated));

  return (
    <form
      className="flex min-w-0 flex-col gap-4"
      onSubmit={event => {
        event.preventDefault();
        if (!ready) return;
        create.mutate({
          sourceId,
          ...table,
          label: label.trim(),
          aggregation,
          ...(counts ? {} : { column }),
          ...(proposal?.where && { where: proposal.where }),
          unit: unit.trim(),
          decimalPlaces,
        });
      }}
    >
      <p className="text-sm text-muted-foreground">
        {t(change ? 'metric.change.hint' : given ? 'metric.proposal.hint' : 'metric.company.hint')}
      </p>
      <TextField
        select
        required
        label={t(file ? 'metric.proposal.file' : 'metric.company.source')}
        disabled={!!given}
        helperText={sources.data?.length === 0 ? t('metric.company.noSource') : undefined}
        value={sourceId || ''}
        onChange={event => {
          setSourceId(Number(event.target.value));
          setPlace('');
          setColumn('');
        }}
      >
        <option value="">{t('metric.company.choose')}</option>
        {(given ? [{ id: sourceId, name: given.name }] : sources.data)?.map(({ id, name }) => (
          <option key={id} value={id}>
            {name}
          </option>
        ))}
      </TextField>
      {file && change && (
        <Link className="self-start text-sm underline" to={fileReplacementPath(sourceId)}>
          {t('data.replaceFile')}
        </Link>
      )}
      {!file && (
        <TextField
          select
          required
          label={t('metric.company.table')}
          helperText={t(`metric.company.${tables.data?.length === 0 ? 'noTable' : 'tableHint'}`)}
          disabled={!tables.data?.length}
          value={at < 0 ? '' : at}
          onChange={event => {
            setPlace(event.target.value);
            setColumn('');
          }}
        >
          <option value="">{t('metric.company.choose')}</option>
          {tables.data?.map(({ schemaName, tableName }, index) => (
            <option key={JSON.stringify([schemaName, tableName])} value={index}>
              {schemaName}.{tableName}
            </option>
          ))}
        </TextField>
      )}
      <div className="flex flex-col gap-4 sm:flex-row">
        <TextField
          select
          className="sm:w-[180px] sm:flex-none"
          label={t('metric.company.aggregation')}
          value={aggregation}
          onChange={event => setAggregation(event.target.value as CompanyMetric['aggregation'])}
        >
          {CALCULATIONS.map(name => (
            <option key={name} value={name}>
              {t(`metric.company.${name}`)}
            </option>
          ))}
        </TextField>
        {!counts && (
          <TextField
            select
            required
            className="flex-1"
            label={t('metric.company.column')}
            helperText={known && !numbers.length ? t('metric.company.noColumn') : undefined}
            disabled={!numbers.length}
            value={calculated ? column : ''}
            onChange={event => setColumn(event.target.value)}
          >
            <option value="">{t('metric.company.choose')}</option>
            {numbers.map(({ name, label: given }) => (
              <option key={name} value={name}>
                {given ?? name}
              </option>
            ))}
          </TextField>
        )}
      </div>
      <TextField
        required
        label={t('metric.form.name')}
        maxLength={100}
        value={label}
        onChange={event => setLabel(event.target.value)}
      />
      <div className="flex flex-col gap-4 sm:flex-row">
        <TextField
          className="flex-1"
          label={t('metric.company.unit')}
          maxLength={12}
          value={unit}
          onChange={event => setUnit(event.target.value)}
        />
        <TextField
          select
          className="flex-1"
          label={t('metric.company.decimals')}
          value={decimalPlaces}
          onChange={event => setDecimalPlaces(Number(event.target.value))}
        >
          {[0, 1, 2, 3, 4, 5, 6].map(places => (
            <option key={places} value={places}>
              {places}
            </option>
          ))}
        </TextField>
      </div>
      {change && table && at !== proposed && <Notice severity="warning">{t('metric.change.otherTable')}</Notice>}
      {missing && <Notice severity="warning">{t(change ? 'metric.change.missing' : 'metric.proposal.missing')}</Notice>}
      {given && calculated && (
        <p className="text-sm break-words">
          {t(change ? 'metric.change.willBe' : 'metric.proposal.willMake', {
            source: given.name,
            calculation: withCondition(
              calculationOf(t, { ...table, aggregation, column, columnLabel: chosen?.label }),
              given.condition,
            ),
          })}
        </p>
      )}
      {change && given?.condition && (
        <p className="text-sm break-words text-muted-foreground">
          {t('metric.change.condition', { condition: given.condition })}
        </p>
      )}
      {same && (
        <Notice severity="warning">
          {t('metric.proposal.same', { name: same.label })}{' '}
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => onShow?.({ id: same.id, name: same.label, definition: JSON.stringify(same.definition) })}
          >
            {t('metric.proposal.show')}
          </Button>
        </Notice>
      )}
      <p role="status" className="text-sm text-muted-foreground">
        {(tables.isFetching || columns.isFetching || create.isPending) &&
          t(!file ? 'metric.company.reading' : change ? 'metric.change.saving' : 'metric.proposal.saving')}
      </p>
      {error && (
        <Notice severity="error">
          {metricFailure(
            t,
            error,
            !file ? 'metric.company.failed' : change ? 'metric.change.failed' : 'metric.form.createFailed',
          )}{' '}
          {unread && (
            <Button type="button" size="sm" variant="outline" onClick={() => void unread.refetch()}>
              {t('metric.company.retry')}
            </Button>
          )}
        </Notice>
      )}
      <DialogFooter className="gap-2">
        <Button type="button" variant="ghost" onClick={onClose}>
          {t('metric.form.cancel')}
        </Button>
        <Button type="submit" disabled={!ready}>
          {t(change ? 'metric.change.save' : 'metric.form.create')}
        </Button>
      </DialogFooter>
    </form>
  );
};

export default CompanyMetricForm;
