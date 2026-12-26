import React, { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AiChoice, aiChoiceTarget } from '@/api/aiStatus';
import { AiArtifactDraft, aiArtifactService } from '@/api/aiArtifactService';
import { personalLibrarySessionScope } from '@/api/personalLibraryService';
import { commentFailure } from '@/components/comments/commentModel';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import AskArtifact from './AskArtifact';
import { AskFailure, askFailure } from './askOutcome';

/** The text on screen before a request: what an undo by a recipient saves back. */
type Before = { revision: number; title: string; content: Record<string, unknown> };
type Turn = {
  id: number;
  instruction: string;
  /** The AI that was asked. */
  ai?: string;
  outcome:
    | { kind: 'saved'; revision: number; before: Before; undone: boolean }
    | { kind: AskFailure['kind']; message: string };
};

/** How many earlier requests go along, so that "a little darker" can be understood. */
const EARLIER = 5;

/**
 * The AI panel of an artifact: this visit's requests and what came of each, the form, and a way back from
 * the last saved one. Turns are kept only while the screen is open.
 */
export default function ArtifactAiPanel({
  id,
  revision,
  scope,
  current,
  owned,
  onReload,
  onBusyChange,
  onDraft,
  writing,
}: {
  id: string;
  /** The revision on screen; an edit is made on top of it. */
  revision: number;
  scope: string | null;
  /** The title and content on screen, which an undo by a recipient saves back. */
  current: Pick<Before, 'title' | 'content'>;
  /** The owner undoes by restoring an earlier revision; a recipient has no version history and saves the text back. */
  owned: boolean;
  /** Reads the artifact again, so the screen shows what is saved. */
  onReload: () => Promise<unknown>;
  onBusyChange: (busy: boolean) => void;
  /** The answer while it is written, and null when the screen shows the artifact again. */
  onDraft: (draft: AiArtifactDraft | null) => void;
  writing: boolean;
}) {
  const { t } = useTranslation();
  const [turns, setTurns] = useState<Turn[]>([]);
  const [undoing, setUndoing] = useState(false);
  const [asking, setAsking] = useState(false);
  const nextId = useRef(1);
  const copy = {
    failed: t('aiArtifact.ai.failed'),
    conflict: t('aiArtifact.ai.conflict'),
    stopped: t('aiArtifact.ai.stoppedEdit'),
    unknown: t(owned ? 'aiArtifact.ai.unknownEdit' : 'aiArtifact.ai.unknownEditShared'),
  };

  const edit = async (instruction: string, signal: AbortSignal, ai?: AiChoice): Promise<boolean> => {
    nextId.current += 1;
    const turnId = nextId.current;
    const add = (outcome: Turn['outcome']) =>
      setTurns(list => [...list, { id: turnId, instruction, ai: ai && (ai.name ?? aiChoiceTarget(ai)), outcome }]);
    const earlier = turns
      .filter(({ outcome }) => outcome.kind === 'saved' && !outcome.undone)
      .map(turn => turn.instruction)
      .slice(-EARLIER);
    try {
      if (scope !== personalLibrarySessionScope()) throw { response: { status: 401, data: null } };
      const saved = await aiArtifactService.editByAi(id, revision, instruction, signal, {
        modelId: ai?.id,
        earlier,
        onDraft,
      });
      add({
        kind: 'saved',
        revision: saved.revision,
        before: { revision, title: current.title, content: current.content },
        undone: false,
      });
      await onReload();
      return true;
    } catch (cause) {
      const reason = askFailure(cause, signal.aborted);
      const { status } = commentFailure(cause);
      const refused = reason.kind === 'failed' && (status === 403 || status === 404);
      add({ kind: reason.kind, message: reason.message ?? (refused ? t('aiArtifact.ai.refused') : copy[reason.kind]) });
      // A conflict or an unknown result: the screen shows what is saved now. Refused: what is still allowed.
      if (reason.kind !== 'failed' || refused) await onReload();
      return false;
    } finally {
      onDraft(null);
    }
  };

  const lastSaved = [...turns].reverse().find(turn => turn.outcome.kind === 'saved');
  const undo = async () => {
    if (!lastSaved || lastSaved.outcome.kind !== 'saved') return;
    const { before } = lastSaved.outcome;
    setUndoing(true);
    try {
      // A recipient's undo is an ordinary save of the text from before the request, over the saved revision.
      if (owned) await aiArtifactService.restore(id, before.revision, revision);
      else await aiArtifactService.update(id, revision, before.title, before.content);
      setTurns(list =>
        list.map(turn =>
          turn.id === lastSaved.id && turn.outcome.kind === 'saved'
            ? { ...turn, outcome: { ...turn.outcome, undone: true } }
            : turn,
        ),
      );
      await onReload();
    } catch (cause) {
      const { status } = commentFailure(cause);
      nextId.current += 1;
      setTurns(list => [
        ...list,
        {
          id: nextId.current,
          instruction: '',
          outcome: {
            kind: status === 409 ? 'conflict' : 'unknown',
            message: t(
              status === 409
                ? 'aiArtifact.ai.conflict'
                : owned
                ? 'aiArtifact.ai.undoFailed'
                : 'aiArtifact.ai.undoFailedShared',
            ),
          },
        },
      ]);
      if (status === 409 || status === null || status >= 500) await onReload();
    } finally {
      setUndoing(false);
    }
  };

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-col gap-1 pr-10">
        <h2 className="text-sm font-semibold">{t('aiArtifact.ai.title')}</h2>
        <p className="text-xs text-muted-foreground">{t('aiArtifact.ai.hint')}</p>
      </div>
      {turns.length > 0 && (
        <ol aria-label={t('aiArtifact.ai.history')} className="flex min-w-0 flex-col gap-3">
          {turns.map(turn => (
            <li key={turn.id} className="flex min-w-0 flex-col gap-1 rounded-lg border border-border p-3 text-sm">
              {turn.instruction && <p className="break-words font-medium">{turn.instruction}</p>}
              {turn.ai && <p className="text-xs break-words text-muted-foreground">{turn.ai}</p>}
              {turn.outcome.kind === 'saved' ? (
                <p className="break-words">
                  {turn.outcome.undone
                    ? t('aiArtifact.ai.undone', { revision: turn.outcome.before.revision })
                    : t('aiArtifact.ai.saved', { revision: turn.outcome.revision })}
                </p>
              ) : (
                <p className={cn('break-words', turn.outcome.kind !== 'stopped' && 'text-destructive')}>
                  {turn.outcome.message}
                </p>
              )}
              {/* Only while that version is the current one: going back would drop a later change with it. */}
              {lastSaved?.id === turn.id &&
                turn.outcome.kind === 'saved' &&
                !turn.outcome.undone &&
                turn.outcome.revision === revision && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="self-start"
                    disabled={undoing || asking}
                    onClick={() => void undo()}
                  >
                    {t('aiArtifact.ai.undo', { revision: turn.outcome.before.revision })}
                  </Button>
                )}
            </li>
          ))}
        </ol>
      )}
      <AskArtifact
        label={t('aiArtifact.ai.editLabel')}
        placeholder={t('aiArtifact.ai.editPlaceholder')}
        submit={t('aiArtifact.ai.editSubmit')}
        run={edit}
        writing={writing}
        hold={undoing}
        onBusyChange={busy => {
          setAsking(busy);
          onBusyChange(busy);
        }}
        copy={copy}
      />
    </div>
  );
}
