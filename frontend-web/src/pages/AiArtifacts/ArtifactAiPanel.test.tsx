import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ArtifactAiPanel from './ArtifactAiPanel';
import type { AiArtifactTurn } from '@/api/aiArtifactService';
import { MetricProposal, proposalIn } from '@/api/metricProposal';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values: Record<string, string | number> = {}) =>
      [key, ...['revision', 'names', 'name', 'text', 'column', 'count'].map(name => values[name])].filter(Boolean).join(' '),
  }),
}));
vi.mock('@/api/personalLibraryService', () => ({ personalLibrarySessionScope: () => 'scope' }));
vi.mock('@/hooks/useAiStatus', () => ({ useAiStatus: () => ({ configured: true, provider: 'openai', model: 'm' }) }));
const sources = vi.hoisted(() => vi.fn(async (): Promise<{ id: number; name: string }[]> => []));
vi.mock('./artifactMetrics', () => ({ metricSources: sources }));
const service = vi.hoisted(() => ({ editByAi: vi.fn(), turns: vi.fn(), undoTurn: vi.fn() }));
vi.mock('@/api/aiArtifactService', () => ({ aiArtifactService: service }));

const id = '11111111-1111-4111-8111-111111111111';
const draft = vi.fn();
const reload = vi.fn(async () => undefined);
const busy = vi.fn();
const field = () => screen.getByRole('textbox') as HTMLTextAreaElement;
const send = (text: string) => {
  fireEvent.change(field(), { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: 'aiArtifact.ai.editSubmit' }));
};
const undoButton = () => screen.queryByRole('button', { name: /aiArtifact.ai.undo/ }) as HTMLButtonElement | null;
const turn = (turnId: number, instruction: string, revision: number | null, reply: string | null = null) => ({
  id: turnId,
  instruction,
  reply,
  ai: 'GPT',
  revision,
  undone: false,
  files: null as string[] | null,
  selected: null as string | null,
  metric: null as AiArtifactTurn['metric'],
  boards: null as AiArtifactTurn['boards'],
});
const told = (items: ReturnType<typeof turn>[], metricSource: number | null = null) => ({ items, metricSource });
const answered = (kept: ReturnType<typeof turn>, revision = kept.revision ?? 2) => ({
  id,
  kind: 'html',
  title: 'T',
  revision,
  updatedAt: '',
  turn: kept,
});
/** The server keeps the turn it answers with. */
const answers = (kept: ReturnType<typeof turn>) =>
  service.editByAi.mockImplementation(async () => {
    service.turns.mockResolvedValue(told([kept]));
    return answered(kept);
  });
const panel = (props: Partial<React.ComponentProps<typeof ArtifactAiPanel>> = {}) => (
  <ArtifactAiPanel
    id={id}
    revision={2}
    scope="scope"
    open
    owned
    onReload={reload}
    onBusyChange={busy}
    onDraft={draft}
    writing={false}
    about={null}
    onAboutRemove={vi.fn()}
    {...props}
  />
);
function show(props?: Parameters<typeof panel>[0]) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrap = (next?: Parameters<typeof panel>[0]) => (
    <QueryClientProvider client={client}>{panel(next)}</QueryClientProvider>
  );
  const view = render(wrap(props));
  return (next: Parameters<typeof panel>[0]) => view.rerender(wrap(next));
}

beforeEach(() => {
  vi.resetAllMocks();
  reload.mockResolvedValue(undefined);
  service.turns.mockResolvedValue(told([]));
});
afterEach(cleanup);

it('shows what was said on an earlier visit, and reads it only when the panel is opened', async () => {
  service.turns.mockResolvedValue(
    told([turn(1, '파랗게 해 줘', 2, '파랗게 바꿨습니다.'), turn(2, '몇 명이야?', null, '128명')]),
  );
  const again = show({ open: false });
  expect(service.turns).not.toHaveBeenCalled();
  again({ open: true });
  expect(await screen.findByText('파랗게 바꿨습니다.')).toBeInTheDocument();
  expect(screen.getByText('aiArtifact.ai.saved 2')).toBeInTheDocument();
  expect(screen.getByText('128명')).toBeInTheDocument();
  expect(screen.getByText('aiArtifact.ai.answered')).toBeInTheDocument();
  // A question in between does not take the way back from the last change away.
  expect(undoButton()).toBeEnabled();
});

