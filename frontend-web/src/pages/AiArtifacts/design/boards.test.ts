import { describe, expect, it } from 'vitest';
import cases from '../../../../../shared/design-board-cases.json';
import { copyOf, designText, finishedBoards, firstDesign, freeBoardId, readDesign, withBoard, withFinished } from './boards';

type Case = {
  name: string;
  html: string | { repeat: string; times: number };
  boards: unknown[];
  problems: { code: string; board?: string }[];
};
const section = (inner: string, id = 'b1') =>
  `<section id="${id}" data-name="A안" data-width="390" data-height="844">${inner}</section>`;
const read = (inner: string) => readDesign(section(inner)).boards[0];

describe('readDesign', () => {
  it.each(cases as Case[])('$name', ({ html, boards, problems }) => {
    const found = readDesign(typeof html === 'string' ? html : html.repeat.repeat(html.times));
    expect(found.boards.map(({ id, name, width, height }) => ({ id, name, width, height }))).toEqual(boards);
    const text = ({ code, board }: { code: string; board?: string }) => JSON.stringify({ code, board });
    expect(new Set(found.problems.map(text))).toEqual(new Set(problems.map(text)));
  });

  it('keeps the fields and the aside of a screen, and nothing that runs or leads away', () => {
    const { html } = read(
      '<aside>메뉴</aside><form action="#a"><select><option>1층</option></select><textarea>글</textarea></form><a href="#x" target="_blank" tabindex="1">링크</a>',
    );
    expect(html).toContain(
      '<aside>메뉴</aside><form><select><option>1층</option></select><textarea>글</textarea></form><a>링크</a>',
    );
  });

  it('shows a board that was hidden', () => {
    expect(readDesign(section('글').replace('<section', '<section hidden')).boards[0].html).toBe(section('글'));
  });
});

it('gives back the same boards when they are written and read again', () => {
  const text = [section('<h1>하나</h1>'), section('<style>#b2 h1{color:red}</style><h1>둘</h1>', 'b2')].join('\n\n');
  expect(designText(readDesign(text).boards)).toBe(text);
});

it('changes the name, size and background of a board, not what is on it', () => {
  const board = withBoard(read('<h1>제목</h1>'), { name: '가로 & 세로', width: 794, background: 'red' });
  expect(readDesign(board.html)).toEqual({ boards: [board], problems: [] });
  expect(board).toMatchObject({ name: '가로 & 세로', width: 794, height: 844 });
  expect(board.html).toContain('background: red');
  expect(board.html).toContain('<h1>제목</h1>');
});

it('copies a board with the rules that name it by its id', () => {
  const style = '#b1{color:#b1b1b1}#b1 .t,p #b1.x{fill:#b1b}@media all{#b1 h1{top:0}}#b10 p{left:0}';
  const copy = copyOf(read(`<style>${style}</style>`), 'b2', 'A안 사본');
  expect(copy).toMatchObject({ id: 'b2', name: 'A안 사본', width: 390 });
  expect(copy.html).toContain('#b2{color:#b1b1b1}#b2 .t,p #b2.x{fill:#b1b}@media all{#b2 h1{top:0}}#b10 p{left:0}');
  // An id can look like a colour.
  const pink = readDesign(section('<style>#fab{color:#fab}p{color:#fab;top:0}</style>', 'fab')).boards[0];
  expect(copyOf(pink, 'b2', 'B').html).toContain('#b2{color:#fab}p{color:#fab;top:0}');
});

it('finds an id that no board has', () => {
  const boards = ['b1', 'b3'].map(id => readDesign(section('', id)).boards[0]);
  expect(freeBoardId(boards)).toBe('b2');
});

it('starts a design by hand with a board that can be saved', () => {
  const { html } = firstDesign({ title: '<행사>', place: '[장소]' });
  expect(readDesign(html).problems).toEqual([]);
  expect(html).toContain('&lt;행사&gt;</h1>');
  expect(html).toContain('[장소]');
});

it('shows an answer up to its last finished board', () => {
  expect(finishedBoards('<section id="b1">')).toBeNull();
  expect(finishedBoards(`${section('글')}<section id="b2">`)).toBe(section('글'));
});

it('puts the finished boards of an answer into the design, and keeps the others', () => {
  const [a, b, c] = ['b1', 'b2', 'b3'].map(id => section(id, id));
  const now = [a, b].join('\n\n');
  expect(withFinished(now, '<section id="b2">')).toBe(now);
  const changed = section('<h1>새</h1>', 'b2');
  expect(withFinished(now, `${changed}\n<section id="b1" data-na`)).toBe([a, changed].join('\n\n'));
  expect(withFinished(now, `${changed}\n${c}`)).toBe([a, changed, c].join('\n\n'));
});
