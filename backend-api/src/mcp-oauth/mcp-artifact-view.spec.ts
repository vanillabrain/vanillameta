jest.mock('../ai/ai.service', () => ({ AiService: class {} }));
jest.mock('@ai-sdk/provider', () => ({}));
jest.mock('@ai-sdk/anthropic', () => ({ createAnthropic: jest.fn() }));
jest.mock('@ai-sdk/openai', () => ({ createOpenAI: jest.fn() }));
jest.mock('@ai-sdk/openai-compatible', () => ({ createOpenAICompatible: jest.fn() }));
import { Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import * as screen from './a2ui/screen';
import { MCP_SCOPES, McpScope } from './config';
import { TOOL_SCREENS } from './tool-screens';
import {
  ARTIFACT_LIST_VIEW_URI,
  ARTIFACT_VIEW_URI,
  buildMcpServer,
  McpServerDeps,
} from './mcp-server';

const ID = '3f2b8a52-6c1e-4a57-9d3a-1f0c6f6a9b10';
const VIEW = '<!doctype html><title>view</title>';
const artifact = (markdown = '# Hello ![a](https://x.test/a.png)') => ({
  id: ID,
  title: 'Q3 note',
  kind: 'document',
  revision: 2,
  updatedAt: '2026-12-08T10:00:00.000Z',
  content: { markdown },
});
const catalogs = (...supportedCatalogIds: string[]) => ({
  rendererCapabilities: { '1.0': { supportedCatalogIds } },
});
const EXTENSIONS = 'io.modelcontextprotocol/clientCapabilities';
const optIn = (settings: object = {}) => ({
  [EXTENSIONS]: { extensions: { 'org.a2ui/ui': settings } },
});

const listing = {
  items: [{ id: ID, title: 'Q3 <b>note</b>', kind: 'document', revision: 2, updatedAt: 'x' }],
};

async function open({
  scopes = ['artifacts:read'] as McpScope[],
  view = VIEW as string | null,
  get = jest.fn().mockResolvedValue(artifact()),
  list = jest.fn().mockResolvedValue(listing),
} = {}) {
  const deps = {
    auth: { revalidate: jest.fn() },
    read: {},
    reports: {},
    dashboards: {},
    artifacts: { get, list },
    webBase: 'http://web.test',
    artifactView: view,
  } as unknown as McpServerDeps;
  const server = buildMcpServer(
    {
      grantId: 'grant',
      actorId: 7,
      authVersion: 0,
      organizationId: 3,
      clientName: 'Test client',
      scopes,
    },
    deps,
  );
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'spec', version: '1.0.0' });
  await server.connect(serverSide);
  await client.connect(clientSide);
  return {
    client,
    read: (_meta?: Record<string, unknown>) =>
      client.callTool({
        name: 'vm_get_artifact',
        arguments: { id: ID },
        ...(_meta ? { _meta } : {}),
      }) as Promise<any>,
    list: (_meta?: Record<string, unknown>) =>
      client.callTool({
        name: 'vm_list_artifacts',
        arguments: {},
        ...(_meta ? { _meta } : {}),
      }) as Promise<any>,
    async close() {
      await client.close();
      await server.close();
    },
  };
}

const plain = { content: [{ type: 'text', text: JSON.stringify(artifact()) }] };

describe('vm_get_artifact for a client that draws A2UI', () => {
  let session: Awaited<ReturnType<typeof open>>;
  afterEach(async () => {
    jest.restoreAllMocks();
    await session.close();
  });

  it('gives a client that declares nothing the same result as before', async () => {
    session = await open();

    expect(await session.read()).toEqual(plain);
  });

  it.each([
    ['per-call renderer capabilities', { a2ui: catalogs(screen.BASIC_CATALOG_ID) }],
    ['the extension with no catalog list', optIn()],
    ['the extension listing the basic catalog', optIn(catalogs(screen.BASIC_CATALOG_ID))],
  ])('adds a defused screen beside the unchanged text for %s', async (_name, meta) => {
    session = await open();

    const result = await session.read(meta);

    expect(result.content).toEqual(plain.content);
    expect(result._meta['org.a2ui/ui']).toEqual({
      mimeType: 'application/a2ui+json',
      messages: screen.artifactScreen(plain, { neutralize: true }),
    });
    expect(JSON.stringify(result._meta)).not.toContain('Button');
  });

  it.each([
    ['only other catalogs', { a2ui: catalogs('https://x.test/catalog.json') }],
    ['the extension listing only other catalogs', optIn(catalogs('https://x.test/c.json'))],
    ['the extension, with per-call capabilities that lack ours', { ...optIn(), a2ui: catalogs() }],
    ['an empty a2ui entry', { a2ui: {} }],
  ])('adds no screen for %s', async (_name, meta) => {
    session = await open();

    expect(await session.read(meta)).toEqual(plain);
  });

  it('adds no screen to a failed read', async () => {
    session = await open({ get: jest.fn().mockRejectedValue(new NotFoundException()) });

    const result = await session.read(optIn());

    expect(result.isError).toBe(true);
    expect(result._meta).toBeUndefined();
  });

  it('still answers when the screen cannot be built', async () => {
    session = await open();
    jest.spyOn(screen, 'artifactScreen').mockImplementation(() => {
      throw new Error('boom');
    });

    expect(await session.read(optIn())).toEqual(plain);
  });

  it('sends the owner of an artifact over the result limit to the browser, not to permissions', async () => {
    session = await open({ get: jest.fn().mockResolvedValue(artifact('가'.repeat(100_000))) });

    const result = await session.read();

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain(`http://web.test/ai-artifacts/${ID}`);
    expect(result.content[0].text).not.toMatch(/authorize/);
  });

  it.each([
    ['a check that could not run', new ServiceUnavailableException()],
    ['an unexpected failure', new Error('SELECT secret')],
  ])('asks for a retry and logs %s', async (_name, failure) => {
    const log = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    session = await open({ get: jest.fn().mockRejectedValue(failure) });

    const result = await session.read();

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/Try again shortly/);
    expect(result.content[0].text).not.toContain('secret');
    expect(log).toHaveBeenCalled();
  });

  it('drops a screen over the result limit and keeps the text', async () => {
    const large = artifact('<'.repeat(100_000));
    session = await open({ get: jest.fn().mockResolvedValue(large) });

    const result = await session.read(optIn());

    expect(result).toEqual({ content: [{ type: 'text', text: JSON.stringify(large) }] });
  });
});

