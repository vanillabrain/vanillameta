// @vitest-environment node
import { EditorState } from 'prosemirror-state';
import { canSave, openDocument, readsBack, saveDocument } from './markdown';
import { DocNode, schema } from './schema';

const TEXT = `---
title: 머리말
---

제목
====

한국어**강조**와 __굵게__, *기울임*   
다음 줄\\
그다음 줄

* 하나
* 둘
    1) 안쪽
    2) 안쪽 둘
+ 다른 목록

- [ ] 할 일
- [x] 끝난 일

|이름|값|
|:-|-:|
|가 \\| 나|\`a|b\`|


> 인용
이어지는 줄

    들여쓴 코드

~~~js title
const a = 1;
~~~
![그림](vm-image:0123456789abcdef "설명") <https://example.com> https://example.com

<div>직접 쓴 HTML</div>

각주[^1]와 [참조][ref].

[^1]: 각주 내용

[ref]: https://example.com
***
끝
`;

const children = (doc: DocNode) => Array.from({ length: doc.childCount }, (_, index) => doc.child(index));

it.each([
  ['as it is', TEXT],
  ['with Windows line ends', TEXT.replace(/\n/g, '\r\n')],
  ['without a last line end', TEXT.trimEnd()],
  ['a definition right above an underlined heading', '[ref]: https://a.com\n제목\n===\n\n본문 [ref]\n'],
  ['a definition right above a line', '[ref]: https://a.com\n본문 [ref]\n'],
  ['a fence nobody closed', '글\n\n```js\nconst a = 1;\n'],
  ['empty', ''],
  ['only spaces', '\n  \n'],
])('saves a document nobody touched letter by letter: %s', (_name, text) => {
  const opened = openDocument(text);
  expect(saveDocument(opened.doc, opened)).toBe(text.trim() ? text : '');
});

it('changes nothing around the block that was changed', () => {
  const opened = openDocument(TEXT);
  const { doc, origins, tail } = opened;
  const checked: string[] = [];
  doc.forEach((node, offset) => {
    let at = -1;
    doc.nodesBetween(offset, offset + node.nodeSize, (inner, pos) => {
      if (at < 0 && inner.isTextblock) at = pos + 1 + inner.content.size;
    });
    if (at < 0) return;
    const next = EditorState.create({ doc }).tr.insertText('더함', at).doc;
    expect(children(next).every(readsBack)).toBe(true);
    const saved = saveDocument(next, opened);
    const { id } = node.attrs;
    const before = origins
      .slice(0, id - 1)
      .map(({ gap, source }) => gap + source)
      .join('');
    const after = origins
      .slice(id)
      .map(({ gap, source }) => gap + source)
      .join('');
    expect(saved.startsWith(before)).toBe(true);
    expect(saved.endsWith(after.trimStart() + tail)).toBe(true);
    expect(openDocument(saved).doc.childCount).toBe(doc.childCount);
    checked.push(node.type.name);
  });
  expect(new Set(checked)).toEqual(new Set(['paragraph', 'heading', 'list', 'table', 'blockquote', 'code']));
});

it('shows what it cannot draw as its own Markdown', () => {
  const { doc } = openDocument(TEXT);
  expect(
    children(doc)
      .filter(({ type }) => type === schema.nodes.source)
      .map(({ attrs }) => attrs.text),
  ).toEqual(['<div>직접 쓴 HTML</div>', '각주[^1]와 [참조][ref].', '[^1]: 각주 내용', '[ref]: https://example.com']);
});

it('writes new lines as the document has them', () => {
  const opened = openDocument('- 가\r\n- 나\r\n');
  const next = EditorState.create({ doc: opened.doc }).tr.insertText('다', 4).doc;
  expect(saveDocument(next, opened)).toBe('- 가다\r\n- 나\r\n');
});

