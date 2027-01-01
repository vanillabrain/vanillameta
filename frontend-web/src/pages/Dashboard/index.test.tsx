import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { vi, expect, it, afterEach, beforeEach } from 'vitest';
import { LoadingProvider } from '@/contexts/LoadingContext';
import Dashboard from './index';
import { reportSharingApi } from '../Reports/reportSharingApi';
vi.mock('../Reports/reportSharingApi', async importOriginal => {
  const actual = await importOriginal<typeof import('../Reports/reportSharingApi')>();
  return { ...actual, reportSharingApi: { ...actual.reportSharingApi, library: vi.fn() } };
});
import { deletionDependencyLabels } from '@/api/dashboardDeletionService';
import { fetchPersonalLibrary, savePersonalLibrary, personalLibrarySessionScope } from '@/api/personalLibraryService';
import { editorDraftSessionEpoch } from '@/helpers/editorDraftStorage';
import { getToken, setToken } from '@/helpers/authHelper';

const api = vi.hoisted(() => ({
  get: vi.fn(),
  put: vi.fn(),
  del: vi.fn(),
  post: vi.fn(),
  error: vi.fn(),
  success: vi.fn(),
}));
const starter = vi.hoisted(() => ({ enabled: false }));
vi.mock('@/helpers/apiHelper', () => ({ get: api.get, put: api.put, del: api.del, post: api.post }));
vi.mock('@/contexts/AlertContext', () => ({ SnackbarContext: {} }));
vi.mock('@/components/loading', () => ({
  Loading: ({ in: loading }: any) => (loading ? <div role="progressbar" /> : null),
}));
vi.mock('react-alert', () => ({ useAlert: () => ({ error: api.error, success: api.success }) }));
vi.mock('react-i18next', async () => {
  const ko = (await import('@/i18n/locales/ko')).default;
  return {
    useTranslation: () => ({
      t: (key: string, values: Record<string, string | number> = {}) => {
        const text =
          key === 'aiArtifact.sharedBy'
            ? ko.aiArtifact.sharedBy
            : key.startsWith('artifact.')
            ? Object.entries(ko.artifact).find(([name]) => name === key.slice(9))?.[1] ?? key
            : key;
        return text.replace(/\{\{(\w+)\}\}/g, (_, name) => String(values[name] ?? ''));
      },
    }),
  };
});
vi.mock('@/components/PageTitleBox', () => ({
  default: ({ button, children }: any) => (
    <>
      {button}
      {children}
    </>
  ),
}));
vi.mock('@/components/button/AddIconButton', () => ({
  MenuButton: ({ menuList, handleSelect, title, className }: any) => (
    <>
      <button className={className}>{title}</button>
      {menuList.map((item: any) => (
        <button key={item.id} onClick={() => handleSelect(item)}>
          {item.name}
        </button>
      ))}
    </>
  ),
}));
vi.mock('@/seo/Seo', () => ({ default: () => null }));
vi.mock('./Components/GettingStarted', async importOriginal => {
  const actual = await importOriginal<typeof import('./Components/GettingStarted')>();
  return { default: (props: any) => (starter.enabled ? <actual.default {...props} /> : null) };
});
vi.mock('./Components/AiDashboardPanel', () => ({
  default: ({ onSaved, open, initialDatabaseId }: any) => (
    <>
      {open && <div role="status">기존 소스 {initialDatabaseId} 편집</div>}
      <button onClick={() => onSaved(31, { publication: true })}>저장 후 게시 준비</button>
    </>
  ),
}));
const SESSION_A = '00000000-0000-4000-8000-000000000001';
const SESSION_B = '00000000-0000-4000-8000-000000000002';
const AUTH_META = 'vm:editor-draft-auth:v1';
const actorToken = (id: unknown, authVersion: unknown = 0, iat = 1, signature = 'signature') => {
  const encode = (value: unknown) => btoa(JSON.stringify(value)).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
  return `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ accessKeyData: { id, authVersion }, iat })}.${signature}`;
};
const TOKEN_A = actorToken(7);
const TOKEN_B = actorToken(22);
const changeLogin = () => {
  setToken(TOKEN_B);
  localStorage.setItem(AUTH_META, JSON.stringify({ epoch: SESSION_B }));
};
const owner = { owned: true, edit: true };
const alpha = {
  access: owner,
  id: 45,
  title: 'Alpha analysis',
  updatedAt: '2026-10-18',
  analysisDefinition: '{}',
  library: { archived: false, version: 2 },
};
const beta = {
  access: owner,
  id: 28,
  title: 'Beta dashboard',
  updatedAt: '2026-10-17',
  library: { archived: false, version: 0 },
};
const saved = { ...alpha, id: 9, title: 'Archived analysis', library: { archived: true, version: 4 } };
const response = (data: any) => ({ data: { status: 'SUCCESS', data } });
const library = (
  view = 'active',
  entries = view === 'active' ? [alpha, beta] : [saved],
  organizationId: number | null = 7,
  canArchive = true,
  actorId = 7,
) => response({ entries, view, organizationId, canArchive, actorId });
const emptySupplementary = (path: string) => {
  if (path === '/documents') return { data: { configured: false, organizationId: 7, documents: [] } };
  if (path === '/artifacts/files') return { data: { items: [] } };
  if (path === '/ai-artifacts') return { data: { items: [] } };
  if (path === '/ai-artifacts/shared') return { data: { items: [] } };
  return null;
};
const receipt = (over: Record<string, unknown> = {}) =>
  response({ dashboardId: 45, organizationId: 7, archived: true, version: 3, ...over });
const deferred = () => {
  let resolve!: (value: any) => void;
  const promise = new Promise<any>(res => {
    resolve = res;
  });
  return { promise, resolve };
};
const readsOf = (path: string) => api.get.mock.calls.filter(call => call[0] === path).length;
const libraryReads = () => readsOf('/dashboard/library');
const supplementaryReads = () => [readsOf('/documents'), readsOf('/artifacts/files'), readsOf('/ai-artifacts')];
/** Opens the ⋯ menu of a row, or of the page without a title, and returns one of its items. */
const inMenu = (name: string, title?: string) => {
  if (!screen.queryByRole('menu')) {
    const more = screen.getByRole('button', { name: title ? `${title} · 더 보기` : '더 보기' });
    more.focus();
    fireEvent.keyDown(more, { key: 'Enter' });
  }
  return within(screen.getByRole('menu')).getByRole('menuitem', { name });
};
const closeMenu = () => fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
const choose = (title: string, name: string) => fireEvent.click(inMenu(name, title));
const blocked = (title: string, name: string) => {
  const disabled = inMenu(name, title).getAttribute('aria-disabled') === 'true';
  closeMenu();
  return disabled;
};
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;
function Destination() {
  const location = useLocation();
  return <div>이동 완료 {location.pathname + location.search}</div>;
}
const clients: QueryClient[] = [];
function show(path = '/dashboard', strict = false) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  clients.push(client);
  const tree = (
    <QueryClientProvider client={client}>
      <LoadingProvider>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="/dashboard" element={<Dashboard />} />
            <Route path="*" element={<Destination />} />
          </Routes>
        </MemoryRouter>
      </LoadingProvider>
    </QueryClientProvider>
  );
  const view = render(strict ? <React.StrictMode>{tree}</React.StrictMode> : tree);
  return { ...view, client };
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(reportSharingApi.library).mockResolvedValue({ items: [], nextCursor: null });
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
  starter.enabled = false;
  localStorage.clear();
  sessionStorage.clear();
  setToken(TOKEN_A);
  localStorage.setItem(AUTH_META, JSON.stringify({ epoch: SESSION_A }));
  api.get.mockImplementation(async (path, params) => {
    if (path === '/dashboard/28/delete-impact')
      return response({
        dashboardId: 28,
        actorId: 7,
        organizationId: 7,
        revision: 'a'.repeat(64),
        canDelete: true,
        dependencies: Object.keys(deletionDependencyLabels).map(kind => ({ kind, count: 0 })),
      });
    const empty = emptySupplementary(path);
    if (empty) return empty;
    if (path !== '/dashboard/library') throw new Error('unexpected legacy list request');
    return library(params.view);
  });
  api.put.mockResolvedValue(receipt());
  api.del.mockImplementation(async (_path, config) =>
    response({ dashboardId: 28, requestId: config.data.requestId, receiptId: 1, deleted: true, replayed: false }),
  );
});
afterEach(() => {
  cleanup();
  clients.splice(0).forEach(client => client.clear());
});

