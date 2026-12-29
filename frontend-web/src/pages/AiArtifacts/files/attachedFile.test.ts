import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { MAX_FILE_MB, MAX_FILE_TEXT, readAttachedFile } from './attachedFile';

const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const officeFile = (name: string, parts: Record<string, string>) => {
  const bytes = zipSync(Object.fromEntries(Object.entries(parts).map(([path, xml]) => [path, strToU8(xml)])));
  return fileOf(name, bytes);
};
/** jsdom's File has no arrayBuffer. */
function fileOf(name: string, bytes: Uint8Array) {
  const file = new File([bytes as BlobPart], name);
  file.arrayBuffer = async () => bytes.slice().buffer as ArrayBuffer;
  return file;
}
const read = async (file: File) => {
  const result = await readAttachedFile(file);
  if (typeof result === 'string') throw new Error(result);
  return result;
};

const HIDDEN = '[the workbook has hidden rows, columns or sheets; they are not included]';
const rels = (targets: string[]) =>
  `<Relationships>${targets
    .map((target, at) => `<Relationship Id="r${at + 1}" Target="${target}"/>`)
    .join('')}</Relationships>`;
const workbook = (sheets: string[], names: string) => ({
  'xl/workbook.xml': `<workbook xmlns:r="${REL}"><sheets>${names}</sheets></workbook>`,
  'xl/_rels/workbook.xml.rels': rels(sheets.map((_, at) => `worksheets/sheet${at + 1}.xml`)),
  'xl/styles.xml':
    '<styleSheet><numFmts><numFmt numFmtId="170" formatCode="yyyy&quot;년&quot; m&quot;월&quot;"/><numFmt numFmtId="171" formatCode="[Red]#,##0&quot;days&quot;"/></numFmts>' +
    '<cellStyleXfs><xf numFmtId="14"/></cellStyleXfs>' +
    '<cellXfs><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="170"/><xf numFmtId="9"/><xf numFmtId="171"/><xf numFmtId="22"/></cellXfs></styleSheet>',
  'xl/sharedStrings.xml': '<sst><si><t>지역</t></si><si><r><t>서</t></r><r><t>울</t></r><rPh><t>x</t></rPh></si></sst>',
  ...Object.fromEntries(
    sheets.map((rows, at) => [`xl/worksheets/sheet${at + 1}.xml`, `<worksheet><sheetData>${rows}</sheetData></worksheet>`]),
  ),
});

describe('an Excel file', () => {
  it('gives words, numbers, dates and percentages as the sheet shows them', async () => {
    const row =
      '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="inlineStr"><is><t>값</t></is></c></row>' +
      '<row r="3"><c r="A3" t="s"><v>1</v></c><c r="C3" s="1"><v>46023</v></c><c r="D3" s="2"><v>46023</v></c>' +
      '<c r="E3" s="3"><v>0.36</v></c><c r="F3" s="4"><v>1200</v></c><c r="G3" s="5"><v>46023.5</v></c><c r="H3" t="b"><v>1</v></c><c r="I3"><f>1+1</f><v>0.30000000000000004</v></c></row>';
    const { text, partial } = await read(officeFile('매출.xlsx', workbook([row], '<sheet name="1분기" r:id="r1"/>')));
    expect(partial).toBe(false);
    expect(text).toBe('## 1분기\n지역\t값\n서울\t\t2026-01-01\t2026-01-01\t36%\t1200\t2026-01-01 12:00\ttrue\t0.3');
  });

  it('leaves out what the workbook hides', async () => {
    const cell = (value: string, extra = '') => `<row${extra}><c t="inlineStr"><is><t>${value}</t></is></c></row>`;
    const file = officeFile(
      'a.xlsx',
      workbook(
        [cell('보임') + cell('숨긴 행', ' hidden="1"'), cell('숨긴 시트')],
        '<sheet name="A" r:id="r1"/><sheet name="B" state="hidden" r:id="r2"/>',
      ),
    );
    expect(await read(file)).toMatchObject({ text: `${HIDDEN}\n\n## A\n보임`, hidden: true });
  });

  it('leaves out hidden columns, gives a merged label to each of its rows, and marks a formula without a value', async () => {
    const text = (at: string, value: string) => `<c r="${at}" t="inlineStr"><is><t>${value}</t></is></c>`;
    const rows = [
      text('A1', '지역') + text('B1', '연봉') + text('C1', '금액') + text('D1', '비고'),
      text('A2', '서울') + '<c r="B2"><v>9999</v></c><c r="C2"><v>100</v></c>',
      '<c r="B3"><v>9999</v></c><c r="C3"><v>250</v></c><c r="D3"><f>A1</f></c>',
      text('A4', '부산') + '<c r="C4"><v>400</v></c><c r="D4"><f>A1</f><v></v></c><c r="E4" t="str"><f>A1</f><v></v></c>',
    ].map((cells, at) => `<row r="${at + 1}">${cells}</row>`);
    const parts = workbook([rows.join('')], '<sheet name="A" r:id="r1"/>');
    const sheet = 'xl/worksheets/sheet1.xml' as keyof typeof parts;
    parts[sheet] = parts[sheet]
      .replace('<sheetData>', '<cols><col min="2" max="2" hidden="1"/></cols><sheetData>')
      .replace('</sheetData>', '</sheetData><mergeCells><mergeCell ref="A2:A3"/></mergeCells>');
    const got = await read(officeFile('a.xlsx', parts));
    expect(got.hidden).toBe(true);
    expect(got.text).not.toMatch(/9999|연봉/);
    expect(got.text).toContain('sum of 금액 by 지역: 서울 350; 부산 400');
    expect(got.text).toContain('서울\t\t250\t(not calculated)');
    expect(got.text).toMatch(/부산\t\t400\t\(not calculated\)$/);
  });
});

