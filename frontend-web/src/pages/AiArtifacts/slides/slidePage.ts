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
const STILL = '*,*::before,*::after{animation:none!important;transition:none!important}';
export const fixedAt = ({ width, height }: { width: number; height: number }, rules = '') =>
  `body>section{width:${width}px!important;height:${height}px!important;overflow:hidden!important;margin:0!important;isolation:isolate}
${rules}${STILL}`;
const ALWAYS = fixedAt(SLIDE, 'body>section>aside{display:none!important}\n');

type FrameParts = {
  /** The rules of the content. */
  style?: string;
  /** Stands before them. */
  base?: string;
  /** Stands after them. */
  always: string;
  body?: string;
  /** More of the `<html>` tag. */
  root?: string;
  /** More of the policy. */
  policy?: string;
  /** Fonts from anywhere in the app, not only from the folder of those that are always there. */
  moreFonts?: boolean;
};

/**
 * The page inside a frame without `allow-scripts`, so nothing in the content runs, and this policy keeps it from
 * loading anything but the fonts of the app and pictures written into it. That is why the app itself can reach into
 * the frame to change the content.
 */
export function framePage({ style = '', base = '', always, body = '', root = '', policy = '', moreFonts }: FrameParts) {
  const faces = fonts();
  const from = Array.from(new Set(faces.map(({ url }) => new URL(moreFonts ? '/' : '.', url).href))).join(' ');
  return `<!DOCTYPE html><html lang="ko"${root}><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src ${
    from || "'none'"
  }${policy}"><style>${faces
    .map(
      ({ weight, url }) =>
        `@font-face{font-family:Pretendard;font-weight:${weight};font-display:block;src:url("${url}") format("woff2")}`,
    )
    .join('')}${START}${base}</style><style>${style}</style><style>${always}</style></head><body>${body}</body></html>`;
}

/** The page inside the frame of a slide. */
export const slidePage = (style: string, { body = '', more = '' } = {}) => framePage({ style, always: ALWAYS + more, body });

// Stops at the next colon, or many unfinished rules would each be read to the end of the deck.
const WEIGHT = /font(?:-weight)?\s*:[^:;}"']*?\b([1-9]00|bold)\b/g;

/**
 * Gets every weight that the slides use, before the slide that shows it comes. A frame loads a font only when it first
 * draws with it, and until then the words are not there.
 */
export function loadWeights(page: Document, text: string) {
  // A heading is bold without saying so.
  const weights = new Set(['400', '700']);
  text.replace(WEIGHT, (rule, weight) => {
    weights.add(weight === 'bold' ? '700' : weight);
    return rule;
  });
  weights.forEach(weight => void page.fonts?.load(`${weight} 1em Pretendard`).catch(() => undefined));
}

/** Whether everything that decides the size of the words is there. */
export async function drawn(page: Document) {
  // Words ask for their font only when they are laid out; until then `ready` is already settled.
  page.body?.getBoundingClientRect();
  await page.fonts?.ready;
  await Promise.all(Array.from(page.images).map(image => image.decode?.().catch(() => undefined)));
}
