import type { MarkdownTree } from './parseMarkdown';

/** One stretch of text in one style. */
export type Run = { text: string; bold?: true; italic?: true; strike?: true; code?: true; href?: string };
export type Line = {
  runs: Run[];
  kind: 'text' | 'heading' | 'bullet' | 'number' | 'quote' | 'code';
  /** How deep in a list. */
  level: number;
  /** Of a numbered item. */
  number?: number;
};
export type Align = 'left' | 'center' | 'right';
export type Table = { head: Run[][]; rows: Run[][][]; align: Align[] };
/** `cover` has a title alone. A long section goes on over several slides with the same title. */
export type Slide = { title: string } & ({ kind: 'cover' } | { kind: 'text'; lines: Line[] } | ({ kind: 'table' } & Table));

type Node = MarkdownTree['children'][number] | MarkdownTree;
type Style = Omit<Run, 'text'>;

/** In points, for a 13.33 x 7.5 inch slide. The writer draws with the same numbers. */
export const BODY = { width: 871, height: 389 };
export const SIZE = { text: 18, heading: 20, bullet: 18, number: 18, quote: 18, code: 13 };
export const INDENT = 24;
export const GAP = 6;
export const CELL = { size: 12, padding: 6 };
/** Of Malgun Gothic, which is taller than most. */
export const LINE_HEIGHT = 1.33;

/** Korean, Chinese and Japanese characters are as wide as the font is high, others take a little over half. */
export const ems = (text: string) => {
  let total = 0;
  for (const letter of text) total += letter >= '\u1100' ? 1 : 0.56;
  return total;
};
const textOf = (runs: Run[]) => runs.map(run => run.text).join('');
const rowsOf = (text: string, size: number, width: number) =>
  text.split('\n').reduce((total, part) => total + Math.max(1, Math.ceil((ems(part) * size) / width)), 0);

const widthOf = (line: Line) =>
  BODY.width - INDENT * (line.level + (line.kind === 'bullet' || line.kind === 'number' ? 1 : 0));
const heightOf = (line: Line) =>
  rowsOf(textOf(line.runs), SIZE[line.kind], widthOf(line)) * SIZE[line.kind] * LINE_HEIGHT +
  (line.kind === 'code' ? 0 : GAP);

const tagOf = (node: Node) => (node.type === 'element' ? node.tagName : '');
const childrenOf = (node: Node): Node[] => ('children' in node ? (node.children as Node[]) : []);
const find = (node: Node, tag: string): Node[] =>
  childrenOf(node).flatMap(child => (tagOf(child) === tag ? [child] : find(child, tag)));

/** The page checks addresses while it draws. This reads the tree before that. */
export const safeAddress = (value: unknown) => {
  const text = String(value ?? '');
  if (!/^(?:https?:\/\/|mailto:)/i.test(text)) return undefined;
  try {
    const url = new URL(text).href.replace(/\s/g, '%20');
    // PowerPoint calls a file damaged when it holds an address that is not one, and Office cuts at about 2,000.
    return url.length <= 2000 ? url : undefined;
  } catch {
    return undefined;
  }
};

const BLOCKS = /^(?:p|ul|ol|pre|blockquote|table|h[1-6]|hr|section)$/;

function runsOf(node: Node, style: Style = {}): Run[] {
  if (node.type === 'text' || node.type === 'raw') {
    // A line break in the text is only a space, except in code.
    const text = style.code ? node.value : node.value.replace(/\s*\n\s*/g, ' ');
    return text ? [{ text, ...style }] : [];
  }
  if (node.type !== 'element') return childrenOf(node).flatMap(child => runsOf(child, style));
  const { tagName, properties } = node;
  if (tagName === 'br') return [{ text: '\n', ...style }];
  if (tagName === 'input') return [{ text: properties.checked ? '☑' : '☐', ...style }];
  if (tagName === 'img') {
    // A picture of the artifact itself is not put on the slide; its description says what is missing.
    const own = String(properties.src).startsWith('vm-image:');
    const href = own ? undefined : safeAddress(properties.src);
    return [{ text: String(properties.alt || (own ? '' : properties.src) || ''), ...style, ...(href && { href }) }];
  }
  const href = tagName === 'a' ? safeAddress(properties.href) : undefined;
  // The way back from a footnote goes nowhere on a slide.
  if (tagName === 'a' && 'dataFootnoteBackref' in properties) return [];
  const next: Style = {
    ...style,
    ...(tagName === 'strong' && { bold: true as const }),
    ...(tagName === 'em' && { italic: true as const }),
    ...(tagName === 'del' && { strike: true as const }),
    ...(tagName === 'code' && { code: true as const }),
    ...(href && { href }),
  };
  return childrenOf(node).flatMap(child => runsOf(child, next));
}

