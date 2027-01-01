import React from 'react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import Enterprise from './index';

/** The screen at its real address, as the router gives it. */
const show = (section = '') =>
  render(
    <MemoryRouter initialEntries={[`/organization/${section}`]}>
      <Routes>
        <Route path="/organization/:section?" element={<Enterprise />} />
      </Routes>
    </MemoryRouter>,
  );

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), del: vi.fn() }));
vi.mock('@/helpers/apiHelper', () => ({ get: api.get, post: api.post, patch: api.patch, del: api.del }));

const raw = (data: unknown) => ({ data });
const loginId = (n: number) => `synthetic-${n}`;
type Role = 'admin' | 'editor' | 'contributor' | 'viewer' | 'member';

const member = (id: number, role: Role, active = true) => ({ id, userId: loginId(id), team: 'growth', role, active });
const adminContext = () => ({
  organization: { id: 7, name: '바닐라메타', version: 3 },
  membership: { userId: 42, role: 'admin', team: 'platform' },
});
const page = (entries: ReturnType<typeof member>[]) => ({ organizationVersion: 3, entries, nextAfterId: null });
const serveContext = (value: unknown) => api.get.mockResolvedValueOnce(raw(value));
const linksPayload = (memberId: number, total: number, entries: { kind: string; title: string; expiresAt: null }[]) => ({
  organizationVersion: 3,
  targetId: memberId,
  total,
  entries,
});
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, failed) => {
    resolve = done;
    reject = failed;
  });
  return { promise, resolve, reject };
};
const linkCalls = () => api.get.mock.calls.filter(([url]) => String(url).endsWith('/links'));

// The organization page is large; on a busy machine the default one second wait is too short.
configure({ asyncUtilTimeout: 8000 });

beforeEach(() => {
  api.get.mockReset();
  api.post.mockReset();
  api.patch.mockReset();
  api.del.mockReset();
});
afterEach(cleanup);

/** Serves the page's own reads in order, and answers each links request with the given reply. */
const serveDirectory = (
  entries: ReturnType<typeof member>[],
  reply: (memberId: number, loss: string) => Promise<unknown>,
) => {
  serveContext(adminContext());
  api.get.mockResolvedValueOnce(raw(page(entries)));
  api.get.mockImplementation((url: string, params?: { loss?: string }) => {
    const match = /^\/enterprise\/members\/(\d+)\/links$/.exec(String(url));
    return match ? reply(Number(match[1]), String(params?.loss)) : undefined;
  });
};

const openEdit = async (id: number) => {
  fireEvent.click(await screen.findByRole('button', { name: `로그인 ID ${loginId(id)} 변경` }));
  return screen.getByRole('button', { name: `로그인 ID ${loginId(id)} 변경`, hidden: true }).closest('li') as HTMLElement;
};

it('asks for the links once, with the grade loss, when the change takes away the publish right', async () => {
  serveDirectory([member(4, 'editor')], async id => raw(linksPayload(id, 0, [])));
  show('members');

  const row = await openEdit(4);
  fireEvent.change(within(row).getByLabelText(/^역할$/), { target: { value: 'contributor' } });

  await waitFor(() => expect(linkCalls()).toHaveLength(1));
  expect(linkCalls()[0][0]).toBe('/enterprise/members/4/links');
  expect(linkCalls()[0][1]).toEqual({ loss: 'grade' });
});

it('sends no request when the change keeps the publish right', async () => {
  serveDirectory([member(4, 'editor')], async id => raw(linksPayload(id, 0, [])));
  show('members');

  const row = await openEdit(4);
  fireEvent.change(within(row).getByLabelText(/^역할$/), { target: { value: 'admin' } });

  await screen.findByText(/변경된 값|변경 요약/);
  expect(linkCalls()).toHaveLength(0);
});

it('asks with the account loss when active is taken away, and the account wins over the grade', async () => {
  serveDirectory([member(4, 'editor')], async id => raw(linksPayload(id, 0, [])));
  show('members');

  const row = await openEdit(4);
  fireEvent.click(within(row).getByLabelText('계정 활성'));
  fireEvent.change(within(row).getByLabelText(/^역할$/), { target: { value: 'viewer' } });

  await waitFor(() => expect(linkCalls()).toHaveLength(1));
  expect(linkCalls()[0][1]).toEqual({ loss: 'account' });
});

it('lists the links the change closes, with the number that is not listed', async () => {
  serveDirectory([member(4, 'editor')], async id =>
    raw(
      linksPayload(id, 3, [
        { kind: 'dashboard', title: 'Sales', expiresAt: null },
        { kind: 'ai_artifact', title: '', expiresAt: null },
      ]),
    ),
  );
  show('members');

  const row = await openEdit(4);
  fireEvent.change(within(row).getByLabelText(/^역할$/), { target: { value: 'viewer' } });

  expect(await within(row).findByText('이 등급으로 바꾸면 공개 링크 3개가 닫힙니다.')).toBeTruthy();
  expect(within(row).getByText('대시보드 공유 · Sales')).toBeTruthy();
  expect(within(row).getByText('AI 아티팩트 · 제목 없음')).toBeTruthy();
  expect(within(row).getByText('외 1개')).toBeTruthy();
  expect(within(row).getByText(/같은 주소로 열립니다/)).toBeTruthy();
});