it('shows a metric that the AI proposed as a card that leads to the filled-in form', async () => {
  const metric: MetricProposal = {
    sourceId: 3,
    label: '주문 수',
    aggregation: 'COUNT',
    unit: '건',
    decimalPlaces: 0,
  };
  answers({ ...turn(1, '주문 수도', null, '그 지표는 없습니다.'), metric });
  show();
  send('주문 수도');
  expect(await screen.findByText('metric.proposal.COUNT · 건')).toBeInTheDocument();
  const link = screen.getByRole('link', { name: 'aiArtifact.ai.metric.open' }) as HTMLAnchorElement;
  const { pathname, hash } = new URL(link.href);
  expect(pathname).toBe('/data/metric');
  expect(proposalIn(hash)).toEqual(metric);
});

it('calls the column of a proposed metric what people call it, and keeps that out of the link', async () => {
  const metric = {
    sourceId: 3,
    label: '매출',
    aggregation: 'SUM' as const,
    column: '____',
    unit: '',
    decimalPlaces: 0,
  };
  answers({ ...turn(1, '매출도', null, '없습니다.'), metric: { ...metric, columnLabel: '금액' } });
  show();
  send('매출도');
  expect(await screen.findByText('metric.proposal.SUM 금액')).toBeInTheDocument();
  const link = screen.getByRole('link', { name: 'aiArtifact.ai.metric.open' }) as HTMLAnchorElement;
  expect(link.href).not.toContain('columnLabel');
  expect(proposalIn(new URL(link.href).hash)).toEqual(metric);
});

it('shows the new revision after a change, and takes it back through the server', async () => {
  answers(turn(7, '파랗게 해 줘', 3, '바꿨습니다.'));
  service.undoTurn.mockResolvedValue(undefined);
  const again = show();
  send('파랗게 해 줘');
  expect(await screen.findByText('바꿨습니다.')).toBeInTheDocument();
  expect(service.editByAi).toHaveBeenCalledWith(id, 2, '파랗게 해 줘', expect.any(AbortSignal), {
    modelId: undefined,
    onDraft: draft,
  });
  expect(reload).toHaveBeenCalled();
  await waitFor(() => expect(field().value).toBe(''));

  // Someone changed it by hand afterwards: going back would drop that change too.
  again({ revision: 4 });
  expect(undoButton()).toBeNull();
  again({ revision: 3 });

  // While the next request runs, going back would make it fail.
  service.editByAi.mockImplementation(
    (...args: unknown[]) =>
      new Promise((_, reject) => (args[3] as AbortSignal).addEventListener('abort', () => reject(new Error('aborted')))),
  );
  send('제목도 바꿔 줘');
  await waitFor(() => expect(undoButton()).toBeDisabled());
  fireEvent.click(screen.getByRole('button', { name: 'aiArtifact.ai.stop' }));
  await waitFor(() => expect(undoButton()).toBeEnabled());

  service.turns.mockResolvedValue(told([{ ...turn(7, '파랗게 해 줘', 3, '바꿨습니다.'), undone: true }]));
  fireEvent.click(undoButton() as HTMLButtonElement);
  await waitFor(() => expect(service.undoTurn).toHaveBeenCalledWith(id, 7, 3));
  expect(await screen.findByText('aiArtifact.ai.undone 2')).toBeInTheDocument();
  expect(undoButton()).toBeNull();
});

it('shows an answer without reading the artifact again', async () => {
  answers(turn(8, '몇 명이야?', null, '128명입니다.'));
  show();
  send('몇 명이야?');
  expect(await screen.findByText('128명입니다.')).toBeInTheDocument();
  expect(reload).not.toHaveBeenCalled();
  expect(undoButton()).toBeNull();
});

it('offers no way back from the request that made the artifact', async () => {
  service.turns.mockResolvedValue(told([turn(1, '페이지를 만들어 줘', 1, '만들었습니다.')]));
  show({ revision: 1 });
  expect(await screen.findByText('만들었습니다.')).toBeInTheDocument();
  expect(undoButton()).toBeNull();
});

