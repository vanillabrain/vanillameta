import React, { useState, useSyncExternalStore } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import ReactECharts from 'echarts-for-react';
import { z } from 'zod';
import { aiArtifactService, AiArtifactDetail } from '@/api/aiArtifactService';
import { personalLibrarySessionScope } from '@/api/personalLibraryService';
import { commentFailure } from '@/components/comments/commentModel';
import { Button } from '@/components/ui/button';
import { artifactListNavigation } from '@/helpers/artifactNavigation';
import ArtifactComments from './ArtifactComments';
import DeleteArtifact from './DeleteArtifact';
import SharePanel from './SharePanel';
import VersionHistory from './VersionHistory';

const htmlSchema = z.object({ html: z.string() });
const documentSchema = z.object({ markdown: z.string() });
const sheetSchema = z.object({
  columns: z.array(z.string()),
  rows: z.array(z.array(z.union([z.string(), z.number(), z.boolean(), z.null()]))),
});
const chartSchema = z.object({
  chartType: z.enum(['bar', 'line']),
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

function inline(text: string): React.ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((part, index) => {
    if (part.startsWith('**') && part.endsWith('**')) return <strong key={index}>{part.slice(2, -2)}</strong>;
    if (part.startsWith('`') && part.endsWith('`')) return <code key={index}>{part.slice(1, -1)}</code>;
    return <React.Fragment key={index}>{part}</React.Fragment>;
  });
}

function renderMarkdown(markdown: string) {
  const lines = markdown.split('\n');
  const blocks: React.ReactNode[] = [];
  let paragraph: string[] = [];
  let list: string[] = [];
  let ordered = false;
  const flushParagraph = () => {
    if (!paragraph.length) return;
    blocks.push(<p key={blocks.length}>{inline(paragraph.join(' '))}</p>);
    paragraph = [];
  };
  const flushList = () => {
    if (!list.length) return;
    const items = list.map((item, index) => <li key={index}>{inline(item)}</li>);
    blocks.push(ordered ? <ol key={blocks.length}>{items}</ol> : <ul key={blocks.length}>{items}</ul>);
    list = [];
  };
  for (const line of lines) {
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    const bullet = /^[-*]\s+(.*)$/.exec(line);
    const numbered = /^\d+\.\s+(.*)$/.exec(line);
    if (heading) {
      flushParagraph();
      flushList();
      const level = Math.min(heading[1].length + 1, 6) as 2 | 3 | 4 | 5 | 6;
      blocks.push(React.createElement(`h${level}`, { key: blocks.length }, inline(heading[2])));
    } else if (bullet || numbered) {
      flushParagraph();
      const nextOrdered = Boolean(numbered);
      if (list.length && ordered !== nextOrdered) flushList();
      ordered = nextOrdered;
      const item = (bullet ?? numbered) as RegExpExecArray;
      list.push(item[1]);
    } else if (!line.trim()) {
      flushParagraph();
      flushList();
    } else {
      flushList();
      paragraph.push(line.trim());
    }
  }
  flushParagraph();
  flushList();
  return blocks;
}

function DocumentBody({ content }: { content: Record<string, unknown> }) {
  const { markdown } = documentSchema.parse(content);
  return (
    <article className="prose flex max-w-none flex-col gap-3 rounded-xl border border-border bg-card p-6">
      {renderMarkdown(markdown)}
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
            {columns.map(column => (
              <th key={column} className="border-b border-border px-4 py-2 text-left font-semibold">
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, rowIndex) => (
            <tr key={rowIndex}>
              {columns.map((column, columnIndex) => (
                <td key={column} className="border-b border-border px-4 py-2">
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
  const { chartType, labels, series } = chartSchema.parse(content);
  const option = {
    tooltip: { trigger: 'axis' },
    legend: { data: series.map(item => item.name) },
    xAxis: { type: 'category', data: labels },
    yAxis: { type: 'value' },
    series: series.map(item => ({
      name: item.name,
      type: chartType,
      data: item.data,
      ...(chartType === 'bar' ? { label: { show: true, position: 'top' } } : {}),
    })),
  };
  return (
    <div className="rounded-xl border border-border bg-card p-4">
      <ReactECharts option={option} style={{ height: 420 }} notMerge={true} />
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

function Body({ artifact }: { artifact: Pick<AiArtifactDetail, 'kind' | 'content'> }) {
  if (artifact.kind === 'html') return <HtmlBody content={artifact.content} />;
  if (artifact.kind === 'document') return <DocumentBody content={artifact.content} />;
  if (artifact.kind === 'sheet') return <SheetBody content={artifact.content} />;
  return <ChartBody content={artifact.content} />;
}

/** Someone else may have signed in from another tab. */
const onOtherSignIn = (notify: () => void) => {
  window.addEventListener('storage', notify);
  window.addEventListener('focus', notify);
  return () => {
    window.removeEventListener('storage', notify);
    window.removeEventListener('focus', notify);
  };
};

export default function AiArtifactView() {
  const { t } = useTranslation();
  const { id } = useParams();
  const { listHref } = artifactListNavigation(useLocation());
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const scope = useSyncExternalStore(onOtherSignIn, personalLibrarySessionScope);
  const query = useQuery({
    queryKey: ['ai-artifact', scope, id],
    queryFn: async ({ signal }) => {
      const detail = await aiArtifactService.detail(id as string, signal);
      if (scope !== personalLibrarySessionScope()) throw new Error('Session changed');
      return detail;
    },
    enabled: !!scope && !!id,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const [earlier, setEarlier] = useState<{ key: string; revision: number } | null>(null);
  // A read that failed for a moment keeps the artifact, and a comment being typed, on screen.
  const refused = [401, 403, 404].includes(commentFailure(query.error).status ?? 0);
  const artifact = refused ? undefined : query.data;
  const key = `${scope}:${artifact?.id}`;
  // Leaving this artifact (or the session) forgets the earlier revision, so coming back shows the latest.
  if (earlier && earlier.key !== key) setEarlier(null);
  const viewing = earlier?.key === key ? earlier.revision : null;
  return (
    <main className="mx-auto flex w-full min-w-0 max-w-[1280px] flex-col gap-6 p-4 sm:p-8 lg:p-12">
      <Button asChild variant="ghost" className="h-10 self-start">
        <Link to={listHref}>{t('aiArtifact.back')}</Link>
      </Button>
      {query.isLoading && <p role="status">{t('aiArtifact.loading')}</p>}
      {query.isError && (
        <p role="alert" className="text-destructive">
          {t(artifact ? 'aiArtifact.refreshFailed' : 'aiArtifact.error')}
        </p>
      )}
      {artifact && (
        <>
          <h1 className="break-words text-2xl font-semibold">{artifact.title}</h1>
          <p className="text-sm text-muted-foreground">
            {t('aiArtifact.revision')} {artifact.revision}
            {artifact.ownership === 'received' && (
              <>
                {' · '}
                <span>{t('aiArtifact.sharedBy', { name: artifact.ownerName })}</span>
              </>
            )}
          </p>
          {artifact.ownership === 'owned' ? (
            <VersionHistory
              key={`${scope}:${artifact.id}`}
              id={artifact.id}
              revision={artifact.revision}
              scope={scope}
              current={<Body artifact={artifact} />}
              renderVersion={version => <Body key={version.revision} artifact={version} />}
              viewing={viewing}
              onViewingChange={revision => setEarlier(revision === null ? null : { key, revision })}
              // Restoring and deleting need the same grade.
              canRestore={artifact.canDelete}
              onChanged={() => {
                void queryClient.invalidateQueries({ queryKey: ['artifact-hub', 'ai-artifacts'] });
                return query.refetch();
              }}
            />
          ) : (
            <Body artifact={artifact} />
          )}
          <ArtifactComments
            key={`comments:${scope}:${artifact.id}`}
            id={artifact.id}
            revision={artifact.revision}
            scope={scope}
            pausedOnEarlier={viewing !== null && viewing !== artifact.revision}
            onStale={async () => !(await query.refetch()).isError}
          />
          {artifact.ownership === 'owned' && (
            <>
              <SharePanel key={artifact.id} id={artifact.id} canShare={artifact.canShare} scope={scope} />
              {artifact.canDelete && (
                <DeleteArtifact
                  key={artifact.id}
                  id={artifact.id}
                  revision={artifact.revision}
                  onDeleted={stillHere => {
                    queryClient.removeQueries({ queryKey: ['artifact-hub', 'ai-artifacts'] });
                    if (stillHere) navigate(listHref);
                  }}
                />
              )}
            </>
          )}
        </>
      )}
    </main>
  );
}
