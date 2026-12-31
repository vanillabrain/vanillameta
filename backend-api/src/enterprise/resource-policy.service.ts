import { lockStaffWrite } from './staff-write-lock';
import { lockMetricSources } from '../metric/metric-write-lock';
import { lockDashboardWrite } from '../dashboard/dashboard-write-lock';
import { currentGroupDeliveries } from './group-delivery-query';
import { groupAdmin, groupKeys, groupWrite } from './group.service';
import {
  EnterpriseGroup,
  EnterpriseGroupMember,
  EnterpriseGroupGrant,
} from './entities/enterprise-group.entity';
import { EnterpriseDashboardDelivery } from './entities/enterprise-dashboard-delivery.entity';
import { serializeMetadataWork } from '../common/metadata-work';
import { serializeEnterpriseWrite } from './enterprise-write';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Brackets, DataSource, EntityManager, In, QueryFailedError } from 'typeorm';
import { Database } from '../database/entities/database.entity';
import { Dashboard } from '../dashboard/entities/dashboard.entity';
import { UserMapping } from '../user/entities/user-mapping.entity';
import { User } from '../user/entities/user.entity';
import { EnterpriseMembership } from './entities/enterprise-membership.entity';
import { mayPublish, roleAllows } from './role-capabilities';
import { EnterpriseAuditEvent } from './entities/enterprise-audit-event.entity';
import {
  EnterpriseResourceGrant,
  ResourceKind,
  ResourceAction,
  ResourceRights,
} from './entities/enterprise-resource-grant.entity';
export {
  ResourceKind,
  ResourceAction,
  ResourceRights,
} from './entities/enterprise-resource-grant.entity';
/** Discovery labels are summaries; legacy SQLite strings may exceed entity varchar lengths. */
const resourceLabel = (value: string) =>
  value.length <= 300 ? value : value.slice(0, 299).replace(/[\uD800-\uDBFF]$/, '') + '…';
