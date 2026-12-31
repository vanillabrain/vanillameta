import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { HelmetProvider } from 'react-helmet-async';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import PublicArtifact from './PublicArtifact';

const anonymousGet = vi.hoisted(() => vi.fn());
vi.mock('axios', () => {
  const client = { get: anonymousGet, interceptors: { request: { use: vi.fn() }, response: { use: vi.fn() } } };
  return { default: { create: () => client }, create: () => client };
});
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const page = { kind: 'html', title: 'Shared page', content: { html: '<p>public copy</p>' } };
const failure = (status?: number) => Object.assign(new Error('failed'), status ? { response: { status, data: {} } } : {});

function renderAt(path: string) {
  return render(
    <HelmetProvider>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter initialEntries={[path]}>
          <Link to="/share/ai-artifacts#second">go to the second link</Link>
          <Routes>
            <Route path="/share/ai-artifacts" element={<PublicArtifact />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    </HelmetProvider>,
  );
}

beforeEach(() => vi.resetAllMocks());
afterEach(cleanup);

it('reads the page with the token in a header, with no session and no token in the address', async () => {
  anonymousGet.mockResolvedValue({ data: page });
  renderAt('/share/ai-artifacts#tok-1');

  expect(await screen.findByRole('heading', { name: 'Shared page' })).toBeTruthy();
  expect(screen.getByText('aiArtifact.public.madeBy')).toBeTruthy();
  const [url, config] = anonymousGet.mock.calls[0];
  expect(url).toBe('/ai-artifact-link');
  expect(config.headers).toEqual({ 'X-Artifact-Link-Token': 'tok-1' });
  expect(config.headers).not.toHaveProperty('Authorization');
});

it('says the link is gone when there is no token, and reads nothing', () => {
  renderAt('/share/ai-artifacts');

  expect(screen.getByRole('alert').textContent).toBe('aiArtifact.public.gone');
  expect(anonymousGet).not.toHaveBeenCalled();
});

it('says the link is gone when the page answers 404', async () => {
  anonymousGet.mockRejectedValue(failure(404));
  renderAt('/share/ai-artifacts#tok-1');

  expect(await screen.findByText('aiArtifact.public.gone')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'aiArtifact.public.retry' })).toBeNull();
});

it.each([
  ['a rate limit', failure(429)],
  ['a server error', failure(503)],
  ['a lost network', failure()],
])('says to try again after %s, and reads again on request', async (_name, error) => {
  anonymousGet.mockRejectedValueOnce(error).mockResolvedValueOnce({ data: page });
  renderAt('/share/ai-artifacts#tok-1');

  expect(await screen.findByText('aiArtifact.public.failed')).toBeTruthy();
  expect(screen.queryByText('aiArtifact.public.gone')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'aiArtifact.public.retry' }));
  expect(await screen.findByRole('heading', { name: 'Shared page' })).toBeTruthy();
});

it('takes the content away when the link turns out to be revoked after a lost connection', async () => {
  anonymousGet.mockResolvedValueOnce({ data: page }).mockRejectedValue(failure(404));
  renderAt('/share/ai-artifacts#tok-1');
  await screen.findByRole('heading', { name: 'Shared page' });

  act(() => {
    onlineManager.setOnline(false);
    onlineManager.setOnline(true);
  });

  expect(await screen.findByText('aiArtifact.public.gone')).toBeTruthy();
  expect(screen.queryByRole('heading', { name: 'Shared page' })).toBeNull();
});

it('reads the new artifact when the address changes its hash', async () => {
  anonymousGet.mockResolvedValueOnce({ data: page }).mockResolvedValueOnce({ data: { ...page, title: 'Second page' } });
  renderAt('/share/ai-artifacts#first');
  await screen.findByRole('heading', { name: 'Shared page' });

  fireEvent.click(screen.getByText('go to the second link'));

  expect(await screen.findByRole('heading', { name: 'Second page' })).toBeTruthy();
  await waitFor(() => expect(anonymousGet.mock.calls[1][1].headers).toEqual({ 'X-Artifact-Link-Token': 'second' }));
});

it.each([
  ['the header', () => Promise.resolve(new Response(null, { headers: { 'Connection-Allowlist': '()' } })), true],
  ['no header', () => Promise.resolve(new Response(null)), false],
  [
    'a header that allows a host',
    () => Promise.resolve(new Response(null, { headers: { 'Connection-Allowlist': '("*")' } })),
    false,
  ],
  ['a lost request', () => Promise.reject(new TypeError('Failed to fetch')), false],
  [
    'no answer in time',
    (_url: unknown, init?: RequestInit) =>
      new Promise<Response>((_answer, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('late', 'TimeoutError')));
      }),
    false,
  ],
])('tells the frame whether the server holds it back: %s', async (_name, answer, allowlisted) => {
  const asked = vi.spyOn(globalThis, 'fetch').mockImplementation(answer);
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  const limit = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => timeout(50));
  anonymousGet.mockResolvedValue({ data: page });
  renderAt('/share/ai-artifacts#tok-1');
  const frame = (await screen.findByTitle('artifact')) as HTMLIFrameElement;
  const post = vi.spyOn(frame.contentWindow as Window, 'postMessage').mockReturnValue(undefined);
  fireEvent.load(frame);
  await waitFor(() => expect(post).toHaveBeenCalledWith({ publicArtifact: '<p>public copy</p>', allowlisted }, '*'));
  expect(asked.mock.calls[0][0]).toBe(frame.getAttribute('src'));
  asked.mockRestore();
  limit.mockRestore();
});

it('runs the frame of the page as a link page and shows the scripts notice only from that frame', async () => {
  anonymousGet.mockResolvedValue({ data: page });
  renderAt('/share/ai-artifacts#tok-1');
  const frame = (await screen.findByTitle('artifact')) as HTMLIFrameElement;
  const post = vi.spyOn(frame.contentWindow as Window, 'postMessage').mockReturnValue(undefined);
  fireEvent.load(frame);
  await waitFor(() => expect(post).toHaveBeenCalled());

  window.dispatchEvent(new MessageEvent('message', { data: { scriptsOff: true }, source: window }));
  expect(screen.queryByText('aiArtifact.public.scriptsOff')).toBeNull();
  window.dispatchEvent(new MessageEvent('message', { data: { scriptsOff: true }, source: frame.contentWindow }));
  expect(await screen.findByText('aiArtifact.public.scriptsOff')).toBeTruthy();
});

it('says that the page must be read again for a newer kind, and offers no retry', async () => {
  anonymousGet.mockResolvedValue({ data: { ...page, kind: 'video' } });
  renderAt('/share/ai-artifacts#tok-1');

  expect((await screen.findByRole('alert')).textContent).toBe('aiArtifact.unknownKind');
  expect(screen.queryByRole('button', { name: 'aiArtifact.public.retry' })).toBeNull();
});
