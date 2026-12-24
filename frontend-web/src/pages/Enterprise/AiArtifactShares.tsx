import React, { useState } from 'react';
import { aiArtifactService } from '@/api/aiArtifactService';
import { Button } from '@/components/ui/button';

const linkStatus = { active: '사용 중', expired: '만료됨', suspended: '중지됨' };

type Page<Row> = { items?: Row[]; nextOffset?: number | null };

/** A list administrators open, read page by page and revoke from. Nothing is read until opened. */
function RevocableList<Row extends { artifactId?: string; title?: string }>({
  name,
  noun,
  empty,
  load,
  revoke,
  whose,
  details,
}: {
  name: string;
  noun: string;
  empty: string;
  load: (offset: number) => Promise<Page<Row>>;
  revoke: (row: Row) => Promise<void>;
  /** Tells the rows of one artifact apart, and names the button. */
  whose: (row: Row) => string;
  details: (row: Row) => string[];
}) {
  const [open, setOpen] = useState(false);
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
  return (
    <section aria-label={name} className="mt-4 min-w-0 rounded-lg border p-3 text-sm">
      <Button
        size="sm"
        variant="outline"
        aria-expanded={open}
        disabled={busy && !open}
        onClick={() => {
          if (!open) void read(0);
          setOpen(value => !value);
        }}
      >
        {name} {open ? '접기' : '열기'}
      </Button>
      {open && (
        <div className="mt-3 flex flex-col gap-2">
          {error && <p role="alert">{error}</p>}
          {busy && <p role="status">처리 중입니다.</p>}
          {loaded && !items.length && !busy && <p>{empty}</p>}
          <ul className="flex flex-col gap-2">
            {items.map(row => (
              <li key={`${row.artifactId}:${whose(row)}`} className="flex min-w-0 flex-wrap items-center gap-3">
                <span className="min-w-0 break-words font-medium">{row.title}</span>
                {details(row).map((detail, index) => (
                  <span key={index} className={index ? undefined : 'text-muted-foreground'}>
                    {detail}
                  </span>
                ))}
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
          {next !== null && (
            <Button size="sm" variant="ghost" className="self-start" disabled={busy} onClick={() => void read(next)}>
              {noun} 더 보기
            </Button>
          )}
        </div>
      )}
    </section>
  );
}

/** Administrators see who can open which AI artifact, inside and outside the organization, and revoke it. */
export default function AiArtifactShares() {
  return (
    <>
      <RevocableList
        name="AI 아티팩트 공유"
        noun="공유"
        empty="공유 중인 AI 아티팩트가 없습니다."
        load={aiArtifactService.adminShares}
        revoke={row => aiArtifactService.revoke(row.artifactId, row.recipientId)}
        whose={row => row.recipientName}
        details={row => [`${row.ownerName} → ${row.recipientName}`, row.status === 'active' ? '공유 중' : '중지됨']}
      />
      <RevocableList
        name="AI 아티팩트 회사 밖 링크"
        noun="링크"
        empty="회사 밖으로 열린 링크가 없습니다."
        load={aiArtifactService.adminLinks}
        revoke={row => aiArtifactService.revokeLink(row.artifactId)}
        whose={() => '회사 밖 링크'}
        details={row => [
          row.ownerName,
          linkStatus[row.status],
          row.expiresAt ? `${new Date(row.expiresAt).toLocaleDateString()}까지` : '만료 없음',
        ]}
      />
    </>
  );
}
