import React, { useEffect, useRef, useState } from 'react';
import { Inbox } from 'lucide-react';
import { SettingsCard } from '@/components/settings/SettingsPage';
import { Button } from '@/components/ui/button';
import { Notice } from '@/components/ui/notice';
import { fetchReceivedDashboards, ReceivedDashboard } from '@/api/deliveryService';

/** Dashboards that colleagues shared with the signed-in person. */
export default function ReceivedDashboards() {
  const [entries, setEntries] = useState<ReceivedDashboard[]>([]);
  const [next, setNext] = useState<number | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const generation = useRef(0),
    pending = useRef(false);
  const load = async (afterId?: number) => {
    if (pending.current) return;
    generation.current += 1;
    const current = generation.current;
    pending.current = true;
    setBusy(true);
    setError('');
    if (afterId === undefined) {
      setEntries([]);
      setNext(null);
    }
    try {
      const page = await fetchReceivedDashboards(afterId);
      if (generation.current !== current) return;
      setEntries(previous => (afterId === undefined ? page.entries : [...previous, ...page.entries]));
      setNext(page.nextAfterId);
    } catch {
      if (generation.current !== current) return;
      setEntries([]);
      setNext(null);
      setError('받은 자료를 확인하지 못했습니다. 다시 읽어 주세요.');
    } finally {
      if (generation.current === current) {
        pending.current = false;
        setBusy(false);
      }
    }
  };
  useEffect(() => {
    void load();
    return () => {
      generation.current += 1;
      pending.current = false;
    };
  }, []);
  return (
    <div className="flex min-w-0 flex-col gap-4" aria-busy={busy}>
      {error && <Notice severity="error">{error}</Notice>}
      {busy && entries.length > 0 && (
        <p role="status" className="sr-only">
          받은 자료를 읽는 중…
        </p>
      )}
      <SettingsCard>
        {entries.length === 0 && (
          <div className="flex flex-col items-center gap-3 px-5 py-12 text-center text-muted-foreground">
            <Inbox aria-hidden="true" className="size-6" />
            <p role="status" className="m-0">
              {busy
                ? '받은 자료를 읽는 중…'
                : error
                ? '받은 자료를 보여 줄 수 없습니다.'
                : next === null
                ? '현재 열람할 수 있는 받은 자료가 없습니다.'
                : '이번 구간에는 열람 가능한 자료가 없습니다. 다음 구간을 확인할 수 있습니다.'}
            </p>
          </div>
        )}
        <ul className="m-0 flex min-w-0 list-none flex-col divide-y divide-border p-0">
          {entries.map(entry => (
            <li key={entry.dashboardId} className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2 px-5 py-4">
              <div className="min-w-0 flex-1 basis-48">
                <p className="m-0 font-medium break-words">{entry.title || `대시보드 #${entry.dashboardId}`}</p>
                <p className="m-0 mt-0.5 text-xs text-muted-foreground">
                  대시보드 #{entry.dashboardId} · 공유 버전 {entry.version}
                </p>
              </div>
              {entry.allowCopy === true && (
                <Button size="sm" variant="ghost" asChild>
                  <a
                    href={`/received/${entry.dashboardId}/remix`}
                    aria-label={`대시보드 ${entry.dashboardId} 내 소스로 복제`}
                  >
                    내 소스로 복제
                  </a>
                </Button>
              )}
              <Button size="sm" variant="outline" asChild>
                <a href={`/dashboard/${entry.dashboardId}`} aria-label={`대시보드 ${entry.dashboardId} 열기`}>
                  열기
                </a>
              </Button>
            </li>
          ))}
        </ul>
      </SettingsCard>
      <div className="flex flex-wrap items-center gap-2">
        {next !== null && (
          <Button variant="outline" disabled={busy} onClick={() => void load(next)}>
            받은 자료 다음 구간
          </Button>
        )}
        <Button variant="ghost" disabled={busy} onClick={() => void load()}>
          받은 자료 다시 읽기
        </Button>
      </div>
    </div>
  );
}
