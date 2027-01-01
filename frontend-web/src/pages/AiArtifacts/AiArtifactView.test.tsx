import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { HelmetProvider } from 'react-helmet-async';
import { Link, MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import AiArtifactView from './AiArtifactView';
import NewArtifact from './NewArtifact';
import { draftKey, dropDraft, keepDraft } from './keptDrafts';
import { UnknownKindError } from '@/api/aiArtifactKinds';
import { aiArtifactService } from '@/api/aiArtifactService';
import { artifactCommentApi } from './artifactCommentApi';

const readImage = vi.hoisted(() => vi.fn());
vi.mock('./files/attachedImage', async importOriginal => ({
  ...(await importOriginal<typeof import('./files/attachedImage')>()),
  readAttachedImage: readImage,
}));
vi.mock('@/api/aiArtifactService', () => ({
  aiArtifactService: {
    detail: vi.fn(),
    shares: vi.fn(),
    peers: vi.fn(),
    share: vi.fn(),
    changePermission: vi.fn(),
    revoke: vi.fn(),
    copy: vi.fn(),
    setCopyable: vi.fn(),
    reportFailure: vi.fn(),
    createLink: vi.fn(),
    revokeLink: vi.fn(),
    publishLink: vi.fn(),
    remove: vi.fn(),
    versions: vi.fn(),
    version: vi.fn(),
    restore: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    editByAi: vi.fn(),
    turns: vi.fn(async () => ({ items: [], metricSource: null })),
  },
}));
const post = vi.hoisted(() => vi.fn());
vi.mock('@/helpers/apiHelper', async importOriginal => ({ ...(await importOriginal<object>()), post }));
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
const linkedThread = '55555555-5555-4555-8555-555555555555';
const context = { version: 1, query: 'alpha', kind: 'ai', sort: 'title', display: 'grid', view: 'active' };
function Back() {
  const navigate = useNavigate();
  return <button onClick={() => navigate(-1)}>browser back</button>;
}
function show(path: string, client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  return render(
    <HelmetProvider>
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[path]}>
          <Back />
          <Link to="/elsewhere">go elsewhere</Link>
          <Link to="/ai-artifacts/new?kind=html">go back to the new one</Link>
          <Link to={'/ai-artifacts/' + otherId}>go to the other one</Link>
          <Link to={'/ai-artifacts/' + id}>go back to the first one</Link>
          <Link to={'/ai-artifacts/' + id + '?thread=' + linkedThread}>go to the linked thread</Link>
          <Link to={'/ai-artifacts/' + id + '?thread=' + linkedThread + '#footnote'}>go to a footnote</Link>
          <Routes>
            <Route path="/elsewhere" element={<p>another screen</p>} />
            <Route path="/ai-artifacts/new" element={<NewArtifact />} />
            <Route path="/ai-artifacts/:id" element={<AiArtifactView />} />
            <Route path="/dashboard" element={<p>artifact list</p>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    </HelmetProvider>,
  );
}
beforeEach(() => {
  vi.resetAllMocks();
  session.scope = 'session-a';
  vi.mocked(aiArtifactService.shares).mockResolvedValue({ copyable: true, items: [], link: null });
  vi.mocked(artifactCommentApi.list).mockResolvedValue({ revision: 1, threads: [] });
  vi.mocked(aiArtifactService.versions).mockResolvedValue({ items: [], limit: 100 });
  vi.mocked(aiArtifactService.reportFailure).mockResolvedValue(undefined);
});
afterEach(() => {
  cleanup();
  [id, 'new:html', 'new:chart'].forEach(what => dropDraft(draftKey('session-a', what)));
});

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
    publishedRevision: null,
    canEdit: false,
    writer: null,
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

it('shows real chart values as visible rows without replacing supplied series names', async () => {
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
    publishedRevision: null,
    canEdit: false,
    writer: null,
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
  publishedRevision: null,
  canEdit: true,
  writer: null,
};
const mate = {
  recipientId: 5,
  userId: 'mate',
  team: 'sales',
  permission: 'view' as const,
  status: 'active' as const,
  missing: [],
  choices: [],
};
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const openPanel = async (name: string) => {
  const button = await screen.findByRole('button', { name });
  if (button.getAttribute('aria-expanded') !== 'true') fireEvent.click(button);
};
const commentBox = async () => {
  await openPanel('aiArtifact.comments.title');
  return (await screen.findByRole('textbox', { name: 'aiArtifact.comments.new' })) as HTMLTextAreaElement;
};

it('shows a recipient who shared it and offers no sharing or deletion', async () => {
  vi.mocked(aiArtifactService.detail).mockResolvedValue({
    ...briefing,
    ownership: 'received',
    canShare: false,
    canDelete: false,
    publishedRevision: null,
    canEdit: false,
    writer: null,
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
  vi.mocked(aiArtifactService.shares)
    .mockResolvedValueOnce({ items: [], link: null })
    .mockResolvedValueOnce({ items: [mate], link: null })
    .mockResolvedValue({ items: [], link: null });
  vi.mocked(aiArtifactService.peers).mockResolvedValue({
    items: [{ id: 5, userId: 'mate', team: 'sales' }],
    nextCursor: null,
  });
  show('/ai-artifacts/' + id);
  await openPanel('aiArtifact.share.title');
  const panel = await screen.findByRole('region', { name: 'aiArtifact.share.title' });

  fireEvent.change(within(panel).getByLabelText('aiArtifact.share.search'), { target: { value: 'ma' } });
  click('aiArtifact.share.find');
  await screen.findByRole('button', { name: 'mate aiArtifact.share.add' });
  expect(aiArtifactService.peers).toHaveBeenCalledWith(id, 'ma', 0);
  click('mate aiArtifact.share.add');
  await waitFor(() => expect(aiArtifactService.share).toHaveBeenCalledWith(id, 5, 'view'));

  fireEvent.click(await screen.findByRole('button', { name: 'mate aiArtifact.share.revoke' }));
  await waitFor(() => expect(aiArtifactService.revoke).toHaveBeenCalledWith(id, 5));
  await screen.findByText('aiArtifact.share.none');
});

it('keeps revocation available to an owner who may no longer share', async () => {
  vi.mocked(aiArtifactService.detail).mockResolvedValue({ ...briefing, canShare: false });
  vi.mocked(aiArtifactService.shares).mockResolvedValue({ items: [{ ...mate, status: 'suspended' }], link: null });
  show('/ai-artifacts/' + id);
  await openPanel('aiArtifact.share.title');

  await screen.findByRole('button', { name: 'mate aiArtifact.share.revoke' });
  expect(screen.getByText('aiArtifact.share.suspended')).toBeTruthy();
  expect(screen.queryByLabelText('aiArtifact.share.search')).toBeNull();
});

it('says over a sheet that a metric in it got another calculation after the sheet was made', async () => {
  post.mockResolvedValue({
    data: {
      data: {
        label: '매출',
        unit: null,
        decimalPlaces: 0,
        rows: [{ value: 70 }],
        complete: true,
        calculationChangedAt: '2026-12-20T00:00:00.000Z',
      },
    },
  });
  vi.mocked(aiArtifactService.detail).mockResolvedValue({
    ...briefing,
    kind: 'sheet',
    createdAt: '2026-12-01T00:00:00.000Z',
    content: { columns: ['a'], rows: [['=METRIC(7)']] },
  });
  show('/ai-artifacts/' + id);
  expect(await screen.findByText('aiArtifact.metrics.calculationChanged')).toBeTruthy();
});

const link = (status: 'active' | 'expired' | 'suspended', expiresAt: string | null = null, revision = 2) => ({
  status,
  expiresAt,
  createdAt: '2026-12-01T00:00:00.000Z',
  revision,
});
const openShares = async () => {
  await openPanel('aiArtifact.share.title');
  return screen.findByRole('region', { name: 'aiArtifact.share.title' });
};

it('makes a link, shows its address once, and is gone when the panel opens again', async () => {
  vi.mocked(aiArtifactService.detail).mockResolvedValue(briefing);
  vi.mocked(aiArtifactService.shares)
    .mockResolvedValueOnce({ items: [], link: null })
    .mockResolvedValue({ items: [], link: link('active', '2027-01-30T00:00:00.000Z') });
  vi.mocked(aiArtifactService.createLink).mockResolvedValue({ token: 'tok-1', expiresAt: null });
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  show('/ai-artifacts/' + id);
  const panel = await openShares();

  click('aiArtifact.link.create');
  const address = (await within(panel).findByRole('textbox', {
    name: 'aiArtifact.link.title',
  })) as HTMLInputElement;
  expect(address.value).toMatch(/\/share\/ai-artifacts#tok-1$/);
  expect(aiArtifactService.createLink).toHaveBeenCalledWith(id, expect.any(String), 2);
  fireEvent.click(within(panel).getByRole('button', { name: 'aiArtifact.link.copy' }));
  await screen.findByText('aiArtifact.link.copied');
  expect(writeText).toHaveBeenCalledWith(address.value);

  click('aiArtifact.closePanel');
  await openShares();
  expect(screen.queryByRole('textbox', { name: 'aiArtifact.link.title' })).toBeNull();
  expect(await screen.findByRole('button', { name: 'aiArtifact.link.replace' })).toBeTruthy();
  Reflect.deleteProperty(navigator, 'clipboard');
});

it('makes a link that never ends when no end is chosen', async () => {
  vi.mocked(aiArtifactService.detail).mockResolvedValue(briefing);
  vi.mocked(aiArtifactService.createLink).mockResolvedValue({ token: 'tok-2', expiresAt: null });
  show('/ai-artifacts/' + id);
  const panel = await openShares();

  fireEvent.change(within(panel).getByLabelText('aiArtifact.link.period'), { target: { value: 'forever' } });
  click('aiArtifact.link.create');

  await waitFor(() => expect(aiArtifactService.createLink).toHaveBeenCalledWith(id, null, 2));
});

it('sends a link that ends in 30 days by default', async () => {
  vi.mocked(aiArtifactService.detail).mockResolvedValue(briefing);
  vi.mocked(aiArtifactService.createLink).mockResolvedValue({ token: 'tok-3', expiresAt: null });
  show('/ai-artifacts/' + id);
  await openShares();

  click('aiArtifact.link.create');

  await waitFor(() => expect(aiArtifactService.createLink).toHaveBeenCalled());
  const [, expiresAt] = vi.mocked(aiArtifactService.createLink).mock.calls[0];
  expect(Math.abs(Date.parse(expiresAt as string) - (Date.now() + 30 * 24 * 60 * 60 * 1000))).toBeLessThan(60_000);
});

it('shows an expired link and a stopped one, and offers a new link for either', async () => {
  vi.mocked(aiArtifactService.detail).mockResolvedValue(briefing);
  vi.mocked(aiArtifactService.shares).mockResolvedValue({ items: [], link: link('expired') });
  const { unmount } = show('/ai-artifacts/' + id);
  await openShares();
  expect(await screen.findByText('aiArtifact.link.expired')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'aiArtifact.link.replace' })).toBeTruthy();
  unmount();

  vi.mocked(aiArtifactService.shares).mockResolvedValue({ items: [], link: link('suspended') });
  show('/ai-artifacts/' + id);
  await openShares();
  expect(await screen.findByText('aiArtifact.link.suspended')).toBeTruthy();
  expect(screen.getByText('aiArtifact.link.suspendedHint')).toBeTruthy();
});

it('revokes the link and drops its line', async () => {
  vi.mocked(aiArtifactService.detail).mockResolvedValue(briefing);
  vi.mocked(aiArtifactService.shares)
    .mockResolvedValueOnce({ items: [], link: link('active') })
    .mockResolvedValue({ items: [], link: null });
  vi.mocked(aiArtifactService.revokeLink).mockResolvedValue(undefined);
  show('/ai-artifacts/' + id);
  await openShares();

  fireEvent.click(await screen.findByRole('button', { name: 'aiArtifact.link.revoke' }));

  await waitFor(() => expect(aiArtifactService.revokeLink).toHaveBeenCalledWith(id));
  await screen.findByRole('button', { name: 'aiArtifact.link.create' });
  expect(screen.queryByRole('button', { name: 'aiArtifact.link.revoke' })).toBeNull();
});

it('lets an owner who may not create a link revoke it, and offers no new one', async () => {
  vi.mocked(aiArtifactService.detail).mockResolvedValue({ ...briefing, canShare: false });
  vi.mocked(aiArtifactService.shares).mockResolvedValue({ items: [], link: link('active') });
  show('/ai-artifacts/' + id);
  await openShares();

  expect(await screen.findByRole('button', { name: 'aiArtifact.link.revoke' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'aiArtifact.link.create' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'aiArtifact.link.replace' })).toBeNull();
});

it('offers no deletion to an owner whose role no longer allows it', async () => {
  vi.mocked(aiArtifactService.detail).mockResolvedValue({ ...briefing, canShare: false, canDelete: false, canEdit: false });
  show('/ai-artifacts/' + id);
  await screen.findByRole('button', { name: 'aiArtifact.share.title' });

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
  click('aiArtifact.delete.dismiss');
  expect(screen.queryByText('aiArtifact.delete.failed')).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'aiArtifact.delete.action' }));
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

// What the page gives the isolated frame once that frame has loaded.
const givenToFrame = () => {
  const frame = screen.getByTitle('artifact') as HTMLIFrameElement;
  const post = vi.spyOn(frame.contentWindow as Window, 'postMessage').mockReturnValue(undefined);
  fireEvent.load(frame);
  const [message] = post.mock.lastCall as unknown as [{ artifact: string }];
  post.mockRestore();
  return message.artifact;
};

it('runs an HTML page in a frame that is cut off from the app', async () => {
  vi.mocked(aiArtifactService.detail).mockResolvedValue({ ...briefing, kind: 'html', content: { html: '<p>x</p>' } });
  show('/ai-artifacts/' + id);

  const frame = await screen.findByTitle('artifact');
  expect(frame.getAttribute('src')).toBe('/artifact-frame.html');
  expect(frame.getAttribute('sandbox')).toBe('allow-scripts allow-forms');
  expect(givenToFrame()).toBe('<p>x</p>');
});

it('says so only when the frame of this page reports that its scripts cannot run', async () => {
  vi.mocked(aiArtifactService.detail).mockResolvedValue({ ...briefing, kind: 'html', content: { html: '<p>x</p>' } });
  show('/ai-artifacts/' + id);
  const frame = (await screen.findByTitle('artifact')) as HTMLIFrameElement;
  expect(screen.queryByText('aiArtifact.scriptsOff')).toBeNull();

  window.dispatchEvent(new MessageEvent('message', { data: { scriptsOff: true }, source: window }));
  expect(screen.queryByText('aiArtifact.scriptsOff')).toBeNull();

  window.dispatchEvent(new MessageEvent('message', { data: { scriptsOff: true }, source: frame.contentWindow }));
  expect(await screen.findByText('aiArtifact.scriptsOff')).toBeTruthy();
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
  await openPanel('aiArtifact.versions.title');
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
  expect(aiArtifactService.version).toHaveBeenCalledWith(id, 1, true, expect.anything());

  click('aiArtifact.versions.latest');

  expect(await screen.findByText('Readable body')).toBeTruthy();
  expect(screen.queryByText('Old body')).toBeNull();
});

it('does not take a new comment about the latest revision while an earlier one is on screen', async () => {
  vi.mocked(aiArtifactService.detail).mockResolvedValue(briefing);
  vi.mocked(aiArtifactService.versions).mockResolvedValue(history);
  vi.mocked(aiArtifactService.version).mockResolvedValue(firstDraft);
  show('/ai-artifacts/' + id);
  expect(await commentBox()).toBeTruthy();

  await openFirstDraft();
  expect(await screen.findByText('Old body')).toBeTruthy();

  await openPanel('aiArtifact.comments.title');
  expect(screen.getByLabelText('aiArtifact.comments.new').closest('[hidden]')).not.toBeNull();
  expect(screen.getByText('aiArtifact.comments.pausedOnEarlier')).toBeTruthy();

  click('aiArtifact.versions.latest');

  expect(screen.getByLabelText('aiArtifact.comments.new').closest('[hidden]')).toBeNull();
  expect(screen.queryByText('aiArtifact.comments.pausedOnEarlier')).toBeNull();
});

it('keeps a comment being typed while the versions are looked at, and gives the focus back on Escape', async () => {
  vi.mocked(aiArtifactService.detail).mockResolvedValue(briefing);
  show('/ai-artifacts/' + id);
  fireEvent.change(await commentBox(), { target: { value: 'half a thought' } });
  await openPanel('aiArtifact.versions.title');
  expect(screen.queryByRole('textbox', { name: 'aiArtifact.comments.new' })).toBeNull();
  expect((await commentBox()).value).toBe('half a thought');

  (document.activeElement as HTMLElement).blur();
  fireEvent.keyDown(document.body, { key: 'Escape' });

  expect(screen.queryByRole('textbox', { name: 'aiArtifact.comments.new' })).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'aiArtifact.comments.title' }));
});

