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
  const drawImage = vi.fn();
  Object.defineProperty(HTMLImageElement.prototype, 'decode', { configurable: true, value: async () => undefined });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    fillRect: () => undefined,
    drawImage,
    getImageData: () => ({ data: [255, 255, 255, lastAlpha] }),
  } as never);
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(done => done(blob));
  return drawImage;
};
const CHROME = 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36';
const SAFARI = 'Mozilla/5.0 AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Safari/605.1.15';

beforeEach(() => {
  document.head.innerHTML = `<style>${FACE}</style>`;
  document.body.innerHTML = '<section id="b1">글</section>';
  withFont('loaded');
  // jsdom calls itself WebKit too.
  vi.stubGlobal('createImageBitmap', async () => ({ close: () => undefined }));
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

it('draws a second time in WebKit, which leaves a large photo out of the first, and only there from a bitmap', async () => {
  const drawn = async (userAgent: string) => {
    vi.restoreAllMocks();
    vi.stubGlobal('navigator', { userAgent });
    const bitmap = { close: vi.fn() };
    const createBitmap = vi.fn<(image: unknown, size: object) => Promise<object>>(async () => bitmap);
    vi.stubGlobal('createImageBitmap', createBitmap);
    const drawImage = withCanvas(255, new Blob(['png']));
    const from = performance.now();
    await boardPng(document, 2);
    return {
      times: drawImage.mock.calls.length,
      // Shadows are right only in a bitmap that has the size of the file already.
      fromBitmap: drawImage.mock.calls.every(([picture]) => picture === bitmap),
      sizes: createBitmap.mock.calls.map(([, size]) => size),
      waited: performance.now() - from >= 250,
    };
  };
  Object.defineProperties(document.querySelector('section'), { offsetWidth: { value: 30 }, offsetHeight: { value: 40 } });
  const size = { resizeWidth: 60, resizeHeight: 80 };
  expect(await drawn(SAFARI)).toEqual({ times: 2, fromBitmap: true, sizes: [size, size], waited: true });
  expect(await drawn(CHROME)).toEqual({ times: 1, fromBitmap: false, sizes: [], waited: false });
});

it('writes selectors in the picture as the elements are named', async () => {
  withCanvas(255, new Blob(['png']));
  const src = vi.spyOn(HTMLImageElement.prototype, 'src', 'set');
  const css = [
    'H1{margin:var(--m);margin-top:0}',
    '#b1 DIV.Card:HOVER, INPUT[TYPE=text]{color:red}',
    'svg linearGradient [viewBox]{stop-color:red}',
    '@media (min-width: 1px) { P::BEFORE { content: "H1{ DIV" } }',
    '@container Main (min-width: 1px) { .Div, #H1 { color: red } }',
    '/* H1 { */ A { font-family: Jua, Input }',
  ].join('\n');
  document.body.innerHTML = `<section id="b1"><style>${css}</style><h1></h1><div class="Card Div"></div><input type="text"><p></p><a></a><main></main><svg viewBox="0 0 1 1"><linearGradient></linearGradient></svg></section>`;
  await boardPng(document, 1);
  const picture = decodeURIComponent(String(src.mock.calls.at(-1)[0]).split(',')[1]);
  const [, written] = /<section[^>]*><style>([^<]*)<\/style>/.exec(picture);
  expect(written).toBe(
    [
      'h1{margin:var(--m);margin-top:0}',
      '#b1 div.Card:HOVER, input[type=text]{color:red}',
      'svg linearGradient [viewBox]{stop-color:red}',
      '@media (min-width: 1px) { p::BEFORE { content: "H1{ DIV" } }',
      '@container Main (min-width: 1px) { .Div, #H1 { color: red } }',
      '/* H1 { */ a { font-family: Jua, Input }',
    ].join('\n'),
  );
});

it('writes the rules of a picture without delay when nothing in them ends', async () => {
  withCanvas(255, new Blob(['png']));
  const src = vi.spyOn(HTMLImageElement.prototype, 'src', 'set');
  document.body.innerHTML = `<section id="b1"><style>H1{color:red}${'/* '.repeat(60_000)}</style><h1></h1></section>`;
  const from = performance.now();
  await boardPng(document, 1);
  expect(performance.now() - from).toBeLessThan(1500);
  // A string ends with its line.
  document.body.innerHTML = '<section id="b1"><style>i{content:"a\nH1{color:red}</style><h1></h1></section>';
  await boardPng(document, 1);
  expect(decodeURIComponent(String(src.mock.calls.at(-1)[0]))).toContain('\nh1{color:red}');
});

it('writes for WebKit what it would skip, and a line where a shadow would show through a box', async () => {
  withCanvas(255, new Blob(['png']));
  vi.stubGlobal('navigator', { userAgent: SAFARI });
  const src = vi.spyOn(HTMLImageElement.prototype, 'src', 'set');
  // jsdom does not know `content-visibility`.
  vi.spyOn(window, 'getComputedStyle').mockImplementation(
    element =>
      ({
        fontSize: '16px',
        opacity: element.classList.contains('pale') ? '0.7' : '1',
        outlineStyle: 'none',
        getPropertyValue: () => (element.classList.contains('later') ? 'auto' : ''),
      } as unknown as CSSStyleDeclaration),
  );
  document.body.innerHTML = '<section id="b1"><p>가</p><div class="later">나</div><i class="pale"></i></section>';
  await boardPng(document, 1);
  const picture = decodeURIComponent(String(src.mock.calls.at(-1)[0]).split(',')[1]);
  expect(picture).toMatch(/<div class="later" style="content-visibility: ?visible !important; contain: content;">나/);
  expect(picture).toContain('<p>가</p>');
  expect(picture).toMatch(/<i class="pale" style="outline: [^"]*!important;">/);
});
