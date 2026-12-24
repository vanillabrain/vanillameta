import React, { useContext, useEffect, useState } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AuthContext, AuthProvider } from '@/contexts/AuthContext';
import { LoadingContext } from '@/contexts/LoadingContext';
import { setToken } from '@/helpers/authHelper';
import authService from '@/api/authService';
import { ProtectedRoute } from './ProtectedRoute';

vi.mock('@/api/authService', () => ({ default: { getUserInfo: vi.fn() } }));
vi.mock('react-alert', () => ({ useAlert: () => ({ error: vi.fn() }) }));

const token = (id: number, issued = 1) =>
  `h.${btoa(JSON.stringify({ accessKeyData: { id, authVersion: 0 }, iat: issued }))}.s`;

const read = vi.fn<() => Promise<string>>();

/** Written the way a page is when nobody thinks of accounts: it loads once and keeps what is typed. */
function NaivePage() {
  const [rows, setRows] = useState('');
  const [draft, setDraft] = useState('');
  const { userState } = useContext(AuthContext);
  useEffect(() => {
    void read().then(setRows);
  }, []);
  return (
    <>
      <p>{rows}</p>
      <p data-testid="who">{userState.userId ?? 'nobody'}</p>
      <input aria-label="draft" value={draft} onChange={event => setDraft(event.target.value)} />
    </>
  );
}

const answer = () => {
  const { id } = JSON.parse(atob(localStorage.getItem('accessToken')?.split('.')[1] ?? '')).accessKeyData;
  return Promise.resolve({ status: 200, data: { data: { userId: `person ${id}`, email: `${id}@example.com` } } }) as never;
};
const who = () => screen.getByTestId('who').textContent;
let client: QueryClient;
const open = () =>
  render(
    <QueryClientProvider client={client}>
      <AuthProvider>
        <LoadingContext.Provider value={{ showLoading: () => undefined, hideLoading: () => undefined } as never}>
          <MemoryRouter>
            <ProtectedRoute>
              <NaivePage />
            </ProtectedRoute>
          </MemoryRouter>
        </LoadingContext.Provider>
      </AuthProvider>
    </QueryClientProvider>,
  );
const signIn = async (value: string, renewal = false) => {
  await act(async () => {
    setToken(value, renewal);
    window.dispatchEvent(new Event('storage'));
  });
};
const draft = () => (screen.getByLabelText('draft') as HTMLInputElement).value;

beforeEach(() => {
  client = new QueryClient();
  read.mockReset();
  vi.mocked(authService.getUserInfo).mockReset().mockImplementation(answer);
});
afterEach(() => {
  cleanup();
  localStorage.clear();
});

it('shows another account nothing the previous one loaded, typed or cached', async () => {
  setToken(token(1));
  read.mockResolvedValueOnce('rows of account 1').mockResolvedValueOnce('rows of account 2');
  open();
  await screen.findByText('rows of account 1');
  fireEvent.change(screen.getByLabelText('draft'), { target: { value: 'secret of account 1' } });
  client.setQueryData(['widgets'], ['widget of account 1']);

  await signIn(token(2));

  await screen.findByText('rows of account 2');
  expect(screen.queryByText('rows of account 1')).toBeNull();
  expect(draft()).toBe('');
  expect(client.getQueryData(['widgets'])).toBeUndefined();
});

it.each([
  ['a renewed token', true],
  ['the same account signing in again', false],
])('keeps the screen and unsaved text for %s', async (_, renewal) => {
  setToken(token(3));
  read.mockResolvedValue('rows of account 3');
  open();
  await screen.findByText('rows of account 3');
  fireEvent.change(screen.getByLabelText('draft'), { target: { value: 'unsaved' } });

  await signIn(token(3, 2), renewal);

  expect(draft()).toBe('unsaved');
  expect(read).toHaveBeenCalledTimes(1);
});

it('forgets cached answers when another account signs in after the page was left', async () => {
  setToken(token(4));
  read.mockResolvedValue('rows');
  open();
  await screen.findByText('rows');
  client.setQueryData(['widgets'], ['widget of account 4']);
  cleanup();

  setToken(token(5));
  open();
  await screen.findByText('rows');

  expect(client.getQueryData(['widgets'])).toBeUndefined();
});

it('shows who is signed in now, not who was, even when the previous answer comes late', async () => {
  let late: (value: unknown) => void = () => undefined;
  setToken(token(6));
  read.mockResolvedValue('rows');
  vi.mocked(authService.getUserInfo)
    .mockImplementationOnce(answer)
    .mockReturnValueOnce(new Promise(resolve => (late = resolve)) as never);
  open();
  await screen.findByText('person 6');

  await signIn(token(7));
  expect(who()).toBe('nobody');
  await signIn(token(8));
  await screen.findByText('person 8');
  await act(async () => late({ status: 200, data: { data: { userId: 'person 7', email: '' } } }));

  expect(who()).toBe('person 8');
});
