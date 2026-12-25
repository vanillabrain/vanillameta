import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { randomBytes } from 'crypto';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { DataSource, IsNull, Not } from 'typeorm';
import { AiArtifact } from '../ai-artifacts/ai-artifact.entity';
import { AiArtifactLink } from '../ai-artifacts/ai-artifact-link.entity';
import { StudioPublication } from '../dashboard-studio/entities/studio-publication.entity';
import { DashboardPublication } from '../dashboard/entities/dashboard-publication.entity';
import { DashboardShare } from '../dashboard/entities/dashboard_share.entity';
import { Dashboard } from '../dashboard/entities/dashboard.entity';
import { EnterpriseService } from '../enterprise/enterprise.service';
import { EnterpriseAuditEvent } from '../enterprise/entities/enterprise-audit-event.entity';
import { EnterpriseMembership } from '../enterprise/entities/enterprise-membership.entity';
import { EnterpriseOrganization } from '../enterprise/entities/enterprise-organization.entity';
import { AddFileLinkEpoch1793660000000 } from '../migrations/postgres/1793660000000-add-file-link-epoch';
import { UserMapping } from '../user/entities/user-mapping.entity';
import { User } from '../user/entities/user.entity';
import { ARTIFACT_ENTITIES, ArtifactFile } from './artifact.entity';
import { ArtifactsService } from './artifacts.service';

// Opt-in against a throwaway PostgreSQL, same switches as migrate-prod.postgres.spec.ts.
// METADATA_DB_TYPE=postgres VM_MIGRATE_PROD_POSTGRES_PORT=55432 VM_MIGRATE_PROD_POSTGRES_PASSWORD=... npm test -- artifacts.postgres
const suite = process.env.VM_MIGRATE_PROD_POSTGRES_PORT ? describe : describe.skip;