it('says so when a change could not be taken back, and shows what is saved', async () => {
  service.turns.mockResolvedValue(told([turn(1, '파랗게', 2)]));
  service.undoTurn.mockRejectedValue({ response: { status: 409, data: {} } });
  show();
  await waitFor(() => expect(undoButton()).toBeEnabled());
  fireEvent.click(undoButton() as HTMLButtonElement);
  expect(await screen.findByText('aiArtifact.ai.conflict')).toBeInTheDocument();
  expect(reload).toHaveBeenCalled();
});

it('still takes requests when the earlier conversation cannot be read', async () => {
  service.turns.mockRejectedValue(new Error('down'));
  show();
  expect(await screen.findByText('aiArtifact.ai.loadFailed')).toBeInTheDocument();
  answers(turn(9, '고쳐 줘', 3, '고쳤습니다.'));
  send('고쳐 줘');
  expect(await screen.findByText('고쳤습니다.')).toBeInTheDocument();
});

it('shows the answer even when the conversation still cannot be read', async () => {
  service.turns.mockRejectedValue(new Error('down'));
  service.editByAi.mockResolvedValue(answered(turn(9, '몇 명이야?', null, '128명입니다.')));
  show();
  expect(await screen.findByText('aiArtifact.ai.loadFailed')).toBeInTheDocument();
  send('몇 명이야?');
  await waitFor(() => expect(service.turns).toHaveBeenCalledTimes(2));
  expect(await screen.findByText('128명입니다.')).toBeInTheDocument();
  expect(screen.getByText('aiArtifact.ai.loadFailed')).toBeInTheDocument();

  // The next answer must not hide that earlier turns are still missing.
  const all = [turn(1, '파랗게', 2, '예전 답'), turn(9, '몇 명이야?', null, '128명입니다.'), turn(10, '왜?', null, '새 답')];
  service.editByAi.mockImplementation(async () => {
    service.turns.mockResolvedValue(told(all));
    return answered(all[2]);
  });
  send('왜?');
  expect(await screen.findByText('예전 답')).toBeInTheDocument();
  expect(screen.queryByText('aiArtifact.ai.loadFailed')).toBeNull();
});

it('shows a turn once when a read already brought it', async () => {
  const kept = turn(9, '몇 명이야?', null, '128명입니다.');
  service.turns.mockResolvedValue(told([kept]));
  service.editByAi.mockResolvedValue(answered(kept));
  show();
  expect(await screen.findByText('128명입니다.')).toBeInTheDocument();
  send('다시');
  await waitFor(() => expect(field().value).toBe(''));
  expect(screen.getAllByText('128명입니다.')).toHaveLength(1);
});

it('keeps the request text when the edit is refused, and says why', async () => {
  service.editByAi.mockRejectedValue({
    response: { status: 503, data: { data: { error: 'AI_BUDGET_EXHAUSTED', message: '이번 달 사용량을 모두 썼습니다.' } } },
  });
  show();
  send('표로 바꿔 줘');
  expect(await screen.findByText('이번 달 사용량을 모두 썼습니다.')).toBeInTheDocument();
  expect(field().value).toBe('표로 바꿔 줘');
});

it('reads the artifact and the conversation again when the answer never came', async () => {
  service.editByAi.mockRejectedValue({ message: 'timeout' });
  show();
  await waitFor(() => expect(service.turns).toHaveBeenCalledTimes(1));
  service.turns.mockResolvedValue(told([turn(3, '고쳐 줘', 3, '사실은 저장됨')]));
  send('고쳐 줘');
  expect(await screen.findByText('aiArtifact.ai.unknownEdit')).toBeInTheDocument();
  expect(await screen.findByText('사실은 저장됨')).toBeInTheDocument();
  expect(reload).toHaveBeenCalled();
});

