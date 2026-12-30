import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import ReactECharts from 'echarts-for-react';
import { z } from 'zod';
import { AiArtifactDetail } from '@/api/aiArtifactService';
import ChartErrorBoundary from '@/components/ErrorBoundary/ChartErrorBoundary';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { amount, chartOption, chartSchema } from './chartOption';
import { Cell } from './artifactDraft';
import ArtifactMarkdown from './ArtifactMarkdown';
import { ems } from './artifactSlides';
import { useArtifactEntries } from './artifactEntries';
import { useArtifactMetrics } from './artifactMetrics';
import ClearEntries from './ClearEntries';
import { failureFromFrame, PageFailure } from './pageFailure';
import { partFromFrame, SelectedPart, useSelectedPart } from './selectedPart';
import { ImagesContext, ShownImages, withImages } from './shownImages';
import { sheetSchema } from './sheetSchema';
import SlidesView from './slides/SlidesView';

const htmlSchema = z.object({ html: z.string() });
const documentSchema = z.object({ markdown: z.string() });

type Reader = 'member' | 'public';
/** `images`: the pictures that the content names. */
type Drawn = Pick<AiArtifactDetail, 'kind' | 'content'> & { images?: ShownImages };
type OnSelect = (part: SelectedPart | null) => void;
/** The artifact whose saved entries an html page may use, and whether this person owns it. */
type Entries = { id: string; owned: boolean };
type Shown = { content: Record<string, unknown>; images?: ShownImages };
/** `slideAt`: where the slide that is looked at is kept while the screen shows something else. */
type SlidesProps = { slideAt?: React.MutableRefObject<number> };
/** `failure`: null when the page has read numbers or what others entered, which its message could hold. */
type OnFix = (failure: PageFailure | null) => void;
type FailureProps = {
  /** Asks for a repair of an html page that failed. Without it the person only reads that it did. */
  onFix?: OnFix;
  /** For someone who may only look at the page: tells its owner that it failed. */
  onTell?: () => void;
  /** Hears that the page failed on this screen. */
  onFailed?: () => void;
  /** It failed on the screen of someone it is shared with. */
  failedForOthers?: boolean;
};
type HtmlProps = FailureProps & { reader: Reader; onSelect?: OnSelect; entries?: Entries };

const FRAME = `${import.meta.env.BASE_URL}artifact-frame.html`;

/**
 * Whether the server sends the header that keeps the frame from connecting. The frame cannot read its own headers,
 * nor tell a request that the browser refused from one that got lost. HEAD, because the service worker answers a GET
 * with the copy it stored. The page waits for the answer, so a lost one ends after 5 seconds.
 */
const allowlisted = () =>
  fetch(FRAME, { method: 'HEAD', cache: 'no-store', signal: AbortSignal.timeout?.(5000) }).then(
    response => response.headers.get('Connection-Allowlist') === '()',
    () => false,
  );

/** public/artifact-frame.html runs the page and holds the rules that keep it from the app and from servers. */
function HtmlBody({ content, images, ...rest }: HtmlProps & Shown) {
  const page = useMemo(() => withImages(htmlSchema.parse(content).html, images), [content, images]);
  return <HtmlFrame key={page} html={page} {...rest} />;
}

