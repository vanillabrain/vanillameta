import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import SharePanel from './SharePanel';

const service = vi.hoisted(() => ({ shares: vi.fn() }));
vi.mock('@/api/aiArtifactService', () => ({ aiArtifactService: service }));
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
  ...(metrics ? { metrics } : {}),
});
const show = (data: Record<string, unknown>) => {
  service.shares.mockResolvedValue({ copyable: true, link: null, items: [], readsMetrics: false, ...data });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <SharePanel id={id} revision={1} hidden={false} canShare={false} scope={null} onReload={async () => undefined} />
    </QueryClientProvider>,
  );
};

afterEach(() => cleanup());

it('tells the sharer, for each recipient, whether they can see the metric numbers', async () => {
  show({ readsMetrics: true, items: [item(2, 'mate', 'none'), item(3, 'peer', 'unchecked')] });

  expect(await screen.findByText('aiArtifact.share.metrics.none')).toBeTruthy();
  expect(screen.getByText('aiArtifact.share.metrics.unchecked')).toBeTruthy();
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
