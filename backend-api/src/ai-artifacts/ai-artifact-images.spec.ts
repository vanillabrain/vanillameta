jest.mock('../bi/bi.service', () => ({ BiService: class {} }));
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { EnterpriseMembership } from '../enterprise/entities/enterprise-membership.entity';
import { REPORT_COMMENT_ENTITIES } from '../reports/report-comment.entity';
import { User } from '../user/entities/user.entity';
import { AiArtifactEntry } from './ai-artifact-entry.entity';
import { AiArtifactImage } from './ai-artifact-image.entity';
import { MAX_IMAGE_BYTES, MAX_KEPT, MAX_SHOWN, imagesOf } from './ai-artifact-images';
import { AiArtifactLink } from './ai-artifact-link.entity';
import { AiArtifactShare } from './ai-artifact-share.entity';
import { AiArtifactSharingService } from './ai-artifact-sharing.service';
import { AiArtifactTurn } from './ai-artifact-turn.entity';
import { AiArtifactVersion } from './ai-artifact-version.entity';
import { AiArtifactWeekReport } from './ai-artifact-week-report.entity';
import { AiArtifactWeek } from './ai-artifact-week.entity';
import { AiArtifact } from './ai-artifact.entity';
import { AiArtifactsService } from './ai-artifacts.service';

const png = (body: string | number, size = 0) =>
  Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    Buffer.from(String(body)),
    Buffer.alloc(size),
  ]).toString('base64');
const picture = (body: string | number, size = 0) =>
  imagesOf([{ name: `${body}.png`, data: png(body, size) }])[0];
const shows = (...ids: string[]) => ({
  markdown: ids.map(id => `![a](vm-image:${id})`).join('\n'),
});

describe('pictures sent with a request', () => {
  it('names the type by the bytes, and the same bytes always by the same id', () => {
    const jpeg = Buffer.from('ffd8ff00', 'hex').toString('base64');
    const webp = Buffer.from('RIFF0000WEBPVP8 ').toString('base64');
    const sent = imagesOf([
      { name: 'a.gif', data: png(1), mediaType: 'image/svg+xml', id: 'x' },
      { name: 'b', data: jpeg },
      { name: 'c', data: webp },
      { name: 'd', data: png(1) },
    ]);
    expect(sent.map(({ mediaType }) => mediaType)).toEqual([
      'image/png',
      'image/jpeg',
      'image/webp',
      'image/png',
    ]);
    expect(sent[0].id).toMatch(/^[0-9a-f]{16}$/);
    expect(sent[3].id).toBe(sent[0].id);
  });

  it.each([
    ['another type of file', [{ name: 'a.png', data: Buffer.from('<svg/>').toString('base64') }]],
    ['text that is not base64', [{ name: 'a.png', data: `${png(1)}"><script>` }]],
    ['a picture that is too large', [{ name: 'a.png', data: png(1, MAX_IMAGE_BYTES) }]],
    ['too much together', Array(4).fill({ name: 'a.png', data: png(1, 1_400_000) })],
    ['no list', 'x'],
  ])('refuses %s', (_, value) => {
    expect(() => imagesOf(value)).toThrow(BadRequestException);
  });
});

