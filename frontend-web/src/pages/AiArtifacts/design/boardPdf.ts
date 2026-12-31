import { strToU8, Zlib } from 'fflate';
import type { BoardSize } from './boards';

/** One board as one picture. `idat`: its rows, filtered and packed as in a PNG, which a PDF reads as they are. */
export type PdfPage = BoardSize & { image: { width: number; height: number; idat: Uint8Array } };

const PX_TO_PT = 0.75;
const BAND_ROWS = 256;

const joined = (parts: Uint8Array[]) => {
  const all = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  let at = 0;
  parts.forEach(part => {
    all.set(part, at);
    at += part.length;
  });
  return all;
};

/** The size and the rows of a PNG, or no rows when they are not plain 8-bit RGB. */
function readPng(file: Uint8Array) {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const rows: Uint8Array[] = [];
  let isPlain = false;
  for (let at = 8; at + 8 <= file.length; at += 12 + view.getUint32(at)) {
    const type = String.fromCharCode(...Array.from(file.subarray(at + 4, at + 8)));
    // Bits, kind of colour, packing, filter, interlace.
    if (type === 'IHDR') isPlain = file.subarray(at + 16, at + 21).join() === '8,2,0,0,0';
    if (type === 'IDAT') rows.push(file.subarray(at + 8, at + 8 + view.getUint32(at)));
  }
  return { width: view.getUint32(16), height: view.getUint32(20), idat: isPlain ? joined(rows) : null };
}

/** The same rows from the pixels, each written as what it differs from the one above. */
async function packed(png: Blob, width: number, height: number) {
  const picture = await createImageBitmap(png);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = Math.min(BAND_ROWS, height);
  const context = canvas.getContext('2d', { willReadFrequently: true });
  const parts: Uint8Array[] = [];
  const pack = new Zlib({ level: 6 }, part => parts.push(part));
  const size = width * 3;
  let above = new Uint8Array(size);
  for (let top = 0; top < height; top += BAND_ROWS) {
    const count = Math.min(BAND_ROWS, height - top);
    context.fillStyle = '#fff';
    context.fillRect(0, 0, width, count);
    context.drawImage(picture, 0, -top);
    const { data } = context.getImageData(0, 0, width, count);
    const rows = new Uint8Array(count * (size + 1));
    for (let row = 0; row < count; row += 1) {
      const line = new Uint8Array(size);
      for (let from = row * width * 4, to = 0; to < size; from += 4, to += 3) {
        line[to] = data[from];
        line[to + 1] = data[from + 1];
        line[to + 2] = data[from + 2];
      }
      const start = row * (size + 1);
      rows[start] = 2;
      for (let at = 0; at < size; at += 1) rows[start + 1 + at] = line[at] - above[at];
      above = line;
    }
    pack.push(rows, top + count >= height);
  }
  picture.close();
  return joined(parts);
}

export async function pageOf(png: Blob, { width, height }: BoardSize): Promise<PdfPage> {
  const image = readPng(new Uint8Array(await png.arrayBuffer()));
  const idat = image.idat ?? (await packed(png, image.width, image.height));
  return { width, height, image: { width: image.width, height: image.height, idat } };
}

/** Text outside of a page, in the one encoding that holds every letter. */
const pdfText = (text: string) =>
  `<FEFF${Array.from({ length: text.length }, (_, at) => text.charCodeAt(at).toString(16).padStart(4, '0')).join('')}>`;

/** A page for each board, in its size. The words are a part of the picture. */
export function pdfFile(pages: PdfPage[], title: string): Blob {
  const parts: Uint8Array[] = [];
  const places: number[] = [];
  let length = 0;
  const add = (part: string | Uint8Array) => {
    const bytes = typeof part === 'string' ? strToU8(part) : part;
    parts.push(bytes);
    length += bytes.length;
  };
  const object = (content: string, stream?: Uint8Array) => {
    places.push(length);
    add(`${places.length} 0 obj\n`);
    if (stream) {
      add(`<<${content}/Length ${stream.length}>>\nstream\n`);
      add(stream);
      add('\nendstream');
    } else add(`<<${content}>>`);
    add('\nendobj\n');
  };
  const pageAt = (index: number) => 4 + index * 3;

  // The bytes above 127 tell programs that it is no plain text.
  add('%PDF-1.4\n%\u00e2\u00e3\n');
  object('/Type/Catalog/Pages 2 0 R/ViewerPreferences<</DisplayDocTitle true>>');
  object(`/Type/Pages/Count ${pages.length}/Kids[${pages.map((_, index) => `${pageAt(index)} 0 R`).join(' ')}]`);
  object(`/Title${pdfText(title)}`);
  pages.forEach(({ width, height, image }, index) => {
    const [across, down] = [width * PX_TO_PT, height * PX_TO_PT];
    const at = pageAt(index);
    object(
      `/Type/Page/Parent 2 0 R/MediaBox[0 0 ${across} ${down}]/Contents ${at + 1} 0 R/Resources<</XObject<</Board ${
        at + 2
      } 0 R>>>>`,
    );
    object('', strToU8(`q ${across} 0 0 ${down} 0 0 cm /Board Do Q`));
    object(
      `/Type/XObject/Subtype/Image/Width ${image.width}/Height ${image.height}/ColorSpace/DeviceRGB/BitsPerComponent 8/Filter/FlateDecode/DecodeParms<</Predictor 15/Colors 3/BitsPerComponent 8/Columns ${image.width}>>`,
      image.idat,
    );
  });
  const table = length;
  add(`xref\n0 ${places.length + 1}\n0000000000 65535 f \n`);
  add(places.map(place => `${String(place).padStart(10, '0')} 00000 n \n`).join(''));
  add(`trailer\n<</Size ${places.length + 1}/Root 1 0 R/Info 3 0 R>>\nstartxref\n${table}\n%%EOF\n`);
  return new Blob(parts as BlobPart[], { type: 'application/pdf' });
}
