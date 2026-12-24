import React from 'react';
import { useTranslation } from 'react-i18next';
import ReactECharts from 'echarts-for-react';
import { z } from 'zod';
import { AiArtifactDetail } from '@/api/aiArtifactService';
import ChartErrorBoundary from '@/components/ErrorBoundary/ChartErrorBoundary';
import { CHART_TYPES } from './artifactDraft';
import ArtifactMarkdown from './ArtifactMarkdown';

const htmlSchema = z.object({ html: z.string() });
const documentSchema = z.object({ markdown: z.string() });
const sheetSchema = z.object({
  columns: z.array(z.string()),
  rows: z.array(z.array(z.union([z.string(), z.number(), z.boolean(), z.null()]))),
});
const chartSchema = z.object({
  chartType: z.enum(CHART_TYPES),
  labels: z.array(z.string()),
  series: z.array(z.object({ name: z.string(), data: z.array(z.number()) })),
});

// Scripts run inline. The frame never gets allow-same-origin, so it cannot read the app or its storage.
// allow-forms lets a form's submit handler run; form-action 'none' stops the browser from sending the form.
const HTML_POLICY =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; form-action 'none'";

/**
 * The HTML may be a teammate's, so the policy travels inside the document. Only plain HTML whitespace and
 * a doctype may come before it: anything else could start the body, where a policy meta is ignored.
 */
function withPolicy(html: string) {
  const doctype = /^[\t\n\f\r ]*<!doctype[\t\n\f\r ][^>]*>/i.exec(html)?.[0] ?? '';
  return `${doctype}<meta http-equiv="Content-Security-Policy" content="${HTML_POLICY}">${html.slice(doctype.length)}`;
}

function HtmlBody({ content }: { content: Record<string, unknown> }) {
  const { html } = htmlSchema.parse(content);
  return (
    <iframe
      title="artifact"
      sandbox="allow-scripts allow-forms"
      referrerPolicy="no-referrer"
      {...({
        csp: HTML_POLICY,
      } as unknown as React.IframeHTMLAttributes<HTMLIFrameElement>)}
      srcDoc={withPolicy(html)}
      className="min-h-[480px] w-full rounded-xl border border-border bg-white"
    />
  );
}

function DocumentBody({ content }: { content: Record<string, unknown> }) {
  const { markdown } = documentSchema.parse(content);
  return (
    <article className="min-w-0 rounded-xl border border-border bg-card p-6">
      <ArtifactMarkdown markdown={markdown} />
    </article>
  );
}

function SheetBody({ content }: { content: Record<string, unknown> }) {
  const { columns, rows } = sheetSchema.parse(content);
  return (
    <div className="overflow-x-auto rounded-xl border border-border bg-card">
      <table className="w-full border-collapse text-sm">
        <thead>
          <tr>
            {columns.map((column, columnIndex) => (
              <th key={columnIndex} className="border-b border-border px-4 py-2 text-left font-semibold">
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, rowIndex) => (
            <tr key={rowIndex}>
              {columns.map((_, columnIndex) => (
                <td key={columnIndex} className="border-b border-border px-4 py-2">
                  {row[columnIndex] === null ? '' : String(row[columnIndex])}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function chartOption({ chartType, labels, series }: z.infer<typeof chartSchema>) {
  if (chartType === 'pie')
    return {
      tooltip: { trigger: 'item', formatter: '{b}: {c} ({d}%)' },
      legend: { type: 'scroll', data: labels },
      series: [
        {
          name: series[0].name,
          type: 'pie',
          radius: '65%',
          top: 40,
          label: { formatter: '{b} {d}%' },
          data: labels.map((name, index) => ({ name, value: series[0].data[index] })),
        },
      ],
    };
  return {
    tooltip: { trigger: 'axis' },
    legend: { data: series.map(item => item.name) },
    xAxis: { type: 'category', data: labels },
    yAxis: { type: 'value' },
    series: series.map(item => ({
      name: item.name,
      type: chartType === 'area' ? 'line' : chartType,
      data: item.data,
      ...(chartType === 'bar' ? { label: { show: true, position: 'top' } } : {}),
      ...(chartType === 'area' ? { areaStyle: { opacity: 0.3 } } : {}),
    })),
  };
}

function ChartBody({ content }: { content: Record<string, unknown> }) {
  const { t } = useTranslation();
  const chart = chartSchema.parse(content);
  const { labels, series } = chart;
  return (
    <div className="rounded-xl border border-border bg-card p-4">
      <ReactECharts option={chartOption(chart)} style={{ height: 420 }} notMerge={true} />
      <div className="mt-4 overflow-x-auto">
        <table className="w-full border-collapse text-sm" aria-label={t('aiArtifact.chartValues')}>
          <caption className="pb-2 text-left font-medium">{t('aiArtifact.chartValues')}</caption>
          <thead>
            <tr>
              <th scope="col" className="border-b border-border px-4 py-2 text-left font-semibold">
                {t('aiArtifact.category')}
              </th>
              {series.map((item, seriesIndex) => (
                <th
                  key={item.name + '-' + seriesIndex}
                  scope="col"
                  className="border-b border-border px-4 py-2 text-left font-semibold"
                >
                  {item.name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {labels.map((label, rowIndex) => (
              <tr key={`${label}-${rowIndex}`}>
                <th scope="row" className="border-b border-border px-4 py-2 text-left font-normal">
                  {label}
                </th>
                {series.map((item, seriesIndex) => (
                  <td key={item.name + '-' + seriesIndex} className="border-b border-border px-4 py-2">
                    {String(item.data[rowIndex] ?? '')}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function Content({ artifact }: { artifact: Pick<AiArtifactDetail, 'kind' | 'content'> }) {
  if (artifact.kind === 'html') return <HtmlBody content={artifact.content} />;
  if (artifact.kind === 'document') return <DocumentBody content={artifact.content} />;
  if (artifact.kind === 'sheet') return <SheetBody content={artifact.content} />;
  return <ChartBody content={artifact.content} />;
}

/** Content that cannot be drawn (quotes nested a thousand deep, say) must not take the page and its buttons down. */
export default function ArtifactBody({ artifact }: { artifact: Pick<AiArtifactDetail, 'kind' | 'content'> }) {
  const { t } = useTranslation();
  const source = artifact.content.markdown;
  return (
    <ChartErrorBoundary
      resetKey={artifact.content}
      fallback={
        <div className="flex min-w-0 flex-col gap-3 rounded-xl border border-border bg-card p-6">
          <p role="alert">{t('aiArtifact.cannotDraw')}</p>
          {typeof source === 'string' && <pre className="whitespace-pre-wrap break-words text-sm">{source}</pre>}
        </div>
      }
    >
      <Content artifact={artifact} />
    </ChartErrorBoundary>
  );
}
