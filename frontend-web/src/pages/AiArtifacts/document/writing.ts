import {
  baseKeymap,
  chainCommands,
  createParagraphNear,
  lift,
  liftEmptyBlock,
  newlineInCode,
  setBlockType,
  splitBlock,
  toggleMark,
  wrapIn,
} from 'prosemirror-commands';
import { history, redo, undo } from 'prosemirror-history';
import { InputRule, inputRules, textblockTypeInputRule, undoInputRule, wrappingInputRule } from 'prosemirror-inputrules';
import { keymap } from 'prosemirror-keymap';
import { Fragment, MarkType, Slice } from 'prosemirror-model';
import { liftListItem, sinkListItem, splitListItem, wrapRangeInList } from 'prosemirror-schema-list';
import { Command, EditorState, Plugin, Selection, TextSelection } from 'prosemirror-state';
import { findWrapping } from 'prosemirror-transform';
import { EditorView } from 'prosemirror-view';
import { defaultUrlTransform } from 'react-markdown';
import { checkSize } from '../parseMarkdown';
import { openDocument } from './markdown';
import { DocNode, schema } from './schema';
import { cellBelow, clearCells, evenTables, inOneLine, nextCell, plainTables, tableAt } from './tables';

const { paragraph, heading, blockquote, list, listItem, code, thematicBreak, table } = schema.nodes;
const { strong, emphasis, delete: strike, inlineCode, link } = schema.marks;

/** The nearest block of a kind around the caret. */
function around({ selection: { $from } }: Pick<EditorState, 'selection'>, wanted: DocNode['type']) {
  for (let depth = $from.depth; depth > 0; depth -= 1)
    if ($from.node(depth).type === wanted) return { node: $from.node(depth), pos: $from.before(depth) };
  return null;
}

export type ListKind = 'bullet' | 'ordered' | 'task';
export function listAt(state: EditorState): ListKind | null {
  const found = around(state, list);
  if (!found) return null;
  if (found.node.attrs.ordered) return 'ordered';
  return around(state, listItem)?.node.attrs.checked === null ? 'bullet' : 'task';
}
/** Makes a list, turns it into another kind, or ends it. */
export const toggleList =
  (kind: ListKind): Command =>
  (state, dispatch, view) => {
    const now = listAt(state);
    if (now === kind) return liftListItem(listItem)(state, dispatch, view);
    if (!now && tableAt(state)) return false;
    const { tr } = state;
    if (!now) {
      // A heading or code cannot be the first line of an item.
      tr.setBlockType(tr.selection.from, tr.selection.to, paragraph);
      const range = tr.selection.$from.blockRange(tr.selection.$to);
      if (!range || !wrapRangeInList(tr, range, list)) return false;
    }
    const place = around(tr, list);
    if (!place) return false;
    const isOrdered = kind === 'ordered';
    tr.setNodeMarkup(place.pos, null, { ...place.node.attrs, ordered: isOrdered, start: isOrdered ? 1 : null });
    place.node.forEach((item, offset) =>
      tr.setNodeMarkup(place.pos + 1 + offset, null, { ...item.attrs, checked: kind === 'task' ? false : null }),
    );
    dispatch?.(tr.scrollIntoView());
    return true;
  };

export const isQuoted = (state: EditorState) => !!around(state, blockquote);
export const toggleQuote: Command = (state, dispatch, view) =>
  (isQuoted(state) ? lift : wrapIn(blockquote))(state, dispatch, view);

export const insertRule: Command = (state, dispatch) => {
  if (tableAt(state)) return false;
  dispatch?.(state.tr.replaceSelectionWith(thematicBreak.create()).scrollIntoView());
  return true;
};

