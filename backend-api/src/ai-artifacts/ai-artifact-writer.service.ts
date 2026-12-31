import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';
import { z } from 'zod';
import { aiNotConfigured } from '../ai/ai-caller';
import { LlmGateway } from '../ai/llm-gateway.service';
import { estimateTokens } from '../ai/llm-json';
import { LONGEST_ANSWER_TOKENS } from '../ai/providers/ai-config';
import { aiChoicesNow, aiEnabled } from '../ai/providers/ai-resolve';
import { BiService } from '../bi/bi.service';
import { MetricPlaces, MetricProposal, metricProposal } from '../bi/metric-proposal';
import { lockSourceActor, sourceWriteTransaction } from '../database/source-write-lock';
import {
  ArtifactDraftEvent,
  ArtifactDraftReader,
  ParsedArtifactAnswer,
  artifactBody,
  parseArtifactAnswer,
  parseArtifactEdit,
  parseReplyOnly,
  replyOf,
  takeProposal,
} from './ai-artifact-answer';
import { assertMayWrite, openShares } from './ai-artifact-access';
import { copyArtifact } from './ai-artifact-copy';
import { AiArtifactTurnView, addTurn, conversationFor, ownTurns } from './ai-artifact-conversation';
import {
  CREATE_ARTIFACT_SYSTEM,
  EDIT_ARTIFACT_SYSTEM,
  createArtifactPrompt,
  editArtifactPrompt,
} from './ai-artifact-prompts';
import { AttachedFile, asWritten, filesOf } from './ai-artifact-files';
import { SentImage, imageLabel, imagesOf } from './ai-artifact-images';
import { MAX_ASKED, metricsBlock, metricsNamedBy } from './ai-artifact-metrics';
import { keptPart, selectionOf } from './ai-artifact-selection';
import { AiArtifactTurn } from './ai-artifact-turn.entity';
import { AiArtifactVersion } from './ai-artifact-version.entity';
import {
  AiArtifactSummary,
  AiArtifactsService,
  aiArtifactContentSchemas,
} from './ai-artifacts.service';
import {
  BoardChanges,
  BoardPlace,
  DesignEditError,
  problemsText,
  readDesign,
} from './design/design-boards';
import { sheetValues } from './sheet-values';

/** The artifact as it is after a request to the AI, and the turn that was kept of it. */
export type AiArtifactAnswered = AiArtifactSummary & { turn: AiArtifactTurnView };

export type AiArtifactWriteActor = { actorId: number; epoch: number };

/** The request that asks: it can end early, and it can hear the answer being written. */
export type AiArtifactAsk = {
  signal?: AbortSignal;
  onDraft?: (event: ArtifactDraftEvent) => void;
};

/** The output limit of one answer: a whole page, document or table comes back in it. */
export const ARTIFACT_OUTPUT_TOKENS = LONGEST_ANSWER_TOKENS;
/** A full page takes longer than the default model timeout. */
const ARTIFACT_TIMEOUT_MS = 180_000;

const instructionSchema = z.string().trim().min(1).max(4000);
const modelIdSchema = z.string().min(1).max(64).optional();
const positiveSchema = z.number().int().positive();

function instructionOf(value: unknown): string {
  const result = instructionSchema.safeParse(value);
  if (!result.success)
    throw new BadRequestException('instruction: 1 to 4000 characters are needed');
  return result.data;
}

function modelIdOf(value: unknown): string | undefined {
  const result = modelIdSchema.safeParse(value);
  if (!result.success) throw new BadRequestException('modelId: an id from /ai/status is needed');
  return result.data;
}

function positiveOf(value: unknown, name: string): number {
  const result = positiveSchema.safeParse(value);
  if (!result.success) throw new BadRequestException(`${name}: a positive integer is needed`);
  return result.data;
}

/** The name the AI is picked by, read before the call: the settings may change while it answers. */
function aiNameOf(modelId: string | undefined): string | null {
  const choices = aiChoicesNow();
  const choice = modelId ? choices.find(({ id }) => id === modelId) : choices[0];
  return choice ? choice.name ?? choice.model : null;
}

const invalidAnswer = () =>
  new BadGatewayException({
    error: 'AI_ANSWER_INVALID',
    message: 'AI 답변이 형식에 맞지 않아 저장하지 않았습니다. 다시 시도해 주세요.',
  });

function validAnswer(answer: ParsedArtifactAnswer | null): ParsedArtifactAnswer {
  if (!answer || !aiArtifactContentSchemas[answer.kind].safeParse(answer.content).success)
    throw invalidAnswer();
  return answer;
}

