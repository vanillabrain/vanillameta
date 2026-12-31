import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { REPORT_COMMENT_ENTITIES } from '../reports/report-comment.entity';
import { AiArtifactLink } from './ai-artifact-link.entity';
import { AiArtifactShare } from './ai-artifact-share.entity';
import { AiArtifactTurn } from './ai-artifact-turn.entity';
import { AiArtifactVersion } from './ai-artifact-version.entity';
import { AiArtifactEntry } from './ai-artifact-entry.entity';
import { AiArtifactImage } from './ai-artifact-image.entity';
import { AiArtifactWeekReport } from './ai-artifact-week-report.entity';
import { AiArtifactWeek } from './ai-artifact-week.entity';
import { AiArtifact } from './ai-artifact.entity';
import { AiArtifactsService } from './ai-artifacts.service';

const owner = { actorId: 1 };
const other = { actorId: 2 };

describe('AI artifacts', () => {
  let db: DataSource, service: AiArtifactsService;
  beforeAll(async () => {
    db = await new DataSource({
      type: 'sqlite',
      database: ':memory:',
      entities: [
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
    service = new AiArtifactsService(db.getRepository(AiArtifact));
  });
  afterAll(() => db.destroy());

  it('creates and reads each kind for its owner', async () => {
    const html = await service.create(owner, 7, {
      kind: 'html',
      title: 'Web',
      content: { html: '<h1>Hello</h1>' },
    });
    const document = await service.create(owner, 7, {
      kind: 'document',
      title: 'Note',
      content: { markdown: '# Note' },
    });
    const sheet = await service.create(owner, 7, {
      kind: 'sheet',
      title: 'Table',
      content: { columns: ['a', 'b'], rows: [['x', 1]] },
    });
    const chart = await service.create(owner, 7, {
      kind: 'chart',
      title: 'Chart',
      content: { chartType: 'bar', labels: ['Jan'], series: [{ name: 's', data: [3] }] },
    });
    for (const created of [html, document, sheet, chart]) {
      expect(await service.get(owner, created.id)).toMatchObject({
        id: created.id,
        revision: 1,
      });
    }
    expect((await service.list(owner)).items).toHaveLength(4);
    await expect(service.get(other, html.id)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('rejects content that does not match the kind', async () => {
    await expect(
      service.create(owner, 7, { kind: 'sheet', title: 'bad', content: { markdown: 'x' } }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.create(owner, 7, {
        kind: 'sheet',
        title: 'bad',
        content: { columns: ['a', 'b'], rows: [['only one']] },
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('takes a pie only as one series that adds up to something', async () => {
    const pie = (...series: number[][]) =>
      service.create(owner, 7, {
        kind: 'chart',
        title: 'Pie',
        content: {
          chartType: 'pie',
          labels: ['a', 'b'],
          series: series.map((data, index) => ({ name: `s${index}`, data })),
        },
      });

    expect(await pie([3, 0])).toMatchObject({ kind: 'chart' });
    await expect(pie([3, 1], [1, 1])).rejects.toBeInstanceOf(BadRequestException);
    await expect(pie([3, -1])).rejects.toBeInstanceOf(BadRequestException);
    await expect(pie([0, 0])).rejects.toBeInstanceOf(BadRequestException);
  });

  it('updates with revision control and rejects stale revisions', async () => {
    const created = await service.create(owner, 7, {
      kind: 'document',
      title: 'Draft',
      content: { markdown: '# v1' },
    });
    const updated = await service.update(owner, {
      id: created.id,
      expectedRevision: 1,
      content: { markdown: '# v2' },
    });
    expect(updated).toMatchObject({ id: created.id, revision: 2, title: 'Draft' });
    expect((await service.get(owner, created.id)).content).toEqual({ markdown: '# v2' });
    await expect(
      service.update(owner, { id: created.id, expectedRevision: 1, title: 'stale' }),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      service.update(other, { id: created.id, expectedRevision: 2, title: 'x' }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('deletes once and hides the artifact afterwards', async () => {
    const created = await service.create(owner, 7, {
      kind: 'html',
      title: 'Bye',
      content: { html: '<p>bye</p>' },
    });
    expect(await service.delete(owner, { id: created.id, expectedRevision: 1 })).toEqual({
      id: created.id,
      deleted: true,
    });
    await expect(service.get(owner, created.id)).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      service.delete(owner, { id: created.id, expectedRevision: 1 }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  const versions = (artifactId: string) =>
    db.getRepository(AiArtifactVersion).find({ where: { artifactId }, order: { revision: 'ASC' } });
  const draft = () =>
    service.create(owner, 7, { kind: 'document', title: 'Draft', content: { markdown: '# v1' } });

  it('keeps what each update replaced', async () => {
    const created = await draft();
    expect(await versions(created.id)).toEqual([]);

    const second = await service.update(owner, {
      id: created.id,
      expectedRevision: 1,
      content: { markdown: '# v2' },
    });
    await service.update(owner, { id: created.id, expectedRevision: 2, title: 'Final' });

    expect(await versions(created.id)).toEqual([
      {
        artifactId: created.id,
        revision: 1,
        title: 'Draft',
        content: { markdown: '# v1' },
        savedAt: created.updatedAt,
        savedBy: owner.actorId,
      },
      {
        artifactId: created.id,
        revision: 2,
        title: 'Draft',
        content: { markdown: '# v2' },
        savedAt: second.updatedAt,
        savedBy: owner.actorId,
      },
    ]);
  });

  it('keeps nothing for an update it refuses', async () => {
    const created = await draft();

    await expect(
      service.update(owner, { id: created.id, expectedRevision: 2, title: 'stale' }),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      service.update(other, { id: created.id, expectedRevision: 1, title: 'not mine' }),
    ).rejects.toBeInstanceOf(NotFoundException);

    expect(await versions(created.id)).toEqual([]);
  });

  it('does not change the artifact when the replaced revision cannot be kept', async () => {
    const created = await draft();
    await db
      .getRepository(AiArtifactVersion)
      .insert({ artifactId: created.id, revision: 1, title: 'x', content: {}, savedAt: 'x' });

    await expect(
      service.update(owner, { id: created.id, expectedRevision: 1, content: { markdown: '# v2' } }),
    ).rejects.toThrow();

    expect(await service.get(owner, created.id)).toMatchObject({
      revision: 1,
      content: { markdown: '# v1' },
    });
  });

  it('keeps the latest 100 replaced revisions and drops the oldest', async () => {
    const created = await draft();
    for (let revision = 1; revision <= 101; revision++)
      await service.update(owner, {
        id: created.id,
        expectedRevision: revision,
        title: `t${revision}`,
      });

    const kept = (await versions(created.id)).map(row => row.revision);
    expect(kept).toHaveLength(100);
    expect([kept[0], kept[99]]).toEqual([2, 101]);
  });

  const edited = async () => {
    const { id } = await draft();
    for (let revision = 1; revision <= 3; revision++)
      await service.update(owner, {
        id,
        expectedRevision: revision,
        title: `Draft ${revision + 1}`,
        content: { markdown: `# v${revision + 1}` },
      });
    return id;
  };

  it('keeps one revision for the saves of one change, and only over the own revision', async () => {
    const { id } = await service.create(owner, 7, {
      kind: 'slides',
      title: 'Deck',
      content: { html: '<section id="s1">0</section>' },
    });
    const save = (text: string, expectedRevision: number, continues: boolean) =>
      service.update(owner, {
        id,
        expectedRevision,
        content: { html: `<section id="s1">${text}</section>` },
        continues,
      });
    await save('1', 1, false);
    await save('2', 2, true);
    await save('3', 3, true);
    await save('4', 4, false);
    const kept = () =>
      db
        .getRepository(AiArtifactVersion)
        .find({ where: { artifactId: id }, order: { revision: 'ASC' } });
    expect((await kept()).map(({ revision }) => revision)).toEqual([1, 4]);

    // Someone else wrote the current revision, so going on with it would lose theirs.
    await db.getRepository(AiArtifact).update(id, { updatedBy: other.actorId });
    await save('5', 5, true);
    expect((await kept()).map(({ revision }) => revision)).toEqual([1, 4, 5]);
  });

  it('counts the kept revisions, whatever numbers are missing between them', async () => {
    const { id } = await service.create(owner, 7, {
      kind: 'document',
      title: 'Note',
      content: { markdown: '1' },
    });
    // Every second save goes on with the one before it.
    for (let revision = 1; revision <= 220; revision += 1)
      await service.update(owner, {
        id,
        expectedRevision: revision,
        content: { markdown: String(revision + 1) },
        continues: revision % 2 === 0,
      });
    const kept = await db
      .getRepository(AiArtifactVersion)
      .find({ where: { artifactId: id }, order: { revision: 'ASC' } });
    expect(kept).toHaveLength(100);
    expect([kept[0].revision, kept[99].revision]).toEqual([21, 219]);
  });

  it('lists everything a person has, without the content', async () => {
    const before = (await service.list(owner)).items.length;
    for (let at = 1; at <= 60; at += 1)
      await service.create(owner, 7, {
        kind: 'document',
        title: `Note ${at}`,
        content: { markdown: '#' },
      });
    const { items } = await service.list(owner);
    expect(items).toHaveLength(before + 60);
    expect(items[0]).not.toHaveProperty('content');
  });

  it('takes slides only with a slide in them', async () => {
    const make = (html: string) =>
      service.create(owner, 7, { kind: 'slides', title: 'Deck', content: { html } });
    for (const none of [
      '<h1>No slide</h1>',
      '<!-- <section>A</section> -->',
      '<style>/* <section>A</section> */</style><p>B</p>',
      '<section>'.repeat(20_000),
    ])
      await expect(make(none)).rejects.toBeInstanceOf(BadRequestException);
    await expect(make('<style></style><section>A</section>')).resolves.toMatchObject({
      kind: 'slides',
    });
  });

  it('takes a design of sound boards, brings it back to the letter, and says why it refuses one', async () => {
    const board = (id: string, inner: string) =>
      `<section id="${id}" data-name="${id}" data-width="390" data-height="844">${inner}</section>`;
    const make = (html: string) =>
      service.create(owner, 7, { kind: 'design', title: 'Poster', content: { html } });
    const html = ['b1', 'b2', 'b3'].map(id => board(id, '<h1>[장소]</h1>')).join('\n\n');
    const { id } = await make(html);
    await service.update(owner, {
      id,
      expectedRevision: 1,
      content: { html: board('b1', '<p>One</p>') },
    });
    await service.restore(owner, { id, revision: 1, expectedRevision: 2 });
    expect(await service.get(owner, id)).toMatchObject({ revision: 3, content: { html } });

    await expect(make(board('b1', '<video></video>'))).rejects.toThrow(
      'design content: b1: <video> is not allowed',
    );
    await expect(
      service.update(owner, { id, expectedRevision: 3, content: { html: '<p>No board</p>' } }),
    ).rejects.toThrow(/at least one <section> board/);
  });

  it('restores an earlier revision as the newest one and keeps what it replaced', async () => {
    const id = await edited();
    const before = await versions(id);

    const restored = await service.restore(owner, { id, revision: 1, expectedRevision: 4 });

    expect(restored).toMatchObject({ id, revision: 5, title: 'Draft' });
    expect(await service.get(owner, id)).toMatchObject({
      revision: 5,
      title: 'Draft',
      content: { markdown: '# v1' },
    });
    const after = await versions(id);
    expect(after.slice(0, 3)).toEqual(before);
    expect(after[3]).toMatchObject({
      revision: 4,
      title: 'Draft 4',
      content: { markdown: '# v4' },
    });
  });

  it('can restore what a restore replaced', async () => {
    const id = await edited();
    await service.restore(owner, { id, revision: 1, expectedRevision: 4 });

    await service.restore(owner, { id, revision: 4, expectedRevision: 5 });

    expect(await service.get(owner, id)).toMatchObject({
      revision: 6,
      title: 'Draft 4',
      content: { markdown: '# v4' },
    });
  });

  it('refuses a restore by anyone else, over a stale revision, or of a revision not kept', async () => {
    const id = await edited();
    const restore = (actor: typeof owner, revision: unknown, expectedRevision: unknown) =>
      service.restore(actor, { id, revision, expectedRevision });

    await expect(restore(other, 1, 4)).rejects.toBeInstanceOf(NotFoundException);
    await expect(restore(owner, 1, 3)).rejects.toBeInstanceOf(ConflictException);
    await expect(restore(owner, 4, 4)).rejects.toBeInstanceOf(NotFoundException);
    await expect(restore(owner, 9, 4)).rejects.toBeInstanceOf(NotFoundException);
    await expect(restore(owner, 'x', 4)).rejects.toBeInstanceOf(BadRequestException);
    await expect(restore(owner, 1, undefined)).rejects.toBeInstanceOf(BadRequestException);

    expect(await service.get(owner, id)).toMatchObject({ revision: 4, title: 'Draft 4' });
    expect(await versions(id)).toHaveLength(3);
  });

  it('answers a stranger the same whether or not the artifact kept that revision', async () => {
    const id = await edited();
    const answer = (revision: number, expectedRevision: unknown) =>
      service
        .restore(other, { id, revision, expectedRevision })
        .catch(error => error.getResponse());

    expect(await answer(1, 4)).toEqual(await answer(9, 4));
    expect(await answer(1, undefined)).toEqual(await answer(9, undefined));
    expect(await answer(1, 'x')).toEqual(await answer(9, 'x'));
  });

  it('restores the oldest kept revision although the restore drops it from the history', async () => {
    const { id } = await draft();
    for (let revision = 1; revision <= 100; revision++)
      await service.update(owner, { id, expectedRevision: revision, title: `t${revision}` });

    await service.restore(owner, { id, revision: 1, expectedRevision: 101 });

    expect(await service.get(owner, id)).toMatchObject({ revision: 102, title: 'Draft' });
    expect((await versions(id)).map(row => row.revision)).toEqual(
      Array.from({ length: 100 }, (_, index) => index + 2),
    );
  });

  it('removes the kept revisions with the artifact, but not when the delete is refused', async () => {
    const created = await draft();
    await service.update(owner, { id: created.id, expectedRevision: 1, title: 'Next' });

    await expect(
      service.delete(owner, { id: created.id, expectedRevision: 1 }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(await versions(created.id)).toHaveLength(1);

    await service.delete(owner, { id: created.id, expectedRevision: 2 });
    expect(await versions(created.id)).toEqual([]);
  });
});