it('opens the comments for a link to one conversation', async () => {
  vi.mocked(aiArtifactService.detail).mockResolvedValue(briefing);
  show('/ai-artifacts/' + id + '?thread=' + linkedThread);

  expect(await screen.findByRole('textbox', { name: 'aiArtifact.comments.new' })).toBeTruthy();
});

it('opens the comments again when the same thread link is followed after they were closed', async () => {
  vi.mocked(aiArtifactService.detail).mockResolvedValue(briefing);
  show('/ai-artifacts/' + id + '?thread=' + linkedThread);
  await screen.findByRole('textbox', { name: 'aiArtifact.comments.new' });
  click('aiArtifact.closePanel');
  expect(screen.queryByRole('textbox', { name: 'aiArtifact.comments.new' })).toBeNull();

  fireEvent.click(screen.getByText('go to the linked thread'));

  expect(await screen.findByRole('textbox', { name: 'aiArtifact.comments.new' })).toBeTruthy();

  click('aiArtifact.closePanel');
  fireEvent.click(screen.getByText('go to a footnote'));
  expect(screen.queryByRole('textbox', { name: 'aiArtifact.comments.new' })).toBeNull();
});

it('says there are no earlier revisions yet', async () => {
  vi.mocked(aiArtifactService.detail).mockResolvedValue(briefing);
  show('/ai-artifacts/' + id);

  expect(await screen.findByText('aiArtifact.versions.none')).toBeTruthy();
});

it('offers no history to someone the artifact was shared with', async () => {
  vi.mocked(aiArtifactService.detail).mockResolvedValue({ ...briefing, ownership: 'received', canEdit: false });
  show('/ai-artifacts/' + id);
  await screen.findByRole('heading', { name: 'Alpha briefing' });

  expect(screen.queryByRole('region', { name: 'aiArtifact.versions.title' })).toBeNull();
  expect(aiArtifactService.versions).not.toHaveBeenCalled();
});

it('runs an earlier HTML revision in the same kind of frame', async () => {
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

  await waitFor(() => expect(givenToFrame()).toContain('example.com'));
});

it('says so when a revision cannot be opened and still offers the latest', async () => {
  vi.mocked(aiArtifactService.detail).mockResolvedValue(briefing);
  vi.mocked(aiArtifactService.versions).mockResolvedValue(history);
  vi.mocked(aiArtifactService.version).mockRejectedValue(new Error('gone'));
  show('/ai-artifacts/' + id);

  await openFirstDraft();

  expect(await screen.findByText('aiArtifact.versions.openFailed')).toBeTruthy();
  click('aiArtifact.versions.latest');
  expect(await screen.findByText('Readable body')).toBeTruthy();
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
  expect(aiArtifactService.restore).toHaveBeenCalledWith(id, 1, 2, true);
  expect(await screen.findByRole('heading', { name: 'Restored title' })).toBeTruthy();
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
  await waitFor(() => expect(aiArtifactService.restore).toHaveBeenLastCalledWith(id, 1, 3, true));
});

