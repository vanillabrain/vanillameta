import { DataSource } from 'typeorm';
import { AiArtifact } from '../ai-artifacts/ai-artifact.entity';
import { AiArtifactLink } from '../ai-artifacts/ai-artifact-link.entity';
import { ARTIFACT_ENTITIES, ArtifactFile } from '../artifacts/artifact.entity';
import { Dashboard } from '../dashboard/entities/dashboard.entity';
import { DashboardShare } from '../dashboard/entities/dashboard_share.entity';
import { DashboardPublication } from '../dashboard/entities/dashboard-publication.entity';
import { StudioPublication } from '../dashboard-studio/entities/studio-publication.entity';
import { UserMapping } from '../user/entities/user-mapping.entity';
import { User } from '../user/entities/user.entity';
import { EnterpriseMembership } from './entities/enterprise-membership.entity';
import { closeOwnerLinks, openOwnerLinks } from './owner-links';

const FUTURE = '2099-12-31T23:59:59.999Z';
const PAST = '2001-01-01T00:00:00.000Z';

/**
 * The public links of one owner on a real SQLite DataSource: which rows a loss closes, which rows it
 * leaves alone, and which links a visitor can open before and after.
 */
describe('owner public links', () => {
  let db: DataSource;
  const now = new Date().toISOString();

  beforeAll(async () => {
    db = await new DataSource({
      type: 'sqlite',
      database: ':memory:',
      synchronize: true,
      entities: [
        User,
        UserMapping,
        EnterpriseMembership,
        Dashboard,
        DashboardShare,
        DashboardPublication,
        StudioPublication,
        AiArtifact,
        AiArtifactLink,
        ...ARTIFACT_ENTITIES,
      ],
    }).initialize();
  });
  afterAll(async () => {
    await db?.destroy();
  });

  beforeEach(async () => {
    for (const entity of [
      AiArtifactLink,
      AiArtifact,
      ArtifactFile,
      StudioPublication,
      DashboardPublication,
      DashboardShare,
      UserMapping,
      Dashboard,
      EnterpriseMembership,
      User,
    ] as const)
      await db.getRepository(entity).clear();
    await db.getRepository(User).save(
      [1, 2, 3, 4].map(id => ({
        id,
        userId: `account-${id}`,
        email: `account-${id}@example.invalid`,
        password: 'unused',
        active: true,
        authVersion: 0,
      })),
    );
    await db.getRepository(EnterpriseMembership).save([
      { userId: 1, organizationId: 1, role: 'admin', team: '' },
      { userId: 2, organizationId: 1, role: 'editor', team: '' },
      { userId: 3, organizationId: 1, role: 'editor', team: '' },
      { userId: 4, organizationId: 1, role: 'editor', team: '' },
    ]);
  });

  const token = (name: string) => name.padEnd(64, '0');
  const dashboard = async (id: number, owner: number, changes: Partial<Dashboard> = {}) => {
    await db
      .getRepository(Dashboard)
      .save({ id, title: `dash-${id}`, layout: '[]', delYn: 'N', ...changes });
    await db.getRepository(UserMapping).save({ dashboardId: id, userInfoId: owner });
  };
  const share = async (id: number, dashboardId: number, changes: Partial<DashboardShare> = {}) => {
    await db.getRepository(DashboardShare).save({
      id,
      uuid: `share-${id}`,
      shareYn: 'Y',
      shareToken: 'token',
      endDate: new Date(FUTURE),
      allowReuse: false,
      reuseVersion: 0,
      ...changes,
    });
    await db.getRepository(Dashboard).update({ id: dashboardId }, { shareId: id });
  };
  const publication = (dashboardId: number, publisherId: number | null, changes = {}) =>
    db.getRepository(DashboardPublication).save({
      dashboardId,
      uuid: `uuid-${dashboardId}`,
      publisherId,
      sourceId: null,
      version: 1,
      dashboardRevision: 'r1',
      snapshot: '{}',
      reuseDefinition: null,
      publishedAt: now,
      expiresAt: FUTURE,
      active: true,
      requestId: 'req',
      payloadDigest: 'digest',
      ...changes,
    });
  const studio = (tokenName: string, actorId: number, dashboardId: number, changes = {}) =>
    db.getRepository(StudioPublication).save({
      token: token(tokenName),
      actorId,
      dashboardId,
      sourceId: 1,
      version: 1,
      visibility: 'link',
      allowRemix: false,
      expiresAt: FUTURE,
      revokedAt: null,
      asOf: now,
      dataVersion: 'v',
      snapshot: '{}',
      remixTemplate: null,
      ...changes,
    });
  const file = (id: string, ownerId: number) =>
    db.getRepository(ArtifactFile).save({
      id,
      ownerId,
      organizationId: 1,
      kind: 'pdf',
      title: `file-${id}`,
      headVersion: 1,
      revision: 1,
      updatedAt: now,
      shareHash: id.padEnd(64, '1'),
      shareExpiresAt: null,
      shareAuthVersion: 0,
    });
  const aiLink = async (artifactId: string, ownerId: number) => {
    await db.getRepository(AiArtifact).save({
      id: artifactId,
      ownerId,
      organizationId: 1,
      kind: 'document',
      title: `ai-${artifactId}`,
      content: { markdown: '# x' },
      revision: 1,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    });
    await db.getRepository(AiArtifactLink).save({
      artifactId,
      tokenHash: artifactId.padEnd(64, '2'),
      ownerAuthVersion: 0,
      expiresAt: null,
      createdAt: now,
    });
  };
  const publicationOf = (dashboardId: number) =>
    db.getRepository(DashboardPublication).findOneByOrFail({ dashboardId });
  const studioOf = (tokenName: string) =>
    db.getRepository(StudioPublication).findOneByOrFail({ token: token(tokenName) });
  const shareOf = (id: number) => db.getRepository(DashboardShare).findOneByOrFail({ id });
  const fileOf = (id: string) => db.getRepository(ArtifactFile).findOneByOrFail({ id });
  const aiLinkOf = (artifactId: string) =>
    db.getRepository(AiArtifactLink).findOneBy({ artifactId });

  const close = (loss: 'grade' | 'account') => db.transaction(m => closeOwnerLinks(m, 2, loss));

  it('closes every link of the owner on a loss of grade, whatever the state of its dashboard', async () => {
    await dashboard(10, 2, { delYn: 'Y' });
    await share(10, 10);
    await dashboard(11, 2, { governed: true });
    await publication(11, null);
    await dashboard(12, 2, { assetActive: false });
    await studio('studio-empty-revoke', 2, 12, { revokedAt: '' });
    await file('file-a', 2);
    await aiLink('ai-a', 2);

    await close('grade');

    expect(await shareOf(10)).toMatchObject({
      shareYn: 'N',
      shareToken: '',
      endDate: null,
      reuseVersion: 1,
    });
    expect(await publicationOf(11)).toMatchObject({ active: false, version: 2 });
    expect((await studioOf('studio-empty-revoke')).revokedAt).toEqual(expect.any(String));
    expect((await studioOf('studio-empty-revoke')).revokedAt).not.toBe('');
    expect(await fileOf('file-a')).toMatchObject({ shareHash: null, shareExpiresAt: null });
    expect(await aiLinkOf('ai-a')).toBeNull();
  });

  it('keeps a colleague own publication open on a loss of grade and closes it on a switch-off', async () => {
    await dashboard(20, 2);
    await publication(20, 3);
    await studio('colleague-studio', 3, 20);

    await close('grade');
    expect(await publicationOf(20)).toMatchObject({ active: true, publisherId: 3 });
    expect((await studioOf('colleague-studio')).revokedAt).toBeNull();

    await close('account');
    expect(await publicationOf(20)).toMatchObject({ active: false });
    expect((await studioOf('colleague-studio')).revokedAt).toEqual(expect.any(String));
  });

  it('closes a publication with no publisher on a loss of grade, but not one that another owner made', async () => {
    await dashboard(21, 2);
    await dashboard(22, 4);
    await publication(21, null);
    await publication(22, null);

    await close('grade');

    expect(await publicationOf(21)).toMatchObject({ active: false });
    expect(await publicationOf(22)).toMatchObject({ active: true });
  });

  it('leaves the links of another person untouched, whatever the loss', async () => {
    await dashboard(30, 4);
    await share(30, 30);
    await publication(30, 4);
    await studio('other-studio', 4, 30);
    await file('file-other', 4);
    await aiLink('ai-other', 4);

    await close('account');
    await close('grade');

    expect(await shareOf(30)).toMatchObject({ shareYn: 'Y' });
    expect(await publicationOf(30)).toMatchObject({ active: true });
    expect((await studioOf('other-studio')).revokedAt).toBeNull();
    expect(await fileOf('file-other')).toMatchObject({ shareHash: expect.any(String) });
    expect(await aiLinkOf('ai-other')).not.toBeNull();
  });

  it('keeps a private Studio publication of the owner, which only the owner reads', async () => {
    await dashboard(40, 2);
    await studio('private-own', 2, 40, { visibility: 'private' });

    await close('account');

    expect((await studioOf('private-own')).revokedAt).toBeNull();
  });

  it('closes a dashboard share that is already off only once, and leaves its reuse version alone', async () => {
    await dashboard(50, 2);
    await share(50, 50, { shareYn: 'N', shareToken: '', endDate: null, reuseVersion: 4 });

    await close('grade');

    expect(await shareOf(50)).toMatchObject({ shareYn: 'N', reuseVersion: 4 });
  });

  describe('openOwnerLinks', () => {
    const open = (loss: 'grade' | 'account') => db.transaction(m => openOwnerLinks(m, 2, loss));

    it('lists the links a visitor can open now, for each kind, and nothing for the ones that are closed', async () => {
      await dashboard(60, 2, { title: 'Sales' });
      await share(60, 60);
      await publication(60, 2, { expiresAt: FUTURE });
      await dashboard(61, 2, { title: 'Trashed', delYn: 'Y' });
      await publication(61, 2);
      await dashboard(62, 2, { title: 'Expired' });
      await studio('expired-studio', 2, 62, { expiresAt: PAST });
      await file('file-open', 2);
      await aiLink('ai-open', 2);

      const links = await open('grade');

      expect(links).toEqual(
        expect.arrayContaining([
          { kind: 'dashboard', title: 'Sales', expiresAt: new Date(FUTURE).toISOString() },
          { kind: 'publication', title: 'Sales', expiresAt: FUTURE },
          { kind: 'file', title: 'file-file-open', expiresAt: null },
          { kind: 'ai_artifact', title: 'ai-ai-open', expiresAt: null },
        ]),
      );
      expect(links).toHaveLength(4);
    });

    it('lists every kind before the account is switched off, with what a colleague published on the dashboard', async () => {
      await dashboard(65, 2, { title: 'Sales' });
      await share(65, 65);
      await publication(65, 3);
      await studio('mine', 2, 65);
      await file('file-mine', 2);
      await aiLink('ai-mine', 2);

      expect((await open('account')).map(link => link.kind).sort()).toEqual([
        'ai_artifact',
        'dashboard',
        'file',
        'publication',
        'studio_publication',
      ]);
      expect((await open('grade')).map(link => link.kind)).not.toContain('publication');
    });

    it('lists what a colleague published before the account of a viewer is switched off, while that colleague may publish', async () => {
      await dashboard(67, 2, { title: 'Sales' });
      await share(67, 67);
      await publication(67, 3);
      await studio('of-3', 3, 67);
      await file('file-viewer', 2);
      await db.getRepository(EnterpriseMembership).update({ userId: 2 }, { role: 'viewer' });

      expect((await open('account')).map(link => link.kind).sort()).toEqual([
        'publication',
        'studio_publication',
      ]);
      expect(await open('grade')).toEqual([]);

      await db.getRepository(User).update({ id: 3 }, { active: false });
      expect(await open('account')).toEqual([]);
      await db.getRepository(User).update({ id: 3 }, { active: true });
      await db.getRepository(EnterpriseMembership).update({ userId: 3 }, { role: 'viewer' });
      expect(await open('account')).toEqual([]);
    });

    it.each([
      ['governed by the organization', { governed: true }],
      ['put away', { assetActive: false }],
      ['in the trash', { delYn: 'Y' }],
    ])('leaves out the links of a dashboard that is %s', async (_state, changes) => {
      await dashboard(68, 2, changes as Partial<Dashboard>);
      await share(68, 68);
      await publication(68, 2);
      await studio('state', 2, 68);

      expect(await open('account')).toEqual([]);
    });

    it('lists a publication with no publisher recorded as one of the dashboard owner', async () => {
      await dashboard(64, 2, { title: 'Sales' });
      await publication(64, null);

      expect((await open('grade')).map(link => link.kind)).toEqual(['publication']);
      expect((await open('account')).map(link => link.kind)).toEqual(['publication']);
    });

    it('leaves out a link that does not open any more: an earlier session, or a share without an end', async () => {
      await dashboard(66, 2);
      await share(66, 66, { endDate: null });
      await file('file-old', 2);
      await aiLink('ai-old', 2);
      await db.getRepository(User).update({ id: 2 }, { authVersion: 1 });

      expect(await open('account')).toEqual([]);
    });

    it('answers nothing for a viewer, a contributor or an inactive account', async () => {
      await dashboard(70, 2);
      await share(70, 70);
      await publication(70, 2);
      await file('file-x', 2);
      for (const role of ['viewer', 'contributor'] as const) {
        await db.getRepository(EnterpriseMembership).update({ userId: 2 }, { role });
        expect(await open('grade')).toEqual([]);
      }
      await db.getRepository(EnterpriseMembership).update({ userId: 2 }, { role: 'editor' });
      expect(await open('grade')).toHaveLength(3);

      await db.getRepository(User).update({ id: 2 }, { active: false });
      expect(await open('account')).toEqual([]);
    });
  });
});