describe('pictures of an artifact', () => {
  let db: DataSource;
  let artifacts: AiArtifactsService;
  let sharing: AiArtifactSharingService;
  let owner: number;
  let mate: number;
  const [one, two, unused] = [picture('one'), picture('two'), picture('unused')];
  const url = (image: { data: string }) => `data:image/png;base64,${image.data}`;
  const kept = async () =>
    (await db.getRepository(AiArtifactImage).find()).map(({ id }) => id).sort();
  const make = (content: Record<string, unknown>, images = [one, unused]) =>
    artifacts.createOwn({ actorId: owner }, { kind: 'document', title: 'Plan', content, images });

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
    const person = async (userId: string) => {
      const { id } = await db
        .getRepository(User)
        .save({ userId, email: `${userId}@x.test`, password: 'x' });
      await db
        .getRepository(EnterpriseMembership)
        .save({ userId: id, organizationId: 1, role: 'editor' as any, status: 'active' as any });
      return id;
    };
    owner = await person('owner');
    mate = await person('mate');
  });
  afterEach(() => db.destroy());

  it('keeps only those the content shows, and gives them with it', async () => {
    const { id } = await make(shows(one.id));
    expect(await kept()).toEqual([one.id]);
    expect((await sharing.view(owner, id)).images).toEqual({ [one.id]: url(one) });
  });

  it('gives each version its own pictures, and the open link those of the published one', async () => {
    const { id } = await make(shows(one.id));
    const { token } = await sharing.createLink(owner, 0, id, {
      expiresAt: null,
      expectedRevision: 1,
    });
    await artifacts.update(
      { actorId: owner },
      { id, expectedRevision: 1, content: shows(two.id), images: [two] },
    );

    expect((await sharing.view(owner, id)).images).toEqual({ [two.id]: url(two) });
    expect((await sharing.version(owner, id, '1')).images).toEqual({ [one.id]: url(one) });
    expect((await sharing.readLink(token)).images).toEqual({ [one.id]: url(one) });
  });

  it('gives nothing for the id of a picture in another artifact', async () => {
    await make(shows(one.id));
    const second = await make(shows(one.id), []);
    expect((await sharing.view(owner, second.id)).images).toEqual({});
  });

  it('shows them to a colleague only while the artifact is shared', async () => {
    const { id } = await make(shows(one.id));
    await expect(sharing.view(mate, id)).rejects.toBeInstanceOf(NotFoundException);
    await sharing.share(owner, id, { recipientId: mate });
    expect((await sharing.view(mate, id)).images).toEqual({ [one.id]: url(one) });
  });

  it('adds nothing when the save is refused', async () => {
    const { id } = await make(shows(one.id));
    await expect(
      artifacts.update(
        { actorId: owner },
        { id, expectedRevision: 7, content: shows(two.id), images: [two] },
      ),
    ).rejects.toThrow();
    expect(await kept()).toEqual([one.id]);
  });

  it('takes the same picture again without a second copy', async () => {
    const { id } = await make(shows(one.id));
    await artifacts.update(
      { actorId: owner },
      { id, expectedRevision: 1, content: shows(one.id, two.id), images: [one, two] },
    );
    expect(await kept()).toEqual([one.id, two.id].sort());
  });

  it('refuses more than one revision may show and more than an artifact may keep, and saves nothing', async () => {
    const many = Array.from({ length: MAX_SHOWN.images + 1 }, (_, index) => picture(`${index}`));
    await expect(make(shows(...many.map(({ id }) => id)), many)).rejects.toMatchObject({
      response: { error: 'AI_ARTIFACT_IMAGES_FULL' },
    });
    expect(await db.getRepository(AiArtifact).count()).toBe(0);

    const { id } = await make(shows(one.id));
    await db.getRepository(AiArtifactImage).insert(
      Array.from({ length: MAX_KEPT - 1 }, (_, index) => ({
        artifactId: id,
        id: String(index).padStart(16, '0'),
        mediaType: 'image/png',
        data: 'x',
        createdAt: '',
      })),
    );
    const add = { id, expectedRevision: 1, content: shows(two.id), images: [two] };
    await expect(artifacts.update({ actorId: owner }, add)).rejects.toMatchObject({
      response: { error: 'AI_ARTIFACT_IMAGES_FULL' },
    });
    expect((await sharing.view(owner, id)).revision).toBe(1);
  });

  it('refuses a revision that brings too many kept pictures together', async () => {
    const ids = Array.from({ length: MAX_SHOWN.images + 1 }, (_, index) => picture(`${index}`));
    const half = ids.slice(0, 11);
    const { id } = await make(shows(...half.map(image => image.id)), half);
    const rest = ids.slice(11);
    const save = (expectedRevision: number, shown: typeof ids, images: typeof ids) =>
      artifacts.update(
        { actorId: owner },
        { id, expectedRevision, content: shows(...shown.map(image => image.id)), images },
      );
    await save(1, rest, rest);
    await expect(save(2, ids, [])).rejects.toMatchObject({
      response: { error: 'AI_ARTIFACT_IMAGES_FULL' },
    });
    await save(2, ids.slice(1), []);
    expect(Object.keys((await sharing.view(owner, id)).images)).toHaveLength(MAX_SHOWN.images);
  });

  it('counts a picture each time a page uses it, and no address that is none', async () => {
    const large = picture('large', 1_000_000);
    const uses = (count: number) => shows(...Array(count).fill(large.id));
    await expect(make(uses(40), [large])).rejects.toMatchObject({
      response: { error: 'AI_ARTIFACT_IMAGES_FULL' },
    });
    const unknown = Array.from({ length: 30 }, (_, index) => String(index).padStart(16, '0'));
    const { id } = await make(shows(...unknown, one.id));
    expect((await sharing.view(owner, id)).images).toEqual({ [one.id]: url(one) });
  });

  it('removes them with the artifact', async () => {
    const { id } = await make(shows(one.id));
    await artifacts.delete({ actorId: owner }, { id, expectedRevision: 1 });
    expect(await kept()).toEqual([]);
  });
});
