import { cleanBoard } from '../design/boards';
import type { BoardSize } from '../design/boards';
import { dress, isBoard, keepDressed } from '../design/dress';
import { keepSizes, Look } from '../design/look';
import { back, captionHeight, keepPlace, linearOf, Shape, shapeOf, through } from '../design/shape';
import { cleanSlide, SLIDE } from './deck';

/** Changes one slide where it is drawn, in the page of its frame. All sizes are px of the slide. */
export type Box = { x: number; y: number; width: number; height: number };

export { isBoard };

const viewOf = (element: Element) => element.ownerDocument.defaultView;
const computed = (element: Element) => viewOf(element).getComputedStyle(element);
const isInline = (element: Element) => /^(inline|contents|ruby.*)$/.test(computed(element).display);
export const sectionOf = (page: Document) => page.body.querySelector<HTMLElement>(':scope > section');
export const surfaceOf = (section: HTMLElement): BoardSize =>
  isBoard(section) ? { width: Number(section.dataset.width), height: Number(section.dataset.height) } : SLIDE;
const cleaned = (section: Element, board: boolean) => (board ? cleanBoard(section) : cleanSlide(section));
/** An <aside> is the notes of a slide, and a part of what is drawn on a board. */
export const notesIn = (section: Element) =>
  isBoard(section) ? null : Array.from(section.children).find(child => child.tagName === 'ASIDE') ?? null;

export const FIELDS = 'input, select, textarea';
/** Words that nobody types on the surface itself: notes, rules, and what a drawn field holds. */
const isApart = (element: Element) => !!element.closest(isBoard(element) ? 'style, select, textarea' : 'aside, style');

export function boxOf(element: Element): Box {
  const { left, top, width, height } = element.getBoundingClientRect();
  return { x: left, y: top, width, height };
}

/** Words in a line that stand on a board without a box around them, such as a <span> in the section. */
function looseIn(section: Element, element: Element): HTMLElement | null {
  if (!isBoard(section)) return null;
  let up = element;
  while (up.parentElement !== section) up = up.parentElement;
  return /^W?BR$/.test(up.tagName) ? null : (up as HTMLElement);
}

/** What a press on `element` means: a whole drawing, a whole table, or the box that holds the words. */
export function objectOf(element: Element | null, section: Element): HTMLElement | null {
  if (!element || element === section || !section.contains(element)) return null;
  let found = element;
  for (let up = element; up && up !== section; up = up.parentElement)
    if (['svg', 'table'].includes(up.tagName.toLowerCase())) found = up;
  while (found !== section && isInline(found) && !['IMG', 'svg'].includes(found.tagName)) found = found.parentElement;
  return found === section ? looseIn(section, element) : (found as HTMLElement);
}

type Point = { x: number; y: number };
const holds = ({ left, right, top, bottom }: DOMRect, { x, y }: Point) => x >= left && x <= right && y >= top && y <= bottom;
export const hasWordsAt = (item: Element, point: Point) =>
  Array.from(item.childNodes).some(node => {
    if (node.nodeType !== 3 || !node.textContent.trim()) return false;
    const range = item.ownerDocument.createRange();
    range.selectNodeContents(node);
    return Array.from(range.getClientRects()).some(line => holds(line, point));
  });

/** What someone means at a point of a board: the words there, unless something that hides them lies over them. */
export function seenAt(section: Element, point: Point): Element | null {
  const stack = section.ownerDocument
    .elementsFromPoint(point.x, point.y)
    .filter(item => item !== section && section.contains(item));
  let seen: Element | null = null;
  for (const item of stack) {
    const { backgroundColor, backgroundImage, backgroundClip, borderStyle, boxShadow, opacity } = computed(item);
    const isDrawn = !!item.closest('svg') || /^(img|input|select|textarea|button)$/i.test(item.tagName);
    // Asked before the words: a box covers what lies under it, and its own words are found on itself.
    if (hasWordsAt(item, point)) return item;
    const isFilled = hexOf(backgroundColor) !== null;
    // A box that only arranges others may lie over something without being seen.
    if (isDrawn || isFilled || [backgroundImage, borderStyle, boxShadow].some(value => value && value !== 'none'))
      seen ??= item;
    const isSolid = isFilled && !/^rgba|\/ 0?\.\d+\)$/.test(backgroundColor);
    const isPicture = backgroundImage !== 'none' && !/rgba|transparent|\/ 0?\.?\d*\)/.test(backgroundImage);
    const isOpaque = (isSolid || isPicture) && backgroundClip !== 'text' && opacity === '1';
    if (isDrawn || isOpaque) return seen;
  }
  // What takes no presses, such as a pattern, is found by its place.
  const byPlace = () =>
    objectsOf(section)
      .reverse()
      .find(item => holds(item.getBoundingClientRect(), point));
  return seen ?? stack[0] ?? byPlace() ?? null;
}

