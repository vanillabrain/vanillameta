import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, IsNull, Repository } from 'typeorm';
import { z } from 'zod';
import { deniedAccess } from '../auth/capability-policy';
import { metadataTransaction } from '../common/metadata-work';
import { EnterpriseMembership } from '../enterprise/entities/enterprise-membership.entity';
import {
  ENTERPRISE_ROLES,
  isMemberRole,
  LEGACY_MEMBER_ROLE,
  normalizeRole,
  roleAllows,
} from '../enterprise/role-capabilities';
import { isManagedMode } from '../enterprise/organization-mode';
import { User } from '../user/entities/user.entity';
import { AiArtifactShare } from './ai-artifact-share.entity';
import { AiArtifactVersion } from './ai-artifact-version.entity';
import { AiArtifact } from './ai-artifact.entity';
import { MAX_VERSIONS } from './ai-artifacts.service';

const MAX_RECIPIENTS = 50;
const SHARED_LIMIT = 50;
const PEER_PAGE = 20;
const ADMIN_PAGE = 100;
const MEMBER_ROLES = [...ENTERPRISE_ROLES, LEGACY_MEMBER_ROLE];

const idSchema = z.string().uuid();
const accountId = z.number().int().positive().max(2_147_483_647);
const shareSchema = z.object({ recipientId: accountId }).strict();
const peerSchema = z
  .object({
    q: z.string().max(100).default(''),
    afterId: z.coerce.number().int().nonnegative().default(0),
  })
  .strict();
const offsetSchema = z.coerce.number().int().nonnegative().default(0);
const revisionSchema = z.coerce.number().int().positive().max(2_147_483_647);

function parse<T extends z.ZodTypeAny>(schema: T, value: unknown): z.output<T> {
  const result = schema.safeParse(value);
  if (!result.success) throw new BadRequestException('invalid input');
  return result.data;
}

export type ShareStatus = 'active' | 'suspended';
type ShareOutcome = 'shared' | 'already' | 'renewed';

/**
 * Who besides the owner may open an AI artifact. `AiArtifactsService` stays owner-only (MCP uses
 * it); the screen reads through `view`.
 */
@Injectable()
export class AiArtifactSharingService {
  constructor(
    @InjectRepository(AiArtifactShare) private readonly repository: Repository<AiArtifactShare>,
  ) {}

  private get manager() {
    return this.repository.manager;
  }

  /**
   * The read rule, in one place: the shares that open right now. Both accounts must still be active
   * members of the artifact's organization with the session epoch they had when it was shared.
   */
  private openShares(manager: EntityManager) {
    const member = (alias: string, user: string) =>
      `${alias}.userId = ${user}.id AND ${alias}.organizationId = a.organizationId AND ${alias}.role IN (:...roles)`;
    return manager
      .createQueryBuilder(AiArtifactShare, 's')
      .innerJoin(AiArtifact, 'a', 'a.id = s.artifactId AND a.deletedAt IS NULL')
      .innerJoin(
        User,
        'o',
        'o.id = a.ownerId AND o.active = :active AND o.authVersion = s.ownerAuthVersion',
      )
      .innerJoin(EnterpriseMembership, 'om', member('om', 'o'))
      .innerJoin(
        User,
        'r',
        'r.id = s.recipientId AND r.active = :active AND r.authVersion = s.recipientAuthVersion',
      )
      .innerJoin(EnterpriseMembership, 'rm', member('rm', 'r'))
      .setParameters({ active: true, roles: MEMBER_ROLES });
  }

  private async openKeys(manager: EntityManager, artifactIds: string[]): Promise<Set<string>> {
    if (!artifactIds.length) return new Set();
    const rows = await this.openShares(manager)
      .andWhere('s.artifactId IN (:...artifactIds)', { artifactIds })
      .select('s.artifactId', 'artifactId')
      .addSelect('s.recipientId', 'recipientId')
      .getRawMany<{ artifactId: string; recipientId: number }>();
    return new Set(rows.map(row => `${row.artifactId}:${row.recipientId}`));
  }

