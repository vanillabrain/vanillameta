jest.mock('../bi/bi.service', () => ({ BiService: class {} }));
import { DataSource } from 'typeorm';
import { AiUsageLedger } from '../usage/entities/ai-usage-ledger.entity';
import { EnterpriseMembership } from '../enterprise/entities/enterprise-membership.entity';
import { REPORT_COMMENT_ENTITIES } from '../reports/report-comment.entity';
import { User } from '../user/entities/user.entity';
import { AiArtifactEntry } from './ai-artifact-entry.entity';
import { AiArtifactImage } from './ai-artifact-image.entity';
import { AiArtifactEntryService, ENTRY_LIMITS } from './ai-artifact-entry.service';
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

describe('what people save through an html artifact', () => {
  let db: DataSource, artifacts: AiArtifactsService, sharing: AiArtifactSharingService;
  let entries: AiArtifactEntryService;
  let ann: number, ben: number, cat: number, id: string;
  const as = (person: number) => ({ id: person, authVersion: 0 });
  const person = async (name: string, role: string) => {
    const user = await db
      .getRepository(User)
      .save({ userId: name, email: `${name}@example.com`, password: 'x', authVersion: 0 });
    await db
      .getRepository(EnterpriseMembership)
      .insert({ userId: user.id, organizationId: ORG, role: role as never, team: 't' });
    return user.id;
  };
  const make = async () =>
    (
      await artifacts.createOwn(
        { actorId: ann },
        { kind: 'html', title: 'Poll', content: { html: '<p>x</p>' } },
      )
    ).id;
  const seen = async (by: number, list = 'votes', artifact = id) =>
    (await entries.list(artifact, { list }, as(by))).map(({ by: name, key, value, mine }) => [
      name,
      key,
      value,
      mine,
    ]);

  beforeEach(async () => {
    db = await new DataSource({
      type: 'sqlite',
      database: ':memory:',
      entities: [
        User,
        EnterpriseMembership,
        AiUsageLedger,
        AiArtifact,
        AiArtifactEntry,
        AiArtifactImage,
        AiArtifactLink,
        AiArtifactShare,
        AiArtifactTurn,
        AiArtifactVersion,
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
    entries = new AiArtifactEntryService(db);
    ann = await person('ann', 'editor');
    ben = await person('ben', 'viewer');
    cat = await person('cat', 'viewer');
    id = await make();
    await sharing.share(ann, id, { recipientId: ben });
  });
  afterEach(() => db.destroy());

  it('keeps one value per person, and everyone who can open the artifact sees all of them', async () => {
    await entries.save(id, { list: 'votes', value: 'A' }, as(ann));
    await entries.save(id, { list: 'votes', value: 'B' }, as(ben));
    await entries.save(id, { list: 'votes', value: { choice: 'C' } }, as(ben));
    await entries.save(id, { list: 'other', value: 1 }, as(ben));
    expect(await seen(ann)).toEqual([
      ['ann', '', 'A', true],
      ['ben', '', { choice: 'C' }, false],
    ]);
    expect(await seen(ben)).toEqual([
      ['ann', '', 'A', false],
      ['ben', '', { choice: 'C' }, true],
    ]);
  });

  it('keeps several values of one person apart by their key', async () => {
    await entries.save(id, { list: 'tasks', key: 'one', value: 1 }, as(ben));
    await entries.save(id, { list: 'tasks', key: 'two', value: 2 }, as(ben));
    expect(await entries.remove(id, { list: 'tasks', key: 'one' }, as(ben))).toEqual({
      removed: true,
    });
    expect(await seen(ben, 'tasks')).toEqual([['ben', 'two', 2, true]]);
  });

  it('gives no way to change or remove the entry of another person', async () => {
    await entries.save(id, { list: 'votes', value: 'A' }, as(ann));
    for (const extra of [{ authorId: ann }, { by: 'ann' }, { artifactId: id }])
      await expect(
        entries.save(id, { list: 'votes', value: 'B', ...extra }, as(ben)),
      ).rejects.toMatchObject({ status: 400 });
    expect(await entries.remove(id, { list: 'votes' }, as(ben))).toEqual({ removed: false });
    expect(await seen(ann)).toEqual([['ann', '', 'A', true]]);
  });

  it('answers a stranger, an old session and another artifact as if there were nothing', async () => {
    const second = await make();
    for (const run of [
      () => entries.list(id, { list: 'votes' }, as(cat)),
      () => entries.save(id, { list: 'votes', value: 1 }, as(cat)),
      () => entries.remove(id, { list: 'votes' }, as(cat)),
      () => entries.clear(id, as(cat)),
      () => entries.list(id, { list: 'votes' }, { id: ben, authVersion: 1 }),
      () => entries.save(second, { list: 'votes', value: 1 }, as(ben)),
    ])
      await expect(run()).rejects.toMatchObject({ status: 404 });
    expect(await db.getRepository(AiArtifactEntry).count()).toBe(0);
  });

  it('stops reading and writing with the share, and keeps what was saved for the others', async () => {
    await entries.save(id, { list: 'votes', value: 'B' }, as(ben));
    await sharing.revoke(ann, id, String(ben));
    await expect(seen(ben)).rejects.toMatchObject({ status: 404 });
    await expect(entries.save(id, { list: 'votes', value: 'C' }, as(ben))).rejects.toMatchObject({
      status: 404,
    });
    expect(await seen(ann)).toEqual([['ben', '', 'B', false]]);
  });

  it('lets only the owner clear everything, and goes with the artifact', async () => {
    await entries.save(id, { list: 'votes', value: 'B' }, as(ben));
    await expect(entries.clear(id, as(ben))).rejects.toMatchObject({ status: 403 });
    await entries.clear(id, as(ann));
    expect(await seen(ann)).toEqual([]);

    const second = await make();
    await entries.save(id, { list: 'votes', value: 'A' }, as(ann));
    await entries.save(second, { list: 'votes', value: 'A' }, as(ann));
    await artifacts.delete({ actorId: ann }, { id, expectedRevision: 1 });
    expect((await db.getRepository(AiArtifactEntry).find()).map(row => row.artifactId)).toEqual([
      second,
    ]);
  });

  it.each([
    [{ list: '', value: 1 }],
    [{ list: 'a/b', value: 1 }],
    [{ list: 'x'.repeat(61), value: 1 }],
    [{ list: 'votes', key: '<b>', value: 1 }],
    [{ list: 'votes' }],
    [{ list: 'votes', value: 'x'.repeat(ENTRY_LIMITS.value) }],
    [null],
  ])('refuses %j', async input => {
    await expect(entries.save(id, input, as(ann))).rejects.toMatchObject({ status: 400 });
  });

  it('takes a list in Korean and gives any JSON back as it was', async () => {
    const value = ['글 "따옴표"', null, 0, { a: '\u0000' }];
    await entries.save(id, { list: '점심 투표', value }, as(ann));
    expect(await seen(ann, '점심 투표')).toEqual([['ann', '', value, true]]);
  });

  it('refuses a new entry past the limits, but still replaces and removes', async () => {
    const row = (authorId: number, entryKey: string, value = '1') => ({
      artifactId: id,
      list: 'votes',
      authorId,
      entryKey,
      value,
      createdAt: '',
      updatedAt: '',
    });
    const repo = db.getRepository(AiArtifactEntry);
    const fill = async (rows: ReturnType<typeof row>[]) => {
      await repo.clear();
      for (let at = 0; at < rows.length; at += 100) await repo.insert(rows.slice(at, at + 100));
    };
    const full = { status: 409 };
    await fill(Array.from({ length: ENTRY_LIMITS.perPerson }, (_, n) => row(ben, `k${n}`)));
    await expect(entries.save(id, { list: 'votes', value: 2 }, as(ben))).rejects.toMatchObject(
      full,
    );
    await entries.save(id, { list: 'votes', key: 'k0', value: 2 }, as(ben));
    await entries.save(id, { list: 'votes', value: 2 }, as(ann));

    await fill(Array.from({ length: ENTRY_LIMITS.perArtifact }, (_, n) => row(1000 + n, '')));
    await expect(entries.save(id, { list: 'votes', value: 2 }, as(ann))).rejects.toMatchObject(
      full,
    );

    await fill([row(ben, '', 'x'.repeat(ENTRY_LIMITS.text - 1)), row(ann, '', '1')]);
    await expect(entries.save(id, { list: 'votes', value: 22 }, as(ann))).rejects.toMatchObject(
      full,
    );
    await entries.save(id, { list: 'votes', value: 2 }, as(ann));
    expect(await entries.remove(id, { list: 'votes' }, as(ann))).toEqual({ removed: true });
  });
});