type Block = Line | ({ kind: 'table' } & Table) | { kind: 'title'; first: boolean; text: string };

/** Deeper lists stay at this level, so their text keeps some width. */
const DEEPEST = 6;

/** The spaces at the ends of a line are only how the text was written. */
function trimmed(runs: Run[]) {
  const kept = runs.map(run => ({ ...run }));
  kept.forEach((run, index) => {
    if (run.text === '\n') return;
    if (index === 0 || kept[index - 1].text === '\n') run.text = run.text.trimStart();
    if (index === kept.length - 1) run.text = run.text.trimEnd();
  });
  return kept.filter(run => run.text);
}

function blocksOf(nodes: Node[], level: number, kind: 'text' | 'quote' = 'text'): Block[] {
  const blocks: Block[] = [];
  let loose: Run[] = [];
  const flush = () => {
    const runs = trimmed(loose);
    if (runs.length) blocks.push({ kind, level, runs });
    loose = [];
  };
  for (const node of nodes) {
    const tag = tagOf(node);
    if (!BLOCKS.test(tag)) {
      loose.push(...runsOf(node));
      continue;
    }
    flush();
    if (tag === 'h1' || tag === 'h2')
      blocks.push({ kind: 'title', first: tag === 'h1', text: textOf(trimmed(runsOf(node))) });
    else if (/^h/.test(tag) && tag !== 'hr') blocks.push({ kind: 'heading', level, runs: trimmed(runsOf(node)) });
    else if (tag === 'p') loose.push(...runsOf(node));
    else if (tag === 'blockquote') blocks.push(...blocksOf(childrenOf(node), level, 'quote'));
    else if (tag === 'section') blocks.push(...blocksOf(childrenOf(node), level, kind));
    else if (tag === 'pre')
      for (const text of textOf(runsOf(node, { code: true }))
        .replace(/\n$/, '')
        .split('\n'))
        blocks.push({ kind: 'code', level, runs: [{ text, code: true }] });
    else if (tag === 'table') {
      const cells = find(node, 'tr').map(row => childrenOf(row).filter(cell => /^t[hd]$/.test(tagOf(cell))));
      const [head, ...rows] = cells.map(row => row.map(cell => runsOf(cell)));
      const align = cells[0].map(cell => ((cell.type === 'element' && cell.properties.align) || 'left') as Align);
      blocks.push({ kind: 'table', head, rows, align });
    } else if (tag === 'ul' || tag === 'ol') {
      const start = node.type === 'element' && tag === 'ol' ? Number(node.properties.start ?? 1) : undefined;
      childrenOf(node)
        .filter(item => tagOf(item) === 'li')
        .forEach((item, index) => {
          const [first, ...rest] = blocksOf(childrenOf(item), Math.min(DEEPEST, level + 1), kind);
          const mark =
            start === undefined ? { kind: 'bullet' as const } : { kind: 'number' as const, number: start + index };
          // A task has its box for a mark.
          if (item.type === 'element' && [item.properties.className].flat().includes('task-list-item') && first) {
            blocks.push(first.kind === 'table' || first.kind === 'title' ? first : { ...first, level }, ...rest);
            return;
          }
          // The mark goes to the item's first words. An item that starts with a table or a list has none.
          if (first && (first.kind === 'text' || first.kind === 'quote')) blocks.push({ ...first, ...mark, level });
          else blocks.push({ ...mark, level, runs: [] }, ...(first ? [first] : []));
          blocks.push(...rest);
        });
    }
    if (tag === 'p') flush();
  }
  flush();
  return blocks;
}

