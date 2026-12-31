import { Cell } from './artifactDraft';
import { ems } from './artifactSlides';

export const table = {
  frame:
    'outline-none focus-visible:ring-3 focus-visible:ring-ring/50 max-h-[var(--artifact-height)] overflow-auto rounded-xl border border-border bg-card',
  head: 'sticky top-0 border-b border-border bg-muted px-4 py-2.5 text-left font-semibold whitespace-nowrap',
  cell: 'border-b border-border px-4 py-2.5 align-top group-last:border-b-0',
  number: 'text-right tabular-nums whitespace-nowrap',
};

/** In pixels: what an upright A4 page leaves for a table, and the sides and letters of a cell. */
const PAPER = { width: 700, sides: 32, letter: 14 };

/** Whether the longest words of the columns do not fit next to each other on paper, where nothing scrolls. */
export function printsWide(columns: string[], rows: Cell[][]) {
  const longest = (value: Cell) =>
    String(value ?? '')
      .split(/\s+/)
      .reduce((most, word) => Math.max(most, ems(word)), 0);
  const width = columns.reduce(
    (total, name, column) =>
      total +
      PAPER.sides +
      PAPER.letter * rows.reduce((most, cells) => Math.max(most, longest(cells[column])), longest(name)),
    0,
  );
  return width > PAPER.width || undefined;
}
