import { DefaultTreeAdapterTypes, parse, serializeOuter } from 'parse5';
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
    ['quotes left open', '<p title=">'],
    ['ends of nothing', '</b></section>'],
    ['attributes', 'a1 '],
    ['paragraphs', '<p>글'],
    ['formatting tags', '<b a1>글</b>'],
    ['tables', '<table><tr><td>1</table>'],
    ['rules', '<style>p{background:url("#a")}</style>'],
    ['css functions left open', '<style>src('],
    ['css escapes', '<style>\\75 '],
    ['drawings of one shape', '<svg><use href="#a1"/></svg>'],
  ])('takes time only in step with the number of %s', (name, piece) => {
    const textOf = (length: number) => {
      let text = name === 'attributes' ? '<p ' : '';
      for (let at = 0; text.length < length; at += 1) text += piece.replace('a1', `a${at}`);
      return name === 'attributes' ? `${text}></p>` : text;
    };
    expect(growthOf(textOf)).toBeLessThan(8);
  });

  // Half of the text is one long piece, and the other half would have it read again and again.
  it.each<[string, number, (long: string, many: (piece: string) => string) => string]>([
    ['one css name', 6_000, (long, many) => `<style>-${long}(${many('""')}</style>`],
    ['a style', 6_000, (long, many) => `<p><b style="${long}">${many('<p>x</p>')}</b></p>`],
    [
      'an address',
      6_000,
      (long, many) =>
        `<svg><g id="g"><use href="#${long.replace(/a{7}/g, '%41%ff-')}"/></g>${many(
          '<use href="#g"/>',
        )}</svg>`,
    ],
    ['a table', 49_000, (_long, many) => `<table>${many('<br>x')}${many('<br>y')}</table>`],
    ['a page', 6_000, (_long, many) => many('<body a1>') + many('<body b1>')],
  ])('takes time only in step with the length of %s', (_name, size, make) => {
    const textOf = (length: number) => {
      const many = (piece: string) =>
        Array.from({ length: Math.floor(length / 2 / (piece.length + 3)) }, (_, at) =>
          piece.replace(/1/, String(at)),
        ).join('');
      return board('b1', make('a'.repeat(length / 2), many));
    };
    expect(growthOf(textOf, size)).toBeLessThan(8);
  });

  const growthOf = (textOf: (length: number) => string, size = 49_000) => {
    const texts = [textOf(size), textOf(4 * size)];
    const least = [Infinity, Infinity];
    // Four times the text: 4 when the time is in step, 16 when each part is compared with all the others.
    const growth = () => least[1] / least[0];
    // Other work on the machine only adds time, so the least of a few tries counts.
    for (let turn = 0; turn < 12 && (turn < 1 || growth() > 8); turn += 1)
      texts.forEach((text, at) => {
        const from = performance.now();
        readDesign(text);
        least[at] = Math.min(least[at], performance.now() - from);
      });
    return growth();
  };

  it('stops at formatting that would be made again in every paragraph', () => {
    const [open, close] = [SIXTY, '</i>'.repeat(60)];
    const text = `<p>${open}<div>${'<p>글'.repeat(40_000)}</div>${close}</p>`;
    expect(problemsText(readDesign(board('b1', text)).problems)).toMatch(/around many other <p>/);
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

  it('keeps the tabs, line ends and spaces of the boards and gaps that nobody named', () => {
    const one = board('b1', '\r\n\t<p class = a >하나  </P>\r\n<br/>&nbsp;\u00a0\t');
    const last = board('b3', '\t<svg  viewBox="0 0 1 1" />\r\n');
    const html = `\r\n${one}\r\n\t<!--\t다음 -->\r\n${board('b2')} \t\r\n${last}\t\r\n`;
    expect(editBoards(html, { put: changed })).toBe(html.replace(board('b2'), changed));
  });

  it('refuses a board that would swallow or change the boards after it, and names it', () => {
    const bad = {
      '<p>신청</p><select><option>서울': 'b2: <select> is not closed',
      '<table><tr><td>1': 'b2: <table> is not closed',
      '<h1><b>봄</h1>': 'b2: <b> is not closed',
      '<form><p>x</p>': 'b2: <form> is not closed',
    };
    for (const [inner, reason] of Object.entries(bad)) {
      expect(() => editBoards(three, { put: board('b2', inner) })).toThrow(reason);
      expect(problemsText(readDesign(board('b2', inner)).problems)).toContain(reason);
    }
  });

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
    ['an order with two ids in one', { order: ['b1,b2', 'b3'] }, /b1, b2, b3/],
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
    reordered: false,
  });
  const turned = editBoards(three, { order: ['b1', 'b3', 'b2'] });
  expect(boardChanges(three, turned)).toMatchObject({ changed: [], kept: 3, reordered: true });
});

/** Always the same numbers, so that a failure can be repeated. */
function numbers(seed: number) {
  let state = seed;
  return (below: number) => {
    state = (state * 48271) % 2147483647;
    return state % below;
  };
}

it('never changes or loses a good board beside a broken one without refusing it', () => {
  const tags =
    'b a i p p div li ul table tr td caption select option form button svg title style textarea h1 ruby rt'.split(
      ' ',
    );
  const odd =
    '글 < " \' <!-- --> <a/> <br> </p> </br> <![CDATA[ ]]> <p/title="> </section> <frameset>'.split(
      ' ',
    );
  const good = (id: string) =>
    board(
      id,
      '<form style="color:red"><p>it\'s "x" --><a>y</a></form><style>p{top:0}</style><!-- z -->',
    );
  const drawn = (html: string) => {
    const body = (parse(html).childNodes[0] as DefaultTreeAdapterTypes.Element).childNodes[1];
    return (body as DefaultTreeAdapterTypes.Element).childNodes
      .filter(node => node.nodeName === 'section')
      .map(node => serializeOuter(node as DefaultTreeAdapterTypes.Element));
  };
  const alone = drawn(good('b3'))[0];
  let accepted = 0;
  for (let seed = 1; seed <= 4000; seed += 1) {
    const next = numbers(seed * 7919);
    const grow = (depth: number): string => {
      if (!depth || !next(4)) return next(8) ? '글' : odd[next(odd.length)];
      const tag = tags[next(tags.length)];
      const inner = Array.from({ length: 1 + next(2) }, () => grow(depth - 1)).join('');
      return `<${tag}>${inner}${next(12) ? `</${tag}>` : ''}`;
    };
    const broken = grow(1 + next(6));
    const html = [good('b1'), board('b2', broken), good('b3')].join('\n');
    const { boards, problems } = readDesign(html);
    if (problems.length) continue;
    accepted += 1;
    const ids = boards.map(({ id }) => id);
    expect({ broken, ids, last: drawn(html)[2] }).toEqual({
      broken,
      ids: ['b1', 'b2', 'b3'],
      last: alone,
    });
  }
  expect(accepted).toBeGreaterThan(500);
});
