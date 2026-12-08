import React, { useState } from 'react';
import { aiArtifactService, AiArtifactAdminShare } from '@/api/aiArtifactService';
import { Button } from '@/components/ui/button';

/** Administrators see who received which AI artifact and revoke it. Nothing is read until opened. */
export default function AiArtifactShares() {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<AiArtifactAdminShare[]>([]);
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
      const page = await aiArtifactService.adminShares(offset);
      setItems(previous => (offset ? [...previous, ...page.items] : page.items));
      setNext(page.nextOffset);
      setLoaded(true);
    }, '공유 목록을 읽지 못했습니다.');
  const revoke = (row: AiArtifactAdminShare) =>
    run(async () => {
      await aiArtifactService.revoke(row.artifactId, row.recipientId);
      setItems(previous =>
        previous.filter(item => item.artifactId !== row.artifactId || item.recipientId !== row.recipientId),
      );
      // The removed row shifts the following ones one place up.
      setNext(value => (value === null ? null : value - 1));
    }, '회수하지 못했습니다. 다시 시도해 주세요.');
  return (
    <section aria-label="AI 아티팩트 공유" className="mt-4 min-w-0 rounded-lg border p-3 text-sm">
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
        AI 아티팩트 공유 {open ? '접기' : '열기'}
      </Button>
      {open && (
        <div className="mt-3 flex flex-col gap-2">
          {error && <p role="alert">{error}</p>}
          {busy && <p role="status">처리 중입니다.</p>}
          {loaded && !items.length && !busy && <p>공유 중인 AI 아티팩트가 없습니다.</p>}
          <ul className="flex flex-col gap-2">
            {items.map(row => (
              <li key={`${row.artifactId}:${row.recipientId}`} className="flex min-w-0 flex-wrap items-center gap-3">
                <span className="min-w-0 break-words font-medium">{row.title}</span>
                <span className="text-muted-foreground">
                  {row.ownerName} → {row.recipientName}
                </span>
                <span>{row.status === 'active' ? '공유 중' : '중지됨'}</span>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  aria-label={`${row.title} · ${row.recipientName} 회수`}
                  onClick={() => void revoke(row)}
                >
                  회수
                </Button>
              </li>
            ))}
          </ul>
          {next !== null && (
            <Button size="sm" variant="ghost" className="self-start" disabled={busy} onClick={() => void read(next)}>
              공유 더 보기
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
