import React from 'react';
import { act, cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Board } from './boards';
import DesignCanvas from './DesignCanvas';

const boards: Board[] = ['b1', 'b2'].map(id => ({ id, name: id, width: 1000, height: 500, html: '' }));
const onActive = vi.fn();
let width = 1200;
const drawn = (active: string) => (
  <DesignCanvas
    boards={boards}
    active={active}
    onActive={onActive}
    label="canvas"
    draw={(board, by) => (
      <div data-testid={board.id} data-zoom={by}>
        {Math.round(by * 100)}
      </div>
    )}
  />
);
const show = () => render(drawn('b1'));
const zoom = () => Number(screen.getByTestId('b1').textContent);
const button = (name: string) => screen.getByRole('button', { name });
const canvas = () => screen.getByRole('list').parentElement;
const pointer = (type: 'pointerDown' | 'pointerMove' | 'pointerUp', x: number, y: number, more: object = {}) => {
  const event = createEvent[type](screen.getByTestId('b2'), { bubbles: true, cancelable: true });
  const facts = { pointerId: 1, pointerType: 'touch', button: 0, clientX: x, clientY: y, ...more };
  for (const [name, value] of Object.entries(facts)) Object.defineProperty(event, name, { value });
  fireEvent(screen.getByTestId('b2'), event);
};

beforeEach(() => {
  width = 1200;
  onActive.mockReset();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn();
      disconnect = vi.fn();
    },
  );
  vi.stubGlobal('scrollBy', vi.fn());
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => width);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(800);
  // A browser gives every finger to what it touches.
  HTMLElement.prototype.hasPointerCapture = () => true;
  HTMLElement.prototype.setPointerCapture = vi.fn();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete HTMLElement.prototype.hasPointerCapture;
  delete HTMLElement.prototype.setPointerCapture;
});

it('shows all boards at first, and one across the width on a phone with the edge of the next', () => {
  show();
  expect(zoom() * 20).toBeLessThan(1200);
  cleanup();
  width = 390;
  show();
  const seenOfNext = 390 - (12 + 10 * zoom() + 24);
  expect(seenOfNext).toBeGreaterThan(15);
  expect(seenOfNext).toBeLessThan(40);
  fireEvent.click(button('aiArtifact.design.view.all'));
  expect(zoom() * 20).toBeLessThan(390);
  cleanup();
  render(
    <DesignCanvas {...{ onActive }} boards={[boards[0]]} active="b1" label="canvas" draw={(_, by) => <p>{by * 1000}</p>} />,
  );
  expect(screen.getByText('366')).toBeTruthy();
});

it('zooms by button and by the wheel with Ctrl, and leaves a plain wheel to scrolling', () => {
  show();
  fireEvent.click(button('100%'));
  expect(zoom()).toBe(100);
  fireEvent.click(button('aiArtifact.design.view.larger'));
  expect(zoom()).toBe(125);
  expect(fireEvent.wheel(canvas(), { deltaY: 100 })).toBe(true);
  expect(zoom()).toBe(125);
  // Not passed on: the browser would make the whole page larger.
  expect(fireEvent.wheel(canvas(), { deltaY: 20, ctrlKey: true })).toBe(false);
  expect(zoom()).toBeLessThan(125);
  for (let turn = 0; turn < 40; turn += 1) fireEvent.click(button('aiArtifact.design.view.larger'));
  expect(zoom()).toBe(400);
});

it('pans with one finger over a board, and zooms with two', () => {
  show();
  fireEvent.click(button('100%'));
  canvas().scrollLeft = 0;
  pointer('pointerDown', 300, 300);
  pointer('pointerMove', 200, 300);
  expect(canvas().scrollLeft).toBe(100);
  // A finger that only passes by picks nothing.
  expect(onActive).not.toHaveBeenCalled();
  pointer('pointerDown', 300, 300, { pointerId: 2 });
  pointer('pointerMove', 400, 300, { pointerId: 2 });
  expect(zoom()).toBe(200);
});

