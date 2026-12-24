import { ConflictException } from '@nestjs/common';
import { EntityManager, Not } from 'typeorm';
import { CommerceSource } from '../commerce/entities/commerce-source.entity';
import { StudioPublication } from '../dashboard-studio/entities/studio-publication.entity';
import { DashboardPublication } from '../dashboard/entities/dashboard-publication.entity';
import { Dashboard } from '../dashboard/entities/dashboard.entity';
import { Database } from '../database/entities/database.entity';
import { PrivateReport } from '../reports/report.entity';
import { ACCOUNT_SAMPLE_ENTITIES, AccountSample } from './account-sample';
import { UserMapping } from './entities/user-mapping.entity';

type Count = (manager: EntityManager, userId: number) => Promise<number>;

/**
 * What an account may not leave behind: other people open it, and nobody could manage it afterwards. The
 * person removes or hands over each one first, so deleting an account never deletes shared work by surprise.
 */
const HOLDINGS: Record<string, { label: string; count: Count }> = {
  dashboards: {
    label: '대시보드',
    // A mapping without its dashboard, or to one already in the trash, is nothing the person can act on.
    count: (manager, userId) =>
      manager
        .createQueryBuilder(UserMapping, 'mapping')
        .innerJoin(Dashboard, 'dashboard', 'dashboard.id = mapping.dashboardId')
        .where('mapping.userInfoId = :userId', { userId })
        .andWhere('dashboard.delYn <> :trashed', { trashed: 'Y' })
        .getCount(),
  },
  sources: {
    label: '데이터 소스',
    count: (manager, ownerId) => manager.countBy(Database, { ownerId }),
  },
  commerceSources: {
    label: '매출·환불 자료',
    // An empty one never got its files. No screen lists it, so it goes with the account.
    count: (manager, ownerId) => manager.countBy(CommerceSource, { ownerId, status: Not('empty') }),
  },
  reports: {
    label: '보고서',
    count: (manager, ownerId) => manager.countBy(PrivateReport, { ownerId }),
  },
  publicLinks: {
    label: '공개 링크',
    count: async (manager, userId) => {
      const now = new Date().toISOString();
      // A link to a dashboard that is gone opens nothing, and nobody can revoke it.
      const live = 'dashboard.id = link.dashboardId AND dashboard.delYn <> :trashed';
      const dashboards = await manager
        .createQueryBuilder(DashboardPublication, 'link')
        .innerJoin(Dashboard, 'dashboard', live, { trashed: 'Y' })
        .where('link.publisherId = :userId', { userId })
        .andWhere('link.active = :active AND link.expiresAt > :now', { active: true, now })
        .getCount();
      const studio = await manager
        .createQueryBuilder(StudioPublication, 'link')
        .innerJoin(Dashboard, 'dashboard', live, { trashed: 'Y' })
        .where('link.actorId = :userId', { userId })
        .andWhere('(link.revokedAt IS NULL OR link.revokedAt = :empty)', { empty: '' })
        .andWhere('(link.expiresAt IS NULL OR link.expiresAt > :now)', { now })
        .getCount();
      return dashboards + studio;
    },
  },
};

export const ACCOUNT_HOLDING_ENTITIES = [
  UserMapping,
  Dashboard,
  Database,
  CommerceSource,
  PrivateReport,
  DashboardPublication,
  StudioPublication,
  ...ACCOUNT_SAMPLE_ENTITIES,
];

/** `sample` goes with the account, so it is not counted. */
export async function countHoldings(
  manager: EntityManager,
  userId: number,
  sample: AccountSample | null,
) {
  const inSample: Record<string, number> = {
    sources: sample ? 1 : 0,
    dashboards: sample?.dashboard?.delYn === 'N' ? 1 : 0,
  };
  const holdings: Record<string, number> = {};
  for (const [name, { count }] of Object.entries(HOLDINGS)) {
    const found = (await count(manager, userId)) - (inSample[name] ?? 0);
    if (found) holdings[name] = found;
  }
  return holdings;
}

/**
 * Runs with the user row locked. Creating a dashboard, source or report takes that lock first, so none
 * appears after the count. The sample installers and a new sales project do not take it, but an import
 * does before it stores files for a project.
 */
export async function assertNoHoldings(
  manager: EntityManager,
  userId: number,
  sample: AccountSample | null,
) {
  const holdings = await countHoldings(manager, userId, sample);
  const left = Object.entries(holdings).map(
    ([name, found]) => `${HOLDINGS[name].label} ${found}개`,
  );
  if (left.length)
    throw new ConflictException({
      code: 'ACCOUNT_HAS_HOLDINGS',
      message: `아직 남아 있는 자료가 있어 계정을 삭제할 수 없습니다: ${left.join(', ')}`,
      holdings,
    });
}
