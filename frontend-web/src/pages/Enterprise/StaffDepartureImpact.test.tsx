import React from 'react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import StaffDepartureImpact from './StaffDepartureImpact';
import Enterprise from './index';
import { DEPARTURE_COUNT_KEYS } from '@/api/staffDepartureService';
const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), del: vi.fn() }));
vi.mock('@/helpers/apiHelper', () => api);
const context = (role: 'admin' | 'member' = 'admin', version = 3, org = 7) => ({
  organization: { id: org, name: 'Example', version },
  membership: { userId: 42, role, team: 'Ops' },
});
const member = (id: number, active = true) => ({
  id,
  userId: `employee-${id}`,
  team: 'Ops',
  role: 'member' as const,
  active,
});
const members = [member(42), member(43, false)];
const impact = (targetId = 42) => ({
  organizationId: 7,
  organizationVersion: 3,
  targetId,
  targetActive: targetId === 42,
  observedAt: '2026-10-19T01:00:00Z',
  counts: Object.fromEntries(DEPARTURE_COUNT_KEYS.map((key, index) => [key, index + 100])),
});
const roster = (entries: ReturnType<typeof member>[], nextAfterId: number | null = null, organizationVersion = 3) => ({
  data: { organizationVersion, entries, nextAfterId },
});
const impactReads = () => api.get.mock.calls.filter(([url]) => String(url).endsWith('/departure-impact'));
const rosterReads = () => api.get.mock.calls.filter(([url]) => url === '/enterprise/members').map(call => call[1]);
/** Answers the staff list and hands every impact read to `impactRead`. */
const impactRead = vi.fn();
const openOnly = () => fireEvent.click(screen.getByRole('button', { name: '퇴사·인계 전 확인 열기' }));
const open = async () => {
  openOnly();
  await screen.findByRole('option', { name: /employee-42/ });
};
const choose = (id = 42) => fireEvent.change(screen.getByLabelText('영향 확인 직원'), { target: { value: String(id) } });
const load = () => fireEvent.click(screen.getByRole('button', { name: '영향 건수 조회' }));
const result = () => screen.queryByText(/조회 시각/);
const deferred = () => {
  let resolve: (value: { data: unknown }) => void;
  const promise = new Promise<{ data: unknown }>(done => {
    resolve = done;
  });
  return { promise, resolve: (data: unknown) => resolve({ data }) };
};
beforeEach(() => {
  vi.resetAllMocks();
  impactRead.mockResolvedValue({ data: impact() });
  api.get.mockImplementation((url: string) =>
    url === '/enterprise/members' ? Promise.resolve(roster(members)) : impactRead(url),
  );
});
afterEach(cleanup);
it('is admin-only, folded, and reads the staff but no counts when opened', async () => {
  const view = render(<StaffDepartureImpact context={context('member')} />);
  expect(screen.queryByRole('button')).toBeNull();
  expect(api.get).not.toHaveBeenCalled();
  view.rerender(<StaffDepartureImpact context={context()} />);
  expect(screen.queryByLabelText('영향 확인 직원')).toBeNull();
  await open();
  expect(screen.getAllByRole('option')).toHaveLength(3);
  expect(screen.getByRole('option', { name: '#43 · employee-43 · 비활성' })).toBeTruthy();
  choose();
  expect(impactReads()).toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: '퇴사·인계 전 확인 접기' }));
  await open();
  expect(impactReads()).toHaveLength(0);
});
it('renders precisely eleven counts and limitations after explicit GET, with no mutations', async () => {
  render(<StaffDepartureImpact context={context()} />);
  await open();
  choose();
  load();
  await screen.findByText(/직원 #42.*조회 시각/);
  expect(screen.getAllByRole('definition')).toHaveLength(11);
  expect(screen.getByText('100건')).toBeTruthy();
  expect(screen.getByText('Studio 게시 기록 (중지·만료 포함)')).toBeTruthy();
  expect(screen.getByText('소유 자료의 그룹 권한 관계 (회수 포함)')).toBeTruthy();
  expect(screen.getByText('소유 자료의 그룹 전달 관계 (회수 포함)')).toBeTruthy();
  expect(screen.getByText(/전체 계정 소유 건수/)).toBeTruthy();
  expect(screen.getByText(/관계 건수는 현재 접근권이 아니며/)).toBeTruthy();
  expect(screen.getByText(/총합을 표시하지 않습니다/)).toBeTruthy();
  expect(screen.getByText(/실행 승인이 아닙니다/)).toBeTruthy();
  expect(impactReads()).toHaveLength(1);
  expect(impactReads()[0][0]).toBe('/enterprise/members/42/departure-impact');
  expect(api.post).not.toHaveBeenCalled();
  expect(api.patch).not.toHaveBeenCalled();
  expect(api.del).not.toHaveBeenCalled();
});
it('clears success immediately on retry and error; a subsequent explicit retry can succeed', async () => {
  render(<StaffDepartureImpact context={context()} />);
  await open();
  choose();
  load();
  await screen.findByText(/조회 시각/);
  const retry = deferred();
  impactRead.mockReturnValueOnce(retry.promise);
  load();
  expect(result()).toBeNull();
  await act(async () => retry.resolve({ ...impact(), organizationId: 8 }));
  await screen.findByRole('alert');
  expect(result()).toBeNull();
  expect(screen.queryByText('100건')).toBeNull();
  load();
  await screen.findByText(/조회 시각/);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(impactReads()).toHaveLength(3);
});
it('hides previous counts on a failed request and allows retry without restoring stale success', async () => {
  impactRead.mockRejectedValueOnce({ response: { status: 403 } });
  render(<StaffDepartureImpact context={context()} />);
  await open();
  choose();
  load();
  await screen.findByRole('alert');
  expect(result()).toBeNull();
  load();
  await screen.findByText(/조회 시각/);
  expect(screen.queryByRole('alert')).toBeNull();
});
it('drops a late prior-target response while allowing an explicit request for the new target', async () => {
  const old = deferred();
  impactRead.mockReturnValueOnce(old.promise).mockResolvedValueOnce({ data: impact(43) });
  render(<StaffDepartureImpact context={context()} />);
  await open();
  choose();
  load();
  choose(43);
  expect(result()).toBeNull();
  expect(impactReads()).toHaveLength(1);
  load();
  await screen.findByText(/직원 #43.*비활성.*조회 시각/);
  await act(async () => old.resolve(impact()));
  expect(screen.queryByText(/직원 #42.*조회 시각/)).toBeNull();
  expect(screen.getByText(/직원 #43.*조회 시각/)).toBeTruthy();
});
it('clears counts when changing target or closing; late closed-panel responses never appear on reopen', async () => {
  render(<StaffDepartureImpact context={context()} />);
  await open();
  choose();
  load();
  await screen.findByText(/조회 시각/);
  choose(43);
  expect(result()).toBeNull();
  choose();
  const pending = deferred();
  impactRead.mockReturnValueOnce(pending.promise);
  load();
  fireEvent.click(screen.getByRole('button', { name: '퇴사·인계 전 확인 접기' }));
  await act(async () => pending.resolve(impact()));
  await open();
  expect(result()).toBeNull();
  expect(impactReads()).toHaveLength(2);
});
it('invalidates reads across version/org changes and unmount', async () => {
  const pending = deferred();
  impactRead.mockReturnValueOnce(pending.promise);
  const view = render(<StaffDepartureImpact context={context()} />);
  await open();
  choose();
  load();
  api.get.mockImplementation((url: string) =>
    url === '/enterprise/members' ? Promise.resolve(roster(members, null, 4)) : impactRead(url),
  );
  view.rerender(<StaffDepartureImpact context={context('admin', 4)} />);
  await act(async () => pending.resolve(impact()));
  await open();
  expect(result()).toBeNull();
  expect(impactReads()).toHaveLength(1);
  choose();
  impactRead.mockResolvedValue({ data: { ...impact(), organizationVersion: 4 } });
  load();
  await screen.findByText(/조회 시각/);
  view.rerender(<StaffDepartureImpact context={context('admin', 4, 8)} />);
  await open();
  expect(result()).toBeNull();
  const unmounted = deferred();
  impactRead.mockReturnValueOnce(unmounted.promise);
  choose();
  load();
  view.unmount();
  await act(async () => unmounted.resolve({ ...impact(), organizationId: 8, organizationVersion: 4 }));
  render(<StaffDepartureImpact context={context('admin', 4, 8)} />);
  await open();
  expect(result()).toBeNull();
});
it('integrates only the fetched staff list and remounts without fetching impact on context reload', async () => {
  api.get.mockImplementation((url: string) =>
    Promise.resolve({
      data:
        url === '/enterprise/context'
          ? context()
          : url === '/enterprise/members'
          ? { organizationVersion: 3, entries: members, nextAfterId: null }
          : url.endsWith('/departure-impact')
          ? impact()
          : null,
    }),
  );
  render(
    <MemoryRouter initialEntries={['/organization/handover']}>
      <Routes>
        <Route path="/organization/:section" element={<Enterprise />} />
      </Routes>
    </MemoryRouter>,
  );
  await screen.findByRole('button', { name: '퇴사·인계 전 확인 열기' });
  await open();
  expect(await screen.findAllByRole('option', { name: /employee-/ })).toHaveLength(2);
  choose();
  load();
  await screen.findByText(/조회 시각/);
  fireEvent.click(screen.getByRole('button', { name: '조직 이동 열기' }));
  await waitFor(() =>
    expect(screen.getByRole('button', { name: '조직·버전 다시 불러오기' })).toHaveProperty('disabled', false),
  );
  fireEvent.click(screen.getByRole('button', { name: '조직·버전 다시 불러오기' }));
  await waitFor(() => expect(screen.getByRole('button', { name: '퇴사·인계 전 확인 열기' })).toBeTruthy());
  await open();
  expect(result()).toBeNull();
  expect(api.get.mock.calls.filter(call => call[0].endsWith('/departure-impact'))).toHaveLength(1);
});

it('keeps detailed caveats folded in an accessible region without requesting on disclosure', async () => {
  render(<StaffDepartureImpact context={context()} />);
  expect(screen.getByRole('region', { name: '퇴사·인계 영향 확인' })).toBeTruthy();
  await open();
  const disclosure = screen.getByText('집계 기준과 제외 범위').closest('details');
  expect(disclosure.open).toBe(false);
  expect(screen.getByText(/건수만 확인하며/).closest('details')).toBeNull();
  expect(screen.getByText(/실행 승인이 아닙니다/).closest('details')).toBeNull();
  expect(screen.getByText(/고아 관계/).closest('details')).toBe(disclosure);
  expect(screen.getByText(/개인 저장 보기·기존 대시보드 게시\/공유·별도 BI 조직/).closest('details')).toBe(disclosure);
  fireEvent.click(screen.getByText('집계 기준과 제외 범위'));
  expect(impactReads()).toHaveLength(0);
});

it('links the member explanation outside the control row so it cannot offset input/button alignment', async () => {
  render(<StaffDepartureImpact context={context()} />);
  await open();
  const select = screen.getByLabelText('영향 확인 직원');
  const button = screen.getByRole('button', { name: '영향 건수 조회' });
  const explanation = screen.getByText('직원 2명을 불러왔습니다.');
  expect(select.getAttribute('aria-describedby')).toBe(explanation.id);
  expect(explanation.tagName).toBe('P');
  expect(button.parentElement.contains(select)).toBe(true);
  expect(button.parentElement.contains(explanation)).toBe(false);
});

const twenty = Array.from({ length: 20 }, (_, index) => member(42 + index));
const search = (q: string) => {
  fireEvent.change(screen.getByLabelText('직원 찾기'), { target: { value: q } });
  fireEvent.submit(screen.getByRole('form', { name: '영향 확인 직원 찾기' }));
};

it('finds somebody past the first page by search, without leaving the screen', async () => {
  impactRead.mockResolvedValue({ data: impact(99) });
  api.get.mockImplementation((url: string, query: { q?: string }) =>
    url !== '/enterprise/members'
      ? impactRead(url)
      : Promise.resolve(query.q === 'employee-99' ? roster([member(99)]) : roster(twenty, 61)),
  );
  render(<StaffDepartureImpact context={context()} />);
  await open();
  expect(screen.queryByRole('option', { name: /employee-99/ })).toBeNull();
  search(' employee-99 ');
  await screen.findByRole('option', { name: /employee-99/ });
  expect(screen.queryByRole('option', { name: /employee-42/ })).toBeNull();
  choose(99);
  load();
  await screen.findByText(/직원 #99.*조회 시각/);
  expect(rosterReads()).toEqual([{}, { q: 'employee-99' }]);
});

it('adds the next page of the same search and stops at the last one', async () => {
  api.get.mockImplementation((url: string, query: { afterId?: number }) =>
    Promise.resolve(query.afterId === 61 ? roster([member(61), member(70)]) : roster(twenty, 61)),
  );
  render(<StaffDepartureImpact context={context()} />);
  await open();
  search('ops');
  fireEvent.click(await screen.findByRole('button', { name: '다음 20명 더 보기' }));
  await screen.findByRole('option', { name: /employee-70/ });
  expect(screen.getAllByRole('option', { name: /employee-61/ })).toHaveLength(1);
  expect(rosterReads()[2]).toEqual({ afterId: 61, q: 'ops' });
  expect(screen.queryByRole('button', { name: '다음 20명 더 보기' })).toBeNull();
});

it('keeps the chosen person and their counts through a search that does not match them', async () => {
  render(<StaffDepartureImpact context={context()} />);
  await open();
  choose();
  load();
  await screen.findByText(/조회 시각/);
  api.get.mockResolvedValueOnce(roster([]));
  search('nobody');
  await screen.findByText(/찾는 직원이 없습니다/);
  expect(screen.getByLabelText('영향 확인 직원')).toHaveProperty('value', '42');
  expect(screen.getByText(/직원 #42.*조회 시각/)).toBeTruthy();
});

it('keeps the newest state read for the chosen person, not the one they were chosen with', async () => {
  render(<StaffDepartureImpact context={context()} />);
  await open();
  choose();
  api.get.mockResolvedValueOnce(roster([member(42, false)]));
  search('42');
  await screen.findByRole('option', { name: '#42 · employee-42 · 비활성' });
  api.get.mockResolvedValueOnce(roster([]));
  search('nobody');
  await screen.findByText(/찾는 직원이 없습니다/);
  expect(screen.getByRole('option', { name: '#42 · employee-42 · 비활성' })).toBeTruthy();
});
it('drops the answer to an older search', async () => {
  const old = deferred();
  render(<StaffDepartureImpact context={context()} />);
  await open();
  api.get.mockReturnValueOnce(old.promise);
  search('old');
  api.get.mockResolvedValueOnce(roster([member(50)]));
  search('new');
  await screen.findByRole('option', { name: /employee-50/ });
  await act(async () => old.resolve(roster([member(51)]).data));
  expect(screen.queryByRole('option', { name: /employee-51/ })).toBeNull();
  expect(screen.getByRole('option', { name: /employee-50/ })).toBeTruthy();
});

it('says why the staff could not be read and reads them again on the next search', async () => {
  api.get.mockRejectedValueOnce({ response: { status: 503 } });
  render(<StaffDepartureImpact context={context()} />);
  openOnly();
  await screen.findByRole('alert');
  search('');
  await screen.findByRole('option', { name: /employee-42/ });
  expect(screen.queryByRole('alert')).toBeNull();
});

it('reads the counts at the version the staff list was read at', async () => {
  api.get.mockImplementation((url: string) =>
    Promise.resolve(
      url === '/enterprise/members' ? roster(members, null, 5) : { data: { ...impact(), organizationVersion: 5 } },
    ),
  );
  render(<StaffDepartureImpact context={context()} />);
  await open();
  choose();
  load();
  await screen.findByText(/버전 5 · 조회 시각/);
  api.get.mockRejectedValueOnce({ response: { status: 503 } });
  search('ops');
  await screen.findByRole('alert');
  load();
  await screen.findByText(/버전 5 · 조회 시각/);
});
