import React from 'react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import i18n from '@/i18n';
import SettingsLayout from './index';

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), del: vi.fn() }));
vi.mock('@/helpers/apiHelper', () => api);

const serve = (role: string | null, mode = 'managed') =>
  api.get.mockResolvedValue({
    data: {
      organization: role && { id: 7, name: '회사', version: 1 },
      membership: role && { userId: 42, role, team: '' },
      mode,
    },
  });
const show = () =>
  render(
    <MemoryRouter initialEntries={['/account']}>
      <Routes>
        <Route element={<SettingsLayout />}>
          <Route path="/account" element={<p>내 정보 화면</p>} />
          <Route path="/ai-connections" element={<p>외부 AI 연결 화면</p>} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
const entries = () => screen.getAllByRole('link').map(link => link.getAttribute('href'));

const EVERYONE = ['/account', '/ai-connections', '/organization', '/organization/handover'];
const MEMBERS = [
  '/account',
  '/organization/notifications',
  '/organization/received',
  '/ai-connections',
  '/organization',
  '/organization/classifications',
  '/organization/handover',
];

beforeEach(async () => {
  api.get.mockReset();
  await i18n.changeLanguage('ko');
});
afterEach(cleanup);

it.each([
  ['open', EVERYONE],
  ['managed', EVERYONE.filter(to => to !== '/ai-connections')],
])('offers a person without an organization on a server in the %s mode only what they can open', async (mode, expected) => {
  serve(null, mode);
  show();
  await waitFor(() => expect(entries()).toEqual(expected));
});

it('keeps to the common entries when the organization cannot be read', async () => {
  api.get.mockRejectedValue(new Error('offline'));
  show();
  await waitFor(() => expect(api.get).toHaveBeenCalledTimes(1));
  expect(entries()).toEqual(EVERYONE);
});

it('leaves the administration entries out for an editor', async () => {
  serve('editor');
  show();
  await waitFor(() => expect(entries()).toEqual(MEMBERS));
});

it.each([
  ['managed', true],
  ['open', false],
])('an administrator of a server in the %s mode sees the AI settings: %s', async (mode, shown) => {
  serve('admin', mode);
  show();
  await waitFor(() => expect(entries()).toContain('/organization/members'));
  expect(entries().includes('/ai-settings')).toBe(shown);
});

it('moves to the screen chosen in the list that narrow screens use', async () => {
  serve('editor');
  show();
  const list = screen.getByRole('combobox', { name: '설정' }) as HTMLSelectElement;
  expect(list.value).toBe('/account');
  fireEvent.change(list, { target: { value: '/ai-connections' } });
  await screen.findByText('외부 AI 연결 화면');
});
