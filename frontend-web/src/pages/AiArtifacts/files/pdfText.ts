import { getDocument, PDFWorker } from 'pdfjs-dist/legacy/build/pdf.mjs';
import PdfWorker from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?worker';
import { READER_NOT_LOADED, ReadText, TOO_MUCH_TEXT } from './tableText';

/** A file of a few kilobytes can ask for more steps than any computer finishes. */
const LONGEST_READ_MS = 30_000;

/** What stands for the letters of Korean, Chinese and Japanese fonts that a PDF names but does not carry. */
const CHARACTER_MAPS = import.meta.glob<string>('/node_modules/pdfjs-dist/cmaps/*.bcmap', {
  query: '?url',
  import: 'default',
});

/** pdf.js asks for a map by its name. The build gives each one an address of its own. */
async function characterMap(filename: string): Promise<Uint8Array> {
  const address = CHARACTER_MAPS[`/node_modules/pdfjs-dist/cmaps/${filename}`];
  if (!address) throw new Error(`No such character map: ${filename}`);
  const response = await fetch(await address());
  // The web server answers with the page of the app when a file is gone.
  if (!response.ok || response.headers.get('content-type')?.includes('html')) throw new Error(`Not loaded: ${filename}`);
  return new Uint8Array(await response.arrayBuffer());
}

/** A run of letters where the page puts it. `transform` ends in its x and y, with y growing upwards. */
type Piece = { str: string; transform: number[]; width: number; height: number };

/** The lines of a page in the order it was written, with a tab where a table or a wide gap parts them. */
export function linesOf(pieces: Piece[]): string {
  let text = '';
  let last: { end: number; y: number; size: number } | null = null;
  for (const { str, transform, width, height } of pieces) {
    // Chrome writes a space as a control character.
    // eslint-disable-next-line no-control-regex
    const words = str.replace(/[\u0000-\u001f\u007f\u00a0]/g, ' ');
    // A gap shows in the positions, and a piece of blanks does not tell how wide it is meant.
    if (!words.trim()) continue;
    const [x, y] = transform.slice(4);
    const size = height || Math.abs(transform[3]) || 1;
    if (last) {
      const gap: number = x - last.end;
      const sameLine: boolean = Math.abs(y - last.y) < Math.max(size, last.size) / 2 && gap > -size;
      if (!sameLine) text += last.y - y > size * 2.5 ? '\n\n' : '\n';
      else if (gap > size) text += '\t';
      else if (gap > size * 0.15) text += ' ';
    }
    text += words;
    last = { end: x + width, y, size };
  }
  return text.replace(/ +(?=\n|\t|$)/g, '').trim();
}

/**
 * Letters that a font does not name come out as private or replacement characters. One that starts a line
 * is a bullet. Any other leaves a mark, and a page of little else has nothing to read.
 */
export function legible(text: string): string {
  const unnamed = text.match(/[\ue000-\uf8ff\ufffd]/g)?.length ?? 0;
  if (unnamed * 2 > text.replace(/\s/g, '').length) return '';
  return text.replace(/^[\ue000-\uf8ff\ufffd][ \t]+/gm, '').replace(/[\ue000-\uf8ff\ufffd]+/g, '[?]');
}

/** What pdf.js tells about a field of a form or a note typed on the page. */
type Annotation = {
  subtype?: string;
  rect: number[];
  annotationFlags?: number;
  hidden?: boolean;
  password?: boolean;
  checkBox?: boolean;
  radioButton?: boolean;
  fieldName?: string;
  fieldType?: string;
  alternativeText?: string;
  fieldValue?: unknown;
  defaultFieldValue?: unknown;
  exportValue?: string;
  buttonValue?: string;
  options?: { exportValue: string; displayValue: string }[];
  contentsObj?: { str: string };
};

const HIDDEN_OR_NOT_VIEWED = 0x02 | 0x20;

