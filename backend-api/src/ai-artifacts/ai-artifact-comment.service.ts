import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { DataSource, EntityManager } from 'typeorm';
import { z } from 'zod';
import { sourceWriteTransaction } from '../database/source-write-lock';
import {
  AI_ARTIFACT_COMMENT_KIND as KIND,
  AI_ARTIFACT_OPERATIONS,
} from '../reports/artifact-comment-cleanup';
import {
  assertReplyCapacity,
  assertTextCapacity,
  assertThreadCapacity,
  CommentAuthor,
  commentAuthor,
  insertComment,
  threadDetails,
} from '../reports/artifact-comment-store';
import {
  canSeeThread,
  managesThread,
  ThreadNotificationEvent,
} from '../reports/comment-notification';
import {
  AiProvenance,
  AnchorLocation,
  commentReplyRequest,
  isCommentConflict,
  ReportTextAnchor,
  RequestReusedException,
  ThreadStatus,
  threadStatusRequest,
} from '../reports/report-comment-contract';
import { storedPlace, threadAnchor } from './ai-artifact-comment-places';
import { placeAsWritten } from './carried-anchors';
import { textAnchorAt } from '../reports/report-anchor';
import {
  ArtifactComment,
  ArtifactCommentReceipt,
  ArtifactCommentThread,
} from '../reports/report-comment.entity';
import { canonicalReport, reportHash, reportId, ReportActor } from '../reports/report-contract';
import { ArtifactParticipant, artifactParticipations } from './ai-artifact-access';
import {
  ArtifactAnchorRequest,
  ArtifactCommentList,
  ArtifactCommentWrite,
  artifactThreadRequest,
} from './ai-artifact-comment-contract';
import { notifyArtifactThread } from './ai-artifact-notification';
import { KIND_FACTS } from './ai-artifact-kinds';
import { AiArtifact } from './ai-artifact.entity';

type Operation = (typeof AI_ARTIFACT_OPERATIONS)[number];
type WriteContext = {
  manager: EntityManager;
  artifact: ArtifactParticipant;
  author: CommentAuthor;
  now: string;
};
/** `event` is null when the write changed nothing. */
type Written = { resultId: string; threadId: string; event: ThreadNotificationEvent | null };

/** Lets the MCP layer re-check its grant, fence the organization and record AI provenance. */
export type ArtifactCommentOptions = {
  /** Runs first inside the transaction, before the artifact lock. */
  beforeAccess?: (manager: EntityManager) => Promise<void>;
  ai?: AiProvenance;
  expectedOrganizationId?: number;
};

/** A lone surrogate half in a quote or its context means the selection split a character. */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const anchorNotLocated = () =>
  new ConflictException({
    statusCode: 409,
    message:
      '본문에서 선택한 부분을 한 곳으로 찾지 못했습니다. 앞뒤 문맥을 더 넣거나 선택을 다시 해 주세요.',
    code: 'ARTIFACT_ANCHOR_NOT_LOCATED',
  });

/** The head's Markdown source and whether comments hang on it; other kinds have no source and read as empty. */
async function headDocument(manager: EntityManager, id: string) {
  const row = await manager.findOne(AiArtifact, {
    select: { kind: true, revision: true, content: true },
    where: { id },
  });
  return {
    commentsOnText: !!KIND_FACTS[row?.kind]?.commentsOnText,
    revision: row?.revision,
    markdown: String(row?.content?.markdown ?? ''),
  };
}

/**
 * Stores the place where the quote is in the head now, not the author's offsets. The author may have
 * read an older revision, so a quote that is not there with all that was around it is refused.
 */
async function placeAnchor(
  manager: EntityManager,
  id: string,
  anchor: ArtifactAnchorRequest,
): Promise<ReportTextAnchor> {
  const head = await headDocument(manager, id);
  if (!head.commentsOnText) throw new BadRequestException('본문 위치는 문서에만 달 수 있습니다.');
  const { quote } = anchor;
  const prefix = anchor.prefix ?? '';
  const suffix = anchor.suffix ?? '';
  if ([quote, prefix, suffix].some(text => LONE_SURROGATE.test(text)))
    throw new BadRequestException('선택한 본문 범위를 확인해 주세요.');
  if (anchor.kind === 'quote') {
    const found: number[] = [];
    for (
      let at = head.markdown.indexOf(quote);
      at !== -1;
      at = head.markdown.indexOf(quote, at + 1)
    )
      if (
        at >= prefix.length &&
        head.markdown.slice(at - prefix.length, at) === prefix &&
        head.markdown.slice(at + quote.length, at + quote.length + suffix.length) === suffix
      )
        found.push(at);
    if (found.length !== 1) throw anchorNotLocated();
    return textAnchorAt(head.markdown, found[0], found[0] + quote.length);
  }
  const place = placeAsWritten({ ...anchor, prefix, suffix }, head.markdown);
  if (!place) throw anchorNotLocated();
  return place;
}

