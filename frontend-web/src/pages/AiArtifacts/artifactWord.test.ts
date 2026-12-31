import { strFromU8, unzipSync } from 'fflate';
import { expect, it } from 'vitest';
import { DOCX_MIME, wordFile } from './artifactWord';
import { parseMarkdown } from './parseMarkdown';

const PNG_ID = 'abcdef0123456789';
/** A PNG header that is 300 pixels wide and 100 high: all that the size reading needs. */
const png = (width: number, height: number) => {
  const bytes = new Uint8Array(33);
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return `data:image/png;base64,${btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join(''))}`;
};
const images = { [PNG_ID]: png(300, 100) };

const build = (markdown: string, title = '보고', shown = images) =>
  wordFile(parseMarkdown(markdown), { title, images: shown });

/** Every part parses, and every relation leads to a part that is in the file. */
function open(file: Uint8Array) {
  const parts = unzipSync(file);
  const xml = (name: string) => {
    const page = new DOMParser().parseFromString(strFromU8(parts[name]), 'application/xml');
    expect(page.querySelector('parsererror'), name).toBeNull();
    return page;
  };
  for (const name of Object.keys(parts)) {
    if (!name.endsWith('.xml') && !name.endsWith('.rels')) continue;
    if (name.endsWith('.xml')) xml(name);
    if (!name.endsWith('.rels')) continue;
    const folder = name.replace(/_rels\/[^/]+$/, '');
    for (const link of Array.from(xml(name).querySelectorAll('Relationship'))) {
      if (link.getAttribute('TargetMode') === 'External') continue;
      const target = new URL(link.getAttribute('Target') ?? '', `file:///${folder}`).pathname.slice(1);
      expect(parts[target], `${name} -> ${target}`).toBeDefined();
    }
  }
  return { parts, xml };
}

/** The order of the children that Word checks, as its schema gives it. */
const ORDER: Record<string, string[]> = {
  pPr: ['pStyle', 'keepNext', 'keepLines', 'numPr', 'pBdr', 'shd', 'spacing', 'ind', 'jc', 'outlineLvl', 'rPr'],
  rPr: ['rStyle', 'rFonts', 'b', 'i', 'strike', 'color', 'sz', 'szCs', 'u', 'vertAlign', 'lang'],
  tblPr: ['tblStyle', 'tblW', 'jc', 'tblInd', 'tblBorders', 'tblLayout', 'tblCellMar', 'tblLook'],
  tcPr: ['tcW'],
  lvl: ['start', 'numFmt', 'lvlText', 'lvlJc', 'pPr'],
};

/** Every property block lists its children in the order of the schema. */
function checkOrder(doc: Document) {
  for (const [block, names] of Object.entries(ORDER)) {
    for (const element of Array.from(doc.getElementsByTagName(`w:${block}`))) {
      const seen = Array.from(element.children).map(child => names.indexOf(child.localName));
      expect(
        seen.every(index => index >= 0),
        `${block}: ${element.innerHTML}`,
      ).toBe(true);
      expect(seen, `${block} order`).toEqual([...seen].sort((a, b) => a - b));
    }
  }
}

const paragraphsOf = (doc: Document) =>
  Array.from(doc.getElementsByTagName('w:p'))
    .filter(paragraph => !paragraph.closest('w:tbl, w:footnote'))
    .map(paragraph => ({
      style: paragraph.getElementsByTagName('w:pStyle')[0]?.getAttribute('w:val') ?? 'Normal',
      text: Array.from(paragraph.getElementsByTagName('w:t'))
        .map(text => text.textContent)
        .join(''),
      paragraph,
    }));

it('writes the Word file type and a file whose parts all open', () => {
  expect(DOCX_MIME).toBe('application/vnd.openxmlformats-officedocument.wordprocessingml.document');
  const { parts, xml } = open(build('# 실적\n\n## 요약\n\n매출이 **늘었다**.'));
  expect(Object.keys(parts)).toEqual(expect.arrayContaining(['[Content_Types].xml', 'word/document.xml']));
  checkOrder(xml('word/document.xml'));
  checkOrder(xml('word/styles.xml'));
  checkOrder(xml('word/numbering.xml'));
});