const CELLS = 'td, th, caption';
/** The cell or the caption of `table` that holds the element, also when that has a table of its own inside. */
export function cellOf(element: Element | null, table: Element | undefined): HTMLElement | null {
  let cell = element?.closest<HTMLElement>(CELLS);
  while (cell && cell.closest('table') !== table) cell = cell.parentElement.closest<HTMLElement>(CELLS);
  return table?.tagName === 'TABLE' ? cell ?? null : null;
}

const WRITTEN = /["'].*[^\s"'!-/:-@[-`{-~\u2000-\u2bff].*["']/;
/** `outside` is not about words: what was let go where no board is. */
export type Blocked = 'field' | 'drawing' | 'generated' | 'loose' | 'outside';
/** Why nobody can type at the place that was pressed. Null where there are no words that someone could mean. */
export function blockedAt(element: Element | null): Blocked | null {
  if (!element) return null;
  if (element.matches(FIELDS) || element.closest('select')) return 'field';
  if (element.closest('svg')?.querySelector('text')) return 'drawing';
  const isWritten = (part: string) => WRITTEN.test(viewOf(element).getComputedStyle(element, part).content);
  return isWritten('::before') || isWritten('::after') ? 'generated' : null;
}

/** A field that shows words, with or without something filled in. */
export const isWordsField = (element: Element) =>
  element.matches('select, textarea, input:not([type=checkbox], [type=radio], [type=range], [type=color], [type=file])');

/** Everything on the slide that can be picked, one after the other. What holds several is reached from inside. */
export function objectsOf(section: Element): HTMLElement[] {
  const inner = Array.from(section.querySelectorAll('*')).filter(
    element =>
      (!isApart(element) || (isBoard(element) && /^(select|textarea)$/i.test(element.tagName))) &&
      (!element.children.length || /^(svg|table|select)$/i.test(element.tagName)) &&
      (!isBoard(element) || (element.checkVisibility?.() ?? true)),
  );
  return Array.from(new Set(inner.map(element => objectOf(element, section)).filter(Boolean)));
}

/** The boxes with words of their own, in reading order: where someone types, and what a text style is set on. */
export function textBoxes(root: Element): HTMLElement[] {
  const found = new Set<HTMLElement>();
  const walker = root.ownerDocument.createTreeWalker(root, 4);
  while (walker.nextNode()) {
    const text = walker.currentNode as Text;
    let box = text.parentElement;
    if (!text.data.trim() || !box || box.closest('svg') || isApart(box)) continue;
    while (box !== root && isInline(box)) box = box.parentElement;
    if (box.tagName === 'SECTION') box = text.parentElement === box ? null : looseIn(box, text.parentElement);
    if (box) found.add(box);
  }
  return Array.from(found);
}

/** The box to type in at a press: the one that was hit, or the only one inside it. */
export function textBoxAt(element: Element | null, section: Element): HTMLElement | null {
  let hit = element;
  if (!hit || !section.contains(hit) || hit.closest('svg')) return null;
  while (hit !== section && isInline(hit)) hit = hit.parentElement;
  if (hit === section) hit = element === section ? null : looseIn(section, element);
  if (!hit) return null;
  // What is typed into a drawn field is seen, but is no part of the HTML that is saved.
  if (isBoard(hit) && hit.matches(FIELDS)) return null;
  const boxes = textBoxes(hit);
  if (isBoard(hit) && boxes.includes(hit as HTMLElement)) return hit as HTMLElement;
  if (boxes.length === 1 || boxes[0] === hit) return boxes[0];
  // An empty box, such as a new cell of a table, takes words too.
  const filled = Array.from(hit.children).some(child => child.tagName !== 'BR');
  return boxes.length || filled ? null : (hit as HTMLElement);
}

const round = (value: number) => Math.round(value * 100) / 100;

/** What stands in a line can neither be moved nor sized. Out of it, the words stay where they were. */
export function outOfLine(element: HTMLElement | SVGElement) {
  if (computed(element).display !== 'inline' || /^(IMG|svg|INPUT|SELECT|TEXTAREA|BUTTON)$/.test(element.tagName)) return;
  const words = element.ownerDocument.createRange();
  words.selectNodeContents(element);
  const was = words.getBoundingClientRect();
  dress(element, { display: 'inline-block', verticalAlign: 'top' });
  const now = words.getBoundingClientRect();
  moveBy(element, was.left - now.left, was.top - now.top);
}

