import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { boardPng, FontMissing, pngProblem, TooLarge } from './boardPng';

/** jsdom has neither fonts nor a canvas. What a picture looks like was compared in real browsers. */
const FACE = '@font-face{font-family:Jua;font-weight:400;src:url("https://app.test/jua.woff2");unicode-range:U+0-FF}';
const withFont = (status: string) =>
  Object.defineProperty(document, 'fonts', {
    configurable: true,
    value: Object.assign([{ family: 'Jua', weight: '400', unicodeRange: 'U+0-FF', status }], {
      ready: Promise.resolve(),
    }),
  });
const withCanvas = (lastAlpha: number, blob: Blob | null) => {
  Object.defineProperty(HTMLImageElement.prototype, 'decode', { configurable: true, value: async () => undefined });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    fillRect: () => undefined,
    drawImage: () => undefined,
    getImageData: () => ({ data: [255, 255, 255, lastAlpha] }),
  } as never);
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(done => done(blob));
};

beforeEach(() => {
  document.head.innerHTML = `<style>${FACE}</style>`;
  document.body.innerHTML = '<section id="b1">글</section>';
  withFont('loaded');
  vi.stubGlobal('fetch', async () => ({ ok: true, blob: async () => new Blob(['font']) }));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.head.innerHTML = '';
  document.body.innerHTML = '';
  Reflect.deleteProperty(document, 'fonts');
  Reflect.deleteProperty(HTMLImageElement.prototype, 'decode');
});

it('gives the picture when everything is there', async () => {
  const png = new Blob(['png']);
  withCanvas(255, png);
  expect(await boardPng(document, 2)).toBe(png);
});

it('makes nothing in another font', async () => {
  withCanvas(255, new Blob(['png']));
  withFont('error');
  await expect(boardPng(document, 2)).rejects.toBeInstanceOf(FontMissing);
  withFont('loaded');
  vi.stubGlobal('fetch', () => Promise.reject(new TypeError('offline')));
  await expect(boardPng(document, 2)).rejects.toBeInstanceOf(FontMissing);
  document.head.innerHTML = '';
  await expect(boardPng(document, 2)).rejects.toBeInstanceOf(FontMissing);
});

it('says that it is too large, and never gives an empty picture', async () => {
  withCanvas(0, new Blob(['png']));
  await expect(boardPng(document, 2)).rejects.toBeInstanceOf(TooLarge);
  withCanvas(255, null);
  await expect(boardPng(document, 2)).rejects.toBeInstanceOf(TooLarge);
  withCanvas(255, new Blob([]));
  await expect(boardPng(document, 2)).rejects.toBeInstanceOf(TooLarge);
});

it('finds the fields that Firefox leaves out of a picture, and only there', () => {
  vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
  const real = window.getComputedStyle.bind(window);
  // jsdom does not know `appearance`.
  vi.spyOn(window, 'getComputedStyle').mockImplementation(element => {
    const { visibility } = real(element);
    return { visibility, appearance: element.classList.contains('own') ? 'none' : 'auto' } as CSSStyleDeclaration;
  });
  const problemOf = (field: string) => {
    document.body.innerHTML = `<section>${field}</section>`;
    return pngProblem(document);
  };
  expect(problemOf('<input type="checkbox">')).toBeNull();
  vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 Gecko/20100101 Firefox/162.0' });
  expect(problemOf('<input type="checkbox">')).toBe('fields');
  expect(problemOf('<input class="own" type="checkbox">')).toBeNull();
  expect(problemOf('<input class="own" type="date">')).toBe('fields');
  expect(problemOf('<input type="radio" style="visibility:hidden">')).toBeNull();
  expect(problemOf('<input type="email"><select><option>하나</option></select><textarea></textarea>')).toBeNull();
});
