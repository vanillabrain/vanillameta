import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { createHash, randomBytes } from 'node:crypto';
import { EntityManager, In, IsNull, Not, Repository } from 'typeorm';
import { z } from 'zod';
import { deniedAccess } from '../auth/capability-policy';
import { BiService } from '../bi/bi.service';
import { metadataTransaction } from '../common/metadata-work';
import { NotificationActor } from '../reports/comment-notification';
import { Database } from '../database/entities/database.entity';
import { EnterpriseMembership } from '../enterprise/entities/enterprise-membership.entity';
import { EnterpriseResourceGrant } from '../enterprise/entities/enterprise-resource-grant.entity';
import { Metric } from '../metric/entities/metric.entity';
import { isMemberRole, normalizeRole, roleAllows } from '../enterprise/role-capabilities';
import { isManagedMode } from '../enterprise/organization-mode';
import { User } from '../user/entities/user.entity';
import {
  editShareStart,
  versionsSinceShare,
  MEMBER_ROLES,
  openLinks,
  openShares,
  publishedColumns,
} from './ai-artifact-access';
import { mayCopy } from './ai-artifact-copy';
import { metricsNamedBy } from './ai-artifact-metrics';
import { notifyArtifactShared } from './ai-artifact-notification';
import { imagesFor } from './ai-artifact-images';
import { AiArtifactLink } from './ai-artifact-link.entity';
import { AiArtifactShare, AiArtifactSharePermission } from './ai-artifact-share.entity';
import { AiArtifactVersion } from './ai-artifact-version.entity';
import { recordArtifactEvent } from './ai-artifact-week.entity';
import type { AiArtifactKind } from './ai-artifact-kinds';
import { AiArtifact } from './ai-artifact.entity';
import { failedForOthers, MAX_VERSIONS } from './ai-artifacts.service';

const MAX_RECIPIENTS = 50;
const PEER_PAGE = 20;
const ADMIN_PAGE = 100;

const idSchema = z.string().uuid();
const accountId = z.number().int().positive().max(2_147_483_647);
const permissionSchema = z.enum(['view', 'edit']);
const shareSchema = z
  .object({
    recipientId: accountId,
    permission: permissionSchema.optional(),
    onlyIfOpen: z.boolean().default(false),
  })
  .strict();
const failedSchema = z
  .object({ revision: z.number().int().positive().max(2_147_483_647) })
  .strict();
const copyableSchema = z.object({ copyable: z.boolean() }).strict();
const peerSchema = z
  .object({
    q: z.string().max(100).default(''),
    afterId: z.coerce.number().int().nonnegative().default(0),
  })
  .strict();
const offsetSchema = z.coerce.number().int().nonnegative().default(0);
/** The revision the owner is looking at. Pages loaded before this existed do not send it with a new link. */
const seenRevision = z.object({ expectedRevision: z.number().int().positive() });
const revisionSchema = z.coerce.number().int().positive().max(2_147_483_647);

function parse<T extends z.ZodTypeAny>(schema: T, value: unknown): z.output<T> {
  const result = schema.safeParse(value);
  if (!result.success) throw new BadRequestException('invalid input');
  return result.data;
}

export type ShareStatus = 'active' | 'suspended';
export type LinkStatus = 'active' | 'expired' | 'suspended';
/** What a recipient can see of the company metrics an artifact reads: all, some, none, or not checkable. */
export type MetricReach = 'all' | 'partly' | 'none' | 'unchecked';
/** Data behind the numbers that a recipient has no right to read. Only the owner of the artifact sees this. */
export type MissingData = { sourceId: number; name: string } & (
  | {
      mine: true;
      /** Goes back with the change of the right, so that a newer change is not undone. */
      version: number;
    }
  | { mine: false; ownerName: string }
);
export type MetricReading = {
  metrics: MetricReach;
  missing: MissingData[];
  /** Where the text does not show which metrics are read: all data of the owner that the recipient cannot read. */
  choices: MissingData[];
  /** A metric that is read was deleted: nobody sees its numbers. */
  deleted: boolean;
};
type ShareOutcome = 'shared' | 'already' | 'renewed';

const LINK_TOKEN = /^[A-Za-z0-9_-]{43}$/;
const hashLinkToken = (token: string) => createHash('sha256').update(token).digest('hex');

