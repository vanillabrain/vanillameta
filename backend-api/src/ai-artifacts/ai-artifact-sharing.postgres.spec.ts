jest.mock('../ai/ai.service', () => ({ AiService: class {} }));
jest.mock('@ai-sdk/provider', () => ({}));
jest.mock('@ai-sdk/anthropic', () => ({ createAnthropic: jest.fn() }));
jest.mock('@ai-sdk/openai', () => ({ createOpenAI: jest.fn() }));
jest.mock('@ai-sdk/openai-compatible', () => ({ createOpenAICompatible: jest.fn() }));
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { randomBytes, randomUUID } from 'crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DataSource } from 'typeorm';
import { sourceWriteTransaction } from '../database/source-write-lock';
import { AiUsageLedger } from '../usage/entities/ai-usage-ledger.entity';
import type { AuthService } from '../auth/auth.service';
import { hashPassword } from '../utils/password.util';
import { ARTIFACT_ENTITIES } from '../artifacts/artifact.entity';
import { EnterpriseMembership } from '../enterprise/entities/enterprise-membership.entity';
import { ACCOUNT_HOLDING_ENTITIES } from '../user/account-holdings';
import { ACCOUNT_ROW_ENTITIES } from '../user/account-rows';
import { UserMapping } from '../user/entities/user-mapping.entity';
import { UserService } from '../user/user.service';
import { User } from '../user/entities/user.entity';
import { CommentNotificationService } from '../reports/comment-notification.service';
import {
  ArtifactCommentNotification,
  ArtifactCommentThread,
  REPORT_COMMENT_ENTITIES,
} from '../reports/report-comment.entity';
import { AiArtifactCommentService } from './ai-artifact-comment.service';
import { copyArtifact } from './ai-artifact-copy';
import { AiArtifactEntryService, ENTRY_LIMITS } from './ai-artifact-entry.service';
import { AiArtifactLink } from './ai-artifact-link.entity';
import { AiArtifactShare } from './ai-artifact-share.entity';
import { AiArtifactSharingService } from './ai-artifact-sharing.service';
import { AiArtifactWriterService } from './ai-artifact-writer.service';
import { AiArtifactTurn } from './ai-artifact-turn.entity';
import { AiArtifactVersion } from './ai-artifact-version.entity';
import { AiArtifactEntry } from './ai-artifact-entry.entity';
import { AiArtifactImage } from './ai-artifact-image.entity';
import { imagesOf } from './ai-artifact-images';
import { AiArtifactWeekReport } from './ai-artifact-week-report.entity';
import { AiArtifactWeek } from './ai-artifact-week.entity';
import { AiArtifact } from './ai-artifact.entity';
import { AiArtifactsService } from './ai-artifacts.service';

// Opt-in against a throwaway PostgreSQL, same switches as migrate-prod.postgres.spec.ts.
// METADATA_DB_TYPE=postgres VM_MIGRATE_PROD_POSTGRES_PORT=55432 VM_MIGRATE_PROD_POSTGRES_PASSWORD=... npm test -- ai-artifact-sharing.postgres
const enabled = Boolean(process.env.VM_MIGRATE_PROD_POSTGRES_PORT);
const suite = enabled ? describe : describe.skip;
const ORG = 7;
const pause = () => new Promise(resolve => setTimeout(resolve, 500));

