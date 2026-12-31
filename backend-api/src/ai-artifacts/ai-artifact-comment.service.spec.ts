jest.mock('../ai/ai.service', () => ({ AiService: class {} }));
jest.mock('@ai-sdk/provider', () => ({}));
jest.mock('@ai-sdk/anthropic', () => ({ createAnthropic: jest.fn() }));
jest.mock('@ai-sdk/openai', () => ({ createOpenAI: jest.fn() }));
jest.mock('@ai-sdk/openai-compatible', () => ({ createOpenAICompatible: jest.fn() }));
import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { EnterpriseMembership } from '../enterprise/entities/enterprise-membership.entity';
import { CommentNotificationService } from '../reports/comment-notification.service';
import {
  ArtifactComment,
  ArtifactCommentNotification,
  ArtifactCommentReceipt,
  ArtifactCommentThread,
  REPORT_COMMENT_ENTITIES,
} from '../reports/report-comment.entity';
import { User } from '../user/entities/user.entity';
import { AiArtifactCommentService } from './ai-artifact-comment.service';
import { AiArtifactLink } from './ai-artifact-link.entity';
import { AiArtifactShare } from './ai-artifact-share.entity';
import { AiArtifactSharingService } from './ai-artifact-sharing.service';
import { AiArtifactTurn } from './ai-artifact-turn.entity';
import { AiArtifactVersion } from './ai-artifact-version.entity';
import { AiArtifactEntry } from './ai-artifact-entry.entity';
import { AiArtifactImage } from './ai-artifact-image.entity';
import { AiArtifactWeekReport } from './ai-artifact-week-report.entity';
import { AiArtifactWeek } from './ai-artifact-week.entity';
import { AiArtifact } from './ai-artifact.entity';
import { AiArtifactsService } from './ai-artifacts.service';

const ORG = 7;
const OTHER_ORG = 8;
const AI = { grantId: 'grant-1', clientName: 'Claude' };

