import { randomUUID } from 'crypto';
import { EntityManager } from 'typeorm';
import { AI_ARTIFACT_COMMENT_KIND } from '../reports/artifact-comment-cleanup';
import {
  ArtifactNotificationEvent,
  canSeeThread,
  COPY_NOTIFICATION_EVENT,
  NotificationActor,
  SHARE_NOTIFICATION_EVENT,
  ThreadNotificationEvent,
} from '../reports/comment-notification';
import {
  ArtifactComment,
  ArtifactCommentNotification,
  ArtifactCommentThread,
} from '../reports/report-comment.entity';
import { openShares } from './ai-artifact-access';

/**
 * Writes one notification per person who can open the thread now: for a new thread everyone who sees
 * it, otherwise the owner, its author and earlier commenters. Someone without an open share gets no
 * row, so nothing waits for them. A person acting themselves is skipped, but not what their AI did.
 * Runs inside the write that caused it, never on a replay.
 */
export async function notifyArtifactThread(
  manager: EntityManager,
  input: {
    artifact: { id: string; ownerId: number; organizationId: number; revision: number };
    threadId: string;
    event: ThreadNotificationEvent;
    actor: NotificationActor;
    now: string;
  },
): Promise<void> {
  const { artifact, threadId, event, actor, now } = input;
  const thread = await manager.findOneByOrFail(ArtifactCommentThread, { id: threadId });
  const open = (
    await openShares(manager)
      .andWhere('s.artifactId = :artifactId', { artifactId: artifact.id })
      .select('s.recipientId', 'recipientId')
      .getRawMany<{ recipientId: number }>()
  ).map(row => row.recipientId);
  const involved = new Set([artifact.ownerId, thread.createdBy]);
  if (event === 'thread.created') for (const id of open) involved.add(id);
  else
    for (const row of await manager.find(ArtifactComment, {
      select: { authorId: true },
      where: { threadId },
    }))
      involved.add(row.authorId);
  if (actor.kind === 'user') involved.delete(actor.id);
  const viewer = { ownerId: artifact.ownerId, pinnedVersion: artifact.revision };
  const rows = [artifact.ownerId, ...open]
    .filter(userId => involved.has(userId) && canSeeThread(thread, { ...viewer, userId }))
    .sort((a, b) => a - b)
    .map(recipientId => ({
      id: randomUUID(),
      recipientId,
      organizationKey: artifact.organizationId,
      artifactKind: AI_ARTIFACT_COMMENT_KIND,
      artifactId: artifact.id,
      threadId,
      event,
      actorKind: actor.kind,
      actorId: actor.id,
      aiClientName: actor.kind === 'ai' ? actor.clientName : null,
      relationVersion: null,
      createdAt: now,
      readAt: null,
    }));
  if (rows.length) await manager.insert(ArtifactCommentNotification, rows);
}

/**
 * Tells the recipient of a share that the artifact is theirs to open. Runs in the share's own
 * transaction with the share's timestamp, so the row is read only while that share is current.
 */
export async function notifyArtifactShared(
  manager: EntityManager,
  input: {
    artifactId: string;
    organizationKey: number;
    recipientId: number;
    actor: NotificationActor;
    now: string;
  },
): Promise<void> {
  await notifyArtifact(manager, SHARE_NOTIFICATION_EVENT, input);
}

/** Tells the owner who copied their artifact. Runs in the copy's own transaction. */
export async function notifyArtifactCopied(
  manager: EntityManager,
  input: {
    original: { id: string; ownerId: number; organizationId: number | null };
    actor: NotificationActor;
    now: string;
  },
): Promise<void> {
  const { original, actor, now } = input;
  if (original.organizationId === null) return;
  await notifyArtifact(manager, COPY_NOTIFICATION_EVENT, {
    artifactId: original.id,
    organizationKey: original.organizationId,
    recipientId: original.ownerId,
    actor,
    now,
  });
}

async function notifyArtifact(
  manager: EntityManager,
  event: ArtifactNotificationEvent,
  {
    artifactId,
    organizationKey,
    recipientId,
    actor,
    now,
  }: Parameters<typeof notifyArtifactShared>[1],
): Promise<void> {
  await manager.insert(ArtifactCommentNotification, {
    id: randomUUID(),
    recipientId,
    organizationKey,
    artifactKind: AI_ARTIFACT_COMMENT_KIND,
    artifactId,
    threadId: null,
    event,
    actorKind: actor.kind,
    actorId: actor.id,
    aiClientName: actor.kind === 'ai' ? actor.clientName : null,
    relationVersion: null,
    createdAt: now,
    readAt: null,
  });
}