it('gives headings their Word styles, and the title only when the text has no top heading of its own', () => {
  const titled = paragraphsOf(open(build('# 실적\n\n## 요약\n\n본문')).xml('word/document.xml'));
  expect(titled.map(({ style, text }) => [style, text])).toEqual([
    ['Heading1', '실적'],
    ['Heading2', '요약'],
    ['Normal', '본문'],
  ]);
  const untitled = paragraphsOf(open(build('## 요약\n\n본문', '보고')).xml('word/document.xml'));
  expect(untitled[0]).toMatchObject({ style: 'Title', text: '보고' });
});

it('keeps bold, italic, strike, code and language settings in the runs', () => {
  const doc = open(build('**굵게** *기울임* ~~지움~~ `코드`')).xml('word/document.xml');
  const runs = Array.from(doc.getElementsByTagName('w:r')).filter(run => run.getElementsByTagName('w:t').length);
  const find = (text: string) => runs.find(run => run.textContent === text) as Element;
  expect(find('굵게').getElementsByTagName('w:b')).toHaveLength(1);
  expect(find('기울임').getElementsByTagName('w:i')).toHaveLength(1);
  expect(find('지움').getElementsByTagName('w:strike')).toHaveLength(1);
  expect(find('코드').getElementsByTagName('w:rFonts')[0].getAttribute('w:ascii')).toBe('Consolas');
  const styles = open(build('글')).xml('word/styles.xml');
  const defaults = styles.getElementsByTagName('w:docDefaults')[0];
  expect(defaults.getElementsByTagName('w:lang')[0].getAttribute('w:eastAsia')).toBe('ko-KR');
  expect(defaults.getElementsByTagName('w:rFonts')[0].getAttribute('w:eastAsia')).toBe('Malgun Gothic');
});

it('writes bulleted and numbered lists with nesting, start numbers and task boxes', () => {
  const { xml } = open(build('- 온라인\n  - 앱\n\n3. 셋째\n4. 넷째\n\n- [x] 끝냄\n- [ ] 남음'));
  const doc = xml('word/document.xml');
  const numbering = xml('word/numbering.xml');
  const items = paragraphsOf(doc);
  const levelOf = (text: string) => {
    const numPr = items.find(item => item.text === text)?.paragraph.getElementsByTagName('w:numPr')[0];
    return numPr && { numId: numPr.getElementsByTagName('w:numId')[0].getAttribute('w:val') };
  };
  expect(levelOf('온라인')?.numId).toBeDefined();
  expect(levelOf('앱')?.numId).toBeDefined();
  expect(levelOf('앱')?.numId).not.toBe(levelOf('온라인')?.numId);
  expect(levelOf('셋째')?.numId).toBe(levelOf('넷째')?.numId);
  expect(
    items
      .find(item => item.text === '앱')
      ?.paragraph.getElementsByTagName('w:ind')[0]
      .getAttribute('w:left'),
  ).toBe('1440');
  expect(levelOf('끝냄')).toBeUndefined();
  expect(items.find(item => item.text === '☑ 끝냄')).toBeDefined();
  expect(items.find(item => item.text === '☐ 남음')).toBeDefined();

  const startOf = Array.from(numbering.getElementsByTagName('w:num')).map(num =>
    num.getElementsByTagName('w:startOverride')[0]?.getAttribute('w:val'),
  );
  expect(startOf).toContain('3');
  expect(numbering.getElementsByTagName('w:num').length).toBeGreaterThanOrEqual(3);
  const decimal = Array.from(numbering.getElementsByTagName('w:abstractNum')).find(
    abstract => abstract.getAttribute('w:abstractNumId') === '4',
  );
  expect(decimal?.getElementsByTagName('w:numFmt')[0].getAttribute('w:val')).toBe('decimal');
});

it('writes a table with a header row that repeats and column alignment', () => {
  const doc = open(build('| 지역 | 매출 |\n|:---|--:|\n| 서울 | 10 |\n| 부산 | 7 |')).xml('word/document.xml');
  const table = doc.getElementsByTagName('w:tbl')[0];
  const rows = Array.from(table.getElementsByTagName('w:tr'));
  expect(rows[0].getElementsByTagName('w:tblHeader')).toHaveLength(1);
  expect(rows[1].getElementsByTagName('w:tblHeader')).toHaveLength(0);
  const alignments = Array.from(rows[1].getElementsByTagName('w:jc')).map(jc => jc.getAttribute('w:val'));
  expect(alignments).toEqual(['left', 'right']);
  expect(Array.from(table.getElementsByTagName('w:gridCol'))).toHaveLength(2);
  checkOrder(doc);
});

