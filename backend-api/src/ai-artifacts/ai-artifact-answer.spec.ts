import {
  CHANGE_MARKS,
  ArtifactDraftEvent,
  ArtifactDraftReader,
  parseArtifactAnswer,
  parseArtifactEdit,
  parseReplyOnly,
  replyOf,
  takeProposal,
} from './ai-artifact-answer';

const HTML = '<h1>설문</h1>\n<pre>\n```\ncode\n```\n</pre>';
const html = (html: string) => ({ kind: 'html', title: '설문', content: { html } });
const doc = (markdown: string) => ({ kind: 'document', title: '설문', content: { markdown } });

const change = (find: string, replace: string) =>
  `<<<<<<< FIND\n${find}\n======= REPLACE WITH\n${replace}\n>>>>>>> END`;

describe('an answer that changes a design', () => {
  const board = (id: string, inner = `<h1>${id}</h1>`) =>
    `<section id="${id}" data-name="${id} 안" data-width="390" data-height="844">${inner}</section>`;
  const three = [board('b1'), board('b2'), board('b3')].join('\n\n<!-- 다음 -->\n');
  const edit = (body: string, current = three) =>
    parseArtifactEdit(`kind: design\ntitle: 설문\n---\n${body}`, { title: '설문', body: current })
      ?.content.html as string | undefined;

  it('puts one changed board in its place and keeps the others to the letter', () => {
    const changed = board('b2', '<h1>바뀜</h1>');
    expect(edit(changed)).toBe(three.replace(board('b2'), changed));
    expect(edit(`\`\`\`html\n${changed}\n\`\`\``)).toBe(three.replace(board('b2'), changed));
  });

  it('takes boards away and adds new ones', () => {
    const gone = '<section id="b1" data-remove></section>';
    expect(edit(gone)).toBe([board('b2'), board('b3')].join('\n\n<!-- 다음 -->\n'));
    expect(edit(`${gone}\n${board('b4')}`)).toMatch(/id="b2"[\s\S]*id="b3"[\s\S]*id="b4"/);
    expect(() => edit('<section id="b9" data-remove></section>')).toThrow('no board b9');
  });

  it('takes the order of an answer that names every board', () => {
    const order = edit([board('b3'), board('b1'), board('b2')].join('\n')).match(/id="b\d"/g);
    expect(order).toEqual(['id="b3"', 'id="b1"', 'id="b2"']);
  });

  it('changes lines of a design that was saved with other line ends, and no line end', () => {
    const windows = three.replace(/<h1>/g, '<b>x</b>\n<h1>').replace(/\n/g, '\r\n');
    expect(edit(change('<b>x</b>\n<h1>b2</h1>', '<b>x</b>\n<h1>바뀜</h1>'), windows)).toBe(
      windows.replace('<h1>b2</h1>', '<h1>바뀜</h1>'),
    );
  });

  it('gives the reason when a board cannot be used, and nothing for a remark', () => {
    expect(() => edit(board('b2', '<video></video>'))).toThrow('b2: <video> is not allowed');
    const full = board('b2').replace('<section', '<section data-remove');
    expect(() => edit(full)).toThrow('b2: a <section> with data-remove must be empty');
    expect(edit('제목만 바꿨습니다.')).toBeUndefined();
  });
});

