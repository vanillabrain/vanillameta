import React, { useCallback, useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useLocation, useSearchParams } from 'react-router-dom';
import { personalLibrarySessionScope } from '@/api/personalLibraryService';
import { CommentComposer, CommentFlag, CommentThreadItem } from '@/components/comments/CommentThread';
import { CommentEntry, commentError, commentFailure } from '@/components/comments/commentModel';
import { Proposal } from '@/components/useProposal';
import { Button } from '@/components/ui/button';
import { locateInDocument, TextAnchor } from '../Reports/reportAnchor';
import { plainQuote } from './passages';
import { ArtifactCommentList, ArtifactCommentWrite, artifactCommentApi } from './artifactCommentApi';

/** Several people's AIs can write here, so an AI comment also names the account behind it. */
const withAccount = (comment: CommentEntry): CommentEntry =>
  comment.author.kind === 'ai' && comment.author.userId
    ? {
        ...comment,
        author: { ...comment.author, clientName: `${comment.author.clientName ?? 'AI'} (${comment.author.userId})` },
      }
    : comment;

export const useArtifactComments = (id: string, scope: string | null) =>
  useQuery({
    queryKey: ['ai-artifact', scope, id, 'comments'],
    queryFn: async ({ signal }) => {
      const list = await artifactCommentApi.list(id, signal);
      if (scope !== personalLibrarySessionScope()) throw new Error('Session changed');
      return list;
    },
    retry: false,
    refetchOnWindowFocus: true,
  });

/** The thread in the address, and a value that is new each time someone follows a link, also the same link again. */
export function useThreadLink() {
  const linked = useSearchParams()[0].get('thread');
  const { key, hash } = useLocation();
  const [visit, setVisit] = useState(key);
  // A footnote inside a document only changes the hash.
  if (!hash && visit !== key) setVisit(key);
  return { linked, visit };
}

