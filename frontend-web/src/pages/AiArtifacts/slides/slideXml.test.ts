import { strFromU8, unzipSync } from 'fflate';
import { expect, it } from 'vitest';
import { pptxFile } from '../artifactPptx';
import type { Item, Run } from './measure';
import { gradientOf, ordinalOf } from './measure';
import { drawnSlide, fillXml } from './slideXml';

const black = { color: '000000', alpha: 1 };
const at = { x: 192, y: 108, width: 960, height: 200 };
const run = (text: string, more: Partial<Run> = {}): Run => ({
  ...black,
  text,
  size: 40,
  bold: false,
  italic: false,
  underline: false,
  strike: false,
  font: 'Pretendard',
  spacing: 0,
  ...more,
});
const words = (...lines: Run[][]) => ({ lines, align: 'left' as const, lineHeight: 60 });
const items: Item[] = [
  { kind: 'box', at, turn: 30, fill: black, line: { paint: black, width: 4, dashed: true }, radius: 20, shadow: null },
  {
    kind: 'words',
    at,
    turn: 0,
    words: words([run('제목 <1> & 끝', { bold: true })]),
    wraps: false,
    bullet: null,
    title: true,
  },
  { kind: 'words', at, turn: 0, words: words([run('첫 줄')], [run('둘째')]), wraps: true, bullet: '•', title: false },
  { kind: 'image', at, turn: 0, url: 'data:image/png;base64,iVBORw0KGgo=', alt: '그림 "하나"', radius: 0 },
  { kind: 'image', at, turn: 0, url: 'data:image/png;base64,iVBORw0KGgo=', alt: '', radius: 0 },
  {
    kind: 'table',
    at,
    turn: 0,
    columns: [480, 480],
    rows: [
      {
        height: 100,
        cells: ['가', '나'].map(text => ({
          words: words([run(text)]),
          fill: null,
          edges: [null, null, { paint: black, width: 2, dashed: false }, null],
          padding: [10, 10, 10, 10],
          middle: true,
        })),
      },
    ],
  },
];
const slide = (more = {}) => ({
  ...drawnSlide({ background: black, items }),
  title: '제목',
  notes: '',
  hidden: false,
  ...more,
});

it('writes a file whose parts all parse and lead to each other, with notes and a hidden slide', () => {
  const parts = unzipSync(pptxFile([slide({ notes: '말할 것\n둘째 <줄>' }), slide({ hidden: true })]));
  const xml = (name: string) => {
    const page = new DOMParser().parseFromString(strFromU8(parts[name]), 'application/xml');
    expect(page.querySelector('parsererror'), name).toBeNull();
    return page;
  };
  for (const name of Object.keys(parts).filter(part => /\.(xml|rels)$/.test(part))) {
    const page = xml(name);
    if (!name.endsWith('.rels')) continue;
    const folder = name.replace(/_rels\/[^/]+$/, '');
    for (const link of Array.from(page.querySelectorAll('Relationship')))
      expect(parts[new URL(link.getAttribute('Target'), `file:///${folder}`).pathname.slice(1)], name).toBeDefined();
  }
  const [first, second] = [1, 2].map(number => xml(`ppt/slides/slide${number}.xml`));
  expect(first.documentElement.getAttribute('show')).toBeNull();
  expect(second.documentElement.getAttribute('show')).toBe('0');
  expect(first.querySelector('ph').getAttribute('type')).toBe('title');
  expect(Array.from(first.getElementsByTagName('a:t')).map(text => text.textContent)).toEqual([
    '제목 <1> & 끝',
    '첫 줄',
    '둘째',
    '가',
    '나',
  ]);
  expect(first.getElementsByTagName('a:tbl')).toHaveLength(1);
  expect(xml('ppt/notesSlides/notesSlide1.xml').documentElement.textContent).toBe('말할 것둘째 <줄>');
  expect(parts['ppt/notesSlides/notesSlide2.xml']).toBeUndefined();
  // The same picture twice is written once.
  expect(Object.keys(parts).filter(name => name.startsWith('ppt/media/slide1'))).toHaveLength(1);
});

it('puts half a point for a px, a border inside its box and a turn in its units', () => {
  const { shapes } = drawnSlide({ background: black, items });
  expect(shapes).toContain('<a:xfrm rot="1800000"><a:off x="1231900" y="698500"/><a:ext cx="6070600" cy="1244600"/>');
  expect(shapes).toContain('sz="2000"');
});

it('reads the gradients of CSS', () => {
  const paint = (color: string) => ({ color, alpha: 1 });
  expect(gradientOf('none', paint)).toBeNull();
  expect(gradientOf('linear-gradient(to right, rgb(1, 2, 3), rgb(4, 5, 6) 40%, rgb(7, 8, 9))', paint)).toEqual({
    angle: 90,
    stops: [
      { color: 'rgb(1, 2, 3)', alpha: 1, at: 0 },
      { color: 'rgb(4, 5, 6)', alpha: 1, at: 0.4 },
      { color: 'rgb(7, 8, 9)', alpha: 1, at: 1 },
    ],
  });
  const slanted = gradientOf('linear-gradient(135deg, rgb(0, 0, 0), rgb(9, 9, 9))', () => black);
  expect(fillXml(slanted)).toContain('<a:lin ang="2700000"');
  // 360 degrees is no angle in the format: it is 0.
  expect(fillXml({ ...slanted, angle: 89.7 })).toContain('<a:lin ang="0"');
  expect(fillXml(gradientOf('radial-gradient(circle, rgb(0, 0, 0), rgb(9, 9, 9))', () => black))).toContain('path="circle"');
});

it('places the colours of a gradient as CSS does', () => {
  const places = (list: string) =>
    (gradientOf(`linear-gradient(90deg, ${list})`, () => black) as { stops: { at: number }[] }).stops.map(stop => stop.at);
  expect(places('#111111 80%, #222222 20%')).toEqual([0.8, 0.8]);
  expect(places('#111111, #222222 60%, #333333, #444444')).toEqual([0, 0.6, 0.8, 1]);
});

it('counts the lines of a list as the page does', () => {
  const count = (list: string) =>
    Array.from(new DOMParser().parseFromString(list, 'text/html').querySelectorAll('li')).map(ordinalOf);
  expect(count('<ol><li>a<li>b</ol>')).toEqual([1, 2]);
  expect(count('<ol start="5"><li>a<li value="9">b<li>c</ol>')).toEqual([5, 9, 10]);
  expect(count('<ol reversed><li>a<li>b<li>c</ol>')).toEqual([3, 2, 1]);
});
