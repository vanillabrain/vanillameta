import { randomBytes } from 'crypto';
import { DataSource } from 'typeorm';
import { Database } from '../database/entities/database.entity';
import { User } from '../user/entities/user.entity';
import { EnterpriseAuditEvent } from './entities/enterprise-audit-event.entity';
import { EnterpriseMembership } from './entities/enterprise-membership.entity';
import { EnterpriseResourceGrant } from './entities/enterprise-resource-grant.entity';
import {
  EnterpriseGroup,
  EnterpriseGroupGrant,
  EnterpriseGroupMember,
} from './entities/enterprise-group.entity';
import { UserMapping } from '../user/entities/user-mapping.entity';
import { EnterpriseResourcePolicyService } from './resource-policy.service';
import { StoredRole } from './role-capabilities';

// Opt-in against a throwaway PostgreSQL, same switches as artifacts.postgres.spec.ts.
// METADATA_DB_TYPE=postgres VM_MIGRATE_PROD_POSTGRES_PORT=55432 VM_MIGRATE_PROD_POSTGRES_PASSWORD=... npm test -- source-readers.postgres
const suite = process.env.VM_MIGRATE_PROD_POSTGRES_PORT ? describe : describe.skip;
const ORG = 7;

suite('the right to read a source on PostgreSQL', () => {
  jest.setTimeout(60000);
  const schema = 'vm_source_readers_' + randomBytes(8).toString('hex');
  const connection = {
    type: 'postgres' as const,
    host: process.env.VM_MIGRATE_PROD_POSTGRES_HOST || '127.0.0.1',
    port: Number(process.env.VM_MIGRATE_PROD_POSTGRES_PORT),
    username: process.env.VM_MIGRATE_PROD_POSTGRES_USER || 'postgres',
    password: process.env.VM_MIGRATE_PROD_POSTGRES_PASSWORD,
    database: process.env.VM_MIGRATE_PROD_POSTGRES_DB || 'postgres',
  };
  let admins: DataSource, db: DataSource, policy: EnterpriseResourcePolicyService;
  let owner: number, boss: number, mate: number, sourceId: number;

  const person = async (name: string, role: StoredRole) => {
    const { id } = await db
      .getRepository(User)
      .save({ userId: name, email: `${name}@example.com`, password: 'x' });
    await db
      .getRepository(EnterpriseMembership)
      .insert({ userId: id, organizationId: ORG, role, team: '' });
    return id;
  };
  const waiting = async (count: number) => {
    for (let turn = 0; turn < 100; turn++) {
      const [{ blocked }] = await admins.query(
        `SELECT count(*)::int AS blocked FROM pg_stat_activity
         WHERE wait_event_type = 'Lock' AND application_name = $1`,
        [schema],
      );
      if (blocked >= count) return;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw new Error('nothing waited');
  };
  /** Starts `acts` while `change` is not committed yet, and answers with what each came to. */
  const during = async (change: [string, unknown[]], ...acts: (() => Promise<unknown>)[]) => {
    const runner = db.createQueryRunner();
    await runner.startTransaction();
    await runner.query(...change);
    const outcomes = acts.map(act =>
      act().then(
        () => 'done',
        error => error.getStatus?.() ?? error,
      ),
    );
    await waiting(acts.length);
    await runner.commitTransaction();
    await runner.release();
    return Promise.all(outcomes);
  };
  const lockMate = (): [string, unknown[]] => [
    'SELECT 1 FROM "user" WHERE id = $1 FOR UPDATE',
    [mate],
  ];
  const give = (expectedVersion = 0) =>
    policy.giveRead(sourceId, owner, { recipientId: mate, expectedVersion });
  const take = (expectedVersion: number) =>
    policy.takeRead(sourceId, owner, { recipientId: mate, expectedVersion });
  const byAdmin = (expectedVersion: number, read: boolean) =>
    policy.set('source', sourceId, boss, {
      recipientId: mate,
      expectedVersion,
      rights: { read, edit: read, publish: false, export: false },
    });
  const held = () => db.getRepository(EnterpriseResourceGrant).find();

  beforeAll(async () => {
    admins = await new DataSource(connection).initialize();
    await admins.query(`CREATE SCHEMA "${schema}"`);
    db = await new DataSource({
      ...connection,
      schema,
      applicationName: schema,
      extra: { options: `-c search_path=${schema},public` },
      entities: [
        User,
        UserMapping,
        Database,
        EnterpriseMembership,
        EnterpriseAuditEvent,
        EnterpriseResourceGrant,
        EnterpriseGroup,
        EnterpriseGroupGrant,
        EnterpriseGroupMember,
      ],
      synchronize: true,
    }).initialize();
    policy = new EnterpriseResourcePolicyService(db);
    owner = await person('owner', 'editor');
    boss = await person('boss', 'admin');
    mate = await person('mate', 'viewer');
  });
  beforeEach(async () => {
    await db.getRepository(EnterpriseResourceGrant).clear();
    await db.getRepository(EnterpriseAuditEvent).clear();
    await db.getRepository(User).update(mate, { active: true });
    await db.getRepository(EnterpriseMembership).update({ userId: owner }, { role: 'editor' });
    ({ id: sourceId } = await db.getRepository(Database).save({
      name: 'Orders',
      ownerId: owner,
      description: '',
      engine: 'duckdb',
      type: 'file',
      connectionConfig: '{}',
    }));
  });
  afterAll(async () => {
    await db?.destroy();
    await admins?.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await admins?.destroy();
  });

  it('lets one of the owner and an administrator win when both change the same right at once', async () => {
    const first = await during(
      lockMate(),
      () => give(),
      () => byAdmin(0, true),
    );
    expect(first.sort()).toEqual([409, 'done']);
    expect(await held()).toMatchObject([{ version: 1, read: true }]);

    const second = await during(
      lockMate(),
      () => take(1),
      () => byAdmin(1, true),
    );
    expect(second.sort()).toEqual([409, 'done']);
    expect(await held()).toMatchObject([{ version: 2 }]);
    expect(
      await db.getRepository(EnterpriseAuditEvent).countBy({ action: 'source.permissions' }),
    ).toBe(2);
  });

  it('checks the rights again at the write', async () => {
    expect(
      await during(
        [`UPDATE enterprise_membership SET role = 'viewer' WHERE "userId" = $1`, [owner]],
        () => give(),
      ),
    ).toEqual([403]);
    await db.getRepository(EnterpriseMembership).update({ userId: owner }, { role: 'editor' });
    expect(
      await during(['UPDATE "user" SET active = false WHERE id = $1', [mate]], () => give()),
    ).toEqual([403]);
    await db.getRepository(User).update(mate, { active: true });
    expect(
      await during(['UPDATE "database" SET "ownerId" = $1 WHERE id = $2', [boss, sourceId]], () =>
        give(),
      ),
    ).toEqual([403]);
    expect(await held()).toEqual([]);
  });

  it('lists for the administrator the source of the owner once somebody may read it', async () => {
    const listed = async () =>
      (await policy.resources(boss)).entries.filter(({ id }) => id === sourceId);
    expect(await listed()).toEqual([]);
    await give();
    expect(await listed()).toEqual([
      { kind: 'source', id: sourceId, label: 'Orders', ownerName: 'owner' },
    ]);
  });
});
