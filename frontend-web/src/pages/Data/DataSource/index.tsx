import React, { useContext, useEffect, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { useAlert } from 'react-alert';
import { useTranslation } from 'react-i18next';

import PageTitleBox from '@/components/PageTitleBox';
import ImgCardList from '@/components/ImgCardList';
import ConfirmCancelButton from '@/components/button/ConfirmCancelButton';
import { Button } from '@/components/ui/button';
import { Notice } from '@/components/ui/notice';
import { SettingsCard, SettingsSection } from '@/components/settings/SettingsPage';
import DatabaseService from '@/api/databaseService';
import { STATUS } from '@/constant';
import { getDatabaseIcon } from '@/widget/utils/iconUtil';
import { fileReplacementPath } from '@/utils/fileReplacement';
import DatabaseForm, { TLS_UNCHECKED } from '@/pages/Data/DataSource/form/DatabaseForm';
import BigQueryDatabaseForm from '@/pages/Data/DataSource/form/BigQueryDatabaseForm';
import { SnackbarContext } from '@/contexts/AlertContext';
import { LoadingContext } from '@/contexts/LoadingContext';
import SnowflakeDatabaseForm from '@/pages/Data/DataSource/form/SnowflakeDatabaseForm';
import OracleDatabaseForm from '@/pages/Data/DataSource/form/OracleDatabaseForm';

/** Engines that read a file of this server. They are always listed. */
const FILE_ENGINES = ['duckdb', 'sqlite', 'sqlite3', 'better-sqlite3'];

const REASONS = { DATABASE_NO_TLS: 'dataSource.noTls', DATABASE_NEEDS_TLS: 'dataSource.needsTls' };

const buildFormData = databaseInfo => {
  const temp: any = {
    name: databaseInfo.name,
    type: databaseInfo.type,
  };
  if (databaseInfo.type === 'sqlite') {
    temp.sqlite = { filename: databaseInfo.connectionConfig.filename };
  } else if (databaseInfo.type === 'bigquery') {
    temp.bigquery = {
      projectId: databaseInfo.connectionConfig.projectId,
      keyFilename: databaseInfo.connectionConfig.keyFilename,
      schema: databaseInfo.connectionConfig.schema,
    };
  } else if (databaseInfo.type === 'oracle') {
    temp.oracle = {
      host: databaseInfo.connectionConfig.host,
      port: Number(databaseInfo.connectionConfig.port),
      user: databaseInfo.connectionConfig.user,
      database: databaseInfo.connectionConfig.database,
      instanceName: databaseInfo.connectionConfig.instanceName,
      fetchAsString: databaseInfo.connectionConfig.fetchAsString,
      requestTimeout: databaseInfo.connectionConfig.requestTimeout,
    };
  } else if (databaseInfo.type === 'snowflake') {
    temp.snowflake = {
      account: databaseInfo.connectionConfig.account,
      username: databaseInfo.connectionConfig.username,
      database: databaseInfo.connectionConfig.database,
      application: databaseInfo.connectionConfig.application,
      schema: databaseInfo.connectionConfig.schema,
      warehouse: databaseInfo.connectionConfig.warehouse,
    };
  } else {
    temp.default = {
      host: databaseInfo.connectionConfig.host,
      port: Number(databaseInfo.connectionConfig.port),
      user: databaseInfo.connectionConfig.user,
      database: databaseInfo.connectionConfig.database,
      ssl: databaseInfo.connectionConfig.ssl,
    };
  }
  return temp;
};

function DataSource() {
  const { t } = useTranslation();
  const { sourceId } = useParams();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const alert = useAlert();
  const snackbar = useAlert(SnackbarContext);
  const { showLoading, hideLoading } = useContext(LoadingContext);

  const [isConnected, setIsConnected] = useState(false);
  const [dataType, setDataType] = useState(null);
  const isModifyMode = pathname.indexOf('modify') > 0 && !!sourceId;
  const { data: typeList = [] } = useQuery({
    queryKey: ['databaseTypes'],
    queryFn: () =>
      DatabaseService.selectDatabaseTypeList().then(response => {
        const list = response.data.data;
        list.map(item => (item.icon = getDatabaseIcon(item.type)));
        return list;
      }),
  });
  const { data: savedDatabase, error: sourceError } = useQuery({
    queryKey: ['databaseInfo', sourceId],
    queryFn: () => DatabaseService.selectDatabaseInfo(sourceId).then(response => response.data.data.databaseInfo),
    enabled: isModifyMode,
    retry: false,
  });
  const [formData, setFormData] = useState<any>({
    type: '',
    name: '',
    default: {
      host: '',
      port: null,
      user: '',
      password: '',
      database: '',
    },
    sqlite: {
      // name: '',
      filename: '',
    },
    bigquery: {
      // name: '',
      projectId: '',
      filename: '',
      database: '',
    },
    oracle: {
      // name: '',
      host: '',
      port: null,
      user: '',
      password: '',
      database: '',
      instanceName: '',
      fetchAsString: '',
      requestTimeout: '',
    },
    snowflake: {
      // name: '',
      account: '',
      username: '',
      password: '',
      database: '',
      application: '',
      schema: '',
      warehouse: '',
    },
  });

  /**
   * 수정일 경우 데이터베이스 정보 조회
   */
  useEffect(() => {
    getType();
  }, [typeList, formData.type]);

  useEffect(() => {
    if (savedDatabase) setFormData(buildFormData(savedDatabase));
  }, [savedDatabase]);

  // Another host, password or encryption has to be tested before it is saved.
  useEffect(() => setIsConnected(false), [formData.default]);

  const testConnect = item => {
    // On a phone the last answer would lie over the next one.
    snackbar.removeAll();
    showLoading();
    const param = {
      name: item.name,
      description: item.name,
      connectionConfig: item,
      engine: dataType.engine,
    };
    DatabaseService.testConnection(param)
      .then(response => {
        if (response.data.status === STATUS.SUCCESS) {
          setIsConnected(true);
          snackbar.success(t('dataSource.connectOk'));
        } else {
          setIsConnected(false);
          snackbar.error(t(REASONS[response.data.code] ?? 'dataSource.connectFail'));
        }
      })
      .catch(error => {
        setIsConnected(false);
        snackbar.error(t(error?.response?.status === 403 ? 'dataSource.typeUnavailable' : 'dataSource.connectFail'));
      })
      .finally(() => {
        hideLoading();
      });
  };

  const getType = () => {
    if (typeList.length > 0 && formData.type) {
      const type = typeList.filter(item => item.type === formData.type);
      setDataType(type[0]);
    }
  };

  const getFormComponentType = () => {
    switch (dataType.type) {
      case 'sqlite':
        return 'sqlite';
      case 'bigquery':
        return 'bigquery';
      case 'oracle':
        return 'oracle';
      case 'snowflake':
        return 'snowflake';
      default:
        return 'default';
    }
  };

  const handleSaveClick = () => {
    const param = {
      name: formData.name,
      description: formData.name,
      type: dataType.type,
      engine: dataType.engine,
      connectionConfig: formData[getFormComponentType()],
    };

    // 숫자 형변환
    if (param?.connectionConfig?.port) {
      param.connectionConfig.port = Number(param.connectionConfig.port);
    }

    alert.success(t('dataSource.saveConfirm', { mode: isModifyMode ? t('dataset.modify') : t('dataset.create') }), {
      closeCopy: t('data.cancel'),
      actions: [
        {
          copy: t('data.confirm'),
          onClick: () => {
            showLoading();
            if (isModifyMode) {
              DatabaseService.updateDatabase(sourceId, param)
                .then(response => {
                  if (response.data.status === STATUS.SUCCESS) {
                    navigate('/data');
                    snackbar.success(t('dataSource.modified'));
                  } else {
                    alert.error(t('dataSource.saveFailed'));
                  }
                })
                .finally(() => {
                  hideLoading();
                });
            } else {
              DatabaseService.createDatabase(param)
                .then(response => {
                  if (response.data.status === STATUS.SUCCESS) {
                    navigate('/data');
                    snackbar.success(t('dataSource.created'));
                  } else {
                    alert.error(t('dataSource.saveFailed'));
                  }
                })
                .finally(() => {
                  hideLoading();
                });
            }
          },
        },
      ],
    });
  };

  const handleTypeClick = item => {
    if (item.type === formData.type) return;
    setDataType(item);
    setIsConnected(false);
    // The server keeps a choice of encryption for these two drivers.
    setFormData({ type: item.type, ...(['pg', 'mysql2'].includes(item.engine) && { default: { ssl: TLS_UNCHECKED } }) });
  };

  const onlyFiles = typeList.length > 0 && typeList.every(({ engine }) => FILE_ENGINES.includes(engine));

  const handleCancelClick = () => {
    navigate('/data');
  };

  const fileSourceGuide = () => (
    <Notice severity="info" className="flex flex-wrap items-center gap-3">
      <span className="break-words">{t('dataSource.managedFile')}</span>
      <Button variant="ghost" size="sm" onClick={() => navigate('/data/file')}>
        {t('dataSource.uploadFile')}
      </Button>
    </Notice>
  );

  const dbType = () => {
    switch (dataType?.type) {
      case 'sqlite':
        return fileSourceGuide();
      case 'bigquery':
        return <BigQueryDatabaseForm testConnect={testConnect} formData={formData} setFormData={setFormData} />;
      case 'oracle':
        return <OracleDatabaseForm testConnect={testConnect} formData={formData} setFormData={setFormData} />;
      case 'snowflake':
        return <SnowflakeDatabaseForm testConnect={testConnect} formData={formData} setFormData={setFormData} />;
      case undefined:
        return (
          <p className="flex min-h-40 items-center justify-center rounded-2xl border border-dashed border-border bg-background px-4 text-sm text-muted-foreground">
            {t('dataSource.selectType')}
          </p>
        );
      default:
        return <DatabaseForm testConnect={testConnect} formData={formData} setFormData={setFormData} />;
    }
  };

  return (
    <PageTitleBox
      upperTitle={t('nav.data')}
      upperTitleLink="/data"
      title={t('dataSource.title')}
      button={
        <ConfirmCancelButton
          confirmProps={{ disabled: !isConnected, onClick: handleSaveClick }}
          cancelProps={{ onClick: handleCancelClick }}
        />
      }
      contained
    >
      {isModifyMode && sourceError ? (
        <Notice severity="error" className="flex flex-wrap items-center gap-3">
          <span className="break-words">{t('dataSource.accessUnavailable')}</span>
          <Button variant="ghost" size="sm" onClick={() => navigate('/data')}>
            {t('data.cancel')}
          </Button>
        </Notice>
      ) : savedDatabase?.engine === 'duckdb' ? (
        <Navigate to={fileReplacementPath(sourceId)} replace />
      ) : savedDatabase && FILE_ENGINES.includes(savedDatabase.engine) ? (
        fileSourceGuide()
      ) : isModifyMode &&
        savedDatabase &&
        typeList.length > 0 &&
        !typeList.some(item => item.type === savedDatabase.type) ? (
        <Notice severity="info" className="flex flex-wrap items-center gap-3">
          <span className="break-words">{t('dataSource.typeUnavailable')}</span>
          <Button variant="ghost" size="sm" onClick={() => navigate('/data')}>
            {t('data.cancel')}
          </Button>
        </Notice>
      ) : (
        <div className="flex w-full min-w-0 flex-col gap-8">
          {!isModifyMode && (
            <SettingsCard className="flex flex-wrap items-center justify-between gap-4 p-5 sm:p-6">
              <div className="flex min-w-0 flex-1 basis-64 flex-col gap-1">
                <h2 className="m-0 text-base leading-6 font-semibold">{t('dataSource.fileTitle')}</h2>
                <p className="m-0 leading-6 break-keep text-muted-foreground">{t('dataSource.fileHint')}</p>
                {onlyFiles && <p className="m-0 leading-6 break-keep text-muted-foreground">{t('dataSource.onlyFiles')}</p>}
              </div>
              <Button asChild variant={onlyFiles ? 'default' : 'outline'}>
                <Link to="/data/file">{t('dataSource.uploadFile')}</Link>
              </Button>
            </SettingsCard>
          )}
          <SettingsSection title={t('dataSource.step1')}>
            <ImgCardList
              data={typeList}
              selectedType={dataType}
              setSelectedType={setDataType}
              handleTypeClick={handleTypeClick}
            />
          </SettingsSection>
          <SettingsSection title={t('dataSource.step2')} description={t('dataSource.step2Hint')}>
            {dbType()}
          </SettingsSection>
        </div>
      )}
    </PageTitleBox>
  );
}

export default DataSource;
