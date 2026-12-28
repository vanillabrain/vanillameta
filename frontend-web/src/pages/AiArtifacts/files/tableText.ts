import { Cell, cellText } from '../artifactDraft';

/** What the AI reads of a file. `partial`: the file has more than was sent. `hidden`: something in it was hidden, and left out. */
export type ReadText = { text: string; partial: boolean; hidden?: boolean };

/** The file holds more than a browser can take apart. */
export const TOO_MUCH_TEXT = new Error('Too much text');

/** "합 계", "서울 요약" and "East Total", as people, pivot tables and Excel's own subtotals write them. */
const TOTAL_LABEL =
  /(총\s*합\s*계|합\s*계|총\s*계|소\s*계|누\s*계|총합)\s*:?$|(^|\s)(계|요약|평균|(sub|grand\s*)?total|sum|average)\s*:?$/i;
/** Numbers that name something. Adding them up says nothing. */
const NAMES_SOMETHING = /(번호|코드|전화|연락처|연도|년도|\bid|\bno\.?|code|year|month|phone|zip)\s*$|^(년|월|일)$/i;
const DATE = /^(\d{4})[-./](\d{1,2})[-./]\d{1,2}(?!\d)/;
const MOST_GROUPS = 24;
const MOST_NUMERIC = 20;
const MOST_GROUPED = 6;
const LONGEST_SUMMARY = 5000;

const textOf = (cell: Cell | undefined) => cellText(cell ?? null).trim();
/** An accounting format shows zero as a dash. */
const isBlank = (cell: Cell | undefined) => /^-?$/.test(textOf(cell));

/** "1,200", "₩1,200", "1,200원" and "(1,200)" are numbers; "007" and "12%" are not. */
export function numberIn(cell: Cell | undefined): number | null {
  if (typeof cell === 'number') return cell;
  if (typeof cell !== 'string') return null;
  const minus = /^\((.*)\)$/.exec(cell.trim());
  const text = (minus ? `-${minus[1]}` : cell.trim()).replace(/^([-+]?)[₩$€¥]\s*/, '$1').replace(/\s*원$/, '');
  if (!/^[-+]?(\d{1,3}(,\d{3})+|0|[1-9]\d{0,14})(\.\d+)?$/.test(text)) return null;
  return Number(text.replace(/,/g, ''));
}

/** Binary fractions leave 0.30000000000000004 behind. */
export const tidy = (value: number) => Number(value.toPrecision(14));

const isYear = (cell: Cell | undefined) => /^(19|20)\d\d$/.test(textOf(cell));

/** The row that names the columns: the first one about as wide as the table, or -1 when that is not one. */
function headerOf(rows: Cell[][]): number {
  const filled = (row: Cell[]) => row.filter(cell => !isBlank(cell));
  const width = Math.max(...rows.slice(0, 50).map(row => filled(row).length));
  if (width < 2) return -1;
  const at = rows.slice(0, 10).findIndex(row => filled(row).length >= Math.max(2, width * 0.7));
  if (at < 0) return -1;
  const names = filled(rows[at]).map(textOf);
  const named = rows[at].every(
    (cell, column) =>
      isBlank(cell) ||
      (typeof cell === 'string' && numberIn(cell) === null && !DATE.test(cell)) ||
      // A year names a column, unless there are years below it too.
      (isYear(cell) && !isYear(rows[at + 1]?.[column])),
  );
  return named && names.some(name => !isYear(name)) && new Set(names).size === names.length ? at : -1;
}

/** What the groups of a column are called: the month for a date, otherwise the cell itself. */
function groupsOf(rows: Cell[][], column: number): string[] | null {
  const seen = new Set<string>();
  const names: string[] = [];
  // A blank may be missing, or mean "as above". The sums would be wrong in one of the two.
  if (rows.some(row => isBlank(row[column]))) return null;
  const dated = rows.every(row => DATE.test(textOf(row[column])));
  for (const row of rows) {
    const text = textOf(row[column]);
    const date = dated && DATE.exec(text);
    const name = date ? `${date[1]}-${date[2].padStart(2, '0')}` : text;
    if (name.length > 60) return null;
    seen.add(name);
    if (seen.size > MOST_GROUPS) return null;
    names.push(name);
  }
  return seen.size > 1 && seen.size < rows.length ? names : null;
}

