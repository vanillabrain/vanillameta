import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';
import { z } from 'zod';
import { aiNotConfigured } from '../ai/ai-caller';
import { LlmGateway } from '../ai/llm-gateway.service';
import { estimateTokens } from '../ai/llm-json';
import { LONGEST_ANSWER_TOKENS } from '../ai/providers/ai-config';
import { aiEnabled } from '../ai/providers/ai-resolve';
import { lockSourceActor, sourceWriteTransaction } from '../database/source-write-lock';
import { EnterpriseMembership } from '../enterprise/entities/enterprise-membership.entity';
import { roleAllows } from '../enterprise/role-capabilities';
import { isManagedMode } from '../enterprise/organization-mode';
import {
  ArtifactDraftEvent,
  ArtifactDraftReader,
  ParsedArtifactAnswer,
  artifactBody,
  parseArtifactAnswer,
  parseArtifactEdit,
} from './ai-artifact-answer';
import {
  CREATE_ARTIFACT_SYSTEM,
  EDIT_ARTIFACT_SYSTEM,
  createArtifactPrompt,
  editArtifactPrompt,
} from './ai-artifact-prompts';
import {
  AiArtifactSummary,
  AiArtifactsService,
  aiArtifactContentSchemas,
} from './ai-artifacts.service';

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
const earlierSchema = z.array(instructionSchema).max(5).optional();
const revisionSchema = z.number().int().positive();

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

function earlierOf(value: unknown): string[] {
  const result = earlierSchema.safeParse(value);
  if (!result.success) throw new BadRequestException('earlier: at most 5 requests are allowed');
  return result.data ?? [];
}

function revisionOf(value: unknown): number {
  const result = revisionSchema.safeParse(value);
  if (!result.success)
    throw new BadRequestException('expectedRevision: a positive integer is needed');
  return result.data;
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

/** The grade was checked when the request came in; a change made while the model answered counts too. */
async function assertMayWrite(manager: EntityManager, userId: number) {
  const member = await manager.findOneBy(EnterpriseMembership, { userId });
  if (member ? !roleAllows(member.role, 'write') : isManagedMode())
    throw new ForbiddenException('현재 등급으로는 이 작업을 할 수 없습니다.');
}

/**
 * Saves for a signed-in person: what they typed, or one new revision that the model wrote, which is
 * saved only when it is a valid artifact. Nothing is kept between requests: the current content is sent again on every edit, and the
 * client sends the requests it made before in the same visit.
 */
@Injectable()
export class AiArtifactWriterService {
  constructor(
    private readonly artifacts: AiArtifactsService,
    private readonly gateway: LlmGateway,
    @InjectDataSource() private readonly db: DataSource,
  ) {}

  async create(
    actor: AiArtifactWriteActor,
    instruction: unknown,
    run: AiArtifactAsk = {},
    pickedModel?: unknown,
  ): Promise<AiArtifactSummary> {
    const text = instructionOf(instruction);
    const modelId = modelIdOf(pickedModel);
    this.assertConfigured();
    await assertMayWrite(this.db.manager, actor.actorId);
    const answer = validAnswer(
      parseArtifactAnswer(
        await this.ask(
          actor,
          'artifact-create',
          CREATE_ARTIFACT_SYSTEM,
          createArtifactPrompt(text),
          run,
          modelId,
        ),
      ),
    );
    return this.commit(actor, run.signal, manager =>
      this.artifacts.createOwn({ actorId: actor.actorId }, answer, manager),
    );
  }

  async edit(
    actor: AiArtifactWriteActor,
    id: string,
    expectedRevision: unknown,
    instruction: unknown,
    run: AiArtifactAsk = {},
    pickedModel?: unknown,
    earlierRequests?: unknown,
  ): Promise<AiArtifactSummary> {
    const text = instructionOf(instruction);
    const revision = revisionOf(expectedRevision);
    const modelId = modelIdOf(pickedModel);
    const earlier = earlierOf(earlierRequests);
    this.assertConfigured();
    // A stranger gets the same 404 as for a missing artifact; the grade is checked before the model is asked
    // and again when the answer is saved.
    const current = await this.artifacts.editable({ actorId: actor.actorId }, id);
    await assertMayWrite(this.db.manager, actor.actorId);
    if (current.revision !== revision) throw new ConflictException('revision mismatch');
    // The answer may repeat the whole artifact, so one that cannot fit the output is refused before the call.
    const body = artifactBody(current.kind, current.content);
    if (estimateTokens(body) > ARTIFACT_OUTPUT_TOKENS)
      throw new BadRequestException({
        error: 'AI_INPUT_TOO_LARGE',
        message: 'AI에 보낼 내용이 너무 큽니다. 범위를 줄여 다시 시도해 주세요.',
      });
    const askFor = async (whole: boolean) =>
      parseArtifactEdit(
        await this.ask(
          actor,
          'artifact-edit',
          EDIT_ARTIFACT_SYSTEM,
          editArtifactPrompt(text, current, earlier, whole),
          run,
          modelId,
        ),
        { title: current.title, body },
        whole,
      );
    let parsed = await askFor(false);
    // Changes that do not fit are never made in part: the same model is asked once more, for the whole.
    if (parsed === 'unmatched') parsed = await askFor(true);
    const answer = validAnswer(parsed === 'unmatched' ? null : parsed);
    if (answer.kind !== current.kind) throw invalidAnswer();
    return this.commit(actor, run.signal, manager =>
      this.artifacts.update(
        { actorId: actor.actorId },
        {
          id: current.id,
          expectedRevision: revision,
          title: answer.title,
          content: answer.content,
        },
        manager,
        'editor',
      ),
    );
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

  restore(actor: AiArtifactWriteActor, input: Parameters<AiArtifactsService['restore']>[1]) {
    return this.commit(actor, undefined, manager =>
      this.artifacts.restore({ actorId: actor.actorId }, input, manager),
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
  ): Promise<string> {
    const draft = onDraft && new ArtifactDraftReader();
    return this.gateway.generate({
      system,
      prompt,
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
