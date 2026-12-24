import { ExecutionContext, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { AiArtifactCommentService } from './ai-artifact-comment.service';
import { AiArtifactCommentsController } from './ai-artifact-comments.controller';
import { AiArtifactSharingService } from './ai-artifact-sharing.service';
import { AiArtifactsController } from './ai-artifacts.controller';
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
  };

  const comments = {
    list: jest.fn(),
    createThread: jest.fn(),
    reply: jest.fn(),
    setThreadStatus: jest.fn(),
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [AiArtifactsController, AiArtifactCommentsController],
      providers: [
        { provide: AiArtifactsService, useValue: artifacts },
        { provide: AiArtifactSharingService, useValue: sharing },
        { provide: AiArtifactCommentService, useValue: comments },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate: (context: ExecutionContext) => {
          context.switchToHttp().getRequest().user = { accessKeyData: { id: 4, authVersion: 2 } };
          return true;
        },
      })
      .compile();
    app = module.createNestApplication();
    await app.init();
  });
  afterAll(() => app.close());
  beforeEach(() => jest.clearAllMocks());

  const http = () => request(app.getHttpServer());

  it('does not read the fixed paths as artifact ids', async () => {
    await http().get('/ai-artifacts/shared').expect(200);
    await http().get('/ai-artifacts/admin/shares?offset=100').expect(200);

    expect(sharing.shared).toHaveBeenCalledWith(4);
    expect(sharing.adminShares).toHaveBeenCalledWith(4, '100');
    expect(sharing.view).not.toHaveBeenCalled();
    expect(sharing.shares).not.toHaveBeenCalled();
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

    expect(artifacts.restore).toHaveBeenCalledWith(
      { actorId: 4 },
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

    expect(artifacts.createOwn).toHaveBeenCalledWith({ actorId: 4 }, made);
    expect(artifacts.update).toHaveBeenCalledWith(
      { actorId: 4 },
      { id: 'a1', expectedRevision: 3, title: 'New', content: { markdown: 'x' } },
    );
  });

  it('deletes with the revision the screen showed', async () => {
    await http().delete('/ai-artifacts/a1?revision=3').expect(200);

    expect(artifacts.delete).toHaveBeenCalledWith(
      { actorId: 4 },
      { id: 'a1', expectedRevision: 3 },
    );
  });
});
