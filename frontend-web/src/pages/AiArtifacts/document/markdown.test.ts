// @vitest-environment node
import { EditorState } from 'prosemirror-state';
import { openDocument, readsBack, saveDocument } from './markdown';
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
