import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import SharePanel from './SharePanel';

const service = vi.hoisted(() => ({ shares: vi.fn(), revoke: vi.fn() }));
const rights = vi.hoisted(() => ({ give: vi.fn() }));
vi.mock('@/api/aiArtifactService', () => ({ aiArtifactService: service }));
vi.mock('@/api/sourceReadersService', () => ({ sourceReadersService: rights }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) => (values ? `${key} ${JSON.stringify(values)}` : key),
  }),
}));

const id = '00000000-0000-4000-8000-000000000001';
const item = (recipientId: number, userId: string, metrics?: string) => ({
  recipientId,
  userId,
  team: '',
  permission: 'view',
  status: 'active',
  missing: [],
  choices: [],
  deleted: false,
  ...(metrics ? { metrics } : {}),
});
const show = (data: Record<string, unknown>, canShare = false) => {
  service.shares.mockResolvedValue({ copyable: true, link: null, items: [], readsMetrics: false, ...data });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <SharePanel id={id} revision={1} hidden={false} canShare={canShare} scope={null} onReload={async () => undefined} />
    </QueryClientProvider>,
  );
};

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

it('tells the sharer, for each recipient, whether they can see the metric numbers', async () => {
  show({ readsMetrics: true, items: [item(2, 'mate', 'none'), item(3, 'peer', 'unchecked')] });

  expect(await screen.findByText('aiArtifact.share.metrics.none')).toBeTruthy();
  expect(screen.getByText('aiArtifact.share.metrics.unchecked')).toBeTruthy();
});

it('says beside the numbers that a metric was deleted', async () => {
  show({ readsMetrics: true, items: [{ ...item(2, 'mate', 'partly'), deleted: true }, item(3, 'peer', 'partly')] });

  expect(await screen.findByText('aiArtifact.share.metrics.partly aiArtifact.share.metrics.deleted')).toBeTruthy();
  expect(screen.getByText('aiArtifact.share.metrics.partly')).toBeTruthy();
});

it('says that a public link shows no metric numbers only for a page that reads metrics', async () => {
  show({ readsMetrics: true, items: [] });
  expect(await screen.findByText('aiArtifact.link.metricsHint')).toBeTruthy();
});

it('says nothing about metric numbers for a page that reads none', async () => {
  show({ readsMetrics: false, items: [item(2, 'mate')] });
  await screen.findByText('mate');

  expect(screen.queryByText(/aiArtifact\.share\.metrics\./)).toBeNull();
  expect(screen.queryByText('aiArtifact.link.metricsHint')).toBeNull();
});

const orders = { sourceId: 11, name: 'Orders', mine: true, version: 4 };
const visits = { sourceId: 12, name: 'Visits', mine: true, version: 0 };
const costs = { sourceId: 13, name: 'Costs', mine: false, ownerName: 'kim' };
const mate = (missing: unknown[], over = {}) => ({ ...item(2, 'mate', 'none'), missing, ...over });
const give = 'aiArtifact.share.data.give';
const confirm = 'aiArtifact.share.data.confirm';

it('gives the data the sharer owns only after saying which and to whom, and then checks the numbers again', async () => {
  show({ readsMetrics: true, items: [mate([orders, visits, costs])] }, true);
  fireEvent.click(await screen.findByRole('button', { name: `mate ${give}` }));

  const asked = within(screen.getByRole('group'));
  expect(asked.getByText(/share\.data\.ask .*"user":"mate".*Orders.*Visits/)).toBeTruthy();
  expect(asked.queryByText(/Costs/)).toBeNull();
  expect(rights.give).not.toHaveBeenCalled();
  // Data of someone else has no button, only whom to ask.
  expect(screen.getByText(/share\.data\.others .*"name":"Costs","owner":"kim","user":"mate"/)).toBeTruthy();

  service.shares.mockResolvedValue({ copyable: true, link: null, readsMetrics: true, items: [item(2, 'mate', 'all')] });
  fireEvent.click(asked.getByRole('button', { name: confirm }));
  expect(await screen.findByText('aiArtifact.share.metrics.all')).toBeTruthy();
  expect(rights.give.mock.calls).toEqual([
    [11, 2, 4],
    [12, 2, 0],
  ]);
  expect(screen.queryByRole('button', { name: `mate ${give}` })).toBeNull();
});

