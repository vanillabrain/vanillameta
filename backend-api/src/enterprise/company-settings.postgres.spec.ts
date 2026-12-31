import { randomBytes } from 'crypto';
import { DataSource } from 'typeorm';
import { User } from '../user/entities/user.entity';
import { EnterpriseService } from './enterprise.service';
import { COMPANY_SETTINGS_ID, CompanySettings } from './entities/company-settings.entity';
import { EnterpriseAuditEvent } from './entities/enterprise-audit-event.entity';
import { EnterpriseMembership } from './entities/enterprise-membership.entity';
import { EnterpriseOrganization } from './entities/enterprise-organization.entity';

// Opt-in against a throwaway PostgreSQL, same switches as migrate-prod.postgres.spec.ts.
const suite = process.env.VM_MIGRATE_PROD_POSTGRES_PORT ? describe : describe.skip;

suite('company settings on PostgreSQL', () => {
  jest.setTimeout(60000);
  const schema = 'vm_company_settings_' + randomBytes(8).toString('hex');
  const connection = {
    type: 'postgres' as const,
    host: process.env.VM_MIGRATE_PROD_POSTGRES_HOST || '127.0.0.1',
    port: Number(process.env.VM_MIGRATE_PROD_POSTGRES_PORT),
    username: process.env.VM_MIGRATE_PROD_POSTGRES_USER || 'postgres',
    password: process.env.VM_MIGRATE_PROD_POSTGRES_PASSWORD,
    database: process.env.VM_MIGRATE_PROD_POSTGRES_DB || 'postgres',
  };
  const previous = process.env.BOOTSTRAP_ADMIN_USER_ID;
  const adminIds: number[] = [];
  let admins: DataSource, db: DataSource;

  beforeAll(async () => {
    process.env.BOOTSTRAP_ADMIN_USER_ID = 'admin-1';
    admins = await new DataSource(connection).initialize();
    await admins.query(`CREATE SCHEMA "${schema}"`);
    db = await new DataSource({
      ...connection,
      schema,
      synchronize: true,
      entities: [
        User,
        EnterpriseOrganization,
        EnterpriseMembership,
        EnterpriseAuditEvent,
        CompanySettings,
      ],
    }).initialize();
    const organization = await db.getRepository(EnterpriseOrganization).save({ name: '회사' });
    for (const name of ['admin-1', 'admin-2']) {
      const user = await db
        .getRepository(User)
        .save({ userId: name, email: `${name}@example.invalid`, password: 'hash' });
      await db
        .getRepository(EnterpriseMembership)
        .insert({ userId: user.id, organizationId: organization.id, role: 'admin', team: '' });
      adminIds.push(user.id);
    }
  });
  afterAll(async () => {
    if (previous === undefined) delete process.env.BOOTSTRAP_ADMIN_USER_ID;
    else process.env.BOOTSTRAP_ADMIN_USER_ID = previous;
    await db?.destroy();
    await admins?.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await admins?.destroy();
  });

  it('keeps one of two admins whose saves have both read the same settings', async () => {
    const service = new EnterpriseService(db);
    const [first, second] = adminIds;
    const { version } = await service.saveSettings(first, {
      timeZone: 'UTC',
      mcpReportedNumbers: false,
      expectedVersion: 1,
    });
    const holder = db.createQueryRunner();
    await holder.startTransaction();
    await holder.manager.findOneOrFail(CompanySettings, {
      where: { id: COMPANY_SETTINGS_ID },
      lock: { mode: 'pessimistic_write' },
    });
    const saves = Promise.allSettled([
      service.saveSettings(first, {
        timeZone: 'Asia/Seoul',
        mcpReportedNumbers: false,
        expectedVersion: version,
      }),
      service.saveSettings(second, {
        timeZone: 'UTC',
        mcpReportedNumbers: true,
        expectedVersion: version,
      }),
    ]);
    await new Promise(resolve => setTimeout(resolve, 500));
    await holder.commitTransaction();
    await holder.release();

    const results = await saves;
    expect(results.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
    const kept = results.find(
      ({ status }) => status === 'fulfilled',
    ) as PromiseFulfilledResult<any>;
    expect(await service.settings(first)).toEqual(kept.value);
  });
});
