import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import ServiceWorkerUpdatePrompt from './ServiceWorkerUpdatePrompt';

const reload = vi.fn();
const waiting = { postMessage: vi.fn() };
let container: EventTarget & { controller: object | null; register: ReturnType<typeof vi.fn> };
let registration: Record<string, unknown>;

beforeEach(() => {
  vi.stubEnv('PROD', true);
  registration = { waiting: null, installing: null };
  container = Object.assign(new EventTarget(), {
    controller: {},
    ready: new Promise(() => undefined),
    register: vi.fn(async () => registration),
  });
  vi.stubGlobal('navigator', Object.create(window.navigator, { serviceWorker: { value: container } }));
  vi.stubGlobal('location', {
    ...window.location,
    hostname: 'localhost',
    href: 'http://localhost/',
    origin: 'http://localhost',
    reload,
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('', { headers: { 'content-type': 'text/javascript' } })),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

const update = () => screen.findByRole('button', { name: '업데이트' });

it('offers a version that was found on an earlier visit', async () => {
  registration.waiting = waiting;
  render(<ServiceWorkerUpdatePrompt />);
  expect(await update()).toBeVisible();
});

it('offers a version that is found now', async () => {
  render(<ServiceWorkerUpdatePrompt />);
  await waitFor(() => expect(registration.onupdatefound).toBeTypeOf('function'));
  const worker: Record<string, unknown> = { state: 'installed' };
  registration.installing = worker;
  (registration.onupdatefound as () => void)();
  (worker.onstatechange as () => void)();
  expect(await update()).toBeVisible();
});

it('says nothing when there is no other version, or on the first visit', async () => {
  const { unmount } = render(<ServiceWorkerUpdatePrompt />);
  await waitFor(() => expect(registration.onupdatefound).toBeDefined());
  expect(screen.queryByRole('button', { name: '업데이트' })).toBeNull();
  unmount();
  container.controller = null;
  registration.waiting = waiting;
  render(<ServiceWorkerUpdatePrompt />);
  await waitFor(() => expect(container.register).toHaveBeenCalledTimes(2));
  expect(screen.queryByRole('button', { name: '업데이트' })).toBeNull();
});

it('loads the page again only once the new version is in charge', async () => {
  registration.waiting = waiting;
  render(<ServiceWorkerUpdatePrompt />);
  fireEvent.click(await update());
  expect(waiting.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
  expect(reload).not.toHaveBeenCalled();
  container.dispatchEvent(new Event('controllerchange'));
  expect(reload).toHaveBeenCalledTimes(1);
});

it('loads the page again at once when another tab has taken the new version', async () => {
  registration.waiting = waiting;
  render(<ServiceWorkerUpdatePrompt />);
  const button = await update();
  registration.waiting = null;
  fireEvent.click(button);
  expect(reload).toHaveBeenCalledTimes(1);
});