  /**
   * `lock` holds the row FOR UPDATE (not on SQLite, which already runs one write at a time), so
   * changes to one artifact's shares and its deletion happen one after another.
   */
  private async live(manager: EntityManager, rawId: string, lock = false): Promise<AiArtifact> {
    const id = parse(idSchema, rawId);
    const row = await manager.findOne(AiArtifact, {
      where: { id, deletedAt: IsNull() },
      ...(lock && manager.connection.options.type !== 'sqlite'
        ? { lock: { mode: 'pessimistic_write' as const } }
        : {}),
    });
    if (!row) throw new NotFoundException();
    return row;
  }

  /** Anyone but the owner gets the same 404 as for an artifact that does not exist. */
  private async owned(manager: EntityManager, actorId: number, rawId: string, lock = false) {
    const row = await this.live(manager, rawId, lock);
    if (row.ownerId !== actorId) throw new NotFoundException();
    return row;
  }

  /**
   * The artifact as a recipient may have it. The share check and the content come from one statement,
   * so the content cannot be older than the share that opens it.
   */
  private async received(manager: EntityManager, actorId: number, artifactId: string) {
    const open = this.openShares(manager)
      .andWhere('s.artifactId = x.id AND s.recipientId = :actorId', { actorId })
      .select('s.recipientId');
    const row = await manager
      .createQueryBuilder(AiArtifact, 'x')
      .where('x.id = :artifactId', { artifactId })
      .andWhere(`EXISTS (${open.getQuery()})`)
      .setParameters(open.getParameters())
      .getOne();
    if (!row) throw new NotFoundException();
    return row;
  }

  private async mayShare(manager: EntityManager, artifact: AiArtifact): Promise<boolean> {
    const member = await manager.findOneBy(EnterpriseMembership, { userId: artifact.ownerId });
    return (
      !!member &&
      member.organizationId === artifact.organizationId &&
      roleAllows(member.role, 'share')
    );
  }

  private async assertMayShare(manager: EntityManager, artifact: AiArtifact) {
    if (!(await this.mayShare(manager, artifact)))
      throw new ForbiddenException('이 산출물을 공유할 수 있는 조직 등급이 아닙니다.');
  }

  /** `organizationId` narrows the list to the organization an MCP connection was approved for. */
  async shared(actorId: number, organizationId?: number) {
    const open = this.openShares(this.manager).andWhere('s.recipientId = :actorId', { actorId });
    if (organizationId !== undefined)
      open.andWhere('a.organizationId = :organizationId', { organizationId });
    const items = await open
      .select('a.id', 'id')
      .addSelect('a.kind', 'kind')
      .addSelect('a.title', 'title')
      .addSelect('a.revision', 'revision')
      .addSelect('a.updatedAt', 'updatedAt')
      .addSelect('o.userId', 'ownerName')
      .orderBy('a.updatedAt', 'DESC')
      .limit(SHARED_LIMIT)
      .getRawMany();
    return { items };
  }

  /** One artifact shared with the actor, for an MCP connection; their own is not "shared". */
  async sharedOne(actorId: number, organizationId: number, rawId: string) {
    const manager = this.manager;
    const row = await this.received(manager, actorId, parse(idSchema, rawId));
    if (row.organizationId !== organizationId) throw new NotFoundException();
    const owner = await manager.findOneBy(User, { id: row.ownerId });
    return {
      id: row.id,
      kind: row.kind,
      title: row.title,
      revision: row.revision,
      updatedAt: row.updatedAt,
      ownerName: owner?.userId ?? '',
      content: row.content,
    };
  }

