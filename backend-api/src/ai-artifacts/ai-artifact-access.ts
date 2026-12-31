import { ForbiddenException } from '@nestjs/common';
import { EntityManager, IsNull } from 'typeorm';
import { EnterpriseMembership } from '../enterprise/entities/enterprise-membership.entity';
import { isManagedMode } from '../enterprise/organization-mode';
import { ENTERPRISE_ROLES, LEGACY_MEMBER_ROLE, roleAllows } from '../enterprise/role-capabilities';
import { User } from '../user/entities/user.entity';
import { AiArtifactLink } from './ai-artifact-link.entity';
import { AiArtifactShare } from './ai-artifact-share.entity';
import { AiArtifactVersion } from './ai-artifact-version.entity';
import { AiArtifact } from './ai-artifact.entity';

export const MEMBER_ROLES = [...ENTERPRISE_ROLES, LEGACY_MEMBER_ROLE];
const PUBLISH_ROLES = MEMBER_ROLES.filter(role => roleAllows(role, 'publish'));
const isMember = (alias: string, user: string) =>
  `${alias}.userId = ${user}.id AND ${alias}.organizationId = a.organizationId AND ${alias}.role IN (:...roles)`;

/**
 * The read rule, in one place: the shares that open right now. Both accounts must still be active
 * members of the artifact's organization with the session epoch they had when it was shared.
 */
export function openShares(manager: EntityManager) {
  return manager
    .createQueryBuilder(AiArtifactShare, 's')
    .innerJoin(AiArtifact, 'a', 'a.id = s.artifactId AND a.deletedAt IS NULL')
    .innerJoin(
      User,
      'o',
      'o.id = a.ownerId AND o.active = :active AND o.authVersion = s.ownerAuthVersion',
    )
    .innerJoin(EnterpriseMembership, 'om', isMember('om', 'o'))
    .innerJoin(
      User,
      'r',
      'r.id = s.recipientId AND r.active = :active AND r.authVersion = s.recipientAuthVersion',
    )
    .innerJoin(EnterpriseMembership, 'rm', isMember('rm', 'r'))
    .setParameters({ active: true, roles: MEMBER_ROLES });
}

/**
 * The write rule, in one place: the owner's artifact, or one shared with edit rights while that share
 * is open. A reader without edit rights gets null, the same as a stranger. One statement, so the
 * content cannot be older than the share that let it be read.
 */
export function editableArtifact(
  manager: EntityManager,
  actorId: number,
  id: string,
): Promise<AiArtifact | null> {
  return openArtifact(manager, actorId, id, 'edit').getOne();
}

/** The same for reading: the owner's artifact, or one shared with the actor in any way. */
export function openArtifact(
  manager: EntityManager,
  actorId: number,
  id: string,
  permission?: 'edit',
) {
  const open = openShares(manager)
    .andWhere('s.artifactId = x.id AND s.recipientId = :actorId', { actorId })
    .select('s.recipientId');
  if (permission) open.andWhere('s.permission = :permission', { permission });
  return manager
    .createQueryBuilder(AiArtifact, 'x')
    .where('x.id = :id AND x.deletedAt IS NULL', { id })
    .andWhere(`(x.ownerId = :actorId OR EXISTS (${open.getQuery()}))`)
    .setParameters({ ...open.getParameters(), actorId });
}

/** Whether the account's grade may write now. The route guard checked it when the request came in. */
export async function mayWrite(manager: EntityManager, userId: number): Promise<boolean> {
  const member = await manager.findOneBy(EnterpriseMembership, { userId });
  return member ? roleAllows(member.role, 'write') : !isManagedMode();
}

export async function assertMayWrite(manager: EntityManager, userId: number) {
  if (!(await mayWrite(manager, userId)))
    throw new ForbiddenException('현재 등급으로는 이 작업을 할 수 없습니다.');
}

/**
 * What a link shows, for a query that joins the link as `l` and its artifact as `a`. A link that holds
 * nothing shows the current revision, because nothing was saved since it was published.
 */
export const publishedColumns = {
  revision: 'COALESCE(l.revision, a.revision)',
  title: 'COALESCE(l.title, a.title)',
  content: 'COALESCE(l.content, a.content)',
};

/**
 * Keeps the link on the published revision when `replaced` stops being the current one. The caller holds
 * the artifact row, so publishing and saving happen one after the other.
 */
export async function holdPublished(manager: EntityManager, replaced: AiArtifact) {
  const { id, revision, title, content } = replaced;
  await manager.update(
    AiArtifactLink,
    { artifactId: id, revision: IsNull() },
    { revision, title, content: content as never },
  );
}