it('tells the screen while a request runs, and stops it from the stop button', async () => {
  service.editByAi.mockImplementation(
    (_id: string, _rev: number, _text: string, signal: AbortSignal) =>
      new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')))),
  );
  show();
  send('멈춰 줘');
  await waitFor(() => expect(busy).toHaveBeenLastCalledWith(true));
  fireEvent.click(screen.getByRole('button', { name: 'aiArtifact.ai.stop' }));
  await waitFor(() => expect(busy).toHaveBeenLastCalledWith(false));
  expect(await screen.findByText('aiArtifact.ai.stoppedEdit')).toBeInTheDocument();
});

it('says that the right to edit is gone instead of asking to try again', async () => {
  service.editByAi.mockRejectedValue({ response: { status: 404, data: {} } });
  show({ owned: false });
  send('배경을 파랗게 해 줘');
  expect(await screen.findByText('aiArtifact.ai.refused')).toBeInTheDocument();
  expect(field().value).toBe('배경을 파랗게 해 줘');
});

it.each([
  ['saved', () => Promise.resolve(answered(turn(1, '고쳐 줘', 3)))],
  ['refused', () => Promise.reject({ response: { status: 400, data: {} } })],
  ['lost', () => Promise.reject({ message: 'timeout' })],
])('takes the draft away only after the artifact is read again, when the answer is %s', async (_, answer) => {
  const order: string[] = [];
  draft.mockImplementation(value => order.push(value ? 'draft' : 'gone'));
  reload.mockImplementation(async () => void order.push('read'));
  service.editByAi.mockImplementation(async (...args: any[]) => {
    args[4].onDraft({ kind: 'html', title: 'T', text: '<p>' });
    return answer();
  });
  show({ writing: true });
  send('고쳐 줘');
  await waitFor(() => expect(order[order.length - 1]).toBe('gone'));
  expect(order.filter(step => step !== 'read')).toEqual(['draft', 'gone']);
});

it('names the files a request was sent with', async () => {
  service.turns.mockResolvedValue(told([{ ...turn(1, '표로', 2), files: ['매출.xlsx', 'b.csv'] }, turn(2, '더 크게', 3)]));
  show();
  expect(await screen.findByText('더 크게')).toBeTruthy();
  const named = screen.getAllByText(/aiArtifact.ai.attached/);
  expect(named).toHaveLength(1);
  expect(named[0].textContent).toContain('매출.xlsx, b.csv');
  expect(named[0].closest('li')?.textContent).toContain('표로');
});

it('sends the marked part with the request, and lets go of it only once it is answered', async () => {
  const about = { text: '서울 59', before: '지역 ', after: ' 부산' };
  const onAboutRemove = vi.fn();
  service.editByAi.mockRejectedValueOnce(new Error('network'));
  show({ about, onAboutRemove });
  expect(screen.getByText('서울 59')).toBeInTheDocument();
  send('이걸 고쳐 줘');
  await waitFor(() => expect(busy).toHaveBeenLastCalledWith(false));
  expect(service.editByAi.mock.calls[0][4]).toMatchObject({ selected: about });
  expect(onAboutRemove).not.toHaveBeenCalled();

  answers({ ...turn(1, '이걸 고쳐 줘', 3), selected: '서울 59' });
  fireEvent.click(screen.getByRole('button', { name: 'aiArtifact.ai.editSubmit' }));
  expect(await screen.findByText('aiArtifact.ai.selectedOf 서울 59')).toBeInTheDocument();
  expect(onAboutRemove).toHaveBeenCalled();
});

it('lets the person take the marked part out of the request', () => {
  const onAboutRemove = vi.fn();
  show({ about: { text: '서울 59', before: '', after: '' }, onAboutRemove });
  fireEvent.click(screen.getByRole('button', { name: 'aiArtifact.ai.selectedRemove' }));
  expect(onAboutRemove).toHaveBeenCalled();
});

