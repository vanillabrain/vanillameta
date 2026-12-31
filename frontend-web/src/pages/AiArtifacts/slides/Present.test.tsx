import React from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { withoutNotes } from './deck';
import { lasted } from './PresenterView';
import SlidesView from './SlidesView';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) => (values ? `${key} ${Object.values(values).join('/')}` : key),
  }),
}));

const slide = (id: string, words: string, notes = '', rest = '') =>
  `<section id="${id}"${rest}><h1>${words}</h1>${notes && `<aside>${notes}</aside>`}</section>`;
const three = [slide('s1', '하나', '메모 하나'), slide('s2', '둘', '메모 둘'), slide('s3', '셋')].join('\n');

let frame: HTMLIFrameElement;
let second: Window & { closed: boolean };
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn();
      disconnect = vi.fn();
    },
  );
  frame = document.createElement('iframe');
  document.body.append(frame);
  second = frame.contentWindow as unknown as typeof second;
  Object.assign(second, { ResizeObserver: globalThis.ResizeObserver, focus: vi.fn() });
  let closed = false;
  Object.defineProperty(second, 'closed', { configurable: true, get: () => closed });
  second.close = vi.fn(() => {
    closed = true;
  });
  vi.spyOn(window, 'open').mockReturnValue(second);
});
afterEach(() => {
  cleanup();
  frame.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const withNotes = () => fireEvent.click(screen.getByRole('button', { name: 'aiArtifact.slides.presentWithNotes' }));
const presenter = () => within(second.document.body);
const audience = () => screen.getByRole('dialog');
const place = () => within(audience()).getByRole('status').textContent;
const key = (name: string) =>
  act(() => void second.document.body.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true })));

it('moves both windows together, from either one', () => {
  render(<SlidesView html={three} />);
  withNotes();
  expect(presenter().getByText('메모 하나')).toBeTruthy();
  key('ArrowRight');
  expect(place()).toBe('aiArtifact.slides.position 2/3');
  expect(presenter().getByText('메모 둘')).toBeTruthy();
  fireEvent.click(audience());
  expect(presenter().getByText('aiArtifact.slides.noNotes')).toBeTruthy();
  expect(presenter().getByText('aiArtifact.slides.lastSlide')).toBeTruthy();
  fireEvent.click(presenter().getByRole('button', { name: 'aiArtifact.slides.previous' }));
  expect(place()).toBe('aiArtifact.slides.position 2/3');
});

it('never shows the audience the notes', () => {
  render(<SlidesView html={three} />);
  withNotes();
  const shown = audience().querySelector('iframe');
  fireEvent.load(shown);
  expect(shown.contentDocument.body.textContent).toBe('하나');
  expect(audience().textContent).not.toContain('메모');
  // A rule of the deck can show what the page hides, so the notes are not in the frame at all.
  expect(withoutNotes(slide('s1', '하나', '메모 하나'))).toBe('<section id="s1"><h1>하나</h1><aside></aside></section>');
});

it('shows a version saved during the talk only when the presenter takes it, at the same slide', () => {
  const { rerender } = render(<SlidesView html={three} />);
  withNotes();
  key('ArrowRight');
  expect(presenter().queryByText('aiArtifact.slides.newer')).toBeNull();
  const newer = [slide('s0', '영'), slide('s1', '하나'), slide('s2', '둘', '새 메모 둘')].join('\n');
  rerender(<SlidesView html={newer} />);
  expect(presenter().getByText('메모 둘')).toBeTruthy();
  expect(presenter().getByText('aiArtifact.slides.newer')).toBeTruthy();
  expect(audience().textContent).not.toContain('newer');
  fireEvent.click(presenter().getByRole('button', { name: 'aiArtifact.slides.takeNewerNow' }));
  expect(presenter().getByText('새 메모 둘')).toBeTruthy();
  expect(place()).toBe('aiArtifact.slides.position 3/3');
  expect(presenter().queryByText('aiArtifact.slides.newer')).toBeNull();
});

it('looks for a newer version during a talk with a presenter window, and not after it', () => {
  const look = vi.fn();
  render(<SlidesView html={three} onLookForNewer={look} />);
  act(() => void vi.advanceTimersByTime(60_000));
  expect(look).not.toHaveBeenCalled();
  withNotes();
  act(() => void vi.advanceTimersByTime(31_000));
  expect(look).toHaveBeenCalledTimes(2);
  key('Escape');
  act(() => void vi.advanceTimersByTime(60_000));
  expect(look).toHaveBeenCalledTimes(2);
});

