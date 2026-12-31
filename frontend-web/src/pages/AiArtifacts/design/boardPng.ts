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
/** Firefox has words that are filled with a gradient only a moment later. Drawn before it, they are left out. */
const FIREFOX_WAIT_MS = 300;

async function pictureOf(svg: string) {
  const image = new Image();
  // A blob: address would mark the canvas as foreign, and nothing could be read out of it.
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg.toWellFormed?.() ?? svg)}`;
  await image.decode();
  // Chrome reads the fonts of a picture in a task of its own. Drawn before it, their words are not there.
  await new Promise(resolve => {
    setTimeout(resolve, isFirefox() ? FIREFOX_WAIT_MS : 0);
  });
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
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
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