/** `translate` leaves the place in the layout as it is, so nothing else on the slide moves along. */
export function moveBy(element: HTMLElement | SVGElement, dx: number, dy: number) {
  if (!dx && !dy) return;
  if (isBoard(element)) {
    outOfLine(element);
    // What stands in something turned or scaled is moved along the axes of that.
    const by = back(linearOf(element.parentElement), { x: dx, y: dy });
    [dx, dy] = [by.x, by.y]; // eslint-disable-line no-param-reassign
  }
  const now = element.style.translate || computed(element).translate || '';
  const [x = '0px', y = '0px'] = !now || now === 'none' ? [] : now.match(/calc\([^)]*\)|\S+/g) ?? [];
  const add = (value: string, by: number) =>
    /^-?[\d.]+(px)?$/.test(value) ? `${round(parseFloat(value) + by)}px` : `calc(${value} + ${round(by)}px)`;
  dress(element, { translate: `${add(x, dx)} ${add(y, dy)}` });
}

/** Only the sides that change are fixed, so a text that is made narrower still grows downwards. */
export function resizeTo(element: HTMLElement | SVGElement, to: Box) {
  const from = boxOf(element);
  const wide = Math.abs(to.width - from.width) > 0.5;
  const high = Math.abs(to.height - from.height) > 0.5;
  const { style } = element;
  style.boxSizing = 'border-box';
  // A row or a column of the layout must not stretch or shrink it again.
  style.flex = '0 0 auto';
  if (wide) {
    style.width = `${round(to.width)}px`;
    style.minWidth = '0';
    style.maxWidth = 'none';
  }
  if (high) {
    style.height = `${round(to.height)}px`;
    style.minHeight = '0';
    style.maxHeight = 'none';
  }
  const now = boxOf(element);
  moveBy(element, to.x - now.x, to.y - now.y);
}

type Size = { width: number; height: number };

function setSize(element: HTMLElement | SVGElement, from: Size, to: Size) {
  outOfLine(element);
  const table = element.tagName === 'TABLE' && (element as unknown as HTMLTableElement);
  const scaleColumns = table && from.width && columnsOf(table);
  const own = computed(element);
  const around = computed(element.parentElement);
  const wide = Math.abs(to.width - from.width) > 0.05;
  const high = Math.abs(to.height - from.height) > 0.05;
  let width = wide || own.boxSizing === 'content-box' ? to.width : null;
  let least: number | null = null;
  if (/flex/.test(around.display)) {
    // A row or a column of the layout must not stretch or shrink it again, nor let go of the side that stays.
    if (/^row/.test(around.flexDirection || 'row')) width = to.width;
    else if (!high && Number(own.flexGrow)) least = to.height;
    dress(element, { flex: '0 0 auto' });
  }
  dress(element, { boxSizing: 'border-box' });
  if (width !== null) dress(element, { width: `${round(width)}px`, minWidth: '0', maxWidth: 'none' });
  const height = Math.max(0, to.height - captionHeight(element));
  if (high) dress(element, { height: `${round(height)}px`, minHeight: '0', maxHeight: 'none' });
  else if (least !== null) dress(element, { minHeight: `${round(least)}px` });
  if (wide && scaleColumns) scaleColumns(to.width / from.width, to.width);
  if (high && table) tighten(table, to.height);
}

/** Columns with a width of their own keep a table from getting narrower, so they change along with it. */
function columnsOf(table: HTMLTableElement) {
  // The style of a column does not tell its width in Safari. One <col> may stand for several.
  const wideAs = (item: HTMLElement) => ({ item, width: item.offsetWidth / ((item as HTMLTableColElement).span || 1) });
  const groups = Array.from(table.children).filter(({ tagName }) => tagName === 'COLGROUP');
  const columns = groups.flatMap(group => Array.from(group.children) as HTMLElement[]).map(wideAs);
  const cells = Array.from(table.rows[0]?.cells ?? []).map(wideAs);
  return (by: number, width: number) => {
    // Together never wider than the table: what is left over is shared out among them.
    const scale = (items: typeof cells) =>
      items.forEach(({ item, width: was }) => dress(item, { boxSizing: 'border-box', width: `${Math.floor(was * by)}px` }));
    scale(columns);
    // Without such columns the cells of the first row can hold it.
    if (shapeOf(table).width - width > 0.5) scale(cells);
  };
}