function linkExpiry(body: unknown): string | null {
  if (!body || typeof body !== 'object' || Array.isArray(body) || !('expiresAt' in body))
    throw new BadRequestException('expiresAt is required');
  const { expiresAt } = body;
  if (expiresAt === null) return null;
  if (
    typeof expiresAt !== 'string' ||
    !/^\d{4}-\d\d-\d\dT/.test(expiresAt) ||
    !Number.isFinite(Date.parse(expiresAt)) ||
    Date.parse(expiresAt) <= Date.now()
  )
    throw new BadRequestException('Expiry must be a future ISO timestamp');
  return new Date(expiresAt).toISOString();
}

function linkStatus(expiresAt: string | null, open: boolean): LinkStatus {
  if (expiresAt !== null && expiresAt <= new Date().toISOString()) return 'expired';
  return open ? 'active' : 'suspended';
}

/**
 * Who besides the owner may open an AI artifact. `AiArtifactsService` stays owner-only (MCP uses
 * it); the screen reads through `view`.
 */
@Injectable()
export class AiArtifactSharingService {
  private readonly logger = new Logger(AiArtifactSharingService.name);

  constructor(
    @InjectRepository(AiArtifactShare) private readonly repository: Repository<AiArtifactShare>,
    @Inject(BiService) private readonly bi: Pick<BiService, 'canReadMetric' | 'canReadKeptNumber'>,
  ) {}

  private get manager() {
    return this.repository.manager;
  }

  /**
   * What each recipient may see of the metrics the artifact reads, with their rights now, and the data they have no
   * right to; null when it reads none.
   * A metric the owner cannot read, or an id the text does not show, gives 'unchecked': nothing about the rights on
   * such a metric reaches the owner. A check that fails gives it too, so that sharing and
   * revoking go on. A deleted metric counts as one that nobody can see.
   * Many reads, so call it after the transaction that locks the artifact.
   */
  async metricReach(
    artifact: AiArtifact,
    recipientIds: number[],
  ): Promise<Map<number, MetricReading> | null> {
    try {
      return await this.checkMetricReach(artifact, recipientIds);
    } catch (error) {
      this.logger.warn(`metric rights of ${artifact.id} not checked: ${error.message}`);
      return new Map(
        recipientIds.map(id => [
          id,
          { metrics: 'unchecked', missing: [], choices: [], deleted: false },
        ]),
      );
    }
  }

  private async checkMetricReach(
    artifact: AiArtifact,
    recipientIds: number[],
  ): Promise<Map<number, MetricReading> | null> {
    const named = metricsNamedBy(artifact.kind, artifact.content);
    if (!named) return null;
    const { ids, unknown } = named;
    // Without the deleted ones: no right to a source brings their numbers back.
    const seen = !recipientIds.length
      ? []
      : unknown
      ? await this.oneOfEachOwn(artifact.ownerId)
      : await this.readable(artifact.ownerId, ids);
    const rest = ids.filter(metric => !seen.includes(metric));
    const checkable =
      recipientIds.length > 0 && !unknown && (await this.isKnownTo(artifact.ownerId, rest));
    const reads = new Map<number, number[]>();
    for (const recipientId of recipientIds)
      reads.set(recipientId, seen.length ? await this.readable(recipientId, seen) : []);
    const unread = await this.missingData(artifact, seen, reads);
    const deleted = checkable && rest.length > 0;
    return new Map(
      recipientIds.map(id => {
        const count = reads.get(id).length;
        const metrics = !checkable
          ? 'unchecked'
          : count === ids.length
          ? 'all'
          : count === 0
          ? 'none'
          : 'partly';
        const data = unread.get(id);
        return [
          id,
          { metrics, missing: unknown ? [] : data, choices: unknown ? data : [], deleted },
        ];
      }),
    );
  }

  /** One saved metric of each source of the owner. */
  private async oneOfEachOwn(ownerId: number) {
    const sources = await this.manager.find(Database, {
      where: { ownerId, catalogActive: true },
      select: { id: true },
    });
    const metrics = await this.manager.find(Metric, {
      where: { databaseId: In(sources.map(({ id }) => id)), useYn: 'Y', definition: Not(IsNull()) },
      select: { id: true, databaseId: true },
    });
    return [...new Map(metrics.map(({ id, databaseId }) => [databaseId, id])).values()];
  }

