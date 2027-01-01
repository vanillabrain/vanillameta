import React from 'react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import i18n from '@/i18n';
import CompanySettings from './CompanySettings';
import Enterprise from './index';

const api = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn(), post: vi.fn(), patch: vi.fn(), del: vi.fn() }));
vi.mock('@/helpers/apiHelper', () => api);

const settings = (timeZone: string | null, mcpReportedNumbers = false, version = 1) => ({
  data: { timeZone, mcpReportedNumbers, version },
});
const open = async () => {
  render(<CompanySettings />);
  return (await screen.findByLabelText('회사 시간대')) as HTMLInputElement;
};
const offered = () => screen.queryAllByRole('option').map(option => option.textContent);
const saveButton = () => screen.getByRole('button', { name: '저장' }) as HTMLButtonElement;
const type = (field: HTMLInputElement, value: string) => fireEvent.change(field, { target: { value } });

beforeEach(async () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    },
  );
  Object.values(api).forEach(call => call.mockReset());
  await i18n.changeLanguage('ko');
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-27T15:30:00Z') });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('says UTC is used for want of a setting, and not when UTC was chosen', async () => {
  api.get.mockResolvedValueOnce(settings(null));
  await open();
  expect(screen.getByText('시간대를 정하지 않아 세계 표준시(UTC)로 계산합니다.')).toBeTruthy();
  cleanup();

  api.get.mockResolvedValueOnce(settings('UTC'));
  expect((await open()).value).toBe('UTC');
  expect(screen.queryByText(/시간대를 정하지 않아/)).toBeNull();
});

it('offers the zones by name and shows the present time in the chosen one', async () => {
  api.get.mockResolvedValueOnce(settings(null));
  const field = await open();
  type(field, 'utc');
  expect(offered()).toContain('UTC');
  type(field, 'new york');
  expect(offered()).toEqual(['America/New_York']);

  type(field, 'Asia/Seoul');
  expect(offered()).toEqual([]);
  expect(screen.getByText(/Asia\/Seoul의 지금 시각: 2026년 12월 28일 월요일 .*12:30/)).toBeTruthy();
  type(field, 'America/New_York');
  expect(screen.getByText(/America\/New_York의 지금 시각: 2026년 12월 27일 일요일 .*10:30/)).toBeTruthy();
});

it('does not save a name that is no time zone', async () => {
  api.get.mockResolvedValueOnce(settings(null));
  type(await open(), 'Seou');
  expect(screen.getByText('목록에서 시간대를 골라 주세요.')).toBeTruthy();
  expect(saveButton().disabled).toBe(true);
});