it('keeps the version opened on another artifact when a restore answers late', async () => {
  await openRestorable();
  let answer: () => void = () => undefined;
  vi.mocked(aiArtifactService.restore).mockReturnValue(new Promise(resolve => (answer = resolve)));
  vi.mocked(aiArtifactService.detail).mockImplementation(async wanted => ({ ...briefing, id: wanted }));
  click('aiArtifact.versions.restore');
  fireEvent.click(screen.getByText('go to the other one'));
  await waitFor(() => expect(aiArtifactService.versions).toHaveBeenLastCalledWith(otherId, true, expect.anything()));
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
  vi.mocked(aiArtifactService.detail).mockResolvedValue({ ...briefing, canDelete: false, canEdit: false });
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
  expect((await commentBox()).closest('[hidden]')).toBeNull();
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
    publishedRevision: null,
    canEdit: false,
    writer: null,
  });
  vi.mocked(aiArtifactService.detail)
    .mockResolvedValueOnce(received(1, 'first text'))
    .mockResolvedValueOnce(received(2, 'second text'));
  vi.mocked(artifactCommentApi.createThread).mockRejectedValue({
    response: { status: 409, data: { success: false, code: 409, data: { code: 'REVISION_CONFLICT', message: 'x' } } },
  });
  show('/ai-artifacts/' + id);
  const box = await commentBox();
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
  publishedRevision: null,
  canEdit: false,
  writer: null,
};
const typeThenReadAgain = async (failure: unknown) => {
  vi.mocked(aiArtifactService.detail).mockResolvedValueOnce(receivedDoc).mockRejectedValueOnce(failure);
  vi.mocked(artifactCommentApi.createThread).mockRejectedValue({
    response: { status: 409, data: { success: false, code: 409, data: { code: 'REVISION_CONFLICT', message: 'x' } } },
  });
  show('/ai-artifacts/' + id);
  const box = await commentBox();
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
  const box = await commentBox();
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
  const box = await commentBox();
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

const type = (label: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const leaveAndReturn = async (link = 'go back to the first one') => {
  fireEvent.click(screen.getByText('go elsewhere'));
  await screen.findByText('another screen');
  fireEvent.click(screen.getByText(link));
};
const refusal = (status: number) => Object.assign(new Error(String(status)), { response: { status } });

it('makes an empty document and opens it to write in', async () => {
  vi.mocked(aiArtifactService.create).mockResolvedValue({ ...briefing, revision: 1 });
  vi.mocked(aiArtifactService.detail).mockResolvedValue({ ...briefing, revision: 1, content: { markdown: '' } });
  show('/ai-artifacts/new');
  fireEvent.click(await screen.findByRole('button', { name: /aiArtifact.new.document/ }));

  expect(await screen.findByRole('textbox', { name: 'aiArtifact.document.body' })).toBeTruthy();
  expect(aiArtifactService.create).toHaveBeenCalledWith('document', 'aiArtifact.document.untitled', { markdown: '' });
});

it('comments on the marked words of a document, and shows the comment there again', async () => {
  const markdown = '# Plan\n\nSales were **above** the goal.';
  vi.mocked(aiArtifactService.detail).mockResolvedValue({ ...briefing, content: { markdown } });
  const at = markdown.indexOf('above');
  const author = { kind: 'user' as const, userId: 'owner', clientName: null };
  vi.mocked(artifactCommentApi.list).mockResolvedValue({ revision: 2, threads: [] });
  vi.mocked(artifactCommentApi.createThread).mockResolvedValue({
    revision: 2,
    replayed: false,
    operation: 'artifact.thread.create',
    resultId: otherId,
    thread: {
      id: linkedThread,
      artifactRevision: 2,
      anchor: {
        kind: 'text',
        start: at,
        end: at + 5,
        quote: 'above',
        prefix: '# Plan\n\nSales were **',
        suffix: '** the goal.',
      },
      location: { status: 'exact', start: at, end: at + 5 },
      status: 'open',
      statusVersion: 0,
      createdAt: '2026-11-22T00:00:00.000Z',
      author,
      mine: true,
      canManage: true,
      resolvedAt: null,
      resolvedBy: null,
      comments: [{ id: otherId, body: 'By how much?', createdAt: '2026-11-22T00:00:00.000Z', author, mine: true }],
    },
  });
  show('/ai-artifacts/' + id);
  const word = await screen.findByText('above');
  const range = document.createRange();
  range.selectNodeContents(word);
  document.getSelection()?.removeAllRanges();
  document.getSelection()?.addRange(range);
  document.dispatchEvent(new Event('selectionchange'));
  fireEvent.click(await screen.findByRole('button', { name: 'aiArtifact.comments.onMarked' }));

  const box = await screen.findByLabelText('aiArtifact.comments.newOnPassage');
  fireEvent.change(box, { target: { value: 'By how much?' } });
  click('aiArtifact.comments.send');
  await waitFor(() =>
    expect(artifactCommentApi.createThread).toHaveBeenCalledWith(
      id,
      expect.objectContaining({
        body: 'By how much?',
        anchor: {
          kind: 'text',
          start: markdown.indexOf('above'),
          end: markdown.indexOf('above') + 5,
          quote: 'above',
          prefix: '# Plan\n\nSales were **',
          suffix: '** the goal.',
        },
      }),
    ),
  );
  expect(await screen.findByText('By how much?', { selector: '.report-comment-body' })).toBeTruthy();
  expect(screen.queryByLabelText('aiArtifact.comments.wholeInstead')).toBeNull();
  expect(screen.getByRole('textbox', { name: 'aiArtifact.comments.new' })).toBeTruthy();
});

it('makes a chart from typed numbers and shows it while typing', async () => {
  vi.mocked(aiArtifactService.create).mockResolvedValue({ ...briefing, kind: 'chart' });
  vi.mocked(aiArtifactService.detail).mockResolvedValue(briefing);
  show('/ai-artifacts/new?kind=chart');
  type('aiArtifact.edit.title', 'Sales');
  const boxes = screen.getAllByLabelText('aiArtifact.edit.cell');
  [
    ['Jan', '1,200'],
    ['Feb', 'x'],
  ]
    .flat()
    .forEach((value, index) => {
      fireEvent.change(boxes[index], { target: { value } });
    });
  click('aiArtifact.edit.save');
  expect(screen.getByRole('alert').textContent).toBe('aiArtifact.edit.notNumber');

  fireEvent.change(boxes[3], { target: { value: '30' } });
  click('aiArtifact.edit.pie');
  await waitFor(() => expect(screen.getByTestId('chart-option').textContent).toContain('{"name":"Jan","value":1200}'));
  click('aiArtifact.edit.save');

  await waitFor(() =>
    expect(aiArtifactService.create).toHaveBeenCalledWith(
      'chart',
      'Sales',
      {
        chartType: 'pie',
        labels: ['Jan', 'Feb'],
        series: [{ name: 'aiArtifact.edit.defaultSeries', data: [1200, 30] }],
      },
      [],
    ),
  );
});

const typedPage = { ...briefing, kind: 'html' as const, content: { html: '<p>Readable body</p>' } };
const startEditing = async () => {
  fireEvent.click(await screen.findByRole('button', { name: 'aiArtifact.edit.action' }));
};

it('saves an edit over the revision on screen and shows the new content', async () => {
  vi.mocked(aiArtifactService.detail)
    .mockResolvedValueOnce(typedPage)
    .mockResolvedValue({ ...typedPage, revision: 3, content: { html: 'Better body' } });
  show('/ai-artifacts/' + id);
  await startEditing();

  type('aiArtifact.edit.html', 'Better body');
  click('aiArtifact.edit.save');

  await screen.findByRole('button', { name: 'aiArtifact.edit.action' });
  expect(aiArtifactService.update).toHaveBeenCalledWith(id, 2, 'Alpha briefing', { html: 'Better body' }, []);
  await waitFor(() => expect(givenToFrame()).toContain('Better body'));
});

it('keeps the text when someone else saved first, and saves over it only when asked again', async () => {
  vi.mocked(aiArtifactService.detail)
    .mockResolvedValueOnce(typedPage)
    .mockResolvedValue({ ...typedPage, revision: 5, content: { html: 'Theirs' } });
  vi.mocked(aiArtifactService.update).mockRejectedValueOnce(refusal(409)).mockResolvedValue(undefined);
  show('/ai-artifacts/' + id);
  await startEditing();
  type('aiArtifact.edit.html', 'Mine');
  click('aiArtifact.edit.save');

  await screen.findByText('aiArtifact.edit.conflict');
  expect((screen.getByLabelText('aiArtifact.edit.html') as HTMLTextAreaElement).value).toBe('Mine');
  expect(aiArtifactService.update).toHaveBeenCalledTimes(1);
  click('aiArtifact.edit.overwrite');

  await waitFor(() =>
    expect(aiArtifactService.update).toHaveBeenLastCalledWith(id, 5, 'Alpha briefing', { html: 'Mine' }, []),
  );
});

it.each([
  ['refused', refusal(403)],
  ['rejected', refusal(400)],
  ['unconfirmed', refusal(502)],
  ['unconfirmed', new Error('timeout')],
])('says %s and keeps the text when a save fails', async (message, error) => {
  vi.mocked(aiArtifactService.detail).mockResolvedValue(typedPage);
  vi.mocked(aiArtifactService.update).mockRejectedValue(error);
  show('/ai-artifacts/' + id);
  await startEditing();
  type('aiArtifact.edit.html', 'Mine');
  click('aiArtifact.edit.save');

  await screen.findByText('aiArtifact.edit.' + message);
  expect((screen.getByLabelText('aiArtifact.edit.html') as HTMLTextAreaElement).value).toBe('Mine');
});

it('asks before it drops unsaved text, and not when nothing changed', async () => {
  vi.mocked(aiArtifactService.detail).mockResolvedValue(typedPage);
  show('/ai-artifacts/' + id);
  await startEditing();
  click('aiArtifact.edit.cancel');
  await startEditing();
  type('aiArtifact.edit.html', 'Mine');
  click('aiArtifact.edit.cancel');
  click('aiArtifact.edit.keep');
  expect((screen.getByLabelText('aiArtifact.edit.html') as HTMLTextAreaElement).value).toBe('Mine');
  click('aiArtifact.edit.cancel');
  click('aiArtifact.edit.discard');

  await screen.findByRole('button', { name: 'aiArtifact.edit.action' });
  expect(givenToFrame()).toContain('Readable body');
  expect(aiArtifactService.update).not.toHaveBeenCalled();
});

it('offers editing only to an owner whose grade can write', async () => {
  vi.mocked(aiArtifactService.detail).mockResolvedValue({ ...briefing, canDelete: false, canEdit: false });
  show('/ai-artifacts/' + id);
  await screen.findByText('Readable body');
  expect(screen.queryByRole('button', { name: 'aiArtifact.edit.action' })).toBeNull();
});

it('runs an edited page only when asked', async () => {
  vi.mocked(aiArtifactService.detail).mockResolvedValue({ ...briefing, kind: 'html', content: { html: '<p>old</p>' } });
  show('/ai-artifacts/' + id);
  await startEditing();
  type('aiArtifact.edit.html', '<p>new</p>');
  const page = givenToFrame;
  expect(page()).toContain('<p>old</p>');
  click('aiArtifact.edit.runPreview');
  await waitFor(() => expect(page()).toContain('<p>new</p>'));
});

it('shows a pasted page at once, and says when later typing is not in the preview yet', async () => {
  vi.mocked(aiArtifactService.detail).mockResolvedValue({ ...briefing, kind: 'html', content: { html: '<p>old</p>' } });
  show('/ai-artifacts/' + id);
  await startEditing();
  fireEvent.paste(screen.getByLabelText('aiArtifact.edit.html'), { clipboardData: { types: ['text/plain'], files: [] } });
  type('aiArtifact.edit.html', '<p>pasted</p>');
  await waitFor(() => expect(givenToFrame()).toContain('<p>pasted</p>'));
  expect(screen.queryByText('aiArtifact.edit.previewStale')).toBeNull();
  type('aiArtifact.edit.html', '<p>pasted</p><p>typed</p>');
  expect(screen.getByText('aiArtifact.edit.previewStale')).toBeTruthy();
  expect(givenToFrame()).toContain('<p>pasted</p>');
  expect(givenToFrame()).not.toContain('typed');
});

it('asks for a refresh, not for content, while a new page has text but has not run yet', async () => {
  vi.mocked(aiArtifactService.detail).mockResolvedValue(typedPage);
  show('/ai-artifacts/new?kind=html');
  type('aiArtifact.edit.html', '<p>draft</p>');
  expect(screen.getByText('aiArtifact.edit.previewWaiting')).toBeTruthy();
  expect(screen.queryByText('aiArtifact.edit.emptyText')).toBeNull();
});

it('keeps unsaved text, and the revision it was written over, when the person looks elsewhere', async () => {
  vi.mocked(aiArtifactService.detail)
    .mockResolvedValueOnce(typedPage)
    .mockResolvedValue({ ...typedPage, revision: 7 });
  show('/ai-artifacts/' + id);
  await startEditing();
  type('aiArtifact.edit.html', 'Half written');
  await leaveAndReturn();

  const box = (await screen.findByLabelText('aiArtifact.edit.html')) as HTMLTextAreaElement;
  expect(box.value).toBe('Half written');
  expect(screen.getByText('aiArtifact.edit.restored')).toBeTruthy();
  const unload = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(unload);
  expect(unload.defaultPrevented).toBe(true);
  click('aiArtifact.edit.save');

  await screen.findByRole('button', { name: 'aiArtifact.edit.action' });
  expect(aiArtifactService.update).toHaveBeenCalledWith(id, 2, 'Alpha briefing', { html: 'Half written' }, []);
  await leaveAndReturn();
  expect(await screen.findByRole('button', { name: 'aiArtifact.edit.action' })).toBeTruthy();
});

it('takes no typing while a save is running', async () => {
  let finish: (revision: number) => void = () => undefined;
  vi.mocked(aiArtifactService.detail).mockResolvedValue(typedPage);
  vi.mocked(aiArtifactService.update).mockReturnValue(new Promise<number>(resolve => (finish = resolve)));
  show('/ai-artifacts/' + id);
  await startEditing();
  type('aiArtifact.edit.html', 'Mine');
  click('aiArtifact.edit.save');

  expect(screen.getByLabelText('aiArtifact.edit.html').matches(':disabled')).toBe(true);
  expect(screen.getByLabelText('aiArtifact.edit.title').matches(':disabled')).toBe(true);
  await act(async () => finish(3));
  await screen.findByRole('button', { name: 'aiArtifact.edit.action' });
});

it('does not save one account text into the account that signed in meanwhile, and does not show it to them', async () => {
  show('/ai-artifacts/new?kind=html');
  type('aiArtifact.edit.title', 'Private');
  type('aiArtifact.edit.html', 'A wrote this');
  session.scope = 'session-b';
  click('aiArtifact.edit.save');

  await screen.findByText('aiArtifact.edit.refused');
  expect(aiArtifactService.create).not.toHaveBeenCalled();
  act(() => void window.dispatchEvent(new Event('focus')));
  expect((screen.getByLabelText('aiArtifact.edit.html') as HTMLTextAreaElement).value).toBe('');

  session.scope = 'session-a';
  act(() => void window.dispatchEvent(new Event('focus')));
  expect((screen.getByLabelText('aiArtifact.edit.html') as HTMLTextAreaElement).value).toBe('A wrote this');
  await screen.findByText('aiArtifact.edit.refused');
  click('aiArtifact.edit.cancel');
  click('aiArtifact.edit.discard');
});

it('shows the text of a document it cannot draw and keeps the page working', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const deep = '>'.repeat(150) + ' deep';
  vi.mocked(aiArtifactService.detail).mockResolvedValue({ ...briefing, content: { markdown: deep } });
  show('/ai-artifacts/' + id);

  await screen.findByText('aiArtifact.cannotDraw');
  expect(screen.getByText(deep)).toBeTruthy();
  await startEditing();
  await screen.findByText('aiArtifact.document.tooHeavy');
  type('aiArtifact.edit.markdown', 'Drawn again');
  click('aiArtifact.document.asPage');
  expect((await screen.findByRole('textbox', { name: 'aiArtifact.document.body' })).textContent).toBe('Drawn again');
  click('aiArtifact.slides.done');
  await screen.findByRole('button', { name: 'aiArtifact.edit.action' });
});

it('takes over a save that is still running after coming back, instead of making a second artifact', async () => {
  let finish: (made: unknown) => void = () => undefined;
  vi.mocked(aiArtifactService.create).mockReturnValue(new Promise(resolve => (finish = resolve)) as never);
  vi.mocked(aiArtifactService.detail).mockResolvedValue(briefing);
  show('/ai-artifacts/new?kind=html');
  type('aiArtifact.edit.title', 'Plan');
  type('aiArtifact.edit.html', 'First');
  click('aiArtifact.edit.save');
  await leaveAndReturn('go back to the new one');

  const save = (await screen.findByRole('button', { name: 'aiArtifact.edit.saving' })) as HTMLButtonElement;
  expect(save.disabled).toBe(true);
  expect((screen.getByLabelText('aiArtifact.edit.html') as HTMLElement).closest('fieldset')?.disabled).toBe(true);
  await act(async () => finish({ ...briefing, revision: 1 }));

  await screen.findByRole('heading', { name: 'Alpha briefing' });
  expect(aiArtifactService.create).toHaveBeenCalledTimes(1);
});

it('gives the text back when the save it took over fails', async () => {
  let fail: (error: unknown) => void = () => undefined;
  vi.mocked(aiArtifactService.detail).mockResolvedValue(typedPage);
  vi.mocked(aiArtifactService.update).mockReturnValue(new Promise<never>((_, reject) => (fail = reject)));
  show('/ai-artifacts/' + id);
  await startEditing();
  type('aiArtifact.edit.html', 'First');
  click('aiArtifact.edit.save');
  await leaveAndReturn();
  await screen.findByRole('button', { name: 'aiArtifact.edit.saving' });
  await act(async () => fail(refusal(500)));

  expect((await screen.findByRole('alert')).textContent).toBe('aiArtifact.edit.unconfirmed');
  const box = screen.getByLabelText('aiArtifact.edit.html') as HTMLTextAreaElement;
  expect(box.value).toBe('First');
  expect(box.closest('fieldset')?.disabled).toBe(false);
});

it('moves to the next page of rows with Enter', async () => {
  const labels = Array.from({ length: 51 }, (_, index) => `r${index + 1}`);
  vi.mocked(aiArtifactService.detail).mockResolvedValue({
    ...briefing,
    kind: 'chart',
    content: { chartType: 'bar', labels, series: [{ name: 'a', data: labels.map(() => 1) }] },
  } as never);
  show('/ai-artifacts/' + id);
  await startEditing();
  fireEvent.keyDown(screen.getByDisplayValue('r50'), { key: 'Enter' });
  expect(document.activeElement).toBe(screen.getByDisplayValue('r51'));
});

it('tells a recipient that the owner keeps what they are about to save over', async () => {
  vi.mocked(aiArtifactService.detail).mockResolvedValue({ ...typedPage, ownership: 'received', ownerName: 'owner' });
  vi.mocked(aiArtifactService.update).mockRejectedValueOnce(refusal(409));
  show('/ai-artifacts/' + id);
  await startEditing();
  type('aiArtifact.edit.html', 'Mine');
  click('aiArtifact.edit.save');

  await screen.findByText('aiArtifact.edit.conflictShared');
  expect(screen.queryByText('aiArtifact.edit.conflict')).toBeNull();
});

it('lets a recipient with edit rights edit and ask the AI, and shows who changed it last', async () => {
  vi.mocked(aiArtifactService.detail).mockResolvedValue({
    ...briefing,
    ownership: 'received',
    ownerName: 'owner',
    writer: { name: 'mate' },
    canShare: false,
    canDelete: false,
    publishedRevision: null,
    canEdit: true,
  });
  show('/ai-artifacts/' + id);
  await screen.findByRole('heading', { name: 'Alpha briefing' });

  expect(screen.getByRole('button', { name: 'aiArtifact.edit.action' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'aiArtifact.ai.open' })).toBeTruthy();
  expect(screen.getByText('aiArtifact.writtenBy')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'aiArtifact.versions.title' })).toBeTruthy();
  expect(screen.getByText('aiArtifact.versions.sinceShared')).toBeTruthy();
  expect(aiArtifactService.versions).toHaveBeenLastCalledWith(id, false, expect.anything());
  expect(screen.queryByRole('button', { name: 'aiArtifact.share.title' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'aiArtifact.delete.action' })).toBeNull();
});

