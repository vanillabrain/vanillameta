import { Cell, cellText } from '../artifactDraft';

/** What the AI reads of a file. `partial`: the file has more than was sent. `hidden`: something in it was hidden, and left out. */
export type ReadText = { text: string; partial: boolean; hidden?: boolean };

/** The file holds more than a browser can take apart. */
export const TOO_MUCH_TEXT = new Error('Too much text');

/** Words that a total, an average or a highest value may stand under. The numbers have to agree before it counts as one. */
const TOTAL_WORD =
  '총\\s*합\\s*계|합\\s*계|총\\s*계|소\\s*계|누\\s*계|총합|계|요약|전체|전국|전사|평균|최고|최저|최대|최소|(?:sub|grand)?[\\s-]*totals?|sum|average|avg|max|min';
const MAYBE_TOTAL = new RegExp(`^(?:${TOTAL_WORD})(?=$|[\\s(:[])|(?:^|\\s)(?:${TOTAL_WORD})\\s*(?:[([].*)?:?$`, 'i');
/** Names nothing but a total. "Lump sum" or "Phone Max" may as well be a thing of its own. */
const ONLY_TOTAL = new RegExp(
  `^(?:${TOTAL_WORD})\\s*(?:[([:].*)?$|(?:합\\s*계|총\\s*계|소\\s*계|누\\s*계|totals?)\\s*(?:[([].*)?:?$`,
  'i',
);
const AVERAGE = /평균|average|avg/i;
const EXTREME = /최고|최저|최대|최소|max|min/i;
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

/** A year, or a date that Excel shows as a month. */
const isPeriod = (cell: Cell | undefined) => /^(19|20)\d\d$/.test(textOf(cell)) || DATE.test(textOf(cell));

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
      (typeof cell === 'string' && numberIn(cell) === null && !isPeriod(cell)) ||
      // A period names a column, unless there are periods below it too.
      (isPeriod(cell) && !isPeriod(rows[at + 1]?.[column])),
  );
  return named && names.some(name => !isPeriod(name)) && new Set(names).size === names.length ? at : -1;
}

