jest.mock('../ai/ai.service', () => ({ AiService: class {} }));
jest.mock('@ai-sdk/provider', () => ({}));
jest.mock('@ai-sdk/anthropic', () => ({ createAnthropic: jest.fn() }));
jest.mock('@ai-sdk/openai', () => ({ createOpenAI: jest.fn() }));
jest.mock('@ai-sdk/openai-compatible', () => ({ createOpenAICompatible: jest.fn() }));
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { UnauthorizedException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { DataSource, EntityManager, QueryFailedError } from 'typeorm';
import { AiArtifactCommentService } from '../ai-artifacts/ai-artifact-comment.service';
import { ArtifactCommentThread, REPORT_COMMENT_ENTITIES } from '../reports/report-comment.entity';
import { AiArtifactLink } from '../ai-artifacts/ai-artifact-link.entity';
import { AiArtifactShare } from '../ai-artifacts/ai-artifact-share.entity';
import { AiArtifactSharingService } from '../ai-artifacts/ai-artifact-sharing.service';
import { AiArtifactTurn } from '../ai-artifacts/ai-artifact-turn.entity';
import { AiArtifactVersion } from '../ai-artifacts/ai-artifact-version.entity';
import { AiArtifactEntry } from '../ai-artifacts/ai-artifact-entry.entity';
import { AiArtifactImage } from '../ai-artifacts/ai-artifact-image.entity';
import { AiArtifactWeekReport } from '../ai-artifacts/ai-artifact-week-report.entity';
import { AiArtifactWeek } from '../ai-artifacts/ai-artifact-week.entity';
import { AiArtifact } from '../ai-artifacts/ai-artifact.entity';
import { AiArtifactsService } from '../ai-artifacts/ai-artifacts.service';
import { metadataTransaction } from '../common/metadata-work';
import { Database } from '../database/entities/database.entity';
import { EnterpriseMembership } from '../enterprise/entities/enterprise-membership.entity';
import { EnterpriseResourceGrant } from '../enterprise/entities/enterprise-resource-grant.entity';
import { Metric } from '../metric/entities/metric.entity';
import { User } from '../user/entities/user.entity';
import { MCP_SCOPES, McpScope } from './config';
import { McpArtifactService } from './mcp-artifact.service';
import { buildMcpServer, McpServerDeps } from './mcp-server';

const ORG = 7;
const OTHER_ORG = 8;
const WEB = 'http://web.test';
/** The scopes that existed before sharing through MCP: a grant approved then may hold any of them. */
const EARLIER_SCOPES: McpScope[] = [
  'sources:read',
  'documents:read',
  'reports:read',
  'comments:read',
  'comments:write',
  'suggestions:write',
  'shares:write',
  'dashboards:read',
  'dashboards:write',
  'dashboards:delete',
  'artifacts:read',
  'artifacts:write',
];
/** Every tool those scopes gave at that time. A later tool must ask for a scope added since. */
const EARLIER_TOOLS = [
  'vm_add_comment',
  'vm_add_dashboard_comment',
  'vm_create_artifact',
  'vm_create_dashboard',
  'vm_delete_artifact',
  'vm_describe_source',
  'vm_get_artifact',
  'vm_get_dashboard_removal',
  'vm_list_artifacts',
  'vm_list_commentable_dashboards',
  'vm_list_comments',
  'vm_list_dashboard_comments',
  'vm_list_dashboards',
  'vm_list_documents',
  'vm_list_metrics',
  'vm_list_report_shares',
  'vm_list_reports',
  'vm_list_sources',
  'vm_preview_dashboard',
  'vm_propose_metric',
  'vm_propose_report_edit',
  'vm_read_dashboard',
  'vm_read_dashboard_outline',
  'vm_read_document',
  'vm_read_report',
  'vm_remove_dashboard',
  'vm_reply_comment',
  'vm_reply_dashboard_comment',
  'vm_restore_dashboard',
  'vm_share_report',
  'vm_update_artifact',
  'vm_update_dashboard',
];

describe('AI artifacts shared through MCP', () => {
  let db: DataSource, artifacts: AiArtifactsService, sharing: AiArtifactSharingService;
  let owner: number, mate: number, peer: number;
  let metricRights: Set<string>;
  let metricChecksInTransaction: boolean[];
  let artifactId: string;
  const sessions: Array<() => Promise<void>> = [];
  const assertGrant = jest.fn();

  const person = async (name: string, role: string, organizationId = ORG) => {
    const user = await db
      .getRepository(User)
      .save({ userId: name, email: `${name}@example.com`, password: 'x' });
    await db
      .getRepository(EnterpriseMembership)
      .insert({ userId: user.id, organizationId, role: role as any, team: `${name}-team` });
    return user.id;
  };

  const connect = async (actorId: number, scopes: McpScope[], organizationId = ORG) => {
    const auth = {
      revalidate: jest.fn(),
      assertGrant,
      runAuthorized: (_: unknown, run: (manager: EntityManager) => Promise<unknown>) =>
        metadataTransaction(db, run),
    };
    const server = buildMcpServer(
      { grantId: 'grant', actorId, authVersion: 0, organizationId, clientName: 'Spec', scopes },
      {
        auth,
        artifacts,
        teamArtifacts: new McpArtifactService(
          sharing,
          new AiArtifactCommentService(db),
          auth as any,
        ),
        read: {},
        reports: {},
        dashboards: {},
        webBase: WEB,
      } as unknown as McpServerDeps,
    );
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'spec', version: '1.0.0' });
    await server.connect(serverSide);
    await client.connect(clientSide);
    sessions.push(async () => {
      await client.close();
      await server.close();
    });
    return {
      tools: async () => (await client.listTools()).tools,
      call: async (name: string, args: Record<string, unknown> = {}) => {
        const result = (await client.callTool({ name, arguments: args })) as any;
        const text = result.content[0].text as string;
        let json: any;
        try {
          json = JSON.parse(text);
        } catch {
          json = undefined;
        }
        return { isError: !!result.isError, text, json };
      },
    };
  };
  const sharer = () => connect(owner, ['artifacts:share']);
  const reader = (actorId = mate, organizationId = ORG) =>
    connect(actorId, ['artifacts:read-shared'], organizationId);
  const shareArgs = (patch: Record<string, unknown> = {}) => ({
    id: artifactId,
    recipientUserIds: ['mate'],
    expectedRevision: 1,
    confirmShare: true,
    ...patch,
  });
  const shareRows = () => db.getRepository(AiArtifactShare).count();

  beforeEach(async () => {
    assertGrant.mockReset();
    db = await new DataSource({
      type: 'sqlite',
      database: ':memory:',
      entities: [
        User,
        EnterpriseMembership,
        EnterpriseResourceGrant,
        Database,
        Metric,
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
    metricRights = new Set();
    metricChecksInTransaction = [];
    sharing = new AiArtifactSharingService(db.getRepository(AiArtifactShare), {
      canReadMetric: async (metricId, actor) => {
        metricChecksInTransaction.push(db.createQueryRunner().isTransactionActive);
        return metricRights.has(`${metricId}:${actor}`);
      },
      canReadKeptNumber: async (metricId, actor) => {
        metricChecksInTransaction.push(db.createQueryRunner().isTransactionActive);
        return metricRights.has(`${metricId}:${actor}`);
      },
    });
    owner = await person('owner', 'editor');
    mate = await person('mate', 'viewer');
    peer = await person('peer', 'editor');
    await person('outsider', 'editor', OTHER_ORG);
    artifactId = (
      await artifacts.create({ actorId: owner }, ORG, {
        kind: 'html',
        title: 'Launch page',
        content: { html: '<h1>Launch</h1>' },
      })
    ).id;
  });
  afterEach(async () => {
    for (const close of sessions.splice(0)) await close();
    await db.destroy();
  });

  it('gives a connection approved before these scopes no new tool', async () => {
    expect(EARLIER_SCOPES.every(scope => MCP_SCOPES.includes(scope))).toBe(true);
    const names = (await (await connect(owner, EARLIER_SCOPES)).tools()).map(tool => tool.name);

    expect(names.sort()).toEqual(EARLIER_TOOLS);
  });

  it('gives each new scope only its own tools', async () => {
    const names = async (scopes: McpScope[]) =>
      (await (await connect(owner, scopes)).tools()).map(tool => tool.name).sort();

    expect(await names(['artifacts:read-shared'])).toEqual([
      'vm_get_shared_artifact',
      'vm_list_shared_artifacts',
    ]);
    expect(await names(['artifacts:share'])).toEqual([
      'vm_list_artifact_shares',
      'vm_share_artifact',
    ]);
    expect(await names(['artifacts:restore'])).toEqual(['vm_restore_artifact']);
    expect(await names(['artifacts:images'])).toEqual(['vm_add_artifact_image']);
    // A copy can be read, so it needs the right to read what teammates shared.
    expect(await names(['artifacts:copy'])).toEqual([]);
    expect(await names(['artifacts:copy', 'artifacts:read-shared'])).toEqual([
      'vm_copy_artifact',
      'vm_get_shared_artifact',
      'vm_list_shared_artifacts',
    ]);
    // Resolving has its own scope; comments:write alone never brings the resolve tool.
    expect(await names(['artifacts:read-shared', 'comments:write'])).not.toContain(
      'vm_resolve_artifact_comment',
    );
    expect(await names(['artifacts:read-shared', 'comments:resolve'])).toEqual([
      'vm_get_shared_artifact',
      'vm_list_shared_artifacts',
      'vm_resolve_artifact_comment',
    ]);
  });

  it('shares with a teammate, whose own connection then finds and reads it', async () => {
    const shared = await (await sharer()).call('vm_share_artifact', shareArgs());
    expect(shared.isError).toBe(false);
    expect(shared.json).toMatchObject({
      id: artifactId,
      revision: 1,
      recipients: [{ userId: 'mate', outcome: 'shared' }],
      url: `${WEB}/ai-artifacts/${artifactId}`,
    });

    const mine = await reader();
    expect((await mine.call('vm_list_shared_artifacts')).json.items).toEqual([
      expect.objectContaining({ id: artifactId, title: 'Launch page', ownerName: 'owner' }),
    ]);
    expect((await mine.call('vm_get_shared_artifact', { id: artifactId })).json).toMatchObject({
      id: artifactId,
      kind: 'html',
      ownerName: 'owner',
      content: { html: '<h1>Launch</h1>' },
      url: `${WEB}/ai-artifacts/${artifactId}`,
    });
  });

  it('copies what a teammate shared, unless the owner turned copying off or the grade is too low', async () => {
    await sharing.share(owner, artifactId, { recipientId: peer });
    await sharing.share(owner, artifactId, { recipientId: mate });
    const scopes: McpScope[] = ['artifacts:read-shared', 'artifacts:copy'];
    const mine = await connect(peer, scopes);
    const tools = await mine.tools();
    // This connection has no list of its own artifacts to look in.
    expect(tools.find(tool => tool.name === 'vm_copy_artifact').description).not.toContain(
      'vm_list_artifacts',
    );
    const { json } = await mine.call('vm_copy_artifact', { id: artifactId });
    expect(json).toEqual({
      id: expect.any(String),
      kind: 'html',
      title: 'Launch page 사본',
      revision: 1,
      url: `${WEB}/ai-artifacts/${json.id}`,
    });
    expect(await artifacts.get({ actorId: peer }, json.id)).toMatchObject({
      content: { html: '<h1>Launch</h1>' },
    });

    const viewer = await (await connect(mate, scopes)).call('vm_copy_artifact', { id: artifactId });
    expect(viewer.json.error.code).toBe('FORBIDDEN');
    expect(viewer.json.error.message).not.toContain('turned copying off');

    await sharing.setCopyable(owner, artifactId, { copyable: false });
    const off = await mine.call('vm_copy_artifact', { id: artifactId });
    expect(off.isError).toBe(true);
    expect(off.json.error).toMatchObject({
      code: 'FORBIDDEN',
      retryable: false,
      message: expect.stringContaining('Do not rebuild it with vm_create_artifact'),
    });
    expect((await artifacts.list({ actorId: peer })).items).toHaveLength(1);
  });

  it('answers the same for an artifact that is not shared and one that does not exist', async () => {
    const mine = await reader();
    const unshared = await mine.call('vm_get_shared_artifact', { id: artifactId });
    const missing = await mine.call('vm_get_shared_artifact', {
      id: '3f2b8a52-6c1e-4a57-9d3a-1f0c6f6a9b10',
    });

    expect(unshared.json.error.code).toBe('NOT_FOUND');
    expect(unshared.text).toBe(missing.text);
    expect((await mine.call('vm_list_shared_artifacts')).json.items).toEqual([]);
  });

  it('refuses the read after the owner revokes, or either account changes', async () => {
    const mine = await reader();
    const read = async () =>
      (await mine.call('vm_get_shared_artifact', { id: artifactId })).json.error?.code;
    const share = () => sharing.share(owner, artifactId, { recipientId: mate });

    await share();
    expect(await read()).toBeUndefined();
    await sharing.revoke(owner, artifactId, String(mate));
    expect(await read()).toBe('NOT_FOUND');

    await share();
    await db.getRepository(User).update(owner, { active: false });
    expect(await read()).toBe('NOT_FOUND');
    await db.getRepository(User).update(owner, { active: true });
    expect(await read()).toBeUndefined();
    await db
      .getRepository(EnterpriseMembership)
      .update({ userId: owner }, { organizationId: OTHER_ORG });
    expect(await read()).toBe('NOT_FOUND');
  });

  it('keeps a connection inside the organization it was approved for', async () => {
    await sharing.share(owner, artifactId, { recipientId: mate });
    const elsewhere = await reader(mate, OTHER_ORG);

    expect((await elsewhere.call('vm_list_shared_artifacts')).json.items).toEqual([]);
    expect(
      (await elsewhere.call('vm_get_shared_artifact', { id: artifactId })).json.error.code,
    ).toBe('NOT_FOUND');
  });

  it('shares with every named teammate or with nobody', async () => {
    const mine = await sharer();
    for (const bad of ['outsider', 'nobody', 'owner']) {
      const result = await mine.call(
        'vm_share_artifact',
        shareArgs({ recipientUserIds: ['mate', bad] }),
      );
      expect(result.json.error.code).toBe('INVALID');
      expect(result.json.error.detail).toContain(bad);
    }
    expect(await shareRows()).toBe(0);

    const both = shareArgs({ recipientUserIds: ['mate', 'peer'] });
    expect((await mine.call('vm_share_artifact', both)).isError).toBe(false);
    expect((await mine.call('vm_share_artifact', both)).isError).toBe(false);
    expect(await shareRows()).toBe(2);
  });

  it('says what happened to each person: new, already there, or renewed after a suspension', async () => {
    const mine = await sharer();
    await mine.call('vm_share_artifact', shareArgs());
    const first = await db.getRepository(AiArtifactShare).findOneByOrFail({ recipientId: mate });

    const again = await mine.call(
      'vm_share_artifact',
      shareArgs({ recipientUserIds: ['mate', 'peer'] }),
    );
    expect(again.json.recipients).toEqual([
      { userId: 'mate', outcome: 'already' },
      { userId: 'peer', outcome: 'shared' },
    ]);
    expect(await db.getRepository(AiArtifactShare).findOneBy({ recipientId: mate })).toEqual(first);

    await db.getRepository(User).update(mate, { authVersion: 1 });
    await new Promise(resolve => setTimeout(resolve, 5));
    const renewed = await mine.call('vm_share_artifact', shareArgs());
    expect(renewed.json.recipients).toEqual([{ userId: 'mate', outcome: 'renewed' }]);
    const row = await db.getRepository(AiArtifactShare).findOneByOrFail({ recipientId: mate });
    expect(row.createdAt > first.createdAt).toBe(true);
  });

  it('reports contention and an unavailable check as retryable, not as a refusal', async () => {
    const mine = await sharer();
    const fail = (error: unknown) =>
      jest.spyOn(sharing, 'shareByLogin').mockRejectedValueOnce(error as Error);

    fail(new QueryFailedError('q', [], Object.assign(new Error('x'), { code: '40P01' })));
    expect((await mine.call('vm_share_artifact', shareArgs())).json.error).toMatchObject({
      code: 'CONFLICT',
      retryable: true,
    });
    fail(new Error('connection PRIVATE_HOST lost'));
    const broken = await mine.call('vm_share_artifact', shareArgs());
    expect(broken.json.error).toMatchObject({ code: 'UNAVAILABLE', retryable: true });
    expect(broken.text).not.toContain('PRIVATE_HOST');
  });

  it('shares only the revision the user reviewed', async () => {
    await artifacts.update(
      { actorId: owner },
      { id: artifactId, expectedRevision: 1, content: { html: '<h1>Changed</h1>' } },
    );

    const stale = await (await sharer()).call('vm_share_artifact', shareArgs());

    expect(stale.json.error.code).toBe('CONFLICT');
    expect(await shareRows()).toBe(0);
  });

  it('refuses to share for a grade that may not, for someone else, or without confirmation', async () => {
    for (const role of ['viewer', 'contributor']) {
      await db.getRepository(EnterpriseMembership).update({ userId: owner }, { role: role as any });
      expect((await (await sharer()).call('vm_share_artifact', shareArgs())).json.error.code).toBe(
        'FORBIDDEN',
      );
    }
    const other = await connect(peer, ['artifacts:share']);
    expect((await other.call('vm_share_artifact', shareArgs())).json.error.code).toBe('NOT_FOUND');
    expect((await other.call('vm_list_artifact_shares', { id: artifactId })).json.error.code).toBe(
      'NOT_FOUND',
    );
    await db.getRepository(EnterpriseMembership).update({ userId: owner }, { role: 'editor' });
    expect(
      (await (await sharer()).call('vm_share_artifact', shareArgs({ confirmShare: false })))
        .isError,
    ).toBe(true);
    expect(await shareRows()).toBe(0);
  });

  describe('comments', () => {
    const commenter = (actorId = mate, organizationId = ORG) =>
      connect(
        actorId,
        ['artifacts:read-shared', 'comments:read', 'comments:write'],
        organizationId,
      );
    const add = (patch: Record<string, unknown> = {}) => ({
      id: artifactId,
      revision: 1,
      body: 'Please shorten the intro',
      requestId: randomUUID(),
      confirmWrite: true,
      ...patch,
    });
    const threadRows = () => db.getRepository(ArtifactCommentThread).count();

    it('needs the shared-read scope beside a comment scope', async () => {
      const names = async (scopes: McpScope[]) =>
        (await (await connect(owner, scopes)).tools())
          .map(tool => tool.name)
          .filter(name => name.includes('artifact_comment'))
          .sort();

      expect(await names(['artifacts:read', 'comments:read', 'comments:write'])).toEqual([]);
      expect(await names(['artifacts:read-shared', 'comments:read'])).toEqual([
        'vm_list_artifact_comments',
      ]);
      expect(await names(['artifacts:read-shared', 'comments:write'])).toEqual([
        'vm_add_artifact_comment',
        'vm_reply_artifact_comment',
      ]);
    });

    it('carries a conversation between the two connections', async () => {
      await sharing.share(owner, artifactId, { recipientId: mate });
      const theirs = await commenter();
      const started = await theirs.call('vm_add_artifact_comment', add());
      expect(started.isError).toBe(false);
      const threadId = started.json.threadId;

      const mine = await commenter(owner);
      const replied = await mine.call('vm_reply_artifact_comment', {
        id: artifactId,
        threadId,
        body: 'Shortened',
        requestId: randomUUID(),
        confirmWrite: true,
      });
      expect(replied.isError).toBe(false);

      const listed = (await theirs.call('vm_list_artifact_comments', { id: artifactId })).json;
      expect(listed).toMatchObject({
        id: artifactId,
        revision: 1,
        totalThreads: 1,
        nextThreadOffset: null,
        url: `${WEB}/ai-artifacts/${artifactId}`,
      });
      expect(
        listed.threads[0].comments.map((item: any) => [
          item.author.userId,
          item.author.kind,
          item.author.clientName,
          item.body,
        ]),
      ).toEqual([
        ['mate', 'ai', 'Spec', 'Please shorten the intro'],
        ['owner', 'ai', 'Spec', 'Shortened'],
      ]);
    });

    it('refuses an artifact that is not shared, another organization and a stale revision', async () => {
      const theirs = await commenter();
      const code = async (call: Promise<any>) => (await call).json.error.code;
      expect(await code(theirs.call('vm_list_artifact_comments', { id: artifactId }))).toBe(
        'NOT_FOUND',
      );
      expect(await code(theirs.call('vm_add_artifact_comment', add()))).toBe('NOT_FOUND');

      await sharing.share(owner, artifactId, { recipientId: mate });
      const elsewhere = await commenter(mate, OTHER_ORG);
      expect(await code(elsewhere.call('vm_list_artifact_comments', { id: artifactId }))).toBe(
        'NOT_FOUND',
      );
      expect(await code(elsewhere.call('vm_add_artifact_comment', add()))).toBe('FORBIDDEN');
      expect(await code(theirs.call('vm_add_artifact_comment', add({ revision: 2 })))).toBe(
        'CONFLICT',
      );
      expect(await threadRows()).toBe(0);
    });

    it('checks the connection and both scopes inside the write', async () => {
      await sharing.share(owner, artifactId, { recipientId: mate });
      const theirs = await commenter();
      await theirs.call('vm_add_artifact_comment', add());
      expect(assertGrant).toHaveBeenCalledWith(
        expect.any(EntityManager),
        expect.objectContaining({ actorId: mate }),
        ['artifacts:read-shared', 'comments:write'],
      );

      assertGrant.mockRejectedValueOnce(new UnauthorizedException());
      const refused = await theirs.call('vm_add_artifact_comment', add());
      expect(refused.json.error.code).toBe('UNAUTHORIZED');
      expect(await threadRows()).toBe(1);
    });

    it('resolves a thread only for its author or the owner, with the grant checked', async () => {
      await sharing.share(owner, artifactId, { recipientId: mate });
      const mine = await commenter(owner);
      const ownThread = (await mine.call('vm_add_artifact_comment', add({ body: 'Owner note' })))
        .json.threadId;
      const theirs = await commenter();
      const theirThread = (await theirs.call('vm_add_artifact_comment', add({ body: 'Mate note' })))
        .json.threadId;
      const resolver = await connect(mate, ['artifacts:read-shared', 'comments:resolve']);
      const resolve = (threadId: string, expectedStatusVersion: number, status = 'resolved') =>
        resolver.call('vm_resolve_artifact_comment', {
          id: artifactId,
          threadId,
          status,
          expectedStatusVersion,
          requestId: randomUUID(),
          confirmWrite: true,
        });

      expect((await resolve(ownThread, 0)).json.error.code).toBe('FORBIDDEN');
      expect((await resolve(theirThread, 1)).json.error.code).toBe('CONFLICT');
      const done = await resolve(theirThread, 0);
      expect(done.isError).toBe(false);
      expect(assertGrant).toHaveBeenCalledWith(
        expect.any(EntityManager),
        expect.objectContaining({ actorId: mate }),
        ['artifacts:read-shared', 'comments:resolve'],
      );
      const listed = (await mine.call('vm_list_artifact_comments', { id: artifactId })).json;
      expect(listed.threads.find((thread: any) => thread.id === theirThread)).toMatchObject({
        status: 'resolved',
        statusVersion: 1,
      });

      assertGrant.mockRejectedValueOnce(new UnauthorizedException());
      expect((await resolve(theirThread, 1, 'open')).json.error.code).toBe('UNAUTHORIZED');
    });

    it('places a quote on a document, asks for context when the quote repeats, and lists the location', async () => {
      const markdown = 'Intro. Please check section 2. Then check it again.';
      const docId = (
        await artifacts.create({ actorId: owner }, ORG, {
          kind: 'document',
          title: 'Plan',
          content: { markdown },
        })
      ).id;
      await sharing.share(owner, docId, { recipientId: mate });
      const theirs = await commenter();
      const code = async (call: Promise<any>) => (await call).json.error.code;

      expect(
        await code(
          theirs.call('vm_add_artifact_comment', add({ id: docId, anchor: { quote: 'check' } })),
        ),
      ).toBe('CONFLICT');
      const placed = await theirs.call(
        'vm_add_artifact_comment',
        add({ id: docId, anchor: { quote: 'section 2', prefix: 'check ', suffix: '. Then' } }),
      );
      expect(placed.isError).toBe(false);
      const listed = (await theirs.call('vm_list_artifact_comments', { id: docId })).json;
      const at = markdown.indexOf('section 2');
      expect(listed.threads[0]).toMatchObject({
        anchor: { kind: 'text', start: at, end: at + 9, quote: 'section 2' },
        location: { status: 'exact', start: at, end: at + 9 },
      });
      await sharing.share(owner, artifactId, { recipientId: mate });
      expect(
        await code(theirs.call('vm_add_artifact_comment', add({ anchor: { quote: 'Launch' } }))),
      ).toBe('INVALID');
    });

    it('answers a write with its ids', async () => {
      await sharing.share(owner, artifactId, { recipientId: mate });
      const mine = await commenter(owner);
      const { threadId } = (await mine.call('vm_add_artifact_comment', add({ body: 'PRIVATE' })))
        .json;
      const writer = await connect(mate, ['artifacts:read-shared', 'comments:write']);
      const input = {
        id: artifactId,
        threadId,
        body: 'Mine',
        requestId: randomUUID(),
        confirmWrite: true,
      };
      const first = await writer.call('vm_reply_artifact_comment', input);
      expect(first.json).toEqual({
        replayed: false,
        operation: 'artifact.comment.reply',
        resultId: expect.any(String),
        threadId,
      });
      const again = await writer.call('vm_reply_artifact_comment', input);
      expect(again.json).toEqual({ ...first.json, replayed: true });
    });

    it('shortens a thread that is too long for one result and says how much is missing', async () => {
      const mine = await commenter(owner);
      const long = '가'.repeat(4000);
      const { threadId } = (await mine.call('vm_add_artifact_comment', add({ body: 'First' })))
        .json;
      for (let index = 0; index < 25; index++)
        await mine.call('vm_reply_artifact_comment', {
          id: artifactId,
          threadId,
          body: `${index}:${long.slice(10)}`,
          requestId: randomUUID(),
          confirmWrite: true,
        });
      await mine.call('vm_add_artifact_comment', add({ body: 'Next thread' }));

      const page = (await mine.call('vm_list_artifact_comments', { id: artifactId })).json;
      const [thread] = page.threads;
      expect(thread.comments[0].body).toBe('First');
      expect(thread.comments[thread.comments.length - 1].body).toMatch(/^24:/);
      expect(thread.omittedComments).toBe(26 - thread.comments.length);
      expect(thread.omittedComments).toBeGreaterThan(0);
      expect(page.nextThreadOffset).toBeNull();
      expect(page.threads[1].comments[0].body).toBe('Next thread');
      expect(page.threads[1].omittedComments).toBeUndefined();
    });

    it('pages a long list and returns every thread once', async () => {
      const mine = await commenter(owner);
      const body = '가'.repeat(4000);
      for (let index = 0; index < 20; index++)
        await mine.call('vm_add_artifact_comment', add({ body }));

      const seen: string[] = [];
      let threadOffset: number | null = 0;
      let pages = 0;
      while (threadOffset !== null) {
        const page: any = (
          await mine.call('vm_list_artifact_comments', { id: artifactId, threadOffset })
        ).json;
        seen.push(...page.threads.map((thread: any) => thread.id));
        threadOffset = page.nextThreadOffset;
        pages++;
      }
      expect(pages).toBeGreaterThan(1);
      expect(new Set(seen).size).toBe(20);
      expect(seen).toHaveLength(20);
    });
  });

  it('shows the owner who has it and whom they may add, by login ID', async () => {
    await sharing.share(owner, artifactId, { recipientId: mate });

    const listed = await (
      await sharer()
    ).call('vm_list_artifact_shares', { id: artifactId, query: '' });

    expect(listed.json).toMatchObject({
      id: artifactId,
      revision: 1,
      recipients: [{ userId: 'mate', team: 'mate-team', status: 'active', permission: 'view' }],
      publicLink: null,
      moreCandidates: false,
    });
    expect(listed.json.candidates).toEqual([
      { userId: 'mate', team: 'mate-team' },
      { userId: 'peer', team: 'peer-team' },
    ]);
    expect(listed.text).not.toMatch(/recipientId|@example/);
  });

  it('tells the owner what each teammate can see of the metric numbers, as the screen does', async () => {
    const page = await artifacts.create({ actorId: owner }, ORG, {
      kind: 'html',
      title: 'Sales',
      content: { html: '<script>vanillameta.metric(7)</script>' },
    });
    metricRights = new Set([`7:${owner}`, `7:${mate}`]);
    const mine = await sharer();

    const shared = await mine.call('vm_share_artifact', shareArgs({ id: page.id }));
    expect(shared.json.recipients).toEqual([{ userId: 'mate', outcome: 'shared', metrics: 'all' }]);
    expect(metricChecksInTransaction).toEqual([false, false]);

    const listed = await mine.call('vm_list_artifact_shares', { id: page.id, query: '' });
    expect(listed.json).toMatchObject({
      readsMetrics: true,
      recipients: [{ userId: 'mate', metrics: 'all' }],
    });
    for (const tool of await mine.tools())
      expect(tool.description).toMatch(/all, partly, none or unchecked/);
  });

  it('says where the owner of the data gives the right to it when a teammate lacks it, and names no data', async () => {
    const page = await artifacts.create({ actorId: owner }, ORG, {
      kind: 'html',
      title: 'Sales',
      content: { html: '<script>vanillameta.metric(7)</script>' },
    });
    const { id: databaseId } = await db.getRepository(Database).save({
      name: 'Secret orders',
      ownerId: owner,
      description: '',
      engine: 'duckdb',
      type: 'file',
      connectionConfig: '{}',
    });
    await db.getRepository(Metric).insert({
      id: 7,
      databaseId,
      name: 'orders',
      tableName: 'uploaded_data',
      aggregation: 'SUM' as any,
      expression: 'amount',
    });
    metricRights = new Set([`7:${owner}`]);
    const mine = await sharer();

    const shared = await mine.call('vm_share_artifact', shareArgs({ id: page.id }));
    const listed = await mine.call('vm_list_artifact_shares', { id: page.id, query: '' });
    for (const answer of [shared, listed]) {
      expect(answer.json).toMatchObject({
        recipients: [{ userId: 'mate', metrics: 'none' }],
        dataRights: expect.stringMatching(/share panel of the artifact at url/),
        url: expect.stringContaining(`/ai-artifacts/${page.id}`),
      });
      expect(answer.text).not.toContain('Secret orders');
    }

    metricRights.add(`7:${mate}`);
    const all = await mine.call('vm_list_artifact_shares', { id: page.id, query: '' });
    expect(all.json).not.toHaveProperty('dataRights');
  });

  it('tells the owner whether anyone with the link can open the artifact, without the token', async () => {
    const { token } = await sharing.createLink(owner, 0, artifactId, { expiresAt: null });

    const listed = await (
      await sharer()
    ).call('vm_list_artifact_shares', { id: artifactId, query: '' });

    expect(listed.json.publicLink).toEqual({
      status: 'active',
      expiresAt: null,
      revision: 1,
    });
    expect(listed.text).not.toContain(token);
    await sharing.revokeLink(owner, artifactId);
    const revoked = await (
      await sharer()
    ).call('vm_list_artifact_shares', { id: artifactId, query: '' });
    expect(revoked.json.publicLink).toBeNull();
  });
});
