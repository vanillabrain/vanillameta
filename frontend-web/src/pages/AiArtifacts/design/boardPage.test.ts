import { expect, it } from 'vitest';
import { slidePage } from '../slides/slidePage';
import { boardPage, putFaces } from './boardPage';
import { DESIGN_FONTS } from './rules';
import { facesOf } from './fontFiles';

const size = { width: 390, height: 844 };
const policyOf = (page: string) => /http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(page)[1];

it('lets a board load nothing but the fonts of the app', () => {
  expect(policyOf(boardPage(size))).toBe(
    `default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src ${window.location.origin}/; form-action 'none'`,
  );
});

it('gives a board its size, and tells shared code that it is one', () => {
  const page = boardPage(size, { reader: true });
  expect(page).toContain('width:390px!important;height:844px!important');
  expect(page).toContain('<html lang="ko" data-surface="board">');
  expect(page).toContain('pointer-events:none');
  // An editor finds a field by the place that is pressed.
  expect(boardPage(size)).not.toContain('pointer-events:none');
  // On a slide it holds the notes. On a board it is a part of the screen that is drawn.
  expect(page).not.toContain('aside');
  expect(slidePage('')).toContain('aside{display:none!important}');
  expect(slidePage('')).not.toContain('data-surface');
});

it('puts in the fonts that a board names, once', async () => {
  const page = document.implementation.createHTMLDocument();
  await putFaces(page, '<p>글</p>');
  expect(page.querySelectorAll('style')).toHaveLength(0);
  const named = `<p style="font-family: 'Gowun Batang', serif">글</p>`;
  await Promise.all([putFaces(page, named), putFaces(page, named)]);
  await putFaces(page, `${named}<style>p{font-family:jua}</style>`);
  expect(Array.from(page.querySelectorAll<HTMLElement>('style'), style => style.dataset.faces)).toEqual([
    'Gowun Batang',
    'Jua',
  ]);
});

it.each(DESIGN_FONTS)('has the files of $name in every weight', ({ family, weights }) => {
  const rules = facesOf(family);
  expect(rules).toContain(`font-family: '${family}'`);
  expect(Array.from(new Set(rules.match(/font-weight: \d+/g)))).toEqual(weights.map(weight => `font-weight: ${weight}`));
  // Cut into pieces by letters, so that a board loads only those that it draws.
  expect(rules.match(/unicode-range/g).length).toBe(rules.match(/@font-face/g).length);
  expect(rules.match(/url\([^)]*/g).every(address => address.startsWith(`url("${window.location.origin}/`))).toBe(true);
});