it('takes the edit buttons away once an AI request is refused, and keeps the request in sight', async () => {
  const received = { ...briefing, ownership: 'received' as const, ownerName: 'owner', canShare: false, canDelete: false };
  vi.mocked(aiArtifactService.detail)
    .mockResolvedValueOnce({ ...received, canEdit: true })
    .mockResolvedValue({ ...received, canEdit: false });
  vi.mocked(aiArtifactService.editByAi).mockRejectedValue(refusal(404));
  show('/ai-artifacts/' + id);
  await openPanel('aiArtifact.ai.open');
  const request = await screen.findByRole('textbox', { name: 'aiArtifact.ai.editLabel' });
  fireEvent.change(request, { target: { value: 'Shorter' } });
  click('aiArtifact.ai.editSubmit');

  await screen.findByText('aiArtifact.ai.refused');
  await waitFor(() => expect(screen.queryByRole('button', { name: 'aiArtifact.edit.action' })).toBeNull());
  expect((request as HTMLTextAreaElement).isConnected).toBe(true);
  expect((request as HTMLTextAreaElement).value).toBe('Shorter');
});

it('shows the draft in place of the artifact, and brings the artifact back when nothing was saved', async () => {
  let refuse: (cause: unknown) => void = () => undefined;
  vi.mocked(aiArtifactService.detail).mockResolvedValue(briefing);
  vi.mocked(aiArtifactService.editByAi).mockImplementation((_id, _revision, _text, _signal, options) => {
    options?.onDraft?.({ kind: 'document', title: 'New title', text: 'being written' });
    return new Promise((_, reject) => (refuse = reject));
  });
  show('/ai-artifacts/' + id);
  await openPanel('aiArtifact.ai.open');
  const request = await screen.findByRole('textbox', { name: 'aiArtifact.ai.editLabel' });
  fireEvent.change(request, { target: { value: 'Shorter' } });
  click('aiArtifact.ai.editSubmit');

  expect(await screen.findByText('being written')).toBeInTheDocument();
  expect(screen.getByText('New title')).toBeInTheDocument();
  // Printing prints what is on the screen, which is not the artifact now.
  expect(screen.getByRole('button', { name: 'aiArtifact.export.title' })).toBeDisabled();

  refuse(refusal(400));
  await waitFor(() => expect(screen.queryByText('being written')).toBeNull());
  expect(screen.getByRole('button', { name: 'aiArtifact.export.title' })).toBeEnabled();
});

