jest.mock('ai', () => ({ generateText: jest.fn(), streamText: jest.fn(), tool: jest.fn() }));
jest.mock('@ai-sdk/provider', () => ({}));
jest.mock('@ai-sdk/anthropic', () => ({ createAnthropic: jest.fn() }));
jest.mock('@ai-sdk/openai', () => ({ createOpenAI: jest.fn() }));
jest.mock('@ai-sdk/openai-compatible', () => ({ createOpenAICompatible: jest.fn() }));
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createHash, randomBytes } from 'crypto';
import { request } from 'http';
import { DataSource } from 'typeorm';
import { gzipSync } from 'zlib';
import sharp from 'sharp';
import { AiArtifactEntry } from '../ai-artifacts/ai-artifact-entry.entity';
import { AiArtifactImage } from '../ai-artifacts/ai-artifact-image.entity';
import { AiArtifactLink } from '../ai-artifacts/ai-artifact-link.entity';
import { AiArtifactShare } from '../ai-artifacts/ai-artifact-share.entity';
import { AiArtifactSharingService } from '../ai-artifacts/ai-artifact-sharing.service';
import { AiArtifactTurn } from '../ai-artifacts/ai-artifact-turn.entity';
import { AiArtifactVersion } from '../ai-artifacts/ai-artifact-version.entity';
import { AiArtifactWeekReport } from '../ai-artifacts/ai-artifact-week-report.entity';
import { AiArtifactWeek } from '../ai-artifacts/ai-artifact-week.entity';
import { AiArtifact } from '../ai-artifacts/ai-artifact.entity';
import { AiArtifactsService } from '../ai-artifacts/ai-artifacts.service';
import { useBodyParsers } from '../common/body-parsers';
import { EnterpriseMembership } from '../enterprise/entities/enterprise-membership.entity';
import { EnterpriseOrganization } from '../enterprise/entities/enterprise-organization.entity';
import { REPORT_COMMENT_ENTITIES } from '../reports/report-comment.entity';
import { User } from '../user/entities/user.entity';
import { MCP_SCOPES, McpScope, readMcpConfig } from './config';
import { McpArtifactImageController } from './mcp-artifact-image.controller';
import { McpArtifactImageService } from './mcp-artifact-image.service';
import { McpArtifactService } from './mcp-artifact.service';
import { MCP_OAUTH_ENTITIES, McpOAuthGrant, McpOAuthToken } from './mcp-oauth.entities';
import { McpOAuthService } from './mcp-oauth.service';
import { McpServerDeps, buildMcpServer } from './mcp-server';

const later = () => new Date(Date.now() + 3_600_000);