describe('vm_list_artifacts for a client that draws A2UI', () => {
  let session: Awaited<ReturnType<typeof open>>;
  afterEach(async () => {
    jest.restoreAllMocks();
    await session.close();
  });
  const page = { ...listing, total: 1, nextOffset: null };
  const plainList = { content: [{ type: 'text', text: JSON.stringify(page) }] };

  it('gives a client that declares nothing the same result as before', async () => {
    session = await open();

    expect(await session.list()).toEqual(plainList);
  });

  it('adds a defused list screen beside the unchanged text', async () => {
    session = await open();

    const result = await session.list(optIn());

    expect(result.content).toEqual(plainList.content);
    expect(result._meta['org.a2ui/ui']).toEqual({
      mimeType: 'application/a2ui+json',
      messages: screen.artifactListScreen(plainList, { neutralize: true }),
    });
    expect(JSON.stringify(result._meta)).toContain('Q3 <\u200bb>');
    // The open buttons are only for the MCP Apps page: this server has no tool for their events.
    expect(JSON.stringify(result._meta)).not.toContain('Button');
  });

  it('adds no screen for a client that lists only other catalogs', async () => {
    session = await open();

    expect(await session.list({ a2ui: catalogs('https://x.test/catalog.json') })).toEqual(
      plainList,
    );
  });

  it('still answers when the screen cannot be built', async () => {
    session = await open();
    jest.spyOn(screen, 'artifactListScreen').mockImplementation(() => {
      throw new Error('boom');
    });

    expect(await session.list(optIn())).toEqual(plainList);
  });

  it('adds no screen to a failed list', async () => {
    session = await open({ list: jest.fn().mockRejectedValue(new Error('db down')) });

    const result = await session.list(optIn());

    expect(result.isError).toBe(true);
    expect(result._meta).toBeUndefined();
  });
});

describe('the MCP Apps view of vm_get_artifact', () => {
  let session: Awaited<ReturnType<typeof open>>;
  afterEach(() => session.close());

  const tools = async () => (await session.client.listTools()).tools;

  it.each([
    ['vm_get_artifact', ARTIFACT_VIEW_URI],
    ['vm_list_artifacts', ARTIFACT_LIST_VIEW_URI],
  ])('points %s at its own ui resource that serves the built page', async (name, uri) => {
    session = await open();

    const tool = (await tools()).find(item => item.name === name);
    expect(tool._meta).toEqual({ ui: { resourceUri: uri }, 'ui/resourceUri': uri });
    expect((await session.client.readResource({ uri })).contents).toEqual([
      { uri, mimeType: 'text/html;profile=mcp-app', text: VIEW },
    ]);
  });

  it('lists exactly the two artifact pages', async () => {
    session = await open();

    expect((await session.client.listResources()).resources.map(item => item.uri)).toEqual([
      ARTIFACT_VIEW_URI,
      ARTIFACT_LIST_VIEW_URI,
    ]);
  });

  it('changes nothing else about the tool list', async () => {
    session = await open();
    const withView = await tools();
    await session.close();
    session = await open({ view: null });
    const without = await tools();

    expect(withView.map(tool => ({ ...tool, _meta: undefined }))).toEqual(without);
    expect(without.every(tool => tool._meta === undefined)).toBe(true);
    expect(session.client.getServerCapabilities().resources).toBeUndefined();
  });

  it('offers no resource to a connection that cannot read artifacts', async () => {
    session = await open({ scopes: ['artifacts:write'] });

    expect(session.client.getServerCapabilities().resources).toBeUndefined();
    expect((await tools()).every(tool => tool._meta === undefined)).toBe(true);
  });
});

describe('the tool screen map', () => {
  let session: Awaited<ReturnType<typeof open>>;
  afterEach(() => session.close());

  it('names every tool the server lists, so a new tool cannot ship without a screen decision', async () => {
    session = await open({ scopes: [...MCP_SCOPES] });

    const names = (await session.client.listTools()).tools.map(tool => tool.name).sort();

    expect(Object.keys(TOOL_SCREENS).sort()).toEqual(names);
  });

  it('points exactly the tools it gives a screen at a ui resource', async () => {
    session = await open({ scopes: [...MCP_SCOPES] });

    const withView = (await session.client.listTools()).tools
      .filter(tool => (tool._meta as any)?.ui?.resourceUri)
      .map(tool => tool.name)
      .sort();

    expect(withView).toEqual(
      Object.entries(TOOL_SCREENS)
        .filter(([, entry]) => 'screen' in entry)
        .map(([name]) => name)
        .sort(),
    );
  });
});
