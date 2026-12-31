import { DrawnPart, drawsTooMuch, isUncounted } from '../design/rules';
import type { ShownImages } from '../shownImages';

/** The canvas of a slide, in CSS px. In step with ai-artifact-slides.ts on the server. */
export const SLIDE = { width: 1920, height: 1080 };

/** `style`: the rules that all slides share. Each slide is the text of one <section>. */
export type Deck = { style: string; slides: string[] };

export const HTML_TAGS =
  'a abbr address article aside b bdi bdo blockquote br caption cite code col colgroup dd del dfn div dl dt em figcaption figure footer h1 h2 h3 h4 h5 h6 header hgroup hr i img ins kbd li main mark nav ol p pre q rp rt ruby s samp section small span strong style sub sup table tbody td tfoot th thead time tr u ul var wbr';
export const SVG_TAGS =
  'svg g path rect circle ellipse line polyline polygon text tspan textPath defs linearGradient radialGradient stop clipPath mask pattern marker symbol use title desc filter feBlend feColorMatrix feComposite feDropShadow feFlood feGaussianBlur feMerge feMergeNode feOffset image';
const KNOWN = new Set(`${HTML_TAGS} ${SVG_TAGS}`.toLowerCase().split(' '));
/** What is inside these is no content either. The content of any other unknown tag stays. */
const DROPPED =
  'script iframe frame frameset object embed applet link meta base template noscript audio video source track foreignobject animate animatemotion animatetransform set textarea select'.split(
    ' ',
  );
const PICTURE = /^(vm-image:[0-9a-f]{16}|data:image\/(png|jpeg|webp|gif|svg\+xml)[;,])/i;
const LEFT_BY_EDITING = ['contenteditable', 'spellcheck', 'autofocus', 'tabindex'];

function cleanAttributes(element: Element) {
  const tag = element.tagName.toLowerCase();
  for (const { name, value } of Array.from(element.attributes)) {
    const key = name.toLowerCase();
    const address = value.trim();
    const kept =
      key === 'src'
        ? PICTURE.test(address)
        : key === 'href' || key === 'xlink:href'
        ? // Never on a link: in the frame of a slide even "#s2" leads to the app itself.
          tag !== 'a' && (address.startsWith('#') || (tag === 'image' && PICTURE.test(address)))
        : !key.startsWith('on') &&
          !['srcset', 'srcdoc', 'action', 'formaction', 'ping', 'target', 'background', ...LEFT_BY_EDITING].includes(key);
    if (!kept) element.removeAttribute(name);
  }
}

/** The address in a <use>, and null for any other element. */
const usedBy = (element: Element) =>
  element.tagName.toLowerCase() === 'use' ? element.getAttribute('href') || element.getAttribute('xlink:href') : null;

/** The elements of a slide or a board as `drawsTooMuch` counts them. */
export function drawnParts(section: Element): DrawnPart[] {
  const depths = new Map<Element, number>();
  return [section, ...Array.from(section.querySelectorAll('*'))].map(element => {
    const depth = (depths.get(element.parentElement) ?? -1) + 1;
    depths.set(element, depth);
    return { depth, id: element.id, uses: usedBy(element) };
  });
}

/** Leaves only the tags in `known`, which are in lower case. */
export function cleanSection(section: Element, known: Set<string>) {
  for (const element of Array.from(section.querySelectorAll('*'))) {
    const tag = element.tagName.toLowerCase();
    if (!known.has(tag) && DROPPED.includes(tag)) element.remove();
    else if (!known.has(tag)) element.replaceWith(...Array.from(element.childNodes));
    else cleanAttributes(element);
  }
  cleanAttributes(section);
  const uses = Array.from(section.querySelectorAll('use'));
  uses.filter(use => isUncounted(usedBy(use))).forEach(use => use.remove());
  if (uses.length && drawsTooMuch(drawnParts(section))) uses.forEach(use => use.remove());
  return section;
}