it('keeps its buttons around a design that cannot be read', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const reading = vi.spyOn(DOMParser.prototype, 'parseFromString').mockImplementation(() => {
    throw new TypeError('unreadable');
  });
  const html = '<section id="b1" data-name="B1" data-width="390" data-height="844"><h1>one</h1></section>';
  vi.mocked(aiArtifactService.detail).mockResolvedValue({ ...briefing, kind: 'design', content: { html } } as never);
  show('/ai-artifacts/' + id);
  expect(await screen.findByText('aiArtifact.cannotDraw')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'aiArtifact.edit.action' }));
  expect(screen.getByText('aiArtifact.cannotDraw')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'aiArtifact.ai.open' })).toBeInTheDocument();
  reading.mockRestore();
});

it('keeps the boards of a design on screen while the AI writes, and puts the finished one in its place', async () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn();
      disconnect = vi.fn();
    },
  );
  const part = (at: number, words: string) =>
    `<section id="b${at}" data-name="B${at}" data-width="390" data-height="844"><h1>${words}</h1></section>`;
  vi.mocked(aiArtifactService.detail).mockResolvedValue({
    ...briefing,
    kind: 'design',
    content: { html: [part(1, 'one'), part(2, 'two'), part(3, 'three')].join('\n') },
  } as never);
  let write: (text: string) => void = () => undefined;
  let refuse: (cause: unknown) => void = () => undefined;
  vi.mocked(aiArtifactService.editByAi).mockImplementation((_id, _revision, _text, _signal, options) => {
    write = text => options?.onDraft?.({ kind: 'design', title: 'New title', text });
    return new Promise((_, reject) => (refuse = reject));
  });
  const frames = () => Array.from(document.querySelectorAll('iframe'));
  const drawn = () => frames().map(frame => frame.contentDocument?.querySelector('h1')?.textContent);
  show('/ai-artifacts/' + id);
  await openPanel('aiArtifact.ai.open');
  const request = await screen.findByRole('textbox', { name: 'aiArtifact.ai.editLabel' });
  fireEvent.change(request, { target: { value: 'Shorter' } });
  click('aiArtifact.ai.editSubmit');
  await waitFor(() => expect(aiArtifactService.editByAi).toHaveBeenCalled());

  act(() => write('<section id="b2" data-name="B2"'));
  expect(await screen.findByText('aiArtifact.ai.draftHint')).toBeInTheDocument();
  // jsdom does not write the page into a frame, and may empty the frame once after that was done by hand.
  await waitFor(() => {
    if (!drawn()[0])
      act(() =>
        frames().forEach(frame => {
          const page = frame.contentDocument as Document;
          page.open();
          page.write(frame.srcdoc);
          page.close();
          fireEvent.load(frame);
        }),
      );
    expect(drawn()).toEqual(['one', 'two', 'three']);
  });
  act(() => write(part(2, 'new')));
  await waitFor(() => expect(drawn()).toEqual(['one', 'new', 'three']));

  act(() => refuse(refusal(400)));
  await waitFor(() => expect(drawn()).toEqual(['one', 'two', 'three']));
  expect(screen.queryByText('aiArtifact.ai.draftHint')).toBeNull();
  vi.unstubAllGlobals();
});

it.each([
  ['a page is written again', { kind: 'html' as const, title: 'New title', text: '<p>being written</p>' }],
  ['only parts of a document change', { kind: 'document' as const, title: 'New title', text: '' }],
])('leaves the artifact on screen while %s', async (_, draft) => {
  vi.mocked(aiArtifactService.detail).mockResolvedValue(briefing);
  vi.mocked(aiArtifactService.editByAi).mockImplementation((_id, _revision, _text, _signal, options) => {
    options?.onDraft?.(draft);
    return new Promise(() => undefined);
  });
  show('/ai-artifacts/' + id);
  await openPanel('aiArtifact.ai.open');
  const request = await screen.findByRole('textbox', { name: 'aiArtifact.ai.editLabel' });
  fireEvent.change(request, { target: { value: 'Shorter' } });
  click('aiArtifact.ai.editSubmit');

  expect(await screen.findByText('aiArtifact.ai.running')).toBeInTheDocument();
  expect(screen.queryByText('New title')).toBeNull();
  expect(screen.queryByText('<p>being written</p>')).toBeNull();
  expect(screen.getByRole('button', { name: 'aiArtifact.export.title' })).toBeEnabled();
});

const mark = (node: Node | null) => {
  const selection = document.getSelection() as Selection;
  selection.removeAllRanges();
  if (node) selection.selectAllChildren(node);
  document.dispatchEvent(new Event('selectionchange'));
};

it('offers a marked part to the AI, and only the press of the person takes it into the request', async () => {
  vi.mocked(aiArtifactService.detail).mockResolvedValue({ ...briefing, content: { markdown: 'First\n\nSecond\n\nThird' } });
  show('/ai-artifacts/' + id);
  mark(await screen.findByText('Second'));
  const offer = await screen.findByRole('button', { name: 'aiArtifact.ai.selectedAsk' });
  expect(screen.queryByText('aiArtifact.ai.selected')).toBeNull();
  // A press must not take the mark away before the click.
  expect(fireEvent.mouseDown(offer)).toBe(false);
  fireEvent.click(offer);
  expect(await screen.findByText('aiArtifact.ai.selected')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'aiArtifact.ai.selectedAsk' })).toBeNull();

  vi.mocked(aiArtifactService.editByAi).mockRejectedValue(refusal(400));
  fireEvent.change(screen.getByRole('textbox', { name: 'aiArtifact.ai.editLabel' }), { target: { value: 'Shorter' } });
  click('aiArtifact.ai.editSubmit');
  await waitFor(() => expect(aiArtifactService.editByAi).toHaveBeenCalled());
  const selected = vi.mocked(aiArtifactService.editByAi).mock.calls[0][4]?.selected;
  expect(selected?.text).toBe('Second');
  expect(selected?.before).toContain('First');
  expect(selected?.after).toContain('Third');
});

it('sends no part of an earlier version, and asks to mark it again', async () => {
  vi.mocked(aiArtifactService.detail)
    .mockResolvedValueOnce(briefing)
    .mockResolvedValue({ ...briefing, revision: briefing.revision + 1, content: { markdown: 'Newer body' } });
  show('/ai-artifacts/' + id);
  mark(await screen.findByText('Readable body'));
  fireEvent.click(await screen.findByRole('button', { name: 'aiArtifact.ai.selectedAsk' }));
  const request = await screen.findByRole('textbox', { name: 'aiArtifact.ai.editLabel' });
  fireEvent.change(request, { target: { value: 'Shorter' } });
  vi.mocked(aiArtifactService.editByAi).mockRejectedValue(refusal(409));
  click('aiArtifact.ai.editSubmit');
  expect(await screen.findByText('aiArtifact.ai.selectedOutdated')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'aiArtifact.ai.editSubmit' })).toBeDisabled();

  mark(await screen.findByText('Newer body'));
  fireEvent.click(await screen.findByRole('button', { name: 'aiArtifact.ai.selectedAsk' }));
  expect(screen.queryByText('aiArtifact.ai.selectedOutdated')).toBeNull();
  click('aiArtifact.ai.editSubmit');
  await waitFor(() => expect(aiArtifactService.editByAi).toHaveBeenCalledTimes(2));
  const [, revision, , , options] = vi.mocked(aiArtifactService.editByAi).mock.calls[1];
  expect([revision, options?.selected?.text]).toEqual([briefing.revision + 1, 'Newer body']);
});

it('makes no offer while the AI works, during an edit by hand, or after a look at an earlier version', async () => {
  const offer = () => screen.queryByRole('button', { name: 'aiArtifact.ai.selectedAsk' });
  const again = async () => {
    mark(await screen.findByText('Readable body'));
    await screen.findByRole('button', { name: 'aiArtifact.ai.selectedAsk' });
  };
  vi.mocked(aiArtifactService.detail).mockResolvedValue(briefing);
  vi.mocked(aiArtifactService.versions).mockResolvedValue({
    items: [
      { revision: 2, title: 'Alpha briefing', createdAt: '2026-11-22T00:00:00.000Z' },
      { revision: 1, title: 'Older', createdAt: '2026-11-21T00:00:00.000Z' },
    ] as never,
    limit: 100,
  });
  vi.mocked(aiArtifactService.version).mockResolvedValue({
    revision: 1,
    title: 'Older',
    kind: 'document',
    content: { markdown: 'Older body' },
    createdAt: '2026-11-21T00:00:00.000Z',
  } as never);
  show('/ai-artifacts/' + id);
  await again();
  await openPanel('aiArtifact.versions.title');
  const section = await screen.findByRole('region', { name: 'aiArtifact.versions.title' });
  fireEvent.click(
    (await within(section).findAllByRole('button', { name: /Older|aiArtifact.versions.(open|view)/ })).slice(-1)[0],
  );
  await screen.findByText('Older body');
  expect(offer()).toBeNull();
  click('aiArtifact.versions.latest');
  await screen.findByText('Readable body');
  expect(offer()).toBeNull();

  await again();
  vi.mocked(aiArtifactService.editByAi).mockReturnValue(new Promise(() => undefined));
  await openPanel('aiArtifact.ai.open');
  fireEvent.change(await screen.findByRole('textbox', { name: 'aiArtifact.ai.editLabel' }), { target: { value: 'x' } });
  click('aiArtifact.ai.editSubmit');
  await waitFor(() => expect(offer()).toBeNull());
  cleanup();

  show('/ai-artifacts/' + id);
  await again();
  await startEditing();
  expect(offer()).toBeNull();
});

