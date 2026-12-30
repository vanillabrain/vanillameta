import { cleanSlide, SLIDE } from './deck';

/** Changes one slide where it is drawn, in the page of its frame. All sizes are px of the slide. */
export type Box = { x: number; y: number; width: number; height: number };

const viewOf = (element: Element) => element.ownerDocument.defaultView;
const computed = (element: Element) => viewOf(element).getComputedStyle(element);
const isInline = (element: Element) => /^(inline|contents|ruby.*)$/.test(computed(element).display);
export const sectionOf = (page: Document) => page.body.querySelector<HTMLElement>(':scope > section');

export function boxOf(element: Element): Box {
  const { left, top, width, height } = element.getBoundingClientRect();
  return { x: left, y: top, width, height };
}

/** What a press on `element` means: a whole drawing, a whole table, or the box that holds the words. */
export function objectOf(element: Element | null, section: Element): HTMLElement | null {
  if (!element || element === section || !section.contains(element)) return null;
  let found = element;
  for (let up = element; up && up !== section; up = up.parentElement)
    if (['svg', 'table'].includes(up.tagName.toLowerCase())) found = up;
  while (found !== section && isInline(found) && !['IMG', 'svg'].includes(found.tagName)) found = found.parentElement;
  return found === section ? null : (found as HTMLElement);
}

/** Everything on the slide that can be picked, one after the other. What holds several is reached from inside. */
export function objectsOf(section: Element): HTMLElement[] {
  const inner = Array.from(section.querySelectorAll('*')).filter(
    element => !element.closest('aside, style') && (!element.children.length || /^(svg|table)$/i.test(element.tagName)),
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
    if (!text.data.trim() || !box || box.closest('svg, aside, style')) continue;
    while (box !== root && isInline(box)) box = box.parentElement;
    if (box.tagName !== 'SECTION') found.add(box);
  }
  return Array.from(found);
}

/** The box to type in at a press: the one that was hit, or the only one inside it. */
export function textBoxAt(element: Element | null, section: Element): HTMLElement | null {
  let hit = element;
  if (!hit || !section.contains(hit) || hit.closest('svg')) return null;
  while (hit !== section && isInline(hit)) hit = hit.parentElement;
  if (hit === section) return null;
  const boxes = textBoxes(hit);
  if (boxes.length === 1 || boxes[0] === hit) return boxes[0];
  // An empty box, such as a new cell of a table, takes words too.
  const filled = Array.from(hit.children).some(child => child.tagName !== 'BR');
  return boxes.length || filled ? null : (hit as HTMLElement);
}

const round = (value: number) => Math.round(value * 100) / 100;

/** `translate` leaves the place in the layout as it is, so nothing else on the slide moves along. */
export function moveBy(element: HTMLElement | SVGElement, dx: number, dy: number) {
  if (!dx && !dy) return;
  const now = element.style.translate || computed(element).translate || '';
  const [x = '0px', y = '0px'] = !now || now === 'none' ? [] : now.match(/calc\([^)]*\)|\S+/g) ?? [];
  const add = (value: string, by: number) =>
    /^-?[\d.]+(px)?$/.test(value) ? `${round(parseFloat(value) + by)}px` : `calc(${value} + ${round(by)}px)`;
  element.style.translate = `${add(x, dx)} ${add(y, dy)}`;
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

export function toLayer(element: HTMLElement | SVGElement, end: 'front' | 'back') {
  const others = Array.from(element.parentElement.children)
    .filter(item => item !== element)
    .map(item => Number(computed(item).zIndex) || 0);
  if (computed(element).position === 'static') element.style.position = 'relative';
  element.style.zIndex = String(end === 'front' ? Math.max(0, ...others) + 1 : Math.min(0, ...others) - 1);
}

