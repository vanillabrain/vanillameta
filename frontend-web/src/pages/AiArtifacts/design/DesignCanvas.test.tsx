import React from 'react';
import { cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Board } from './boards';
import DesignCanvas from './DesignCanvas';

const boards: Board[] = ['b1', 'b2'].map(id => ({ id, name: id, width: 1000, height: 500, html: '' }));
const onActive = vi.fn();
let width = 1200;
const show = () =>
  render(
    <DesignCanvas
      boards={boards}
      active="b1"
      onActive={onActive}
      label="canvas"
      draw={(board, zoom) => <div data-testid={board.id}>{Math.round(zoom * 100)}</div>}
    />,
  );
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

it('shows all boards at first, and one across the width on a phone', () => {
  show();
  expect(zoom() * 20).toBeLessThan(1200);
  cleanup();
  width = 390;
  show();
  expect(zoom()).toBe(37);
  fireEvent.click(button('aiArtifact.design.view.all'));
  expect(zoom() * 20).toBeLessThan(390);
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