  /** `seen` are metrics that the owner of the artifact can read, so the names of their data are no news to them. */
  private async missingData(
    { ownerId, organizationId }: AiArtifact,
    seen: number[],
    reads: Map<number, number[]>,
  ): Promise<Map<number, MissingData[]>> {
    const unread = new Map(
      [...reads].map(([id, read]) => [id, seen.filter(metric => !read.includes(metric))]),
    );
    const named = [...new Set([...unread.values()].flat())];
    if (!named.length) return new Map([...reads.keys()].map(id => [id, []]));
    const { manager } = this;
    const metrics = await manager.find(Metric, {
      where: { id: In(named) },
      select: { id: true, databaseId: true },
    });
    const sourceOf = new Map(metrics.map(({ id, databaseId }) => [id, databaseId]));
    const sources = await manager.find(Database, {
      where: { id: In([...sourceOf.values()]) },
      select: { id: true, name: true, ownerId: true },
      order: { id: 'ASC' },
    });
    const owners = await manager.find(User, {
      where: { id: In(sources.map(source => source.ownerId)) },
      select: { id: true, userId: true },
    });
    const grants = await manager.find(EnterpriseResourceGrant, {
      where: {
        resourceKind: 'source',
        resourceId: In(sources.map(({ id }) => id)),
        recipientId: In([...reads.keys()]),
        ownerId,
        organizationId,
      },
    });
    return new Map(
      [...unread].map(([recipientId, ids]) => {
        const behind = new Set(ids.map(id => sourceOf.get(id)));
        return [
          recipientId,
          sources
            .filter(({ id }) => behind.has(id))
            .map(({ id, name, ownerId: holder }): MissingData => {
              if (holder !== ownerId) {
                const ownerName = owners.find(owner => owner.id === holder)?.userId ?? '';
                return { sourceId: id, name, mine: false, ownerName };
              }
              const grant = grants.find(
                row => row.resourceId === id && row.recipientId === recipientId,
              );
              return { sourceId: id, name, mine: true, version: grant?.version ?? 0 };
            }),
        ];
      }),
    );
  }

  private async isKnownTo(ownerId: number, ids: number[]) {
    for (const id of ids) if (!(await this.bi.canReadKeptNumber(id, ownerId))) return false;
    return true;
  }

  private async readable(actorId: number, ids: number[]) {
    const read: number[] = [];
    for (const id of ids) if (await this.bi.canReadMetric(id, actorId)) read.push(id);
    return read;
  }

