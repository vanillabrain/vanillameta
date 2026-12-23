import React, { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { aiArtifactService, AiArtifactVersion } from '@/api/aiArtifactService';
import { personalLibrarySessionScope } from '@/api/personalLibraryService';
import { commentFailure } from '@/components/comments/commentModel';
import { Button } from '@/components/ui/button';

type Props = {
  id: string;
  /** The current revision, so the list is read again after an update. */
  revision: number;
  scope: string | null;
  current: React.ReactNode;
  renderVersion: (version: AiArtifactVersion) => React.ReactNode;
  /** The earlier revision on screen, or null for the latest. The page owns it so the comment box agrees with the body. */
  viewing: number | null;
  onViewingChange: (revision: number | null) => void;
  canRestore: boolean;
  /** Reads the artifact again after a restore, or after one that lost to another change. */
  onChanged: () => Promise<unknown>;
};

type Outcome = { kind: 'restored'; revision: number } | { kind: 'restoreConflict' | 'restoreFailed' | 'restoreUnconfirmed' };

/** The owner's body area: the latest content, or an earlier revision picked from the list below it. */
export default function VersionHistory({
  id,
  revision,
  scope,
  current,
  renderVersion,
  viewing,
  onViewingChange,
  canRestore,
  onChanged,
}: Props) {
  const { t, i18n } = useTranslation();
  const [restoring, setRestoring] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const setViewing = (next: number | null) => {
    setOutcome(null);
    onViewingChange(next);
  };
  const options = { retry: false, refetchOnWindowFocus: false } as const;
  const versions = useQuery({
    queryKey: ['ai-artifact', scope, id, 'versions', revision],
    queryFn: async ({ signal }) => {
      const found = await aiArtifactService.versions(id, signal);
      if (scope !== personalLibrarySessionScope()) throw new Error('Session changed');
      return found;
    },
    ...options,
  });
  const version = useQuery({
    queryKey: ['ai-artifact', scope, id, 'version', viewing],
    queryFn: async ({ signal }) => {
      const found = await aiArtifactService.version(id, viewing as number, signal);
      if (scope !== personalLibrarySessionScope()) throw new Error('Session changed');
      return found;
    },
    enabled: viewing !== null,
    ...options,
  });
  const restore = async (earlier: number) => {
    setRestoring(true);
    setOutcome(null);
    try {
      await aiArtifactService.restore(id, earlier, revision);
      await onChanged();
      // The page may show another artifact by now, with an earlier version of its own open.
      if (!mounted.current) return;
      onViewingChange(null);
      setOutcome({ kind: 'restored', revision: earlier });
    } catch (error) {
      const { status } = commentFailure(error);
      if (status === 409) await onChanged();
      setOutcome({
        // A proxy error may hide a restore that was saved.
        kind: status === 409 ? 'restoreConflict' : status === null || status >= 500 ? 'restoreUnconfirmed' : 'restoreFailed',
      });
    } finally {
      setRestoring(false);
    }
  };
  const savedAt = (value: string) => new Date(value).toLocaleString(i18n?.language);
  return (
    <>
      {outcome?.kind === 'restored' && (
        <p role="status">{t('aiArtifact.versions.restored', { revision: outcome.revision })}</p>
      )}
      {outcome && outcome.kind !== 'restored' && (
        <p role="alert" className="text-destructive">
          {t(`aiArtifact.versions.${outcome.kind}`)}
        </p>
      )}
      {viewing === null ? (
        current
      ) : (
        <>
          <div className="flex min-w-0 flex-wrap items-center gap-3 rounded-xl border border-border bg-muted p-4">
            <p role="status" className="min-w-0 break-words">
              {t('aiArtifact.versions.viewing', { revision: viewing, title: version.data?.title ?? '' })}
            </p>
            <Button variant="outline" disabled={restoring} onClick={() => setViewing(null)}>
              {t('aiArtifact.versions.latest')}
            </Button>
            {canRestore && (
              <Button disabled={restoring || !version.data || version.isError} onClick={() => void restore(viewing)}>
                {t(restoring ? 'aiArtifact.versions.restoring' : 'aiArtifact.versions.restore')}
              </Button>
            )}
          </div>
          {version.isError && (
            <p role="alert" className="text-destructive">
              {t('aiArtifact.versions.openFailed')}
            </p>
          )}
          {version.data && !version.isError && renderVersion(version.data)}
        </>
      )}
      <section aria-label={t('aiArtifact.versions.title')} className="flex flex-col gap-3 rounded-xl border bg-card p-5">
        <h2 className="text-lg font-semibold">{t('aiArtifact.versions.title')}</h2>
        {versions.isError && <p role="alert">{t('aiArtifact.versions.loadFailed')}</p>}
        {versions.data?.items.length === 0 && (
          <p className="text-sm text-muted-foreground">{t('aiArtifact.versions.none')}</p>
        )}
        {!!versions.data?.items.length && (
          <>
            <p className="text-sm text-muted-foreground">{t('aiArtifact.versions.kept', { limit: versions.data.limit })}</p>
            <ul className="flex max-h-80 flex-col gap-1 overflow-y-auto">
              {versions.data.items.map(item => (
                <li key={item.revision}>
                  <Button
                    disabled={restoring}
                    variant={item.revision === viewing ? 'secondary' : 'ghost'}
                    aria-current={item.revision === viewing ? 'true' : undefined}
                    className="h-auto w-full justify-start whitespace-normal break-all py-2 text-left"
                    onClick={() => setViewing(item.revision)}
                  >
                    {t('aiArtifact.versions.item', { revision: item.revision })} · {item.title} · {savedAt(item.savedAt)}
                  </Button>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>
    </>
  );
}
