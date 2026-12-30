import React from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { AppWindow, ChartColumn, FileText, LucideIcon, Table2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useQueryClient } from '@tanstack/react-query';
import { AiArtifactKind, aiArtifactService } from '@/api/aiArtifactService';
import { artifactListNavigation } from '@/helpers/artifactNavigation';
import Seo from '@/seo/Seo';
import ArtifactEditor from './ArtifactEditor';
import ArtifactToolbar from './ArtifactToolbar';
import CreateByAi from './CreateByAi';
import { personalLibrarySessionScope } from '@/api/personalLibraryService';
import { draftKey } from './keptDrafts';
import { useSessionScope } from './useSessionScope';

const KINDS: [AiArtifactKind, LucideIcon][] = [
  ['document', FileText],
  ['sheet', Table2],
  ['chart', ChartColumn],
  ['html', AppWindow],
];

export default function NewArtifact() {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const { listHref, link } = artifactListNavigation(useLocation());
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const scope = useSessionScope();
  const kind = KINDS.find(([item]) => item === params.get('kind'))?.[0];
  return (
    <main className="flex w-full min-w-0 flex-1 flex-col bg-muted">
      <Seo title={t('aiArtifact.new.title')} />
      {kind ? (
        <>
          <h1 className="sr-only">{t('aiArtifact.new.title')}</h1>
          <ArtifactEditor
            key={`${scope}:${kind}`}
            kind={kind}
            keepAs={draftKey(scope, `new:${kind}`)}
            onSave={async (title, content, _base, images) => {
              // Requests carry whichever account is signed in now; this text belongs to the one that wrote it.
              if (scope !== personalLibrarySessionScope()) throw { response: { status: 401, data: null } };
              const made = await aiArtifactService.create(kind, title, content, images);
              void queryClient.invalidateQueries({ queryKey: ['artifact-hub', 'ai-artifacts'] });
              return made.id;
            }}
            onDone={id => {
              navigate(link(`/ai-artifacts/${id}`), { replace: true });
              window.scrollTo(0, 0);
            }}
            onCancel={() => navigate(listHref)}
          />
        </>
      ) : (
        <>
          <ArtifactToolbar title={<h1 className="text-base font-semibold">{t('aiArtifact.new.title')}</h1>} />
          <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-10 sm:py-16">
            <CreateByAi examples={[t('aiArtifact.ai.example1'), t('aiArtifact.ai.example2'), t('aiArtifact.ai.example3')]} />
            <h2 className="text-center text-2xl font-semibold">{t('aiArtifact.new.manual')}</h2>
            <ul className="grid gap-3 sm:grid-cols-2">
              {KINDS.map(([item, Icon]) => (
                <li key={item}>
                  <Link
                    to={link(`/ai-artifacts/new?kind=${item}`)}
                    className="flex h-full items-start gap-4 rounded-xl border border-border bg-card p-5 transition-colors hover:border-primary/40 hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50"
                  >
                    <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-accent text-primary">
                      <Icon aria-hidden="true" className="size-5" />
                    </span>
                    <span className="flex min-w-0 flex-col gap-1">
                      <span className="font-semibold">{t(`aiArtifact.new.${item}`)}</span>
                      <span className="text-sm text-muted-foreground">{t(`aiArtifact.new.${item}Hint`)}</span>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        </>
      )}
    </main>
  );
}
