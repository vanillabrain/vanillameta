import React, { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import {
  FileText,
  File,
  FileType2,
  LayoutDashboard,
  LucideIcon,
  Palette,
  Presentation,
  RotateCw,
  Sheet,
} from 'lucide-react';
import { artifactListNavigation } from '@/helpers/artifactNavigation';
import BoardItem from '@/components/BoardItem';
import { ReportLibraryItem } from '../Reports/reportSharingApi';
import { DocumentProvider, DocumentSummary } from '@/api/documentService';
import { FileArtifactSummary } from '@/api/fileArtifactService';
import type { AiArtifactKind, AiArtifactList, AiArtifactSummary } from '@/api/aiArtifactService';
import { TextField } from '@/components/ui/text-field';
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
type Kind = 'all' | 'analysis' | 'dashboard' | 'report' | 'google' | 'file' | 'ai';

const documentLabelKey: Record<DocumentProvider, string> = {
  google: 'docConnection.provider_google',
  microsoft: 'docConnection.provider_microsoft',
};

/** How each kind of AI artifact looks in the list. */
export const AI_KINDS: Record<AiArtifactKind, { icon: LucideIcon; label: string }> = {
  html: { icon: FileText, label: 'artifact.aiHtml' },
  document: { icon: FileType2, label: 'artifact.aiDocument' },
  sheet: { icon: Sheet, label: 'artifact.aiSheet' },
  chart: { icon: LayoutDashboard, label: 'artifact.aiChart' },
  slides: { icon: Presentation, label: 'artifact.aiSlides' },
  design: { icon: Palette, label: 'artifact.aiDesign' },
};

const iconFor = (row: Row) => {
  if (row.kind === 'ai') return AI_KINDS[row.item.kind].icon;
  return row.kind === 'delivery'
    ? LayoutDashboard
    : row.kind === 'report'
    ? FileText
    : row.kind === 'google'
    ? FileType2
    : row.kind === 'file'
    ? row.item.kind === 'html'
      ? FileText
      : row.item.kind === 'pdf'
      ? File
      : Presentation
    : Sheet;
};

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
  onViewChange,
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
  scopeControl,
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
  onViewChange?: (view: LibraryView) => void;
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
  scopeControl?: React.ReactNode;
}) {
  const { t } = useTranslation();
  const navigation = artifactListNavigation(useLocation());
  const [params, setParams] = useSearchParams();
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
  const emptyKey = filtered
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
  return (
    <section className="min-w-0 w-full" aria-labelledby="artifact-library-heading">
      <h2 id="artifact-library-heading" className="sr-only">
        {t(scope === 'shared' ? 'artifact.sharedWithMe' : 'artifact.heading')}
      </h2>
      <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-3">
        {scopeControl}
        {(onViewChange || onReload) && (
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {onViewChange && (
              <div role="group" aria-label={t('artifact.viewsLabel')} className={analysisModeGroupClassName}>
                <AnalysisChoice
                  label={t('artifact.active')}
                  selected={view === 'active'}
                  disabled={busy}
                  onClick={() => onViewChange('active')}
                  className="border-0"
                />
                <AnalysisChoice
                  label={t('artifact.archived')}
                  selected={view === 'archived'}
                  disabled={busy}
                  onClick={() => onViewChange('archived')}
                  className="border-0"
                />
              </div>
            )}
            {onReload && (
              <Button size="sm" variant="ghost" disabled={busy || loading} onClick={onReload}>
                <RotateCw />
                {t('artifact.reload')}
              </Button>
            )}
          </div>
        )}
        <div role="group" aria-label={t('artifact.displayLabel')} className={cn(analysisModeGroupClassName, 'ml-auto')}>
          <AnalysisChoice
            label={t('artifact.list')}
            selected={display === 'list'}
            onClick={() => update({ artifactDisplay: '' })}
            className="border-0"
          />
          <AnalysisChoice
            label={t('artifact.grid')}
            selected={display === 'grid'}
            onClick={() => update({ artifactDisplay: 'grid' })}
            className="border-0"
          />
        </div>
      </div>
      {showFilters && onViewChange && (
        <p className="mb-3 break-words text-xs text-muted-foreground">{t('artifact.archiveHelp')}</p>
      )}
      {listError && <Notice severity="error">{t('artifact.loadFailed')}</Notice>}
      {supplementaryError && <Notice severity="warning">{supplementaryError}</Notice>}
      {aiArtifacts.unknown > 0 && (
        <Notice severity="warning">{t('artifact.unknownKind', { count: aiArtifacts.unknown })}</Notice>
      )}
      {archiveError && <Notice severity="error">{archiveError}</Notice>}
      {(loading || supplementaryLoading) && (
        <p role="status" className="text-sm">
          {t('artifact.loading')}
        </p>
      )}
      {busy && (
        <p role="status" className="text-sm">
          {t('artifact.busy')}
        </p>
      )}
      {showFilters && (
        <div className="grid min-w-0 grid-cols-2 items-end gap-3 rounded-xl border border-border bg-muted/30 p-3 sm:gap-4 sm:p-4 lg:grid-cols-[minmax(0,1fr)_10rem_12rem_auto]">
          <TextField
            ref={searchRef}
            type="search"
            maxLength={200}
            label={t('artifact.searchLabel')}
            placeholder={t('artifact.searchPlaceholder')}
            value={query}
            className="col-span-2 lg:col-span-1 [&_label]:sr-only sm:[&_label]:not-sr-only"
            onChange={event => update({ artifactQuery: event.target.value })}
          />
          <TextField
            select
            className="[&_label]:sr-only sm:[&_label]:not-sr-only"
            label={t('artifact.kindLabel')}
            value={kind}
            onChange={event => update({ artifactKind: event.target.value === 'all' ? '' : event.target.value })}
          >
            <option value="all">{t('artifact.all')}</option>
            <option value="analysis">{t('artifact.analysis')}</option>
            <option value="dashboard">{t('artifact.dashboard')}</option>
            <option value="report">{t('artifact.report')}</option>
            <option value="google">{t('artifact.google')}</option>
            <option value="file">{t('artifact.file')}</option>
            <option value="ai">{t('artifact.ai')}</option>
          </TextField>
          <TextField
            select
            className="[&_label]:sr-only sm:[&_label]:not-sr-only"
            label={t('artifact.sortLabel')}
            value={sort}
            onChange={event => update({ artifactSort: event.target.value === 'recent' ? '' : event.target.value })}
          >
            <option value="recent">{t('artifact.recent')}</option>
            <option value="title">{t('artifact.name')}</option>
          </TextField>
          <Button
            variant="outline"
            className="col-span-2 justify-self-start lg:col-span-1"
            onClick={reset}
            disabled={!query && kind === 'all' && sort === 'recent'}
          >
            {t('artifact.reset')}
          </Button>
        </div>
      )}
      {showFilters && (
        <p role="status" className="mt-3 text-xs text-muted-foreground">
          {t('artifact.count', { total: rows.length, shown: results.length })}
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
          !loading &&
          !supplementaryLoading &&
          !(supplementaryError && emptyKey === 'artifact.emptyNone') &&
          (filtered || !aiArtifacts.unknown) &&
          !listError && (
            <p className="mt-4 rounded-lg border border-border p-6 text-sm text-muted-foreground">{t(emptyKey)}</p>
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
  display: 'list' | 'grid';
  navigationLink: (target: string) => string;
  onDelete: (id: any, title: any) => void;
  canArchive: boolean;
  onArchive?: (item: any) => void;
  archiveDisabled: boolean;
}) {
  const { t } = useTranslation();
  if (row.kind === 'dashboard')
    return (
      <BoardItem
        data={{ ...row.item, title: row.item.title ?? '', updatedAt: row.item.updatedAt ?? '' }}
        display={display}
        handleDeleteSelect={onDelete}
        studioHref={row.item.analysisDefinition ? `/dashboard/${row.item.id}/studio` : undefined}
        showStudioColumn
        canEdit={!!row.item.access?.edit}
        canDelete={!!row.item.access?.owned}
        archiveAction={
          canArchive && onArchive
            ? {
                label: t(row.item.library?.archived ? 'artifact.restore' : 'artifact.archive'),
                disabled: archiveDisabled || !row.item.library,
                onClick: () => onArchive(row.item),
              }
            : undefined
        }
      />
    );
  const Icon = iconFor(row);
  const kindLabel = t(row.kind === 'google' ? documentLabelKey[row.item.provider] : `artifact.${row.kind}`);
  const href =
    row.kind === 'delivery'
      ? `/dashboard/${row.item.dashboardId}`
      : row.kind === 'report'
      ? `/reports/${row.item.id}/read`
      : row.kind === 'google'
      ? `/documents/${row.item.id}`
      : row.kind === 'ai'
      ? `/ai-artifacts/${row.item.id}`
      : `/artifacts/files/${row.item.id}`;
  const file = row.kind === 'file' ? row.item : undefined;
  const detail =
    row.kind === 'delivery'
      ? t('artifact.versions', { version: row.item.version })
      : row.kind === 'report'
      ? t('artifact.versions', { version: row.item.version })
      : row.kind === 'google'
      ? t('artifact.versions', { version: row.item.currentVersion })
      : file
      ? `${t(`artifact.${file.kind}`)} · ${t('artifact.versions', { version: file.headVersion })}`
      : row.kind === 'ai'
      ? `${t(AI_KINDS[row.item.kind].label)} · ${t('artifact.versions', { version: row.item.revision })}`
      : '';
  const updatedAt = row.kind === 'google' ? row.item.updatedAt : row.item.updatedAt;
  const ownership =
    row.kind === 'delivery'
      ? t('artifact.received')
      : row.kind === 'report'
      ? row.item.ownership === 'owned'
        ? t('artifact.owned')
        : t('artifact.received')
      : row.kind === 'file'
      ? t(file.shareActive ? 'artifact.shared' : 'artifact.private')
      : row.kind === 'ai'
      ? row.item.ownerName !== undefined
        ? `${t('artifact.received')} · ${row.item.ownerName}`
        : t('artifact.owned')
      : '';
  return (
    <li
      className={
        display === 'grid'
          ? 'flex min-w-0 flex-col items-start gap-2 rounded-xl border border-border bg-card p-4'
          : 'flex min-w-0 flex-wrap items-center gap-4 rounded-lg border border-border bg-card p-5'
      }
    >
      <Link
        className={`${
          display === 'grid' ? 'flex w-full flex-col gap-4' : 'min-w-[240px] flex-1'
        } min-w-0 break-words font-medium underline-offset-4 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring`}
        aria-label={row.item.title}
        to={navigationLink(href)}
      >
        {display === 'grid' && (
          <span className="flex h-32 w-full items-center justify-center rounded-lg bg-muted">
            <Icon aria-hidden="true" className="size-9 text-muted-foreground" />
          </span>
        )}
        <span
          title={display === 'grid' ? row.item.title : undefined}
          className={display === 'grid' ? 'line-clamp-2 text-base leading-snug [word-break:keep-all]' : ''}
        >
          {row.item.title}
        </span>
      </Link>
      <span className="break-words text-sm text-muted-foreground">
        {row.kind === 'ai' ? detail : `${kindLabel} · ${detail}`}
        {ownership ? ` · ${ownership}` : ''}
      </span>
      <time className="text-xs text-muted-foreground">{new Date(updatedAt).toLocaleString()}</time>
    </li>
  );
}

function MixedRows<T>({
  rows,
  display,
  render,
  t,
}: {
  rows: T[];
  display: string;
  render: (row: T) => React.ReactNode;
  t: (key: string) => string;
}) {
  const [page, setPage] = useState(1);
  const count = Math.ceil(rows.length / 10);
  return (
    <>
      <ul
        aria-label={t(display === 'grid' ? 'artifact.gridLabel' : 'artifact.listLabel')}
        className={display === 'grid' ? 'mt-6 grid grid-cols-1 gap-6 md:grid-cols-2 xl:grid-cols-3' : 'mt-6 grid gap-3'}
      >
        {rows.slice((page - 1) * 10, page * 10).map(render)}
      </ul>
      {count > 1 && (
        <nav aria-label={t('artifact.pagination')} className="mt-6 flex justify-center gap-2">
          {Array.from({ length: Math.min(count, 5) }, (_, i) => Math.max(1, Math.min(page - 2, count - 4)) + i).map(
            number => (
              <Button asChild className="h-10" key={number} variant={page === number ? 'default' : 'outline'}>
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
