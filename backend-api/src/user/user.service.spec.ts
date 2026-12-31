import { RefreshToken } from '../auth/entites/refresh_token.entity';
import {
  McpOAuthCode,
  McpOAuthGrant,
  McpOAuthRefresh,
  McpOAuthToken,
} from '../mcp-oauth/mcp-oauth.entities';
import { ACCOUNT_HOLDING_ENTITIES } from './account-holdings';
import { ACCOUNT_ROW_ENTITIES } from './account-rows';
import { ConflictException, NotFoundException } from '@nestjs/common';
import { mkdtemp, readdir, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { Test, TestingModule } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { getRepositoryToken } from '@nestjs/typeorm';
import { UserService } from './user.service';
import { AuthService } from '../auth/auth.service';
import { User } from './entities/user.entity';
import { UserMapping } from './entities/user-mapping.entity';
import { AiArtifact } from '../ai-artifacts/ai-artifact.entity';
import {
  ArtifactComment,
  ArtifactCommentNotification,
  ArtifactCommentThread,
  REPORT_COMMENT_ENTITIES,
} from '../reports/report-comment.entity';
import { AiArtifactLink } from '../ai-artifacts/ai-artifact-link.entity';
import { AiArtifactShare } from '../ai-artifacts/ai-artifact-share.entity';
import { AiArtifactTurn } from '../ai-artifacts/ai-artifact-turn.entity';
import { AiArtifactVersion } from '../ai-artifacts/ai-artifact-version.entity';
import { AiArtifactEntry } from '../ai-artifacts/ai-artifact-entry.entity';
import { AiArtifactImage } from '../ai-artifacts/ai-artifact-image.entity';
import { AiArtifactWeekReport } from '../ai-artifacts/ai-artifact-week-report.entity';
import { AiArtifactWeek, recordArtifactEvent } from '../ai-artifacts/ai-artifact-week.entity';
import { EnterpriseMembership } from '../enterprise/entities/enterprise-membership.entity';
import { hashPassword } from '../utils/password.util';
import { ARTIFACT_ENTITIES, ArtifactFile, ArtifactFileVersion } from '../artifacts/artifact.entity';
import { ArtifactsService } from '../artifacts/artifacts.service';

describe('UserService', () => {
  let service: UserService;
  const mockRepository = () => ({
    find: jest.fn(),
    findOne: jest.fn(),
    findOneBy: jest.fn(),
    save: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    delete: jest.fn(),
    createQueryBuilder: jest.fn(),
    manager: { connection: { options: { type: 'mysql' } } },
  });

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        UserService,
        { provide: getRepositoryToken(User), useFactory: mockRepository },
        { provide: getRepositoryToken(UserMapping), useFactory: mockRepository },
        { provide: AuthService, useValue: {} },
      ],
    }).compile();

    service = module.get<UserService>(UserService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });
});

