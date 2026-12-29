import { act, renderHook } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { useArtifactMetrics } from './artifactMetrics';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
const get = vi.hoisted(() => vi.fn());
vi.mock('@/helpers/apiHelper', () => ({ get }));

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
  get.mockReset();
  get.mockResolvedValue({ data: { status: 'SUCCESS', data: values } });
});

it('gives the values the server allows, names the metric once, and reads the same question once', async () => {
  const { result, ask } = page();
  expect(await ask({ ask: 1, id: 7, by: 'day', per: 'month' })).toEqual({ ask: 1, data: values });
  expect(await ask({ ask: 2, id: 7, by: 'day', per: 'month' })).toEqual({ ask: 2, data: values });
  expect(get).toHaveBeenCalledTimes(1);
  expect(get).toHaveBeenCalledWith('/bi/metrics/7/values', { by: 'day', per: 'month' }, expect.anything());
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
  expect(get).not.toHaveBeenCalled();
  expect(result.current).toMatchObject({ read: [], problems: [reason(expected)] });
});

it.each([
  [403, 'denied'],
  [400, 'invalid'],
  [500, 'failed'],
])('says why the server gave no number (%i)', async (status, expected) => {
  get.mockRejectedValue({ response: { status, data: {} } });
  const { ask } = page();
  expect(await ask({ ask: 1, id: 7 })).toEqual({ ask: 1, error: reason(expected) });
});

it.each([{ id: '7/../../users' }, { id: -1 }, { id: 7, by: 5 }, {}])('sends no request for %j', async question => {
  const { ask } = page();
  expect(await ask({ ask: 1, ...question })).toEqual({ ask: 1, error: reason('invalid') });
  expect(get).not.toHaveBeenCalled();
});

it('stops a page that asks for ever more', async () => {
  const { ask } = page();
  for (let id = 1; id <= 30; id += 1) await ask({ ask: id, id });
  expect(await ask({ ask: 31, id: 31 })).toEqual({ ask: 31, error: reason('tooMany') });
  expect(get).toHaveBeenCalledTimes(30);
});