/** Why the boards of an answer cannot be saved, or '' when they can. */
const refusalOf = (answer: ParsedArtifactAnswer | null): string =>
  answer?.kind === 'design' ? problemsText(readDesign(String(answer.content.html)).problems) : '';

const hasSeveral = (before: BoardPlace[] | null, after?: BoardChanges) =>
  !!before &&
  !!after &&
  Math.max(before.length, after.changed.length + after.added.length + after.kept) > 1;

/** The board a request is about. Without a choice there is nothing to name. */
function lookedAtOf(boards: BoardPlace[], id: unknown): BoardPlace {
  const board = boards.length === 1 ? boards[0] : boards.find(each => each.id === id);
  if (!board)
    throw new BadRequestException(
      `board: the id of the board looked at is needed: ${boards.map(each => each.id).join(', ')}`,
    );
  return board;
}

const namesOf = (sent: { name: string }[]) => (sent.length ? sent.map(({ name }) => name) : null);

/** Left out when it does not fit what the model was told of the source: the reply still says what is missing. */
function proposalOf(raw: unknown, places: MetricPlaces | null): MetricProposal | null {
  const proposal = raw && places && metricProposal(raw, places);
  return proposal && typeof proposal !== 'string' ? proposal : null;
}

const whose = ({ actorId: userId }: AiArtifactWriteActor, artifactId: string) => ({
  artifactId,
  userId,
});

/**
 * Saves for a signed-in person: what they typed, or one new revision that the model wrote, which is
 * saved only when it is a valid artifact. Each answered request is kept as a turn, together with the
 * revision it made; the current content and the person's own latest turns are sent on every edit.
 */
@Injectable()
export class AiArtifactWriterService {
  constructor(
    private readonly artifacts: AiArtifactsService,
    private readonly gateway: LlmGateway,
    private readonly bi: BiService,
    @InjectDataSource() private readonly db: DataSource,
  ) {}

  async create(
    actor: AiArtifactWriteActor,
    instruction: unknown,
    run: AiArtifactAsk = {},
    pickedModel?: unknown,
    attached?: unknown,
    metricSource?: unknown,
    pictures?: unknown,
  ): Promise<AiArtifactAnswered> {
    const text = instructionOf(instruction);
    const modelId = modelIdOf(pickedModel);
    const files = filesOf(attached);
    const images = imagesOf(pictures);
    this.assertConfigured();
    await assertMayWrite(this.db.manager, actor.actorId);
    const { block: metrics, places } = await metricsBlock(this.bi, metricSource, actor.actorId);
    const ai = aiNameOf(modelId);
    const askFor = async (refused?: string) => {
      const said = await this.ask(
        actor,
        'artifact-create',
        CREATE_ARTIFACT_SYSTEM,
        createArtifactPrompt(text, files, metrics, refused),
        run,
        modelId,
        images,
      );
      const { text: raw, proposal } = takeProposal(said);
      return { raw, proposal, answer: parseArtifactAnswer(raw) };
    };
    const first = await askFor();
    const refused = refusalOf(first.answer);
    const { raw, proposal, answer: read } = refused ? await askFor(refused) : first;
    const answer = validAnswer(read);
    return this.commit(actor, run.signal, async manager => {
      const made = await this.artifacts.createOwn(
        { actorId: actor.actorId },
        { ...answer, images },
        manager,
      );
      const turn = {
        instruction: text,
        reply: replyOf(raw),
        ai,
        revision: made.revision,
        files: namesOf([...files, ...images]),
        selected: null,
        metric: proposalOf(proposal, places),
        boards: null,
      };
      return { ...made, turn: await addTurn(manager, whose(actor, made.id), turn) };
    });
  }