suite('AI artifact sharing on PostgreSQL', () => {
  jest.setTimeout(180000);
  const schema = 'vm_ai_share_' + randomBytes(8).toString('hex');
  let comments: AiArtifactCommentService, bell: CommentNotificationService;
  const connection = {
    type: 'postgres' as const,
    host: process.env.VM_MIGRATE_PROD_POSTGRES_HOST || '127.0.0.1',
    port: Number(process.env.VM_MIGRATE_PROD_POSTGRES_PORT),
    username: process.env.VM_MIGRATE_PROD_POSTGRES_USER || 'postgres',
    password: process.env.VM_MIGRATE_PROD_POSTGRES_PASSWORD,
    database: process.env.VM_MIGRATE_PROD_POSTGRES_DB || 'postgres',
  };
  let admins: DataSource, db: DataSource;
  let artifacts: AiArtifactsService, sharing: AiArtifactSharingService;
  let owner: number, boss: number, mates: number[];

  const person = async (name: string, role: string) => {
    const user = await db
      .getRepository(User)
      .save({ userId: name, email: `${name}@example.com`, password: 'x' });
    await db
      .getRepository(EnterpriseMembership)
      .insert({ userId: user.id, organizationId: ORG, role: role as any, team: 'sales' });
    return user.id;
  };
  const artifact = async () =>
    (
      await artifacts.create({ actorId: owner }, ORG, {
        kind: 'document',
        title: 'Plan',
        content: { markdown: '# Plan' },
      })
    ).id;
  const rows = (artifactId: string) => db.getRepository(AiArtifactShare).countBy({ artifactId });
  /** Holds the artifact row the way a concurrent writer would, until `release`. */
  const holding = async (
    write: (runner: ReturnType<DataSource['createQueryRunner']>) => Promise<unknown>,
  ) => {
    const runner = db.createQueryRunner();
    await runner.connect();
    await runner.startTransaction();
    await write(runner);
    return async () => {
      await runner.commitTransaction();
      await runner.release();
    };
  };
  /** Lets shares read but not write, so two of them are certain to overlap. */
  const holdShareWrites = () =>
    holding(runner => runner.query('LOCK TABLE ai_artifact_share IN SHARE MODE'));

  beforeAll(async () => {
    admins = await new DataSource(connection).initialize();
    await admins.query(`CREATE SCHEMA "${schema}"`);
    db = await new DataSource({
      ...connection,
      schema,
      extra: { options: `-c search_path=${schema},public` },
      entities: [
        User,
        UserMapping,
        EnterpriseMembership,
        AiArtifact,
        AiArtifactLink,
        AiArtifactShare,
        AiArtifactTurn,
        AiArtifactVersion,
        AiArtifactEntry,
        AiArtifactImage,
        AiArtifactWeek,
        AiArtifactWeekReport,
        AiUsageLedger,
        ...REPORT_COMMENT_ENTITIES,
        ...ARTIFACT_ENTITIES,
        ...ACCOUNT_ROW_ENTITIES,
        ...ACCOUNT_HOLDING_ENTITIES,
      ],
      synchronize: true,
    }).initialize();
    artifacts = new AiArtifactsService(db.getRepository(AiArtifact));
    sharing = new AiArtifactSharingService(db.getRepository(AiArtifactShare), {
      canReadMetric: async () => false,
      canReadKeptNumber: async () => false,
    });
    comments = new AiArtifactCommentService(db);
    bell = new CommentNotificationService(db, {} as any);
    owner = await person('owner', 'editor');
    boss = await person('boss', 'admin');
    mates = [];
    for (let index = 0; index < 51; index++) mates.push(await person(`mate${index}`, 'viewer'));
  });
  afterAll(async () => {
    await db?.destroy();
    await admins?.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await admins?.destroy();
  });

  it('keeps and gives back the pictures of a document, and counts them when it is saved again', async () => {
    const data = Buffer.from('89504e470d0a1a0a00', 'hex').toString('base64');
    const [image] = imagesOf([{ name: 'a.png', data }]);
    const content = { markdown: `![a](vm-image:${image.id})` };
    const input = { kind: 'document', title: 'Plan', content, images: [image] };
    const { id } = await artifacts.create({ actorId: owner }, ORG, input);
    await artifacts.update({ actorId: owner }, { id, expectedRevision: 1, content });
    expect((await sharing.view(owner, id)).images).toEqual({
      [image.id]: `data:image/png;base64,${data}`,
    });
  });

  it('makes no copy when the share is taken back or copying is turned off just before', async () => {
    for (const [change, status] of [
      ['DELETE FROM ai_artifact_share WHERE "artifactId" = $1', 404],
      ['UPDATE ai_artifact SET copyable = false WHERE id = $1', 403],
    ] as const) {
      const id = await artifact();
      await sharing.share(owner, id, { recipientId: mates[2] });
      const commit = await holding(async runner => {
        await runner.query('SELECT 1 FROM ai_artifact WHERE id = $1 FOR UPDATE', [id]);
        await runner.query(change, [id]);
      });
      const attempt = sourceWriteTransaction(db, manager =>
        copyArtifact(manager, { id: mates[2], kind: 'user', clientName: null }, { id }),
      ).then(
        () => 'copied',
        error => error.getStatus(),
      );
      await blocked();
      await commit();
      expect(await attempt).toBe(status);
    }
  });

  it('answers every sharing query', async () => {
    const id = await artifact();
    await sharing.share(owner, id, { recipientId: mates[0] });

    expect((await sharing.shared(mates[0])).items).toEqual([
      expect.objectContaining({ id, ownerName: 'owner', revision: 1 }),
    ]);
    await expect(sharing.view(mates[0], id)).resolves.toMatchObject({ ownership: 'received' });
    expect((await sharing.shares(owner, id)).items).toEqual([
      expect.objectContaining({ recipientId: mates[0], userId: 'mate0', status: 'active' }),
    ]);
    expect((await sharing.peers(owner, id, { q: 'mate1' })).items.length).toBeGreaterThan(0);
    expect((await sharing.adminShares(boss)).items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ artifactId: id, recipientName: 'mate0', status: 'active' }),
      ]),
    );
    await sharing.revoke(boss, id, String(mates[0]));
    await expect(sharing.view(mates[0], id)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('lists for an editor the versions saved since the share, and brings one back', async () => {
    const id = await artifact();
    const save = (expectedRevision: number, title: string) =>
      artifacts.update({ actorId: owner }, { id, expectedRevision, title });
    await save(1, 'before');
    await sharing.share(owner, id, { recipientId: mates[0], permission: 'edit' });
    await pause();
    await save(2, 'after');
    await save(3, 'last');

    const { items } = await sharing.sharedVersions(mates[0], id);
    expect(items.map(({ title }) => title)).toEqual(['after']);
    const input = { id, revision: items[0].revision, expectedRevision: 4 };
    await artifacts.restore({ actorId: mates[0] }, input, undefined, 'editor');
    await expect(sharing.view(mates[0], id)).resolves.toMatchObject({ title: 'after' });
    await expect(sharing.sharedVersion(mates[0], id, '1')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('does not share an artifact that is being deleted', async () => {
    const id = await artifact();
    const commit = await holding(runner =>
      artifacts.delete({ actorId: owner }, { id, expectedRevision: 1 }, runner.manager),
    );

    const attempt = sharing.share(owner, id, { recipientId: mates[0] }).then(
      () => 'shared',
      error => error,
    );
    await pause();
    await commit();

    expect(await attempt).toBeInstanceOf(NotFoundException);
    expect(await rows(id)).toBe(0);
  });

  it('keeps the recipient limit when two shares arrive together', async () => {
    const id = await artifact();
    for (const recipientId of mates.slice(0, 49)) await sharing.share(owner, id, { recipientId });
    const commit = await holdShareWrites();

    const attempts = Promise.allSettled(
      mates.slice(49, 51).map(recipientId => sharing.share(owner, id, { recipientId })),
    );
    await pause();
    await commit();

    const results = await attempts;
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.find(result => result.status === 'rejected')).toMatchObject({
      reason: expect.any(BadRequestException),
    });
    expect(await rows(id)).toBe(50);
  });

  it('accepts the same share twice at once', async () => {
    const id = await artifact();
    const commit = await holdShareWrites();

    const attempts = Promise.allSettled(
      [1, 2].map(() => sharing.share(owner, id, { recipientId: mates[0] })),
    );
    await pause();
    await commit();

    expect((await attempts).map(result => result.status)).toEqual(['fulfilled', 'fulfilled']);
    expect(await rows(id)).toBe(1);
  });

  const versions = (artifactId: string) =>
    db.getRepository(AiArtifactVersion).countBy({ artifactId });
  /** Resolves once a session waits on a lock: the write under test has gone as far as it can. */
  const blocked = async () => {
    for (let attempt = 0; attempt < 400; attempt++) {
      const [{ waiting }] = await admins.query(
        `SELECT count(*)::int AS waiting FROM pg_stat_activity
          WHERE datname = current_database() AND cardinality(pg_blocking_pids(pid)) > 0`,
      );
      if (waiting) return;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    throw new Error('nothing waited on the held write');
  };

  it('keeps no revision for an update that loses to a delete', async () => {
    const id = await artifact();
    const commit = await holding(runner =>
      artifacts.delete({ actorId: owner }, { id, expectedRevision: 1 }, runner.manager),
    );

    const attempt = artifacts
      .update({ actorId: owner }, { id, expectedRevision: 1, title: 'late' })
      .then(
        () => 'updated',
        error => error,
      );
    await blocked();
    await commit();

    // The artifact is gone once the delete commits, so the answer is 404, not a revision conflict.
    expect(await attempt).toBeInstanceOf(NotFoundException);
    expect(await versions(id)).toBe(0);
  });

  describe('a change of edit rights against a waiting recipient edit', () => {
    const editor = (name: string) => person(name, 'contributor');
    const editAs = (actorId: number, id: string, title: string) =>
      artifacts.update({ actorId }, { id, expectedRevision: 1, title }, undefined, 'editor').then(
        () => 'updated',
        error => error,
      );

    it('refuses an edit that waits behind a revoke, and changes nothing', async () => {
      const id = await artifact();
      const writer = await editor('writer-revoke');
      await sharing.share(owner, id, { recipientId: writer, permission: 'edit' });
      const commit = await holding(async runner => {
        await runner.query('SELECT id FROM ai_artifact WHERE id = $1 FOR UPDATE', [id]);
        await runner.manager.delete(AiArtifactShare, { artifactId: id, recipientId: writer });
      });

      const attempt = editAs(writer, id, 'late');
      await blocked();
      await commit();

      expect(await attempt).toBeInstanceOf(NotFoundException);
      expect(await db.getRepository(AiArtifact).findOneByOrFail({ id })).toMatchObject({
        revision: 1,
        title: 'Plan',
      });
      expect(await versions(id)).toBe(0);
    });

    it('refuses a save that waits behind a change of the grade to viewer', async () => {
      const id = await artifact();
      const writer = await editor('writer-grade');
      await sharing.share(owner, id, { recipientId: writer, permission: 'edit' });
      // The grade change holds the account row, as enterprise.service.ts does.
      const commit = await holding(async runner => {
        await runner.manager.findOne(User, {
          where: { id: writer },
          lock: { mode: 'pessimistic_write' },
        });
        await runner.manager.update(EnterpriseMembership, { userId: writer }, { role: 'viewer' });
      });

      const attempt = new AiArtifactWriterService(artifacts, {} as any, {} as any, db)
        .save({ actorId: writer, epoch: 0 }, { id, expectedRevision: 1, title: 'late' })
        .then(
          () => 'updated',
          error => error,
        );
      await blocked();
      await commit();

      expect(await attempt).toBeInstanceOf(ForbiddenException);
      expect(await db.getRepository(AiArtifact).findOneByOrFail({ id })).toMatchObject({
        revision: 1,
        title: 'Plan',
      });
    });

    it('refuses an edit that waits behind a downgrade to view', async () => {
      const id = await artifact();
      const writer = await editor('writer-downgrade');
      await sharing.share(owner, id, { recipientId: writer, permission: 'edit' });
      const commit = await holding(async runner => {
        await runner.query('SELECT id FROM ai_artifact WHERE id = $1 FOR UPDATE', [id]);
        await runner.manager.update(
          AiArtifactShare,
          { artifactId: id, recipientId: writer },
          { permission: 'view' },
        );
      });

      const attempt = editAs(writer, id, 'late');
      await blocked();
      await commit();

      expect(await attempt).toBeInstanceOf(NotFoundException);
      expect(await db.getRepository(AiArtifact).findOneByOrFail({ id })).toMatchObject({
        revision: 1,
        title: 'Plan',
      });
      expect(await versions(id)).toBe(0);
    });

    it('refuses an edit that waits behind a delete', async () => {
      const id = await artifact();
      const writer = await editor('writer-delete');
      await sharing.share(owner, id, { recipientId: writer, permission: 'edit' });
      const commit = await holding(runner =>
        artifacts.delete({ actorId: owner }, { id, expectedRevision: 1 }, runner.manager),
      );

      const attempt = editAs(writer, id, 'late');
      await blocked();
      await commit();

      expect(await attempt).toBeInstanceOf(NotFoundException);
      expect(await versions(id)).toBe(0);
    });

    it('lets an edit through that waits behind an unchanged share', async () => {
      const id = await artifact();
      const writer = await editor('writer-renew');
      await sharing.share(owner, id, { recipientId: writer, permission: 'edit' });
      const commit = await holding(async runner => {
        await runner.query('SELECT id FROM ai_artifact WHERE id = $1 FOR UPDATE', [id]);
        await runner.manager.update(
          AiArtifactShare,
          { artifactId: id, recipientId: writer },
          { permission: 'edit' },
        );
      });

      const attempt = editAs(writer, id, 'kept');
      await blocked();
      await commit();

      expect(await attempt).toBe('updated');
      expect(await db.getRepository(AiArtifact).findOneByOrFail({ id })).toMatchObject({
        revision: 2,
        title: 'kept',
        updatedBy: writer,
      });
    });
  });

  it('leaves no revision behind when the account is deleted while an update commits', async () => {
    const leaving = await db.getRepository(User).save({
      userId: 'leaving',
      email: 'leaving@example.com',
      password: hashPassword('Secret!123'),
    });
    const { id } = await artifacts.create({ actorId: leaving.id }, ORG, {
      kind: 'document',
      title: 'Mine',
      content: { markdown: '# Mine' },
    });
    // A writer that does not take the account lock, with the replaced revision not yet committed.
    const commit = await holding(runner =>
      artifacts.update(
        { actorId: leaving.id },
        { id, expectedRevision: 1, title: 'Next' },
        runner.manager,
      ),
    );
    const users = new UserService(
      db.getRepository(User),
      db.getRepository(UserMapping),
      {} as unknown as AuthService,
    );

    const deletion = users.deleteUser('leaving', 'Secret!123');
    await blocked();
    await commit();

    expect(await deletion).toBe('success');
    expect(await db.getRepository(AiArtifact).countBy({ id })).toBe(0);
    expect(await versions(id)).toBe(0);
  });

  const as = (id: number) => ({ id, authVersion: 0 });
  const comment = (actor: number, id: string) =>
    comments.createThread(id, { requestId: randomUUID(), revision: 1, body: '확인' }, as(actor));
  const commentRows = (artifactId: string) =>
    Promise.all(
      [ArtifactCommentThread, ArtifactCommentNotification].map(entity =>
        db.getRepository<any>(entity).countBy({ artifactId }),
      ),
    );

  it('answers every comment and notification query', async () => {
    const id = await artifact();
    await sharing.share(owner, id, { recipientId: mates[0] });
    const { thread } = await comment(mates[0], id);
    await comments.reply(id, thread.id, { requestId: randomUUID(), body: '답' }, as(owner));
    await comments.setThreadStatus(
      id,
      thread.id,
      { requestId: randomUUID(), status: 'resolved', expectedStatusVersion: 0 },
      as(owner),
    );

    const listed = await comments.list(id, as(mates[0]));
    expect(listed.threads[0]).toMatchObject({ status: 'resolved', artifactRevision: 1 });
    expect(listed.threads[0].comments).toHaveLength(2);
    const { items } = await bell.list(as(mates[0]));
    expect(
      items
        .filter(item => item.artifactId === id)
        .map(item => item.event)
        .sort(),
    ).toEqual(['artifact.shared', 'comment.replied', 'thread.resolved']);
    expect(await bell.unreadCount(as(mates[0]))).toEqual({ count: items.length });

    await artifacts.delete({ actorId: owner }, { id, expectedRevision: 1 });
    expect(await commentRows(id)).toEqual([0, 0]);
  });

  it('does not comment on an artifact that is being deleted', async () => {
    const id = await artifact();
    const commit = await holding(runner =>
      artifacts.delete({ actorId: owner }, { id, expectedRevision: 1 }, runner.manager),
    );

    const attempt = comment(owner, id).then(
      () => 'written',
      error => error,
    );
    await blocked();
    await commit();

    expect(await attempt).toBeInstanceOf(NotFoundException);
    expect(await commentRows(id)).toEqual([0, 0]);
  });

  it('removes a comment that was being written when the artifact was deleted', async () => {
    const id = await artifact();
    await sharing.share(owner, id, { recipientId: mates[0] });
    // The comment gets as far as its receipt, holding the artifact row, and waits there.
    const commit = await holding(runner =>
      runner.query('LOCK TABLE artifact_comment_receipt IN SHARE MODE'),
    );

    const written = comment(mates[0], id);
    await blocked();
    const deletion = artifacts.delete({ actorId: owner }, { id, expectedRevision: 1 });
    await pause();
    await commit();

    await expect(written).resolves.toMatchObject({ replayed: false });
    await expect(deletion).resolves.toMatchObject({ deleted: true });
    expect(await commentRows(id)).toEqual([0, 0]);
  });

  it('refuses a comment that waits for a revoke, and revokes after a share that came first', async () => {
    const id = await artifact();
    let commit = await holding(runner =>
      sharing.shareByLogin(runner.manager, { id: owner, kind: 'ai', clientName: 'Claude' }, ORG, {
        id,
        recipientUserIds: ['mate0', 'mate1'],
        expectedRevision: 1,
      }),
    );
    const revoked = sharing.revoke(owner, id, String(mates[0]));
    await blocked();
    await commit();
    await revoked;
    expect(await rows(id)).toBe(1);

    commit = await holding(async runner => {
      await runner.query('SELECT id FROM ai_artifact WHERE id = $1 FOR UPDATE', [id]);
      await runner.manager.delete(AiArtifactShare, { artifactId: id, recipientId: mates[1] });
    });
    const attempt = comment(mates[1], id).then(
      () => 'written',
      error => error,
    );
    await blocked();
    await commit();
    expect(await attempt).toBeInstanceOf(NotFoundException);
    // Only the two share notices are left, and neither person reads theirs after the revoke.
    expect(await commentRows(id)).toEqual([0, 2]);
    for (const mate of [mates[0], mates[1]])
      expect((await bell.list(as(mate))).items.filter(item => item.artifactId === id)).toEqual([]);
  });

  it('keeps one public link per artifact when two are made at once, and the link opens on PostgreSQL', async () => {
    const id = await artifact();
    const made = await Promise.all([
      sharing.createLink(owner, 0, id, { expiresAt: null }),
      sharing.createLink(owner, 0, id, { expiresAt: null }),
    ]);

    expect(await db.getRepository(AiArtifactLink).countBy({ artifactId: id })).toBe(1);
    const opened = await Promise.allSettled(made.map(({ token }) => sharing.readLink(token)));
    expect(opened.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(await sharing.shares(owner, id)).toMatchObject({ link: { status: 'active' } });
    await sharing.revokeLink(owner, id);
    expect(await sharing.shares(owner, id)).toMatchObject({ link: null });
  });

  it('records an opening once when two recipients open at the same moment', async () => {
    const id = await artifact();
    for (const mate of [mates[0], mates[1]]) await sharing.share(owner, id, { recipientId: mate });
    await Promise.all([mates[0], mates[1], mates[0]].map(mate => sharing.view(mate, id)));

    const rows = await db.getRepository(AiArtifactWeek).findBy({ artifactId: id });
    expect(rows.map(row => row.event).sort()).toEqual(['made_mcp', 'opened', 'shared']);

    const measures: Array<{ measure: string; matched: string; total: string }> = await db.query(
      readFileSync(join(__dirname, '../../../scripts/measure-goals.sql'), 'utf8'),
    );
    const people = measures.find(row => row.measure === 'people_delivered');
    expect(Number(people?.matched)).toBeGreaterThan(0);
    expect(measures.map(row => row.measure)).toContain('share_opened');
  });

  it('keeps every vote that arrives at once, one per person', async () => {
    const entries = new AiArtifactEntryService(db);
    const id = await artifact();
    const people = mates.slice(0, 8);
    for (const recipientId of people) await sharing.share(owner, id, { recipientId });
    const as = (person: number) => ({ id: person, authVersion: 0 });
    await Promise.all(
      [...people, ...people].map(person =>
        entries.save(id, { list: 'votes', value: person }, as(person)),
      ),
    );
    const read = await entries.list(id, { list: 'votes' }, as(owner));
    expect(read.map(row => row.value).sort()).toEqual([...people].sort());
    expect(await entries.remove(id, { list: 'votes' }, as(people[0]))).toEqual({ removed: true });
    await entries.clear(id, as(owner));
    expect(await entries.list(id, { list: 'votes' }, as(owner))).toEqual([]);
  });

  it('does not pass the limit when two new entries arrive together', async () => {
    const entries = new AiArtifactEntryService(db);
    const id = await artifact();
    const actor = { id: owner, authVersion: 0 };
    await db.getRepository(AiArtifactEntry).insert(
      Array.from({ length: ENTRY_LIMITS.perPerson - 1 }, (_, n) => ({
        artifactId: id,
        list: 'votes',
        authorId: owner,
        entryKey: `k${n}`,
        value: '1',
        createdAt: '',
        updatedAt: '',
      })),
    );
    const results = await Promise.allSettled(
      ['a', 'b'].map(key => entries.save(id, { list: 'votes', key, value: 1 }, actor)),
    );
    expect(results.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected']);
  });

  it('refuses an entry that waits behind a revoke', async () => {
    const entries = new AiArtifactEntryService(db);
    const id = await artifact();
    await sharing.share(owner, id, { recipientId: mates[0] });
    const commit = await holding(async runner => {
      await runner.query('SELECT id FROM ai_artifact WHERE id = $1 FOR UPDATE', [id]);
      await runner.query('DELETE FROM ai_artifact_share WHERE "artifactId" = $1', [id]);
    });
    const saving = entries
      .save(id, { list: 'votes', value: 1 }, { id: mates[0], authVersion: 0 })
      .then(
        () => 'saved',
        error => error.status,
      );
    await pause();
    await commit();
    expect(await saving).toBe(404);
  });

  it('publishes and saves one after the other, so the link never shows a revision nobody published', async () => {
    const id = await artifact();
    const { token } = await sharing.createLink(owner, 0, id, { expiresAt: null });
    const before = await sharing.readLink(token);
    const save = (expectedRevision: number, title: string) =>
      artifacts.update({ actorId: owner }, { id, expectedRevision, title });
    await save(1, 'Second');
    expect(await sharing.readLink(token)).toStrictEqual(before);

    const [published, saved] = await Promise.allSettled([
      sharing.publishLink(owner, 0, id, { expectedRevision: 2 }),
      save(2, 'Third'),
    ]);
    expect(saved.status).toBe('fulfilled');
    expect(await sharing.readLink(token)).toMatchObject({
      title: published.status === 'fulfilled' ? 'Second' : before.title,
    });
    expect(await sharing.view(owner, id)).toMatchObject({
      revision: 3,
      publishedRevision: published.status === 'fulfilled' ? 2 : 1,
    });
  });

  it('makes no link while a change of grade that takes publish away is under way', async () => {
    const id = await artifact();
    const commit = await holding(runner =>
      runner.manager.update(EnterpriseMembership, { userId: owner }, { role: 'viewer' as any }),
    );
    const attempt = sharing.createLink(owner, 0, id, { expiresAt: null }).then(
      () => 'made',
      error => error,
    );
    await blocked();
    await commit();

    expect(await attempt).toBeInstanceOf(ForbiddenException);
    expect(await db.getRepository(AiArtifactLink).countBy({ artifactId: id })).toBe(0);
    await db.getRepository(EnterpriseMembership).update({ userId: owner }, { role: 'editor' });
  });
});
