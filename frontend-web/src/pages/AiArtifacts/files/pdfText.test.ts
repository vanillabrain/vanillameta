import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { legible, linesOf, pageText, pdfText } from './pdfText';
import { READER_NOT_LOADED, TOO_MUCH_TEXT } from './tableText';

const { terminated, reader } = vi.hoisted(() => ({
  terminated: vi.fn(),
  reader: { does: 'read' as 'read' | 'break' | 'hang' | 'blocked' },
}));

// The same reader as in a browser, at the other end of a channel instead of in a worker.
vi.mock('pdfjs-dist/legacy/build/pdf.worker.min.mjs?worker', async () => {
  const { WorkerMessageHandler } = await import('pdfjs-dist/legacy/build/pdf.worker.min.mjs' as string);
  return {
    default: function InChannel() {
      if (reader.does === 'blocked') throw new DOMException('Blocked', 'SecurityError');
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
    expect(text).toContain('## Page 2\n[nothing to read here');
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

  it('says that the reader did not load when the browser does not let it start', async () => {
    reader.does = 'blocked';
    await expect(pdfText(pdf([]), 20_000)).rejects.toBe(READER_NOT_LOADED);
  });

  it('reads the words behind many pages of pictures', async () => {
    const { text, partial } = await pdfText(pdf(['', '', '', 'BT /F 12 Tf 50 700 Td (Behind) Tj ET', '']), 150);
    expect(text).toBe(
      '## Pages 1-3\n[nothing to read here; it may be a picture]\n\n## Page 4\nBehind\n\n## Page 5\n[nothing to read here; it may be a picture]',
    );
    expect(partial).toBe(false);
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

describe('pageText', () => {
  type Field = Parameters<typeof pageText>[1][number];
  const words = (str: string, x: number, y: number, width = 30) => ({
    str,
    transform: [10, 0, 0, 10, x, y],
    width,
    height: 10,
  });
  const line = (rect: number[], fieldValue: unknown = '', more: Partial<Field> = {}): Field => ({
    subtype: 'Widget',
    fieldType: 'Tx',
    rect,
    fieldValue,
    ...more,
  });
  const filled = '\n\n[filled in on this page]\n';

  it('puts a value next to a name that ends right before it, and shows a line left empty', () => {
    const names = [words('이름', 20, 100), words('부서', 20, 80), words('끝', 20, 60)];
    expect(pageText(names, [line([60, 78, 160, 92], '영업\n2팀'), line([60, 98, 160, 112])])).toBe(
      '이름 [empty]\n부서 영업 2팀\n끝',
    );
  });

  it('names the words above a line, and not those of another column', () => {
    const names = [words('예산', 20, 100), words('지출', 220, 100), words('비고', 400, 82)];
    expect(pageText(names, [line([20, 80, 120, 94]), line([220, 80, 320, 94], '1,200')])).toBe(
      `예산\t지출\n비고${filled}- under "예산": [empty]\n- under "지출": 1,200`,
    );
  });

  it('names the words inside a box', () => {
    const names = [words('예산', 22, 100), words('지출', 122, 100)];
    expect(pageText(names, [line([20, 90, 120, 114]), line([120, 90, 220, 114], '1,200')])).toBe(
      `예산\t지출${filled}- in "예산": [empty]\n- in "지출": 1,200`,
    );
  });

  it('gives both names when one is beside the line and another above it', () => {
    const names = [words('인적 사항', 20, 80), words('주소', 70, 100)];
    expect(pageText(names, [line([55, 78, 260, 92], '서울')])).toContain('- next to "인적 사항" and under "주소": 서울');
  });

  it('gives both names when the line stands between two, as over a caption', () => {
    const names = [words('신청인', 20, 80), words('보증인', 20, 40)];
    expect(pageText(names, [line([20, 92, 160, 106], '김'), line([20, 52, 160, 66], '이')])).toContain(
      `${filled}- above "신청인": 김\n- under "신청인" and above "보증인": 이`,
    );
  });

  it('does not name the last row of a grid after the heading that follows it', () => {
    const names = [words('예산', 20, 100), words('승인 금액', 20, 40)];
    const rows = [line([20, 80, 120, 94], '100'), line([20, 62, 120, 78], '200')];
    expect(pageText(names, rows)).toContain(`${filled}- under "예산": 100\n- at an unknown place: 200`);
  });

  it('gives what the form itself says about a line', () => {
    const names = [words('다음 항목', 20, 60)];
    const text = pageText(names, [line([20, 80, 120, 94], '3', { alternativeText: '자녀 나이' })]);
    expect(text).toContain(`${filled}- described as "자녀 나이": 3`);
  });

  it.each(['개월', '개월:'])('does not hide what the form says when the name before the line is another: %s', name => {
    const text = pageText([words(name, 20, 80)], [line([55, 78, 160, 92], '3', { alternativeText: '햇수' })]);
    expect(text).toBe(`${name}${filled}- described as "햇수" and next to "${name}": 3`);
    const same = pageText([words(name, 20, 80)], [line([55, 78, 160, 92], '3', { alternativeText: ' 개월 ' })]);
    expect(same).toBe(`${name} 3`);
  });

  it('keeps what the form says when it only holds the printed name', () => {
    const text = pageText([words('Total:', 20, 80)], [line([55, 78, 160, 92], '300', { alternativeText: 'Subtotal' })]);
    expect(text).toBe(`Total:${filled}- described as "Subtotal" and next to "Total:": 300`);
  });

  it('does not take a mark on its own for a name that agrees with the form', () => {
    const pieces = [words('개월', 20, 80, 20), words('):', 42, 80, 8)];
    const text = pageText(pieces, [line([55, 78, 160, 92], '3', { alternativeText: '햇수' })]);
    expect(text).toBe(`개월 ):${filled}- described as "햇수" and next to "):": 3`);
  });

  it('gives what the form says about a line with words printed inside it', () => {
    const text = pageText([words('개월', 60, 80)], [line([55, 78, 160, 92], '3', { alternativeText: '햇수' })]);
    expect(text).toBe(`개월${filled}- described as "햇수" and in "개월": 3`);
  });

  it('trusts a name with a colon whatever stands around it', () => {
    const names = [words('아래를 채워 주세요', 20, 100, 200), words('이름:', 20, 80), words('안내', 60, 64)];
    expect(pageText(names, [line([55, 78, 260, 92], '서울')])).toBe('아래를 채워 주세요\n이름: 서울\n안내');
  });

  it('follows a row of dots to the name it leads from', () => {
    const names = [words('분류', 20, 80), words('. . . . .', 50, 80, 100)];
    expect(pageText(names, [line([152, 78, 180, 92], 'C')])).toMatch(/^분류\s+C\s+\. \. \. \. \.$/);
  });

  it('does not choose between two names written as one', () => {
    const names = [words('소계: ____ 세금: ____', 20, 100, 200)];
    const text = pageText(names, [line([50, 98, 100, 112], '1,200'), line([160, 98, 210, 112])]);
    expect(text).toContain('- in "소계: ____ 세금: ____": 1,200\n- in "소계: ____ 세금: ____": [empty]');
  });

  it('does not borrow a name that is far away, belongs to another line or runs up the margin', () => {
    const margin = { ...words('참고', 40, 80), transform: [0, 10, -10, 0, 40, 80] };
    const names = [words('이름', 20, 100), margin, words('다른 단', 300, 40)];
    const text = pageText(names, [
      line([60, 98, 160, 112], '가'),
      line([60, 78, 160, 92], '나'),
      line([60, 38, 160, 52], '다'),
    ]);
    expect(text).toContain('이름 가');
    expect(text).toContain('- at an unknown place: 나\n- at an unknown place: 다');
  });

  it('puts a tick before its words, and does not call a box empty when the file contradicts itself', () => {
    const names = [words('이름', 20, 100), words('부서', 20, 80)];
    const box: Field = { subtype: 'Widget', fieldType: 'Btn', rect: [0, 98, 10, 110], checkBox: true, exportValue: 'Yes' };
    expect(pageText(names, [{ ...box, fieldValue: 'Yes' }])).toBe('[x] 이름\n부서');
    expect(pageText(names, [{ ...box, fieldValue: 'Off' }])).toContain('[ ] 이름');
    expect(pageText(names, [{ ...box, fieldValue: 'Off', defaultFieldValue: 'Yes' }])).toContain('[?] 이름');
    const radio: Field = { ...box, checkBox: false, radioButton: true, fieldName: 'r', fieldValue: 'b' };
    const first = { ...radio, buttonValue: 'a' };
    const second = { ...radio, rect: [0, 78, 10, 90], buttonValue: 'b' };
    expect(pageText(names, [first, second])).toBe('[ ] 이름\n[x] 부서');
    expect(pageText(names, [first])).toContain('[?] 이름');
  });

  it('shows the words of a choice, and a note typed on the page', () => {
    const options = [{ exportValue: '1', displayValue: '서울' }];
    const names = [words('지역', 20, 80)];
    expect(pageText(names, [line([60, 78, 160, 92], ['1'], { fieldType: 'Ch', options })])).toBe('지역 서울');
    const note = { subtype: 'FreeText', rect: [60, 78, 160, 92], contentsObj: { str: '확인함' } };
    expect(pageText(names, [note])).toBe('지역 확인함');
  });

  it('leaves out what the page does not show', () => {
    const secret = line([60, 78, 160, 92], '비밀');
    const hidden = [
      { ...secret, password: true },
      { ...secret, hidden: true },
      { ...secret, annotationFlags: 2 },
    ];
    expect(pageText([words('암호', 20, 80)], [...hidden, { ...secret, subtype: 'Popup' }])).toBe('암호');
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
