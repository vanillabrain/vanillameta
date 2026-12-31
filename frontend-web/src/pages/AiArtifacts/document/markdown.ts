import type { Nodes, PhrasingContent, RootContent } from 'mdast';
import { gfmToMarkdown } from 'mdast-util-gfm';
import { toMarkdown } from 'mdast-util-to-markdown';
import { cjkFriendlyToMarkdown } from 'mdast-util-to-markdown-cjk-friendly';
import { Mark } from 'prosemirror-model';
import { markdownTree } from '../parseMarkdown';
import { DocNode, schema } from './schema';

const MARKS = ['link', 'delete', 'strong', 'emphasis'] as const;
/** What the editor has no place for. */
class Undrawn extends Error {}

function inlineNodes(children: PhrasingContent[], marks: readonly Mark[] = []): DocNode[] {
  return children.reduce<DocNode[]>((all, child) => {
    const under = (mark: Mark, inside: PhrasingContent[]) => inlineNodes(inside, mark.addToSet(marks));
    switch (child.type) {
      case 'text': {
        // A line that goes on in the next one is one line on the page.
        const text = child.value.replace(/[ \t]*(?:\r\n|\n|\r)[ \t]*/g, ' ');
        return text ? [...all, schema.text(text, marks)] : all;
      }
      case 'inlineCode':
        return child.value ? [...all, schema.text(child.value, schema.marks.inlineCode.create().addToSet(marks))] : all;
      case 'strong':
      case 'emphasis':
      case 'delete':
        return [...all, ...under(schema.marks[child.type].create(), child.children)];
      case 'link':
        return [...all, ...under(schema.marks.link.create({ url: child.url, title: child.title ?? null }), child.children)];
      case 'image':
        return [...all, schema.nodes.image.create({ url: child.url, alt: child.alt, title: child.title }, null, marks)];
      case 'break':
        return [...all, schema.nodes.break.create(null, null, marks)];
      case 'html':
        return [...all, schema.nodes.html.create({ value: child.value }, null, marks)];
      default:
        throw new Undrawn(child.type);
    }
  }, []);
}

function blockNode(node: Nodes): DocNode {
  const { nodes } = schema;
  const inside = (children: Nodes[]) => (children.length ? children.map(blockNode) : [nodes.paragraph.create()]);
  switch (node.type) {
    case 'paragraph':
      return nodes.paragraph.create(null, inlineNodes(node.children));
    case 'heading':
      return nodes.heading.create({ depth: node.depth }, inlineNodes(node.children));
    case 'blockquote':
      return nodes.blockquote.create(null, inside(node.children));
    case 'list': {
      const { ordered, start, spread } = node;
      return nodes.list.create(
        { ordered: !!ordered, start: ordered ? start ?? 1 : null, spread: !!spread },
        inside(node.children),
      );
    }
    case 'listItem': {
      const blocks = inside(node.children);
      const { checked = null, spread } = node;
      // Its first line is always there to write on.
      if (blocks[0].type !== nodes.paragraph) blocks.unshift(nodes.paragraph.create());
      return nodes.listItem.create({ checked, spread: !!spread }, blocks);
    }
    case 'table': {
      const width = node.children[0].children.length;
      return nodes.table.create(
        null,
        node.children.map(row =>
          nodes.tableRow.create(
            null,
            Array.from({ length: width }, (_, column) =>
              nodes.tableCell.create(
                { align: node.align?.[column] ?? null },
                inlineNodes(row.children[column]?.children ?? []),
              ),
            ),
          ),
        ),
      );
    }
    case 'code':
      return nodes.code.create(
        { lang: node.lang, meta: node.meta },
        node.value ? schema.text(node.value.replace(/\r\n?/g, '\n')) : null,
      );
    case 'thematicBreak':
      return nodes.thematicBreak.create();
    default:
      throw new Undrawn(node.type);
  }
}

type Piece = { text?: string; node?: DocNode; marks: readonly Mark[] };
const markOf = (piece: Piece, name: string) => piece.marks.find(mark => mark.type.name === name);

/**
 * Who reads the document sees a link here, also where nobody made one. Hangul that follows is no part of it.
 * The same words must be a link for the reader: `react@18.2.0` and `가www.a.com` are none.
 */
const WEB = /(?:https?:\/\/[^\s<>\u3131-\uD7A3]|www\.)[^\s<>\u3131-\uD7A3]*/gi;
// Slow on a long word without spaces, so only for a text with that sign.
// It starts only where a word does, or each letter of a long word would be tried.
const WEB_OR_MAIL =
  /(?:https?:\/\/[^\s<>\u3131-\uD7A3]|www\.)[^\s<>\u3131-\uD7A3]*|(?<![\w.+-])[\w.+-]+@[\w-]+(?:\.[\w-]+)+/gi;
