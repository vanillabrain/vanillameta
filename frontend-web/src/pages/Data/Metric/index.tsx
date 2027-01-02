import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useAlert } from 'react-alert';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import PageTitleBox from '@/components/PageTitleBox';
import DataGrid from '@/components/datagrid';
import Seo from '@/seo/Seo';
import { Button } from '@/components/ui/button';
import { SettingsCard } from '@/components/settings/SettingsPage';
import { Dialog, DialogContent, DialogFooter, DialogTitle } from '@/components/ui/dialog';
import { Field, FieldLabel } from '@/components/ui/field';
import { Notice } from '@/components/ui/notice';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { TextField } from '@/components/ui/text-field';
import DeleteButton from '@/components/button/DeleteButton';
import type { ListedMetric } from '@/api/companyMetricService';
import { calculationOf, proposalIn } from '@/api/metricProposal';
import MetricService, { MetricDefinition } from '@/api/metricService';
import ChangeMetric from './ChangeMetric';
import CompanyMetricForm from './CompanyMetricForm';
import CompanyMetricValues, { companyTable } from './CompanyMetricValues';
import ProposedMetric from './ProposedMetric';
import MetricDeleteDialog, { MetricDeleteTarget } from './MetricDeleteDialog';
import { personalLibrarySessionScope } from '@/api/personalLibraryService';
import { STORAGE_ACCESS_TOKEN } from '@/helpers/authHelper';
import DatabaseService from '@/api/databaseService';
import { createColumns } from '@/utils/util';
import { SnackbarContext } from '@/contexts/AlertContext';

/** A saved sum, count or average, of a company database or a file. */
const isChangeable = ({ definition, aggregation }: { definition?: string | null; aggregation: string }) =>
  !!definition && ['SUM', 'COUNT', 'AVG'].includes(aggregation);

type Aggregation = MetricDefinition['aggregation'];

/** 지표 폼에서 문자열로만 입력되는 필드. */
type TextFieldKey = 'name' | 'description' | 'tableName' | 'expression' | 'groupBy';

const AGGREGATIONS: Aggregation[] = ['SUM', 'AVG', 'COUNT', 'MIN', 'MAX', 'COUNT_DISTINCT'];

/** Radix select는 문자열을 돌려주므로 알려진 집계 함수만 통과시켜 유니온을 좁힌다. */
const isAggregation = (value: string): value is Aggregation => (AGGREGATIONS as readonly string[]).includes(value);

/** Radix select items only carry string values; keep the unset choice addressable. */
const SELECT_UNSET = '__none__';

const EMPTY_FORM: MetricDefinition = {
  name: '',
  description: '',
  databaseId: 0,
  tableName: '',
  aggregation: 'SUM',
  expression: '',
  groupBy: '',
};

/**
 * 재사용 가능한 지표 정의 관리 페이지
 */
