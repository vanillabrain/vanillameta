import { AiArtifactKind } from '@/api/aiArtifactService';

export const CHART_TYPES = ['bar', 'line', 'area', 'pie'] as const;
export type ChartType = (typeof CHART_TYPES)[number];
export type Cell = string | number | boolean | null;
export type Grid = { columns: string[]; rows: Cell[][] };

/** What the editor holds. A chart is a grid too: a label column, then one column per series. */
export type Draft =
  | { kind: 'document'; text: string }
  | { kind: 'html'; text: string }
  | { kind: 'slides'; text: string }
  | { kind: 'design'; text: string }
  | { kind: 'sheet'; grid: Grid }
  | { kind: 'chart'; chartType: ChartType; grid: Grid };

export type Problem = { key: string; row?: number; column?: number; max?: number };
/** One of the two. */
export type Outcome = { content?: Record<string, unknown>; problem?: Problem };

/** The server's limits. A chart counts its label column. */
export const GRID_LIMITS = { sheet: { rows: 1000, columns: 40 }, chart: { rows: 1000, columns: 9 } };
const TEXT_LIMIT = 200_000;
const CELL_LIMIT = { sheet: { name: 200, cell: 10_000 }, chart: { name: 100, cell: 200 } };

export function draftOf(kind: AiArtifactKind, content: Record<string, unknown>): Draft {
  const value = content as any;
  if (kind === 'document') return { kind, text: value.markdown };
  if (kind === 'html' || kind === 'slides' || kind === 'design') return { kind, text: value.html };
  if (kind === 'sheet') return { kind, grid: { columns: value.columns, rows: value.rows } };
  return {
    kind,
    chartType: value.chartType,
    grid: {
      columns: ['', ...value.series.map(item => item.name)],
      rows: value.labels.map((label, index) => [label, ...value.series.map(item => item.data[index])]),
    },
  };
}

export function emptyDraft(kind: AiArtifactKind, columnName: (column: number) => string): Draft {
  const blank = (columns: number) => Array.from({ length: 3 }, () => Array<Cell>(columns).fill(null));
  if (kind === 'document' || kind === 'html' || kind === 'slides' || kind === 'design') return { kind, text: '' };
  if (kind === 'sheet') return { kind, grid: { columns: [1, 2, 3].map(columnName), rows: blank(3) } };
  return { kind, chartType: 'bar', grid: { columns: ['', columnName(1)], rows: blank(2) } };
}

export const cellText = (cell: Cell) => (cell === null ? '' : String(cell));

/** Only text that a number prints back as becomes one, so "007", "1.50" and long ids stay as typed. */
export function cellOf(text: string): Cell {
  if (text === '') return null;
  return String(Number(text)) === text && Number.isFinite(Number(text)) ? Number(text) : text;
}

/** "1,200", "12%" and spaces are how people and spreadsheets write a chart value. */
function chartNumber(cell: Cell): number | null {
  if (typeof cell === 'number') return cell;
  const text = cellText(cell).trim();
  if (!/^[-+]?(\d{1,3}(,\d{3})+|\d+)?(\.\d+)?(e[-+]?\d+)?%?$/i.test(text) || !/\d/.test(text)) return null;
  const value = Number(text.replace(/[,%]/g, ''));
  return Number.isFinite(value) ? value : null;
}

const isBlank = (row: Cell[]) => row.every(cell => cellText(cell).trim() === '');

