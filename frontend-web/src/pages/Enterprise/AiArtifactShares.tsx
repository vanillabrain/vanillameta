import React, { useEffect, useState } from 'react';
import { Pill, SettingsCard, SettingsSection } from '@/components/settings/SettingsPage';
import { aiArtifactService } from '@/api/aiArtifactService';
import { Button } from '@/components/ui/button';

const linkStatus = { active: '사용 중', expired: '만료됨', suspended: '중지됨' };

type Page<Row> = { items?: Row[]; nextOffset?: number | null };

function RevocableList<Row extends { artifactId?: string; title?: string; status?: string }>({
  name,
  description,
  statusName,
  noun,
  empty,
  load,
  revoke,
  whose,
  details,
}: {
  name: string;
  description: string;
  statusName: (row: Row) => string;
  noun: string;
  empty: string;
  load: (offset: number) => Promise<Page<Row>>;
  revoke: (row: Row) => Promise<void>;
  whose: (row: Row) => string;
  details: (row: Row) => string[];
}) {
  const [items, setItems] = useState<Row[]>([]);
  const [next, setNext] = useState<number | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async (work: () => Promise<void>, message: string) => {
    setBusy(true);
    setError('');
    try {
      await work();
    } catch {
      setError(message);
    } finally {
      setBusy(false);
    }
  };
  const read = (offset: number) =>
    run(async () => {
      const page = await load(offset);
      setItems(previous => (offset ? [...previous, ...page.items] : page.items));
      setNext(page.nextOffset);
      setLoaded(true);
    }, `${noun} 목록을 읽지 못했습니다.`);
  const remove = (row: Row) =>
    run(async () => {
      await revoke(row);
      setItems(previous => previous.filter(item => item !== row));
      // The removed row shifts the following ones one place up.
      setNext(value => (value === null ? null : value - 1));
    }, '회수하지 못했습니다. 다시 시도해 주세요.');
  useEffect(() => void read(0), []);
  return (
    <SettingsSection title={name} description={description}>
      {error && (
        <p role="alert" className="m-0 text-sm text-destructive">
          {error}
        </p>
      )}
      {busy && items.length > 0 && (
        <p role="status" className="sr-only">
          {`${noun} 처리 중…`}
        </p>
      )}
      <SettingsCard aria-busy={busy}>
        {!items.length && (
          <p role="status" className="m-0 px-5 py-10 text-center text-muted-foreground">
            {busy ? `${noun} 목록을 읽는 중…` : loaded ? empty : `${noun} 목록을 보여 줄 수 없습니다.`}
          </p>
        )}
        <ul className="m-0 flex min-w-0 list-none flex-col divide-y divide-border p-0">
          {items.map(row => (
            <li
              key={`${row.artifactId}:${whose(row)}`}
              className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2 px-5 py-4"
            >
              <div className="min-w-0 flex-1 basis-60">
                <p className="m-0 font-medium break-words">{row.title}</p>
                <p className="m-0 mt-0.5 flex flex-wrap gap-x-2 text-[13px] text-muted-foreground">
                  {details(row).map((detail, index) => (
                    <span key={index}>{detail}</span>
                  ))}
                </p>
              </div>
              <Pill tone={row.status === 'active' ? 'good' : 'plain'}>{statusName(row)}</Pill>
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                aria-label={`${row.title} · ${whose(row)} 회수`}
                onClick={() => void remove(row)}
              >
                회수
              </Button>
            </li>
          ))}
        </ul>
      </SettingsCard>
      {(next !== null || (error && !loaded)) && (
        <Button variant="outline" className="self-start" disabled={busy} onClick={() => void read(next ?? 0)}>
          {next !== null ? `${noun} 더 보기` : `${noun} 목록 다시 읽기`}
        </Button>
      )}
    </SettingsSection>
  );
}

export default function AiArtifactShares() {
  return (
    <>
      <RevocableList
        name="AI 아티팩트 공유"
        description="직원끼리 주고받은 공유입니다. 회수하면 받은 사람이 더는 열 수 없습니다."
        statusName={row => (row.status === 'active' ? '공유 중' : '중지됨')}
        noun="공유"
        empty="공유 중인 AI 아티팩트가 없습니다."
        load={aiArtifactService.adminShares}
        revoke={row => aiArtifactService.revoke(row.artifactId, row.recipientId)}
        whose={row => row.recipientName}
        details={row => [`${row.ownerName} → ${row.recipientName}`]}
      />
      <RevocableList
        name="AI 아티팩트 회사 밖 링크"
        description="로그인하지 않아도 열리는 링크입니다. 회수하면 바로 닫힙니다."
        statusName={row => linkStatus[row.status]}
        noun="링크"
        empty="회사 밖으로 열린 링크가 없습니다."
        load={aiArtifactService.adminLinks}
        revoke={row => aiArtifactService.revokeLink(row.artifactId)}
        whose={() => '회사 밖 링크'}
        details={row => [row.ownerName, row.expiresAt ? `${new Date(row.expiresAt).toLocaleDateString()}까지` : '만료 없음']}
      />
    </>
  );
}
