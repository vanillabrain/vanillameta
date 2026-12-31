import React from 'react';
import { useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { UnknownKindError } from '@/api/aiArtifactKinds';
import { aiArtifactService } from '@/api/aiArtifactService';
import { commentFailure } from '@/components/comments/commentModel';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import Seo from '@/seo/Seo';
import ArtifactBody from './ArtifactBody';

/** The page a link opens without sign-in. The token is in the hash, which the browser does not send to the server. */
export default function PublicArtifact() {
  const { t } = useTranslation();
  const token = useLocation().hash.slice(1);
  const query = useQuery({
    queryKey: ['public-ai-artifact', token],
    queryFn: ({ signal }) => aiArtifactService.publicArtifact(token, signal),
    enabled: !!token,
    retry: false,
    refetchOnWindowFocus: false,
    gcTime: 0,
  });
  const gone = !token || commentFailure(query.error).status === 404;
  const isUnknown = query.error instanceof UnknownKindError;
  // A link that was revoked while the page was open leaves its last answer in the query.
  const artifact = gone ? undefined : query.data;
  return (
    <main
      className={cn(
        'mx-auto flex w-full min-w-0 flex-col gap-6 p-4 sm:p-8 lg:p-10',
        artifact?.kind !== 'design' && 'max-w-[1280px]',
      )}
    >
      {gone && <p role="alert">{t('aiArtifact.public.gone')}</p>}
      {isUnknown && <p role="alert">{t('aiArtifact.unknownKind')}</p>}
      {!gone && !isUnknown && query.isError && (
        <div className="flex flex-col items-start gap-3">
          <p role="alert">{t('aiArtifact.public.failed')}</p>
          <Button variant="outline" className="h-10" disabled={query.isFetching} onClick={() => void query.refetch()}>
            {t('aiArtifact.public.retry')}
          </Button>
        </div>
      )}
      {query.isPending && token && <p role="status">{t('aiArtifact.loading')}</p>}
      {artifact && (
        <>
          <Seo title={artifact.title} />
          <header className={cn('flex flex-col gap-2', artifact.kind === 'document' && 'mx-auto w-full max-w-[840px]')}>
            <h1 className="break-words text-2xl font-semibold">{artifact.title}</h1>
            {artifact.kind === 'html' && <p className="text-sm text-muted-foreground">{t('aiArtifact.public.madeBy')}</p>}
          </header>
          <ArtifactBody artifact={artifact} reader="public" title={artifact.title} />
        </>
      )}
    </main>
  );
}