export function contentOf(draft: Draft): Outcome {
  if (draft.kind !== 'sheet' && draft.kind !== 'chart') {
    if (!draft.text.trim()) return { problem: { key: 'emptyText' } };
    if (draft.text.length > TEXT_LIMIT) return { problem: { key: 'tooLong' } };
    return { content: draft.kind === 'document' ? { markdown: draft.text } : { html: draft.text } };
  }
  const { columns, rows: all } = draft.grid;
  const first = draft.kind === 'chart' ? 1 : 0;
  const unnamed = columns.findIndex((name, index) => index >= first && !name.trim());
  if (unnamed >= 0) return { problem: { key: 'emptyColumn', column: unnamed + 1 } };
  const max = CELL_LIMIT[draft.kind];
  const longName = columns.findIndex(name => name.length > max.name);
  if (longName >= 0) return { problem: { key: 'longColumn', column: longName + 1, max: max.name } };
  for (let row = 0; row < all.length; row += 1) {
    // Only the label of a chart row is text; its values are read as numbers below.
    const cells = draft.kind === 'chart' ? all[row].slice(0, 1) : all[row];
    const column = cells.findIndex(cell => typeof cell === 'string' && cell.length > max.cell);
    if (column >= 0) return { problem: { key: 'longCell', row: row + 1, column: column + 1, max: max.cell } };
  }
  if (draft.kind === 'sheet') return { content: { columns, rows: all } };
  // Rows left empty at the end are the unused part of the form, not values.
  let length = all.length;
  while (length > 0 && isBlank(all[length - 1])) length -= 1;
  const rows = all.slice(0, length);
  if (!rows.length) return { problem: { key: 'noRows' } };
  const series = columns.slice(1).map(name => ({ name, data: [] as number[] }));
  for (let row = 0; row < rows.length; row += 1)
    for (let index = 0; index < series.length; index += 1) {
      const value = chartNumber(rows[row][index + 1]);
      if (value === null) return { problem: { key: 'notNumber', row: row + 1, column: index + 2 } };
      series[index].data.push(value);
    }
  if (draft.chartType === 'pie') {
    const [{ data }] = series;
    if (series.length !== 1 || data.some(value => value < 0) || !data.some(value => value > 0))
      return { problem: { key: 'pieValues' } };
  }
  return { content: { chartType: draft.chartType, labels: rows.map(row => cellText(row[0])), series } };
}

/** The table on a clipboard, as Excel and Google Sheets write it: tabs, line breaks, quotes around either. */
export function clipboardTable(text: string): string[][] {
  const rows: string[][] = [[]];
  let rest = text.replace(/\r\n?/g, '\n').replace(/\n$/, '');
  for (;;) {
    const quoted = /^"((?:[^"]|"")*)"(?=[\t\n]|$)/.exec(rest);
    const raw = quoted?.[0] ?? (/^[^\t\n]*/.exec(rest) as RegExpExecArray)[0];
    rows[rows.length - 1].push(quoted ? quoted[1].replace(/""/g, '"') : raw);
    const mark = rest[raw.length];
    if (mark === undefined) return rows;
    if (mark === '\n') rows.push([]);
    rest = rest.slice(raw.length + 1);
  }
}

export const MAX_CELL = 10_000;
export const MAX_NAME = 200;
/** A column name as the server takes it. */
export const nameOf = (text: string) => text.replace(/\n/g, ' ').trim().slice(0, MAX_NAME).trim();

/** Puts a table with its corner at a cell (row -1 is the header), growing the grid. Null when it does not fit. */
export function pasteTable(
  grid: Grid,
  at: { row: number; column: number },
  table: string[][],
  limit: { rows: number; columns: number },
  columnName: (column: number) => string,
  read = cellOf,
): Grid | null {
  // Before the spread below, which fails on a very long table.
  if (at.row + table.length > limit.rows) return null;
  const width = Math.max(grid.columns.length, at.column + Math.max(...table.map(row => row.length)));
  const height = Math.max(grid.rows.length, at.row + table.length);
  if (width > limit.columns) return null;
  const columns = Array.from({ length: width }, (_, index) => grid.columns[index] ?? columnName(index + 1));
  const rows = Array.from({ length: height }, (_, row) =>
    Array.from({ length: width }, (_unused, column) => grid.rows[row]?.[column] ?? null),
  );
  table.forEach((cells, down) =>
    cells.forEach((text, across) => {
      if (at.row + down < 0) columns[at.column + across] = nameOf(text) || columnName(at.column + across + 1);
      else rows[at.row + down][at.column + across] = read(text);
    }),
  );
  return { columns, rows };
}
