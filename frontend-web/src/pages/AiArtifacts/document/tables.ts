import { Command, Selection, TextSelection, Transaction, EditorState } from 'prosemirror-state';
import { Fragment, Slice } from 'prosemirror-model';
import { DocNode, schema } from './schema';

const { table, tableRow, tableCell, paragraph } = schema.nodes;

type Place = { node: DocNode; pos: number; row: number; column: number };
/** The table that the caret is in, and its cell. */
export function tableAt({ selection: { $from } }: EditorState): Place | null {
  for (let depth = $from.depth; depth > 0; depth -= 1) {
    if ($from.node(depth).type === table)
      return { node: $from.node(depth), pos: $from.before(depth), row: $from.index(depth), column: $from.index(depth + 1) };
  }
  return null;
}

const childrenOf = (node: DocNode) => Array.from({ length: node.childCount }, (_, index) => node.child(index));
const gridOf = (node: DocNode) => childrenOf(node).map(childrenOf);

function goTo(tr: Transaction, pos: number, row: number, column: number) {
  const node = tr.doc.nodeAt(pos) as DocNode;
  let at = pos + 1;
  for (let index = 0; index < row; index += 1) at += node.child(index).nodeSize;
  at += 1;
  for (let index = 0; index < column; index += 1) at += node.child(row).child(index).nodeSize;
  return tr.setSelection(TextSelection.create(tr.doc, at + 1, at + 1 + node.child(row).child(column).content.size));
}

type Grid = DocNode[][];
/** A table with other cells. The caret stays as near as it can. */
const changed =
  (change: (grid: Grid, place: Place) => { grid: Grid; row?: number; column?: number } | null): Command =>
  (state, dispatch) => {
    const place = tableAt(state);
    const next = place && change(gridOf(place.node), place);
    if (!place || !next) return false;
    if (dispatch) {
      const node = table.create(
        place.node.attrs,
        next.grid.map(cells => tableRow.create(null, cells)),
      );
      const tr = state.tr.replaceWith(place.pos, place.pos + place.node.nodeSize, node);
      const row = Math.min(next.row ?? place.row, next.grid.length - 1);
      const column = Math.min(next.column ?? place.column, next.grid[0].length - 1);
      goTo(tr, place.pos, row, column);
      tr.setSelection(TextSelection.create(tr.doc, tr.selection.from));
      dispatch(tr.scrollIntoView());
    }
    return true;
  };
const inserted = <T>(list: T[], at: number, item: T) => [...list.slice(0, at), item, ...list.slice(at)];
const without = <T>(list: T[], at: number) => list.filter((_, index) => index !== at);

const rowBelow = (grid: Grid, row: number) =>
  inserted(
    grid,
    row + 1,
    grid[row].map(({ attrs }) => tableCell.create(attrs)),
  );
export const addRow = changed((grid, { row }) => ({ grid: rowBelow(grid, row), row: row + 1, column: 0 }));
const addRowKeepingColumn = changed((grid, { row }) => ({ grid: rowBelow(grid, row), row: row + 1 }));
export const addColumn = changed((grid, { column }) => ({
  grid: grid.map(cells => inserted(cells, column + 1, tableCell.create())),
  column: column + 1,
}));
export const removeRow = changed((grid, { row }) => (grid.length > 1 ? { grid: without(grid, row) } : null));
export const removeColumn = changed((grid, { column }) =>
  grid[0].length > 1 ? { grid: grid.map(cells => without(cells, column)) } : null,
);
export const removeTable: Command = (state, dispatch) => {
  const place = tableAt(state);
  if (!place) return false;
  const { pos, node } = place;
  if (dispatch) {
    const tr = state.tr.replaceWith(pos, pos + node.nodeSize, paragraph.create());
    dispatch(tr.setSelection(Selection.near(tr.doc.resolve(pos + 1))));
  }
  return true;
};
export const alignColumn = (align: 'left' | 'center' | 'right'): Command =>
  changed((grid, { column }) => ({
    grid: grid.map(cells =>
      cells.map((cell, index) =>
        index === column ? tableCell.create({ align: cell.attrs.align === align ? null : align }, cell.content) : cell,
      ),
    ),
  }));

export const insertTable: Command = (state, dispatch) => {
  if (tableAt(state)) return false;
  const row = () =>
    tableRow.create(
      null,
      [0, 1, 2].map(() => tableCell.create()),
    );
  if (dispatch) {
    const tr = state.tr.replaceSelectionWith(table.create(null, [row(), row(), row()]));
    let pos = -1;
    tr.doc.nodesBetween(tr.mapping.map(state.selection.from, -1), tr.doc.content.size, (node, at) => {
      if (pos < 0 && node.type === table) pos = at;
      return pos < 0;
    });
    if (pos >= 0) goTo(tr, pos, 0, 0);
    dispatch(tr.scrollIntoView());
  }
  return true;
};

