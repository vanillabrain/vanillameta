import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { legible, linesOf, pdfText, withFields } from './pdfText';
import { READER_NOT_LOADED, TOO_MUCH_TEXT } from './tableText';

const { terminated, reader } = vi.hoisted(() => ({
  terminated: vi.fn(),
  reader: { does: 'read' as 'read' | 'break' | 'hang' },
}));

// The same reader as in a browser, at the other end of a channel instead of in a worker.
vi.mock('pdfjs-dist/legacy/build/pdf.worker.min.mjs?worker', async () => {
  const { WorkerMessageHandler } = await import('pdfjs-dist/legacy/build/pdf.worker.min.mjs' as string);
  return {
    default: function InChannel() {
      const { port1, port2 } = new MessageChannel();
      if (reader.does === 'read') WorkerMessageHandler.initializeFromPort(port2);
      if (reader.does === 'break') setTimeout(() => (port1 as unknown as Worker).onerror?.(new ErrorEvent('error')));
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
function pdf(pages: string[], font = HELVETICA, fields: string[] = []): Uint8Array {
  const kids = pages.map((_, at) => `${4 + at * 2} 0 R`).join(' ');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`,
    font,
    ...pages.flatMap((page, at) => [
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Contents ${
        5 + at * 2
      } 0 R /Resources << /Font << /F 3 0 R >> >> /Annots [${fields.join(' ')}] >>`,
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

  it('says so when a character map does not load, instead of leaving the letters out', async () => {
    const korean = () => pdf([[write(50, 700, '<B8C5C3E2>'), write(90, 700, '<31>')].join('\n')], KOREAN);
    vi.stubGlobal('fetch', async () => new Response('', { status: 404 }));
    await expect(pdfText(korean(), 20_000)).rejects.toBe(READER_NOT_LOADED);
    // nginx answers with the page of the app when a file is gone.
    vi.stubGlobal('fetch', async () => new Response('<html>', { headers: { 'content-type': 'text/html' } }));
    await expect(pdfText(korean(), 20_000)).rejects.toBe(READER_NOT_LOADED);
  });

  it('reads what was filled in on a form', async () => {
    const field = '<< /Type /Annot /Subtype /Widget /FT /Tx /T (name) /V (Hong Gildong) /F 4 /Rect [90 695 200 712] >>';
    const form = pdf([[write(50, 700, '(Name:)'), write(50, 600, '(Amount:)')].join('\n')], HELVETICA, [field]);
    expect((await pdfText(form, 20_000)).text).toBe('## Page 1\nName:\tHong Gildong\n\nAmount:');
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

describe('a reader that does not answer', () => {
  afterEach(() => {
    reader.does = 'read';
    vi.useRealTimers();
  });

  it('is given up when it does not load', async () => {
    reader.does = 'break';
    await expect(pdfText(pdf([]), 20_000)).rejects.toBe(READER_NOT_LOADED);
  });

  it('is stopped after half a minute', async () => {
    reader.does = 'hang';
    vi.useFakeTimers();
    const read = expect(pdfText(pdf([]), 20_000)).rejects.toBe(TOO_MUCH_TEXT);
    await vi.advanceTimersByTimeAsync(30_000);
    await read;
    expect(terminated).toHaveBeenCalled();
  });
});

it('marks letters that a font does not name, but not a bullet, and leaves out a page of nothing else', () => {
  expect(legible('\ue001 매출 보고\n합계\t\ue002\ue003')).toBe('매출 보고\n합계\t[?]');
  expect(legible('\ue001\ue002 \ufffd 1')).toBe('');
});

describe('withFields', () => {
  const words = (str: string, x: number, y: number) => ({ str, transform: [10, 0, 0, 10, x, y], width: 30, height: 10 });
  const box = { subtype: 'Widget', rect: [0, 98, 10, 110], checkBox: true, exportValue: 'Yes' };
  const read = (...fields: Parameters<typeof withFields>[1]) =>
    linesOf(withFields([words('이름', 20, 100), words('부서', 20, 80), words('끝', 20, 60)], fields));

  it('puts what was filled in next to its name, and a tick before it', () => {
    const line = { subtype: 'Widget', rect: [60, 78, 160, 92], fieldValue: '영업\n2팀' };
    expect(read(line, { ...box, fieldValue: 'Yes' })).toBe('[x] 이름\n부서 영업 2팀\n끝');
    expect(read({ ...box, fieldValue: 'Off' })).toContain('[ ] 이름');
  });

  it('does not call a box empty when the file contradicts itself', () => {
    expect(read({ ...box, fieldValue: 'Off', defaultFieldValue: 'Yes' })).toContain('[?] 이름');
    const radio = { subtype: 'Widget', radioButton: true, fieldName: 'r', fieldValue: 'b' };
    const first = { ...radio, rect: [0, 98, 10, 110], buttonValue: 'a' };
    const second = { ...radio, rect: [0, 78, 10, 90], buttonValue: 'b' };
    expect(read(first, second)).toBe('[ ] 이름\n[x] 부서\n끝');
    expect(read(first)).toContain('[?] 이름');
  });

  it('shows the words of a choice, and a note typed on the page', () => {
    const options = [{ exportValue: '1', displayValue: '서울' }];
    expect(read({ subtype: 'Widget', rect: [60, 78, 160, 92], fieldValue: ['1'], options })).toContain('부서 서울');
    const note = { subtype: 'FreeText', rect: [20, 10, 90, 22], contentsObj: { str: '확인함' } };
    expect(read(note)).toMatch(/끝\n+확인함$/);
  });

  it('leaves out what the page does not show', () => {
    const line = { subtype: 'Widget', rect: [60, 78, 160, 92], fieldValue: '비밀' };
    const hidden = [
      { ...line, password: true },
      { ...line, hidden: true },
      { ...line, annotationFlags: 2 },
    ];
    expect(read(...hidden, { ...line, subtype: 'Popup' })).not.toContain('비밀');
  });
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