describe('UserService.deleteUser and AI artifacts', () => {
  let db: DataSource, service: UserService;
  const now = new Date().toISOString();
  const artifact = (id: string, ownerId: number): AiArtifact => ({
    id,
    ownerId,
    organizationId: null,
    kind: 'document',
    title: id,
    content: { markdown: '# x' },
    revision: 1,
    updatedBy: null,
    copyable: true,
    sourceTitle: null,
    sourceOwnerId: null,
    failedRevision: null,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  });
  const addUser = async (userId: string) =>
    (
      await db.getRepository(User).save({
        userId,
        email: `${userId}@example.com`,
        password: hashPassword('Secret!123'),
      })
    ).id;
  const remaining = async () =>
    (await db.getRepository(AiArtifact).find({ order: { id: 'ASC' } })).map(row => row.id);

  beforeEach(async () => {
    db = await new DataSource({
      type: 'sqlite',
      database: ':memory:',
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
        ...REPORT_COMMENT_ENTITIES,
        ...ARTIFACT_ENTITIES,
        ...ACCOUNT_ROW_ENTITIES,
        ...ACCOUNT_HOLDING_ENTITIES,
      ],
      synchronize: true,
    }).initialize();
    service = new UserService(
      db.getRepository(User),
      db.getRepository(UserMapping),
      {} as unknown as AuthService,
    );
  });
  afterEach(() => db.destroy());

  it('removes the public links of the deleted account artifacts, and no other link', async () => {
    const leaving = await addUser('leaving');
    const staying = await addUser('staying');
    await db
      .getRepository(AiArtifact)
      .save([artifact('own-live', leaving), artifact('other-live', staying)]);
    const link = (artifactId: string) => ({
      artifactId,
      tokenHash: artifactId.padEnd(64, '0'),
      ownerAuthVersion: 0,
      expiresAt: null,
      createdAt: now,
    });
    await db.getRepository(AiArtifactLink).save([link('own-live'), link('other-live')]);

    expect(await service.deleteUser('leaving', 'Secret!123')).toBe('success');

    expect(await db.getRepository(AiArtifactLink).find()).toEqual([
      expect.objectContaining({ artifactId: 'other-live' }),
    ]);
  });

  it('removes every row the deleted account owned, including soft-deleted ones, and no other row', async () => {
    const leaving = await addUser('leaving');
    const staying = await addUser('staying');
    await db
      .getRepository(AiArtifact)
      .save([
        artifact('own-live', leaving),
        { ...artifact('own-trashed', leaving), deletedAt: now },
        artifact('other-live', staying),
      ]);

    expect(await service.deleteUser('leaving', 'Secret!123')).toBe('success');

    expect(await remaining()).toEqual(['other-live']);
    expect(await db.getRepository(User).findOneBy({ id: leaving })).toBeNull();
    expect(await db.getRepository(User).findOneBy({ id: staying })).not.toBeNull();
  });

  it('removes the sign-in token and the connected AI clients with their tokens', async () => {
    const leaving = await addUser('leaving');
    const staying = await addUser('staying');
    const later = new Date(Date.now() + 60_000);
    for (const [name, actorId] of [
      ['leaving', leaving],
      ['staying', staying],
    ] as const) {
      const { id } = await db.getRepository(RefreshToken).save({ refreshToken: name });
      await db.getRepository(User).update(actorId, { jwtId: id });
      const common = { clientId: 'c', resource: 'r', expiresAt: later };
      await db.getRepository(McpOAuthGrant).insert({
        ...common,
        id: name,
        actorId,
        authVersion: 0,
        organizationId: 1,
        clientName: 'c',
        configFingerprint: 'f',
        scopes: [],
        createdAt: now,
      });
      await db.getRepository(McpOAuthCode).insert({
        codeHash: name,
        grantId: name,
        redirectUri: 'u',
        codeChallenge: 'x',
        codeChallengeMethod: 'S256',
        expiresAt: later,
      });
      await db
        .getRepository(McpOAuthToken)
        .insert({ tokenHash: name, grantId: name, resource: 'r', expiresAt: later });
      await db.getRepository(McpOAuthRefresh).insert({
        ...common,
        tokenHash: name,
        grantId: name,
        accessHash: name,
        rotation: 0,
        issuedAt: now,
      });
    }

    expect(await service.deleteUser('leaving', 'Secret!123')).toBe('success');

    const names = async (entity: new () => object, key: string) =>
      (await db.getRepository(entity).find()).map(row => row[key]);
    expect(await names(RefreshToken, 'refreshToken')).toEqual(['staying']);
    expect(await names(McpOAuthGrant, 'id')).toEqual(['staying']);
    for (const entity of [McpOAuthCode, McpOAuthToken, McpOAuthRefresh])
      expect(await names(entity, 'grantId')).toEqual(['staying']);
  });

  it('removes an account that owns more artifacts than one statement can name', async () => {
    const leaving = await addUser('leaving');
    const many = Array.from({ length: 33_000 }, (_, index) => artifact(`a${index}`, leaving));
    for (let start = 0; start < many.length; start += 500)
      await db.getRepository(AiArtifact).insert(many.slice(start, start + 500) as any);
    await db.getRepository(AiArtifactShare).insert({
      artifactId: 'a32999',
      recipientId: 999,
      ownerAuthVersion: 0,
      recipientAuthVersion: 0,
      createdAt: now,
    });
    await db
      .getRepository(AiArtifactVersion)
      .insert({ artifactId: 'a32999', revision: 1, title: 'old', content: {}, savedAt: now });

    expect(await service.deleteUser('leaving', 'Secret!123')).toBe('success');

    expect(await db.getRepository(AiArtifactShare).count()).toBe(0);
    expect(await db.getRepository(AiArtifactVersion).count()).toBe(0);
    expect(await db.getRepository(AiArtifact).count()).toBe(0);
  }, 60_000);

  it('removes the shares of the deleted account artifacts and the shares it received', async () => {
    const leaving = await addUser('leaving');
    const staying = await addUser('staying');
    await db
      .getRepository(AiArtifact)
      .save([artifact('own-live', leaving), artifact('other-live', staying)]);
    const share = (artifactId: string, recipientId: number) => ({
      artifactId,
      recipientId,
      ownerAuthVersion: 0,
      recipientAuthVersion: 0,
      createdAt: now,
    });
    await db
      .getRepository(AiArtifactShare)
      .save([share('own-live', staying), share('other-live', leaving), share('other-live', 999)]);

    expect(await service.deleteUser('leaving', 'Secret!123')).toBe('success');

    expect(
      (await db.getRepository(AiArtifactShare).find()).map(row => [
        row.artifactId,
        row.recipientId,
      ]),
    ).toEqual([['other-live', 999]]);
  });

  it('removes what the deleted account asked the AI, and what others asked about its artifacts', async () => {
    const leaving = await addUser('leaving');
    const staying = await addUser('staying');
    await db
      .getRepository(AiArtifact)
      .save([artifact('own-live', leaving), artifact('other-live', staying)]);
    const turn = (artifactId: string, userId: number) => ({
      artifactId,
      userId,
      instruction: '바꿔 줘',
      createdAt: '',
    });
    await db
      .getRepository(AiArtifactTurn)
      .insert([
        turn('own-live', leaving),
        turn('own-live', staying),
        turn('other-live', leaving),
        turn('other-live', staying),
      ]);
    expect(await service.deleteUser('leaving', 'Secret!123')).toBe('success');
    expect(
      (await db.getRepository(AiArtifactTurn).find()).map(row => [row.artifactId, row.userId]),
    ).toEqual([['other-live', staying]]);
  });

  it('removes the weekly records of the deleted account artifacts, trashed ones included', async () => {
    const leaving = await addUser('leaving');
    const staying = await addUser('staying');
    await db
      .getRepository(AiArtifact)
      .save([
        artifact('own-live', leaving),
        { ...artifact('own-trashed', leaving), deletedAt: now },
        artifact('other-live', staying),
      ]);
    for (const id of ['own-live', 'own-trashed', 'other-live'])
      await recordArtifactEvent(db.manager, id, 'shared');
    expect(await service.deleteUser('leaving', 'Secret!123')).toBe('success');
    expect((await db.getRepository(AiArtifactWeek).find()).map(row => row.artifactId)).toEqual([
      'other-live',
    ]);
  });

  it('removes what was saved in the deleted account artifacts, and what the account saved elsewhere', async () => {
    const leaving = await addUser('leaving');
    const staying = await addUser('staying');
    await db
      .getRepository(AiArtifact)
      .save([artifact('own-live', leaving), artifact('other-live', staying)]);
    const entry = (artifactId: string, authorId: number) => ({
      artifactId,
      list: 'votes',
      authorId,
      entryKey: '',
      value: '1',
      createdAt: now,
      updatedAt: now,
    });
    const entries = db.getRepository(AiArtifactEntry);
    await entries.insert([
      entry('own-live', staying),
      entry('other-live', leaving),
      entry('other-live', staying),
    ]);
    const images = db.getRepository(AiArtifactImage);
    await images.insert(
      ['own-live', 'other-live'].map(artifactId => ({
        artifactId,
        id: 'a',
        mediaType: 'image/png',
        data: 'x',
        createdAt: now,
      })),
    );
    expect(await service.deleteUser('leaving', 'Secret!123')).toBe('success');
    expect((await images.find()).map(row => row.artifactId)).toEqual(['other-live']);
    expect((await entries.find()).map(row => [row.artifactId, row.authorId])).toEqual([
      ['other-live', staying],
    ]);
  });

  it('removes the earlier revisions of the deleted account artifacts, trashed ones included', async () => {
    const leaving = await addUser('leaving');
    const staying = await addUser('staying');
    await db
      .getRepository(AiArtifact)
      .save([
        artifact('own-live', leaving),
        { ...artifact('own-trashed', leaving), deletedAt: now },
        artifact('other-live', staying),
      ]);
    await db.getRepository(AiArtifactVersion).insert(
      ['own-live', 'own-trashed', 'other-live'].map(artifactId => ({
        artifactId,
        revision: 1,
        title: 'old',
        content: {},
        savedAt: now,
      })),
    );

    expect(await service.deleteUser('leaving', 'Secret!123')).toBe('success');

    expect((await db.getRepository(AiArtifactVersion).find()).map(row => row.artifactId)).toEqual([
      'other-live',
    ]);
  });

  it('removes the comments on the deleted account artifacts and the notifications it received', async () => {
    const leaving = await addUser('leaving');
    const staying = await addUser('staying');
    await db
      .getRepository(AiArtifact)
      .save([artifact('own-live', leaving), artifact('other-live', staying)]);
    for (const [artifactKind, artifactId] of [
      ['ai_artifact', 'own-live'],
      ['ai_artifact', 'other-live'],
      ['report', 'own-live'],
    ]) {
      const id = `${artifactKind}:${artifactId}`;
      const author = { authorKind: 'user', aiGrantId: null, aiClientName: null, createdAt: now };
      await db.getRepository(ArtifactCommentThread).insert({
        id,
        artifactKind,
        artifactId,
        version: 1,
        anchorKind: 'whole',
        status: 'open',
        statusVersion: 0,
        createdBy: staying,
        ...author,
      });
      await db
        .getRepository(ArtifactComment)
        .insert({ id, threadId: id, authorId: staying, body: 'x', ...author });
      for (const recipientId of [leaving, staying])
        await db.getRepository(ArtifactCommentNotification).insert({
          id: `${id}:${recipientId}`,
          recipientId,
          organizationKey: 7,
          artifactKind,
          artifactId,
          threadId: id,
          event: 'thread.created',
          actorKind: 'user',
          actorId: staying,
          createdAt: now,
        });
    }

    expect(await service.deleteUser('leaving', 'Secret!123')).toBe('success');

    const ids = async (entity: any) =>
      (await db.getRepository(entity).find({ order: { id: 'ASC' } })).map((row: any) => row.id);
    const kept = ['ai_artifact:other-live', 'report:own-live'];
    expect(await ids(ArtifactCommentThread)).toEqual(kept);
    expect(await ids(ArtifactComment)).toEqual(kept);
    expect(await ids(ArtifactCommentNotification)).toEqual([
      `ai_artifact:other-live:${staying}`,
      `report:own-live:${leaving}`,
      `report:own-live:${staying}`,
    ]);
  });

  it('removes the share notices the deleted account received or was sent for its own artifacts', async () => {
    const leaving = await addUser('leaving');
    const staying = await addUser('staying');
    await db
      .getRepository(AiArtifact)
      .save([artifact('own-live', leaving), artifact('other-live', staying)]);
    const notice = (artifactId: string, recipientId: number) => ({
      id: `${artifactId}:${recipientId}`,
      recipientId,
      organizationKey: 7,
      artifactKind: 'ai_artifact',
      artifactId,
      threadId: null,
      event: 'artifact.shared',
      actorKind: 'user',
      actorId: artifactId === 'own-live' ? leaving : staying,
      createdAt: now,
    });
    await db
      .getRepository(ArtifactCommentNotification)
      .insert([
        notice('own-live', staying),
        notice('other-live', leaving),
        notice('other-live', staying),
      ]);

    expect(await service.deleteUser('leaving', 'Secret!123')).toBe('success');

    expect((await db.getRepository(ArtifactCommentNotification).find()).map(row => row.id)).toEqual(
      [`other-live:${staying}`],
    );
  });

  it('keeps the rows when the password is wrong', async () => {
    const owner = await addUser('owner');
    await db.getRepository(AiArtifact).save(artifact('kept', owner));

    expect(await service.deleteUser('owner', 'wrong-password')).toBe('Unauthorized');

    expect(await remaining()).toEqual(['kept']);
    expect(await db.getRepository(User).findOneBy({ id: owner })).not.toBeNull();
  });

  it('keeps the rows of an organization member, who must leave the organization first', async () => {
    const member = await addUser('member');
    await db
      .getRepository(EnterpriseMembership)
      .save({ userId: member, organizationId: 1, role: 'member', team: '' });
    await db.getRepository(AiArtifact).save(artifact('kept', member));

    await expect(service.deleteUser('member', 'Secret!123')).rejects.toBeInstanceOf(
      ConflictException,
    );

    expect(await remaining()).toEqual(['kept']);
    expect(await db.getRepository(User).findOneBy({ id: member })).not.toBeNull();
  });

  it('keeps the rows when deleting the account fails on a foreign key', async () => {
    const blocked = await addUser('blocked');
    await db.query('CREATE TABLE blocker ("userId" integer NOT NULL REFERENCES "user"(id))');
    await db.query('INSERT INTO blocker ("userId") VALUES (?)', [blocked]);
    await db
      .getRepository(AiArtifact)
      .save([
        artifact('own-live', blocked),
        { ...artifact('own-trashed', blocked), deletedAt: now },
      ]);

    await expect(service.deleteUser('blocked', 'Secret!123')).rejects.toBeInstanceOf(
      ConflictException,
    );

    expect(await remaining()).toEqual(['own-live', 'own-trashed']);
    expect(await db.getRepository(User).findOneBy({ id: blocked })).not.toBeNull();
  });
});

