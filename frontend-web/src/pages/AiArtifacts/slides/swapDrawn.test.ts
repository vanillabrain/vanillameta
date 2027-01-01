import { afterEach, expect, it, vi } from 'vitest';
import { loadWeights } from './slidePage';
import { countUndrawn, LONGEST_WAIT_MS, swapDrawn } from './swapDrawn';

const page = document as unknown as { startViewTransition?: unknown };
/** Starts a swap, and tells whether the old view was let go. */
const swap = (update: () => void) => {
  const seen = { released: false };
  page.startViewTransition = (run: () => Promise<unknown>) => {
    void run().then(() => {
      seen.released = true;
    });
    return { ready: Promise.resolve() };
  };
  swapDrawn(update);
  return seen;
};
afterEach(() => {
  delete page.startViewTransition;
  vi.useRealTimers();
});

it('holds the old view until the frames of the new one are drawn', async () => {
  let draw: () => void;
  const seen = swap(() => countUndrawn(new Promise<void>(resolve => (draw = resolve))));
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(seen.released).toBe(false);
  draw();
  await vi.waitFor(() => expect(seen.released).toBe(true));
});

it('does not hold it for a frame that never gets drawn', async () => {
  vi.useFakeTimers();
  let give: () => void;
  const seen = swap(() => countUndrawn(new Promise<void>(resolve => (give = resolve))));
  await vi.advanceTimersByTimeAsync(LONGEST_WAIT_MS + 1);
  expect(seen.released).toBe(true);
  give();
});

it('changes at once in a browser that cannot hold a view', () => {
  const update = vi.fn();
  swapDrawn(update);
  expect(update).toHaveBeenCalledTimes(1);
});

it('gets the weights of all slides before they are shown', () => {
  const load = vi.fn<(font: string) => Promise<unknown[]>>(async () => []);
  loadWeights(
    { fonts: { load } } as unknown as Document,
    'h2{font:900 40px Pretendard}<p style="font-weight: 600;width:300px"><b style="font-weight:bold">',
  );
  expect(load.mock.calls.map(([font]) => font.slice(0, 3)).sort()).toEqual(['400', '600', '700', '900']);
});

it('reads a deck full of unfinished font rules without stopping the page', () => {
  const load = vi.fn<(font: string) => Promise<unknown[]>>(async () => []);
  const started = performance.now();
  loadWeights({ fonts: { load } } as unknown as Document, `<p>${'font:'.repeat(38000)}</p>`);
  expect(performance.now() - started).toBeLessThan(1000);
});