/**
 * The earlier versions `v` that a colleague may have: those saved after their edit share began. The share is checked in
 * the statement that reads the versions, so that nothing saved after it was revoked can come with them.
 */
export function versionsSinceShare(manager: EntityManager, actorId: number, artifactId: string) {
  const open = openShares(manager)
    .andWhere('s.artifactId = v.artifactId AND s.recipientId = :actorId AND s.permission = :edit')
    .andWhere('s.createdAt < v.savedAt')
    .select('s.recipientId');
  return manager
    .createQueryBuilder(AiArtifactVersion, 'v')
    .where('v.artifactId = :artifactId')
    .andWhere(`EXISTS (${open.getQuery()})`)
    .setParameters({ ...open.getParameters(), actorId, artifactId, edit: 'edit' });
}

/** When the actor's open edit share of this artifact began; null without one. */
export async function editShareStart(
  manager: EntityManager,
  actorId: number,
  artifactId: string,
): Promise<string | null> {
  const row = await openShares(manager)
    .andWhere('s.artifactId = :artifactId AND s.recipientId = :actorId AND s.permission = :edit', {
      artifactId,
      actorId,
      edit: 'edit',
    })
    .select('s.createdAt', 'since')
    .getRawOne<{ since: string }>();
  return row?.since ?? null;
}

export function openLinks(manager: EntityManager) {
  return manager
    .createQueryBuilder(AiArtifactLink, 'l')
    .innerJoin(AiArtifact, 'a', 'a.id = l.artifactId AND a.deletedAt IS NULL')
    .innerJoin(
      User,
      'o',
      'o.id = a.ownerId AND o.active = :active AND o.authVersion = l.ownerAuthVersion',
    )
    .innerJoin(EnterpriseMembership, 'om', isMember('om', 'o'))
    .andWhere('(l.expiresAt IS NULL OR l.expiresAt > :now)')
    .setParameters({ active: true, roles: PUBLISH_ROLES, now: new Date().toISOString() });
}

export type ArtifactParticipant = {
  id: string;
  ownerId: number;
  organizationId: number;
  title: string;
  revision: number;
  role: 'owner' | 'recipient';
  /** When the recipient's current share started; null for the owner. */
  since: string | null;
};

/**
 * Which of these artifacts' comments the actor may open, without loading any content: the owner
 * while still an active member of the artifact's organization, or a recipient with an open share.
 * An owner who moved to another organization keeps the content but not the former colleagues' comments.
 */
export async function artifactParticipations(
  manager: EntityManager,
  actor: { id: number; authVersion: number },
  artifactIds: string[],
): Promise<Map<string, ArtifactParticipant>> {
  if (!artifactIds.length) return new Map();
  const scope = { artifactIds, actorId: actor.id, authVersion: actor.authVersion };
  const owned = await manager
    .createQueryBuilder(AiArtifact, 'a')
    .innerJoin(
      User,
      'o',
      'o.id = a.ownerId AND o.active = :active AND o.authVersion = :authVersion',
    )
    .innerJoin(EnterpriseMembership, 'om', isMember('om', 'o'))
    .where('a.id IN (:...artifactIds) AND a.ownerId = :actorId AND a.deletedAt IS NULL')
    .setParameters({ ...scope, active: true, roles: MEMBER_ROLES })
    .select(['a.id', 'a.ownerId', 'a.organizationId', 'a.title', 'a.revision'])
    .getMany();
  const received = await openShares(manager)
    .andWhere('s.artifactId IN (:...artifactIds)')
    .andWhere('s.recipientId = :actorId AND r.authVersion = :authVersion')
    .setParameters(scope)
    .select('a.id', 'id')
    .addSelect('a.ownerId', 'ownerId')
    .addSelect('a.organizationId', 'organizationId')
    .addSelect('a.title', 'title')
    .addSelect('a.revision', 'revision')
    .addSelect('s.createdAt', 'since')
    .getRawMany<Omit<ArtifactParticipant, 'role'>>();
  const all: ArtifactParticipant[] = [
    ...owned.map(({ id, ownerId, organizationId, title, revision }) => ({
      id,
      ownerId,
      organizationId: organizationId as number,
      title,
      revision,
      role: 'owner' as const,
      since: null,
    })),
    ...received.map(row => ({ ...row, role: 'recipient' as const })),
  ];
  return new Map(all.map(item => [item.id, item]));
}