it('reads headings, tables and wrapped blocks of a Word file, once each and without deleted words', async () => {
  const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const p = (text: string, style = '') => `<w:p>${style}<w:r><w:t>${text}</w:t></w:r></w:p>`;
  const body =
    p('회의록', '<w:pPr><w:pStyle w:val="Heading1"/></w:pPr>') +
    `<w:p><w:r><w:t>안건</w:t><w:tab/><w:t>하나</w:t></w:r><w:del><w:r><w:delText>지운 말</w:delText></w:r></w:del></w:p>` +
    `<w:tbl><w:tr><w:tc>${p('담당')}</w:tc><w:tc>${p('기한')}</w:tc></w:tr></w:tbl>` +
    `<w:sdt><w:sdtContent>${p('묶인 글')}</w:sdtContent></w:sdt>`;
  const file = officeFile('회의록.docx', {
    'word/document.xml': `<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`,
  });
  expect((await read(file)).text).toBe('# 회의록\n\n안건\t하나\n\n담당\t기한\n\n묶인 글');
});

it('reads the slides of a PowerPoint file in the order of the deck, without the hidden ones', async () => {
  const slide = (text: string, show = '') =>
    `<p:sld xmlns:p="p" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"${show}><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:sld>`;
  const file = officeFile('a.pptx', {
    'ppt/presentation.xml': `<p:presentation xmlns:p="p" xmlns:r="${REL}"><p:sldId id="256" r:id="r2"/><p:sldId id="257" r:id="r1"/><p:sldId id="258" r:id="r3"/></p:presentation>`,
    'ppt/_rels/presentation.xml.rels': rels(['slides/slide1.xml', 'slides/slide2.xml', 'slides/slide3.xml']),
    'ppt/slides/slide1.xml': slide('둘째'),
    'ppt/slides/slide2.xml': slide('첫째'),
    'ppt/slides/slide3.xml': slide('숨김', ' show="0"'),
  });
  expect((await read(file)).text).toBe('## Slide 1\n첫째\n\n## Slide 2\n둘째');
});

describe('a text file', () => {
  it.each([
    ['EUC-KR', new Uint8Array([0xc1, 0xf6, 0xbf, 0xaa, 0x2c, 0x31])],
    ['UTF-8 with a mark', strToU8('\ufeff지역,1')],
  ])('reads a CSV saved as %s', async (_, bytes) => {
    expect((await read(fileOf('a.CSV', bytes))).text).toBe('지역\t1');
  });
  it('keeps what is sent within the limit of the server', async () => {
    const { text, partial } = await read(fileOf('a.txt', strToU8('가'.repeat(MAX_FILE_TEXT + 1))));
    expect(partial).toBe(true);
    expect(text.length).toBeLessThanOrEqual(MAX_FILE_TEXT);
  });
});

it.each([
  ['type', fileOf('a.hwp', new Uint8Array([1]))],
  ['type', fileOf('xlsx', new Uint8Array([1]))],
  ['empty', fileOf('a.txt', strToU8(' \n'))],
  ['unreadable', fileOf('a.xlsx', new Uint8Array([0xd0, 0xcf, 0x11, 0xe0]))],
  ['unreadable', fileOf('a.txt', new Uint8Array([1, 0, 2]))],
])('says %s for a file it cannot use', async (problem, file) => {
  expect(await readAttachedFile(file)).toBe(problem);
});

it.each([
  ['is not closed', '<w:document xmlns:w="w"><w:body><w:p>'],
  ['defines words of its own', '<!DOCTYPE d [<!ENTITY x "y">]><w:document xmlns:w="w"><w:body>&x;</w:body></w:document>'],
])('says that it cannot read a document whose XML %s', async (_, xml) => {
  expect(await readAttachedFile(officeFile('a.docx', { 'word/document.xml': xml }))).toBe('unreadable');
});

it('refuses a small file that unpacks to more than the browser can take', async () => {
  // Digits that do not repeat, so the archive is large enough for the size it claims.
  const digits = Array.from({ length: 60_000 }, (_, at) => (at * 7919) ** 2 % 99_991).join('');
  const bytes = zipSync({ 'word/document.xml': strToU8(digits) });
  // The unpacked size as the list at the end of the archive (PK 1 2) gives it.
  const entry = bytes.findIndex((_, at) => bytes[at] === 0x50 && bytes[at + 1] === 0x4b && bytes[at + 2] === 1);
  new DataView(bytes.buffer).setUint32(entry + 24, 81 * 1024 * 1024, true);
  expect(await readAttachedFile(fileOf('a.docx', bytes))).toBe('tooMuch');
});

it('refuses a file over the size limit without reading it', async () => {
  const file = fileOf('a.xlsx', new Uint8Array(1));
  Object.defineProperty(file, 'size', { value: MAX_FILE_MB * 1024 * 1024 + 1 });
  expect(await readAttachedFile(file)).toBe('size');
});
