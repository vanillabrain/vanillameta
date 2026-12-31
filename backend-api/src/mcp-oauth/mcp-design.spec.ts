jest.mock('../ai/ai.service', () => ({ AiService: class {} }));
jest.mock('@ai-sdk/provider', () => ({}));
jest.mock('@ai-sdk/anthropic', () => ({ createAnthropic: jest.fn() }));
jest.mock('@ai-sdk/openai', () => ({ createOpenAI: jest.fn() }));
jest.mock('@ai-sdk/openai-compatible', () => ({ createOpenAICompatible: jest.fn() }));
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { DataSource } from 'typeorm';
import { DESIGN_RULES } from '../ai-artifacts/ai-artifact-design';
import { AiArtifactImage } from '../ai-artifacts/ai-artifact-image.entity';
import { AiArtifactLink } from '../ai-artifacts/ai-artifact-link.entity';
import { AiArtifactShare } from '../ai-artifacts/ai-artifact-share.entity';
import { AiArtifactVersion } from '../ai-artifacts/ai-artifact-version.entity';
import { AiArtifactWeek } from '../ai-artifacts/ai-artifact-week.entity';
import { AiArtifact } from '../ai-artifacts/ai-artifact.entity';
import { AiArtifactsService } from '../ai-artifacts/ai-artifacts.service';
import { EnterpriseMembership } from '../enterprise/entities/enterprise-membership.entity';
import { User } from '../user/entities/user.entity';
import { buildMcpServer, McpServerDeps } from './mcp-server';

const board = (id: string, inner = `<h1>${id}</h1>`) =>
  `<section id="${id}" data-name="${id} 안" data-width="390" data-height="844">${inner}</section>`;
const three = [board('b1'), board('b2'), board('b3')].join('\r\n\n');
const listOf = (...ids: string[]) =>
  ids.map(id => ({ id, name: `${id} 안`, width: 390, height: 844 }));
const named = (id: string) => ({ id, name: `${id} 안` });