const isTotalLabel = (cell: Cell | undefined) =>
  typeof cell === 'string' && cell.length <= 40 && TOTAL_LABEL.test(cell.trim());

/**
 * The rows without the totals among them, or null when a row may be a total and nothing says so: a wrong
 * sum would be passed on as exact.
 */
function withoutTotals(rows: Cell[][], numeric: number[]): Cell[][] | null {
  const words = rows[0].map((_, column) => column).filter(column => !numeric.includes(column));
  const kept: Cell[][] = [];
  let whole = numeric.map(() => 0);
  let block = numeric.map(() => 0);
  let inBlock = 0;
  for (let at = 0; at < rows.length; at += 1) {
    const row = rows[at];
    if (row.some(isTotalLabel)) {
      block = numeric.map(() => 0);
      inBlock = 0;
    } else {
      const values = numeric.map(column => numberIn(row[column]));
      const adds = (sums: number[]) =>
        values.some(value => value) &&
        values.every((value, index) => value === null || Math.abs(value - sums[index]) <= Math.abs(value) * 1e-9);
      // Early rows add up by chance (1, 2, 3); the last row of a table is where a total stands.
      const enough = at === rows.length - 1 ? 2 : 3;
      if ((inBlock >= enough && adds(block)) || (kept.length >= enough && adds(whole))) return null;
      if (words.length > 0 && words.every(column => isBlank(row[column]))) return null;
      kept.push(row);
      whole = whole.map((sum, index) => sum + (values[index] ?? 0));
      block = block.map((sum, index) => sum + (values[index] ?? 0));
      inBlock += 1;
    }
  }
  return kept;
}

/**
 * Totals of every numeric column, also by each column with few different values, over all rows. A model
 * adds up long tables wrongly, and it does not see the rows past the limit at all.
 */
export function summaryOf(rows: Cell[][], hiddenRows = 0): string[] {
  const at = headerOf(rows);
  if (at < 0) return [];
  const width = Math.max(...rows.slice(at, at + 50).map(row => row.length));
  const header = Array.from({ length: width }, (_, column) => textOf(rows[at][column]));
  const below = rows.slice(at + 1).map(row => header.map((_, column) => row[column] ?? null));
  if (below.length < 3) return [];
  const columns = header.map((name, column) => ({ name, column }));
  const labelled = below.filter(row => !row.some(isTotalLabel));
  const cellsOf = (column: number) => labelled.map(row => row[column]).filter(cell => !isBlank(cell));
  const holdsNumbers = columns.filter(({ column }) => {
    const cells = cellsOf(column);
    return cells.length > 1 && cells.every(cell => numberIn(cell) !== null);
  });
  const data = withoutTotals(
    below,
    holdsNumbers.map(({ column }) => column),
  );
  if (!data || data.length < 3) return [];
  const numeric = holdsNumbers.filter(({ name }) => name && !NAMES_SOMETHING.test(name)).slice(0, MOST_NUMERIC);
  const mixed = columns.filter(({ name, column }) => {
    const cells = cellsOf(column);
    const numbers = cells.filter(cell => numberIn(cell) !== null).length;
    return name && !NAMES_SOMETHING.test(name) && numbers < cells.length && numbers > cells.length / 2;
  });
  const grouped = columns
    .filter(({ name, column }) => name && !holdsNumbers.some(item => item.column === column))
    .map(({ name, column }) => ({ name, groups: groupsOf(data, column) }))
    .filter((item): item is { name: string; groups: string[] } => item.groups !== null)
    .slice(0, MOST_GROUPED);

  const left = below.length - data.length;
  const notes = [
    `${data.length} data rows`,
    ...(left ? [`${left} total rows left out`] : []),
    ...(hiddenRows ? [`${hiddenRows} hidden rows not included`] : []),
  ];
  const lines = [
    `[worked out from all ${hiddenRows ? 'visible ' : ''}rows: ${notes.join(', ')}]`,
    ...numeric.map(({ name, column }) => {
      const values = data.map(row => numberIn(row[column])).filter((value): value is number => value !== null);
      let [sum, min, max] = [0, Infinity, -Infinity];
      values.forEach(value => {
        sum += value;
        min = Math.min(min, value);
        max = Math.max(max, value);
      });
      return `${name}: sum ${tidy(sum)}, average ${tidy(sum / values.length)}, min ${min}, max ${max}, ${
        values.length
      } values`;
    }),
  ];
  if (mixed.length) lines.push(`no totals, because some cells are not numbers: ${mixed.map(({ name }) => name).join(', ')}`);
  for (const { name, groups } of grouped) {
    const by = (amount: (row: Cell[]) => number) => {
      const sums = new Map<string, number>();
      groups.forEach((group, row) => sums.set(group, (sums.get(group) ?? 0) + amount(data[row])));
      return Array.from(sums)
        .map(([group, sum]) => `${group} ${tidy(sum)}`)
        .join('; ');
    };
    lines.push(`rows by ${name}: ${by(() => 1)}`);
    numeric.forEach(item => lines.push(`sum of ${item.name} by ${name}: ${by(row => numberIn(row[item.column]) ?? 0)}`));
  }
  let size = 0;
  const kept = lines.filter(line => {
    size += line.length + 1;
    return size <= LONGEST_SUMMARY;
  });
  return kept.length < lines.length ? [...kept, '[more sums were left out for their length]'] : kept;
}

