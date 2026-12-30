import { boxOf, Box } from './edit';
import { SLIDE } from './deck';

/** Reads a drawn slide as boxes, pictures, tables and words with their places, for a file that draws them again. */
export type Paint = { color: string; alpha: number };
export type Fill = Paint | { stops: (Paint & { at: number })[]; angle: number | null };
export type Line = { paint: Paint; width: number; dashed: boolean };
export type Run = Paint & {
  text: string;
  size: number;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  font: string;
  spacing: number;
};
export type Words = {
  /** Lines that end where the text says so; the others break where the box ends. */
  lines: Run[][];
  align: 'left' | 'center' | 'right';
  lineHeight: number;
};
type Placed = { at: Box; turn: number };
export type Cell = { words: Words; fill: Fill | null; edges: (Line | null)[]; padding: number[]; middle: boolean };
export type Item =
  | (Placed & {
      kind: 'box';
      fill: Fill | null;
      line: Line | null;
      radius: number;
      shadow: (Paint & { x: number; y: number; blur: number }) | null;
    })
  | (Placed & { kind: 'image'; url: string; alt: string; radius: number })
  | (Placed & { kind: 'words'; words: Words; wraps: boolean; bullet: string | null; title: boolean })
  | (Placed & { kind: 'table'; columns: number[]; rows: { height: number; cells: Cell[] }[] });

/** How wide a space is in most fonts. */
const SPACE_EMS = 0.25;
const BLOCK_END =
  /^(DIV|P|H[1-6]|LI|UL|OL|TABLE|TR|TD|TH|SECTION|ARTICLE|HEADER|FOOTER|MAIN|BLOCKQUOTE|FIGURE|PRE|DL|DT|DD)$/;

/** Any colour CSS can write, as the browser paints it. */
function painter() {
  const canvas = document.createElement('canvas');
  canvas.width = 1;
  canvas.height = 1;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  const known = new Map<string, Paint>();
  return (value: string, opacity = 1): Paint => {
    let paint = known.get(value);
    if (!paint) {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = value;
      context.fillRect(0, 0, 1, 1);
      const [red, green, blue, alpha] = Array.from(context.getImageData(0, 0, 1, 1).data);
      paint = {
        color: [red, green, blue]
          .map(part => part.toString(16).padStart(2, '0'))
          .join('')
          .toUpperCase(),
        alpha: alpha / 255,
      };
      known.set(value, paint);
    }
    return { color: paint.color, alpha: paint.alpha * opacity };
  };
}

/** Splits at commas that stand outside of brackets. */
const parts = (text: string) => text.split(/,(?![^(]*\))/).map(part => part.trim());

const SIDES = { top: 0, right: 90, bottom: 180, left: 270 };

