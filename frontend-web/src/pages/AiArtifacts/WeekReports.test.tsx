import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import ArtifactBody from './ArtifactBody';

vi.mock('react-i18next', async () => {
  const { default: ko } = await import('@/i18n/locales/ko');
  const t = (key: string, args: Record<string, unknown> = {}) => {
    const text = key.split('.').reduce<any>((from, part) => from?.[part], ko);
    return typeof text === 'string' ? text.replace(/{{(\w+)}}/g, (_, name) => String(args[name])) : key;
  };
  return { useTranslation: () => ({ t, i18n: { language: 'ko' } }) };
});
const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn() }));
vi.mock('@/helpers/apiHelper', () => ({ ...api, del: vi.fn() }));
const session = vi.hoisted(() => ({ scope: 'a' }));
vi.mock('@/api/personalLibraryService', () => ({ personalLibrarySessionScope: () => session.scope }));

const id = '33333333-3333-4333-8333-333333333333';
const [THIS, LAST, OLDER] = ['2026-12-28', '2026-12-21', '2026-12-14'];
const report = (more: object = {}) => ({
  metricId: 7,
  dateColumn: 'day',
  week: LAST,
  label: '매출',
  unit: '원',
  decimalPlaces: 0,
  value: 1200,
  inProgress: false,
  reportedAt: '2026-12-28T00:12:00.000Z',
  reportedBy: 'minji',
  timeZone: 'Asia/Seoul',
  calculationChanged: false,
  ...more,
});
const status = (more: object = {}) => ({
  currentWeek: THIS,
  timeZone: 'Asia/Seoul',
  timeZoneSet: true,
  canReport: true,
  reports: [] as object[],
  hidden: 0,
  ...more,
});
const LABELS: Record<number, string> = { 7: '매출', 8: '주문' };
const weekly = (metric: number, value: unknown, more: object = {}) => ({
  label: LABELS[metric],
  unit: '원',
  decimalPlaces: 0,
  rows: [{ name: LAST, value }],
  complete: true,
  byDate: true,
  ...more,
});
const refused = (code: number, body: object = {}) => ({ response: { status: code, data: body } });

