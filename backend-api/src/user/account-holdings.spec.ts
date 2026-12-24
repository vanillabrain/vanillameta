import { DataSource } from 'typeorm';
import { AnalyticsEvent } from '../analytics/entities/analytics-event.entity';
import { BackgroundJob } from '../background-job/entities/background-job.entity';
import { JobResult } from '../background-job/entities/job-result.entity';
import { BatchChunk } from '../batch/entities/batch-chunk.entity';
import { BatchJob } from '../batch/entities/batch-job.entity';
import { ConditionReport, ConditionReportOccurrence } from '../bi/condition-report.entity';
import { ExportJob, ExportPart } from '../bi/entities/export-job.entity';
import { CommerceSource } from '../commerce/entities/commerce-source.entity';
import { StudioPublication } from '../dashboard-studio/entities/studio-publication.entity';
import { DashboardPublication } from '../dashboard/entities/dashboard-publication.entity';
import { Dashboard } from '../dashboard/entities/dashboard.entity';
import { Database } from '../database/entities/database.entity';
import { DocumentSummary } from '../documents/document-summary.entity';
import {
  DocumentAuthorization,
  DocumentChunk,
  DocumentConnection,
  DocumentRefresh,
  DocumentVersion,
} from '../documents/document.entity';
import { EnterpriseMembership } from '../enterprise/entities/enterprise-membership.entity';
import { EnterpriseOrganization } from '../enterprise/entities/enterprise-organization.entity';
import { PrivateReport } from '../reports/report.entity';
import { hashPassword } from '../utils/password.util';
import { UserMapping } from './entities/user-mapping.entity';
import { User } from './entities/user.entity';
import { UserService } from './user.service';

const LATER = new Date(Date.now() + 86_400_000);
const EARLIER = new Date(Date.now() - 86_400_000);