  async view(actorId: number, rawId: string) {
    const manager = this.manager;
    const found = await this.live(manager, rawId);
    const owned = found.ownerId === actorId;
    const row = owned ? found : await this.received(manager, actorId, found.id);
    const owner = await manager.findOneBy(User, { id: row.ownerId });
    return {
      id: row.id,
      kind: row.kind,
      title: row.title,
      revision: row.revision,
      updatedAt: row.updatedAt,
      content: row.content,
      ownership: owned ? ('owned' as const) : ('received' as const),
      ownerName: owner?.userId ?? '',
      canShare: owned && (await this.mayShare(manager, row)),
      canDelete: owned && (await this.mayDelete(manager, actorId)),
    };
  }

  /** Earlier revisions are the owner's alone: they may hold what was removed before sharing. */
  async versions(actorId: number, rawId: string) {
    const manager = this.manager;
    const artifact = await this.owned(manager, actorId, rawId);
    const items = await manager.find(AiArtifactVersion, {
      where: { artifactId: artifact.id },
      select: { revision: true, title: true, savedAt: true },
      order: { revision: 'DESC' },
    });
    return { items, limit: MAX_VERSIONS };
  }

  async version(actorId: number, rawId: string, rawRevision: string) {
    const manager = this.manager;
    const artifact = await this.owned(manager, actorId, rawId);
    const row = await manager.findOneBy(AiArtifactVersion, {
      artifactId: artifact.id,
      revision: parse(revisionSchema, rawRevision),
    });
    if (!row) throw new NotFoundException();
    return {
      revision: row.revision,
      kind: artifact.kind,
      title: row.title,
      content: row.content,
      savedAt: row.savedAt,
    };
  }

  /** The same answer the route guard gives the delete request, so the screen offers only what works. */
  private async mayDelete(manager: EntityManager, actorId: number) {
    const member = await manager.findOneBy(EnterpriseMembership, { userId: actorId });
    return !deniedAccess({
      managed: isManagedMode(),
      controller: 'AiArtifactsController',
      handler: 'remove',
      method: 'DELETE',
      membership: member ? { role: member.role } : undefined,
    });
  }

  /** The owner's artifact without its content, inside the organization of an MCP connection. */
  async ownedHead(actorId: number, organizationId: number, rawId: string) {
    const row = await this.owned(this.manager, actorId, rawId);
    if (row.organizationId !== organizationId) throw new NotFoundException();
    return { id: row.id, title: row.title, revision: row.revision };
  }

  async shares(actorId: number, rawId: string) {
    const manager = this.manager;
    const artifact = await this.owned(manager, actorId, rawId);
    const rows = await manager
      .createQueryBuilder(AiArtifactShare, 's')
      .leftJoin(User, 'r', 'r.id = s.recipientId')
      .leftJoin(
        EnterpriseMembership,
        'rm',
        'rm.userId = s.recipientId AND rm.organizationId = :organizationId',
        { organizationId: artifact.organizationId },
      )
      .where('s.artifactId = :artifactId', { artifactId: artifact.id })
      .select('s.recipientId', 'recipientId')
      .addSelect('r.userId', 'userId')
      .addSelect('rm.team', 'team')
      .orderBy('s.recipientId', 'ASC')
      .getRawMany<{ recipientId: number; userId: string | null; team: string | null }>();
    const open = await this.openKeys(manager, [artifact.id]);
    return {
      items: rows.map(row => ({
        recipientId: row.recipientId,
        userId: row.userId ?? '',
        team: row.team ?? '',
        status: (open.has(`${artifact.id}:${row.recipientId}`)
          ? 'active'
          : 'suspended') as ShareStatus,
      })),
    };
  }

