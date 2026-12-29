import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { readAttachedFile } from './attachedFile';

const { terminated, worker } = vi.hoisted(() => ({
  terminated: vi.fn(),
  worker: { does: 'hang' as 'hang' | 'break' | 'load nothing' | 'be blocked' | 'never start' },
}));

vi.mock('./file.worker?worker', () => ({
  default: class {
    onmessage?: (event: { data: unknown }) => void;
    onerror?: () => void;
    terminate = terminated;
    constructor() {
      if (worker.does === 'be blocked') throw new DOMException('Blocked', 'SecurityError');
      if (worker.does === 'never start') return;
      queueMicrotask(() => (worker.does === 'load nothing' ? this.onerror?.() : this.onmessage?.({ data: 'ready' })));
    }
    postMessage() {
      if (worker.does === 'break') queueMicrotask(() => this.onerror?.());
    }
  },
}));

const csv = () => Object.assign(new File(['a,b'], 'a.csv'), { arrayBuffer: async () => new ArrayBuffer(3) });

beforeEach(() => terminated.mockClear());
afterEach(() => vi.useRealTimers());

it.each([
  ['load nothing', 'reader', 1],
  ['be blocked', 'reader', 0],
  ['break', 'tooMuch', 1],
] as const)('when the worker does this: %s, it says %s', async (does, problem, stopped) => {
  worker.does = does;
  expect(await readAttachedFile(csv())).toBe(problem);
  expect(terminated).toHaveBeenCalledTimes(stopped);
});

it('stops a file that keeps the worker busy', async () => {
  vi.useFakeTimers();
  worker.does = 'hang';
  const answer = readAttachedFile(csv());
  await vi.advanceTimersByTimeAsync(29_000);
  expect(terminated).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1_000);
  expect(await answer).toBe('tooMuch');
  expect(terminated).toHaveBeenCalledTimes(1);
});

it('gives up on a worker whose download never ends', async () => {
  vi.useFakeTimers();
  worker.does = 'never start';
  const answer = readAttachedFile(csv());
  await vi.advanceTimersByTimeAsync(59_000);
  expect(terminated).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1_000);
  expect(await answer).toBe('reader');
  expect(terminated).toHaveBeenCalledTimes(1);
});