/** One conversation for the owner and everyone the artifact is shared with. */
export default function ArtifactComments({
  id,
  revision,
  scope,
  proposal,
  pausedOnEarlier = false,
  passage = null,
  onPassage,
  markdown = null,
  picked: pickedOnPage = null,
  onActive,
  onStale,
}: {
  id: string;
  /** The revision on screen: a new comment is about this one. */
  revision: number;
  scope: string | null;
  /** A comment the screen wrote for the person to read, change and send. */
  proposal?: Proposal;
  /** An earlier revision is on screen, so a new comment would be filed against content it is not about. */
  pausedOnEarlier?: boolean;
  /** The words that the next comment is about. Without them it is about all of the artifact. */
  passage?: TextAnchor | null;
  onPassage?: (passage: null) => void;
  /** The document as it is on the screen, to say whether the words of a comment are still in it. */
  markdown?: string | null;
  /** A thread that was pressed on the page. */
  picked?: { id: string } | null;
  onActive?: (thread: string | null) => void;
  /** Reads the artifact again and says whether that worked. */
  onStale: () => Promise<boolean>;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { linked, visit } = useThreadLink();
  const [picked, setPicked] = useState<{ visit: string; id: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const queryKey = ['ai-artifact', scope, id, 'comments'];
  const query = useArtifactComments(id, scope);
  const threads = query.data?.threads;
  const active = picked?.visit === visit ? picked.id : linked;
  useEffect(() => {
    if (pickedOnPage) setPicked({ visit, id: pickedOnPage.id });
  }, [pickedOnPage]);
  useEffect(() => onActive?.(active), [active]);
  const list = useRef<HTMLOListElement | null>(null);
  const composer = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (passage) composer.current?.querySelector('textarea')?.focus();
  }, [passage]);
  useEffect(() => {
    if (pickedOnPage && list.current)
      Array.from(list.current.children)
        .find(item => item.id === `comment-thread-${pickedOnPage.id}`)
        ?.scrollIntoView({ block: 'nearest' });
  }, [pickedOnPage]);
  const hasLinked = !!threads?.some(thread => thread.id === linked);
  // A notification link opens the screen with ?thread=; the ref runs once the list has that thread, and on each visit.
  const showLinked = useCallback(
    (threadList: HTMLOListElement | null) => {
      list.current = threadList;
      if (threadList && hasLinked)
        Array.from(threadList.children)
          .find(item => item.id === `comment-thread-${linked}`)
          ?.scrollIntoView({ block: 'center' });
    },
    [linked, hasLinked, visit],
  );

  const run = async (action: () => Promise<ArtifactCommentWrite>) => {
    if (busy) return false;
    // Someone else signed in from another tab: this text is not theirs to send. Reading again resets the screen.
    if (scope !== personalLibrarySessionScope()) {
      void onStale();
      return false;
    }
    setBusy(true);
    setError('');
    try {
      const { thread } = await action();
      if (scope !== personalLibrarySessionScope()) {
        void onStale();
        return false;
      }
      // A list read that started before this write must not replace its result.
      await queryClient.cancelQueries({ queryKey });
      queryClient.setQueryData<ArtifactCommentList>(
        queryKey,
        now =>
          now && {
            ...now,
            threads: now.threads.some(item => item.id === thread.id)
              ? now.threads.map(item => (item.id === thread.id ? thread : item))
              : [...now.threads, thread],
          },
      );
      setPicked({ visit, id: thread.id });
      return true;
    } catch (cause) {
      const { status, code } = commentFailure(cause);
      if (code === 'ARTIFACT_ANCHOR_NOT_LOCATED') setError(t('aiArtifact.comments.passageGone'));
      else if (code === 'REVISION_CONFLICT')
        setError(t((await onStale()) ? 'aiArtifact.comments.stale' : 'aiArtifact.comments.staleNotLoaded'));
      else setError(commentError(cause, '아티팩트'));
      if (status === 403 || status === 404 || status === 409) void query.refetch();
      return false;
    } finally {
      setBusy(false);
    }
  };

  const failedStatus = query.isError ? commentFailure(query.error).status : null;
  const unavailable = failedStatus === 403 || failedStatus === 404;
  return (
    <section aria-label={t('aiArtifact.comments.title')} className="flex min-w-0 flex-col gap-3">
      <div className="flex h-8 items-center justify-between gap-3 pr-10">
        <h2 className="text-base font-semibold">{t('aiArtifact.comments.title')}</h2>
        {!unavailable && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy || query.isFetching}
            onClick={() => void query.refetch()}
          >
            {t('aiArtifact.comments.refresh')}
          </Button>
        )}
      </div>
      {unavailable ? (
        <p className="text-sm text-muted-foreground">{t('aiArtifact.comments.unavailable')}</p>
      ) : (
        <>
          <p className="break-keep text-sm text-muted-foreground">{t('aiArtifact.comments.audience')}</p>
          {query.isLoading && <p role="status">{t('aiArtifact.comments.loading')}</p>}
          {(error || query.isError) && (
            <p role="alert" className="text-sm text-destructive">
              {error || t('aiArtifact.comments.loadFailed')}
            </p>
          )}
          {threads?.length === 0 && <p className="text-sm text-muted-foreground">{t('aiArtifact.comments.none')}</p>}
          {!!threads?.length && (
            <ol ref={showLinked} className="report-comment-threads text-sm">
              {threads.map(thread => {
                const resolved = thread.status === 'resolved';
                const { anchor } = thread;
                const quote = anchor ? anchor.quote : null;
                const place =
                  anchor && markdown !== null ? locateInDocument(anchor as TextAnchor, markdown) : thread.location;
                const lost = quote !== null && (!quote || place.status === 'detached');
                return (
                  <CommentThreadItem
                    key={thread.id}
                    threadId={thread.id}
                    label={t('aiArtifact.comments.on', { revision: thread.artifactRevision })}
                    meta={resolved ? t('aiArtifact.comments.resolved') : ''}
                    notes={
                      <>
                        {quote && (
                          <blockquote className="line-clamp-3 border-l-2 border-amber-400 pl-2 text-sm break-words text-muted-foreground">
                            {plainQuote(quote)}
                          </blockquote>
                        )}
                        {lost && <CommentFlag>{t('aiArtifact.comments.lost')}</CommentFlag>}
                        {quote && place.status === 'ambiguous' && (
                          <CommentFlag>{t('aiArtifact.comments.unclear')}</CommentFlag>
                        )}
                        {quote === null && thread.artifactRevision < revision && (
                          <CommentFlag tone="info">{t('aiArtifact.comments.older')}</CommentFlag>
                        )}
                      </>
                    }
                    comments={thread.comments.map(withAccount)}
                    resolved={resolved}
                    active={active === thread.id}
                    busy={busy}
                    onSelect={() => setPicked({ visit, id: thread.id })}
                    onToggleStatus={
                      thread.canManage
                        ? () =>
                            void run(() =>
                              artifactCommentApi.setStatus(id, thread.id, {
                                requestId: crypto.randomUUID(),
                                status: resolved ? 'open' : 'resolved',
                                expectedStatusVersion: thread.statusVersion,
                              }),
                            )
                        : undefined
                    }
                    onReply={(body, requestId) => run(() => artifactCommentApi.reply(id, thread.id, { requestId, body }))}
                  />
                );
              })}
            </ol>
          )}
          {query.data && (
            <div ref={composer} hidden={pausedOnEarlier}>
              {passage && (
                <div className="mb-2 flex items-start gap-2 text-sm">
                  <blockquote className="line-clamp-3 border-l-2 border-amber-400 pl-2 text-sm break-words text-muted-foreground min-w-0 flex-1">
                    {plainQuote(passage.quote)}
                  </blockquote>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t('aiArtifact.comments.wholeInstead')}
                    title={t('aiArtifact.comments.wholeInstead')}
                    onClick={() => onPassage?.(null)}
                  >
                    <X />
                  </Button>
                </div>
              )}
              <CommentComposer
                label={passage ? t('aiArtifact.comments.newOnPassage') : t('aiArtifact.comments.new', { revision })}
                submit={t('aiArtifact.comments.send')}
                disabled={busy || pausedOnEarlier}
                scope={passage ? `${passage.start}:${passage.quote}` : String(revision)}
                proposal={proposal}
                send={async (body, requestId) => {
                  const anchor = passage ?? undefined;
                  const done = await run(() =>
                    artifactCommentApi.createThread(id, { requestId, revision, body, ...(anchor && { anchor }) }),
                  );
                  if (done && anchor) onPassage?.(null);
                  return done;
                }}
              />
            </div>
          )}
          {query.data && pausedOnEarlier && (
            <p className="text-sm text-muted-foreground">{t('aiArtifact.comments.pausedOnEarlier')}</p>
          )}
        </>
      )}
    </section>
  );
}
