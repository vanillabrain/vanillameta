import React from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';

import { ListedMetric, metricChangeImpact, metricFailure } from '@/api/companyMetricService';
import { metricCondition } from '@/api/metricCondition';
import { metricMaking } from '@/api/metricProposal';
import { Button } from '@/components/ui/button';
import { DialogFooter } from '@/components/ui/dialog';
import { Notice } from '@/components/ui/notice';
import CompanyMetricForm from './CompanyMetricForm';
import MetricArtifacts from './MetricArtifacts';

type Props = {
  metric: { id: number; databaseId: number };
  scope: string | null;
  onClose: () => void;
  onMade: (metric: ListedMetric) => void;
};

/** What a new calculation of a metric reaches, and under it the form that made the metric. */
const ChangeMetric = ({ metric, scope, onClose, onMade }: Props) => {
  const { t } = useTranslation();
  const asked = useQuery({
    retry: false,
    refetchOnWindowFocus: false,
    gcTime: 0,
    queryKey: ['metric-change', scope, metric.id],
    queryFn: async ({ signal }) => {
      const [impact, making] = await Promise.all([
        metricChangeImpact(metric.id, signal),
        metricMaking(metric.databaseId, signal),
      ]);
      return { impact, making };
    },
  });
  if (!asked.data)
    return (
      <div className="flex min-w-0 flex-col gap-4 text-sm">
        {asked.isPending && <p role="status">{t('metric.change.checking')}</p>}
        {asked.isError && !asked.isFetching && (
          <Notice severity="error">
            {metricFailure(t, asked.error, 'metric.change.unknown')}{' '}
            <Button type="button" size="sm" variant="outline" onClick={() => void asked.refetch()}>
              {t('metric.company.retry')}
            </Button>
          </Notice>
        )}
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose}>
            {t('metric.form.cancel')}
          </Button>
        </DialogFooter>
      </div>
    );

  const { impact, making } = asked.data;
  const { definition, artifacts, dependencies, formulas, weekReports, revision } = impact;
  const count = Object.fromEntries(dependencies.map(entry => [entry.kind, entry.count]));
  const { schemaName, tableName, label, aggregation, column, unit, decimalPlaces } = definition;
  const lines = [
    count.dashboardDefinitions + count.studioDocuments > 0 && t('metric.change.dashboards'),
    formulas > 0 && t('metric.change.formulas', { count: formulas }),
    count.exploreViews > 0 && t('metric.change.exploreViews', { count: count.exploreViews }),
    count.exportJobs > 0 && t('metric.change.exportJobs', { count: count.exportJobs }),
    weekReports > 0 && t('metric.change.weekReports', { count: weekReports }),
  ].filter(Boolean);
  const isUsed = lines.length + artifacts.reading.count + artifacts.unclear.count > 0;
  return (
    <>
      <section
        aria-label={t('metric.change.impact')}
        className="flex min-w-0 flex-col gap-2 rounded-lg border border-border p-3 text-sm"
      >
        <h3 className="font-semibold">{t('metric.change.impact')}</h3>
        <MetricArtifacts artifacts={artifacts} effect={t('metric.change.follow')} />
        {lines.map(line => (
          <p key={String(line)}>{line}</p>
        ))}
        {!isUsed && <p>{t('metric.change.unused')}</p>}
      </section>
      <CompanyMetricForm
        scope={scope}
        change={{ id: metric.id, expectedRevision: revision }}
        given={{
          name: making.name,
          columns: making.columns,
          condition: metricCondition(definition, name => making.columns?.find(one => one.name === name)?.label),
          proposal: {
            sourceId: metric.databaseId,
            ...(schemaName && { schemaName, tableName }),
            label,
            aggregation,
            // Counted rows are stored as the column *.
            column: aggregation === 'COUNT' ? undefined : column,
            unit: unit ?? '',
            decimalPlaces: decimalPlaces ?? 0,
          },
        }}
        onClose={onClose}
        onMade={onMade}
      />
    </>
  );
};

export default ChangeMetric;
