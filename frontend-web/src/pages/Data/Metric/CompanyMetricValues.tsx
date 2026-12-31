import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';

import { CompanyTable, ListedMetric, companyColumns } from '@/api/companyMetricService';
import { metricMaking } from '@/api/metricProposal';
import { commentFailure } from '@/components/comments/commentModel';
import { Button } from '@/components/ui/button';
import { Notice } from '@/components/ui/notice';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { TextField } from '@/components/ui/text-field';
import { isNotNumber, valuesOf } from '@/pages/AiArtifacts/artifactMetrics';

const PERIODS = ['day', 'week', 'month', 'quarter', 'year'];
const once = { retry: false, refetchOnWindowFocus: false, gcTime: 0 } as const;

/** The table of a metric on a company database, and null for every other metric. */
export function companyTable(metric: ListedMetric): (CompanyTable & { sourceId: number }) | null {
  const definition = metric.definition ? JSON.parse(metric.definition) : null;
  return typeof definition?.schemaName === 'string' ? definition : null;
}

/** The value of a saved metric, and how to use it. Reads what a page or a sheet reads: the same route, with the rights of whoever looks. */
const CompanyMetricValues = ({ metric, scope }: { metric: ListedMetric; scope: string | null }) => {
  const { t } = useTranslation();
  const [by, setBy] = useState('');
  const [per, setPer] = useState('week');
  const table = companyTable(metric);
  const columns = useQuery({
    ...once,
    queryKey: ['company-metric', scope, metric.id, 'columns'],
    queryFn: async ({ signal }) => {
      const { sourceId } = JSON.parse(metric.definition ?? '{}');
      if (!table) return (await metricMaking(sourceId, signal)).columns ?? [];
      const { schemaName, tableName } = table;
      const { columns } = await companyColumns(sourceId, { schemaName, tableName }, signal);
      return columns.map(column => ({ ...column, label: undefined }));
    },
  });
  const dated = !!columns.data?.find(({ name }) => name === by)?.temporal;
  const question = { id: metric.id, ...(by && { by }), ...(dated && { per }) };
  const values = useQuery({
    ...once,
    queryKey: ['company-metric', scope, 'values', question],
    queryFn: () => valuesOf(question),
  });
  const failed = [values, columns].find(({ isError }) => isError);
  const first = values.data?.rows.find(({ name }) => typeof name === 'string')?.name;
  const cell = [by, ...(first ? [first, ...(dated ? [per] : [])] : [])].map(text => `"${text.replace(/"/g, '""')}"`);
  const sheet = by && first ? `=METRIC(${metric.id}, ${cell.join(', ')})` : `=METRIC(${metric.id})`;
  const group = by && `, { by: ${JSON.stringify(by)}${dated ? `, per: "${per}"` : ''} }`;
  const { rows, unit, decimalPlaces, complete, timeZone, timeZoneSet } = values.data ?? { rows: [], complete: true };
  const shown = (value: number | string | null) => {
    if (value === null) return t('metric.company.none');
    if (isNotNumber(value)) return t('metric.company.notNumber', { value });
    // Text already is every digit, and a number would lose some of them.
    const digits =
      typeof value === 'string'
        ? value
        : value.toLocaleString(undefined, {
            minimumFractionDigits: decimalPlaces,
            maximumFractionDigits: decimalPlaces,
          });
    return unit ? `${digits} ${unit}` : digits;
  };

  return (
    <section aria-label={t('metric.evalResult', { name: metric.name })} className="flex min-w-0 flex-col gap-4">
      <h2 className="text-sm font-semibold [overflow-wrap:anywhere]">{t('metric.evalResult', { name: metric.name })}</h2>
      <div className="flex flex-col gap-4 sm:flex-row">
        <TextField
          select
          className="sm:w-[240px]"
          label={t('metric.company.by')}
          disabled={!columns.data}
          value={by}
          onChange={event => setBy(event.target.value)}
        >
          <option value="">{t('metric.company.whole')}</option>
          {columns.data?.map(({ name, label }) => (
            <option key={name} value={name}>
              {label ?? name}
            </option>
          ))}
        </TextField>
        {dated && (
          <TextField
            select
            className="sm:w-[240px]"
            label={t('metric.company.per')}
            value={per}
            onChange={event => setPer(event.target.value)}
          >
            {PERIODS.map(period => (
              <option key={period} value={period}>
                {t(`metric.company.${period}`)}
              </option>
            ))}
          </TextField>
        )}
      </div>
      <p role="status" className="text-sm text-muted-foreground">
        {values.isFetching && t(table ? 'metric.company.reading' : 'metric.reading')}
      </p>
      {failed && !failed.isFetching && (
        <Notice severity="error">
          {commentFailure(failed.error).detail || t(table ? 'metric.company.failed' : 'metric.readFailed')}{' '}
          <Button size="sm" variant="outline" onClick={() => void failed.refetch()}>
            {t('metric.company.retry')}
          </Button>
        </Notice>
      )}
      {values.data && !values.isError && (
        <div className="max-h-[400px] overflow-auto" role="region" tabIndex={0} aria-label={metric.name}>
          <Table>
            <TableHeader>
              <TableRow>
                {by && <TableHead>{t('metric.company.name')}</TableHead>}
                <TableHead className="text-right">{t('metric.company.value')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map(({ name, value }) => (
                <TableRow key={JSON.stringify(name ?? null)}>
                  {by && <TableCell>{name ?? t('metric.company.none')}</TableCell>}
                  <TableCell className="text-right tabular-nums">{shown(value)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {!rows.length && <p className="p-2 text-sm text-muted-foreground">{t('metric.noResult')}</p>}
        </div>
      )}
      <div className="flex flex-col gap-1 text-sm text-muted-foreground">
        {!complete && <p>{t('metric.company.cut')}</p>}
        {timeZone && !values.isError && (
          <p>{t(timeZoneSet ? 'metric.company.zone' : 'metric.company.zoneUnset', { zone: timeZone })}</p>
        )}
        <p className="[overflow-wrap:anywhere]">
          {t('metric.use', { id: metric.id, sheet, page: `vanillameta.metric(${metric.id}${group})` })}
        </p>
      </div>
    </section>
  );
};

export default CompanyMetricValues;