/** To another cell, by so many cells in reading order. Past the last one there is a new row. */
export const nextCell =
  (step: 1 | -1): Command =>
  (state, dispatch, view) => {
    const place = tableAt(state);
    if (!place) return false;
    const width = place.node.child(0).childCount;
    const to = place.row * width + place.column + step;
    if (to < 0) return true;
    if (to >= width * place.node.childCount) return addRow(state, dispatch, view);
    dispatch?.(goTo(state.tr, place.pos, Math.floor(to / width), to % width).scrollIntoView());
    return true;
  };
/** To the cell below, as Enter does in a spreadsheet: a cell of a Markdown table holds one line. */
export const cellBelow: Command = (state, dispatch, view) => {
  const place = tableAt(state);
  if (!place) return false;
  if (place.row === place.node.childCount - 1) return addRowKeepingColumn(state, dispatch, view);
  dispatch?.(goTo(state.tr, place.pos, place.row + 1, place.column).scrollIntoView());
  return true;
};
/** What is marked over several cells is emptied; the cells stay. */
export const clearCells: Command = (state, dispatch) => {
  const { $from, $to } = state.selection;
  const place = tableAt(state);
  if (!place || $from.sameParent($to) || $to.pos > place.pos + place.node.nodeSize) return false;
  const tr = state.tr;
  state.doc.nodesBetween($from.pos, $to.pos, (node, pos) => {
    if (node.type !== tableCell) return true;
    const [from, to] = [Math.max($from.pos, pos + 1), Math.min($to.pos, pos + 1 + node.content.size)];
    if (to > from) tr.delete(tr.mapping.map(from), tr.mapping.map(to));
    return false;
  });
  tr.setSelection(TextSelection.create(tr.doc, tr.mapping.map($from.pos)));
  dispatch?.(tr);
  return true;
};

/** The words of what is pasted, in one line, for a cell. */
export function inOneLine(slice: Slice): Fragment {
  let line = Fragment.empty;
  slice.content.descendants(node => {
    // What Markdown could not draw is pasted as the text it was copied as.
    if (node.type === schema.nodes.source) {
      const text = node.attrs.text.replace(/\s*\n\s*/g, ' ').trim();
      if (line.size && text) line = line.append(Fragment.from(schema.text(' ')));
      if (text) line = line.append(Fragment.from(schema.text(text)));
      return false;
    }
    if (!node.isTextblock) return true;
    if (line.size && node.content.size) line = line.append(Fragment.from(schema.text(' ')));
    const words: DocNode[] = [];
    node.forEach(child => words.push(child.type === schema.nodes.break ? schema.text(' ') : child));
    line = line.append(Fragment.from(words));
    return false;
  });
  return line.size ? line : slice.content.firstChild?.isInline ? slice.content : line;
}

/** Every row as wide as the widest. A table from Word or Excel may join cells, and Markdown has no such cells. */
export function evenTables(content: Fragment): Fragment {
  const nodes: DocNode[] = [];
  content.forEach(node => {
    if (node.type !== table) return void nodes.push(node.isText ? node : node.copy(evenTables(node.content)));
    const grid = gridOf(node);
    const width = Math.max(...grid.map(cells => cells.length));
    const fill = (cells: DocNode[]) => Array.from({ length: width }, (_, index) => cells[index] ?? tableCell.create());
    // Markdown has one alignment for a column, that of its heading.
    const rows = grid.map(fill).map(cells =>
      tableRow.create(
        null,
        cells.map((cell, column) => tableCell.create({ align: grid[0][column]?.attrs.align ?? null }, cell.content)),
      ),
    );
    return void nodes.push(table.create(null, rows));
  });
  return Fragment.from(nodes);
}

const BLOCKS = 'p,div,li,h1,h2,h3,h4,h5,h6,blockquote,pre';
/**
 * A copied table with one line in each cell and no joined cells, as in Markdown. The place of a joined cell stays
 * empty, so that what stands beside it keeps its column.
 */
export function plainTables(html: string): string {
  if (!/<table/i.test(html)) return html;
  const { body } = new DOMParser().parseFromString(html, 'text/html');
  Array.from(body.querySelectorAll('td, th')).forEach(cell => {
    Array.from(cell.querySelectorAll('br')).forEach(line => line.replaceWith(' '));
    Array.from(cell.querySelectorAll(BLOCKS)).forEach(block => {
      block.after(' ');
      block.replaceWith(...Array.from(block.childNodes));
    });
    Array.from(cell.querySelectorAll('ul, ol')).forEach(block => block.replaceWith(...Array.from(block.childNodes)));
  });
  Array.from(body.querySelectorAll('table')).forEach(whole => {
    const rows = Array.from(whole.rows);
    rows.forEach((row, at) => {
      for (let column = 0; column < row.cells.length && column < 100; column += 1) {
        const cell = row.cells[column];
        const [wide, high] = [Math.min(cell.colSpan, 100), Math.min(cell.rowSpan || rows.length, rows.length - at)];
        cell.removeAttribute('colspan');
        cell.removeAttribute('rowspan');
        for (let down = 0; down < high; down += 1)
          for (let along = down ? 0 : 1; along < wide; along += 1)
            rows[at + down].insertBefore(
              whole.ownerDocument.createElement('td'),
              rows[at + down].cells[column + along] ?? null,
            );
      }
    });
  });
  return body.innerHTML;
}
