import React, { useContext, useEffect, useRef, useState } from 'react';
import { Link as RouterLink, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAlert } from 'react-alert';
import { isCancelledError, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import SourceDeleteDialog, { SourceDeleteTarget } from './SourceDeleteDialog';
import SourceReaders from './SourceReaders';
import { fetchContext } from '@/api/enterpriseService';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { personalLibrarySessionScope } from '@/api/personalLibraryService';
import { STORAGE_ACCESS_TOKEN } from '@/helpers/authHelper';
import DatabaseService from '@/api/databaseService';
import DatasetService from '@/api/datasetService';
import { STATUS } from '@/constant';
import { DatabaseCardList } from '@/components/list/DatabaseCardList';
import { DatasetCardList } from '@/components/list/DatasetCardList';
import { Button } from '@/components/ui/button';
import { LoadingContext } from '@/contexts/LoadingContext';
import { SnackbarContext } from '@/contexts/AlertContext';
import { Loading } from '@/components/loading';
import { SettingsCard, SettingsSection } from '@/components/settings/SettingsPage';
import ModalPopup from '@/components/ModalPopup';
import { createColumns } from '@/utils/util';
import DataGrid, { DataGridWrapper } from '@/components/datagrid';
import { cn } from '@/lib/utils';

// import { cancelAllRequests } from '@/helpers/apiHelper';

export interface DatabaseProps {
  id: number | string | null;
  name: string | null;
  createdAt?: string;
  description?: string;
  engine?: string;
  timezone?: string;
  type?: string;
  updatedAt?: string;
}

export interface DataSetProps {
  id: number;
  databaseId: number;
  datasetType: 'DATASET';
  title: string;
  query: string;
  createdAt: string;
  updatedAt: string;
}

export interface DataTableProps {
  id: string;
  tableName: string;
  databaseId: number;
  datasetType: 'TABLE';
}

const isCancelledRequest = error =>
  isCancelledError(error) ||
  error?.code === 'ERR_CANCELED' ||
  error?.name === 'AbortError' ||
  error?.name === 'CanceledError';

const EmptyNote = ({ children }: { children: React.ReactNode }) => (
  <p className="m-0 rounded-xl border border-dashed border-border bg-background px-5 py-6 text-sm leading-6 break-keep text-muted-foreground">
    {children}
  </p>
);

const DataLayout = props => {
  const [, refresh] = useState(0);
  const scope = personalLibrarySessionScope();
  useEffect(() => {
    const changed = (event: StorageEvent) => {
      if (event.key === null || event.key === STORAGE_ACCESS_TOKEN || event.key === 'vm:editor-draft-auth:v1')
        refresh(value => value + 1);
    };
    window.addEventListener('storage', changed);
    return () => window.removeEventListener('storage', changed);
  }, []);
  return <ScopedDataLayout key={scope ?? 'signed-out'} {...props} scope={scope} />;
};
const ScopedDataLayout = props => {
  const { t } = useTranslation();
  const { isViewMode, setDataSet, scope } = props;
  const alert = useAlert();
  const snackbar = useAlert(SnackbarContext);
  const navigate = useNavigate();
  const { loading, showLoading, hideLoading } = useContext(LoadingContext);
  const queryClient = useQueryClient();
  const [selectedDatabase, setSelectedDatabase] = useState<DatabaseProps>({ id: null, name: null });
  const [selectedDataset, setSelectedDataset] = useState<DataSetProps | DataTableProps | null>(null);
  const [open, setOpen] = useState(false);
  const [gridData, setGridData] = useState<any[]>([]);
  const [gridColumns, setGridColumns] = useState<any[]>([]);
  const previewRequest = useRef(0);
  const mounted = useRef(true);
  const [deleteTarget, setDeleteTarget] = useState<SourceDeleteTarget | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [readersOf, setReadersOf] = useState<DatabaseProps | null>(null);
  const isCurrent = () => mounted.current && !!scope && personalLibrarySessionScope() === scope;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      previewRequest.current += 1;
    };
  }, []);

  /**
   * 데이터베이스 목록조회
   */
  const databaseListQuery = useQuery({
    queryKey: ['databases', scope, 'dataLayout'],
    enabled: !!scope,
    queryFn: async ({ signal }) => {
      const response = await DatabaseService.selectDatabaseList();
      if (signal.aborted || !isCurrent()) throw new Error('session changed');
      if (response.data?.status !== STATUS.SUCCESS || !Array.isArray(response.data.data)) throw new Error('invalid sources');
      return response.data.data;
    },
    retry: false,
    refetchOnWindowFocus: false,
  });
  const organization = useQuery({
    queryKey: ['enterprise-context', scope, 'dataLayout'],
    enabled: !!scope && !isViewMode,
    queryFn: ({ signal }) => fetchContext({ signal }),
    retry: false,
    refetchOnWindowFocus: false,
  });
  const databaseList = databaseListQuery.isError ? [] : databaseListQuery.data ?? [];
  const isDatabaseListFetching = databaseListQuery.isFetching;

  // 목록 로딩 후 첫 번째 데이터베이스 자동 선택
  useEffect(() => {
    if (!selectedDatabase.id && databaseList.length > 0) {
      setSelectedDatabase(databaseList[0]);
    }
  }, [databaseList]);

  /**
   * 선택된 데이터베이스의 dataset/table 목록조회
   */
  const {
    data: databaseInfo,
    isFetching: isDatabaseInfoFetching,
    isError: isDatabaseInfoError,
    error: databaseInfoError,
  } = useQuery({
    queryKey: ['database', selectedDatabase.id, scope],
    enabled: !!scope && !!selectedDatabase.id && !databaseListQuery.isError,
    queryFn: ({ signal }) =>
      DatabaseService.selectDatabase(selectedDatabase.id).then(response => {
        if (signal.aborted || !isCurrent()) throw new Error('session changed');
        if (response.data.status !== STATUS.SUCCESS) {
          throw Object.assign(new Error(response.data.message || t('common.dbFetchFailed')), { code: response.data.code });
        }
        return response.data.data;
      }),
    retry: false,
  });
  const datasetList: DataSetProps[] =
    !databaseListQuery.isError && !isDatabaseInfoError && Array.isArray(databaseInfo?.datasets) ? databaseInfo.datasets : [];
  const tableList: DataTableProps[] =
    !databaseListQuery.isError && !isDatabaseInfoError && Array.isArray(databaseInfo?.tables) ? databaseInfo.tables : [];

  const hasNoSource = databaseListQuery.isSuccess && databaseList.length === 0;
  const isInfoRead = !databaseListQuery.isError && !isDatabaseInfoError && !!databaseInfo;
  const cardGridClassName = isViewMode ? undefined : 'lg:grid-cols-2 xl:grid-cols-2';

  useEffect(() => {
    if (!isCurrent() || !selectedDatabase.id || (!isDatabaseInfoError && !databaseListQuery.isError)) return;
    previewRequest.current += 1;
    setGridData([]);
    setGridColumns([]);
    setSelectedDataset(null);
    if (!isCancelledRequest(databaseInfoError))
      alert.error(t(databaseInfoError?.['code'] === 'DATABASE_NO_TLS' ? 'dataSource.noTls' : 'common.dbFetchFailed'));
  }, [selectedDatabase.id, isDatabaseInfoError, databaseInfoError, databaseListQuery.isError]);

  useEffect(() => {
    if (isDatabaseListFetching || isDatabaseInfoFetching) showLoading();
    else hideLoading();
  }, [isDatabaseListFetching, isDatabaseInfoFetching]);

  const deleteDatasetMutation = useMutation({
    mutationFn: (id: number) => DatasetService.deleteDataset(id),
    onSuccess: () => {
      if (!isCurrent()) return;
      queryClient.invalidateQueries({ queryKey: ['database', selectedDatabase.id] });
      snackbar.success(t('data.dsDeleted'));
    },
  });

  const getData = selectedData => {
    if (!isCurrent()) return;
    let param;
    switch (selectedData?.datasetType) {
      case 'DATASET':
        const { id, ...rest } = selectedData;
        param = { ...rest, datasetId: id };
        break;
      case 'TABLE':
        param = { ...selectedData };
        break;
      default:
        return;
    }
    previewRequest.current += 1;
    const request = previewRequest.current;
    setGridData([]);
    setGridColumns([]);
    showLoading();
    DatabaseService.selectData(param)
      .then(response => {
        if (request !== previewRequest.current || !isCurrent()) return;
        if (response.data.status === STATUS.SUCCESS) {
          setGridData(response.data.data.datas);
          setGridColumns(createColumns(response.data.data.datas));
        } else {
          throw new Error(response.data.message || t('common.dbFetchFailed'));
        }
      })
      .catch(error => {
        if (request !== previewRequest.current || !isCurrent()) return;
        setGridData([]);
        setGridColumns([]);
        if (!isCancelledRequest(error)) alert.error(t('common.dbFetchFailed'));
      })
      .finally(() => {
        if (!isCurrent() || request !== previewRequest.current) return;
        hideLoading();
      });
  };

  const handleDatabaseClick = (item: DatabaseProps) => {
    if (!isCurrent()) return;
    if (item.id === selectedDatabase.id) return;
    previewRequest.current += 1;
    setGridData([]);
    setGridColumns([]);
    setSelectedDataset(null);
    setOpen(false);
    setSelectedDatabase(item);
  };

  const handleDatabaseRemove = (item: DatabaseProps) => {
    if (!isCurrent()) return;
    const id = Number(item.id);
    if (!Number.isSafeInteger(id) || id <= 0) return;
    setDeleteTarget({ id, title: item.name ?? `소스 #${id}` });
    setDeleteOpen(true);
  };

  const handleDataSetClick = (item: DataTableProps | DataSetProps) => {
    if (!isCurrent()) return;
    if (isViewMode) {
      setDataSet(item);
    } else {
      setOpen(true);
      getData(item);
    }
    setSelectedDataset(item);
  };

  const handleModifyClick = (item: DataTableProps | DataSetProps) => {
    if (!isCurrent()) return;
    if (item?.datasetType == 'DATASET') {
      navigate(`/data/set/modify/${item.id}`);
    } else {
      navigate(`/data/set/create/${item.databaseId}`, { state: item });
    }
  };

  const handleClose = () => {
    previewRequest.current += 1;
    setOpen(false);
    setGridData([]);
    setGridColumns([]);
    // if (loading) {
    //   // 진행되고 있는 모든 요청 취소
    //   cancelAllRequests();
    // }
  };

  const handleDataSetRemove = item => {
    if (!isCurrent()) return;
    alert.success(t('data.dsDeleteConfirm', { title: item.title }), {
      title: t('data.dsDeleteTitle'),
      closeCopy: t('data.cancel'),
      actions: [
        {
          copy: t('data.delete'),
          onClick: () => {
            if (isCurrent()) deleteDatasetMutation.mutate(item.id);
          },
        },
      ],
    });
  };

  return (
    <div
      className={
        isViewMode
          ? 'flex min-h-0 w-full flex-1 flex-col sm:flex-row'
          : cn('grid w-full min-w-0 gap-8', !hasNoSource && 'lg:grid-cols-[360px_minmax(0,1fr)]')
      }
    >
      <div
        className={cn(
          'flex min-w-0 flex-col gap-4',
          isViewMode && 'w-full px-4 py-6 sm:w-[404px] sm:flex-none sm:border-r sm:border-border sm:px-6',
        )}
      >
        <SettingsSection title={t('data.source')} description={t('data.sourceHint')}>
          {databaseListQuery.isError && (
            <p role="alert" className="m-0 text-sm">
              {t('data.listFailed')}{' '}
              <Button size="sm" variant="outline" onClick={() => void databaseListQuery.refetch()}>
                {t('data.retry')}
              </Button>
            </p>
          )}
          {hasNoSource ? (
            <SettingsCard className="flex flex-col items-center gap-2 px-6 py-12 text-center">
              <p className="m-0 text-base font-semibold">{t('data.empty')}</p>
              <p className="m-0 max-w-[46ch] leading-6 break-keep text-muted-foreground">{t('data.emptyHint')}</p>
              <Button asChild className="mt-3">
                <RouterLink to="/data/file">{t('data.uploadFile')}</RouterLink>
              </Button>
            </SettingsCard>
          ) : (
            <DatabaseCardList
              data={databaseList}
              selectedData={selectedDatabase}
              isViewMode={isViewMode}
              handleDataClick={handleDatabaseClick}
              handleDataRemove={handleDatabaseRemove}
              handleReaders={organization.data?.organization ? setReadersOf : undefined}
            />
          )}
        </SettingsSection>
        {!isViewMode && (
          <Button
            size="sm"
            variant="ghost"
            className="h-auto min-h-8 max-w-full self-start px-2 text-left font-normal whitespace-normal text-muted-foreground"
            disabled={!scope}
            onClick={() => {
              setDeleteTarget(null);
              setDeleteOpen(true);
            }}
          >
            {t('data.deleteHistory')}
          </Button>
        )}
      </div>

      {!hasNoSource && (
        <div
          className={cn(
            'flex min-w-0 flex-col gap-8',
            isViewMode
              ? 'min-h-0 w-full flex-1 bg-muted px-4 py-6 sm:w-[calc(100%-404px)] sm:px-6'
              : 'self-start rounded-2xl border border-border bg-card p-5 sm:p-6',
          )}
        >
          {!isViewMode && selectedDatabase.id && (
            <div className="flex min-w-0 flex-col gap-1">
              <p className="m-0 text-base leading-6 font-semibold wrap-anywhere">
                {t('data.inside', { name: selectedDatabase.name })}
              </p>
              <p className="m-0 text-[13px] leading-5 text-muted-foreground">{t('data.insideHint')}</p>
            </div>
          )}
          {isDatabaseInfoError && !databaseListQuery.isError && !isCancelledRequest(databaseInfoError) && (
            <EmptyNote>{t('data.insideFailed')}</EmptyNote>
          )}
          <SettingsSection
            title={t('data.dataset')}
            description={t('data.datasetHint')}
            action={
              !isViewMode &&
              selectedDatabase.id && (
                <Button asChild size="sm" variant="outline">
                  <RouterLink to={`/data/set/create/${selectedDatabase.id}`}>{t('data.addDataset')}</RouterLink>
                </Button>
              )
            }
          >
            {isInfoRead && datasetList.length === 0 ? (
              <EmptyNote>{t(isViewMode ? 'data.emptyDatasetsPick' : 'data.emptyDatasets')}</EmptyNote>
            ) : (
              <DatasetCardList
                isViewMode={isViewMode}
                className={cardGridClassName}
                data={datasetList}
                selectedData={selectedDataset}
                handleDataClick={handleDataSetClick}
                handleDataRemove={handleDataSetRemove}
                handleModifyClick={handleModifyClick}
              />
            )}
          </SettingsSection>
          <SettingsSection title={t('data.tableList')} description={t('data.tableHint')}>
            {isInfoRead && tableList.length === 0 ? (
              <EmptyNote>{t('data.emptyTables')}</EmptyNote>
            ) : (
              <DatasetCardList
                isTableView
                isViewMode={isViewMode}
                className={cardGridClassName}
                data={tableList}
                selectedData={selectedDataset}
                handleDataClick={handleDataSetClick}
                handleDataRemove={handleDataSetRemove}
                handleModifyClick={handleModifyClick}
              />
            )}
          </SettingsSection>
        </div>
      )}
      <ModalPopup
        open={open && !databaseListQuery.isError && !isDatabaseInfoError}
        handleClose={handleClose}
        title={selectedDataset && (selectedDataset?.['tableName'] || selectedDataset?.['title'])}
      >
        {loading ? (
          <Loading in={loading} className="static bg-transparent" />
        ) : (
          <DataGridWrapper>
            <DataGrid
              minBodyHeight={100}
              bodyHeight={'fitToParent'}
              data={gridData}
              columns={gridColumns}
              columnOptions={{
                resizable: true,
              }}
            />
          </DataGridWrapper>
        )}
      </ModalPopup>
      <Dialog open={!!readersOf} onOpenChange={open => !open && setReadersOf(null)}>
        <DialogContent className="max-h-[90vh] min-w-0 overflow-y-auto">
          <DialogTitle className="pr-8 break-words">
            {t('sourceReaders.title')} · {readersOf?.name}
          </DialogTitle>
          <DialogDescription>{t('sourceReaders.hint')}</DialogDescription>
          {readersOf && <SourceReaders sourceId={Number(readersOf.id)} />}
        </DialogContent>
      </Dialog>
      <SourceDeleteDialog
        target={deleteTarget}
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        onDeleted={receipt => {
          if (!isCurrent()) return;
          if (Number(selectedDatabase.id) === receipt.sourceId) {
            previewRequest.current += 1;
            setSelectedDatabase({ id: null, name: null });
            setSelectedDataset(null);
            setGridData([]);
            setGridColumns([]);
            setOpen(false);
          }
          void queryClient.invalidateQueries({ queryKey: ['databases'] });
          void queryClient.invalidateQueries({ queryKey: ['database', receipt.sourceId] });
          snackbar.success(t(receipt.cleanup.status === 'complete' ? 'data.sourceDeleted' : 'data.sourceDeletedFilesLeft'));
        }}
      />
    </div>
  );
};

export default DataLayout;
