import { boardDrawn } from './boardPage';

const XHTML = 'http://www.w3.org/1999/xhtml';
/** XML has no way to write these, and the whole picture would fail. */
// eslint-disable-next-line no-control-regex
const NOT_XML = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g;
const XML_NAME = /^[A-Za-z_\u00c0-\uffff][\w.\u00b7-\uffff-]*$/;

export class FontMissing extends Error {}
export class TooLarge extends Error {}

async function dataUrl(url: string) {
  const answer = await fetch(url).catch(() => null);
  if (!answer?.ok) throw new FontMissing(url);
  const blob = await answer.blob();
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

const ALL_LETTERS = 'U+0-10FFFF';
/** One font file by its family, weight and letters, whichever way the browser writes them. */
const faceKey = (family: string, weight: string, letters: string) =>
  JSON.stringify([
    family.trim().replace(/^["']|["']$/g, ''),
    { normal: '400', bold: '700' }[weight.trim()] ?? weight.trim(),
    letters.split(',').map(range => {
      const [from, to = from] = range.replace(/\s|U\+/gi, '').split('-');
      return [parseInt(from, 16), parseInt(to, 16)];
    }),
  ]);

/** The rules of the frame, with the font files that its words use written into them. */
async function rulesOf(page: Document) {
  const loaded = Array.from(page.fonts).filter(({ status }) => status === 'loaded');
  const used = new Set(loaded.map(({ family, weight, unicodeRange }) => faceKey(family, weight, unicodeRange)));
  const rules = Array.from(page.head.querySelectorAll('style'), style => style.textContent).join('\n');
  const faces = new Map<string, string>();
  for (const [face] of Array.from(rules.matchAll(/@font-face\s*\{[^}]*\}/g))) {
    const valueOf = (name: string) => new RegExp(`${name}:([^;}]+)`).exec(face)?.[1];
    const key = faceKey(valueOf('font-family'), valueOf('font-weight') ?? '400', valueOf('unicode-range') ?? ALL_LETTERS);
    if (used.has(key)) faces.set(key, face);
  }
  // Without one of them the picture would come out in another font, and nobody would be told.
  if (faces.size < used.size) throw new FontMissing();
  const inside = await Promise.all(
    Array.from(faces.values(), async face => {
      const [, url] = /url\("([^"]+)"\)/.exec(face);
      return face.replace(url, await dataUrl(url));
    }),
  );
  return inside.join('') + rules.replace(/@font-face\s*\{[^}]*\}/g, '');
}