/** Columns for a thread: whole artifact, or the placed text anchor. */
const storedAnchor = (anchor: ReportTextAnchor | null) =>
  anchor ? { anchorKind: 'text', ...storedPlace(anchor) } : { anchorKind: 'whole' };

/** The stored anchor as the API shows it. */
const anchorOf = (thread: ArtifactCommentThread): 'whole' | ReportTextAnchor =>
  thread.anchorKind === 'text' ? threadAnchor(thread) : 'whole';

/** Every save takes the places along, so the words stand there, or nowhere. */
const locationOf = (anchor: 'whole' | ReportTextAnchor, markdown: string): AnchorLocation => {
  if (anchor === 'whole') return { status: 'exact' };
  const { start, end, quote } = anchor;
  return quote && markdown.slice(start, end) === quote
    ? { status: 'exact', start, end }
    : { status: 'detached' };
};

/**
 * For a recipient whose share began after the thread: they see its comments, but of the text it was
 * written on only what the document still says. The quote and its context may hold removed words. The words
 * they chose themselves are theirs, but each save rewrites the context, also while they had no access.
 */
const shownNow = (
  anchor: ReportTextAnchor,
  { start, end }: AnchorLocation,
  markdown: string,
  isTheirs: boolean,
): ReportTextAnchor =>
  start !== undefined && end !== undefined
    ? textAnchorAt(markdown, start, end)
    : { ...anchor, quote: isTheirs ? anchor.quote : '', prefix: '', suffix: '' };

/** How often a list is read again when the document was saved between its queries. */
const MOST_READS = 5;

const missingThread = () => new NotFoundException('댓글 스레드를 찾을 수 없습니다.');
const staleStatus = () =>
  new ConflictException('댓글 상태가 변경됐습니다. 현재 상태를 다시 확인해 주세요.');
const target = (artifactId: string) => ({ kind: KIND, artifactId, noun: '아티팩트' });

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw new BadRequestException('댓글 요청의 항목과 크기를 확인해 주세요.');
  return parsed.data;
}

/**
 * Comments on a whole AI artifact, for its owner and the people it is shared with. Everyone who can
 * open the comments sees every thread; the owner and a thread's author resolve and reopen it.
 */
@Injectable()
export class AiArtifactCommentService {
  constructor(private readonly db: DataSource) {}

  private async transaction<T>(run: (manager: EntityManager) => Promise<T>): Promise<T> {
    try {
      return await sourceWriteTransaction(this.db, run);
    } catch (error) {
      if (isCommentConflict(error))
        throw new ConflictException(
          '동시 변경을 확인하지 못했습니다. 같은 요청으로 다시 시도해 주세요.',
        );
      throw error;
    }
  }

  /** Not shared, deleted, missing and another organization all answer the same 404. */
  private async open(
    manager: EntityManager,
    actor: ReportActor,
    id: string,
    expectedOrganizationId?: number,
  ): Promise<ArtifactParticipant> {
    const artifact = (await artifactParticipations(manager, actor, [id])).get(id);
    if (
      !artifact ||
      (expectedOrganizationId !== undefined && artifact.organizationId !== expectedOrganizationId)
    )
      throw new NotFoundException('아티팩트를 찾을 수 없습니다.');
    return artifact;
  }

  async list(
    rawId: string,
    actor: ReportActor,
    options: Pick<ArtifactCommentOptions, 'expectedOrganizationId'> = {},
  ): Promise<ArtifactCommentList> {
    const id = parse(reportId, rawId);
    return this.transaction(async manager => {
      for (let read = 0; read < MOST_READS; read += 1) {
        const artifact = await this.open(manager, actor, id, options.expectedOrganizationId);
        const { revision, threads } = await this.views(manager, artifact, actor);
        // A save between the queries moves the places on: they must be about the revision that is answered.
        if (revision === artifact.revision) return { revision, threads };
      }
      throw new ConflictException('아티팩트가 저장되는 중입니다. 다시 시도해 주세요.');
    });
  }