describe('a design over MCP', () => {
  let db: DataSource;
  let client: Client;
  let close: () => Promise<void>;

  beforeAll(async () => {
    db = await new DataSource({
      type: 'sqlite',
      database: ':memory:',
      entities: [
        AiArtifact,
        AiArtifactImage,
        AiArtifactLink,
        AiArtifactShare,
        AiArtifactVersion,
        AiArtifactWeek,
        EnterpriseMembership,
        User,
      ],
      synchronize: true,
    }).initialize();
    await db
      .getRepository(User)
      .save({ id: 7, userId: 'owner', email: 'o@x.test', password: 'x' } as never);
    await db
      .getRepository(EnterpriseMembership)
      .save({ userId: 7, organizationId: 3, role: 'editor' } as never);
    const server = buildMcpServer(
      {
        grantId: 'grant',
        actorId: 7,
        authVersion: 0,
        organizationId: 3,
        clientName: 'Test client',
        scopes: ['artifacts:read', 'artifacts:write', 'artifacts:read-shared'],
      },
      {
        auth: { revalidate: jest.fn(), runAuthorized: (_, run) => db.transaction(run) },
        artifacts: new AiArtifactsService(db.getRepository(AiArtifact)),
        teamArtifacts: {
          getShared: async () => ({ kind: 'design', content: { html: three } }),
        },
        webBase: 'http://web.test',
      } as unknown as McpServerDeps,
    );
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: 'spec', version: '1.0.0' });
    await server.connect(serverSide);
    await client.connect(clientSide);
    close = async () => {
      await client.close();
      await server.close();
    };
  });
  afterAll(async () => {
    await close();
    await db.destroy();
  });

  const call = async (name: string, args: Record<string, unknown>) => {
    const { isError, content } = (await client.callTool({ name, arguments: args })) as any;
    return isError ? { error: content[0].text as string } : JSON.parse(content[0].text);
  };
  const create = async (html = three, kind = 'design') =>
    (await call('vm_create_artifact', { kind, title: '포스터', content: { html } })).id as string;
  const update = (id: string, input: Record<string, unknown>, expectedRevision = 1) =>
    call('vm_update_artifact', { id, expectedRevision, ...input });
  const read = (id: string, asked?: string) =>
    call('vm_get_artifact', { id, ...(asked === undefined ? {} : { board: asked }) });

  it('changes the sent board, keeps every other letter, and says what became of each', async () => {
    const id = await create();
    const changed = board('b2', '<h1>바뀜</h1>');
    expect(await update(id, { boards: { put: changed } })).toMatchObject({
      revision: 2,
      url: `http://web.test/ai-artifacts/${id}`,
      boards: { changed: [named('b2')], added: [], removed: [], kept: 2 },
    });
    expect((await read(id)).content.html).toBe(three.replace(board('b2'), changed));

    const boards = { put: board('b4'), remove: ['b1'], order: ['b4', 'b2', 'b3'] };
    expect((await update(id, { boards }, 2)).boards).toEqual({
      changed: [],
      added: [named('b4')],
      removed: [named('b1')],
      kept: 2,
      reordered: false,
    });
    expect((await read(id)).boards).toEqual(listOf('b4', 'b2', 'b3'));
  });

  it('says what became of the boards also when the whole design was sent', async () => {
    const id = await create();
    const html = three.replace('<h1>b3</h1>', '<h1>바뀜</h1>');
    expect((await update(id, { content: { html } })).boards).toMatchObject({
      changed: [named('b3')],
      kept: 2,
    });
  });

  it('says that only the order changed', async () => {
    const id = await create();
    expect((await update(id, { boards: { order: ['b3', 'b1', 'b2'] } })).boards).toEqual({
      changed: [],
      added: [],
      removed: [],
      kept: 3,
      reordered: true,
    });
  });

  it('gives one board with the list of all, and names them when it is not there', async () => {
    const id = await create();
    expect(await read(id, 'b2')).toMatchObject({
      content: { html: board('b2') },
      boards: listOf('b1', 'b2', 'b3'),
    });
    expect((await read(id, 'b9')).error).toBe('There is no board b9. The boards are b1, b2, b3.');
    const page = await create('<p>글</p>', 'html');
    expect((await read(page, 'b1')).error).toMatch(/only for a design/);
    expect(await read(page)).not.toHaveProperty('boards');
  });

  it('leads an AI to one board at a time when the design is too large for one answer', async () => {
    const id = await create(
      [1, 2].map(at => board(`b${at}`, `<p>${'가'.repeat(50_000)}</p>`)).join('\n'),
    );
    expect((await read(id)).error).toMatch(/one board at a time with board: b1, b2/);
    expect((await read(id, 'b1')).content.html).toContain('가가');
  });

  it.each([
    [
      'a tag that is not allowed',
      { boards: { put: board('b2', '<video></video>') } },
      /b2: <video> is not allowed/,
    ],
    [
      'a board that would swallow the others',
      { boards: { put: board('b1', '<p>신청</p><select><option>서울') } },
      /b1: <select> is not closed/,
    ],
    [
      'a whole design with such a board',
      { content: { html: three.replace('<h1>b1</h1>', '<table>') } },
      /b1: <table> is not closed/,
    ],
    ['a board that is not there', { boards: { remove: ['b9'] } }, /no board b9, only b1, b2, b3/],
    ['two ids in one', { boards: { order: ['b1,b2', 'b3'] } }, /order must name each/],
    ['nothing in boards', { boards: {} }, /put, remove or order is needed/],
    [
      'both ways at once',
      { boards: { put: board('b2') }, content: { html: three } },
      /content or boards, not both/,
    ],
    [
      'more boards than a design holds',
      { boards: { put: Array.from({ length: 20 }, (_, at) => board(`n${at}`)).join('') } },
      /23 boards, at most 20/,
    ],
  ])('refuses %s with a reason and saves nothing', async (_name, input, reason) => {
    const id = await create();
    expect((await update(id, input)).error).toMatch(reason);
    expect(await read(id)).toMatchObject({ revision: 1, content: { html: three } });
  });

  it('refuses boards over an older revision, and boards for another kind', async () => {
    const id = await create();
    await update(id, { boards: { put: board('b1', '<h1>먼저</h1>') } });
    expect((await update(id, { boards: { put: board('b2', '<h1>늦음</h1>') } })).error).toBe(
      'revision mismatch',
    );
    expect((await read(id)).content.html).toContain('먼저');
    const page = await create('<p>글</p>', 'html');
    expect((await update(page, { boards: { put: board('b1') } })).error).toMatch(
      /only a design has boards, this is a html/,
    );
  });

  it('lists the boards of a design that was shared', async () => {
    const id = '3f2b8a52-6c1e-4a57-9d3a-1f0c6f6a9b10';
    expect((await call('vm_get_shared_artifact', { id })).boards).toEqual(listOf('b1', 'b2', 'b3'));
  });

  it('gives the rules for a design with the content, where no client cuts them off', async () => {
    const { tools } = await client.listTools();
    const { description, inputSchema } = tools.find(({ name }) => name === 'vm_create_artifact');
    const content = inputSchema.properties.content as { description: string };
    for (const rule of DESIGN_RULES) expect(content.description).toContain(rule);
    expect(description).not.toContain(DESIGN_RULES[0]);
    expect(description).toContain('The rules for design stand with content.');
  });

  it('tells an AI to ask which board is meant', async () => {
    const { tools } = await client.listTools();
    const { description } = tools.find(({ name }) => name === 'vm_update_artifact');
    expect(description).toMatch(/ask which one is meant and do not change all/);
    expect(description).toMatch(/Tell the user which boards changed/);
  });
});