describe('parseArtifactEdit', () => {
  const PAGE = '<style>\n  a { color: red }\n  b { color: red }\n</style>\n<p>$1 요금</p>\n';
  const edit = (body: string, current = PAGE) =>
    parseArtifactEdit(`kind: html\ntitle: 설문\n---\n${body}`, { title: '설문', body: current });

  it('makes every change and leaves the rest as it was, down to the spaces', () => {
    const blocks = [
      change('<p>$1 요금</p>', "<p>$& $' 무료</p>"),
      change('  a { color: red }', '  a { color: green }'),
    ];
    const made = html(
      PAGE.replace('a { color: red', 'a { color: green').replace('$1 요금', () => "$& $' 무료"),
    );
    expect(edit(blocks.join('\n'))).toEqual(made);
    expect(edit(`\`\`\`\n${blocks.join('\n\n')}\n\`\`\`\n\n바꿨습니다.`)).toEqual(made);
    expect(edit(blocks.join('\n').replace(/\n/g, '\r\n'), PAGE.replace(/\n/g, '\r\n'))).toEqual(
      made,
    );
  });

  it('removes a text for an empty replacement', () => {
    expect(edit('<<<<<<< FIND\n<p>$1 요금</p>\n======= REPLACE WITH\n>>>>>>> END')).toEqual(
      html(PAGE.replace('<p>$1 요금</p>\n', '')),
    );
  });

  it.each([
    ['is not there', change('<p>없음</p>', 'x')],
    ['is there twice', change('{ color: red }', 'x')],
    ['is empty', change('', 'x')],
    ['fits only for the first block', `${change('<p>$1 요금</p>', 'x')}\n${change('없음', 'x')}`],
    ['overlaps another', `${change('$1 요금', 'x')}\n${change('<p>$1 요금</p>', 'y')}`],
    ['is not finished', `${change('$1 요금', 'x')}\n<<<<<<< FIND\n<style>`],
    ['has no replacement', '<<<<<<< FIND\n<style>\n>>>>>>> END'],
  ])('makes no change at all when a text %s', (_, body) => {
    expect(edit(body)).toBeNull();
  });

  it.each([
    ['after a remark', (block: string) => `바꾼 곳입니다.\n\n${block}`],
    ['after a fence and a blank line', (block: string) => `\`\`\`html\n\n${block}\n\`\`\``],
    ['after a tag', (block: string) => `<body>\n${block}`],
    ['with a sign too many', (block: string) => block.replace('<<<<<<<', '<<<<<<<<')],
  ])('makes changes that come %s, and never saves the blocks as the page', (_, around) => {
    const block = change('<p>$1 요금</p>', '<p>무료</p>');
    expect(edit(around(block))).toEqual(html(PAGE.replace('$1 요금', '무료')));
    expect(edit(around(block.replace('\n>>>>>>> END', '')))).toBeNull();
  });

  it('takes the bare middle mark of a merge conflict, unless it may be a heading', () => {
    const bare = (find: string) => change(find, '<p>무료</p>').replace(' REPLACE WITH', '');
    expect(edit(bare('<p>$1 요금</p>'))).toEqual(html(PAGE.replace('$1 요금', '무료')));
    expect(edit(bare('요금\n======='), '요금\n=======\n글')).toBeNull();
  });

  it('keeps a table whole when one of its rows is removed', () => {
    const table = '| a | b |\n|---|---|\n| x | 1 |\n| y | 2 |\n| z | 3 |';
    const removed = parseArtifactEdit(
      'kind: document\ntitle: 설문\n---\n<<<<<<< FIND\n| y | 2 |\n======= REPLACE WITH\n\n>>>>>>> END',
      { title: '설문', body: table },
    );
    expect(removed).toEqual(doc(table.replace('| y | 2 |\n', '')));
  });

  it('takes a header alone as a new title, and asks again when the title is the same', () => {
    const titled = (title: string) =>
      parseArtifactEdit(`kind: html\ntitle: ${title}\n---\n`, { title: '설문', body: PAGE });
    expect(titled('새 제목')).toEqual({ ...html(PAGE), title: '새 제목' });
    expect(titled('설문')).toBeNull();
  });

  it.each([
    ['a remark', '\n제목만 바꿨습니다.'],
    ['a remark that names a tag', '제목만 바꿨습니다. <title>은 그대로입니다.'],
    ['the end of a fence and a remark', '```\n\n제목만 바꿨습니다.'],
    ['marks of another tool', '<<<<<<< SEARCH\n<p>\n=======\n<b>\n>>>>>>> REPLACE'],
  ])('never saves %s as the page', (_, body) => {
    expect(edit(body)).toBeNull();
  });

  it.each(['```', '---'])('takes a header followed by %s alone as a new title', rest => {
    const answer = `\`\`\`\nkind: html\ntitle: 새 제목\n---\n${rest}`;
    expect(parseArtifactEdit(answer, { title: '설문', body: PAGE })).toEqual({
      ...html(PAGE),
      title: '새 제목',
    });
  });

  it('asks again before a document shrinks to a line that is not in it, and then takes it', () => {
    const current = { title: '설문', body: '# 회의록\n\n' + '- 결정한 내용입니다.\n'.repeat(20) };
    const answer = 'kind: document\ntitle: 설문\n---\n한 줄 요약입니다.';
    expect(parseArtifactEdit(answer, current)).toBeNull();
    expect(parseArtifactEdit(answer, current, true)).toEqual(doc('한 줄 요약입니다.'));
  });

  it.each([
    [
      'after a row',
      '| x | 1 |\n| y | 2 |',
      ['| x | 1 |', ''],
      ['| x | 9 |'],
      '| x | 9 |\n| y | 2 |',
    ],
    [
      'before a row',
      '| x | 1 |\n| y | 2 |',
      ['', '| y | 2 |'],
      ['| y | 9 |'],
      '| x | 1 |\n| y | 9 |',
    ],
    ['after a removed row', '| x |\n| y |\n\n글', ['| y |', ''], [], '| x |\n\n글'],
    ['on both sides', '# 가\n\n글', ['# 가', ''], ['# 나', ''], '# 나\n\n글'],
  ])('joins no lines for a blank line copied %s', (_, body, find, replace, made) => {
    const block = ['<<<<<<< FIND', ...find, '======= REPLACE WITH', ...replace, '>>>>>>> END'];
    const answer = `kind: document\ntitle: 설문\n---\n${block.join('\n')}`;
    expect(parseArtifactEdit(answer, { title: '설문', body })).toEqual(doc(made));
  });

  it('takes a whole document that now shows a merge conflict, once the whole was asked for', () => {
    const guide =
      '# 충돌 풀기\n\n```\n<<<<<<< HEAD\na\n=======\nb\n>>>>>>> feature\n```\n\n둘 중 하나를 고릅니다.';
    const answer = `kind: document\ntitle: 설문\n---\n${guide}`;
    const current = { title: '설문', body: '# 충돌 풀기' };
    expect(parseArtifactEdit(answer, current, true)).toEqual(doc(guide));
  });

  it('makes no part of the changes when one has the marks of another tool', () => {
    const other = '<<<<<<< SEARCH\n<p>$1 요금</p>\n=======\n<p>무료</p>\n>>>>>>> REPLACE';
    expect(edit(`${change('color: red', 'color: blue')}\n${other}`)).toBeNull();
  });

  it('never saves marks as the page, also when the whole was asked for', () => {
    const answer =
      'kind: html\ntitle: 설문\n---\n<<<<<<< SEARCH\n<p>a</p>\n=======\n<p>b</p>\n>>>>>>> REPLACE';
    expect(parseArtifactEdit(answer, { title: '설문', body: PAGE }, true)).toBeNull();
  });

  it('reads an answer with very many empty lines in a moment', () => {
    const lines = '\n'.repeat(120_000);
    const started = performance.now();
    expect(edit(`a${lines}b`)).toBeNull();
    expect(parseReplyOnly(`reply: a${lines}b`)).not.toBeNull();
    expect(parseReplyOnly(`reply: a\n---${lines}`)).not.toBeNull();
    expect(performance.now() - started).toBeLessThan(5000);
  });

  it('can still rewrite a text that has such marks itself, once the whole was asked for', () => {
    const whole = `<pre>\n${change('a', 'b')}\n</pre>`;
    const current = { title: '설문', body: `<p>x</p>\n${whole}` };
    const answer = (body: string) => `kind: html\ntitle: 설문\n---\n${body}`;
    expect(parseArtifactEdit(answer(whole), current)).toBeNull();
    expect(parseArtifactEdit(answer(whole), current, true)).toEqual(html(whole));
    expect(parseArtifactEdit(answer(`바꿨습니다.\n${change('<p>x</p>', '')}`), current)).toBeNull();
  });

  it('still takes a whole artifact, and refuses what is none', () => {
    expect(edit(HTML)).toEqual(html(HTML));
    expect(parseArtifactEdit('네, 바꿨습니다.', { title: '설문', body: PAGE })).toBeNull();
    expect(edit(change(PAGE.trim(), ''))).toBeNull();
  });
});

