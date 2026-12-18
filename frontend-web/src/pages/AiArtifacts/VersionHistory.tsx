import React, { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { aiArtifactService, AiArtifactVersion } from '@/api/aiArtifactService';
import { personalLibrarySessionScope } from '@/api/personalLibraryService';
import { Button } from '@/components/ui/button';

type Props = {
  id: string;
  /** The current revision, so the list is read again after an update. */
  revision: number;
  scope: string | null;
  current: React.ReactNode;
  renderVersion: (version: AiArtifactVersion) => React.ReactNode;
  /** Tells the page when an earlier revision is on screen (a revision number) or the latest is (null). */
  onViewingChange?: (revision: number | null) => void;
};

/** The owner's body area: the latest content, or an earlier revision picked from the list below it. */
export default function VersionHistory({ id, revision, scope, current, renderVersion, onViewingChange }: Props) {
  const { t, i18n } = useTranslation();
  const [viewing, setViewingState] = useState<number | null>(null);
  const setViewing = (next: number | null) => {
    setViewingState(next);
    onViewingChange?.(next);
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
  const savedAt = (value: string) => new Date(value).toLocaleString(i18n?.language);
  return (
    <>
      {viewing === null ? (
        current
      ) : (
        <>
          <div className="flex min-w-0 flex-wrap items-center gap-3 rounded-xl border border-border bg-muted p-4">
            <p role="status" className="min-w-0 break-words">
              {t('aiArtifact.versions.viewing', { revision: viewing, title: version.data?.title ?? '' })}
            </p>
            <Button variant="outline" onClick={() => setViewing(null)}>
              {t('aiArtifact.versions.latest')}
            </Button>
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
