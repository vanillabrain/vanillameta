import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { createHash, randomBytes } from 'crypto';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { DataSource } from 'typeorm';
import { EnterpriseMembership } from '../enterprise/entities/enterprise-membership.entity';
import { AddFileLinkEpoch1793660000000 } from '../migrations/postgres/1793660000000-add-file-link-epoch';
import { User } from '../user/entities/user.entity';
import { ARTIFACT_ENTITIES, ArtifactFile } from './artifact.entity';
import { ArtifactsService, closeOwnerArtifactLinks } from './artifacts.service';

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
  /** Runs the write in a transaction that stays open until the returned function is called. */
  const holding = async (write: (runner: any) => Promise<unknown>) => {
    const runner = db.createQueryRunner();
    await runner.connect();
    await runner.startTransaction();
    await write(runner);
    return async () => {
      await runner.commitTransaction();
      await runner.release();
    };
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
      entities: [User, EnterpriseMembership, ...ARTIFACT_ENTITIES],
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

  const downgrade = (actor: { id: number }) => async (runner: any) => {
    await runner.manager.update(EnterpriseMembership, { userId: actor.id }, { role: 'viewer' });
    await closeOwnerArtifactLinks(runner.manager, actor.id);
  };

  it('makes no link after a change of grade that was under way', async () => {
    const owner = await person('editor');
    const file = await upload(owner);
    const commit = await holding(downgrade(owner));
    const attempt = service.createShare(file.id, owner, {}).then(
      () => 'made',
      error => error,
    );
    try {
      await waiting();
    } finally {
      await commit();
    }

    expect(await attempt).toBeInstanceOf(ForbiddenException);
    expect(await db.getRepository(ArtifactFile).findOneBy({ id: file.id })).toMatchObject({
      shareHash: null,
    });
  });

  it('closes a link that was being made when the grade changed, also when the grade returns', async () => {
    const owner = await person('editor');
    const file = await upload(owner);
    const token = 'A'.repeat(43);
    // The same writes as createShare, held open: it locked the file and saw the old grade.
    const commit = await holding(async runner => {
      await runner.query('SELECT 1 FROM artifact_file WHERE id = $1 FOR UPDATE', [file.id]);
      await runner.manager.update(ArtifactFile, file.id, {
        shareHash: createHash('sha256').update(token).digest('hex'),
        shareAuthVersion: 0,
      });
    });
    const change = db.transaction(manager => downgrade(owner)({ manager }));
    try {
      await waiting();
    } finally {
      await commit();
    }
    await change;
    await db.getRepository(EnterpriseMembership).update({ userId: owner.id }, { role: 'editor' });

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
    ).toEqual({ editor: 3, legacy: 0, alone: 0, inactive: null, viewer: null, moved: null });
  });
});