/** The room inside the cells keeps a table from getting lower, so that room gets smaller first. */
function tighten(table: HTMLTableElement, height: number) {
  const rows = Array.from(table.rows);
  for (let tries = 0; tries < 4; tries += 1) {
    const over = shapeOf(table).height - height;
    if (over < 0.5) return;
    for (const cell of rows.flatMap(row => Array.from(row.cells))) {
      const { paddingTop, paddingBottom } = computed(cell);
      const less = over / rows.length / 2;
      dress(cell, {
        paddingTop: `${round(Math.max(0, parseFloat(paddingTop) - less))}px`,
        paddingBottom: `${round(Math.max(0, parseFloat(paddingBottom) - less))}px`,
        height: 'auto',
      });
    }
  }
}

/** Remembers how an element is written, for a drag that changes it again and again from where it started. */
export function writtenOf(element: Element) {
  const items = [element, ...(element.tagName === 'TABLE' ? Array.from(element.querySelectorAll('col, td, th')) : [])];
  const styles = items.map(item => item.getAttribute('style'));
  return () =>
    items.forEach((item, index) => {
      if (styles[index] === null) item.removeAttribute('style');
      else item.setAttribute('style', styles[index]);
    });
}

/**
 * On a board, along the sides of the element itself. `side` is the corner or the side that is pulled: the one across
 * from it stays where it is. A side that nobody pulls grows to the right or down, as words that wrap do.
 */
export function resizeShape(element: HTMLElement | SVGElement, from: Shape, to: Size, side: Point = { x: 1, y: 1 }) {
  keepPlace(element, () => setSize(element, from, to));
  const now = shapeOf(element);
  const grown = through(from.linear, {
    x: ((side.x || 1) * (now.width - from.width)) / 2,
    y: ((side.y || 1) * (now.height - from.height)) / 2,
  });
  putMiddle(element, { x: from.x + grown.x, y: from.y + grown.y });
}

function putMiddle(element: HTMLElement | SVGElement, { x, y }: Point) {
  const now = shapeOf(element);
  if (Math.hypot(x - now.x, y - now.y) > 0.05) moveBy(element, x - now.x, y - now.y);
}

/** Fixed at a place of the board, out of the layout. */
function pinShape(element: HTMLElement, at: Shape) {
  dress(element, { position: 'absolute', margin: '0' });
  // Written down even when it is right already: its neighbours held it.
  setSize(element, { width: 0, height: 0 }, at);
  putMiddle(element, at);
}

/** Over what is there, also over what has an order of its own. */
function overAll(section: HTMLElement, element: HTMLElement) {
  if (Array.from(section.children).some(child => Number(computed(child).zIndex) > 0)) toLayer(element, 'front');
}

/** Whether anything of the item, or of what it holds, lies on a board that starts at `from`. */
export const isSeenOn = (item: Element, { width, height }: BoardSize, from: Point = { x: 0, y: 0 }) =>
  [item, ...Array.from(item.querySelectorAll('*'))].map(boxOf).some(box => {
    const [x, y] = [box.x - from.x, box.y - from.y];
    return box.width && box.height && x + box.width >= 1 && y + box.height >= 1 && x <= width - 1 && y <= height - 1;
  });

/** A middle at which something of this size lies as a whole on the board. */
const whole = (middle: number, size: number, board: number) =>
  Math.max(Math.min(middle, board - size / 2), Math.min(size, board) / 2);

/**
 * Something copied, put on this board as it looked. `look` when the rules of this board do not reach it. `exact` puts it
 * just at `at`, and otherwise it lies a step beside that and as a whole on the board.
 */
export function pasteOnBoard(section: HTMLElement, html: string, at: Shape, look?: Look, exact?: boolean) {
  const holder = section.ownerDocument.createElement('div');
  holder.innerHTML = look?.html ?? html;
  const copy = cleanBoard(holder).firstElementChild as HTMLElement | null;
  if (!copy) return null;
  section.append(copy);
  if (look) {
    keepDressed(copy);
    dress(copy, { position: 'absolute', margin: '0' });
    keepSizes(copy, look.sizes);
  }
  if (exact) {
    pinShape(copy, at);
    overAll(section, copy);
    return copy;
  }
  const { width, height } = surfaceOf(section);
  const step = copyStep(section);
  pinShape(copy, {
    ...at,
    x: whole(at.x + step, at.width, width),
    y: whole(at.y + step, at.height, height),
  });
  return copy;
}

