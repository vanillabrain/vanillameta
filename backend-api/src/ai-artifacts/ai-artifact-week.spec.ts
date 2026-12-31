jest.mock('../bi/bi.service', () => ({ BiService: class {} }));
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DataSource } from 'typeorm';
import { AiUsageLedger } from '../usage/entities/ai-usage-ledger.entity';
import { EnterpriseMembership } from '../enterprise/entities/enterprise-membership.entity';
import { REPORT_COMMENT_ENTITIES } from '../reports/report-comment.entity';
import { User } from '../user/entities/user.entity';
import { AiArtifactLink } from './ai-artifact-link.entity';
import { AiArtifactShare } from './ai-artifact-share.entity';
import { AiArtifactSharingService } from './ai-artifact-sharing.service';
import { AiArtifactTurn } from './ai-artifact-turn.entity';
import { AiArtifactVersion } from './ai-artifact-version.entity';
import { AiArtifactEntry } from './ai-artifact-entry.entity';
import { AiArtifactImage } from './ai-artifact-image.entity';
import { AiArtifactWeekReport } from './ai-artifact-week-report.entity';
import { AiArtifactWeek, recordArtifactEvent, weekOf } from './ai-artifact-week.entity';
import { AiArtifact } from './ai-artifact.entity';
import { AiArtifactsService } from './ai-artifacts.service';

const ORG = 7;
const MEASURES = readFileSync(join(__dirname, '../../../scripts/measure-goals.sql'), 'utf8');

