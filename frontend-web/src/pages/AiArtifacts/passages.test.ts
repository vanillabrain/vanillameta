import { anchorOf, lettersIn, lettersOfPage, lettersOfSource, plainQuote, rangeOf, sameIn } from './passages';
import { parseMarkdown } from './parseMarkdown';
import { openDocument } from './document/markdown';
import { DOMSerializer } from 'prosemirror-model';
import { schema } from './document/schema';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { MarkdownPage } from './ArtifactMarkdown';

const MD = [
  '# 주간 **보고**',
  '',
  '이번 주 *매출*은 [목표](https://a.kr/x)를 넘었습니다. A &lt; B &amp; C, 별표 \\*는 그대로입니다.',
  '',
  '- 서울 지점',
  '  - 강남 `코드 값`',
  '- [ ] 할 일',
  '',
  '> 인용 첫 줄',
  '> 둘째 줄',
  '',
  '| 지점 | 매출 |',
  '| - | - |',
  '| 서울 | 1,200 |',
  '',
  '```js',
  'const js = 1;',
  '```',
  '',
  '끝 문장입니다. 끝 문장입니다.',
].join('\n');

const read = (markdown: string) => {
  const root = document.createElement('div');
  root.innerHTML = renderToStaticMarkup(createElement(MarkdownPage, { tree: parseMarkdown(markdown) }));
  return root;
};
const written = (markdown: string) => {
  const root = document.createElement('div');
  root.append(DOMSerializer.fromSchema(schema).serializeFragment(openDocument(markdown).doc.content));
  return root;
};
/** Marks these words on the page. */
const mark = (root: Node, from: string, to = from) => {
  const page = lettersOfPage(root);
  const range = document.createRange();
  const first = page.nodes.find(node => node.data.includes(from)) as Text;
  const last = page.nodes.find(node => node.data.includes(to)) as Text;
  range.setStart(first, first.data.indexOf(from));
  range.setEnd(last, last.data.indexOf(to) + to.length);
  return range;
};
const quoteOf = (root: Node, range: Range, markdown = MD) => {
  const page = lettersOfPage(root);
  const letters = lettersOfSource(parseMarkdown(markdown), markdown);
  const there = sameIn(page.text, lettersIn(page, range) as [number, number], letters.text);
  const anchor = there && anchorOf(letters, markdown, there);
  return anchor && typeof anchor === 'object' ? anchor.quote : anchor;
};

it.each([
  ['read', read],
  ['written', written],
])('finds in the Markdown what is marked on the page that is %s, and shows it there again', (_name, draw) => {
  const root = draw(MD);
  const letters = lettersOfSource(parseMarkdown(MD), MD);
  const cases: [string, string, string][] = [
    ['보고', '보고', '보고'],
    ['매출', '목표', '매출*은 [목표'],
    ['A < B & C', 'A < B & C', 'A &lt; B &amp; C'],
    ['별표 *는', '별표 *는', '별표 \\*는'],
    ['서울 지점', '코드 값', '서울 지점\n  - 강남 `코드 값'],
    ['인용 첫', '둘째 줄', '인용 첫 줄\n> 둘째 줄'],
    ['1,200', '1,200', '1,200'],
    ['js = 1', 'js = 1', 'js = 1'],
  ];
  for (const [from, to, quote] of cases) {
    expect(quoteOf(root, mark(root, from, to))).toBe(quote);
    const start = MD.indexOf(quote);
    const shown = rangeOf(lettersOfPage(root), letters, start, start + quote.length);
    expect(shown?.toString().replace(/\s/g, '')).toBe(mark(root, from, to).toString().replace(/\s/g, ''));
  }
});

it('tells two equal sentences apart by where they stand', () => {
  const root = read(MD);
  const range = mark(root, '끝 문장입니다. 끝 문장입니다.');
  range.setStart(range.startContainer, '끝 문장입니다. '.length);
  const page = lettersOfPage(root);
  const letters = lettersOfSource(parseMarkdown(MD), MD);
  const anchor = anchorOf(letters, MD, sameIn(page.text, lettersIn(page, range) as any, letters.text) as any);
  expect(anchor).toMatchObject({ start: MD.lastIndexOf('끝 문장'), quote: '끝 문장입니다.' });
});

it('finds the words again when the page has changed elsewhere, and gives up when they are in two places', () => {
  expect(sameIn('abcdef', [2, 4], 'xxabcdef')).toEqual([4, 6]);
  expect(sameIn('abcd', [1, 2], 'bbabcd')).toEqual([3, 4]);
  expect(sameIn('ab', [0, 2], 'abab')).toBeNull();
  expect(sameIn('abc', [0, 3], 'abd')).toBeNull();
});

it('refuses what is too long', () => {
  const long = '가'.repeat(2100);
  expect(anchorOf(lettersOfSource(parseMarkdown(long), long), long, [0, 2100])).toBe('long');
});

it('shows a quote without the signs of Markdown', () => {
  expect(plainQuote('매출*은 [목표](https://a.kr)를 **넘었다**\n- 둘 | 셋 snake_case \\*')).toBe(
    '매출은 목표를 넘었다 둘 셋 snake_case *',
  );
});

it.each([
  ['가&nbsp;나 다', '나'],
  ['가 &nbsp;나 &amp; 다', '나'],
  ['```html\n<p>a &nbsp; bcd</p>\nhello world\n```', 'world'],
  ['글 `a &nbsp; bcd`', 'bcd'],
])('finds a word behind a space that is written as a sign: %s', (markdown, word) => {
  const root = read(markdown);
  expect(quoteOf(root, mark(root, word), markdown)).toBe(word);
});

it('finds a sign that is written as an entity after a space in the Markdown', () => {
  const markdown = 'A &lt; B';
  const root = read(markdown);
  expect(quoteOf(root, mark(root, '<'), markdown)).toBe('&lt;');
  expect(quoteOf(root, mark(root, 'A < B'), markdown)).toBe('A &lt; B');
});

it('keeps the exact source of a code block, where entities are written out', () => {
  const markdown = '```\n&lt; bcd\n```';
  const root = read(markdown);
  expect(quoteOf(root, mark(root, '&'), markdown)).toBe('&');
  expect(quoteOf(root, mark(root, 'bcd'), markdown)).toBe('bcd');
});