function withLinks(text: string, marks: readonly Mark[]): Piece[] {
  const pieces: Piece[] = [];
  let end = 0;
  text.replace(text.includes('@') ? WEB_OR_MAIL : WEB, (found, at: number) => {
    const previous = text.charAt(at - 1);
    const isWeb = /^(?:www|http)/i.test(found) && !/^[^/]*@/.test(found);
    if (/\w/.test(previous) || (/^www/i.test(found) && isWeb && /[\u3131-\uD7A3]/.test(previous))) return found;
    if (!isWeb && /[\d\-_]$/.test(found)) return found;
    let address = found.replace(/[.,:;!?'"*_~\]”’]+$/, '');
    if (address.endsWith(')') && !address.includes('(')) address = address.replace(/[).,:;!?'"*_~\]”’]+$/, '');
    const url = (!isWeb ? 'mailto:' : /^www/i.test(address) ? 'http://' : '') + address;
    pieces.push({ text: text.slice(end, at), marks });
    pieces.push({ text: address, marks: schema.marks.link.create({ url }).addToSet(marks) });
    end = at + address.length;
    return found;
  });
  return [...pieces, { text: text.slice(end), marks }].filter(piece => piece.text);
}

/** The pieces of a line without what Markdown cannot hold: spaces at an end of the line, or just inside a bold word. */
function piecesOf(parent: DocNode): Piece[] {
  const pieces: Piece[] = [];
  const add = (piece: Piece) => {
    const last = pieces[pieces.length - 1];
    if (piece.text !== undefined && last?.text !== undefined && Mark.sameSet(last.marks, piece.marks))
      last.text += piece.text;
    else pieces.push({ ...piece });
  };
  const plain = (marks: readonly Mark[]) => marks.filter(({ type }) => type === schema.marks.link);
  const children: DocNode[] = [];
  parent.forEach(child => children.push(child));
  children.forEach((child, index) => {
    const { text, marks } = child;
    // Signs of a mark may not stand right beside a line's end.
    if (text === undefined) return add({ node: child, marks: child.type === schema.nodes.break ? [] : marks });
    if (schema.marks.inlineCode.isInSet(marks) || !marks.length) return add({ text, marks });
    // Only at the edge of what is marked: a space between two marked words stays marked.
    const goesOn = (other?: DocNode) => other?.isText && plainless(other.marks).some(mark => mark.isInSet(plainless(marks)));
    const [, before, middle, after] = /^(\s*)([\s\S]*?)(\s*)$/.exec(text) as RegExpExecArray;
    if (before) add({ text: before, marks: goesOn(children[index - 1]) && middle ? marks : plain(marks) });
    if (middle) add({ text: middle, marks });
    if (after) add({ text: after, marks: goesOn(children[index + 1]) ? marks : plain(marks) });
    return undefined;
  });
  const linked = pieces.reduce<Piece[]>((all, piece) => {
    const isWritten = piece.text === undefined || markOf(piece, 'link') || markOf(piece, 'inlineCode');
    return [...all, ...(isWritten ? [piece] : withLinks(piece.text as string, piece.marks))];
  }, []);
  pieces.splice(0, pieces.length, ...linked);
  const isBreak = (piece?: Piece) => piece?.node?.type === schema.nodes.break;
  for (;;) {
    const [first] = pieces;
    const last = pieces[pieces.length - 1];
    if (!first) return pieces;
    if (isBreak(first)) pieces.shift();
    else if (isBreak(last)) pieces.pop();
    else {
      if (first.text !== undefined && !markOf(first, 'inlineCode')) first.text = first.text.replace(/^[ \t]+/, '');
      if (last.text !== undefined && !markOf(last, 'inlineCode')) last.text = last.text.replace(/[ \t]+$/, '');
      const empty = pieces.findIndex(({ text }) => text === '');
      if (empty < 0) return pieces;
      pieces.splice(empty, 1);
    }
  }
}
const plainless = (marks: readonly Mark[]) => marks.filter(({ type }) => type !== schema.marks.link);

/** Marks around each other, the one that goes on longest outside. */
function nested(pieces: Piece[], used: string[] = []): PhrasingContent[] {
  const out: PhrasingContent[] = [];
  for (let at = 0; at < pieces.length; ) {
    const piece = pieces[at];
    const runs = MARKS.filter(name => !used.includes(name) && markOf(piece, name)).map(name => {
      const mark = markOf(piece, name) as Mark;
      let end = at + 1;
      while (end < pieces.length && mark.isInSet(pieces[end].marks)) end += 1;
      return { name, mark, end };
    });
    const longest = runs.reduce<(typeof runs)[number] | null>(
      (best, run) => (!best || run.end > best.end ? run : best),
      null,
    );
    if (longest) {
      const { name, mark, end } = longest;
      const children = nested(pieces.slice(at, end), [...used, name]) as any;
      out.push(
        name === 'link'
          ? { type: 'link', url: mark.attrs.url, title: mark.attrs.title, children }
          : { type: name, children },
      );
      at = end;
    } else {
      const { text, node } = piece;
      if (node) out.push({ type: node.type.name, ...node.attrs } as any);
      else out.push({ type: markOf(piece, 'inlineCode') ? 'inlineCode' : 'text', value: text as string });
      at += 1;
    }
  }
  return out;
}

const childrenOf = (node: DocNode) => {
  const all: DocNode[] = [];
  node.forEach(child => all.push(child));
  return all;
};
/** A line left empty, which Markdown has no place for. */
const isEmpty = (node: DocNode) => node.type === schema.nodes.paragraph && !piecesOf(node).length;

/** A box needs words behind it: `- [ ]` alone is read as those three signs. */
const boxOf = (item: DocNode) => (item.firstChild && isEmpty(item.firstChild) ? null : item.attrs.checked);

function treeOf(node: DocNode): Nodes {
  const { type, attrs } = node;
  const blocks = () =>
    childrenOf(node)
      .filter(child => !isEmpty(child))
      .map(treeOf) as any;
  switch (type.name) {
    case 'paragraph':
      return { type: 'paragraph', children: nested(piecesOf(node)) };
    case 'heading':
      return { type: 'heading', depth: attrs.depth, children: nested(piecesOf(node)) };
    case 'blockquote':
      return { type: 'blockquote', children: blocks() };
    case 'list':
      return { type: 'list', ordered: attrs.ordered, start: attrs.start, spread: attrs.spread, children: blocks() };
    case 'listItem':
      return { type: 'listItem', checked: boxOf(node), spread: attrs.spread, children: blocks() };
    case 'table': {
      const rows = childrenOf(node).map(childrenOf);
      return {
        type: 'table',
        align: rows[0].map(cell => cell.attrs.align),
        children: rows.map(cells => ({
          type: 'tableRow',
          children: cells.map(cell => ({ type: 'tableCell', children: nested(piecesOf(cell)) })),
        })),
      };
    }
    case 'code':
      return { type: 'code', lang: attrs.lang, meta: attrs.meta, value: node.textContent };
    default:
      return { type: 'thematicBreak' };
  }
}

/** What a block says, as one text: two that read the same have the same. */
function meaning(node: DocNode): string {
  const line = (parent: DocNode) =>
    piecesOf(parent).map(({ text, node: leaf, marks }) => [
      text ?? [leaf?.type.name, leaf?.attrs],
      marks.map(({ type, attrs }) => [type.name, attrs.url, attrs.title]).sort(),
    ]);
  const read = (one: DocNode): unknown => {
    const attrs = {
      ...one.attrs,
      id: null,
      spread: null,
      ...(one.type === schema.nodes.listItem && { checked: boxOf(one) }),
    };
    const inside = one.inlineContent
      ? one.type === schema.nodes.code
        ? one.textContent
        : line(one)
      : childrenOf(one)
          .filter(child => !isEmpty(child))
          .map(read);
    return [one.type.name, attrs, inside];
  };
  return JSON.stringify(read(node));
}

type Style = { bullet: '-' | '*' | '+'; ordered: '.' | ')' };
const styleOf = (source: string): Style => {
  const bullet = /^\s*([-*+])\s/.exec(source)?.[1] as Style['bullet'] | undefined;
  return { bullet: bullet ?? '-', ordered: /^\s*\d+\)/.test(source) ? ')' : '.' };
};
/** An address that is a link by itself, but not between `<` and `>`: a part of its domain has a sign there. */
const ODD_MAIL = /@(?:[\w-]+\.)*(?:-[\w-]*|[\w-]*_[\w-]*|[\w-]*-)(?:\.|$|[^\w-])/;
const write = (node: DocNode, { bullet, ordered }: Style) =>
  toMarkdown(treeOf(node) as RootContent, {
    // The second also writes the boxes of a task list, which the first would drop.
    extensions: [cjkFriendlyToMarkdown(), gfmToMarkdown()],
    bullet,
    bulletOther: bullet === '*' ? '-' : '*',
    bulletOrdered: ordered,
    rule: '-',
    listItemIndent: 'one',
    resourceLink: ODD_MAIL.test(node.textContent),
  }).replace(/\n$/, '');

type Origin = { source: string; gap: string; node: DocNode };
/** The text that was opened. `origins[id - 1]` is the block with that `id`, and `gap` what stood before it. */
export type Opened = { doc: DocNode; origins: Origin[]; tail: string; newline: string };

export function openDocument(markdown: string): Opened {
  const { children } = markdownTree(markdown);
  const origins: Origin[] = [];
  let end = 0;
  children.forEach((child, index) => {
    const [start, to] = [child.position?.start.offset ?? 0, child.position?.end.offset ?? 0];
    // An underlined heading below a definition is said to start where the definition does.
    const from = start < end ? end + (/^\s*/.exec(markdown.slice(end, to))?.[0].length ?? 0) : start;
    const [source, gap] = [markdown.slice(from, to), markdown.slice(end, from)];
    end = to;
    const id = { id: index + 1 };
    let node: DocNode;
    try {
      const drawn = blockNode(child);
      node = drawn.type.create({ ...drawn.attrs, ...id }, drawn.content);
      node.check();
      if (!readsBack(node)) throw new Undrawn(child.type);
    } catch {
      node = schema.nodes.source.create({ ...id, text: source });
    }
    origins.push({ source, gap, node });
  });
  return {
    doc: schema.nodes.doc.create(null, origins.length ? origins.map(({ node }) => node) : [schema.nodes.paragraph.create()]),
    origins,
    tail: markdown.slice(end),
    newline: markdown.includes('\r\n') ? '\r\n' : '\n',
  };
}

const known = new WeakMap<DocNode, boolean>();
/** Whether the block, written as Markdown and read again, says the same. */
export function readsBack(node: DocNode): boolean {
  const before = known.get(node);
  if (before !== undefined) return before;
  let same = node.type === schema.nodes.source || isEmpty(node);
  if (!same) {
    try {
      const { children } = markdownTree(write(node, styleOf('')));
      same = children.length === 1 && meaning(blockNode(children[0])) === meaning(node);
    } catch {
      same = false;
    }
  }
  known.set(node, same);
  return same;
}

const closed = new WeakMap<DocNode, boolean>();
/** Whether what is written below stays outside: a fence or a comment nobody closed takes in all that follows. */
function endsAlone(node: DocNode, source: string): boolean {
  const before = closed.get(node);
  if (before !== undefined) return before;
  const ends = markdownTree(`${source}\n\nx`).children.length === 2;
  closed.set(node, ends);
  return ends;
}

/** Whether all of it can be saved as it looks. */
export function canSave(doc: DocNode): boolean {
  const blocks = childrenOf(doc).filter(node => !isEmpty(node));
  return blocks.every(
    (node, index) =>
      readsBack(node) &&
      (node.type !== schema.nodes.source || index === blocks.length - 1 || endsAlone(node, node.attrs.text)),
  );
}

const BLANK_LINE = /\n[ \t]*\r?\n/;

/** The document as Markdown. A block that is as it was opened keeps every letter, and so does what stood before it. */
export function saveDocument(doc: DocNode, { origins, tail, newline }: Opened): string {
  let text = '';
  let before: { node: DocNode; text: string; asOpened: boolean; style: Style } | null = null;
  const blocks = childrenOf(doc).filter(node => !isEmpty(node));
  blocks.forEach((node, index) => {
    const origin: Origin | undefined = origins[node.attrs.id - 1];
    let asOpened = node.type === schema.nodes.source || (!!origin && node.eq(origin.node));
    const source = node.type === schema.nodes.source ? node.attrs.text : origin?.source ?? '';
    // A new block has the number 0, but is not what stood before the first one.
    const follows = !!origin && (before?.node.attrs.id ?? 0) === node.attrs.id - 1 && (!before || node.attrs.id > 1);
    const isLast = index === blocks.length - 1;
    // Written again, the code gets the end of its fence.
    if (asOpened && node.type === schema.nodes.code && !isLast && !endsAlone(node, source)) asOpened = false;
    const style = styleOf(source);
    const isList = node.type === schema.nodes.list;
    if (before?.node.type === schema.nodes.list && !(follows && asOpened && before.asOpened)) {
      // Under a list, another list with the same mark would go on with it, and indented code belong to its last item.
      if (isList && node.attrs.ordered === before.node.attrs.ordered) {
        const same = node.attrs.ordered ? style.ordered === before.style.ordered : style.bullet === before.style.bullet;
        if (same) {
          asOpened = false;
          style.ordered = style.ordered === '.' ? ')' : '.';
          style.bullet = style.bullet === '*' ? '-' : '*';
        }
      } else if (node.type === schema.nodes.code && /^(\t| {4})/.test(origin?.gap.split('\n').pop() + source))
        asOpened = false;
    }
    const written = asOpened ? source : write(node, style).replace(/\r?\n/g, newline);
    let gap = before ? newline + newline : '';
    if (follows && origin) {
      const close = !!before && !BLANK_LINE.test(origin.gap) && !(asOpened && before.asOpened);
      // Without a blank line between them, what was written now may run into the next block.
      if (!close || markdownTree(before?.text + origin.gap + written).children.length === 2) gap = origin.gap;
    }
    text += gap + written;
    before = { node, text: written, asOpened, style };
  });
  return text && text + tail;
}