/** What the groups of a column are called: the month for a date, otherwise the cell itself. */
function groupsOf(rows: Cell[][], column: number): string[] | null {
  const seen = new Set<string>();
  const names: string[] = [];
  // A blank may be missing, or mean "as above". The sums would be wrong in one of the two.
  if (rows.some(row => isBlank(row[column]) || /^[〃"]$/.test(textOf(row[column])))) return null;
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

const mayBeTotal = (cell: Cell | undefined) =>
  typeof cell === 'string' && cell.length <= 40 && MAYBE_TOTAL.test(cell.trim());

const near = (a: number, b: number, off = 1e-6) => Math.abs(a - b) <= Math.abs(a) * off;
const sumOf = (values: number[]) => values.reduce((all, value) => all + value, 0);

interface Figures {
  count: number;
  sum: number;
  min: number;
  max: number;
}

function figuresOf(values: number[]): Figures {
  let [sum, min, max] = [0, Infinity, -Infinity];
  values.forEach(value => {
    sum += value;
    min = Math.min(min, value);
    max = Math.max(max, value);
  });
  return { count: values.length, sum, min, max };
}

/** Whether a row with this label states what these figures come to. */
function agrees(label: string, value: number, { count, sum, min, max }: Figures): boolean {
  if (!count) return false;
  if (AVERAGE.test(label)) return near(value, sum / count, 0.01);
  if (EXTREME.test(label)) return value === min || value === max;
  return near(value, sum);
}

/** Whether a table is made of rows that each add up the rows right below them, as a division and its teams. */
function addsUpBelow(values: number[]): boolean {
  let at = 0;
  while (at < values.length) {
    let next = at + 1;
    let sum = 0;
    while (next < values.length && !(next - at > 2 && near(values[at], sum))) {
      sum += values[next];
      next += 1;
    }
    if (!values[at] || next - at < 3 || !near(values[at], sum)) return false;
    at = next;
  }
  return true;
}

/**
 * The rows without the totals among them. Null whenever a row looks like a total and its numbers do not
 * agree, or the other way round: a wrong sum would be worse than none.
 */
function withoutTotals(rows: Cell[][], numeric: number[], words: number[]): { data: Cell[][]; totals: string[] } | null {
  const maybe = rows.map(row => words.some(column => mayBeTotal(row[column])));
  const data = rows.filter((_, at) => !maybe[at]);
  const valuesOf = (from: Cell[][], column: number) =>
    from.map(row => numberIn(row[column])).filter((value): value is number => value !== null);
  const whole = numeric.map(column => valuesOf(data, column));
  const wholeFigures = whole.map(figuresOf);
  const totals: string[] = [];
  let confirmed = false;
  let doubtful = false;

  for (let at = 0; at < rows.length; at += 1) {
    if (maybe[at]) {
      const label = textOf(rows[at][words.find(column => mayBeTotal(rows[at][column])) as number]);
      let [from, to] = [at, at + 1];
      while (from > 0 && !maybe[from - 1]) from -= 1;
      while (to < rows.length && !maybe[to]) to += 1;
      const [above, below] = [rows.slice(from, at), rows.slice(at + 1, to)];
      const stated = numeric
        .map((column, index) => ({ column, index, value: numberIn(rows[at][column]) }))
        .filter((item): item is { column: number; index: number; value: number } => !!item.value);
      const ofAll = stated.some(({ value, index }) => agrees(label, value, wholeFigures[index]));
      const ofBlock = stated.some(({ value, column }) =>
        [above, below].some(block => agrees(label, value, figuresOf(valuesOf(block, column)))),
      );
      if (stated.length && !ofAll && !ofBlock) return null;
      const certain = ONLY_TOTAL.test(label.trim());
      confirmed = confirmed || (certain && ofAll && !EXTREME.test(label));
      doubtful = doubtful || !certain;
      totals.push(label);
    } else if (words.length && words.every(column => isBlank(rows[at][column]))) return null;
  }
  if (confirmed) return { data, totals };
  if (doubtful) return null;

  // Nothing confirms the sum, so a row that adds up others under a name of its own must not slip in.
  const hidesTotal = numeric.some((column, index) => {
    const values = whole[index];
    const sum = sumOf(values);
    const ends = [data[0], data[data.length - 1]].map(row => numberIn(row?.[column]));
    return values.length > 2 && (ends.some(value => value && near(value, sum - value)) || addsUpBelow(values));
  });
  return hidesTotal ? null : { data, totals };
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
  // A header of two rows: names merged over both, or groups of columns above their own names.
  if (header.some((name, column) => name && !isPeriod(name) && textOf(below[0][column]) === name)) return [];
  const plain = below.filter(row => !row.some(mayBeTotal));
  const cellsOf = (column: number) => plain.map(row => row[column]).filter(cell => !isBlank(cell));
  const holdsNumbers = columns.filter(({ column }) => {
    const cells = cellsOf(column);
    return cells.length > 1 && cells.every(cell => numberIn(cell) !== null);
  });
  if (holdsNumbers.some(({ name, column }) => !name && column > 0)) return [];
  const numeric = holdsNumbers.filter(({ name }) => name && !NAMES_SOMETHING.test(name));
  const found = withoutTotals(
    below,
    numeric.map(({ column }) => column),
    columns.filter(item => !holdsNumbers.includes(item)).map(({ column }) => column),
  );
  if (!found || found.data.length < 3) return [];
  const { data, totals } = found;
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

  const notes = [
    `${data.length} data rows`,
    ...(totals.length
      ? [`left out as totals: ${totals.slice(0, 5).join(', ')}${totals.length > 5 ? ` and ${totals.length - 5} more` : ''}`]
      : []),
    ...(hiddenRows ? [`${hiddenRows} hidden rows not included`] : []),
  ];
  const lines = [
    `[worked out from all ${hiddenRows ? 'visible ' : ''}rows: ${notes.join(', ')}]`,
    ...numeric.slice(0, MOST_NUMERIC).map(({ name, column }) => {
      const values = data.map(row => numberIn(row[column])).filter((value): value is number => value !== null);
      const { sum, min, max } = figuresOf(values);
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
    numeric
      .slice(0, MOST_NUMERIC)
      .forEach(item => lines.push(`sum of ${item.name} by ${name}: ${by(row => numberIn(row[item.column]) ?? 0)}`));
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