it('takes the offer away with the mark, and makes none to someone who may only look', async () => {
  vi.mocked(aiArtifactService.detail).mockResolvedValue(briefing);
  show('/ai-artifacts/' + id);
  mark(await screen.findByText('Readable body'));
  await screen.findByRole('button', { name: 'aiArtifact.ai.selectedAsk' });
  mark(null);
  await waitFor(() => expect(screen.queryByRole('button', { name: 'aiArtifact.ai.selectedAsk' })).toBeNull());
  cleanup();

  vi.mocked(aiArtifactService.detail).mockResolvedValue({ ...briefing, canEdit: false });
  show('/ai-artifacts/' + id);
  mark(await screen.findByText('Readable body'));
  await act(() => new Promise(resolve => setTimeout(resolve, 400)));
  expect(screen.queryByRole('button', { name: 'aiArtifact.ai.selectedAsk' })).toBeNull();
});

it('hears of a mark in a web page only from its own frame, and only in the known shape', async () => {
  vi.mocked(aiArtifactService.detail).mockResolvedValue({ ...briefing, kind: 'html', content: { html: '<p>x</p>' } });
  const { container } = show('/ai-artifacts/' + id);
  await screen.findByRole('heading', { name: 'Alpha briefing' });
  const frame = container.querySelector('iframe') as HTMLIFrameElement;
  const hear = (data: unknown, source: Window | null) =>
    act(() => void window.dispatchEvent(new MessageEvent('message', { data, source })));
  const selected = { text: 'Second', before: '', after: '' };
  hear({ selected }, window);
  hear({ selected: { text: 7 } }, frame.contentWindow);
  expect(screen.queryByRole('button', { name: 'aiArtifact.ai.selectedAsk' })).toBeNull();
  hear({ selected }, frame.contentWindow);
  expect(await screen.findByRole('button', { name: 'aiArtifact.ai.selectedAsk' })).toBeInTheDocument();
  hear({ selected: null }, frame.contentWindow);
  expect(screen.queryByRole('button', { name: 'aiArtifact.ai.selectedAsk' })).toBeNull();
});

const openExports = async () =>
  fireEvent.keyDown(await screen.findByRole('button', { name: 'aiArtifact.export.title' }), { key: 'Enter' });
const exportsOffered = () => screen.getAllByRole('menuitem').map(item => item.textContent);

it('downloads a sheet as an Excel file named after it, also for someone who may only look', async () => {
  const saved: { name: string; type: string }[] = [];
  let blob: Blob | undefined;
  const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockImplementation(value => {
    blob = value as Blob;
    return 'blob:x';
  });
  const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
  const press = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    saved.push({ name: this.download, type: blob?.type ?? '' });
  });
  vi.mocked(aiArtifactService.detail).mockResolvedValue({
    ...briefing,
    kind: 'sheet',
    title: 'Sales',
    content: { columns: ['Region'], rows: [['Seoul']] },
    ownership: 'received',
    canEdit: false,
  });
  show('/ai-artifacts/' + id);
  await openExports();
  expect(exportsOffered()).toEqual(['aiArtifact.export.excel', 'aiArtifact.export.pdf']);
  fireEvent.click(screen.getByRole('menuitem', { name: 'aiArtifact.export.excel' }));

  await waitFor(() =>
    expect(saved).toEqual([
      { name: 'Sales.xlsx', type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
    ]),
  );
  [createObjectURL, revokeObjectURL, press].forEach(spy => spy.mockRestore());
});

it('downloads a document as a Word file named after it', async () => {
  const saved: { name: string; type: string }[] = [];
  let blob: Blob | undefined;
  const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockImplementation(value => {
    blob = value as Blob;
    return 'blob:x';
  });
  const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
  const press = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    saved.push({ name: this.download, type: blob?.type ?? '' });
  });
  vi.mocked(aiArtifactService.detail).mockResolvedValue(briefing);
  show('/ai-artifacts/' + id);
  await openExports();
  fireEvent.click(screen.getByRole('menuitem', { name: 'aiArtifact.export.word' }));

  await waitFor(() =>
    expect(saved).toEqual([
      { name: 'Alpha briefing.docx', type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
    ]),
  );
  [createObjectURL, revokeObjectURL, press].forEach(spy => spy.mockRestore());
});

it('offers Word, PowerPoint and PDF for a document, and prints it with its title', async () => {
  const print = vi.spyOn(window, 'print').mockImplementation(() => undefined);
  vi.mocked(aiArtifactService.detail).mockResolvedValue(briefing);
  const { container } = show('/ai-artifacts/' + id);
  await openExports();
  expect(exportsOffered()).toEqual(['aiArtifact.export.word', 'aiArtifact.export.pptx', 'aiArtifact.export.pdf']);
  fireEvent.click(screen.getByRole('menuitem', { name: 'aiArtifact.export.pdf' }));

  await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
  expect(container.querySelector('[data-print-area]')?.textContent).toContain('Alpha briefing');
  print.mockRestore();
});

it('offers no file for a web page', async () => {
  vi.mocked(aiArtifactService.detail).mockResolvedValue({ ...briefing, kind: 'html', content: { html: '<p>x</p>' } });
  show('/ai-artifacts/' + id);
  await screen.findByRole('heading', { name: 'Alpha briefing' });
  expect(screen.queryByRole('button', { name: 'aiArtifact.export.title' })).toBeNull();
});

it('changes a person between view and edit in place', async () => {
  vi.mocked(aiArtifactService.detail).mockResolvedValue(briefing);
  vi.mocked(aiArtifactService.shares)
    .mockResolvedValueOnce({ items: [mate], link: null })
    .mockResolvedValue({ items: [{ ...mate, permission: 'edit' as const }], link: null });
  show('/ai-artifacts/' + id);
  await openPanel('aiArtifact.share.title');
  const panel = await screen.findByRole('region', { name: 'aiArtifact.share.title' });

  fireEvent.change(await within(panel).findByRole('combobox', { name: 'mate aiArtifact.share.grant' }), {
    target: { value: 'edit' },
  });
  await waitFor(() => expect(aiArtifactService.changePermission).toHaveBeenCalledWith(id, 5, 'edit'));
  expect(await within(panel).findByRole('combobox', { name: 'mate aiArtifact.share.grant' })).toBeTruthy();
});

it('says which version the link shows, publishes the one on the screen, and then says nothing', async () => {
  vi.mocked(aiArtifactService.detail)
    .mockResolvedValueOnce({ ...briefing, revision: 3, publishedRevision: 2 })
    .mockResolvedValue({ ...briefing, revision: 3, publishedRevision: 3 });
  vi.mocked(aiArtifactService.shares)
    .mockResolvedValueOnce({ items: [], link: link('active', null, 2) })
    .mockResolvedValue({ items: [], link: link('active', null, 3) });
  vi.mocked(aiArtifactService.publishLink).mockResolvedValue(undefined);
  show('/ai-artifacts/' + id);
  expect(await screen.findByText('aiArtifact.link.shows')).toBeTruthy();
  const panel = await openShares();
  expect(await within(panel).findByText('aiArtifact.link.outdated')).toBeTruthy();

  click('aiArtifact.link.publish');
  await waitFor(() => expect(aiArtifactService.publishLink).toHaveBeenCalledWith(id, 3));
  await waitFor(() => expect(screen.queryByText('aiArtifact.link.outdated')).toBeNull());
  await waitFor(() => expect(screen.queryByText('aiArtifact.link.shows')).toBeNull());
  expect(screen.queryByRole('button', { name: 'aiArtifact.link.publish' })).toBeNull();
});

it('goes back to the latest version when sharing opens, because that is what publishing sends', async () => {
  vi.mocked(aiArtifactService.detail).mockResolvedValue({ ...briefing, revision: 3, publishedRevision: 2 });
  vi.mocked(aiArtifactService.versions).mockResolvedValue(history);
  vi.mocked(aiArtifactService.version).mockResolvedValue(firstDraft);
  vi.mocked(aiArtifactService.shares).mockResolvedValue({ items: [], link: link('active', null, 2) });
  show('/ai-artifacts/' + id);
  await openFirstDraft();
  expect(await screen.findByText('Old body')).toBeTruthy();

  await openShares();
  expect(await screen.findByText('Readable body')).toBeTruthy();
  expect(screen.queryByText('Old body')).toBeNull();
});

it.each(['before', 'after'])('publishes nothing while an AI draft covers the page, sharing opened %s it', async when => {
  let draft: () => void = () => undefined;
  let refuse: (cause: unknown) => void = () => undefined;
  vi.mocked(aiArtifactService.detail).mockResolvedValue({ ...briefing, revision: 3, publishedRevision: 2 });
  vi.mocked(aiArtifactService.shares).mockResolvedValue({ items: [], link: link('active', null, 2) });
  vi.mocked(aiArtifactService.editByAi).mockImplementation((_id, _revision, _text, _signal, options) => {
    draft = () => options?.onDraft?.({ kind: 'document', title: 'New title', text: 'being written' });
    return new Promise((_, reject) => (refuse = reject));
  });
  show('/ai-artifacts/' + id);
  await openPanel('aiArtifact.ai.open');
  fireEvent.change(await screen.findByRole('textbox', { name: 'aiArtifact.ai.editLabel' }), {
    target: { value: 'Shorter' },
  });
  click('aiArtifact.ai.editSubmit');
  await waitFor(() => expect(aiArtifactService.editByAi).toHaveBeenCalled());
  if (when === 'before') await openShares();
  act(() => draft());
  if (when === 'after') await openShares();

  await screen.findByText('being written');
  expect(await screen.findByRole('button', { name: 'aiArtifact.link.publish' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'aiArtifact.link.replace' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'aiArtifact.link.revoke' })).toBeEnabled();

  act(() => refuse(refusal(400)));
  await waitFor(() => expect(screen.getByRole('button', { name: 'aiArtifact.link.publish' })).toBeEnabled());
});