describe('what the AI says to the person', () => {
  const artifact = 'kind: html\ntitle: 설문\n---\n<p>x</p>';
  it.each([
    ['before the header', `reply: 바꿨습니다.\n${artifact}`, '바꿨습니다.'],
    ['without the label', `바꿨습니다.\n\n${artifact}`, '바꿨습니다.'],
    ['in a fenced answer', `\`\`\`\nreply: 바꿨습니다.\n${artifact}\n\`\`\``, '바꿨습니다.'],
    ['over two lines', `reply: 하나.\n둘.\n${artifact}`, '하나.\n둘.'],
    ['not at all', artifact, null],
  ])('is read %s', (_, raw, said) => {
    expect(replyOf(raw)).toBe(said);
    expect(parseReplyOnly(raw)).toBeNull();
    expect(parseArtifactEdit(raw, { title: '설문', body: '<p>y</p>' })).toEqual(html('<p>x</p>'));
  });

  it('is an answer of its own only when nothing in it was meant as an artifact', () => {
    expect(parseReplyOnly('reply: 128명입니다.\n지난달보다 3명 많습니다.')).toBe(
      '128명입니다.\n지난달보다 3명 많습니다.',
    );
    expect(parseReplyOnly('```\nreply: 네.\n```')).toBe('네.');
    expect(parseReplyOnly('reply: 네.\n---\n')).toBe('네.');
    expect(parseReplyOnly('바꿨습니다.')).toBeNull();
    expect(parseReplyOnly(`reply: 바꿨습니다.\n${change('a', 'b')}`)).toBeNull();
    expect(parseReplyOnly('reply: 바꿨습니다.\n<!DOCTYPE html><html></html>')).toBeNull();
    expect(parseReplyOnly('reply: 바꿨습니다.\nkind: html\n<p>x</p>')).toBeNull();
  });

  it.each([
    '---\n# 주간 보고\n\n- 새 항목',
    '<div>x</div>',
    '```html\n<div>x</div>\n```',
    '{"sheets":[]}',
  ])(
    'takes %j after the words for a body without its header, until the model says so again',
    body => {
      expect(parseReplyOnly(`reply: 이렇게 합니다.\n${body}`)).toBeNull();
      expect(parseReplyOnly(`reply: 이렇게 합니다.\n${body}`, true)).toContain('이렇게 합니다.');
    },
  );
});