describe('what an account leaves behind', () => {
  let db: DataSource;
  let service: UserService;
  let leaving: number;
  let staying: number;

  /** The columns a test does not care about get a value that fits. */
  const add = async <T>(entity: new () => T, values: object) => {
    const row: Record<string, unknown> = {};
    for (const column of db.getMetadata(entity).columns) {
      if (column.isGenerated || column.isNullable || column.default !== undefined) continue;
      const type = String(column.type);
      row[column.propertyName] =
        column.type === Boolean || type === 'boolean'
          ? false
          : column.type === Number || /int|decimal/.test(type)
          ? 1
          : column.type === Date || /date|time/.test(type)
          ? new Date()
          : 'x';
    }
    const { identifiers } = await db
      .getRepository(entity as never)
      .insert({ ...row, ...values } as never);
    return identifiers[0] as Record<string, any>;
  };
  const board = async (delYn = 'N') => (await add(Dashboard, { delYn })).id as number;
  const link = async (values: object) =>
    add(DashboardPublication, {
      dashboardId: await board(),
      publisherId: leaving,
      uuid: 'u',
      active: true,
      expiresAt: LATER.toISOString(),
      ...values,
    });
  const studioLink = async (values: object) =>
    add(StudioPublication, {
      token: 't',
      actorId: leaving,
      dashboardId: await board(),
      ...values,
    });
  const remove = () => service.deleteUser('leaving', 'Secret!123');
  const refusal = async () => {
    const error = await remove().then(
      () => null,
      cause => cause,
    );
    expect(await db.getRepository(User).countBy({ id: leaving })).toBe(1);
    return error?.getStatus() === 409 ? error.getResponse() : error;
  };

  beforeEach(async () => {
    db = await new DataSource({
      type: 'sqlite',
      database: ':memory:',
      entities: [__dirname + '/../**/*.entity.ts', __dirname + '/../**/*.entities.ts'],
      synchronize: true,
    }).initialize();
    const user = async (userId: string) =>
      (
        await db.getRepository(User).save({
          userId,
          email: `${userId}@example.com`,
          password: hashPassword('Secret!123'),
        })
      ).id;
    leaving = await user('leaving');
    staying = await user('staying');
    service = new UserService(db.getRepository(User), {} as never, {} as never);
  });
  afterEach(async () => {
    await db.destroy();
  });

  it.each([
    ['dashboards', '대시보드 1개'],
    ['sources', '데이터 소스 1개'],
    ['commerceSources', '매출·환불 자료 1개'],
    ['reports', '보고서 1개'],
    ['publicLinks', '공개 링크 1개'],
  ])('refuses while the person has %s and says so', async (name, text) => {
    if (name === 'dashboards') {
      const { id } = await add(Dashboard, { delYn: 'N' });
      await add(UserMapping, { dashboardId: id, userInfoId: leaving });
    }
    if (name === 'sources') await add(Database, { ownerId: leaving });
    if (name === 'commerceSources')
      await add(CommerceSource, { ownerId: leaving, status: 'ready' });
    if (name === 'reports') await add(PrivateReport, { ownerId: leaving });
    if (name === 'publicLinks') await studioLink({});

    const body = await refusal();

    expect(body).toMatchObject({ code: 'ACCOUNT_HAS_HOLDINGS', holdings: { [name]: 1 } });
    expect(Object.keys(body.holdings)).toEqual([name]);
    expect(body.message).toContain(text);
  });

  it('tells beforehand what would stop the deletion', async () => {
    expect(await service.deletionBlockers(leaving)).toEqual({
      inOrganization: false,
      needsOrganization: false,
      holdings: {},
    });
    await add(Database, { ownerId: leaving });
    await add(PrivateReport, { ownerId: staying });
    await add(EnterpriseMembership, { userId: leaving, organizationId: 1, role: 'editor' });
    expect(await service.deletionBlockers(leaving)).toEqual({
      inOrganization: true,
      needsOrganization: false,
      holdings: { sources: 1 },
    });
  });

  it('counts everything that is left at once', async () => {
    await add(Database, { ownerId: leaving });
    await add(Database, { ownerId: leaving });
    await add(PrivateReport, { ownerId: leaving });
    await link({});
    await studioLink({ expiresAt: LATER.toISOString() });
    expect((await refusal()).holdings).toEqual({ sources: 2, reports: 1, publicLinks: 2 });
  });

  it('is not stopped by what other people have, nor by what is already gone', async () => {
    const other = await add(Dashboard, { delYn: 'N' });
    await add(UserMapping, { dashboardId: other.id, userInfoId: staying });
    await add(Database, { ownerId: staying });
    await add(PrivateReport, { ownerId: staying });
    const trashed = await add(Dashboard, { delYn: 'Y' });
    await add(UserMapping, { dashboardId: trashed.id, userInfoId: leaving });
    await add(UserMapping, { dashboardId: 999, userInfoId: leaving });
    await add(CommerceSource, { ownerId: leaving, status: 'empty' });
    await link({ active: false });
    await link({ uuid: 'v', expiresAt: EARLIER.toISOString() });
    await studioLink({ revokedAt: EARLIER.toISOString() });
    await studioLink({ token: 't2', expiresAt: EARLIER.toISOString() });
    await studioLink({ token: 't3', dashboardId: 999 });
    await link({ uuid: 'w', dashboardId: await board('Y') });

    expect(await remove()).toBe('success');

    expect(await db.getRepository(UserMapping).find()).toMatchObject([{ userInfoId: staying }]);
    expect(await db.getRepository(Database).count()).toBe(1);
    expect(await db.getRepository(CommerceSource).count()).toBe(0);
    expect(await db.getRepository(PrivateReport).count()).toBe(1);
  });

  it('says nothing about what is left to someone without the password', async () => {
    await add(Database, { ownerId: leaving });
    expect(await service.deleteUser('leaving', 'wrong')).toBe('Unauthorized');
  });

  it('removes connected documents, jobs, exports, alerts and activity with everything below them', async () => {
    const { id: organizationId } = await add(EnterpriseOrganization, {});
    for (const [name, ownerId] of [
      ['leaving', leaving],
      ['staying', staying],
    ] as const) {
      const document = { id: name, ownerId, organizationId, fileId: name };
      await add(DocumentConnection, { ...document, credentials: 'secret' });
      const documentId = name;
      await add(DocumentVersion, { documentId });
      await add(DocumentChunk, { documentId });
      await add(DocumentRefresh, { documentId });
      await add(DocumentSummary, { documentId, ownerId });
      await add(DocumentAuthorization, { id: name, documentId, ownerId, organizationId });
      const job = await add(BackgroundJob, { userId: name });
      await add(JobResult, { backgroundJobId: job.id });
      await add(AnalyticsEvent, { userId: name });
      const batch = await add(BatchJob, { createdBy: name });
      await add(BatchChunk, { batchJobId: batch.id });
      const file = await add(ExportJob, { ownerId, requestId: name });
      await add(ExportPart, { jobId: file.id });
      await add(ConditionReport, { id: name, actorId: ownerId });
      await add(ConditionReportOccurrence, { id: name, reportId: name });
    }

    expect(await remove()).toBe('success');

    const count = (entity: new () => object) => db.getRepository(entity).count();
    for (const entity of [
      DocumentConnection,
      DocumentVersion,
      DocumentChunk,
      DocumentRefresh,
      DocumentSummary,
      DocumentAuthorization,
      AnalyticsEvent,
      BatchJob,
      BatchChunk,
      BackgroundJob,
      JobResult,
      ExportJob,
      ExportPart,
      ConditionReport,
      ConditionReportOccurrence,
    ])
      expect([entity.name, await count(entity)]).toEqual([entity.name, 1]);
    expect(await db.getRepository(DocumentConnection).find()).toMatchObject([{ id: 'staying' }]);
    expect(await db.getRepository(BackgroundJob).find()).toMatchObject([{ userId: 'staying' }]);
  });
});