/**
 * Only what a slide is drawn with. The frame that shows it runs no script and loads nothing, so this is the second
 * lock and not the first; it also keeps what a browser adds while someone types out of what is saved.
 */
export const cleanSlide = (section: Element) => cleanSection(section, KNOWN);

/** Reads without running or loading anything: a parsed document is not shown. */
export const parsed = (html: string) => new DOMParser().parseFromString(html, 'text/html');

export function readDeck(html: string): Deck {
  const page = parsed(html);
  const sections = Array.from(page.querySelectorAll('section')).filter(item => !item.parentElement?.closest('section'));
  const style = Array.from(page.querySelectorAll('style'))
    .filter(item => !item.closest('section'))
    .map(item => item.textContent.trim())
    .filter(Boolean)
    .join('\n')
    // The rules are written into a page again, where "</style>" would end them. To CSS both are the same.
    .replace(/<\//g, '<\\/');
  return { style, slides: sections.map(section => cleanSlide(section).outerHTML) };
}

export const deckText = ({ style, slides }: Deck) =>
  [...(style ? [`<style>\n${style}\n</style>`] : []), ...slides].join('\n\n');

/** One slide apart from any page, to look at or to change. */
export const readSlide = (slide: string) => parsed(slide).querySelector('section') as HTMLElement;

/** Back from the picture itself to its name, which is what is saved. */
export const namedImages = (html: string, images: ShownImages) =>
  Object.entries(images).reduce((text, [id, url]) => text.split(url).join(`vm-image:${id}`), html);

export const isSkipped = (slide: string) => readSlide(slide).hasAttribute('hidden');

function changed(slide: string, change: (section: HTMLElement) => void) {
  const section = readSlide(slide);
  change(section);
  return section.outerHTML;
}

export const withSkipped = (slide: string, skipped: boolean) =>
  changed(slide, section => section.toggleAttribute('hidden', skipped));

const notesIn = (section: Element) => Array.from(section.children).find(child => child.tagName === 'ASIDE');

/** Plain text: a paragraph or a <br> of the notes becomes a line. */
export function notesOf(slide: string) {
  const notes = notesIn(readSlide(slide));
  if (!notes) return '';
  notes.querySelectorAll('br').forEach(item => item.replaceWith('\n'));
  notes.querySelectorAll('p, div, li').forEach(item => item.append('\n'));
  return notes.textContent.replace(/^\s+|\s+$/g, '');
}

/** For the screen that others look at: rules of a deck can show what the page hides. The place stays, for the rules. */
export const withoutNotes = (slide: string) =>
  changed(slide, section =>
    Array.from(section.children).forEach(child => child.tagName === 'ASIDE' && child.replaceChildren()),
  );

/** On a slide that is drawn, where notes are not seen, or on one apart from any page. */
export function setNotes(section: HTMLElement, text: string) {
  const page = section.ownerDocument;
  const notes = notesIn(section) ?? page.createElement('aside');
  if (!text) {
    notes.remove();
    return;
  }
  section.append(notes);
  notes.replaceChildren(...text.split('\n').flatMap((line, index) => (index ? [page.createElement('br'), line] : [line])));
}

/** An id that no slide has yet, so that the AI can name each one. */
export function freeId(slides: string[]) {
  const used = new Set(slides.map(slide => readSlide(slide).id));
  let number = slides.length + 1;
  while (used.has(`s${number}`)) number += 1;
  return `s${number}`;
}

export const withId = (slide: string, id: string) => changed(slide, section => section.setAttribute('id', id));

/** The words of the first heading, or the first words there are. */
export function nameOf(slide: string) {
  const section = readSlide(slide);
  const notes = notesIn(section);
  const heading = section.querySelector('h1, h2, h3');
  notes?.remove();
  return (heading ?? section).textContent.replace(/\s+/g, ' ').trim().slice(0, 80);
}

/** An answer that is still being written, up to the last slide that is finished. */
export function finishedSlides(text: string) {
  const end = text.toLowerCase().lastIndexOf('</section>');
  return end < 0 ? null : text.slice(0, end + '</section>'.length);
}