describe('UserService.deleteUser and file artifacts', () => {
  let db: DataSource, service: UserService, files: ArtifactsService, uploads: string;
  const previousRoot = process.env.FILE_UPLOAD_DIR;
  const pdf = (text: string) => ({
    originalname: `${text}.pdf`,
    mimetype: 'application/pdf',
    buffer: Buffer.from(`%PDF-1.4 ${text}`),
  });
  const addUser = async (userId: string) =>
    (
      await db.getRepository(User).save({
        userId,
        email: `${userId}@example.com`,
        password: hashPassword('Secret!123'),
      })
    ).id;
  const stored = async () => {
    const root = join(uploads, 'artifacts');
    const out: string[] = [];
    for (const dir of await readdir(root).catch(() => [] as string[]))
      for (const name of await readdir(join(root, dir))) out.push(`${dir}/${name}`);
    return out.sort();
  };
  const fileIds = async () =>
    (await db.getRepository(ArtifactFile).find({ order: { id: 'ASC' } })).map(row => row.id);
  const versionCount = () => db.getRepository(ArtifactFileVersion).count();

  beforeEach(async () => {
    uploads = await mkdtemp(join(tmpdir(), 'user-artifact-files-'));
    process.env.FILE_UPLOAD_DIR = uploads;
    db = await new DataSource({
      type: 'sqlite',
      database: ':memory:',
      entities: [
        User,
        UserMapping,
        EnterpriseMembership,
        AiArtifact,
        AiArtifactShare,
        AiArtifactTurn,
        AiArtifactVersion,
        AiArtifactEntry,
        AiArtifactImage,
        AiArtifactWeek,
        AiArtifactWeekReport,
        ...REPORT_COMMENT_ENTITIES,
        ...ARTIFACT_ENTITIES,
        ...ACCOUNT_ROW_ENTITIES,
        ...ACCOUNT_HOLDING_ENTITIES,
      ],
      synchronize: true,
    }).initialize();
    service = new UserService(
      db.getRepository(User),
      db.getRepository(UserMapping),
      {} as unknown as AuthService,
    );
    files = new ArtifactsService(db);
  });
  afterEach(async () => {
    await db.destroy();
    await rm(uploads, { recursive: true, force: true });
    if (previousRoot === undefined) delete process.env.FILE_UPLOAD_DIR;
    else process.env.FILE_UPLOAD_DIR = previousRoot;
  });

  it('stops serving the share link of a deleted account', async () => {
    const leaving = await addUser('leaving');
    const uploaded = await files.upload({ id: leaving }, pdf('shared'));
    const { token } = await files.createShare(uploaded.id, { id: leaving }, {});

    expect(await service.deleteUser('leaving', 'Secret!123')).toBe('success');

    await expect(files.sharedContent(token)).rejects.toBeInstanceOf(NotFoundException);
    await expect(files.sharedDetail(token)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('removes every file, version and stored byte of the deleted account, trashed files included, and nothing else', async () => {
    const leaving = await addUser('leaving');
    const staying = await addUser('staying');
    const live = await files.upload({ id: leaving }, pdf('live'));
    await files.replace(live.id, { id: leaving }, pdf('live-v2'), 1);
    const trashed = await files.upload({ id: leaving }, pdf('trashed'));
    await files.remove(trashed.id, { id: leaving }, trashed.revision);
    const kept = await files.upload({ id: staying }, pdf('kept'));

    expect(await service.deleteUser('leaving', 'Secret!123')).toBe('success');

    expect(await fileIds()).toEqual([kept.id]);
    expect(await versionCount()).toBe(1);
    expect(await stored()).toEqual([`${kept.id}/v1.pdf`]);
    expect((await files.content(kept.id, 1, { id: staying })).buffer.toString()).toBe(
      '%PDF-1.4 kept',
    );
  });

  it('keeps the files when the password is wrong', async () => {
    const owner = await addUser('owner');
    const uploaded = await files.upload({ id: owner }, pdf('kept'));

    expect(await service.deleteUser('owner', 'wrong-password')).toBe('Unauthorized');

    expect(await fileIds()).toEqual([uploaded.id]);
    expect(await stored()).toEqual([`${uploaded.id}/v1.pdf`]);
  });

  it('keeps the files when deleting the account fails on a foreign key', async () => {
    const blocked = await addUser('blocked');
    const uploaded = await files.upload({ id: blocked }, pdf('kept'));
    const { token } = await files.createShare(uploaded.id, { id: blocked }, {});
    await db.query('CREATE TABLE blocker ("userId" integer NOT NULL REFERENCES "user"(id))');
    await db.query('INSERT INTO blocker ("userId") VALUES (?)', [blocked]);

    await expect(service.deleteUser('blocked', 'Secret!123')).rejects.toBeInstanceOf(
      ConflictException,
    );

    expect(await fileIds()).toEqual([uploaded.id]);
    expect(await versionCount()).toBe(1);
    expect(await stored()).toEqual([`${uploaded.id}/v1.pdf`]);
    expect((await files.sharedContent(token)).buffer.toString()).toBe('%PDF-1.4 kept');
  });
});