  async createThread(
    rawId: string,
    input: unknown,
    actor: ReportActor,
    options: ArtifactCommentOptions = {},
  ): Promise<ArtifactCommentWrite> {
    const id = parse(reportId, rawId),
      body = parse(artifactThreadRequest, input);
    return this.write(
      'artifact.thread.create',
      id,
      body.requestId,
      { body },
      actor,
      options,
      async ({ manager, artifact, author, now }) => {
        // A text anchor is placed on the head text, so it may be written while the document saves
        // itself; a whole-artifact thread still needs the revision the author read.
        const anchor = body.anchor ? await placeAnchor(manager, id, body.anchor) : null;
        if (!anchor && body.revision !== artifact.revision)
          throw new ConflictException({
            statusCode: 409,
            message: '아티팩트가 변경됐습니다. 최신 내용을 다시 불러와 주세요.',
            code: 'REVISION_CONFLICT',
          });
        await assertThreadCapacity(manager, target(id), author);
        await assertTextCapacity(manager, target(id), body.body);
        const threadId = randomUUID();
        await manager.insert(ArtifactCommentThread, {
          id: threadId,
          artifactKind: KIND,
          artifactId: id,
          version: artifact.revision,
          ...storedAnchor(anchor),
          visibility: 'participants',
          status: 'open',
          statusVersion: 0,
          createdBy: actor.id,
          ...author,
          createdAt: now,
        });
        await insertComment(manager, threadId, actor.id, author, body.body, now);
        return { resultId: threadId, threadId, event: 'thread.created' };
      },
    );
  }

  async reply(
    rawId: string,
    rawThreadId: string,
    input: unknown,
    actor: ReportActor,
    options: ArtifactCommentOptions = {},
  ): Promise<ArtifactCommentWrite> {
    const id = parse(reportId, rawId),
      threadId = parse(reportId, rawThreadId),
      body = parse(commentReplyRequest, input);
    return this.write(
      'artifact.comment.reply',
      id,
      body.requestId,
      { threadId, body },
      actor,
      options,
      async ({ manager, artifact, author, now }) => {
        await this.visibleThread(manager, artifact, actor, threadId);
        await assertReplyCapacity(manager, threadId);
        await assertTextCapacity(manager, target(id), body.body);
        const resultId = await insertComment(manager, threadId, actor.id, author, body.body, now);
        return { resultId, threadId, event: 'comment.replied' };
      },
    );
  }

  /** Resolve or reopen, for the owner and the thread's author; CAS on statusVersion. */
  async setThreadStatus(
    rawId: string,
    rawThreadId: string,
    input: unknown,
    actor: ReportActor,
    options: ArtifactCommentOptions = {},
  ): Promise<ArtifactCommentWrite> {
    const id = parse(reportId, rawId),
      threadId = parse(reportId, rawThreadId),
      body = parse(threadStatusRequest, input);
    return this.write(
      'artifact.thread.status',
      id,
      body.requestId,
      { threadId, body },
      actor,
      options,
      async ({ manager, artifact, now }) => {
        const thread = await this.visibleThread(manager, artifact, actor, threadId);
        if (!managesThread(thread, actor.id, artifact.ownerId))
          throw new ForbiddenException(
            '아티팩트 소유자와 스레드를 쓴 사람만 해결하거나 다시 열 수 있습니다.',
          );
        if (thread.statusVersion !== body.expectedStatusVersion) throw staleStatus();
        if (thread.status === body.status) return { resultId: threadId, threadId, event: null };
        const resolved = body.status === 'resolved';
        const result = await manager.update(
          ArtifactCommentThread,
          { id: threadId, statusVersion: body.expectedStatusVersion },
          {
            status: body.status,
            statusVersion: body.expectedStatusVersion + 1,
            resolvedBy: resolved ? actor.id : null,
            resolvedAt: resolved ? now : null,
          },
        );
        if (result.affected !== 1) throw staleStatus();
        return {
          resultId: threadId,
          threadId,
          event: resolved ? 'thread.resolved' : 'thread.reopened',
        };
      },
    );
  }

