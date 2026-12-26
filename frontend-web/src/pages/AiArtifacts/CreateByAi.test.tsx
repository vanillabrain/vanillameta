import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import CreateByAi from './CreateByAi';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/api/personalLibraryService', () => ({ personalLibrarySessionScope: () => 'scope' }));
vi.mock('@/hooks/useAiStatus', () => ({ useAiStatus: () => ({ configured: true, provider: 'openai', model: 'm' }) }));
const service = vi.hoisted(() => ({ createByAi: vi.fn() }));
vi.mock('@/api/aiArtifactService', () => ({ aiArtifactService: service }));
const navigate = vi.hoisted(() => vi.fn());
vi.mock('react-router-dom', async importOriginal => ({ ...(await importOriginal<object>()), useNavigate: () => navigate }));

beforeEach(() => {
  vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
  service.createByAi.mockReset();
  navigate.mockReset();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it('makes the artifact from the text and opens it with its AI panel', async () => {
  service.createByAi.mockResolvedValue({
    id: '11111111-1111-4111-8111-111111111111',
    kind: 'html',
    title: 'T',
    revision: 1,
    updatedAt: '',
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={['/ai-artifacts/new']}>
        <CreateByAi examples={['설문 결과를 탭으로 보여 줘']} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: '설문 결과를 탭으로 보여 줘' }));
  fireEvent.click(screen.getByRole('button', { name: 'aiArtifact.ai.createSubmit' }));

  await waitFor(() => expect(navigate).toHaveBeenCalled());
  expect(service.createByAi).toHaveBeenCalledWith('설문 결과를 탭으로 보여 줘', expect.any(AbortSignal), {
    modelId: undefined,
    onDraft: expect.any(Function),
  });
  expect(navigate.mock.calls[0][0]).toContain('/ai-artifacts/11111111-1111-4111-8111-111111111111');
  expect(navigate.mock.calls[0][1]).toEqual({ state: { aiPanel: true } });
});

it('shows the page being written, then why it ended when nothing was saved', async () => {
  let refuse: (cause: unknown) => void = () => undefined;
  service.createByAi.mockImplementation((_text, _signal, { onDraft }) => {
    onDraft({ kind: 'html', title: '설문 결과', text: '<h1>설' });
    onDraft({ kind: 'html', title: '설문 결과', text: '<h1>설문</h1>' });
    return new Promise((_, reject) => (refuse = reject));
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={['/ai-artifacts/new']}>
        <CreateByAi />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '설문' } });
  fireEvent.click(screen.getByRole('button', { name: 'aiArtifact.ai.createSubmit' }));
  expect(screen.getByRole('status')).toHaveTextContent('aiArtifact.ai.waiting');

  // The code as text, not as a page.
  expect(await screen.findByText('<h1>설문</h1>')).toBeInTheDocument();
  expect(screen.getByText('설문 결과')).toBeInTheDocument();
  expect(screen.getByRole('status')).toHaveTextContent('aiArtifact.ai.running');
  refuse({ response: { status: 400, data: {} } });
  expect(await screen.findByRole('alert')).toHaveTextContent('aiArtifact.ai.failed');
  expect(screen.queryByText('<h1>설문</h1>')).toBeNull();
  expect(navigate).not.toHaveBeenCalled();
});