const isSet = (value: unknown) => typeof value === 'string' && value !== '' && value !== 'Off';

/** Some programs give a tick one name and its picture another. pdf.js then takes the box for an empty one. */
function tickOf(field: Annotation, fields: Annotation[]): string {
  if (field.checkBox) {
    if (isSet(field.fieldValue)) return field.fieldValue === field.exportValue ? '[x]' : '[?]';
    return isSet(field.defaultFieldValue) ? '[?]' : '[ ]';
  }
  if (!isSet(field.fieldValue)) return isSet(field.defaultFieldValue) ? '[?]' : '[ ]';
  if (field.fieldValue === field.buttonValue) return '[x]';
  const chosen = fields.some(other => other.fieldName === field.fieldName && other.buttonValue === field.fieldValue);
  return chosen ? '[ ]' : '[?]';
}

const isTick = (field: Annotation) => field.subtype === 'Widget' && (field.checkBox || field.radioButton);

const isShown = (field: Annotation) =>
  !field.hidden && !field.password && !((field.annotationFlags ?? 0) & HIDDEN_OR_NOT_VIEWED);

/** What stands in a line to fill in, a choice or a note. Null for what is none of them. */
function wordsOf(field: Annotation): string | null {
  if (field.subtype === 'FreeText') return field.contentsObj?.str.trim() || null;
  if (field.subtype !== 'Widget' || !['Tx', 'Ch'].includes(field.fieldType ?? '')) return null;
  const words = [field.fieldValue]
    .flat()
    .filter((value): value is string => typeof value === 'string')
    .map(value => field.options?.find(option => option.exportValue === value)?.displayValue ?? value)
    .join(', ');
  return words.trim() || '[empty]';
}

const xOf = (piece: Piece) => piece.transform[4];
const yOf = (piece: Piece) => piece.transform[5];
const pieceAt = (str: string, x: number, y: number, width: number, height: number): Piece => ({
  str,
  transform: [1, 0, 0, 1, x, y],
  width,
  height,
});

/** The box and the words of its choice: the nearest on its line, after it if there are any. */
function withTicks(pieces: Piece[], fields: Annotation[]): Piece[] {
  const all = [...pieces];
  fields.filter(isTick).forEach(field => {
    const [left, bottom, right, top] = field.rect;
    const beside = all.filter(piece => piece.str.trim() && yOf(piece) >= bottom - 3 && yOf(piece) <= top);
    const before = beside.filter(piece => xOf(piece) < left).sort((a, b) => xOf(b) - xOf(a))[0];
    const after = beside.filter(piece => xOf(piece) >= left).sort((a, b) => xOf(a) - xOf(b))[0];
    const next = after ?? before;
    const tick = pieceAt(tickOf(field, fields), left, next ? yOf(next) : bottom, right - left, next?.height || 10);
    if (next) all.splice(all.indexOf(next) + (next === before ? 1 : 0), 0, tick);
    else all.push(tick);
  });
  return all;
}

