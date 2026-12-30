import React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import CommentNotificationBell, {
  CommentNotificationProvider,
  NOTIFICATION_POLL_MS,
  eventText,
} from './CommentNotificationBell';
import { NOTIFICATION_EVENTS, commentNotificationApi } from './commentNotificationApi';

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock('@/helpers/apiHelper', () => ({ get: api.get, post: api.post }));

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const item = (n: number, overrides: Record<string, unknown> = {}) => ({
  id: uuid(n),
  artifactKind: 'report',
  artifactId: uuid(100),
  threadId: uuid(200 + n),
  event: 'comment.replied',
  role: 'recipient',
  title: `보고서 ${n}`,
  actor: { kind: 'user', userId: 'owner', clientName: null },
  createdAt: '2026-11-03T00:00:00Z',
  read: false,
  ...overrides,
});
let unread = 2;
const page = {
  items: [item(1), item(2, { actor: { kind: 'ai', userId: null, clientName: 'Claude Code' }, read: true })],
  nextCursor: null,
};

function Where() {
  const location = useLocation();
  return <p data-testid="where">{location.pathname + location.search}</p>;
}
const show = (client = new QueryClient()) =>
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/dashboard']}>
        <CommentNotificationProvider>
          <CommentNotificationBell />
          <CommentNotificationBell />
        </CommentNotificationProvider>
        <Routes>
          <Route path="*" element={<Where />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );

