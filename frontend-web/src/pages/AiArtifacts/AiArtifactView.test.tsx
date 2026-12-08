import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import AiArtifactView from './AiArtifactView';
import { aiArtifactService } from '@/api/aiArtifactService';

vi.mock('@/api/aiArtifactService', () => ({
  aiArtifactService: {
    detail: vi.fn(),
    shares: vi.fn(),
    peers: vi.fn(),
    share: vi.fn(),
    revoke: vi.fn(),
    remove: vi.fn(),
  },
}));
vi.mock('@/api/personalLibraryService', () => ({ personalLibrarySessionScope: () => 'session-a' }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('echarts-for-react', () => ({
  default: ({ option }: { option: { series: unknown } }) => (
    <div data-testid="chart-option">{JSON.stringify(option.series)}</div>
  ),
}));

const id = '33333333-3333-4333-8333-333333333333';
const context = { version: 1, query: 'alpha', kind: 'ai', sort: 'title', display: 'grid', view: 'active' };
function show(path: string, client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Link to="/elsewhere">go elsewhere</Link>
        <Routes>
          <Route path="/elsewhere" element={<p>another screen</p>} />
          <Route path="/ai-artifacts/:id" element={<AiArtifactView />} />
          <Route path="/dashboard" element={<p>artifact list</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(aiArtifactService.shares).mockResolvedValue([]);
});
afterEach(cleanup);

it('returns from the viewer to the same filtered hub', async () => {
  vi.mocked(aiArtifactService.detail).mockResolvedValue({
    id,
    kind: 'document',
    title: 'Alpha briefing',
    revision: 2,
    updatedAt: '2026-11-22T00:00:00.000Z',
    content: { markdown: 'Readable body' },
    ownership: 'owned',
    ownerName: 'owner',
    canShare: false,
    canDelete: false,
  });
  show('/ai-artifacts/' + id + '?artifactReturn=' + encodeURIComponent(JSON.stringify(context)));
  await screen.findByRole('heading', { name: 'Alpha briefing' });
  const target = new URL(screen.getByRole('link', { name: 'aiArtifact.back' }).getAttribute('href') ?? '', 'http://vm');
  expect(target.pathname).toBe('/dashboard');
  expect(target.searchParams.get('artifactQuery')).toBe('alpha');
  expect(target.searchParams.get('artifactKind')).toBe('ai');
  expect(target.searchParams.get('artifactSort')).toBe('title');
  expect(target.searchParams.get('artifactDisplay')).toBe('grid');
});

it('shows real chart values as visible rows and labels bars without replacing supplied series names', async () => {
  vi.mocked(aiArtifactService.detail).mockResolvedValue({
    id,
    kind: 'chart',
    title: 'Revenue by month',
    revision: 3,
    updatedAt: '2026-11-22T00:00:00.000Z',
    ownership: 'received',
    ownerName: 'owner',
    canShare: false,
    canDelete: false,
    content: {
      chartType: 'bar',
      labels: ['Jan', 'Feb'],
      series: [
        { name: 'Net revenue', data: [120, 90] },
        { name: 'Refunds', data: [15, 8] },
      ],
    },
  });
  show('/ai-artifacts/' + id);
  await screen.findByRole('heading', { name: 'Revenue by month' });
  const table = screen.getByRole('table', { name: 'aiArtifact.chartValues' }) as HTMLTableElement;
  expect(within(table).getByRole('columnheader', { name: 'Net revenue' })).toBeTruthy();
  expect(within(table).getByRole('rowheader', { name: 'Jan' })).toBeTruthy();
  expect(within(table).getByRole('cell', { name: '120' })).toBeTruthy();
  expect(within(table).getByRole('cell', { name: '15' })).toBeTruthy();
  const oracle = [
    ['Jan', '120', '15'],
    ['Feb', '90', '8'],
  ];
  expect(Array.from(table.tBodies[0].rows, row => Array.from(row.cells, cell => cell.textContent))).toEqual(oracle);
  const series = screen.getByTestId('chart-option').textContent ?? '';
  expect(series).toContain('"name":"Net revenue"');
  expect(series).toContain('"show":true');
  expect(series).toContain('"position":"top"');
});

const briefing = {
  id,
  kind: 'document' as const,
  title: 'Alpha briefing',
  revision: 2,
  updatedAt: '2026-11-22T00:00:00.000Z',
  content: { markdown: 'Readable body' },
  ownership: 'owned' as const,
  ownerName: 'owner',
  canShare: true,
  canDelete: true,
};
const mate = { recipientId: 5, userId: 'mate', team: 'sales', status: 'active' as const };
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

it('shows a recipient who shared it and offers no sharing or deletion', async () => {
  vi.mocked(aiArtifactService.detail).mockResolvedValue({
    ...briefing,
    ownership: 'received',
    canShare: false,
    canDelete: false,
  });
  show('/ai-artifacts/' + id);
  await screen.findByRole('heading', { name: 'Alpha briefing' });

  expect(screen.getByText('aiArtifact.sharedBy')).toBeTruthy();
  expect(screen.queryByRole('region', { name: 'aiArtifact.share.title' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'aiArtifact.delete.action' })).toBeNull();
  expect(aiArtifactService.shares).not.toHaveBeenCalled();
});

it('lets the owner find a teammate, share, and revoke', async () => {
  vi.mocked(aiArtifactService.detail).mockResolvedValue(briefing);
  vi.mocked(aiArtifactService.shares).mockResolvedValueOnce([]).mockResolvedValueOnce([mate]).mockResolvedValue([]);
  vi.mocked(aiArtifactService.peers).mockResolvedValue({
    items: [{ id: 5, userId: 'mate', team: 'sales' }],
    nextCursor: null,
  });
  show('/ai-artifacts/' + id);
  const panel = await screen.findByRole('region', { name: 'aiArtifact.share.title' });

  fireEvent.change(within(panel).getByLabelText('aiArtifact.share.search'), { target: { value: 'ma' } });
  click('aiArtifact.share.find');
  await screen.findByRole('button', { name: 'mate aiArtifact.share.add' });
  expect(aiArtifactService.peers).toHaveBeenCalledWith(id, 'ma', 0);
  click('mate aiArtifact.share.add');
  await waitFor(() => expect(aiArtifactService.share).toHaveBeenCalledWith(id, 5));

  fireEvent.click(await screen.findByRole('button', { name: 'mate aiArtifact.share.revoke' }));
  await waitFor(() => expect(aiArtifactService.revoke).toHaveBeenCalledWith(id, 5));
  await screen.findByText('aiArtifact.share.none');
});

it('keeps revocation available to an owner who may no longer share', async () => {
  vi.mocked(aiArtifactService.detail).mockResolvedValue({ ...briefing, canShare: false });
  vi.mocked(aiArtifactService.shares).mockResolvedValue([{ ...mate, status: 'suspended' }]);
  show('/ai-artifacts/' + id);

  await screen.findByRole('button', { name: 'mate aiArtifact.share.revoke' });
  expect(screen.getByText('aiArtifact.share.suspended')).toBeTruthy();
  expect(screen.queryByLabelText('aiArtifact.share.search')).toBeNull();
});

it('offers no deletion to an owner whose role no longer allows it', async () => {
  vi.mocked(aiArtifactService.detail).mockResolvedValue({ ...briefing, canShare: false, canDelete: false });
  show('/ai-artifacts/' + id);
  await screen.findByRole('region', { name: 'aiArtifact.share.title' });

  expect(screen.queryByRole('button', { name: 'aiArtifact.delete.action' })).toBeNull();
});

it('deletes only after confirmation and returns to the list', async () => {
  vi.mocked(aiArtifactService.detail).mockResolvedValue(briefing);
  vi.mocked(aiArtifactService.remove).mockResolvedValue(undefined);
  show('/ai-artifacts/' + id);
  await screen.findByRole('heading', { name: 'Alpha briefing' });

  click('aiArtifact.delete.action');
  expect(aiArtifactService.remove).not.toHaveBeenCalled();
  click('aiArtifact.delete.confirm');

  await screen.findByText('artifact list');
  expect(aiArtifactService.remove).toHaveBeenCalledWith(id, 2);
});

it('stays on the artifact and says so when deletion fails', async () => {
  vi.mocked(aiArtifactService.detail).mockResolvedValue(briefing);
  vi.mocked(aiArtifactService.remove).mockRejectedValue(Object.assign(new Error('409'), { response: { status: 409 } }));
  show('/ai-artifacts/' + id);
  await screen.findByRole('heading', { name: 'Alpha briefing' });

  click('aiArtifact.delete.action');
  click('aiArtifact.delete.confirm');

  await screen.findByText('aiArtifact.delete.failed');
  expect(screen.getByRole('heading', { name: 'Alpha briefing' })).toBeTruthy();
});

it('does not call a delete rejected when no answer came back', async () => {
  vi.mocked(aiArtifactService.detail).mockResolvedValue(briefing);
  vi.mocked(aiArtifactService.remove).mockRejectedValue(new Error('timeout'));
  show('/ai-artifacts/' + id);
  await screen.findByRole('heading', { name: 'Alpha briefing' });

  click('aiArtifact.delete.action');
  click('aiArtifact.delete.confirm');

  await screen.findByText('aiArtifact.delete.unconfirmed');
  expect(screen.queryByText('aiArtifact.delete.failed')).toBeNull();
});

it('leaves the user where they went when the delete finishes later, and still drops the list', async () => {
  let finish: () => void = () => undefined;
  vi.mocked(aiArtifactService.detail).mockResolvedValue(briefing);
  vi.mocked(aiArtifactService.remove).mockReturnValue(new Promise<void>(resolve => (finish = resolve)));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const listKey = ['artifact-hub', 'ai-artifacts', 'session-a'];
  client.setQueryData(listKey, [briefing]);
  show('/ai-artifacts/' + id, client);
  await screen.findByRole('heading', { name: 'Alpha briefing' });

  click('aiArtifact.delete.action');
  click('aiArtifact.delete.confirm');
  fireEvent.click(screen.getByText('go elsewhere'));
  await act(async () => finish());

  expect(screen.getByText('another screen')).toBeTruthy();
  expect(screen.queryByText('artifact list')).toBeNull();
  expect(client.getQueryData(listKey)).toBeUndefined();
});

it.each([
  ['a fragment', '<h1>Hi</h1>', ''],
  ['a full page', '<!DOCTYPE html><html><head></head><body>Hi</body></html>', '<!DOCTYPE html>'],
  // Either of these before the doctype would let content load ahead of a policy placed after it.
  ['a page behind a non-breaking space', '\u00a0<!doctype html><p>Hi</p>', ''],
  ['a page behind an empty comment', '<!--><img src=x>--><!doctype html>', ''],
])('renders HTML from %s behind a policy that allows no outside request', async (_name, html, doctype) => {
  vi.mocked(aiArtifactService.detail).mockResolvedValue({ ...briefing, kind: 'html', content: { html } });
  show('/ai-artifacts/' + id);

  const frame = (await screen.findByTitle('artifact')) as HTMLIFrameElement;
  const source = frame.getAttribute('srcdoc') ?? '';
  expect(source.startsWith(`${doctype}<meta http-equiv="Content-Security-Policy" content="default-src 'none';`)).toBe(true);
  expect(source.endsWith(html.slice(doctype.length))).toBe(true);
  expect(frame.getAttribute('sandbox')).toBe('');
});
