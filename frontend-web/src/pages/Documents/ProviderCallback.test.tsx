import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter, Outlet } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { documentService } from '@/api/documentService';
import Router from '@/router';
// The router loads these on demand. Loading them here keeps that time out of the first test.
import './MicrosoftConnect';
import './SheetsImport';

vi.mock('@/api/documentService', () => ({
  documentService: {
    sheetsAuthorization: vi.fn(),
    sheetsImport: vi.fn(),
    microsoftAuthorization: vi.fn(),
    microsoftPreview: vi.fn(),
    microsoftSave: vi.fn(),
  },
}));
vi.mock('@/router/ProtectedRoute', () => ({ ProtectedRoute: ({ children }: React.PropsWithChildren) => children }));
vi.mock('@/router/RouteTracker', () => ({ RouteTracker: () => null }));
vi.mock('@/layouts/Layout', () => ({ default: () => <Outlet /> }));

const SHEET = 'sheet_1234567890';
const signIn = (id: number) =>
  localStorage.setItem('accessToken', JSON.stringify(`h.${btoa(JSON.stringify({ accessKeyData: { id } }))}.s`));
const click = (name: string) => act(async () => userEvent.click(screen.getByRole('button', { name })));
const field = (name: string) => screen.getByRole('textbox', { name }) as HTMLInputElement;
const show = (address: string) => {
  cleanup();
  window.history.replaceState(null, '', address);
  render(
    <BrowserRouter>
      <Router />
    </BrowserRouter>,
  );
};

/** Asks for consent the way a person does. The consent screen itself is another site. */
async function askSheets() {
  show('/documents/sheets');
  await screen.findByRole('button', { name: 'Google로 승인하고 가져오기' });
  fireEvent.change(field('시트 주소 또는 ID'), { target: { value: SHEET } });
  fireEvent.change(field('데이터소스 이름'), { target: { value: '채널 매출' } });
  await click('Google로 승인하고 가져오기');
  await waitFor(() => expect(window.location.hash).toBe('#consent'));
}
async function askMicrosoft(button: string) {
  show('/documents/microsoft');
  await screen.findByRole('button', { name: button });
  fireEvent.change(field('OneDrive 문서 주소 또는 항목 ID'), { target: { value: 'ITEM123' } });
  await click(button);
  await waitFor(() => expect(window.location.hash).toBe('#consent'));
}

beforeEach(() => {
  vi.resetAllMocks();
  sessionStorage.clear();
  signIn(1);
  const consent = { authorizationUrl: '#consent', state: 'state-0123456789' };
  vi.mocked(documentService.sheetsAuthorization).mockResolvedValue(consent);
  vi.mocked(documentService.microsoftAuthorization).mockResolvedValue(consent);
});
afterEach(cleanup);

it('imports the sheet once after the consent screen sends the person back', async () => {
  vi.mocked(documentService.sheetsImport).mockImplementation(async () => {
    expect(window.location.search).toBe('');
    return { databaseId: 3, name: '채널 매출', columns: ['channel'], rowCount: 3 };
  });
  await askSheets();
  const verifier = vi.mocked(documentService.sheetsAuthorization).mock.calls[0][0];
  show('/documents/sheets/callback?state=state-0123456789&code=one-use');
  await screen.findByText('데이터소스 #3 · 3행');
  expect(documentService.sheetsImport).toHaveBeenCalledExactlyOnceWith({
    code: 'one-use',
    verifier,
    spreadsheetId: SHEET,
    range: 'A1:Z1000',
    name: '채널 매출',
  });
});

it('returns to the filled form when the import fails', async () => {
  vi.mocked(documentService.sheetsImport).mockRejectedValue(new Error('one-use'));
  await askSheets();
  show('/documents/sheets/callback?state=state-0123456789&code=one-use');
  expect((await screen.findByRole('alert')).textContent).toBe(
    '시트를 데이터소스로 등록하지 못했습니다. 권한과 범위를 확인해 주세요.',
  );
  expect(field('시트 주소 또는 ID').value).toBe(SHEET);
  expect(field('데이터소스 이름').value).toBe('채널 매출');
  expect(screen.queryByText(/one-use/)).toBeNull();
});

it('previews a Microsoft document and then asks again to save the same one', async () => {
  vi.mocked(documentService.microsoftPreview).mockResolvedValue({
    id: 'ITEM123',
    name: '분기 메모.md',
    mimeType: 'text/markdown',
    lastModifiedAt: null,
    markdown: '매출이 늘었습니다.',
  });
  vi.mocked(documentService.microsoftSave).mockResolvedValue({
    documentId: 'c409a190-a727-4e65-8d9f-a2bc013966fd',
    version: 1,
    title: '분기 메모.md',
  });
  await askMicrosoft('미리보기');
  show('/documents/microsoft/callback?state=state-0123456789&code=first');
  await screen.findByText('매출이 늘었습니다.');
  await click('비공개로 저장');
  await waitFor(() => expect(window.location.hash).toBe('#consent'));
  show('/documents/microsoft/callback?state=state-0123456789&code=second');
  await screen.findByRole('link', { name: '저장한 문서 열기' });
  expect(documentService.microsoftSave).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ code: 'second', itemId: 'ITEM123' }),
  );
});

it('says that the document is already stored', async () => {
  vi.mocked(documentService.microsoftSave).mockRejectedValue({ response: { status: 409 } });
  await askMicrosoft('비공개로 저장');
  show('/documents/microsoft/callback?state=state-0123456789&code=one-use');
  expect((await screen.findByRole('alert')).textContent).toBe('이미 저장한 문서입니다. 문서 목록에서 열어 주세요.');
  expect(field('OneDrive 문서 주소 또는 항목 ID').value).toBe('ITEM123');
});

it('leaves the form ready for someone who comes back without answering', async () => {
  await askSheets();
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Google로 승인하고 가져오기' }).disabled).toBe(false);
  await askMicrosoft('미리보기');
  expect(screen.getByRole<HTMLButtonElement>('button', { name: '비공개로 저장' }).disabled).toBe(false);
});

it('does not store the sheet for another account that signed in meanwhile', async () => {
  await askSheets();
  signIn(2);
  show('/documents/sheets/callback?state=state-0123456789&code=one-use');
  expect((await screen.findByRole('alert')).textContent).toBe('승인 요청을 찾지 못했습니다. 처음부터 다시 시도해 주세요.');
  expect(field('시트 주소 또는 ID').value).toBe('');
  expect(documentService.sheetsImport).not.toHaveBeenCalled();
});

it.each([
  ['a refused consent', '?state=state-0123456789&error=access_denied', '승인을 받지 못했습니다. 다시 시도해 주세요.'],
  ['another request', '?state=other&code=one-use', '승인 요청을 찾지 못했습니다. 처음부터 다시 시도해 주세요.'],
])('says so and sends nothing after %s', async (_, query, message) => {
  await askSheets();
  show('/documents/sheets/callback' + query);
  expect((await screen.findByRole('alert')).textContent).toBe(message);
  expect(window.location.search).toBe('');
  expect(documentService.sheetsImport).not.toHaveBeenCalled();
});