beforeEach(() => {
  unread = 2;
  api.get.mockImplementation(async (url: string) =>
    url.endsWith('/unread-count') ? { data: { count: unread } } : { data: page },
  );
  api.post.mockResolvedValue({ data: { updated: 1 } });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

it('shows the unread count, opens the list and goes to the thread in the reader', async () => {
  show();
  const bells = await screen.findAllByRole('button', { name: '알림, 읽지 않은 알림 2개' });
  expect(bells).toHaveLength(2);
  fireEvent.click(bells[0]);
  expect(await screen.findByText('보고서 1', { exact: false })).toBeTruthy();
  expect(screen.getByText('Claude · Claude Code')).toBeTruthy();
  expect(screen.getAllByText('읽지 않음')).toHaveLength(1);
  fireEvent.click(screen.getByText('보고서 1', { exact: false }).closest('button')!);
  expect(screen.getByTestId('where').textContent).toBe(`/reports/${uuid(100)}/read?thread=${uuid(201)}`);
  expect(api.post).toHaveBeenCalledWith('/comment-notifications/read', { ids: [uuid(1)] }, expect.anything());
  expect(screen.getAllByRole('button', { name: '알림, 읽지 않은 알림 1개' })).toHaveLength(2);
});

it('opens the AI artifact a notification is about', async () => {
  api.get.mockImplementation(async (url: string) =>
    url.endsWith('/unread-count')
      ? { data: { count: 1 } }
      : { data: { items: [item(1, { artifactKind: 'ai_artifact', title: '소개 페이지' })], nextCursor: null } },
  );
  const client = new QueryClient();
  const onScreen = ['ai-artifact', 'session-a', uuid(100), 'comments'];
  const other = ['ai-artifact', 'session-a', uuid(101), 'comments'];
  client.setQueryData(onScreen, {});
  client.setQueryData(other, {});
  show(client);
  fireEvent.click((await screen.findAllByRole('button', { name: '알림, 읽지 않은 알림 1개' }))[0]);
  fireEvent.click((await screen.findByText('소개 페이지', { exact: false })).closest('button')!);
  expect(screen.getByTestId('where').textContent).toBe(`/ai-artifacts/${uuid(100)}?thread=${uuid(201)}`);
  // The artifact may already be open, so what it shows must be read again.
  expect(client.getQueryState(onScreen)?.isInvalidated).toBe(true);
  expect(client.getQueryState(other)?.isInvalidated).toBe(false);
});

it('marks everything read and caps the badge at 99+', async () => {
  unread = 120;
  show();
  fireEvent.click((await screen.findAllByRole('button', { name: '알림, 읽지 않은 알림 99+개' }))[0]);
  fireEvent.click(await screen.findByRole('button', { name: '모두 읽음' }));
  await waitFor(() =>
    expect(api.post).toHaveBeenCalledWith('/comment-notifications/read', { all: true }, expect.anything()),
  );
  expect(await screen.findAllByRole('button', { name: '알림' })).toHaveLength(2);
  expect(screen.queryAllByText('읽지 않음')).toHaveLength(0);
});

it('polls once for every bell, every minute, and once when the user returns to the tab', async () => {
  vi.useFakeTimers();
  show();
  await act(() => Promise.resolve());
  const counts = () => api.get.mock.calls.filter(([url]) => String(url).endsWith('/unread-count')).length;
  expect(counts()).toBe(1);
  await act(async () => {
    vi.advanceTimersByTime(NOTIFICATION_POLL_MS);
  });
  expect(counts()).toBe(2);
  await act(async () => {
    vi.advanceTimersByTime(5_000);
    window.dispatchEvent(new Event('focus'));
    document.dispatchEvent(new Event('visibilitychange'));
  });
  expect(counts()).toBe(3);
  expect(api.get.mock.calls.some(([url]) => url === '/comment-notifications')).toBe(false);
});

it('describes every notification event with its own non-empty text', () => {
  const texts = NOTIFICATION_EVENTS.map(eventText);
  expect(texts.every(text => text.trim().length > 0)).toBe(true);
  expect(new Set(texts).size).toBe(NOTIFICATION_EVENTS.length);
});

it('says an artifact was shared, opens it without a thread, marks it read and refreshes the shared list', async () => {
  api.get.mockImplementation(async (url: string) =>
    url.endsWith('/unread-count')
      ? { data: { count: 1 } }
      : {
          data: {
            items: [
              item(3, { artifactKind: 'ai_artifact', threadId: null, event: 'artifact.shared', title: '소개 페이지' }),
            ],
            nextCursor: null,
          },
        },
  );
  const client = new QueryClient();
  const sharedList = ['artifact-hub', 'ai-artifacts-shared', 'session-a'];
  const mine = ['artifact-hub', 'ai-artifacts', 'session-a'];
  client.setQueryData(sharedList, { items: [] });
  client.setQueryData(mine, { items: [] });
  show(client);
  fireEvent.click((await screen.findAllByRole('button', { name: '알림, 읽지 않은 알림 1개' }))[0]);
  expect(await screen.findByText('님이 아티팩트를 공유했습니다', { exact: false })).toBeTruthy();
  fireEvent.click(screen.getByText('소개 페이지', { exact: false }).closest('button')!);

  expect(screen.getByTestId('where').textContent).toBe(`/ai-artifacts/${uuid(100)}`);
  expect(api.post).toHaveBeenCalledWith('/comment-notifications/read', { ids: [uuid(3)] }, expect.anything());
  expect(client.getQueryState(sharedList)?.isInvalidated).toBe(true);
  expect(client.getQueryState(mine)?.isInvalidated).toBe(false);
});

it('accepts a share notice only without a thread, and a thread notice only with one', async () => {
  api.get.mockResolvedValueOnce({
    data: { items: [item(4, { artifactKind: 'ai_artifact', event: 'artifact.shared' })], nextCursor: null },
  });
  await expect(commentNotificationApi.list()).rejects.toThrow();
  api.get.mockResolvedValueOnce({ data: { items: [item(5, { threadId: null })], nextCursor: null } });
  await expect(commentNotificationApi.list()).rejects.toThrow();
});

it('names the person behind a copy that their AI made', async () => {
  const copied = { artifactKind: 'ai_artifact', threadId: null, event: 'artifact.copied', title: '현장 보고' };
  const actor = { kind: 'ai', userId: 'minji', clientName: 'Claude Code' };
  api.get.mockImplementation(async (url: string) =>
    url.endsWith('/unread-count')
      ? { data: { count: 1 } }
      : { data: { items: [item(6, { ...copied, actor })], nextCursor: null } },
  );
  show();
  fireEvent.click((await screen.findAllByRole('button', { name: '알림, 읽지 않은 알림 1개' }))[0]);
  const row = (await screen.findByText('현장 보고', { exact: false })).closest('button')!;
  expect(row.textContent).toContain('minji 님이 아티팩트를 복제했습니다 (Claude Code 사용)');
});