describe('parseArtifactAnswer', () => {
  it.each([
    ['the asked shape', `kind: html\ntitle: 설문\n---\n${HTML}`],
    ['a blank line before the separator', `kind: html\ntitle: 설문\n\n---\n\n${HTML}`],
    ['a leading separator', `---\nkind: html\ntitle: 설문\n---\n${HTML}`],
    ['words before the header', `Here it is:\n\nkind: html\ntitle: 설문\n---\n${HTML}`],
    ['a fence around everything', `\`\`\`\nkind: html\ntitle: 설문\n---\n${HTML}\n\`\`\``],
    ['a fence around the body', `kind: html\ntitle: 설문\n---\n\`\`\`html\n${HTML}\n\`\`\``],
    [
      'a remark after the fenced body',
      `kind: html\ntitle: 설문\n---\n\`\`\`html\n${HTML}\n\`\`\`\n\nI used sample data.`,
    ],
    ['Windows line ends', `kind: html\r\ntitle: 설문\r\n---\r\n${HTML.replace(/\n/g, '\r\n')}`],
  ])('reads a page from %s', (_, answer) => {
    expect(parseArtifactAnswer(answer)).toEqual(html(HTML));
  });

  it.each([
    ['starts and ends with code blocks', '```js\na\n```\n\n글\n\n```js\nb\n```'],
    ['is one code block', '```js\na\n```'],
    ['has a rule in it', '위\n\n---\n\n아래'],
    ['ends with a code block', '글\n\n```\na\n```'],
  ])('keeps a document that %s as written', (_, body) => {
    expect(parseArtifactAnswer(`kind: document\ntitle: 설문\n---\n${body}`)).toEqual(doc(body));
    const wrapped = `\`\`\`markdown\n${body}\n\`\`\``;
    expect(parseArtifactAnswer(`kind: document\ntitle: 설문\n---\n${wrapped}`)).toEqual(doc(body));
    expect(
      parseArtifactAnswer(`\`\`\`\nkind: document\ntitle: 설문\n---\n${body}\n\`\`\``),
    ).toEqual(doc(body));
  });

  it('keeps a document that opens with a markdown block and ends with another block', () => {
    const body = '```markdown\n# 제목\n```\n\n위처럼 쓴다.\n\n```js\nb\n```';
    expect(parseArtifactAnswer(`kind: document\ntitle: 설문\n---\n${body}`)).toEqual(doc(body));
  });

  it.each([
    ['```', '# 회의록\n\n내용'],
    ['```', '글\n\n```js\na\n```'],
    ['````', '글\n\n```\na\n```'],
  ])('drops a remark after a document wrapped whole in %s', (fence, body) => {
    const answer = `${fence}\nkind: document\ntitle: 설문\n---\n${body}\n${fence}\n\n예시 데이터입니다.`;
    expect(parseArtifactAnswer(answer)).toEqual(doc(body));
  });

  it.each(['# a\n\ntext', '# a\n\n```\nx\n```\n\nEND', '# a\n\n```\nx\n```'])(
    'keeps the whole document %j when only the header is in a fence',
    body => {
      const answer = `\`\`\`\nkind: document\ntitle: 설문\n---\n\`\`\`\n\n${body}`;
      expect(parseArtifactAnswer(answer)).toEqual(doc(body));
    },
  );

  it('takes a longer fence off a document and a page', () => {
    const body = '글\n\n```\na\n```';
    const wrapped = (kind: string, inner: string, language: string) =>
      `kind: ${kind}\ntitle: 설문\n---\n\`\`\`\`${language}\n${inner}\n\`\`\`\``;
    expect(parseArtifactAnswer(wrapped('document', body, 'markdown'))).toEqual(doc(body));
    expect(parseArtifactAnswer(wrapped('html', HTML, 'html'))).toEqual(html(HTML));
  });

  describe('while the answer is written', () => {
    const drafted = (answer: string, size: number) => {
      const reader = new ArtifactDraftReader();
      const events: ArtifactDraftEvent[] = [];
      for (let at = 0; at < answer.length; at += size)
        events.push(...reader.push(answer.slice(at, at + size)));
      const text = events.map(event => (event.type === 'text' ? event.text : '')).join('');
      return { first: events[0], drafts: events.filter(e => e.type === 'draft').length, text };
    };
    const head = (kind: string) => `kind: ${kind}\ntitle: 설문\n---\n`;

    it.each([
      ['plain', `${head('html')}${HTML}`, HTML],
      ['after a remark', `네, 만들었습니다.\n\n${head('html')}\n${HTML}`, HTML],
      ['in a fence', `${head('html')}\`\`\`html\n${HTML}`, HTML],
      ['with Windows line ends', 'kind: html\r\ntitle: 설문\r\n---\r\n<p>\r\n</p>', '<p>\n</p>'],
    ])('gives the kind, the title and then the body of an answer %s', (_, answer, body) => {
      for (const size of [1, 2, 3, 7, 50, 10_000])
        expect(drafted(answer, size)).toEqual({
          first: { type: 'draft', kind: 'html', title: '설문' },
          drafts: 1,
          text: body,
        });
    });

    it('keeps a code block that opens a document, but not the fence around the document', () => {
      const block = '```js\na\n```';
      expect(drafted(head('document') + block, 1).text).toBe(block);
      expect(drafted(`${head('document')}\`\`\`markdown\n# 글`, 1).text).toBe('# 글');
    });

    it('says what is edited, but shows no change blocks', () => {
      for (const size of [1, 5, 10_000])
        for (const body of [change('a', 'b'), `\`\`\`\n${change('a', 'b')}`])
          expect(drafted(head('html') + body, size)).toEqual({
            first: { type: 'draft', kind: 'html', title: '설문' },
            drafts: 1,
            text: '',
          });
    });

    it('stays silent for an answer without a header or of an unknown kind', () => {
      expect(drafted('x\n'.repeat(10_000), 100).first).toBeUndefined();
      expect(drafted(`${head('pdf')}x`, 3).first).toBeUndefined();
    });
  });

  it.each([
    ['no header', '<h1>x</h1>'],
    ['no body', 'kind: html\ntitle: x\n---\n'],
    ['no title', 'kind: html\ntitle:\n---\n<p>x</p>'],
    ['an unknown kind', 'kind: pdf\ntitle: x\n---\nx'],
    ['a sheet that is not JSON', 'kind: sheet\ntitle: x\n---\nx'],
  ])('refuses %s', (_, answer) => {
    expect(parseArtifactAnswer(answer)).toBeNull();
  });
});