  private async openKeys(manager: EntityManager, artifactIds: string[]): Promise<Set<string>> {
    if (!artifactIds.length) return new Set();
    const rows = await openShares(manager)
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
    const open = openShares(manager)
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

  /** Someone the artifact was shared with has it now. A failed record must not keep it from them. */
  private async recordOpened(artifactId: string) {
    await recordArtifactEvent(this.manager, artifactId, 'opened').catch(error =>
      this.logger.warn(`opening of ${artifactId} not recorded: ${error.message}`),
    );
  }

  private async mayUse(
    manager: EntityManager,
    artifact: AiArtifact,
    capability: 'share' | 'publish',
  ): Promise<boolean> {
    const member = await manager.findOneBy(EnterpriseMembership, { userId: artifact.ownerId });
    return (
      !!member &&
      member.organizationId === artifact.organizationId &&
      roleAllows(member.role, capability)
    );
  }

  private async assertMayShare(manager: EntityManager, artifact: AiArtifact) {
    if (!(await this.mayUse(manager, artifact, 'share')))
      throw new ForbiddenException('이 아티팩트를 공유할 수 있는 조직 등급이 아닙니다.');
  }

  private async assertOwnerOrOrgAdmin(
    manager: EntityManager,
    actorId: number,
    artifact: AiArtifact,
  ) {
    if (artifact.ownerId === actorId) return;
    const member = await manager.findOneBy(EnterpriseMembership, { userId: actorId });
    if (
      !member ||
      member.organizationId !== artifact.organizationId ||
      normalizeRole(member.role) !== 'admin'
    )
      throw new NotFoundException();
  }

  /** `organizationId` narrows the list to the organization an MCP connection was approved for. */
  async shared(actorId: number, organizationId?: number) {
    const open = openShares(this.manager).andWhere('s.recipientId = :actorId', { actorId });
    if (organizationId !== undefined)
      open.andWhere('a.organizationId = :organizationId', { organizationId });
    const items = await open
      .select('a.id', 'id')
      .addSelect('a.kind', 'kind')
      .addSelect('a.title', 'title')
      .addSelect('a.revision', 'revision')
      .addSelect('a.updatedAt', 'updatedAt')
      .addSelect('o.userId', 'ownerName')
      .addSelect('s.permission', 'permission')
      .orderBy('a.updatedAt', 'DESC')
      .addOrderBy('a.id', 'ASC')
      .getRawMany();
    return { items };
  }

  /** One artifact shared with the actor, for an MCP connection; their own is not "shared". */
  async sharedOne(actorId: number, organizationId: number, rawId: string) {
    const manager = this.manager;
    const row = await this.received(manager, actorId, parse(idSchema, rawId));
    if (row.organizationId !== organizationId) throw new NotFoundException();
    await this.recordOpened(row.id);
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
    if (!owned) await this.recordOpened(row.id);
    const owner = await manager.findOneBy(User, { id: row.ownerId });
    const share = owned
      ? null
      : await manager.findOneBy(AiArtifactShare, { artifactId: row.id, recipientId: actorId });
    const canEdit =
      (owned || share?.permission === 'edit') && (await this.mayUpdate(manager, actorId));
    return {
      id: row.id,
      kind: row.kind,
      title: row.title,
      revision: row.revision,
      updatedAt: row.updatedAt,
      content: row.content,
      images: await imagesFor(manager, row.id, row.content),
      ownership: owned ? ('owned' as const) : ('received' as const),
      ownerName: owner?.userId ?? '',
      /** Who wrote this revision, when it was not the owner. `name` is null for someone who has left. */
      writer: await this.writerOf(manager, row.ownerId, row.updatedBy),
      canEdit,
      canShare: owned && (await this.mayUse(manager, row, 'share')),
      canDelete: owned && (await this.mayDelete(manager, actorId)),
      canCopy:
        mayCopy(row.copyable, owned ? 'owner' : share?.permission ?? 'view') &&
        (await this.routeAllows(manager, actorId, 'copy', 'POST')),
      createdAt: row.createdAt,
      /** For a copy: what it was made from. `ownerName` is null for someone who has left. */
      copiedFrom: row.sourceOwnerId === null ? null : await this.sourceOf(manager, row),
      /** For the owner: the revision that people with the open link see; null without one. */
      publishedRevision: owned ? await this.publishedRevision(manager, row.id) : null,
      failedForOthers: owned && failedForOthers(row),
    };
  }

  private async publishedRevision(manager: EntityManager, artifactId: string) {
    const row = await openLinks(manager)
      .andWhere('l.artifactId = :artifactId', { artifactId })
      .select(publishedColumns.revision, 'revision')
      .getRawOne<{ revision: number }>();
    return row?.revision ?? null;
  }

  private async sourceOf(manager: EntityManager, { sourceTitle, sourceOwnerId }: AiArtifact) {
    const owner = await manager.findOneBy(User, { id: sourceOwnerId });
    return { title: sourceTitle ?? '', ownerName: owner?.userId ?? null };
  }

  /** The login ID of whoever wrote a revision; null when the owner wrote it or nobody is recorded. */
  private async writerOf(
    manager: EntityManager,
    ownerId: number,
    writerId: number | null,
  ): Promise<{ name: string | null } | null> {
    if (writerId === null || writerId === ownerId) return null;
    const writer = await manager.findOneBy(User, { id: writerId });
    return { name: writer?.userId ?? null };
  }

  /** Earlier revisions are the owner's alone: they may hold what was removed before sharing. */
  async versions(actorId: number, rawId: string) {
    const manager = this.manager;
    const artifact = await this.owned(manager, actorId, rawId);
    const rows = await manager.find(AiArtifactVersion, {
      where: { artifactId: artifact.id },
      select: { revision: true, title: true, savedAt: true, savedBy: true },
      order: { revision: 'DESC' },
    });
    return { items: await this.versionItems(manager, rows, artifact.ownerId), limit: MAX_VERSIONS };
  }

  /**
   * Earlier versions a colleague with edit rights may list: those saved after their edit share began.
   * Anyone else gets the same 404 as a missing artifact; the owner uses `versions`.
   */
  async sharedVersions(actorId: number, rawId: string) {
    const manager = this.manager;
    const artifact = await this.live(manager, rawId);
    const since = await editShareStart(manager, actorId, artifact.id);
    if (!since) throw new NotFoundException();
    const rows = await versionsSinceShare(manager, actorId, artifact.id)
      .select(['v.artifactId', 'v.revision', 'v.title', 'v.savedAt', 'v.savedBy'])
      .orderBy('v.revision', 'DESC')
      .getMany();
    return { items: await this.versionItems(manager, rows, artifact.ownerId), limit: MAX_VERSIONS };
  }

  private async versionItems(
    manager: EntityManager,
    rows: Array<Pick<AiArtifactVersion, 'revision' | 'title' | 'savedAt' | 'savedBy'>>,
    ownerId: number,
  ) {
    const writers = new Map<number, string | null>();
    const ids = [
      ...new Set(rows.map(row => row.savedBy).filter((id): id is number => id !== null)),
    ];
    if (ids.length)
      for (const user of await manager.find(User, {
        where: { id: In(ids) },
        select: { id: true, userId: true },
      }))
        writers.set(user.id, user.userId);
    return rows.map(({ revision, title, savedAt, savedBy }) => ({
      revision,
      title,
      savedAt,
      writer:
        savedBy === null || savedBy === ownerId ? null : { name: writers.get(savedBy) ?? null },
    }));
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
      images: await imagesFor(manager, artifact.id, row.content),
      savedAt: row.savedAt,
    };
  }

