import React, { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { AppWindow, ChartColumn, FileText, LucideIcon, Presentation, Table2 } from 'lucide-react';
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
import { deckText } from './slides/deck';
import { firstDeck } from './slides/layouts';
import { slideWords } from './slides/SlidesEditor';
import { useSessionScope } from './useSessionScope';

const KINDS: [AiArtifactKind, LucideIcon][] = [
  ['chart', ChartColumn],
  ['html', AppWindow],
];

const CARD =
  'flex h-full w-full items-start gap-4 rounded-xl border border-border bg-card p-5 text-left transition-colors hover:border-primary/40 hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-60';

function KindCard({ kind, icon: Icon }: { kind: AiArtifactKind; icon: LucideIcon }) {
  const { t } = useTranslation();
  return (
    <>
      <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-accent text-primary">
        <Icon aria-hidden="true" className="size-5" />
      </span>
      <span className="flex min-w-0 flex-col gap-1">
        <span className="font-semibold">{t(`aiArtifact.new.${kind}`)}</span>
        <span className="text-sm text-muted-foreground">{t(`aiArtifact.new.${kind}Hint`)}</span>
      </span>
    </>
  );
}

const EMPTY_SHEET = { rows: 10, columns: 4 };

/** These are saved as one goes, so there is one from the start. */
function NewSaved({ kind, icon }: { kind: 'slides' | 'sheet' | 'document'; icon: LucideIcon }) {
  const { t } = useTranslation();
  const { link } = artifactListNavigation(useLocation());
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [state, setState] = useState<'busy' | 'failed' | null>(null);
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  const make = async () => {
    setState('busy');
    try {
      const content =
        kind === 'slides'
          ? { html: deckText(firstDeck(slideWords(t))) }
          : kind === 'document'
          ? { markdown: '' }
          : {
              columns: Array.from({ length: EMPTY_SHEET.columns }, (_, index) =>
                t('aiArtifact.edit.defaultColumn', { column: index + 1 }),
              ),
              rows: Array.from({ length: EMPTY_SHEET.rows }, () => Array(EMPTY_SHEET.columns).fill(null)),
            };
      const made = await aiArtifactService.create(kind, t(`aiArtifact.${kind}.untitled`), content);
      void queryClient.invalidateQueries({ queryKey: ['artifact-hub', 'ai-artifacts'] });
      // Whoever went elsewhere meanwhile finds it in the list.
      if (!here.current) return;
      navigate(link(`/ai-artifacts/${made.id}`), { state: { editing: true } });
      window.scrollTo(0, 0);
    } catch {
      setState('failed');
    }
  };
  return (
    <>
      <button type="button" className={CARD} disabled={state === 'busy'} onClick={() => void make()}>
        <KindCard kind={kind} icon={icon} />
      </button>
      {state === 'failed' && (
        <p role="alert" className="mt-2 text-sm text-destructive">
          {t(`aiArtifact.${kind}.notMade`)}
        </p>
      )}
    </>
  );
}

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
            <CreateByAi examples={[1, 2, 3, 4].map(number => t(`aiArtifact.ai.example${number}`))} />
            <h2 className="text-center text-2xl font-semibold">{t('aiArtifact.new.manual')}</h2>
            <ul className="grid gap-3 sm:grid-cols-2">
              <li>
                <NewSaved kind="slides" icon={Presentation} />
              </li>
              <li>
                <NewSaved kind="document" icon={FileText} />
              </li>
              <li>
                <NewSaved kind="sheet" icon={Table2} />
              </li>
              {KINDS.map(([item, icon]) => (
                <li key={item}>
                  <Link to={link(`/ai-artifacts/new?kind=${item}`)} className={CARD}>
                    <KindCard kind={item} icon={icon} />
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
