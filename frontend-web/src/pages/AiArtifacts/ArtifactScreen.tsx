import React, { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { History, MessageSquare, MessageSquarePlus, Pencil, Sparkles, UserPlus, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router-dom';
import { AiArtifactDetail, AiArtifactKind, aiArtifactService } from '@/api/aiArtifactService';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import ArtifactAiPanel from './ArtifactAiPanel';
import ArtifactBody from './ArtifactBody';
import ArtifactComments, { useArtifactComments, useThreadLink } from './ArtifactComments';
import CopyArtifact from './CopyArtifact';
import ArtifactToolbar from './ArtifactToolbar';
import { useAnswerDraft } from './answerDraft';
import { readDesign, withFinished } from './design/boards';
import DesignEditor from './design/DesignEditor';
import DeleteArtifact from './DeleteArtifact';
import DraftPreview from './DraftPreview';
import EditArtifact from './EditArtifact';
import ExportArtifact from './ExportArtifact';
import { draftKey, keptDraft } from './keptDrafts';
import { PageFailure } from './pageFailure';
import { SelectedPart } from './selectedPart';
import SharePanel from './SharePanel';
import type { Saved } from './autosave';
import type { SeenSheet } from './sheet/seenSheet';
import SheetEditor from './sheet/SheetEditor';
import SlidesEditor from './slides/SlidesEditor';
import { swapDrawn } from './slides/swapDrawn';
import type { TextAnchor } from '../Reports/reportAnchor';
import { carryAnchors } from './carriedAnchors';
import { useCommentPlaces } from './useCommentPlaces';
import { usePassages } from './usePassages';
import { EarlierVersion, useVersionHistory, VersionList, VersionOutcome } from './VersionHistory';

// Only who writes needs it, and it is as large as the rest of the page.
const DocumentEditor = lazy(() => import('./document/DocumentEditor'));

const OFFERS =
  'sticky bottom-4 z-20 mx-auto flex max-w-full flex-wrap items-center justify-center gap-2 self-center px-3 print:hidden';

type Panel = 'versions' | 'comments' | 'share' | 'ai';
type Props = {
  artifact: AiArtifactDetail;
  scope: string | null;
  /** Reads the artifact again and gives back what it found. */
  onReload: () => Promise<{ data?: AiArtifactDetail; isError: boolean }>;
  /** What an editor saved on its own while it stays open. */
  onSaved: (saved: Saved) => void;
  onDeleted: (stillHere: boolean) => void;
};

/** ArtifactBody says when a design cannot be drawn. An error here would take the whole app down. */
function readOr<T>(read: () => T, otherwise: T): T {
  try {
    return read();
  } catch {
    return otherwise;
  }
}

/** One artifact in one session. The page gives it a key of both, so nothing here outlives either. */
export default function ArtifactScreen({ artifact, scope, onReload, onSaved, onDeleted }: Props) {
  const { t, i18n } = useTranslation();
  const { id, revision, canEdit } = artifact;
  const owned = artifact.ownership === 'owned';
  // Share and delete are the owner's; the grade decides the owner's restore and delete.
  const canDelete = owned && artifact.canDelete;
  // Someone who may edit sees and brings back what was saved after it was shared with them.
  const seesVersions = owned || canEdit;
  const canRestore = owned ? canDelete : canEdit;
  const { linked: linkedThread, visit } = useThreadLink();
  const keepAs = draftKey(scope, id);
  // Unsaved text from an earlier visit opens the editor again, also after the right to edit was taken away:
  // saving then says so and keeps the text.
  const navigate = useNavigate();
  const location = useLocation();
  const arrived = location.state as { aiPanel?: boolean; editing?: boolean } | null;
  const [seen, setSeen] = useState<{ sheet: () => SeenSheet } | null>(null);
  const [editing, setEditing] = useState(() => !!keptDraft(keepAs) || (arrived?.editing === true && canEdit));
  useEffect(() => {
    // Only on arrival: reading the page again, or coming back to it, must not open the editor again.
    if (arrived?.editing) navigate(location, { replace: true });
  }, []);
  const slideAt = useRef(0);
  const [board, setBoard] = useState<string | null>(null);
  const isDesign = artifact.kind === 'design';
  const boards = useMemo(
    () => (isDesign ? readOr(() => readDesign(`${artifact.content.html}`).boards, []) : []),
    [isDesign, artifact.content],
  );
  const isUnreadable = isDesign && !boards.length;
  // The board that was looked at may be gone in a newer version.
  const lookedAt = boards.find(({ id: known }) => known === board) ?? boards[0] ?? null;
  // A new artifact made by the AI opens with its AI panel, so the next request is one step away.
  const openAi = arrived?.aiPanel === true;
  const [panel, setPanel] = useState<Panel | null>(linkedThread ? 'comments' : openAi && canEdit ? 'ai' : null);
  // A request still running holds back what would change the artifact under it.
  const [aiBusy, setAiBusy] = useState(false);
  // What is marked in the artifact now, and the part that the person took into the request.
  const [marked, setMarked] = useState<SelectedPart | null>(null);
  const [about, setAbout] = useState<{ part: SelectedPart; revision: number } | null>(null);
  const [proposal, setProposal] = useState<{ text: string } | null>(null);
  const [report, setReport] = useState<{ text: string } | null>(null);
  // Both are about the version that failed.
  useEffect(() => {
    setProposal(null);
    setReport(null);
  }, [revision]);
  const tellOwner = () => {
    setReport({ text: t('aiArtifact.tellOwnerText') });
    setPanel('comments');
  };
  // Only a hint for the owner: nothing is lost for this person when it does not arrive.
  const recordFailure = () => void aiArtifactService.reportFailure(id, revision).catch(() => undefined);
  const proposeFix = (failure: PageFailure | null) => {
    const { kind = '', message = '', line = null } = failure ?? {};
    const what = t(line ? 'aiArtifact.ai.fixAt' : 'aiArtifact.ai.fixWhat', { kind, message, line });
    // A part marked for another request says nothing about the failure, and an outdated one holds the sending back.
    setAbout(null);
    setProposal({ text: failure ? `${t('aiArtifact.ai.fixRequest')}\n${what}` : t('aiArtifact.ai.fixRequest') });
    setPanel('ai');
  };
  const { draft, show: showDraft } = useAnswerDraft();
  // A page stays as it is until the new one is saved: its code says nothing to most people. So does a document
  // of which only parts change, because those parts are no text to show.
  const written = draft && draft.kind !== 'html' && draft.text ? draft : null;
  // Of a design only the changed boards are written, so the present ones stay in sight.
  const preview = isDesign ? null : written;
  const drawn = isDesign && written ? readOr(() => withFinished(`${artifact.content.html}`, written.text), null) : null;
  const sent = written?.images;
  const shown = useMemo(
    () => (drawn === null ? artifact : { ...artifact, content: { html: drawn }, images: { ...artifact.images, ...sent } }),
    [artifact, drawn, sent],
  );
  // Each visit by a thread link opens the comments, also the same link again after they were closed.
  // During the render, so they are already in sight when the list scrolls to the thread.
  const [seenVisit, setSeenVisit] = useState(visit);
  if (seenVisit !== visit) {
    setSeenVisit(visit);
    if (linkedThread) setPanel('comments');
  }
  const history = useVersionHistory({ id, owned, revision, scope, enabled: seesVersions, onChanged: onReload });
  useEffect(() => setMarked(null), [revision, editing, history.viewing]);
  const comments = useArtifactComments(id, scope);
  const [marking, setMarking] = useState<{ anchor: TextAnchor; of: string } | null>(null);
  const [passageProblem, setPassageProblem] = useState<'long' | 'unclear' | null>(null);
  const [activeThread, setActiveThread] = useState<string | null>(null);
  const [pickedThread, setPickedThread] = useState<{ id: string } | null>(null);
  const [writtenText, setWrittenText] = useState<string | null>(null);
  const [page, setPage] = useState<HTMLElement | null>(null);
  const isDocument = artifact.kind === 'document';
  const markdown = !isDocument || history.viewing !== null ? null : editing ? writtenText : `${artifact.content.markdown}`;
  const saved = isDocument ? { revision, markdown: `${artifact.content.markdown}` } : null;
  const places = useCommentPlaces(comments.data, saved, markdown);
  const hasLost = !!places && Array.from(places.values()).some(place => !place);
  const lastRevision = useRef(revision);
  useEffect(() => {
    // Words that came back get their place from the server, and so do all when someone else saved in between.
    const isSkipped = isDocument && revision > lastRevision.current + 1;
    lastRevision.current = revision;
    if (hasLost || isSkipped) void comments.refetch();
  }, [revision]);
  // The comments come with the number of the newest version, and without its pictures.
  const lookForNewer = async () => {
    const { data } = await comments.refetch();
    if (data && data.revision > revision) await onReload();
  };
  const passages = (comments.data?.threads ?? []).flatMap(({ id: thread, status }) => {
    const anchor = places?.get(thread);
    return anchor && (status === 'open' || thread === activeThread) ? [{ id: thread, anchor }] : [];
  });
  // The page is written on while the comment is.
  const markedNow = useMemo(
    () => marking && markdown !== null && carryAnchors([marking.anchor], marking.of, markdown)[0],
    [marking, markdown],
  );
  // The words are gone from the page: the comment keeps its text, but has no place until another is chosen.
  const detached = !!marking && markdown !== null && !markedNow;
  const passage = detached ? null : markedNow || marking?.anchor || null;
  if (markedNow) passages.push({ id: 'new', anchor: markedNow });
  const pick = useCallback((thread: string) => {
    if (thread === 'new') return;
    setPickedThread({ id: thread });
    setPanel('comments');
  }, []);
  const { canTake, take } = usePassages({
    root: page,
    markdown,
    passages,
    active: passage ? 'new' : panel === 'comments' ? activeThread : null,
    onPick: pick,
  });
  useEffect(() => setPassageProblem(null), [canTake]);
  const commentOnMarked = () => {
    const taken = take();
    if (typeof taken === 'string') {
      setPassageProblem(taken);
      return;
    }
    setMarking({ anchor: taken, of: markdown ?? '' });
    setPanel('comments');
  };
  const commentOffer = canTake && (
    <>
      {passageProblem && (
        <span role="alert" className="rounded-md bg-background px-3 py-2 text-sm text-destructive shadow-lg">
          {t(`aiArtifact.comments.${passageProblem === 'long' ? 'tooLong' : 'markAgain'}`)}
        </span>
      )}
      <Button
        variant="outline"
        className="shadow-lg"
        // A press would take the mark away before the click.
        onMouseDown={event => event.preventDefault()}
        onClick={commentOnMarked}
      >
        <MessageSquarePlus />
        {t('aiArtifact.comments.onMarked')}
      </Button>
    </>
  );
  const open = comments.data?.threads.filter(thread => thread.status === 'open').length ?? 0;

  const side = useRef<HTMLElement>(null);
  const buttons = useRef<Partial<Record<Panel, HTMLButtonElement | null>>>({});
  const pressed = useRef(false);
  useEffect(() => {
    // Only after a press: a panel opened by a link leaves the focus alone.
    if (panel && pressed.current) side.current?.focus({ preventScroll: true });
    pressed.current = false;
  }, [panel]);
  const close = () => {
    if (panel) buttons.current[panel]?.focus({ preventScroll: true });
    setPanel(null);
  };

  useEffect(() => {
    if (!panel) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      // Sending a comment disables the pressed button, which leaves the focus on the page itself.
      const here = document.activeElement === document.body || side.current?.contains(document.activeElement);
      if (event.key === 'Escape' && !event.isComposing && !event.defaultPrevented && here) close();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [panel]);

  const button = (name: Panel, label: string, icon: React.ReactNode, text?: React.ReactNode) => (
    <Button
      ref={element => {
        buttons.current[name] = element;
      }}
      variant={panel === name ? 'secondary' : 'ghost'}
      size={text ? 'default' : 'icon'}
      aria-label={label}
      aria-expanded={panel === name}
      title={label}
      onClick={() => {
        pressed.current = true;
        // Publishing sends the latest version, so that is what the owner must see beside it.
        if (name === 'share') history.view(null);
        setPanel(panel === name ? null : name);
      }}
    >
      {icon}
      {text}
    </Button>
  );
  const commentsButton = button(
    'comments',
    open ? t('aiArtifact.comments.count', { count: open }) : t('aiArtifact.comments.title'),
    <MessageSquare />,
    open || undefined,
  );

  const editor = { artifact, keepAs, actions: commentsButton, onClose: () => swapDrawn(() => setEditing(false)) };
  const autosaved = { ...editor, onReload, onSaved };
  const form = () => <EditArtifact {...editor} onReload={async () => (await onReload()).data} />;
  const editors: Record<AiArtifactKind, () => React.ReactNode> = {
    html: form,
    chart: form,
    slides: () => <SlidesEditor {...autosaved} at={slideAt} />,
    design: () => <DesignEditor {...autosaved} board={lookedAt?.id ?? null} onBoard={setBoard} />,
    sheet: () => <SheetEditor {...autosaved} />,
    document: () => (
      <Suspense fallback={<p className="p-6 text-muted-foreground">{t('aiArtifact.loading')}</p>}>
        <div ref={setPage} className="flex min-w-0 flex-col">
          <DocumentEditor {...autosaved} onText={setWrittenText} />
          {commentOffer && <div className={OFFERS}>{commentOffer}</div>}
        </div>
      </Suspense>
    ),
  };

  return (
    <div className="flex min-w-0 flex-1 items-start">
      <div className="flex min-w-0 flex-1 flex-col self-stretch">
        {editing && !isUnreadable ? (
          editors[artifact.kind]()
        ) : (
          <>
            <ArtifactToolbar
              title={
                <>
                  <h1 className="truncate text-base leading-6 font-semibold" title={artifact.title}>
                    {artifact.title}
                  </h1>
                  <p className="truncate text-xs text-muted-foreground">
                    {t('aiArtifact.revision')} {revision}
                    {artifact.publishedRevision !== null && artifact.publishedRevision !== revision && (
                      <>
                        {' · '}
                        <span className="font-medium text-foreground">
                          {t('aiArtifact.link.shows', { revision: artifact.publishedRevision })}
                        </span>
                      </>
                    )}
                    {' · '}
                    {t('aiArtifact.updated', { at: new Date(artifact.updatedAt).toLocaleString(i18n?.language) })}
                    {!owned && (
                      <>
                        {' · '}
                        <span>{t('aiArtifact.sharedBy', { name: artifact.ownerName })}</span>
                      </>
                    )}
                    {artifact.copiedFrom && (
                      <>
                        {' · '}
                        <span>
                          {t('aiArtifact.copy.from', {
                            title: artifact.copiedFrom.title,
                            name: artifact.copiedFrom.ownerName ?? t('aiArtifact.writerLeft'),
                          })}
                        </span>
                      </>
                    )}
                    {artifact.writer && (
                      <>
                        {' · '}
                        <span>
                          {t('aiArtifact.writtenBy', {
                            name: artifact.writer.name ?? t('aiArtifact.writerLeft'),
                          })}
                        </span>
                      </>
                    )}
                  </p>
                </>
              }
            >
              {seesVersions && button('versions', t('aiArtifact.versions.title'), <History />)}
              {canEdit &&
                history.viewing === null &&
                button(
                  'ai',
                  t('aiArtifact.ai.open'),
                  <Sparkles />,
                  <span className="max-sm:hidden">{t('aiArtifact.ai.open')}</span>,
                )}
              {commentsButton}
              {history.viewing === null && (
                <ExportArtifact artifact={artifact} disabled={!!written} seen={seen} board={lookedAt?.id ?? null} />
              )}
              {artifact.canCopy && history.viewing === null && <CopyArtifact id={id} disabled={!!preview || aiBusy} />}
              {owned &&
                button(
                  'share',
                  t('aiArtifact.share.title'),
                  <UserPlus />,
                  <span className="max-sm:hidden">{t('aiArtifact.share.add')}</span>,
                )}
              {canDelete && <DeleteArtifact id={id} revision={revision} onDeleted={onDeleted} disabled={aiBusy} />}
              {canEdit && history.viewing === null && (
                <Button
                  disabled={history.restoring || aiBusy}
                  onClick={() => {
                    history.view(null);
                    setPanel(current => (current === 'comments' ? current : null));
                    swapDrawn(() => setEditing(true));
                  }}
                >
                  <Pencil />
                  {t('aiArtifact.edit.action')}
                </Button>
              )}
            </ArtifactToolbar>
            <div
              className={cn(
                'mx-auto flex w-full min-w-0 flex-col gap-4 p-3 sm:p-6',
                artifact.kind !== 'design' && 'max-w-[1280px]',
              )}
            >
              <VersionOutcome history={history} />
              {history.viewing === null ? (
                <>
                  {preview && <DraftPreview draft={preview} images={artifact.images} />}
                  {drawn !== null && (
                    <p role="status" className="text-xs text-muted-foreground">
                      {t('aiArtifact.ai.draftHint')}
                    </p>
                  )}
                  {/* Kept while the draft is shown: a page someone is using comes back as it was if nothing is saved.
                      Out of sight but at its size, because a page or chart that starts at no size stays blank. */}
                  <div ref={setPage} className={cn('min-w-0', preview && 'invisible h-0 overflow-hidden print:hidden!')}>
                    <ArtifactBody
                      artifact={shown}
                      reader="member"
                      title={artifact.title}
                      onSeen={setSeen}
                      onSelect={canEdit ? setMarked : undefined}
                      onFix={canEdit && !aiBusy ? proposeFix : undefined}
                      onTell={!owned && !canEdit ? tellOwner : undefined}
                      onFailed={owned ? undefined : recordFailure}
                      failedForOthers={artifact.failedForOthers}
                      entries={{ id, owned }}
                      madeAt={artifact.createdAt}
                      slideAt={slideAt}
                      board={lookedAt?.id}
                      onBoard={setBoard}
                      onLookForNewer={lookForNewer}
                    />
                  </div>
                  {!preview && (commentOffer || (canEdit && marked && !aiBusy)) && (
                    <div className={OFFERS}>
                      {commentOffer}
                      {canEdit && marked && !aiBusy && (
                        <Button
                          className="shadow-lg"
                          // A press would take the mark away before the click.
                          onMouseDown={event => event.preventDefault()}
                          onClick={() => {
                            setAbout({ part: marked, revision });
                            setMarked(null);
                            setPanel('ai');
                          }}
                        >
                          <Sparkles />
                          {t('aiArtifact.ai.selectedAsk')}
                        </Button>
                      )}
                    </div>
                  )}
                </>
              ) : (
                <EarlierVersion history={history} canRestore={canRestore && !aiBusy}>
                  {version => (
                    <ArtifactBody
                      key={version.revision}
                      artifact={version}
                      reader="member"
                      title={version.title}
                      madeAt={artifact.createdAt}
                    />
                  )}
                </EarlierVersion>
              )}
            </div>
          </>
        )}
      </div>
      {/* Closed panels stay in the page: a comment being typed must survive a look at the versions.
          The negative margin is the footer's height, so its end does not push the panel under the app header. */}
      <aside
        ref={side}
        hidden={!panel}
        tabIndex={-1}
        aria-label={t('aiArtifact.panel')}
        className="z-30 overflow-y-auto overscroll-contain bg-background p-5 outline-none not-[[hidden]]:animate-in not-[[hidden]]:fade-in-0 max-lg:fixed max-lg:right-0 max-lg:bottom-0 max-lg:shadow-2xl max-sm:left-0 max-sm:max-h-[75dvh] max-sm:rounded-t-2xl max-sm:border-t sm:w-[380px] sm:border-l sm:max-lg:top-[7.5625rem] lg:sticky lg:top-16 lg:-mb-[50px] lg:h-[calc(100dvh-4rem)] lg:shrink-0"
      >
        <div className="sticky top-0 z-10 -mr-1 flex h-0 justify-end">
          <Button
            variant="ghost"
            size="icon-sm"
            className="bg-background"
            aria-label={t('aiArtifact.closePanel')}
            onClick={close}
          >
            <X />
          </Button>
        </div>
        {seesVersions && (
          <div hidden={panel !== 'versions'}>
            <VersionList history={history} owned={owned} />
          </div>
        )}
        {owned && panel === 'share' && (
          <SharePanel
            id={id}
            revision={revision}
            hidden={!!preview}
            canShare={artifact.canShare}
            scope={scope}
            onReload={onReload}
          />
        )}
        {/* Stays while open after the right to edit is gone: it holds the request and says why it failed. */}
        {(canEdit || panel === 'ai') && (
          <div hidden={panel !== 'ai'}>
            <ArtifactAiPanel
              id={id}
              revision={revision}
              scope={scope}
              open={panel === 'ai'}
              owned={owned}
              onReload={onReload}
              onBusyChange={setAiBusy}
              onDraft={showDraft}
              about={about?.part ?? null}
              aboutOutdated={!!about && about.revision !== revision}
              onAboutRemove={() => setAbout(null)}
              proposal={proposal}
              writing={!!draft}
              board={lookedAt && { id: lookedAt.id, name: lookedAt.name, others: boards.length - 1 }}
              onBoard={setBoard}
            />
          </div>
        )}
        <div hidden={panel !== 'comments'}>
          <ArtifactComments
            id={id}
            revision={revision}
            scope={scope}
            proposal={report}
            passage={passage}
            choice={marking}
            detached={detached}
            onPassage={chosen => setMarking(current => (current === chosen ? null : current))}
            places={places}
            picked={pickedThread}
            onActive={setActiveThread}
            pausedOnEarlier={history.viewing !== null && history.viewing !== revision}
            onStale={async () => !(await onReload()).isError}
          />
        </div>
      </aside>
    </div>
  );
}
