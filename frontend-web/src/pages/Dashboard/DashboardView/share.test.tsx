import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import i18n from '@/i18n';
import DashboardView from './index';
import { AuthContext } from '@/contexts/AuthContext';
import { LoadingContext } from '@/contexts/LoadingContext';

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), error: vi.fn() }));
vi.mock('@/helpers/apiHelper', () => ({ get: api.get, post: api.post, put: vi.fn(), del: vi.fn() }));
vi.mock('react-alert', () => ({ useAlert: () => ({ error: api.error, success: vi.fn() }) }));
vi.mock('@/seo/Seo', () => ({ default: () => null }));
vi.mock('../Components/DashboardAnalysis', () => ({ default: ({ children }: any) => <>{children}</> }));

const refusal = (status: number, data: unknown) => ({ response: { status, data: { success: false, code: status, data } } });
const shareSwitch = () => screen.findByRole('switch', { name: '링크를 통한 읽기를 허용합니다.' });
// The switch is drawn again when its state changes, so it is looked up every time.
const expectShared = (value: boolean) =>
  waitFor(async () => expect((await shareSwitch()).getAttribute('aria-checked')).toBe(String(value)), { timeout: 4000 });

let shared: boolean;
async function openShare(initiallyShared: boolean) {
  shared = initiallyShared;
  api.get.mockImplementation(async (path: string) =>
    path.endsWith('/reuse-access')
      ? { data: { status: 'SUCCESS', data: { allowReuse: false } } }
      : {
          data: {
            status: 'SUCCESS',
            data: {
              id: 7,
              title: '매출',
              widgets: [],
              layout: [],
              analysisDefinition: '{}',
              updatedAt: '2026-10-18',
              shareYn: shared ? 'Y' : 'N',
              uuid: 'link-7',
              endDate: shared ? '2099-12-31T14:59:59.999Z' : null,
              access: { owned: true, edit: true, publish: true },
            },
          },
        },
  );
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <AuthContext.Provider value={{ userState: { userId: 'actor' } } as any}>
        <LoadingContext.Provider value={{ showLoading: vi.fn(), hideLoading: vi.fn() } as any}>
          <MemoryRouter initialEntries={['/dashboard/7']}>
            <Routes>
              <Route path="/dashboard/:dashboardId" element={<DashboardView />} />
            </Routes>
          </MemoryRouter>
        </LoadingContext.Provider>
      </AuthContext.Provider>
    </QueryClientProvider>,
  );
  await userEvent.click(await screen.findByRole('button', { name: shared ? '공유중' : '공유' }));
  if (!shared) fireEvent.change(await screen.findByLabelText('공유 기한:'), { target: { value: '2099-12-31' } });
  return shareSwitch();
}

beforeEach(async () => {
  vi.resetAllMocks();
  await i18n.changeLanguage('ko');
});
afterEach(cleanup);

it.each([
  ['a refusal in one sentence', '현재 등급에서는 공개 공유할 수 없습니다.'],
  ['a refusal with a code', { code: 'ROLE_FORBIDDEN', message: '현재 등급에서는 공개 공유할 수 없습니다.' }],
])('says why a dashboard share was refused: %s', async (_name, data) => {
  const toggle = await openShare(false);
  api.post.mockRejectedValueOnce(refusal(403, data));
  await userEvent.click(toggle);
  await waitFor(() =>
    expect(api.error).toHaveBeenCalledWith('공유를 켜지 못했습니다. 현재 등급에서는 공개 공유할 수 없습니다.'),
  );
  await expectShared(false);
});

it('asks to try again when the server fails, without the technical text', async () => {
  const toggle = await openShare(false);
  api.post.mockRejectedValueOnce(refusal(500, 'Internal server error'));
  await userEvent.click(toggle);
  await waitFor(() => expect(api.error).toHaveBeenCalledWith('공유를 켜지 못했습니다. 다시 시도해 주세요.'));
});

it('does not claim that the share stayed off when no answer arrived', async () => {
  const toggle = await openShare(false);
  api.post.mockRejectedValueOnce({ message: 'timeout of 10000ms exceeded' });
  await userEvent.click(toggle);
  await waitFor(() =>
    expect(api.error).toHaveBeenCalledWith('공유가 켜졌는지 확인하지 못했습니다. 화면을 새로 고쳐 확인해 주세요.'),
  );
});

it('warns that the link may still open when turning a share off fails', async () => {
  const toggle = await openShare(true);
  api.post.mockRejectedValueOnce({ message: 'Network Error' });
  await userEvent.click(toggle);
  await waitFor(() =>
    expect(api.error).toHaveBeenCalledWith('공유를 끄지 못했습니다. 링크가 아직 열려 있을 수 있습니다. 다시 시도해 주세요.'),
  );
  await expectShared(true);
});

it('says why turning a share off was refused', async () => {
  const toggle = await openShare(true);
  api.post.mockRejectedValueOnce(refusal(403, '현재 등급으로는 이 작업을 할 수 없습니다.'));
  await userEvent.click(toggle);
  await waitFor(() =>
    expect(api.error).toHaveBeenCalledWith(
      '공유를 끄지 못했습니다. 링크가 아직 열려 있을 수 있습니다. 현재 등급으로는 이 작업을 할 수 없습니다.',
    ),
  );
});

it('says nothing when the share is turned off', async () => {
  const toggle = await openShare(true);
  api.post.mockImplementationOnce(async () => {
    shared = false;
    return { status: 201 };
  });
  await userEvent.click(toggle);
  await expectShared(false);
  expect(api.error).not.toHaveBeenCalled();
});

it('says nothing when the share is turned on', async () => {
  const toggle = await openShare(false);
  api.post.mockImplementationOnce(async () => {
    shared = true;
    return { status: 201 };
  });
  await userEvent.click(toggle);
  await expectShared(true);
  expect(api.post).toHaveBeenCalledWith('/share-url/share-on/7', { userId: 'actor', endDate: '12/31/2099' });
  expect(api.error).not.toHaveBeenCalled();
});