export function toLayer(element: HTMLElement | SVGElement, end: 'front' | 'back') {
  const others = Array.from(element.parentElement.children)
    .filter(item => item !== element)
    .map(item => Number(computed(item).zIndex) || 0);
  if (computed(element).position === 'static') dress(element, { position: 'relative' });
  dress(element, { zIndex: String(end === 'front' ? Math.max(0, ...others) + 1 : Math.min(0, ...others) - 1) });
}

const COPY_OFFSET = 32;
const copyStep = (section: HTMLElement) => {
  const { width, height } = surfaceOf(section);
  return Math.max(8, Math.round((COPY_OFFSET * Math.min(width, height)) / SLIDE.height));
};

/** Fixed at a place of the slide, out of the layout. */
function pin(element: HTMLElement, at: Box) {
  element.style.position = 'absolute';
  element.style.margin = '0';
  // Its size may be right already, but only as long as its neighbours hold it.
  resizeTo(element, { ...boxOf(element), width: at.width + 1, height: at.height + 1 });
  const now = boxOf(element);
  moveBy(element, at.x - now.x, at.y - now.y);
}

/** Something copied, put on this slide where it was on its own. */
export function putCopy(section: HTMLElement, html: string, at: Box) {
  const holder = section.ownerDocument.createElement('div');
  holder.innerHTML = html;
  const copy = cleanSlide(holder).firstElementChild as HTMLElement | null;
  if (!copy) return null;
  section.insertBefore(copy, notesIn(section));
  pin(copy, { ...at, x: at.x + COPY_OFFSET, y: at.y + COPY_OFFSET });
  return copy;
}

/** The copy lies over the first one and takes no room in the layout. A line of a list becomes the next line. */
export function duplicate(element: HTMLElement) {
  const copy = element.cloneNode(true) as HTMLElement;
  if (computed(element).display === 'list-item') {
    element.after(copy);
    return copy;
  }
  if (isBoard(element)) {
    const at = shapeOf(element);
    const step = copyStep(element.closest('section'));
    element.after(copy);
    pinShape(copy, { ...at, x: at.x + step, y: at.y + step });
    return copy;
  }
  const from = boxOf(element);
  element.after(copy);
  pin(copy, { ...from, x: from.x + COPY_OFFSET, y: from.y + COPY_OFFSET });
  return copy;
}

const middleOf = ({ x, y, width, height }: Box): Point => ({ x: x + width / 2, y: y + height / 2 });
/** Places that are tried on each side of the middle, across and down. */
const TRIED = 16;

/** On a board: the free place that is the nearest to the middle of what is seen, or the one that hides the least. */
function putInSight(section: HTMLElement, element: HTMLElement, seen: Box) {
  const surface = surfaceOf(section);
  const now = boxOf(element);
  // No line is there yet to give a new text its height.
  const line = element.tagName === 'P' ? 1.5 * parseFloat(element.style.fontSize) : 0;
  const box = { ...now, height: Math.max(now.height, line) };
  const others = Array.from(new Set([...objectsOf(section), ...textBoxes(section)]))
    .filter(item => item !== element)
    .map(boxOf)
    // What fills the board, such as a background, is there to put things on.
    .filter(({ width, height }) => width < surface.width * 0.9 || height < surface.height * 0.9);
  const hidden = ({ x, y }: Point) =>
    others.reduce((sum, other) => {
      const wide = Math.min(x + box.width, other.x + other.width) - Math.max(x, other.x);
      const high = Math.min(y + box.height, other.y + other.height) - Math.max(y, other.y);
      return sum + Math.max(0, wide) * Math.max(0, high);
    }, 0);
  const middle = middleOf(seen);
  // Something large may stand out of what is seen by a part, or there would be no other place for it.
  const stepOf = (size: number, own: number) => Math.max((size - own) / 2, size / 4) / TRIED;
  const step = { x: stepOf(seen.width, box.width), y: stepOf(seen.height, box.height) };
  const steps = Array.from({ length: 2 * TRIED + 1 }, (_, at) => at - TRIED);
  const [best] = steps
    .flatMap(across => steps.map(down => ({ x: across * step.x, y: down * step.y })))
    .map(by => {
      const at = {
        x: whole(middle.x + by.x, box.width, surface.width) - box.width / 2,
        y: whole(middle.y + by.y, box.height, surface.height) - box.height / 2,
      };
      return { at, away: Math.hypot(by.x, by.y), hides: hidden(at) };
    })
    .sort((one, two) => one.hides - two.hides || one.away - two.away);
  dress(element, {
    left: `${Math.round(parseFloat(element.style.left) + best.at.x - box.x)}px`,
    top: `${Math.round(parseFloat(element.style.top) + best.at.y - box.y)}px`,
  });
}