it.each([
  ['list.dashboardByAi', '/studio/new'],
  ['list.dashboardByHand', '/dashboard/create?createType=dashboard'],
  ['list.recommend', '/dashboard/create?createType=recommend'],
])('routes the %s menu to its intended workflow', async (name, destination) => {
  show();
  click(name);
  expect(await screen.findByText('이동 완료 ' + destination)).toBeTruthy();
});
it('preserves the existing source-specific AI panel link', () => {
  show('/dashboard?aiSourceId=32');
  expect(screen.getByText('기존 소스 32 편집')).toBeTruthy();
});
it('releases the loading overlay on a save handoff and preserves broad dashboard invalidation', async () => {
  const pending = deferred();
  api.get.mockReturnValue(pending.promise);
  const { client } = show();
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  expect(screen.getByRole('progressbar')).toBeTruthy();
  click('저장 후 게시 준비');
  expect(await screen.findByText('이동 완료 /dashboard/31/publication')).toBeTruthy();
  expect(screen.queryByRole('progressbar')).toBeNull();
  expect(invalidate).toHaveBeenCalledWith({ queryKey: ['dashboards'] });
  await act(async () => pending.resolve(library()));
});
it('preserves title, Studio, rename and delete actions in the new authorized list', async () => {
  show();
  await screen.findByText('Alpha analysis');
  expect(inMenu('스튜디오 열기', 'Alpha analysis').getAttribute('href')).toBe('/dashboard/45/studio');
  closeMenu();
  expect(screen.getByText('Beta dashboard').closest('a')?.getAttribute('href')).toBe('/dashboard/28');
  inMenu('편집', 'Beta dashboard');
  expect(screen.queryByRole('menuitem', { name: '스튜디오 열기' })).toBeNull();
  closeMenu();
  choose('Beta dashboard', '삭제');
  await screen.findByText('현재 확인한 사용처 설정이 없습니다. 삭제하면 원본 대시보드를 되돌릴 수 없습니다.');
  expect(api.del).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '닫기' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  choose('Beta dashboard', '편집');
  expect(await screen.findByText(/이동 완료 \/dashboard\/modify/)).toBeTruthy();
  expect(
    api.get.mock.calls.every(call =>
      ['/dashboard/library', '/dashboard/28/delete-impact', '/documents', '/artifacts/files', '/ai-artifacts'].includes(
        call[0],
      ),
    ),
  ).toBe(true);
});
it('shows creating an AI artifact as the one filled home action, first in reading order', async () => {
  show();
  await screen.findByText('Alpha analysis');
  const create = screen.getByRole('link', { name: '새로 만들기' });
  const add = button('list.addDashboard');
  const more = button('더 보기');
  expect(create.getAttribute('href')).toContain('/ai-artifacts/new');
  expect(create.className).toContain('bg-primary');
  expect(add.className).not.toContain('bg-primary');
  expect(more.className).not.toContain('bg-primary');
  expect(create.compareDocumentPosition(add) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(add.compareDocumentPosition(more) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});
it('defaults to active, archives with the confirmed organization/version, and restores from the archive', async () => {
  show();
  await screen.findByText('Alpha analysis');
  expect(api.get).toHaveBeenCalledWith('/dashboard/library', { view: 'active' }, { signal: expect.anything() });
  choose('Alpha analysis', '보관');
  await waitFor(() => expect(screen.queryByText('Alpha analysis')).toBeNull());
  expect(api.put).toHaveBeenCalledWith('/dashboard/45/library', {
    archived: true,
    expectedVersion: 2,
    expectedOrganizationId: 7,
    expectedActorId: 7,
  });
  expect(api.del).not.toHaveBeenCalled();
  expect(api.post).not.toHaveBeenCalled();
  click('보관함');
  await screen.findByText('Archived analysis');
  api.put.mockResolvedValueOnce(receipt({ dashboardId: 9, archived: false, version: 5 }));
  choose('Archived analysis', '복원');
  await waitFor(() => expect(screen.queryByText('Archived analysis')).toBeNull());
  expect(api.put).toHaveBeenLastCalledWith('/dashboard/9/library', {
    archived: false,
    expectedVersion: 4,
    expectedOrganizationId: 7,
    expectedActorId: 7,
  });
  expect(button('내 아티팩트').getAttribute('aria-pressed')).toBe('false');
});
it('keeps legacy no-organization accounts readable without archive controls', async () => {
  api.get.mockImplementation(
    async (path, params) =>
      emptySupplementary(path) ?? library(params.view, params.view === 'active' ? [alpha, beta] : [], null, false),
  );
  show();
  await screen.findByText('Alpha analysis');
  expect(inMenu('스튜디오 열기', 'Alpha analysis')).toBeTruthy();
  expect(screen.queryByRole('menuitem', { name: '보관' })).toBeNull();
  closeMenu();
  click('보관함');
  await screen.findByText('보관한 아티팩트가 없습니다.');
  expect(screen.queryByText('Alpha analysis')).toBeNull();
  expect(api.put).not.toHaveBeenCalled();
});
it.each(['unknown', '409'])('keeps filters and locks repeat writes after %s until explicit fresh state read', async kind => {
  show();
  await screen.findByText('Alpha analysis');
  fireEvent.change(screen.getByLabelText('아티팩트 제목 검색'), { target: { value: 'Alpha' } });
  fireEvent.change(screen.getByLabelText('아티팩트 유형'), { target: { value: 'analysis' } });
  fireEvent.change(screen.getByLabelText('아티팩트 정렬'), { target: { value: 'title' } });
  api.put.mockRejectedValueOnce(kind === '409' ? { response: { status: 409 } } : new Error('lost write reply'));
  choose('Alpha analysis', '보관');
  await screen.findByRole('alert');
  expect((screen.getByLabelText('아티팩트 제목 검색') as HTMLInputElement).value).toBe('Alpha');
  expect((screen.getByLabelText('아티팩트 유형') as HTMLSelectElement).value).toBe('analysis');
  expect((screen.getByLabelText('아티팩트 정렬') as HTMLSelectElement).value).toBe('title');
  expect(blocked('Alpha analysis', '보관')).toBe(true);
  choose('Alpha analysis', '보관');
  expect(api.put).toHaveBeenCalledTimes(1);
  api.get.mockResolvedValueOnce(library('active', [{ ...alpha, library: { archived: false, version: 8 } }]));
  click('목록 다시 읽기');
  await waitFor(() => expect(blocked('Alpha analysis', '보관')).toBe(false));
  api.put.mockResolvedValueOnce(receipt({ version: 9 }));
  choose('Alpha analysis', '보관');
  await waitFor(() => expect(api.put).toHaveBeenCalledTimes(2));
  expect(api.put).toHaveBeenLastCalledWith('/dashboard/45/library', {
    archived: true,
    expectedVersion: 8,
    expectedOrganizationId: 7,
    expectedActorId: 7,
  });
});
it('hides stale lists after a failed read while preserving search and recovering explicitly', async () => {
  show();
  await screen.findByText('Alpha analysis');
  fireEvent.change(screen.getByLabelText('아티팩트 제목 검색'), { target: { value: 'Alpha' } });
  api.get.mockRejectedValueOnce(new Error('offline'));
  click('목록 다시 읽기');
  await screen.findByRole('alert');
  expect(screen.queryByText('Alpha analysis')).toBeNull();
  expect((screen.getByLabelText('아티팩트 제목 검색') as HTMLInputElement).value).toBe('Alpha');
  click('목록 다시 읽기');
  await screen.findByText('Alpha analysis');
  expect(api.put).not.toHaveBeenCalled();
});
it('drops a late active list after selecting the archived view', async () => {
  const pending = deferred();
  api.get.mockReturnValueOnce(pending.promise);
  show();
  click('보관함');
  await screen.findByText('Archived analysis');
  await act(async () => pending.resolve(library()));
  expect(screen.queryByText('Alpha analysis')).toBeNull();
  expect(screen.getByText('Archived analysis')).toBeTruthy();
});
it('isolates account caches using stable login generation and ignores normal token renewal', async () => {
  const { client } = show();
  await screen.findByText('Alpha analysis');
  const supplementary = supplementaryReads();
  expect(supplementary).toEqual([1, 1, 1]);
  act(() => {
    window.dispatchEvent(new StorageEvent('storage', { key: 'accessToken' }));
  });
  expect(readsOf('/dashboard/library')).toBe(1);
  expect(supplementaryReads()).toEqual(supplementary);
  const oldScope = personalLibrarySessionScope();
  const pending = deferred();
  api.get.mockReturnValueOnce(pending.promise);
  act(() => {
    changeLogin();
    window.dispatchEvent(new StorageEvent('storage', { key: 'accessToken' }));
  });
  expect(screen.queryByText('Alpha analysis')).toBeNull();
  await act(async () => pending.resolve(library('active', [{ ...beta, title: 'New account' }], 22, true, 22)));
  expect(await screen.findByText('New account')).toBeTruthy();
  expect(screen.queryByText('Alpha analysis')).toBeNull();
  expect(
    client
      .getQueryCache()
      .getAll()
      .map(query => query.queryKey),
  ).toContainEqual(['dashboards', 'library', personalLibrarySessionScope(), 'active']);
  expect(client.getQueryData(['dashboards', 'library', oldScope, 'active'])).toBeTruthy();
});
it('ignores old account read and write responses after a login generation change', async () => {
  const pending = deferred();
  show();
  await screen.findByText('Alpha analysis');
  api.put.mockReturnValueOnce(pending.promise);
  choose('Alpha analysis', '보관');
  api.get.mockResolvedValueOnce(library('active', [{ ...beta, title: 'Other account' }], 22, true, 22));
  act(() => {
    changeLogin();
    window.dispatchEvent(new StorageEvent('storage', { key: 'accessToken' }));
  });
  await screen.findByText('Other account');
  await act(async () => pending.resolve(receipt()));
  expect(screen.getByText('Other account')).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(blocked('Other account', '보관')).toBe(false);
});
it('fences an older write when a refreshed list establishes a different organization', async () => {
  const pending = deferred();
  const { client } = show();
  await screen.findByText('Alpha analysis');
  api.put.mockReturnValueOnce(pending.promise);
  choose('Alpha analysis', '보관');
  expect(api.put).toHaveBeenCalledWith('/dashboard/45/library', {
    archived: true,
    expectedVersion: 2,
    expectedOrganizationId: 7,
    expectedActorId: 7,
  });
  api.get.mockResolvedValueOnce(library('active', [{ ...alpha, title: 'Current organization' }], 22));
  await act(async () => {
    await client.invalidateQueries({ queryKey: ['dashboards'] });
  });
  await screen.findByText('Current organization');
  await act(async () => pending.resolve(receipt()));
  expect(screen.getByText('Current organization')).toBeTruthy();
  expect(blocked('Current organization', '보관')).toBe(true);
  api.get.mockResolvedValueOnce(library('active', [{ ...alpha, title: 'Current organization' }], 22));
  click('목록 다시 읽기');
  await waitFor(() => expect(blocked('Current organization', '보관')).toBe(false));
});
it.each([{ version: 2 }, { version: 1 }, { organizationId: 22 }, { dashboardId: 28 }, { archived: false }])(
  'rejects an inconsistent archive receipt: %j',
  async over => {
    api.put.mockResolvedValueOnce(receipt(over));
    await expect(savePersonalLibrary(alpha, 7, 7)).rejects.toThrow();
  },
);
it('rejects missing organization before any write and malformed/envelope-mismatched lists', async () => {
  await expect(savePersonalLibrary(alpha, null as any, 7)).rejects.toThrow();
  expect(api.put).not.toHaveBeenCalled();
  for (const data of [
    { data: { status: 'SUCCESS', data: { entries: [alpha], view: 'active', organizationId: null, canArchive: true } } },
    library('active', [alpha], 7, false),
    library('archived', [saved], null, false),
    library('active', [{ ...alpha, library: { archived: false, version: -1 } }]),
    library('archived'),
    { data: { entries: [alpha] } },
  ]) {
    api.get.mockResolvedValueOnce(data);
    await expect(fetchPersonalLibrary('active')).rejects.toThrow();
  }
});

it('reports pending archive state, blocks double writes and does not pretend an equal-version receipt succeeded', async () => {
  const pending = deferred();
  show();
  await screen.findByText('Alpha analysis');
  api.put.mockReturnValueOnce(pending.promise);
  choose('Alpha analysis', '보관');
  expect(screen.getByText('보관·복원 처리 중…')).toBeTruthy();
  expect(button('보관함').disabled).toBe(true);
  expect(blocked('Alpha analysis', '보관')).toBe(true);
  choose('Alpha analysis', '보관');
  expect(api.put).toHaveBeenCalledTimes(1);
  await act(async () => pending.resolve(receipt({ version: 2 })));
  await screen.findByRole('alert');
  expect(screen.getByText('Alpha analysis')).toBeTruthy();
  expect(blocked('Alpha analysis', '보관')).toBe(true);
  expect(screen.queryByText('보관·복원 처리 중…')).toBeNull();
  expect(api.put).toHaveBeenCalledTimes(1);
});

it('ignores an older account list arriving after the new account list', async () => {
  const pending = deferred();
  api.get.mockReturnValueOnce(pending.promise);
  show();
  api.get.mockResolvedValueOnce(library('active', [{ ...beta, title: 'New login list' }], 22, true, 22));
  act(() => {
    changeLogin();
    window.dispatchEvent(new StorageEvent('storage', { key: 'accessToken' }));
  });
  await screen.findByText('New login list');
  await act(async () => pending.resolve(library()));
  expect(screen.getByText('New login list')).toBeTruthy();
  expect(screen.queryByText('Alpha analysis')).toBeNull();
  expect(api.put).not.toHaveBeenCalled();
});

const hubOf = (owner: string, n: number) => ({
  '/documents': {
    configured: true,
    organizationId: 7,
    documents: [
      {
        id: `00000000-0000-4000-8000-0000000001${n}1`,
        title: `${owner} document`,
        sourceUrl: 'https://docs.google.com/document/d/abcdefghij12',
        currentVersion: 1,
        connected: true,
        updatedAt: '2026-10-18T00:00:00Z',
      },
    ],
  },
  '/artifacts/files': {
    items: [
      {
        id: `00000000-0000-4000-8000-0000000001${n}2`,
        kind: 'pdf',
        title: `${owner} file`,
        headVersion: 1,
        revision: 1,
        size: 1,
        mimeType: 'application/pdf',
        updatedAt: '2026-10-18',
        shareActive: false,
        safePreview: false,
      },
    ],
  },
  '/ai-artifacts': {
    items: [
      {
        id: `00000000-0000-4000-8000-0000000001${n}3`,
        kind: 'html',
        title: `${owner} AI artifact`,
        revision: 1,
        updatedAt: '2026-10-18',
      },
    ],
  },
});
const hubTitles = (owner: string) => [`${owner} document`, `${owner} file`, `${owner} AI artifact`];
const shownTitles = (owner: string) => hubTitles(owner).filter(title => screen.queryAllByText(title).length > 0);
function serveByAccount(paths: string[], replies: (path: string, params?: any) => Promise<unknown>) {
  const fallback = api.get.getMockImplementation();
  if (!fallback) throw new Error('beforeEach installs the default api.get mock');
  api.get.mockImplementation(async (path, params) =>
    paths.includes(path) ? { data: await replies(path, params) } : fallback(path, params),
  );
}
const serveHubByAccount = (replies: (path: string) => Promise<unknown>) =>
  serveByAccount(['/documents', '/artifacts/files', '/ai-artifacts'], replies);
const RECEIVED = '/enterprise/deliveries/dashboard/received';
const receivedBy = (title: string) => ({ entries: [{ dashboardId: 5, title, version: 1 }], nextAfterId: null });
const flush = () => act(() => new Promise(resolve => setTimeout(resolve, 0)));
it('clears the previous account documents, files and AI artifacts while the new account lists load', async () => {
  const pendingB = { '/documents': deferred(), '/artifacts/files': deferred(), '/ai-artifacts': deferred() };
  serveHubByAccount(path =>
    getToken() === TOKEN_A
      ? Promise.resolve(hubOf('Account A', 1)[path as keyof typeof pendingB])
      : pendingB[path as keyof typeof pendingB].promise,
  );
  show();
  await waitFor(() => expect(shownTitles('Account A')).toEqual(hubTitles('Account A')));
  api.get.mockResolvedValueOnce(library('active', [{ ...beta, title: 'New account' }], 22, true, 22));
  act(() => {
    changeLogin();
    window.dispatchEvent(new StorageEvent('storage', { key: 'accessToken' }));
  });
  expect(shownTitles('Account A')).toEqual([]);
  await screen.findByText('New account');
  expect(shownTitles('Account A')).toEqual([]);
  const hubB = hubOf('Account B', 2);
  await act(async () => {
    for (const [path, pending] of Object.entries(pendingB)) pending.resolve(hubB[path as keyof typeof hubB]);
  });
  await waitFor(() => expect(shownTitles('Account B')).toEqual(hubTitles('Account B')));
  expect(shownTitles('Account A')).toEqual([]);
});
it('drops previous account hub lists that arrive after the login change', async () => {
  const pendingA = { '/documents': deferred(), '/artifacts/files': deferred(), '/ai-artifacts': deferred() };
  serveHubByAccount(path =>
    getToken() === TOKEN_A
      ? pendingA[path as keyof typeof pendingA].promise
      : Promise.resolve(hubOf('Account B', 2)[path as keyof typeof pendingA]),
  );
  show();
  await screen.findByText('Alpha analysis');
  api.get.mockResolvedValueOnce(library('active', [{ ...beta, title: 'New account' }], 22, true, 22));
  act(() => {
    changeLogin();
    window.dispatchEvent(new StorageEvent('storage', { key: 'accessToken' }));
  });
  await waitFor(() => expect(shownTitles('Account B')).toEqual(hubTitles('Account B')));
  const hubA = hubOf('Account A', 1);
  await act(async () => {
    for (const [path, pending] of Object.entries(pendingA)) pending.resolve(hubA[path as keyof typeof hubA]);
  });
  await flush();
  expect(shownTitles('Account A')).toEqual([]);
  expect(shownTitles('Account B')).toEqual(hubTitles('Account B'));
});
it('replaces the previous account received dashboards after a login change', async () => {
  serveByAccount([RECEIVED], async () => receivedBy(getToken() === TOKEN_A ? 'Received by A' : 'Received by B'));
  show();
  await screen.findByText('Alpha analysis');
  click('공유받음');
  await screen.findByText('Received by A');
  act(() => {
    changeLogin();
    window.dispatchEvent(new StorageEvent('storage', { key: 'accessToken' }));
  });
  expect(screen.queryByText('Received by A')).toBeNull();
  expect(await screen.findByText('Received by B')).toBeTruthy();
});
it('drops a previous account received list that arrives after the login change', async () => {
  const pendingA = deferred();
  serveByAccount([RECEIVED], () =>
    getToken() === TOKEN_A ? pendingA.promise : Promise.resolve(receivedBy('Received by B')),
  );
  show();
  await screen.findByText('Alpha analysis');
  click('공유받음');
  act(() => {
    changeLogin();
    window.dispatchEvent(new StorageEvent('storage', { key: 'accessToken' }));
  });
  await screen.findByText('Received by B');
  await act(async () => pendingA.resolve(receivedBy('Received by A')));
  await flush();
  expect(screen.queryByText('Received by A')).toBeNull();
  expect(screen.getByText('Received by B')).toBeTruthy();
});
it('shows dashboards received since the shared tab was last opened', async () => {
  const titles = ['Received earlier'];
  serveByAccount([RECEIVED], async () => ({
    entries: titles.map((title, index) => ({ dashboardId: index + 1, title, version: 1 })),
    nextAfterId: null,
  }));
  show();
  await screen.findByText('Alpha analysis');
  click('공유받음');
  await screen.findByText('Received earlier');
  click('내 아티팩트');
  titles.push('Received later');
  click('공유받음');
  expect(await screen.findByText('Received later')).toBeTruthy();
});
it('appends the next received page after the last dashboard and keeps it when a later page fails', async () => {
  const pages: Record<string, unknown> = {
    first: { entries: [{ dashboardId: 5, title: 'First received', version: 1 }], nextAfterId: 5 },
    '5': { entries: [{ dashboardId: 9, title: 'Second received', version: 1 }], nextAfterId: 9 },
  };
  serveByAccount([RECEIVED], async (_path, params) => {
    const page = pages[String(params?.afterId ?? 'first')];
    if (!page) throw new Error('offline');
    return page;
  });
  show();
  await screen.findByText('Alpha analysis');
  click('공유받음');
  await screen.findByText('First received');
  click('받은 자료 더 불러오기');
  await screen.findByText('Second received');
  expect(screen.getByText('First received')).toBeTruthy();
  expect(api.get).toHaveBeenCalledWith(RECEIVED, { afterId: 5 });
  click('받은 자료 더 불러오기');
  expect(await screen.findByText(/받은 자료를 확인하지 못했습니다/)).toBeTruthy();
  expect(api.get).toHaveBeenCalledWith(RECEIVED, { afterId: 9 });
  expect(screen.getByText('First received')).toBeTruthy();
  expect(screen.getByText('Second received')).toBeTruthy();
});
it('keeps unknown writes blocked when explicit reload fails, then uses the new confirmed organization', async () => {
  show();
  await screen.findByText('Alpha analysis');
  api.put.mockRejectedValueOnce({ response: { status: 409 } });
  choose('Alpha analysis', '보관');
  await screen.findByRole('alert');
  api.get.mockRejectedValueOnce(new Error('offline'));
  click('목록 다시 읽기');
  await screen.findByText('목록을 확인하지 못했습니다. 목록을 다시 읽어 주세요.');
  expect(screen.queryByText('Alpha analysis')).toBeNull();
  expect(api.put).toHaveBeenCalledTimes(1);
  api.get.mockResolvedValueOnce(library('active', [{ ...alpha, library: { archived: false, version: 0 } }], 22));
  click('목록 다시 읽기');
  await waitFor(() => expect(blocked('Alpha analysis', '보관')).toBe(false));
  api.put.mockResolvedValueOnce(receipt({ organizationId: 22, version: 1 }));
  choose('Alpha analysis', '보관');
  await waitFor(() => expect(api.put).toHaveBeenCalledTimes(2));
  expect(api.put).toHaveBeenLastCalledWith('/dashboard/45/library', {
    archived: true,
    expectedVersion: 0,
    expectedOrganizationId: 22,
    expectedActorId: 7,
  });
});

it('rejects nonempty legacy archives and inconsistent legacy organization scope', async () => {
  api.get.mockResolvedValueOnce(library('archived', [saved], null, false));
  await expect(fetchPersonalLibrary('archived')).rejects.toThrow();
  api.get.mockResolvedValueOnce(library('active', [alpha], 7, false));
  await expect(fetchPersonalLibrary('active')).rejects.toThrow();
  api.get.mockResolvedValueOnce(library('archived', [], null, false));
  await expect(fetchPersonalLibrary('archived')).resolves.toMatchObject({
    entries: [],
    organizationId: null,
    canArchive: false,
  });
});

it('reads the library with a valid token despite malformed optional auth metadata, using real session helpers', async () => {
  localStorage.setItem(AUTH_META, '{broken-json');
  expect(editorDraftSessionEpoch()).toBeNull();
  const { client } = show();
  await screen.findByText('Alpha analysis');
  expect(api.get).toHaveBeenCalledWith('/dashboard/library', { view: 'active' }, { signal: expect.anything() });
  expect(screen.queryByRole('alert')).toBeNull();
  const session = personalLibrarySessionScope();
  expect(session).toMatch(/^ephemeral:[0-9a-f-]{36}$/);
  expect(
    client
      .getQueryCache()
      .getAll()
      .map(query => query.queryKey),
  ).toContainEqual(['dashboards', 'library', session, 'active']);
  expect(
    JSON.stringify(
      client
        .getQueryCache()
        .getAll()
        .map(query => query.queryKey),
    ),
  ).not.toContain(TOKEN_A);
  expect(personalLibrarySessionScope()).toBe(session);
});

it('keeps a healthy real login generation stable through normal refresh and disables reads without a token', async () => {
  const session = personalLibrarySessionScope();
  setToken(actorToken(7, 0, 2, 'new-signature'), true);
  expect(editorDraftSessionEpoch()).toBe(SESSION_A);
  expect(personalLibrarySessionScope()).toBe(session);
  localStorage.removeItem('accessToken');
  expect(personalLibrarySessionScope()).toBeNull();
  show();
  expect(api.get).not.toHaveBeenCalled();
  expect(screen.queryByText('Alpha analysis')).toBeNull();
});

it('rotates fallback scopes on token changes and fences late old-account reads without exposing tokens', async () => {
  localStorage.setItem(AUTH_META, '{broken-json');
  const oldScope = personalLibrarySessionScope();
  const pending = deferred();
  api.get.mockReturnValueOnce(pending.promise);
  const { client } = show();
  api.get.mockResolvedValueOnce(library('active', [{ ...beta, title: 'Fallback account B' }], 22, true, 22));
  act(() => {
    localStorage.setItem('accessToken', JSON.stringify('account-B-token'));
    window.dispatchEvent(new StorageEvent('storage', { key: 'accessToken' }));
  });
  await screen.findByText('Fallback account B');
  const newScope = personalLibrarySessionScope();
  expect(newScope).not.toBe(oldScope);
  await act(async () => pending.resolve(library()));
  expect(screen.queryByText('Alpha analysis')).toBeNull();
  expect(screen.getByText('Fallback account B')).toBeTruthy();
  const keys = JSON.stringify(
    client
      .getQueryCache()
      .getAll()
      .map(query => query.queryKey),
  );
  expect(keys).not.toContain(TOKEN_A);
  expect(keys).not.toContain('account-B-token');
  setToken(TOKEN_B); // A new login, even with identical token text, rotates the healthy generation.
  expect(personalLibrarySessionScope()).not.toBe(newScope);
});

it('fences late fallback writes after a different token becomes current', async () => {
  localStorage.setItem(AUTH_META, '{broken-json');
  show();
  await screen.findByText('Alpha analysis');
  const pending = deferred();
  api.put.mockReturnValueOnce(pending.promise);
  choose('Alpha analysis', '보관');
  api.get.mockResolvedValueOnce(library('active', [{ ...beta, title: 'Fallback current account' }], 22, true, 22));
  act(() => {
    localStorage.setItem('accessToken', JSON.stringify('account-B-token'));
    window.dispatchEvent(new StorageEvent('storage', { key: 'accessToken' }));
  });
  await screen.findByText('Fallback current account');
  await act(async () => pending.resolve(receipt()));
  expect(screen.getByText('Fallback current account')).toBeTruthy();
  expect(blocked('Fallback current account', '보관')).toBe(false);
  expect(screen.queryByRole('alert')).toBeNull();
});

it('keeps one scope and one mutation callback in StrictMode with malformed optional metadata', async () => {
  localStorage.setItem(AUTH_META, '{broken-json');
  show('/dashboard', true);
  await screen.findByText('Alpha analysis');
  const session = personalLibrarySessionScope();
  const reads = libraryReads();
  const supplementary = supplementaryReads();
  api.get.mockResolvedValueOnce(library('active', [{ ...beta, title: 'StrictMode next login' }], 22, true, 22));
  act(() => {
    localStorage.setItem('accessToken', JSON.stringify('account-B-token'));
    window.dispatchEvent(new StorageEvent('storage', { key: 'accessToken' }));
  });
  await screen.findByText('StrictMode next login');
  expect(readsOf('/dashboard/library')).toBe(reads + 1);
  // The account switch opens a new account-scoped cache: one supplementary read each, not one per token event.
  expect(supplementaryReads()).toEqual(supplementary.map(reads => reads + 1));
  expect(personalLibrarySessionScope()).not.toBe(session);
  const pending = deferred();
  api.put.mockReturnValueOnce(pending.promise);
  choose('StrictMode next login', '보관');
  choose('StrictMode next login', '보관');
  expect(api.put).toHaveBeenCalledTimes(1);
  await act(async () => pending.resolve(receipt({ dashboardId: 28, organizationId: 22, version: 1 })));
  await waitFor(() => expect(screen.queryByText('StrictMode next login')).toBeNull());
  expect(api.put).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('alert')).toBeNull();
});

it('separates the healthy new-epoch/old-actor ordering gap from the same-epoch/new-actor token', () => {
  const original = personalLibrarySessionScope();
  localStorage.setItem(AUTH_META, JSON.stringify({ epoch: SESSION_B })); // setToken metadata phase, before token replacement.
  const inBetween = personalLibrarySessionScope();
  expect(inBetween).not.toBe(original);
  setToken(TOKEN_B, true); // Complete the token replacement without rotating the already-published epoch.
  expect(editorDraftSessionEpoch()).toBe(SESSION_B);
  const newActor = personalLibrarySessionScope();
  expect(newActor).not.toBe(inBetween);
  setToken(actorToken(22, 0, 2, 'refreshed-signature'), true);
  expect(personalLibrarySessionScope()).toBe(newActor);
  setToken(actorToken(22, 1, 3), true);
  expect(personalLibrarySessionScope()).not.toBe(newActor);
});

it('rejects late old-actor library data when token replacement completes under the same healthy epoch', async () => {
  localStorage.setItem(AUTH_META, JSON.stringify({ epoch: SESSION_B }));
  const pending = deferred();
  api.get.mockReturnValueOnce(pending.promise);
  const { client } = show(); // Reads as old actor while new login metadata is already present.
  const oldScope = personalLibrarySessionScope();
  api.get.mockResolvedValueOnce(library('active', [{ ...beta, title: 'Healthy current actor' }], 22, true, 22));
  act(() => {
    setToken(TOKEN_B, true);
    window.dispatchEvent(new StorageEvent('storage', { key: 'accessToken' }));
  });
  await screen.findByText('Healthy current actor');
  expect(personalLibrarySessionScope()).not.toBe(oldScope);
  await act(async () => pending.resolve(library()));
  expect(screen.queryByText('Alpha analysis')).toBeNull();
  expect(screen.getByText('Healthy current actor')).toBeTruthy();
  expect(
    JSON.stringify(
      client
        .getQueryCache()
        .getAll()
        .map(query => query.queryKey),
    ),
  ).not.toContain(TOKEN_A);
});

it('uses an opaque token-bound scope for undecodable healthy tokens and still rotates on a new epoch', () => {
  setToken('unreadable-A', true);
  const first = personalLibrarySessionScope();
  expect(personalLibrarySessionScope()).toBe(first);
  setToken('unreadable-B', true);
  const second = personalLibrarySessionScope();
  expect(second).not.toBe(first);
  expect(second).not.toContain('unreadable');
  localStorage.setItem(AUTH_META, JSON.stringify({ epoch: SESSION_B }));
  expect(personalLibrarySessionScope()).not.toBe(second);
});

it.each([
  ['7', 0],
  [0, 0],
  [7, '0'],
  [7, -1],
  [7, 0.5],
  [7, null],
])('keeps unsafe actor fields token-isolated (%j, %j)', (id, authVersion) => {
  setToken(actorToken(id, authVersion, 1), true);
  const first = personalLibrarySessionScope();
  setToken(actorToken(id, authVersion, 2), true);
  expect(personalLibrarySessionScope()).not.toBe(first);
});

it.each([undefined, null, 0, -1, 1.5, '7'])(
  'rejects a missing or invalid server-confirmed actor %j before exposing list actions or sending a write',
  async actorId => {
    const data = { entries: [alpha], view: 'active', organizationId: 7, canArchive: true, actorId };
    api.get.mockResolvedValue(response(data));
    await expect(fetchPersonalLibrary('active')).rejects.toThrow();
    show();
    await screen.findByText('목록을 확인하지 못했습니다. 목록을 다시 읽어 주세요.');
    expect(screen.queryByText('Alpha analysis')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Alpha analysis · 더 보기' })).toBeNull();
    await expect(savePersonalLibrary(alpha, 7, actorId as any)).rejects.toThrow();
    expect(api.put).not.toHaveBeenCalled();
  },
);

it('sends the server-confirmed actor rather than the decoded JWT claim with the original version and organization', async () => {
  api.get.mockResolvedValueOnce(library('active', [beta], 7, true, 99));
  show();
  await screen.findByText('Beta dashboard');
  api.put.mockResolvedValueOnce(receipt({ dashboardId: 28, version: 1 }));
  choose('Beta dashboard', '보관');
  await waitFor(() => expect(screen.queryByText('Beta dashboard')).toBeNull());
  expect(api.put).toHaveBeenCalledWith('/dashboard/28/library', {
    archived: true,
    expectedVersion: 0,
    expectedOrganizationId: 7,
    expectedActorId: 99,
  });
});

it('pins the confirmed actor in the body even if the interceptor would receive a switched token before transmission', async () => {
  show();
  await screen.findByText('Beta dashboard');
  api.put.mockImplementationOnce(async () => {
    // The call body already exists; emulate the identity change before Axios sends it.
    setToken(TOKEN_B, true);
    throw { response: { status: 409 } };
  });
  choose('Beta dashboard', '보관');
  await waitFor(() => expect(api.put).toHaveBeenCalledTimes(1));
  expect(api.put).toHaveBeenCalledWith('/dashboard/28/library', {
    archived: true,
    expectedVersion: 0,
    expectedOrganizationId: 7,
    expectedActorId: 7,
  });
  expect(api.post).not.toHaveBeenCalled();
});

it('refreshes the library only after a shared dialog confirms a deletion receipt', async () => {
  const { client } = show();
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  await screen.findByText('Beta dashboard');
  choose('Beta dashboard', '삭제');
  await screen.findByText('현재 확인한 사용처 설정이 없습니다. 삭제하면 원본 대시보드를 되돌릴 수 없습니다.');
  expect(invalidate).not.toHaveBeenCalled();
  expect(api.del).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '대시보드 삭제' }));
  await waitFor(() => expect(api.success).toHaveBeenCalledWith('dashboard.deleted'));
  expect(invalidate).toHaveBeenCalledWith({ queryKey: ['dashboards'] });
  expect(api.del).toHaveBeenCalledWith('/dashboard/28', {
    data: {
      requestId: expect.any(String),
      expectedRevision: 'a'.repeat(64),
      expectedActorId: 7,
      expectedOrganizationId: 7,
    },
  });
});

