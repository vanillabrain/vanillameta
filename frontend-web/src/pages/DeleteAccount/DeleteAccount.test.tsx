import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { AuthContext } from '@/contexts/AuthContext';
import ko from '@/i18n/locales/ko';
import DeleteAccount from './DeleteAccount';

const text = ko.deleteAccount;
const api = vi.hoisted(() => ({ getDeletionBlockers: vi.fn(), deleteUser: vi.fn() }));
const alert = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('@/api/authService', () => ({ default: api }));
vi.mock('react-alert', () => ({ useAlert: () => alert }));
vi.mock('@/api/personalLibraryService', () => ({ personalLibrarySessionScope: () => 'mina:1' }));
vi.mock('react-i18next', async () => {
  const { default: words } = await import('@/i18n/locales/ko');
  const t = (key: string, values: Record<string, unknown> = {}) =>
    String(key.split('.').reduce((node: any, part) => node[part], words)).replace(/{{(\w+)}}/g, (_, name) =>
      String(values[name]),
    );
  return { useTranslation: () => ({ t }) };
});

const forgetUserState = vi.fn();
const left = (holdings: Record<string, number>, inOrganization = false, needsOrganization = false) => ({
  data: { inOrganization, needsOrganization, holdings },
});
const open = () =>
  render(
    <AuthContext.Provider value={{ userState: { userId: 'minayoon', userEmail: null }, forgetUserState } as never}>
      <MemoryRouter initialEntries={['/account/delete']}>
        <Routes>
          <Route path="/account/delete" element={<DeleteAccount />} />
          <Route path="/login" element={<p>로그인 화면</p>} />
        </Routes>
      </MemoryRouter>
    </AuthContext.Provider>,
  );
const confirm = async () => {
  fireEvent.change(await screen.findByLabelText(text.password), { target: { value: 'Synthetic!12' } });
  fireEvent.click(screen.getByRole('button', { name: text.submit }));
  const dialog = await screen.findByRole('alertdialog', { name: '‘minayoon’ 계정 삭제' });
  fireEvent.click(within(dialog).getByRole('button', { name: '삭제' }));
};

beforeEach(() => {
  localStorage.setItem('accessToken', JSON.stringify('token'));
  api.getDeletionBlockers.mockResolvedValue(left({}));
  api.deleteUser.mockResolvedValue({ data: 'success' });
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  localStorage.clear();
});

it('links every kind that is left to where it is cleared, and offers no deletion', async () => {
  api.getDeletionBlockers.mockResolvedValue(left({ sources: 2, reports: 1 }, true));
  open();
  const row = async (name: string) => (await screen.findByText(name)).closest('li') as HTMLElement;
  expect((await row(text.holdings.sources)).textContent).toContain('2개');
  const target = (name: string) => screen.getByRole('link', { name: `${name} ${text.openLink}` }).getAttribute('href');
  expect(target(text.holdings.sources)).toBe('/data');
  expect(target(text.holdings.reports)).toBe('/reports');
  expect(target(text.holdings.organization)).toBe('/organization/handover');
  expect(screen.queryByLabelText(text.password)).toBeNull();
});

it('offers the deletion once a new check finds nothing left', async () => {
  api.getDeletionBlockers.mockResolvedValueOnce(left({ reports: 1 }));
  open();
  fireEvent.click(await screen.findByRole('button', { name: text.recheck }));
  expect(await screen.findByLabelText(text.password)).toBeTruthy();
  expect(screen.queryByText(text.holdings.reports)).toBeNull();
});

it('sends a person outside the organization only to screens that are open to them', async () => {
  api.getDeletionBlockers.mockResolvedValue(left({ sources: 1, reports: 1 }, false, true));
  open();
  expect(await screen.findByText(text.hints.needsOrganization)).toBeTruthy();
  expect(screen.getAllByRole('link').map(link => link.getAttribute('href'))).toEqual(['/reports']);
});

it('does not hide a kind this screen does not know', async () => {
  api.getDeletionBlockers.mockResolvedValue(left({ somethingNew: 1 }));
  open();
  expect(await screen.findByText('somethingNew')).toBeTruthy();
  expect(screen.queryByLabelText(text.password)).toBeNull();
});

it('deletes the account after the dialog and signs out', async () => {
  open();
  await confirm();
  expect(await screen.findByText('로그인 화면')).toBeTruthy();
  expect(api.deleteUser).toHaveBeenCalledWith({ password: 'Synthetic!12' });
  expect(localStorage.getItem('accessToken')).toBeNull();
  expect(forgetUserState).toHaveBeenCalled();
});

it('keeps the person signed in after a wrong password', async () => {
  api.deleteUser.mockResolvedValue({ data: 'Unauthorized' });
  open();
  await confirm();
  expect(await screen.findByText(text.wrongPassword)).toBeTruthy();
  expect(localStorage.getItem('accessToken')).not.toBeNull();
});

it('shows what was added meanwhile when the server refuses', async () => {
  api.getDeletionBlockers.mockResolvedValueOnce(left({})).mockResolvedValue(left({ reports: 1 }));
  api.deleteUser.mockRejectedValue({ response: { status: 409 }, message: '보고서 1개가 남아 있습니다.' });
  open();
  await confirm();
  expect(await screen.findByText('보고서 1개가 남아 있습니다.')).toBeTruthy();
  expect(await screen.findByText(text.holdings.reports)).toBeTruthy();
});

it('does not claim a result when the answer is lost', async () => {
  api.deleteUser.mockRejectedValue(new Error('Network Error'));
  open();
  await confirm();
  expect(await screen.findByText(text.unknown)).toBeTruthy();
});

it('does not offer the deletion when the check failed', async () => {
  api.getDeletionBlockers.mockRejectedValue(new Error('Network Error'));
  open();
  expect(await screen.findByText(text.loadFailed)).toBeTruthy();
  await waitFor(() => expect(screen.queryByLabelText(text.password)).toBeNull());
});
