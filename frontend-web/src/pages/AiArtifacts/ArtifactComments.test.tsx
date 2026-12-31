import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import ArtifactComments from './ArtifactComments';

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
const session = vi.hoisted(() => ({ scope: 'session-a' }));
vi.mock('@/helpers/apiHelper', () => ({ get: api.get, post: api.post }));
vi.mock('@/api/personalLibraryService', () => ({ personalLibrarySessionScope: () => session.scope }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) => (values ? `${key} ${JSON.stringify(values)}` : key),
  }),
}));

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const id = uuid(1);
const author = { kind: 'user', userId: 'mate', clientName: null };
const thread = (n: number, overrides: Record<string, unknown> = {}) => ({
  id: uuid(100 + n),
  artifactRevision: 3,
  anchor: 'whole',
  location: { status: 'exact' },
  status: 'open',
  statusVersion: 0,
  createdAt: '2026-12-17T00:00:00Z',
  author,
  mine: false,
  canManage: false,
  resolvedAt: null,
  resolvedBy: null,
  comments: [{ id: uuid(200 + n), body: `본문 ${n}`, createdAt: '2026-12-17T00:00:00Z', author, mine: false }],
  ...overrides,
});
const failure = (status: number, data: unknown = {}) =>
  Object.assign(new Error('failed'), { response: { status, data: { success: false, code: status, data } } });
const changed = vi.fn();
const show = (path = '/ai-artifacts/' + id) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[path]}>
        <ArtifactComments id={id} revision={3} scope="session-a" onStale={changed} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
const write = (text: string) => {
  const box = screen.getByLabelText(/aiArtifact\.comments\.new/) as HTMLTextAreaElement;
  fireEvent.change(box, { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: 'aiArtifact.comments.send' }));
  return box;
};

beforeEach(() => {
  vi.resetAllMocks();
  session.scope = 'session-a';
  api.get.mockResolvedValue({ data: { revision: 3, threads: [thread(1)] } });
  changed.mockResolvedValue(true);
});
afterEach(cleanup);

it('says who sees the comments and shows every thread with its author', async () => {
  api.get.mockResolvedValue({
    data: {
      revision: 3,
      threads: [
        thread(1, { artifactRevision: 2 }),
        thread(2, {
          comments: [
            {
              id: uuid(300),
              body: 'AI가 쓴 글',
              createdAt: '2026-12-17T00:00:00Z',
              author: { kind: 'ai', userId: 'owner', clientName: 'Claude Code' },
              mine: false,
            },
          ],
        }),
      ],
    },
  });
  show();
  expect(await screen.findByText('본문 1')).toBeTruthy();
  expect(screen.getByText('aiArtifact.comments.audience')).toBeTruthy();
  expect(screen.getByText('mate')).toBeTruthy();
  expect(screen.getByText('Claude · Claude Code (owner)')).toBeTruthy();
  expect(screen.getAllByText('aiArtifact.comments.older')).toHaveLength(1);
});

it('keeps the comment of a person who deleted the account and says so', async () => {
  const gone = { kind: 'user', userId: null, clientName: null };
  const [comment] = thread(1).comments;
  api.get.mockResolvedValue({
    data: { revision: 3, threads: [thread(1, { author: gone, comments: [{ ...comment, author: gone }] })] },
  });
  show();
  expect(await screen.findByText('본문 1')).toBeTruthy();
  expect(screen.getByText('탈퇴한 사용자')).toBeTruthy();
});

it('sends a comment on the revision on screen and adds it to the list', async () => {
  api.post.mockResolvedValue({
    data: { revision: 3, replayed: false, operation: 'artifact.thread.create', resultId: uuid(102), thread: thread(2) },
  });
  show();
  await screen.findByText('본문 1');
  const box = write('첫 줄이 깁니다');
  expect(await screen.findByText('본문 2')).toBeTruthy();
  expect(api.post).toHaveBeenCalledWith(
    `/ai-artifacts/${id}/comments`,
    { requestId: expect.any(String), revision: 3, body: '첫 줄이 깁니다' },
    expect.anything(),
  );
  await waitFor(() => expect(box.value).toBe(''));
});

it('reads the list again when the comment is about a later revision than the list', async () => {
  api.post.mockResolvedValue({
    data: {
      revision: 4,
      replayed: false,
      operation: 'artifact.thread.create',
      resultId: uuid(102),
      thread: thread(2),
    },
  });
  show();
  await screen.findByText('본문 1');
  api.get.mockResolvedValue({ data: { revision: 4, threads: [thread(1), thread(2), thread(3)] } });
  write('저장한 뒤에 쓴 댓글');
  expect(await screen.findByText('본문 2')).toBeTruthy();
  expect(screen.getByText('본문 3')).toBeTruthy();
});

it('keeps the text and asks for the latest artifact when it changed meanwhile', async () => {
  api.post.mockRejectedValue(failure(409, { message: '변경', code: 'REVISION_CONFLICT' }));
  show();
  await screen.findByText('본문 1');
  const box = write('남겨 둘 글');
  expect((await screen.findByRole('alert')).textContent).toBe('aiArtifact.comments.stale');
  expect(changed).toHaveBeenCalledTimes(1);
  expect(box.value).toBe('남겨 둘 글');
});