/** What never ends goes on to the end, or a string to the end of its line, as in CSS. Trying it again at every start is slow. */
const CSS_BREAK = /(\/\*[\s\S]*?(?:\*\/|$)|"(?:\\[\s\S]|[^"\\\n])*"?|'(?:\\[\s\S]|[^'\\\n])*'?|\\[\s\S]|[{};])/;
/** A tag or, after a bracket, an attribute. Not a class, an id, a pseudo-class or a value. */
const CSS_NAME = /(\[\s*|^|[^\w.#:=\\\u0080-\uffff-])([A-Za-z][\w-]*)/g;

/**
 * A page takes `H1` for h1, and the picture, which is XML, does not. Only the selectors are touched: written back from
 * the parsed rules, a `margin: var(--m)` that a longhand follows comes out empty.
 */
function selectorsAsNamed(css: string, board: Element) {
  const elements = [board, ...Array.from(board.querySelectorAll('*'))];
  const tags = new Set(['html', 'body', ...elements.map(({ localName }) => localName)]);
  const attributes = new Set(elements.flatMap(element => Array.from(element.attributes, ({ name }) => name)));
  // Text at the even places, what ends it at the odd ones.
  const parts = css.split(CSS_BREAK);
  let from = 0;
  parts.forEach((part, at) => {
    if (part === '{') {
      const prelude = parts.slice(from, at).filter(piece => !piece.startsWith('/*'));
      // The words after an @ are not selectors, and some mind their case.
      const isSelector = !prelude.join('').trim().startsWith('@');
      for (let i = from; isSelector && i < at; i += 2) {
        parts[i] = parts[i].replace(CSS_NAME, (found, before: string, name: string) => {
          const names = before.startsWith('[') ? attributes : tags;
          // A drawing has names like linearGradient, which stay.
          return !names.has(name) && names.has(name.toLowerCase()) ? before + name.toLowerCase() : found;
        });
      }
    }
    if (part === '{' || part === '}' || part === ';') from = at + 1;
  });
  return parts.join('');
}

/** What WebKit would draw in a picture in another way than on the page. */
function asOnPage(page: Document, board: Element, copy: Element) {
  const copies = copy.querySelectorAll<HTMLElement>('*');
  board.querySelectorAll('*').forEach((element, at) => {
    const look = page.defaultView.getComputedStyle(element);
    const { style } = copies[at];
    // It leaves such a block out. `contain` keeps what it cut off on screen.
    if (look.getPropertyValue('content-visibility') === 'auto') {
      style.setProperty('content-visibility', 'visible', 'important');
      style.setProperty('contain', 'content');
    }
    // It draws a box that stands alone in its opacity so that its shadow shows through. With a line, which nobody
    // sees, the box is not alone.
    if (Number(look.opacity) < 1 && look.outlineStyle === 'none')
      style.setProperty('outline', '1px solid rgb(0 0 0 / 0.004)', 'important');
  });
}

/** A drawn board as a picture that needs nothing from outside. */
async function boardSvg(page: Document) {
  const board = page.querySelector<HTMLElement>('body>section');
  const { offsetWidth: width, offsetHeight: height } = board;
  const rules = await rulesOf(page);
  const copy = page.implementation.createHTMLDocument('');
  copy.documentElement.lang = page.documentElement.lang;
  copy.head.innerHTML = '<style></style>';
  copy.head.firstElementChild.textContent = rules;
  copy.body.append(copy.importNode(board, true));
  copy.body.querySelectorAll('style').forEach(style => {
    style.textContent = selectorsAsNamed(style.textContent, copy.body.firstElementChild);
  });
  if (isWebKit()) asOnPage(page, board, copy.body.firstElementChild);
  // A comment may hold --, which XML does not take.
  const walker = copy.createTreeWalker(copy.body, NodeFilter.SHOW_COMMENT);
  const comments: Node[] = [];
  while (walker.nextNode()) comments.push(walker.currentNode);
  comments.forEach(comment => comment.parentNode.removeChild(comment));
  copy.body.querySelectorAll('*').forEach(element =>
    Array.from(element.attributes)
      .filter(({ name, namespaceURI }) => !namespaceURI && (!XML_NAME.test(name) || name === 'xmlns'))
      .forEach(attribute => element.removeAttributeNode(attribute)),
  );
  copy.documentElement.setAttribute('xmlns', XHTML);
  const inner = new XMLSerializer().serializeToString(copy.documentElement).replace(NOT_XML, '');
  // The root is the svg now, and rem is counted from it. Written where it is the default, it would make monospace larger.
  const { fontSize } = page.defaultView.getComputedStyle(page.documentElement);
  const rem = fontSize === '16px' ? '' : ` style="font-size:${fontSize}"`;
  return {
    width,
    height,
    svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"${rem}><foreignObject width="100%" height="100%">${inner}</foreignObject></svg>`,
  };
}

const isFirefox = () => /Firefox\//.test(navigator.userAgent);
/** Safari, and every browser on an iPhone. */
export const isWebKit = () => /AppleWebKit\//.test(navigator.userAgent) && !/Chrome\//.test(navigator.userAgent);
const wait = (ms: number) =>
  new Promise(resolve => {
    setTimeout(resolve, ms);
  });
/** WebKit reads a large photo of a picture only once it is drawn, and leaves it out of that drawing. */
const WEBKIT_WAIT_MS = 300;
/** Firefox has words that are filled with a gradient only a moment later. Drawn before it, they are left out. */
const FIREFOX_WAIT_MS = 300;

async function pictureOf(svg: string) {
  const image = new Image();
  // A blob: address would mark the canvas as foreign, and nothing could be read out of it.
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg.toWellFormed?.() ?? svg)}`;
  await image.decode();
  // Chrome reads the fonts of a picture in a task of its own. Drawn before it, their words are not there.
  await wait(isFirefox() ? FIREFOX_WAIT_MS : 0);
  return image;
}

/** The board as it is drawn, white where it paints nothing. */
export async function boardPng(page: Document, scale: number): Promise<Blob> {
  const failed = await boardDrawn(page);
  if (failed.length) throw new FontMissing(failed.join());
  const { svg, width, height } = await boardSvg(page);
  // The first one is laid out before its fonts are read, and leaves the words of a select 1px off. The next one has
  // them; it needs another address, or the browser hands out the first one again.
  await pictureOf(`${svg}\n`);
  const image = await pictureOf(svg);
  const canvas = document.createElement('canvas');
  canvas.width = Math.floor(width * scale);
  canvas.height = Math.floor(height * scale);
  // Drawn by the graphics card, the edges of large letters come out a shade different from one time to the next.
  const context = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
  try {
    context.fillStyle = '#fff';
    const { width: wide, height: high } = canvas;
    const draw = async () => {
      // WebKit draws the shadows of a picture on a canvas like those of the canvas itself: upside down, not turned or
      // scaled with the picture, and some not at all. In a bitmap they are as on the page.
      const drawn = isWebKit() ? await createImageBitmap(image, { resizeWidth: wide, resizeHeight: high }) : image;
      context.fillRect(0, 0, wide, high);
      context.drawImage(drawn, 0, 0, wide, high);
      if (drawn !== image) (drawn as ImageBitmap).close();
    };
    await draw();
    if (isWebKit()) {
      await wait(WEBKIT_WAIT_MS);
      await draw();
    }
    // Beyond its limit a canvas takes every call and stays empty.
    if (context.getImageData(canvas.width - 1, canvas.height - 1, 1, 1).data[3] !== 255) throw new TooLarge();
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'));
    if (!blob?.size) throw new TooLarge();
    return blob;
  } catch {
    throw new TooLarge();
  } finally {
    // Gives the memory back now; a browser may keep it for a while.
    canvas.width = 0;
  }
}

const LOST_FIELDS = ['date', 'time', 'datetime-local'];
/** These are drawn when the design styles them itself. */
const LOST_WHEN_PLAIN = ['checkbox', 'radio', 'range'];

/** Firefox leaves some fields out of a picture, without an error. */
export function pngProblem(page: Document): 'fields' | null {
  if (!isFirefox()) return null;
  const isLost = (field: HTMLInputElement) => {
    const { appearance, visibility } = page.defaultView.getComputedStyle(field);
    return (
      (LOST_FIELDS.includes(field.type) || (LOST_WHEN_PLAIN.includes(field.type) && appearance !== 'none')) &&
      visibility === 'visible' &&
      field.getClientRects().length > 0
    );
  };
  return Array.from(page.querySelectorAll('input')).some(isLost) ? 'fields' : null;
}
