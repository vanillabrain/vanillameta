import { strFromU8, unzipSync } from 'fflate';
import { expect, it } from 'vitest';
import { artifactSlides, pptxFile } from './artifactPptx';
import { parseMarkdown } from './parseMarkdown';

const documentOf = (markdown: string, title = '보고') =>
  artifactSlides({ title, content: { markdown } }, { tree: parseMarkdown(markdown), category: '구분' }) as any[];
const textOf = (slide: any) => slide.lines.map(line => line.runs.map(run => run.text).join(''));

/** Every part of the file parses, and every relation inside it leads to a part that exists. */
function open(file: Uint8Array) {
  const parts = unzipSync(file);
  const xml = (name: string) => {
    const page = new DOMParser().parseFromString(strFromU8(parts[name]), 'application/xml');
    expect(page.querySelector('parsererror'), name).toBeNull();
    return page;
  };
  for (const name of Object.keys(parts)) {
    if (!name.endsWith('.xlsx')) xml(name);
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

it('starts a slide at each main heading and keeps lists, tables and styles', () => {
  const slides = documentOf(
    '# 실적\n\n## 요약\n\n매출이 **늘었다**.\n\n- 온라인\n  - 앱\n\n3. 셋째\n\n### 작은 제목\n\n끝\n\n## 표\n\n| 지역 | 매출 |\n|---|--:|\n| 서울 | 10 |',
  );

  expect(slides.map(slide => [slide.kind, slide.title])).toEqual([
    ['cover', '실적'],
    ['text', '요약'],
    ['table', '표'],
  ]);
  expect(slides[1].lines.map(line => [line.kind, line.level])).toEqual([
    ['text', 0],
    ['bullet', 0],
    ['bullet', 1],
    ['number', 0],
    ['heading', 0],
    ['text', 0],
  ]);
  expect(slides[1].lines[3].number).toBe(3);
  expect(slides[1].lines[0].runs[1]).toEqual({ text: '늘었다', bold: true });
  expect(slides[2].align).toEqual(['left', 'right']);
});

it('gives a document without its own title a cover, and one without headings a single slide', () => {
  expect(documentOf('## 가\n\n글').map(slide => slide.kind)).toEqual(['cover', 'text']);
  expect(documentOf('그냥 글').map(slide => [slide.kind, slide.title])).toEqual([['text', '보고']]);
});

it('spreads a long text and a long table over slides and loses nothing', () => {
  const words = Array.from({ length: 900 }, (_, index) => `단어${index}`);
  const text = documentOf(`## 긴 글\n\n${words.join(' ')}`).slice(1);
  expect(text.length).toBeGreaterThan(1);
  expect(text.every(slide => slide.title === '긴 글')).toBe(true);
  expect(text.flatMap(textOf).join('').split(/\s+/)).toEqual(words);

  const solid = '😀가'.repeat(2000);
  expect(documentOf(solid).flatMap(textOf).join('')).toBe(solid);

  const rows = Array.from({ length: 60 }, (_, index) => `| ${index} | 값 |`);
  const tables = documentOf(`| 번호 | 값 |\n|---|---|\n${rows.join('\n')}`);
  expect(tables.length).toBeGreaterThan(1);
  expect(tables.every(slide => slide.head[0][0].text === '번호')).toBe(true);
  expect(tables.flatMap(slide => slide.rows.map(row => row[0][0].text))).toEqual(rows.map((_, index) => String(index)));
});

it('links only to web and mail addresses that are real ones', () => {
  const [slide] = documentOf('[a](javascript:x()) [b](http://[) [c](https://example.com/보고?a=1&b=2)');
  expect(slide.lines[0].runs.map(run => run.href).filter(Boolean)).toEqual([
    'https://example.com/%EB%B3%B4%EA%B3%A0?a=1&b=2',
  ]);

  const { xml } = open(pptxFile([slide]));
  const links = Array.from(xml('ppt/slides/_rels/slide1.xml.rels').querySelectorAll('[TargetMode="External"]'));
  expect(links.map(link => link.getAttribute('Target'))).toEqual(['https://example.com/%EB%B3%B4%EA%B3%A0?a=1&b=2']);
});

it('writes a file whose parts all parse, also with characters XML cannot hold', () => {
  const { xml } = open(pptxFile(documentOf('## A & <b> "c"\n\n글\u0001 `x < y`\n\n| & |\n|---|\n| < |', '\u0002제목')));
  expect(xml('ppt/slides/slide2.xml').documentElement.textContent).toContain('A & <b> "c"');
  expect(xml('ppt/slides/slide2.xml').documentElement.textContent).toContain('x < y');
});

it('keeps the numbers of a list, also one that PowerPoint cannot count from', () => {
  const page = open(pptxFile(documentOf('0. 영\n1. 일'))).xml('ppt/slides/slide1.xml');
  const [zero, one] = Array.from(page.getElementsByTagName('a:p')).slice(1);
  expect(zero.textContent).toBe('0. 영');
  expect(zero.getElementsByTagName('a:buAutoNum')).toHaveLength(0);
  expect(one.getElementsByTagName('a:buAutoNum')[0].getAttribute('startAt')).toBe('1');
});

it.each(['bar', 'line', 'area', 'pie'])('draws a %s chart with its numbers and the workbook to edit them', chartType => {
  const content = { chartType, labels: ['1월', '2월'], series: [{ name: '매출', data: [10, 20.5] }] };
  const { parts, xml } = open(pptxFile(artifactSlides({ title: '월별', content }, { category: '구분' })));

  const chart = xml('ppt/charts/chart1.xml');
  const values = (tag: string) =>
    Array.from(chart.getElementsByTagName(tag)[0].getElementsByTagName('c:v')).map(v => v.textContent);
  expect(chart.getElementsByTagName(`c:${chartType}Chart`)).toHaveLength(1);
  expect(values('c:cat')).toEqual(['1월', '2월']);
  expect(values('c:val')).toEqual(['10', '20.5']);
  const sheet = strFromU8(unzipSync(parts['ppt/embeddings/Microsoft_Excel_Sheet1.xlsx'])['xl/worksheets/sheet1.xml']);
  expect(sheet).toContain('<c r="B3" s="0"><v>20.5</v></c>');
});
