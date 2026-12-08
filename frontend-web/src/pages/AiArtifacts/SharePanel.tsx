import React, { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { aiArtifactService, AiArtifactPeer } from '@/api/aiArtifactService';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

type Found = { query: string; items: AiArtifactPeer[]; nextCursor: number | null };

/** The owner's list of recipients. Sharing more needs a sharing grade; revoking never does. */
export default function SharePanel({ id, canShare, scope }: { id: string; canShare: boolean; scope: string | null }) {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<Found | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const shares = useQuery({
    queryKey: ['ai-artifact', scope, id, 'shares'],
    queryFn: ({ signal }) => aiArtifactService.shares(id, signal),
    retry: false,
    refetchOnWindowFocus: false,
  });
  const run = async (work: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    try {
      await work();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  const change = (write: () => Promise<void>) =>
    run(async () => {
      try {
        await write();
      } finally {
        await shares.refetch();
      }
    });
  const search = (text: string, afterId: number) =>
    run(async () => {
      const page = await aiArtifactService.peers(id, text, afterId);
      setFound(previous => ({
        query: text,
        items: afterId && previous ? [...previous.items, ...page.items] : page.items,
        nextCursor: page.nextCursor,
      }));
    });
  const shared = new Set(shares.data?.filter(item => item.status === 'active').map(item => item.recipientId));
  return (
    <section aria-label={t('aiArtifact.share.title')} className="flex flex-col gap-3 rounded-xl border bg-card p-5">
      <h2 className="text-lg font-semibold">{t('aiArtifact.share.title')}</h2>
      {shares.isError && <p role="alert">{t('aiArtifact.share.loadFailed')}</p>}
      {failed && (
        <p role="alert" className="text-destructive">
          {t('aiArtifact.share.failed')}
        </p>
      )}
      {shares.data?.length === 0 && <p className="text-sm text-muted-foreground">{t('aiArtifact.share.none')}</p>}
      <ul className="flex flex-col gap-2">
        {shares.data?.map(item => (
          <li key={item.recipientId} className="flex min-w-0 flex-wrap items-center gap-3">
            <span className="min-w-0 break-words">
              {item.userId}
              {item.team ? ` · ${item.team}` : ''}
            </span>
            {item.status === 'suspended' && (
              <>
                <span className="text-sm font-medium">{t('aiArtifact.share.suspended')}</span>
                <span className="text-sm text-muted-foreground">{t('aiArtifact.share.suspendedHint')}</span>
              </>
            )}
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              aria-label={`${item.userId} ${t('aiArtifact.share.revoke')}`}
              onClick={() => void change(() => aiArtifactService.revoke(id, item.recipientId))}
            >
              {t('aiArtifact.share.revoke')}
            </Button>
          </li>
        ))}
      </ul>
      {canShare ? (
        <>
          <form
            className="flex min-w-0 flex-wrap items-center gap-2"
            onSubmit={event => {
              event.preventDefault();
              void search(query, 0);
            }}
          >
            <Input
              className="max-w-xs"
              maxLength={100}
              aria-label={t('aiArtifact.share.search')}
              placeholder={t('aiArtifact.share.search')}
              value={query}
              onChange={event => setQuery(event.target.value)}
            />
            <Button type="submit" variant="outline" disabled={busy}>
              {t('aiArtifact.share.find')}
            </Button>
          </form>
          {found?.items.length === 0 && <p className="text-sm">{t('aiArtifact.share.noPeers')}</p>}
          <ul className="flex flex-col gap-2">
            {found?.items
              .filter(peer => !shared.has(peer.id))
              .map(peer => (
                <li key={peer.id} className="flex min-w-0 flex-wrap items-center gap-3">
                  <span className="min-w-0 break-words">
                    {peer.userId}
                    {peer.team ? ` · ${peer.team}` : ''}
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    disabled={busy}
                    aria-label={`${peer.userId} ${t('aiArtifact.share.add')}`}
                    onClick={() => void change(() => aiArtifactService.share(id, peer.id))}
                  >
                    {t('aiArtifact.share.add')}
                  </Button>
                </li>
              ))}
          </ul>
          {found && found.nextCursor !== null && (
            <Button
              type="button"
              variant="ghost"
              className="self-start"
              disabled={busy}
              onClick={() => void search(found.query, found.nextCursor as number)}
            >
              {t('aiArtifact.share.more')}
            </Button>
          )}
        </>
      ) : (
        <p className="text-sm text-muted-foreground">{t('aiArtifact.share.notAllowed')}</p>
      )}
    </section>
  );
}
