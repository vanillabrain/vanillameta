import React, { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import ConfirmDelete from '@/components/ConfirmDelete';
import { Button } from '@/components/ui/button';
import { ReloadButton } from '@/components/settings/SettingsPage';
import { artifactListNavigation } from '@/helpers/artifactNavigation';
import { reportApi } from './reportApi';
import { useProtectedReport } from './useProtectedReport';
import './reports.css';

const loadReports = async (signal: AbortSignal) => {
  const [reports, unavailable] = await Promise.all([reportApi.list(signal), reportApi.unavailable(signal)]);
  return { reports, unavailable };
};

export default function Reports() {
  const navigation = artifactListNavigation(useLocation());
  const { state, boundary, reload } = useProtectedReport(loadReports);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const remove = async (id: string) => {
    setBusy(true);
    setFailure('');
    try {
      await reportApi.remove(id);
    } catch (error) {
      const { response, message } = error as { response?: { status: number }; message?: string };
      // The answer can be lost after the report is gone, so the reloaded list decides.
      if (!response) setFailure('삭제됐는지 확인하지 못했습니다. 목록에 보고서가 남아 있으면 다시 삭제해 주세요.');
      else if (response.status !== 404) setFailure(`보고서를 삭제하지 못했습니다. ${message ?? ''}`);
    } finally {
      setBusy(false);
      reload();
    }
  };
  const deleteButton = (id: string, name: string) => (
    <ConfirmDelete
      label={`${name} 삭제`}
      title={`‘${name}’ 삭제`}
      description="이 보고서를 삭제할까요? 모든 저장 버전과 댓글이 함께 지워지고, 공유받은 직원도 더 이상 볼 수 없습니다. 되돌릴 수 없습니다."
      busy={busy}
      onConfirm={() => void remove(id)}
    />
  );
  return (
    <main className="private-reports contained flex-1 bg-background text-foreground">
      <div className="flex items-center justify-between gap-4">
        <div className="flex min-w-0 flex-wrap items-center gap-2.5 text-sm text-muted-foreground">
          <Link to={navigation.listHref} className="font-medium">
            아티팩트
          </Link>
          <span aria-hidden="true">/</span>
          <h1 className="text-foreground">내 보고서</h1>
        </div>
        <ReloadButton label="목록 새로고침" onClick={reload} />
      </div>
      <p className="mt-1 text-sm text-muted-foreground">
        글과 그때의 숫자를 함께 저장한 보고서입니다. 받은 보고서는 아티팩트의 ‘공유받음’에 있습니다.
      </p>
      {failure && <p role="alert">{failure}</p>}
      {state.kind === 'loading' && <p role="status">보고서를 불러오는 중입니다.</p>}
      {state.kind === 'error' && <p role="alert">{state.message}</p>}
      <div ref={boundary}>
        {state.kind === 'ready' && (
          <>
            {state.data.reports.length ? (
              <ul className="report-list">
                {state.data.reports.map(item => (
                  <li key={item.id} className="rounded-lg border bg-card">
                    <Link to={navigation.link('/reports/' + item.id + '/read')}>
                      <strong>{item.title}</strong>
                      <span className="text-muted-foreground">{new Date(item.updatedAt).toLocaleString()} · 내 보고서</span>
                    </Link>
                    {deleteButton(item.id, item.title)}
                  </li>
                ))}
              </ul>
            ) : (
              <div className="mt-6 flex flex-col items-center gap-4 rounded-xl border border-border p-10 text-center">
                <p className="max-w-lg text-sm break-keep text-muted-foreground">
                  아직 저장된 보고서가 없습니다. 내가 만든 대시보드를 열고 ‘Studio 편집’에 들어가 ‘비공개 보고서 작성’을
                  누르면 보고서를 쓸 수 있습니다.
                </p>
                <Button asChild variant="outline">
                  <Link to={navigation.listHref}>대시보드 고르러 가기</Link>
                </Button>
              </div>
            )}
            {state.data.unavailable.length > 0 && (
              <section aria-labelledby="unavailable-reports" className="mt-10">
                <h2 id="unavailable-reports">지금은 열 수 없는 보고서</h2>
                <p className="text-muted-foreground">
                  조직이 바뀌었거나 원본 대시보드·소스를 더 이상 쓸 수 없는 보고서입니다. 보관 용량을 차지하므로 필요 없으면
                  삭제하세요.
                </p>
                <ul className="report-list">
                  {state.data.unavailable.map(item => {
                    const saved = new Date(item.updatedAt).toLocaleString();
                    return (
                      <li key={item.id} className="rounded-lg border bg-card">
                        <div>
                          <strong>{item.title ?? '이전 조직에서 쓴 보고서'}</strong>
                          <span className="text-muted-foreground">{saved}</span>
                        </div>
                        {deleteButton(item.id, item.title ?? `이전 조직에서 쓴 보고서(${saved})`)}
                      </li>
                    );
                  })}
                </ul>
              </section>
            )}
          </>
        )}
      </div>
    </main>
  );
}