it('lets the sharer choose the data where nobody can tell which is read, and gives only that', async () => {
  const unclear = (choices: unknown[]) => ({ ...item(2, 'mate', 'unchecked'), choices });
  show({ readsMetrics: true, items: [unclear([orders, visits])] }, true);
  fireEvent.click(await screen.findByRole('button', { name: `mate ${give}` }));

  const asked = within(screen.getByRole('group'));
  expect(asked.getByText('aiArtifact.share.data.choose')).toBeTruthy();
  expect((asked.getByRole('button', { name: confirm }) as HTMLButtonElement).disabled).toBe(true);
  expect(asked.queryByText(/share\.data\.ask/)).toBeNull();

  fireEvent.change(asked.getByRole('combobox', { name: 'aiArtifact.share.data.mine' }), { target: { value: '12' } });
  expect(asked.getByText(/share\.data\.ask .*"user":"mate".*Visits/).textContent).not.toContain('Orders');
  service.shares.mockResolvedValue({ copyable: true, link: null, readsMetrics: true, items: [unclear([])] });
  fireEvent.click(asked.getByRole('button', { name: confirm }));

  expect(await screen.findByText(/share\.data\.given .*"user":"mate".*Visits/)).toBeTruthy();
  expect(rights.give.mock.calls).toEqual([[12, 2, 0]]);
  expect(screen.queryByRole('button', { name: `mate ${give}` })).toBeNull();
});

it('offers no choice of data to a grade that may not share', async () => {
  show({ readsMetrics: true, items: [{ ...item(2, 'mate', 'unchecked'), choices: [orders] }] });

  await screen.findByText('aiArtifact.share.metrics.unchecked');
  expect(screen.queryByRole('button', { name: `mate ${give}` })).toBeNull();
  expect(screen.queryByText(/share\.data\.notAllowed/)).toBeNull();
});

it('gives nothing when the sharer cancels', async () => {
  show({ readsMetrics: true, items: [mate([orders])] }, true);
  fireEvent.click(await screen.findByRole('button', { name: `mate ${give}` }));
  fireEvent.click(screen.getByRole('button', { name: 'aiArtifact.share.data.cancel' }));

  expect(screen.queryByRole('group')).toBeNull();
  expect(rights.give).not.toHaveBeenCalled();
});

it.each([
  [409, 'aiArtifact.share.data.changed'],
  [403, 'aiArtifact.share.failed'],
])('says so when the server refuses with %s, and reads the rights again', async (status, message) => {
  rights.give.mockRejectedValue({ response: { status, data: {} } });
  show({ readsMetrics: true, items: [mate([orders])] }, true);
  fireEvent.click(await screen.findByRole('button', { name: `mate ${give}` }));
  fireEvent.click(screen.getByRole('button', { name: confirm }));

  expect((await screen.findByRole('alert')).textContent).toContain(message);
  await waitFor(() => expect(service.shares).toHaveBeenCalledTimes(2));
});

it('offers no button to a grade that may not share, nor for a colleague who is suspended', async () => {
  show({
    readsMetrics: true,
    items: [mate([orders]), { ...mate([costs], { status: 'suspended' }), recipientId: 3, userId: 'gone' }],
  });

  expect(await screen.findByText(/share\.data\.notAllowed .*Orders/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: new RegExp(give) })).toBeNull();
  expect(screen.queryByText(/share\.data\.others/)).toBeNull();
});

it.each([
  ['partly', ['aiArtifact.share.data.kept {"user":"mate"}']],
  ['unchecked', ['aiArtifact.share.data.mayKeep {"user":"mate"}']],
  ['none', []],
])('says after revoking whether the right to the data is left, for %s', async (metrics, left) => {
  show({ readsMetrics: true, items: [item(2, 'mate', metrics)] });
  const revoke = await screen.findByRole('button', { name: 'mate aiArtifact.share.revoke' });
  service.shares.mockResolvedValue({ copyable: true, link: null, readsMetrics: true, items: [] });
  fireEvent.click(revoke);

  await screen.findByText('aiArtifact.share.none');
  expect(service.revoke).toHaveBeenCalledWith(id, 2);
  expect(screen.queryAllByRole('status').map(({ textContent }) => textContent)).toEqual(left);
});
