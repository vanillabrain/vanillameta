// Loaded through the services, and ESM-only: Jest cannot read them.
jest.mock('../ai/ai.service', () => ({ AiService: class {} }));
jest.mock('@ai-sdk/provider', () => ({}));
jest.mock('@ai-sdk/anthropic', () => ({ createAnthropic: jest.fn() }));
jest.mock('@ai-sdk/openai', () => ({ createOpenAI: jest.fn() }));
jest.mock('@ai-sdk/openai-compatible', () => ({ createOpenAICompatible: jest.fn() }));
import { DataSource } from 'typeorm';
import { metadataTransaction } from '../common/metadata-work';
import { EnterpriseMembership } from '../enterprise/entities/enterprise-membership.entity';
import { CommentNotificationService } from '../reports/comment-notification.service';
import { REPORT_COMMENT_ENTITIES } from '../reports/report-comment.entity';
import { User } from '../user/entities/user.entity';
import { copyArtifact } from './ai-artifact-copy';
import { AiArtifactEntry } from './ai-artifact-entry.entity';
import { AiArtifactImage } from './ai-artifact-image.entity';
import { imagesOf } from './ai-artifact-images';
import { AiArtifactLink } from './ai-artifact-link.entity';
import { AiArtifactShare } from './ai-artifact-share.entity';
import { AiArtifactSharingService } from './ai-artifact-sharing.service';
import { AiArtifactTurn } from './ai-artifact-turn.entity';
import { AiArtifactVersion } from './ai-artifact-version.entity';
import { AiArtifactWeekReport } from './ai-artifact-week-report.entity';
import { AiArtifactWeek } from './ai-artifact-week.entity';
import { AiArtifact } from './ai-artifact.entity';
import { AiArtifactsService } from './ai-artifacts.service';

const ORG = 7;
const picture = (last: string) =>
  imagesOf([
    { name: 'a.png', data: Buffer.from(`89504e470d0a1a0a${last}`, 'hex').toString('base64') },
  ])[0];