it('asks to look again when somebody saved meanwhile, and then publishes what is on the screen', async () => {
  vi.mocked(aiArtifactService.detail)
    .mockResolvedValueOnce({ ...briefing, revision: 3, publishedRevision: 2 })
    .mockResolvedValue({ ...briefing, revision: 4, publishedRevision: 2 });
  vi.mocked(aiArtifactService.shares).mockResolvedValue({ items: [], link: link('active', null, 2) });
  vi.mocked(aiArtifactService.publishLink)
    .mockRejectedValueOnce({ response: { status: 409, data: {} } })
    .mockResolvedValue(undefined);
  show('/ai-artifacts/' + id);
  await openShares();
  fireEvent.click(await screen.findByRole('button', { name: 'aiArtifact.link.publish' }));
  expect((await screen.findByRole('alert')).textContent).toBe('aiArtifact.link.changed');

  await screen.findByText(/aiArtifact\.revision 4/);
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'aiArtifact.link.publish' })).toHaveProperty('disabled', false),
  );
  click('aiArtifact.link.publish');
  await waitFor(() => expect(aiArtifactService.publishLink).toHaveBeenLastCalledWith(id, 4));
});

it('offers no publishing on a link that does not open, or without the grade for it', async () => {
  vi.mocked(aiArtifactService.detail).mockResolvedValue({ ...briefing, revision: 3 });
  vi.mocked(aiArtifactService.shares).mockResolvedValue({ items: [], link: link('expired', null, 2) });
  const { unmount } = show('/ai-artifacts/' + id);
  await openShares();
  await screen.findByText('aiArtifact.link.expired');
  expect(screen.queryByRole('button', { name: 'aiArtifact.link.publish' })).toBeNull();
  // The link that would replace it shows another version than the old one did.
  expect(screen.getByText(/aiArtifact\.link\.publishes/)).toBeTruthy();
  unmount();

  vi.mocked(aiArtifactService.detail).mockResolvedValue({ ...briefing, revision: 3, canShare: false });
  vi.mocked(aiArtifactService.shares).mockResolvedValue({ items: [], link: link('active', null, 2) });
  show('/ai-artifacts/' + id);
  await openShares();
  await screen.findByText('aiArtifact.link.outdated');
  expect(screen.queryByRole('button', { name: 'aiArtifact.link.publish' })).toBeNull();
});

it('opens unsaved text after the edit right was taken away, and says so when saving', async () => {
  keepDraft(draftKey('session-a', id), {
    title: 'Alpha briefing',
    draft: { kind: 'html', text: 'Half written' },
    start: { title: 'Alpha briefing', draft: { kind: 'html', text: 'Readable body' } },
    base: 2,
  });
  vi.mocked(aiArtifactService.detail).mockResolvedValue({ ...typedPage, canDelete: false, canEdit: false });
  vi.mocked(aiArtifactService.update).mockRejectedValue({ response: { status: 404, data: {} } });
  show('/ai-artifacts/' + id);

  const box = (await screen.findByLabelText('aiArtifact.edit.html')) as HTMLTextAreaElement;
  expect(box.value).toBe('Half written');
  click('aiArtifact.edit.save');
  expect(await screen.findByText('aiArtifact.edit.refused')).toBeTruthy();
  expect(box.value).toBe('Half written');
});

it('shows who saved each earlier revision, and nobody for the owner’s own', async () => {
  vi.mocked(aiArtifactService.detail).mockResolvedValue(briefing);
  vi.mocked(aiArtifactService.versions).mockResolvedValue({
    items: [
      { revision: 2, title: 'Alpha briefing', savedAt: '2026-11-22T00:00:00.000Z', writer: { name: 'mate' } },
      { revision: 1, title: 'Alpha briefing', savedAt: '2026-11-21T00:00:00.000Z', writer: null },
    ],
    limit: 100,
  });
  show('/ai-artifacts/' + id);
  await screen.findByRole('heading', { name: 'Alpha briefing' });
  await openPanel('aiArtifact.versions.title');

  expect(await screen.findAllByText(/aiArtifact\.versions\.writtenBy/)).toHaveLength(1);
});

it('puts a picture where the caret is, shows it, and saves it with the text', async () => {
  const image = { id: '0123456789abcdef', name: '로고.png', url: 'data:image/webp;base64,AAAA' };
  let read: (value: unknown) => void = () => undefined;
  readImage.mockReturnValue(new Promise(resolve => (read = resolve)));
  vi.mocked(aiArtifactService.detail).mockResolvedValue({
    ...briefing,
    kind: 'html',
    content: { html: '<p>a</p><p>b</p>' },
  });
  vi.mocked(aiArtifactService.update).mockRejectedValueOnce({
    response: { status: 400, data: { data: { error: 'AI_ARTIFACT_IMAGES_FULL' } } },
  });
  show('/ai-artifacts/' + id);
  await startEditing();
  (screen.getByLabelText('aiArtifact.edit.html') as HTMLTextAreaElement).setSelectionRange(8, 8);
  fireEvent.change(document.querySelector('input[type="file"]') as HTMLInputElement, {
    target: { files: [new File(['x'], '로고.png')] },
  });

  // Neither a save nor typing gets ahead of a picture that is still being read.
  expect(screen.getByRole('button', { name: 'aiArtifact.edit.save' })).toBeDisabled();
  expect(screen.getByLabelText('aiArtifact.edit.html')).toHaveAttribute('readonly');
  read(image);
  await waitFor(() => expect(givenToFrame()).toContain(`<p>a</p><img src="${image.url}" alt="로고"`));
  const area = screen.getByLabelText('aiArtifact.edit.html') as HTMLTextAreaElement;
  expect(area.value.slice(area.selectionStart)).toBe('<p>b</p>');
  click('aiArtifact.edit.save');
  await waitFor(() => expect(aiArtifactService.update).toHaveBeenCalled());
  const [, , , content, images] = vi.mocked(aiArtifactService.update).mock.lastCall ?? [];
  expect(content?.html).toMatch(/^<p>a<\/p><img src="vm-image:0123456789abcdef" alt="로고"[^>]*><p>b<\/p>$/);
  expect(images).toEqual([image]);
  expect(await screen.findByText('aiArtifact.edit.imagesFull')).toBeInTheDocument();
});

const received = {
  id,
  kind: 'document' as const,
  title: 'Report',
  revision: 1,
  updatedAt: '2026-12-30T00:00:00.000Z',
  content: { markdown: 'Body' },
  images: {},
  ownership: 'received' as const,
  ownerName: 'minji',
  canShare: false,
  canDelete: false,
  canCopy: true,
  copiedFrom: null,
  publishedRevision: null,
  canEdit: false,
  writer: null,
};
const mineNow = {
  ...received,
  id: otherId,
  title: 'Report copy',
  ownership: 'owned' as const,
  canShare: true,
  copiedFrom: { title: 'Report', ownerName: 'minji' },
};

it('copies a received artifact and opens the copy, which says where it came from', async () => {
  vi.mocked(aiArtifactService.detail).mockImplementation(async asked => (asked === id ? received : mineNow));
  vi.mocked(aiArtifactService.copy).mockResolvedValue(mineNow);
  window.scrollTo = vi.fn() as never;
  show('/ai-artifacts/' + id);
  fireEvent.click(await screen.findByRole('button', { name: 'aiArtifact.copy.action' }));

  await screen.findByRole('heading', { name: 'Report copy' });
  expect(aiArtifactService.copy).toHaveBeenCalledWith(id);
  expect(screen.getByText('aiArtifact.copy.from')).toBeTruthy();
});

it('offers no copy when the owner turned it off, and says why when it was turned off meanwhile', async () => {
  vi.mocked(aiArtifactService.detail).mockResolvedValue({ ...received, canCopy: false });
  const first = show('/ai-artifacts/' + id);
  await screen.findByRole('heading', { name: 'Report' });
  expect(screen.queryByRole('button', { name: 'aiArtifact.copy.action' })).toBeNull();
  first.unmount();

  vi.mocked(aiArtifactService.detail).mockResolvedValue(received);
  vi.mocked(aiArtifactService.copy).mockRejectedValueOnce({ response: { status: 403, data: null } });
  show('/ai-artifacts/' + id);
  fireEvent.click(await screen.findByRole('button', { name: 'aiArtifact.copy.action' }));
  expect((await screen.findByRole('alert')).textContent).toContain('aiArtifact.copy.refused');

  vi.mocked(aiArtifactService.copy).mockRejectedValueOnce(new Error('timeout'));
  fireEvent.click(screen.getByRole('button', { name: 'aiArtifact.copy.action' }));
  await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('aiArtifact.copy.unconfirmed'));

  // A proxy gave up waiting, but the server may have finished.
  vi.mocked(aiArtifactService.copy).mockRejectedValueOnce({ response: { status: 409, data: null } });
  fireEvent.click(screen.getByRole('button', { name: 'aiArtifact.copy.action' }));
  await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('aiArtifact.copy.failed'));
  vi.mocked(aiArtifactService.copy).mockRejectedValueOnce({ response: { status: 504, data: null } });
  fireEvent.click(screen.getByRole('button', { name: 'aiArtifact.copy.action' }));
  await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('aiArtifact.copy.unconfirmed'));
});

it('lets the owner turn copying off, and without a sharing grade only off', async () => {
  vi.mocked(aiArtifactService.detail).mockResolvedValue({ ...mineNow, id, canShare: false });
  show('/ai-artifacts/' + id);
  fireEvent.click(await screen.findByRole('button', { name: 'aiArtifact.share.title' }));
  const allow = await screen.findByRole('switch', { name: 'aiArtifact.copy.allow' });
  expect(allow.getAttribute('aria-checked')).toBe('true');

  vi.mocked(aiArtifactService.shares).mockResolvedValue({ copyable: false, items: [], link: null });
  fireEvent.click(allow);
  await waitFor(() => expect(allow.getAttribute('aria-checked')).toBe('false'));
  expect(aiArtifactService.setCopyable).toHaveBeenCalledWith(id, false);
  expect((allow as HTMLButtonElement).disabled).toBe(true);
});