function HtmlFrame({
  html,
  reader,
  onSelect,
  onFix,
  onTell,
  onFailed,
  failedForOthers,
  entries,
}: HtmlProps & { html: string }) {
  const { t } = useTranslation();
  const frame = useRef<HTMLIFrameElement>(null);
  const [scriptsOff, setScriptsOff] = useState(false);
  const select = useRef(onSelect);
  select.current = onSelect;
  const failed = useRef(onFailed);
  failed.current = onFailed;
  const metrics = useArtifactMetrics(reader === 'member', allowlisted);
  const answer = useRef(metrics.answer);
  answer.current = metrics.answer;
  const saved = useArtifactEntries({ id: entries?.id, html, signedIn: reader === 'member', allowlisted });
  const answerEntry = useRef(saved.answer);
  answerEntry.current = saved.answer;
  const askedMetric = useRef(false);
  const [round, setRound] = useState(0);
  const gave = useRef(false);
  const [failure, setFailure] = useState<{ told: PageFailure | null } | null>(null);
  useEffect(() => {
    let shown = true;
    const listen = (event: MessageEvent) => {
      const page = frame.current?.contentWindow;
      if (!page || event.source !== page) return;
      if (event.data?.scriptsOff === true) setScriptsOff(true);
      if (event.data?.failed) {
        setFailure({ told: gave.current ? null : failureFromFrame(event.data) ?? null });
        failed.current?.();
      }
      const part = partFromFrame(event.data);
      // What the page says is marked goes to the AI. A page that has read a number, or what
      // others entered, could hide it in there.
      if (part !== undefined && !gave.current) select.current?.(part);
      const give = (reply: object, holdsData: boolean) => {
        // The page that took this one's place has its own selection.
        if (!shown) return;
        if (holdsData && !gave.current) {
          gave.current = true;
          select.current?.(null);
        }
        page.postMessage(reply, '*');
      };
      if (event.data?.metric !== undefined) {
        askedMetric.current = true;
        void answer.current(event.data).then(metricAnswer => give({ metricAnswer }, !!metricAnswer.data));
      }
      if (event.data?.entry !== undefined)
        void answerEntry
          .current(event.data, askedMetric.current)
          .then(entryAnswer => give({ entryAnswer }, !!entryAnswer.data));
    };
    window.addEventListener('message', listen);
    return () => {
      shown = false;
      window.removeEventListener('message', listen);
    };
  }, []);
  return (
    <div className="flex min-w-0 flex-col gap-3">
      {scriptsOff && (
        <p className="text-sm text-muted-foreground">
          {t(reader === 'public' ? 'aiArtifact.public.scriptsOff' : 'aiArtifact.scriptsOff')}
        </p>
      )}
      {(failure || failedForOthers) && (
        <div role="status" className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
          <p className="min-w-0 break-words">
            {t(
              !failure
                ? 'aiArtifact.pageFailedForOthers'
                : reader === 'public'
                ? 'aiArtifact.public.pageFailed'
                : 'aiArtifact.pageFailed',
            )}
          </p>
          {onFix && (
            <Button variant="outline" size="sm" onClick={() => onFix(failure?.told ?? null)}>
              {t('aiArtifact.ai.fix')}
            </Button>
          )}
          {onTell && (
            <Button variant="outline" size="sm" onClick={onTell}>
              {t('aiArtifact.tellOwner')}
            </Button>
          )}
        </div>
      )}
      {metrics.read.length > 0 && (
        <p className="text-sm break-words text-muted-foreground">
          {t('aiArtifact.metrics.read', { names: metrics.read.join(', ') })}
          {onSelect && ` ${t('aiArtifact.metrics.noSelection')}`}
        </p>
      )}
      {metrics.problems.map(problem => (
        <p key={problem} role="status" className="text-sm break-words text-muted-foreground">
          {problem}
        </p>
      ))}
      {saved.used && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
          <p className="min-w-0 break-words">
            {t('aiArtifact.entries.seen')}
            {onSelect && ` ${t('aiArtifact.entries.noSelection')}`}
          </p>
          {entries?.owned && (
            <ClearEntries
              id={entries.id}
              onCleared={() => {
                setFailure(null);
                setRound(value => value + 1);
              }}
            />
          )}
        </div>
      )}
      <iframe
        // Starts the page again after its entries were cleared.
        key={round}
        ref={frame}
        title="artifact"
        src={FRAME}
        sandbox="allow-scripts allow-forms"
        referrerPolicy="no-referrer"
        onLoad={async event => {
          const page = event.currentTarget.contentWindow;
          page?.postMessage(
            reader === 'public' ? { publicArtifact: html, allowlisted: await allowlisted() } : { artifact: html },
            '*',
          );
        }}
        className="h-[var(--artifact-height)] w-full rounded-xl border border-border bg-white"
      />
    </div>
  );
}

export function DocumentFrame({ children }: React.PropsWithChildren) {
  return (
    <article className="@container mx-auto w-full max-w-[840px] min-w-0 rounded-xl border border-border bg-card">
      <div className="px-5 py-6 @xl:px-14 @xl:py-12">{children}</div>
    </article>
  );
}

const NO_IMAGES: ShownImages = {};

function DocumentBody({ content, images = NO_IMAGES }: Shown) {
  const { markdown } = documentSchema.parse(content);
  return (
    <ImagesContext.Provider value={images}>
      <DocumentFrame>
        <ArtifactMarkdown markdown={markdown} />
      </DocumentFrame>
    </ImagesContext.Provider>
  );
}

const table = {
  frame:
    'outline-none focus-visible:ring-3 focus-visible:ring-ring/50 max-h-[var(--artifact-height)] overflow-auto rounded-xl border border-border bg-card',
  head: 'sticky top-0 border-b border-border bg-muted px-4 py-2.5 text-left font-semibold whitespace-nowrap',
  cell: 'border-b border-border px-4 py-2.5 align-top group-last:border-b-0',
  number: 'text-right tabular-nums whitespace-nowrap',
};

/** In pixels: what an upright A4 page leaves for a table, and the sides and letters of a cell. */
const PAPER = { width: 700, sides: 32, letter: 14 };

/** Whether the longest words of the columns do not fit next to each other on paper, where nothing scrolls. */
function printsWide(columns: string[], rows: Cell[][]) {
  const longest = (value: Cell) =>
    String(value ?? '')
      .split(/\s+/)
      .reduce((most, word) => Math.max(most, ems(word)), 0);
  const width = columns.reduce(
    (total, name, column) =>
      total +
      PAPER.sides +
      PAPER.letter * rows.reduce((most, cells) => Math.max(most, longest(cells[column])), longest(name)),
    0,
  );
  return width > PAPER.width || undefined;
}

