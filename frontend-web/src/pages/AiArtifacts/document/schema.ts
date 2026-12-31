import { DOMOutputSpec, MarkSpec, Node as DocNode, NodeSpec, Schema } from 'prosemirror-model';
import { defaultUrlTransform } from 'react-markdown';
import { LOOK } from '../documentLook';

/**
 * A document as the editor holds it. The names are those of the Markdown tree. `id` tells which block of the opened
 * text this one was, so that a block nobody touched is saved letter by letter as it was written.
 */
const id = { id: { default: 0 } };
const block = (spec: NodeSpec): NodeSpec => ({ group: 'block', ...spec, attrs: { ...id, ...spec.attrs } });
const HEADINGS = [LOOK.h1, LOOK.h2, LOOK.h3, LOOK.h4, LOOK.h5, LOOK.h6];

const nodes: Record<string, NodeSpec> = {
  doc: { content: 'block+' },
  paragraph: block({ content: 'inline*', parseDOM: [{ tag: 'p' }], toDOM: () => ['p', 0] }),
  heading: block({
    content: 'inline*',
    defining: true,
    attrs: { depth: { default: 1 } },
    parseDOM: [
      { tag: '[data-depth]', priority: 60, getAttrs: dom => ({ depth: Number((dom as HTMLElement).dataset.depth) || 1 }) },
      ...[1, 2, 3, 4, 5, 6].map(depth => ({ tag: `h${depth}`, attrs: { depth } })),
    ],
    toDOM: ({ attrs: { depth } }) => [
      `h${Math.min(6, depth + 1)}`,
      { class: `${LOOK.heading} ${HEADINGS[depth - 1]}`, 'data-depth': depth },
      0,
    ],
  }),
  blockquote: block({
    content: 'block+',
    defining: true,
    parseDOM: [{ tag: 'blockquote' }],
    toDOM: () => ['blockquote', { class: LOOK.blockquote }, 0],
  }),
  list: block({
    content: 'listItem+',
    attrs: { ordered: { default: false }, start: { default: null }, spread: { default: false } },
    parseDOM: [
      { tag: 'ul', attrs: { ordered: false } },
      { tag: 'ol', getAttrs: dom => ({ ordered: true, start: (dom as HTMLOListElement).start || 1 }) },
    ],
    toDOM: ({ attrs: { ordered, start } }) =>
      ordered ? ['ol', { class: LOOK.ol, start: start ?? 1 }, 0] : ['ul', { class: LOOK.ul }, 0],
  }),
  listItem: {
    content: 'paragraph block*',
    defining: true,
    attrs: { checked: { default: null }, spread: { default: false } },
    parseDOM: [
      {
        tag: 'li',
        getAttrs: dom => ({
          checked: ({ true: true, false: false } as any)[(dom as HTMLElement).dataset.checked ?? ''] ?? null,
        }),
      },
    ],
    toDOM: ({ attrs: { checked } }) => ['li', checked === null ? {} : { 'data-checked': String(checked) }, 0],
  },
  table: block({
    content: 'tableRow+',
    isolating: true,
    parseDOM: [{ tag: 'table' }],
    toDOM: () => ['div', { class: LOOK.tableFrame }, ['table', { class: LOOK.table }, ['tbody', 0]]],
  }),
  tableRow: { content: 'tableCell+', parseDOM: [{ tag: 'tr' }], toDOM: () => ['tr', { class: LOOK.editedRow }, 0] },
  tableCell: {
    content: 'inline*',
    isolating: true,
    attrs: { align: { default: null } },
    parseDOM: [{ tag: 'td' }, { tag: 'th' }].map(({ tag }) => ({
      tag,
      getAttrs: dom => ({ align: /^(left|center|right)$/.exec((dom as HTMLElement).style.textAlign)?.[0] ?? null }),
    })),
    toDOM: ({ attrs: { align } }) => ['td', { class: LOOK.td, ...(align && { style: `text-align: ${align}` }) }, 0],
  },
  code: block({
    content: 'text*',
    marks: '',
    code: true,
    defining: true,
    attrs: { lang: { default: null }, meta: { default: null } },
    parseDOM: [
      {
        tag: 'pre',
        preserveWhitespace: 'full',
        getAttrs: dom => ({
          lang: (dom as Element).getAttribute('data-lang'),
          meta: (dom as Element).getAttribute('data-meta'),
        }),
      },
    ],
    toDOM: ({ attrs }) => [
      'pre',
      { class: LOOK.pre, spellcheck: 'false', 'data-lang': attrs.lang, 'data-meta': attrs.meta },
      ['code', 0],
    ],
  }),
  thematicBreak: block({ parseDOM: [{ tag: 'hr' }], toDOM: () => ['hr', { class: LOOK.hr }] }),
  /** What the editor cannot draw, such as a footnote. It stays as it is, and shows its Markdown. */
  source: block({
    atom: true,
    attrs: { text: {} },
    leafText: ({ attrs }) => attrs.text,
    parseDOM: [{ tag: 'pre[data-source]', priority: 60, getAttrs: dom => ({ text: (dom as Element).textContent ?? '' }) }],
    toDOM: ({ attrs }) => ['pre', { class: LOOK.source, 'data-source': '' }, attrs.text],
  }),
  text: { group: 'inline' },
  image: {
    group: 'inline',
    inline: true,
    draggable: true,
    attrs: { url: {}, alt: { default: null }, title: { default: null } },
    // Only the pictures of the artifact are shown. One from elsewhere would tell its server who opened the page.
    parseDOM: [
      {
        tag: 'img[data-url]',
        getAttrs: dom => ({
          url: (dom as Element).getAttribute('data-url'),
          alt: (dom as Element).getAttribute('alt'),
          title: (dom as Element).getAttribute('title'),
        }),
      },
    ],
    toDOM: ({ attrs }) => ['img', { 'data-url': attrs.url, alt: attrs.alt ?? '', title: attrs.title }],
  },
  break: {
    group: 'inline',
    inline: true,
    selectable: false,
    leafText: () => '\n',
    parseDOM: [{ tag: 'br' }],
    toDOM: () => ['br'],
  },
  /** HTML in a line is shown as text, also to who reads the document. */
  html: {
    group: 'inline',
    inline: true,
    attrs: { value: {} },
    leafText: ({ attrs }) => attrs.value,
    parseDOM: [{ tag: 'code[data-html]', priority: 60, getAttrs: dom => ({ value: (dom as Element).textContent ?? '' }) }],
    toDOM: ({ attrs }) => ['code', { class: LOOK.code, 'data-html': '' }, attrs.value],
  },
};

