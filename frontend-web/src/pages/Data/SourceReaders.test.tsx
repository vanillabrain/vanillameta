import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import i18n from '@/i18n';
import SourceReaders from './SourceReaders';

const api = vi.hoisted(() => ({ get: vi.fn(), del: vi.fn(), post: vi.fn() }));
vi.mock('@/helpers/apiHelper', () => api);

const person = (recipientId: number, userId: string | null, over = {}) => ({
  recipientId,
  userId,
  active: true,
  version: 1,
  more: false,
  ...over,
});
const answer = (people: unknown[], groups: unknown[] = []) => ({ data: { sourceId: 7, people, groups } });
const show = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SourceReaders sourceId={7} />
    </QueryClientProvider>,
  );

beforeEach(async () => {
  await i18n.changeLanguage('ko');
  vi.resetAllMocks();
});
afterEach(cleanup);

it('shows who can see the data and takes the right of one person back', async () => {
  api.get.mockResolvedValueOnce(answer([person(2, 'mate', { version: 5 }), person(3, 'peer', { more: true })]));
  api.get.mockResolvedValue(answer([person(3, 'peer', { more: true })]));
  show();
  expect(await screen.findByText(/고치거나 내보낼 권한도 있습니다/)).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: 'mate 회수' }));
  await waitFor(() => expect(screen.queryByText('mate')).toBeNull());
  expect(api.del).toHaveBeenCalledWith(
    '/enterprise/resources/source/7/readers',
    expect.objectContaining({ data: { recipientId: 2, expectedVersion: 5 } }),
  );
  expect(screen.getByText('peer')).toBeTruthy();
});

it('sends the owner to an administrator for a right that a group gives', async () => {
  api.get.mockResolvedValue(
    answer([person(4, null, { active: false })], [{ groupId: 1, name: '영업', active: true, members: ['a', 'b'] }]),
  );
  show();

  expect(await screen.findByText('그룹 「영업」 · a, b')).toBeTruthy();
  expect(screen.getByText(/회수하려면 조직 관리자에게 요청하세요/)).toBeTruthy();
  expect(screen.getAllByRole('button').map(button => button.getAttribute('aria-label'))).toEqual([
    '조직을 떠난 사람 #4 회수',
  ]);
});

it('says that the right changed in the meantime, and shows what it is now', async () => {
  api.get.mockResolvedValueOnce(answer([person(2, 'mate')]));
  api.get.mockResolvedValue(answer([person(2, 'mate', { version: 2, more: true })]));
  api.del.mockRejectedValue({ response: { status: 409, data: {} } });
  show();
  fireEvent.click(await screen.findByRole('button', { name: 'mate 회수' }));

  expect((await screen.findByRole('alert')).textContent).toContain('그사이 권한이 바뀌었습니다');
  expect(await screen.findByText(/고치거나 내보낼 권한도 있습니다/)).toBeTruthy();
});

it('says when nobody else can see it, and when that could not be read', async () => {
  api.get.mockResolvedValueOnce(answer([]));
  show();
  expect(await screen.findByText('나 말고는 볼 수 있는 사람이 없습니다.')).toBeTruthy();
  cleanup();

  api.get.mockRejectedValueOnce(new Error('offline'));
  show();
  expect((await screen.findByRole('alert')).textContent).toContain('볼 수 있는 사람을 읽지 못했습니다');
  expect(screen.queryByText('나 말고는 볼 수 있는 사람이 없습니다.')).toBeNull();
});
