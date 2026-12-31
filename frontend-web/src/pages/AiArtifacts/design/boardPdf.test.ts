import { zlibSync } from 'fflate';
import { afterEach, expect, it, vi } from 'vitest';
import { pageOf, PdfPage, pdfFile } from './boardPdf';

type Picture = { width: number; height: number; rgb: number[] };

/** A PNG as a canvas writes it, with a transparency channel or without. */
function png({ width, height, rgb }: Picture, alpha = false) {
  const chunk = (type: string, data: Uint8Array) => {
    const bytes = new Uint8Array(12 + data.length);
    new DataView(bytes.buffer).setUint32(0, data.length);
    bytes.set(new TextEncoder().encode(type), 4);
    bytes.set(data, 8);
    return bytes;
  };
  const head = new Uint8Array([0, 0, 0, 0, 0, 0, 0, 0, 8, alpha ? 6 : 2, 0, 0, 0]);
  new DataView(head.buffer).setUint32(0, width);
  new DataView(head.buffer).setUint32(4, height);
  const rows = Array.from({ length: height }, (_, row) => [0, ...rgb.slice(row * width * 3, (row + 1) * width * 3)]);
  const packed = zlibSync(new Uint8Array(rows.flat()));
  // A browser cuts a large picture into several pieces.
  const parts = [packed.slice(0, 5), packed.slice(5)].map(part => chunk('IDAT', part));
  const signature = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  return new Blob([signature, chunk('IHDR', head), ...parts, chunk('IEND', new Uint8Array())]);
}

/** Opens the file with a reader and tells what a person would see in it. */
async function read(pages: PdfPage[], title = '제목') {
  const { getDocument, OPS } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const data = new Uint8Array(await pdfFile(pages, title).arrayBuffer());
  const pdf = await getDocument({ data, isOffscreenCanvasSupported: false, stopAtErrors: true }).promise;
  const shown = [];
  for (let at = 1; at <= pdf.numPages; at += 1) {
    /* eslint-disable no-await-in-loop */
    const page = await pdf.getPage(at);
    const { fnArray, argsArray } = await page.getOperatorList();
    const name = argsArray[fnArray.indexOf(OPS.paintImageXObject)][0];
    const image = await new Promise<{ width: number; height: number; data: Uint8Array }>(resolve => {
      page.objs.get(name, resolve);
    });
    /* eslint-enable no-await-in-loop */
    const [, , right, top] = page.view;
    // The reader hands out either three or four numbers for a point.
    const step = image.data.length / (image.width * image.height);
    const rgb = Array.from(image.data).filter((_, index) => index % step < 3);
    shown.push({ size: [right, top], width: image.width, height: image.height, rgb });
  }
  const { info } = (await pdf.getMetadata()) as { info: { Title: string } };
  return { title: info.Title, shown };
}

const SMALL: Picture = { width: 2, height: 2, rgb: [255, 0, 0, 0, 255, 0, 0, 0, 255, 10, 20, 30] };
const WIDE: Picture = { width: 3, height: 1, rgb: [1, 2, 3, 4, 5, 6, 7, 8, 9] };

afterEach(() => vi.unstubAllGlobals());

it('has a page of its own size for each board, and the picture point for point', async () => {
  const pages = [
    await pageOf(png(SMALL), { width: 1080, height: 1350 }),
    await pageOf(png(WIDE), { width: 794, height: 1123 }),
  ];
  expect(await read(pages, '봄 (행사) 😀')).toEqual({
    title: '봄 (행사) 😀',
    shown: [
      { size: [810, 1012.5], ...SMALL },
      { size: [595.5, 842.25], ...WIDE },
    ],
  });
});

it('holds the same points when the browser writes its PNG with transparency', async () => {
  // Higher than one band of rows.
  const rgb = Array.from({ length: 2 * 600 * 3 }, (_, at) => (at * 7) % 251);
  const tall = { width: 2, height: 600, rgb };
  let top = 0;
  vi.stubGlobal('createImageBitmap', async () => ({ close: () => undefined }));
  const context = {
    fillRect: () => undefined,
    drawImage: (_: unknown, _left: number, down: number) => {
      top = -down;
    },
    getImageData: (_x: number, _y: number, width: number, count: number) => ({
      data: Uint8ClampedArray.from({ length: width * count * 4 }, (_, at) =>
        at % 4 === 3 ? 255 : rgb[top * width * 3 + Math.floor(at / 4) * 3 + (at % 4)],
      ),
    }),
  };
  const spy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as never);
  const page = await pageOf(png(tall, true), { width: 2, height: 600 });
  spy.mockRestore();
  expect((await read([page])).shown).toEqual([{ size: [1.5, 450], ...tall }]);
});

it('tells where each of its parts begins, for readers that do not repair a file', async () => {
  const page = await pageOf(png(SMALL), { width: 1080, height: 1350 });
  const text = new TextDecoder('latin1').decode(await pdfFile([page, page], '제목').arrayBuffer());
  const table = Number(/startxref\n(\d+)\n%%EOF\n$/.exec(text)[1]);
  expect(text.slice(table, table + 5)).toBe('xref\n');
  const places = Array.from(text.slice(table).matchAll(/(\d{10}) 00000 n /g), ([, place]) => Number(place));
  expect(places).toHaveLength(9);
  places.forEach((place, at) => expect(text.slice(place).startsWith(`${at + 1} 0 obj\n`)).toBe(true));
});
