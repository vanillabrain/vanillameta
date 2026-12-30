import React, { useCallback, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useLocation, useSearchParams } from 'react-router-dom';
import { personalLibrarySessionScope } from '@/api/personalLibraryService';
import { CommentComposer, CommentFlag, CommentThreadItem } from '@/components/comments/CommentThread';
import { CommentEntry, commentError, commentFailure } from '@/components/comments/commentModel';
import { Proposal } from '@/components/useProposal';
import { Button } from '@/components/ui/button';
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
  const hasLinked = !!threads?.some(thread => thread.id === linked);
  // A notification link opens the screen with ?thread=; the ref runs once the list has that thread, and on each visit.
  const showLinked = useCallback(
    (list: HTMLOListElement | null) => {
      if (list && hasLinked)
        Array.from(list.children)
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
        list =>
          list && {
            ...list,
            threads: list.threads.some(item => item.id === thread.id)
              ? list.threads.map(item => (item.id === thread.id ? thread : item))
              : [...list.threads, thread],
          },
      );
      setPicked({ visit, id: thread.id });
      return true;
    } catch (cause) {
      const { status, code } = commentFailure(cause);
      if (code === 'REVISION_CONFLICT')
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
                return (
                  <CommentThreadItem
                    key={thread.id}
                    threadId={thread.id}
                    label={t('aiArtifact.comments.on', { revision: thread.artifactRevision })}
                    meta={resolved ? t('aiArtifact.comments.resolved') : ''}
                    notes={
                      thread.artifactRevision < revision && (
                        <CommentFlag tone="info">{t('aiArtifact.comments.older')}</CommentFlag>
                      )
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
            <div hidden={pausedOnEarlier}>
              <CommentComposer
                label={t('aiArtifact.comments.new', { revision })}
                submit={t('aiArtifact.comments.send')}
                disabled={busy || pausedOnEarlier}
                scope={String(revision)}
                proposal={proposal}
                send={(body, requestId) => run(() => artifactCommentApi.createThread(id, { requestId, revision, body }))}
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