const actions: ResourceAction[] = ['read', 'edit', 'publish', 'export'];
const NO_RIGHTS: ResourceRights = { read: false, edit: false, publish: false, export: false };
type GrantAuthority = { membership: EnterpriseMembership; resource: { ownerId: number } };
@Injectable()
export class EnterpriseResourcePolicyService {
  constructor(private readonly db: DataSource) {}
  private denied(): never {
    throw new ForbiddenException('자원 권한이 없습니다.');
  }
  private id(value: unknown): number {
    if (!Number.isSafeInteger(value) || Number(value) <= 0)
      throw new BadRequestException('자원·직원 번호를 확인해 주세요.');
    return Number(value);
  }
  kind(value: unknown): ResourceKind {
    if (value !== 'source' && value !== 'dashboard')
      throw new BadRequestException('자원 유형을 확인해 주세요.');
    return value;
  }
  private rights(row: ResourceRights): ResourceRights {
    return {
      read: row.read === true,
      edit: row.edit === true,
      publish: row.publish === true,
      export: row.export === true,
    };
  }
  private async member(actor: number, manager: EntityManager) {
    const user = await manager.findOne(User, {
      where: { id: this.id(actor) },
      select: { id: true, active: true },
    });
    if (!user || user.active === false) this.denied();
    return manager.findOneBy(EnterpriseMembership, { userId: actor });
  }
  private async resource(kind: ResourceKind, id: number, manager: EntityManager) {
    this.id(id);
    if (kind === 'source') {
      const source = await manager.findOne(Database, {
        where: { id },
        select: { id: true, ownerId: true, name: true, catalogActive: true },
      });
      if (!source || !Number.isSafeInteger(source.ownerId) || source.ownerId <= 0) this.denied();
      return { ownerId: source.ownerId, label: source.name, active: source.catalogActive };
    }
    const row = await manager.findOne(Dashboard, {
      where: { id },
      select: { id: true, title: true, delYn: true, assetActive: true },
    });
    const owners = await manager.find(UserMapping, { where: { dashboardId: id }, take: 2 });
    if (!row || row.delYn === 'Y' || owners.length !== 1) this.denied();
    return { ownerId: owners[0].userInfoId, label: row.title, active: row.assetActive };
  }
  private async management(kind: ResourceKind, id: number, actor: number, manager: EntityManager) {
    // Only management writes fence the parent; ordinary policy/read paths remain non-locking.
    if (manager.queryRunner?.isTransactionActive) {
      if (kind === 'dashboard') await lockDashboardWrite(manager, id, { allowInactive: true });
      else await lockMetricSources(manager, [id]);
    }
    const [membership, resource] = await Promise.all([
      this.member(actor, manager),
      this.resource(kind, id, manager),
    ]);
    if (!membership || membership.role !== 'admin' || resource.ownerId !== actor) this.denied();
    return { membership, resource };
  }
  /**
   * Who may give or take away rights on a resource: an administrator of the organization the
   * resource's owner belongs to, whoever owns it. The rights are stored under the owner, so they are
   * found again by the readers (currentRights, allowedIds) that look a grant up by the resource's
   * owner; storing them under the administrator who set them would leave them unseen. Management of
   * the resource itself (delivery, lifecycle) stays with `management()`, which still needs the owner.
   */
  private async grantAuthority(
    kind: ResourceKind,
    id: number,
    actor: number,
    manager: EntityManager,
  ) {
    // Same fencing as management(): only writes lock the parent; ordinary reads stay non-locking.
    if (manager.queryRunner?.isTransactionActive) {
      if (kind === 'dashboard') await lockDashboardWrite(manager, id, { allowInactive: true });
      else await lockMetricSources(manager, [id]);
    }
    const [membership, resource] = await Promise.all([
      this.member(actor, manager),
      this.resource(kind, id, manager),
    ]);
    if (!membership || membership.role !== 'admin') this.denied();
    const owner = await this.member(resource.ownerId, manager);
    if (!owner || owner.organizationId !== membership.organizationId) this.denied();
    return { membership, resource };
  }
  /**
   * The owner of a source decides which colleagues read it (docs/goals.md, 2026-12-31). Giving needs
   * the grade that may share, as for an artifact. Taking back needs none.
   */
  private async ownerAuthority(
    id: number,
    actor: number,
    giving: boolean,
    manager: EntityManager,
  ): Promise<GrantAuthority> {
    await lockMetricSources(manager, [id]);
    const [membership, resource] = await Promise.all([
      this.member(actor, manager),
      this.resource('source', id, manager),
    ]);
    if (!membership || resource.ownerId !== actor) this.denied();
    if (giving && !roleAllows(membership.role, 'share'))
      throw new ForbiddenException('현재 등급으로는 이 작업을 할 수 없습니다.');
    return { membership, resource };
  }
  /** UC050: management remains available while normal source access is disabled. */
  async assertManagement(kind: ResourceKind, id: number, actor: number, manager = this.db.manager) {
    return serializeMetadataWork(this.db, async () => {
      await this.management(kind, id, actor, manager);
    });
  }
  private async currentRights(
    kind: ResourceKind,
    id: number,
    actor: number,
    manager: EntityManager,
  ): Promise<ResourceRights> {
    this.kind(kind);
    this.id(actor);
    this.id(id);
    const resource = await this.resource(kind, id, manager);
    const membership = await this.member(actor, manager);
    if (resource.active === false) this.denied();
    if (resource.ownerId === actor)
      return {
        read: true,
        edit: true,
        publish: kind === 'dashboard' && mayPublish(membership),
        export: true,
      };
    const owner = await this.member(resource.ownerId, manager);
    if (!membership || !owner || membership.organizationId !== owner.organizationId) this.denied();
    const grant = await manager.findOneBy(EnterpriseResourceGrant, {
      resourceKind: kind,
      resourceId: id,
      recipientId: actor,
      organizationId: membership.organizationId,
      ownerId: resource.ownerId,
    });
    const grouped = await manager
      .getRepository(EnterpriseGroupGrant)
      .createQueryBuilder('gg')
      .innerJoin(
        EnterpriseGroup,
        'egroup',
        'egroup.id = gg.groupId AND egroup.organizationId = gg.organizationId AND egroup.active = :active',
        { active: true },
      )
      .innerJoin(EnterpriseGroupMember, 'gm', 'gm.groupId = egroup.id AND gm.userId = :actor', {
        actor,
      })
      .where(
        'gg.resourceKind = :kind AND gg.resourceId = :id AND gg.ownerId = :owner AND gg.organizationId = :org AND gg.read = :active',
        { kind, id, owner: resource.ownerId, org: membership.organizationId, active: true },
      )
      .getMany();
    const rights = { read: false, edit: false, publish: false, export: false };
    for (const row of [...(grant?.read === true ? [grant] : []), ...grouped])
      for (const action of actions) rights[action] ||= row[action] === true;
    if (rights.read)
      return {
        ...rights,
        publish: kind === 'dashboard' && rights.publish && mayPublish(membership),
      };
    const delivery =
      kind === 'dashboard' &&
      (await manager.findOneBy(EnterpriseDashboardDelivery, {
        ownerId: resource.ownerId,
        organizationId: membership.organizationId,
        dashboardId: id,
        recipientId: actor,
        active: true,
      }));
    const groupDelivery =
      kind === 'dashboard' &&
      !delivery &&
      (await currentGroupDeliveries(manager, actor)
        .andWhere('gd.dashboardId = :gdId', { gdId: id })
        .getOne());
    if (!delivery && !groupDelivery) this.denied();
    return { read: true, edit: false, publish: false, export: false };
  }
  async assert(
    kind: ResourceKind,
    id: number,
    actor: number,
    action: ResourceAction,
    manager = this.db.manager,
  ): Promise<void> {
    return serializeMetadataWork(this.db, async () => {
      if (!actions.includes(action) || (kind === 'source' && action === 'publish')) this.denied();
      const rights = await this.currentRights(kind, id, actor, manager);
      if (rights[action] !== true) this.denied();
    });
  }
  /**
   * The check an external AI's connection passes before it touches a dashboard: the actor is the
   * dashboard's one owner and it is live and active. It does not look at grants and an
   * organization admin gets no pass, so a connection reaches only what its user made. A missing,
   * deleted, inactive, shared-in or multiply-owned dashboard all end in the same refusal, which
   * gives a caller nothing to tell them apart by.
   */
  async assertSoleOwner(
    id: number,
    actor: number,
    manager = this.db.manager,
  ): Promise<{ label: string }> {
    return serializeMetadataWork(this.db, async () => {
      await this.member(actor, manager);
      const resource = await this.resource('dashboard', id, manager);
      if (resource.ownerId !== actor || resource.active === false) this.denied();
      return { label: resource.label };
    });
  }
  async capabilities(kind: ResourceKind, id: number, actor: number) {
    return serializeMetadataWork(this.db, async () => {
      return { rights: await this.currentRights(kind, id, actor, this.db.manager) };
    });
  }
  private async allowedIds(kind: ResourceKind, actor: number) {
    this.id(actor);
    // Every identity, membership and resource binding is checked in this single query, not per row.
    const query = this.db
      .getRepository(EnterpriseResourceGrant)
      .createQueryBuilder('grant')
      .innerJoin(
        User,
        'recipient',
        'recipient.id = grant.recipientId AND recipient.active = :active',
        { active: true },
      )
      .innerJoin(
        EnterpriseMembership,
        'member',
        'member.userId = recipient.id AND member.organizationId = grant.organizationId',
      )
      .innerJoin(User, 'owner', 'owner.id = grant.ownerId AND owner.active = :active', {
        active: true,
      })
      .innerJoin(
        EnterpriseMembership,
        'ownerMember',
        'ownerMember.userId = owner.id AND ownerMember.organizationId = grant.organizationId',
      )
      .where('grant.resourceKind = :kind AND grant.recipientId = :actor AND grant.read = :active', {
        kind,
        actor,
        active: true,
      });
    if (kind === 'source')
      query.innerJoin(
        Database,
        'resource',
        'resource.id = grant.resourceId AND resource.ownerId = grant.ownerId AND resource.catalogActive = :resourceActive',
        { resourceActive: true },
      );
    else
      query
        .innerJoin(
          Dashboard,
          'resource',
          'resource.id = grant.resourceId AND resource.delYn <> :deleted AND resource.assetActive = :dashboardActive',
          { deleted: 'Y', dashboardActive: true },
        )
        .innerJoin(
          UserMapping,
          'mapping',
          'mapping.dashboardId = resource.id AND mapping.userInfoId = grant.ownerId',
        )
        .andWhere(
          '(SELECT COUNT(*) FROM "user_mapping" owning WHERE owning."dashboardId" = resource.id) = 1',
        );
    const rows = await query
      .select('grant.resourceId', 'id')
      .orderBy('grant.resourceId', 'ASC')
      .getRawMany();
    const direct = Array.from(
      new Set([...rows.map(row => Number(row.id)), ...(await this.groupIds(kind, actor))]),
    ).sort((a, b) => a - b);
    if (kind !== 'dashboard') return direct;
    const delivered = await this.db
      .getRepository(EnterpriseDashboardDelivery)
      .createQueryBuilder('delivery')
      .innerJoin(
        User,
        'recipient',
        'recipient.id = delivery.recipientId AND recipient.active = :active',
        { active: true },
      )
      .innerJoin(
        EnterpriseMembership,
        'member',
        'member.userId = recipient.id AND member.organizationId = delivery.organizationId',
      )
      .innerJoin(User, 'owner', 'owner.id = delivery.ownerId AND owner.active = :active')
      .innerJoin(
        EnterpriseMembership,
        'ownerMember',
        'ownerMember.userId = owner.id AND ownerMember.organizationId = delivery.organizationId',
      )
      .innerJoin(
        Dashboard,
        'resource',
        'resource.id = delivery.dashboardId AND resource.delYn <> :deleted AND resource.assetActive = :dashboardActive',
        { deleted: 'Y', dashboardActive: true },
      )
      .innerJoin(
        UserMapping,
        'mapping',
        'mapping.dashboardId = resource.id AND mapping.userInfoId = delivery.ownerId',
      )
      .where('delivery.recipientId = :actor AND delivery.active = :active', { actor, active: true })
      .andWhere(
        '(SELECT COUNT(*) FROM "user_mapping" owning WHERE owning."dashboardId" = resource.id) = 1',
      )
      .select('delivery.dashboardId', 'id')
      .orderBy('delivery.dashboardId', 'ASC')
      .getRawMany();
    const groupedDeliveries = await currentGroupDeliveries(this.db.manager, actor)
      .innerJoin(
        Dashboard,
        'activeDashboard',
        'activeDashboard.id = gd.dashboardId AND activeDashboard.assetActive = :dashboardActive AND activeDashboard.delYn <> :dashboardDeleted',
        { dashboardActive: true, dashboardDeleted: 'Y' },
      )
      .select('gd.dashboardId', 'id')
      .distinct(true)
      .getRawMany();
    return Array.from(
      new Set([
        ...direct,
        ...delivered.map(row => Number(row.id)),
        ...groupedDeliveries.map(row => Number(row.id)),
      ]),
    ).sort((a, b) => a - b);
  }
  private async groupIds(kind: ResourceKind, actor: number) {
    const query = this.db
      .getRepository(EnterpriseGroupGrant)
      .createQueryBuilder('gg')
      .innerJoin(
        EnterpriseGroup,
        'egroup',
        'egroup.id = gg.groupId AND egroup.organizationId = gg.organizationId AND egroup.active = :active',
        { active: true },
      )
      .innerJoin(EnterpriseGroupMember, 'gm', 'gm.groupId = egroup.id AND gm.userId = :actor', {
        actor,
      })
      .innerJoin(User, 'recipient', 'recipient.id = gm.userId AND recipient.active = :active')
      .innerJoin(
        EnterpriseMembership,
        'member',
        'member.userId = recipient.id AND member.organizationId = gg.organizationId',
      )
      .innerJoin(User, 'owner', 'owner.id = gg.ownerId AND owner.active = :active')
      .innerJoin(
        EnterpriseMembership,
        'ownerMember',
        'ownerMember.userId = owner.id AND ownerMember.organizationId = gg.organizationId',
      )
      .where('gg.resourceKind = :kind AND gg.read = :active', { kind, active: true });
    if (kind === 'source')
      query.innerJoin(
        Database,
        'resource',
        'resource.id = gg.resourceId AND resource.ownerId = gg.ownerId AND resource.catalogActive = :active',
      );
    else
      query
        .innerJoin(
          Dashboard,
          'resource',
          'resource.id = gg.resourceId AND resource.delYn <> :deleted AND resource.assetActive = :dashboardActive',
          { deleted: 'Y', dashboardActive: true },
        )
        .innerJoin(
          UserMapping,
          'mapping',
          'mapping.dashboardId = resource.id AND mapping.userInfoId = gg.ownerId',
        )
        .andWhere(
          '(SELECT COUNT(*) FROM "user_mapping" owning WHERE owning."dashboardId" = resource.id) = 1',
        );
    const rows = await query
      .select('gg.resourceId', 'id')
      .distinct(true)
      .orderBy('gg.resourceId', 'ASC')
      .getRawMany();
    return rows.map(row => Number(row.id));
  }
  async groupPolicies(kind: ResourceKind, id: number, actor: number) {
    return serializeMetadataWork(this.db, async () => {
      this.kind(kind);
      const { membership, resource } = await this.grantAuthority(kind, id, actor, this.db.manager);
      const rows = await this.db.manager.find(EnterpriseGroupGrant, {
        where: {
          resourceKind: kind,
          resourceId: id,
          ownerId: resource.ownerId,
          organizationId: membership.organizationId,
        },
        order: { groupId: 'ASC' },
      });
      return {
        kind,
        resourceId: id,
        entries: rows.map(row => ({
          groupId: row.groupId,
          version: row.version,
          rights: this.rights(row),
        })),
      };
    });
  }
  async setGroupPolicy(kind: ResourceKind, id: number, actor: number, body: any) {
    this.kind(kind);
    this.id(id);
    groupKeys(body, ['groupId', 'expectedGroupVersion', 'expectedVersion', 'rights']);
    const groupId = this.id(body.groupId),
      version = body.expectedVersion,
      groupVersion = body.expectedGroupVersion;
    const rights = body.rights;
    if (
      !Number.isSafeInteger(version) ||
      version < 0 ||
      version >= 2147483647 ||
      !Number.isSafeInteger(groupVersion) ||
      groupVersion < 1 ||
      groupVersion >= 2147483647 ||
      !rights ||
      typeof rights !== 'object' ||
      Array.isArray(rights) ||
      Object.keys(rights).length !== 4 ||
      Object.keys(rights).some(k => !actions.includes(k as ResourceAction)) ||
      actions.some(k => typeof rights[k] !== 'boolean') ||
      (!rights.read && (rights.edit || rights.publish || rights.export)) ||
      (kind === 'source' && rights.publish)
    )
      throw new BadRequestException('그룹 권한·버전을 확인해 주세요.');
    const next = this.rights(rights);
    return groupWrite(this.db, async manager => {
      // Same order as set(): the owner's account is locked with the actor's before the authority is read.
      const ownerBefore = (await this.resource(kind, id, manager)).ownerId;
      await lockStaffWrite(manager, [actor, ownerBefore]);
      await groupAdmin(actor, manager, true);
      const { membership, resource } = await this.grantAuthority(kind, id, actor, manager);
      if (resource.ownerId !== ownerBefore)
        throw new ConflictException('자원 소유자가 바뀌었습니다. 최신 상태를 확인해 주세요.');
      const group = await manager.findOne(EnterpriseGroup, {
        where: { id: groupId, organizationId: membership.organizationId },
        ...(manager.connection.options.type !== 'sqlite'
          ? { lock: { mode: 'pessimistic_write' as const } }
          : {}),
      });
      if (!group || (!group.active && next.read))
        throw new ForbiddenException('활성인 본인 조직 그룹만 권한을 추가할 수 있습니다.');
      if (group.version !== groupVersion)
        throw new ConflictException('그룹 구성이 변경됐습니다. 그룹과 권한을 다시 읽어 주세요.');
      // An administrator may not reach, through a group they belong to, data they could not be given
      // directly (set() refuses a grant to oneself). group.service refuses the opposite order:
      // putting oneself into such a group.
      if (next.read && resource.ownerId !== actor) {
        const inGroup = await manager.findOneBy(EnterpriseGroupMember, { groupId, userId: actor });
        if (inGroup)
          throw new ForbiddenException(
            '본인이 속한 그룹에는 다른 사람이 소유한 자원의 권한을 줄 수 없습니다.',
          );
      }
      const key = { resourceKind: kind, resourceId: id, groupId },
        prior = await manager.findOneBy(EnterpriseGroupGrant, key);
      const same =
        prior?.ownerId === resource.ownerId && prior?.organizationId === membership.organizationId;
      if ((same ? prior.version : 0) !== version)
        throw new ConflictException('그룹 자원 권한이 변경됐습니다. 다시 읽어 주세요.');
      const values = {
        ownerId: resource.ownerId,
        organizationId: membership.organizationId,
        version: version + 1,
        ...next,
      };
      if (prior) {
        const changed = await manager.update(
          EnterpriseGroupGrant,
          {
            ...key,
            version: prior.version,
            ownerId: prior.ownerId,
            organizationId: prior.organizationId,
          },
          values,
        );
        if (changed.affected !== 1)
          throw new ConflictException('권한 변경 경합입니다. 다시 읽어 주세요.');
      } else await manager.insert(EnterpriseGroupGrant, { ...key, ...values });
      await manager.insert(EnterpriseAuditEvent, {
        organizationId: membership.organizationId,
        actorId: actor,
        action: `${kind}.group-permissions`,
        resourceId: id,
        subjectId: groupId,
        version: version + 1,
      });
      if (resource.ownerId !== actor)
        await manager.insert(EnterpriseAuditEvent, {
          organizationId: membership.organizationId,
          actorId: actor,
          action: `${kind}.group-permissions.owner`,
          resourceId: id,
          subjectId: resource.ownerId,
          version: version + 1,
        });
      return { kind, resourceId: id, groupId, version: version + 1, rights: next };
    });
  }
  sourceIds(actor: number) {
    return serializeMetadataWork(this.db, async () => {
      return this.allowedIds('source', actor);
    });
  }
  dashboardIds(actor: number) {
    return serializeMetadataWork(this.db, async () => {
      return this.allowedIds('dashboard', actor);
    });
  }
  async resources(actor: number, after?: unknown) {
    return serializeMetadataWork(this.db, async () => {
      const membership = await this.member(actor, this.db.manager);
      if (!membership || membership.role !== 'admin') this.denied();
      let cursor: { kind: ResourceKind; id: number } | undefined;
      if (after !== undefined) {
        const match = typeof after === 'string' && /^(dashboard|source):([1-9][0-9]*)$/.exec(after);
        if (!match) throw new BadRequestException('목록 위치를 확인해 주세요.');
        cursor = { kind: this.kind(match[1]), id: this.id(Number(match[2])) };
      }
      const mappings = await this.db.manager.find(UserMapping, { where: { userInfoId: actor } });
      const dashboardIds = mappings.map(row => row.dashboardId);
      const rows: Array<{
        kind: ResourceKind;
        id: number;
        label: string;
        /** Only on a source of another member: whose it is. */
        ownerName?: string;
      }> = [];
      if ((!cursor || cursor.kind === 'dashboard') && dashboardIds.length) {
        const dashboards = await this.db
          .getRepository(Dashboard)
          .createQueryBuilder('d')
          .where('d.id IN (:...ids)', { ids: dashboardIds })
          .andWhere('d.delYn <> :deleted', { deleted: 'Y' })
          .andWhere('d.id > :after', { after: cursor?.id ?? 0 })
          .orderBy('d.id', 'ASC')
          .take(21)
          .select(['d.id', 'd.title'])
          .getMany();
        for (const d of dashboards) {
          try {
            await this.management('dashboard', d.id, actor, this.db.manager);
            rows.push({ kind: 'dashboard', id: d.id, label: resourceLabel(d.title) });
          } catch (error) {
            if (!(error instanceof ForbiddenException)) throw error;
          }
        }
      }
      if (rows.length <= 20) {
        const query = this.db.getRepository(Database).createQueryBuilder('s');
        const readable = (entity: typeof EnterpriseResourceGrant | typeof EnterpriseGroupGrant) =>
          'EXISTS ' +
          query
            .subQuery()
            .select('1')
            .from(entity, 'g')
            .where(
              "g.resourceKind = 'source' AND g.resourceId = s.id AND g.ownerId = s.ownerId AND g.organizationId = :org AND g.read = :on",
            )
            .getQuery();
        // Another member's source is listed only once somebody was given a right to it.
        const sources = await query
          .leftJoin(User, 'owner', 'owner.id = s.ownerId AND owner.active = :on')
          .leftJoin(
            EnterpriseMembership,
            'ownerMember',
            'ownerMember.userId = owner.id AND ownerMember.organizationId = :org',
          )
          .where(
            new Brackets(where =>
              where
                .where('s.ownerId = :actor')
                .orWhere(
                  `(ownerMember.userId IS NOT NULL AND (${readable(
                    EnterpriseResourceGrant,
                  )} OR ${readable(EnterpriseGroupGrant)}))`,
                ),
            ),
          )
          .andWhere('s.id > :after')
          .setParameters({
            actor,
            org: membership.organizationId,
            on: true,
            after: cursor?.kind === 'source' ? cursor.id : 0,
          })
          .orderBy('s.id', 'ASC')
          .limit(21)
          .select('s.id', 'id')
          .addSelect('s.name', 'name')
          .addSelect('s.ownerId', 'ownerId')
          .addSelect('owner.userId', 'ownerName')
          .getRawMany<{ id: number; name: string; ownerId: number; ownerName: string }>();
        rows.push(
          ...sources.map(s => ({
            kind: 'source' as const,
            id: s.id,
            label: resourceLabel(s.name),
            ...(s.ownerId === actor ? {} : { ownerName: s.ownerName }),
          })),
        );
      }
      const entries = rows.slice(0, 20),
        last = entries[entries.length - 1];
      return { entries, nextAfter: rows.length > 20 ? `${last.kind}:${last.id}` : null };
    });
  }
  async policies(kind: ResourceKind, id: number, actor: number) {
    return serializeMetadataWork(this.db, async () => {
      this.kind(kind);
      const { membership, resource } = await this.grantAuthority(kind, id, actor, this.db.manager);
      const rows = await this.db.manager.find(EnterpriseResourceGrant, {
        where: {
          resourceKind: kind,
          resourceId: id,
          organizationId: membership.organizationId,
          ownerId: resource.ownerId,
        },
        order: { recipientId: 'ASC' },
      });
      const entries = [];
      for (const row of rows) {
        const member = await this.db.manager.findOneBy(EnterpriseMembership, {
          userId: row.recipientId,
          organizationId: membership.organizationId,
        });
        const user =
          member &&
          (await this.db.manager.findOne(User, {
            where: { id: row.recipientId },
            select: { id: true, userId: true },
          }));
        entries.push({
          recipientId: row.recipientId,
          userId: user?.userId ?? `직원 #${row.recipientId} (소속 확인 필요)`,
          version: row.version,
          rights: this.rights(row),
        });
      }
      return { kind, resourceId: id, entries };
    });
  }
  /** Who may read a source, for its owner: the right of each person, and the groups that hold one. */
  async readers(id: number, actor: number) {
    return serializeMetadataWork(this.db, async () => {
      const { manager } = this.db;
      const membership = await this.member(actor, manager);
      if ((await this.resource('source', id, manager)).ownerId !== actor) this.denied();
      if (!membership) return { sourceId: id, people: [], groups: [] };
      const { organizationId } = membership;
      const held = {
        resourceKind: 'source' as const,
        resourceId: id,
        ownerId: actor,
        organizationId,
        read: true,
      };
      const grants = await manager.find(EnterpriseResourceGrant, {
        where: held,
        order: { recipientId: 'ASC' },
      });
      const groupIds = (await manager.findBy(EnterpriseGroupGrant, held)).map(row => row.groupId);
      const groups = await manager.find(EnterpriseGroup, {
        where: { id: In(groupIds), organizationId },
        order: { id: 'ASC' },
      });
      const joined = await manager.find(EnterpriseGroupMember, {
        where: { groupId: In(groupIds) },
        order: { userId: 'ASC' },
      });
      const people = In([...grants.map(row => row.recipientId), ...joined.map(row => row.userId)]);
      const members = new Set(
        (await manager.findBy(EnterpriseMembership, { userId: people, organizationId })).map(
          row => row.userId,
        ),
      );
      const users = new Map(
        (
          await manager.find(User, {
            where: { id: people },
            select: { id: true, userId: true, active: true },
          })
        )
          .filter(user => members.has(user.id))
          .map(user => [user.id, user]),
      );
      return {
        sourceId: id,
        people: grants.map(row => ({
          recipientId: row.recipientId,
          /** null for someone who is no longer in the organization. */
          userId: users.get(row.recipientId)?.userId ?? null,
          active: users.get(row.recipientId)?.active === true,
          version: row.version,
          /** An administrator gave more than reading. Taking the right back ends that too. */
          more: row.edit || row.export,
        })),
        groups: groups.map(({ id: groupId, name, active }) => ({
          groupId,
          name,
          active,
          members: joined
            .filter(row => row.groupId === groupId && users.get(row.userId)?.active)
            .map(row => users.get(row.userId).userId),
        })),
      };
    });
  }
  /** Gives a colleague the right to read. What an administrator gave them besides stays as it is. */
  async giveRead(id: number, actor: number, body: unknown) {
    const { recipientId, version } = this.readChange(body, 0);
    return this.write('source', id, actor, recipientId, version, {
      authority: manager => this.ownerAuthority(id, actor, true, manager),
      next: held => (held.read ? held : { ...NO_RIGHTS, read: true }),
    });
  }
  /** Takes it back. No right works without reading, so none is left. */
  async takeRead(id: number, actor: number, body: unknown) {
    const { recipientId, version } = this.readChange(body, 1);
    return this.write('source', id, actor, recipientId, version, {
      authority: manager => this.ownerAuthority(id, actor, false, manager),
      next: () => NO_RIGHTS,
    });
  }
  private readChange(body: any, lowest: 0 | 1) {
    if (
      !body ||
      typeof body !== 'object' ||
      Object.keys(body).sort().join() !== 'expectedVersion,recipientId' ||
      !Number.isSafeInteger(body.expectedVersion) ||
      body.expectedVersion < lowest ||
      body.expectedVersion >= 2147483647
    )
      throw new BadRequestException('권한·대상·버전을 확인해 주세요.');
    return { recipientId: this.id(body.recipientId), version: body.expectedVersion as number };
  }
  async set(kind: ResourceKind, id: number, actor: number, body: any) {
    this.kind(kind);
    this.id(id);
    const keys = ['recipientId', 'expectedVersion', 'rights'];
    if (
      !body ||
      typeof body !== 'object' ||
      Array.isArray(body) ||
      Object.keys(body).length !== keys.length ||
      Object.keys(body).some(k => !keys.includes(k))
    )
      throw new BadRequestException('권한 변경 항목을 확인해 주세요.');
    const recipientId = this.id(body.recipientId),
      version = body.expectedVersion;
    const rights = body.rights;
    if (
      !Number.isSafeInteger(version) ||
      version < 0 ||
      version >= 2147483647 ||
      !rights ||
      typeof rights !== 'object' ||
      Array.isArray(rights) ||
      Object.keys(rights).length !== 4 ||
      Object.keys(rights).some(k => !actions.includes(k as ResourceAction)) ||
      actions.some(k => typeof rights[k] !== 'boolean') ||
      (!rights.read && (rights.edit || rights.publish || rights.export)) ||
      (kind === 'source' && rights.publish) ||
      recipientId === actor
    )
      throw new BadRequestException('권한·대상·버전을 확인해 주세요.');
    const next = this.rights(rights);
    return this.write(kind, id, actor, recipientId, version, {
      authority: manager => this.grantAuthority(kind, id, actor, manager),
      next: () => next,
    });
  }
  /** The one place that changes a person's rights: `next` says what they come to from what is held now. */
  private async write(
    kind: ResourceKind,
    id: number,
    actor: number,
    recipientId: number,
    version: number,
    change: {
      authority: (manager: EntityManager) => Promise<GrantAuthority>;
      next: (held: ResourceRights) => ResourceRights;
    },
  ) {
    const run = async () =>
      this.db.transaction(async manager => {
        // The owner's account is locked with the others before the authority is read, as every
        // writer does (lockStaffWrite): otherwise the owner could move or leave between the check
        // and the write and leave a grant that nobody can clean up. The owner is read once without
        // a lock to know whom to lock, then confirmed.
        const ownerBefore = (await this.resource(kind, id, manager)).ownerId;
        await lockStaffWrite(manager, [actor, recipientId, ownerBefore]);
        const { membership, resource } = await change.authority(manager);
        if (resource.ownerId !== ownerBefore)
          throw new ConflictException('자원 소유자가 바뀌었습니다. 최신 상태를 확인해 주세요.');
        const prior = await manager.findOneBy(EnterpriseResourceGrant, {
          resourceKind: kind,
          resourceId: id,
          recipientId,
        });
        const sameAuthority =
          prior?.ownerId === resource.ownerId &&
          prior?.organizationId === membership.organizationId;
        const rights = change.next(sameAuthority ? this.rights(prior) : NO_RIGHTS);
        const giving = actions.some(action => rights[action]);
        // The owner already holds every right, so a grant to the owner would only be dead data.
        // Taking an existing one away stays possible.
        if (recipientId === resource.ownerId && giving)
          throw new BadRequestException('권한·대상·버전을 확인해 주세요.');
        const recipient = giving
          ? await this.member(recipientId, manager)
          : await manager.findOneBy(EnterpriseMembership, { userId: recipientId });
        if (
          (!recipient || recipient.organizationId !== membership.organizationId) &&
          (giving || !sameAuthority)
        )
          this.denied();
        const key = { resourceKind: kind, resourceId: id, recipientId };
        if ((sameAuthority ? prior.version : 0) !== version)
          throw new ConflictException(
            '다른 권한 변경이 먼저 반영됐습니다. 최신 권한을 확인해 주세요.',
          );
        const values = {
          organizationId: membership.organizationId,
          ownerId: resource.ownerId,
          version: version + 1,
          ...rights,
        };
        if (prior) {
          const changed = await manager.update(
            EnterpriseResourceGrant,
            {
              ...key,
              version: prior.version,
              ownerId: prior.ownerId,
              organizationId: prior.organizationId,
            },
            values,
          );
          if (changed.affected !== 1) throw new ConflictException('최신 권한을 확인해 주세요.');
        } else await manager.insert(EnterpriseResourceGrant, { ...key, ...values });
        await manager.insert(EnterpriseAuditEvent, {
          organizationId: membership.organizationId,
          actorId: actor,
          action: `${kind}.permissions`,
          resourceId: id,
          subjectId: recipientId,
          version: version + 1,
        });
        // When someone other than the owner changed the rights, the owner is traceable too.
        if (resource.ownerId !== actor)
          await manager.insert(EnterpriseAuditEvent, {
            organizationId: membership.organizationId,
            actorId: actor,
            action: `${kind}.permissions.owner`,
            resourceId: id,
            subjectId: resource.ownerId,
            version: version + 1,
          });
        return {
          kind,
          resourceId: id,
          recipientId,
          version: version + 1,
          rights,
        };
      });
    const execute = async () => {
      try {
        return await run();
      } catch (error) {
        if (
          error instanceof QueryFailedError &&
          (/UNIQUE|PRIMARY KEY/i.test(error.driverError?.message ?? '') ||
            [
              'SQLITE_BUSY',
              'SQLITE_LOCKED',
              'ER_DUP_ENTRY',
              'ER_LOCK_DEADLOCK',
              'ER_LOCK_WAIT_TIMEOUT',
              '40001',
              '40P01',
              '55P03',
            ].includes(error.driverError?.code))
        )
          throw new ConflictException('권한 변경이 경합 중입니다. 최신 권한을 확인해 주세요.');
        throw error;
      }
    };
    return serializeEnterpriseWrite(this.db, execute);
  }
}
