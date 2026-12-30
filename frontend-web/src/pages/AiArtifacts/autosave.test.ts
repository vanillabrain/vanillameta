import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { aiArtifactService } from '@/api/aiArtifactService';
import { personalLibrarySessionScope } from '@/api/personalLibraryService';
import { dropDraft, keptDraft } from './keptDrafts';
import { SLIDES, useAutosave } from './autosave';

vi.mock('@/api/aiArtifactService', () => ({ aiArtifactService: { update: vi.fn(), detail: vi.fn() } }));
const update = vi.mocked(aiArtifactService.update);
const detail = vi.mocked(aiArtifactService.detail);
const artifact = { id: 'one', title: '제목', content: { html: 'A' }, revision: 5 };
vi.mock('@/api/personalLibraryService', () => ({ personalLibrarySessionScope: vi.fn() }));
const scope = vi.mocked(personalLibrarySessionScope);
const key = 'slides-test';
const keptNow = () => {
  const { title, draft, base } = keptDraft(key);
  return { written: { title, text: (draft as any).text }, base, images: [] };
};
const start = (more = {}) => renderHook(() => useAutosave({ form: SLIDES, artifact, keepAs: key, ...more }));
const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const refusal = (status: number) => Object.assign(new Error(), { response: { status } });
const text = (body: string) => ({ title: '제목', text: body });

