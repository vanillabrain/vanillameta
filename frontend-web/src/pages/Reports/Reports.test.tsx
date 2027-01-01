import React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import Reports from './Reports';

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), del: vi.fn() }));
vi.mock('@/helpers/apiHelper', () => api);
vi.mock('@/api/personalLibraryService', () => ({ personalLibrarySessionScope: () => 'me' }));

const OPEN = '11111111-1111-4111-8111-111111111111';
const CLOSED = '22222222-2222-4222-8222-222222222222';
const updatedAt = '2026-12-01T00:00:00.000Z';
let stored: string[];
beforeEach(() => {
  stored = [OPEN, CLOSED];
  api.get.mockImplementation(async (url: string) => ({
    data:
      url === '/reports'
        ? stored.includes(OPEN)
          ? [{ id: OPEN, title: '12월 매출', revision: 'a'.repeat(64), updatedAt }]
          : []
        : stored.includes(CLOSED)
        ? [{ id: CLOSED, title: null, updatedAt }]
        : [],
  }));
  api.del.mockImplementation(async (url: string) => {
    stored = stored.filter(id => url !== '/reports/' + id);
  });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
const open = async () => {
  render(
    <MemoryRouter>
      <Reports />
    </MemoryRouter>,
  );
  await screen.findByText('12월 매출');
};

it('deletes a report only after the dialog that names it is confirmed', async () => {
  await open();
  fireEvent.click(screen.getByRole('button', { name: '12월 매출 삭제' }));
  let dialog = await screen.findByRole('alertdialog', { name: '‘12월 매출’ 삭제' });
  fireEvent.click(within(dialog).getByRole('button', { name: '취소' }));
  expect(api.del).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole('button', { name: '12월 매출 삭제' }));
  dialog = await screen.findByRole('alertdialog');
  fireEvent.click(within(dialog).getByRole('button', { name: '삭제' }));
  await waitFor(() => expect(screen.queryByText('12월 매출')).toBeNull());
  expect(await screen.findByText(/아직 저장된 보고서가 없습니다/)).toBeTruthy();
  expect(screen.getByRole('link', { name: '대시보드 고르러 가기' }).getAttribute('href')).toBe('/dashboard');
  expect(stored).toEqual([CLOSED]);
});

it('offers a report that cannot be opened only for deletion', async () => {
  await open();
  const section = screen.getByRole('region', { name: '지금은 열 수 없는 보고서' });
  expect(within(section).getByText('이전 조직에서 쓴 보고서')).toBeTruthy();
  expect(within(section).queryByRole('link')).toBeNull();
  fireEvent.click(within(section).getByRole('button', { name: /이전 조직에서 쓴 보고서.* 삭제/ }));
  fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '삭제' }));
  await screen.findByText('12월 매출');
  await waitFor(() => expect(screen.queryByText('지금은 열 수 없는 보고서')).toBeNull());
  expect(stored).toEqual([OPEN]);
});

it('says so when the deletion is not confirmed, and shows what is left', async () => {
  await open();
  api.del.mockRejectedValueOnce(new Error('network'));
  fireEvent.click(screen.getByRole('button', { name: '12월 매출 삭제' }));
  fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '삭제' }));
  expect((await screen.findByRole('alert')).textContent).toContain('삭제됐는지 확인하지 못했습니다');
  expect(await screen.findByText('12월 매출')).toBeTruthy();
});

it('gives the reason when the server refuses, and stays quiet when the report was already gone', async () => {
  await open();
  const remove = async () => {
    fireEvent.click(await screen.findByRole('button', { name: '12월 매출 삭제' }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '삭제' }));
  };
  api.del.mockRejectedValueOnce({ response: { status: 403 }, message: '현재 등급으로는 이 작업을 할 수 없습니다.' });
  await remove();
  expect((await screen.findByRole('alert')).textContent).toContain('현재 등급으로는');

  api.del.mockImplementationOnce(async () => {
    stored = [];
    throw { response: { status: 404 } };
  });
  await remove();
  await screen.findByText(/아직 저장된 보고서가 없습니다/);
  expect(screen.queryByRole('alert')).toBeNull();
});