describe('copying an AI artifact', () => {
  let db: DataSource, artifacts: AiArtifactsService, sharing: AiArtifactSharingService;
  let bell: CommentNotificationService;
  let owner: number, mate: number, stranger: number;
  let id: string;
  const [shown, dropped] = [picture('01'), picture('02')];

  const person = async (name: string, role = 'editor') => {
    const user = await db
      .getRepository(User)
      .save({ userId: name, email: `${name}@example.com`, password: 'x' });
    await db
      .getRepository(EnterpriseMembership)
      .insert({ userId: user.id, organizationId: ORG, role: role as any, team: '' });
    return user.id;
  };
  const copy = (
    actorId: number,
    artifactId = id,
    organizationId?: number,
    kind: 'user' | 'ai' = 'user',
  ) =>
    metadataTransaction(db, manager =>
      copyArtifact(
        manager,
        { id: actorId, kind, clientName: null },
        { id: artifactId, organizationId },
      ),
    );
  const share = (permission: 'view' | 'edit' = 'view') =>
    sharing.share(owner, id, { recipientId: mate, permission });
  const notices = async (actorId: number) =>
    (await bell.list({ id: actorId, authVersion: 0 } as any)).items;

  beforeEach(async () => {
    db = await new DataSource({
      type: 'sqlite',
      database: ':memory:',
      entities: [
        User,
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
      ],
      synchronize: true,
    }).initialize();
    artifacts = new AiArtifactsService(db.getRepository(AiArtifact));
    sharing = new AiArtifactSharingService(db.getRepository(AiArtifactShare), {
      canReadMetric: async () => false,
      canReadKeptNumber: async () => false,
    });
    bell = new CommentNotificationService(db, {} as any);
    owner = await person('minji');
    mate = await person('mate');
    stranger = await person('stranger');
    ({ id } = await artifacts.create({ actorId: owner }, ORG, {
      kind: 'document',
      title: '주간 보고',
      content: { markdown: `![](vm-image:${shown.id}) ![](vm-image:${dropped.id})` },
      images: [shown, dropped],
    } as any));
    await artifacts.update(
      { actorId: owner },
      { id, expectedRevision: 1, content: { markdown: `본문 ![](vm-image:${shown.id})` } },
    );
  });
  afterEach(() => db.destroy());

  it('gives the reader their own copy of what is shown now, with its pictures and where it came from', async () => {
    await share();
    await db.getRepository(AiArtifactEntry).insert({
      artifactId: id,
      list: 'votes',
      entryKey: '',
      authorId: owner,
      value: '1',
      createdAt: 't',
      updatedAt: 't',
    });
    const made = await copy(mate);

    const seen = await sharing.view(mate, made.id);
    expect(seen).toMatchObject({
      title: '주간 보고 사본',
      revision: 1,
      ownership: 'owned',
      content: { markdown: `본문 ![](vm-image:${shown.id})` },
      copiedFrom: { title: '주간 보고', ownerName: 'minji' },
    });
    expect(Object.keys(seen.images)).toEqual([shown.id]);
    const kept = { artifactId: made.id };
    expect(await db.getRepository(AiArtifactImage).countBy(kept)).toBe(1);
    expect(await db.getRepository(AiArtifactVersion).countBy(kept)).toBe(0);
    expect(await db.getRepository(AiArtifactEntry).countBy(kept)).toBe(0);
    expect(await db.getRepository(AiArtifactShare).countBy(kept)).toBe(0);
    await expect(sharing.view(owner, made.id)).rejects.toMatchObject({ status: 404 });
  });

  it('keeps the copy as it is when the original changes, is taken back or is deleted', async () => {
    await share();
    const made = await copy(mate);
    await artifacts.update({ actorId: owner }, { id, expectedRevision: 2, title: 'New' });
    await sharing.revoke(owner, id, String(mate));
    await artifacts.delete({ actorId: owner }, { id, expectedRevision: 3 });

    const seen = await sharing.view(mate, made.id);
    expect(seen.copiedFrom).toEqual({ title: '주간 보고', ownerName: 'minji' });
    expect(Object.keys(seen.images)).toEqual([shown.id]);
    // A metric that changed before the copy was made is no news there.
    const { createdAt } = await db.getRepository(AiArtifact).findOneByOrFail({ id: made.id });
    expect(seen.createdAt).toBe(createdAt);
    await db.getRepository(EnterpriseMembership).delete({ userId: owner });
    await db.getRepository(User).delete(owner);
    expect((await sharing.view(mate, made.id)).copiedFrom).toEqual({
      title: '주간 보고',
      ownerName: null,
    });
  });

  it('turns viewers away once the owner turned copying off, but not those who may edit', async () => {
    await share();
    await expect(sharing.setCopyable(mate, id, { copyable: false })).rejects.toMatchObject({
      status: 404,
    });
    await sharing.setCopyable(owner, id, { copyable: false });

    expect(await sharing.view(mate, id)).toMatchObject({ canCopy: false });
    await expect(copy(mate)).rejects.toMatchObject({
      status: 403,
      response: { error: 'AI_ARTIFACT_COPYING_OFF' },
    });
    await share('edit');
    expect(await sharing.view(mate, id)).toMatchObject({ canCopy: true });
    await expect(copy(mate)).resolves.toMatchObject({ ownerId: mate });
    await expect(copy(owner)).resolves.toMatchObject({ ownerId: owner });
  });

  it('lets an owner without a sharing grade turn copying off, not on', async () => {
    await db
      .getRepository(EnterpriseMembership)
      .update({ userId: owner }, { role: 'viewer' as any });
    await sharing.setCopyable(owner, id, { copyable: false });
    expect((await sharing.shares(owner, id)).copyable).toBe(false);
    await expect(sharing.setCopyable(owner, id, { copyable: true })).rejects.toMatchObject({
      status: 403,
    });
  });

  it('answers 404 to someone without an open share, and outside the organization of a connection', async () => {
    await expect(copy(stranger)).rejects.toMatchObject({ status: 404 });
    await share();
    await expect(copy(mate, id, ORG + 1)).rejects.toMatchObject({ status: 404 });
    await sharing.revoke(owner, id, String(mate));
    await expect(copy(mate)).rejects.toMatchObject({ status: 404 });
    expect(await db.getRepository(AiArtifact).count()).toBe(1);
  });

  it('tells the owner who copied it, and nobody else', async () => {
    await share();
    await copy(mate);
    await copy(owner);

    expect(await notices(owner)).toEqual([
      expect.objectContaining({
        event: 'artifact.copied',
        artifactId: id,
        threadId: null,
        role: 'owner',
        title: '주간 보고',
        actor: expect.objectContaining({ userId: 'mate' }),
      }),
    ]);
    expect((await notices(mate)).map(item => item.event)).toEqual(['artifact.shared']);
  });

  it('names the colleague also on a copy of the copy, and nobody on a copy of my own', async () => {
    await share();
    const second = await copy(mate, (await copy(mate)).id);
    expect((await sharing.view(mate, second.id)).copiedFrom).toEqual({
      title: '주간 보고',
      ownerName: 'minji',
    });
    expect((await sharing.view(owner, (await copy(owner)).id)).copiedFrom).toBeNull();
  });

  it('keeps a copy of my own in the organization it was made in, after I moved to another', async () => {
    await share();
    const made = await copy(mate);
    await db
      .getRepository(EnterpriseMembership)
      .update({ userId: mate }, { organizationId: ORG + 1 });

    expect((await copy(mate, made.id)).organizationId).toBe(ORG);
    const again = await copy(mate, made.id, ORG + 1);
    expect(again.organizationId).toBe(ORG);
    const neighbour = await person('neighbour');
    await db
      .getRepository(EnterpriseMembership)
      .update({ userId: neighbour }, { organizationId: ORG + 1 });
    await expect(sharing.share(mate, again.id, { recipientId: neighbour })).rejects.toMatchObject({
      status: expect.any(Number),
    });
  });

  it('counts who made the copy, and the original as opened by the person it was shared with', async () => {
    const events = async (artifactId: string) =>
      (await db.getRepository(AiArtifactWeek).findBy({ artifactId })).map(row => row.event).sort();
    await copy(owner);
    expect(await events(id)).not.toContain('opened');
    await share();
    expect(await events((await copy(mate, id, ORG, 'ai')).id)).toEqual(['made_mcp']);
    expect(await events((await copy(mate)).id)).toEqual(['made_app']);
    expect(await events(id)).toContain('opened');
  });

  it('keeps a title at the longest length whole', async () => {
    await artifacts.update(
      { actorId: owner },
      { id, expectedRevision: 2, title: '가' + '😀'.repeat(99) },
    );
    const { title } = await copy(owner);
    expect(title.length).toBeLessThanOrEqual(200);
    expect(title.endsWith('😀 사본')).toBe(true);
    expect(title).toBe(Buffer.from(title).toString());
  });
});
