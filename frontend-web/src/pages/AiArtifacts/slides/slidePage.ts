import { SLIDE } from './deck';

const FILES = import.meta.glob<string>('/src/assets/fonts/woff2-subset/Pretendard-*.woff2', {
  query: '?url',
  import: 'default',
  eager: true,
});
const WEIGHTS = ['Thin', 'ExtraLight', 'Light', 'Regular', 'Medium', 'SemiBold', 'Bold', 'ExtraBold', 'Black'];

const fonts = () =>
  Object.entries(FILES).map(([path, url]) => ({
    weight: (WEIGHTS.indexOf(/Pretendard-(\w+)\./.exec(path)?.[1] ?? '') + 1) * 100,
    url: new URL(url, window.location.href).href,
  }));

/** Stands before the rules of the deck, which may say otherwise. */
const START = `*{box-sizing:border-box}
html,body{margin:0;padding:0;background:#fff}
body{font-family:Pretendard,sans-serif;line-height:1.35;word-break:keep-all;overflow-wrap:anywhere;color:#111}
section{position:relative;background:#fff;-webkit-text-size-adjust:none}
img,svg{max-width:none}`;

/** Stands after them: a slide always has its size, and nothing moves. */
const ALWAYS = `body>section{width:${SLIDE.width}px!important;height:${SLIDE.height}px!important;overflow:hidden!important;margin:0!important;isolation:isolate}
body>section>aside{display:none!important}
*,*::before,*::after{animation:none!important;transition:none!important}`;

/**
 * The page inside the frame of a slide. The frame has no `allow-scripts`, so nothing in a deck runs, and this policy
 * keeps it from loading anything but the fonts of the app and pictures written into it. That is why the app itself
 * can reach into the frame to change a slide.
 */
export function slidePage(style: string, { body = '', more = '' } = {}) {
  const faces = fonts();
  const from = Array.from(new Set(faces.map(({ url }) => new URL('.', url).href))).join(' ');
  return `<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src ${
    from || "'none'"
  }"><style>${faces
    .map(
      ({ weight, url }) =>
        `@font-face{font-family:Pretendard;font-weight:${weight};font-display:block;src:url("${url}") format("woff2")}`,
    )
    .join('')}${START}</style><style>${style}</style><style>${ALWAYS}${more}</style></head><body>${body}</body></html>`;
}

/** Whether everything that decides the size of the words is there. */
export async function drawn(page: Document) {
  await page.fonts?.ready;
  await Promise.all(Array.from(page.images).map(image => image.decode?.().catch(() => undefined)));
}
