import { act, cleanup, fireEvent, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { textAnchorAt } from '../Reports/reportAnchor';
import { usePassages } from './usePassages';

const markdown = 'Sales were **above** the goal.';
const passages = [{ id: 'one', anchor: textAnchorAt(markdown, 13, 18) }];
const shown = new Map<string, Set<Range>>();
const wordsShown = () => Array.from(shown.get('artifact-comment') ?? []).map(String);
const pageOf = (html: string) => {
  const page = document.createElement('div');
  page.innerHTML = html;
  return document.body.appendChild(page);
};

beforeEach(() => {
  shown.clear();
  vi.stubGlobal('CSS', { highlights: shown });
  vi.stubGlobal(
    'Highlight',
    class extends Set<Range> {
      constructor(...ranges: Range[]) {
        super(ranges);
      }
    },
  );
  Range.prototype.getClientRects = () => [{ left: 0, right: 9, top: 0, bottom: 9 }] as never;
});
afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  delete (Range.prototype as any).getClientRects;
});

it('shows a passage once its page is drawn, and on the page that takes its place', async () => {
  const onPick = vi.fn();
  const [written, read] = [pageOf('<p>Sales were <strong>above</strong> the goal.</p>'), pageOf('')];
  const { rerender } = renderHook(root => usePassages({ root, markdown, passages, active: null, onPick }), {
    initialProps: written,
  });
  await waitFor(() => expect(wordsShown()).toEqual(['above']));

  rerender(read);
  await act(async () => {
    read.innerHTML = '<p>Sales were <strong>above</strong> the goal.</p>';
  });
  await waitFor(() => {
    expect(wordsShown()).toEqual(['above']);
    expect(read.contains(Array.from(shown.get('artifact-comment') ?? [])[0].startContainer)).toBe(true);
  });
  fireEvent.click(read, { clientX: 5, clientY: 5 });
  expect(onPick).toHaveBeenCalledWith('one');
});

it('scrolls to a passage that is made active before the page is drawn, once it is drawn', async () => {
  const scrollIntoView = vi.fn();
  Element.prototype.scrollIntoView = scrollIntoView;
  Range.prototype.getBoundingClientRect = () => ({ top: 900, bottom: 910, left: 0, right: 9 } as DOMRect);
  const page = pageOf('');
  const onPick = vi.fn();
  const { rerender } = renderHook(
    ({ active }: { active: string | null }) => usePassages({ root: page, markdown, passages, active, onPick }),
    { initialProps: { active: null } },
  );
  await act(() => new Promise(done => setTimeout(done, 50)));
  rerender({ active: 'one' });
  await act(async () => {
    page.innerHTML = '<p>Sales were <strong>above</strong> the goal.</p>';
  });
  await waitFor(() => expect(wordsShown()).toEqual(['above']));
  await waitFor(() => expect(scrollIntoView).toHaveBeenCalled());
  delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  delete (Range.prototype as { getBoundingClientRect?: unknown }).getBoundingClientRect;
});
