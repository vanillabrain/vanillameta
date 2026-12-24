import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import ReactECharts from 'echarts-for-react';
import { z } from 'zod';
import { AiArtifactDetail } from '@/api/aiArtifactService';
import ChartErrorBoundary from '@/components/ErrorBoundary/ChartErrorBoundary';
import { cn } from '@/lib/utils';
import { amount, chartOption, chartSchema } from './chartOption';
import ArtifactMarkdown from './ArtifactMarkdown';

const htmlSchema = z.object({ html: z.string() });
const documentSchema = z.object({ markdown: z.string() });
const sheetSchema = z.object({
  columns: z.array(z.string()),
  rows: z.array(z.array(z.union([z.string(), z.number(), z.boolean(), z.null()]))),
});

// Scripts run inline. The frame never gets allow-same-origin, so it cannot read the app or its storage.
// allow-forms lets a form's submit handler run; form-action 'none' stops the browser from sending the form.
const HTML_POLICY =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; form-action 'none'";

/**
 * The HTML may be a teammate's, so the policy travels inside the document. Only plain HTML whitespace and
 * a doctype may come before it: anything else could start the body, where a policy meta is ignored.
 * Without the base, a link to a section (#id) resolves to the app's URL, and following it replaces the page.
 */
function withPolicy(html: string) {
  const doctype = /^[\t\n\f\r ]*<!doctype[\t\n\f\r ][^>]*>/i.exec(html)?.[0] ?? '';
  const head = `<meta http-equiv="Content-Security-Policy" content="${HTML_POLICY}"><base href="about:srcdoc">`;
  return `${doctype}${head}${html.slice(doctype.length)}`;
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
      className="h-[var(--artifact-height)] w-full rounded-xl border border-border bg-white"
    />
  );
}

function DocumentBody({ content }: { content: Record<string, unknown> }) {
  const { markdown } = documentSchema.parse(content);
  return (
    <article className="@container mx-auto w-full max-w-[840px] min-w-0 rounded-xl border border-border bg-card">
      <div className="px-5 py-6 @xl:px-14 @xl:py-12">
        <ArtifactMarkdown markdown={markdown} />
      </div>
    </article>
  );
}

const table = {
  frame:
    'outline-none focus-visible:ring-3 focus-visible:ring-ring/50 max-h-[var(--artifact-height)] overflow-auto rounded-xl border border-border bg-card',
  head: 'sticky top-0 border-b border-border bg-muted px-4 py-2.5 text-left font-semibold whitespace-nowrap',
  cell: 'border-b border-border px-4 py-2.5 align-top group-last:border-b-0',
  number: 'text-right tabular-nums whitespace-nowrap',
};

function SheetBody({ content }: { content: Record<string, unknown> }) {
  const { t } = useTranslation();
  const { columns, rows } = sheetSchema.parse(content);
  // Numbers line up on the right only when the whole column is numbers.
  const numeric = columns.map((_, column) => {
    const values = rows.map(row => row[column]).filter(value => value !== null);
    return values.length > 0 && values.every(value => typeof value === 'number');
  });
  return (
    <div className={table.frame} role="region" tabIndex={0} aria-label={t('aiArtifact.new.sheet')}>
      <table className="w-full border-separate border-spacing-0 text-sm">
        <thead>
          <tr>
            {columns.map((column, columnIndex) => (
              <th key={columnIndex} className={cn(table.head, numeric[columnIndex] && 'text-right')}>
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, rowIndex) => (
            <tr key={rowIndex} className="group hover:bg-muted/60">
              {columns.map((_, columnIndex) => (
                <td
                  key={columnIndex}
                  className={cn(
                    table.cell,
                    numeric[columnIndex] ? table.number : 'max-w-md break-words whitespace-pre-wrap',
                  )}
                >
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

function ChartBody({ content }: { content: Record<string, unknown> }) {
  const { t } = useTranslation();
  // The same option object for the same content: a new one makes ECharts start over and forget the legend.
  const { labels, series, option } = useMemo(() => {
    const chart = chartSchema.parse(content);
    return { ...chart, option: chartOption(chart) };
  }, [content]);
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="overflow-hidden rounded-xl border border-border bg-card p-3 sm:p-5">
        <ReactECharts option={option} style={{ height: 'clamp(300px, 52dvh, 520px)' }} notMerge={true} />
      </div>
      <div className={table.frame} role="region" tabIndex={0} aria-label={t('aiArtifact.chartValues')}>
        <table className="w-full border-separate border-spacing-0 text-sm" aria-label={t('aiArtifact.chartValues')}>
          <thead>
            <tr>
              <th scope="col" className={table.head}>
                {t('aiArtifact.category')}
              </th>
              {series.map((item, seriesIndex) => (
                <th key={item.name + '-' + seriesIndex} scope="col" className={cn(table.head, 'text-right')}>
                  {item.name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {labels.map((label, rowIndex) => (
              <tr key={`${label}-${rowIndex}`} className="group hover:bg-muted/60">
                <th scope="row" className={cn(table.cell, 'text-left font-normal break-words')}>
                  {label}
                </th>
                {series.map((item, seriesIndex) => (
                  <td key={item.name + '-' + seriesIndex} className={cn(table.cell, table.number)}>
                    {amount(item.data[rowIndex])}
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
