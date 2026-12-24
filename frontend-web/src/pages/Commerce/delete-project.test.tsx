import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import Commerce from './index';

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), postForm: vi.fn(), put: vi.fn(), del: vi.fn() }));
vi.mock('@/helpers/apiHelper', () => api);
vi.mock('@/pages/Dashboard/Components/AiDashboardPanel', () => ({ default: () => null }));
vi.mock('echarts-for-react', () => ({ default: () => null }));
vi.mock('@/components/PageTitleBox', () => ({
  default: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('@/seo/Seo', () => ({ default: () => null }));

const report = {
  project: { id: 7, name: '12월 정산' },
  summary: { paymentTotal: 100, refundTotal: 10, netCollected: 90, paidOrders: 2, refundedOrders: 1, refundOrderRate: 0.5 },
  daily: [{ date: '2024-01-31', paymentTotal: 100, refundTotal: 10, netCollected: 90 }],
  channels: [{ channel: 'direct', paymentTotal: 100, refundTotal: 10, netCollected: 90 }],
  reasons: [{ reason: 'damaged', refundTotal: 10, refunds: 1 }],
  orders: [],
};
let projects: { id: number; name: string }[];
beforeEach(() => {
  projects = [
    { id: 7, name: '12월 정산' },
    { id: 8, name: '11월 정산' },
  ];
  api.get.mockImplementation(async (url: string) => ({
    data: { status: 'SUCCESS', data: url === '/commerce' ? projects : report },
  }));
  api.del.mockImplementation(async () => {
    projects = projects.filter(project => project.id !== 7);
  });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
const open = async (path = '/commerce/7') => {
  render(
    <MemoryRouter initialEntries={[path]}>
      <Link to="/data">데이터로 이동</Link>
      <Routes>
        <Route path="/data" element={<p>데이터 화면</p>} />
        <Route path="/commerce" element={<Commerce />} />
        <Route path="/commerce/:projectId" element={<Commerce />} />
      </Routes>
    </MemoryRouter>,
  );
  await screen.findAllByText('11월 정산');
};
const confirm = async () => {
  fireEvent.click(await screen.findByRole('button', { name: '프로젝트 삭제' }));
  const dialog = await screen.findByRole('alertdialog', { name: '‘12월 정산’ 삭제' });
  fireEvent.click(within(dialog).getByRole('button', { name: '삭제' }));
};

it('deletes the open project and returns to the list without it', async () => {
  await open();
  await confirm();
  await waitFor(() => expect(screen.queryByText('12월 정산')).toBeNull());
  expect(api.del.mock.calls[0][0]).toBe('/commerce/7');
  expect(screen.getByText('내 프로젝트')).toBeTruthy();
  expect(screen.getByRole('button', { name: '11월 정산' })).toBeTruthy();
});

it('keeps the project on screen and shows the reason when it could not be deleted', async () => {
  await open();
  api.del.mockRejectedValueOnce({ response: { status: 503, data: { message: '파일을 지우지 못했습니다.' } } });
  await confirm();
  expect(await screen.findByText('파일을 지우지 못했습니다.')).toBeTruthy();
  expect(screen.getAllByText('12월 정산').length).toBeGreaterThan(0);
});

it('treats a project that was already gone as deleted', async () => {
  await open();
  api.del.mockImplementationOnce(async () => {
    projects = projects.filter(project => project.id !== 7);
    throw { response: { status: 404 } };
  });
  await confirm();
  await waitFor(() => expect(screen.queryByText('12월 정산')).toBeNull());
  expect(screen.getByText('내 프로젝트')).toBeTruthy();
});

it('says so when the answer is lost, and drops the reason when another project is opened', async () => {
  await open();
  api.del.mockRejectedValueOnce(new Error('timeout'));
  await confirm();
  expect(await screen.findByText(/삭제됐는지 확인하지 못했습니다/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText('프로젝트'), { target: { value: '8' } });
  await waitFor(() => expect(screen.queryByText(/삭제됐는지 확인하지 못했습니다/)).toBeNull());
});

it('leaves another project open when the deletion ends after switching to it', async () => {
  await open();
  let fail: (reason: unknown) => void = () => undefined;
  api.del.mockImplementationOnce(() => new Promise((_, reject) => (fail = reject)));
  await confirm();
  await screen.findByText('삭제하는 중…');
  fireEvent.change(screen.getByLabelText('프로젝트'), { target: { value: '8' } });
  await waitFor(() => expect(screen.queryByText('삭제하는 중…')).toBeNull());
  fail({ response: { status: 503, data: { message: '파일을 지우지 못했습니다.' } } });
  await waitFor(() =>
    expect((screen.getByRole('button', { name: '프로젝트 삭제' }) as HTMLButtonElement).disabled).toBe(false),
  );
  expect(screen.queryByText('파일을 지우지 못했습니다.')).toBeNull();
  expect((screen.getByLabelText('프로젝트') as HTMLSelectElement).value).toBe('8');
});

it('only drops the deleted project from the list when another one is open by then', async () => {
  await open();
  let finish: () => void = () => undefined;
  api.del.mockImplementationOnce(() => new Promise<void>(resolve => (finish = resolve)));
  await confirm();
  fireEvent.change(screen.getByLabelText('프로젝트'), { target: { value: '8' } });
  await waitFor(() => expect(screen.queryByText('삭제하는 중…')).toBeNull());
  projects = projects.filter(project => project.id !== 7);
  finish();
  await waitFor(() => expect(screen.queryByRole('option', { name: '12월 정산' })).toBeNull());
  expect((screen.getByLabelText('프로젝트') as HTMLSelectElement).value).toBe('8');
  expect(screen.queryByText(/찾을 수 없거나/)).toBeNull();
});

it('does not pull a person back who left the page during the deletion', async () => {
  await open();
  let finish: () => void = () => undefined;
  api.del.mockImplementationOnce(() => new Promise<void>(resolve => (finish = resolve)));
  await confirm();
  await screen.findByText('삭제하는 중…');
  fireEvent.click(screen.getByText('데이터로 이동'));
  await screen.findByText('데이터 화면');
  await act(async () => finish());
  expect(screen.getByText('데이터 화면')).toBeTruthy();
});

it('has no delete button before a project is opened', async () => {
  await open('/commerce');
  expect(screen.queryByRole('button', { name: '프로젝트 삭제' })).toBeNull();
});
