import { afterEach, expect, it, vi } from 'vitest';
import { shapeOf } from '../design/shape';
import { readSlide } from './deck';
import {
  changeTable,
  insert,
  objectOf,
  objectsOf,
  resizeShape,
  slideText,
  snapped,
  styleText,
  textBoxAt,
  textBoxes,
  tidyTyped,
  toLayer,
  writtenOf,
} from './edit';

afterEach(() => {
  document.body.innerHTML = '';
  delete document.documentElement.dataset.surface;
  vi.restoreAllMocks();
});
const draw = (inside: string) => {
  document.body.innerHTML = `<section>${inside}</section>`;
  return document.body.firstElementChild as HTMLElement;
};
const at = (selector: string) => document.querySelector<HTMLElement>(selector);

it('takes a press for the whole drawing, the whole table or the box around the words', () => {
  const section = draw('<h1>큰 <b>글</b></h1><svg><g><path/></g></svg><table><tbody><tr><td>칸</td></tr></tbody></table>');
  expect(objectOf(at('b'), section)).toBe(at('h1'));
  expect(objectOf(at('path'), section)?.tagName).toBe('svg');
  expect(objectOf(at('td'), section)).toBe(at('table'));
  expect(objectOf(section, section)).toBeNull();
});

it('types in the box that was pressed, and in none when there are several', () => {
  const section = draw(
    '<div id="card"><h2>가</h2><p>나</p></div><div id="one"><p>다</p></div><div id="empty"></div><div id="new"><br></div>',
  );
  expect(textBoxes(section).map(box => box.textContent)).toEqual(['가', '나', '다']);
  expect(textBoxAt(at('#card'), section)).toBeNull();
  expect(textBoxAt(at('#one'), section)).toBe(at('#one p'));
  expect(textBoxAt(at('#empty'), section)).toBe(at('#empty'));
  // A new cell of a table holds a line that nobody sees.
  expect(textBoxAt(at('#new'), section)).toBe(at('#new'));
});

it('sets a style on every box with words, over what words inside had of their own', () => {
  const section = draw('<div><p>가 <span style="color: red">나</span></p><p>다</p></div>');
  styleText(at('div'), 'color', 'blue');
  expect(Array.from(section.querySelectorAll('p')).map(box => box.style.color)).toEqual(['blue', 'blue']);
  expect(at('span').style.color).toBe('inherit');
  styleText(at('div'), 'fontSize', '40px');
  expect(at('span').style.fontSize).toBe('inherit');
});

it('changes rows and columns at the cell, and never empties a table', () => {
  draw(
    '<table><thead><tr><th>가</th><th>나</th></tr></thead><tbody><tr><td class="x">1</td><td>2</td></tr></tbody></table>',
  );
  const table = at('table') as HTMLTableElement;
  const look = () => Array.from(table.rows).map(row => Array.from(row.cells).map(cell => cell.tagName + cell.textContent));
  changeTable(table, table.rows[0].cells[0], 'addColumn');
  expect(look()).toEqual([
    ['TH가', 'TH', 'TH나'],
    ['TD1', 'TD', 'TD2'],
  ]);
  changeTable(table, table.rows[0].cells[0], 'addRow');
  expect(look()[1]).toEqual(['TD', 'TD', 'TD']);
  expect(table.rows[1].cells[0].className).toBe('x');
  expect(table.tHead.rows).toHaveLength(1);
  changeTable(table, table.rows[2].cells[1], 'removeColumn');
  changeTable(table, table.rows[2].cells[1], 'removeRow');
  expect(look()).toEqual([
    ['TH가', 'TH나'],
    ['TD', 'TD'],
  ]);
  changeTable(table, null, 'removeRow');
  expect(changeTable(table, null, 'removeRow')).toBe(false);
  changeTable(table, null, 'removeColumn');
  expect(changeTable(table, null, 'removeColumn')).toBe(false);
  expect(look()).toEqual([['TH가']]);
});

it('puts new things before the notes, over what lies on top, and not onto each other', () => {
  const section = draw('<p style="position: relative; z-index: 3">가</p><aside>메모</aside>');
  const first = insert(section, 'rect');
  const second = insert(section, 'rect');
  expect(section.lastElementChild.tagName).toBe('ASIDE');
  expect(Number(first.style.zIndex)).toBeGreaterThan(3);
  expect([second.style.left, second.style.top]).not.toEqual([first.style.left, first.style.top]);
  toLayer(second, 'back');
  expect(Number(second.style.zIndex)).toBeLessThan(0);
});

it('writes what was typed so that it reads back the same', () => {
  const section = draw('<h1 contenteditable="true">가<div>나</div><div>다</div></h1><p>글<br></p>');
  tidyTyped(at('h1'));
  tidyTyped(at('p'));
  const text = slideText(section, true);
  expect(text).toBe('<section hidden=""><h1>가<br>나<br>다</h1><p>글</p></section>');
  expect(readSlide(text).outerHTML).toBe(text);
});

