import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { aiArtifactService } from '@/api/aiArtifactService';
import { dropDraft, keptDraft } from '../keptDrafts';
import { useAutosave } from './autosave';

vi.mock('@/api/aiArtifactService', () => ({ aiArtifactService: { update: vi.fn(), detail: vi.fn() } }));
const update = vi.mocked(aiArtifactService.update);
const detail = vi.mocked(aiArtifactService.detail);
const artifact = { id: 'one', title: '제목', content: { html: 'A' }, revision: 5 };
const key = 'slides-test';
const start = (more = {}) => renderHook(() => useAutosave({ artifact, keepAs: key, ...more }));
const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const refusal = (status: number) => Object.assign(new Error(), { response: { status } });
const text = (html: string) => ({ title: '제목', html });

beforeEach(() => {
  vi.useFakeTimers();
  let revision = 5;
  update.mockReset().mockImplementation(async () => (revision += 1));
  detail.mockReset();
});
afterEach(() => {
  dropDraft(key);
  vi.useRealTimers();
});

it('saves once after a pause, and goes on with its own version for ten minutes', async () => {
  const { result } = start();
  act(() => result.current.write(text('B')));
  await pass(1000);
  act(() => result.current.write(text('C')));
  expect(result.current.state).toBe('waiting');
  expect(keptDraft(key)?.draft).toEqual({ kind: 'slides', text: 'C' });
  await pass(1500);
  expect(update.mock.calls).toEqual([['one', 5, '제목', { html: 'C' }, [], false]]);
  expect(result.current.state).toBe('saved');
  expect(keptDraft(key)).toBeUndefined();

  act(() => result.current.write(text('D')));
  await pass(1500);
  expect(update.mock.calls[1]).toEqual(['one', 6, '제목', { html: 'D' }, [], true]);
  await pass(10 * 60_000);
  act(() => result.current.write(text('E')));
  await pass(1500);
  expect(update.mock.calls[2][5]).toBe(false);
});

it('saves what was written during a save after it, over the new revision', async () => {
  const { result } = start();
  let finish: (revision: number) => void;
  update.mockReturnValueOnce(new Promise(resolve => (finish = resolve)));
  act(() => result.current.write(text('B')));
  await pass(1500);
  act(() => result.current.write(text('C')));
  await pass(5000);
  expect(update).toHaveBeenCalledTimes(1);
  await act(async () => finish(6));
  await pass(1500);
  expect(update.mock.calls[1].slice(1, 4)).toEqual([6, '제목', { html: 'C' }]);
  expect(result.current.state).toBe('saved');
});

it('tries again when the server cannot be reached, and saves at once when the editor closes', async () => {
  const { result, unmount } = start();
  update.mockRejectedValueOnce(new Error('offline'));
  act(() => result.current.write(text('B')));
  await pass(1500);
  expect(result.current.state).toBe('offline');
  await pass(10_000);
  expect(result.current.state).toBe('saved');
  act(() => result.current.write(text('C')));
  unmount();
  expect(update).toHaveBeenCalledTimes(3);
});

it('stops over the work of someone else until the person decides, and loses neither', async () => {
  const { result } = start();
  update.mockRejectedValueOnce(refusal(409));
  detail.mockResolvedValue({ ...artifact, content: { html: 'theirs' }, revision: 9 } as any);
  act(() => result.current.write(text('B')));
  await pass(1500);
  expect(result.current.state).toBe('conflict');
  act(() => result.current.write(text('C')));
  await pass(20_000);
  expect(update).toHaveBeenCalledTimes(1);
  expect(keptDraft(key)?.draft).toEqual({ kind: 'slides', text: 'C' });
  await act(() => result.current.overwrite());
  // Not a step of the own version: theirs has to stay in the history.
  expect(update.mock.calls[1]).toEqual(['one', 9, '제목', { html: 'C' }, [], false]);
  expect(result.current.state).toBe('saved');
});

it('takes a refusal over its own lost save for saved', async () => {
  const { result } = start();
  update.mockRejectedValueOnce(refusal(409));
  detail.mockResolvedValue({ ...artifact, content: { html: 'B' }, revision: 6 } as any);
  act(() => result.current.write(text('B')));
  await pass(1500);
  expect(result.current.state).toBe('saved');
  act(() => result.current.write(text('C')));
  await pass(1500);
  expect(update.mock.calls[1][1]).toBe(6);
});

it('waits for a title and says when the text is too long', async () => {
  const { result } = start();
  act(() => result.current.write({ title: ' ', html: 'B' }));
  await pass(1500);
  expect(result.current.state).toBe('noTitle');
  act(() => result.current.write(text('x'.repeat(200_001))));
  await pass(1500);
  expect(result.current.state).toBe('tooLong');
  expect(update).not.toHaveBeenCalled();
  expect(await result.current.flush()).toBe(false);
});

it('sends a new picture with the first save that shows it', async () => {
  const { result } = start();
  const image = { id: '0123456789abcdef', name: 'a.png', url: 'data:image/png;base64,AAAA' } as any;
  act(() => result.current.write(text('B vm-image:0123456789abcdef'), [image]));
  await pass(1500);
  act(() => result.current.write(text('C vm-image:0123456789abcdef')));
  await pass(1500);
  expect(update.mock.calls.map(call => call[4])).toEqual([[image], []]);
});