  /**
   * Lock order: options.beforeAccess (the MCP grant) → artifact row FOR UPDATE (not SQLite;
   * sharing, revoking and deleting take it too) → access on the locked row → receipt → write.
   */
  private async write(
    operation: Operation,
    id: string,
    requestId: string,
    payload: Record<string, unknown>,
    actor: ReportActor,
    options: ArtifactCommentOptions,
    perform: (context: WriteContext) => Promise<Written>,
  ): Promise<ArtifactCommentWrite> {
    const author = commentAuthor(options.ai);
    const digest = reportHash(
      canonicalReport({
        operation,
        artifactId: id,
        ...payload,
        ...(options.ai ? { ai: options.ai } : {}),
      }),
    );
    return this.transaction(async manager => {
      if (options.beforeAccess) await options.beforeAccess(manager);
      if (manager.connection.options.type !== 'sqlite')
        await manager.findOne(AiArtifact, {
          select: { id: true },
          where: { id },
          lock: { mode: 'pessimistic_write' },
        });
      const artifact = await this.open(manager, actor, id, options.expectedOrganizationId);
      const key = { actorId: actor.id, organizationKey: artifact.organizationId, requestId };
      const prior = await manager.findOneBy(ArtifactCommentReceipt, key);
      if (prior && (prior.operation !== operation || prior.payloadHash !== digest))
        throw new RequestReusedException(
          '같은 요청 ID의 입력이 다릅니다.',
          prior.resultId,
          await this.threadIdOf(manager, prior),
        );
      let written: Pick<Written, 'resultId'> & { threadId?: string };
      if (prior)
        written = { resultId: prior.resultId, threadId: await this.threadIdOf(manager, prior) };
      else {
        const now = new Date().toISOString();
        const done = await perform({ manager, artifact, author, now });
        await manager.insert(ArtifactCommentReceipt, {
          ...key,
          operation,
          payloadHash: digest,
          resultId: done.resultId,
          createdAt: now,
        });
        if (done.event)
          await notifyArtifactThread(manager, {
            artifact,
            threadId: done.threadId,
            event: done.event,
            actor: { id: actor.id, kind: author.authorKind, clientName: author.aiClientName },
            now,
          });
        written = done;
      }
      const { revision, threads } = await this.views(
        manager,
        artifact,
        actor,
        written.threadId ?? null,
      );
      const thread = written.threadId ? threads[0] : undefined;
      if (!thread) throw missingThread();
      return { revision, replayed: !!prior, operation, resultId: written.resultId, thread };
    });
  }

  /** Undefined when the request ID was used for a report or dashboard. */
  private async threadIdOf(
    manager: EntityManager,
    { operation, resultId }: ArtifactCommentReceipt,
  ): Promise<string | undefined> {
    if (!(AI_ARTIFACT_OPERATIONS as readonly string[]).includes(operation)) return undefined;
    return operation === 'artifact.comment.reply'
      ? (await manager.findOneBy(ArtifactComment, { id: resultId }))?.threadId
      : resultId;
  }

  private sees(thread: ArtifactCommentThread, artifact: ArtifactParticipant, actor: ReportActor) {
    return canSeeThread(thread, {
      userId: actor.id,
      ownerId: artifact.ownerId,
      pinnedVersion: artifact.revision,
    });
  }

  private async visibleThread(
    manager: EntityManager,
    artifact: ArtifactParticipant,
    actor: ReportActor,
    threadId: string,
  ) {
    const thread = await manager.findOneBy(ArtifactCommentThread, {
      id: threadId,
      artifactKind: KIND,
      artifactId: artifact.id,
    });
    if (!thread || !this.sees(thread, artifact, actor)) throw missingThread();
    return thread;
  }

  private async views(
    manager: EntityManager,
    artifact: ArtifactParticipant,
    actor: ReportActor,
    onlyThreadId: string | null = null,
  ): Promise<ArtifactCommentList> {
    const threads = (
      await manager.find(ArtifactCommentThread, {
        where: {
          artifactKind: KIND,
          artifactId: artifact.id,
          ...(onlyThreadId ? { id: onlyThreadId } : {}),
        },
        order: { createdAt: 'ASC', id: 'ASC' },
      })
    ).filter(thread => this.sees(thread, artifact, actor));
    if (!threads.length) return { revision: artifact.revision, threads: [] };
    const details = await threadDetails(manager, threads, actor.id);
    const head = await headDocument(manager, artifact.id);
    const shown = threads.map(thread => {
      const anchor = anchorOf(thread);
      const location = locationOf(anchor, head.markdown);
      const isFromBefore = artifact.since !== null && thread.createdAt <= artifact.since;
      const isTheirs = thread.createdBy === actor.id;
      return {
        id: thread.id,
        artifactRevision: thread.version,
        status: thread.status as ThreadStatus,
        statusVersion: thread.statusVersion,
        createdAt: thread.createdAt,
        canManage: managesThread(thread, actor.id, artifact.ownerId),
        anchor:
          isFromBefore && anchor !== 'whole'
            ? shownNow(anchor, location, head.markdown, isTheirs)
            : anchor,
        location,
        ...details(thread),
      };
    });
    return { revision: head.revision ?? artifact.revision, threads: shown };
  }
}