it('holds copying back while the AI changes the page, since leaving would cancel that request', async () => {
  let refuse: (cause: unknown) => void = () => undefined;
  vi.mocked(aiArtifactService.detail).mockResolvedValue({ ...mineNow, canEdit: true });
  vi.mocked(aiArtifactService.editByAi).mockImplementation(() => new Promise((_, reject) => (refuse = reject)));
  show('/ai-artifacts/' + otherId);
  await openPanel('aiArtifact.ai.open');
  const request = await screen.findByRole('textbox', { name: 'aiArtifact.ai.editLabel' });
  fireEvent.change(request, { target: { value: 'Shorter' } });
  expect(screen.getByRole('button', { name: 'aiArtifact.copy.action' })).toBeEnabled();
  click('aiArtifact.ai.editSubmit');
  await waitFor(() => expect(screen.getByRole('button', { name: 'aiArtifact.copy.action' })).toBeDisabled());

  refuse(refusal(400));
  await waitFor(() => expect(screen.getByRole('button', { name: 'aiArtifact.copy.action' })).toBeEnabled());
});

it('stays with an AI request that was started while the copy was being made, and says the copy is there', async () => {
  let finish: (made: typeof mineNow) => void = () => undefined;
  vi.mocked(aiArtifactService.detail).mockResolvedValue({ ...mineNow, canEdit: true });
  vi.mocked(aiArtifactService.copy).mockImplementation(() => new Promise(resolve => (finish = resolve)));
  vi.mocked(aiArtifactService.editByAi).mockImplementation(() => new Promise(() => undefined));
  show('/ai-artifacts/' + otherId);
  await openPanel('aiArtifact.ai.open');
  click('aiArtifact.copy.action');
  fireEvent.change(await screen.findByRole('textbox', { name: 'aiArtifact.ai.editLabel' }), {
    target: { value: 'Shorter' },
  });
  click('aiArtifact.ai.editSubmit');
  await waitFor(() => expect(aiArtifactService.editByAi).toHaveBeenCalled());
  vi.mocked(aiArtifactService.detail).mockClear();
  await act(async () => finish({ ...mineNow, id }));
  expect(screen.getByText(/aiArtifact\.copy\.made/)).toBeTruthy();
  expect(aiArtifactService.detail).not.toHaveBeenCalled();
});

it('does not pull someone who went on elsewhere back to the finished copy', async () => {
  let finish: (made: typeof mineNow) => void = () => undefined;
  vi.mocked(aiArtifactService.detail).mockResolvedValue(received);
  vi.mocked(aiArtifactService.copy).mockImplementation(() => new Promise(resolve => (finish = resolve)));
  show('/ai-artifacts/' + id);
  fireEvent.click(await screen.findByRole('button', { name: 'aiArtifact.copy.action' }));
  fireEvent.click(screen.getByRole('link', { name: 'go elsewhere' }));
  vi.mocked(aiArtifactService.detail).mockClear();
  await act(async () => finish(mineNow));
  expect(aiArtifactService.detail).not.toHaveBeenCalled();
});

it('opens new slides in the editor, and comes back to what was saved on the way out', async () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn();
      disconnect = vi.fn();
    },
  );
  const first = {
    id,
    kind: 'slides' as const,
    title: 'Deck',
    revision: 1,
    updatedAt: '2026-11-22T00:00:00.000Z',
    content: { html: '<section id="s1"><h1>First</h1></section>' },
    images: {},
    ownership: 'owned' as const,
    ownerName: 'owner',
    canShare: false,
    canDelete: true,
    publishedRevision: null,
    canEdit: true,
    writer: null,
  };
  vi.mocked(aiArtifactService.create).mockResolvedValue(first as any);
  vi.mocked(aiArtifactService.detail).mockResolvedValueOnce(first as any);
  vi.mocked(aiArtifactService.update).mockResolvedValue(2);
  show('/ai-artifacts/new');
  fireEvent.click(await screen.findByRole('button', { name: /aiArtifact.new.slides/ }));
  const title = await screen.findByLabelText('aiArtifact.edit.title');
  fireEvent.change(title, { target: { value: 'Renamed deck' } });
  // The list is read again while the server is slow: what is on screen comes from the save.
  vi.mocked(aiArtifactService.detail).mockReturnValue(new Promise(() => undefined));
  fireEvent.click(screen.getByText('go elsewhere'));
  await screen.findByText('another screen');
  await waitFor(() => expect(aiArtifactService.update).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByText('browser back'));
  await screen.findByRole('heading', { name: 'Renamed deck' });
  expect(screen.queryByLabelText('aiArtifact.edit.title')).toBeNull();
  vi.unstubAllGlobals();
});

it('makes a design at once, and shows its board while editing and after', async () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn();
      disconnect = vi.fn();
    },
  );
  let made: any;
  vi.mocked(aiArtifactService.create).mockImplementation(async (kind, title, content) => {
    made = { ...briefing, kind, title, content, revision: 1 };
    return made;
  });
  vi.mocked(aiArtifactService.detail).mockImplementation(async () => made);
  show('/ai-artifacts/new');
  fireEvent.click(await screen.findByRole('button', { name: /aiArtifact.new.design/ }));
  fireEvent.click(await screen.findByRole('button', { name: 'aiArtifact.design.edit.done' }));
  await screen.findByRole('button', { name: 'aiArtifact.edit.action' });
  expect(screen.getByRole('button', { name: /1080 × 1350/ })).toBeTruthy();
  expect(made).toMatchObject({ kind: 'design', title: 'aiArtifact.design.untitled' });
  vi.unstubAllGlobals();
});

it('makes a sheet at once and opens it for typing', async () => {
  const made = { ...briefing, kind: 'sheet', revision: 1, content: { columns: ['a'], rows: [[null]] } } as any;
  vi.mocked(aiArtifactService.create).mockResolvedValue(made);
  vi.mocked(aiArtifactService.detail).mockResolvedValue(made);
  show('/ai-artifacts/new');
  fireEvent.click(await screen.findByRole('button', { name: /aiArtifact.new.sheet/ }));
  expect(await screen.findByRole('grid')).toBeTruthy();
  const [kind, , content] = vi.mocked(aiArtifactService.create).mock.calls[0] as any;
  expect([kind, content.columns.length, content.rows.length]).toEqual(['sheet', 4, 10]);
});

const failingPage = {
  id,
  kind: 'html' as const,
  title: 'Votes',
  revision: 3,
  updatedAt: '2026-12-31T00:00:00.000Z',
  content: { html: '<p>x</p>' },
  ownership: 'owned' as const,
  ownerName: 'owner',
  canShare: false,
  canDelete: false,
  publishedRevision: null,
  canEdit: true,
  writer: null,
};
const pageFails = async () => {
  const { contentWindow } = (await screen.findByTitle('artifact')) as HTMLIFrameElement;
  const failed = { kind: 'TypeError', line: 4, message: 'secret 311' };
  act(() => void window.dispatchEvent(new MessageEvent('message', { data: { failed }, source: contentWindow })));
};

it('lets a reader tell the owner about a page that failed, in a comment they send themselves', async () => {
  vi.mocked(aiArtifactService.detail).mockResolvedValue({ ...failingPage, ownership: 'received', canEdit: false });
  show('/ai-artifacts/' + id);
  await pageFails();
  expect(aiArtifactService.reportFailure).toHaveBeenCalledWith(id, 3);
  expect(screen.queryByRole('button', { name: 'aiArtifact.ai.fix' })).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: 'aiArtifact.tellOwner' }));
  const field = await screen.findByRole('textbox', { name: 'aiArtifact.comments.new' });
  await waitFor(() => expect(field).toHaveValue('aiArtifact.tellOwnerText'));
  expect(artifactCommentApi.createThread).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'aiArtifact.comments.send' }));
  await waitFor(() =>
    expect(artifactCommentApi.createThread).toHaveBeenCalledWith(
      id,
      expect.objectContaining({ revision: 3, body: 'aiArtifact.tellOwnerText' }),
    ),
  );
});

it('records the failure for someone who may edit, and offers them the repair', async () => {
  vi.mocked(aiArtifactService.detail).mockResolvedValue({ ...failingPage, ownership: 'received' });
  show('/ai-artifacts/' + id);
  await pageFails();
  expect(aiArtifactService.reportFailure).toHaveBeenCalledWith(id, 3);
  expect(screen.getByRole('button', { name: 'aiArtifact.ai.fix' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'aiArtifact.tellOwner' })).toBeNull();
});

it('tells the owner that the page failed for a colleague, and records nothing of their own', async () => {
  vi.mocked(aiArtifactService.detail).mockResolvedValue({ ...failingPage, failedForOthers: true });
  show('/ai-artifacts/' + id);
  expect(await screen.findByText('aiArtifact.pageFailedForOthers')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'aiArtifact.ai.fix' })).toBeTruthy();
  await pageFails();
  expect(screen.getByText('aiArtifact.pageFailed')).toBeTruthy();
  expect(screen.queryByText('aiArtifact.pageFailedForOthers')).toBeNull();
  expect(aiArtifactService.reportFailure).not.toHaveBeenCalled();
});

it('asks for the repair of the whole page, not of a part marked before', async () => {
  vi.mocked(aiArtifactService.detail).mockResolvedValue(failingPage);
  vi.mocked(aiArtifactService.editByAi).mockRejectedValue(refusal(409));
  show('/ai-artifacts/' + id);
  const { contentWindow } = (await screen.findByTitle('artifact')) as HTMLIFrameElement;
  const selected = { text: 'x', before: '', after: '' };
  act(() => void window.dispatchEvent(new MessageEvent('message', { data: { selected }, source: contentWindow })));
  fireEvent.click(await screen.findByRole('button', { name: 'aiArtifact.ai.selectedAsk' }));
  await screen.findByRole('textbox', { name: 'aiArtifact.ai.editLabel' });
  await pageFails();
  click('aiArtifact.ai.fix');
  click('aiArtifact.ai.editSubmit');
  await waitFor(() => expect(aiArtifactService.editByAi).toHaveBeenCalledTimes(1));
  expect(vi.mocked(aiArtifactService.editByAi).mock.calls[0][4]?.selected).toBeUndefined();
});

it('says that the page must be read again for an artifact of a newer kind', async () => {
  vi.mocked(aiArtifactService.detail).mockRejectedValue(new UnknownKindError());
  show('/ai-artifacts/' + id);
  expect((await screen.findByRole('alert')).textContent).toBe('aiArtifact.unknownKind');
});
