import { EntityManager, In, IsNull, Not } from 'typeorm';
import { lockDashboardWrite } from '../dashboard/dashboard-write-lock';
import { Dashboard } from '../dashboard/entities/dashboard.entity';
import { DashboardShare } from '../dashboard/entities/dashboard_share.entity';
import { DashboardPublication } from '../dashboard/entities/dashboard-publication.entity';
import { StudioPublication } from '../dashboard-studio/entities/studio-publication.entity';
import { ArtifactFile } from '../artifacts/artifact.entity';
import { AiArtifact } from '../ai-artifacts/ai-artifact.entity';
import { AiArtifactLink } from '../ai-artifacts/ai-artifact-link.entity';
import { UserMapping } from '../user/entities/user-mapping.entity';
import { User } from '../user/entities/user.entity';
import { EnterpriseMembership } from './entities/enterprise-membership.entity';
import { mayPublish } from './role-capabilities';
import { lockStaffWrite } from './staff-write-lock';

/** `grade`: the person may no longer publish. `account`: the account is switched off. */
export type LinkLoss = 'grade' | 'account';
export type LinkKind = 'dashboard' | 'publication' | 'studio_publication' | 'file' | 'ai_artifact';

/** A public link as an administrator sees it: its title and expiry, never an address, key or id. */
export interface OwnerLink {
  kind: LinkKind;
  title: string;
  expiresAt: string | null;
}

interface Candidate {
  key: string | number;
  title: string;
  expiresAt: Date | string | null;
  /** A visitor can open it now: live, not expired, on a dashboard that is in use and not governed. */
  open: boolean;
  /** The person whose right to publish keeps it open: a colleague may have published on the dashboard. */
  publisherId: number;
  /** The session number of the owner when the link was made. It opens only while the account has it. */
  epoch?: number;
  /** The version that was read, where another person may write a new link over this one meanwhile. */
  version?: number;
}

interface LinkRule {
  kind: LinkKind;
  /** The losses that have to write. A link with an epoch ends with the account by itself. */
  closedBy: readonly LinkLoss[];
  /** Every link of the owner that the loss takes and that is not closed yet, whatever its dashboard's state. */
  candidates(
    manager: EntityManager,
    ownerId: number,
    loss: LinkLoss,
    now: number,
  ): Promise<Candidate[]>;
  close(manager: EntityManager, links: Candidate[]): Promise<void>;
}

const BATCH = 500;
const batches = <K>(keys: K[]): K[][] => {
  const parts: K[][] = [];
  for (let at = 0; at < keys.length; at += BATCH) parts.push(keys.slice(at, at + BATCH));
  return parts;
};
const keyBatches = (links: Candidate[]) => batches(links.map(link => link.key));
const ahead = (value: Date | string | null, now: number) =>
  !!value && new Date(value).getTime() > now;
const visible = (dashboard: Dashboard | undefined) =>
  !!dashboard && dashboard.delYn !== 'Y' && dashboard.assetActive !== false && !dashboard.governed;

async function ownedDashboardIds(manager: EntityManager, ownerId: number) {
  const mappings = await manager.find(UserMapping, {
    where: { userInfoId: ownerId },
    select: { dashboardId: true },
  });
  return mappings.map(mapping => mapping.dashboardId);
}

async function dashboardsById(manager: EntityManager, ids: number[]) {
  const found = new Map<number, Dashboard>();
  for (const part of batches([...new Set(ids)])) {
    const rows = await manager.find(Dashboard, {
      where: { id: In(part) },
      select: {
        id: true,
        title: true,
        shareId: true,
        delYn: true,
        assetActive: true,
        governed: true,
      },
    });
    for (const row of rows) found.set(row.id, row);
  }
  return found;
}

/** Publications of the owner: their own, and for an account switch-off every one on a dashboard they own. */
async function publicationRows(
  manager: EntityManager,
  ownerId: number,
  loss: LinkLoss,
): Promise<DashboardPublication[]> {
  const rows = await manager.find(DashboardPublication, {
    where: { active: true, publisherId: ownerId },
    select: { dashboardId: true, publisherId: true, expiresAt: true, version: true },
  });
  for (const part of batches(await ownedDashboardIds(manager, ownerId)))
    rows.push(
      ...(await manager.find(DashboardPublication, {
        where: {
          active: true,
          dashboardId: In(part),
          // A colleague's own publication keeps its link when only the grade goes.
          ...(loss === 'account' ? {} : { publisherId: IsNull() }),
        },
        select: { dashboardId: true, publisherId: true, expiresAt: true, version: true },
      })),
    );
  return [...new Map(rows.map(row => [row.dashboardId, row])).values()];
}

