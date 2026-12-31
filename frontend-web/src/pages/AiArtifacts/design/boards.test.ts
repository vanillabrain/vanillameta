import { describe, expect, it } from 'vitest';
import { readDeck } from '../slides/deck';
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

it('copies a board with long rules in a moment', () => {
  const board = read(`<style>${'#b1 '.repeat(45_000)}</style>`);
  const from = performance.now();
  expect(copyOf(board, 'b2', 'B').html).toContain('#b1 #b1');
  expect(performance.now() - from).toBeLessThan(1000);
});

describe('a name that every form or page has a property of', () => {
  const blank = document.implementation.createHTMLDocument('');
  const names = new Set<string>();
  for (const owner of [blank.createElement('form'), blank]) for (const name in owner) names.add(name);

  it.each([
    ['a field', (name: string) => `<form action="#"><input name="${name}"><p>글</p></form>`],
    ['the id of a field', (name: string) => `<form action="#"><select id="${name}"></select><p>글</p></form>`],
    ['a form', (name: string) => `<form action="#" name="${name}"><p>글</p></form>`],
    ['a picture', (name: string) => `<form action="#"><img name="${name}" alt=""><p>글</p></form>`],
  ])(
    'does no harm on %s',
    (_of, inner) => {
      expect(names.size).toBeGreaterThan(200);
      for (const name of Array.from(names)) {
        const { boards, problems } = readDesign(section(inner(name)));
        expect({ name, problems, count: boards.length }).toEqual({ name, problems: [], count: 1 });
        // Whoever reads the board again gets the form, and not the field in the place of what the form is asked for.
        const page = new DOMParser().parseFromString(boards[0].html, 'text/html');
        expect({ name, words: page.querySelector('form').querySelector('p').textContent }).toEqual({ name, words: '글' });
        expect(page.querySelector('form').hasAttribute('action')).toBe(false);
        const given = Array.from(page.querySelectorAll('[name], select'), item => item.getAttribute('name') ?? item.id);
        expect(given).toEqual([`${name}_`]);
        expect(readDesign(boards[0].html).boards[0].html).toBe(boards[0].html);
      }
    },
    30_000,
  );

  it('keeps a group of radios, and the rules and labels of a field', () => {
    const { html } = read(
      `<style>#title{color:red}input[name="method"]{top:0}h1{color:#title}</style><form><input type="radio" name="method" checked><input type="radio" name="method"><label for="title">제목</label><input id="title" name="email"></form><h1 id="body">글</h1>`,
    );
    expect(html).toContain('#title_{color:red}input[name="method_"]{top:0}h1{color:#title}');
    expect(html.match(/name="method_"/g)).toHaveLength(3);
    expect(html).toContain('<label for="title_">제목</label><input id="title_" name="email">');
    expect(html).toContain('<h1 id="body">');
  });
});

it('gives the new name of a field to every rule that calls it by its name', () => {
  const was = (name: string) =>
    `label[for="${name}"]{top:0}[ id = '${name}' ]{top:0}[name = "${name}"]{top:0}[NAME=${name}]{top:0}[name~="${name}" i]{top:0}`;
  const { html } = read(`<style>${was('title')}[name="titles"]{top:0}</style><form><input id="title" name="title"></form>`);
  expect(html).toContain(`<style>${was('title_')}[name="titles"]{top:0}</style>`);
});

it('takes an empty style for none', () => {
  expect(read('<p style="">글</p><svg style=""></svg>').html).toBe(section('<p>글</p><svg></svg>'));
});

it('leaves out only the shape whose address nobody can count', () => {
  const plain = '<use href="#a"></use>';
  const both = `<svg><g id="a"></g>${plain}<use href="#a%62"></use></svg>`;
  expect(readDeck(`<section>${both}</section>`).slides).toEqual([`<section><svg><g id="a"></g>${plain}</svg></section>`]);
});

it('leaves out shapes that are drawn again without end', () => {
  const again = '<svg><g id="a"><use href="#a"></use></g></svg>';
  expect(read(again).html).toBe(section('<svg><g id="a"></g></svg>'));
  expect(readDeck(`<section>${again}</section>`).slides).toEqual(['<section><svg><g id="a"></g></svg></section>']);
  const once = '<svg><rect id="a"></rect><use href="#a"></use></svg>';
  expect(read(once).html).toBe(section(once));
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