  /** The same as `version`, for a colleague with edit rights, and only for versions in their list. */
  async sharedVersion(actorId: number, rawId: string, rawRevision: string) {
    const manager = this.manager;
    const artifact = await this.live(manager, rawId);
    const row = await versionsSinceShare(manager, actorId, artifact.id)
      .andWhere('v.revision = :revision', { revision: parse(revisionSchema, rawRevision) })
      .getOne();
    if (!row) throw new NotFoundException();
    return {
      revision: row.revision,
      kind: artifact.kind,
      title: row.title,
      content: row.content,
      images: await imagesFor(manager, artifact.id, row.content),
      savedAt: row.savedAt,
    };
  }

  /** The same answer the route guard gives the delete request, so the screen offers only what works. */
  private async mayDelete(manager: EntityManager, actorId: number) {
    return this.routeAllows(manager, actorId, 'remove', 'DELETE');
  }

  /** The same answer the route guard gives the update request: the grade decides, not the share. */
  private async mayUpdate(manager: EntityManager, actorId: number) {
    return this.routeAllows(manager, actorId, 'update', 'PUT');
  }

  private async routeAllows(
    manager: EntityManager,
    actorId: number,
    handler: 'remove' | 'update' | 'copy',
    method: 'DELETE' | 'PUT' | 'POST',
  ) {
    const member = await manager.findOneBy(EnterpriseMembership, { userId: actorId });
    return !deniedAccess({
      managed: isManagedMode(),
      controller: 'AiArtifactsController',
      handler,
      method,
      membership: member ? { role: member.role } : undefined,
    });
  }

  /** The owner's artifact without its content, inside the organization of an MCP connection. */
  async ownedHead(actorId: number, organizationId: number, rawId: string) {
    const row = await this.owned(this.manager, actorId, rawId);
    if (row.organizationId !== organizationId) throw new NotFoundException();
    return { id: row.id, title: row.title, revision: row.revision };
  }

  /**
   * The owner's artifact, locked, when they may publish it now. Only the revision they are looking at is
   * published: a colleague may have saved another one meanwhile.
   */
  private async publishable(
    manager: EntityManager,
    actorId: number,
    authVersion: number,
    rawId: string,
    expectedRevision: number | undefined,
  ): Promise<AiArtifact> {
    const artifact = await this.owned(manager, actorId, rawId, true);
    // Waits for a change of grade under way, which would not see the row this writes.
    if (manager.connection.options.type !== 'sqlite')
      await manager.findOne(EnterpriseMembership, {
        where: { userId: actorId },
        lock: { mode: 'pessimistic_read' },
      });
    if (!(await this.mayUse(manager, artifact, 'publish')))
      throw new ForbiddenException('이 아티팩트를 게시할 수 있는 조직 등급이 아닙니다.');
    if (!(await manager.existsBy(User, { id: actorId, active: true, authVersion })))
      throw new UnauthorizedException();
    if (expectedRevision !== undefined && artifact.revision !== expectedRevision)
      throw new ConflictException('revision mismatch');
    return artifact;
  }

