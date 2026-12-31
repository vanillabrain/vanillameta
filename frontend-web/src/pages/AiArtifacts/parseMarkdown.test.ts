import { expect, it } from 'vitest';
import { checkSize, parseMarkdown } from './parseMarkdown';

const row = (columns: number, cell: string) => `|${`${cell}|`.repeat(columns)}\n`;
const address = `[a]: https://x.example/${'u'.repeat(5000)}\n\n`;

// Each of these is far below the 200,000 characters that the server accepts, and once held or crashed the tab.
it.each([
  ['a table that gets a cell for every column', row(1000, 'h') + row(1000, '-') + 'a\n'.repeat(5000)],
  ['a long address that many links repeat', address + '[a] '.repeat(5000)],
  ['a long address inside a quote', `> ${address}${'[a] '.repeat(5000)}`],
  [
    'a long Korean address that many images show',
    `[a]: https://x.example/${'한'.repeat(10_000)}\n\n${'![][a] '.repeat(480)}`,
  ],
  ['a long list', '-\n'.repeat(30_000)],
  ['many blocks of code', '    x\n#\n'.repeat(24_000)],
  ['many references to one footnote', '[^1]'.repeat(20_000) + '\n\n[^1]: note'],
])('refuses %s', (_name, markdown) => {
  expect(() => parseMarkdown(markdown)).toThrow('too large');
});

it('takes a table that fills a whole document', () => {
  const line = '| 2026-12-01 | 서울 | 1,234,000 | +3.2% | 정상 |\n';
  const table = row(5, ' 구분 ') + row(5, '---') + line.repeat(4300);
  expect(table.length).toBeGreaterThan(190_000);
  expect(() => parseMarkdown(table)).not.toThrow();
});

it('takes a table with three shared links in every row', () => {
  const table = row(3, 'h') + row(3, '---') + row(3, ' [order][a] ').repeat(4000);
  expect(() => parseMarkdown(`[a]: https://x.example/${'u'.repeat(100)}\n\n${table}`)).not.toThrow();
});

it('checks a text that is too large before it is drawn', () => {
  expect(() => checkSize(row(1000, 'h') + row(1000, '-') + 'a\n'.repeat(5000))).toThrow('too large');
  expect(() => checkSize('| 가 |\n| - |\n| 1 |\n')).not.toThrow();
});
