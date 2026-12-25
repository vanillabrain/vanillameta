import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { documentService } from '@/api/documentService';
import { isConsentAnswer, newVerifier, takeConsentAnswer } from './consent';
import { DocumentFrame } from './shared';

type Imported = { databaseId: number; name: string; rowCount: number };
type Pending = { state: string; verifier: string; spreadsheetId: string; range: string; name: string };

const PENDING = 'vm:sheets-oauth:v1';
const idFrom = (value: string) => {
  const match = /\/spreadsheets\/d\/([A-Za-z0-9_-]{10,200})/.exec(value);
  return match ? match[1] : value.trim();
};

export default function SheetsImport() {
  const [sheet, setSheet] = useState('');
  const [range, setRange] = useState('A1:Z1000');
  const [name, setName] = useState('');
  const [importing, setImporting] = useState(isConsentAnswer);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<Imported | null>(null);
  const answered = useRef(false);

  useEffect(() => {
    if (answered.current || !isConsentAnswer()) return;
    answered.current = true;
    const answer = takeConsentAnswer<Pending>(PENDING, '/documents/sheets');
    if (answer.request) {
      setSheet(answer.request.spreadsheetId);
      setRange(answer.request.range);
      setName(answer.request.name);
    }
    if ('error' in answer) {
      setError(answer.error);
      setImporting(false);
      return;
    }
    const { verifier, spreadsheetId, range, name } = answer.request;
    documentService
      .sheetsImport({ code: answer.code, verifier, spreadsheetId, range, name })
      .then(value => setResult(value as Imported))
      .catch(() => setError('시트를 데이터소스로 등록하지 못했습니다. 권한과 범위를 확인해 주세요.'))
      .finally(() => setImporting(false));
  }, []);

  const start = async () => {
    setError('');
    const spreadsheetId = idFrom(sheet);
    if (!/^[A-Za-z0-9_-]{10,200}$/.test(spreadsheetId) || !name.trim()) {
      setError('시트 주소나 ID와 데이터소스 이름을 확인해 주세요.');
      return;
    }
    setBusy(true);
    try {
      const verifier = newVerifier();
      const { authorizationUrl, state } = await documentService.sheetsAuthorization(verifier);
      const pending: Pending = { state, verifier, spreadsheetId, range, name: name.trim() };
      sessionStorage.setItem(PENDING, JSON.stringify(pending));
      window.location.assign(authorizationUrl);
    } catch {
      setError('Google Sheets 승인을 시작하지 못했습니다. 관리자 설정을 확인해 주세요.');
      setBusy(false);
    }
  };

  return (
    <DocumentFrame title="Sheets 가져오기">
      <p className="text-sm text-muted-foreground">
        Google Sheets 범위를 읽어 DuckDB 파일 데이터소스로 등록합니다. 값은 복사되며 원본 시트 권한은 부여하지 않습니다.
      </p>
      {result ? (
        <section aria-label="등록 결과" className="mt-4 rounded-xl border p-5">
          <h2 className="font-semibold">{result.name}</h2>
          <p className="text-sm">
            데이터소스 #{result.databaseId} · {result.rowCount.toLocaleString()}행
          </p>
          <Button asChild className="mt-3 h-10" variant="outline">
            <Link to="/data/file">파일 데이터에서 열기</Link>
          </Button>
        </section>
      ) : importing ? (
        <p role="status" className="mt-4">
          시트를 등록하는 중입니다…
        </p>
      ) : (
        <div className="mt-4 grid max-w-xl gap-4">
          <label className="grid gap-1 text-sm">
            시트 주소 또는 ID
            <input
              className="h-10 rounded-md border bg-background px-3"
              value={sheet}
              onChange={event => setSheet(event.target.value)}
            />
          </label>
          <label className="grid gap-1 text-sm">
            범위
            <input
              className="h-10 rounded-md border bg-background px-3"
              value={range}
              onChange={event => setRange(event.target.value)}
            />
          </label>
          <label className="grid gap-1 text-sm">
            데이터소스 이름
            <input
              className="h-10 rounded-md border bg-background px-3"
              value={name}
              onChange={event => setName(event.target.value)}
            />
          </label>
          {error && (
            <p role="alert" className="text-sm">
              {error}
            </p>
          )}
          <Button className="h-10 justify-self-start" disabled={busy} onClick={start}>
            {busy ? '이동 중…' : 'Google로 승인하고 가져오기'}
          </Button>
          <Link className="text-sm underline" to="/documents">
            문서 목록으로
          </Link>
        </div>
      )}
    </DocumentFrame>
  );
}