  private async openLinkIds(manager: EntityManager, artifactIds: string[]): Promise<Set<string>> {
    if (!artifactIds.length) return new Set();
    const rows = await openLinks(manager)
      .andWhere('l.artifactId IN (:...artifactIds)', { artifactIds })
      .select('l.artifactId', 'artifactId')
      .getRawMany<{ artifactId: string }>();
    return new Set(rows.map(row => row.artifactId));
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
      .addSelect('s.permission', 'permission')
      .orderBy('s.recipientId', 'ASC')
      .getRawMany<{
        recipientId: number;
        userId: string | null;
        team: string | null;
        permission: AiArtifactSharePermission;
      }>();
    const open = await this.openKeys(manager, [artifact.id]);
    const link = await manager
      .createQueryBuilder(AiArtifactLink, 'l')
      .innerJoin(AiArtifact, 'a', 'a.id = l.artifactId')
      .where('l.artifactId = :artifactId', { artifactId: artifact.id })
      .select('l.expiresAt', 'expiresAt')
      .addSelect('l.createdAt', 'createdAt')
      .addSelect(publishedColumns.revision, 'revision')
      .getRawOne<{ expiresAt: string | null; createdAt: string; revision: number }>();
    const openLink = await this.openLinkIds(manager, [artifact.id]);
    const reach = await this.metricReach(
      artifact,
      rows.map(row => row.recipientId),
    );
    return {
      copyable: artifact.copyable,
      readsMetrics: reach !== null,
      items: rows.map(row => ({
        recipientId: row.recipientId,
        userId: row.userId ?? '',
        team: row.team ?? '',
        permission: row.permission,
        status: (open.has(`${artifact.id}:${row.recipientId}`)
          ? 'active'
          : 'suspended') as ShareStatus,
        ...reach?.get(row.recipientId),
      })),
      link: link
        ? {
            status: linkStatus(link.expiresAt, openLink.has(artifact.id)),
            expiresAt: link.expiresAt,
            createdAt: link.createdAt,
            /** The revision that the link shows. */
            revision: link.revision,
          }
        : null,
    };
  }

  async createLink(actorId: number, authVersion: number, rawId: string, body: unknown) {
    const expiresAt = linkExpiry(body);
    const { expectedRevision } = parse(seenRevision.partial(), body);
    return metadataTransaction(this.manager, async manager => {
      const artifact = await this.publishable(
        manager,
        actorId,
        authVersion,
        rawId,
        expectedRevision,
      );
      const token = randomBytes(32).toString('base64url');
      await manager.delete(AiArtifactLink, { artifactId: artifact.id });
      await manager.insert(AiArtifactLink, {
        artifactId: artifact.id,
        tokenHash: hashLinkToken(token),
        ownerAuthVersion: authVersion,
        expiresAt,
        createdAt: new Date().toISOString(),
      });
      await recordArtifactEvent(manager, artifact.id, 'linked');
      return { token, expiresAt };
    });
  }

  /** Shows the current revision on the link that is already out. Its address and end date stay. */
  async publishLink(actorId: number, authVersion: number, rawId: string, body: unknown) {
    const { expectedRevision } = parse(seenRevision.strict(), body);
    return metadataTransaction(this.manager, async manager => {
      const artifact = await this.publishable(
        manager,
        actorId,
        authVersion,
        rawId,
        expectedRevision,
      );
      const { affected } = await manager.update(
        AiArtifactLink,
        { artifactId: artifact.id },
        { revision: null, title: null, content: null },
      );
      if (!affected) throw new NotFoundException();
      await recordArtifactEvent(manager, artifact.id, 'linked');
      return { revision: artifact.revision };
    });
  }

  async revokeLink(actorId: number, rawId: string) {
    return metadataTransaction(this.manager, async manager => {
      const artifact = await this.live(manager, rawId, true);
      await this.assertOwnerOrOrgAdmin(manager, actorId, artifact);
      await manager.delete(AiArtifactLink, { artifactId: artifact.id });
      return { revoked: true };
    });
  }

