import React, { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { AppWindow, ChartColumn, FileText, LucideIcon, Palette, Presentation, Table2 } from 'lucide-react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { useQueryClient } from '@tanstack/react-query';
import { AiArtifactKind, aiArtifactService } from '@/api/aiArtifactService';
import { artifactListNavigation } from '@/helpers/artifactNavigation';
import Seo from '@/seo/Seo';
import ArtifactEditor from './ArtifactEditor';
import ArtifactToolbar from './ArtifactToolbar';
import CreateByAi from './CreateByAi';
import { loadAiStatus } from '@/api/aiStatus';
import { fetchContext } from '@/api/enterpriseService';
import { useAiStatus } from '@/hooks/useAiStatus';
import { personalLibrarySessionScope } from '@/api/personalLibraryService';
import { draftKey } from './keptDrafts';
import { designText, firstDesign } from './design/boards';
import { deckText } from './slides/deck';
import { firstDeck } from './slides/layouts';
import { slideWords } from './slides/SlidesEditor';
import { useSessionScope } from './useSessionScope';

const EMPTY_SHEET = { rows: 10, columns: 4 };

type Card = {
  icon: LucideIcon;
  /** What an artifact that is saved as one goes starts with. Null for those that are saved from a form. */
  start: ((t: TFunction) => Record<string, unknown>) | null;
};
/** In the order of the cards. */
export const CARDS: Record<AiArtifactKind, Card> = {
  slides: { icon: Presentation, start: t => ({ html: deckText(firstDeck(slideWords(t))) }) },
  design: {
    icon: Palette,
    start: t => ({
      html: designText([
        firstDesign({ title: t('aiArtifact.design.first.title'), place: t('aiArtifact.design.first.place') }),
      ]),
    }),
  },
  document: { icon: FileText, start: () => ({ markdown: '' }) },
  sheet: {
    icon: Table2,
    start: t => ({
      columns: Array.from({ length: EMPTY_SHEET.columns }, (_, index) =>
        t('aiArtifact.edit.defaultColumn', { column: index + 1 }),
      ),
      rows: Array.from({ length: EMPTY_SHEET.rows }, () => Array(EMPTY_SHEET.columns).fill(null)),
    }),
  },
  chart: { icon: ChartColumn, start: null },
  html: { icon: AppWindow, start: null },
};
const KINDS = Object.keys(CARDS) as AiArtifactKind[];

const CARD =
  'flex h-full w-full items-start gap-4 rounded-xl border border-border bg-card p-5 text-left transition-colors hover:border-primary/40 hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-60';

function KindCard({ kind }: { kind: AiArtifactKind }) {
  const { t } = useTranslation();
  const Icon = CARDS[kind].icon;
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

/** These are saved as one goes, so there is one from the start. */
function NewSaved({ kind }: { kind: AiArtifactKind }) {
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
      const made = await aiArtifactService.create(kind, t(`aiArtifact.${kind}.untitled`), CARDS[kind].start(t));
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
        <KindCard kind={kind} />
      </button>
      {state === 'failed' && (
        <p role="alert" className="mt-2 text-sm text-destructive">
          {t(`aiArtifact.${kind}.notMade`)}
        </p>
      )}
    </>
  );
}

/** Said instead of the request form while no AI is connected. The link is for who may open that screen. */
function AiOff() {
  const { t } = useTranslation();
  const [mayConnect, setMayConnect] = useState(false);
  useEffect(() => {
    const abort = new AbortController();
    // The same people the settings menu shows the screen to. Without an answer there is no link.
    fetchContext({ signal: abort.signal }).then(
      ({ membership, mode }) => {
        if (!abort.signal.aborted) setMayConnect(membership?.role === 'admin' && mode === 'managed');
      },
      () => undefined,
    );
    return () => abort.abort();
  }, []);
  return (
    <p className="m-0 text-center text-sm break-keep text-muted-foreground">
      {t('aiArtifact.new.aiOff')}
      {mayConnect && (
        <>
          {' '}
          <Link to="/ai-settings" className="text-primary underline underline-offset-4">
            {t('aiArtifact.new.aiSettings')}
          </Link>
        </>
      )}
    </p>
  );
}

const LONGEST_WAIT_MS = 1500;

/** What comes first depends on whether there is an AI, so this waits for the server's answer, but not for long. */
function Choices() {
  const { t } = useTranslation();
  const { link } = artifactListNavigation(useLocation());
  const status = useAiStatus();
  const [asked, setAsked] = useState<'answered' | 'late' | null>(null);
  useEffect(() => {
    let alive = true;
    const show = (how: 'answered' | 'late') => alive && setAsked(shown => shown ?? how);
    void loadAiStatus().then(() => show('answered'));
    const timer = window.setTimeout(() => show('late'), LONGEST_WAIT_MS);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, []);
  if (!asked) return null;
  // A form that is already on the screen may hold text, so a late answer does not take it away.
  const off = status?.configured === false && asked === 'answered';
  return (
    <>
      {!off && <CreateByAi examples={[1, 2, 3, 4, 5].map(number => t(`aiArtifact.ai.example${number}`))} />}
      <h2 className="text-center text-2xl font-semibold">{t('aiArtifact.new.manual')}</h2>
      <ul className="grid gap-3 sm:grid-cols-2">
        {KINDS.map(item => (
          <li key={item}>
            {CARDS[item].start ? (
              <NewSaved kind={item} />
            ) : (
              <Link to={link(`/ai-artifacts/new?kind=${item}`)} className={CARD}>
                <KindCard kind={item} />
              </Link>
            )}
          </li>
        ))}
      </ul>
      {off && <AiOff />}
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
  const kind = KINDS.find(item => item === params.get('kind') && !CARDS[item].start);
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
            <Choices />
          </div>
        </>
      )}
    </main>
  );
}