const mark = (name: string, tags: string[]): MarkSpec => ({
  parseDOM: tags.map(tag => ({ tag })),
  toDOM: (): DOMOutputSpec => [name, 0],
});
const marks: Record<string, MarkSpec> = {
  link: {
    attrs: { url: {}, title: { default: null } },
    inclusive: false,
    parseDOM: [
      {
        tag: 'a[href]',
        getAttrs: dom => {
          const url = defaultUrlTransform((dom as Element).getAttribute('href') ?? '');
          return url ? { url, title: (dom as Element).getAttribute('title') } : (false as const);
        },
      },
    ],
    toDOM: ({ attrs }) => ['a', { href: defaultUrlTransform(attrs.url), title: attrs.title, class: LOOK.a }, 0],
  },
  delete: mark('s', ['s', 'del', 'strike']),
  strong: {
    // Google Docs wraps everything it copies in <b style="font-weight:normal">.
    parseDOM: [
      {
        tag: 'b',
        getAttrs: dom => (/^(normal|400)$/.test((dom as HTMLElement).style.fontWeight) ? (false as const) : null),
      },
      { tag: 'strong' },
      { style: 'font-weight', getAttrs: value => (/^(bold|[6-9]00)$/.test(value as string) ? null : (false as const)) },
    ],
    toDOM: () => ['strong', 0],
  },
  emphasis: { parseDOM: [{ tag: 'i' }, { tag: 'em' }, { style: 'font-style=italic' }], toDOM: () => ['em', 0] },
  inlineCode: { code: true, excludes: '', parseDOM: [{ tag: 'code' }], toDOM: () => ['code', { class: LOOK.code }, 0] },
};

export const schema = new Schema({ nodes, marks });
export type { DocNode };