const dashboardShares: LinkRule = {
  kind: 'dashboard',
  closedBy: ['grade', 'account'],
  async candidates(manager, ownerId, _loss, now) {
    const dashboards = await dashboardsById(manager, await ownedDashboardIds(manager, ownerId));
    const withShare = [...dashboards.values()].filter(dashboard => dashboard.shareId);
    const byShare = new Map(withShare.map(dashboard => [dashboard.shareId, dashboard]));
    const shares: DashboardShare[] = [];
    for (const part of batches(withShare.map(dashboard => dashboard.shareId)))
      shares.push(
        ...(await manager.find(DashboardShare, { where: { id: In(part), shareYn: 'Y' } })),
      );
    return shares.map(share => {
      const dashboard = byShare.get(share.id);
      return {
        key: share.id,
        title: dashboard?.title ?? '',
        expiresAt: share.endDate,
        open: visible(dashboard) && ahead(share.endDate, now),
        publisherId: ownerId,
      };
    });
  },
  async close(manager, links) {
    for (const part of keyBatches(links))
      await manager.update(
        DashboardShare,
        { id: In(part) },
        { shareYn: 'N', shareToken: '', endDate: null, reuseVersion: () => 'reuseVersion + 1' },
      );
  },
};

const publications: LinkRule = {
  kind: 'publication',
  closedBy: ['grade', 'account'],
  async candidates(manager, ownerId, loss, now) {
    const rows = await publicationRows(manager, ownerId, loss);
    const dashboards = await dashboardsById(
      manager,
      rows.map(row => row.dashboardId),
    );
    return rows.map(row => {
      const dashboard = dashboards.get(row.dashboardId);
      return {
        key: row.dashboardId,
        title: dashboard?.title ?? '',
        expiresAt: row.expiresAt,
        open: visible(dashboard) && ahead(row.expiresAt, now),
        publisherId: row.publisherId ?? ownerId,
        version: row.version,
      };
    });
  },
  async close(manager, links) {
    for (const { key, version } of links)
      await manager.update(
        DashboardPublication,
        { dashboardId: Number(key), version, active: true },
        { active: false, version: version + 1 },
      );
  },
};

const studioPublications: LinkRule = {
  kind: 'studio_publication',
  closedBy: ['grade', 'account'],
  async candidates(manager, ownerId, loss, now) {
    const select = {
      token: true,
      dashboardId: true,
      actorId: true,
      expiresAt: true,
      revokedAt: true,
    } as const;
    const rows = await manager.find(StudioPublication, {
      where: { visibility: 'link', actorId: ownerId },
      select,
    });
    if (loss === 'account')
      for (const part of batches(await ownedDashboardIds(manager, ownerId)))
        rows.push(
          ...(await manager.find(StudioPublication, {
            where: { visibility: 'link', dashboardId: In(part) },
            select,
          })),
        );
    // A revoked link keeps its row; an empty revokedAt, written by older code, is still open.
    const open = [...new Map(rows.map(row => [row.token, row])).values()].filter(
      row => !row.revokedAt,
    );
    const dashboards = await dashboardsById(
      manager,
      open.map(row => row.dashboardId),
    );
    return open.map(row => {
      const dashboard = dashboards.get(row.dashboardId);
      return {
        key: row.token,
        title: dashboard?.title ?? '',
        expiresAt: row.expiresAt,
        open: visible(dashboard) && (!row.expiresAt || ahead(row.expiresAt, now)),
        publisherId: row.actorId,
      };
    });
  },
  async close(manager, links) {
    const revokedAt = new Date().toISOString();
    for (const part of keyBatches(links))
      await manager.update(StudioPublication, { token: In(part) }, { revokedAt });
  },
};

const artifactFiles: LinkRule = {
  kind: 'file',
  closedBy: ['grade'],
  async candidates(manager, ownerId, _loss, now) {
    const files = await manager.find(ArtifactFile, {
      where: { ownerId, shareHash: Not(IsNull()) },
      select: {
        id: true,
        title: true,
        shareExpiresAt: true,
        shareAuthVersion: true,
        deletedAt: true,
      },
    });
    return files.map(file => ({
      key: file.id,
      title: file.title,
      expiresAt: file.shareExpiresAt,
      open: !file.deletedAt && (!file.shareExpiresAt || ahead(file.shareExpiresAt, now)),
      publisherId: ownerId,
      epoch: file.shareAuthVersion,
    }));
  },
  async close(manager, links) {
    for (const part of keyBatches(links))
      await manager.update(
        ArtifactFile,
        { id: In(part) },
        { shareHash: null, shareExpiresAt: null },
      );
  },
};