/** Numbers that name something: neither an order nor the year 2026 is an amount. */
const NAMES_THINGS = /(번호|코드|사번|학번|(\b|_)(id|code|number|no\.?))\s*(\([^)]*\))?$/i;
const CAMEL_CASE = /(?<=[a-z])(?=(Id|Code|Number|No)$)/;
const isYear = (value: Cell) => Number.isInteger(value) && Number(value) >= 1900 && Number(value) <= 2100;

function SheetBody({ content }: { content: Record<string, unknown> }) {
  const { t } = useTranslation();
  const { columns, rows } = sheetSchema.parse(content);
  // Numbers line up on the right only when the whole column is numbers.
  const numeric = columns.map((_, column) => {
    const values = rows.map(row => row[column]).filter(value => value !== null);
    return values.length > 0 && values.every(value => typeof value === 'number');
  });
  const grouped = columns.map((name, column) => {
    const values = rows.map(row => row[column]).filter(value => value !== null);
    return numeric[column] && !NAMES_THINGS.test(name.trim().replace(CAMEL_CASE, ' ')) && !values.every(isYear);
  });
  const shown = rows.map(row =>
    row.map((value, column) => (grouped[column] ? amount(value) : value === null ? '' : String(value))),
  );
  return (
    <div
      className={table.frame}
      role="region"
      tabIndex={0}
      aria-label={t('aiArtifact.new.sheet')}
      data-print-wide={printsWide(columns, shown)}
    >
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
          {shown.map((row, rowIndex) => (
            <tr key={rowIndex} className="group hover:bg-muted/60">
              {columns.map((_, columnIndex) => (
                <td
                  key={columnIndex}
                  className={cn(
                    table.cell,
                    numeric[columnIndex] ? table.number : 'max-w-md break-words whitespace-pre-wrap',
                  )}
                >
                  {row[columnIndex]}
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
  const { labels, series, option, wide } = useMemo(() => {
    const chart = chartSchema.parse(content);
    const values = chart.labels.map((label, row) => [label, ...chart.series.map(item => amount(item.data[row]))]);
    const wide = printsWide([t('aiArtifact.category'), ...chart.series.map(item => item.name)], values);
    return { ...chart, option: chartOption(chart), wide };
  }, [content]);
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="overflow-hidden rounded-xl border border-border bg-card p-3 sm:p-5">
        <ReactECharts option={option} style={{ height: 'clamp(300px, 52dvh, 520px)' }} notMerge={true} />
      </div>
      <div
        className={table.frame}
        role="region"
        tabIndex={0}
        aria-label={t('aiArtifact.chartValues')}
        data-print-wide={wide}
      >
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

function Content({ artifact, slideAt, ...rest }: HtmlProps & SlidesProps & { artifact: Drawn }) {
  const { content, images } = artifact;
  if (artifact.kind === 'html') return <HtmlBody content={content} images={images} {...rest} />;
  if (artifact.kind === 'slides')
    return <SlidesView html={htmlSchema.parse(content).html} images={images} at={slideAt} onSelect={rest.onSelect} />;
  if (artifact.kind === 'document') return <DocumentBody content={content} images={images} />;
  if (artifact.kind === 'sheet') return <SheetBody content={artifact.content} />;
  return <ChartBody content={artifact.content} />;
}

/** Content that cannot be drawn (quotes nested a thousand deep, say) must not take the page and its buttons down. */
export default function ArtifactBody({
  artifact,
  reader,
  title,
  onSelect,
  entries,
  slideAt,
  ...failing
}: SlidesProps &
  FailureProps & {
    artifact: Drawn;
    reader: Reader;
    /** Printed above the content, because the bar that shows it on the screen is not printed. */
    title?: string;
    /** Hears what the person marks in the content, and null once nothing is marked. */
    onSelect?: OnSelect;
    /** Without it an html page can neither read nor save entries. */
    entries?: Entries;
  }) {
  const { t } = useTranslation();
  const source = artifact.content.markdown;
  const framed = artifact.kind === 'html' || artifact.kind === 'slides';
  const shown = useRef<HTMLDivElement>(null);
  useSelectedPart(shown, !!onSelect && !framed, part => onSelect?.(part));
  const body = (
    <ChartErrorBoundary
      resetKey={artifact.content}
      fallback={
        <div className="flex min-w-0 flex-col gap-3 rounded-xl border border-border bg-card p-6">
          <p role="alert">{t('aiArtifact.cannotDraw')}</p>
          {typeof source === 'string' && <pre className="whitespace-pre-wrap break-words text-sm">{source}</pre>}
        </div>
      }
    >
      <Content artifact={artifact} reader={reader} onSelect={onSelect} entries={entries} slideAt={slideAt} {...failing} />
    </ChartErrorBoundary>
  );
  // A frame prints only what is in sight. Slides have a print of their own.
  if (framed) return body;
  return (
    <div ref={shown} data-print-area className="flex min-w-0 flex-col">
      {/* A document that starts with its own title needs no second one. */}
      {title && !(typeof source === 'string' && /^\s*# /.test(source)) && (
        <p className="hidden pb-4 text-2xl font-semibold print:block">{title}</p>
      )}
      {body}
    </div>
  );
}
