import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { legible, linesOf, pdfText } from './pdfText';

const { terminated, reader } = vi.hoisted(() => ({ terminated: vi.fn(), reader: { loads: true } }));

// The same reader as in a browser, at the other end of a channel instead of in a worker.
vi.mock('pdfjs-dist/legacy/build/pdf.worker.min.mjs?worker', async () => {
  const { WorkerMessageHandler } = await import('pdfjs-dist/legacy/build/pdf.worker.min.mjs' as string);
  return {
    default: function InChannel() {
      const { port1, port2 } = new MessageChannel();
      if (reader.loads) WorkerMessageHandler.initializeFromPort(port2);
      else setTimeout(() => (port1 as unknown as Worker).onerror?.(new ErrorEvent('error')));
      port1.start();
      return Object.assign(port1, {
        terminate: () => {
          terminated();
          port1.close();
        },
      });
    },
  };
});

const HELVETICA = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';
/** A Korean font that the file names but does not carry, as older Korean programs write it. */
const KOREAN =
  '<< /Type /Font /Subtype /Type0 /BaseFont /Batang /Encoding /KSCms-UHC-H /DescendantFonts [<< /Type /Font /Subtype /CIDFontType0 /BaseFont /Batang /CIDSystemInfo << /Registry (Adobe) /Ordering (Korea1) /Supplement 1 >> /FontDescriptor << /Type /FontDescriptor /FontName /Batang /Flags 4 /FontBBox [0 0 1000 1000] /ItalicAngle 0 /Ascent 800 /Descent -200 /CapHeight 700 /StemV 80 >> >>] >>';

/** A PDF with these drawings as its pages. */
function pdf(pages: string[], font = HELVETICA): Uint8Array {
  const kids = pages.map((_, at) => `${4 + at * 2} 0 R`).join(' ');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`,
    font,
    ...pages.flatMap((page, at) => [
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Contents ${
        5 + at * 2
      } 0 R /Resources << /Font << /F 3 0 R >> >> >>`,
      `<< /Length ${page.length} >>\nstream\n${page}\nendstream`,
    ]),
  ];
  let file = '%PDF-1.4\n';
  const starts = objects.map((object, at) => {
    const start = file.length;
    file += `${at + 1} 0 obj\n${object}\nendobj\n`;
    return `${String(start).padStart(10, '0')} 00000 n \n`;
  });
  const table = file.length;
  file += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${starts.join('')}`;
  file += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${table}\n%%EOF`;
  return Uint8Array.from(file, letter => letter.charCodeAt(0));
}

const write = (x: number, y: number, text: string) => `BT /F 10 Tf ${x} ${y} Td ${text} Tj ET`;

describe('pdfText', () => {
  beforeEach(() => {
    terminated.mockClear();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (address: string) => new Response(readFileSync(join(process.cwd(), address.replace(/\?.*$/, ''))))),
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  it('reads page after page and keeps the cells of a table apart', async () => {
    const pages = [
      [write(50, 700, '(Report)'), write(50, 600, '(Seoul)'), write(200, 600, '(1,200)')].join('\n'),
      write(50, 700, '(The end)'),
    ];
    expect(await pdfText(pdf(pages), 20_000)).toEqual({
      text: '## Page 1\nReport\n\nSeoul\t1,200\n\n## Page 2\nThe end',
      partial: false,
    });
    expect(terminated).toHaveBeenCalledTimes(1);
  });

  it('reads Korean written with a font that the file does not carry', async () => {
    // 매출 in the encoding of Korean Windows
    const { text } = await pdfText(pdf([write(50, 700, '<B8C5C3E2>')], KOREAN), 20_000);
    expect(text).toBe('## Page 1\n매출');
  });

  it('finds nothing in a file of pictures, and names a page without words among others', async () => {
    expect(await pdfText(pdf(['0 0 100 100 re f']), 20_000)).toEqual({ text: '', partial: false });
    const { text } = await pdfText(pdf([write(50, 700, '(Words)'), '0 0 100 100 re f']), 20_000);
    expect(text).toContain('## Page 2\n[nothing to read on this page');
  });

  it('stops at the limit and says that this is only the beginning', async () => {
    const pages = Array.from({ length: 30 }, (_, at) => write(50, 700, `(${`page ${at + 1} `.repeat(20)})`));
    const { text, partial } = await pdfText(pdf(pages), 1_000);
    expect(partial).toBe(true);
    expect(text.length).toBeLessThanOrEqual(1_000);
    expect(text).toMatch(/^\[only the beginning is given; the file has 30 pages]\n## Page 1\npage 1/);
  });

  it('refuses what is not a PDF and lets go of the reader', async () => {
    await expect(pdfText(Uint8Array.from([1, 2, 3]), 20_000)).rejects.toBeTruthy();
    expect(terminated).toHaveBeenCalledTimes(1);
  });
});

it('gives up when the reader does not load', async () => {
  reader.loads = false;
  await expect(pdfText(pdf([]), 20_000))
    .rejects.toThrow('The PDF reader stopped')
    .finally(() => {
      reader.loads = true;
    });
});

it('drops letters that a font does not name, and a page of nothing else', () => {
  expect(legible('매출\ue001 보고')).toBe('매출 보고');
  expect(legible('\ue001\ue002 \ufffd 1')).toBe('');
});

describe('linesOf', () => {
  const piece = (str: string, x: number, y: number, width: number) => ({
    str,
    transform: [10, 0, 0, 10, x, y],
    width,
    height: 10,
  });

  it('joins the pieces of a word, and parts words, cells and lines by their places', () => {
    const pieces = [
      piece('매', 0, 100, 10),
      piece('출', 10, 100, 10),
      piece('보고', 24, 100, 20),
      piece('1,200', 90, 100, 25),
      piece('다음 줄', 0, 86, 30),
      piece('새 문단', 0, 40, 30),
    ];
    expect(linesOf(pieces)).toBe('매출 보고\t1,200\n다음 줄\n\n새 문단');
  });

  it('reads the control character that Chrome writes for a space', () => {
    expect(linesOf([piece('주간\u0001회의록', 0, 100, 60)])).toBe('주간 회의록');
  });
});
