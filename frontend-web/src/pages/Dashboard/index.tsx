import React, { useContext, useEffect, useRef, useState } from 'react';
import PageTitleBox from '@/components/PageTitleBox';
import ArtifactLibrary, { LibraryTab } from './ArtifactLibrary';
import FileUploadDialog from '../Artifacts/FileUploadDialog';
import { documentService } from '@/api/documentService';
import { fileArtifactService } from '@/api/fileArtifactService';
import { aiArtifactService } from '@/api/aiArtifactService';
import { fetchReceivedDashboards } from '@/api/deliveryService';
import { useProtectedReport } from '../Reports/useProtectedReport';
import { reportSharingApi, ReportLibraryItem } from '../Reports/reportSharingApi';
import { Link, Outlet, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { artifactListNavigation } from '@/helpers/artifactNavigation';
import CreateByAi from '@/pages/AiArtifacts/CreateByAi';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { MenuButton } from '@/components/button/AddIconButton';
import {
  Building2,
  ChevronDown,
  FileText,
  LayoutDashboard,
  MoreHorizontal,
  NotebookText,
  Plug,
  Plus,
  Upload,
} from 'lucide-react';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAlert } from 'react-alert';
import { useTranslation } from 'react-i18next';
import { LoadingContext } from '@/contexts/LoadingContext';
import { SnackbarContext } from '@/contexts/AlertContext';
import Seo from '@/seo/Seo';
import AiDashboardPanel from './Components/AiDashboardPanel';
import GettingStarted from './Components/GettingStarted';
import DashboardDeleteDialog, { DashboardDeleteTarget } from './Components/DashboardDeleteDialog';
import { STORAGE_ACCESS_TOKEN } from '@/helpers/authHelper';
import {
  personalLibrarySessionScope,
  fetchPersonalLibrary,
  savePersonalLibrary,
  personalLibraryError,
  LibraryEntry,
  LibraryView,
} from '@/api/personalLibraryService';