suite('file artifact links on PostgreSQL', () => {
  jest.setTimeout(60000);
  const schema = 'vm_file_link_' + randomBytes(8).toString('hex');
  const previousRoot = process.env.FILE_UPLOAD_DIR;
  const connection = {
    type: 'postgres' as const,
    host: process.env.VM_MIGRATE_PROD_POSTGRES_HOST || '127.0.0.1',
    port: Number(process.env.VM_MIGRATE_PROD_POSTGRES_PORT),
    username: process.env.VM_MIGRATE_PROD_POSTGRES_USER || 'postgres',
    password: process.env.VM_MIGRATE_PROD_POSTGRES_PASSWORD,
    database: process.env.VM_MIGRATE_PROD_POSTGRES_DB || 'postgres',
  };
  let admins: DataSource, db: DataSource, service: ArtifactsService, root: string;

  const person = async (role: string | null, changes: Partial<User> = {}, organizationId = 7) => {
    const name = randomBytes(6).toString('hex');
    const user = await db
      .getRepository(User)
      .save({ userId: name, email: `${name}@example.invalid`, password: 'x', ...changes });
    if (role)
      await db
        .getRepository(EnterpriseMembership)
        .insert({ userId: user.id, organizationId, role: role as any, team: '' });
    return { id: user.id, authVersion: user.authVersion };
  };
  const upload = (actor: { id: number }) =>
    service.upload(actor, {
      originalname: 'report.pdf',
      mimetype: 'application/pdf',
      buffer: Buffer.from('%PDF-1.7\nfixture'),
    });
  /** The same database, whose transactions do everything and then stay open until `commit`. */
  const held = () => {
    let commit: () => void, done: () => void;
    const released = new Promise<void>(resolve => (commit = resolve));
    const written = new Promise<void>(resolve => (done = resolve));
    const source = {
      options: db.options,
      transaction: (run: (manager: any) => Promise<unknown>) =>
        db.transaction(async manager => {
          const result = await run(manager);
          done();
          await released;
          return result;
        }),
    } as unknown as DataSource;
    return { source, written, commit };
  };
  const waiting = async () => {
    for (let turn = 0; turn < 100; turn++) {
      const [{ count }] = await admins.query(
        `SELECT count(*)::int AS count FROM pg_stat_activity
         WHERE wait_event_type = 'Lock' AND application_name = $1`,
        [schema],
      );
      if (count) return;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw new Error('nothing waited on the held write');
  };

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'file-link-'));
    process.env.FILE_UPLOAD_DIR = root;
    admins = await new DataSource(connection).initialize();
    await admins.query(`CREATE SCHEMA "${schema}"`);
    db = await new DataSource({
      ...connection,
      schema,
      applicationName: schema,
      extra: { options: `-c search_path=${schema}` },
      entities: [
        User,
        EnterpriseOrganization,
        EnterpriseMembership,
        EnterpriseAuditEvent,
        AiArtifact,
        AiArtifactLink,
        UserMapping,
        Dashboard,
        DashboardShare,
        DashboardPublication,
        StudioPublication,
        ...ARTIFACT_ENTITIES,
      ],
      synchronize: true,
    }).initialize();
    service = new ArtifactsService(db);
  });
  afterAll(async () => {
    await db?.destroy();
    await admins?.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await admins?.destroy();
    if (root) await rm(root, { recursive: true, force: true });
    if (previousRoot === undefined) delete process.env.FILE_UPLOAD_DIR;
    else process.env.FILE_UPLOAD_DIR = previousRoot;
  });

  /** An organization with one administrator and one editor, and the change of the editor's grade. */
  const team = async () => {
    const organization = await db
      .getRepository(EnterpriseOrganization)
      .save({ name: 'Acme', version: 1 });
    const admin = await person('admin', {}, organization.id);
    const owner = await person('editor', {}, organization.id);
    const change = async (role: string, source = db) =>
      new EnterpriseService(source).update(admin.id, owner.id, {
        team: '',
        role,
        active: true,
        expectedVersion: (
          await db.getRepository(EnterpriseOrganization).findOneByOrFail({ id: organization.id })
        ).version,
      });
    return { owner, change };
  };

  it('makes no link while a change of grade is under way, also of a new file', async () => {
    const { owner, change } = await team();
    const file = await upload(owner);
    const { source, written, commit } = held();
    const changed = change('viewer', source);
    await written;
    const attempts = Promise.allSettled([
      service.createShare(file.id, owner, {}),
      upload(owner).then(({ id }) => service.createShare(id, owner, {})),
    ]);
    try {
      await waiting();
    } finally {
      commit();
    }
    await changed;

    expect((await attempts).map(attempt => (attempt as PromiseRejectedResult).reason)).toEqual([
      expect.any(ForbiddenException),
      expect.any(ForbiddenException),
    ]);
    expect(
      await db.getRepository(ArtifactFile).countBy({ ownerId: owner.id, shareHash: Not(IsNull()) }),
    ).toBe(0);
  });

  it('closes a link that was being made when the grade changed, also when the grade returns', async () => {
    const { owner, change } = await team();
    const file = await upload(owner);
    const { source, written, commit } = held();
    const made = new ArtifactsService(source).createShare(file.id, owner, {});
    await written;
    const changed = change('viewer');
    try {
      await waiting();
    } finally {
      commit();
    }
    const { token } = await made;
    await changed;
    await change('editor');

    await expect(service.sharedDetail(token)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('keeps the links of owners who may have one when the column is added, and closes the rest', async () => {
    const people = {
      editor: await person('editor', { authVersion: 3 }),
      legacy: await person('member'),
      alone: await person(null),
      inactive: await person('editor', { active: false }),
      viewer: await person('viewer'),
      moved: await person('editor', {}, 8),
      departed: await person(null),
    };
    const files = Object.entries(people).map(([title, { id }], at) => ({
      id: `00000000-0000-4000-8000-00000000000${at}`,
      ownerId: id,
      organizationId: title === 'alone' ? null : 7,
      kind: 'pdf' as const,
      title,
      headVersion: 1,
      revision: 1,
      updatedAt: new Date().toISOString(),
      shareHash: title.padEnd(64, '0'),
    }));
    await db.getRepository(ArtifactFile).save(files);
    await db.query('ALTER TABLE artifact_file DROP COLUMN "shareAuthVersion"');

    const runner = db.createQueryRunner();
    await new AddFileLinkEpoch1793660000000().up(runner);
    await new AddFileLinkEpoch1793660000000().up(runner);
    await runner.release();

    const rows = await db.getRepository(ArtifactFile).find({ order: { id: 'ASC' } });
    expect(
      Object.fromEntries(
        rows.filter(row => row.title in people).map(row => [row.title, row.shareAuthVersion]),
      ),
    ).toEqual({
      editor: 3,
      legacy: 0,
      alone: 0,
      inactive: null,
      viewer: null,
      moved: null,
      departed: null,
    });
  });
});
