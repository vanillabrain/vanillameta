import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';

import type { ListedMetric } from '@/api/companyMetricService';
import { metricCondition } from '@/api/metricCondition';
import { MetricProposal, calculationOf, metricMaking } from '@/api/metricProposal';
import { commentFailure } from '@/components/comments/commentModel';
import { Button } from '@/components/ui/button';
import { DialogFooter } from '@/components/ui/dialog';
import { Notice } from '@/components/ui/notice';
import { TextField } from '@/components/ui/text-field';
import CompanyMetricForm from './CompanyMetricForm';

type Props = {
  proposal: MetricProposal;
  scope: string | null;
  onClose: () => void;
  onMade: (metric: ListedMetric) => void;
  onShow: (metric: ListedMetric) => void;
};

/** A metric from a link: the filled-in form for who may make it, and whom to ask for everyone else. */
const ProposedMetric = ({ proposal, scope, onClose, onMade, onShow }: Props) => {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const making = useQuery({
    retry: false,
    refetchOnWindowFocus: false,
    gcTime: 0,
    queryKey: ['metric-making', scope, proposal.sourceId],
    queryFn: ({ signal }) => metricMaking(proposal.sourceId, signal),
  });
  const { name, owner, supported, canMake, columns } = making.data ?? {};
  const labelOf = (name?: string) => columns?.find(column => column.name === name)?.label;

  if (making.data && canMake)
    return (
      <CompanyMetricForm
        scope={scope}
        given={{
          proposal,
          condition: metricCondition(proposal, labelOf),
          name: making.data.name,
          columns: making.data.columns,
        }}
        onClose={onClose}
        onMade={onMade}
        onShow={onShow}
      />
    );
  const denied = [400, 403, 404].includes(commentFailure(making.error).status ?? 0);
  return (
    <div className="flex min-w-0 flex-col gap-4 text-sm">
      {making.isPending && <p role="status">{t('metric.proposal.checking')}</p>}
      {making.isError && (
        <Notice severity="error">
          {t(denied ? 'metric.proposal.denied' : 'metric.proposal.failed')}{' '}
          {!denied && (
            <Button type="button" size="sm" variant="outline" onClick={() => void making.refetch()}>
              {t('metric.company.retry')}
            </Button>
          )}
        </Notice>
      )}
      {making.data && !supported && <Notice severity="warning">{t('metric.proposal.unsupported', { name })}</Notice>}
      {supported && (
        <>
          <div className="break-words">
            <p className="font-medium">{proposal.label}</p>
            <p className="text-muted-foreground">
              {name} · {calculationOf(t, { ...proposal, columnLabel: labelOf(proposal.column) }, labelOf)}
            </p>
          </div>
          <Notice>{owner ? t('metric.proposal.askOwner', { owner }) : t('metric.proposal.noOwner')}</Notice>
          <TextField
            readOnly
            label={t('metric.proposal.link')}
            value={window.location.href}
            onFocus={event => event.target.select()}
          />
          <p role="status">{copied && t('metric.proposal.copied')}</p>
        </>
      )}
      <DialogFooter className="gap-2">
        <Button type="button" variant="ghost" onClick={onClose}>
          {t('metric.form.cancel')}
        </Button>
        {supported && (
          <Button
            type="button"
            // Without the clipboard the link is still there to be copied by hand.
            onClick={() =>
              navigator.clipboard?.writeText(window.location.href).then(
                () => setCopied(true),
                () => undefined,
              )
            }
          >
            {t('metric.proposal.copy')}
          </Button>
        )}
      </DialogFooter>
    </div>
  );
};

export default ProposedMetric;