const Metric = () => {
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
  return <MetricWorkspace key={scope ?? 'signed-out'} scope={scope} />;
};
const MetricWorkspace = ({ scope }: { scope: string | null }) => {
  const { t } = useTranslation();
  const alert = useAlert();
  const snackbar = useAlert(SnackbarContext);
  const queryClient = useQueryClient();
  const databaseLabelId = useId();
  const aggregationLabelId = useId();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [form, setForm] = useState<MetricDefinition>(EMPTY_FORM);
  const [evalResult, setEvalResult] = useState<{ id: number; name: string; rows: any[] } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<MetricDeleteTarget | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [companyOpen, setCompanyOpen] = useState(false);
  const [company, setCompany] = useState<ListedMetric | null>(null);
  const [changing, setChanging] = useState<{ id: number; databaseId: number } | null>(null);
  const { hash, pathname } = useLocation();
  const navigate = useNavigate();
  const proposal = useMemo(() => proposalIn(hash), [hash]);
  const closeCompany = () => {
    setCompanyOpen(false);
    setChanging(null);
    // Or a reload would open the same proposal again, and make the metric twice.
    if (hash) navigate(pathname, { replace: true });
  };
  const mounted = useRef(true);
  const evaluation = useRef(0);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const isCurrent = () => mounted.current && !!scope && personalLibrarySessionScope() === scope;
  const readList = async (load: () => Promise<any>, signal: AbortSignal) => {
    const res = await load();
    if (signal.aborted || !isCurrent()) throw new Error('session changed');
    if (res.data?.status !== 'SUCCESS' || !Array.isArray(res.data.data)) throw new Error('invalid list');
    return res.data.data;
  };

  const metricQuery = useQuery({
    queryKey: ['metrics', scope],
    queryFn: ({ signal }) => readList(() => MetricService.selectMetrics(), signal),
    enabled: !!scope,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const metrics = metricQuery.isError ? [] : metricQuery.data ?? [];
  const databaseQuery = useQuery({
    queryKey: ['databases', 'metric', scope],
    queryFn: ({ signal }) => readList(() => DatabaseService.selectDatabaseList(), signal),
    enabled: !!scope,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const databases = databaseQuery.isError ? [] : databaseQuery.data ?? [];
  const hasNoData = databaseQuery.isSuccess && databases.length === 0;
  const createMutation = useMutation({
    mutationFn: (data: MetricDefinition) => MetricService.createMetric(data),
  });

  const handleCreate = () => {
    if (!isCurrent() || createMutation.isPending) return;
    if (!form.name || !form.databaseId || !form.tableName || !form.expression) {
      alert.error(t('metric.form.required'));
      return;
    }
    createMutation.mutate(
      { ...form, groupBy: form.groupBy || undefined },
      {
        onSuccess: res => {
          if (!isCurrent()) return;
          if (res.data?.status === 'SUCCESS') {
            void queryClient.invalidateQueries({ queryKey: ['metrics'] });
            snackbar.success(t('metric.form.created'));
            setDialogOpen(false);
            setForm(EMPTY_FORM);
          } else {
            alert.error(res.data?.message || t('metric.form.createFailed'));
          }
        },
        onError: () => {
          if (isCurrent()) alert.error(t('metric.form.createFailed'));
        },
      },
    );
  };

  const handleEvaluate = async (metric: any) => {
    if (!isCurrent()) return;
    evaluation.current += 1;
    const attempt = evaluation.current;
    setCompany(metric.definition ? metric : null);
    if (metric.definition) {
      setEvalResult(null);
      return;
    }
    try {
      const res = await MetricService.evaluateMetric(metric.id);
      if (!isCurrent() || attempt !== evaluation.current) return;
      if (res.data?.status === 'SUCCESS') {
        const rows = res.data.data?.result ?? [];
        setEvalResult({ id: metric.id, name: metric.name, rows: Array.isArray(rows) ? rows : [rows] });
      } else {
        alert.error(res.data?.message || t('metric.form.evalFailed'));
      }
    } catch (e: any) {
      if (isCurrent() && attempt === evaluation.current) alert.error(t('metric.form.evalFailed'));
    }
  };

  const set = (key: TextFieldKey) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
    setForm(prev => ({ ...prev, [key]: e.target.value }));

  const calculation = (m: any) => {
    const { aggregation, expression: column, columnLabel, tableName, groupBy, groupByLabel } = m;
    if (isChangeable(m)) return calculationOf(t, { ...companyTable(m), aggregation, column, columnLabel });
    const words = t(`metric.calc.${aggregation}`, { column: columnLabel ?? column });
    const whole = t('metric.proposal.inTable', { table: tableName, words });
    return groupBy ? t('metric.calc.by', { calculation: whole, by: groupByLabel ?? groupBy }) : whole;
  };
  const proposed = !!proposal && proposal !== 'broken';
  const showValue = (metric: ListedMetric) => {
    closeCompany();
    evaluation.current += 1;
    setEvalResult(null);
    setCompany(metric);
  };
  const companyForm = {
    scope,
    onClose: closeCompany,
    onMade: (made: ListedMetric) => {
      if (!isCurrent()) return;
      void queryClient.invalidateQueries({ queryKey: ['metrics'] });
      // The value that is shown may be of the calculation before.
      void queryClient.invalidateQueries({ queryKey: ['company-metric', scope, 'values'] });
      snackbar.success(t(changing ? 'metric.change.saved' : 'metric.form.created'));
      showValue(made);
    },
  };

  return (
    <PageTitleBox
      upperTitle={t('nav.data')}
      upperTitleLink="/data"
      title={t('metric.title')}
      button={
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" disabled={!scope} onClick={() => setCompanyOpen(true)}>
            {t('metric.company.add')}
          </Button>
          <Button disabled={!scope} onClick={() => setDialogOpen(true)}>
            {t('metric.add')}
          </Button>
        </div>
      }
      contained
    >
      <Seo title={t('metric.title')} />
      <div className="flex min-w-0 flex-col gap-6">
        <p className="m-0 max-w-[68ch] text-sm leading-6 break-keep text-muted-foreground">{t('metric.description')}</p>

        {proposal === 'broken' && <Notice severity="warning">{t('metric.proposal.broken')}</Notice>}
        {metricQuery.isError && (
          <p role="alert">
            {t('metric.listFailed')}{' '}
            <Button size="sm" variant="outline" onClick={() => void metricQuery.refetch()}>
              {t('data.retry')}
            </Button>
          </p>
        )}
        {metricQuery.isSuccess && metrics.length === 0 && (
          <SettingsCard className="flex flex-col items-center gap-2 px-6 py-12 text-center">
            <p className="m-0 text-base font-semibold">{t('metric.empty')}</p>
            <p className="m-0 max-w-[46ch] leading-6 break-keep text-muted-foreground">
              {t(hasNoData ? 'metric.emptyNoData' : 'metric.emptyHint')}
            </p>
            {hasNoData ? (
              <Button asChild className="mt-3">
                <Link to="/data/source/create">{t('data.addSource')}</Link>
              </Button>
            ) : (
              <Button className="mt-3" onClick={() => setDialogOpen(true)}>
                {t('metric.addFirst')}
              </Button>
            )}
          </SettingsCard>
        )}

        <ul className="grid list-none grid-cols-1 gap-3 p-0 xl:grid-cols-2">
          {metrics.map((m: any) => (
            <li key={m.id} className="min-w-0 list-none">
              <SettingsCard className="h-full p-4 sm:p-5">
                <div className="flex flex-col items-stretch justify-between gap-3 sm:flex-row sm:items-center">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold [overflow-wrap:anywhere]">{m.name}</p>
                    <p className="mt-1 text-xs text-muted-foreground [overflow-wrap:anywhere]">
                      {calculation(m)}
                      {m.description && m.description !== m.name && !m.name.startsWith(`${m.description} · `)
                        ? ` · ${m.description}`
                        : ''}
                    </p>
                  </div>
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <Button
                      aria-label={t('metric.evaluateNamed', { name: m.name })}
                      size="sm"
                      variant="outline"
                      onClick={() => handleEvaluate(m)}
                    >
                      {t('metric.evaluate')}
                    </Button>
                    {isChangeable(m) && (
                      <Button
                        aria-label={t('metric.change.openNamed', { name: m.name })}
                        size="sm"
                        variant="outline"
                        onClick={() => setChanging(m)}
                      >
                        {t('metric.change.open')}
                      </Button>
                    )}
                    <DeleteButton
                      aria-label={t('data.deleteItem', { name: m.name })}
                      title={t('data.delete')}
                      size="icon-sm"
                      width="20"
                      height="20"
                      onClick={() => {
                        setDeleteTarget({ id: m.id, title: m.name });
                        setDeleteOpen(true);
                      }}
                    />
                  </div>
                </div>
              </SettingsCard>
            </li>
          ))}
        </ul>

        {evalResult && !metricQuery.isError && (
          <div role="region" aria-label={t('metric.evalResult', { name: evalResult.name })} tabIndex={0}>
            <p role="status" className="mb-2 text-sm font-semibold">
              {t('metric.evalResult', { name: evalResult.name })}
            </p>
            {evalResult.rows.length > 0 ? (
              <DataGrid
                minBodyHeight={150}
                bodyHeight={300}
                data={evalResult.rows}
                columns={createColumns(evalResult.rows)}
                columnOptions={{ resizable: true }}
              />
            ) : (
              <span className="text-sm text-muted-foreground">{t('metric.noResult')}</span>
            )}
          </div>
        )}
        {company && !metricQuery.isError && <CompanyMetricValues key={company.id} metric={company} scope={scope} />}
      </div>

      <MetricDeleteDialog
        target={deleteTarget}
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        onDeleted={receipt => {
          if (!isCurrent()) return;
          evaluation.current += 1;
          setEvalResult(previous => (previous?.id === receipt.metricId ? null : previous));
          setCompany(previous => (previous?.id === receipt.metricId ? null : previous));
          void queryClient.invalidateQueries({ queryKey: ['metrics'] });
        }}
      />
      <Dialog open={companyOpen || proposed || !!changing} onOpenChange={next => !next && closeCompany()}>
        <DialogContent showCloseButton={false} className="max-h-[90vh] overflow-y-auto sm:max-w-[600px]">
          <DialogTitle>
            {t(changing ? 'metric.change.title' : proposed ? 'metric.proposal.title' : 'metric.company.add')}
          </DialogTitle>
          {changing ? (
            <ChangeMetric key={changing.id} metric={changing} {...companyForm} />
          ) : proposed ? (
            <ProposedMetric key={hash} proposal={proposal} onShow={showValue} {...companyForm} />
          ) : (
            <CompanyMetricForm {...companyForm} />
          )}
        </DialogContent>
      </Dialog>
      <Dialog
        open={dialogOpen}
        onOpenChange={next => {
          if (!next) setDialogOpen(false);
        }}
      >
        <DialogContent showCloseButton={false} className="sm:max-w-[600px]">
          <DialogTitle>{t('metric.add')}</DialogTitle>
          <div className="flex flex-col gap-4">
            <TextField autoFocus label={t('metric.form.name')} value={form.name} onChange={set('name')} required />
            <TextField label={t('metric.form.description')} value={form.description} onChange={set('description')} />
            <Field className="min-w-0">
              <FieldLabel id={databaseLabelId}>
                {t('metric.form.database')}
                <span aria-hidden="true"> *</span>
              </FieldLabel>
              <Select
                value={form.databaseId ? String(form.databaseId) : SELECT_UNSET}
                onValueChange={next => setForm(prev => ({ ...prev, databaseId: Number(next) }))}
              >
                <SelectTrigger aria-labelledby={databaseLabelId} className="w-full bg-background">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  {databases.map((db: any) => (
                    <SelectItem key={String(db.id)} value={String(db.id)}>
                      {db.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <TextField label={t('metric.form.table')} value={form.tableName} onChange={set('tableName')} required />
            <div className="flex flex-col gap-4 sm:flex-row">
              <Field className="min-w-0 sm:w-[180px] sm:flex-none">
                <FieldLabel id={aggregationLabelId}>
                  {t('metric.form.aggregation')}
                  <span aria-hidden="true"> *</span>
                </FieldLabel>
                <Select
                  value={form.aggregation}
                  onValueChange={next => {
                    if (!isAggregation(next)) return;
                    setForm(prev => ({ ...prev, aggregation: next }));
                  }}
                >
                  <SelectTrigger aria-labelledby={aggregationLabelId} className="w-full bg-background">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent position="popper">
                    {AGGREGATIONS.map(a => (
                      <SelectItem key={a} value={a}>
                        {t(`metric.form.calc.${a}`)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              <TextField
                className="min-w-0 flex-1"
                label={t('metric.form.expression')}
                value={form.expression}
                onChange={set('expression')}
                required
              />
            </div>
            <TextField label={t('metric.form.groupBy')} value={form.groupBy} onChange={set('groupBy')} />
          </div>
          <DialogFooter className="gap-2">
            <Button variant="ghost" onClick={() => setDialogOpen(false)}>
              {t('metric.form.cancel')}
            </Button>
            <Button onClick={handleCreate} disabled={createMutation.isPending}>
              {t('metric.form.create')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </PageTitleBox>
  );
};

export default Metric;