it('keeps two lists apart that come to stand together', () => {
  const opened = openDocument('- 가\n\n사이\n\n- 나\n');
  const { doc } = opened;
  const from = doc.child(0).nodeSize;
  const next = EditorState.create({ doc }).tr.delete(from, from + doc.child(1).nodeSize).doc;
  expect(openDocument(saveDocument(next, opened)).doc.childCount).toBe(2);
});

const withLast = (markdown: string, text: string) => {
  const opened = openDocument(markdown);
  const last = schema.nodes.paragraph.create(null, schema.text(text));
  const { doc } = EditorState.create({ doc: opened.doc }).tr.insert(opened.doc.content.size, last);
  return { doc, saved: saveDocument(doc, opened) };
};

it('closes a fence that was left open before writing below it', () => {
  const { doc, saved } = withLast('글\n\n```js\nconst a = 1;\n', '새 문단');
  expect(canSave(doc)).toBe(true);
  expect(saved).toBe('글\n\n```js\nconst a = 1;\n```\n\n새 문단');
});

it('writes nothing below a comment that was left open', () => {
  expect(canSave(withLast('글\n\n<!-- 메모', '새 문단').doc)).toBe(false);
  expect(canSave(withLast('글\n\n<!-- 메모 -->', '새 문단').doc)).toBe(true);
});

const linksOf = (markdown: string) => {
  const found: string[] = [];
  openDocument(markdown).doc.descendants(({ marks }) => {
    marks.forEach(({ attrs }) => attrs.url && found.push(attrs.url));
  });
  return found;
};
it.each([
  ['kim@mail.my-company.co.kr', ['mailto:kim@mail.my-company.co.kr']],
  ['x@y_z.com', ['mailto:x@y_z.com']],
  ['a@b.c-', []],
  ['react@18.2.0 설치', []],
  ['@types/node@18.2', []],
  ['한글www.a.com', []],
  ['주소는 www.a.com', ['http://www.a.com']],
  ['www.a.com/@kim', ['http://www.a.com/@kim']],
  [`${'a'.repeat(65)}@x.com`, [`mailto:${'a'.repeat(65)}@x.com`]],
])('can save %s after every letter, with the links its reader sees', (text, links) => {
  for (let length = 1; length <= text.length; length += 1)
    expect([text.slice(0, length), canSave(withLast('글\n', text.slice(0, length)).doc)]).toEqual([
      text.slice(0, length),
      true,
    ]);
  expect(linksOf(withLast('글\n', text).saved)).toEqual(links);
  expect(linksOf(text)).toEqual(links);
});

it('keeps signs that were written as they are', () => {
  const text = '*x* `c` ~~s~~ _y_ [a](b)';
  expect(openDocument(withLast('글\n', text).saved).doc.lastChild?.textContent).toBe(text);
});

it('writes on in a paragraph and in code with Windows line ends', () => {
  const opened = openDocument('문단 하나\r\n이어짐\r\n\r\n```\r\n가\r\n나\r\n```\r\n');
  const { tr } = EditorState.create({ doc: opened.doc });
  const next = tr.insertText('Z', opened.doc.content.size - 1).insertText('Z', 1).doc;
  expect(saveDocument(next, opened)).toBe('Z문단 하나 이어짐\r\n\r\n```\r\n가\r\n나Z\r\n```\r\n');
});

it.each(['```js\nx\n```', '- 항목', '<!-- 메모 -->', '| 가 |\n| - |'])(
  'keeps a line written above the first block apart: %s',
  first => {
    const opened = openDocument(`${first}\n\n본문\n`);
    const line = schema.nodes.paragraph.create(null, schema.text('새'));
    const { doc } = EditorState.create({ doc: opened.doc }).tr.insert(0, line);
    expect(saveDocument(doc, opened)).toBe(`새\n\n${first}\n\n본문\n`);
  },
);

it('reads a long word before an @ without a long wait', () => {
  const started = Date.now();
  canSave(openDocument(`${'a'.repeat(32_000)}@`).doc);
  expect(Date.now() - started).toBeLessThan(1000);
});
