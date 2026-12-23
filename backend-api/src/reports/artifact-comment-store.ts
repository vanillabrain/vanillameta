import { randomUUID } from 'crypto';
import { EntityManager, In } from 'typeorm';
import { User } from '../user/entities/user.entity';
import {
  AiProvenance,
  aiProvenance,
  AuthorKind,
  AuthorView,
  COMMENT_LIMITS,
  CommentLimitException,
  CommentView,
} from './report-comment-contract';
import { ArtifactComment, ArtifactCommentThread } from './report-comment.entity';

/** What dashboard and AI artifact comments store the same way. Reports keep their own. */
export type CommentTarget = {
  kind: string;
  artifactId: string;
  /** Shown in limits. */ noun: string;
};
export type CommentAuthor = {
  authorKind: AuthorKind;
  aiGrantId: string | null;
  aiClientName: string | null;
};

export function commentAuthor(ai?: AiProvenance): CommentAuthor {
  if (ai === undefined) return { authorKind: 'user', aiGrantId: null, aiClientName: null };
  const { grantId, clientName } = aiProvenance.parse(ai);
  return { authorKind: 'ai', aiGrantId: grantId, aiClientName: clientName };
}

export async function assertThreadCapacity(
  manager: EntityManager,
  { kind, artifactId, noun }: CommentTarget,
  author: CommentAuthor,
) {
  const scope = { artifactKind: kind, artifactId };
  if ((await manager.countBy(ArtifactCommentThread, scope)) >= COMMENT_LIMITS.threadsPerReport)
    throw new CommentLimitException(`댓글 스레드는 ${noun}당 500개까지입니다.`);
  if (
    author.authorKind === 'ai' &&
    (await manager.countBy(ArtifactCommentThread, {
      ...scope,
      authorKind: 'ai',
      status: 'open',
    })) >= COMMENT_LIMITS.openAiThreadsPerReport
  )
    throw new CommentLimitException(`AI가 연 열린 스레드는 ${noun}당 100개까지입니다.`);
}

export async function assertReplyCapacity(manager: EntityManager, threadId: string) {
  if ((await manager.countBy(ArtifactComment, { threadId })) >= COMMENT_LIMITS.commentsPerThread)
    throw new CommentLimitException('댓글은 스레드당 200개까지입니다.');
}

/** Counts the UTF-8 bytes of the comment bodies already stored for the target. */
export async function assertTextCapacity(
  manager: EntityManager,
  { kind, artifactId, noun }: CommentTarget,
  body: string,
) {
  const bytes =
    manager.connection.options.type === 'postgres'
      ? 'octet_length("c"."body")'
      : 'length(CAST("c"."body" AS BLOB))';
  const stored = await manager
    .createQueryBuilder(ArtifactComment, 'c')
    .innerJoin(ArtifactCommentThread, 't', '"t"."id" = "c"."threadId"')
    .select(`COALESCE(SUM(${bytes}), 0)`, 'total')
    .where('"t"."artifactKind" = :kind AND "t"."artifactId" = :artifactId', { kind, artifactId })
    .getRawOne<{ total: string | number }>();
  const adding = Buffer.byteLength(body, 'utf8');
  if (Number(stored?.total ?? 0) + adding > COMMENT_LIMITS.textBytesPerReport)
    throw new CommentLimitException(`${noun}의 댓글은 합계 2MiB까지 저장할 수 있습니다.`);
}

export async function insertComment(
  manager: EntityManager,
  threadId: string,
  authorId: number,
  author: CommentAuthor,
  body: string,
  now: string,
) {
  const id = randomUUID();
  await manager.insert(ArtifactComment, {
    id,
    threadId,
    authorId,
    ...author,
    body,
    createdAt: now,
  });
  return id;
}

/** The comments and login IDs shown with these threads; never a numeric id or an email. */
export async function threadDetails(
  manager: EntityManager,
  threads: ArtifactCommentThread[],
  actorId: number,
) {
  const comments = await manager.find(ArtifactComment, {
    where: { threadId: In(threads.map(thread => thread.id)) },
    order: { createdAt: 'ASC', id: 'ASC' },
  });
  const userIds = new Set<number>(comments.map(comment => comment.authorId));
  for (const thread of threads) {
    userIds.add(thread.createdBy);
    if (thread.resolvedBy !== null) userIds.add(thread.resolvedBy);
  }
  const users = new Map(
    (
      await manager.find(User, {
        select: { id: true, userId: true },
        where: { id: In([...userIds]) },
      })
    ).map(user => [user.id, user.userId] as const),
  );
  const author = (id: number, kind: string, clientName: string | null): AuthorView => ({
    kind: kind === 'ai' ? 'ai' : 'user',
    userId: users.get(id) ?? null,
    clientName: kind === 'ai' ? clientName : null,
  });
  return (thread: ArtifactCommentThread) => ({
    author: author(thread.createdBy, thread.authorKind, thread.aiClientName),
    mine: thread.createdBy === actorId,
    resolvedAt: thread.resolvedAt,
    resolvedBy: thread.resolvedBy === null ? null : users.get(thread.resolvedBy) ?? null,
    comments: comments
      .filter(comment => comment.threadId === thread.id)
      .map(
        (comment): CommentView => ({
          id: comment.id,
          body: comment.body,
          createdAt: comment.createdAt,
          author: author(comment.authorId, comment.authorKind, comment.aiClientName),
          mine: comment.authorId === actorId,
        }),
      ),
  });
}
