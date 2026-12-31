import { createServer, Server } from 'http';
import { AddressInfo } from 'net';
import { ModelListError, listModels } from './model-list';

describe('listModels', () => {
  let server: Server;
  let baseUrl: string;
  let answer: { status: number; body: string; headers?: Record<string, string> };
  let seen: { url: string; headers: Record<string, unknown> }[];

  beforeEach(async () => {
    seen = [];
    server = createServer((req, res) => {
      seen.push({ url: req.url, headers: req.headers });
      res.writeHead(answer.status, answer.headers).end(answer.body);
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  });
  afterEach(() => new Promise(resolve => server.close(resolve)));

  const list = (provider: 'anthropic' | 'openai' | 'openai-compatible') =>
    listModels({ provider, apiKey: 'sk-x', baseUrl }, AbortSignal.timeout(5000));
  const answers = (data: unknown, status = 200) =>
    (answer = { status, body: JSON.stringify({ data }) });

  it('reads the names of Claude models, newest first', async () => {
    answers([
      { id: 'claude-old', display_name: 'Claude Old', created_at: '2025-01-01T00:00:00Z' },
      { id: 'claude-new', display_name: 'Claude New', created_at: '2026-12-01T00:00:00Z' },
    ]);
    expect(await list('anthropic')).toEqual([
      { id: 'claude-new', name: 'Claude New' },
      { id: 'claude-old', name: 'Claude Old' },
    ]);
    expect(seen[0]).toMatchObject({
      url: '/v1/models?limit=1000',
      headers: { 'x-api-key': 'sk-x', 'anthropic-version': '2023-06-01' },
    });
  });

  it('leaves out OpenAI models that do not chat, but nothing from another server', async () => {
    answers([
      { id: 'gpt-a', created: 1 },
      { id: 'text-embedding-b', created: 3 },
      { id: 'gpt-c', created: 2 },
      { id: 5 },
    ]);
    expect((await list('openai')).map(({ id }) => id)).toEqual(['gpt-c', 'gpt-a']);
    expect((await list('openai-compatible')).map(({ id }) => id)).toContain('text-embedding-b');
    expect(seen[0].headers.authorization).toBe('Bearer sk-x');
  });

  it('does not follow a redirect with the key', async () => {
    answer = { status: 302, body: '', headers: { location: '/elsewhere' } };
    await expect(list('openai')).rejects.toMatchObject({ status: 302 });
    expect(seen).toHaveLength(1);
  });

  it('fails on a refusal, on something that is not a list, and on an endless answer', async () => {
    answers([], 401);
    await expect(list('openai')).rejects.toMatchObject({ status: 401 });
    answer = { status: 200, body: '<html>' };
    await expect(list('openai-compatible')).rejects.toBeInstanceOf(ModelListError);
    answer = { status: 200, body: 'x'.repeat(2_100_000) };
    await expect(list('openai-compatible')).rejects.toBeInstanceOf(ModelListError);
  });
});
