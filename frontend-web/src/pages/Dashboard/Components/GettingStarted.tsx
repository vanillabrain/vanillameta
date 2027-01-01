import React, { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Notice } from '@/components/ui/notice';
import { useNavigate } from 'react-router-dom';
import { post } from '@/helpers/apiHelper';
import DatabaseService from '@/api/databaseService';

// Engines that read a local file and never open a socket.
const FILE_ENGINES = ['duckdb', 'sqlite', 'sqlite3', 'better-sqlite3'];

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HELP_ACTION_PATTERN = /^[a-z][a-z-]{0,31}$/;
const EXPLANATION_MAX = 1000;
const SAMPLE_ERROR =
  '샘플을 준비하지 못했습니다. 연결 상태를 확인한 뒤 다시 시도해 주세요. 내 파일 연결은 계속 사용할 수 있습니다.';
const HELP_ERROR = 'AI 오류 설명을 가져오지 못했습니다. 위 안내대로 샘플을 다시 시도하거나 내 파일 연결을 이용해 주세요.';

type SampleDiagnostic = { requestId: string };

const plainText = (value: unknown, max: number): string | null => {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  return text && text.length <= max ? text : null;
};

const errorEnvelope = (error: unknown): Record<string, unknown> | undefined => {
  const body = (error as { response?: { data?: unknown } })?.response?.data as Record<string, unknown> | undefined;
  return (body?.data ?? body) as Record<string, unknown> | undefined;
};

// Only a server-validated diagnostic unlocks the opt-in help button, and only its
// requestId is ever sent. Raw errors, responses, messages and rows never reach the help call.
const sampleDiagnostic = (error: unknown): SampleDiagnostic | null => {
  const diagnostic = errorEnvelope(error)?.diagnostic;
  if (!diagnostic || typeof diagnostic !== 'object') return null;
  const { requestId, errorCode, stage, version, target, dataHealth } = diagnostic as Record<string, unknown>;
  if (typeof requestId !== 'string' || !UUID_PATTERN.test(requestId)) return null;
  if (errorCode !== 'SAMPLE_UNAVAILABLE' || stage !== 'sample-install' || version !== 1) return null;
  if (target !== 'commerce-sample' || dataHealth !== 'unverified') return null;
  return { requestId };
};

// The explanation is bounded plain text. Server-provided actions are type-checked but never
// used to render controls, URLs or HTML, so no model output can drive navigation or markup.
const sampleHelp = (response: unknown, requestId: string): string | null => {
  const envelope = (response as { data?: { status?: unknown; data?: unknown } })?.data;
  const payload = envelope?.data as Record<string, unknown> | undefined;
  if (envelope?.status !== 'SUCCESS' || !payload || typeof payload !== 'object') return null;
  if (payload.requestId !== requestId || payload.dataHealth !== 'unverified') return null;
  const explanation = plainText(payload.explanation, EXPLANATION_MAX);
  if (!explanation) return null;
  const actions = payload.actions;
  if (!Array.isArray(actions) || actions.length > 8) return null;
  if (!actions.every(action => typeof action === 'string' && HELP_ACTION_PATTERN.test(action))) return null;
  return explanation;
};

function StartCard({ title, description, children }: React.PropsWithChildren<{ title: string; description: string }>) {
  return (
    <div className="flex min-w-0 flex-col items-start gap-3 rounded-xl border border-border p-4">
      <div className="flex flex-col gap-1">
        <h3 className="m-0 text-sm leading-6 font-semibold">{title}</h3>
        <p className="m-0 text-[13px] leading-5 break-keep text-muted-foreground">{description}</p>
      </div>
      {children}
    </div>
  );
}