it.each(['Seoul', '서울', 'KST', 'kst'])('offers Asia/Seoul for %s and saves it once picked', async words => {
  api.get.mockResolvedValueOnce(settings(null));
  api.put.mockResolvedValueOnce(settings('Asia/Seoul', false, 2));
  const field = await open();
  type(field, words);
  expect(field.getAttribute('aria-expanded')).toBe('true');
  expect(offered()).toContain('Asia/Seoul');

  fireEvent.click(screen.getByRole('option', { name: 'Asia/Seoul' }));
  expect(field.value).toBe('Asia/Seoul');
  expect(field.getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(saveButton());
  await screen.findByText('저장했습니다.');
  expect(api.put.mock.calls[0][1]).toMatchObject({ timeZone: 'Asia/Seoul' });
});

it('picks a match with the arrow keys and Enter without sending the form', async () => {
  api.get.mockResolvedValueOnce(settings(null));
  const field = await open();
  const active = () => document.getElementById(field.getAttribute('aria-activedescendant') ?? '')?.textContent;
  type(field, 'america/new');
  type(field, 'europe/');
  const names = offered();
  expect(active()).toBe(names[0]);
  fireEvent.keyDown(field, { key: 'ArrowUp' });
  expect(active()).toBe(names[names.length - 1]);
  fireEvent.keyDown(field, { key: 'ArrowDown' });
  fireEvent.keyDown(field, { key: 'ArrowDown' });
  expect(active()).toBe(names[1]);
  expect(fireEvent.keyDown(field, { key: 'Enter' })).toBe(false);
  expect(field.value).toBe(names[1]);
  expect(offered()).toEqual([]);
  expect(api.put).not.toHaveBeenCalled();
});

it('closes the matches on Escape and on leaving the field', async () => {
  api.get.mockResolvedValueOnce(settings(null));
  const field = await open();
  type(field, 'Seo');
  fireEvent.keyDown(field, { key: 'Escape' });
  expect(offered()).toEqual([]);
  expect(field.value).toBe('Seo');
  fireEvent.keyDown(field, { key: 'ArrowDown' });
  expect(offered()).toContain('Asia/Seoul');
  fireEvent.blur(field);
  expect(offered()).toEqual([]);
});

it('saves the listed spelling of a name typed in small letters', async () => {
  api.get.mockResolvedValueOnce(settings(null));
  api.put.mockResolvedValueOnce(settings('Asia/Seoul', false, 2));
  type(await open(), 'asia/seoul');
  fireEvent.click(saveButton());
  await screen.findByText('저장했습니다.');
  expect(api.put.mock.calls[0][1]).toMatchObject({ timeZone: 'Asia/Seoul' });
});

it('saves both settings with the version that was read', async () => {
  api.get.mockResolvedValueOnce(settings(null, false, 4));
  api.put.mockResolvedValueOnce(settings('Asia/Seoul', true, 5));
  const field = await open();
  const mcp = screen.getByRole('switch', { name: '보고한 숫자를 외부 AI(MCP)에 주기' });
  expect(mcp.getAttribute('aria-checked')).toBe('false');
  expect(saveButton().disabled).toBe(true);

  type(field, 'Asia/Seoul');
  fireEvent.click(mcp);
  fireEvent.click(saveButton());

  await screen.findByText('저장했습니다.');
  expect(api.put).toHaveBeenCalledWith('/enterprise/settings', {
    timeZone: 'Asia/Seoul',
    mcpReportedNumbers: true,
    expectedVersion: 4,
  });
});

it('stops saying saved once the switch no longer shows what is saved', async () => {
  api.get.mockResolvedValueOnce(settings('Asia/Seoul', false, 1));
  api.put.mockResolvedValueOnce(settings('Asia/Seoul', true, 2));
  await open();
  fireEvent.click(screen.getByRole('switch'));
  fireEvent.click(saveButton());
  await screen.findByText('저장했습니다.');
  fireEvent.click(screen.getByRole('switch'));
  expect(screen.queryByText('저장했습니다.')).toBeNull();
});

it('names the zone still in use while the field is empty, and keeps the draft when the language changes', async () => {
  api.get.mockResolvedValue(settings('Asia/Seoul'));
  const field = await open();
  type(field, '');
  expect(screen.getByText(/아직 Asia\/Seoul 기준입니다/)).toBeTruthy();
  type(field, 'Europe/Paris');
  await act(async () => void (await i18n.changeLanguage('en')));
  expect(field.value).toBe('Europe/Paris');
  await act(async () => void (await i18n.changeLanguage('ko')));
});

it('shows what another admin saved first instead of saving over it', async () => {
  api.get.mockResolvedValueOnce(settings(null)).mockResolvedValueOnce(settings('Europe/Paris', true, 2));
  api.put.mockRejectedValueOnce({ response: { status: 409 } });
  const field = await open();
  type(field, 'Asia/Seoul');
  fireEvent.click(saveButton());

  expect((await screen.findByRole('alert')).textContent).toContain('다른 관리자가 먼저 바꿔서 저장하지 않았습니다.');
  expect(field.value).toBe('Europe/Paris');
  expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('true');
});

it.each([
  ['no answer', () => Promise.reject(new Error('Network Error'))],
  ['a 502', () => Promise.reject({ response: { status: 502 } })],
  ['an unreadable answer', () => Promise.resolve({ data: '<html>' })],
])('after %s it shows what the server holds, so a switch that was saved can be turned off', async (_answer, put) => {
  api.get.mockResolvedValueOnce(settings('UTC', false, 1)).mockResolvedValueOnce(settings('UTC', true, 2));
  api.put.mockImplementationOnce(put).mockResolvedValueOnce(settings('UTC', false, 3));
  await open();
  fireEvent.click(screen.getByRole('switch'));
  fireEvent.click(saveButton());
  expect((await screen.findByRole('alert')).textContent).toContain('저장됐는지 알 수 없습니다.');
  expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('true');

  fireEvent.click(screen.getByRole('switch'));
  fireEvent.click(saveButton());
  await screen.findByText('저장했습니다.');
  expect(api.put.mock.calls[1][1]).toMatchObject({ mcpReportedNumbers: false, expectedVersion: 2 });
});

it('takes the form away when the settings cannot be read again either, and loads them on request', async () => {
  api.get.mockResolvedValueOnce(settings('UTC')).mockRejectedValueOnce(new Error('Network Error'));
  api.put.mockRejectedValueOnce(new Error('Network Error'));
  await open();
  fireEvent.click(screen.getByRole('switch'));
  fireEvent.click(saveButton());
  const reload = await screen.findByRole('button', { name: '설정 다시 불러오기' });
  expect(screen.getByRole('alert').textContent).toContain('저장됐는지 알 수 없습니다.');
  expect(screen.queryByRole('switch')).toBeNull();

  api.get.mockResolvedValueOnce(settings('UTC', true, 2));
  fireEvent.click(reload);
  expect((await screen.findByRole('switch')).getAttribute('aria-checked')).toBe('true');
  expect(screen.queryByRole('alert')).toBeNull();
});

it('stops saying a zone was refused once another is chosen', async () => {
  api.get.mockResolvedValueOnce(settings(null));
  api.put.mockRejectedValueOnce({ response: { status: 400 } });
  const field = await open();
  type(field, 'Asia/Seoul');
  fireEvent.click(saveButton());
  await screen.findByText(/이 시간대는 쓸 수 없습니다/);
  type(field, 'Europe/Paris');
  expect(screen.queryByText(/이 시간대는 쓸 수 없습니다/)).toBeNull();
});

it('changes the switch beside a stored zone that this browser does not know', async () => {
  api.get.mockResolvedValueOnce(settings('Mars/Olympus', true, 1));
  api.put.mockResolvedValueOnce(settings('Mars/Olympus', false, 2));
  const field = await open();
  expect(screen.getByText(/Mars\/Olympus의 지금 시각을 보여 줄 수 없습니다/)).toBeTruthy();
  type(field, 'Mars/Other');
  expect(saveButton().disabled).toBe(true);
  type(field, 'Mars/Olympus');
  fireEvent.click(screen.getByRole('switch'));
  fireEvent.click(saveButton());
  await screen.findByText('저장했습니다.');
  expect(api.put.mock.calls[0][1]).toMatchObject({ timeZone: 'Mars/Olympus', mcpReportedNumbers: false });
});

it.each([
  ['admin', 'managed', true],
  ['editor', 'managed', false],
  ['admin', 'open', false],
])('an %s of a server in the %s mode: shown is %s', async (role, mode, shown) => {
  api.get.mockImplementation(async (url: string) =>
    url === '/enterprise/context'
      ? {
          data: {
            organization: { id: 7, name: '회사', version: 3 },
            membership: { userId: 42, role, team: '' },
            mode,
          },
        }
      : { data: { organizationVersion: 3, entries: [], nextAfterId: null } },
  );
  render(
    <MemoryRouter initialEntries={['/organization']}>
      <Routes>
        <Route path="/organization" element={<Enterprise />} />
      </Routes>
    </MemoryRouter>,
  );
  await screen.findByText('회사');
  await waitFor(() => expect(!!screen.queryByRole('region', { name: '회사 설정' })).toBe(shown));
});