describe('a proposed metric', () => {
  const metric = { label: 'a } b', aggregation: 'COUNT' };
  const page = 'kind: html\ntitle: T\n---\n<p>x</p>';

  it.each([
    ['after the reply', `reply: r\nmetric: ${JSON.stringify(metric)}\n${page}`],
    ['before it', `metric: ${JSON.stringify(metric)}\nreply: r\n${page}`],
    ['on several lines', `reply: r\nmetric: ${JSON.stringify(metric, null, 2)}\n${page}`],
    ['inside the header', page.replace('---', `metric: ${JSON.stringify(metric)}\n---`)],
    ['with other line breaks', `reply: r\r\nmetric: ${JSON.stringify(metric)}\r\n${page}`],
  ])('is taken out %s', (_, raw) => {
    const { text, proposal } = takeProposal(raw);
    expect(proposal).toEqual(metric);
    expect(parseArtifactAnswer(text)).toMatchObject({ title: 'T', content: { html: '<p>x</p>' } });
    expect(replyOf(text)).toBe(raw.includes('reply') ? 'r' : null);
  });

  it('is not looked for in the artifact itself', () => {
    const raw = 'reply: r\nkind: document\ntitle: T\n---\nmetric: {"label": "text of the page"}';
    expect(takeProposal(raw)).toEqual({ text: raw, proposal: null });
  });
});

describe('slides', () => {
  const deck =
    '<style>.t{}</style>\n<section id="s1"><h1>One</h1></section>\n<section id="s2"><h1>Two</h1></section>';
  const head = 'reply: Done.\nkind: slides\ntitle: Deck\n---\n';

  it('reads a whole deck, also in a fence', () => {
    const wanted = { kind: 'slides', title: 'Deck', content: { html: deck } };
    expect(parseArtifactAnswer(head + deck)).toEqual(wanted);
    expect(parseArtifactAnswer(`${head}\`\`\`html\n${deck}\n\`\`\``)).toEqual(wanted);
  });

  it('changes one slide by blocks, and takes a remark for no deck', () => {
    const { find, replace, end } = CHANGE_MARKS;
    const current = { title: 'Deck', body: deck };
    const slide = (title: string) => `<section id="s2"><h1>${title}</h1></section>`;
    const block = [find, slide('Two'), replace, slide('Second'), end].join('\n');
    const edited = parseArtifactEdit(head + block, current);
    expect(edited.content.html).toBe(deck.replace('Two', 'Second'));
    expect(parseArtifactEdit(`${head}I changed <b>one</b> slide.`, current)).toBeNull();
  });
});