export default function GettingStarted() {
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [diagnostic, setDiagnostic] = useState<SampleDiagnostic | null>(null);
  const [helpBusy, setHelpBusy] = useState(false);
  const [helpError, setHelpError] = useState('');
  const [help, setHelp] = useState<{ requestId: string; explanation: string } | null>(null);
  const pending = useRef(false);
  const generation = useRef(0);
  const mounted = useRef(true);
  const helpController = useRef<AbortController | null>(null);
  const helpPending = useRef(false);
  const activeHelpId = useRef<string | null>(null);
  const explainButton = useRef<HTMLButtonElement | null>(null);
  const [databaseConnectable, setDatabaseConnectable] = useState(true);

  // Shown until the server says every connectable type is a local-file engine (the beta default),
  // so the card never points at a connection form that only answers 403.
  useEffect(() => {
    let current = true;
    Promise.resolve()
      .then(() => DatabaseService.selectDatabaseTypeList())
      .then(response => {
        const types = response?.data?.data;
        if (
          current &&
          Array.isArray(types) &&
          types.every(type => FILE_ENGINES.includes(String(type?.engine).toLowerCase()))
        )
          setDatabaseConnectable(false);
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, []);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      generation.current += 1;
      helpPending.current = false;
      activeHelpId.current = null;
      helpController.current?.abort();
      helpController.current = null;
    };
  }, []);

  const openSample = async () => {
    if (pending.current) return;
    pending.current = true;
    generation.current += 1;
    const token = generation.current;
    helpController.current?.abort();
    helpController.current = null;
    helpPending.current = false;
    activeHelpId.current = null;
    setBusy(true);
    setError('');
    setDiagnostic(null);
    setHelp(null);
    setHelpError('');
    setHelpBusy(false);
    try {
      const response = await post('/commerce/sample', {}, { timeout: 300000 });
      if (token !== generation.current || !mounted.current) return;
      const result = response.data;
      if (result.status !== 'SUCCESS' || !Number.isInteger(result.data?.projectId) || result.data.projectId <= 0)
        throw new Error('invalid sample response');
      navigate(`/commerce/${result.data.projectId}?sample=1`);
    } catch (caught: unknown) {
      if (token !== generation.current || !mounted.current) return;
      setDiagnostic(sampleDiagnostic(caught));
      setError(SAMPLE_ERROR);
    } finally {
      if (token === generation.current) {
        pending.current = false;
        if (mounted.current) setBusy(false);
      }
    }
  };

  const cancelHelp = () => {
    helpController.current?.abort();
    helpController.current = null;
    activeHelpId.current = null;
    helpPending.current = false;
    setHelpBusy(false);
    setHelpError('AI 오류 설명 요청을 취소했습니다. 다시 요청하거나 샘플을 다시 시도할 수 있습니다.');
    explainButton.current?.focus();
  };

  const explainError = async () => {
    const active = diagnostic;
    if (!active || helpPending.current || help?.requestId === active.requestId) return;
    const requestId = active.requestId;
    const controller = new AbortController();
    helpController.current = controller;
    helpPending.current = true;
    activeHelpId.current = requestId;
    setHelpBusy(true);
    setHelpError('');
    try {
      const response = await post('/commerce/sample-help', { requestId }, { timeout: 60000, signal: controller.signal });
      if (controller.signal.aborted || !mounted.current || activeHelpId.current !== requestId) return;
      const explanation = sampleHelp(response, requestId);
      if (!explanation) throw new Error('invalid help response');
      setHelp({ requestId, explanation });
    } catch {
      if (controller.signal.aborted || !mounted.current || activeHelpId.current !== requestId) return;
      setHelpError(HELP_ERROR);
    } finally {
      if (helpController.current === controller) {
        helpPending.current = false;
        if (mounted.current) setHelpBusy(false);
      }
      if (helpController.current === controller) helpController.current = null;
    }
  };
  return (
    <section aria-label="새 분석 시작하기" className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <p className="m-0 max-w-[62ch] text-sm leading-6 break-keep text-muted-foreground">
          데이터를 고르고 궁금한 것을 물으면 차트를 제안합니다. 확인하고 고친 뒤 저장하세요. 저장한 대시보드는 나만 볼 수
          있습니다.
        </p>
        <Button onClick={() => navigate('/studio/new')}>질문으로 대시보드 만들기</Button>
      </div>
      <div className="grid gap-4 md:grid-flow-col md:auto-cols-fr">
        <StartCard title="샘플로 둘러보기" description="주문 37건의 결제와 환불 추이를 채널별로 봅니다.">
          <Button variant="outline" onClick={openSample} aria-disabled={busy}>
            {busy ? '샘플 준비 중…' : '샘플 대시보드 보기'}
          </Button>
          <p role="status" aria-live="polite" className="sr-only">
            {busy ? '데이터를 준비하고 있습니다. 잠시 기다려 주세요.' : ''}
          </p>
          <p className="m-0 text-xs leading-5 text-muted-foreground">
            실제 고객 매출이 아닙니다. Analytics Engineering 합성 데이터 일부 · CC BY 4.0 · USD/UTC
          </p>
        </StartCard>
        <StartCard
          title="내 파일로 시작"
          description="CSV, JSON, Parquet 파일을 올려 분석합니다. 매출·환불 분석에는 주문, 결제, 환불 CSV가 필요합니다."
        >
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => navigate('/data/file')}>
              파일 분석하기
            </Button>
            <Button variant="outline" onClick={() => navigate('/commerce?import=1')}>
              매출·환불 파일 연결
            </Button>
            <Button variant="ghost" onClick={() => navigate('/explore')}>
              저장된 데이터로 차트 만들기
            </Button>
          </div>
        </StartCard>
        {databaseConnectable && (
          <StartCard title="데이터베이스 연결" description="회사 데이터베이스를 연결합니다. 서버 주소와 계정이 필요합니다.">
            <Button variant="outline" onClick={() => navigate('/data')}>
              데이터 연결 관리
            </Button>
          </StartCard>
        )}
      </div>
      {error && (
        <Notice severity="error" className="[overflow-wrap:anywhere]">
          {error}
          <div className="mt-2 flex flex-row flex-wrap gap-2">
            <Button variant="ghost" onClick={openSample} aria-disabled={busy}>
              샘플 다시 시도
            </Button>
            <Button variant="ghost" onClick={() => navigate('/commerce?import=1')}>
              내 파일 연결로 이동
            </Button>
            {diagnostic && (
              <Button ref={explainButton} variant="ghost" onClick={explainError} aria-disabled={helpBusy}>
                {helpBusy ? '오류 설명 준비 중…' : 'AI로 오류 설명 보기'}
              </Button>
            )}
            {helpBusy && (
              <Button variant="ghost" onClick={cancelHelp}>
                오류 설명 취소
              </Button>
            )}
          </div>
          {helpError && (
            <p role="status" className="mt-2 text-sm">
              {helpError}
            </p>
          )}
          {diagnostic && help?.requestId === diagnostic.requestId && (
            <div className="mt-2">
              <p className="text-sm font-medium">가능한 원인</p>
              <p role="status" aria-live="polite" className="text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">
                {help.explanation}
              </p>
              <p className="text-xs text-muted-foreground">복구 상태: 확인되지 않음 (unverified)</p>
            </div>
          )}
        </Notice>
      )}
    </section>
  );
}