describe('weekly record of what happened to artifacts', () => {
  let db: DataSource, artifacts: AiArtifactsService, sharing: AiArtifactSharingService;
  let ann: number, ben: number, cat: number;
  const person = async (name: string, role: string) => {
    const { id } = await db
      .getRepository(User)
      .save({ userId: name, email: `${name}@example.com`, password: 'x' });
    await db
      .getRepository(EnterpriseMembership)
      .insert({ userId: id, organizationId: ORG, role: role as never, team: 't' });
    return id;
  };
  const page = (html = '<p>x</p>') => ({ kind: 'html', title: 'Page', content: { html } });
  const events = async (artifactId: string) =>
    (await db.getRepository(AiArtifactWeek).findBy({ artifactId })).map(row => row.event).sort();
  const measure = async (name: string) =>
    (await db.query(MEASURES))
      .filter(row => row.measure === name)
      .map(({ matched, total }) => [Number(matched), Number(total)]);

  beforeEach(async () => {
    db = await new DataSource({
      type: 'sqlite',
      database: ':memory:',
      entities: [
        User,
        EnterpriseMembership,
        AiUsageLedger,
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
    ann = await person('ann', 'editor');
    ben = await person('ben', 'editor');
    cat = await person('cat', 'viewer');
  });
  afterEach(() => db.destroy());

  it('starts a week on Monday, across months and years', () => {
    expect(weekOf(new Date('2026-12-28T00:00:00Z'))).toBe('2026-12-28');
    expect(weekOf(new Date('2027-01-03T23:59:59Z'))).toBe('2026-12-28');
    expect(weekOf(new Date('2027-01-04T00:00:00Z'))).toBe('2027-01-04');
  });

  it('keeps one row a week for each kind of event', async () => {
    for (const day of ['2026-12-28', '2026-12-30', '2027-01-04'])
      await recordArtifactEvent(db.manager, 'one', 'shared', new Date(`${day}T09:00:00Z`));
    expect(
      (await db.getRepository(AiArtifactWeek).find({ order: { week: 'ASC' } })).map(row => [
        row.week,
        row.event,
      ]),
    ).toEqual([
      ['2026-12-28', 'shared'],
      ['2027-01-04', 'shared'],
    ]);
  });

  it('tells what was made on the screen from what an outside AI made', async () => {
    const own = await artifacts.createOwn({ actorId: ann }, page());
    const outside = await artifacts.create({ actorId: ann }, ORG, page());
    expect([await events(own.id), await events(outside.id)]).toEqual([['made_app'], ['made_mcp']]);
    expect(await measure('made_by_mcp')).toEqual([[1, 2]]);
  });

  it('records an opening by the person it was shared with, not by the owner or a stranger', async () => {
    const { id } = await artifacts.createOwn({ actorId: ann }, page());
    await sharing.share(ann, id, { recipientId: cat });
    await sharing.view(ann, id);
    await expect(sharing.view(ben, id)).rejects.toThrow();
    expect(await events(id)).toEqual(['made_app', 'shared']);
    expect(await measure('share_opened')).toEqual([[0, 1]]);

    await sharing.view(cat, id);
    await sharing.view(cat, id);
    expect(await events(id)).toEqual(['made_app', 'opened', 'shared']);
    expect(await measure('share_opened')).toEqual([[1, 1]]);
  });

  it('does not count an opening of an earlier week for a share recorded later', async () => {
    const at = (day: string) => new Date(`${day}T09:00:00Z`);
    await recordArtifactEvent(db.manager, 'old', 'opened', at('2026-12-28'));
    await recordArtifactEvent(db.manager, 'old', 'shared', at('2027-01-04'));
    expect(await measure('share_opened')).toEqual([[0, 1]]);
    await recordArtifactEvent(db.manager, 'old', 'opened', at('2027-01-11'));
    expect(await measure('share_opened')).toEqual([[1, 1]]);
  });

  it('counts an opening by the AI of the person it was shared with', async () => {
    const { id } = await artifacts.createOwn({ actorId: ann }, page());
    await sharing.share(ann, id, { recipientId: cat });
    await sharing.sharedOne(cat, ORG, id);
    expect(await events(id)).toContain('opened');
  });

  it('still opens an artifact when the opening cannot be recorded', async () => {
    const { id } = await artifacts.createOwn({ actorId: ann }, page());
    await sharing.share(ann, id, { recipientId: cat });
    await db.query('DROP TABLE ai_artifact_week');
    await expect(sharing.view(cat, id)).resolves.toMatchObject({ id, ownership: 'received' });
  });

  it('counts a person who handed something over even after the share or the artifact is gone', async () => {
    const shared = await artifacts.createOwn({ actorId: ann }, page());
    const linked = await artifacts.createOwn({ actorId: ann }, page());
    await artifacts.createOwn({ actorId: ben }, page());
    await sharing.share(ann, shared.id, { recipientId: cat });
    await sharing.createLink(ann, 0, linked.id, { expiresAt: null });
    expect(await measure('people_delivered')).toEqual([[1, 2]]);
    expect(await measure('artifact_delivered')).toEqual([[2, 3]]);

    await sharing.revoke(ann, shared.id, String(cat));
    await sharing.revokeLink(ann, linked.id);
    await artifacts.delete({ actorId: ann }, { id: linked.id, expectedRevision: 1 });
    expect(await measure('people_delivered')).toEqual([[1, 2]]);
    expect(await measure('artifact_delivered')).toEqual([[2, 3]]);
  });

  it('records publishing again, and nothing when a link or a share is refused', async () => {
    const { id } = await artifacts.createOwn({ actorId: ann }, page());
    await expect(sharing.publishLink(ann, 0, id, { expectedRevision: 1 })).rejects.toThrow();
    await expect(sharing.share(ann, id, { recipientId: 999 })).rejects.toThrow();
    expect(await events(id)).toEqual(['made_app']);

    await sharing.createLink(ann, 0, id, { expiresAt: null });
    await db.getRepository(AiArtifactWeek).delete({ artifactId: id, event: 'linked' });
    await sharing.publishLink(ann, 0, id, { expectedRevision: 1 });
    expect(await events(id)).toEqual(['linked', 'made_app']);
  });

  it('does not count a changed grade on an open share as handing it over', async () => {
    const { id } = await artifacts.createOwn({ actorId: ann }, page());
    await sharing.share(ann, id, { recipientId: cat });
    await db.getRepository(AiArtifactWeek).delete({ artifactId: id, event: 'shared' });
    await sharing.share(ann, id, { recipientId: cat, permission: 'edit' });
    expect(await events(id)).toEqual(['made_app']);
  });

  it('counts pages that read a company metric', async () => {
    await artifacts.createOwn({ actorId: ann }, page('<script>vanillameta.metric(3)</script>'));
    await artifacts.createOwn({ actorId: ann }, page());
    expect(await measure('artifact_reads_metric')).toEqual([[1, 2]]);
  });
});