describe('pictures from a connected AI', () => {
  const env = { ...process.env };
  let db: DataSource, app: INestApplication, auth: McpOAuthService, artifacts: AiArtifactsService;
  let sharing: AiArtifactSharingService, images: McpArtifactImageService;
  const close: Array<() => Promise<void>> = [];

  const connect = async (actorId: number, scopes: McpScope[] = [...MCP_SCOPES]) => {
    const { resource, fingerprint } = readMcpConfig();
    const grantId = `grant-${actorId}-${scopes.length}`;
    await db.getRepository(McpOAuthGrant).save({
      id: grantId,
      actorId,
      authVersion: 0,
      organizationId: 1,
      clientId: 'test-client',
      clientName: 'Test client',
      scopes,
      resource,
      configFingerprint: fingerprint,
      revoked: false,
      createdAt: new Date(),
      expiresAt: later(),
    } as any);
    const raw = createHash('sha256').update(grantId).digest('hex');
    await db.getRepository(McpOAuthToken).save({
      tokenHash: createHash('sha256').update(raw).digest('hex'),
      grantId,
      resource,
      expiresAt: later(),
    });
    const principal = await auth.authenticateBearer(`Bearer ${raw}`);
    const server = buildMcpServer(principal, {
      auth,
      artifacts,
      artifactImages: images,
      teamArtifacts: new McpArtifactService(sharing, {} as any, auth),
      read: {},
      reports: {},
      dashboards: {},
      webBase: 'http://localhost:3000',
    } as unknown as McpServerDeps);
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'spec', version: '1.0.0' });
    await server.connect(serverSide);
    await client.connect(clientSide);
    close.push(() => client.close());
    const call = async (name: string, args: Record<string, unknown>) => {
      const { content, isError } = (await client.callTool({ name, arguments: args })) as any;
      let json: any;
      try {
        json = JSON.parse(content[0].text);
      } catch {
        json = content[0].text;
      }
      return { isError: !!isError, json, content };
    };
    return { grantId, call };
  };
  const send = async (authorization: string, file: Buffer, type?: string) => {
    const response = await fetch(`${process.env.MCP_PUBLIC_API_URL}/mcp/artifact-images`, {
      method: 'PUT',
      headers: { authorization, ...(type && { 'content-type': type }) },
      body: new Uint8Array(file),
    });
    return { status: response.status, body: (await response.json()) as any };
  };
  const make = (kind: string, content: unknown) =>
    artifacts.create({ actorId: 1 }, 1, { kind, title: 'Plan', content });
  const photo = (side = 60) =>
    sharp({ create: { width: side, height: side / 2, channels: 3, background: '#d22' } })
      .withMetadata({ orientation: 6, exif: { IFD0: { Copyright: 'SECRET-PLACE' } } })
      .jpeg()
      .toBuffer();

  beforeEach(async () => {
    process.env.CONFIG_SECRET_KEY = 'mcp-test-hmac-secret';
    process.env.MCP_PUBLIC_WEB_URL = 'http://localhost:3000';
    process.env.MCP_OAUTH_CLIENTS_JSON = JSON.stringify([
      {
        id: 'test-client',
        name: 'Test client',
        redirectUris: ['http://localhost:9/callback'],
        scopes: MCP_SCOPES,
      },
    ]);
    db = await new DataSource({
      type: 'sqlite',
      database: ':memory:',
      entities: [
        User,
        EnterpriseMembership,
        EnterpriseOrganization,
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
        ...MCP_OAUTH_ENTITIES,
      ],
      synchronize: true,
    }).initialize();
    await db.getRepository(EnterpriseOrganization).save({ id: 1, name: 'Organization' });
    for (const id of [1, 2]) {
      await db
        .getRepository(User)
        .save({ id, userId: `user-${id}`, email: `${id}@example.com`, password: 'x' });
      await db
        .getRepository(EnterpriseMembership)
        .insert({ userId: id, organizationId: 1, role: 'editor' as any, team: 'Team' });
    }
    auth = new McpOAuthService(db);
    artifacts = new AiArtifactsService(db.getRepository(AiArtifact));
    sharing = new AiArtifactSharingService(db.getRepository(AiArtifactShare), {
      canReadMetric: async () => false,
      canReadKeptNumber: async () => false,
    });
    images = new McpArtifactImageService(auth, artifacts);
    const module = await Test.createTestingModule({
      controllers: [McpArtifactImageController],
      providers: [{ provide: McpArtifactImageService, useValue: images }],
    }).compile();
    app = module.createNestApplication({ bodyParser: false });
    useBodyParsers(app.getHttpAdapter().getInstance());
    app.setGlobalPrefix('v1');
    await app.listen(0, '127.0.0.1');
    process.env.MCP_PUBLIC_API_URL = `http://127.0.0.1:${app.getHttpServer().address().port}/v1`;
  });
  afterEach(async () => {
    for (const end of close.splice(0)) await end();
    await app.close();
    await db.destroy();
    process.env = { ...env };
  });

  it('shows a picture that the AI sent, upright, smaller and without where it was taken', async () => {
    const ai = await connect(1);
    const { id } = await make('document', { markdown: 'Plan' });
    const { json: ticket } = await ai.call('vm_add_artifact_image', { id });
    const sent = await photo(3000);
    expect(await sharp(sent).metadata()).toMatchObject({ width: 3000, orientation: 6 });
    expect(sent.toString('latin1')).toContain('SECRET-PLACE');
    const { status, body } = await send(ticket.authorization, sent);
    expect(status).toBe(201);
    expect(body.address).toMatch(/^vm-image:[0-9a-f]{16}$/);
    const markdown = `![Office](${body.address})`;
    const saved = await ai.call('vm_update_artifact', {
      id,
      expectedRevision: 1,
      content: { markdown },
    });
    expect(saved.isError).toBe(false);

    const seen = await ai.call('vm_get_artifact', { id, image: body.address });
    const [, picture] = seen.content;
    expect(picture).toMatchObject({ type: 'image', mimeType: 'image/webp' });
    const file = Buffer.from(picture.data, 'base64');
    expect(await sharp(file).metadata()).toMatchObject({ width: 1000, height: 2000 });
    expect(file.toString('latin1')).not.toContain('SECRET-PLACE');
    expect(Object.keys((await sharing.view(1, id)).images)).toHaveLength(1);
    expect((await ai.call('vm_get_artifact', { id })).json.content.markdown).toBe(markdown);
  });

  it('shows a picture only to those who can open the artifact, and only one it uses now', async () => {
    const [ai, mate] = [await connect(1), await connect(2)];
    const { id } = await make('html', { html: '<p>Plan</p>' });
    const { json: ticket } = await ai.call('vm_add_artifact_image', { id });
    const { address } = (await send(ticket.authorization, await photo())).body;
    const look = () => mate.call('vm_get_shared_artifact', { id, image: address });
    await sharing.share(1, id, { recipientId: 2 });
    expect((await look()).json.error.code).toBe('NOT_FOUND');
    await artifacts.update(
      { actorId: 1 },
      { id, expectedRevision: 1, content: { html: `<img src="${address}">` } },
    );
    expect((await look()).content[1].type).toBe('image');
    expect((await mate.call('vm_get_artifact', { id, image: address })).isError).toBe(true);
    await db.getRepository(AiArtifactShare).clear();
    expect((await look()).json.error.code).toBe('NOT_FOUND');
  });

  it('gives an address only for an own page or document', async () => {
    const mate = await connect(2);
    const ai = await connect(1);
    const { id } = await make('document', { markdown: 'Plan' });
    const chart = await make('sheet', { columns: ['a'], rows: [[1]] });
    expect((await mate.call('vm_add_artifact_image', { id })).json.error.code).toBe('NOT_FOUND');
    expect((await ai.call('vm_add_artifact_image', { id: chart.id })).json.error.code).toBe(
      'INVALID',
    );
  });

  it.each([
    [
      'the connection ended',
      () => db.getRepository(McpOAuthGrant).update({ actorId: 1 }, { revoked: true }),
    ],
    ['the account was stopped', () => db.getRepository(User).update({ id: 1 }, { active: false })],
    [
      'the grade no longer writes',
      () => db.getRepository(EnterpriseMembership).update({ userId: 1 }, { role: 'viewer' as any }),
    ],
    [
      'the artifact is gone',
      () =>
        db
          .getRepository(AiArtifact)
          .update({ ownerId: 1 }, { deletedAt: new Date().toISOString() }),
    ],
    [
      'ten minutes passed',
      async () => void jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 601_000),
    ],
  ])('takes no file once %s', async (_name, change) => {
    const ai = await connect(1);
    const { id } = await make('document', { markdown: 'Plan' });
    const { json: ticket } = await ai.call('vm_add_artifact_image', { id });
    await change();
    const { status } = await send(ticket.authorization, await photo());
    jest.restoreAllMocks();
    expect([401, 403, 404]).toContain(status);
    expect(await db.getRepository(AiArtifactImage).count()).toBe(0);
  });

  it('takes no ticket that it did not give out, and no file that is not a picture', async () => {
    const ai = await connect(1);
    const { id } = await make('document', { markdown: 'Plan' });
    const other = await make('document', { markdown: 'Other' });
    const { json: ticket } = await ai.call('vm_add_artifact_image', { id });
    const [payload, signature] = ticket.authorization.replace('Upload ', '').split('.');
    const forged = Buffer.from(
      Buffer.from(payload, 'base64url').toString().replace(id, other.id),
    ).toString('base64url');
    expect((await send(`Upload ${forged}.${signature}`, await photo())).status).toBe(401);
    expect((await send('Upload x', await photo())).status).toBe(401);
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>');
    for (const file of [svg, Buffer.from('text'), Buffer.alloc(0)])
      expect((await send(ticket.authorization, file)).status).toBe(400);
    const large = await send(ticket.authorization, Buffer.alloc(16 * 1024 * 1024));
    expect(large).toMatchObject({ status: 413, body: { error: expect.stringContaining('15 MB') } });
    expect(await db.getRepository(AiArtifactImage).count()).toBe(0);
  });

  it('takes the file whatever type the sender gives it', async () => {
    const ai = await connect(1);
    const { id } = await make('document', { markdown: 'Plan' });
    const { json: ticket } = await ai.call('vm_add_artifact_image', { id });
    const noise = { type: 'gaussian' as const, mean: 128, sigma: 60 };
    const file = await sharp({
      create: { width: 400, height: 400, channels: 3, background: '#000', noise },
    })
      .png()
      .toBuffer();
    expect(file.length).toBeGreaterThan(200_000);
    for (const type of ['application/x-www-form-urlencoded', 'application/json', 'image/png'])
      expect((await send(ticket.authorization, file, type)).status).toBe(201);
  });

  it('receives four files at once and asks for the rest again', async () => {
    const ai = await connect(1);
    const { id } = await make('document', { markdown: 'Plan' });
    const { json: ticket } = await ai.call('vm_add_artifact_image', { id });
    let release: () => void;
    const held = new Promise<void>(resolve => (release = resolve));
    const keep = jest.spyOn(images, 'keep').mockImplementation(async () => {
      await held;
      return { address: 'vm-image:0' };
    });
    const file = await photo();
    try {
      const first = [1, 2, 3, 4].map(() => send(ticket.authorization, file));
      while (keep.mock.calls.length < 4) await new Promise(resolve => setTimeout(resolve, 5));
      const fifth = send(ticket.authorization, file);
      const waited = new Promise(resolve => setTimeout(resolve, 2000, 'received'));
      expect(await Promise.race([fifth, waited])).toMatchObject({ status: 429 });
      release();
      expect((await Promise.all(first)).map(({ status }) => status)).toEqual([201, 201, 201, 201]);
    } finally {
      release();
      keep.mockRestore();
    }
    expect((await send(ticket.authorization, file)).status).toBe(201);
  });

  it.each([{}, { 'content-encoding': 'gzip' }])(
    'gives the place back when a sender leaves (%j)',
    async headers => {
      const ai = await connect(1);
      const { id } = await make('document', { markdown: 'Plan' });
      const { json: ticket } = await ai.call('vm_add_artifact_image', { id });
      const open = jest.spyOn(images, 'open');
      const start = gzipSync(randomBytes(50_000)).subarray(0, 20_000);
      for (let sender = 1; sender <= 4; sender++) {
        const leaving = request(`${process.env.MCP_PUBLIC_API_URL}/mcp/artifact-images`, {
          method: 'PUT',
          headers: { authorization: ticket.authorization, 'content-length': 1_000_000, ...headers },
        }).on('error', () => undefined);
        leaving.write(start);
        while (open.mock.calls.length < sender) await new Promise(r => setTimeout(r, 5));
        await open.mock.results[sender - 1].value;
        await new Promise(r => setTimeout(r, 50));
        leaving.destroy();
      }
      await new Promise(r => setTimeout(r, 200));
      open.mockRestore();
      expect((await send(ticket.authorization, await photo())).status).toBe(201);
    },
  );

  it('keeps the same picture once and at most 100 in all', async () => {
    const ai = await connect(1);
    const { id } = await make('document', { markdown: 'Plan' });
    const { json: ticket } = await ai.call('vm_add_artifact_image', { id });
    const file = await photo();
    const first = await send(ticket.authorization, file);
    expect(await send(ticket.authorization, file)).toEqual(first);
    const kept = db.getRepository(AiArtifactImage);
    expect(await kept.count()).toBe(1);
    const row = { artifactId: id, mediaType: 'image/webp', data: 'x', createdAt: 'x' };
    await kept.insert(
      Array.from({ length: 99 }, (_, index) => ({ ...row, id: `${index}`.padStart(16, '0') })),
    );
    expect((await send(ticket.authorization, await photo(80))).status).toBe(400);
    expect(await kept.count()).toBe(100);
  });
});