beforeEach(() => {
  vi.useFakeTimers();
  scope.mockReturnValue('me');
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
  act(() => result.current.write({ title: ' ', text: 'B' }));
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

it('leaves the saving to the editor that opened last', async () => {
  const first = start();
  update.mockRejectedValue(new Error('offline'));
  act(() => first.result.current.write(text('B')));
  first.unmount();
  await pass(0);
  const second = start({ kept: keptNow() });
  act(() => second.result.current.write(text('C')));
  await pass(1500);
  update.mockClear().mockResolvedValue(6);
  await pass(30_000);
  expect(update.mock.calls.map(call => call.slice(1, 4))).toEqual([[5, '제목', { html: 'C' }]]);
  expect(second.result.current.state).toBe('saved');
  expect(keptDraft(key)).toBeUndefined();
});

it('goes on from the save that the editor before it was still in', async () => {
  const first = start();
  let finish: (revision: number) => void;
  update.mockReturnValueOnce(new Promise(resolve => (finish = resolve)));
  act(() => first.result.current.write(text('B')));
  first.unmount();
  const second = start({ kept: keptNow() });
  act(() => second.result.current.write(text('C')));
  await pass(5000);
  expect(update).toHaveBeenCalledTimes(1);
  update.mockResolvedValue(7);
  await act(async () => finish(6));
  await pass(1500);
  expect(update.mock.calls.slice(1).map(call => call.slice(1, 4))).toEqual([[6, '제목', { html: 'C' }]]);
  expect(second.result.current.state).toBe('saved');
});

it('never sends the text of one person as another', async () => {
  const { result, unmount } = start();
  act(() => result.current.write(text('B')));
  scope.mockReturnValue('someone else');
  await pass(1500);
  unmount();
  await pass(20_000);
  expect(update).not.toHaveBeenCalled();
});

it('tells what it saved, also after the editor closed', async () => {
  const onSaved = vi.fn();
  const { result, unmount } = start({ onSaved });
  act(() => result.current.write(text('B')));
  unmount();
  await pass(0);
  expect(onSaved.mock.calls).toEqual([[{ title: '제목', content: { html: 'B' }, revision: 6, images: [] }]]);
});

it('goes on from a save whose answer was lost, here and in the next editor', async () => {
  const lost = async (first: ReturnType<typeof start>, before: string) => {
    update.mockReset().mockRejectedValueOnce(new Error('timeout')).mockRejectedValueOnce(new Error('offline'));
    act(() => first.result.current.write(text(before)));
    await pass(1500);
    act(() => first.result.current.write(text(`${before} more`)));
    await pass(1500);
    detail.mockResolvedValue({ ...artifact, content: { html: before }, revision: 6 } as any);
    update.mockRejectedValueOnce(refusal(409)).mockResolvedValue(7);
  };
  const one = start();
  await lost(one, 'B');
  act(() => one.result.current.write(text('B most')));
  await pass(1500);
  expect(one.result.current.state).toBe('saved');
  expect(update.mock.calls.slice(-1)[0].slice(1, 4)).toEqual([6, '제목', { html: 'B most' }]);
  one.unmount();

  const two = start();
  await lost(two, 'C');
  update.mockReset().mockRejectedValueOnce(new Error('offline')).mockRejectedValueOnce(refusal(409)).mockResolvedValue(7);
  two.unmount();
  await pass(0);
  const three = start({ kept: keptNow() });
  act(() => three.result.current.write(text('C most')));
  await pass(1500);
  expect(three.result.current.state).toBe('saved');
  expect(update.mock.calls.slice(-1)[0].slice(1, 4)).toEqual([6, '제목', { html: 'C most' }]);
});

it('saves an undo over a save whose answer was lost', async () => {
  const { result } = start();
  update.mockReset().mockRejectedValueOnce(new Error('timeout'));
  act(() => result.current.write(text('B')));
  await pass(1500);
  act(() => result.current.write(text('A')));
  expect(result.current.state).toBe('waiting');
  detail.mockResolvedValue({ ...artifact, content: { html: 'B' }, revision: 6 } as any);
  update.mockRejectedValueOnce(refusal(409)).mockResolvedValue(7);
  await pass(1500);
  expect(update.mock.calls.slice(-1)[0].slice(1, 4)).toEqual([6, '제목', { html: 'A' }]);
  expect(result.current.state).toBe('saved');
});

it('counts as saved after the person let go of the text', async () => {
  const { result } = start();
  update.mockReset().mockRejectedValue(new Error('offline'));
  act(() => result.current.write(text('B')));
  await pass(1500);
  act(() => result.current.discard());
  update.mockClear();
  expect(await result.current.flush()).toBe(true);
  expect(update).not.toHaveBeenCalled();
});

it('saves an undo from an editor that closed before the lost answer was made up for', async () => {
  const first = start();
  update.mockReset().mockRejectedValue(new Error('offline'));
  act(() => first.result.current.write(text('B')));
  await pass(1500);
  act(() => first.result.current.write(text('A')));
  first.unmount();
  await pass(0);
  detail.mockResolvedValue({ ...artifact, content: { html: 'B' }, revision: 6 } as any);
  update.mockReset().mockRejectedValueOnce(refusal(409)).mockResolvedValue(7);
  const second = start({ kept: keptNow() });
  await pass(0);
  expect(update.mock.calls.slice(-1)[0].slice(1, 4)).toEqual([6, '제목', { html: 'A' }]);
  expect(second.result.current.state).toBe('saved');
});

it('keeps an undo to the saved text while a save is still on its way', async () => {
  const { result } = start();
  let finish: (revision: number) => void;
  update.mockReturnValueOnce(new Promise(resolve => (finish = resolve)));
  act(() => result.current.write(text('B')));
  await pass(1500);
  act(() => result.current.write(text('A')));
  expect(keptDraft(key)?.draft).toEqual({ kind: 'slides', text: 'A' });
  await act(async () => finish(6));
  await pass(1500);
  expect(update.mock.calls.slice(-1)[0].slice(1, 4)).toEqual([6, '제목', { html: 'A' }]);
  expect(result.current.state).toBe('saved');
});

it.each([401, 429])('keeps an undo when a save without an answer was refused with %s on the next try', async status => {
  const { result } = start();
  update.mockReset().mockRejectedValueOnce(new Error('timeout')).mockRejectedValueOnce(refusal(status));
  act(() => result.current.write(text('B')));
  await pass(1500);
  await pass(10_000);
  expect(update).toHaveBeenCalledTimes(2);
  act(() => result.current.write(text('A')));
  // The server may hold B.
  expect(keptDraft(key)?.draft).toEqual({ kind: 'slides', text: 'A' });
});

it('knows its own text again after a long time without the server', async () => {
  const { result } = start();
  update.mockReset().mockRejectedValue(new Error('offline'));
  act(() => result.current.write(text('B')));
  await pass(250_000);
  act(() => result.current.write(text('C')));
  await pass(1500);
  detail.mockResolvedValue({ ...artifact, content: { html: 'C' }, revision: 6 } as any);
  update.mockReset().mockRejectedValueOnce(refusal(409)).mockResolvedValue(7);
  act(() => result.current.write(text('D')));
  await pass(1500);
  expect(result.current.state).toBe('saved');
  expect(update.mock.calls.slice(-1)[0].slice(1, 4)).toEqual([6, '제목', { html: 'D' }]);
});
