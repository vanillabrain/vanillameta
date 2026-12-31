// ESM-only packages that Jest cannot load; only the routes are under test here.
jest.mock('ai', () => ({ generateText: jest.fn(), streamText: jest.fn(), tool: jest.fn() }));
jest.mock('@ai-sdk/provider', () => ({}));
jest.mock('@ai-sdk/anthropic', () => ({ createAnthropic: jest.fn() }));
jest.mock('@ai-sdk/openai', () => ({ createOpenAI: jest.fn() }));
jest.mock('@ai-sdk/openai-compatible', () => ({ createOpenAICompatible: jest.fn() }));

import { ExecutionContext, INestApplication, NotFoundException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { AiArtifactCommentService } from './ai-artifact-comment.service';
import { AiArtifactCommentsController } from './ai-artifact-comments.controller';
import { AiArtifactEntriesController } from './ai-artifact-entries.controller';
import { AiArtifactEntryService } from './ai-artifact-entry.service';
import { AiArtifactSharingService } from './ai-artifact-sharing.service';
import { AiArtifactLinkController, AiArtifactsController } from './ai-artifacts.controller';
import { AiArtifactWriterService } from './ai-artifact-writer.service';
import { AiArtifactsService } from './ai-artifacts.service';

describe('AI artifact routes', () => {
  let app: INestApplication;
  const artifacts = {
    list: jest.fn(),
    delete: jest.fn(),
    restore: jest.fn(),
    createOwn: jest.fn(),
    update: jest.fn(),
  };
  const sharing = {
    shared: jest.fn(),
    adminShares: jest.fn(),
    view: jest.fn(),
    shares: jest.fn(),
    peers: jest.fn(),
    share: jest.fn(),
    revoke: jest.fn(),
    versions: jest.fn(),
    version: jest.fn(),
    createLink: jest.fn(),
    revokeLink: jest.fn(),
    publishLink: jest.fn(),
    adminLinks: jest.fn(),
    readLink: jest.fn(),
    reportFailure: jest.fn(),
  };

  const writer = {
    save: jest.fn().mockResolvedValue({}),
    restore: jest.fn(),
    delete: jest.fn(),
    create: jest.fn(),
    edit: jest.fn(),
    turns: jest.fn(),
    undo: jest.fn(),
  };

  const comments = {
    list: jest.fn(),
    createThread: jest.fn(),
    reply: jest.fn(),
    setThreadStatus: jest.fn(),
  };

  const entries = { list: jest.fn(), save: jest.fn(), remove: jest.fn(), clear: jest.fn() };

  let signedIn = true;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [
        AiArtifactsController,
        AiArtifactLinkController,
        AiArtifactCommentsController,
        AiArtifactEntriesController,
      ],
      providers: [
        { provide: AiArtifactsService, useValue: artifacts },
        { provide: AiArtifactSharingService, useValue: sharing },
        { provide: AiArtifactCommentService, useValue: comments },
        { provide: AiArtifactEntryService, useValue: entries },
        { provide: AiArtifactWriterService, useValue: writer },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate: (context: ExecutionContext) => {
          context.switchToHttp().getRequest().user = { accessKeyData: { id: 4, authVersion: 2 } };
          return signedIn;
        },
      })
      .compile();
    app = module.createNestApplication();
    await app.init();
  });
  afterAll(() => app.close());
  beforeEach(() => {
    jest.clearAllMocks();
    signedIn = true;
  });

  const http = () => request(app.getHttpServer());

  it('does not read the fixed paths as artifact ids', async () => {
    await http().get('/ai-artifacts/shared').expect(200);
    await http().get('/ai-artifacts/admin/shares?offset=100').expect(200);
    await http().get('/ai-artifacts/admin/links?offset=100').expect(200);

    expect(sharing.shared).toHaveBeenCalledWith(4);
    expect(sharing.adminShares).toHaveBeenCalledWith(4, '100');
    expect(sharing.adminLinks).toHaveBeenCalledWith(4, '100');
    expect(sharing.view).not.toHaveBeenCalled();
    expect(sharing.shares).not.toHaveBeenCalled();
  });

  it('takes the revision that failed on the screen of the signed-in person', async () => {
    await http().post('/ai-artifacts/a1/failed').send({ revision: 3 }).expect(204);
    expect(sharing.reportFailure).toHaveBeenCalledWith(4, 'a1', { revision: 3 });
  });

  it('saves for the signed-in person, and takes the names a page chose from the body', async () => {
    const actor = { id: 4, authVersion: 2 };
    const place = { list: 'votes', key: 'k' };
    const read = await http().post('/ai-artifacts/a1/entries/read').send({ list: 'votes' });
    expect([read.status, read.headers['cache-control']]).toEqual([200, 'no-store']);
    await http()
      .put('/ai-artifacts/a1/entries')
      .send({ ...place, value: 1 })
      .expect(200);
    await http().post('/ai-artifacts/a1/entries/remove').send(place).expect(200);
    await http().delete('/ai-artifacts/a1/entries').expect(200);

    expect(entries.list).toHaveBeenCalledWith('a1', { list: 'votes' }, actor);
    expect(entries.save).toHaveBeenCalledWith('a1', { ...place, value: 1 }, actor);
    expect(entries.remove).toHaveBeenCalledWith('a1', place, actor);
    expect(entries.clear).toHaveBeenCalledWith('a1', actor);
  });

  it('makes and revokes the public link for the signed-in owner with the session it signed in with', async () => {
    await http().post('/ai-artifacts/a1/link').send({ expiresAt: null }).expect(201);
    await http().post('/ai-artifacts/a1/link/publish').send({ expectedRevision: 3 }).expect(201);
    await http().delete('/ai-artifacts/a1/link').expect(200);

    expect(sharing.createLink).toHaveBeenCalledWith(4, 2, 'a1', { expiresAt: null });
    expect(sharing.publishLink).toHaveBeenCalledWith(4, 2, 'a1', { expectedRevision: 3 });
    expect(sharing.revokeLink).toHaveBeenCalledWith(4, 'a1');
  });

  it('reads the link without a signed-in account, from the header only', async () => {
    signedIn = false;
    sharing.readLink.mockResolvedValueOnce({
      kind: 'document',
      title: 'Plan',
      content: { markdown: 'x' },
    });

    const read = await http()
      .get('/ai-artifact-link?token=in-the-url')
      .set('X-Artifact-Link-Token', 'the-token')
      .expect(200);

    expect(read.body).toEqual({ kind: 'document', title: 'Plan', content: { markdown: 'x' } });
    expect(read.headers['cache-control']).toBe('no-store');
    expect(sharing.readLink).toHaveBeenCalledWith('the-token');
  });

  it('answers one 404 for every link failure, and the signed-in link routes still need an account', async () => {
    signedIn = false;
    sharing.readLink.mockRejectedValueOnce(new NotFoundException());

    await http().get('/ai-artifact-link').expect(404);
    await http().post('/ai-artifacts/a1/link').send({ expiresAt: null }).expect(403);
    await http().post('/ai-artifacts/a1/link/publish').send({ expectedRevision: 1 }).expect(403);
    await http().get('/ai-artifacts/admin/links').expect(403);
    expect(sharing.readLink).toHaveBeenCalledWith(undefined);
    expect(sharing.createLink).not.toHaveBeenCalled();
    expect(sharing.adminLinks).not.toHaveBeenCalled();
  });

  it('passes the signed-in account and the path to the sharing service', async () => {
    await http().get('/ai-artifacts/a1').expect(200);
    await http().get('/ai-artifacts/a1/shares').expect(200);
    await http().get('/ai-artifacts/a1/peers?q=kim&afterId=3').expect(200);
    await http().post('/ai-artifacts/a1/shares').send({ recipientId: 9 }).expect(201);
    await http().delete('/ai-artifacts/a1/shares/9').expect(200);

    expect(sharing.view).toHaveBeenCalledWith(4, 'a1');
    expect(sharing.shares).toHaveBeenCalledWith(4, 'a1');
    expect(sharing.peers).toHaveBeenCalledWith(4, 'a1', { q: 'kim', afterId: '3' });
    expect(sharing.share).toHaveBeenCalledWith(4, 'a1', { recipientId: 9 });
    expect(sharing.revoke).toHaveBeenCalledWith(4, 'a1', '9');
  });

  it('passes the version routes through with the revision from the path', async () => {
    await http().get('/ai-artifacts/a1/versions').expect(200);
    await http().get('/ai-artifacts/a1/versions/2').expect(200);

    expect(sharing.versions).toHaveBeenCalledWith(4, 'a1');
    expect(sharing.version).toHaveBeenCalledWith(4, 'a1', '2');
    expect(sharing.view).not.toHaveBeenCalled();
  });

  it('passes the comment routes through with the session the account signed in with', async () => {
    const actor = { id: 4, authVersion: 2 };
    const listed = await http().get('/ai-artifacts/a1/comments').expect(200);
    await http().post('/ai-artifacts/a1/comments').send({ body: 'x' }).expect(201);
    await http().post('/ai-artifacts/a1/comments/t1/replies').send({ body: 'y' }).expect(201);
    await http().post('/ai-artifacts/a1/comments/t1/status').send({ status: 'open' }).expect(201);

    expect(listed.headers['cache-control']).toBe('no-store');
    expect(comments.list).toHaveBeenCalledWith('a1', actor);
    expect(comments.createThread).toHaveBeenCalledWith('a1', { body: 'x' }, actor);
    expect(comments.reply).toHaveBeenCalledWith('a1', 't1', { body: 'y' }, actor);
    expect(comments.setThreadStatus).toHaveBeenCalledWith('a1', 't1', { status: 'open' }, actor);
  });

  it('restores the revision in the path over the revision the screen showed', async () => {
    await http()
      .post('/ai-artifacts/a1/versions/2/restore')
      .send({ expectedRevision: 4 })
      .expect(201);

    expect(writer.restore).toHaveBeenCalledWith(
      { actorId: 4, epoch: 2 },
      { id: 'a1', revision: 2, expectedRevision: 4 },
    );
  });

  it('creates and updates for the signed-in account, whatever owner or id the body names', async () => {
    const made = { kind: 'document', title: 'Note', content: { markdown: '# Hi' } };
    await http()
      .post('/ai-artifacts')
      .send({ ...made, ownerId: 9 })
      .expect(201);
    await http()
      .put('/ai-artifacts/a1')
      .send({ id: 'a2', expectedRevision: 3, title: 'New', content: { markdown: 'x' } })
      .expect(200);

    expect(artifacts.createOwn).toHaveBeenCalledWith({ actorId: 4 }, { ...made, images: [] });
    expect(writer.save).toHaveBeenCalledWith(
      { actorId: 4, epoch: 2 },
      {
        id: 'a1',
        expectedRevision: 3,
        title: 'New',
        content: { markdown: 'x' },
        images: [],
        continues: false,
      },
    );
  });

  it('goes on with the last save only when the screen says so', async () => {
    for (const continues of [true, 'true', 1])
      await http().put('/ai-artifacts/a1').send({ expectedRevision: 3, continues }).expect(200);

    expect(writer.save.mock.calls.map(([, input]) => input.continues)).toEqual([
      true,
      false,
      false,
    ]);
  });

  it('deletes with the revision the screen showed', async () => {
    await http().delete('/ai-artifacts/a1?revision=3').expect(200);

    expect(writer.delete).toHaveBeenCalledWith(
      { actorId: 4, epoch: 2 },
      { id: 'a1', expectedRevision: 3 },
    );
  });

  it('asks the writer for a new artifact with the signed-in account and its session epoch', async () => {
    await http()
      .post('/ai-artifacts/ai')
      .send({
        instruction: '설문 결과',
        ownerId: 9,
        modelId: 'm1',
        files: ['f'],
        metricSource: 3,
        images: ['i'],
      })
      .expect(201);

    expect(writer.create).toHaveBeenCalledWith(
      { actorId: 4, epoch: 2 },
      '설문 결과',
      expect.anything(),
      'm1',
      ['f'],
      3,
      ['i'],
    );
  });

  it('sends the answer while it is written to a client that asks for the stream', async () => {
    writer.create.mockImplementation(async (_actor, _text, { onDraft }) => {
      onDraft({ type: 'draft', kind: 'html', title: '설문' });
      onDraft({ type: 'text', text: '<p>' });
      return { id: 'a1' };
    });
    const response = await http()
      .post('/ai-artifacts/ai')
      .set('Accept', 'application/x-ndjson')
      .buffer(true)
      .parse((res, done) => {
        let body = '';
        res.on('data', chunk => (body += chunk)).on('end', () => done(null, body));
      })
      .send({ instruction: '설문' });
    const lines = response.body
      .trim()
      .split('\n')
      .map(JSON.parse as (line: string) => unknown);
    expect(lines).toEqual([
      { type: 'start' },
      { type: 'draft', kind: 'html', title: '설문' },
      { type: 'text', text: '<p>' },
      { type: 'result', data: { id: 'a1' } },
    ]);
  });

  it('asks the writer for a new revision of the artifact in the path, at the revision the screen showed', async () => {
    await http()
      .post('/ai-artifacts/a1/ai')
      .send({
        instruction: '파랗게',
        expectedRevision: 3,
        id: 'a2',
        modelId: 'm1',
        files: ['f'],
        selected: { text: 's' },
        metricSource: 3,
        images: ['i'],
        board: 'b2',
      })
      .expect(201);

    expect(writer.edit).toHaveBeenCalledWith(
      { actorId: 4, epoch: 2 },
      'a1',
      3,
      '파랗게',
      expect.anything(),
      'm1',
      ['f'],
      { text: 's' },
      3,
      ['i'],
      'b2',
    );
  });

  it('refuses content over the limit, whatever the pictures take, and pictures that are none', async () => {
    const text = 'x'.repeat(90_000);
    const send = (body: object) => http().post('/ai-artifacts').send(body);
    artifacts.createOwn.mockResolvedValue({ id: 'a1' });
    await send({ kind: 'html', title: 't', content: { html: text } }).expect(201);
    await send({
      kind: 'html',
      title: 't',
      content: {},
      images: [{ name: 'a', data: 'AAAA' }],
    }).expect(400);
  });

  it('reads and takes back requests to the AI for the signed-in account', async () => {
    await http()
      .get('/ai-artifacts/a1/ai?userId=9')
      .expect('Cache-Control', 'no-store')
      .expect(200);
    await http().post('/ai-artifacts/a1/ai/7/undo').send({ expectedRevision: 3 }).expect(201);
    expect(writer.turns).toHaveBeenCalledWith(4, 'a1');
    expect(writer.undo).toHaveBeenCalledWith({ actorId: 4, epoch: 2 }, 'a1', 7, 3);
  });
});