it('goes on without the presenter window, and closes it at the end', () => {
  render(<SlidesView html={three} />);
  withNotes();
  second.close();
  act(() => void vi.advanceTimersByTime(600));
  expect(audience()).toBeTruthy();
  expect(within(audience()).getByRole('button', { name: 'aiArtifact.slides.openPresenter' })).toBeTruthy();
  cleanup();

  Object.defineProperty(second, 'closed', { configurable: true, value: false });
  vi.mocked(second.close).mockClear();
  render(<SlidesView html={three} />);
  withNotes();
  key('Escape');
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(second.close).toHaveBeenCalled();
});

it('opens the presenter window again with the time gone on, and still listens to the keys', () => {
  render(<SlidesView html={three} />);
  withNotes();
  act(() => void vi.advanceTimersByTime(30_000));
  second.close();
  act(() => void vi.advanceTimersByTime(35_000));
  const other = document.createElement('iframe');
  document.body.append(other);
  const third = other.contentWindow as unknown as typeof second;
  Object.assign(third, { ResizeObserver: globalThis.ResizeObserver, focus: vi.fn(), close: vi.fn() });
  Object.defineProperty(third, 'closed', { configurable: true, value: false });
  vi.mocked(window.open).mockReturnValue(third);
  const again = within(audience()).getByRole('button', { name: 'aiArtifact.slides.openPresenter' });
  again.focus();
  fireEvent.click(again);
  expect(within(third.document.body).getByRole('timer').textContent).toBe('01:05');
  // The pressed button is gone, and the focus with it.
  expect(document.activeElement).toBe(document.body);
  fireEvent.keyDown(document.body, { key: 'ArrowRight' });
  expect(place()).toBe('aiArtifact.slides.position 2/3');
  fireEvent.keyDown(document.body, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
  other.remove();
});

it('closes the presenter window with the page', () => {
  const { unmount } = render(<SlidesView html={three} />);
  withNotes();
  unmount();
  expect(second.close).toHaveBeenCalled();
});

it('says that the browser blocked the window, and starts no talk', () => {
  vi.mocked(window.open).mockReturnValue(null);
  render(<SlidesView html={three} />);
  withNotes();
  expect(screen.getByRole('alert').textContent).toBe('aiArtifact.slides.blocked');
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('says it over the slides when the window is blocked during a talk', () => {
  render(<SlidesView html={three} />);
  fireEvent.click(screen.getByRole('button', { name: 'aiArtifact.slides.present' }));
  vi.mocked(window.open).mockReturnValue(null);
  fireEvent.click(within(audience()).getByRole('button', { name: 'aiArtifact.slides.openPresenter' }));
  expect(within(audience()).getByRole('alert').textContent).toBe('aiArtifact.slides.blocked');
  fireEvent.keyDown(document.body, { key: 'ArrowRight' });
  expect(within(audience()).queryByRole('alert')).toBeNull();
});

it('comes back to the slide that was shown, wherever it stands in a version that was not taken', () => {
  const { rerender } = render(<SlidesView html={three} />);
  withNotes();
  key('ArrowRight');
  rerender(<SlidesView html={`${slide('s0', '영')}\n${three}`} />);
  key('Escape');
  expect(screen.getByRole('button', { name: 'aiArtifact.slides.slide 3' }).getAttribute('aria-current')).toBe('true');
});

it('comes back to the last slide also when two slides have one id', () => {
  render(<SlidesView html={[slide('s1', '하나'), slide('s2', '둘'), slide('s1', '셋')].join('\n')} />);
  withNotes();
  key('End');
  key('Escape');
  expect(screen.getByRole('button', { name: 'aiArtifact.slides.slide 3' }).getAttribute('aria-current')).toBe('true');
});

it.each([
  ['the slide was changed', 's1:하나 s2:둘 s1:셋', 3, 's1:하나 s2:둘 s1:새셋', 3],
  ['one was put before it', 's1:하나 s2:둘 s1:셋', 3, 's0:영 s1:하나 s2:둘 s1:셋', 4],
  ['two were put before it', 's1:하나 s2:둘 s1:셋', 3, 's0:영 s9:구 s1:하나 s2:둘 s1:셋', 5],
  ['one before it was removed', 's0:영 s1:하나 s1:셋', 2, 's1:하나 s1:셋', 1],
  ['it was changed and one was put before it', 's1:하나 s2:둘 s1:셋', 3, 's0:영 s1:하나 s2:둘 s1:새셋', 4],
])('stays at the slide when two slides have one id and %s', (_, before, from, after, to) => {
  const deck = (text: string) =>
    text
      .split(' ')
      .map(item => slide(item.split(':')[0], item.split(':')[1]))
      .join('\n');
  const { rerender } = render(<SlidesView html={deck(before)} />);
  withNotes();
  for (let at = 1; at < from; at += 1) key('ArrowRight');
  rerender(<SlidesView html={deck(after)} />);
  fireEvent.click(presenter().getByRole('button', { name: 'aiArtifact.slides.takeNewerNow' }));
  expect(place()).toBe(`aiArtifact.slides.position ${to}/${after.split(' ').length}`);
});

it('goes on when a version without any slide is saved during the talk', () => {
  const { rerender } = render(<SlidesView html={three} />);
  withNotes();
  key('ArrowRight');
  rerender(<SlidesView html="<textarea><section>둘</section></textarea>" />);
  expect(place()).toBe('aiArtifact.slides.position 2/3');
  key('ArrowRight');
  expect(place()).toBe('aiArtifact.slides.position 3/3');
  expect(presenter().queryByText('aiArtifact.slides.newer')).toBeNull();
});

it('lets go of a window that went to another site, and can open one again', () => {
  let away = false;
  const strict = new Proxy(second, {
    get: (target, name) => {
      if (name === 'document' && away) throw new DOMException('Blocked', 'SecurityError');
      const value = Reflect.get(target, name);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  vi.mocked(window.open).mockReturnValue(strict);
  render(<SlidesView html={three} />);
  withNotes();
  away = true;
  act(() => void vi.advanceTimersByTime(600));
  expect(within(audience()).getByRole('button', { name: 'aiArtifact.slides.openPresenter' })).toBeTruthy();
});

it('goes on when a slide is drawn for a window that was closed a moment ago', () => {
  render(<SlidesView html={three} />);
  withNotes();
  key('End');
  Object.defineProperty(second.document, 'defaultView', { configurable: true, value: null });
  fireEvent.keyDown(document.body, { key: 'ArrowLeft' });
  expect(place()).toBe('aiArtifact.slides.position 2/3');
});

it('counts the time from the clock, and stops and starts again', () => {
  render(<SlidesView html={three} />);
  withNotes();
  const time = () => presenter().getByRole('timer').textContent;
  const press = (name: string) => fireEvent.click(presenter().getByRole('button', { name: `aiArtifact.slides.${name}` }));
  act(() => void vi.advanceTimersByTime(65_000));
  expect(time()).toBe('01:05');
  press('pauseTimer');
  act(() => void vi.advanceTimersByTime(60_000));
  expect(time()).toBe('01:05');
  press('runTimer');
  act(() => void vi.advanceTimersByTime(5_000));
  expect(time()).toBe('01:10');
  press('resetTimer');
  act(() => void vi.advanceTimersByTime(1_000));
  expect(time()).toBe('00:01');
  expect(lasted(3_725_000)).toBe('1:02:05');
});

it('draws a taken version with its own pictures when one without a slide was saved after it', () => {
  const name = 'aaaaaaaaaaaaaaaa';
  const { rerender } = render(<SlidesView html={three} />);
  withNotes();
  const withPicture = `<section id="s1"><h1>그림</h1><img src="vm-image:${name}"></section>`;
  rerender(<SlidesView html={withPicture} images={{ [name]: 'data:image/png;base64,AA==' }} />);
  rerender(<SlidesView html="<p>없음</p>" images={{}} />);
  fireEvent.click(presenter().getByRole('button', { name: 'aiArtifact.slides.takeNewerNow' }));
  const shown = audience().querySelector('iframe');
  fireEvent.load(shown);
  expect(shown.contentDocument.querySelector('img').getAttribute('src')).toBe('data:image/png;base64,AA==');
});