it('keeps the always-mounted dialog frozen across unknown-close and another card selection, then frees the new target after explicit replay confirmation', async () => {
  const { client } = show();
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  await screen.findByText('Beta dashboard');
  choose('Beta dashboard', '삭제');
  await screen.findByText('현재 확인한 사용처 설정이 없습니다. 삭제하면 원본 대시보드를 되돌릴 수 없습니다.');
  api.del.mockRejectedValueOnce(new Error('committed but receipt lost'));
  fireEvent.click(screen.getByRole('button', { name: '대시보드 삭제' }));
  await screen.findByText(/삭제 결과를 확인하지 못했습니다/);
  const original = { ...api.del.mock.calls[0][1].data };
  const impactReads = api.get.mock.calls.filter(call => call[0].endsWith('/delete-impact')).length;
  api.get.mockImplementation(async (path, params) => {
    if (path.endsWith('/delete-impact')) throw { response: { status: 403 } };
    return emptySupplementary(path) ?? library(params.view);
  });
  fireEvent.click(screen.getByRole('button', { name: '닫기' }));
  choose('Alpha analysis', '삭제');
  expect(screen.getByRole('dialog', { name: '대시보드 삭제 영향' })).toBeTruthy();
  expect(screen.getByText(/원래 대상의 미확정 요청을 보존했습니다/)).toBeTruthy();
  expect(screen.getByText(/Beta dashboard · 사용처 설정을 먼저 확인합니다/)).toBeTruthy();
  expect((screen.getByRole('button', { name: '같은 요청으로 삭제 결과 확인' }) as HTMLButtonElement).disabled).toBe(false);
  expect(api.get.mock.calls.filter(call => call[0].endsWith('/delete-impact'))).toHaveLength(impactReads);
  expect(api.del).toHaveBeenCalledTimes(1);
  expect(invalidate).not.toHaveBeenCalled();
  api.del.mockResolvedValueOnce(
    response({ dashboardId: 28, requestId: original.requestId, receiptId: 1, deleted: true, replayed: true }),
  );
  fireEvent.click(screen.getByRole('button', { name: '같은 요청으로 삭제 결과 확인' }));
  await waitFor(() => expect(api.success).toHaveBeenCalledWith('dashboard.deleted'));
  expect(api.del.mock.calls[1]).toEqual(['/dashboard/28', { data: original }]);
  expect(invalidate).toHaveBeenCalledWith({ queryKey: ['dashboards'] });
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await screen.findByRole('button', { name: 'Alpha analysis · 더 보기' });
  api.get.mockResolvedValueOnce(
    response({
      dashboardId: 45,
      actorId: 7,
      organizationId: 7,
      revision: 'b'.repeat(64),
      canDelete: true,
      dependencies: Object.keys(deletionDependencyLabels).map(kind => ({ kind, count: 0 })),
    }),
  );
  choose('Alpha analysis', '삭제');
  await screen.findByText('현재 확인한 사용처 설정이 없습니다. 삭제하면 원본 대시보드를 되돌릴 수 없습니다.');
  expect((screen.getByRole('button', { name: '대시보드 삭제' }) as HTMLButtonElement).disabled).toBe(false);
  expect(api.get).toHaveBeenLastCalledWith('/dashboard/45/delete-impact', undefined, { signal: expect.anything() });
  expect(api.del).toHaveBeenCalledTimes(2);
});