export type NewObject = 'text' | 'rect' | 'ellipse' | 'line' | 'table' | 'image';

export function insert(
  section: HTMLElement,
  kind: NewObject,
  {
    words = '',
    src,
    alt = '',
    width = 0,
    height = 0,
    seen,
  }: Partial<Record<'words' | 'src' | 'alt', string>> & {
    width?: number;
    height?: number;
    /** What is seen of a board. */
    seen?: Box;
  } = {},
) {
  const page = section.ownerDocument;
  const surface = surfaceOf(section);
  // The sizes below are for a slide.
  const part = Math.min(surface.width, surface.height) / SLIDE.height;
  const scaled = (value: number, least = 1) => Math.max(least, Math.round(value * part));
  const size = {
    text: [800, 60],
    rect: [480, 320],
    ellipse: [320, 320],
    line: [640, 6],
    table: [1200, 320],
    image: [width / part, height / part],
  }[kind].map(value => value * part);
  // A picture larger than most of the slide is made smaller.
  const shrink = Math.min(1, (surface.width * 0.6) / size[0], (surface.height * 0.6) / size[1]);
  const [wide, high] = size.map(value => Math.max(1, Math.round(value * shrink)));
  const element = page.createElement({ text: 'p', table: 'table', image: 'img' }[kind as string] ?? 'div');
  Object.assign(element.style, {
    position: 'absolute',
    left: `${Math.round((surface.width - wide) / 2)}px`,
    top: `${Math.round((surface.height - high) / 2)}px`,
    width: `${wide}px`,
    margin: '0',
  });
  if (kind === 'text') {
    element.style.fontSize = `${scaled(40, 14)}px`;
    element.textContent = words;
  } else if (kind === 'table') {
    Object.assign(element.style, { borderCollapse: 'collapse', fontSize: `${scaled(28, 12)}px`, tableLayout: 'fixed' });
    for (let row = 0; row < 4; row += 1) {
      const line = element.appendChild(page.createElement('tr'));
      for (let column = 0; column < 3; column += 1) {
        const cell = line.appendChild(page.createElement(row ? 'td' : 'th'));
        Object.assign(cell.style, {
          padding: `${scaled(16)}px ${scaled(20)}px`,
          textAlign: 'left',
          borderBottom: '2px solid rgba(128, 128, 128, 0.4)',
          fontWeight: row ? '400' : '700',
        });
        cell.append(words ? `${words} ${row * 3 + column + 1}` : page.createElement('br'));
      }
    }
  } else {
    element.style.height = `${high}px`;
    if (kind === 'image') {
      element.setAttribute('src', src);
      element.setAttribute('alt', alt);
    } else element.style.background = '#4f46e5';
    if (kind === 'ellipse') element.style.borderRadius = '50%';
  }
  // Two new ones in a row must not hide each other.
  const taken = (child: Element) => {
    const { left, top } = (child as HTMLElement).style ?? {};
    return left === element.style.left && top === element.style.top;
  };
  while (!isBoard(section) && Array.from(section.children).some(taken))
    for (const side of ['left', 'top'] as const)
      element.style[side] = `${parseFloat(element.style[side]) + copyStep(section)}px`;
  section.insertBefore(element, notesIn(section));
  keepDressed(element);
  overAll(section, element);
  if (isBoard(section)) putInSight(section, element, seen ?? { x: 0, y: 0, ...surface });
  return element;
}

export type TextStyle =
  | 'fontFamily'
  | 'fontSize'
  | 'fontWeight'
  | 'fontStyle'
  | 'textDecorationLine'
  | 'color'
  | 'textAlign';

/** Words that are drawn with a gradient do not show the colour that they are given. */
function plainFill(element: HTMLElement) {
  const { color, webkitTextFillColor } = computed(element);
  if (isBoard(element) && webkitTextFillColor !== color) dress(element, { webkitTextFillColor: 'currentcolor' });
}

/** On every box with words. Words inside that look different on their own follow, as in PowerPoint. */
export function styleText(root: HTMLElement, name: TextStyle, value: string) {
  const boxes = textBoxes(root);
  for (const box of boxes.length ? boxes : [root]) {
    const inside = Array.from(box.querySelectorAll<HTMLElement>('*')).filter(isInline);
    if (name === 'color') [box, ...inside].forEach(plainFill);
    dress(box, { [name]: value });
    if (name === 'textAlign') continue;
    for (const inner of inside) dress(inner, { [name]: name === 'textDecorationLine' ? 'none' : 'inherit' });
  }
}

