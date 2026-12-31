import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQuery } from '@tanstack/react-query';

import {
  CompanyMetric,
  CompanyTable,
  ListedMetric,
  companyColumns,
  companySources,
  companyTables,
  createCompanyMetric,
} from '@/api/companyMetricService';
import { commentFailure } from '@/components/comments/commentModel';
import { Button } from '@/components/ui/button';
import { DialogFooter } from '@/components/ui/dialog';
import { Notice } from '@/components/ui/notice';
import { TextField } from '@/components/ui/text-field';

const CALCULATIONS: CompanyMetric['aggregation'][] = ['SUM', 'COUNT', 'AVG'];
const once = { retry: false, refetchOnWindowFocus: false, gcTime: 0 } as const;

type Props = {
  scope: string | null;
  onClose: () => void;
  onMade: (metric: ListedMetric) => void;
};

/** A saved metric on one table of a company database: pick the source, a table its account can read, and a column. */
const CompanyMetricForm = ({ scope, onClose, onMade }: Props) => {
  const { t } = useTranslation();
  const [sourceId, setSourceId] = useState(0);
  const [place, setPlace] = useState('');
  const [aggregation, setAggregation] = useState<CompanyMetric['aggregation']>('SUM');
  const [column, setColumn] = useState('');
  const [label, setLabel] = useState('');
  const [unit, setUnit] = useState('');
  const [decimalPlaces, setDecimalPlaces] = useState(0);

  const sources = useQuery({
    ...once,
    queryKey: ['company-metric', scope, 'sources'],
    queryFn: ({ signal }) => companySources(signal),
  });
  const tables = useQuery({
    ...once,
    queryKey: ['company-metric', scope, sourceId, 'tables'],
    queryFn: ({ signal }) => companyTables(sourceId, signal),
    enabled: !!sourceId,
  });
  const table = place === '' ? undefined : tables.data?.[Number(place)];
  const columns = useQuery({
    ...once,
    queryKey: ['company-metric', scope, sourceId, table],
    queryFn: ({ signal }) => companyColumns(sourceId, table as CompanyTable, signal),
    enabled: !!table,
  });
  const numbers = columns.data?.columns.filter(({ numeric }) => numeric) ?? [];
  const create = useMutation({ mutationFn: createCompanyMetric, onSuccess: onMade });

  const unread = [sources, tables, columns].find(({ isError }) => isError);
  const error = unread?.error ?? create.error;
  const counts = aggregation === 'COUNT';
  const ready = !!table && !!columns.data && !!label.trim() && (counts || !!column) && !create.isPending;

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
          unit: unit.trim(),
          decimalPlaces,
        });
      }}
    >
      <p className="text-sm text-muted-foreground">{t('metric.company.hint')}</p>
      <TextField
        select
        required
        label={t('metric.company.source')}
        helperText={sources.data?.length === 0 ? t('metric.company.noSource') : undefined}
        value={sourceId || ''}
        onChange={event => {
          setSourceId(Number(event.target.value));
          setPlace('');
          setColumn('');
        }}
      >
        <option value="">{t('metric.company.choose')}</option>
        {sources.data?.map(({ id, name }) => (
          <option key={id} value={id}>
            {name}
          </option>
        ))}
      </TextField>
      <TextField
        select
        required
        label={t('metric.company.table')}
        helperText={t(`metric.company.${tables.data?.length === 0 ? 'noTable' : 'tableHint'}`)}
        disabled={!tables.data?.length}
        value={place}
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
            helperText={columns.data && !numbers.length ? t('metric.company.noColumn') : undefined}
            disabled={!numbers.length}
            value={column}
            onChange={event => setColumn(event.target.value)}
          >
            <option value="">{t('metric.company.choose')}</option>
            {numbers.map(({ name }) => (
              <option key={name} value={name}>
                {name}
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
      <p role="status" className="text-sm text-muted-foreground">
        {(tables.isFetching || columns.isFetching || create.isPending) && t('metric.company.reading')}
      </p>
      {error && (
        <Notice severity="error">
          {commentFailure(error).detail || t('metric.company.failed')}{' '}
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
          {t('metric.form.create')}
        </Button>
      </DialogFooter>
    </form>
  );
};

export default CompanyMetricForm;