it('keeps the request id when the same text is sent again after no answer', async () => {
  api.post.mockRejectedValue(new Error('network'));
  show();
  await screen.findByText('본문 1');
  write('한 번만 저장');
  await screen.findByRole('alert');
  fireEvent.click(screen.getByRole('button', { name: 'aiArtifact.comments.send' }));
  await waitFor(() => expect(api.post).toHaveBeenCalledTimes(2));
  expect(api.post.mock.calls[1][1].requestId).toBe(api.post.mock.calls[0][1].requestId);
});

it('replies, and offers resolve only where the server allows it', async () => {
  api.get.mockResolvedValue({
    data: { revision: 3, threads: [thread(1), thread(2, { canManage: true, statusVersion: 4 })] },
  });
  api.post.mockResolvedValue({
    data: {
      revision: 3,
      replayed: false,
      operation: 'artifact.thread.status',
      resultId: uuid(102),
      thread: thread(2, { canManage: true, status: 'resolved', statusVersion: 5 }),
    },
  });
  show();
  await screen.findByText('본문 2');
  expect(screen.getAllByRole('button', { name: '해결' })).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: '해결' }));
  expect(await screen.findByRole('button', { name: '다시 열기' })).toBeTruthy();
  expect(api.post.mock.calls[0].slice(0, 2)).toEqual([
    `/ai-artifacts/${id}/comments/${uuid(102)}/status`,
    { requestId: expect.any(String), status: 'resolved', expectedStatusVersion: 4 },
  ]);

  const first = document.getElementById(`comment-thread-${uuid(101)}`) as HTMLElement;
  fireEvent.change(within(first).getByLabelText('답글'), { target: { value: '네' } });
  fireEvent.click(within(first).getByRole('button', { name: '답글 남기기' }));
  await waitFor(() => expect(api.post).toHaveBeenCalledTimes(2));
  expect(api.post.mock.calls[1][0]).toBe(`/ai-artifacts/${id}/comments/${uuid(101)}/replies`);
});

it('marks and scrolls to the thread a notification names', async () => {
  const scroll = vi.fn();
  Element.prototype.scrollIntoView = scroll;
  show(`/ai-artifacts/${id}?thread=${uuid(101)}`);
  await screen.findByText('본문 1');
  expect(document.getElementById(`comment-thread-${uuid(101)}`)?.dataset.active).toBe('true');
  expect(scroll).toHaveBeenCalledTimes(1);
});

it('says comments are not available instead of failing when the server has none for this artifact', async () => {
  api.get.mockRejectedValue(failure(404));
  show();
  expect(await screen.findByText('aiArtifact.comments.unavailable')).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.queryByRole('textbox')).toBeNull();
});

it('offers a retry when the comments could not be read', async () => {
  api.get.mockRejectedValueOnce(failure(500));
  show();
  expect((await screen.findByRole('alert')).textContent).toBe('aiArtifact.comments.loadFailed');
  fireEvent.click(screen.getByRole('button', { name: 'aiArtifact.comments.refresh' }));
  expect(await screen.findByText('본문 1')).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
});

it('scrolls to the thread a notification names once a later read brings it', async () => {
  const scroll = vi.fn();
  Element.prototype.scrollIntoView = scroll;
  show(`/ai-artifacts/${id}?thread=${uuid(102)}`);
  await screen.findByText('본문 1');
  expect(scroll).not.toHaveBeenCalled();
  api.get.mockResolvedValue({ data: { revision: 3, threads: [thread(1), thread(2)] } });
  fireEvent.click(screen.getByRole('button', { name: 'aiArtifact.comments.refresh' }));
  await screen.findByText('본문 2');
  expect(scroll).toHaveBeenCalledTimes(1);
});

it('sends nothing after someone else signed in from another tab', async () => {
  show();
  await screen.findByText('본문 1');
  session.scope = 'session-b';
  write('앞 사람이 쓴 글');
  await waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
  expect(api.post).not.toHaveBeenCalled();
});

it('shows the words a comment is about, and says when they are gone', async () => {
  const anchor = { kind: 'text', start: 0, end: 8, quote: '**목표**를', prefix: '', suffix: '' };
  api.get.mockResolvedValue({
    data: {
      revision: 9,
      threads: [
        thread(1, { anchor, location: { status: 'exact', start: 0, end: 8 } }),
        thread(2, { anchor, location: { status: 'detached' } }),
        thread(3, { anchor: { ...anchor, quote: '' }, location: { status: 'detached' } }),
      ],
    },
  });
  show();
  await screen.findByText('본문 1');
  expect(screen.getAllByText('목표를')).toHaveLength(2);
  expect(screen.getAllByText('aiArtifact.comments.lost')).toHaveLength(2);
  expect(screen.queryByText('aiArtifact.comments.older')).toBeNull();
});

