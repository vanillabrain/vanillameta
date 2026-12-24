import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DataSource } from 'typeorm';
import { BatchJob } from '../batch/entities/batch-job.entity';
import { Component } from '../component/entities/component.entity';
import { DashboardShare } from '../dashboard/entities/dashboard_share.entity';
import { Dashboard } from '../dashboard/entities/dashboard.entity';
import { DashboardWidget } from '../dashboard/dashboard-widget/entities/dashboard-widget.entity';
import { Database } from '../database/entities/database.entity';
import { Dataset } from '../dataset/entities/dataset.entity';
import { SampleService } from '../sample/sample.service';
import { hashPassword } from '../utils/password.util';
import { Widget } from '../widget/entities/widget.entity';
import { UserMapping } from './entities/user-mapping.entity';
import { User } from './entities/user.entity';
import { UserService } from './user.service';

describe('the sign-up sample when an account is deleted', () => {
  const previous = { ...process.env };
  let root: string;
  let db: DataSource;
  let service: UserService;
  let leaving: number;
  let staying: number;
  const count = (entity: any) => db.getRepository(entity).count();
  const files = () => fs.readdirSync(root).length;
  const remove = () => service.deleteUser('leaving', 'Secret!123');

  beforeEach(async () => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vm-sample-')));
    Object.assign(process.env, {
      FILE_UPLOAD_DIR: root,
      CONFIG_SECRET_KEY: 'synthetic',
      BOOTSTRAP_ADMIN_USER_ID: 'somebody',
    });
    db = await new DataSource({
      type: 'sqlite',
      database: ':memory:',
      entities: [__dirname + '/../**/*.entity.ts', __dirname + '/../**/*.entities.ts'],
      synchronize: true,
    }).initialize();
    for (const type of ['BOARD_NUMERIC', 'CHART_BAR'])
      await db
        .getRepository(Component)
        .insert({ type, title: type, description: type, category: 'x', option: '{}' } as never);
    const sample = new SampleService(
      ...([
        Database,
        Dataset,
        Widget,
        Component,
        Dashboard,
        DashboardShare,
        DashboardWidget,
        UserMapping,
      ].map(entity => db.getRepository(entity as never)) as ConstructorParameters<
        typeof SampleService
      >),
    );
    const signUp = async (userId: string) => {
      const { id } = await db.getRepository(User).save({
        userId,
        email: `${userId}@example.com`,
        password: hashPassword('Secret!123'),
      });
      await sample.provisionForUser(id);
      return id;
    };
    leaving = await signUp('leaving');
    staying = await signUp('staying');
    service = new UserService(db.getRepository(User), {} as never, {} as never);
  });
  afterEach(async () => {
    await db.destroy();
    process.env = { ...previous };
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('lets a person who was never added to the organization delete the account at once', async () => {
    expect(await count(Dashboard)).toBe(2);
    expect(files()).toBe(2);
    expect(await service.deletionBlockers(leaving)).toEqual({
      inOrganization: false,
      needsOrganization: true,
      holdings: {},
    });

    expect(await remove()).toBe('success');

    for (const entity of [User, Database, Dataset, Dashboard, DashboardShare, UserMapping])
      expect([entity.name, await count(entity)]).toEqual([entity.name, 1]);
    expect([await count(Widget), await count(DashboardWidget)]).toEqual([2, 2]);
    expect(files()).toBe(1);
    expect(await db.getRepository(Database).findOneByOrFail({})).toMatchObject({
      ownerId: staying,
    });
  });

  it('also when a batch job of the person ran on it', async () => {
    const { id } = await db.getRepository(Database).findOneByOrFail({ ownerId: leaving });
    const dataset = await db.getRepository(Dataset).findOneByOrFail({ databaseId: id });
    await db.getRepository(BatchJob).insert({
      name: 'job',
      type: 'data_import',
      datasetId: dataset.id,
      createdBy: 'leaving',
    } as never);
    expect((await service.deletionBlockers(leaving)).holdings).toEqual({});
    expect(await remove()).toBe('success');
    expect([await count(BatchJob), await count(Dataset)]).toEqual([0, 1]);
  });

  it('also when the dashboard is already gone', async () => {
    const mapping = await db.getRepository(UserMapping).findOneByOrFail({ userInfoId: leaving });
    await db.getRepository(DashboardWidget).delete({ dashboardId: mapping.dashboardId });
    await db.getRepository(UserMapping).delete(mapping.id);
    await db.getRepository(Dashboard).delete(mapping.dashboardId);
    expect(await remove()).toBe('success');
    expect(await count(Database)).toBe(1);
  });

  it.each<[string, () => Promise<unknown>]>([
    [
      'renamed',
      async () => {
        const { dashboardId } = await db
          .getRepository(UserMapping)
          .findOneByOrFail({ userInfoId: leaving });
        return db.getRepository(Dashboard).update(dashboardId, { title: '내 대시보드' });
      },
    ],
    [
      'shared by link',
      async () => {
        const { dashboardId } = await db
          .getRepository(UserMapping)
          .findOneByOrFail({ userInfoId: leaving });
        const { shareId } = await db.getRepository(Dashboard).findOneByOrFail({ id: dashboardId });
        return db.getRepository(DashboardShare).update(shareId, { shareYn: 'Y' } as never);
      },
    ],
    [
      'built on',
      async () => {
        const { id } = await db.getRepository(Database).findOneByOrFail({ ownerId: leaving });
        return db
          .getRepository(Dataset)
          .insert({ title: '내 데이터셋', databaseId: id, query: 'x' });
      },
    ],
  ])('keeps a sample that was %s for the person to clear', async (_, change) => {
    await change();
    expect((await service.deletionBlockers(leaving)).holdings).toEqual({
      dashboards: 1,
      sources: 1,
    });
    await expect(remove()).rejects.toMatchObject({ status: 409 });
    expect([await count(User), await count(Dashboard), files()]).toEqual([2, 2, 2]);
  });
});
