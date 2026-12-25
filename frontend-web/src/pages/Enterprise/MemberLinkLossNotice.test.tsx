import React from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import MemberLinkLossNotice from './MemberLinkLossNotice';

const api = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('@/helpers/apiHelper', () => ({ get: api.get, post: vi.fn(), patch: vi.fn(), del: vi.fn() }));

const raw = (data: unknown) => ({ data });
const linksPayload = (memberId: number, title: string) => ({
  organizationVersion: 3,
  targetId: memberId,
  total: 1,
  entries: [{ kind: 'file', title, expiresAt: null }],
});
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => {
    resolve = done;
  });
  return { promise, resolve };
};

beforeEach(() => api.get.mockReset());
afterEach(cleanup);

it('keeps the answer of one person out of the notice of another, even when it arrives late', async () => {
  const first = deferred<unknown>();
  api.get.mockReturnValueOnce(first.promise).mockResolvedValueOnce(raw(linksPayload(5, 'Second')));

  const view = render(<MemberLinkLossNotice memberId={4} loss="grade" />);
  view.rerender(<MemberLinkLossNotice memberId={5} loss="grade" />);
  expect(await screen.findByText('파일 · Second')).toBeTruthy();

  first.resolve(raw(linksPayload(4, 'Late')));
  await new Promise(done => setTimeout(done, 20));
  expect(screen.queryByText('파일 · Late')).toBeNull();
  expect(screen.getByText('파일 · Second')).toBeTruthy();
});

it('reads again when the kind of loss changes', async () => {
  api.get.mockResolvedValue(raw(linksPayload(4, 'Any')));
  const view = render(<MemberLinkLossNotice memberId={4} loss="grade" />);
  await screen.findByText('파일 · Any');

  view.rerender(<MemberLinkLossNotice memberId={4} loss="account" />);
  await waitFor(() => expect(api.get).toHaveBeenCalledTimes(2));
  expect(api.get.mock.calls[1][1]).toEqual({ loss: 'account' });
  expect(await screen.findByText('계정을 비활성으로 바꾸면 공개 링크 1개가 닫힙니다.')).toBeTruthy();
});

it('shows until when each link would have opened', async () => {
  const expiresAt = '2027-01-20T03:00:00.000Z';
  api.get.mockResolvedValue(
    raw({
      ...linksPayload(4, 'Forever'),
      total: 2,
      entries: [
        { kind: 'publication', title: 'Sales', expiresAt },
        { kind: 'file', title: 'Forever', expiresAt: null },
      ],
    }),
  );
  render(<MemberLinkLossNotice memberId={4} loss="grade" />);
  const rows = await screen.findAllByRole('listitem');
  expect(rows.map(row => row.textContent)).toEqual([
    `대시보드 게시 · Sales · ${new Date(expiresAt).toLocaleDateString()}까지`,
    '파일 · Forever · 만료 없음',
  ]);
});

it('sends nothing when there is no loss', () => {
  render(<MemberLinkLossNotice memberId={4} loss={null} />);
  expect(api.get).not.toHaveBeenCalled();
});