describe('a design with several boards', () => {
  const [a, b, c] = ['A안', 'B안', 'C안'].map((name, at) => ({ id: `b${at + 1}`, name }));
  const none = { changed: [], added: [], removed: [], kept: 0, reordered: false };
  const said = (boards: Partial<NonNullable<AiArtifactTurn['boards']>>) => ({
    ...turn(1, '제목', 3),
    boards: { at: b, ...none, ...boards },
  });
  const onBoard = vi.fn();
  const board = { ...b, others: 2 };

  it('says which board a request is about, sends it, and says that only this one changed', async () => {
    answers(said({ changed: [b], kept: 2 }));
    show({ board, onBoard });
    expect(screen.getByText('aiArtifact.design.ai.lookingAt B안')).toBeInTheDocument();
    send('제목');
    expect(await screen.findByText('aiArtifact.design.ai.only B안 2')).toBeInTheDocument();
    expect(service.editByAi.mock.calls[0][4]).toMatchObject({ board: 'b2' });
    expect(onBoard).not.toHaveBeenCalled();
  });

  it('names every board that changed, came or went, and shows the first of them when the one looked at stayed', async () => {
    answers(said({ changed: [a, c], added: [{ id: 'b4', name: 'D안' }], removed: [{ id: 'b5', name: 'E안' }], kept: 1 }));
    show({ board, onBoard });
    send('A안과 C안을 바꿔 줘');
    const text = [
      'aiArtifact.design.ai.changed A안, C안',
      'aiArtifact.design.ai.added D안',
      'aiArtifact.design.ai.removed E안',
      'aiArtifact.design.ai.kept 1',
    ].join(' ');
    expect(await screen.findByText(text)).toBeInTheDocument();
    await waitFor(() => expect(onBoard).toHaveBeenCalledWith('b1'));
    expect(reload.mock.invocationCallOrder[0]).toBeLessThan(onBoard.mock.invocationCallOrder[0]);
  });

  it('does not say that a board changed when only the title did', async () => {
    service.turns.mockResolvedValue(told([said({ kept: 3 })]));
    show({ board });
    expect(await screen.findByText('aiArtifact.design.ai.none')).toBeInTheDocument();
  });

  it('says that the order changed, alone and beside another change', async () => {
    service.turns.mockResolvedValue(
      told([said({ kept: 3, reordered: true }), { ...said({ changed: [b], kept: 2, reordered: true }), id: 2 }]),
    );
    show({ board });
    expect(await screen.findByText('aiArtifact.design.ai.reordered aiArtifact.design.ai.none')).toBeInTheDocument();
    expect(
      screen.getByText('aiArtifact.design.ai.changed B안 aiArtifact.design.ai.kept 2 aiArtifact.design.ai.reordered'),
    ).toBeInTheDocument();
  });

  it('sends the board that a part was marked on, also after another one is looked at', async () => {
    answers(said({ changed: [b], kept: 2 }));
    const about = { text: '제목', before: '', after: '' };
    const again = show({ board, about });
    again({ board: { ...a, others: 2 }, about });
    expect(screen.getByText('aiArtifact.design.ai.lookingAt B안')).toBeInTheDocument();
    send('여기');
    await waitFor(() => expect(service.editByAi.mock.calls[0][4]).toMatchObject({ board: 'b2' }));
  });

  it('says nothing about boards when there is only one', () => {
    show({ board: { ...a, others: 0 } });
    expect(screen.queryByText(/lookingAt/)).not.toBeInTheDocument();
  });
});

it('sends the data that the page reads its numbers from, unless the person picks otherwise', async () => {
  sources.mockResolvedValueOnce([
    { id: 4, name: '비용' },
    { id: 9, name: '매출' },
  ]);
  service.turns.mockResolvedValue(told([], 9));
  const kept = turn(3, '지역별로도 보여 줘', 3);
  service.editByAi.mockResolvedValue(answered(kept));
  show();
  const data = (await screen.findByLabelText('aiArtifact.metrics.pick')) as HTMLSelectElement;
  await waitFor(() => expect(data.value).toBe('9'));
  send('지역별로도 보여 줘');
  await waitFor(() => expect(service.editByAi.mock.lastCall?.[4]).toMatchObject({ metricSource: 9 }));
  await waitFor(() => expect(data).toBeEnabled());
  expect(data.value).toBe('9');
  fireEvent.change(data, { target: { value: '' } });
  send('제목만 바꿔 줘');
  await waitFor(() => expect(service.editByAi).toHaveBeenCalledTimes(2));
  expect(service.editByAi.mock.lastCall?.[4].metricSource).toBeUndefined();
});
