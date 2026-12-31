import React from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { UnknownKindError } from '@/api/aiArtifactKinds';
import { AiArtifactDetail, aiArtifactService } from '@/api/aiArtifactService';
import { personalLibrarySessionScope } from '@/api/personalLibraryService';
import { commentFailure } from '@/components/comments/commentModel';
import { artifactListNavigation } from '@/helpers/artifactNavigation';
import Seo from '@/seo/Seo';
import ArtifactScreen from './ArtifactScreen';
import ArtifactToolbar from './ArtifactToolbar';
import { useSessionScope } from './useSessionScope';

export default function AiArtifactView() {
  const { t } = useTranslation();
  const { id } = useParams();
  const { listHref } = artifactListNavigation(useLocation());
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const scope = useSessionScope();
  const query = useQuery({
    queryKey: ['ai-artifact', scope, id],
    queryFn: async ({ signal }) => {
      const detail = await aiArtifactService.detail(id as string, signal);
      if (scope !== personalLibrarySessionScope()) throw new Error('Session changed');
      return detail;
    },
    enabled: !!scope && !!id,
    retry: false,
    refetchOnWindowFocus: false,
  });
  // A read that failed for a moment keeps the artifact, and a comment being typed, on screen.
  const refused = [401, 403, 404].includes(commentFailure(query.error).status ?? 0);
  const artifact = refused ? undefined : query.data;
  return (
    <main className="flex w-full min-w-0 flex-1 flex-col bg-muted">
      {artifact && <Seo title={artifact.title} />}
      {!artifact && <ArtifactToolbar />}
      {query.isLoading && (
        <p role="status" className="p-6 text-muted-foreground">
          {t('aiArtifact.loading')}
        </p>
      )}
      {query.isError && (
        <p role="alert" className="px-6 pt-4 text-destructive">
          {t(
            artifact
              ? 'aiArtifact.refreshFailed'
              : query.error instanceof UnknownKindError
              ? 'aiArtifact.unknownKind'
              : 'aiArtifact.error',
          )}
        </p>
      )}
      {artifact && (
        <ArtifactScreen
          key={`${scope}:${artifact.id}`}
          artifact={artifact}
          scope={scope}
          onReload={() => {
            void queryClient.invalidateQueries({ queryKey: ['artifact-hub', 'ai-artifacts'] });
            return query.refetch();
          }}
          // Saved by hand as one goes: the next look at it, and a comment on it, start from this revision.
          onSaved={async ({ revision, title, content, images }) => {
            const queryKey = ['ai-artifact', scope, id];
            // A read that started before must not put the older text back. The first read has nothing to go back to.
            if (queryClient.getQueryData(queryKey)) await queryClient.cancelQueries({ queryKey, exact: true });
            queryClient.setQueryData<AiArtifactDetail>(queryKey, known =>
              known && known.revision < revision
                ? {
                    ...known,
                    revision,
                    title,
                    content,
                    images: { ...known.images, ...Object.fromEntries(images.map(image => [image.id, image.url])) },
                    updatedAt: new Date().toISOString(),
                  }
                : known,
            );
            void queryClient.invalidateQueries({ queryKey: ['artifact-hub', 'ai-artifacts'] });
          }}
          onDeleted={stillHere => {
            queryClient.removeQueries({ queryKey: ['artifact-hub', 'ai-artifacts'] });
            if (stillHere) navigate(listHref);
          }}
        />
      )}
    </main>
  );
}