it('links only web and mail addresses, as real hyperlinks', () => {
  const { xml, parts } = open(build('[a](javascript:x()) [b](https://example.com/보고?a=1&b=2) [c](mailto:me@example.com)'));
  const doc = xml('word/document.xml');
  const links = Array.from(doc.getElementsByTagName('w:hyperlink')).map(link => link.textContent);
  expect(links).toEqual(['b', 'c']);
  const rels = Array.from(xml('word/_rels/document.xml.rels').querySelectorAll('Relationship[TargetMode="External"]'));
  expect(rels.map(rel => rel.getAttribute('Target'))).toEqual([
    'https://example.com/%EB%B3%B4%EA%B3%A0?a=1&b=2',
    'mailto:me@example.com',
  ]);
  expect(strFromU8(parts['word/document.xml'])).not.toContain('javascript');
});

it('writes headings, quotes, code, dividers and line breaks with their own styles', () => {
  const doc = open(build('> 인용\n\n```\nconst a = 1;\n\nb\n```\n\n---\n\n줄 하나  \n줄 둘')).xml('word/document.xml');
  const paragraphs = paragraphsOf(doc);
  expect(paragraphs.find(item => item.text === '인용')?.style).toBe('Quote');
  const code = paragraphs.filter(item => item.style === 'Code');
  expect(code.map(item => item.text)).toEqual(['const a = 1;', '', 'b']);
  expect(paragraphs.some(item => item.paragraph.getElementsByTagName('w:pBdr').length > 0)).toBe(true);
  expect(doc.getElementsByTagName('w:br')).toHaveLength(1);
});

it('keeps a picture at its proportions inside the page, with its alt text', () => {
  const { parts, xml } = open(build(`![표 그림](vm-image:${PNG_ID})`));
  const media = Object.keys(parts).filter(name => name.startsWith('word/media/'));
  expect(media).toEqual(['word/media/image1.png']);
  const drawing = xml('word/document.xml').getElementsByTagName('wp:docPr')[0];
  expect(drawing.getAttribute('descr')).toBe('표 그림');
  const extent = xml('word/document.xml').getElementsByTagName('wp:extent')[0];
  expect(Number(extent.getAttribute('cx')) / Number(extent.getAttribute('cy'))).toBeCloseTo(3);
  expect(Number(extent.getAttribute('cx'))).toBeLessThanOrEqual(451.3 * 12700 + 1);
});

it('writes a picture Word cannot draw as its own text', () => {
  const { xml } = open(
    build('![그림 설명](vm-image:abcdef0123456789)', '보고', {
      [PNG_ID]: 'data:image/webp;base64,AAAA',
    }),
  );
  expect(xml('word/document.xml').getElementsByTagName('w:drawing')).toHaveLength(0);
  expect(xml('word/document.xml').documentElement.textContent).toContain('그림 설명');
});

it('writes a footnote as Word footnote, with its text', () => {
  const { xml } = open(build('본문[^1] 끝.\n\n[^1]: 각주 글'));
  const reference = xml('word/document.xml').getElementsByTagName('w:footnoteReference')[0];
  expect(reference.getAttribute('w:id')).toBe('1');
  const note = Array.from(xml('word/footnotes.xml').getElementsByTagName('w:footnote')).find(
    item => item.getAttribute('w:id') === '1',
  );
  expect(note?.textContent).toContain('각주 글');
});

it('writes raw HTML as text, the way the page shows it', () => {
  const { xml } = open(build('<b>태그</b> 글'));
  expect(xml('word/document.xml').documentElement.textContent).toContain('<b>태그</b>');
});

it('writes a picture whose bytes are not its type as its own text', () => {
  const bytes = [0xff, 0xd8, 0xff, 0xe0, ...Array(40).fill(0x7f)];
  const { xml } = open(
    build(`![사진](vm-image:${PNG_ID})`, '보고', {
      [PNG_ID]: `data:image/png;base64,${btoa(String.fromCharCode(...bytes))}`,
    }),
  );
  expect(xml('word/document.xml').getElementsByTagName('w:drawing')).toHaveLength(0);
  expect(xml('word/document.xml').documentElement.textContent).toContain('사진');
});