  async peers(actorId: number, rawId: string, query: unknown) {
    const input = parse(peerSchema, query);
    const manager = this.manager;
    const artifact = await this.owned(manager, actorId, rawId);
    await this.assertMayShare(manager, artifact);
    const rows = await manager
      .createQueryBuilder(User, 'u')
      .innerJoin(
        EnterpriseMembership,
        'm',
        'm.userId = u.id AND m.organizationId = :organizationId AND m.role IN (:...roles)',
        { organizationId: artifact.organizationId, roles: MEMBER_ROLES },
      )
      .where('u.active = :active AND u.id != :actorId AND u.id > :after', {
        active: true,
        actorId,
        after: input.afterId,
      })
      .andWhere("(u.userId LIKE :q ESCAPE '!' OR m.team LIKE :q ESCAPE '!')", {
        q: `%${input.q.replace(/[!%_]/g, value => `!${value}`)}%`,
      })
      .select('u.id', 'id')
      .addSelect('u.userId', 'userId')
      .addSelect('m.team', 'team')
      .orderBy('u.id', 'ASC')
      .limit(PEER_PAGE + 1)
      .getRawMany<{ id: number; userId: string; team: string }>();
    const items = rows.slice(0, PEER_PAGE);
    return { items, nextCursor: rows.length > PEER_PAGE ? items[items.length - 1].id : null };
  }

  async share(actorId: number, rawId: string, body: unknown) {
    const { recipientId } = parse(shareSchema, body);
    return metadataTransaction(this.manager, async manager => {
      const artifact = await this.owned(manager, actorId, rawId, true);
      await this.assertMayShare(manager, artifact);
      const shared = await this.addRecipient(manager, artifact, recipientId);
      if (!shared)
        throw new BadRequestException('같은 조직의 활성 구성원에게만 공유할 수 있습니다.');
      const { userId, team } = shared;
      return { recipientId, userId, team, status: 'active' as ShareStatus };
    });
  }

  /**
   * Shares with every named login ID or with none, inside the caller's transaction (an MCP write).
   * Sharing again with someone who has it changes nothing, so a retry needs no request ID.
   */
  async shareByLogin(
    manager: EntityManager,
    actorId: number,
    organizationId: number,
    input: { id: string; recipientUserIds: string[]; expectedRevision: number },
  ) {
    const artifact = await this.owned(manager, actorId, input.id, true);
    if (artifact.organizationId !== organizationId) throw new NotFoundException();
    await this.assertMayShare(manager, artifact);
    if (artifact.revision !== input.expectedRevision)
      throw new ConflictException(
        `The artifact is now at revision ${artifact.revision}. Show the user the current content before sharing it.`,
      );
    const recipients: Array<{ userId: string; outcome: ShareOutcome }> = [];
    for (const loginId of input.recipientUserIds) {
      const user = await manager.findOneBy(User, { userId: loginId });
      const shared = user && (await this.addRecipient(manager, artifact, user.id));
      if (!shared)
        throw new BadRequestException(
          `"${loginId.slice(
            0,
            64,
          )}" is not another active member of this organization. Nobody was shared. Use a login ID from vm_list_artifact_shares candidates.`,
        );
      recipients.push({ userId: shared.userId, outcome: shared.outcome });
    }
    return { id: artifact.id, title: artifact.title, revision: artifact.revision, recipients };
  }