function Dashboard() {
  const { link: artifactLink } = artifactListNavigation(useLocation());
  const { t } = useTranslation();
  const [searchParams, setSearchParams] = useSearchParams();
  const sourceParam = searchParams.get('aiSourceId') || '';
  const aiSourceId =
    /^[1-9]\d*$/.test(sourceParam) && Number.isSafeInteger(Number(sourceParam)) ? Number(sourceParam) : undefined;
  const [reportPages, setReportPages] = useState(1);
  const reportLibrary = useProtectedReport(async signal => {
    const items: ReportLibraryItem[] = [];
    let nextCursor: string | null = null;
    for (let page = 0; page < reportPages; page += 1) {
      const result = await reportSharingApi.library(signal, nextCursor ?? undefined);
      items.push(...result.items);
      nextCursor = result.nextCursor;
      if (!nextCursor) break;
    }
    return { items, nextCursor };
  });
  useEffect(() => {
    reportLibrary.reload();
  }, [reportPages]);
  const [aiOpen, setAiOpen] = useState(!!aiSourceId);
  const title = t('nav.artifacts');
  const { dashboardId } = useParams();
  const alert = useAlert();
  const snackbar = useAlert(SnackbarContext);
  const navigate = useNavigate();
  const { showLoading, hideLoading } = useContext(LoadingContext);
  const queryClient = useQueryClient();

  const view: LibraryView = searchParams.get('artifactView') === 'archived' ? 'archived' : 'active';
  const setView = (nextView: LibraryView) => {
    setSearchParams(
      current => {
        const next = new URLSearchParams(current);
        if (nextView === 'archived') next.set('artifactView', 'archived');
        else next.delete('artifactView');
        return next;
      },
      { replace: true },
    );
  };
  const [, scopeChanged] = useState(0);
  const authScope = personalLibrarySessionScope();
  const currentView = useRef(view);
  currentView.current = view;
  const scope = useRef(authScope);
  scope.current = authScope;
  const generation = useRef(0);
  const mounted = useRef(true);
  const writeLock = useRef(false);
  const [archiveBusy, setArchiveBusy] = useState(false);
  const [needsRead, setNeedsRead] = useState(false);
  const [archiveError, setArchiveError] = useState('');
  const [hubScope, setHubScope] = useState<'mine' | 'shared'>('mine');
  const selectTab = (tab: LibraryTab) => {
    setHubScope(tab === 'shared' ? 'shared' : 'mine');
    const nextView = tab === 'archived' ? 'archived' : 'active';
    if (nextView !== view) setView(nextView);
  };
  const receivedQuery = useInfiniteQuery({
    queryKey: ['artifact-hub', 'received', authScope],
    queryFn: ({ pageParam }) => fetchReceivedDashboards(pageParam),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: page => page.nextAfterId ?? undefined,
    enabled: authScope !== null && hubScope === 'shared',
    retry: false,
    refetchOnWindowFocus: false,
  });
  const received = receivedQuery.data?.pages.flatMap(page => page.entries) ?? [];
  const receivedError = receivedQuery.isError ? '받은 자료를 확인하지 못했습니다. 목록 다시 읽기로 재조회해 주세요.' : '';
  const queryKey = ['dashboards', 'library', authScope, view];
  useEffect(() => {
    mounted.current = true;
    const changed = (event: StorageEvent) => {
      if (
        (event.key === null || event.key === STORAGE_ACCESS_TOKEN || event.key === 'vm:editor-draft-auth:v1') &&
        scope.current !== personalLibrarySessionScope()
      ) {
        generation.current += 1;
        scopeChanged(value => value + 1);
      }
    };
    window.addEventListener('storage', changed);
    return () => {
      mounted.current = false;
      generation.current += 1;
      window.removeEventListener('storage', changed);
    };
  }, []);
  useEffect(() => {
    writeLock.current = false;
    setArchiveBusy(false);
    setNeedsRead(false);
    setArchiveError('');
  }, [authScope]);

  const {
    data: library,
    isFetching,
    isError,
    refetch,
  } = useQuery({
    queryKey,
    queryFn: async ({ signal }) => {
      generation.current += 1;
      const read = generation.current;
      const data = await fetchPersonalLibrary(view, signal);
      if (signal.aborted || authScope !== personalLibrarySessionScope() || read !== generation.current)
        throw new Error('library scope changed');
      return data;
    },
    enabled: authScope !== null,
    retry: false,
    refetchOnWindowFocus: false,
  });
  // Failed/refetching lists never leave stale titles or archive versions actionable.
  const loadedDashboardData = !isFetching && !isError && authScope !== null ? library?.entries ?? [] : [];
  const emptyLibrary = library !== undefined && library.entries.length === 0;
  const reloadLibrary = async () => {
    if (writeLock.current || isFetching) return;
    const actor = authScope;
    const request = refetch();
    const read = generation.current;
    const result = await request;
    if (
      !mounted.current ||
      scope.current !== actor ||
      personalLibrarySessionScope() !== actor ||
      currentView.current !== view ||
      generation.current !== read
    )
      return;
    if (!result.isError) {
      setNeedsRead(false);
      setArchiveError('');
    }
  };
  const archive = async (entry: LibraryEntry) => {
    if (
      writeLock.current ||
      needsRead ||
      isFetching ||
      isError ||
      !library?.canArchive ||
      library.organizationId === null ||
      !Number.isSafeInteger(library.actorId) ||
      library.actorId <= 0 ||
      authScope === null ||
      authScope !== personalLibrarySessionScope()
    )
      return;
    writeLock.current = true;
    setArchiveBusy(true);
    setNeedsRead(true);
    setArchiveError('');
    const actor = authScope;
    generation.current += 1;
    const current = generation.current;
    const organizationId = library.organizationId;
    const isCurrent = () =>
      mounted.current &&
      current === generation.current &&
      scope.current === actor &&
      personalLibrarySessionScope() === actor;
    try {
      await savePersonalLibrary(entry, organizationId, library.actorId);
      if (!isCurrent()) return;
      queryClient.setQueryData(queryKey, { ...library, entries: library.entries.filter(item => item.id !== entry.id) });
      void queryClient.invalidateQueries({ queryKey: ['dashboards', 'library'], refetchType: 'none' });
      setNeedsRead(false);
    } catch (error) {
      if (isCurrent()) setArchiveError(personalLibraryError(error));
    } finally {
      // A newer list read supersedes the response, but it still releases this scope's pending UI.
      if (mounted.current && scope.current === actor && personalLibrarySessionScope() === actor) {
        writeLock.current = false;
        setArchiveBusy(false);
      }
    }
  };

  useEffect(() => {
    if (isFetching) {
      showLoading();
      // A save can navigate away while list invalidation is still fetching.
      return hideLoading;
    }
    hideLoading();
  }, [isFetching]);

  useEffect(() => {
    if (isError) alert.error(t('dashboard.loadFailed'));
  }, [isError]);

  const documentsQuery = useQuery({
    queryKey: ['artifact-hub', 'documents', authScope],
    queryFn: ({ signal }) => documentService.list(signal),
    enabled: authScope !== null && view === 'active',
    retry: false,
    refetchOnWindowFocus: false,
  });
  const filesQuery = useQuery({
    queryKey: ['artifact-hub', 'files', authScope],
    queryFn: ({ signal }) => fileArtifactService.list(signal),
    enabled: authScope !== null && view === 'active',
    retry: false,
    refetchOnWindowFocus: false,
  });
  const aiArtifactsQuery = useQuery({
    queryKey: ['artifact-hub', 'ai-artifacts', authScope],
    queryFn: ({ signal }) => aiArtifactService.list(signal),
    enabled: authScope !== null && hubScope === 'mine' && view === 'active',
    retry: false,
    refetchOnWindowFocus: false,
  });
  const sharedAiQuery = useQuery({
    queryKey: ['artifact-hub', 'ai-artifacts-shared', authScope],
    queryFn: ({ signal }) => aiArtifactService.shared(signal),
    enabled: authScope !== null && hubScope === 'shared',
    retry: false,
    refetchOnWindowFocus: false,
  });
  const supplementaryLoading =
    hubScope === 'shared'
      ? sharedAiQuery.isFetching || receivedQuery.isFetching
      : view === 'active' && (documentsQuery.isFetching || filesQuery.isFetching || aiArtifactsQuery.isFetching);
  const hubEmpty =
    view === 'active' &&
    emptyLibrary &&
    documentsQuery.data?.documents.length === 0 &&
    filesQuery.data?.length === 0 &&
    reportLibrary.retained !== null &&
    reportLibrary.retained.data.items.length === 0 &&
    aiArtifactsQuery.data?.items.length === 0 &&
    aiArtifactsQuery.data.unknown === 0;
  const supplementaryError =
    hubScope === 'mine' && view === 'active' && (documentsQuery.isError || filesQuery.isError || aiArtifactsQuery.isError)
      ? t('artifact.supplementaryError')
      : '';
  const reloadArtifacts = () => {
    void reloadLibrary();
    reportLibrary.reload();
    if (hubScope === 'mine' && view === 'active') {
      void documentsQuery.refetch();
      void filesQuery.refetch();
      void aiArtifactsQuery.refetch();
    }
    if (hubScope === 'shared') {
      void receivedQuery.refetch();
      void sharedAiQuery.refetch();
    }
  };

  const [deleteTarget, setDeleteTarget] = useState<DashboardDeleteTarget | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [uploadOpen, setUploadOpen] = useState(false);
  const moreButton = useRef<HTMLButtonElement>(null);
  const moreLinks = [
    { name: t('artifact.reports'), to: artifactLink('/reports'), icon: NotebookText },
    { name: t('docConnection.title'), to: artifactLink('/documents'), icon: FileText },
    { name: t('aiConnections.title'), to: '/ai-connections', icon: Plug },
    { name: t('artifact.organization'), to: '/organizations', icon: Building2 },
  ];
  const menuList = [
    { name: t('list.dashboardByAi'), link: '/studio/new', id: 'ai' },
    { name: t('list.dashboardByHand'), link: '/dashboard/create', id: 'dashboard' },
    { name: t('list.recommend'), link: '', id: 'recommend' },
  ];

  const handleDeleteSelect = (id, title) => {
    setDeleteTarget({ id: Number(id), title });
    setDeleteOpen(true);
  };

  const handleMenuSelect = item => {
    if (item.id !== undefined) {
      if (item.id === 'ai') {
        navigate(artifactLink('/studio/new'));
      } else if (item.id == 'dashboard') {
        navigate('/dashboard/create?createType=dashboard');
      } else {
        navigate('/dashboard/create?createType=recommend');
      }
    }
  };

  return (
    <div className="flex h-full w-full flex-auto flex-col">
      <Seo title={title} />
      <DashboardDeleteDialog
        target={deleteTarget}
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        onDeleted={() => {
          void queryClient.invalidateQueries({ queryKey: ['dashboards'] });
          snackbar.success(t('dashboard.deleted'));
        }}
      />
      <AiDashboardPanel
        open={aiOpen}
        initialDatabaseId={aiSourceId}
        onClose={() => {
          setAiOpen(false);
          if (searchParams.has('aiSourceId')) {
            const next = new URLSearchParams(searchParams);
            next.delete('aiSourceId');
            setSearchParams(next, { replace: true });
          }
        }}
        onSaved={(id, intent) => {
          setAiOpen(false);
          queryClient.invalidateQueries({ queryKey: ['dashboards'] });
          navigate(
            intent?.publication
              ? `/dashboard/${id}/publication${intent.revision ? `?savedRevision=${intent.revision}` : ''}`
              : `/dashboard/${id}`,
          );
        }}
      />

      {!dashboardId ? (
        <>
          <PageTitleBox
            contained
            title={title}
            className="gap-6"
            button={
              <>
                <Button asChild>
                  <Link to={artifactLink('/ai-artifacts/new')}>
                    <Plus />
                    {t('artifact.create')}
                  </Link>
                </Button>
                <MenuButton
                  menuList={menuList}
                  handleSelect={handleMenuSelect}
                  icon={<LayoutDashboard />}
                  title={
                    <>
                      {t('list.addDashboard')}
                      <ChevronDown aria-hidden="true" className="text-muted-foreground" />
                    </>
                  }
                  className="border-border bg-background px-3 text-foreground hover:bg-muted"
                />
                <DropdownMenu modal={false}>
                  <DropdownMenuTrigger asChild>
                    <Button ref={moreButton} variant="outline" size="icon" aria-label={t('artifact.more')}>
                      <MoreHorizontal aria-hidden="true" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-52 p-1.5">
                    <DropdownMenuItem className="min-h-9 gap-2.5 px-2.5" onSelect={() => setUploadOpen(true)}>
                      <Upload aria-hidden="true" />
                      {t('fileArtifact.upload')}
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    {moreLinks.map(({ name, to, icon: Icon }) => (
                      <DropdownMenuItem key={to} asChild className="min-h-9 gap-2.5 px-2.5">
                        <Link to={to}>
                          <Icon aria-hidden="true" />
                          {name}
                        </Link>
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
                <FileUploadDialog
                  open={uploadOpen}
                  onOpenChange={setUploadOpen}
                  returnFocus={moreButton}
                  onSaved={() => {
                    void queryClient.invalidateQueries({ queryKey: ['artifact-hub', 'files', authScope] });
                    selectTab('mine');
                  }}
                />
              </>
            }
          >
            <div>
              {/* Hidden, not removed: leaving the screen stops a running request, changing the list must not. */}
              <div hidden={hubScope !== 'mine' || view !== 'active'}>
                <CreateByAi quietWhenOff className="mb-8" />
              </div>
              <ArtifactLibrary
                key={authScope ?? 'unavailable-session'}
                items={hubScope === 'shared' ? [] : loadedDashboardData}
                scope={hubScope}
                deliveries={hubScope === 'shared' ? received : []}
                reports={
                  hubScope === 'shared'
                    ? (reportLibrary.retained?.data.items ?? []).filter(item => item.ownership === 'received')
                    : view === 'active'
                    ? reportLibrary.retained?.data.items ?? []
                    : []
                }
                reportBoundary={
                  hubScope === 'mine' && view === 'active' && reportLibrary.retained?.data.items.length
                    ? reportLibrary.boundary
                    : undefined
                }
                reportsReady={
                  hubScope === 'shared' ||
                  view !== 'active' ||
                  !reportLibrary.retained?.data.items.length ||
                  reportLibrary.state.kind === 'ready'
                }
                documents={
                  hubScope === 'mine' && view === 'active' && !documentsQuery.isError
                    ? documentsQuery.data?.documents ?? []
                    : []
                }
                files={hubScope === 'mine' && view === 'active' && !filesQuery.isError ? filesQuery.data ?? [] : []}
                aiArtifacts={
                  hubScope === 'shared'
                    ? sharedAiQuery.isError
                      ? undefined
                      : sharedAiQuery.data
                    : view === 'active' && !aiArtifactsQuery.isError
                    ? aiArtifactsQuery.data
                    : undefined
                }
                supplementaryLoading={supplementaryLoading}
                supplementaryError={supplementaryError}
                onDelete={hubScope === 'shared' ? () => undefined : handleDeleteSelect}
                view={view}
                onTabChange={selectTab}
                onReload={reloadArtifacts}
                loading={isFetching}
                listError={isError || authScope === null}
                canArchive={hubScope === 'mine' && library?.canArchive === true && !isFetching && !isError}
                onArchive={archive}
                archiveDisabled={archiveBusy || needsRead}
                archiveError={archiveError || (needsRead && !archiveBusy ? t('artifact.needsRead') : '')}
                busy={archiveBusy}
              />
              {hubScope === 'shared' && (
                <div className="mt-4 flex min-w-0 flex-wrap items-center gap-3 text-sm">
                  {receivedError && (
                    <p role="alert" className="m-0">
                      {receivedError}
                    </p>
                  )}
                  {sharedAiQuery.isError && (
                    <p role="alert" className="m-0">
                      {t('artifact.sharedAiError')}
                    </p>
                  )}
                  {receivedQuery.hasNextPage && (
                    <Button
                      type="button"
                      variant="outline"
                      disabled={receivedQuery.isFetching}
                      onClick={() => void receivedQuery.fetchNextPage()}
                    >
                      받은 자료 더 불러오기
                    </Button>
                  )}
                </div>
              )}
            </div>
            {view === 'active' && reportLibrary.state.kind === 'error' && (
              <p role="alert" className="m-0 text-sm">
                보고서 목록을 불러오지 못했습니다. 다른 아티팩트는 표시합니다. {reportLibrary.state.message}
              </p>
            )}
            {view === 'active' && reportLibrary.state.kind === 'loading' && (
              <p role="status" className="m-0 text-[13px] text-muted-foreground">
                보고서를 확인하고 있습니다.
              </p>
            )}
            {view === 'active' && reportLibrary.state.kind === 'ready' && reportLibrary.state.data.nextCursor && (
              <Button className="self-center" variant="outline" onClick={() => setReportPages(value => value + 1)}>
                보고서 더 불러오기
              </Button>
            )}
            <details
              key={authScope ?? 'unavailable-session'}
              open={hubEmpty}
              className="group rounded-xl border border-border"
            >
              <summary className="flex cursor-pointer list-none items-center justify-between gap-3 rounded-xl px-4 py-3.5 text-sm font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50 sm:px-5 [&::-webkit-details-marker]:hidden">
                {t('artifact.startAnalysis')}
                <ChevronDown
                  aria-hidden="true"
                  className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180"
                />
              </summary>
              <div className="border-t border-border p-4 sm:p-5">
                <GettingStarted />
              </div>
            </details>
          </PageTitleBox>
        </>
      ) : (
        <Outlet />
      )}
    </div>
  );
}

export default Dashboard;