it('keeps a deeply nested list and a table in it inside the page', () => {
  const nested = Array.from({ length: 12 }, (_, level) => `${'  '.repeat(level)}- 단계 ${level}`).join('\n');
  const table = `${' '.repeat(24)}| a | b |\n${' '.repeat(24)}|---|---|\n${' '.repeat(24)}| 1 | 2 |`;
  const doc = open(build(`${nested}\n${table}`)).xml('word/document.xml');
  const lefts = Array.from(doc.getElementsByTagName('w:ind')).map(ind => Number(ind.getAttribute('w:left')));
  expect(Math.max(...lefts)).toBeLessThanOrEqual(720 * 8);
  expect(Number(doc.getElementsByTagName('w:tblInd')[0]?.getAttribute('w:w') ?? 0)).toBeLessThanOrEqual(720 * 8);
  expect(doc.getElementsByTagName('w:tbl')).toHaveLength(1);
});

it('writes a table in a list item with its indent and no lost rows', () => {
  const doc = open(build('- 항목\n\n  | a | b |\n  |---|---|\n  | 1 | 2 |')).xml('word/document.xml');
  expect(doc.getElementsByTagName('w:tblInd')).toHaveLength(1);
  expect(doc.getElementsByTagName('w:tr')).toHaveLength(2);
  checkOrder(doc);
});

it('fits one picture to each place it stands in', () => {
  const picture = `![폭](vm-image:${PNG_ID})`;
  const markdown = [
    picture,
    `- ${picture}\n  - ${picture}`,
    `> ${picture}`,
    `| ${picture} | b |\n|---|---|\n| 1 | ${picture} |`,
    `- 표\n\n  | ${picture} |\n  |---|\n  | 1 |`,
    `글[^1]\n\n[^1]: ${picture}`,
  ].join('\n\n');
  const { parts, xml } = open(build(markdown, '보고', { [PNG_ID]: png(1000, 100) }));
  const doc = xml('word/document.xml');
  const widthOf = (drawing: Element) => Number(drawing.getElementsByTagName('wp:extent')[0].getAttribute('cx')) / 635;
  const twips = (element: Element, tag: string, name = 'w:w') =>
    Number(element.getElementsByTagName(tag)[0].getAttribute(name));
  const [page, list, nested, quote, ...rest] = Array.from(doc.getElementsByTagName('w:drawing'));
  expect([page, list, nested, quote].map(widthOf)).toEqual([9026, 9026 - 720, 9026 - 1440, 9026 - 360]);
  expect(rest).toHaveLength(3);
  // A cell keeps 108 twips at each side for itself.
  for (const drawing of rest) {
    let cell = drawing.parentElement as Element;
    while (cell.nodeName !== 'w:tc') cell = cell.parentElement as Element;
    expect(widthOf(drawing)).toBe(twips(cell, 'w:tcW') - 216);
  }
  expect(widthOf(xml('word/footnotes.xml').getElementsByTagName('w:drawing')[0])).toBe(9026);
  for (const drawing of Array.from(doc.getElementsByTagName('w:drawing'))) {
    const extent = drawing.getElementsByTagName('wp:extent')[0];
    const shape = drawing.getElementsByTagName('a:ext')[0];
    expect(Number(extent.getAttribute('cx')) / Number(extent.getAttribute('cy'))).toBeCloseTo(10, 2);
    expect(shape.getAttribute('cx')).toBe(extent.getAttribute('cx'));
  }
  expect(Object.keys(parts).filter(name => name.startsWith('word/media/'))).toEqual(['word/media/image1.png']);
});

it('keeps the spaces of a code span at the edges of a line', () => {
  const markdown = [
    '`  앞  `',
    '## `  제목  `',
    '- `  항목  `',
    '| `  칸  ` |\n|---|\n| `   ` |',
    '글[^1]\n\n[^1]: `  각주  `',
    '`   `',
  ].join('\n\n');
  const { xml } = open(build(markdown, ''));
  const texts = (name: string) => Array.from(xml(name).getElementsByTagName('w:t')).map(text => text.textContent);
  expect(texts('word/document.xml')).toEqual([' 앞 ', ' 제목 ', ' 항목 ', ' 칸 ', '   ', '글', '   ']);
  expect(texts('word/footnotes.xml')).toContain(' 각주 ');
});