describe('AI artifact comments', () => {
  let db: DataSource, artifacts: AiArtifactsService, sharing: AiArtifactSharingService;
  let comments: AiArtifactCommentService, bell: CommentNotificationService;
  let owner: number, mate: number, peer: number, stranger: number;
  let artifactId: string;

  const person = async (name: string, role: string, organizationId = ORG) => {
    const user = await db
      .getRepository(User)
      .save({ userId: name, email: `${name}@example.com`, password: 'x' });
    await db
      .getRepository(EnterpriseMembership)
      .insert({ userId: user.id, organizationId, role: role as any, team: '' });
    return user.id;
  };
  const as = (id: number, authVersion = 0) => ({ id, authVersion });
  const share = (recipientId: number) => sharing.share(owner, artifactId, { recipientId });
  const start = (actor: number, body = 'Please check section 2', options = {}) =>
    comments.createThread(
      artifactId,
      { requestId: randomUUID(), revision: 1, body },
      as(actor),
      options,
    );
  const reply = (actor: number, threadId: string, body = 'Done') =>
    comments.reply(artifactId, threadId, { requestId: randomUUID(), body }, as(actor));
  const setStatus = (actor: number, threadId: string, status: string, expectedStatusVersion = 0) =>
    comments.setThreadStatus(
      artifactId,
      threadId,
      { requestId: randomUUID(), status, expectedStatusVersion },
      as(actor),
    );
  const events = async (actor: number, authVersion = 0) =>
    (await bell.list(as(actor, authVersion))).items.map(item => item.event);
  const rows = async () => ({
    threads: await db.getRepository(ArtifactCommentThread).count(),
    comments: await db.getRepository(ArtifactComment).count(),
    receipts: await db.getRepository(ArtifactCommentReceipt).count(),
    notifications: await db.getRepository(ArtifactCommentNotification).count(),
  });
  const tick = () => new Promise(resolve => setTimeout(resolve, 5));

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
    comments = new AiArtifactCommentService(db);
    bell = new CommentNotificationService(db, {} as any);
    owner = await person('owner', 'editor');
    mate = await person('mate', 'viewer');
    peer = await person('peer', 'editor');
    stranger = await person('stranger', 'editor');
    artifactId = (
      await artifacts.create({ actorId: owner }, ORG, {
        kind: 'html',
        title: 'Launch page',
        content: { html: '<h1>Launch</h1>' },
      })
    ).id;
    await share(mate);
    await tick();
  });
  afterEach(() => db.destroy());

  it('lets a recipient comment and the owner answer', async () => {
    const { thread } = await start(mate);
    await reply(owner, thread.id, 'Fixed');

    const seen = await comments.list(artifactId, as(mate));
    expect(seen).toMatchObject({ revision: 1, threads: [{ id: thread.id, status: 'open' }] });
    expect(seen.threads[0].comments.map(item => [item.author.userId, item.body])).toEqual([
      ['mate', 'Please check section 2'],
      ['owner', 'Fixed'],
    ]);
    expect(JSON.stringify(seen)).not.toContain('@example');
  });

  it('refuses everyone the artifact is not open to, the same way as a missing one', async () => {
    const { thread } = await start(mate);
    for (const [id, actor] of [
      [artifactId, stranger],
      [randomUUID(), owner],
    ] as const)
      await expect(comments.list(id, as(actor))).rejects.toMatchObject({ status: 404 });
    await expect(start(stranger)).rejects.toMatchObject({ status: 404 });
    await expect(reply(stranger, thread.id)).rejects.toMatchObject({ status: 404 });

    await sharing.revoke(owner, artifactId, String(mate));
    await expect(comments.list(artifactId, as(mate))).rejects.toMatchObject({ status: 404 });
    await expect(reply(mate, thread.id)).rejects.toMatchObject({ status: 404 });
  });

  it('closes the comments, not the content, to an owner who moved to another organization', async () => {
    await start(mate);
    await db
      .getRepository(EnterpriseMembership)
      .update({ userId: owner }, { organizationId: OTHER_ORG });

    await expect(comments.list(artifactId, as(owner))).rejects.toMatchObject({ status: 404 });
    await expect(sharing.view(owner, artifactId)).resolves.toMatchObject({ id: artifactId });
    expect(await events(owner)).toEqual([]);
    expect(await bell.unreadCount(as(owner))).toEqual({ count: 0 });
  });

  it('refuses a session from before the account changed', async () => {
    await db.getRepository(User).update(owner, { authVersion: 1 });

    await expect(comments.list(artifactId, as(owner, 0))).rejects.toMatchObject({ status: 404 });
    await expect(comments.list(artifactId, as(owner, 1))).resolves.toMatchObject({ revision: 1 });
  });

  it('keeps the connection inside its organization and records the AI that wrote', async () => {
    await expect(
      start(mate, 'x', { ai: AI, expectedOrganizationId: OTHER_ORG }),
    ).rejects.toMatchObject({ status: 404 });
    const { thread } = await start(mate, 'x', { ai: AI, expectedOrganizationId: ORG });

    expect(thread.author).toEqual({ kind: 'ai', userId: 'mate', clientName: 'Claude' });
  });

  it('checks the connection before anything is written', async () => {
    const refuse = jest.fn().mockRejectedValue(new Error('grant revoked'));
    await expect(start(mate, 'x', { beforeAccess: refuse })).rejects.toThrow('grant revoked');
    expect((await rows()).threads).toBe(0);
  });

  it('records a retried request once and refuses its ID for something else', async () => {
    const requestId = randomUUID();
    const send = (body: string) =>
      comments.createThread(artifactId, { requestId, revision: 1, body }, as(mate));
    const first = await send('Once');
    const again = await send('Once');

    expect([first.replayed, again.replayed]).toEqual([false, true]);
    expect(again.resultId).toBe(first.resultId);
    await expect(send('Other')).rejects.toMatchObject({ code: 'REQUEST_REUSED' });
    // The share's notice and the thread's notification for the owner.
    expect(await rows()).toMatchObject({ threads: 1, comments: 1, notifications: 2 });
  });

  it('refuses a comment on content that changed, and says on which revision old ones were left', async () => {
    await start(mate);
    await artifacts.update(
      { actorId: owner },
      { id: artifactId, expectedRevision: 1, content: { html: '<h1>New</h1>' } },
    );

    await expect(start(mate)).rejects.toMatchObject({
      status: 409,
      response: { code: 'REVISION_CONFLICT' },
    });
    const list = await comments.list(artifactId, as(mate));
    expect(list.revision).toBe(2);
    expect(list.threads[0].artifactRevision).toBe(1);
  });

  it('lets the owner and the author resolve and reopen, once per state', async () => {
    await share(peer);
    const { thread } = await start(mate);

    await expect(setStatus(peer, thread.id, 'resolved')).rejects.toMatchObject({ status: 403 });
    const resolved = await setStatus(owner, thread.id, 'resolved');
    expect(resolved.thread).toMatchObject({ status: 'resolved', resolvedBy: 'owner' });
    await expect(setStatus(mate, thread.id, 'open', 0)).rejects.toMatchObject({ status: 409 });
    expect((await setStatus(mate, thread.id, 'open', 1)).thread.status).toBe('open');
  });

  it('shows one conversation to everyone it is shared with, and tells them', async () => {
    await share(peer);
    await tick();
    const { thread } = await start(owner, 'What do you think?');

    expect((await comments.list(artifactId, as(mate))).threads.map(item => item.id)).toEqual([
      thread.id,
    ]);
    expect(await events(mate)).toEqual(['thread.created', 'artifact.shared']);
    expect(await events(peer)).toEqual(['thread.created', 'artifact.shared']);
    expect(await events(owner)).toEqual([]);

    await reply(mate, thread.id);
    expect(await events(owner)).toEqual(['comment.replied']);
    expect(await events(peer)).toEqual(['thread.created', 'artifact.shared']);
    expect((await comments.list(artifactId, as(peer))).threads[0].comments).toHaveLength(2);
  });

  it('names the artifact in the notification and tells a person what their own AI did', async () => {
    const { thread } = await start(mate, 'x', { ai: AI });

    const [item] = (await bell.list(as(owner))).items;
    expect(item).toMatchObject({
      artifactKind: 'ai_artifact',
      artifactId,
      threadId: thread.id,
      title: 'Launch page',
      role: 'owner',
      actor: { kind: 'ai', userId: null, clientName: 'Claude' },
      read: false,
    });
    expect(await events(mate)).toEqual(['thread.created', 'artifact.shared']);
    expect(await bell.unreadCount(as(owner))).toEqual({ count: 1 });
  });

  it('hides notifications after a revoke and does not bring old ones back with a new share', async () => {
    const { thread } = await start(mate);
    await reply(owner, thread.id);
    expect(await events(mate)).toEqual(['comment.replied', 'artifact.shared']);

    await sharing.revoke(owner, artifactId, String(mate));
    await reply(owner, thread.id, 'While away');
    expect(await events(mate)).toEqual([]);
    expect(await bell.unreadCount(as(mate))).toEqual({ count: 0 });
    await tick();
    await share(mate);
    expect(await events(mate)).toEqual(['artifact.shared']);
    expect(await bell.unreadCount(as(mate))).toEqual({ count: 1 });

    await reply(owner, thread.id, 'Welcome back');
    expect(await events(mate)).toEqual(['comment.replied', 'artifact.shared']);
  });

  it('does not bring old notifications back when a suspended share is renewed', async () => {
    const { thread } = await start(mate);
    await reply(owner, thread.id);
    await db.getRepository(User).update(mate, { authVersion: 1 });
    expect(await events(mate, 1)).toEqual([]);

    await tick();
    await share(mate);
    expect(await events(mate, 1)).toEqual(['artifact.shared']);
  });

  it('removes the comments with the artifact, and only its own', async () => {
    const other = (
      await artifacts.create({ actorId: owner }, ORG, {
        kind: 'html',
        title: 'Other',
        content: { html: '<p>Other</p>' },
      })
    ).id;
    await comments.createThread(
      other,
      { requestId: randomUUID(), revision: 1, body: 'Keep me' },
      as(owner),
      { ai: AI },
    );
    const { thread } = await start(mate);
    await reply(owner, thread.id);

    await artifacts.delete({ actorId: owner }, { id: artifactId, expectedRevision: 1 });

    expect(await rows()).toEqual({ threads: 1, comments: 1, receipts: 1, notifications: 1 });
    expect(await events(mate)).toEqual([]);
  });

  it('tells each recipient of a share once, and a repeated share adds nothing', async () => {
    await share(peer);
    await share(mate);
    await share(peer);

    expect(await events(mate)).toEqual(['artifact.shared']);
    expect(await events(peer)).toEqual(['artifact.shared']);
    expect(await events(owner)).toEqual([]);
    expect(
      await db.getRepository(ArtifactCommentNotification).countBy({ event: 'artifact.shared' }),
    ).toBe(2);
  });

  it('shows a re-shared artifact once, dated by the new share', async () => {
    await sharing.revoke(owner, artifactId, String(mate));
    await tick();
    await share(mate);

    const current = await db
      .getRepository(AiArtifactShare)
      .findOneByOrFail({ artifactId, recipientId: mate });
    const page = await bell.list(as(mate));
    expect(page.items).toEqual([
      expect.objectContaining({
        artifactKind: 'ai_artifact',
        artifactId,
        threadId: null,
        event: 'artifact.shared',
        createdAt: current.createdAt,
        read: false,
      }),
    ]);
    expect(await bell.unreadCount(as(mate))).toEqual({ count: 1 });
  });

  it('names the AI client in a share an MCP connection made', async () => {
    await sharing.shareByLogin(
      db.manager,
      { id: owner, kind: 'ai', clientName: 'Claude Code' },
      ORG,
      { id: artifactId, recipientUserIds: ['peer'], expectedRevision: 1 },
    );

    expect((await bell.list(as(peer))).items).toEqual([
      expect.objectContaining({
        event: 'artifact.shared',
        title: 'Launch page',
        role: 'recipient',
        actor: { kind: 'ai', userId: null, clientName: 'Claude Code' },
      }),
    ]);
  });

  it('writes no share notice for an MCP batch that fails', async () => {
    await expect(
      db.transaction(manager =>
        sharing.shareByLogin(manager, { id: owner, kind: 'ai', clientName: 'Claude Code' }, ORG, {
          id: artifactId,
          recipientUserIds: ['peer', 'nobody'],
          expectedRevision: 1,
        }),
      ),
    ).rejects.toThrow();

    expect(await db.getRepository(AiArtifactShare).countBy({ recipientId: peer })).toBe(0);
    expect(await db.getRepository(ArtifactCommentNotification).countBy({ recipientId: peer })).toBe(
      0,
    );
  });

  it('hides malformed notifications without failing the list or the count', async () => {
    const base = {
      recipientId: mate,
      organizationKey: ORG,
      artifactId,
      relationVersion: null,
      actorKind: 'user',
      actorId: owner,
      aiClientName: null,
      createdAt: new Date().toISOString(),
      readAt: null,
    };
    await db.getRepository(ArtifactCommentNotification).insert([
      {
        ...base,
        id: randomUUID(),
        artifactKind: 'ai_artifact',
        threadId: null,
        event: 'thread.created',
      },
      {
        ...base,
        id: randomUUID(),
        artifactKind: 'ai_artifact',
        threadId: 'gone',
        event: 'artifact.shared',
      },
      {
        ...base,
        id: randomUUID(),
        artifactKind: 'report',
        threadId: null,
        event: 'artifact.shared',
      },
      {
        ...base,
        id: randomUUID(),
        artifactKind: 'report',
        threadId: null,
        event: 'thread.created',
      },
    ]);

    expect(await events(mate)).toEqual(['artifact.shared']);
    expect(await bell.unreadCount(as(mate))).toEqual({ count: 1 });
  });

  describe('text anchors on a document', () => {
    const markdown = 'Intro\n\nPlease check section 2. Then check it again.';
    let documentId: string;
    const anchorFor = (quote: string, from = 0) => {
      const at = markdown.indexOf(quote, from);
      return {
        kind: 'text' as const,
        start: at,
        end: at + quote.length,
        quote,
        prefix: markdown.slice(Math.max(0, at - 32), at),
        suffix: markdown.slice(at + quote.length, at + quote.length + 32),
      };
    };
    const threadWith = (anchor: unknown, revision = 1) =>
      comments.createThread(
        documentId,
        { requestId: randomUUID(), revision, body: 'Check this', anchor },
        as(mate),
      );
    const headOf = async (text: string) => {
      const current = await artifacts.get({ actorId: owner }, documentId);
      await artifacts.update(
        { actorId: owner },
        { id: documentId, expectedRevision: current.revision, content: { markdown: text } },
      );
    };
    const listed = async () => (await comments.list(documentId, as(mate))).threads[0];

    beforeEach(async () => {
      documentId = (
        await artifacts.create({ actorId: owner }, ORG, {
          kind: 'document',
          title: 'Plan',
          content: { markdown },
        })
      ).id;
      await sharing.share(owner, documentId, { recipientId: mate });
      await tick();
    });

    it('stores the place the quote has in the head, not the offsets the author sent', async () => {
      const wrong = { ...anchorFor('section 2'), start: 0, end: 9 };
      const { thread } = await threadWith(wrong, 1);
      const at = markdown.indexOf('section 2');
      expect(thread.anchor).toMatchObject({ kind: 'text', start: at, end: at + 9 });
      expect(thread.location).toEqual({ status: 'exact', start: at, end: at + 9 });
    });

    it('accepts a text anchor written on an older revision of a document that saves itself', async () => {
      await headOf('Intro. ' + markdown);
      const { thread } = await threadWith(anchorFor('section 2'), 1);
      expect(thread.artifactRevision).toBe(2);
      expect(thread.anchor).toMatchObject({ quote: 'section 2' });
    });

    it('refuses with a code of its own when the quote is missing or in more than one place', async () => {
      await expect(
        threadWith({ ...anchorFor('section 2'), quote: 'section 9' }),
      ).rejects.toMatchObject({
        status: 409,
        response: { code: 'ARTIFACT_ANCHOR_NOT_LOCATED' },
      });
      await expect(
        threadWith({ ...anchorFor('check'), start: 0, end: 5, prefix: '', suffix: '' }),
      ).rejects.toMatchObject({
        status: 409,
        response: { code: 'ARTIFACT_ANCHOR_NOT_LOCATED' },
      });
    });

    it('refuses a text anchor on a kind that is not a document', async () => {
      await expect(
        comments.createThread(
          artifactId,
          { requestId: randomUUID(), revision: 1, body: 'x', anchor: anchorFor('Launch') },
          as(mate),
        ),
      ).rejects.toMatchObject({ status: 400 });
    });

    it('refuses a quote that splits a character', async () => {
      await expect(
        threadWith({ ...anchorFor('section 2'), quote: '\uDE00 2' }),
      ).rejects.toMatchObject({ status: 400 });
    });

    it('takes the place along when the document is saved, and says when the words are gone', async () => {
      const rows = '- Seoul: late\n- Busan: late\n';
      await headOf(rows);
      const place = (text: string, row: string) => {
        const start = text.indexOf('late', text.indexOf(row));
        return { status: 'exact', start, end: start + 4 };
      };
      const start = rows.indexOf('late');
      await threadWith({
        kind: 'text',
        start,
        end: start + 4,
        quote: 'late',
        prefix: '- Seoul: ',
        suffix: '\n- Busan: late\n',
      });

      const longer = `- Daegu: late\n${rows}`;
      await headOf(longer);
      expect((await listed()).location).toEqual(place(longer, 'Seoul'));
      await headOf('- Daegu: late\n- Busan: late\n');
      expect(await listed()).toMatchObject({
        location: { status: 'detached' },
        anchor: { quote: 'late' },
      });
      await headOf(longer);
      expect((await listed()).location).toEqual(place(longer, 'Seoul'));
    });

    it('takes the place along when an earlier version is restored', async () => {
      await headOf(`${markdown} More.`);
      await threadWith(anchorFor('section 2'));
      await headOf(`Intro of today\n\n${markdown}`);
      await artifacts.restore(
        { actorId: owner },
        { id: documentId, revision: 1, expectedRevision: 3 },
      );
      expect((await listed()).location).toMatchObject({ start: markdown.indexOf('section 2') });
    });

    it('hides removed words of an earlier thread from a colleague who came later', async () => {
      const { thread } = await threadWith(anchorFor('section 2'));
      await db.manager.update(
        ArtifactCommentThread,
        { id: thread.id },
        { createdAt: '2020-01-01T00:00:00.000Z' },
      );
      await sharing.share(owner, documentId, { recipientId: peer });
      const seenBy = async (user: number) =>
        (await comments.list(documentId, as(user))).threads[0].anchor;

      await headOf(markdown.replace('Please check', 'See'));
      expect(await seenBy(peer)).toMatchObject({ quote: 'section 2', prefix: 'Intro\n\nSee ' });
      await headOf('Nothing of it is left.');
      expect(await seenBy(peer)).toMatchObject({ quote: '', prefix: '', suffix: '' });
      expect(await seenBy(mate)).toMatchObject({ quote: 'section 2' });
      expect(await seenBy(owner)).toMatchObject({ quote: 'section 2' });
    });

    it('gives nobody the text that was written and removed while they had no access', async () => {
      await threadWith(anchorFor('section 2'));
      await sharing.revoke(owner, documentId, String(mate));
      await headOf(markdown.replace('section 2', 'section 2 (secret plan)'));
      await headOf('Nothing of it is left.');
      await sharing.share(owner, documentId, { recipientId: mate });
      const { threads } = await comments.list(documentId, as(mate));
      expect(threads[0].anchor).toMatchObject({ quote: 'section 2', prefix: '', suffix: '' });
    });

    it('answers the places of the revision it names when a save comes between its queries', async () => {
      await threadWith(anchorFor('section 2'));
      const now = `Intro of today\n\n${markdown}`;
      const service = comments as any;
      const open = service.open.bind(comments);
      const opened = jest.spyOn(service, 'open').mockImplementationOnce(async (...args: any[]) => {
        const artifact = await open(...args);
        return { ...artifact, revision: artifact.revision - 1 };
      });
      await headOf(now);
      const list = await comments.list(documentId, as(owner));
      expect(opened).toHaveBeenCalledTimes(2);
      expect(list).toMatchObject({
        revision: 2,
        threads: [{ location: { start: now.indexOf('section 2') } }],
      });
      opened.mockRestore();
    });

    it('does not place a whole-artifact thread on an old revision', async () => {
      await headOf(markdown + ' More.');
      await expect(
        comments.createThread(
          documentId,
          { requestId: randomUUID(), revision: 1, body: 'Whole' },
          as(mate),
        ),
      ).rejects.toMatchObject({ response: { code: 'REVISION_CONFLICT' } });
    });
  });

  it('lets an AI resolve with its own provenance, and checks its grant inside the write', async () => {
    const { thread } = await start(mate);
    const resolve = (options: Record<string, unknown>) =>
      comments.setThreadStatus(
        artifactId,
        thread.id,
        { requestId: randomUUID(), status: 'resolved', expectedStatusVersion: 0 },
        as(mate),
        options,
      );

    await expect(
      resolve({ ai: AI, beforeAccess: async () => Promise.reject(new Error('grant revoked')) }),
    ).rejects.toThrow('grant revoked');
    expect((await comments.list(artifactId, as(mate))).threads[0].status).toBe('open');

    const done = await resolve({ ai: AI });
    expect(done.thread).toMatchObject({ status: 'resolved', resolvedBy: 'mate' });
    const notice = await db
      .getRepository(ArtifactCommentNotification)
      .findOneByOrFail({ recipientId: owner, event: 'thread.resolved' });
    expect(notice).toMatchObject({ actorKind: 'ai', aiClientName: 'Claude' });
  });
});
