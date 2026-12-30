import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { EntityManager, IsNull } from 'typeorm';
import { EnterpriseMembership } from '../enterprise/entities/enterprise-membership.entity';
import { NotificationActor } from '../reports/comment-notification';
import { openShares } from './ai-artifact-access';
import { copyImages } from './ai-artifact-images';
import { notifyArtifactCopied } from './ai-artifact-notification';
import { recordArtifactEvent } from './ai-artifact-week.entity';
import { AiArtifact } from './ai-artifact.entity';

/** The owner turned copying off for people who may only view. */
export class CopyingOffException extends ForbiddenException {
  constructor() {
    super({
      error: 'AI_ARTIFACT_COPYING_OFF',
      message: '만든 사람이 이 아티팩트의 복제를 꺼 두었습니다.',
    });
  }
}

/** The rule for a copy, in one place: the owner and those with edit rights always, viewers while it is on. */
export const mayCopy = (copyable: boolean, access: 'owner' | 'edit' | 'view') =>
  access !== 'view' || copyable;

const MARK = ' 사본';
const MAX_TITLE = 200;
const copyTitle = (title: string) =>
  // A cut must not leave half of a character behind.
  title.slice(0, MAX_TITLE - MARK.length).replace(/[\uD800-\uDBFF]$/, '') + MARK;

/**
 * A copy that belongs to the actor: the current content and its pictures, without versions, comments,
 * conversations, shares or what people saved in the page. The caller's transaction has checked the
 * account and its grade. `organizationId` is that of an MCP connection.
 */
export async function copyArtifact(
  manager: EntityManager,
  actor: NotificationActor,
  { id, organizationId }: { id: string; organizationId?: number },
): Promise<AiArtifact> {
  // Held until the end, so a share taken back or copying turned off is seen here or comes after the copy.
  const original = await manager.findOne(AiArtifact, {
    where: { id, deletedAt: IsNull() },
    ...(manager.connection.options.type === 'sqlite'
      ? {}
      : { lock: { mode: 'pessimistic_write' as const } }),
  });
  if (!original) throw new NotFoundException();
  const owned = original.ownerId === actor.id;
  if (!owned) {
    const share = await openShares(manager)
      .andWhere('s.artifactId = :id AND s.recipientId = :actorId', { id, actorId: actor.id })
      .getOne();
    if (!share) throw new NotFoundException();
    if (organizationId !== undefined && original.organizationId !== organizationId)
      throw new NotFoundException();
    if (!mayCopy(original.copyable, share.permission)) throw new CopyingOffException();
  }
  const member = await manager.findOneBy(EnterpriseMembership, { userId: actor.id });
  const now = new Date().toISOString();
  const copy: AiArtifact = {
    id: randomUUID(),
    ownerId: actor.id,
    // One's own stays where it was made, so a copy is no way to take it along and share it elsewhere.
    organizationId: original.organizationId ?? organizationId ?? member?.organizationId ?? null,
    kind: original.kind,
    title: copyTitle(original.title),
    content: original.content,
    revision: 1,
    updatedBy: actor.id,
    copyable: true,
    // A copy of one's own copy still names the colleague it came from.
    sourceTitle: owned ? original.sourceTitle : original.title,
    sourceOwnerId: owned ? original.sourceOwnerId : original.ownerId,
    failedRevision: null,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  };
  await manager.insert(AiArtifact, copy as never);
  await copyImages(manager, original, copy.id);
  await recordArtifactEvent(manager, copy.id, actor.kind === 'ai' ? 'made_mcp' : 'made_app');
  if (!owned) {
    // An AI may copy without reading first; the content has reached the person all the same.
    await recordArtifactEvent(manager, original.id, 'opened');
    await notifyArtifactCopied(manager, { original, actor, now });
  }
  return copy;
}
