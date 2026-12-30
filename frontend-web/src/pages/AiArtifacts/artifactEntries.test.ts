import { act, renderHook } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { useArtifactEntries } from './artifactEntries';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn(), del: vi.fn() }));
vi.mock('@/helpers/apiHelper', () => api);
const session = vi.hoisted(() => ({ scope: 'ann' }));
vi.mock('@/api/personalLibraryService', () => ({ personalLibrarySessionScope: () => session.scope }));

const ID = '11111111-1111-4111-8111-111111111111';
const PAGE = "<script>vanillameta.save('votes', 1)</script>";
const reason = (name: string) => ({ ask: 1, error: `aiArtifact.entries.${name}` });
const save = { ask: 1, act: 'save', list: 'votes', value: 'A' };
const read = { ask: 1, act: 'read', list: 'votes' };

function page({ id = ID as string | null, html = PAGE, signedIn = true, header = true } = {}) {
  const { result } = renderHook(() =>
    useArtifactEntries({ id: id ?? undefined, html, signedIn, allowlisted: async () => header }),
  );
  const say = async (entry: unknown, { pressed = true as unknown, sealed = true as unknown, metric = false } = {}) => {
    let answer;
    await act(async () => {
      answer = await result.current.answer({ entry, pressed, sealed }, metric);
    });
    return answer;
  };
  return { result, say };
}

beforeEach(() => {
  vi.clearAllMocks();
  session.scope = 'ann';
  api.put.mockResolvedValue({ data: { saved: true } });
  api.post.mockResolvedValue({ data: [] });
});

it('saves in the artifact on the screen, whatever else the page sends', async () => {
  const { say, result } = page();
  expect(result.current.used).toBe(true);
  expect(await say({ ...save, key: 'k', id: 'other', artifactId: 'other', by: 'ann' })).toEqual({ ask: 1 });
  expect(api.put).toHaveBeenCalledWith(`/ai-artifacts/${ID}/entries`, { list: 'votes', key: 'k', value: 'A' });
});

it('gives the page what everyone saved', async () => {
  const entries = [{ key: '', value: { a: 1 }, by: 'ann', mine: false, at: '2026-12-30T00:00:00.000Z' }];
  api.post.mockResolvedValue({ data: entries });
  const { say } = page();
  expect(await say(read, { pressed: false, metric: true })).toEqual({ ask: 1, data: entries });
  expect(api.post).toHaveBeenCalledWith(`/ai-artifacts/${ID}/entries/read`, { list: 'votes' });
});

it.each([
  ['behind a public link', { signedIn: false, id: null }, {}, 'public'],
  ['in a preview', { id: null }, {}, 'preview'],
  ['without the header', { header: false }, {}, 'browser'],
  ['in a browser that does not keep the page apart', {}, { sealed: false }, 'browser'],
])('neither reads nor saves %s', async (_name, options, message, expected) => {
  const { say } = page(options);
  expect(await say(read, message)).toEqual(reason(expected));
  expect(await say(save, message)).toEqual(reason(expected));
  expect(api.post).not.toHaveBeenCalled();
  expect(api.put).not.toHaveBeenCalled();
});

it.each([
  ['nobody pressed', { pressed: false }, 'press'],
  ['the frame does not say', { pressed: 'yes' }, 'press'],
  ['the page asked for a metric', { metric: true }, 'metric'],
])('neither saves nor removes when %s', async (_name, message, expected) => {
  const { say } = page();
  expect(await say(save, message)).toEqual(reason(expected));
  expect(await say({ ...save, act: 'remove' }, message)).toEqual(reason(expected));
  expect(api.put).not.toHaveBeenCalled();
  expect(api.post).not.toHaveBeenCalled();
});

it('says who will see it before a page that hides its calls can save', async () => {
  const { say, result } = page({ html: "<script>vanillameta['sa' + 've']('votes', 1)</script>" });
  expect(result.current.used).toBe(false);
  expect(await say(save)).toEqual(reason('again'));
  expect(api.put).not.toHaveBeenCalled();
  expect(result.current.used).toBe(true);
  expect(await say(save)).toEqual({ ask: 1 });
});

it.each([
  [400, 'invalid'],
  [404, 'denied'],
  [409, 'full'],
  [429, 'busy'],
  [500, 'failed'],
])('says why the server refused (%i)', async (status, expected) => {
  api.put.mockRejectedValue({ response: { status, data: {} } });
  const { say } = page();
  expect(await say(save)).toEqual(reason(expected));
});

it('sends a waiting save but no waiting read after the page was closed', async () => {
  let end: () => void = () => undefined;
  api.put.mockImplementationOnce(() => new Promise(resolve => (end = () => resolve({ data: {} }))));
  const { result, unmount } = renderHook(() =>
    useArtifactEntries({ id: ID, html: PAGE, signedIn: true, allowlisted: async () => true }),
  );
  const { answer } = result.current;
  const all = [save, read, save].map(entry => answer({ entry, pressed: true, sealed: true }, false));
  await vi.waitFor(() => expect(api.put).toHaveBeenCalledTimes(1));
  unmount();
  end();
  await Promise.all(all);
  expect(api.put).toHaveBeenCalledTimes(2);
  expect(api.post).not.toHaveBeenCalled();
});

it('reads after the save before it has ended', async () => {
  let end: () => void = () => undefined;
  api.put.mockImplementation(() => new Promise(resolve => (end = () => resolve({ data: {} }))));
  const { result } = renderHook(() =>
    useArtifactEntries({ id: ID, html: PAGE, signedIn: true, allowlisted: async () => true }),
  );
  await act(async () => {
    const saving = result.current.answer({ entry: save, pressed: true, sealed: true }, false);
    const reading = result.current.answer({ entry: { ...read, ask: 2 }, sealed: true }, false);
    await vi.waitFor(() => expect(api.put).toHaveBeenCalled());
    expect(api.post).not.toHaveBeenCalled();
    end();
    await saving;
    expect(await reading).toEqual({ ask: 2, data: [] });
  });
});

it('does not send a waiting save for the next account that signs in', async () => {
  const { result } = page();
  let finish: (value: unknown) => void = () => undefined;
  api.post.mockReturnValue(new Promise(resolve => (finish = resolve)));
  await act(async () => {
    void result.current.answer({ entry: read, sealed: true }, false);
  });
  let saving: Promise<unknown> = Promise.resolve();
  await act(async () => {
    saving = result.current.answer({ entry: save, pressed: true, sealed: true }, false);
  });
  session.scope = 'bob';
  await act(async () => finish({ data: [] }));
  expect(await saving).toEqual(reason('failed'));
  expect(api.put).not.toHaveBeenCalled();
});
