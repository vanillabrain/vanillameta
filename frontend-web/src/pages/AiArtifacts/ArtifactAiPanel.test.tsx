import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import ArtifactAiPanel from './ArtifactAiPanel';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/api/personalLibraryService', () => ({ personalLibrarySessionScope: () => 'scope' }));
vi.mock('@/hooks/useAiStatus', () => ({ useAiStatus: () => ({ configured: true, provider: 'openai', model: 'm' }) }));
const service = vi.hoisted(() => ({ editByAi: vi.fn(), restore: vi.fn(), update: vi.fn() }));
vi.mock('@/api/aiArtifactService', () => ({ aiArtifactService: service }));

const id = '11111111-1111-4111-8111-111111111111';
const draft = vi.fn();
const shown = { title: 'T', content: { html: '<p>x</p>' } };
const field = () => screen.getByRole('textbox') as HTMLTextAreaElement;
const send = (text: string) => {
  fireEvent.change(field(), { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: 'aiArtifact.ai.editSubmit' }));
};

beforeEach(() => {
  draft.mockReset();
  service.editByAi.mockReset();
  service.restore.mockReset();
  service.update.mockReset();
});
afterEach(cleanup);

it('shows the new revision after an edit, and going back restores the one before it', async () => {
  const reload = vi.fn(async () => undefined);
  service.editByAi.mockResolvedValue({ id, kind: 'html', title: 'T', revision: 3, updatedAt: '' });
  service.restore.mockResolvedValue(undefined);
  const panel = (revision: number) => (
    <ArtifactAiPanel
      id={id}
      revision={revision}
      scope="scope"
      current={shown}
      owned
      onReload={reload}
      onBusyChange={vi.fn()}
      onDraft={draft}
      writing={false}
    />
  );
  const view = render(panel(2));

  send('배경을 파랗게 해 줘');
  expect(await screen.findByText('aiArtifact.ai.saved')).toBeInTheDocument();
  expect(service.editByAi).toHaveBeenCalledWith(id, 2, '배경을 파랗게 해 줘', expect.any(AbortSignal), {
    modelId: undefined,
    earlier: [],
    onDraft: draft,
  });
  expect(reload).toHaveBeenCalled();
  await waitFor(() => expect(field().value).toBe(''));

  // Someone changed it by hand afterwards: going back would drop that change too.
  view.rerender(panel(4));
  expect(screen.queryByRole('button', { name: /aiArtifact.ai.undo/ })).toBeNull();
  view.rerender(panel(3));

  // While the next request runs, going back would make it fail.
  service.editByAi.mockImplementation((...args: unknown[]) => {
    const signal = args[3] as AbortSignal;
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))));
  });
  send('제목도 바꿔 줘');
  await waitFor(() => expect(service.editByAi).toHaveBeenCalledTimes(2));
  expect(service.editByAi.mock.calls[1][4].earlier).toEqual(['배경을 파랗게 해 줘']);
  const undo = () => screen.getByRole('button', { name: /aiArtifact.ai.undo/ }) as HTMLButtonElement;
  await waitFor(() => expect(undo().disabled).toBe(true));
  fireEvent.click(screen.getByRole('button', { name: 'aiArtifact.ai.stop' }));
  await waitFor(() => expect(undo().disabled).toBe(false));

  fireEvent.click(undo());
  await waitFor(() => expect(service.restore).toHaveBeenCalledWith(id, 2, 3));
  expect(await screen.findByText('aiArtifact.ai.undone')).toBeInTheDocument();
  send('글자를 키워 줘');
  await waitFor(() => expect(service.editByAi).toHaveBeenCalledTimes(3));
  expect(service.editByAi.mock.calls[2][4].earlier).toEqual([]);
  expect(screen.queryByRole('button', { name: /aiArtifact.ai.undo/ })).toBeNull();
});

it('keeps the request text when the edit is refused, and lists the refusal', async () => {
  service.editByAi.mockRejectedValue({
    response: { status: 503, data: { data: { error: 'AI_BUDGET_EXHAUSTED', message: '이번 달 사용량을 모두 썼습니다.' } } },
  });
  render(
    <ArtifactAiPanel
      id={id}
      revision={2}
      scope="scope"
      current={shown}
      owned
      onReload={vi.fn()}
      onBusyChange={vi.fn()}
      onDraft={draft}
      writing={false}
    />,
  );

  send('표로 바꿔 줘');
  expect(await screen.findByText('이번 달 사용량을 모두 썼습니다.')).toBeInTheDocument();
  expect(field().value).toBe('표로 바꿔 줘');
});

