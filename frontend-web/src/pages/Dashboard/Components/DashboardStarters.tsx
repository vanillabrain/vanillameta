import React, { useEffect, useState } from 'react';
import { BarChart3, Hash, LineChart } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { get } from '@/helpers/apiHelper';
import { responseData } from '../dashboardPreview';

type Starter = { key: string; chart: 'number' | 'bar' | 'line'; title: string; question: string };
type Starters = { starters: Starter[]; proposal: any };

const ICONS = { number: Hash, bar: BarChart3, line: LineChart };
const PICKED_AT_FIRST = 4;

/** The server refuses a measure or a dimension that no block uses. */
const only = (proposal: any, picked: string[]) => {
  const blocks = proposal.blocks.filter(({ key }) => picked.includes(key));
  return {
    ...proposal,
    blocks,
    measures: proposal.measures.filter(({ key }) => blocks.some(block => block.measureKey === key)),
    dimensions: proposal.dimensions.filter(({ key }) => blocks.some(block => block.dimensionKey === key)),
  };
};

type Props = { sourceId: number; disabled: boolean; onChoose: (proposal: any) => void };

/** For someone who does not know yet what to ask of their data. Key it by the source and its version. */
function DashboardStarters({ sourceId, disabled, onChoose }: Props) {
  const { t } = useTranslation();
  const [found, setFound] = useState<Starters | 'loading' | 'failed'>('loading');
  const [picked, setPicked] = useState<string[]>([]);

  useEffect(() => {
    let current = true;
    // A large file, or one that waits behind an import, takes longer than other reads.
    get('/bi/analysis-proposals/starters', { sourceId }, { timeout: 60000 })
      .then(response => {
        if (!current) return;
        const data = responseData(response);
        if (!Array.isArray(data?.starters) || !Array.isArray(data.proposal?.blocks)) throw new Error('Invalid starters');
        setFound(data);
        setPicked(data.starters.slice(0, PICKED_AT_FIRST).map(({ key }) => key));
      })
      .catch(() => current && setFound('failed'));
    return () => {
      current = false;
    };
  }, [sourceId]);

  if (found === 'loading' || found === 'failed')
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {found === 'loading'
          ? t('ai.startersLoading', { defaultValue: 'Looking through the data…' })
          : t('ai.startersFailed', { defaultValue: 'Could not load suggestions. Describe what you want below.' })}
      </p>
    );
  if (!found.starters.length) return null;
  return (
    <section aria-labelledby="dashboard-starters" className="flex flex-col gap-3">
      <div>
        <h3 id="dashboard-starters" className="text-sm font-semibold">
          {t('ai.startersTitle', { defaultValue: 'What this data can show' })}
        </h3>
        <p className="text-xs text-muted-foreground">
          {t('ai.startersHelp', {
            defaultValue:
              'Pick what you want to know and see it with your real numbers. No AI is used, so it costs nothing.',
          })}
        </p>
      </div>
      <ul className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,24rem),1fr))] gap-2">
        {found.starters.map(({ key, chart, question }) => {
          const Icon = ICONS[chart];
          return (
            <li key={key}>
              <label className="flex h-full min-h-11 cursor-pointer items-center gap-3 rounded-lg border border-border px-3 py-2 text-sm hover:bg-muted/50 has-[[data-state=checked]]:border-primary has-[[data-state=checked]]:bg-primary/5">
                <Checkbox
                  checked={picked.includes(key)}
                  disabled={disabled}
                  onCheckedChange={checked =>
                    setPicked(now => (checked === true ? [...now, key] : now.filter(item => item !== key)))
                  }
                />
                <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{question}</span>
                <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              </label>
            </li>
          );
        })}
      </ul>
      <Button
        className="self-stretch sm:self-start"
        disabled={disabled || !picked.length}
        onClick={() => onChoose(only(found.proposal, picked))}
      >
        {t('ai.startersRun', { count: picked.length, defaultValue: 'Preview the {{count}} I picked' })}
      </Button>
      <p className="mt-2 border-t border-border pt-4 text-sm font-semibold">
        {t('ai.startersOwn', { defaultValue: 'Not here? Describe it to the AI' })}
      </p>
    </section>
  );
}

export default DashboardStarters;