  async edit(
    actor: AiArtifactWriteActor,
    id: string,
    expectedRevision: unknown,
    instruction: unknown,
    run: AiArtifactAsk = {},
    pickedModel?: unknown,
    attached?: unknown,
    marked?: unknown,
    metricSource?: unknown,
    pictures?: unknown,
    board?: unknown,
  ): Promise<AiArtifactAnswered> {
    const text = instructionOf(instruction);
    const selected = selectionOf(marked);
    const revision = positiveOf(expectedRevision, 'expectedRevision');
    const modelId = modelIdOf(pickedModel);
    const files = filesOf(attached);
    const images = imagesOf(pictures);
    this.assertConfigured();
    // A stranger gets the same 404 as for a missing artifact; the grade is checked before the model is asked
    // and again when the answer is saved.
    const current = await this.artifacts.editable({ actorId: actor.actorId }, id);
    await assertMayWrite(this.db.manager, actor.actorId);
    if (current.revision !== revision) throw new ConflictException('revision mismatch');
    const body = artifactBody(current.kind, current.content);
    const boards = current.kind === 'design' ? readDesign(body).boards : null;
    const lookedAt = boards && lookedAtOf(boards, board);
    const at = lookedAt && { id: lookedAt.id, name: lookedAt.name };
    // The answer may repeat the whole artifact, or the whole board, so one that cannot fit the output is
    // refused before the call.
    const longest = lookedAt ? body.slice(lookedAt.start, lookedAt.end) : body;
    if (estimateTokens(longest) > ARTIFACT_OUTPUT_TOKENS)
      throw new BadRequestException({
        error: 'AI_INPUT_TOO_LARGE',
        message: 'AI에 보낼 내용이 너무 큽니다. 범위를 줄여 다시 시도해 주세요.',
      });
    const { block: metrics, places } = await metricsBlock(this.bi, metricSource, actor.actorId);
    const conversation = await conversationFor(this.db.manager, whose(actor, current.id));
    const values = await sheetValues(current);
    const ai = aiNameOf(modelId);
    const askFor = async (whole: boolean, reason = '') => {
      const answered = await this.ask(
        actor,
        'artifact-edit',
        EDIT_ARTIFACT_SYSTEM,
        editArtifactPrompt(text, current, {
          conversation,
          whole,
          files,
          metrics,
          selected,
          values: values && 'values' in values ? values.values : null,
          lookingAt: at ?? undefined,
          refused: reason,
        }),
        run,
        modelId,
        images,
      );
      const { text: raw, proposal } = takeProposal(asWritten(answered));
      const again = whole || !!reason;
      const only = parseReplyOnly(raw, again);
      if (only) return { reply: only, answer: null, proposal, refused: '' };
      try {
        const answer = parseArtifactEdit(raw, { title: current.title, body }, again);
        return answer && { reply: replyOf(raw), answer, proposal, refused: refusalOf(answer) };
      } catch (error) {
        if (!(error instanceof DesignEditError)) throw error;
        return { reply: null, answer: null, proposal, refused: error.message };
      }
    };
    // Changes that do not fit are never made in part: the same model is asked once more, for the whole or
    // with the reason why its boards were refused.
    const first = await askFor(false);
    const said = first && !first.refused ? first : await askFor(!first, first?.refused);
    if (!said || said.refused) throw invalidAnswer();
    const answer = said.answer && validAnswer(said.answer);
    if (answer && answer.kind !== current.kind) throw invalidAnswer();
    return this.commit(actor, run.signal, async manager => {
      const scope = { actorId: actor.actorId };
      // An answer without a change is kept too, for someone who may still edit.
      const saved = answer
        ? await this.artifacts.update(
            scope,
            {
              id: current.id,
              expectedRevision: revision,
              title: answer.title,
              content: answer.content,
              images,
            },
            manager,
            'editor',
          )
        : this.artifacts.summary(await this.artifacts.editable(scope, current.id, manager));
      const turn = {
        instruction: text,
        reply: said.reply,
        ai,
        revision: answer ? saved.revision : null,
        files: namesOf([...files, ...images]),
        selected: selected ? keptPart(selected) : null,
        metric: proposalOf(said.proposal, places),
        boards: hasSeveral(boards, saved.boards) ? { ...saved.boards, at } : null,
      };
      return { ...saved, turn: await addTurn(manager, whose(actor, current.id), turn) };
    });
  }

  /**
   * The person's own conversation about an artifact they may edit, and the data that it reads its numbers from: the
   * form picks that, because without it the model is not told the columns. Everyone who may write in the artifact has
   * to be able to read it, so that nobody learns of columns by writing the id of a metric they have no right to.
   */
  async turns(
    actorId: number,
    id: string,
  ): Promise<{ items: AiArtifactTurnView[]; metricSource: number | null }> {
    const current = await this.artifacts.editable({ actorId }, id);
    const named = metricsNamedBy(current.kind, current.content);
    return {
      items: await ownTurns(this.db.manager, { artifactId: current.id, userId: actorId }),
      metricSource: named
        ? await this.bi.sharedSourceOf(named.ids.slice(0, MAX_ASKED), await this.writersOf(current))
        : null,
    };
  }