const passageAt = (quote: string, words: { prefix?: string; suffix?: string } = {}) => ({
  kind: 'text' as const,
  start: 0,
  end: quote.length,
  quote,
  prefix: words.prefix ?? '',
  suffix: words.suffix ?? '',
});
const mountWith = (client: QueryClient, props: Partial<React.ComponentProps<typeof ArtifactComments>>) => (
  <QueryClientProvider client={client}>
    <MemoryRouter initialEntries={['/ai-artifacts/' + id]}>
      <ArtifactComments id={id} revision={3} scope="session-a" onStale={changed} {...props} />
    </MemoryRouter>
  </QueryClientProvider>
);
const newClient = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

it('moves the focus to the composer when a passage is chosen, not when the passage is written on', async () => {
  const client = newClient();
  const view = render(mountWith(client, { onPassage: vi.fn() }));
  await screen.findByText('본문 1');
  const chosen = {};
  view.rerender(mountWith(client, { passage: passageAt('abcd'), choice: chosen, onPassage: vi.fn() }));
  const box = screen.getByLabelText(/aiArtifact\.comments\.new/) as HTMLTextAreaElement;
  await waitFor(() => expect(document.activeElement).toBe(box));

  box.blur();
  const page = document.createElement('button');
  document.body.append(page);
  page.focus();
  view.rerender(mountWith(client, { passage: passageAt('abcd', { prefix: 'x' }), choice: chosen, onPassage: vi.fn() }));
  expect(document.activeElement).toBe(page);
  page.remove();
});

it('clears only the passage that was sent, when another one was chosen while it was sending', async () => {
  const client = newClient();
  const onPassage = vi.fn();
  const view = render(mountWith(client, { onPassage }));
  await screen.findByText('본문 1');
  const sent = {};
  view.rerender(mountWith(client, { passage: passageAt('abcd'), choice: sent, onPassage }));
  let answer: (value: unknown) => void = () => undefined;
  api.post.mockReturnValue(new Promise(resolve => (answer = resolve)));
  write('첫 댓글');
  await waitFor(() => expect(api.post).toHaveBeenCalled());

  view.rerender(mountWith(client, { passage: passageAt('efgh'), choice: {}, onPassage }));
  answer({
    data: { revision: 3, replayed: false, operation: 'artifact.thread.create', resultId: uuid(102), thread: thread(2) },
  });
  await waitFor(() => expect(onPassage).toHaveBeenCalled());
  expect(onPassage).toHaveBeenCalledWith(sent);
});

it('sends a passage comment again with the place it was first sent with', async () => {
  const client = newClient();
  const choice = {};
  const view = render(mountWith(client, { passage: passageAt('abcd'), choice, onPassage: vi.fn() }));
  await screen.findByText('본문 1');
  api.post.mockRejectedValueOnce(new Error('network'));
  write('한 번만 저장');
  await screen.findByRole('alert');

  view.rerender(
    mountWith(client, {
      revision: 4,
      passage: { ...passageAt('abcd', { prefix: '새 ', suffix: ' 뒤' }), start: 2, end: 6 },
      choice,
      onPassage: vi.fn(),
    }),
  );
  fireEvent.click(screen.getByRole('button', { name: 'aiArtifact.comments.send' }));
  await waitFor(() => expect(api.post).toHaveBeenCalledTimes(2));
  expect(api.post.mock.calls[1][1]).toEqual(api.post.mock.calls[0][1]);
});

it('sends with the new place after the first place was not found', async () => {
  const client = newClient();
  const choice = {};
  const view = render(mountWith(client, { passage: passageAt('abcd'), choice, onPassage: vi.fn() }));
  await screen.findByText('본문 1');
  api.post.mockRejectedValueOnce(failure(409, { message: 'x', code: 'ARTIFACT_ANCHOR_NOT_LOCATED' }));
  write('다시 보낼 글');
  await screen.findByRole('alert');

  view.rerender(mountWith(client, { passage: passageAt('abcd', { prefix: '새 ' }), choice, onPassage: vi.fn() }));
  fireEvent.click(screen.getByRole('button', { name: 'aiArtifact.comments.send' }));
  await waitFor(() => expect(api.post).toHaveBeenCalledTimes(2));
  expect(api.post.mock.calls[1][1]).toMatchObject({ anchor: { prefix: '새 ' } });
});

it('keeps the words of a passage that is gone, and sends them nowhere until another place is chosen', async () => {
  const client = newClient();
  const choice = {};
  const onPassage = vi.fn();
  const view = render(mountWith(client, { choice, detached: true, onPassage }));
  await screen.findByText('본문 1');
  expect(screen.getByText('aiArtifact.comments.passageDeleted')).toBeTruthy();

  const box = write('남겨 둘 글');
  expect(api.post).not.toHaveBeenCalled();
  expect(box.value).toBe('남겨 둘 글');

  fireEvent.click(screen.getByRole('button', { name: 'aiArtifact.comments.wholeInstead' }));
  expect(onPassage).toHaveBeenCalledWith(choice);
  view.rerender(mountWith(client, { choice: null, detached: false, onPassage }));
  fireEvent.click(screen.getByRole('button', { name: 'aiArtifact.comments.send' }));
  await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1));
  expect(api.post.mock.calls[0][1]).toEqual({ requestId: expect.any(String), revision: 3, body: '남겨 둘 글' });
});
