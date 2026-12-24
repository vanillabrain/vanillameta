import React, { useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { aiArtifactService } from '@/api/aiArtifactService';
import { personalLibrarySessionScope } from '@/api/personalLibraryService';
import { commentFailure } from '@/components/comments/commentModel';
import { Button } from '@/components/ui/button';
import { artifactListNavigation } from '@/helpers/artifactNavigation';
import ArtifactBody from './ArtifactBody';
import ArtifactComments from './ArtifactComments';
import DeleteArtifact from './DeleteArtifact';
import EditArtifact from './EditArtifact';
import SharePanel from './SharePanel';
import { draftKey, keptDraft } from './keptDrafts';
import { useSessionScope } from './useSessionScope';
import VersionHistory from './VersionHistory';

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
  const [earlier, setEarlier] = useState<{ key: string; revision: number } | null>(null);
  // A read that failed for a moment keeps the artifact, and a comment being typed, on screen.
  const refused = [401, 403, 404].includes(commentFailure(query.error).status ?? 0);
  const artifact = refused ? undefined : query.data;
  const key = `${scope}:${artifact?.id}`;
  // Leaving this artifact (or the session) forgets the earlier revision, so coming back shows the latest.
  if (earlier && earlier.key !== key) setEarlier(null);
  const viewing = earlier?.key === key ? earlier.revision : null;
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const keepAs = draftKey(scope, artifact?.id ?? '');
  if (editingKey && artifact && editingKey !== key) setEditingKey(null);
  // Unsaved text from an earlier visit opens the editor again.
  else if (artifact?.canDelete && editingKey !== key && keptDraft(keepAs)) setEditingKey(key);
  const editing = !!artifact && editingKey === key;
  const reload = () => {
    void queryClient.invalidateQueries({ queryKey: ['artifact-hub', 'ai-artifacts'] });
    return query.refetch();
  };
  return (
    <main className="mx-auto flex w-full min-w-0 max-w-[1280px] flex-col gap-6 p-4 sm:p-8 lg:p-12">
      <Button asChild variant="ghost" className="h-10 self-start">
        <Link to={listHref}>{t('aiArtifact.back')}</Link>
      </Button>
      {query.isLoading && <p role="status">{t('aiArtifact.loading')}</p>}
      {query.isError && (
        <p role="alert" className="text-destructive">
          {t(artifact ? 'aiArtifact.refreshFailed' : 'aiArtifact.error')}
        </p>
      )}
      {artifact && (
        <>
          <h1 className="break-words text-2xl font-semibold">{artifact.title}</h1>
          <p className="text-sm text-muted-foreground">
            {t('aiArtifact.revision')} {artifact.revision}
            {artifact.ownership === 'received' && (
              <>
                {' · '}
                <span>{t('aiArtifact.sharedBy', { name: artifact.ownerName })}</span>
              </>
            )}
          </p>
          {/* Editing, restoring and deleting need the same grade. */}
          {artifact.canDelete && !editing && viewing === null && (
            <Button variant="outline" className="self-start" onClick={() => setEditingKey(key)}>
              {t('aiArtifact.edit.action')}
            </Button>
          )}
          {editing ? (
            <EditArtifact
              key={key}
              artifact={artifact}
              keepAs={keepAs}
              onReload={async () => (await reload()).data}
              onClose={() => setEditingKey(null)}
            />
          ) : artifact.ownership === 'owned' ? (
            <VersionHistory
              key={`${scope}:${artifact.id}`}
              id={artifact.id}
              revision={artifact.revision}
              scope={scope}
              current={<ArtifactBody artifact={artifact} />}
              renderVersion={version => <ArtifactBody key={version.revision} artifact={version} />}
              viewing={viewing}
              onViewingChange={revision => setEarlier(revision === null ? null : { key, revision })}
              canRestore={artifact.canDelete}
              onChanged={reload}
            />
          ) : (
            <ArtifactBody artifact={artifact} />
          )}
          <ArtifactComments
            key={`comments:${scope}:${artifact.id}`}
            id={artifact.id}
            revision={artifact.revision}
            scope={scope}
            pausedOnEarlier={viewing !== null && viewing !== artifact.revision}
            onStale={async () => !(await query.refetch()).isError}
          />
          {artifact.ownership === 'owned' && !editing && (
            <>
              <SharePanel key={artifact.id} id={artifact.id} canShare={artifact.canShare} scope={scope} />
              {artifact.canDelete && (
                <DeleteArtifact
                  key={artifact.id}
                  id={artifact.id}
                  revision={artifact.revision}
                  onDeleted={stillHere => {
                    queryClient.removeQueries({ queryKey: ['artifact-hub', 'ai-artifacts'] });
                    if (stillHere) navigate(listHref);
                  }}
                />
              )}
            </>
          )}
        </>
      )}
    </main>
  );
}
