import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import AiArtifactView from './AiArtifactView';
import { aiArtifactService } from '@/api/aiArtifactService';
import { artifactCommentApi } from './artifactCommentApi';

vi.mock('@/api/aiArtifactService', () => ({
  aiArtifactService: {
    detail: vi.fn(),
    shares: vi.fn(),
    peers: vi.fn(),
    share: vi.fn(),
    revoke: vi.fn(),
    remove: vi.fn(),
    versions: vi.fn(),
    version: vi.fn(),
    restore: vi.fn(),
  },
}));
vi.mock('./artifactCommentApi', () => ({ artifactCommentApi: { list: vi.fn(), createThread: vi.fn() } }));
const session = vi.hoisted(() => ({ scope: 'session-a' }));
vi.mock('@/api/personalLibraryService', () => ({ personalLibrarySessionScope: () => session.scope }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('echarts-for-react', () => ({
  default: ({ option }: { option: { series: unknown } }) => (
    <div data-testid="chart-option">{JSON.stringify(option.series)}</div>
  ),
}));

const id = '33333333-3333-4333-8333-333333333333';
const otherId = '44444444-4444-4444-8444-444444444444';
const context = { version: 1, query: 'alpha', kind: 'ai', sort: 'title', display: 'grid', view: 'active' };
function show(path: string, client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Link to="/elsewhere">go elsewhere</Link>
        <Link to={'/ai-artifacts/' + otherId}>go to the other one</Link>
        <Link to={'/ai-artifacts/' + id}>go back to the first one</Link>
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
  session.scope = 'session-a';
  vi.mocked(aiArtifactService.shares).mockResolvedValue([]);
  vi.mocked(artifactCommentApi.list).mockResolvedValue({ revision: 1, threads: [] });
  vi.mocked(aiArtifactService.versions).mockResolvedValue({ items: [], limit: 100 });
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
  const tokens = (frame.getAttribute('sandbox') ?? '').split(' ');
  expect(tokens).toContain('allow-scripts');
  for (const forbidden of ['allow-same-origin', 'allow-popups', 'allow-top-navigation', 'allow-modals', 'allow-downloads']) {
    expect(tokens).not.toContain(forbidden);
  }
});

it('puts the script, form and outside-request rules in the policy', async () => {
  vi.mocked(aiArtifactService.detail).mockResolvedValue({ ...briefing, kind: 'html', content: { html: '<p>x</p>' } });
  show('/ai-artifacts/' + id);

  const source = (await screen.findByTitle('artifact')).getAttribute('srcdoc') ?? '';
  expect(source).toContain(
    `content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; form-action 'none'"`,
  );
});

const history = {
  items: [{ revision: 1, title: 'First draft', savedAt: '2026-11-20T00:00:00.000Z' }],
  limit: 100,
};
const firstDraft = {
  revision: 1,
  kind: 'document' as const,
  title: 'First draft',
  content: { markdown: 'Old body' },
  savedAt: '2026-11-20T00:00:00.000Z',
};
const openFirstDraft = async () => {
  const section = await screen.findByRole('region', { name: 'aiArtifact.versions.title' });
  fireEvent.click(await within(section).findByRole('button', { name: /First draft/ }));
};

it('lets the owner open an earlier revision and come back to the latest', async () => {
  vi.mocked(aiArtifactService.detail).mockResolvedValue(briefing);
  vi.mocked(aiArtifactService.versions).mockResolvedValue(history);
  vi.mocked(aiArtifactService.version).mockResolvedValue(firstDraft);
  show('/ai-artifacts/' + id);

  await openFirstDraft();

  expect(await screen.findByText('Old body')).toBeTruthy();
  expect(screen.queryByText('Readable body')).toBeNull();
  expect(screen.getByRole('status').textContent).toContain('aiArtifact.versions.viewing');
  expect(aiArtifactService.version).toHaveBeenCalledWith(id, 1, expect.anything());

  click('aiArtifact.versions.latest');

  expect(screen.getByText('Readable body')).toBeTruthy();
  expect(screen.queryByText('Old body')).toBeNull();
});

it('does not take a new comment about the latest revision while an earlier one is on screen', async () => {
  vi.mocked(aiArtifactService.detail).mockResolvedValue(briefing);
  vi.mocked(aiArtifactService.versions).mockResolvedValue(history);
  vi.mocked(aiArtifactService.version).mockResolvedValue(firstDraft);
  show('/ai-artifacts/' + id);
  expect(await screen.findByLabelText('aiArtifact.comments.new')).toBeTruthy();

  await openFirstDraft();
  expect(await screen.findByText('Old body')).toBeTruthy();

  expect(screen.getByLabelText('aiArtifact.comments.new').closest('[hidden]')).not.toBeNull();
  expect(screen.getByText('aiArtifact.comments.pausedOnEarlier')).toBeTruthy();

  click('aiArtifact.versions.latest');

  expect(screen.getByLabelText('aiArtifact.comments.new').closest('[hidden]')).toBeNull();
  expect(screen.queryByText('aiArtifact.comments.pausedOnEarlier')).toBeNull();
});

it('says there are no earlier revisions yet', async () => {
  vi.mocked(aiArtifactService.detail).mockResolvedValue(briefing);
  show('/ai-artifacts/' + id);

  expect(await screen.findByText('aiArtifact.versions.none')).toBeTruthy();
});

it('offers no history to someone the artifact was shared with', async () => {
  vi.mocked(aiArtifactService.detail).mockResolvedValue({ ...briefing, ownership: 'received' });
  show('/ai-artifacts/' + id);
  await screen.findByRole('heading', { name: 'Alpha briefing' });

  expect(screen.queryByRole('region', { name: 'aiArtifact.versions.title' })).toBeNull();
  expect(aiArtifactService.versions).not.toHaveBeenCalled();
});

it('keeps the outside-request policy on an earlier HTML revision', async () => {
  vi.mocked(aiArtifactService.detail).mockResolvedValue({
    ...briefing,
    kind: 'html',
    content: { html: '<p>now</p>' },
  });
  vi.mocked(aiArtifactService.versions).mockResolvedValue(history);
  vi.mocked(aiArtifactService.version).mockResolvedValue({
    ...firstDraft,
    kind: 'html',
    content: { html: '<img src="https://example.com/x">' },
  });
  show('/ai-artifacts/' + id);

  await openFirstDraft();

  await waitFor(() => expect(screen.getByTitle('artifact').getAttribute('srcdoc')).toContain('example.com'));
  expect(screen.getByTitle('artifact').getAttribute('srcdoc')).toMatch(
    /^<meta http-equiv="Content-Security-Policy" content="default-src 'none';/,
  );
});

it('says so when a revision cannot be opened and still offers the latest', async () => {
  vi.mocked(aiArtifactService.detail).mockResolvedValue(briefing);
  vi.mocked(aiArtifactService.versions).mockResolvedValue(history);
  vi.mocked(aiArtifactService.version).mockRejectedValue(new Error('gone'));
  show('/ai-artifacts/' + id);

  await openFirstDraft();

  expect(await screen.findByText('aiArtifact.versions.openFailed')).toBeTruthy();
  click('aiArtifact.versions.latest');
  expect(screen.getByText('Readable body')).toBeTruthy();
});

const openRestorable = async () => {
  vi.mocked(aiArtifactService.detail).mockResolvedValueOnce(briefing);
  vi.mocked(aiArtifactService.versions).mockResolvedValue(history);
  vi.mocked(aiArtifactService.version).mockResolvedValue(firstDraft);
  show('/ai-artifacts/' + id);
  await openFirstDraft();
  await screen.findByText('Old body');
};

it('restores the earlier revision on screen and shows it as the latest', async () => {
  await openRestorable();
  vi.mocked(aiArtifactService.restore).mockResolvedValue(undefined);
  vi.mocked(aiArtifactService.detail).mockResolvedValue({
    ...briefing,
    revision: 3,
    title: 'Restored title',
    content: { markdown: 'Old body' },
  });

  click('aiArtifact.versions.restore');

  expect(await screen.findByText('aiArtifact.versions.restored')).toBeTruthy();
  expect(aiArtifactService.restore).toHaveBeenCalledWith(id, 1, 2);
  expect(screen.getByRole('heading', { name: 'Restored title' })).toBeTruthy();
  expect(screen.getByText('Old body')).toBeTruthy();
  expect(screen.queryByText('aiArtifact.versions.viewing')).toBeNull();
});

it('reads the latest again when the artifact changed before the restore', async () => {
  await openRestorable();
  vi.mocked(aiArtifactService.restore).mockRejectedValue({ response: { status: 409, data: {} } });
  vi.mocked(aiArtifactService.detail).mockResolvedValue({ ...briefing, revision: 3 });

  click('aiArtifact.versions.restore');

  expect(await screen.findByText('aiArtifact.versions.restoreConflict')).toBeTruthy();
  expect(await screen.findByText(/aiArtifact\.revision 3/)).toBeTruthy();
  click('aiArtifact.versions.restore');
  await waitFor(() => expect(aiArtifactService.restore).toHaveBeenLastCalledWith(id, 1, 3));
});

it('keeps the version opened on another artifact when a restore answers late', async () => {
  await openRestorable();
  let answer: () => void = () => undefined;
  vi.mocked(aiArtifactService.restore).mockReturnValue(new Promise(resolve => (answer = resolve)));
  vi.mocked(aiArtifactService.detail).mockImplementation(async wanted => ({ ...briefing, id: wanted }));
  click('aiArtifact.versions.restore');
  fireEvent.click(screen.getByText('go to the other one'));
  await waitFor(() => expect(aiArtifactService.versions).toHaveBeenLastCalledWith(otherId, expect.anything()));
  await openFirstDraft();
  await screen.findByText('Old body');

  await act(async () => answer());

  expect(screen.getByText('Old body')).toBeTruthy();
  expect(screen.queryByText('aiArtifact.versions.restored')).toBeNull();
});

it.each([
  ['no answer came back', new Error('network')],
  ['a proxy answered for the server', { response: { status: 504, data: '' } }],
])('does not claim a restore failed when %s', async (_, error) => {
  await openRestorable();
  vi.mocked(aiArtifactService.restore).mockRejectedValue(error);

  click('aiArtifact.versions.restore');

  expect(await screen.findByText('aiArtifact.versions.restoreUnconfirmed')).toBeTruthy();
});

it('offers no restore to an owner who may not write', async () => {
  vi.mocked(aiArtifactService.detail).mockResolvedValue({ ...briefing, canDelete: false });
  vi.mocked(aiArtifactService.versions).mockResolvedValue(history);
  vi.mocked(aiArtifactService.version).mockResolvedValue(firstDraft);
  show('/ai-artifacts/' + id);
  await openFirstDraft();
  await screen.findByText('Old body');

  expect(screen.queryByRole('button', { name: 'aiArtifact.versions.restore' })).toBeNull();
});

it('shows the latest again after moving to another artifact', async () => {
  vi.mocked(aiArtifactService.detail).mockImplementation(async wanted =>
    wanted === id ? briefing : { ...briefing, id: otherId, content: { markdown: 'Other body' } },
  );
  vi.mocked(aiArtifactService.versions).mockResolvedValue(history);
  vi.mocked(aiArtifactService.version).mockResolvedValue(firstDraft);
  show('/ai-artifacts/' + id);
  await openFirstDraft();
  await screen.findByText('Old body');

  fireEvent.click(screen.getByText('go to the other one'));

  expect(await screen.findByText('Other body')).toBeTruthy();
  expect(screen.queryByText('Old body')).toBeNull();
});

it('takes comments again after leaving an artifact on an earlier revision and coming back', async () => {
  vi.mocked(aiArtifactService.detail).mockImplementation(async wanted =>
    wanted === id ? briefing : { ...briefing, id: otherId, content: { markdown: 'Other body' } },
  );
  vi.mocked(aiArtifactService.versions).mockResolvedValue(history);
  vi.mocked(aiArtifactService.version).mockResolvedValue(firstDraft);
  show('/ai-artifacts/' + id);
  await openFirstDraft();
  await screen.findByText('Old body');

  fireEvent.click(screen.getByText('go to the other one'));
  await screen.findByText('Other body');
  fireEvent.click(screen.getByText('go back to the first one'));

  expect(await screen.findByText('Readable body')).toBeTruthy();
  expect(screen.getByLabelText('aiArtifact.comments.new').closest('[hidden]')).toBeNull();
  expect(screen.queryByText('aiArtifact.comments.pausedOnEarlier')).toBeNull();
});

it('does not show earlier titles that arrive after the session changed', async () => {
  let arrive: (value: typeof history) => void = () => undefined;
  vi.mocked(aiArtifactService.detail).mockResolvedValue(briefing);
  vi.mocked(aiArtifactService.versions).mockReturnValue(new Promise(resolve => (arrive = resolve)));
  show('/ai-artifacts/' + id);
  await waitFor(() => expect(aiArtifactService.versions).toHaveBeenCalled());

  session.scope = 'session-b';
  arrive(history);

  expect(await screen.findByText('aiArtifact.versions.loadFailed')).toBeTruthy();
  expect(screen.queryByRole('button', { name: /First draft/ })).toBeNull();
});

it('keeps a typed comment while the artifact is read again after it changed', async () => {
  const received = (revision: number, markdown: string) => ({
    id,
    kind: 'document' as const,
    title: 'Alpha briefing',
    revision,
    updatedAt: '2026-11-22T00:00:00.000Z',
    content: { markdown },
    ownership: 'received' as const,
    ownerName: 'owner',
    canShare: false,
    canDelete: false,
  });
  vi.mocked(aiArtifactService.detail)
    .mockResolvedValueOnce(received(1, 'first text'))
    .mockResolvedValueOnce(received(2, 'second text'));
  vi.mocked(artifactCommentApi.createThread).mockRejectedValue({
    response: { status: 409, data: { success: false, code: 409, data: { code: 'REVISION_CONFLICT', message: 'x' } } },
  });
  show('/ai-artifacts/' + id);
  const box = (await screen.findByLabelText('aiArtifact.comments.new')) as HTMLTextAreaElement;
  fireEvent.change(box, { target: { value: 'typed' } });
  fireEvent.click(screen.getByRole('button', { name: 'aiArtifact.comments.send' }));
  expect(await screen.findByText('second text')).toBeTruthy();
  expect(await screen.findByText('aiArtifact.comments.stale')).toBeTruthy();
  expect(box.isConnected).toBe(true);
  expect(box.value).toBe('typed');
});

const receivedDoc = {
  id,
  kind: 'document' as const,
  title: 'Alpha briefing',
  revision: 1,
  updatedAt: '2026-11-22T00:00:00.000Z',
  content: { markdown: 'first text' },
  ownership: 'received' as const,
  ownerName: 'owner',
  canShare: false,
  canDelete: false,
};
const typeThenReadAgain = async (failure: unknown) => {
  vi.mocked(aiArtifactService.detail).mockResolvedValueOnce(receivedDoc).mockRejectedValueOnce(failure);
  vi.mocked(artifactCommentApi.createThread).mockRejectedValue({
    response: { status: 409, data: { success: false, code: 409, data: { code: 'REVISION_CONFLICT', message: 'x' } } },
  });
  show('/ai-artifacts/' + id);
  const box = (await screen.findByLabelText('aiArtifact.comments.new')) as HTMLTextAreaElement;
  fireEvent.change(box, { target: { value: 'typed' } });
  fireEvent.click(screen.getByRole('button', { name: 'aiArtifact.comments.send' }));
  return box;
};

it('keeps the artifact and a typed comment when reading it again fails for a moment', async () => {
  const box = await typeThenReadAgain(new Error('network'));
  expect(await screen.findByText('aiArtifact.refreshFailed')).toBeTruthy();
  expect(screen.getByText('first text')).toBeTruthy();
  expect(box.isConnected).toBe(true);
  expect(box.value).toBe('typed');
});

it('hides the artifact when reading it again says it is no longer available', async () => {
  await typeThenReadAgain({ response: { status: 404, data: {} } });
  expect(await screen.findByText('aiArtifact.error')).toBeTruthy();
  expect(screen.queryByText('first text')).toBeNull();
});

it.each([
  ['the next read fails', () => Promise.reject(new Error('network'))],
  ['the new account may not open it', () => Promise.reject({ response: { status: 404, data: {} } })],
])('drops the body and the typed comment after another sign-in when %s', async (_, next) => {
  vi.mocked(aiArtifactService.detail).mockResolvedValueOnce(receivedDoc).mockImplementation(next);
  show('/ai-artifacts/' + id);
  const box = (await screen.findByLabelText('aiArtifact.comments.new')) as HTMLTextAreaElement;
  fireEvent.change(box, { target: { value: 'typed' } });
  session.scope = 'session-b';
  fireEvent.click(screen.getByRole('button', { name: 'aiArtifact.comments.send' }));
  expect(await screen.findByText('aiArtifact.error')).toBeTruthy();
  expect(screen.queryByText('first text')).toBeNull();
  expect(box.isConnected).toBe(false);
  expect(artifactCommentApi.createThread).not.toHaveBeenCalled();
});

it.each(['focus', 'storage'])('clears the previous screen on a %s event after another sign-in', async event => {
  vi.mocked(aiArtifactService.detail)
    .mockResolvedValueOnce(receivedDoc)
    .mockRejectedValue({ response: { status: 404, data: {} } });
  show('/ai-artifacts/' + id);
  const box = (await screen.findByLabelText('aiArtifact.comments.new')) as HTMLTextAreaElement;
  fireEvent.change(box, { target: { value: 'typed' } });
  session.scope = 'session-b';
  fireEvent(window, new Event(event));
  expect(await screen.findByText('aiArtifact.error')).toBeTruthy();
  expect(screen.queryByText('first text')).toBeNull();
  expect(box.isConnected).toBe(false);
});

it('does not say the latest version was loaded when that read failed', async () => {
  await typeThenReadAgain(new Error('network'));
  expect(await screen.findByText('aiArtifact.comments.staleNotLoaded')).toBeTruthy();
  expect(screen.queryByText('aiArtifact.comments.stale')).toBeNull();
});
