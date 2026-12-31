import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import DesignView from './DesignView';

const board = (id: string, inner: string, name = `${id}안`) =>
  `<section id="${id}" data-name="${name}" data-width="390" data-height="844">${inner}</section>`;
const html = [board('b1', '<h1>하나</h1>'), board('b2', '<h1>둘</h1><label><input type="checkbox">동의</label>')].join('\n');

/** jsdom does not load the page of a frame, so it is written into it, as a browser would. */
const load = (fonts: { family: string; status: string }[] = []) =>
  act(async () => {
    for (const frame of Array.from(document.querySelectorAll('iframe'))) {
      const page = frame.contentDocument;
      page.open();
      page.write(frame.srcdoc);
      page.close();
      Object.defineProperty(page, 'fonts', { value: Object.assign(fonts, { ready: Promise.resolve() }) });
      fireEvent.load(frame);
    }
  });
const frames = () => Array.from(document.querySelectorAll('iframe'));
const pageOf = (at: number) => frames()[at].contentDocument;

beforeEach(() =>
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn();
      disconnect = vi.fn();
    },
  ),
);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('draws every board in the order of the html, each in a frame that runs nothing', async () => {
  render(<DesignView html={html} />);
  await load();
  expect(screen.getAllByRole('listitem').map(item => item.querySelector('button').textContent)).toEqual([
    'b1안390 × 844',
    'b2안390 × 844',
  ]);
  expect([pageOf(0), pageOf(1)].map(page => page.querySelector('h1').textContent)).toEqual(['하나', '둘']);
  expect(frames().map(frame => frame.getAttribute('sandbox'))).toEqual(['allow-same-origin', 'allow-same-origin']);
  expect(document.querySelector('h1')).toBeNull();
});

it('looks at the board that is pressed, and tells who keeps it', () => {
  const onBoard = vi.fn();
  const { rerender } = render(<DesignView html={html} board="b1" onBoard={onBoard} />);
  const second = screen.getByRole('button', { name: /b2안/ });
  fireEvent.click(second);
  expect(onBoard).toHaveBeenCalledWith('b2');
  rerender(<DesignView html={html} board="b2" onBoard={onBoard} />);
  expect(second.getAttribute('aria-current')).toBe('true');
  // It is gone in a newer version.
  rerender(<DesignView html={html} board="b9" onBoard={onBoard} />);
  expect(screen.getByRole('button', { name: /b1안/ }).getAttribute('aria-current')).toBe('true');
});

it('keeps the board itself when nobody else does', () => {
  render(<DesignView html={html} />);
  const second = screen.getByRole('button', { name: /b2안/ });
  fireEvent.click(second);
  expect(second.getAttribute('aria-current')).toBe('true');
});

it('only draws the fields: neither a press nor the keyboard fills one in', async () => {
  render(<DesignView html={html} />);
  await load();
  const field = pageOf(1).querySelector('input');
  pageOf(1).querySelector('label').click();
  expect(field.checked).toBe(false);
  // Neither a rule of the board nor a tab index brings it back.
  expect(field.closest('[inert]')).toBe(field);
});

it('tells which font did not come', async () => {
  render(<DesignView html={board('b1', '<p style="font-family: Jua, sans-serif">글</p>')} />);
  await load([{ family: '"Jua"', status: 'error' }]);
  // The rules of the fonts are read from hundreds of files first.
  expect((await screen.findByRole('status', undefined, { timeout: 20_000 })).textContent).toContain(
    'aiArtifact.design.view.fontMissing',
  );
}, 25_000);

it('cannot draw a design without a board', () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  expect(() => render(<DesignView html="<p>글</p>" />)).toThrow('No board');
});
