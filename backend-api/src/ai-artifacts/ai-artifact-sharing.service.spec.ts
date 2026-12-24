import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { EnterpriseMembership } from '../enterprise/entities/enterprise-membership.entity';
import { User } from '../user/entities/user.entity';
import { REPORT_COMMENT_ENTITIES } from '../reports/report-comment.entity';
import { AiArtifactShare } from './ai-artifact-share.entity';
import { AiArtifactSharingService } from './ai-artifact-sharing.service';
import { AiArtifactVersion } from './ai-artifact-version.entity';
import { AiArtifact } from './ai-artifact.entity';
import { AiArtifactsService } from './ai-artifacts.service';

const ORG = 7;
const OTHER_ORG = 8;

describe('AI artifact sharing', () => {
  let db: DataSource, artifacts: AiArtifactsService, sharing: AiArtifactSharingService;
  let owner: number, mate: number, admin: number, peer: number, outsider: number, loner: number;
  let otherAdmin: number;
  let artifactId: string;

  const person = async (name: string, role?: string, organizationId = ORG) => {
    const user = await db
      .getRepository(User)
      .save({ userId: name, email: `${name}@example.com`, password: 'x' });
    if (role)
      await db
        .getRepository(EnterpriseMembership)
        .insert({ userId: user.id, organizationId, role: role as any, team: `${name}-team` });
    return user.id;
  };
  const setUser = (id: number, patch: Partial<User>) => db.getRepository(User).update(id, patch);
  const setMember = (userId: number, patch: Partial<EnterpriseMembership>) =>
    db.getRepository(EnterpriseMembership).update({ userId }, patch as any);
  const rows = () => db.getRepository(AiArtifactShare).count();

  beforeEach(async () => {
    db = await new DataSource({
      type: 'sqlite',
      database: ':memory:',
      entities: [
        User,
        EnterpriseMembership,
        AiArtifact,
        AiArtifactShare,
        AiArtifactVersion,
        ...REPORT_COMMENT_ENTITIES,
      ],
      synchronize: true,
    }).initialize();
    artifacts = new AiArtifactsService(db.getRepository(AiArtifact));
    sharing = new AiArtifactSharingService(db.getRepository(AiArtifactShare));
    owner = await person('owner', 'editor');
    mate = await person('mate', 'viewer');
    admin = await person('boss', 'admin');
    peer = await person('peer', 'contributor');
    outsider = await person('outsider', 'editor', OTHER_ORG);
    otherAdmin = await person('other-boss', 'admin', OTHER_ORG);
    loner = await person('loner');
    artifactId = (
      await artifacts.create({ actorId: owner }, ORG, {
        kind: 'document',
        title: 'Plan',
        content: { markdown: '# Plan' },
      })
    ).id;
  });
  afterEach(() => db.destroy());

  const shareWithMate = () => sharing.share(owner, artifactId, { recipientId: mate });

  it('lets the owner share what they made on the screen, and an account without an organization keep it', async () => {
    const input = { kind: 'document', title: 'Mine', content: { markdown: 'x' } };
    const mine = await artifacts.createOwn({ actorId: owner }, input);
    const alone = await artifacts.createOwn({ actorId: loner }, input);

    await sharing.share(owner, mine.id, { recipientId: mate });
    expect(await sharing.view(mate, mine.id)).toMatchObject({
      title: 'Mine',
      ownership: 'received',
    });
    expect(await sharing.view(loner, alone.id)).toMatchObject({
      ownership: 'owned',
      canShare: false,
    });
  });

  it('does not show the team a moved recipient has in another organization', async () => {
    await shareWithMate();
    await setMember(mate, { organizationId: OTHER_ORG, team: 'their-new-team' });

    expect((await sharing.shares(owner, artifactId)).items).toEqual([
      expect.objectContaining({ recipientId: mate, team: '', status: 'suspended' }),
    ]);
  });

  it('tells the screen whether the owner may still delete', async () => {
    await expect(sharing.view(owner, artifactId)).resolves.toMatchObject({ canDelete: true });
    await setMember(owner, { role: 'viewer' as any });
    await expect(sharing.view(owner, artifactId)).resolves.toMatchObject({ canDelete: false });
    await setMember(owner, { role: 'editor' as any });
    await shareWithMate();
    await expect(sharing.view(mate, artifactId)).resolves.toMatchObject({ canDelete: false });
  });

  it('lets the recipient find and read a shared artifact', async () => {
    await shareWithMate();

    expect((await sharing.shared(mate)).items).toEqual([
      expect.objectContaining({ id: artifactId, title: 'Plan', ownerName: 'owner' }),
    ]);
    await expect(sharing.view(mate, artifactId)).resolves.toMatchObject({
      content: { markdown: '# Plan' },
      ownership: 'received',
      ownerName: 'owner',
      canShare: false,
    });
    await expect(sharing.view(owner, artifactId)).resolves.toMatchObject({
      ownership: 'owned',
      canShare: true,
    });
  });

  it('shows nothing to people it was not shared with, administrators included', async () => {
    await shareWithMate();

    for (const stranger of [admin, peer, outsider, loner]) {
      await expect(sharing.view(stranger, artifactId)).rejects.toThrow(NotFoundException);
      expect((await sharing.shared(stranger)).items).toEqual([]);
    }
  });

  it('does not let a recipient change or delete the artifact', async () => {
    await shareWithMate();

    await expect(
      artifacts.update({ actorId: mate }, { id: artifactId, expectedRevision: 1, title: 'x' }),
    ).rejects.toThrow(NotFoundException);
    await expect(
      artifacts.delete({ actorId: mate }, { id: artifactId, expectedRevision: 1 }),
    ).rejects.toThrow(NotFoundException);
    await expect(sharing.share(mate, artifactId, { recipientId: peer })).rejects.toThrow(
      NotFoundException,
    );
    await expect(sharing.shares(mate, artifactId)).rejects.toThrow(NotFoundException);
    await expect(sharing.peers(mate, artifactId, {})).rejects.toThrow(NotFoundException);
  });

  it('refuses a recipient outside the organization, inactive, or the owner', async () => {
    await setUser(peer, { active: false });

    for (const recipientId of [outsider, loner, peer, owner, 999999])
      await expect(sharing.share(owner, artifactId, { recipientId })).rejects.toThrow(
        BadRequestException,
      );
    await expect(sharing.share(owner, artifactId, { recipientId: 'x' })).rejects.toThrow(
      BadRequestException,
    );
    expect(await rows()).toBe(0);
  });

  it('refuses an owner whose grade may not share', async () => {
    await setMember(owner, { role: 'contributor' });

    await expect(shareWithMate()).rejects.toThrow(ForbiddenException);
    await expect(sharing.view(owner, artifactId)).resolves.toMatchObject({ canShare: false });
    expect(await rows()).toBe(0);
  });

  it.each<[string, () => Promise<unknown>]>([
    ['the recipient session epoch moved', () => setUser(mate, { authVersion: 1 })],
    ['the owner session epoch moved', () => setUser(owner, { authVersion: 1 })],
    ['the recipient was deactivated', () => setUser(mate, { active: false })],
    ['the owner was deactivated', () => setUser(owner, { active: false })],
    ['the recipient moved organization', () => setMember(mate, { organizationId: OTHER_ORG })],
    ['the owner left', () => db.getRepository(EnterpriseMembership).delete({ userId: owner })],
    ['the recipient role is unknown', () => setMember(mate, { role: 'ghost' as any })],
  ])('stops opening the share when %s', async (_name, change) => {
    await shareWithMate();
    await change();

    await expect(sharing.view(mate, artifactId)).rejects.toThrow(NotFoundException);
    expect((await sharing.shared(mate)).items).toEqual([]);
    expect((await sharing.adminShares(admin)).items).toEqual([
      expect.objectContaining({ recipientId: mate, status: 'suspended' }),
    ]);
  });

  it('opens again when the owner shares again after the epoch moved', async () => {
    await shareWithMate();
    await setUser(mate, { authVersion: 3 });
    expect((await sharing.shares(owner, artifactId)).items).toEqual([
      expect.objectContaining({ recipientId: mate, userId: 'mate', status: 'suspended' }),
    ]);

    await shareWithMate();

    expect((await sharing.shares(owner, artifactId)).items).toEqual([
      expect.objectContaining({ recipientId: mate, status: 'active' }),
    ]);
    await expect(sharing.view(mate, artifactId)).resolves.toMatchObject({ id: artifactId });
    expect(await rows()).toBe(1);
  });

  it.each(['owner', 'administrator'])('closes at once when the %s revokes', async who => {
    await shareWithMate();

    await sharing.revoke(who === 'owner' ? owner : admin, artifactId, String(mate));

    await expect(sharing.view(mate, artifactId)).rejects.toThrow(NotFoundException);
    expect(await rows()).toBe(0);
  });

  it('refuses revocation by anyone else', async () => {
    await shareWithMate();

    for (const stranger of [mate, peer, otherAdmin, outsider, loner])
      await expect(sharing.revoke(stranger, artifactId, String(mate))).rejects.toThrow(
        NotFoundException,
      );
    await expect(sharing.revoke(owner, artifactId, 'abc')).rejects.toThrow(BadRequestException);
    expect(await rows()).toBe(1);
  });

  it('never hands a recipient content from before the share was opened', async () => {
    const read = db.manager.findOne.bind(db.manager);
    // The owner replaces the content and shares it right after the recipient's first read.
    jest.spyOn(db.manager, 'findOne').mockImplementationOnce(async (...args: [any, any]) => {
      const stale = await read(...args);
      await artifacts.update(
        { actorId: owner },
        { id: artifactId, expectedRevision: 1, content: { markdown: '# Cleaned' } },
      );
      await shareWithMate();
      return stale;
    });

    await expect(sharing.view(mate, artifactId)).resolves.toMatchObject({
      revision: 2,
      content: { markdown: '# Cleaned' },
    });
  });

  it('removes the shares when the artifact is deleted', async () => {
    await shareWithMate();

    await artifacts.delete({ actorId: owner }, { id: artifactId, expectedRevision: 1 });

    expect(await rows()).toBe(0);
    await expect(sharing.view(mate, artifactId)).rejects.toThrow(NotFoundException);
    await expect(sharing.view(owner, artifactId)).rejects.toThrow(NotFoundException);
    expect((await sharing.adminShares(admin)).items).toEqual([]);
  });

  it('keeps the shares when the delete is refused', async () => {
    await shareWithMate();

    await expect(
      artifacts.delete({ actorId: owner }, { id: artifactId, expectedRevision: 9 }),
    ).rejects.toThrow('revision mismatch');

    expect(await rows()).toBe(1);
  });

  it('finds teammates for the owner only inside the organization', async () => {
    await setUser(admin, { active: false });

    const all = await sharing.peers(owner, artifactId, {});
    expect(all.items.map(item => item.userId)).toEqual(['mate', 'peer']);
    expect(all.nextCursor).toBeNull();
    expect((await sharing.peers(owner, artifactId, { q: 'peer-team' })).items).toEqual([
      { id: peer, userId: 'peer', team: 'peer-team' },
    ]);
    expect((await sharing.peers(owner, artifactId, { q: '%' })).items).toEqual([]);
  });

  it('lists the organization shares for its administrators only', async () => {
    await shareWithMate();

    expect((await sharing.adminShares(admin)).items).toEqual([
      expect.objectContaining({
        artifactId,
        title: 'Plan',
        ownerName: 'owner',
        recipientId: mate,
        recipientName: 'mate',
        status: 'active',
      }),
    ]);
    expect((await sharing.adminShares(otherAdmin)).items).toEqual([]);
    for (const stranger of [owner, mate, loner])
      await expect(sharing.adminShares(stranger)).rejects.toThrow(ForbiddenException);
  });

  it('stops at 50 recipients but lets an existing one be shared again', async () => {
    await db.getRepository(AiArtifactShare).insert(
      Array.from({ length: 50 }, (_, index) => ({
        artifactId,
        recipientId: 1000 + index,
        ownerAuthVersion: 0,
        recipientAuthVersion: 0,
        createdAt: new Date().toISOString(),
      })),
    );

    await expect(shareWithMate()).rejects.toThrow(BadRequestException);

    await db.getRepository(AiArtifactShare).delete({ artifactId, recipientId: 1000 });
    await shareWithMate();
    await expect(shareWithMate()).resolves.toBeDefined();
    expect(await rows()).toBe(50);
  });

  const revise = (expectedRevision: number, markdown: string, title?: string) =>
    artifacts.update(
      { actorId: owner },
      { id: artifactId, expectedRevision, content: { markdown }, title },
    );

  it('lists and opens the earlier revisions for the owner', async () => {
    await expect(sharing.versions(owner, artifactId)).resolves.toEqual({ items: [], limit: 100 });
    await revise(1, '# two', 'Second');
    await revise(2, '# three');

    const { items } = await sharing.versions(owner, artifactId);
    expect(items).toEqual([
      { revision: 2, title: 'Second', savedAt: expect.any(String) },
      { revision: 1, title: 'Plan', savedAt: expect.any(String) },
    ]);
    await expect(sharing.version(owner, artifactId, '1')).resolves.toEqual({
      revision: 1,
      kind: 'document',
      title: 'Plan',
      content: { markdown: '# Plan' },
      savedAt: items[1].savedAt,
    });
  });

  it('answers 404 for the current revision and for one that never existed, 400 for nonsense', async () => {
    await revise(1, '# two');

    await expect(sharing.version(owner, artifactId, '2')).rejects.toBeInstanceOf(NotFoundException);
    await expect(sharing.version(owner, artifactId, '9')).rejects.toBeInstanceOf(NotFoundException);
    for (const revision of ['0', '-1', '1.5', 'x', '', '9999999999'])
      await expect(sharing.version(owner, artifactId, revision)).rejects.toBeInstanceOf(
        BadRequestException,
      );
  });

  it('shows earlier revisions to nobody but the owner, recipients and administrators included', async () => {
    await revise(1, '# two');
    await shareWithMate();
    await expect(sharing.view(mate, artifactId)).resolves.toMatchObject({ ownership: 'received' });

    for (const actor of [mate, admin, peer, outsider]) {
      await expect(sharing.versions(actor, artifactId)).rejects.toBeInstanceOf(NotFoundException);
      await expect(sharing.version(actor, artifactId, '1')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    }
  });

  it('has no revisions to show once the artifact is deleted', async () => {
    await revise(1, '# two');
    await artifacts.delete({ actorId: owner }, { id: artifactId, expectedRevision: 2 });

    await expect(sharing.versions(owner, artifactId)).rejects.toBeInstanceOf(NotFoundException);
    await expect(sharing.version(owner, artifactId, '1')).rejects.toBeInstanceOf(NotFoundException);
  });
});