it('loads the archived URL scope and retains search and grid while switching to active', async () => {
  show('/dashboard?artifactView=archived&artifactDisplay=grid&artifactQuery=analysis');
  expect(await screen.findByRole('link', { name: 'Archived analysis' })).toBeTruthy();
  expect(api.get.mock.calls.some(([url, params]) => url === '/dashboard/library' && params.view === 'archived')).toBe(true);
  click('내 아티팩트');
  expect(await screen.findByRole('link', { name: 'Alpha analysis' })).toBeTruthy();
  expect(screen.getByRole('button', { name: '그리드' }).getAttribute('aria-pressed')).toBe('true');
  expect(screen.getByDisplayValue('analysis')).toBeTruthy();
  expect(api.get.mock.calls.some(([url, params]) => url === '/dashboard/library' && params.view === 'active')).toBe(true);
});

it('loads owner AI artifacts into the searchable hub and reopens them with the current list context', async () => {
  const aiArtifact = {
    id: '33333333-3333-4333-8333-333333333333',
    kind: 'chart',
    title: 'Quarterly revenue',
    revision: 3,
    updatedAt: '2026-11-22T00:00:00.000Z',
  };
  api.get.mockImplementation(async (path, params) => {
    if (path === '/ai-artifacts') return { data: { items: [aiArtifact] } };
    if (path === '/dashboard/library') return library(params.view);
    throw new Error('unexpected request');
  });
  show('/dashboard?artifactQuery=quarterly&artifactKind=ai&artifactDisplay=grid');
  const link = await screen.findByRole('link', { name: 'Quarterly revenue' });
  expect(link.getAttribute('href')).toMatch(/^\/ai-artifacts\/33333333-3333-4333-8333-333333333333\?artifactReturn=/);
  const params = new URLSearchParams(link.getAttribute('href')?.split('?')[1]);
  expect(JSON.parse(params.get('artifactReturn') ?? '{}')).toMatchObject({
    query: 'quarterly',
    kind: 'ai',
    display: 'grid',
  });
});