it('shows no notice when the change closes no link', async () => {
  serveDirectory([member(4, 'editor')], async id => raw(linksPayload(id, 0, [])));
  show('members');

  const row = await openEdit(4);
  fireEvent.change(within(row).getByLabelText(/^역할$/), { target: { value: 'viewer' } });

  await waitFor(() => expect(linkCalls()).toHaveLength(1));
  await waitFor(() => expect(within(row).queryByText(/확인하는 중/)).toBeNull());
  expect(within(row).queryByText(/닫힙니다/)).toBeNull();
  expect(within(row).queryByText(/확인하지 못했습니다/)).toBeNull();
});

it('says the links could not be read, and that saving is still possible', async () => {
  serveDirectory([member(4, 'editor')], async () => Promise.reject(new Error('network')));
  show('members');

  const row = await openEdit(4);
  fireEvent.change(within(row).getByLabelText(/^역할$/), { target: { value: 'viewer' } });
  fireEvent.click(within(row).getByRole('checkbox', { name: /동의합니다/ }));

  expect(await within(row).findByText('공개 링크를 확인하지 못했습니다. 저장은 그대로 할 수 있습니다.')).toBeTruthy();
  expect((within(row).getByRole('button', { name: '변경 저장' }) as HTMLButtonElement).disabled).toBe(false);
});

it('ignores a late answer for the person who was edited before', async () => {
  const late = deferred<unknown>();
  serveDirectory([member(4, 'editor'), member(5, 'editor')], async id =>
    id === 4 ? late.promise : raw(linksPayload(id, 1, [{ kind: 'file', title: 'Current', expiresAt: null }])),
  );
  show('members');

  const first = await openEdit(4);
  fireEvent.change(within(first).getByLabelText(/^역할$/), { target: { value: 'viewer' } });
  await waitFor(() => expect(linkCalls()).toHaveLength(1));

  const second = await openEdit(5);
  fireEvent.change(within(second).getByLabelText(/^역할$/), { target: { value: 'viewer' } });
  expect(await within(second).findByText('이 등급으로 바꾸면 공개 링크 1개가 닫힙니다.')).toBeTruthy();

  late.resolve(raw(linksPayload(4, 2, [{ kind: 'file', title: 'Late', expiresAt: null }])));
  await new Promise(done => setTimeout(done, 20));
  expect(screen.queryByText('파일 · Late')).toBeNull();
  expect(within(second).getByText('파일 · Current')).toBeTruthy();
});

it('cancels the read when the edit is closed', async () => {
  serveDirectory([member(4, 'editor')], async () => new Promise(() => undefined));
  show('members');

  const row = await openEdit(4);
  fireEvent.change(within(row).getByLabelText(/^역할$/), { target: { value: 'viewer' } });
  await waitFor(() => expect(linkCalls()).toHaveLength(1));
  const signal = (linkCalls()[0][2] as { signal: AbortSignal }).signal;

  fireEvent.click(within(row).getByRole('button', { name: '취소' }));
  expect(signal.aborted).toBe(true);
});

it('sends no request for a person who is already inactive or already without the publish right', async () => {
  serveDirectory([member(6, 'viewer'), member(7, 'editor', false)], async id => raw(linksPayload(id, 0, [])));
  show('members');

  const viewer = await openEdit(6);
  fireEvent.change(within(viewer).getByLabelText(/^역할$/), { target: { value: 'contributor' } });
  fireEvent.click(within(viewer).getByRole('button', { name: '취소' }));

  const inactive = await openEdit(7);
  fireEvent.change(within(inactive).getByLabelText(/^역할$/), { target: { value: 'viewer' } });

  await screen.findByText(/변경 요약/);
  expect(linkCalls()).toHaveLength(0);
});

it('warns that a person who joins as viewer or contributor loses the public links, and only for those roles', async () => {
  serveContext(adminContext());
  api.get.mockResolvedValueOnce(raw(page([])));
  show('members');
  fireEvent.click(await screen.findByRole('button', { name: '직원 추가' }));

  const addRole = (await screen.findAllByLabelText(/^역할$/))[0] as HTMLSelectElement;
  const warning = /이미 만든 공개 링크가 닫힙니다/;
  expect(screen.queryByText(warning)).toBeNull();
  fireEvent.change(addRole, { target: { value: 'viewer' } });
  expect(screen.getByText(warning)).toBeTruthy();
  fireEvent.change(addRole, { target: { value: 'contributor' } });
  expect(screen.getByText(warning)).toBeTruthy();
  fireEvent.change(addRole, { target: { value: 'admin' } });
  expect(screen.queryByText(warning)).toBeNull();
});
