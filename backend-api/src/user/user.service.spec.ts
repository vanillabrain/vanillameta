import { ConflictException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { getRepositoryToken } from '@nestjs/typeorm';
import { UserService } from './user.service';
import { AuthService } from '../auth/auth.service';
import { User } from './entities/user.entity';
import { UserMapping } from './entities/user-mapping.entity';
import { AiArtifact } from '../ai-artifacts/ai-artifact.entity';
import { EnterpriseMembership } from '../enterprise/entities/enterprise-membership.entity';
import { hashPassword } from '../utils/password.util';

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
      entities: [User, UserMapping, EnterpriseMembership, AiArtifact],
      synchronize: true,
    }).initialize();
    service = new UserService(
      db.getRepository(User),
      db.getRepository(UserMapping),
      {} as unknown as AuthService,
    );
  });
  afterEach(() => db.destroy());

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
