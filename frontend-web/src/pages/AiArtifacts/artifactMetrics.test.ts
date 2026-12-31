import { act, renderHook } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { useArtifactMetrics } from './artifactMetrics';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
const post = vi.hoisted(() => vi.fn());
vi.mock('@/helpers/apiHelper', () => ({ post }));

const values = { label: '매출', unit: '원', decimalPlaces: 0, rows: [{ value: 311 }], complete: true };
const reason = (name: string) => `aiArtifact.metrics.${name}`;

function page({ signedIn = true, header = true } = {}) {
  const { result } = renderHook(() => useArtifactMetrics(signedIn, async () => header));
  const ask = async (metric: unknown, sealed: unknown = true) => {
    let answer;
    await act(async () => {
      answer = await result.current.answer({ metric, sealed });
    });
    return answer;
  };
  return { result, ask };
}

beforeEach(() => {
  post.mockReset();
  post.mockResolvedValue({ data: { status: 'SUCCESS', data: values } });
});

it('gives the values the server allows, names the metric once, and reads the same question once', async () => {
  const { result, ask } = page();
  expect(await ask({ ask: 1, id: 7, by: 'day', per: 'month' })).toEqual({ ask: 1, data: values });
  expect(await ask({ ask: 2, id: 7, by: 'day', per: 'month' })).toEqual({ ask: 2, data: values });
  expect(post).toHaveBeenCalledTimes(1);
  expect(post).toHaveBeenCalledWith('/bi/metrics/values', { id: 7, by: 'day', per: 'month' }, expect.anything());
  expect(result.current).toMatchObject({ read: ['매출'], problems: [] });
});

it.each([
  ['behind a public link', { signedIn: false }, true, 'public'],
  ['when the server did not send the header', { header: false }, true, 'browser'],
  ['when the browser does not apply it', {}, false, 'browser'],
  ['when the frame does not say', {}, 'yes', 'browser'],
])('reads nothing %s, and says so', async (_name, options, sealed, expected) => {
  const { result, ask } = page(options);
  expect(await ask({ ask: 1, id: 7 }, sealed)).toEqual({ ask: 1, error: reason(expected) });
  expect(post).not.toHaveBeenCalled();
  expect(result.current).toMatchObject({ read: [], problems: [reason(expected)] });
});

it.each([
  [403, 'denied'],
  [400, 'invalid'],
  [500, 'failed'],
])('says why the server gave no number (%i)', async (status, expected) => {
  post.mockRejectedValue({ response: { status, data: {} } });
  const { ask } = page();
  expect(await ask({ ask: 1, id: 7 })).toEqual({ ask: 1, error: reason(expected) });
});

it.each([
  [503, 'DATABASE_BUSY', 'busy'],
  [504, 'DATABASE_SLOW', 'slow'],
  [409, 'DATABASE_CHANGED', 'changed'],
  [409, 'DATABASE_ZONE', 'zone'],
  [502, 'DATABASE_FAILED', 'failed'],
])('says what a company database could not do, and asks again (%i %s)', async (status, code, expected) => {
  post.mockRejectedValueOnce({ response: { status, data: { success: false, code: status, data: { code, message: 'x' } } } });
  const { ask } = page();
  expect(await ask({ ask: 1, id: 7 })).toEqual({ ask: 1, error: reason(expected) });
  const exact = { ...values, rows: [{ value: '9007199254740993' }] };
  post.mockResolvedValueOnce({ data: { status: 'SUCCESS', data: exact } });
  expect(await ask({ ask: 2, id: 7 })).toEqual({ ask: 2, data: exact });
});

it.each([{ id: '7/../../users' }, { id: -1 }, { id: 7, by: 5 }, {}])('sends no request for %j', async question => {
  const { ask } = page();
  expect(await ask({ ask: 1, ...question })).toEqual({ ask: 1, error: reason('invalid') });
  expect(post).not.toHaveBeenCalled();
});

it('stops a page that asks for ever more', async () => {
  const { ask } = page();
  for (let id = 1; id <= 30; id += 1) await ask({ ask: id, id });
  expect(await ask({ ask: 31, id: 31 })).toEqual({ ask: 31, error: reason('tooMany') });
  expect(post).toHaveBeenCalledTimes(30);
});

it('asks the server for four at a time, and again for one that failed', async () => {
  const waiting: ((ok: boolean) => void)[] = [];
  post.mockImplementation(
    () =>
      new Promise((resolve, reject) => {
        waiting.push(ok => (ok ? resolve({ data: { data: values } }) : reject({ response: { status: 503 } })));
      }),
  );
  const { result, unmount } = renderHook(() => useArtifactMetrics(true, async () => true));
  const answers = Array.from({ length: 6 }, (_, i) =>
    result.current.answer({ metric: { ask: i, id: i + 1 }, sealed: true }),
  );
  await vi.waitFor(() => expect(waiting).toHaveLength(4));
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(waiting).toHaveLength(4);
  await act(async () => {
    waiting[0](false);
    expect(await answers[0]).toEqual({ ask: 0, error: reason('failed') });
    waiting[1](true);
    await answers[1];
  });
  await vi.waitFor(() => expect(waiting).toHaveLength(6));
  void result.current.answer({ metric: { ask: 9, id: 1 }, sealed: true });
  await act(async () => {
    waiting.slice(2).forEach(done => done(true));
    await Promise.all(answers);
  });
  await vi.waitFor(() => expect(waiting).toHaveLength(7));

  // All four lanes wait, and two more questions behind them. Nothing starts once the page is closed.
  const last = [11, 12, 13, 14, 15].map(id => result.current.answer({ metric: { ask: id, id }, sealed: true }));
  await vi.waitFor(() => expect(waiting).toHaveLength(10));
  unmount();
  waiting.slice(6).forEach(done => done(true));
  expect((await Promise.all(last)).filter(({ error }) => error)).toHaveLength(2);
  expect(waiting).toHaveLength(10);
});
