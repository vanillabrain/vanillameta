import { getDocument, PDFWorker } from 'pdfjs-dist/legacy/build/pdf.mjs';
import PdfWorker from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?worker';
import type { ReadText } from './tableText';

/** What stands for the letters of Korean, Chinese and Japanese fonts that a PDF names but does not carry. */
const CHARACTER_MAPS = import.meta.glob<string>('/node_modules/pdfjs-dist/cmaps/*.bcmap', {
  query: '?url',
  import: 'default',
});

/** pdf.js asks for a map by its name. The build gives each one an address of its own. */
class CharacterMaps {
  async fetch({ filename }: { filename: string }): Promise<Uint8Array> {
    const address = CHARACTER_MAPS[`/node_modules/pdfjs-dist/cmaps/${filename}`];
    if (!address) throw new Error(`No such character map: ${filename}`);
    const response = await fetch(await address());
    if (!response.ok) throw new Error(`Character map did not load: ${filename}`);
    return new Uint8Array(await response.arrayBuffer());
  }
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

/** Letters that a font does not name come out as private or replacement characters, which say nothing. */
export function legible(text: string): string {
  const read = text.replace(/[\ue000-\uf8ff\ufffd]/g, '');
  return (text.length - read.length) * 2 > text.replace(/\s/g, '').length ? '' : read;
}

async function readPages(bytes: Uint8Array, limit: number, port: Worker): Promise<ReadText> {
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
    const { items } = await (await file.getPage(page)).getTextContent();
    const text = legible(linesOf(items.filter((item): item is Extract<typeof item, Piece> => 'str' in item)));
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
  // A reader that does not load, or breaks down, never answers.
  const broken = new Promise<never>((_, reject) => {
    port.onerror = () => reject(new Error('The PDF reader stopped'));
  });
  try {
    return await Promise.race([readPages(bytes, limit, port), broken]);
  } finally {
    port.terminate();
  }
}
