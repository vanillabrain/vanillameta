import React from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import Organizations from './index';

const orgGet = vi.hoisted(() => vi.fn());
vi.mock('./governanceApi', () => ({
  orgGet,
  orgPost: vi.fn(),
  assertOrganizationRequest: vi.fn(),
  organizationAuthEvent: () => false,
  organizationSessionFence: () => () => undefined,
  organizationError: () => '오류',
}));

const show = (rows: { id: number; name: string; role: string }[]) => {
  orgGet.mockImplementation(async (path: string) => (path === '' ? rows : [{ dashboardId: 3, title: '월 매출' }]));
  render(
    <MemoryRouter>
      <Organizations />
    </MemoryRouter>,
  );
  return screen.getByLabelText('내 조직') as HTMLSelectElement;
};
afterEach(cleanup);

it('opens the only organization without asking', async () => {
  const choice = show([{ id: 7, name: '회사', role: 'viewer' }]);
  expect((await screen.findByRole('link', { name: '월 매출' })).getAttribute('href')).toBe('/organizations/7/dashboard/3');
  expect(choice.value).toBe('7');
});

it('asks when there are several', async () => {
  const choice = show([
    { id: 7, name: '회사', role: 'viewer' },
    { id: 8, name: '다른 회사', role: 'viewer' },
  ]);
  await waitFor(() => expect(choice.options.length).toBe(3));
  expect(choice.value).toBe('');
  expect(screen.queryByRole('link', { name: '월 매출' })).toBeNull();
});