  /** Adds or renews one share on the locked artifact row; null when that person cannot receive it. */
  private async addRecipient(manager: EntityManager, artifact: AiArtifact, recipientId: number) {
    const owner = await manager.findOneBy(User, { id: artifact.ownerId, active: true });
    const recipient = await manager.findOneBy(User, { id: recipientId, active: true });
    const member = await manager.findOneBy(EnterpriseMembership, { userId: recipientId });
    if (
      !owner ||
      !recipient ||
      recipientId === artifact.ownerId ||
      member?.organizationId !== artifact.organizationId ||
      !isMemberRole(member.role)
    )
      return null;
    const key = { artifactId: artifact.id, recipientId };
    const existing = await manager.findOneBy(AiArtifactShare, key);
    if (
      !existing &&
      (await manager.countBy(AiArtifactShare, { artifactId: artifact.id })) >= MAX_RECIPIENTS
    )
      throw new BadRequestException(`한 산출물은 ${MAX_RECIPIENTS}명까지 공유할 수 있습니다.`);
    const { authVersion: ownerAuthVersion } = owner;
    const { authVersion: recipientAuthVersion } = recipient;
    const outcome: ShareOutcome = !existing
      ? 'shared'
      : existing.ownerAuthVersion === ownerAuthVersion &&
        existing.recipientAuthVersion === recipientAuthVersion
      ? 'already'
      : 'renewed';
    // A renewed share starts now: what happened while it did not work stays before its date.
    if (outcome !== 'already')
      await manager.save(AiArtifactShare, {
        ...key,
        ownerAuthVersion,
        recipientAuthVersion,
        createdAt: new Date().toISOString(),
      });
    return { userId: recipient.userId, team: member.team, outcome };
  }

  /** The owner, or an administrator of the artifact's organization. Revoking twice is not an error. */
  async revoke(actorId: number, rawId: string, rawRecipientId: string) {
    const recipientId = parse(
      accountId,
      /^[1-9]\d*$/.test(rawRecipientId) ? Number(rawRecipientId) : rawRecipientId,
    );
    return metadataTransaction(this.manager, async manager => {
      const artifact = await this.live(manager, rawId, true);
      if (artifact.ownerId !== actorId) {
        const member = await manager.findOneBy(EnterpriseMembership, { userId: actorId });
        if (
          !member ||
          member.organizationId !== artifact.organizationId ||
          normalizeRole(member.role) !== 'admin'
        )
          throw new NotFoundException();
      }
      await manager.delete(AiArtifactShare, { artifactId: artifact.id, recipientId });
      return { recipientId, revoked: true };
    });
  }

  async adminShares(actorId: number, rawOffset?: unknown) {
    const offset = parse(offsetSchema, rawOffset);
    const manager = this.manager;
    const member = await manager.findOneBy(EnterpriseMembership, { userId: actorId });
    if (!member || normalizeRole(member.role) !== 'admin')
      throw new ForbiddenException('조직 관리자만 볼 수 있습니다.');
    const rows = await manager
      .createQueryBuilder(AiArtifactShare, 's')
      .innerJoin(
        AiArtifact,
        'a',
        'a.id = s.artifactId AND a.deletedAt IS NULL AND a.organizationId = :organizationId',
        { organizationId: member.organizationId },
      )
      .leftJoin(User, 'o', 'o.id = a.ownerId')
      .leftJoin(User, 'r', 'r.id = s.recipientId')
      .select('s.artifactId', 'artifactId')
      .addSelect('a.title', 'title')
      .addSelect('o.userId', 'ownerName')
      .addSelect('s.recipientId', 'recipientId')
      .addSelect('r.userId', 'recipientName')
      .addSelect('s.createdAt', 'createdAt')
      .orderBy('s.createdAt', 'DESC')
      .addOrderBy('s.artifactId', 'ASC')
      .addOrderBy('s.recipientId', 'ASC')
      .offset(offset)
      .limit(ADMIN_PAGE + 1)
      .getRawMany<{
        artifactId: string;
        title: string;
        ownerName: string | null;
        recipientId: number;
        recipientName: string | null;
        createdAt: string;
      }>();
    const page = rows.slice(0, ADMIN_PAGE);
    const open = await this.openKeys(manager, [...new Set(page.map(row => row.artifactId))]);
    return {
      items: page.map(row => ({
        ...row,
        ownerName: row.ownerName ?? '',
        recipientName: row.recipientName ?? '',
        status: (open.has(`${row.artifactId}:${row.recipientId}`)
          ? 'active'
          : 'suspended') as ShareStatus,
      })),
      nextOffset: rows.length > ADMIN_PAGE ? offset + ADMIN_PAGE : null,
    };
  }
}