it('lists AI artifacts that teammates shared under the shared tab with the owner name', async () => {
  serveByAccount(['/ai-artifacts/shared'], async () => ({
    items: [
      {
        id: '44444444-4444-4444-8444-444444444444',
        kind: 'document',
        title: 'Shared briefing',
        revision: 1,
        updatedAt: '2026-12-08T00:00:00.000Z',
        ownerName: 'kim',
      },
    ],
  }));
  serveByAccount([RECEIVED], async () => ({ entries: [], nextAfterId: null }));
  show();
  await screen.findByText('Alpha analysis');
  expect(screen.queryByText('Shared briefing')).toBeNull();
  click('공유받음');
  const link = await screen.findByRole('link', { name: 'Shared briefing' });
  expect(link.getAttribute('href')).toMatch(/^\/ai-artifacts\/44444444-4444-4444-8444-444444444444/);
  expect(link.closest('li')?.textContent).toContain('kim');
  click('내 아티팩트');
  expect(screen.queryByText('Shared briefing')).toBeNull();
});

it('does not call the shared tab empty while shared AI artifacts are still loading', async () => {
  const pending = deferred();
  serveByAccount(['/ai-artifacts/shared'], () => pending.promise);
  serveByAccount([RECEIVED], async () => ({ entries: [], nextAfterId: null }));
  show();
  await screen.findByText('Alpha analysis');
  click('공유받음');
  await flush();
  expect(
    screen.queryByText(
      '아직 공유받은 아티팩트가 없습니다. 동료가 공유한 보고서, 대시보드, 문서·슬라이드 등이 여기에 보입니다. 연결 문서와 권한으로 열린 대시보드는 ‘내 아티팩트’에 있습니다.',
    ),
  ).toBeNull();
  await act(async () => pending.resolve({ items: [] }));
  expect(
    await screen.findByText(
      '아직 공유받은 아티팩트가 없습니다. 동료가 공유한 보고서, 대시보드, 문서·슬라이드 등이 여기에 보입니다. 연결 문서와 권한으로 열린 대시보드는 ‘내 아티팩트’에 있습니다.',
    ),
  ).toBeTruthy();
});

