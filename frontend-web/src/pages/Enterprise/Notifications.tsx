import React, { useEffect, useRef, useState } from 'react';
import { BellOff } from 'lucide-react';
import { SettingsCard } from '@/components/settings/SettingsPage';
import { Button } from '@/components/ui/button';
import { Notice } from '@/components/ui/notice';
import { fetchNotifications, markNotification, PersonalNotification } from '@/api/enterpriseService';
import { cn } from '@/lib/utils';

/** Personal display state only. Opening a resource still requires its current server permissions. */
export default function Notifications({ organizationId }: { organizationId: number }) {
  const [entries, setEntries] = useState<PersonalNotification[]>([]);
  const [next, setNext] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const generation = useRef(0);
  const pending = useRef(false);
  const load = async (before?: number) => {
    if (pending.current) return;
    generation.current += 1;
    const current = generation.current;
    pending.current = true;
    setBusy(true);
    setError('');
    if (before === undefined) {
      setEntries([]);
      setNext(null);
    }
    try {
      const page = await fetchNotifications(before);
      if (generation.current !== current) return;
      setEntries(previous => (before === undefined ? page.entries : [...previous, ...page.entries]));
      setNext(page.nextBeforeId);
    } catch {
      if (generation.current !== current) return;
      setEntries([]);
      setNext(null);
      setError('알림을 확인하지 못했습니다. 다시 읽어 주세요.');
    } finally {
      if (generation.current === current) {
        pending.current = false;
        setBusy(false);
      }
    }
  };
  const mark = async (id: number, action: 'read' | 'remove') => {
    if (pending.current) return;
    const current = generation.current;
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      const result = await markNotification(id, action);
      if (generation.current !== current) return;
      setEntries(previous =>
        result.removed
          ? previous.filter(entry => entry.id !== id)
          : previous.map(entry => (entry.id === id ? { ...entry, read: result.read } : entry)),
      );
    } catch {
      if (generation.current === current)
        setError('알림 상태를 저장하지 못했습니다. 같은 동작으로 다시 시도할 수 있습니다.');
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
  }, [organizationId]);
  return (
    <div className="flex min-w-0 flex-col gap-4" aria-busy={busy}>
      {error && <Notice severity="error">{error}</Notice>}
      {busy && entries.length > 0 && (
        <p role="status" className="sr-only">
          알림 처리 중…
        </p>
      )}
      <SettingsCard>
        {entries.length === 0 && (
          <div className="flex flex-col items-center gap-3 px-5 py-12 text-center text-muted-foreground">
            <BellOff aria-hidden="true" className="size-6" />
            <p role="status" className="m-0">
              {busy ? '알림을 읽는 중…' : error ? '알림을 보여 줄 수 없습니다.' : '표시할 알림이 없습니다.'}
            </p>
          </div>
        )}
        <ul className="m-0 flex min-w-0 list-none flex-col divide-y divide-border p-0">
          {entries.map(entry => (
            <li key={entry.id} className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2 px-5 py-4">
              <span
                aria-hidden="true"
                className={cn('size-2 shrink-0 rounded-full', entry.read ? 'bg-transparent' : 'bg-primary')}
              />
              <div className="min-w-0 flex-1 basis-60">
                <p className={cn('m-0 break-words', !entry.read && 'font-medium')}>
                  {entry.resourceKind === 'export' ? '파일 작업' : entry.resourceKind === 'source' ? '소스' : '대시보드'} #
                  {entry.resourceId} {entry.viaGroup === true ? '그룹 ' : ''}
                  {entry.resourceKind === 'export'
                    ? { ready: '완료', failed: '실패', cancelled: '취소' }[entry.eventType]
                    : entry.eventType === 'shared'
                    ? '조회 공유'
                    : entry.eventType === 'unshared'
                    ? '공유 회수'
                    : '권한 변경'}{' '}
                  · 버전 {entry.version}
                </p>
                <p className="m-0 mt-0.5 break-words text-xs text-muted-foreground">
                  <time dateTime={entry.createdAt}>{new Date(entry.createdAt).toLocaleString()}</time> ·{' '}
                  {entry.read ? '읽음' : '읽지 않음'}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy || entry.read}
                  aria-label={`알림 ${entry.id} 읽음`}
                  onClick={() => void mark(entry.id, 'read')}
                >
                  읽음
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  aria-label={`알림 ${entry.id} 목록 제거`}
                  onClick={() => void mark(entry.id, 'remove')}
                >
                  목록 제거
                </Button>
              </div>
            </li>
          ))}
        </ul>
      </SettingsCard>
      <div className="flex flex-wrap items-center gap-2">
        {next !== null && (
          <Button variant="outline" disabled={busy} onClick={() => void load(next)}>
            이전 알림 더 보기
          </Button>
        )}
        <Button variant="ghost" disabled={busy} onClick={() => void load()}>
          알림 다시 읽기
        </Button>
      </div>
      <p className="m-0 text-xs leading-5 break-keep text-muted-foreground">
        지난 일의 기록이라 지금의 작업 상태, 파일, 접근 권한과 다를 수 있습니다. 접근 권한은 자료를 열 때 다시 확인합니다.
        목록에서 제거해도 자료나 권한, 파일 작업은 지워지지 않습니다.
      </p>
    </div>
  );
}
