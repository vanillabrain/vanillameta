import { DataSource } from 'typeorm';
import { User } from '../user/entities/user.entity';
import { companyTimeZone, externalAiMayReadReportedNumbers } from './company-time';
import { EnterpriseService } from './enterprise.service';
import { CompanySettings } from './entities/company-settings.entity';
import { EnterpriseAuditEvent } from './entities/enterprise-audit-event.entity';
import { EnterpriseMembership } from './entities/enterprise-membership.entity';
import { EnterpriseOrganization } from './entities/enterprise-organization.entity';

describe('company settings', () => {
  let db: DataSource;
  let service: EnterpriseService;
  const previous = process.env.BOOTSTRAP_ADMIN_USER_ID;
  const save = (actor: number, change: object) =>
    service.saveSettings(actor, {
      timeZone: null,
      mcpReportedNumbers: false,
      expectedVersion: 1,
      ...change,
    });

  beforeEach(async () => {
    process.env.BOOTSTRAP_ADMIN_USER_ID = 'admin-1';
    db = await new DataSource({
      type: 'sqlite',
      database: ':memory:',
      synchronize: true,
      entities: [
        User,
        EnterpriseOrganization,
        EnterpriseMembership,
        EnterpriseAuditEvent,
        CompanySettings,
      ],
    }).initialize();
    service = new EnterpriseService(db);
    await db.getRepository(EnterpriseOrganization).insert({ id: 7, name: '회사' });
    for (const [id, role] of [
      [1, 'admin'],
      [2, 'admin'],
      [3, 'editor'],
    ] as const) {
      await db.getRepository(User).insert({
        id,
        userId: `${role}-${id}`,
        email: `${id}@example.invalid`,
        password: 'hash',
      });
      await db
        .getRepository(EnterpriseMembership)
        .insert({ userId: id, organizationId: 7, role, team: '' });
    }
  });
  afterEach(async () => {
    if (previous === undefined) delete process.env.BOOTSTRAP_ADMIN_USER_ID;
    else process.env.BOOTSTRAP_ADMIN_USER_ID = previous;
    await db.destroy();
  });

  it('starts without a time zone and with the external AI shut out', async () => {
    expect(await service.settings(1)).toEqual({
      timeZone: null,
      mcpReportedNumbers: false,
      version: 1,
    });
    expect(await companyTimeZone(db.manager)).toEqual({ timeZone: 'UTC', set: false });
  });

  it('keeps what an admin saves, and tells UTC that was chosen from UTC that stands in', async () => {
    await save(1, { timeZone: 'Asia/Seoul', mcpReportedNumbers: true });
    expect(await service.settings(2)).toEqual({
      timeZone: 'Asia/Seoul',
      mcpReportedNumbers: true,
      version: 2,
    });
    expect(await companyTimeZone(db.manager)).toEqual({ timeZone: 'Asia/Seoul', set: true });

    await save(2, { timeZone: 'UTC', expectedVersion: 2 });
    expect(await companyTimeZone(db.manager)).toEqual({ timeZone: 'UTC', set: true });

    await save(2, { timeZone: null, mcpReportedNumbers: true, expectedVersion: 3 });
    expect(await companyTimeZone(db.manager)).toEqual({ timeZone: 'UTC', set: false });
  });

  it('lets external AIs read reported numbers only while it is on and an admin can turn it off', async () => {
    const allowed = () => externalAiMayReadReportedNumbers(db.manager);
    expect(await allowed()).toBe(false);
    await save(1, { mcpReportedNumbers: true });
    expect(await allowed()).toBe(true);

    await db.getRepository(EnterpriseOrganization).insert({ id: 8, name: '다른 회사' });
    expect(await allowed()).toBe(false);
    await db.getRepository(EnterpriseOrganization).delete({ id: 8 });
    expect(await allowed()).toBe(true);

    delete process.env.BOOTSTRAP_ADMIN_USER_ID;
    expect(await allowed()).toBe(false);
    process.env.BOOTSTRAP_ADMIN_USER_ID = 'admin-1';

    await save(1, { mcpReportedNumbers: false, expectedVersion: 2 });
    expect(await allowed()).toBe(false);
  });

  it('refuses the later of two admins who started from the same settings', async () => {
    const results = await Promise.allSettled([
      save(1, { timeZone: 'Asia/Seoul' }),
      save(2, { mcpReportedNumbers: true }),
    ]);
    expect(results.map(({ status }) => status)).toEqual(['fulfilled', 'rejected']);
    expect((results[1] as PromiseRejectedResult).reason).toMatchObject({ status: 409 });
    expect(await service.settings(1)).toMatchObject({
      timeZone: 'Asia/Seoul',
      mcpReportedNumbers: false,
    });
  });

  it('records who changed which setting', async () => {
    await save(1, { timeZone: 'Asia/Seoul' });
    await save(2, { timeZone: 'Asia/Seoul', mcpReportedNumbers: true, expectedVersion: 2 });
    await save(1, { timeZone: 'Asia/Seoul', expectedVersion: 3 });
    const events = await db.getRepository(EnterpriseAuditEvent).find({ order: { id: 'ASC' } });
    expect(events.map(({ actorId, action, version }) => [actorId, action, version])).toEqual([
      [1, 'settings.time_zone_changed', 2],
      [2, 'settings.mcp_reported_numbers_on', 3],
      [1, 'settings.mcp_reported_numbers_off', 4],
    ]);
  });

  it.each([
    { timeZone: 'Asia/Nowhere' },
    { timeZone: '' },
    { timeZone: '+09:00' },
    { timeZone: undefined },
    { mcpReportedNumbers: 'yes' },
    { expectedVersion: 0 },
  ])('refuses %j and changes nothing', async change => {
    await expect(save(1, change)).rejects.toMatchObject({ status: 400 });
    expect(await service.settings(1)).toMatchObject({ timeZone: null, version: 1 });
  });

  it('is only for an admin, on a server with one managed organization', async () => {
    await expect(service.settings(3)).rejects.toMatchObject({ status: 403 });
    await expect(save(3, { timeZone: 'Asia/Seoul' })).rejects.toMatchObject({ status: 403 });

    await db.getRepository(EnterpriseOrganization).insert({ id: 8, name: '다른 회사' });
    await expect(save(1, { timeZone: 'Asia/Seoul' })).rejects.toMatchObject({ status: 403 });
    await db.getRepository(EnterpriseOrganization).delete({ id: 8 });

    delete process.env.BOOTSTRAP_ADMIN_USER_ID;
    await expect(save(1, { timeZone: 'Asia/Seoul' })).rejects.toMatchObject({ status: 403 });
    expect(await companyTimeZone(db.manager)).toEqual({ timeZone: 'UTC', set: false });
  });
});