export type BlockKind = 'paragraph' | 'code' | 1 | 2 | 3 | 4 | 5 | 6;
export function blockAt({ selection: { $from } }: EditorState): BlockKind | null {
  const { type, attrs } = $from.parent;
  if (type === heading) return attrs.depth;
  return type === paragraph ? 'paragraph' : type === code ? 'code' : null;
}
export const setBlock = (kind: BlockKind): Command =>
  typeof kind === 'number' ? setBlockType(heading, { depth: kind }) : setBlockType(schema.nodes[kind]);

export const MARK_KEYS = { strong: 'Mod-b', emphasis: 'Mod-i', delete: 'Mod-Shift-x', inlineCode: 'Mod-e' } as const;
export type Marked = keyof typeof MARK_KEYS;
export function isMarked(state: EditorState, name: Marked | 'link') {
  const { from, to, empty, $from } = state.selection;
  const type = schema.marks[name];
  return empty ? !!type.isInSet(state.storedMarks ?? $from.marks()) : state.doc.rangeHasMark(from, to, type);
}
export const mark = (name: Marked) => toggleMark(schema.marks[name]);

/** The link that the caret is in, or the marked words. */
export function linkAt(state: EditorState): { from: number; to: number; url: string } {
  const { from, to, empty, $from } = state.selection;
  const found = link.isInSet($from.marks()) ?? $from.nodeAfter?.marks.find(({ type }) => type === link);
  if (!empty || !found) return { from, to, url: found?.attrs.url ?? '' };
  const { parent, parentOffset } = $from;
  const parts: { from: number; to: number; linked: boolean }[] = [];
  parent.forEach((child, offset) =>
    parts.push({ from: offset, to: offset + child.nodeSize, linked: !!found.isInSet(child.marks) }),
  );
  // The link runs on through every neighbour that has the same mark, however it is formatted.
  const at = parts.findIndex(part => part.linked && part.from <= parentOffset && parentOffset <= part.to);
  let [start, end] = [parentOffset, parentOffset];
  if (at >= 0) {
    let [low, high] = [at, at];
    while (low > 0 && parts[low - 1].linked) low -= 1;
    while (high < parts.length - 1 && parts[high + 1].linked) high += 1;
    [start, end] = [parts[low].from, parts[high].to];
  }
  return { from: $from.start() + start, to: $from.start() + end, url: found.attrs.url };
}
/** An address as a person types it, or null when it cannot be one. */
export function addressOf(text: string): string | null {
  const typed = text.trim();
  if (!typed || /\s/.test(typed)) return null;
  const url = /^[^\s@/:]+@[^\s@/]+\.[^\s@/]+$/.test(typed)
    ? `mailto:${typed}`
    : /^([a-z][a-z\d+.-]*:|[/#])/i.test(typed)
    ? typed
    : `https://${typed}`;
  return defaultUrlTransform(url) || null;
}
export const setLink =
  (address: string | null): Command =>
  (state, dispatch) => {
    const { from, to } = linkAt(state);
    const tr = state.tr;
    if (address === null) tr.removeMark(from, to, link);
    else if (from === to) tr.insert(from, schema.text(address.replace(/^mailto:/, ''), [link.create({ url: address })]));
    else tr.removeMark(from, to, link).addMark(from, to, link.create({ url: address }));
    dispatch?.(tr);
    return true;
  };

/** Words between signs, such as **bold**, once the last sign is typed. */
const markRule = (pattern: RegExp, type: MarkType, signs: number) =>
  new InputRule(pattern, (state, match, start, end) => {
    const from = start + match[0].length - match[1].length - signs * 2;
    // Its last sign is not in the text yet.
    const words = from + signs;
    if (!state.doc.resolve(words).parent.type.allowsMarkType(type)) return null;
    const tr = state.tr.delete(end - (signs - 1), end).delete(from, words);
    return tr.addMark(from, from + match[1].length, type.create()).removeStoredMark(type);
  });

const rules = inputRules({
  rules: [
    textblockTypeInputRule(/^(#{1,6})\s$/, heading, match => ({ depth: match[1].length })),
    textblockTypeInputRule(/^```$/, code),
    wrappingInputRule(/^\s*[-+*]\s$/, list, { ordered: false }),
    wrappingInputRule(
      /^(\d{1,9})[.)]\s$/,
      list,
      match => ({ ordered: true, start: Number(match[1]) }),
      () => false,
    ),
    wrappingInputRule(/^\s*>\s$/, blockquote),
    new InputRule(/^---$/, (state, _match, start, end) => {
      const $start = state.doc.resolve(start);
      if ($start.parent.type !== paragraph || $start.parent.content.size !== end - start) return null;
      const from = $start.before();
      const tr = state.tr.replaceWith(from, $start.after(), [thematicBreak.create(), paragraph.create()]);
      return tr.setSelection(Selection.near(tr.doc.resolve(from + 2)));
    }),
    new InputRule(/^\[( |x|X)?\]\s$/, (state, match, start, end) => {
      const checked = /x/i.test(match[1] ?? '');
      const tr = state.tr.delete(start, end);
      const $start = tr.doc.resolve(start);
      if ($start.parent.type !== paragraph) return null;
      const depth = $start.depth - 1;
      if ($start.node(depth).type === listItem)
        return tr.setNodeMarkup($start.before(depth), null, { ...$start.node(depth).attrs, checked });
      const range = $start.blockRange();
      const wrapping = range && findWrapping(range, list, { ordered: false });
      if (!range || !wrapping) return null;
      return tr.wrap(
        range,
        wrapping.map(({ type, attrs }) => ({ type, attrs: type === listItem ? { ...attrs, checked } : attrs })),
      );
    }),
    markRule(/(?:^|[^*])\*\*([^*\s](?:[^*]*[^*\s])?)\*\*$/, strong, 2),
    markRule(/(?:^|[^*])\*([^*\s](?:[^*]*[^*\s])?)\*$/, emphasis, 1),
    markRule(/(?:^|[^~])~~([^~\s](?:[^~]*[^~\s])?)~~$/, strike, 2),
    markRule(/(?:^|[^`])`([^`]+)`$/, inlineCode, 1),
    new InputRule(/(?:^|\s)(https?:\/\/[^\s<>\u3131-\uD7A3]+)\s$/, (state, match, start, end) => {
      const from = end - match[1].length;
      const url = addressOf(match[1]);
      if (!url || state.doc.rangeHasMark(from, end, link)) return null;
      return state.tr
        .addMark(from, end, link.create({ url }))
        .insertText(' ', end)
        .removeMark(end, end + 1, link);
    }),
  ],
});

/** The next item of a list with boxes starts without a mark. */
const newItem: Command = (state, dispatch, view) => {
  const item = around(state, listItem);
  return splitListItem(listItem, item && { ...item.node.attrs, checked: item.node.attrs.checked === null ? null : false })(
    state,
    dispatch,
    view,
  );
};
const lineBreak: Command = (state, dispatch) => {
  if (tableAt(state) || state.selection.$from.parent.type === code) return true;
  dispatch?.(state.tr.replaceSelectionWith(schema.nodes.break.create()).scrollIntoView());
  return true;
};
/** Above a table that begins the document there is no line to write on, until this one. */
const lineAbove: Command = (state, dispatch, view) => {
  const { $from, empty } = state.selection;
  const block = $from.node(1);
  if (!block || $from.index(0) !== 0 || ![table, code].includes(block.type) || (empty && !view?.endOfTextblock('up')))
    return false;
  if (block.type === table && tableAt(state)?.row) return false;
  const tr = state.tr.insert(0, paragraph.create());
  dispatch?.(tr.setSelection(Selection.atStart(tr.doc)).scrollIntoView());
  return true;
};

const keys = keymap({
  Enter: chainCommands(cellBelow, newlineInCode, newItem, createParagraphNear, liftEmptyBlock, splitBlock),
  'Shift-Enter': lineBreak,
  Tab: chainCommands(nextCell(1), sinkListItem(listItem)),
  'Shift-Tab': chainCommands(nextCell(-1), liftListItem(listItem)),
  Backspace: chainCommands(undoInputRule, clearCells),
  Delete: clearCells,
  ArrowUp: lineAbove,
  'Mod-z': undo,
  'Shift-Mod-z': redo,
  'Mod-y': redo,
  ...Object.fromEntries((Object.keys(MARK_KEYS) as Marked[]).map(name => [MARK_KEYS[name], mark(name)])),
});

/** A picture stands on a line of its own, below the words where the caret is. In a table it goes into the cell. */
export const insertImages =
  (images: { url: string; alt: string }[]): Command =>
  (state, dispatch) => {
    const { tr } = state;
    const { $to } = state.selection;
    const pictures = images.map(image => schema.nodes.image.create(image));
    const lines = pictures.map(picture => paragraph.create(null, picture));
    if (tableAt(state)) tr.insert($to.pos, pictures);
    else if ($to.parent.type === paragraph && !$to.parent.content.size)
      tr.replaceWith($to.before(), $to.after(), lines).setSelection(TextSelection.near(tr.doc.resolve($to.before() + 2)));
    else if ($to.depth) {
      const end = $to.after() + Fragment.from(lines).size;
      tr.insert($to.after(), lines).setSelection(TextSelection.near(tr.doc.resolve(end - 1)));
    } else tr.insert($to.pos, lines);
    dispatch?.(tr.scrollIntoView());
    return true;
  };

const endsOpen = (doc: DocNode) => doc.lastChild?.type === paragraph;
/** There is always a line to write on at the end, also below a table. An empty one is not saved. */
const lastLine = new Plugin({
  appendTransaction: (_transactions, _before, { doc, tr }) =>
    endsOpen(doc) ? null : tr.insert(doc.content.size, paragraph.create()).setMeta('addToHistory', false),
});

/** Words of a code block that end up in a line of text: its lines go on, as Markdown reads them. */
const oneLine = new Plugin({
  appendTransaction: (_transactions, before, { doc, tr }) => {
    if (doc.eq(before.doc)) return null;
    doc.descendants((node, pos, parent) => {
      const { text } = node;
      if (!text || parent?.type === schema.nodes.code || !text.includes('\n')) return;
      for (let at = text.indexOf('\n'); at >= 0; at = text.indexOf('\n', at + 1))
        tr.replaceWith(pos + at, pos + at + 1, schema.text(' ', node.marks));
    });
    return tr.docChanged ? tr : null;
  },
});

/** Writing over several cells empties them first, and goes on in the first one. */
const overCells = new Plugin({
  props: {
    handleTextInput: (view, _from, _to, text) => {
      if (!clearCells(view.state, view.dispatch, view)) return false;
      // The offsets passed in are from before the clear, so the typed text goes where the caret is now.
      const caret = view.state.selection.from;
      if (!rules.props.handleTextInput?.call(rules, view, caret, caret, text, () => view.state.tr))
        view.dispatch(view.state.tr.insertText(text, caret));
      return true;
    },
    // A syllable that is being put together changes the page itself, so the cells are emptied before it starts.
    handleKeyDown: (view, event) => {
      if (event.keyCode === 229) clearCells(view.state, view.dispatch, view);
      return false;
    },
  },
});

/** Copied blocks are new ones, wherever they were before. */
function asNew(content: Fragment): Fragment {
  const nodes: DocNode[] = [];
  evenTables(content).forEach(node =>
    nodes.push(node.isBlock && node.attrs.id ? node.type.create({ ...node.attrs, id: 0 }, node.content) : node),
  );
  return Fragment.from(nodes);
}
/** Text as Markdown, when it says more than paragraphs. */
function readText(text: string): Slice | null {
  const markdown = text.replace(/\r\n?/g, '\n');
  // A text too large to draw is pasted as plain lines.
  try {
    checkSize(markdown);
  } catch {
    return null;
  }
  const { doc } = openDocument(markdown);
  let lines = 0;
  let isPlain = true;
  doc.forEach(node => {
    lines += 1;
    isPlain = isPlain && node.type === paragraph;
  });
  // Lines of plain text stay lines: Markdown would join them.
  if (isPlain && (lines > 1 || /\n./.test(text.trim()))) return null;
  if (!isPlain) return new Slice(asNew(doc.content), 0, 0);
  // Markdown has no spaces at the ends of a line, and here they part it from the words beside it.
  const [before] = /^\s*/.exec(text) as RegExpExecArray;
  const [after] = /\s*$/.exec(text.slice(before.length)) as RegExpExecArray;
  const space = (spaces: string) => (spaces ? Fragment.from(schema.text(' ')) : Fragment.empty);
  const line = space(before).append(doc.child(0).content).append(space(after));
  return new Slice(Fragment.from(paragraph.create(null, line)), 1, 1);
}

const pasting = new Plugin({
  props: {
    clipboardTextParser: (text, $context, plain) => {
      const slice = plain ? null : readText(text);
      if (slice) return slice;
      const lines = text.split(/(?:\r\n?|\n)+/).map(line => paragraph.create(null, line ? schema.text(line) : null));
      return new Slice(Fragment.from(lines), 1, 1);
    },
    transformPastedHTML: plainTables,
    transformPasted: slice => new Slice(asNew(slice.content), slice.openStart, slice.openEnd),
    handlePaste: (view, event, slice) => {
      const { state } = view;
      const { from, to, empty } = state.selection;
      const text = event.clipboardData?.getData('text/plain').trim() ?? '';
      if (!empty && /^https?:\/\/\S+$/.test(text) && state.doc.resolve(from).sameParent(state.doc.resolve(to))) {
        const url = addressOf(text);
        if (url) return setLink(url)(state, view.dispatch, view);
      }
      if (!tableAt(state)) return false;
      clearCells(state, view.dispatch, view);
      const { selection, tr } = view.state;
      view.dispatch(tr.replaceWith(selection.from, selection.to, inOneLine(slice)).scrollIntoView());
      return true;
    },
  },
});

export const plugins = [history(), overCells, rules, keys, keymap(baseKeymap), oneLine, lastLine, pasting];

export function firstState(doc: DocNode): EditorState {
  const open = endsOpen(doc) ? doc : doc.copy(doc.content.addToEnd(paragraph.create()));
  return EditorState.create({ doc: open, plugins });
}

/** A new item of a list with boxes: the box ticks it. */
export const nodeViews: Record<string, (node: DocNode, view: EditorView, getPos: () => number | undefined) => any> = {
  listItem: (first, view, getPos) => {
    let node = first;
    const dom = document.createElement('li');
    if (node.attrs.checked === null) return { dom, contentDOM: dom };
    dom.className = 'flex list-none items-start gap-2 -ml-6';
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.className = 'mt-2 shrink-0';
    box.contentEditable = 'false';
    const contentDOM = document.createElement('div');
    contentDOM.className = 'min-w-0 flex-1';
    dom.append(box, contentDOM);
    const show = () => {
      box.checked = node.attrs.checked;
      box.setAttribute('aria-label', node.firstChild?.textContent ?? '');
    };
    show();
    box.addEventListener('change', () => {
      const pos = getPos();
      if (pos !== undefined) view.dispatch(view.state.tr.setNodeMarkup(pos, null, { ...node.attrs, checked: box.checked }));
      show();
    });
    return {
      dom,
      contentDOM,
      update: (next: DocNode) => {
        if (next.type !== node.type || next.attrs.checked === null) return false;
        node = next;
        show();
        return true;
      },
      stopEvent: (event: Event) => event.target === box,
      ignoreMutation: (mutation: { target: Node }) => !contentDOM.contains(mutation.target),
    };
  },
};