/** Words keep the space after them. Text without spaces is cut anywhere, but never inside one emoji. */
const PIECES = new RegExp('\\n|\\S{1,40}[^\\S\\n]*|[^\\S\\n]+', 'gu');

/** Cuts a paragraph that is taller than a slide, at a space when there is one near. */
function cut(line: Line): Line[] {
  if (heightOf(line) <= BODY.height) return [line];
  const parts: Line[] = [];
  const most = (Math.floor(BODY.height / (SIZE[line.kind] * LINE_HEIGHT)) - 2) * (widthOf(line) / SIZE[line.kind]);
  let runs: Run[] = [];
  let from: Run | undefined;
  let used = 0;
  const end = () => {
    // Only the first part keeps the mark of a list item.
    const rest =
      parts.length && (line.kind === 'bullet' || line.kind === 'number')
        ? { kind: 'text' as const, level: line.level + 1 }
        : {};
    if (runs.length) parts.push({ ...line, ...rest, runs });
    runs = [];
    used = 0;
  };
  for (const run of line.runs) {
    for (const piece of run.text.match(PIECES) ?? []) {
      // A line break uses up a whole row.
      const wide = piece === '\n' ? widthOf(line) / SIZE[line.kind] : ems(piece);
      if (used && used + wide > most) end();
      if (runs.length && from === run) runs[runs.length - 1].text += piece;
      else runs.push({ ...run, text: piece });
      from = run;
      used += wide;
    }
  }
  end();
  return parts;
}

/** Shares the width out by what the columns hold, so a column of numbers does not take as much as one of sentences. */
export function columnWidths({ head, rows }: Pick<Table, 'head' | 'rows'>) {
  const wanted = head.map((cell, column) =>
    Math.min(30, Math.max(4, ems(textOf(cell)), ...rows.map(row => ems(textOf(row[column] ?? []))))),
  );
  const total = wanted.reduce((sum, width) => sum + width, 0);
  return wanted.map(width => (width / total) * BODY.width);
}

function tablePages({ head, rows, align }: Table): Table[] {
  const widths = columnWidths({ head, rows });
  const tall = (row: Run[][]) =>
    Math.max(
      ...widths.map((width, column) =>
        rowsOf(textOf(row[column] ?? []), CELL.size, Math.max(CELL.size, width - 2 * CELL.padding)),
      ),
    ) *
      CELL.size *
      LINE_HEIGHT +
    2 * CELL.padding;
  const room = BODY.height - tall(head);
  const pages: Table[] = [{ head, rows: [], align }];
  let used = 0;
  for (const row of rows) {
    const height = tall(row);
    if (used && used + height > room) {
      pages.push({ head, rows: [], align });
      used = 0;
    }
    pages[pages.length - 1].rows.push(row);
    used += height;
  }
  return pages;
}

/** A document as slides: one for each heading of the first two levels, as many as its text needs. */
export function documentSlides(title: string, tree: MarkdownTree): Slide[] {
  const slides: Slide[] = [];
  let heading = title;
  let lines: Line[] = [];
  let used = 0;
  const blocks = blocksOf(childrenOf(tree), 0);
  // A document that starts with its own title needs no second cover.
  let shown = blocks[0]?.kind === 'title' && blocks[0].first;
  const flush = () => {
    if (lines.length) slides.push({ kind: 'text', title: heading, lines });
    shown ||= lines.length > 0;
    lines = [];
    used = 0;
  };
  const section = () => {
    flush();
    if (!shown && heading) slides.push({ kind: 'cover', title: heading });
  };
  for (const block of blocks) {
    if (block.kind === 'title') {
      section();
      heading = block.text;
      shown = false;
    } else if (block.kind === 'table') {
      flush();
      for (const page of tablePages(block)) slides.push({ kind: 'table', title: heading, ...page });
      shown = true;
    } else {
      for (const line of cut(block)) {
        const height = heightOf(line);
        if (lines.length && used + height > BODY.height) {
          // A heading goes with the text under it.
          const kept = lines.length > 1 && lines[lines.length - 1].kind === 'heading' ? lines.splice(-1) : [];
          flush();
          lines = kept;
          used = kept.reduce((sum, item) => sum + heightOf(item), 0);
        }
        lines.push(line);
        used += height;
      }
    }
  }
  section();
  return slides;
}
