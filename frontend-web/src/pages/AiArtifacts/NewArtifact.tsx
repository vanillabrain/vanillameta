import React from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useQueryClient } from '@tanstack/react-query';
import { AiArtifactKind, aiArtifactService } from '@/api/aiArtifactService';
import { Button } from '@/components/ui/button';
import { artifactListNavigation } from '@/helpers/artifactNavigation';
import ArtifactEditor from './ArtifactEditor';
import { personalLibrarySessionScope } from '@/api/personalLibraryService';
import { draftKey } from './keptDrafts';
import { useSessionScope } from './useSessionScope';

const KINDS: AiArtifactKind[] = ['document', 'sheet', 'chart', 'html'];

export default function NewArtifact() {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const { listHref, link } = artifactListNavigation(useLocation());
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const scope = useSessionScope();
  const kind = KINDS.find(item => item === params.get('kind'));
  return (
    <main className="mx-auto flex w-full min-w-0 max-w-[1280px] flex-col gap-6 p-4 sm:p-8 lg:p-12">
      <Button asChild variant="ghost" className="h-10 self-start">
        <Link to={listHref}>{t('aiArtifact.back')}</Link>
      </Button>
      <h1 className="text-2xl font-semibold">{t('aiArtifact.new.title')}</h1>
      {kind ? (
        <ArtifactEditor
          key={`${scope}:${kind}`}
          kind={kind}
          keepAs={draftKey(scope, `new:${kind}`)}
          onSave={async (title, content) => {
            // Requests carry whichever account is signed in now; this text belongs to the one that wrote it.
            if (scope !== personalLibrarySessionScope()) throw { response: { status: 401, data: null } };
            const made = await aiArtifactService.create(kind, title, content);
            void queryClient.invalidateQueries({ queryKey: ['artifact-hub', 'ai-artifacts'] });
            return made.id;
          }}
          onDone={id => navigate(link(`/ai-artifacts/${id}`), { replace: true })}
          onCancel={() => navigate(listHref)}
        />
      ) : (
        <>
          <p>{t('aiArtifact.new.choose')}</p>
          <ul className="grid gap-3 sm:grid-cols-2">
            {KINDS.map(item => (
              <li key={item}>
                <Link
                  to={link(`/ai-artifacts/new?kind=${item}`)}
                  className="flex h-full flex-col gap-1 rounded-xl border border-border bg-card p-5 hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50"
                >
                  <span className="font-semibold">{t(`aiArtifact.new.${item}`)}</span>
                  <span className="text-sm text-muted-foreground">{t(`aiArtifact.new.${item}Hint`)}</span>
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}
    </main>
  );
}
