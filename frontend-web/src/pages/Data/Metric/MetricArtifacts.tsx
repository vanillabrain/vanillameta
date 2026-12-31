import React from 'react';
import { useTranslation } from 'react-i18next';

import type { MetricArtifactsFound } from '@/api/metricDeletionService';

type Props = { artifacts: MetricArtifactsFound; /** What happens to those that read the metric. */ effect: string };

/** The pages and sheets that read a metric: by name where this person may open them, and as a number otherwise. */
const MetricArtifacts = ({ artifacts, effect }: Props) => {
  const { t } = useTranslation();
  return (
    <>
      {(['reading', 'unclear'] as const).map(kind => {
        const { count, open } = artifacts[kind];
        if (!count) return null;
        const hidden = count - open.length;
        return (
          <div key={kind} className="min-w-0 space-y-1 text-sm">
            <p>
              {t(`metric.artifacts.${kind}`, { count })} {kind === 'reading' && effect}
            </p>
            {open.length > 0 && (
              <ul className="max-h-40 list-disc overflow-y-auto pl-5">
                {open.map(({ id, title }) => (
                  <li key={id} className="[overflow-wrap:anywhere]">
                    <a className="underline" href={`/ai-artifacts/${id}`} target="_blank" rel="noreferrer">
                      {title}
                    </a>
                  </li>
                ))}
              </ul>
            )}
            {hidden > 0 && <p className="text-muted-foreground">{t('metric.artifacts.hidden', { count: hidden })}</p>}
          </div>
        );
      })}
    </>
  );
};

export default MetricArtifacts;
