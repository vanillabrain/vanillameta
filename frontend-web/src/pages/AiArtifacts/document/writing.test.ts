import { Command, TextSelection } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { canSave, openDocument, saveDocument } from './markdown';
import { DocNode } from './schema';
import { addColumn, addRow, alignColumn, insertTable, removeColumn, removeRow } from './tables';
import { addressOf, firstState, insertImages, nodeViews, setLink, toggleList, toggleQuote } from './writing';

// jsdom has none.
beforeAll(() => vi.stubGlobal('ClipboardEvent', class extends Event {}));
afterAll(() => vi.unstubAllGlobals());

function open(markdown: string) {
  const opened = openDocument(markdown);
  const refused: string[] = [];
  const view: EditorView = new EditorView(document.createElement('div'), {
    state: firstState(opened.doc),
    nodeViews,
    // As on the page: what cannot be saved is not taken.
    dispatchTransaction: tr => {
      const next = view.state.apply(tr);
      if (canSave(next.doc)) view.updateState(next);
      else refused.push(next.doc.toString());
    },
  });
  const saved = () => {
    expect(refused).toEqual([]);
    return saveDocument(view.state.doc, opened);
  };
  /** Puts the caret after these words, or marks them. */
  const go = (words: string, marked = false) => {
    let at = -1;
    view.state.doc.descendants((node: DocNode, pos) => {
      if (at < 0 && node.isText && node.text?.includes(words)) at = pos + node.text.indexOf(words);
    });
    if (at < 0) throw new Error(`no "${words}"`);
    const end = at + words.length;
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, marked ? at : end, end)));
  };
  const type = (text: string) =>
    Array.from(text).forEach(letter => {
      const { from, to } = view.state.selection;
      if (!view.someProp('handleTextInput', handle => handle(view, from, to, letter, () => view.state.tr)))
        view.dispatch(view.state.tr.insertText(letter));
    });
  const press = (key: string, more: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent('keydown', { key, ...more });
    return view.someProp('handleKeyDown', handle => handle(view, event)) ?? false;
  };
  const run = (command: Command) => command(view.state, view.dispatch, view);
  const paste = (text: string) => {
    const event = new Event('paste', { bubbles: true, cancelable: true });
    const clipboardData = {
      getData: (type: string) => (type === 'text/plain' ? text : ''),
      files: [],
      types: ['text/plain'],
    };
    view.dom.dispatchEvent(Object.assign(event, { clipboardData }));
  };
  return { view, saved, go, type, press, run, paste };
}

it('writes over several cells of a table, and joins lines of code to a text', () => {
  const { view, saved, type, paste } = open('| 가 | 나 |\n| - | - |\n| 1 | 2 |\n\n앞\n\n```\nx\ny\n```\n');
  const over = (from: string, to: string) => {
    let [start, end] = [0, 0];
    view.state.doc.descendants((node, pos) => {
      if (node.isText && node.text === from) start = pos;
      if (node.isText && node.text?.startsWith(to)) end = pos + 1;
    });
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, start, end)));
  };
  over('가', '1');
  type('합');
  over('앞', 'x');
  type('뒤');
  expect(saved()).toBe('| 합 |   |\n| - | - |\n|   | 2 |\n\n뒤 y\n');
  over('합', '2');
  paste('새');
  expect(saved()).toBe('| 새 |   |\n| - | - |\n|   |   |\n\n뒤 y\n');
});

it('puts a picture below the words, and into the cell of a table', () => {
  const picture = { url: 'vm-image:a', alt: '그림' };
  const { saved, go, run, type } = open('앞뒤\n\n- 하나\n\n| 가 |\n| - |\n| 1 |\n');
  go('앞');
  run(insertImages([picture, picture]));
  type('.');
  go('1');
  run(insertImages([picture]));
  const image = '![그림](vm-image:a)';
  expect(saved()).toBe(
    `앞뒤\n\n${image}\n\n${image}.\n\n- 하나\n\n| 가                  |\n| ------------------ |\n| 1${image} |\n`,
  );
});

it('keeps an address as the link it is read as, without the word that follows', () => {
  const { type, saved } = open('');
  type('*자세히 www.');
  type('a.kr* 또는 https://b.kr/c입니다. awww.x');
  expect(saved()).toBe('*자세히 [www.a.kr](http://www.a.kr)* 또는 <https://b.kr/c>입니다. awww\\.x');
});

it('turns signs into what they mean while writing', () => {
  const { type, press, saved } = open('');
  type('# 제목');
  press('Enter');
  type('이 문장은 **중요**합니다. *기울임*과 `코드`도 있습니다.');
  press('Enter');
  type('- 하나');
  press('Enter');
  type('둘');
  press('Enter');
  press('Enter');
  type('1. 첫째');
  press('Enter');
  press('Enter');
  type('[ ] 할 일');
  press('Enter');
  press('Enter');
  type('> 인용');
  press('Enter');
  press('Enter');
  type('---');
  type('https://example.com 끝');
  expect(saved()).toBe(
    [
      '# 제목',
      '이 문장은 **중요**합니다. *기울임*과 `코드`도 있습니다.',
      '- 하나\n- 둘',
      '1. 첫째',
      '- [ ] 할 일',
      '> 인용',
      '---',
      '<https://example.com> 끝',
    ].join('\n\n'),
  );
});

