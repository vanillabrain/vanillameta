import React, { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import {
  AppWindow,
  ChartColumn,
  FileText,
  LayoutDashboard,
  LayoutGrid,
  Link2,
  List,
  LucideIcon,
  NotebookText,
  Palette,
  Presentation,
  RotateCw,
  Search,
  Table2,
} from 'lucide-react';
import { artifactListNavigation } from '@/helpers/artifactNavigation';
import BoardItem from '@/components/BoardItem';
import BoardRow, { BoardDisplay, boardListClassName } from '@/components/BoardRow';
import { Pill } from '@/components/settings/SettingsPage';
import { ReportLibraryItem } from '../Reports/reportSharingApi';
import { DocumentProvider, DocumentSummary } from '@/api/documentService';
import { FileArtifactSummary } from '@/api/fileArtifactService';
import type { AiArtifactKind, AiArtifactList, AiArtifactSummary } from '@/api/aiArtifactService';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { Button } from '@/components/ui/button';
import { Notice } from '@/components/ui/notice';
import { AnalysisChoice, analysisModeGroupClassName } from '@/components/analysis/AnalysisUi';
import { cn } from '@/lib/utils';
import { LibraryView } from '@/api/personalLibraryService';
import type { ReceivedDashboard } from '@/api/deliveryService';

export type Artifact = {
  id: number | string;
  title?: string;
  updatedAt?: string;
  analysisDefinition?: string;
  library?: { archived: boolean; version: number };
  access?: { owned: boolean; edit: boolean };
};
const normalized = (value: string) => value.normalize('NFKC').trim().toLocaleLowerCase();
const time = (value?: string) => {
  const result = value ? Date.parse(value) : NaN;
  return Number.isFinite(result) ? result : 0;
};
type Row =
  | { kind: 'dashboard'; item: Artifact }
  | { kind: 'delivery'; item: ReceivedDashboard & { id: string; updatedAt: string } }
  | { kind: 'report'; item: ReportLibraryItem }
  | { kind: 'google'; item: DocumentSummary }
  | { kind: 'file'; item: FileArtifactSummary }
  | { kind: 'ai'; item: AiArtifactSummary };
export type LibraryTab = 'mine' | 'shared' | 'archived';
type Kind = 'all' | 'analysis' | 'dashboard' | 'report' | 'google' | 'file' | 'ai';

const documentLabelKey: Record<DocumentProvider, string> = {
  google: 'docConnection.provider_google',
  microsoft: 'docConnection.provider_microsoft',
};

type Look = { icon: LucideIcon; tint: string };
const BLUE = 'bg-[#eff8ff] text-[#175cd3]';
const GREEN = 'bg-[#ecfdf3] text-[#067647]';
const INDIGO = 'bg-[#eef2ff] text-[#4338ca]';
const ORANGE = 'bg-[#fff4ed] text-[#b93815]';
const PINK = 'bg-[#fdf2fa] text-[#c11574]';
const VIOLET = 'bg-[#f4f3ff] text-[#5925dc]';

/** How each kind of AI artifact looks in the list. */
export const AI_KINDS: Record<AiArtifactKind, Look & { label: string }> = {
  html: { icon: AppWindow, tint: VIOLET, label: 'artifact.aiHtml' },
  document: { icon: FileText, tint: BLUE, label: 'artifact.aiDocument' },
  sheet: { icon: Table2, tint: GREEN, label: 'artifact.aiSheet' },
  chart: { icon: ChartColumn, tint: INDIGO, label: 'artifact.aiChart' },
  slides: { icon: Presentation, tint: ORANGE, label: 'artifact.aiSlides' },
  design: { icon: Palette, tint: PINK, label: 'artifact.aiDesign' },
};
const FILE_KINDS: Record<FileArtifactSummary['kind'], Look> = {
  html: AI_KINDS.html,
  pdf: { icon: FileText, tint: ORANGE },
  pptx: AI_KINDS.slides,
};

/** What a row shows and opens. A dashboard has more to it and is drawn by BoardItem. */
function describe(
  row: Exclude<Row, { kind: 'dashboard' }>,
  t: (key: string, values?: Record<string, string>) => string,
): Look & { to: string; meta: string[] } {
  const received = t('artifact.received');
  switch (row.kind) {
    case 'delivery':
      return {
        icon: LayoutDashboard,
        tint: INDIGO,
        to: `/dashboard/${row.item.dashboardId}`,
        meta: [t('artifact.dashboard'), received],
      };
    case 'report':
      return {
        icon: NotebookText,
        tint: BLUE,
        to: `/reports/${row.item.id}/read`,
        meta: [t('artifact.report'), row.item.ownership === 'owned' ? '' : received],
      };
    case 'google':
      return {
        icon: FileText,
        tint: BLUE,
        to: `/documents/${row.item.id}`,
        meta: [t(documentLabelKey[row.item.provider])],
      };
    case 'file':
      return {
        ...FILE_KINDS[row.item.kind],
        to: `/artifacts/files/${row.item.id}`,
        meta: [t(`artifact.${row.item.kind}`)],
      };
    case 'ai': {
      const { label, ...look } = AI_KINDS[row.item.kind];
      const { ownerName } = row.item;
      return {
        ...look,
        to: `/ai-artifacts/${row.item.id}`,
        meta: [t(label), ownerName === undefined ? '' : t('aiArtifact.sharedBy', { name: ownerName })],
      };
    }
  }
}

const NO_AI_ARTIFACTS: AiArtifactList = { items: [], unknown: 0 };

/** UC049 and unified artifacts: search only the existing server-authorized source results. */
export default function ArtifactLibrary({
  items,
  reports = [],
  documents = [],
  files = [],
  aiArtifacts = NO_AI_ARTIFACTS,
  deliveries = [],
  scope = 'mine',
  reportBoundary,
  reportsReady = true,
  onDelete,
  view = 'active',
  onTabChange,
  onReload,
  loading = false,
  listError = false,
  supplementaryLoading = false,
  supplementaryError = '',
  canArchive = false,
  onArchive,
  archiveDisabled = false,
  archiveError = '',
  busy = false,
}: {
  items: Artifact[];
  reports?: ReportLibraryItem[];
  documents?: DocumentSummary[];
  files?: FileArtifactSummary[];
  aiArtifacts?: AiArtifactList;
  deliveries?: ReceivedDashboard[];
  scope?: 'mine' | 'shared';
  reportBoundary?: React.RefObject<HTMLDivElement>;
  reportsReady?: boolean;
  onDelete: (id: any, title: any) => void;
  view?: LibraryView;
  onTabChange?: (tab: LibraryTab) => void;
  onReload?: () => void;
  loading?: boolean;
  listError?: boolean;
  supplementaryLoading?: boolean;
  supplementaryError?: string;
  canArchive?: boolean;
  onArchive?: (item: any) => void;
  archiveDisabled?: boolean;
  archiveError?: string;
  busy?: boolean;
}) {
  const { t } = useTranslation();
  const navigation = artifactListNavigation(useLocation());
  const [params, setParams] = useSearchParams();
  const tab: LibraryTab = scope === 'shared' ? 'shared' : view === 'archived' ? 'archived' : 'mine';
  const searchRef = useRef<HTMLInputElement>(null);
  const query = (params.get('artifactQuery') ?? '').slice(0, 200);
  const kindParam = params.get('artifactKind');
  const kinds: Kind[] = ['all', 'analysis', 'dashboard', 'report', 'google', 'file', 'ai'];
  const kind = kinds.includes(kindParam as Kind) ? (kindParam as Kind) : 'all';
  const sort = params.get('artifactSort') === 'title' ? 'title' : 'recent';
  const display = params.get('artifactDisplay') === 'grid' ? 'grid' : 'list';
  const update = (changes: Record<string, string>) => {
    setParams(
      current => {
        const next = new URLSearchParams(current);
        for (const [key, value] of Object.entries(changes)) value ? next.set(key, value) : next.delete(key);
        return next;
      },
      { replace: true },
    );
  };
  const rows: Row[] = [
    ...(scope === 'shared'
      ? [
          ...reports.map(item => ({ kind: 'report' as const, item })),
          ...deliveries.map(item => ({
            kind: 'delivery' as const,
            item: { ...item, id: String(item.dashboardId), updatedAt: '' },
          })),
        ]
      : []),
    ...(scope === 'shared' ? [] : !loading && !listError ? items.map(item => ({ kind: 'dashboard' as const, item })) : []),
    ...(scope === 'shared' ? [] : view === 'active' ? reports.map(item => ({ kind: 'report' as const, item })) : []),
    ...(scope === 'shared' ? [] : view === 'active' ? documents.map(item => ({ kind: 'google' as const, item })) : []),
    ...(scope === 'shared' ? [] : view === 'active' ? files.map(item => ({ kind: 'file' as const, item })) : []),
    ...(scope === 'shared' || view === 'active' ? aiArtifacts.items.map(item => ({ kind: 'ai' as const, item })) : []),
  ];
  const results = useMemo(() => {
    const text = normalized(query);
    return rows
      .filter(row => normalized(row.item.title ?? '').includes(text))
      .filter(row => {
        if (kind === 'all') return true;
        if (row.kind === 'report' || row.kind === 'google' || row.kind === 'file' || row.kind === 'ai')
          return kind === row.kind;
        if (row.kind === 'delivery') return kind === 'analysis' || kind === 'dashboard';
        return kind === 'analysis' ? !!row.item.analysisDefinition : kind === 'dashboard' && !row.item.analysisDefinition;
      })
      .sort((a, b) => {
        const byTitle =
          (a.item.title ?? '').localeCompare(b.item.title ?? '', 'ko') || String(a.item.id).localeCompare(String(b.item.id));
        return sort === 'title' ? byTitle : time(b.item.updatedAt) - time(a.item.updatedAt) || byTitle;
      });
  }, [items, reports, documents, files, aiArtifacts, deliveries, loading, listError, view, query, kind, sort, scope]);
  const reset = () => {
    update({ artifactQuery: '', artifactKind: '', artifactSort: '' });
    searchRef.current?.focus();
  };
  const boundary = reportBoundary;
  const filtered = !!(params.get('artifactQuery') || params.get('artifactKind') || params.get('artifactSort'));
  const narrowed = !!query || kind !== 'all';
  const emptyKey = narrowed
    ? 'artifact.empty'
    : scope === 'shared'
    ? 'artifact.sharedEmpty'
    : view === 'archived'
    ? 'artifact.emptyArchived'
    : 'artifact.emptyNone';
  // One item needs no search. Otherwise filters stay whenever they could be needed: a filter is set, the archive is open, or the list is not settled.
  // Clearing the last filter keeps the box, so it does not vanish from under the person using it.
  const wasFiltered = useRef(false);
  if (filtered) wasFiltered.current = true;
  const showFilters =
    wasFiltered.current ||
    view !== 'active' ||
    rows.length > 1 ||
    loading ||
    listError ||
    supplementaryLoading ||
    !!supplementaryError ||
    !!archiveError ||
    !reportsReady;
  const reading = loading || supplementaryLoading;
  const chosen = 'h-7 border-0 aria-pressed:bg-background aria-pressed:shadow-xs data-[state=on]:bg-background';
  const resetButton = (
    <Button variant="outline" size="sm" onClick={reset}>
      {t('artifact.reset')}
    </Button>
  );
  return (
    <section className="min-w-0 w-full" aria-labelledby="artifact-library-heading">
      <h2 id="artifact-library-heading" className="sr-only">
        {t(tab === 'shared' ? 'artifact.sharedWithMe' : tab === 'archived' ? 'artifact.archived' : 'artifact.heading')}
      </h2>
      <div className="mb-4 flex min-w-0 flex-wrap items-center gap-2">
        {onTabChange && (
          <div role="group" aria-label={t('artifact.scopeLabel')} className={analysisModeGroupClassName}>
            {(
              [
                ['mine', 'artifact.mine'],
                ['shared', 'artifact.sharedWithMe'],
                ['archived', 'artifact.archived'],
              ] as const
            ).map(([name, label]) => (
              <AnalysisChoice
                key={name}
                label={t(label)}
                selected={tab === name}
                disabled={busy}
                onClick={() => onTabChange(name)}
                className={chosen}
              />
            ))}
          </div>
        )}
        {/* Below the large width the reload button stays beside the tabs, and this takes the next lines. */}
        <div className="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-2 max-lg:order-1 max-lg:basis-full">
          {showFilters && (
            <>
              <div className="relative min-w-0 flex-1 max-sm:basis-full">
                <Search
                  aria-hidden="true"
                  className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
                />
                <Input
                  ref={searchRef}
                  type="search"
                  maxLength={200}
                  aria-label={t('artifact.searchLabel')}
                  placeholder={t('artifact.searchPlaceholder')}
                  value={query}
                  className="pl-9"
                  onChange={event => update({ artifactQuery: event.target.value })}
                />
              </div>
              <NativeSelect
                className="w-36 min-w-0 max-sm:w-auto max-sm:flex-1"
                aria-label={t('artifact.kindLabel')}
                value={kind}
                onChange={event => update({ artifactKind: event.target.value === 'all' ? '' : event.target.value })}
              >
                <option value="all">{t('artifact.all')}</option>
                <option value="ai">{t('artifact.ai')}</option>
                <option value="dashboard">{t('artifact.dashboard')}</option>
                <option value="analysis">{t('artifact.analysis')}</option>
                <option value="report">{t('artifact.report')}</option>
                <option value="google">{t('artifact.google')}</option>
                <option value="file">{t('artifact.file')}</option>
              </NativeSelect>
              <NativeSelect
                className="w-28 min-w-0 max-sm:w-auto max-sm:flex-1"
                aria-label={t('artifact.sortLabel')}
                value={sort}
                onChange={event => update({ artifactSort: event.target.value === 'recent' ? '' : event.target.value })}
              >
                <option value="recent">{t('artifact.recent')}</option>
                <option value="title">{t('artifact.name')}</option>
              </NativeSelect>
            </>
          )}
          {(showFilters || display === 'grid') && (
            <div role="group" aria-label={t('artifact.displayLabel')} className={analysisModeGroupClassName}>
              <AnalysisChoice
                label={<List aria-hidden="true" />}
                ariaLabel={t('artifact.list')}
                title={t('artifact.list')}
                selected={display === 'list'}
                onClick={() => update({ artifactDisplay: '' })}
                className={cn(chosen, 'px-2')}
              />
              <AnalysisChoice
                label={<LayoutGrid aria-hidden="true" />}
                ariaLabel={t('artifact.grid')}
                title={t('artifact.grid')}
                selected={display === 'grid'}
                onClick={() => update({ artifactDisplay: 'grid' })}
                className={cn(chosen, 'px-2')}
              />
            </div>
          )}
        </div>
        {onReload && (
          <Button
            variant="ghost"
            size="icon"
            className="text-muted-foreground max-lg:ml-auto"
            aria-label={t('artifact.reload')}
            title={t('artifact.reload')}
            disabled={busy || loading}
            onClick={onReload}
          >
            <RotateCw aria-hidden="true" className={cn(reading && 'motion-safe:animate-spin')} />
          </Button>
        )}
      </div>
      {tab === 'archived' && (
        <p className="m-0 mb-4 break-keep text-[13px] text-muted-foreground">{t('artifact.archiveHelp')}</p>
      )}
      <div className="flex flex-col gap-3 not-empty:mb-4">
        {listError && <Notice severity="error">{t('artifact.loadFailed')}</Notice>}
        {supplementaryError && <Notice severity="warning">{supplementaryError}</Notice>}
        {aiArtifacts.unknown > 0 && (
          <Notice severity="warning">{t('artifact.unknownKind', { count: aiArtifacts.unknown })}</Notice>
        )}
        {archiveError && <Notice severity="error">{archiveError}</Notice>}
        {busy && (
          <p role="status" className="m-0 text-[13px] text-muted-foreground">
            {t('artifact.busy')}
          </p>
        )}
        {narrowed && (
          <div className="flex min-h-8 flex-wrap items-center gap-3">
            <p role="status" className="m-0 text-[13px] text-muted-foreground">
              {t('artifact.count', { total: rows.length, shown: results.length })}
            </p>
            {results.length > 0 && resetButton}
          </div>
        )}
      </div>
      {reading && (
        <p role="status" className={results.length ? 'sr-only' : 'm-0 py-12 text-center text-sm text-muted-foreground'}>
          {t('artifact.loading')}
        </p>
      )}
      <div
        ref={boundary}
        hidden={!reportsReady}
        onClickCapture={event => {
          if (!reportsReady) {
            event.preventDefault();
            event.stopPropagation();
          }
        }}
      >
        {results.length ? (
          <MixedRows
            key={JSON.stringify([view, query, kind, sort, display, results.length])}
            rows={results}
            display={display}
            t={t}
            render={row => (
              <ArtifactRow
                key={`${row.kind}-${row.kind === 'delivery' ? row.item.dashboardId : row.item.id}`}
                row={row}
                display={display}
                navigationLink={navigation.link}
                onDelete={onDelete}
                canArchive={canArchive}
                onArchive={onArchive}
                archiveDisabled={archiveDisabled}
              />
            )}
          />
        ) : (
          !reading &&
          !(supplementaryError && emptyKey === 'artifact.emptyNone') &&
          (narrowed || !aiArtifacts.unknown) &&
          !listError && (
            <div className="flex flex-col items-center gap-4 rounded-xl border border-border px-4 py-12 text-center">
              <p className="m-0 text-sm break-keep text-muted-foreground">{t(emptyKey)}</p>
              {narrowed ? (
                resetButton
              ) : tab === 'mine' ? (
                <Button asChild variant="outline" size="sm">
                  <Link to={navigation.link('/ai-artifacts/new')}>{t('artifact.create')}</Link>
                </Button>
              ) : (
                onTabChange && (
                  <Button variant="outline" size="sm" onClick={() => onTabChange('mine')}>
                    {t('artifact.backToMine')}
                  </Button>
                )
              )}
            </div>
          )
        )}
      </div>
    </section>
  );
}

function ArtifactRow({
  row,
  display,
  navigationLink,
  onDelete,
  canArchive,
  onArchive,
  archiveDisabled,
}: {
  row: Row;
  display: BoardDisplay;
  navigationLink: (target: string) => string;
  onDelete: (id: any, title: any) => void;
  canArchive: boolean;
  onArchive?: (item: any) => void;
  archiveDisabled: boolean;
}) {
  const { t } = useTranslation();
  if (row.kind === 'dashboard') {
    const archived = !!row.item.library?.archived;
    return (
      <BoardItem
        data={{ ...row.item, title: row.item.title ?? '', updatedAt: row.item.updatedAt ?? '' }}
        display={display}
        kindLabel={t(row.item.analysisDefinition ? 'artifact.analysis' : 'artifact.dashboard')}
        handleDeleteSelect={onDelete}
        studioHref={row.item.analysisDefinition ? `/dashboard/${row.item.id}/studio` : undefined}
        canEdit={!!row.item.access?.edit}
        canDelete={!!row.item.access?.owned}
        archiveAction={
          canArchive && onArchive
            ? {
                label: t(archived ? 'artifact.restore' : 'artifact.archive'),
                restores: archived,
                disabled: archiveDisabled || !row.item.library,
                onClick: () => onArchive(row.item),
              }
            : undefined
        }
      />
    );
  }
  const { icon: Icon, tint, to, meta } = describe(row, t);
  return (
    <BoardRow
      display={display}
      title={row.item.title}
      to={navigationLink(to)}
      tile={<Icon />}
      tileClassName={tint}
      meta={meta}
      updatedAt={row.item.updatedAt}
      badge={
        row.kind === 'file' &&
        row.item.shareActive && (
          <Pill tone="good">
            <Link2 aria-hidden="true" className="size-3.5" />
            {t('artifact.shared')}
          </Pill>
        )
      }
    />
  );
}

function MixedRows<T>({
  rows,
  display,
  render,
  t,
}: {
  rows: T[];
  display: BoardDisplay;
  render: (row: T) => React.ReactNode;
  t: (key: string) => string;
}) {
  const [page, setPage] = useState(1);
  const count = Math.ceil(rows.length / 10);
  return (
    <>
      <ul
        aria-label={t(display === 'grid' ? 'artifact.gridLabel' : 'artifact.listLabel')}
        className={boardListClassName(display)}
      >
        {rows.slice((page - 1) * 10, page * 10).map(render)}
      </ul>
      {count > 1 && (
        <nav aria-label={t('artifact.pagination')} className="mt-6 flex justify-center gap-2">
          {Array.from({ length: Math.min(count, 5) }, (_, i) => Math.max(1, Math.min(page - 2, count - 4)) + i).map(
            number => (
              <Button asChild size="icon" key={number} variant={page === number ? 'outline' : 'ghost'}>
                <a
                  href="#"
                  aria-current={page === number ? 'page' : undefined}
                  onClick={event => {
                    event.preventDefault();
                    setPage(number);
                  }}
                >
                  {number}
                </a>
              </Button>
            ),
          )}
        </nav>
      )}
    </>
  );
}
