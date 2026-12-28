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

function wordsOf(field: Annotation, fields: Annotation[]): string {
  if (field.hidden || field.password || (field.annotationFlags ?? 0) & HIDDEN_OR_NOT_VIEWED) return '';
  if (field.subtype === 'FreeText') return field.contentsObj?.str ?? '';
  if (field.subtype !== 'Widget') return '';
  if (field.checkBox || field.radioButton) return tickOf(field, fields);
  return [field.fieldValue]
    .flat()
    .filter((value): value is string => typeof value === 'string')
    .map(value => field.options?.find(option => option.exportValue === value)?.displayValue ?? value)
    .join(', ');
}

/** The pieces of a page with what was filled in: next to the words beside it, or else at the end. */
export function withFields(pieces: Piece[], fields: Annotation[]): Piece[] {
  const all = [...pieces];
  fields.forEach(field => {
    const words = wordsOf(field, fields);
    if (!words.trim()) return;
    const [left, bottom, right, top] = field.rect;
    const beside = all.filter(({ str, transform }) => str.trim() && transform[5] >= bottom - 3 && transform[5] <= top);
    const before = beside.filter(piece => piece.transform[4] < left).sort((a, b) => b.transform[4] - a.transform[4])[0];
    const after = beside.filter(piece => piece.transform[4] >= left).sort((a, b) => a.transform[4] - b.transform[4])[0];
    // The name of a box to tick comes after it, that of a line to fill in comes before it.
    const isBox = field.checkBox || field.radioButton;
    const next = isBox ? after ?? before : before ?? after;
    const y = next ? next.transform[5] : bottom;
    const piece = { str: words, transform: [1, 0, 0, 1, left, y], width: right - left, height: next?.height || 10 };
    if (next) all.splice(all.indexOf(next) + (next === before ? 1 : 0), 0, piece);
    else all.push(piece);
  });
  return all;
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
  let found = false;
  for (let page = 1; page <= file.numPages && size <= limit; page += 1) {
    // One page after another: reading stops as soon as there is enough.
    // eslint-disable-next-line no-await-in-loop
    const sheet = await file.getPage(page);
    // eslint-disable-next-line no-await-in-loop
    const [{ items }, fields] = await Promise.all([sheet.getTextContent(), sheet.getAnnotations()]);
    if (mapsMissing) throw READER_NOT_LOADED;
    const pieces = items.filter((item): item is Extract<typeof item, Piece> => 'str' in item);
    const text = legible(linesOf(withFields(pieces, fields)));
    found = found || text !== '';
    pages.push(`## Page ${page}\n${text || '[nothing to read on this page; it may be a picture]'}`);
    size += pages[pages.length - 1].length + 2;
  }
  if (!found) return { text: '', partial: false };
  const whole = pages.join('\n\n');
  if (whole.length <= limit && pages.length === file.numPages) return { text: whole, partial: false };
  const note = `[only the beginning is given; the file has ${file.numPages} pages]\n`;
  return { text: note + whole.slice(0, limit - note.length).replace(/[\ud800-\udbff]$/, ''), partial: true };
}

/** The words of a PDF page by page, as many as fit. A page that is a picture has none, and is named as such. */
export async function pdfText(bytes: Uint8Array, limit: number): Promise<ReadText> {
  const port = new PdfWorker();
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
