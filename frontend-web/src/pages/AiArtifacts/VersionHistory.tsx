import React, { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { aiArtifactService, AiArtifactVersion } from '@/api/aiArtifactService';
import { personalLibrarySessionScope } from '@/api/personalLibraryService';
import { commentFailure } from '@/components/comments/commentModel';
import { Button } from '@/components/ui/button';

type Outcome = { kind: 'restored'; revision: number } | { kind: 'restoreConflict' | 'restoreFailed' | 'restoreUnconfirmed' };
type History = ReturnType<typeof useVersionHistory>;

/** The earlier revisions that this person may see: the list, the one on screen and a restore. */
export function useVersionHistory({
  id,
  revision,
  scope,
  owned,
  enabled,
  onChanged,
}: {
  id: string;
  /** A colleague's versions are read elsewhere: only those saved since it was shared with them. */
  owned: boolean;
  /** The current revision, so the list is read again after an update. */
  revision: number;
  scope: string | null;
  enabled: boolean;
  /** Reads the artifact again after a restore, or after one that lost to another change. */
  onChanged: () => Promise<unknown>;
}) {
  /** The earlier revision on screen, or null for the latest. */
  const [viewing, setViewing] = useState<number | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const options = { retry: false, refetchOnWindowFocus: false } as const;
  const versions = useQuery({
    queryKey: ['ai-artifact', scope, id, 'versions', revision],
    queryFn: async ({ signal }) => {
      const found = await aiArtifactService.versions(id, owned, signal);
      if (scope !== personalLibrarySessionScope()) throw new Error('Session changed');
      return found;
    },
    enabled,
    ...options,
  });
  const version = useQuery({
    queryKey: ['ai-artifact', scope, id, 'version', viewing],
    queryFn: async ({ signal }) => {
      const found = await aiArtifactService.version(id, viewing as number, owned, signal);
      if (scope !== personalLibrarySessionScope()) throw new Error('Session changed');
      return found;
    },
    enabled: enabled && viewing !== null,
    ...options,
  });
  return {
    versions,
    version,
    viewing,
    restoring,
    outcome,
    view: (next: number | null) => {
      setOutcome(null);
      setViewing(next);
    },
    restore: async () => {
      const earlier = viewing as number;
      setRestoring(true);
      setOutcome(null);
      try {
        await aiArtifactService.restore(id, earlier, revision, owned);
        await onChanged();
        setViewing(null);
        setOutcome({ kind: 'restored', revision: earlier });
      } catch (error) {
        const { status } = commentFailure(error);
        if (status === 409) await onChanged();
        setOutcome({
          // A proxy error may hide a restore that was saved.
          kind:
            status === 409 ? 'restoreConflict' : status === null || status >= 500 ? 'restoreUnconfirmed' : 'restoreFailed',
        });
      } finally {
        setRestoring(false);
      }
    },
  };
}

export function VersionOutcome({ history: { outcome } }: { history: History }) {
  const { t } = useTranslation();
  if (!outcome) return null;
  return outcome.kind === 'restored' ? (
    <p role="status">{t('aiArtifact.versions.restored', { revision: outcome.revision })}</p>
  ) : (
    <p role="alert" className="text-destructive">
      {t(`aiArtifact.versions.${outcome.kind}`)}
    </p>
  );
}

/** An earlier revision in place of the latest, with the way back above it. */
export function EarlierVersion({
  history: { viewing, version, restoring, view, restore },
  canRestore,
  children,
}: {
  history: History;
  canRestore: boolean;
  children: (version: AiArtifactVersion) => React.ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <>
      <div className="flex min-w-0 flex-wrap items-center gap-2 rounded-xl border border-border bg-accent px-4 py-2 text-accent-foreground">
        <p role="status" className="min-w-0 flex-1 basis-48 break-words">
          {t('aiArtifact.versions.viewing', { revision: viewing, title: version.data?.title ?? '' })}
        </p>
        <Button variant="outline" size="sm" disabled={restoring} onClick={() => view(null)}>
          {t('aiArtifact.versions.latest')}
        </Button>
        {canRestore && (
          <Button size="sm" disabled={restoring || !version.data || version.isError} onClick={() => void restore()}>
            {t(restoring ? 'aiArtifact.versions.restoring' : 'aiArtifact.versions.restore')}
          </Button>
        )}
      </div>
      {version.isError && (
        <p role="alert" className="text-destructive">
          {t('aiArtifact.versions.openFailed')}
        </p>
      )}
      {version.data && !version.isError && children(version.data)}
    </>
  );
}

export function VersionList({
  history: { versions, viewing, restoring, view },
  owned,
}: {
  history: History;
  owned: boolean;
}) {
  const { t, i18n } = useTranslation();
  return (
    <section aria-label={t('aiArtifact.versions.title')} className="flex flex-col gap-3">
      <h2 className="pr-10 text-base leading-8 font-semibold">{t('aiArtifact.versions.title')}</h2>
      {!owned && <p className="text-sm text-muted-foreground">{t('aiArtifact.versions.sinceShared')}</p>}
      {versions.isError && <p role="alert">{t('aiArtifact.versions.loadFailed')}</p>}
      {versions.data?.items.length === 0 && (
        <p className="text-sm text-muted-foreground">
          {t(owned ? 'aiArtifact.versions.none' : 'aiArtifact.versions.noneShared')}
        </p>
      )}
      {!!versions.data?.items.length && (
        <>
          <ul className="-mx-4 flex flex-col gap-1">
            {versions.data.items.map(item => (
              <li key={item.revision}>
                <Button
                  disabled={restoring}
                  variant={item.revision === viewing ? 'secondary' : 'ghost'}
                  aria-current={item.revision === viewing ? 'true' : undefined}
                  className="h-auto w-full flex-col items-start gap-0.5 whitespace-normal break-all py-2 text-left"
                  onClick={() => view(item.revision)}
                >
                  <span>
                    {t('aiArtifact.versions.item', { revision: item.revision })} · {item.title}
                  </span>
                  <span className="text-xs font-normal text-muted-foreground">
                    {new Date(item.savedAt).toLocaleString(i18n?.language)}
                    {item.writer &&
                      ` · ${t('aiArtifact.versions.writtenBy', {
                        name: item.writer.name ?? t('aiArtifact.writerLeft'),
                      })}`}
                  </span>
                </Button>
              </li>
            ))}
          </ul>
          <p className="text-xs text-muted-foreground">{t('aiArtifact.versions.kept', { limit: versions.data.limit })}</p>
        </>
      )}
    </section>
  );
}
