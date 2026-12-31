import cases from '../../../../shared/design-board-cases.json';
import { boardChanges, editBoards, problemsText, readDesign } from './design-boards';

type Case = {
  name: string;
  html: string | { repeat: string; times: number };
  boards: unknown[];
  problems: { code: string; board?: string }[];
};
const board = (id: string, inner = `<h1>${id}</h1>`) =>
  `<section id="${id}" data-name="${id} 안" data-width="390" data-height="844">${inner}</section>`;
const three = [board('b1'), board('b2'), board('b3')].join('\n\n<!-- 다음 -->\n');

const SIXTY = Array.from({ length: 60 }, (_, at) => `<i a${at}>`).join('');

describe('readDesign', () => {
  it.each(cases as Case[])('$name', ({ html, boards, problems }) => {
    const text = typeof html === 'string' ? html : html.repeat.repeat(html.times);
    const read = readDesign(text);
    expect(read.boards.map(({ id, name, width, height }) => ({ id, name, width, height }))).toEqual(
      boards,
    );
    const told = read.problems.map(({ code, board: at }) => (at ? { code, board: at } : { code }));
    expect(new Set(told.map(item => JSON.stringify(item)))).toEqual(
      new Set(problems.map(({ code, board: at }) => JSON.stringify({ code, board: at }))),
    );
  });

  it('gives the place of each board in the text', () => {
    const { boards } = readDesign(three);
    expect(boards.map(({ start, end }) => three.slice(start, end))).toEqual([
      board('b1'),
      board('b2'),
      board('b3'),
    ]);
  });

  it.each([
    ['tags left open', '<b class="a">'],
    ['tags left open, each different', '<b a1>'],
    ['sections left open', '<section>'],
    ['comments left open', '<!--'],
    ['css addresses left open', '<style>url("'],
    ['paragraphs in formatting', '<i x><p>'],
    ['tables', '<table><a>'],
    ['attributes', 'a1 '],
    ['paragraphs after sixty formatting tags', '<p>글'],
  ])('answers soon on a long text of %s', (name, piece) => {
    const from = Date.now();
    let text = name === 'attributes' ? '<p ' : SIXTY.repeat(Number(name.includes('sixty')));
    for (let at = 0; text.length < 199_000; at += 1) text += piece.replace(/a1|x/, `a${at}`);
    readDesign(text);
    expect(Date.now() - from).toBeLessThan(5000);
  });
});

it('tells an AI the first three reasons in a text that MCP does not cut', () => {
  const html = board('b1', '<video></video><script></script><p @click="a">글</p><iframe></iframe>');
  const text = problemsText(readDesign(html).problems);
  expect(text).toMatch(/^b1: <video> is not allowed\. b1: <script>/);
  expect(text).not.toContain('iframe');
  const long = `${'x'.repeat(200)}`;
  const wordy = [1, 2, 3].map(at => `<my-${long}${at}>`).join('');
  expect(problemsText(readDesign(board('b1', wordy)).problems).length).toBeLessThanOrEqual(280);
});

describe('editBoards', () => {
  const changed = board('b2', '<h1>바뀜</h1>');

  it('puts a changed board in its place and leaves the rest to the letter', () => {
    expect(editBoards(three, { put: changed })).toBe(three.replace(board('b2'), changed));
  });

  it('adds a new board at the end, inside the page that surrounds the boards', () => {
    expect(editBoards(`<body>${three}</body>`, { put: board('b4') })).toBe(
      `<body>${three}\n\n${board('b4')}</body>`,
    );
  });

  it('removes and orders boards', () => {
    const left = editBoards(three, { remove: ['b2'], put: board('b4'), order: ['b4', 'b3', 'b1'] });
    expect(readDesign(left).problems).toEqual([]);
    expect(readDesign(left).boards.map(({ id }) => id)).toEqual(['b4', 'b3', 'b1']);
    expect(left).toContain(board('b1'));
    expect(editBoards(three, { remove: ['b3'] })).toBe(
      [board('b1'), board('b2')].join('\n\n<!-- 다음 -->\n'),
    );
  });

  it.each([
    ['an unknown board', { remove: ['b9'] }, /no board b9, only b1, b2, b3/],
    ['all boards', { remove: ['b1', 'b2', 'b3'] }, /at least one/],
    ['an order without a board', { order: ['b1', 'b2'] }, /b1, b2, b3/],
    ['an order with a board twice', { order: ['b1', 'b2', 'b2'] }, /b1, b2, b3/],
    ['a board both ways', { put: changed, remove: ['b2'] }, /both/],
    ['a board that is refused', { put: board('b2', '<video></video>') }, /<video>/],
    ['no board', { put: '' }, /at least one/],
  ])('refuses %s', (_name, edit, reason) => {
    expect(() => editBoards(three, edit)).toThrow(reason);
  });
});

it('tells which boards changed from the texts', () => {
  const after = editBoards(three, {
    put: board('b2', '<h1>바뀜</h1>') + board('b4'),
    remove: ['b3'],
  });
  expect(boardChanges(three, after)).toEqual({
    changed: [{ id: 'b2', name: 'b2 안' }],
    added: [{ id: 'b4', name: 'b4 안' }],
    removed: [{ id: 'b3', name: 'b3 안' }],
    kept: 1,
  });
});
