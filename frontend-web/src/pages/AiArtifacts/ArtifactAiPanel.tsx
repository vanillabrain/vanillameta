import React, { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { AiChoice } from '@/api/aiStatus';
import { AiArtifactDraft, AiArtifactConversation, AiArtifactTurn, aiArtifactService } from '@/api/aiArtifactService';
import { calculationOf, proposalPath } from '@/api/metricProposal';
import { personalLibrarySessionScope } from '@/api/personalLibraryService';
import { commentFailure } from '@/components/comments/commentModel';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import AskArtifact, { AskExtras } from './AskArtifact';
import { AskFailure, askFailure } from './askOutcome';
import { SelectedPart } from './selectedPart';

/** What went wrong last. It is not part of the conversation: the server keeps no turn of it. */
type Trouble = { instruction?: string; kind: AskFailure['kind']; message: string };

/**
 * The AI panel of an artifact: this person's conversation about it, the form, and a way back from the last
 * change. The conversation is kept by the server, which also hands it to the AI with the next request.
 */
export default function ArtifactAiPanel({
  id,
  revision,
  scope,
  open,
  owned,
  onReload,
  onBusyChange,
  onDraft,
  writing,
  about,
  aboutOutdated = false,
  onAboutRemove,
  proposal,
  board = null,
  onBoard,
}: {
  id: string;
  /** The revision on screen; an edit is made on top of it. */
  revision: number;
  scope: string | null;
  /** Whether the panel is in sight; the conversation is read when it is first opened. */
  open: boolean;
  /** Only the owner has a version history to be pointed to. */
  owned: boolean;
  /** Reads the artifact again, so the screen shows what is saved. */
  onReload: () => Promise<unknown>;
  onBusyChange: (busy: boolean) => void;
  /** The answer while it is written, and null when the screen shows the artifact again. */
  onDraft: (draft: AiArtifactDraft | null) => void;
  writing: boolean;
  /** The part of the artifact the next request is about. */
  about: SelectedPart | null;
  /** The artifact has changed since that part was marked. */
  aboutOutdated?: boolean;
  onAboutRemove: () => void;
  /** A request to put into the form, such as one about a page that failed. */
  proposal?: { text: string } | null;
  /** The board of a design that is looked at, which a request is about unless it names another. */
  board?: { id: string; name: string; others: number } | null;
  onBoard?: (id: string) => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const queryKey = ['ai-artifact', scope, id, 'ai-turns'];
  const [trouble, setTrouble] = useState<Trouble | null>(null);
  const [undoing, setUndoing] = useState(false);
  const [asking, setAsking] = useState(false);
  // A marked part stands on the board that was looked at when it was marked.
  const [aboutBoard, setAboutBoard] = useState<typeof board>(null);
  useEffect(() => setAboutBoard(about && board), [about]);
  const target = aboutBoard ?? board;
  const query = useQuery({
    queryKey,
    queryFn: async ({ signal }) => {
      const conversation = await aiArtifactService.turns(id, signal);
      if (scope !== personalLibrarySessionScope()) throw new Error('Session changed');
      return conversation;
    },
    enabled: open,
    retry: false,
  });
  const turns = query.data?.items ?? [];
  const last = turns[turns.length - 1];
  const copy = {
    failed: t('aiArtifact.ai.failed'),
    conflict: t('aiArtifact.ai.conflict'),
    stopped: t('aiArtifact.ai.stoppedEdit'),
    unknown: t(owned ? 'aiArtifact.ai.unknownEdit' : 'aiArtifact.ai.unknownEditShared'),
  };

  // The newest turn and the form are at the end of the panel.
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const panel = root.current?.closest('aside');
    if (open && panel) panel.scrollTop = panel.scrollHeight;
  }, [open, last?.id, trouble]);

  const change = async (update: (list: AiArtifactTurn[]) => AiArtifactTurn[]) => {
    // A read that started before must not put the older list back.
    await queryClient.cancelQueries({ queryKey });
    const known = queryClient.getQueryData<AiArtifactConversation>(queryKey);
    const missed = !known || queryClient.getQueryState(queryKey)?.isInvalidated;
    queryClient.setQueryData<AiArtifactConversation>(queryKey, {
      metricSource: known?.metricSource ?? null,
      items: update(known?.items ?? []),
    });
    // The earlier turns could not be read before: show this one now and try them again.
    if (missed) void queryClient.invalidateQueries({ queryKey });
  };

  const send = async (instruction: string, signal: AbortSignal, ai?: AiChoice, extras?: AskExtras): Promise<boolean> => {
    setTrouble(null);
    try {
      if (scope !== personalLibrarySessionScope()) throw { response: { status: 401, data: null } };
      const { turn } = await aiArtifactService.editByAi(id, revision, instruction, signal, {
        modelId: ai?.id,
        ...extras,
        selected: about ?? undefined,
        board: target?.id,
        onDraft,
      });
      onAboutRemove();
      await change(list => [...list.filter(item => item.id !== turn.id), turn]);
      if (turn.revision !== null) await onReload();
      if (turn.boards) {
        const { at, changed, added } = turn.boards;
        const [first] = [...changed, ...added];
        if (first && !changed.some(({ id: made }) => made === at.id)) onBoard?.(first.id);
      }
      return true;
    } catch (cause) {
      const reason = askFailure(cause, signal.aborted);
      const { status } = commentFailure(cause);
      const refused = reason.kind === 'failed' && (status === 403 || status === 404);
      const message = reason.message ?? (refused ? t('aiArtifact.ai.refused') : copy[reason.kind]);
      setTrouble({ instruction, kind: reason.kind, message });
      // A conflict or an unknown result: the screen shows what is saved now. Refused: what is still allowed.
      if (reason.kind !== 'failed' || refused) await onReload();
      if (reason.kind === 'stopped' || reason.kind === 'unknown') void queryClient.invalidateQueries({ queryKey });
      return false;
    } finally {
      onDraft(null);
    }
  };

  const undo = async (turn: AiArtifactTurn) => {
    setUndoing(true);
    setTrouble(null);
    try {
      await aiArtifactService.undoTurn(id, turn.id, revision);
      await change(list => list.map(item => (item.id === turn.id ? { ...item, undone: true } : item)));
      await onReload();
    } catch (cause) {
      const { status } = commentFailure(cause);
      const conflict = status === 409;
      setTrouble({
        kind: conflict ? 'conflict' : 'unknown',
        message: conflict
          ? t('aiArtifact.ai.conflict')
          : t(owned ? 'aiArtifact.ai.undoFailed' : 'aiArtifact.ai.undoFailedShared'),
      });
      void queryClient.invalidateQueries({ queryKey });
      await onReload();
    } finally {
      setUndoing(false);
    }
  };

  const lastSaved = [...turns].reverse().find(turn => turn.revision !== null);
  const outcomeOf = ({ revision: saved, undone }: AiArtifactTurn) => {
    if (saved === null) return t('aiArtifact.ai.answered');
    return undone ? t('aiArtifact.ai.undone', { revision: saved - 1 }) : t('aiArtifact.ai.saved', { revision: saved });
  };

  const boardsOf = ({ at, changed, added, removed, kept, reordered }: NonNullable<AiArtifactTurn['boards']>) => {
    const say = (key: string, boards: { name?: string }[]) =>
      boards.length ? [t(`aiArtifact.design.ai.${key}`, { names: boards.map(({ name }) => name).join(', ') })] : [];
    const order = reordered ? [t('aiArtifact.design.ai.reordered')] : [];
    if (!changed.length && !added.length && !removed.length) return [...order, t('aiArtifact.design.ai.none')].join(' ');
    if (!reordered && changed.length === 1 && changed[0].id === at.id && !added.length && !removed.length)
      return t('aiArtifact.design.ai.only', { name: changed[0].name, count: kept });
    return [
      ...say('changed', changed),
      ...say('added', added),
      ...say('removed', removed),
      ...(kept ? [t('aiArtifact.design.ai.kept', { count: kept })] : []),
      ...order,
    ].join(' ');
  };

  return (
    <div ref={root} className="flex min-w-0 flex-col gap-4">
      {/* Stays at the top, so the close button beside it never covers the conversation. */}
      <h2 className="sticky -top-5 z-[5] -mx-5 -mt-5 bg-background px-5 pt-5 pb-3 text-sm leading-8 font-semibold">
        {t('aiArtifact.ai.title')}
      </h2>
      <p className="-mt-4 text-xs text-muted-foreground">{t('aiArtifact.ai.hint')}</p>
      {query.isError && (
        <p role="status" className="text-sm text-muted-foreground">
          {t('aiArtifact.ai.loadFailed')}
        </p>
      )}
      {turns.length > 0 && (
        <ol aria-label={t('aiArtifact.ai.history')} className="flex min-w-0 flex-col gap-5">
          {turns.map(turn => (
            <li key={turn.id} className="flex min-w-0 flex-col gap-2 text-sm">
              <p className="max-w-[90%] self-end rounded-2xl rounded-br-sm bg-secondary px-3 py-2 break-words whitespace-pre-wrap">
                {turn.instruction}
              </p>
              {turn.selected && (
                <p className="line-clamp-2 max-w-[90%] self-end text-xs break-words text-muted-foreground">
                  {t('aiArtifact.ai.selectedOf', { text: turn.selected })}
                </p>
              )}
              {turn.files && (
                <p className="max-w-[90%] self-end text-xs break-all text-muted-foreground">
                  {t('aiArtifact.ai.attached', { names: turn.files.join(', ') })}
                </p>
              )}
              {turn.reply && <p className="leading-6 break-words whitespace-pre-wrap">{turn.reply}</p>}
              {turn.metric && (
                <div className="flex min-w-0 flex-col gap-1 rounded-lg border border-border p-3 break-words">
                  <p className="font-medium">{t('aiArtifact.ai.metric.title', { label: turn.metric.label })}</p>
                  <p>
                    {calculationOf(t, turn.metric)}
                    {turn.metric.unit && ` · ${turn.metric.unit}`}
                  </p>
                  <p className="text-xs text-muted-foreground">{t('aiArtifact.ai.metric.hint')}</p>
                  <Button asChild variant="outline" size="sm" className="mt-1 self-start">
                    <a href={proposalPath(turn.metric)} target="_blank" rel="noreferrer">
                      {t('aiArtifact.ai.metric.open')}
                    </a>
                  </Button>
                </div>
              )}
              {turn.boards && <p className="font-medium break-words">{boardsOf(turn.boards)}</p>}
              <p className="text-xs break-words text-muted-foreground">
                {turn.ai && `${turn.ai} · `}
                <span>{outcomeOf(turn)}</span>
              </p>
              {/* Only while that version is the current one: going back would drop a later change with it.
                  The first version has nothing before it. */}
              {lastSaved?.id === turn.id && !turn.undone && turn.revision === revision && revision > 1 && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="self-start"
                  disabled={undoing || asking}
                  onClick={() => void undo(turn)}
                >
                  {t('aiArtifact.ai.undo', { revision: revision - 1 })}
                </Button>
              )}
            </li>
          ))}
        </ol>
      )}
      {trouble && (
        <div role="alert" className="flex min-w-0 flex-col gap-1 rounded-lg border border-border p-3 text-sm">
          {trouble.instruction && <p className="break-words font-medium">{trouble.instruction}</p>}
          <p className={cn('break-words', trouble.kind !== 'stopped' && 'text-destructive')}>{trouble.message}</p>
        </div>
      )}
      <div className="sticky -bottom-5 -mx-5 -mb-5 flex flex-col gap-2 border-t border-border bg-background px-5 pt-3 pb-5">
        {target && target.others > 0 && (
          <p className="text-xs break-words text-muted-foreground">
            {t('aiArtifact.design.ai.lookingAt', { name: target.name })}
          </p>
        )}
        <AskArtifact
          label={t('aiArtifact.ai.editLabel')}
          placeholder={t('aiArtifact.ai.editPlaceholder')}
          submit={t('aiArtifact.ai.editSubmit')}
          run={send}
          writing={writing}
          about={about?.text}
          aboutOutdated={aboutOutdated}
          onAboutRemove={onAboutRemove}
          proposal={proposal}
          hold={undoing}
          usedSource={query.data?.metricSource}
          onBusyChange={busy => {
            setAsking(busy);
            onBusyChange(busy);
          }}
          copy={copy}
        />
      </div>
    </div>
  );
}
