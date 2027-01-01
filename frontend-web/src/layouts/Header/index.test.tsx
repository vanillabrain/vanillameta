import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import Header from './index';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'ko', changeLanguage: vi.fn() } }),
}));
vi.mock('./Logo', () => ({ default: () => null }));
vi.mock('@/components/comments/CommentNotificationBell', () => ({
  default: () => null,
  CommentNotificationProvider: ({ children }: React.PropsWithChildren) => <>{children}</>,
}));
vi.mock('@/components/user/ProfileViewButton', () => ({ default: () => null }));
afterEach(cleanup);

const Here = () => {
  const { pathname, search } = useLocation();
  return <output>{pathname + search}</output>;
};

it.each([
  [/^nav\.artifacts/, '/ai-artifacts/new'],
  ['nav.dashboard', '/dashboard/create?createType=dashboard'],
  ['nav.widget', '/widget/create'],
  ['data.source', '/data/source/create'],
  ['data.dataset', '/data/set/create'],
])('makes %s from the + menu', (name, destination) => {
  render(
    <MemoryRouter>
      <Header />
      <Routes>
        <Route path="*" element={<Here />} />
      </Routes>
    </MemoryRouter>,
  );
  fireEvent.keyDown(screen.getByRole('button', { name: 'common.addMenu' }), { key: 'Enter' });
  fireEvent.click(screen.getByRole('menuitem', { name }));
  expect(screen.getByText(destination)).toBeTruthy();
});
