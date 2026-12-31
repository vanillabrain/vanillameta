// Loaded through the services, and ESM-only: Jest cannot read them.
jest.mock('../ai/ai.service', () => ({ AiService: class {} }));
jest.mock('@ai-sdk/provider', () => ({}));
jest.mock('@ai-sdk/anthropic', () => ({ createAnthropic: jest.fn() }));
jest.mock('@ai-sdk/openai', () => ({ createOpenAI: jest.fn() }));
jest.mock('@ai-sdk/openai-compatible', () => ({ createOpenAICompatible: jest.fn() }));
import { DataSource } from 'typeorm';
import { deniedAccess } from '../auth/capability-policy';
import { metadataTransaction } from '../common/metadata-work';
import { EnterpriseMembership } from '../enterprise/entities/enterprise-membership.entity';
import { REPORT_COMMENT_ENTITIES } from '../reports/report-comment.entity';
import { User } from '../user/entities/user.entity';
import { copyArtifact } from './ai-artifact-copy';
import { AiArtifactEntry } from './ai-artifact-entry.entity';
import { AiArtifactImage } from './ai-artifact-image.entity';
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

describe('a page that fails on the screen of a colleague', () => {
  let db: DataSource, artifacts: AiArtifactsService, sharing: AiArtifactSharingService;
  let owner: number, mate: number, stranger: number;
  let id: string;

  const person = async (name: string, role = 'viewer') => {
    const user = await db
      .getRepository(User)
      .save({ userId: name, email: `${name}@example.com`, password: 'x' });
    await db
      .getRepository(EnterpriseMembership)
      .insert({ userId: user.id, organizationId: ORG, role: role as any, team: '' });
    return user.id;
  };
  const seenByOwner = async () => ({
    screen: (await sharing.view(owner, id)).failedForOthers,
    ai: (await artifacts.get({ actorId: owner }, id)) as { failedForOthers?: boolean },
  });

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
    owner = await person('minji', 'editor');
    mate = await person('mate');
    stranger = await person('stranger');
    ({ id } = await artifacts.create({ actorId: owner }, ORG, {
      kind: 'html',
      title: 'Votes',
      content: { html: '<script>boom()</script>' },
    } as any));
    await sharing.share(owner, id, { recipientId: mate, permission: 'view' });
  });
  afterEach(() => db.destroy());

  it('tells the owner and their AI until the page changes, and nobody else', async () => {
    const before = await db.getRepository(AiArtifact).findOneByOrFail({ id });
    expect((await seenByOwner()).screen).toBe(false);
    expect((await seenByOwner()).ai).not.toHaveProperty('failedForOthers');

    await sharing.reportFailure(mate, id, { revision: 1 });
    await sharing.reportFailure(mate, id, { revision: 1 });

    expect(await seenByOwner()).toMatchObject({ screen: true, ai: { failedForOthers: true } });
    expect((await sharing.view(mate, id)).failedForOthers).toBe(false);
    // Only the number: not who, when or what.
    expect(await db.getRepository(AiArtifact).findOneByOrFail({ id })).toEqual({
      ...before,
      failedRevision: 1,
    });

    await artifacts.update(
      { actorId: owner },
      { id, expectedRevision: 1, content: { html: '<p>fixed</p>' } },
    );
    expect((await seenByOwner()).screen).toBe(false);
    // A screen that still showed the old page reports late.
    await sharing.reportFailure(mate, id, { revision: 1 });
    expect((await seenByOwner()).screen).toBe(false);
  });

  it('keeps telling the owner after an edit that leaves the page as it is', async () => {
    await sharing.reportFailure(mate, id, { revision: 1 });
    const content = { html: '<script>boom()</script>' };
    await artifacts.update({ actorId: owner }, { id, expectedRevision: 1, title: 'New' });
    await artifacts.update(
      { actorId: owner },
      { id, expectedRevision: 2, title: 'Newer', content },
    );
    expect((await seenByOwner()).screen).toBe(true);
  });

  it('takes no report from someone without an open share, nor one with more than the revision', async () => {
    for (const actor of [stranger, owner])
      await expect(sharing.reportFailure(actor, id, { revision: 1 })).rejects.toMatchObject({
        status: 404,
      });
    for (const body of [{ revision: 1, message: 'secret' }, { revision: 2 ** 31 }])
      await expect(sharing.reportFailure(mate, id, body)).rejects.toMatchObject({ status: 400 });
    await sharing.revoke(owner, id, String(mate));
    await expect(sharing.reportFailure(mate, id, { revision: 1 })).rejects.toMatchObject({
      status: 404,
    });
    expect((await seenByOwner()).screen).toBe(false);
  });

  it('starts a copy without the mark', async () => {
    await sharing.reportFailure(mate, id, { revision: 1 });
    const copy = await metadataTransaction(db, manager =>
      copyArtifact(manager, { id: owner, kind: 'user', clientName: null }, { id }),
    );
    expect((await sharing.view(owner, copy.id)).failedForOthers).toBe(false);
  });

  it('lets a person who may only read send it, and the comment to the owner', () => {
    for (const [controller, handler] of [
      ['AiArtifactsController', 'reportFailure'],
      ['AiArtifactCommentsController', 'createThread'],
    ])
      expect(
        deniedAccess({
          managed: true,
          controller,
          handler,
          method: 'POST',
          membership: { role: 'viewer' as any },
        }),
      ).toBeUndefined();
  });
});
