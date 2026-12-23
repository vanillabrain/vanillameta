import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { REPORT_COMMENT_ENTITIES } from '../reports/report-comment.entity';
import { AiArtifactShare } from './ai-artifact-share.entity';
import { AiArtifactVersion } from './ai-artifact-version.entity';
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
      entities: [AiArtifact, AiArtifactShare, AiArtifactVersion, ...REPORT_COMMENT_ENTITIES],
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
      },
      {
        artifactId: created.id,
        revision: 2,
        title: 'Draft',
        content: { markdown: '# v2' },
        savedAt: second.updatedAt,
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