let now: Record<number, unknown>;
let server: ReturnType<typeof status>;
beforeEach(() => {
  vi.stubGlobal('fetch', async () => new Response(null, { headers: { 'Connection-Allowlist': '()' } }));
  session.scope = 'a';
  now = { 7: 1200, 8: 30 };
  server = status();
  api.get.mockReset().mockImplementation(async () => ({ data: server }));
  api.post.mockReset().mockImplementation(async (_, { id: metric, by }) => ({
    data: { data: weekly(metric, now[metric], { byDate: by && by !== 'branch' }) },
  }));
  api.put.mockReset().mockImplementation(async (url: string, { metricId, dateColumn }) => {
    const saved = report({
      metricId,
      dateColumn,
      label: LABELS[metricId],
      week: url.split('/').at(-1),
      value: now[metricId],
      reportedAt: '2026-12-29T00:00:00.000Z',
      reportedBy: 'me',
    });
    server = { ...server, reports: [...server.reports.filter((one: any) => one.metricId !== metricId), saved] };
    return { data: { report: saved, kept: 'this' } };
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function open(artifact: any = { kind: 'html', content: { html: '<p>x</p>' } }, props: object = {}) {
  const client = new QueryClient();
  const body = (shown: any) => (
    <QueryClientProvider client={client}>
      <ArtifactBody artifact={shown} reader="member" entries={{ id, owned: true }} {...props} />
    </QueryClientProvider>
  );
  const { container, rerender } = render(body(artifact));
  const ask = async (...questions: object[]) => {
    const source = container.querySelector('iframe')?.contentWindow as Window;
    await act(async () => {
      questions.forEach((metric, index) =>
        window.dispatchEvent(
          new MessageEvent('message', { data: { metric: { ask: index, ...metric }, sealed: true }, source }),
        ),
      );
    });
  };
  return { ask, show: (shown: any) => rerender(body(shown)) };
}
const byDay = (metric: number) => ({ id: metric, by: 'day', per: 'week' });
const strip = () => screen.findByRole('region', { name: '주간 보고' });
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const confirm = async (count: number) => {
  const button = await screen.findByRole('button', { name: `${count}개 보고하기` });
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
};

it('reports what the page read by date for last week, after it listed the values and what they replace', async () => {
  server = status({ reports: [report({ value: 900 })] });
  const { ask } = open();
  await ask(byDay(7), { id: 8, by: 'day', per: 'month' }, { id: 8 });
  expect(await strip()).toHaveTextContent('아직 보고하지 않은 지표: 주문 (day)');
  expect(await strip()).not.toHaveTextContent('날짜로 읽지 않아');
  press('다시 보고하기');
  const dialog = await screen.findByRole('alertdialog');
  await waitFor(() => expect(dialog).toHaveTextContent('30원'));
  const [first, second] = within(dialog).getAllByRole('listitem');
  expect(first).toHaveTextContent(/매출 \(day\)1,200원.*minji.*보고한 900원/);
  expect(second).not.toHaveTextContent('지우고');
  expect(api.put).not.toHaveBeenCalled();
  await confirm(2);
  await waitFor(async () => expect(await strip()).toHaveTextContent('2개를 모두 보고했습니다.'));
  expect(api.put.mock.calls.map(([url, body]) => [url, body])).toEqual([
    [`/ai-artifacts/${id}/week-reports/${LAST}`, { metricId: 7, dateColumn: 'day' }],
    [`/ai-artifacts/${id}/week-reports/${LAST}`, { metricId: 8, dateColumn: 'day' }],
  ]);
  expect(await strip()).toHaveTextContent(/매출 \(day\)1,200원me/);
});

it('says which metrics are not read by date, without those that are read by date as well', async () => {
  server = status({ reports: [report()] });
  await open().ask({ id: 7 }, byDay(7), { id: 8 });
  await waitFor(async () => expect(await strip()).toHaveTextContent(/날짜로 읽지 않아 보고하지 않는 지표: 주문$/));
  expect(await strip()).toHaveTextContent('매출 (day)1,200원');
});

it('names a date column as people do, on every line and in the list to confirm', async () => {
  const kept = { metricId: 9, label: '환불', dateColumn: '____', dateColumnLabel: '환불일', metricDeleted: true };
  // The server was busy with a file and sent this one without the name.
  server = status({ reports: [report(kept), report({ dateColumn: '___' })] });
  api.post.mockImplementation(async (_, { id: metric }) => ({
    data: { data: weekly(metric, now[metric], { byLabel: '주문일' }) },
  }));
  await open().ask({ id: 7, by: '___', per: 'week' }, { id: 8, by: '___', per: 'week' });
  await waitFor(async () => expect(await strip()).toHaveTextContent('아직 보고하지 않은 지표: 주문 (주문일)'));
  expect(await strip()).toHaveTextContent('매출 (주문일)1,200원');
  expect(await strip()).toHaveTextContent('환불 (환불일)1,200원');
  press('다시 보고하기');
  const items = within(await screen.findByRole('alertdialog')).getAllByRole('listitem');
  expect(items.map(item => item.textContent)).toEqual([
    expect.stringMatching(/^매출 \(주문일\)/),
    expect.stringMatching(/^주문 \(주문일\)/),
  ]);
  await confirm(2);
  await waitFor(async () => expect(await strip()).toHaveTextContent('2개를 모두 보고했습니다.'));
  expect(await strip()).not.toHaveTextContent('___');
});

it('keeps the stored name of a date column that has no other', async () => {
  server = status({ reports: [report({ dateColumn: '___', metricDeleted: true })] });
  api.post.mockRejectedValue(refused(400));
  await open().ask({ id: 7, by: '___', per: 'week' });
  expect(await strip()).toHaveTextContent('매출 (___)1,200원');
});

it('gives the focus back to the button when the list is closed', async () => {
  await open().ask(byDay(7));
  await strip();
  press('보고하기');
  fireEvent.click(await screen.findByRole('button', { name: '취소' }));
  await waitFor(() => expect(screen.getByRole('button', { name: '보고하기' })).toHaveFocus());
});

it('adds a metric that the page reads later', async () => {
  const { ask } = open();
  await ask(byDay(7));
  expect(await strip()).toHaveTextContent('지표: 매출 (day)');
  await ask(byDay(8));
  await waitFor(async () => expect(await strip()).toHaveTextContent('지표: 매출 (day), 주문 (day)'));
});

it.each([
  [1200.4, null],
  [1201, '지금 1,201원'],
  [null, '지금 데이터 없음'],
])('shows the value of now (%s) only when it looks different', async (value, text) => {
  now[7] = value;
  server = status({ canReport: false, reports: [report()] });
  await open().ask(byDay(7));
  await waitFor(async () => expect(await strip()).not.toHaveTextContent('읽는 중'));
  if (text) expect(await strip()).toHaveTextContent(text);
  else expect(await strip()).not.toHaveTextContent('지금');
});

it('does not take a week that was cut off for one without data', async () => {
  api.post.mockResolvedValue({ data: { data: weekly(7, 1, { rows: [{ name: OLDER, value: 1 }], complete: false }) } });
  server = status({ reports: [report()] });
  await open().ask(byDay(7));
  await waitFor(async () => expect(await strip()).toHaveTextContent('지금 값을 읽지 못했습니다.'));
  press('다시 보고하기');
  await waitFor(() => expect(screen.getByRole('alertdialog')).toHaveTextContent('보고하지 않습니다'));
  expect(screen.getByRole('button', { name: '0개 보고하기' })).toBeDisabled();
});

it('opens a reader on the newest reported week without a button, and says what is particular about a report', async () => {
  const marks = { week: THIS, inProgress: true, calculationChanged: true, timeZone: 'UTC', reportedBy: null };
  server = status({
    canReport: false,
    timeZone: 'UTC',
    timeZoneSet: false,
    hidden: 2,
    reports: [report({ week: OLDER, timeZone: 'Asia/Seoul' }), report(marks)],
  });
  await open().ask(byDay(7));
  const region = await strip();
  expect(within(region).getByRole('combobox', { name: '볼 주' })).toHaveValue(THIS);
  expect(within(region).getAllByRole('option')).toHaveLength(2);
  expect(region).toHaveTextContent('관리자가 회사 시간대를 아직 정하지 않았습니다');
  expect(region).toHaveTextContent('진행 중에 보고했습니다');
  expect(region).toHaveTextContent('보고한 뒤 계산법이 바뀌었습니다');
  expect(region).toHaveTextContent('지표 중 2개는 볼 권한이 없어 어느 주에도 보이지 않습니다');
  expect(region).not.toHaveTextContent('기준이었습니다');
  expect(screen.queryByRole('button', { name: /보고하기/ })).toBeNull();
  fireEvent.change(within(region).getByRole('combobox'), { target: { value: OLDER } });
  expect(region).toHaveTextContent('보고할 때는 Asia/Seoul 기준이었습니다.');
});

it('shows no strip to a reader without reports, on a public link, and for a page that reads no metric', async () => {
  server = status({ canReport: false, hidden: 3 });
  await open().ask(byDay(7));
  await waitFor(() => expect(api.get).toHaveBeenCalled());
  await act(async () => undefined);
  expect(screen.queryByRole('region')).toBeNull();
  cleanup();
  api.get.mockClear();
  await open(undefined, { reader: 'public' }).ask(byDay(7));
  cleanup();
  open();
  await act(async () => undefined);
  expect(api.get).not.toHaveBeenCalled();
});

it('offers no report of what the server refuses as wrong', async () => {
  api.post.mockImplementation(async (_, { id: metric }) => {
    if (metric === 8) throw refused(400);
    return { data: { data: weekly(metric, 1) } };
  });
  await open().ask(byDay(7), byDay(8));
  await waitFor(async () => expect(await strip()).toHaveTextContent('보고하지 않은 지표: 매출 (day)'));
  expect(await strip()).not.toHaveTextContent('지표 8');
});

it('keeps the number of a deleted metric, without a value of now and without reporting it again', async () => {
  api.post.mockRejectedValue(refused(400));
  server = status({ reports: [report({ metricDeleted: true })] });
  await open().ask(byDay(7));
  expect(await strip()).toHaveTextContent('1,200원');
  expect(await strip()).toHaveTextContent('지표가 삭제되어 보고한 숫자만 남아 있습니다.');
  expect(await strip()).not.toHaveTextContent('지금');
  expect(screen.queryByRole('button', { name: /보고하기/ })).toBeNull();
  expect(api.post).toHaveBeenCalledTimes(1);
});

it('tries only the failed line again', async () => {
  const { ask } = open();
  await ask(byDay(7), byDay(8));
  await strip();
  api.put.mockRejectedValueOnce(refused(503, { code: 'DATABASE_BUSY' }));
  press('보고하기');
  await confirm(2);
  await waitFor(async () => expect(await strip()).toHaveTextContent('2개 중 1개를 보고하지 못했습니다.'));
  expect(await strip()).toHaveTextContent('회사 DB가 지금 바빠서');
  api.put.mockClear();
  press('다시 시도: 매출 (day)');
  await waitFor(async () => expect(await strip()).toHaveTextContent('2개를 모두 보고했습니다.'));
  expect(api.put.mock.calls.map(([, body]) => body.metricId)).toEqual([7]);
});

it('asks again when a colleague reported while the list was open, and says when a newer report was kept', async () => {
  const { ask } = open();
  await ask(byDay(7));
  await strip();
  press('보고하기');
  await waitFor(() => expect(screen.getByRole('button', { name: '1개 보고하기' })).toBeEnabled());
  server = status({ reports: [report({ value: 1100, reportedBy: 'colleague' })] });
  await confirm(1);
  await waitFor(() => expect(screen.getByRole('alertdialog')).toHaveTextContent('그사이 보고가 바뀌었습니다'));
  expect(screen.getByRole('alertdialog')).toHaveTextContent(/colleague.*1,100원/);
  expect(api.put).not.toHaveBeenCalled();
  const newer = report({ value: 1150, reportedAt: '2026-12-30T00:00:00.000Z', reportedBy: 'colleague' });
  api.put.mockImplementationOnce(async () => {
    server = status({ reports: [newer] });
    return { data: { report: newer, kept: 'newer' } };
  });
  await confirm(1);
  await waitFor(async () => expect(await strip()).toHaveTextContent('그사이 더 새로운 보고가 있어'));
  expect(await strip()).toHaveTextContent(/1,150원colleague/);
});

it('ends a report that is running when the page gets a new version, and tells how it went', async () => {
  const { ask, show } = open();
  await ask(byDay(7), byDay(8));
  await strip();
  press('보고하기');
  let finish: () => void = () => undefined;
  const save = api.put.getMockImplementation() as (...args: any[]) => Promise<unknown>;
  api.put.mockImplementationOnce(async (...args) => {
    await new Promise<void>(resolve => (finish = resolve));
    return save(...args);
  });
  await confirm(2);
  await waitFor(() => expect(api.put).toHaveBeenCalledTimes(1));
  show({ kind: 'html', content: { html: '<p>new</p>' } });
  await ask(byDay(7), byDay(8));
  await act(async () => finish());
  await waitFor(async () => expect(await strip()).toHaveTextContent('2개를 모두 보고했습니다.'));
  expect(api.put).toHaveBeenCalledTimes(2);
});

it('reports nothing more once someone else has signed in', async () => {
  const { ask } = open();
  await ask(byDay(7), byDay(8));
  await strip();
  press('보고하기');
  const save = api.put.getMockImplementation() as (...args: any[]) => Promise<unknown>;
  api.put.mockImplementationOnce(async (...args) => {
    session.scope = 'b';
    return save(...args);
  });
  await confirm(2);
  await waitFor(() => expect(api.put).toHaveBeenCalled());
  await act(async () => void (await new Promise(resolve => setTimeout(resolve, 30))));
  expect(api.put).toHaveBeenCalledTimes(1);
});

it('has at most two reads at a time, of the page and of the strip together', async () => {
  let [running, most] = [0, 0];
  api.post.mockImplementation(async (_, { id: metric }) => {
    running += 1;
    most = Math.max(most, running);
    await new Promise(resolve => setTimeout(resolve, 5));
    running -= 1;
    return { data: { data: weekly(metric, 1) } };
  });
  server = status({ reports: [report(), report({ metricId: 8 }), report({ metricId: 8, dateColumn: 'paid' })] });
  const { ask } = open();
  await ask({ id: 7 }, { id: 8 }, { id: 7, by: 'day', per: 'month' }, { id: 8, by: 'day', per: 'month' });
  await waitFor(() => expect(api.post).toHaveBeenCalledTimes(7));
  await waitFor(() => expect(running).toBe(0));
  expect(most).toBe(2);
});

it.each([[[byDay(7)]], [[byDay(7), byDay(8)]]])(
  'calls no metric unreported that this person may not read, and offers no report of it alone',
  async questions => {
    api.post.mockImplementation(async (_, { id: metric }) => {
      if (metric === 7) throw refused(403);
      return { data: { data: weekly(metric, 1) } };
    });
    server = status({ hidden: 1 });
    await open().ask(...questions);
    expect(await strip()).toHaveTextContent('지표 중 1개는 볼 권한이 없어');
    await waitFor(() => expect(screen.queryAllByRole('button', { name: '보고하기' })).toHaveLength(questions.length - 1));
    if (questions.length > 1) expect(await strip()).toHaveTextContent('보고하지 않은 지표: 주문 (day)');
    else expect(await strip()).not.toHaveTextContent('보고하지 않은');
    expect(await strip()).not.toHaveTextContent('지표 7');
  },
);

it.each([[200], [403], [500]])(
  'asks itself where the browser keeps numbers from the page, and lists what may be read (%s)',
  async code => {
    const mayRead = code === 200;
    vi.stubGlobal('fetch', async () => new Response(null));
    if (!mayRead) api.post.mockRejectedValue(refused(code));
    await open().ask(byDay(7));
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1));
    if (mayRead) expect(await strip()).toHaveTextContent('보고하지 않은 지표: 매출 (day)');
    await act(async () => undefined);
    expect(screen.queryAllByRole('region')).toHaveLength(mayRead ? 1 : 0);
  },
);

it('tells a date column from a text column by the word of the server, not by how the names look', async () => {
  const names = (name: string, byDate: boolean) => ({ byDate, rows: [{ name, value: 1 }] });
  api.post.mockImplementation(async (_, { id: metric }) => ({
    data: { data: weekly(metric, 1, metric === 7 ? names('infinity', true) : names('2026-12-21', false)) },
  }));
  await open().ask({ id: 7, by: 'day' }, { id: 8, by: 'code' });
  await waitFor(async () => expect(await strip()).toHaveTextContent('보고하지 않은 지표: 매출 (day)'));
  expect(await strip()).toHaveTextContent('날짜로 읽지 않아 보고하지 않는 지표: 주문');
});

it('stops calling a metric unreported once this person may not read it any more', async () => {
  const { ask } = open();
  await ask(byDay(7));
  expect(await strip()).toHaveTextContent('보고하지 않은 지표: 매출 (day)');
  api.post.mockRejectedValue(refused(403));
  await ask({ id: 7, by: 'day', per: 'month' });
  await waitFor(() => expect(screen.queryByRole('region')).toBeNull());
});

it('leaves a value that is not a number out of the list and out of the report', async () => {
  now[7] = 'NaN';
  await open().ask(byDay(7), byDay(8));
  await strip();
  press('보고하기');
  await waitFor(() => expect(screen.getByRole('alertdialog')).toHaveTextContent(/매출 \(day\)보고하지 않습니다.*NaN/));
  await confirm(1);
  await waitFor(async () => expect(await strip()).toHaveTextContent('1개를 모두 보고했습니다.'));
  expect(api.put.mock.calls.map(([, body]) => body.metricId)).toEqual([8]);
});

it('keeps the value that was read last when an older answer comes after it', async () => {
  server = status({ reports: [report()] });
  const { ask } = open();
  api.post.mockResolvedValueOnce({ data: { data: weekly(7, 1200) } });
  let answerLate: (answer: object) => void = () => undefined;
  api.post.mockImplementationOnce(() => new Promise(resolve => (answerLate = resolve)));
  await ask({ id: 7, by: 'day', per: 'month' });
  await strip();
  await waitFor(() => expect(api.post).toHaveBeenCalledTimes(2));
  now[7] = 1500;
  press('다시 보고하기');
  await waitFor(() => expect(screen.getByRole('alertdialog')).toHaveTextContent('1,500원'));
  await act(async () => answerLate({ data: { data: weekly(7, 1300) } }));
  expect(screen.getByRole('alertdialog')).toHaveTextContent('1,500원');
  expect(screen.getByRole('alertdialog')).not.toHaveTextContent('1,300원');
});

it('says that the week changed while the list was open, and reports it only after another look', async () => {
  await open().ask(byDay(7));
  fireEvent.change(within(await strip()).getByRole('combobox'), { target: { value: THIS } });
  press('보고하기');
  await waitFor(() => expect(screen.getByRole('button', { name: '1개 보고하기' })).toBeEnabled());
  server = status({ currentWeek: '2027-01-04' });
  await confirm(1);
  await waitFor(() => expect(screen.getByRole('alertdialog')).toHaveTextContent('그사이 이번 주가 바뀌었습니다.'));
  expect(screen.getByRole('alertdialog')).toHaveTextContent('지난주 12/28–1/3 보고');
  expect(api.put).not.toHaveBeenCalled();
  await confirm(1);
  await waitFor(async () => expect(await strip()).toHaveTextContent('1개를 모두 보고했습니다.'));
});

it('does not report a week that closed while the list was open', async () => {
  await open().ask(byDay(7));
  await strip();
  press('보고하기');
  await waitFor(() => expect(screen.getByRole('button', { name: '1개 보고하기' })).toBeEnabled());
  server = status({ currentWeek: '2027-01-04' });
  await confirm(1);
  await waitFor(() => expect(screen.getByRole('alertdialog')).toHaveTextContent('이 주는 이제 보고할 수 없습니다.'));
  expect(screen.getByRole('button', { name: '1개 보고하기' })).toBeDisabled();
  expect(api.put).not.toHaveBeenCalled();
});

it('shows what became of a report whose week closed on the way', async () => {
  await open().ask(byDay(7));
  await strip();
  press('보고하기');
  api.put.mockImplementationOnce(async () => {
    server = status({ currentWeek: '2027-01-04' });
    throw refused(400, { code: 'WEEK_CLOSED' });
  });
  await confirm(1);
  await waitFor(async () => expect(await strip()).toHaveTextContent('이번 주가 바뀌어 이 주는 이제 보고할 수 없습니다.'));
  await waitFor(async () => expect(within(await strip()).getByRole('combobox')).toHaveValue(LAST));
  await waitFor(() => expect(screen.queryByRole('button', { name: /다시 시도/ })).toBeNull());
  expect(await strip()).toHaveTextContent('이번 주가 바뀌어');
});

it('goes away with a new version of the page that reads no metric', async () => {
  server = status({ reports: [report()] });
  const { ask, show } = open();
  await ask(byDay(7));
  await strip();
  show({ kind: 'html', content: { html: '<p>new</p>' } });
  await waitFor(() => expect(screen.queryByRole('region')).toBeNull());
});

it('lists the metrics that the cells of a sheet read by date', async () => {
  const rows = [['=METRIC(7, "day", "2026-12-21", "week")'], ['=METRIC(8, "day", "2026-12-21")'], ['=METRIC(8)']];
  open({ kind: 'sheet', content: { columns: ['a'], rows } });
  await waitFor(async () => expect(await strip()).toHaveTextContent('보고하지 않은 지표: 매출 (day), 주문 (day)'));
  expect(await strip()).not.toHaveTextContent('날짜로 읽지 않아');
});

it('says so when the reports cannot be loaded, and loads them on request', async () => {
  api.get.mockRejectedValueOnce(refused(500));
  server = status({ reports: [report()] });
  await open().ask(byDay(7));
  expect(await screen.findByRole('alert')).toHaveTextContent('보고한 숫자를 불러오지 못했습니다.');
  press('다시 시도');
  expect(await screen.findByText('1,200원')).toBeInTheDocument();
});