  async readLink(rawToken: unknown) {
    if (typeof rawToken !== 'string' || !LINK_TOKEN.test(rawToken)) throw new NotFoundException();
    const manager = this.manager;
    const row = await openLinks(manager)
      .andWhere('l.tokenHash = :tokenHash', { tokenHash: hashLinkToken(rawToken) })
      .select('a.kind', 'kind')
      .addSelect('a.id', 'id')
      .addSelect(publishedColumns.title, 'title')
      .addSelect(publishedColumns.content, 'content')
      .getRawOne<{ id: string; kind: AiArtifactKind; title: string; content: string }>();
    if (!row) throw new NotFoundException();
    const content = JSON.parse(row.content) as Record<string, unknown>;
    return {
      kind: row.kind,
      title: row.title,
      content,
      images: await imagesFor(manager, row.id, content),
    };
  }

  async adminLinks(actorId: number, rawOffset?: unknown) {
    const offset = parse(offsetSchema, rawOffset);
    const manager = this.manager;
    const member = await manager.findOneBy(EnterpriseMembership, { userId: actorId });
    if (!member || normalizeRole(member.role) !== 'admin')
      throw new ForbiddenException('조직 관리자만 볼 수 있습니다.');
    const rows = await manager
      .createQueryBuilder(AiArtifactLink, 'l')
      .innerJoin(
        AiArtifact,
        'a',
        'a.id = l.artifactId AND a.deletedAt IS NULL AND a.organizationId = :organizationId',
        { organizationId: member.organizationId },
      )
      .leftJoin(User, 'o', 'o.id = a.ownerId')
      .select('l.artifactId', 'artifactId')
      .addSelect(publishedColumns.title, 'title')
      .addSelect('o.userId', 'ownerName')
      .addSelect('l.createdAt', 'createdAt')
      .addSelect('l.expiresAt', 'expiresAt')
      .orderBy('l.createdAt', 'DESC')
      .addOrderBy('l.artifactId', 'ASC')
      .offset(offset)
      .limit(ADMIN_PAGE + 1)
      .getRawMany<{
        artifactId: string;
        title: string;
        ownerName: string | null;
        createdAt: string;
        expiresAt: string | null;
      }>();
    const page = rows.slice(0, ADMIN_PAGE);
    const open = await this.openLinkIds(
      manager,
      page.map(row => row.artifactId),
    );
    return {
      items: page.map(row => ({
        artifactId: row.artifactId,
        title: row.title,
        ownerName: row.ownerName ?? '',
        createdAt: row.createdAt,
        expiresAt: row.expiresAt,
        status: linkStatus(row.expiresAt, open.has(row.artifactId)),
      })),
      nextOffset: rows.length > ADMIN_PAGE ? offset + ADMIN_PAGE : null,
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

  /**
   * `permission` is optional: an open share keeps its grade, and a new or renewed one starts at 'view'.
   * `onlyIfOpen` changes a grade and never shares: 409 when the share was closed meanwhile.
   */
  async share(actorId: number, rawId: string, body: unknown) {
    const { recipientId, permission, onlyIfOpen } = parse(shareSchema, body);
    const { artifact, shared } = await metadataTransaction(this.manager, async manager => {
      const artifact = await this.owned(manager, actorId, rawId, true);
      await this.assertMayShare(manager, artifact);
      const shared = await this.addRecipient(
        manager,
        artifact,
        recipientId,
        { id: actorId, kind: 'user', clientName: null },
        permission,
      );
      if (!shared)
        throw new BadRequestException('같은 조직의 활성 구성원에게만 공유할 수 있습니다.');
      if (onlyIfOpen && shared.outcome !== 'already')
        throw new ConflictException('이미 회수되었거나 중지된 공유입니다.');
      return { artifact, shared };
    });
    const reach = await this.metricReach(artifact, [recipientId]);
    return {
      recipientId,
      userId: shared.userId,
      team: shared.team,
      permission: shared.permission,
      status: 'active' as ShareStatus,
      ...reach?.get(recipientId),
    };
  }

  /**
   * Shares with every named login ID or with none, inside the caller's transaction (an MCP write).
   * Sharing again with someone who has it changes nothing, so a retry needs no request ID.
   */
  async shareByLogin(
    manager: EntityManager,
    actor: NotificationActor,
    organizationId: number,
    input: { id: string; recipientUserIds: string[]; expectedRevision: number },
  ) {
    const artifact = await this.owned(manager, actor.id, input.id, true);
    if (artifact.organizationId !== organizationId) throw new NotFoundException();
    await this.assertMayShare(manager, artifact);
    if (artifact.revision !== input.expectedRevision)
      throw new ConflictException(
        `The artifact is now at revision ${artifact.revision}. Show the user the current content before sharing it.`,
      );
    const recipients: Array<{ recipientId: number; userId: string; outcome: ShareOutcome }> = [];
    for (const loginId of input.recipientUserIds) {
      const user = await manager.findOneBy(User, { userId: loginId });
      const shared = user && (await this.addRecipient(manager, artifact, user.id, actor));
      if (!shared)
        throw new BadRequestException(
          `"${loginId.slice(
            0,
            64,
          )}" is not another active member of this organization. Nobody was shared. Use a login ID from vm_list_artifact_shares candidates.`,
        );
      recipients.push({ recipientId: user.id, userId: shared.userId, outcome: shared.outcome });
    }
    return { artifact, recipients };
  }

  /**
   * Adds or renews one share on the locked artifact row; null when that person cannot receive it.
   * A change of grade on an open share touches only the grade: no new createdAt, no notice.
   */
  private async addRecipient(
    manager: EntityManager,
    artifact: AiArtifact,
    recipientId: number,
    actor: NotificationActor,
    requested?: AiArtifactSharePermission,
  ) {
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
      throw new BadRequestException(`아티팩트 하나는 ${MAX_RECIPIENTS}명까지 공유할 수 있습니다.`);
    const { authVersion: ownerAuthVersion } = owner;
    const { authVersion: recipientAuthVersion } = recipient;
    const outcome: ShareOutcome = !existing
      ? 'shared'
      : existing.ownerAuthVersion === ownerAuthVersion &&
        existing.recipientAuthVersion === recipientAuthVersion
      ? 'already'
      : 'renewed';
    // A renewed share starts now: what happened while it did not work stays before its date.
    // The notice carries the same timestamp, so it is read only under this share.
    const now = new Date().toISOString();
    let permission: AiArtifactSharePermission;
    if (outcome === 'already') {
      permission = requested ?? existing?.permission ?? 'view';
      // Written only when it differs: an unchanged share is not touched at all.
      if (permission !== existing?.permission)
        await manager.update(AiArtifactShare, key, { permission });
    } else {
      // Always written: TypeORM's save leaves an omitted column alone, so 'edit' would survive a renewal.
      permission = requested ?? 'view';
      await manager.save(AiArtifactShare, {
        ...key,
        ownerAuthVersion,
        recipientAuthVersion,
        createdAt: now,
        permission,
      });
      await recordArtifactEvent(manager, artifact.id, 'shared');
      await notifyArtifactShared(manager, {
        artifactId: artifact.id,
        organizationKey: member.organizationId,
        recipientId,
        actor,
        now,
      });
    }
    return { userId: recipient.userId, team: member.team, outcome, permission };
  }

  /** Turning it off needs no grade, like revoking. Copies that exist already stay. */
  async setCopyable(actorId: number, rawId: string, body: unknown) {
    const { copyable } = parse(copyableSchema, body);
    return metadataTransaction(this.manager, async manager => {
      const artifact = await this.owned(manager, actorId, rawId, true);
      if (copyable) await this.assertMayShare(manager, artifact);
      await manager.update(AiArtifact, { id: artifact.id }, { copyable });
      return { copyable };
    });
  }

  /**
   * From the screen of someone the page is shared with: this revision failed there. A report about a
   * revision that was replaced meanwhile changes nothing.
   */
  async reportFailure(actorId: number, rawId: string, body: unknown) {
    const { revision } = parse(failedSchema, body);
    const id = parse(idSchema, rawId);
    return metadataTransaction(this.manager, async manager => {
      await this.received(manager, actorId, id);
      await manager.update(
        AiArtifact,
        { id, revision, kind: 'html' },
        { failedRevision: revision },
      );
    });
  }

  /** The owner, or an administrator of the artifact's organization. Revoking twice is not an error. */
  async revoke(actorId: number, rawId: string, rawRecipientId: string) {
    const recipientId = parse(
      accountId,
      /^[1-9]\d*$/.test(rawRecipientId) ? Number(rawRecipientId) : rawRecipientId,
    );
    return metadataTransaction(this.manager, async manager => {
      const artifact = await this.live(manager, rawId, true);
      await this.assertOwnerOrOrgAdmin(manager, actorId, artifact);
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