  private async writersOf({ id, ownerId }: { id: string; ownerId: number }): Promise<number[]> {
    const editors = await openShares(this.db.manager)
      .andWhere('s.artifactId = :id AND s.permission = :edit', { id, edit: 'edit' })
      .getMany();
    return [ownerId, ...editors.map(({ recipientId }) => recipientId)];
  }

  /**
   * Takes back what one request changed, while its revision is still the current one: a later change would
   * be lost with it. The content from before becomes a new revision.
   */
  undo(
    actor: AiArtifactWriteActor,
    id: string,
    rawTurnId: unknown,
    expectedRevision: unknown,
  ): Promise<AiArtifactSummary> {
    const turnId = positiveOf(rawTurnId, 'turnId');
    const revision = positiveOf(expectedRevision, 'expectedRevision');
    return this.commit(actor, undefined, async manager => {
      const scope = { actorId: actor.actorId };
      const { id: artifactId } = await this.artifacts.editable(scope, id, manager);
      const turn = await manager.findOneBy(AiArtifactTurn, {
        ...whose(actor, artifactId),
        id: turnId,
        undone: false,
      });
      const before =
        turn?.revision &&
        (await manager.findOneBy(AiArtifactVersion, { artifactId, revision: turn.revision - 1 }));
      if (!before) throw new NotFoundException();
      if (turn.revision !== revision) throw new ConflictException('revision mismatch');
      const saved = await this.artifacts.update(
        scope,
        {
          id: artifactId,
          expectedRevision: revision,
          title: before.title,
          content: before.content,
        },
        manager,
        'editor',
      );
      await manager.update(AiArtifactTurn, turnId, { undone: true });
      return saved;
    });
  }

  /** What a person typed. The request may have waited behind a change of the grade or of the share. */
  save(
    actor: AiArtifactWriteActor,
    input: Parameters<AiArtifactsService['update']>[1],
  ): Promise<AiArtifactSummary> {
    return this.commit(actor, undefined, manager =>
      this.artifacts.update({ actorId: actor.actorId }, input, manager, 'editor'),
    );
  }

  copy(actor: AiArtifactWriteActor, id: string): Promise<AiArtifactSummary> {
    return this.commit(actor, undefined, async manager =>
      this.artifacts.summary(
        await copyArtifact(manager, { id: actor.actorId, kind: 'user', clientName: null }, { id }),
      ),
    );
  }

  restore(actor: AiArtifactWriteActor, input: Parameters<AiArtifactsService['restore']>[1]) {
    return this.commit(actor, undefined, manager =>
      this.artifacts.restore({ actorId: actor.actorId }, input, manager),
    );
  }

  /** A colleague with edit rights restores a version they may list. */
  restoreShared(actor: AiArtifactWriteActor, input: Parameters<AiArtifactsService['restore']>[1]) {
    return this.commit(actor, undefined, manager =>
      this.artifacts.restore({ actorId: actor.actorId }, input, manager, 'editor'),
    );
  }

  delete(actor: AiArtifactWriteActor, input: Parameters<AiArtifactsService['delete']>[1]) {
    return this.commit(actor, undefined, manager =>
      this.artifacts.delete({ actorId: actor.actorId }, input, manager),
    );
  }

  private assertConfigured() {
    if (!aiEnabled()) throw aiNotConfigured();
  }

  private ask(
    actor: AiArtifactWriteActor,
    feature: string,
    system: string,
    prompt: string,
    { signal, onDraft }: AiArtifactAsk,
    modelId?: string,
    images: SentImage[] = [],
  ): Promise<string> {
    const draft = onDraft && new ArtifactDraftReader();
    return this.gateway.generate({
      system,
      prompt,
      images: images.map((image, index) => ({ ...image, label: imageLabel(image, index) })),
      caller: { userId: actor.actorId, epoch: actor.epoch, feature },
      abortSignal: signal,
      modelId,
      maxOutputTokens: ARTIFACT_OUTPUT_TOKENS,
      defaultTimeoutMs: ARTIFACT_TIMEOUT_MS,
      onText: draft && (delta => draft.push(delta).forEach(onDraft)),
    });
  }

  /** The actor is checked and the write runs in one transaction, so a lock taken later sees the change. */
  private commit<T>(
    actor: AiArtifactWriteActor,
    signal: AbortSignal | undefined,
    write: (manager: EntityManager) => Promise<T>,
  ): Promise<T> {
    return sourceWriteTransaction(this.db, async manager => {
      await lockSourceActor(manager, actor.actorId, actor.epoch);
      await assertMayWrite(manager, actor.actorId);
      if (signal?.aborted) throw new Error('LLM_REQUEST_ABORTED');
      return write(manager);
    });
  }
}
