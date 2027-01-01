import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { HelmetProvider } from 'react-helmet-async';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { refreshAiStatus, resetAiStatusCache } from '@/api/aiStatus';
import NewArtifact from './NewArtifact';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/api/personalLibraryService', () => ({ personalLibrarySessionScope: () => 'scope' }));
const get = vi.hoisted(() => vi.fn());
vi.mock('@/helpers/apiHelper', () => ({ get, post: vi.fn(), patch: vi.fn(), del: vi.fn() }));

const context = (role: string, mode: string) => ({
  data: { organization: { id: 7, name: '회사', version: 3 }, membership: { userId: 42, role, team: '' }, mode },
});
const serve = (configured: boolean, who = context('admin', 'managed')) =>
  get.mockImplementation(async (url: string) =>
    url === '/ai/status' ? { data: { configured } } : url === '/enterprise/context' ? who : { data: [] },
  );
const show = () =>
  render(
    <HelmetProvider>
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={['/ai-artifacts/new']}>
          <NewArtifact />
        </MemoryRouter>
      </QueryClientProvider>
    </HelmetProvider>,
  );
const manual = () => screen.findByRole('heading', { name: 'aiArtifact.new.manual' });
const before = (first: Node, second: Node) => !!(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);

beforeEach(() => {
  resetAiStatusCache();
  get.mockReset();
});
afterEach(cleanup);

it('puts the request form first when there is an AI', async () => {
  serve(true);
  show();
  expect(before(await screen.findByRole('textbox'), await manual())).toBe(true);
  expect(screen.queryByText('aiArtifact.new.aiOff')).toBeNull();
});

it('shows neither order until the server has said whether there is an AI', async () => {
  let answer: (value: unknown) => void = () => undefined;
  get.mockImplementation(() => new Promise(resolve => (answer = resolve)));
  show();
  expect(screen.queryByRole('heading', { name: 'aiArtifact.new.manual' })).toBeNull();
  expect(screen.queryByRole('textbox')).toBeNull();
  answer({ data: { configured: false } });
  await manual();
});

it('puts making by hand first and says in one line that there is no AI, with the settings for its administrator', async () => {
  serve(false);
  show();
  const heading = await manual();
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(before(heading, screen.getByText('aiArtifact.new.aiOff'))).toBe(true);
  expect((await screen.findByRole('link', { name: 'aiArtifact.new.aiSettings' })).getAttribute('href')).toBe('/ai-settings');
});

it.each([
  ['editor', 'managed'],
  ['admin', 'open'],
])('gives an %s of a server in the %s mode no link to the settings', async (role, mode) => {
  serve(false, context(role, mode));
  show();
  await manual();
  await waitFor(() => expect(get).toHaveBeenCalledWith('/enterprise/context', undefined, expect.anything()));
  await new Promise(resolve => setTimeout(resolve));
  expect(screen.queryByRole('link', { name: 'aiArtifact.new.aiSettings' })).toBeNull();
});

it('keeps the request form first when the AI state cannot be read', async () => {
  get.mockRejectedValue(new Error('Network Error'));
  show();
  expect(before(await screen.findByRole('textbox'), await manual())).toBe(true);
});

it('offers making by hand even when the server never says whether there is an AI', async () => {
  get.mockImplementation(() => new Promise(() => undefined));
  show();
  expect(await screen.findByRole('heading', { name: 'aiArtifact.new.manual' }, { timeout: 4000 })).toBeTruthy();
});

it('keeps what was typed when the answer that there is no AI comes late', async () => {
  let answer: (value: unknown) => void = () => undefined;
  get.mockImplementation((url: string) =>
    url === '/ai/status' ? new Promise(resolve => (answer = resolve)) : Promise.resolve({ data: [] }),
  );
  show();
  const box = (await screen.findByRole('textbox', undefined, { timeout: 4000 })) as HTMLTextAreaElement;
  fireEvent.change(box, { target: { value: '주간 보고' } });
  await act(async () => answer({ data: { configured: false } }));
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('주간 보고');
});

it('keeps what was typed when the AI is disconnected meanwhile', async () => {
  serve(true);
  show();
  fireEvent.change(await screen.findByRole('textbox'), { target: { value: '주간 보고' } });
  serve(false);
  await act(async () => void (await refreshAiStatus()));
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('주간 보고');
});