/** What holds the first of the marked words, or the first words of the box when none are marked. */
function firstWords(box: HTMLElement): Element {
  const marks = box.isContentEditable && box.ownerDocument.getSelection();
  const marked = marks && marks.rangeCount ? marks.getRangeAt(0) : null;
  const walker = box.ownerDocument.createTreeWalker(box, 4);
  let first: Text | null = null;
  while (walker.nextNode()) {
    const words = walker.currentNode as Text;
    if (!words.data.trim() || isApart(words.parentElement)) continue;
    first ??= words;
    // Marks that start behind the last letter of these words mean the next ones.
    const isBehind = marked?.startContainer === words && marked.startOffset === words.length && !marked.collapsed;
    if (marked?.intersectsNode(words) && !isBehind) return words.parentElement;
  }
  return first?.parentElement ?? box;
}

/** `null` when there is nothing with words to read it from. */
export function textLook(root: HTMLElement) {
  const box = textBoxes(root)[0] ?? (root.isContentEditable ? root : null);
  if (!box) return null;
  const words = isBoard(box) ? firstWords(root.isContentEditable ? root : box) : box;
  const { fontFamily, fontSize, fontWeight, fontStyle, color } = computed(words);
  const { textAlign } = computed(box);
  // A line under a box is drawn under all that it holds, and no style of theirs tells of it.
  let isUnderlined = false;
  for (let up = words; up && box.contains(up); up = up.parentElement)
    isUnderlined ||= !!computed(up).textDecorationLine?.includes('underline');
  return {
    family: fontFamily
      .split(',')[0]
      .trim()
      .replace(/^["']|["']$/g, ''),
    size: Math.round(parseFloat(fontSize)),
    bold: Number(fontWeight) >= 600,
    italic: fontStyle === 'italic',
    underline: isUnderlined,
    color,
    align: /right|end/.test(textAlign) ? 'right' : textAlign === 'center' ? 'center' : 'left',
  };
}

/** #rrggbb, which a colour field needs, for any colour that CSS can write. Null for one that is not seen. */
export function hexOf(color: string): string | null {
  const plain = /^rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)$/.exec(color);
  let parts = plain && [plain[1], plain[2], plain[3], plain[4] ?? 1].map(Number);
  if (!parts) {
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    const context = canvas.getContext('2d');
    if (!context) return null;
    context.fillStyle = color;
    context.fillRect(0, 0, 1, 1);
    const [red, green, blue, alpha] = Array.from(context.getImageData(0, 0, 1, 1).data);
    parts = [red, green, blue, alpha / 255];
  }
  return parts[3] === 0
    ? null
    : `#${parts
        .slice(0, 3)
        .map(value => value.toString(16).padStart(2, '0'))
        .join('')}`;
}

/** Null for a drawing or a picture, which has no fill of its own. */
export const fillOf = (element: Element) =>
  ['svg', 'IMG'].includes(element.tagName) ? null : hexOf(computed(element).backgroundColor) ?? '#ffffff';

export function setFill(element: HTMLElement, color: string) {
  dress(element, { background: color });
}

const BLOCKS_IN_LINE = 'div, p';

/**
 * A browser puts a <div> into a <p> or a heading when someone starts a new line, which no page can be written with:
 * reading it again would tear the box apart. There the line becomes a <br>.
 */
export function tidyTyped(box: HTMLElement) {
  if (/^(P|H[1-6])$/.test(box.tagName))
    for (const line of Array.from(box.querySelectorAll(BLOCKS_IN_LINE))) {
      if (line.previousSibling && line.previousSibling.nodeName !== 'BR')
        line.before(line.ownerDocument.createElement('br'));
      line.replaceWith(...Array.from(line.childNodes));
    }
  // The <br> that keeps an empty last line open is not seen, and would add a line once more is typed.
  if (box.textContent && box.lastChild?.nodeName === 'BR' && box.lastChild.previousSibling?.nodeType === 3)
    box.lastChild.remove();
  if (holders.has(box) && !box.getAttribute('style')) {
    const around = box.parentElement;
    box.replaceWith(...Array.from(box.childNodes));
    around?.normalize();
  }
}

/** Made only to type in, and gone again afterwards. */
const holders = new WeakSet<Element>();

/**
 * What takes the caret for the words of `box`. Where a box also holds a field or a box with words of its own, all of
 * them would be lost when everything is marked and typed over, so there only the words that were pressed are open.
 */
export function wordsOf(box: HTMLElement, at?: Node | null): HTMLElement {
  if (!box.querySelector(`${FIELDS}, img, svg`) && !textBoxes(box).some(inner => inner !== box)) return box;
  const isOwn = (node?: Node | null) => {
    if (node?.nodeType !== 3 || !node.textContent.trim() || isApart(node.parentElement)) return false;
    let holder = node.parentElement;
    while (holder !== box && isInline(holder)) holder = holder.parentElement;
    return holder === box;
  };
  const walker = box.ownerDocument.createTreeWalker(box, 4);
  let words = box.contains(at ?? null) && isOwn(at) ? at : null;
  while (!words && walker.nextNode()) if (isOwn(walker.currentNode)) words = walker.currentNode;
  if (!words) return box;
  if (words.parentElement !== box) return words.parentElement;
  // Not a <span>, which the rules of a board often speak of.
  const holder = box.ownerDocument.createElement('bdi');
  holders.add(holder);
  (words as Text).replaceWith(holder);
  holder.append(words);
  return holder;
}

/** The slide as it now stands in the frame, for saving. `skipped`: the frame draws a skipped slide without the mark. */
export function slideText(section: HTMLElement, skipped: boolean) {
  const copy = cleaned(section.cloneNode(true) as Element, isBoard(section));
  copy.toggleAttribute('hidden', skipped);
  return copy.outerHTML;
}

export type TableChange = 'addRow' | 'addColumn' | 'removeRow' | 'removeColumn';

/** Cells that reach over others have no plain place in a row or a column. */
export function canChange(table: HTMLTableElement, change: TableChange) {
  const cells = Array.from(table.rows).flatMap(row => Array.from(row.cells));
  return !cells.some(({ colSpan, rowSpan }) => rowSpan > 1 || (change.endsWith('Column') && colSpan > 1));
}

/** At the cell someone types in, or at the end of the table. False when nothing would be left of it. */
export function changeTable(table: HTMLTableElement, cell: HTMLTableCellElement | null, change: TableChange) {
  if (!canChange(table, change)) return false;
  const rows = Array.from(table.rows);
  const row = cell ? (cell.parentElement as HTMLTableRowElement) : rows[rows.length - 1];
  const column = cell ? cell.cellIndex : row.cells.length - 1;
  const emptied = (item: HTMLTableCellElement) => {
    const copy = item.cloneNode(false) as HTMLTableCellElement;
    copy.append(table.ownerDocument.createElement('br'));
    return copy;
  };
  if (change === 'addRow') {
    // Under a row of headings comes one like the others.
    const like = rows[row.rowIndex + 1] ?? row;
    const next = like.cloneNode(false) as HTMLTableRowElement;
    next.append(...Array.from(like.cells).map(emptied));
    if (row.parentElement.tagName === 'THEAD' && like !== row) like.before(next);
    else row.after(next);
  } else if (change === 'addColumn') {
    for (const line of rows) {
      const beside = line.cells[Math.min(column, line.cells.length - 1)];
      beside?.after(emptied(beside));
    }
  } else if (change === 'removeRow') {
    if (rows.length < 2) return false;
    row.remove();
  } else {
    if (row.cells.length < 2) return false;
    rows.forEach(line => line.cells[column]?.remove());
  }
  return true;
}

const SNAP = 10;
const MARGIN = 128 / SLIDE.width;
export type Guide = { x?: number; y?: number };

/** Pulls a box that is being moved to the edges and the middle of the slide and of what else is on it. */
export function snapped(
  box: Box,
  others: Box[],
  size: BoardSize = SLIDE,
  near = SNAP,
): { dx: number; dy: number; guides: Guide[] } {
  const margin = MARGIN * size.width;
  const along = (start: number, length: number, lines: number[]) => {
    let best: { by: number; line: number } | null = null;
    for (const edge of [start, start + length / 2, start + length])
      for (const line of lines)
        if (Math.abs(line - edge) <= near && (!best || Math.abs(line - edge) < Math.abs(best.by)))
          best = { by: line - edge, line };
    return best;
  };
  const x = along(box.x, box.width, [
    ...[0, margin, size.width / 2, size.width - margin, size.width],
    ...others.flatMap(item => [item.x, item.x + item.width / 2, item.x + item.width]),
  ]);
  const y = along(box.y, box.height, [
    ...[0, margin, size.height / 2, size.height - margin, size.height],
    ...others.flatMap(item => [item.y, item.y + item.height / 2, item.y + item.height]),
  ]);
  return {
    dx: x?.by ?? 0,
    dy: y?.by ?? 0,
    guides: [...(x ? [{ x: x.line }] : []), ...(y ? [{ y: y.line }] : [])],
  };
}