/** What the browser lays out, with the first board at 32, 70 of a canvas that starts at 0, 0. */
const layOut = () => {
  const at = { left: 0, top: 0 };
  const scale = () => Number(screen.getByTestId('b1').dataset.zoom);
  const most = { left: () => 9999, top: () => 500 * scale() + 140 - 800 };
  for (const side of ['left', 'top'] as const)
    Object.defineProperty(canvas(), side === 'left' ? 'scrollLeft' : 'scrollTop', {
      configurable: true,
      get: () => at[side],
      set: (value: number) => {
        at[side] = Math.max(0, Math.min(most[side](), value));
      },
    });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function rect(this: HTMLElement) {
    if (this === canvas()) return new DOMRect(0, 0, width, 800);
    const index = boards.findIndex(({ id }) => this.dataset.testid === id || this.querySelector(`[data-testid=${id}]`));
    const by = scale();
    const gap = Math.max(24, 80 * by);
    return index < 0
      ? new DOMRect()
      : new DOMRect(32 + index * (1000 * by + gap) - at.left, 70 - at.top, 1000 * by, 500 * by);
  });
};

it('keeps the point under the pointer again once an edge of the canvas has moved it', () => {
  show();
  layOut();
  const place = () => {
    const frame = screen.getByTestId('b2').getBoundingClientRect();
    return (250 - frame.top) / Number(screen.getByTestId('b2').dataset.zoom);
  };
  const before = place();
  for (let turn = 0; turn < 14; turn += 1)
    fireEvent.wheel(canvas(), { deltaY: -20, ctrlKey: true, clientX: 900, clientY: 250 });
  expect(zoom()).toBe(400);
  expect(Math.abs(place() - before)).toBeLessThan(2);
});

describe('on a phone', () => {
  beforeEach(() => {
    width = 390;
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());
  const swipe = (by: number) => {
    pointer('pointerDown', 300, 300);
    pointer('pointerMove', 300 - by, 300);
    fireEvent.scroll(canvas());
  };
  const rest = () => act(() => void vi.advanceTimersByTime(500));

  it('means the board that is seen most once the scrolling is over, and leaves it where it is', () => {
    const { rerender } = show();
    layOut();
    swipe(300);
    rest();
    // The finger is still there.
    expect(onActive).not.toHaveBeenCalled();
    pointer('pointerUp', 0, 300);
    rest();
    expect(onActive.mock.calls).toEqual([['b2']]);
    rerender(drawn('b2'));
    expect(canvas().scrollLeft).toBe(300);
  });

  it('stays with the board when most of the window still shows it', () => {
    show();
    layOut();
    swipe(100);
    pointer('pointerUp', 200, 300);
    rest();
    expect(onActive).not.toHaveBeenCalled();
  });

  it('zooms with two fingers on a board that is open for marking words', () => {
    render(
      <DesignCanvas
        boards={boards}
        active="b1"
        onActive={onActive}
        label="canvas"
        draw={(board, by) => (board.id === 'b1' ? <iframe title="b1" data-testid="b1" data-zoom={by} /> : null)}
      />,
    );
    const frame = screen.getByTestId('b1') as HTMLIFrameElement;
    frame.getBoundingClientRect = () => new DOMRect(0, 0, 1, 1);
    fireEvent.load(frame);
    const touch = (type: string, ...xs: number[]) => {
      const touches = xs.map((clientX, identifier) => ({ identifier, clientX, clientY: 100 }));
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.assign(event, { touches, changedTouches: touches });
      act(() => void frame.contentDocument.dispatchEvent(event));
      return event;
    };
    const before = Number(frame.dataset.zoom);
    touch('touchstart', 100, 200);
    // Otherwise the browser zooms the whole page.
    expect(touch('touchmove', 50, 250).defaultPrevented).toBe(true);
    expect(Number(frame.dataset.zoom)).toBeCloseTo(before * 2, 5);
  });
});