it('pulls a box to a near edge and shows the line, and leaves a far one alone', () => {
  const box = { x: 124, y: 400, width: 100, height: 33 };
  expect(snapped(box, [])).toEqual({ dx: 4, dy: 0, guides: [{ x: 128 }] });
  expect(snapped({ ...box, x: 300 }, [{ x: 306, y: 900, width: 700, height: 40 }])).toEqual({
    dx: 6,
    dy: 0,
    guides: [{ x: 306 }],
  });
});

it('leaves the columns of a table with joined cells alone, and its rows when they are joined too', () => {
  draw('<table><tbody><tr><td colspan="2">가</td></tr><tr><td>1</td><td>2</td></tr></tbody></table>');
  const table = at('table') as HTMLTableElement;
  expect(changeTable(table, null, 'removeColumn')).toBe(false);
  expect(changeTable(table, null, 'addRow')).toBe(true);
  expect(Array.from(table.rows).map(row => row.cells.length)).toEqual([1, 2, 2]);
  table.rows[1].cells[0].rowSpan = 2;
  expect(changeTable(table, null, 'removeRow')).toBe(false);
});

it('goes through everything on a slide for the keyboard, and not into the notes', () => {
  const section = draw(
    '<div><h2>가 <b>나</b></h2><p>다</p></div><div id="shape"></div><svg><path/></svg><table><tbody><tr><td>칸</td></tr></tbody></table><aside><p>메모</p></aside>',
  );
  expect(objectsOf(section).map(item => item.tagName)).toEqual(['H2', 'P', 'DIV', 'svg', 'TABLE']);
});

/** jsdom lays nothing out: a box is where its styles put it, and a fixed table is as wide as its columns at least. */
const layOut = () =>
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function rect(this: HTMLElement) {
    const px = (value: string) => parseFloat(value) || 0;
    const { left, top, width, height } = this.style;
    const columns = Array.from(this.querySelectorAll('col'), col => px(col.style.width));
    const wide = Math.max(
      px(width),
      columns.reduce((sum, col) => sum + col, 0),
    );
    return new DOMRect(px(left), px(top), wide, px(height) || 40);
  });

it('makes a table with fixed columns narrower, and all of it comes back', () => {
  document.documentElement.dataset.surface = 'board';
  layOut();
  draw(
    '<table style="position: absolute; table-layout: fixed; width: 300px"><colgroup><col style="width: 100px"><col style="width: 200px"></colgroup><tbody><tr><td>1</td><td>2</td></tr></tbody></table>',
  );
  const table = at('table');
  table.querySelectorAll('col').forEach(col => {
    Object.defineProperty(col, 'offsetWidth', { get: () => parseFloat(col.style.width) });
  });
  const before = table.outerHTML;
  const restore = writtenOf(table);
  const from = shapeOf(table);
  resizeShape(table, from, { width: 150, height: from.height });
  expect(shapeOf(table).width).toBe(150);
  expect(Array.from(table.querySelectorAll('col'), col => col.style.width)).toEqual(['50px', '100px']);
  restore();
  expect(table.outerHTML).toBe(before);
});

type Place = { x: number; y: number; width: number; height: number };
const covered = (one: DOMRect, other: DOMRect) =>
  Math.max(0, Math.min(one.right, other.right) - Math.max(one.left, other.left)) *
  Math.max(0, Math.min(one.bottom, other.bottom) - Math.max(one.top, other.top));
/** A board as large as a poster, with a background that fills it. */
const poster = (inside = '') => {
  document.documentElement.dataset.surface = 'board';
  layOut();
  const section = draw(`<div style="width: 1080px; height: 1350px"></div>${inside}`);
  Object.assign(section.dataset, { width: '1080', height: '1350' });
  return section;
};
const middle = ({ left, top, width, height }: DOMRect) => [left + width / 2, top + height / 2].map(Math.round);

it('puts new things near the middle of what is seen of a board, onto nothing that is there', () => {
  const words = '<h1 style="left: 96px; top: 560px; width: 888px; height: 200px">제목</h1>';
  const section = poster(words);
  const there = [at('h1').getBoundingClientRect()];
  for (const kind of ['rect', 'ellipse', 'image'] as const) {
    const box = insert(section, kind, { width: 200, height: 200 }).getBoundingClientRect();
    expect(there.map(other => covered(box, other))).toEqual(there.map(() => 0));
    expect([box.left >= 0, box.top >= 0, box.right <= 1080, box.bottom <= 1350]).toEqual([true, true, true, true]);
    there.push(box);
  }
  // Free, it is the middle itself, also when only a part is seen.
  const seen: Place = { x: 300, y: 900, width: 400, height: 300 };
  expect(middle(insert(poster(), 'ellipse', { seen }).getBoundingClientRect())).toEqual([500, 1050]);
  expect(middle(insert(poster(), 'rect').getBoundingClientRect())).toEqual([540, 675]);
});

it('hides as little as it can where nothing is free', () => {
  const seen: Place = { x: 300, y: 900, width: 400, height: 300 };
  const section = poster();
  const [first, second] = [0, 1].map(() => insert(section, 'rect', { seen }).getBoundingClientRect());
  expect(covered(first, second)).toBeLessThan(first.width * first.height * 0.7);
  const [x, y] = middle(second);
  expect([x >= 300, x <= 700, y >= 900, y <= 1200]).toEqual([true, true, true, true]);
});