it('can read the shared AI artifacts again from the shared tab after a failure', async () => {
  let online = false;
  serveByAccount(['/ai-artifacts/shared'], async () => {
    if (!online) throw new Error('offline');
    return {
      items: [
        {
          id: '44444444-4444-4444-8444-444444444444',
          kind: 'document',
          title: 'Shared briefing',
          revision: 1,
          updatedAt: '2026-12-08T00:00:00.000Z',
          ownerName: 'kim',
        },
      ],
    };
  });
  serveByAccount([RECEIVED], async () => ({ entries: [], nextAfterId: null }));
  show();
  await screen.findByText('Alpha analysis');
  click('공유받음');
  await screen.findByRole('alert');
  online = true;

  const reload = screen.getByRole('button', { name: '목록 다시 읽기' });
  await waitFor(() => expect((reload as HTMLButtonElement).disabled).toBe(false));
  const documentReads = () => api.get.mock.calls.filter(([path]) => path === '/documents').length;
  const before = documentReads();
  fireEvent.click(reload);

  expect(await screen.findByRole('link', { name: 'Shared briefing' })).toBeTruthy();
  // My own lists are not on this tab, so reading it again leaves them alone.
  expect(documentReads()).toBe(before);
});

it('keeps the active sample preparation through a library reload', async () => {
  starter.enabled = true;
  const sample = deferred();
  api.post.mockReturnValue(sample.promise);
  show();
  await screen.findByText('Alpha analysis');
  fireEvent.click(screen.getByText('파일·샘플로 새 분석 시작하기'));
  click('샘플 대시보드 보기');
  await waitFor(() => expect(api.post).toHaveBeenCalledWith('/commerce/sample', {}, { timeout: 300000 }));
  const list = deferred();
  api.get.mockImplementation(async (path: string) => {
    if (path === '/dashboard/library') return list.promise;
    const empty = emptySupplementary(path);
    if (empty) return empty;
    throw new Error('unexpected request');
  });
  click('목록 다시 읽기');
  await screen.findByText('목록을 읽고 있습니다…');
  await act(async () => list.resolve(library()));
  await act(async () => sample.resolve(response({ projectId: 37 })));
  expect(await screen.findByText('이동 완료 /commerce/37?sample=1')).toBeTruthy();
  expect(api.post).toHaveBeenCalledTimes(1);
});
it('keeps hub controls and report links mounted through visibility checks and clears rejected titles', async () => {
  let rejectRead: (reason: unknown) => void;
  let checking = false;
  vi.mocked(reportSharingApi.library).mockImplementation(async () => {
    if (checking)
      return new Promise((_resolve, reject) => {
        rejectRead = reject;
      });
    return {
      items: [
        {
          kind: 'report',
          id: '12345678-1234-4234-8234-123456789abc',
          title: '허브 보고서',
          ownership: 'owned',
          version: 1,
          updatedAt: '2026-10-29T00:00:00Z',
        },
      ],
      nextCursor: null,
    };
  });
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
  show('/dashboard?artifactKind=report');
  const link = await screen.findByRole('link', { name: '허브 보고서' });
  const grid = button('그리드');
  const search = screen.getByLabelText('아티팩트 제목 검색');
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
  fireEvent(document, new Event('visibilitychange'));
  expect(button('그리드')).toBe(grid);
  expect(link.isConnected).toBe(true);
  expect(link.closest('[hidden]')).toBeTruthy();
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
  fireEvent(document, new Event('visibilitychange'));
  await waitFor(() => expect(screen.getByRole('link', { name: '허브 보고서' })).toBe(link));
  expect(button('그리드')).toBe(grid);
  checking = true;
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
  fireEvent(document, new Event('visibilitychange'));
  expect(button('그리드')).toBe(grid);
  expect(screen.getByLabelText('아티팩트 제목 검색')).toBe(search);
  expect(link.isConnected).toBe(true);
  expect(link.closest('[hidden]')).toBeTruthy();
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
  fireEvent(document, new Event('visibilitychange'));
  await act(async () => rejectRead({ response: { status: 403 } }));
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(screen.queryByText('허브 보고서')).toBeNull();
  expect(button('그리드')).toBe(grid);
  fireEvent.click(grid);
  expect(grid.getAttribute('aria-pressed')).toBe('true');
});