export function gradientOf(image: string, paint: (color: string) => Paint): Fill | null {
  const [, kind, inside] = /^(?:repeating-)?(linear|radial|conic)-gradient\(([\s\S]*)\)$/.exec(image) ?? [];
  if (!kind) return null;
  const list = parts(inside);
  let angle: number | null = kind === 'linear' ? 180 : null;
  const turn = /^(-?[\d.]+)(deg|turn|rad)$/.exec(list[0]);
  const to = /^to (\w+)(?: (\w+))?$/.exec(list[0]);
  if (turn) angle = Number(turn[1]) * { deg: 1, turn: 360, rad: 180 / Math.PI }[turn[2]];
  if (to) {
    const [first, second] = [SIDES[to[1]], SIDES[to[2]]];
    angle = second === undefined ? first : Math.abs(first - second) > 180 ? 315 : (first + second) / 2;
  }
  const colors = list.filter(part => /^(#|rgb|hsl|hwb|lab|lch|okl|color)/.test(part));
  if (!colors.length) return null;
  const stops = colors.map(part => {
    const [, color, place] = /^(.*?\)|#\w+)\s*(-?[\d.]+%)?/.exec(part) ?? [part, part];
    return { ...paint(color), at: place ? parseFloat(place) / 100 : NaN };
  });
  // As CSS places them: none before the one it follows, and those without a place evenly between their neighbours.
  if (Number.isNaN(stops[0].at)) stops[0].at = 0;
  if (Number.isNaN(stops[stops.length - 1].at)) stops[stops.length - 1].at = 1;
  let placed = 0;
  stops.forEach((stop, index) => {
    if (Number.isNaN(stop.at)) return;
    const { at } = stops[placed];
    stop.at = Math.min(1, Math.max(0, at, stop.at)); // eslint-disable-line no-param-reassign
    for (let between = placed + 1; between < index; between += 1)
      stops[between].at = at + ((stop.at - at) * (between - placed)) / (index - placed);
    placed = index;
  });
  return stops.length === 1 || kind === 'conic' ? stops[0] : { stops, angle };
}

/** Real elements in place of ::before and ::after, which no script can measure. */
function writeOutPseudo(section: HTMLElement) {
  const page = section.ownerDocument;
  const view = page.defaultView;
  const made: [HTMLElement, string][] = [];
  for (const element of [section, ...Array.from(section.querySelectorAll<HTMLElement>('*'))]) {
    if (element.closest('svg, aside')) continue;
    for (const side of ['::before', '::after']) {
      const look = view.getComputedStyle(element, side);
      if (!look.content || ['none', 'normal'].includes(look.content) || look.display === 'none') continue;
      const real = page.createElement('span');
      const rules = Array.from(look)
        .filter(name => name !== 'content')
        .map(name => `${name}:${look.getPropertyValue(name)}`)
        .join(';');
      real.textContent = (look.content.match(/"((?:[^"\\]|\\.)*)"/g) ?? [])
        .map(text => text.slice(1, -1).replace(/\\(.)/g, '$1'))
        .join('');
      made.push([real, rules]);
      if (side === '::before') element.prepend(real);
      else element.append(real);
    }
  }
  // Only now, so that each one was read while the others still stood as they did.
  const off = page.createElement('style');
  off.textContent = '*::before,*::after{content:none!important}';
  page.head.append(off);
  made.forEach(([real, rules]) => real.setAttribute('style', rules));
}

const DRAWING_STYLE =
  'fill fill-opacity stroke stroke-width stroke-opacity stroke-dasharray stroke-linecap stroke-linejoin opacity stop-color stop-opacity font-size font-weight font-family font-style text-anchor dominant-baseline letter-spacing visibility display'.split(
    ' ',
  );

const loaded = async (url: string) => {
  const picture = new Image();
  picture.src = url;
  await picture.decode();
  return picture;
};

function canvasOf(width: number, height: number) {
  const canvas = document.createElement('canvas');
  // Twice the size of the slide stays sharp on a large screen.
  const scale = Math.min(2, 4096 / Math.max(width, height));
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  return { canvas, context: canvas.getContext('2d') };
}

/** PowerPoint reads no WebP. A picture without see-through parts is much smaller as a JPEG. */
function written(canvas: HTMLCanvasElement) {
  const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
  for (let at = 3; at < data.length; at += 4) if (data[at] < 255) return canvas.toDataURL('image/png');
  return canvas.toDataURL('image/jpeg', 0.92);
}

async function drawingUrl(svg: SVGElement, { width, height }: Box, opacity: number) {
  const view = svg.ownerDocument.defaultView;
  const copy = svg.cloneNode(true) as SVGElement;
  // Where the drawing stands on the slide would move it out of its own picture.
  copy.removeAttribute('style');
  copy.removeAttribute('class');
  const from = [svg, ...Array.from(svg.querySelectorAll<SVGElement>('*'))];
  const to = [copy, ...Array.from(copy.querySelectorAll<SVGElement>('*'))];
  from.forEach((element, index) => {
    const look = view.getComputedStyle(element);
    DRAWING_STYLE.forEach(name => to[index].style.setProperty(name, look.getPropertyValue(name)));
  });
  copy.style.display = 'block';
  copy.style.opacity = String(opacity);
  copy.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  copy.setAttribute('width', String(width));
  copy.setAttribute('height', String(height));
  const picture = await loaded(
    `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(copy))}`,
  );
  const { canvas, context } = canvasOf(width, height);
  context.drawImage(picture, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/png');
}

async function pictureUrl(source: string, { width, height }: Box, fit: string, opacity = 1) {
  const picture = await loaded(source);
  const { canvas, context } = canvasOf(width, height);
  const across = canvas.width / picture.naturalWidth;
  const down = canvas.height / picture.naturalHeight;
  const scale = { cover: Math.max(across, down), contain: Math.min(across, down), none: canvas.width / width }[fit];
  const wide = scale ? picture.naturalWidth * scale : canvas.width;
  const high = scale ? picture.naturalHeight * scale : canvas.height;
  context.globalAlpha = opacity;
  context.drawImage(picture, (canvas.width - wide) / 2, (canvas.height - high) / 2, wide, high);
  return written(canvas);
}

const number = (value: string) => parseFloat(value) || 0;

/** The number that a line of an <ol> has. */
export function ordinalOf(line: Element) {
  const list = line.parentElement;
  const lines = Array.from(list.children).filter(item => item.tagName === 'LI');
  const said = (element: Element, name: string) => {
    const value = parseInt(element.getAttribute(name) ?? '', 10);
    return Number.isNaN(value) ? null : value;
  };
  const step = list.hasAttribute('reversed') ? -1 : 1;
  let next = said(list, 'start') ?? (step < 0 ? lines.length : 1);
  for (const item of lines) {
    const own = said(item, 'value') ?? next;
    if (item === line) return own;
    next = own + step;
  }
  return next;
}

export async function measureSlide(section: HTMLElement): Promise<{ background: Fill; items: Item[] }> {
  writeOutPseudo(section);
  const page = section.ownerDocument;
  const view = page.defaultView;
  const paint = painter();
  const items: Item[] = [];
  const inline = (element: Element) => /^(inline|contents|ruby.*)$/.test(view.getComputedStyle(element).display);
  let titled = false;

  const fillOf = (look: CSSStyleDeclaration, opacity: number): Fill | null => {
    const gradient = gradientOf(parts(look.backgroundImage)[0] ?? '', color => paint(color, opacity));
    if (gradient) return gradient;
    const plain = paint(look.backgroundColor, opacity);
    return plain.alpha > 0 ? plain : null;
  };
  const edgesOf = (look: CSSStyleDeclaration, opacity: number): (Line | null)[] =>
    ['top', 'right', 'bottom', 'left'].map(side => {
      const width = number(look.getPropertyValue(`border-${side}-width`));
      const kind = look.getPropertyValue(`border-${side}-style`);
      const color = paint(look.getPropertyValue(`border-${side}-color`), opacity);
      return width && color.alpha && !['none', 'hidden'].includes(kind)
        ? { paint: color, width, dashed: /dashed|dotted/.test(kind) }
        : null;
    });

  /** The words that belong to `box` itself, and where they stand. */
  const wordsOf = (box: Element, opacity: number): { words: Words; around: Box; rows: number } | null => {
    const lines: Run[][] = [[]];
    const range = page.createRange();
    const rects: DOMRect[] = [];
    /** Room that CSS leaves between words of one line, which a file can only write as a space of that width. */
    const gap = (width: number) => {
      const line = lines[lines.length - 1];
      const last = line[line.length - 1];
      if (!last || width <= 2) return;
      // A smaller space for less room: files do not take a negative spacing that large.
      const size = Math.min(last.size, width / SPACE_EMS);
      line.push({ ...last, text: ' ', size, spacing: width - size * SPACE_EMS });
    };
    const read = (node: Node) => {
      if (node.nodeName === 'BR') {
        lines.push([]);
        return;
      }
      if (node.nodeType === 1) {
        const element = node as Element;
        if (element !== box && (!inline(element) || element.closest('svg') || element.tagName === 'IMG')) {
          // A box in the middle of the words ends their line.
          if (lines[lines.length - 1].length && BLOCK_END.test(element.tagName)) lines.push([]);
          return;
        }
        const own = element === box ? null : view.getComputedStyle(element);
        if (own) gap(number(own.marginLeft) + number(own.paddingLeft) + number(own.borderLeftWidth));
        Array.from(node.childNodes).forEach(read);
        if (own) gap(number(own.marginRight) + number(own.paddingRight) + number(own.borderRightWidth));
        return;
      }
      if (node.nodeType !== 3) return;
      const look = view.getComputedStyle(node.parentElement);
      if (look.visibility === 'hidden') return;
      const keeps = /^(pre|break-spaces)/.test(look.whiteSpace);
      const { data } = node as Text;
      if (!keeps && !data.trim() && !lines[lines.length - 1].length) return;
      range.selectNodeContents(node);
      rects.push(...Array.from(range.getClientRects()).filter(rect => rect.width));
      const cased = { uppercase: (text: string) => text.toUpperCase(), lowercase: (text: string) => text.toLowerCase() }[
        look.textTransform
      ];
      const run = {
        ...paint(look.color, opacity),
        size: number(look.fontSize),
        bold: Number(look.fontWeight) >= 600,
        italic: look.fontStyle === 'italic',
        underline: look.textDecorationLine.includes('underline'),
        strike: look.textDecorationLine.includes('line-through'),
        font: (look.fontFamily.split(',')[0] ?? '').replace(/["']/g, '').trim(),
        spacing: number(look.letterSpacing),
      };
      (keeps ? data.split('\n') : [data.replace(/\s+/g, ' ')]).forEach((text, index) => {
        if (index) lines.push([]);
        const line = lines[lines.length - 1];
        const shown = !line.length && !keeps ? text.replace(/^ /, '') : text;
        if (shown) line.push({ ...run, text: cased ? cased(shown) : shown });
      });
    };
    read(box);
    while (lines.length > 1 && !lines[lines.length - 1].length) lines.pop();
    if (!rects.length || !lines.some(line => line.some(run => run.text.trim()))) return null;
    const left = Math.min(...rects.map(rect => rect.left));
    const top = Math.min(...rects.map(rect => rect.top));
    const look = view.getComputedStyle(box);
    const size = Math.max(...lines.flat().map(run => run.size));
    // Letters of two sizes on one line start at different heights, but share more than half of it.
    const rows: { top: number; bottom: number }[] = [];
    for (const rect of rects.sort((one, other) => one.top - other.top)) {
      const row = rows.find(({ top: from, bottom }) => {
        const shared = Math.min(bottom, rect.bottom) - Math.max(from, rect.top);
        return shared > Math.min(bottom - from, rect.height) / 2;
      });
      if (!row) rows.push({ top: rect.top, bottom: rect.bottom });
    }
    return {
      words: {
        lines,
        align: /right|end/.test(look.textAlign) ? 'right' : /center/.test(look.textAlign) ? 'center' : 'left',
        lineHeight: number(look.lineHeight) || size * 1.2,
      },
      around: {
        x: left,
        y: top,
        width: Math.max(...rects.map(rect => rect.right)) - left,
        height: Math.max(...rects.map(rect => rect.bottom)) - top,
      },
      rows: rows.length,
    };
  };

  const table = (element: HTMLTableElement, opacity: number): Item | null => {
    const rows = Array.from(element.rows);
    const count = rows[0]?.cells.length;
    const plain =
      count &&
      rows.every(row => row.cells.length === count) &&
      !element.caption &&
      Array.from(element.querySelectorAll('td, th')).every(
        cell =>
          (cell as HTMLTableCellElement).colSpan === 1 &&
          (cell as HTMLTableCellElement).rowSpan === 1 &&
          Array.from(cell.querySelectorAll('*')).every(inner => inner.tagName === 'BR' || inline(inner)) &&
          !cell.querySelector('img, svg'),
      );
    if (!plain) return null;
    const cells = (row: HTMLTableRowElement) => Array.from(row.cells);
    const at = boxOf(element);
    const first = boxOf(rows[0].cells[0]);
    return {
      kind: 'table',
      at: { ...at, x: first.x, y: first.y },
      turn: 0,
      columns: cells(rows[0]).map(cell => boxOf(cell).width),
      rows: rows.map(row => ({
        height: boxOf(row).height,
        cells: cells(row).map(cell => {
          const look = view.getComputedStyle(cell);
          const behind = [cell, row, row.parentElement, element]
            .map(item => fillOf(view.getComputedStyle(item), opacity))
            .find(Boolean);
          const own = edgesOf(look, opacity);
          const line = edgesOf(view.getComputedStyle(row), opacity);
          return {
            words: wordsOf(cell, opacity)?.words ?? { lines: [[]], align: 'left', lineHeight: number(look.lineHeight) },
            fill: behind ?? null,
            edges: own.map((edge, side) => edge ?? (side % 2 ? null : line[side])),
            padding: ['Top', 'Right', 'Bottom', 'Left'].map(side => number(look[`padding${side}`])),
            middle: look.verticalAlign !== 'top',
          } as Cell;
        }),
      })),
    };
  };

  /** `turned`: inside something that stands at an angle. */
  const walk = async (element: HTMLElement, above: number, turned = false): Promise<void> => {
    const look = view.getComputedStyle(element);
    if (look.display === 'none' || element.tagName === 'ASIDE' || element.tagName === 'STYLE') return;
    const opacity = above * Number(look.opacity || 1);
    const hidden = look.visibility === 'hidden';

    // Something turned is measured straight, and turned again in the file.
    const [, a, b] = /^matrix\(([^,]+), ([^,]+)/.exec(look.transform) ?? [];
    const degrees =
      (a ? (Math.atan2(Number(b), Number(a)) * 180) / Math.PI : 0) +
      (/^-?[\d.]+deg$/.test(look.rotate) ? number(look.rotate) : 0);
    if (element !== section && Math.abs(degrees) > 0.1) {
      const seen = boxOf(element);
      const style = element.getAttribute('style');
      // Over the rules of the deck too, or it would be turned again and again.
      element.style.setProperty('transform', 'none', 'important');
      element.style.setProperty('rotate', 'none', 'important');
      const straight = boxOf(element);
      const from = items.length;
      await walk(element, above, true);
      if (style === null) element.removeAttribute('style');
      else element.setAttribute('style', style);
      const center = { x: straight.x + straight.width / 2, y: straight.y + straight.height / 2 };
      const shift = { x: seen.x + seen.width / 2 - center.x, y: seen.y + seen.height / 2 - center.y };
      const angle = (degrees * Math.PI) / 180;
      for (const item of items.slice(from)) {
        const x = item.at.x + item.at.width / 2 - center.x;
        const y = item.at.y + item.at.height / 2 - center.y;
        item.at = {
          ...item.at,
          x: center.x + shift.x + x * Math.cos(angle) - y * Math.sin(angle) - item.at.width / 2,
          y: center.y + shift.y + x * Math.sin(angle) + y * Math.cos(angle) - item.at.height / 2,
        };
        item.turn += degrees;
      }
      return;
    }

    const at = boxOf(element);
    const seen = at.width > 0 && at.height > 0 && !hidden && opacity > 0;
    const radius = Math.min(
      /%$/.test(look.borderTopLeftRadius)
        ? (number(look.borderTopLeftRadius) / 100) * Math.min(at.width, at.height)
        : number(look.borderTopLeftRadius),
      Math.min(at.width, at.height) / 2,
    );
    if (element.tagName.toLowerCase() === 'svg') {
      if (seen)
        items.push({
          kind: 'image',
          at,
          turn: 0,
          url: await drawingUrl(element as unknown as SVGElement, at, opacity),
          alt: element.querySelector('title')?.textContent ?? element.getAttribute('aria-label') ?? '',
          radius: 0,
        });
      return;
    }
    if (element !== section && seen && !inline(element)) {
      // A table that is written as one paints its cells itself.
      const ownBox = element.tagName !== 'TABLE' || turned;
      const [first, ...rest] = edgesOf(look, opacity);
      const all = first && rest.every(edge => edge && edge.width === first.width && edge.paint.color === first.paint.color);
      const fill = fillOf(look, opacity);
      const shadowed = /^(rgba?\([^)]*\)|color\([^)]*\)) (-?[\d.]+)px (-?[\d.]+)px ([\d.]+)px/.exec(look.boxShadow);
      const shadow = shadowed && !/inset/.test(parts(look.boxShadow)[0]) ? paint(shadowed[1], opacity) : null;
      if (ownBox && (fill || all))
        items.push({
          kind: 'box',
          at,
          turn: 0,
          fill,
          line: all ? first : null,
          radius,
          shadow: shadow?.alpha
            ? { ...shadow, x: Number(shadowed[2]), y: Number(shadowed[3]), blur: Number(shadowed[4]) }
            : null,
        });
      const [, url] = /url\("(data:[^"]+)"\)/.exec(look.backgroundImage) ?? [];
      if (url)
        items.push({
          kind: 'image',
          at,
          turn: 0,
          url: await pictureUrl(url, at, look.backgroundSize === 'contain' ? 'contain' : 'cover', opacity),
          alt: '',
          radius,
        });
      if (!all && ownBox)
        [first, ...rest].forEach((edge, side) => {
          if (!edge) return;
          const lying = side % 2 === 0;
          items.push({
            kind: 'box',
            at: {
              x: at.x + (side === 1 ? at.width - edge.width : 0),
              y: at.y + (side === 2 ? at.height - edge.width : 0),
              width: lying ? at.width : edge.width,
              height: lying ? edge.width : at.height,
            },
            turn: 0,
            fill: edge.paint,
            line: null,
            radius: 0,
            shadow: null,
          });
        });
    }
    if (element.tagName === 'IMG') {
      const source = (element as HTMLImageElement).currentSrc || (element as HTMLImageElement).src;
      // A picture that is gone leaves its place empty, as on the slide.
      const url = seen && /^data:/.test(source) && (await pictureUrl(source, at, look.objectFit, opacity).catch(() => null));
      if (url) items.push({ kind: 'image', at, turn: 0, url, alt: element.getAttribute('alt') ?? '', radius });
      return;
    }
    // PowerPoint turns no table: at an angle it becomes boxes and words.
    const grid = element.tagName === 'TABLE' && !turned && table(element as HTMLTableElement, opacity);
    if (grid) {
      items.push(grid);
      return;
    }

    const said = !inline(element) && wordsOf(element, opacity);
    if (said) {
      const { words, around, rows } = said;
      const wraps = rows > words.lines.length;
      const title = !titled && /^H[12]$/.test(element.tagName);
      titled = titled || title;
      const listed = look.display === 'list-item' && look.listStyleType !== 'none';
      const place = listed && element.parentElement.tagName === 'OL' ? `${ordinalOf(element)}.` : '•';
      const inside = {
        x: at.x + number(look.paddingLeft) + number(look.borderLeftWidth),
        width:
          at.width -
          number(look.paddingLeft) -
          number(look.paddingRight) -
          number(look.borderLeftWidth) -
          number(look.borderRightWidth),
      };
      const box = wraps
        ? { ...around, x: Math.min(inside.x, around.x), width: Math.max(inside.width, around.width) }
        : around;
      items.push({ kind: 'words', at: box, turn: 0, words, wraps, bullet: listed ? place : null, title });
    }

    // Painted in the order of CSS: what has an order of its own, then what stands out of the flow.
    const level = (child: Element) => {
      const { zIndex, position } = view.getComputedStyle(child);
      const own = Number(zIndex);
      if (zIndex !== 'auto' && own) return own < 0 ? own : own + 1;
      return position === 'static' ? 0 : 0.5;
    };
    const children = Array.from(element.children) as HTMLElement[];
    const levels = new Map(children.map(child => [child, level(child)]));
    children.sort((one, other) => levels.get(one) - levels.get(other));
    for (const child of children) await walk(child, opacity, turned); // eslint-disable-line no-await-in-loop
  };

  await walk(section, 1);
  const look = view.getComputedStyle(section);
  const [, picture] = /url\("(data:[^"]+)"\)/.exec(look.backgroundImage) ?? [];
  if (picture) {
    const at = { x: 0, y: 0, ...SLIDE };
    items.unshift({ kind: 'image', at, turn: 0, url: await pictureUrl(picture, at, 'cover'), alt: '', radius: 0 });
  }
  return { background: fillOf(look, 1) ?? { color: 'FFFFFF', alpha: 1 }, items };
}
