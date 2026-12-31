import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cutOff } from './cutOff';

/** jsdom lays nothing out, so each element says where it stands: left, top, right, bottom. */
const rectOf = (element: Element) => {
  const [left, top, right, bottom] = (element.getAttribute('data-at') ?? '0 0 0 0').split(' ').map(Number);
  return { left, top, right, bottom, width: right - left, height: bottom - top };
};
const realRange = Object.getOwnPropertyDescriptor(Range.prototype, 'getClientRects');
beforeEach(() => {
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function rect(this: Element) {
    return rectOf(this) as DOMRect;
  });
  vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function rects(this: Element) {
    return [rectOf(this)] as unknown as DOMRectList;
  });
  Range.prototype.getClientRects = function rects() {
    return [rectOf(this.startContainer.parentElement ?? this.startContainer)] as unknown as DOMRectList;
  };
});
afterEach(() => {
  vi.restoreAllMocks();
  if (realRange) Object.defineProperty(Range.prototype, 'getClientRects', realRange);
  else delete Range.prototype.getClientRects;
  document.body.innerHTML = '';
});

const sides = (inner: string) => {
  document.body.innerHTML = `<section data-at="0 0 400 600">${inner}</section>`;
  return cutOff(document);
};

it.each([
  ['a line that stands within', '<p data-at="10 10 300 50">글</p>', []],
  ['a line past the bottom', '<p data-at="10 580 300 620">글</p>', ['bottom']],
  ['a line past the right edge', '<p data-at="300 10 403 50">글</p>', ['right']],
  ['a line past the top and the left', '<p data-at="-20 -20 300 20">글</p>', ['top', 'left']],
  ['only the empty space under the letters', '<p data-at="10 570 300 609">글</p>', []],
  ['less than anyone would see', '<p data-at="300 10 402 50">글</p>', []],
  ['a button past the bottom', '<button data-at="10 560 300 640"></button>', ['bottom']],
  ['a picture and an empty shape', '<img data-at="-50 0 500 700"><div data-at="-90 -90 900 900"></div>', []],
  ['words of a drawing', '<svg><text data-at="10 580 300 660">글</text></svg>', []],
  ['hidden words', '<p style="visibility:hidden" data-at="10 580 300 660">글</p>', []],
  ['words that cannot be seen through', '<div style="opacity:0"><p data-at="10 580 300 660">글</p></div>', []],
  [
    'words that a box within the board hides',
    '<div style="overflow-x:hidden;overflow-y:hidden" data-at="0 0 400 500"><p data-at="10 480 300 660">글</p></div>',
    [],
  ],
  [
    'words past the edge in a box that fills the board',
    '<div style="overflow-x:hidden;overflow-y:hidden" data-at="0 0 400 600"><p data-at="300 580 460 660">글</p></div>',
    ['right', 'bottom'],
  ],
  ['words put aside far away', '<p data-at="-9999 10 -9900 50">글</p>', []],
])('%s', (_, inner, expected) => expect(sides(inner)).toEqual(expected));