it('keeps signs that are only typed as signs', () => {
  const { type, press, saved } = open('');
  type('2 * 3 * 4, a_b_c, <b>, [대괄호], 3 | 4');
  press('Enter');
  type('#태그 & 끝');
  const text = saved();
  const again = openDocument(text).doc;
  expect(again.childCount).toBe(2);
  expect([again.child(0).textContent, again.child(1).textContent]).toEqual([
    '2 * 3 * 4, a_b_c, <b>, [대괄호], 3 | 4',
    '#태그 & 끝',
  ]);
});

it('starts the next box of a list without a mark', () => {
  const { go, type, press, saved, view } = open('* [x] 끝난 일\n');
  go('끝난 일');
  press('Enter');
  type('다음 일');
  expect(saved()).toBe('* [x] 끝난 일\n* [ ] 다음 일\n');
  const boxes = view.dom.querySelectorAll<HTMLInputElement>('input[type=checkbox]');
  boxes[1].checked = true;
  boxes[1].dispatchEvent(new Event('change'));
  expect(saved()).toBe('* [x] 끝난 일\n* [x] 다음 일\n');
});

it('moves items in and out', () => {
  const { go, press, saved } = open('- 가\n- 나\n');
  go('나');
  press('Tab');
  expect(saved()).toBe('- 가\n  - 나\n');
  press('Tab', { shiftKey: true });
  expect(saved()).toBe('- 가\n- 나\n');
});

it('changes the kind of a block', () => {
  const { go, run, saved } = open('# 큰 제목\n\n글\n');
  go('큰 제목');
  run(toggleList('ordered'));
  expect(saved()).toBe('1. 큰 제목\n\n글\n');
  run(toggleList('task'));
  expect(saved()).toBe('- [ ] 큰 제목\n\n글\n');
  run(toggleList('task'));
  expect(saved()).toBe('큰 제목\n\n글\n');
  go('글');
  run(toggleQuote);
  expect(saved()).toBe('큰 제목\n\n> 글\n');
  run(toggleQuote);
  expect(saved()).toBe('큰 제목\n\n글\n');
});

const TABLE = '| 이름 | 값 |\n| --- | ---: |\n| 가 | 1 |\n';
it('changes a table', () => {
  const { go, run, type, press, saved } = open(TABLE);
  go('가');
  press('Tab');
  press('Tab');
  type('나');
  press('Tab');
  type('2');
  expect(saved()).toBe('| 이름 |  값 |\n| -- | -: |\n| 가  |  1 |\n| 나  |  2 |\n');
  run(addColumn);
  type('새 열');
  run(alignColumn('center'));
  run(removeRow);
  expect(saved().split('\n')).toHaveLength(4);
  go('가');
  run(removeColumn);
  expect(openDocument(saved()).doc.child(0).child(0).childCount).toBe(2);
  run(addRow);
  press('Enter');
  expect(openDocument(saved()).doc.child(0).childCount).toBe(4);
});

it('empties marked cells and keeps the table', () => {
  const { view, press, saved } = open(TABLE);
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 3, view.state.doc.content.size - 5)));
  press('Backspace');
  const { doc } = openDocument(saved());
  expect([doc.child(0).childCount, doc.child(0).child(0).childCount]).toEqual([2, 2]);
});

it('leaves a line to write on below a table and above one', () => {
  const { view, type, saved } = open(TABLE);
  view.dispatch(view.state.tr.setSelection(TextSelection.atEnd(view.state.doc)));
  type('아래');
  expect(saved()).toBe(`${TABLE.trimEnd()}\n\n아래\n`);
});

it('puts a new table where the caret is', () => {
  const { go, run, type, saved } = open('앞 뒤\n');
  go('앞 뒤');
  run(insertTable);
  type('제목');
  const { doc } = openDocument(saved());
  expect(doc.child(1).type.name).toBe('table');
  expect(doc.child(1).child(0).child(0).textContent).toBe('제목');
});

it('sets, changes and removes a link', () => {
  const { go, run, saved } = open('여기를 보세요\n');
  go('여기', true);
  run(setLink('https://example.com/a'));
  expect(saved()).toBe('[여기](https://example.com/a)를 보세요\n');
  go('여');
  run(setLink('https://example.com/b'));
  expect(saved()).toBe('[여기](https://example.com/b)를 보세요\n');
  run(setLink(null));
  expect(saved()).toBe('여기를 보세요\n');
});