it('reads the artifact again and says so when the answer never came', async () => {
  const reload = vi.fn(async () => undefined);
  service.editByAi.mockRejectedValue({ message: 'timeout' });
  render(
    <ArtifactAiPanel
      id={id}
      revision={2}
      scope="scope"
      current={shown}
      owned
      onReload={reload}
      onBusyChange={vi.fn()}
      onDraft={draft}
      writing={false}
    />,
  );

  send('고쳐 줘');
  expect(await screen.findByText('aiArtifact.ai.unknownEdit')).toBeInTheDocument();
  expect(reload).toHaveBeenCalled();
});

it('tells the screen while a request runs, and stops it from the stop button', async () => {
  const busy = vi.fn();
  service.editByAi.mockImplementation(
    (_id: string, _rev: number, _text: string, signal: AbortSignal) =>
      new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')))),
  );
  render(
    <ArtifactAiPanel
      id={id}
      revision={2}
      scope="scope"
      current={shown}
      owned
      onReload={vi.fn()}
      onBusyChange={busy}
      onDraft={draft}
      writing={false}
    />,
  );

  send('멈춰 줘');
  await waitFor(() => expect(busy).toHaveBeenLastCalledWith(true));
  fireEvent.click(screen.getByRole('button', { name: 'aiArtifact.ai.stop' }));
  await waitFor(() => expect(busy).toHaveBeenLastCalledWith(false));
  expect(await screen.findByText('aiArtifact.ai.stoppedEdit')).toBeInTheDocument();
});

it('lets a recipient undo by saving back the text from before the request, over the saved revision', async () => {
  const reload = vi.fn(async () => undefined);
  const before = { title: 'Plan', content: { html: '<p>before</p>' } };
  service.editByAi.mockResolvedValue({ id, kind: 'html', title: 'Plan', revision: 3, updatedAt: '' });
  service.update.mockResolvedValue(undefined);
  const panel = (revision: number) => (
    <ArtifactAiPanel
      id={id}
      revision={revision}
      scope="scope"
      current={revision === 2 ? before : { title: 'Plan', content: { html: '<p>after</p>' } }}
      owned={false}
      onReload={reload}
      onBusyChange={vi.fn()}
      onDraft={draft}
      writing={false}
    />
  );
  const view = render(panel(2));

  send('더 짧게 해 줘');
  expect(await screen.findByText('aiArtifact.ai.saved')).toBeInTheDocument();
  view.rerender(panel(3));

  fireEvent.click(screen.getByRole('button', { name: /aiArtifact.ai.undo/ }));
  await waitFor(() => expect(service.update).toHaveBeenCalledWith(id, 3, 'Plan', { html: '<p>before</p>' }));
  expect(service.restore).not.toHaveBeenCalled();
  expect(await screen.findByText('aiArtifact.ai.undone')).toBeInTheDocument();
});

it('says that the right to edit is gone instead of asking to try again', async () => {
  service.editByAi.mockRejectedValue({ response: { status: 404, data: {} } });
  render(
    <ArtifactAiPanel
      id={id}
      revision={2}
      scope="scope"
      current={shown}
      owned={false}
      onReload={vi.fn()}
      onBusyChange={vi.fn()}
      onDraft={draft}
      writing={false}
    />,
  );
  send('배경을 파랗게 해 줘');

  expect(await screen.findByText('aiArtifact.ai.refused')).toBeInTheDocument();
  expect(field().value).toBe('배경을 파랗게 해 줘');
});

it.each([
  ['saved', () => Promise.resolve({ id, kind: 'html', title: 'T', revision: 3, updatedAt: '' })],
  ['refused', () => Promise.reject({ response: { status: 400, data: {} } })],
  ['lost', () => Promise.reject({ message: 'timeout' })],
])('takes the draft away only after the artifact is read again, when the answer is %s', async (_, answer) => {
  const order: string[] = [];
  draft.mockImplementation(value => order.push(value ? 'draft' : 'gone'));
  service.editByAi.mockImplementation(async (...args: any[]) => {
    args[4].onDraft({ kind: 'html', title: 'T', text: '<p>' });
    return answer();
  });
  const reload = vi.fn(async () => order.push('read'));
  render(
    <ArtifactAiPanel
      id={id}
      revision={2}
      scope="scope"
      current={shown}
      owned
      onReload={reload}
      onBusyChange={vi.fn()}
      onDraft={draft}
      writing
    />,
  );
  send('고쳐 줘');
  await waitFor(() => expect(order[order.length - 1]).toBe('gone'));
  expect(order.filter(step => step !== 'read')).toEqual(['draft', 'gone']);
});