it.each([
  ['보고서', '/reports'],
  ['docConnection.title', '/documents'],
  ['aiConnections.title', '/ai-connections'],
  ['조직 분석', '/organizations'],
])('reaches %s from the page menu', async (name, destination) => {
  show();
  await screen.findByText('Alpha analysis');
  fireEvent.click(inMenu(name));
  expect(await screen.findByText('이동 완료 ' + destination)).toBeTruthy();
});

it('opens the upload from the page menu and hands the focus back when it closes', async () => {
  show();
  await screen.findByText('Alpha analysis');
  expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.click(inMenu('fileArtifact.upload'));
  await screen.findByRole('dialog', { name: 'fileArtifact.upload' });
  click('fileArtifact.cancel');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(button('더 보기')));
});

it('moves between the three lists and keeps only the archive in the address', async () => {
  serveByAccount([RECEIVED], async () => receivedBy('Received dashboard'));
  show('/dashboard?artifactView=archived');
  await screen.findByText('Archived analysis');
  expect(button('보관함').getAttribute('aria-pressed')).toBe('true');
  expect(screen.getByText(/보관하면 내 목록에서만/)).toBeTruthy();
  click('공유받음');
  await screen.findByText('Received dashboard');
  expect(screen.queryByText('Archived analysis')).toBeNull();
  expect(screen.queryByText(/보관하면 내 목록에서만/)).toBeNull();
  expect(screen.getByRole('link', { name: 'Received dashboard' }).getAttribute('href')).toBe('/dashboard/5');
  click('보관함');
  expect((await screen.findByRole('link', { name: 'Archived analysis' })).getAttribute('href')).toContain('archived');
  click('내 아티팩트');
  expect((await screen.findByRole('link', { name: 'Alpha analysis' })).getAttribute('href')).toBe('/dashboard/45');
});