it('takes only addresses that a link may have', () => {
  expect(
    ['example.com/a', 'mail@example.com', 'https://a.b', 'javascript:alert(1)', 'data:text/html,a', ' '].map(addressOf),
  ).toEqual(['https://example.com/a', 'mailto:mail@example.com', 'https://a.b', null, null, null]);
});

it('takes what other programs copy', () => {
  const google = open('');
  google.view.pasteHTML(
    '<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1"><h1 dir="ltr"><span style="font-weight:400">제목</span></h1><p dir="ltr"><span style="font-weight:700">굵은</span><span style="font-weight:400"> 글과 </span><a href="https://example.com"><span>링크</span></a></p><ul><li dir="ltr"><p dir="ltr"><span>하나</span></p></li></ul></b>',
  );
  expect(google.saved()).toBe('# 제목\n\n**굵은** 글과 [링크](https://example.com)\n\n- 하나');
  const excel = open('');
  excel.view.pasteHTML(
    '<table><tr><td colspan="2">합친 칸</td></tr><tr><td><p>가</p></td><td style="text-align:right"><p>1</p><p>2</p></td></tr></table><img src="https://tracker.example/a.png">',
  );
  expect(excel.saved()).toBe('| 합친 칸 |     |\n| ---- | --- |\n| 가    | 1 2 |');
});

it('keeps the columns beside joined cells', () => {
  const { view, saved } = open('');
  view.pasteHTML(
    '<table><tr><td rowspan="2">부서</td><td colspan="2">실적</td></tr><tr><td>1월</td><td>2월</td></tr><tr><td>영업</td><td>3</td><td>4</td></tr></table>',
  );
  const cells = saved()
    .split('\n')
    .map(line =>
      line
        .split('|')
        .slice(1, -1)
        .map(cell => cell.trim()),
    );
  expect([cells[0], cells[2], cells[3]]).toEqual([
    ['부서', '실적', ''],
    ['', '1월', '2월'],
    ['영업', '3', '4'],
  ]);
});

it('reads pasted Markdown, and keeps the lines of plain text', () => {
  const markdown = open('');
  markdown.paste('## 소제목\n\n- 하나\n- 둘');
  expect(markdown.saved()).toBe('## 소제목\n\n- 하나\n- 둘');
  const plain = open('앞 뒤\n');
  plain.go('앞 ');
  plain.paste('**굵게** ');
  expect(plain.saved()).toBe('앞 **굵게** 뒤\n');
  const lines = open('');
  lines.paste('첫 줄\n둘째 줄');
  expect(lines.saved()).toBe('첫 줄\n\n둘째 줄');
});

it('keeps a cell one line when something is pasted into it', () => {
  const { go, view, saved } = open(TABLE);
  go('가');
  view.pasteHTML('<p>나</p><p>다</p>');
  const { doc } = openDocument(saved());
  expect(doc.child(0).child(1).child(0).textContent).toBe('가나 다');
});

it('goes back step by step', () => {
  const { go, type, press, saved } = open('가\n\n나\n');
  go('가');
  type('다');
  press('z', { ctrlKey: true, metaKey: false });
  expect(saved()).toBe('가\n\n나\n');
});

it('keeps the column when Enter adds a row below the last one', () => {
  const { go, press, type, saved } = open(TABLE);
  go('1');
  press('Enter');
  type('x');
  const rows = openDocument(saved()).doc.child(0);
  expect(rows.childCount).toBe(3);
  expect(rows.child(2).child(1).textContent).toBe('x');
});

it('pastes the text of a copied tag into a cell as it reads', () => {
  const { go, paste, view } = open(TABLE);
  go('가', true);
  paste('<div>hello</div>');
  expect(view.state.doc.child(0).child(1).child(0).textContent).toBe('<div>hello</div>');
});

it('changes the whole link when the caret is in one of its formatted parts', () => {
  const { view, run, saved } = open('[**굵게** 글](https://old.example)\n');
  // Between the space and the word, where the plain part is marked by the link alone.
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 4)));
  run(setLink(null));
  expect(saved()).toBe('**굵게** 글\n');
});

it('types over several cells, and a sign that completes a mark leaves the cells beyond them', () => {
  const { view, type, saved } = open('| \\*\\*a\\* | 나 |\n| - | - |\n| 1 | 2 |\n| 3 | 4 |\n');
  const end = (words: string) => {
    let at = -1;
    view.state.doc.descendants((node, pos) => {
      if (at < 0 && node.isText && node.text?.includes(words)) at = pos + node.text.indexOf(words) + words.length;
    });
    return at;
  };
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, end('**a*'), end('2'))));
  type('*');
  expect(saved()).toBe('| **a** |   |\n| ----- | - |\n|       |   |\n| 3     | 4 |\n');
});

it('pastes a text too large to draw as its lines', () => {
  const { view, paste } = open('');
  const text = '> '.repeat(101) + 'x';
  paste(text);
  expect(view.state.doc.firstChild?.type.name).toBe('paragraph');
  expect(view.state.doc.textContent).toBe(text);
});
