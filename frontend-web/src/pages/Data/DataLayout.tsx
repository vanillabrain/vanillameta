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
import ModalPopup from '@/components/ModalPopup';
import { createColumns } from '@/utils/util';
import DataGrid, { DataGridWrapper } from '@/components/datagrid';
import { cn } from '@/lib/utils';
import IconAdd from '@/assets/images/icon/ic-add.svg?react';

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

const sectionTitleClassName = 'text-base font-semibold text-foreground';

/** 카드 목록 헤더의 등록 이동 버튼(기존 AddButton과 같은 아이콘 버튼 규격). */
const AddLinkButton = ({ to, label, className }: { to: string; label: string; className?: string }) => (
  <Button asChild size="icon-xs" aria-label={label} className={cn('min-w-0', className)}>
    <RouterLink to={to}>
      <IconAdd />
    </RouterLink>
  </Button>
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
    <div className="flex min-h-0 w-full flex-1 flex-col sm:flex-row">
      <div className="flex w-full flex-col px-4 py-6 sm:w-[404px] sm:flex-none sm:border-r sm:border-border sm:px-6">
        <div className="mb-4 flex flex-row flex-wrap items-center gap-3">
          <span className={sectionTitleClassName}>{t('data.source')}</span>
          {isViewMode ? null : (
            <>
              <AddLinkButton to="source/create" label={t('data.addSource')} />
              <Button asChild size="sm" variant="outline" className="min-w-0">
                <RouterLink to="file">{t('data.fileAnalysis')}</RouterLink>
              </Button>
              <Button asChild size="sm" variant="outline" className="min-w-0">
                <RouterLink to="metric">{t('data.metric')}</RouterLink>
              </Button>
            </>
          )}
        </div>
        {!isViewMode && (
          <Button
            size="sm"
            variant="outline"
            className="mb-3 min-w-0 whitespace-normal text-sm"
            disabled={!scope}
            onClick={() => {
              setDeleteTarget(null);
              setDeleteOpen(true);
            }}
          >
            소스 삭제·파일 정리 기록
          </Button>
        )}
        {databaseListQuery.isError && (
          <p role="alert">
            소스 목록을 읽지 못했습니다.{' '}
            <Button size="sm" variant="outline" onClick={() => void databaseListQuery.refetch()}>
              목록 다시 읽기
            </Button>
          </p>
        )}
        <DatabaseCardList
          data={databaseList}
          selectedData={selectedDatabase}
          isViewMode={isViewMode}
          handleDataClick={handleDatabaseClick}
          handleDataRemove={handleDatabaseRemove}
          handleReaders={organization.data?.organization ? setReadersOf : undefined}
        />
      </div>

      <div className="flex min-h-0 w-full flex-1 flex-col bg-muted sm:w-[calc(100%-404px)]">
        <div className="flex w-full flex-col px-4 pt-6 pb-2 sm:px-6">
          <div className="mb-4 flex flex-row flex-wrap items-center gap-3">
            <span className={sectionTitleClassName}>{t('data.dataset')}</span>
            {isViewMode ? null : <AddLinkButton to={`set/create/${selectedDatabase.id}`} label={t('data.addDataset')} />}
          </div>
          <DatasetCardList
            isViewMode={isViewMode}
            data={datasetList}
            selectedData={selectedDataset}
            handleDataClick={handleDataSetClick}
            handleDataRemove={handleDataSetRemove}
            handleModifyClick={handleModifyClick}
          />
        </div>
        <div className="flex min-h-0 w-full flex-1 flex-col px-4 pt-4 pb-6 sm:px-6">
          <div className="mb-4 flex flex-row flex-wrap items-center gap-3">
            <span className={sectionTitleClassName}>{t('data.tableList')}</span>
          </div>
          <DatasetCardList
            isTableView
            isViewMode={isViewMode}
            data={tableList}
            selectedData={selectedDataset}
            handleDataClick={handleDataSetClick}
            handleDataRemove={handleDataSetRemove}
            handleModifyClick={handleModifyClick}
          />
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
        </div>
      </div>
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
          snackbar.success('소스 metadata 삭제를 확인했습니다. 관리 파일 정리 상태를 확인해 주세요.');
        }}
      />
    </div>
  );
};

export default DataLayout;