const bare = (text: string) => text.replace(/[\s_.:：·…,;()*'"’“”-]/g, '').toLowerCase();

/** Whether a piece holds words. A line drawn with underscores and a row of dots do not. */
const isName = ({ str }: Piece) => str.replace(/[\s_.:·…-]/g, '') !== '';

const isIn = (piece: Piece, [left, bottom, right, top]: number[]) =>
  yOf(piece) >= bottom - 3 && yOf(piece) <= top && xOf(piece) < right && xOf(piece) + piece.width > left + 2;

/** The words that end right before a place, or lead up to it with dots. */
function nameBefore(pieces: Piece[], [left, bottom, , top]: number[]): Piece | undefined {
  const line = pieces
    .filter(
      piece => piece.str.trim() && yOf(piece) >= bottom - 3 && yOf(piece) <= top && xOf(piece) + piece.width <= left + 2,
    )
    .sort((a, b) => xOf(b) - xOf(a));
  let edge = left;
  for (const piece of line) {
    if (edge - xOf(piece) - piece.width > 2 * (piece.height || 10)) return undefined;
    if (isName(piece)) return piece;
    edge = xOf(piece);
  }
  return undefined;
}

/** The nearest words over (1) or under (-1) a place with no other line to fill in between, and how far they are. */
function namesBeyond(way: 1 | -1, names: Piece[], [left, bottom, right, top]: number[], others: number[][]) {
  const gapOf = (piece: Piece) => (way > 0 ? yOf(piece) - top : bottom - yOf(piece) - piece.height);
  const inReach = names.filter(
    piece =>
      (way > 0 ? yOf(piece) > top : yOf(piece) < bottom - 3) &&
      gapOf(piece) <= 3 * (piece.height || 10) &&
      xOf(piece) < right &&
      xOf(piece) + piece.width > left &&
      !others.some(
        ([l, b, r, t]) =>
          l < right && r > left && (way > 0 ? b >= top - 2 && b < yOf(piece) : t <= bottom + 2 && t > yOf(piece)),
      ),
  );
  const gap = Math.min(...inReach.map(gapOf));
  return { gap: Math.max(gap, 1), found: inReach.filter(piece => gapOf(piece) - gap < 3) };
}

/**
 * The lines of a page with what was filled in. Forms print the name of a line before, over, under or inside
 * it, and a value next to the wrong name looks as true as any other. So it stands next to a name only when
 * no other could be meant. The rest is listed after the page with every name that could be.
 */
export function pageText(pieces: Piece[], annotations: Annotation[]): string {
  const shown = annotations.filter(isShown);
  const lines = shown.filter(field => !isTick(field) && wordsOf(field) !== null);
  // Text that runs up the margin names nothing.
  const upright = pieces.filter(({ transform }) => Math.abs(transform[1]) < 0.01);
  const names = upright.filter(isName);
  const quote = (found: Piece[] | string) => {
    const name = (typeof found === 'string' ? found : linesOf(found)).replace(/\s+/g, ' ').trim();
    return `"${name.length > 120 ? `${name.slice(0, 120)}…` : name}"`;
  };

  const free = names.filter(piece => !lines.some(({ rect }) => isIn(piece, rect)));
  const all = withTicks(pieces, shown);
  const listed: string[] = [];
  lines.forEach(field => {
    const words = (wordsOf(field) ?? '').replace(/\s+/g, ' ');
    const { rect } = field;
    const others = lines.filter(other => other !== field).map(other => other.rect);
    const described = field.alternativeText?.trim();
    const inside = names.filter(piece => isIn(piece, rect));
    if (inside.length) {
      listed.push(`${described ? `described as ${quote(described)} and ` : ''}in ${quote(inside)}: ${words}`);
      return;
    }
    const beside = nameBefore(upright, rect);
    const before = beside && !others.some(other => isIn(beside, other)) ? beside : undefined;
    const over = namesBeyond(1, free, rect, others);
    const under = namesBeyond(-1, free, rect, others);
    // In the last row of a grid the words below belong to what comes next.
    const stacked = others.some(([l, b, r]) => l < rect[2] && r > rect[0] && b >= rect[3] - 2 && b - rect[3] < 10);
    const isCaption = under.gap <= 2 * over.gap && (before || over.found.length > 0 || !(stacked || described));
    const places = [
      ...(described ? [`described as ${quote(described)}`] : []),
      ...(before ? [`next to ${quote([before])}`] : []),
      ...(over.found.length ? [`under ${quote(over.found)}`] : []),
      ...(under.found.length && isCaption ? [`above ${quote(under.found)}`] : []),
    ];
    // What the form says about the line can contradict the name printed before it, as Subtotal does Total.
    const agrees = !described || (before && bare(described) !== '' && bare(described) === bare(before.str));
    if (before && agrees && (places.length === (described ? 2 : 1) || /[:：]\s*$/.test(before.str))) {
      const x = Math.max(rect[0], xOf(before) + before.width);
      all.splice(all.indexOf(before) + 1, 0, pieceAt(words, x, yOf(before), rect[2] - rect[0], before.height));
    } else if (places.length) listed.push(`${places.join(' and ')}: ${words}`);
    else if (words !== '[empty]') listed.push(`at an unknown place: ${words}`);
  });
  const text = linesOf(all);
  return listed.length ? `${text}\n\n[filled in on this page]\n${listed.map(line => `- ${line}`).join('\n')}`.trim() : text;
}

async function readPages(bytes: Uint8Array, limit: number, port: Worker): Promise<ReadText> {
  // pdf.js goes on without a map and leaves the letters out.
  let mapsMissing = false;
  class CharacterMaps {
    fetch = ({ filename }: { filename: string }) =>
      characterMap(filename).catch(cause => {
        // It asks for fonts to draw with here as well, which reading does without.
        mapsMissing = mapsMissing || filename.endsWith('.bcmap');
        throw cause;
      });
  }
  const file = await getDocument({
    data: bytes,
    worker: PDFWorker.create({ port }),
    BinaryDataFactory: CharacterMaps,
    cMapUrl: 'by name/',
    useWorkerFetch: false,
    verbosity: 0,
  }).promise;
  const pages: string[] = [];
  let size = 0;
  let read = 0;
  // The first of the pages without words that were just read, which are named together.
  let blankFrom = 0;
  for (let page = 1; page <= file.numPages && size <= limit; page += 1) {
    // One page after another: reading stops as soon as there is enough.
    // eslint-disable-next-line no-await-in-loop
    const sheet = await file.getPage(page);
    // eslint-disable-next-line no-await-in-loop
    const [{ items }, fields] = await Promise.all([sheet.getTextContent(), sheet.getAnnotations()]);
    if (mapsMissing) throw READER_NOT_LOADED;
    const pieces = items.filter((item): item is Extract<typeof item, Piece> => 'str' in item);
    const text = legible(pageText(pieces, fields));
    if (text) {
      pages.push(`## Page ${page}\n${text}`);
      size += pages[pages.length - 1].length + 2;
      blankFrom = 0;
    } else {
      if (blankFrom) pages.pop();
      else blankFrom = page;
      const which = blankFrom < page ? `Pages ${blankFrom}-${page}` : `Page ${page}`;
      pages.push(`## ${which}\n[nothing to read here; it may be a picture]`);
    }
    read = page;
  }
  if (blankFrom === 1) return { text: '', partial: false };
  const whole = pages.join('\n\n');
  if (whole.length <= limit && read === file.numPages) return { text: whole, partial: false };
  const note = `[only the beginning is given; the file has ${file.numPages} pages]\n`;
  return { text: note + whole.slice(0, limit - note.length).replace(/[\ud800-\udbff]$/, ''), partial: true };
}

/** A browser can refuse to start a worker at all. */
function startReader(): Worker {
  try {
    return new PdfWorker();
  } catch {
    throw READER_NOT_LOADED;
  }
}

/** The words of a PDF page by page, as many as fit. A page that is a picture has none, and is named as such. */
export async function pdfText(bytes: Uint8Array, limit: number): Promise<ReadText> {
  const port = startReader();
  let timer: ReturnType<typeof setTimeout> | undefined;
  // A reader that does not load, breaks down or is kept busy never answers.
  const givenUp = new Promise<never>((_, reject) => {
    port.onerror = () => reject(READER_NOT_LOADED);
    timer = setTimeout(() => reject(TOO_MUCH_TEXT), LONGEST_READ_MS);
  });
  try {
    return await Promise.race([readPages(bytes, limit, port), givenUp]);
  } finally {
    clearTimeout(timer);
    port.terminate();
  }
}
