import React, { useContext, useEffect } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { AuthContext, AuthProvider } from '@/contexts/AuthContext';
import ProfileViewButton from './ProfileViewButton';

const api = vi.hoisted(() => ({ getUserInfo: vi.fn() }));
vi.mock('@/api/authService', () => ({ default: api }));
vi.mock('react-alert', () => ({ useAlert: () => ({}) }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/components/user/ProfileModify', () => ({ default: () => null }));
vi.mock('@/components/user/Logout', () => ({ default: () => null }));
afterEach(cleanup);

const SignedIn = ({ children }: React.PropsWithChildren) => {
  const { getUserState } = useContext(AuthContext);
  useEffect(() => void getUserState(), []);
  return <>{children}</>;
};

it('shows whose account it is and closes after a link in it is used', async () => {
  api.getUserInfo.mockResolvedValue({
    status: 200,
    data: { data: { userId: 'minayoon', email: 'mina@example.com' }, message: 'success' },
  });
  render(
    <MemoryRouter>
      <AuthProvider>
        <SignedIn>
          <ProfileViewButton />
        </SignedIn>
      </AuthProvider>
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'profile.menu' }));
  expect(await screen.findByText('minayoon')).toBeTruthy();
  expect(screen.getByText('mina@example.com')).toBeTruthy();
  fireEvent.click(screen.getByRole('link', { name: 'deleteAccount.menu' }));
  await waitFor(() => expect(screen.queryByText('mina@example.com')).toBeNull());
});