/** A table as lines of cells with tabs between them, as many rows as fit, after what all rows add up to. */
export function tableText(source: Cell[][], limit: number, hiddenRows = 0): ReadText {
  const rows = source.filter(row => row.some(cell => textOf(cell) !== ''));
  const lines = rows.map(row =>
    row
      .map(cell =>
        cellText(cell ?? null)
          .replace(/\s+/g, ' ')
          .trim(),
      )
      .join('\t')
      .trimEnd(),
  );
  const whole = lines.join('\n');
  const summary = summaryOf(rows, hiddenRows);
  const head = summary.length ? `${summary.join('\n')}\n\n` : '';
  if (head.length + whole.length <= limit) return { text: head + whole, partial: false };
  // The summary goes first when even it does not leave room for rows.
  const kept = head.length < limit / 2 ? head : '';
  const room = limit - kept.length - 80;
  let size = 0;
  let count = 0;
  while (count < lines.length && size + lines[count].length + 1 <= room) {
    size += lines[count].length + 1;
    count += 1;
  }
  const note = `[only the beginning is given: rows 1 to ${count} of ${lines.length}]`;
  return { text: `${kept}${note}\n${lines.slice(0, count).join('\n')}`, partial: true };
}

/** Running text, cut at the limit with a note about it. */
export function plainText(source: string, limit: number): ReadText {
  const text = source.replace(/\r\n?/g, '\n').trim();
  if (text.length <= limit) return { text, partial: false };
  const note = `[only the beginning is given: ${limit} of ${text.length} characters]\n`;
  return { text: note + text.slice(0, limit - note.length).replace(/[\ud800-\udbff]$/, ''), partial: true };
}

/** The separator that most of the first lines have. A title line above the table may have another, or none. */
function separatorOf(text: string): string {
  const lines = text
    .slice(0, 20_000)
    .replace(/"[^"]*"/g, '')
    .split('\n')
    .slice(0, 20);
  const having = (mark: string) => lines.filter(line => line.includes(mark)).length;
  // Of two equal ones the comma loses: it is also in amounts and sentences.
  return ['\t', ';', ','].sort((a, b) => having(b) - having(a))[0];
}

/** The rows of a CSV or TSV file. */
export function csvRows(source: string, separator = separatorOf(source.replace(/\r\n?/g, '\n'))): string[][] {
  const text = source.replace(/\r\n?/g, '\n');
  const rows: string[][] = [[]];
  let cell = '';
  let quoted = false;
  const end = () => {
    rows[rows.length - 1].push(cell);
    cell = '';
  };
  for (let at = 0; at < text.length; at += 1) {
    const letter = text[at];
    if (quoted) {
      if (letter !== '"') cell += letter;
      else if (text[at + 1] === '"') {
        cell += '"';
        at += 1;
      } else quoted = false;
    } else if (letter === '"' && cell === '') quoted = true;
    else if (letter === separator) end();
    else if (letter === '\n') {
      end();
      rows.push([]);
    } else cell += letter;
  }
  end();
  return rows;
}