const aiArtifactLinks: LinkRule = {
  kind: 'ai_artifact',
  closedBy: ['grade'],
  async candidates(manager, ownerId, _loss, now) {
    const artifacts = await manager.find(AiArtifact, {
      where: { ownerId },
      select: { id: true, title: true, deletedAt: true },
    });
    const byId = new Map(artifacts.map(artifact => [artifact.id, artifact]));
    const links: AiArtifactLink[] = [];
    for (const part of batches([...byId.keys()]))
      links.push(
        ...(await manager.find(AiArtifactLink, {
          where: { artifactId: In(part) },
          select: { artifactId: true, title: true, expiresAt: true, ownerAuthVersion: true },
        })),
      );
    return links.map(link => {
      const artifact = byId.get(link.artifactId);
      return {
        key: link.artifactId,
        title: link.title ?? artifact?.title ?? '',
        expiresAt: link.expiresAt,
        open: !artifact?.deletedAt && (!link.expiresAt || ahead(link.expiresAt, now)),
        publisherId: ownerId,
        epoch: link.ownerAuthVersion,
      };
    });
  },
  async close(manager, links) {
    for (const part of keyBatches(links))
      await manager.delete(AiArtifactLink, { artifactId: In(part) });
  },
};

/** One entry per kind of public link: how it is found, and how and when it is closed. */
const OWNER_LINKS: readonly LinkRule[] = [
  dashboardShares,
  publications,
  studioPublications,
  artifactFiles,
  aiArtifactLinks,
];

/**
 * Locks what a publication depends on: the accounts of its publisher and of the dashboard owner, then
 * the dashboard. A change of either account comes first and is seen here, or waits and closes the link.
 */
export async function lockPublicationWrite(
  manager: EntityManager,
  dashboardId: number,
  publisherId: number,
): Promise<Dashboard> {
  // Read without a lock. If the dashboard changes hands meanwhile, a grant of the earlier owner no
  // longer counts, so the check of the right that follows refuses anybody but the new owner.
  const mapping = await manager.findOne(UserMapping, { where: { dashboardId } });
  await lockStaffWrite(manager, mapping ? [publisherId, mapping.userInfoId] : [publisherId]);
  return lockDashboardWrite(manager, dashboardId);
}

/**
 * Closes the public links of the owner that the loss takes. Writes link rows only and takes no dashboard
 * lock, so it reaches trashed, governed and expired rows too. Callers lock the account first.
 */
export async function closeOwnerLinks(
  manager: EntityManager,
  ownerId: number,
  loss: LinkLoss,
): Promise<void> {
  const now = Date.now();
  for (const rule of OWNER_LINKS) {
    if (!rule.closedBy.includes(loss)) continue;
    const links = await rule.candidates(manager, ownerId, loss, now);
    if (links.length) await rule.close(manager, links);
  }
}

/** The people of the list whose account is on and whose grade may publish. */
async function publishersAmong(manager: EntityManager, ids: number[]): Promise<Set<number>> {
  const found = new Set<number>();
  for (const part of batches([...new Set(ids)])) {
    const users = await manager.find(User, {
      where: { id: In(part) },
      select: { id: true, active: true },
    });
    const memberships = new Map(
      (await manager.find(EnterpriseMembership, { where: { userId: In(part) } })).map(row => [
        row.userId,
        row,
      ]),
    );
    for (const user of users)
      if (user.active !== false && mayPublish(memberships.get(user.id))) found.add(user.id);
  }
  return found;
}

/**
 * The links that the loss would close and that a visitor can open now. An account that is switched off
 * has none. One that may not publish has only what a colleague published on its dashboards.
 */
export async function openOwnerLinks(
  manager: EntityManager,
  ownerId: number,
  loss: LinkLoss,
): Promise<OwnerLink[]> {
  const user = await manager.findOne(User, {
    where: { id: ownerId },
    select: { id: true, active: true, authVersion: true },
  });
  if (!user || user.active === false) return [];
  const now = Date.now();
  const live: Array<Candidate & { kind: LinkKind }> = [];
  for (const { kind, candidates } of OWNER_LINKS)
    for (const link of await candidates(manager, ownerId, loss, now))
      if (link.open && (link.epoch === undefined || link.epoch === user.authVersion))
        live.push({ ...link, kind });
  const publishers = await publishersAmong(
    manager,
    live.map(link => link.publisherId),
  );
  return live
    .filter(link => publishers.has(link.publisherId))
    .map(({ kind, title, expiresAt }) => ({
      kind,
      title,
      expiresAt: expiresAt ? new Date(expiresAt).toISOString() : null,
    }));
}