const COPY_OFFSET = 32;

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
  section.insertBefore(copy, Array.from(section.children).find(child => child.tagName === 'ASIDE') ?? null);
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
  const from = boxOf(element);
  element.after(copy);
  pin(copy, { ...from, x: from.x + COPY_OFFSET, y: from.y + COPY_OFFSET });
  return copy;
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
  }: Partial<Record<'words' | 'src' | 'alt', string>> & {
    width?: number;
    height?: number;
  } = {},
) {
  const page = section.ownerDocument;
  const size = {
    text: [800, 60],
    rect: [480, 320],
    ellipse: [320, 320],
    line: [640, 6],
    table: [1200, 320],
    image: [width, height],
  }[kind];
  // A picture larger than most of the slide is made smaller.
  const shrink = Math.min(1, (SLIDE.width * 0.6) / size[0], (SLIDE.height * 0.6) / size[1]);
  const [wide, high] = size.map(value => Math.round(value * shrink));
  const element = page.createElement({ text: 'p', table: 'table', image: 'img' }[kind as string] ?? 'div');
  Object.assign(element.style, {
    position: 'absolute',
    left: `${Math.round((SLIDE.width - wide) / 2)}px`,
    top: `${Math.round((SLIDE.height - high) / 2)}px`,
    width: `${wide}px`,
    margin: '0',
  });
  if (kind === 'text') {
    element.style.fontSize = '40px';
    element.textContent = words;
  } else if (kind === 'table') {
    Object.assign(element.style, { borderCollapse: 'collapse', fontSize: '28px', tableLayout: 'fixed' });
    for (let row = 0; row < 4; row += 1) {
      const line = element.appendChild(page.createElement('tr'));
      for (let column = 0; column < 3; column += 1) {
        const cell = line.appendChild(page.createElement(row ? 'td' : 'th'));
        Object.assign(cell.style, {
          padding: '16px 20px',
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
  const notes = Array.from(section.children).find(child => child.tagName === 'ASIDE');
  // Two new ones in a row must not hide each other.
  const taken = (child: Element) => {
    const { left, top } = (child as HTMLElement).style ?? {};
    return left === element.style.left && top === element.style.top;
  };
  while (Array.from(section.children).some(taken))
    for (const side of ['left', 'top'] as const) element.style[side] = `${parseFloat(element.style[side]) + COPY_OFFSET}px`;
  section.insertBefore(element, notes ?? null);
  // Over what is there, also over what has an order of its own.
  if (Array.from(section.children).some(child => Number(computed(child).zIndex) > 0)) toLayer(element, 'front');
  return element;
}

export type TextStyle = 'fontSize' | 'fontWeight' | 'fontStyle' | 'textDecorationLine' | 'color' | 'textAlign';

/** On every box with words. Words inside that look different on their own follow, as in PowerPoint. */
export function styleText(root: HTMLElement, name: TextStyle, value: string) {
  const boxes = textBoxes(root);
  for (const box of boxes.length ? boxes : [root]) {
    box.style[name] = value;
    if (name === 'textAlign') continue;
    for (const inner of Array.from(box.querySelectorAll<HTMLElement>('*')))
      if (isInline(inner)) inner.style[name] = name === 'textDecorationLine' ? 'none' : 'inherit';
  }
}

/** `null` when there is nothing with words to read it from. */
export function textLook(root: HTMLElement) {
  const box = textBoxes(root)[0] ?? (root.isContentEditable ? root : null);
  if (!box) return null;
  const { fontSize, fontWeight, fontStyle, textDecorationLine, color, textAlign } = computed(box);
  return {
    size: Math.round(parseFloat(fontSize)),
    bold: Number(fontWeight) >= 600,
    italic: fontStyle === 'italic',
    underline: textDecorationLine?.includes('underline') ?? false,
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
  element.style.background = color;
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
}

/** The slide as it now stands in the frame, for saving. `skipped`: the frame draws a skipped slide without the mark. */
export function slideText(section: HTMLElement, skipped: boolean) {
  const copy = cleanSlide(section.cloneNode(true) as Element);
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
const MARGIN = 128;
export type Guide = { x?: number; y?: number };

/** Pulls a box that is being moved to the edges and the middle of the slide and of what else is on it. */
export function snapped(box: Box, others: Box[]): { dx: number; dy: number; guides: Guide[] } {
  const along = (start: number, size: number, lines: number[]) => {
    let best: { by: number; line: number } | null = null;
    for (const edge of [start, start + size / 2, start + size])
      for (const line of lines)
        if (Math.abs(line - edge) <= SNAP && (!best || Math.abs(line - edge) < Math.abs(best.by)))
          best = { by: line - edge, line };
    return best;
  };
  const x = along(box.x, box.width, [
    ...[0, MARGIN, SLIDE.width / 2, SLIDE.width - MARGIN, SLIDE.width],
    ...others.flatMap(item => [item.x, item.x + item.width / 2, item.x + item.width]),
  ]);
  const y = along(box.y, box.height, [
    ...[0, MARGIN, SLIDE.height / 2, SLIDE.height - MARGIN, SLIDE.height],
    ...others.flatMap(item => [item.y, item.y + item.height / 2, item.y + item.height]),
  ]);
  return {
    dx: x?.by ?? 0,
    dy: y?.by ?? 0,
    guides: [...(x ? [{ x: x.line }] : []), ...(y ? [{ y: y.line }] : [])],
  };
}
