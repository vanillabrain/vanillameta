import { readFileSync } from 'node:fs';
import { beforeEach, expect, it, vi } from 'vitest';
import { get, post } from '@/helpers/apiHelper';
import { AI_SCOPES, aiConnectionsService, ConsentRequest, validateDecisionRedirect } from '@/api/aiConnectionsService';
vi.mock('@/helpers/apiHelper', () => ({ get: vi.fn(), post: vi.fn() }));
const KINDS = {
  'sources:read': 'read',
  'documents:read': 'read',
  'reports:read': 'read',
  'comments:read': 'read',
  'comments:write': 'write',
  'suggestions:write': 'write',
  'shares:write': 'write',
} as const;
const request: ConsentRequest = {
  ticket: 'a'.repeat(64),
  clientName: 'Test AI',
  clientId: 'test-ai',
  organization: { id: 1, name: 'Current org' },
  accountLabel: 'user@example.test',
  requestedScopes: ['sources:read', 'documents:read'],
  scopeKinds: KINDS,
  expiresAt: '2099-10-29T01:00:00.000Z',
  reviewToken: 'signed-review',
  redirectUri: 'https://ai.example/callback',
};
beforeEach(() => vi.resetAllMocks());
it('reads plain JSON using the consent cookie without posting', async () => {
  vi.mocked(get).mockResolvedValue({ data: request });
  expect(await aiConnectionsService.request(request.ticket)).toEqual(request);
  expect(get).toHaveBeenCalledWith(
    '/ai-connections/requests/' + request.ticket,
    undefined,
    expect.objectContaining({ withCredentials: true }),
  );
  expect(post).not.toHaveBeenCalled();
});
it('sends only reviewed subset and prevents automatic write retry', async () => {
  vi.mocked(post).mockResolvedValue({
    data: { approved: true, redirectUrl: request.redirectUri + '?code=opaque&state=original' },
  });
  await aiConnectionsService.decide(request, { decision: 'approve', scopes: ['sources:read'] });
  expect(post).toHaveBeenCalledWith(
    '/ai-connections/requests/' + request.ticket + '/decision',
    { decision: 'approve', scopes: ['sources:read'], reviewToken: request.reviewToken },
    { _retry: true, withCredentials: true },
  );
});
it('rejects empty approval or scopes not requested before POST', async () => {
  await expect(aiConnectionsService.decide(request, { decision: 'approve', scopes: [] })).rejects.toThrow();
  await expect(
    aiConnectionsService.decide(
      { ...request, requestedScopes: ['sources:read'] },
      { decision: 'approve', scopes: ['documents:read'] },
    ),
  ).rejects.toThrow();
  expect(post).not.toHaveBeenCalled();
});
it('cancel sends empty scopes and requires access_denied', async () => {
  vi.mocked(post).mockResolvedValue({
    data: { approved: false, redirectUrl: request.redirectUri + '?error=access_denied&state=original' },
  });
  expect(await aiConnectionsService.decide(request, { decision: 'cancel', scopes: [] })).toContain('access_denied');
  expect(post).toHaveBeenCalledWith(
    expect.any(String),
    { decision: 'cancel', scopes: [], reviewToken: request.reviewToken },
    expect.any(Object),
  );
});
it.each([
  'https://evil.test/callback?code=x&state=s',
  'https://ai.example/other?code=x&state=s',
  'https://user:pass@ai.example/callback?code=x&state=s',
  'https://ai.example/callback?code=x&state=s#fragment',
  'http://ai.example/callback?code=x&state=s',
  'javascript:alert(1)',
  '//ai.example/callback?code=x&state=s',
  'https://ai.example/callback?code=x&state=s&next=https://evil.test',
  'https://ai.example/callback?code=x&state=s&error_description=extra',
  'https://ai.example/callback?code=x&code=y&state=s',
  'https://ai.example/callback?code=x',
  'https://ai.example/callback?code=x&state=s&error=access_denied',
])('rejects unexpected navigation %s', value => {
  expect(() => validateDecisionRedirect(value, request.redirectUri, true)).toThrow();
});
it('supports exact loopback HTTP and preserves static callback query', () => {
  const url = 'http://127.0.0.1:8765/callback?fixed=1&code=x&state=s';
  expect(validateDecisionRedirect(url, 'http://127.0.0.1:8765/callback?fixed=1', true)).toBe(url);
  expect(() =>
    validateDecisionRedirect(url.replace('fixed=1', 'fixed=2'), 'http://127.0.0.1:8765/callback?fixed=1', true),
  ).toThrow();
});
it('rejects organization-mixed lists and write scopes', async () => {
  vi.mocked(get).mockResolvedValue({ data: { configured: false, resourceUrl: null, organization: null, connections: [] } });
  expect((await aiConnectionsService.list()).configured).toBe(false);
  vi.mocked(get).mockResolvedValue({ data: { ...request, requestedScopes: ['sources:write'] } });
  await expect(aiConnectionsService.request(request.ticket)).rejects.toThrow();
});
it('accepts report and comment scopes but no unknown or duplicate scope', async () => {
  const scopes = [
    'sources:read',
    'documents:read',
    'reports:read',
    'comments:read',
    'comments:write',
    'suggestions:write',
    'shares:write',
  ];
  vi.mocked(get).mockResolvedValue({ data: { ...request, requestedScopes: scopes } });
  expect((await aiConnectionsService.request(request.ticket)).requestedScopes).toEqual(scopes);
  for (const requestedScopes of [['shares:delete'], ['reports:read', 'reports:read'], [...scopes, 'reports:read']]) {
    vi.mocked(get).mockResolvedValue({ data: { ...request, requestedScopes } });
    await expect(aiConnectionsService.request(request.ticket)).rejects.toThrow();
  }
});
it('refuses a request that leaves a requested scope without a kind or names an unknown kind', async () => {
  vi.mocked(get).mockResolvedValue({ data: { ...request, scopeKinds: { 'sources:read': 'read' } } });
  await expect(aiConnectionsService.request(request.ticket)).rejects.toThrow();
  vi.mocked(get).mockResolvedValue({ data: { ...request, scopeKinds: { ...KINDS, 'documents:read': 'publish' } } });
  await expect(aiConnectionsService.request(request.ticket)).rejects.toThrow();
  const { scopeKinds: _missing, ...withoutKinds } = request;
  vi.mocked(get).mockResolvedValue({ data: withoutKinds });
  await expect(aiConnectionsService.request(request.ticket)).rejects.toThrow();
});
it('revokes only the selected grant with no retry or actor body', async () => {
  vi.mocked(post).mockResolvedValue({ data: { revoked: true } });
  await aiConnectionsService.disconnect('grant-id');
  expect(post).toHaveBeenCalledWith('/ai-connections/grant-id/disconnect', {}, { _retry: true, withCredentials: true });
});

it('knows every permission the server can ask for, or its approval screen would not open', () => {
  const server = readFileSync('../backend-api/src/mcp-oauth/config.ts', 'utf8');
  const listed = /mcpScopeSchema = z\.enum\(\[([^\]]*)\]/.exec(server)?.[1].match(/[a-z-]+:[a-z-]+/g);
  expect([...AI_SCOPES].sort()).toEqual(listed?.sort());
});
