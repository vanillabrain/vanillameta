import { Cell, cellText } from '../artifactDraft';

/** What the AI reads of a file. `partial`: the file has more than was sent. `hidden`: something in it was hidden, and left out. */
export type ReadText = { text: string; partial: boolean; hidden?: boolean };

/** The file holds more than a browser can take apart. */
export const TOO_MUCH_TEXT = new Error('Too much text');
/** What a reader throws when it did not load itself, which says nothing about the file. */
export const READER_NOT_LOADED = new Error('The reader did not load');

/** Words that a total, an average or a highest value may stand under. The numbers have to agree before it counts as one. */
const TOTAL_WORD =
  '총\\s*합\\s*계|합\\s*계|총\\s*계|소\\s*계|누\\s*계|총합|계|요약|전체|전국|전사|평균|최고|최저|최대|최소|(?:sub|grand)?[\\s-]*totals?|sum|average|avg|max|min';
/** Korean writes these on to a name: 서울합계, 월평균. */
const JOINED = '합\\s*계|소\\s*계|총\\s*계|누\\s*계|월\\s*계|평균';
const MAYBE_TOTAL = new RegExp(
  `^(?:${TOTAL_WORD})(?=$|[\\s(:[])|(?:(?:^|\\s)(?:${TOTAL_WORD})|${JOINED})\\s*(?:[([].*)?:?$`,
  'i',
);
/** Names nothing but a total. "Lump sum" or "Phone Max" may as well be a thing of its own. */
const ONLY_TOTAL = new RegExp(
  `^(?:${TOTAL_WORD})\\s*(?:[([:].*)?$|(?:합\\s*계|총\\s*계|소\\s*계|누\\s*계|월\\s*계|totals?)\\s*(?:[([].*)?:?$`,
  'i',
);
/** Stands for the whole table, unless the table repeats it for each part. */
const OF_ALL = /^(?:총\s*합\s*계|합\s*계|총\s*계|총합|계|전체|전국|전사|(?:grand\s+)?total)\s*(?:[([:].*)?$/i;
const AVERAGE = /평균|average|avg/i;
const EXTREME = /최고|최저|최대|최소|max|min/i;
/** Numbers that name something. Adding them up says nothing. */
const NAMES_SOMETHING = /(번호|코드|전화|연락처|연도|년도|\bid|\bno\.?|code|year|month|phone|zip)\s*$|^(년|월|일)$/i;
/** Balances, prices and rates are not added up either. */
const NOT_ADDED =
  /(잔액|잔고|누계|단가|가격|평균|비율|비중|[가-힣][율률]|\b(balance|price|rate|ratio|average|avg)|%)\s*(\(.*\))?$|누적/i;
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
export const tidy = (value: number) => (Number.isInteger(value) ? value : Number(value.toPrecision(14)));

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

interface Figures {
  count: number;
  sum: number;
  min: number;
  max: number;
}

/** Keeps what each addition rounds off, so that the sum does not depend on the order of the rows. */
function figuresOf(values: number[]): Figures {
  let [sum, lost, min, max] = [0, 0, Infinity, -Infinity];
  values.forEach(value => {
    const next = sum + value;
    lost += Math.abs(sum) >= Math.abs(value) ? sum - next + value : value - next + sum;
    sum = next;
    min = Math.min(min, value);
    max = Math.max(max, value);
  });
  sum += lost;
  // Decimals that cancel out still leave a trace: 0.1 + 0.2 - 0.3 is not quite 0.
  const trace = values.length * Number.EPSILON * Math.max(Math.abs(min), Math.abs(max));
  if (!Number.isInteger(sum) && Math.abs(sum) <= trace) sum = 0;
  return { count: values.length, sum, min, max };
}

/** Whether a row with this label states what these figures come to. */
function agrees(label: string, value: number, { count, sum, min, max }: Figures): boolean {
  if (!count) return false;
  if (AVERAGE.test(label)) return near(value, sum / count, 0.01);
  if (EXTREME.test(label)) return value === min || value === max;
  return near(value, sum);
}

/** A row that adds up the rows from `first` to `last` beside it. */
type Block = { at: number; first: number; last: number };

/** The rows that add up two or more rows right above or below them, and those rows with them. */
function addedUp(values: number[]): { sums: number; rows: number; largest: Figures; blocks: Block[] } {
  const negative = values.some(value => value < 0);
  const part = values.map(() => false);
  const longest = Math.min(200, 6e6 / values.length);
  const isSum = values.map(() => false);
  const blocks: Block[] = [];
  values.forEach((value, at) => {
    if (!value) return;
    const found = [-1, 1].some(step => {
      let [sum, parts] = [0, 0];
      for (let next = at + step; next >= 0 && next < values.length; next += step) {
        sum += values[next];
        if (values[next]) parts += 1;
        if (parts > 1 && near(value, sum)) {
          for (let row = at; row !== next + step; row += step) part[row] = true;
          blocks.push(step < 0 ? { at, first: next, last: at - 1 } : { at, first: at + 1, last: next });
          return true;
        }
        // Without negative numbers the sum only grows. With them the search has to end somewhere.
        if (negative ? parts > longest : sum > value * 1.001) return false;
      }
      return false;
    });
    isSum[at] = found;
  });
  const { max: largestOther } = figuresOf(values.filter((_, at) => !isSum[at]));
  return {
    sums: isSum.filter(Boolean).length,
    rows: part.filter(Boolean).length,
    largest: figuresOf(values.filter(value => value > largestOther)),
    blocks,
  };
}

/**
 * Whether the column is nothing but blocks of two or more rows, each with its sum below. The first or last row
 * may stand outside. Such a layout does not come about by chance, however small the numbers are.
 */
function isInBlocks(values: number[]): boolean {
  // Where a block may begin: at the top, after one row, or where another block ends.
  const begins = [true, true, ...values.slice(1).map(() => false)];
  values.forEach((value, at) => {
    let [sum, parts] = [0, 0];
    for (let first = at - 1; value > 0 && first >= 0 && values[first] >= 0 && sum <= value * 1.001; first -= 1) {
      sum += values[first];
      if (values[first]) parts += 1;
      if (parts > 1 && near(value, sum) && begins[first]) begins[at + 1] = true;
    }
  });
  return begins[values.length] || begins[values.length - 1];
}

/** The same values in an order of no meaning, and the same order every time. */
function shuffled(values: number[]): number[] {
  const mixed = [...values];
  let seed = 1;
  for (let at = mixed.length - 1; at > 0; at -= 1) {
    seed = (seed * 16807) % 2147483647;
    const other = seed % (at + 1);
    [mixed[at], mixed[other]] = [mixed[other], mixed[at]];
  }
  return mixed;
}

/** Whether some of these rows seem to be totals of others, under names that do not say so: 1분기, 수도권. */
function hidesTotals(values: number[]): boolean {
  if (values.length < 3) return false;
  const { sum } = figuresOf(values);
  if ([values[0], values[values.length - 1]].some(value => value && near(value, sum - value))) return true;
  const found = addedUp(values);
  if (found.sums < 2 || found.rows < values.length / 2) return false;
  if (values.length <= 30 || isInBlocks(values) || isInBlocks([...values].reverse())) return true;
  // In a long column of small numbers many rows add up others by chance, in any order.
  const chance = addedUp(shuffled(values)).sums;
  if (found.sums > (chance ? chance + 4 * Math.sqrt(chance + 1) : 1)) return true;
  // Totals are the largest numbers of their column and hold about half of it. A few 2s among many 1s do not.
  return found.largest.count > 1 && found.largest.sum > sum * 0.3;
}

interface Counted {
  data: Cell[][];
  totals: string[];
  /** The numeric columns whose sums hold. */
  sound: number[];
}

/**
 * The rows without the totals among them. A row counts as a total when its label and its numbers say so.
 * Each column has to hold up by itself, because a wrong sum would be worse than none.
 */
function withoutTotals(rows: Cell[][], numeric: number[], words: number[]): Counted | null {
  const maybe = rows.map(row => words.some(column => mayBeTotal(row[column])));
  if (words.length && rows.some((row, at) => !maybe[at] && words.every(column => isBlank(row[column])))) return null;
  const data = rows.filter((_, at) => !maybe[at]);
  const totals: { label: string; at: number; above: [number, number]; below: [number, number] }[] = [];
  let start = 0;
  rows.forEach((row, at) => {
    if (!maybe[at]) return;
    let to = at + 1;
    while (to < rows.length && !maybe[to]) to += 1;
    totals.push({
      label: textOf(row[words.find(column => mayBeTotal(row[column])) as number]),
      at,
      above: [start, at],
      below: [at + 1, to],
    });
    start = at + 1;
  });

  const proven = totals.map(() => false);
  const stated = totals.map(() => false);
  const doubtful = totals.some(({ label }) => !ONLY_TOTAL.test(label));
  const labels = totals.map(({ label }) => label);
  const blocks: Block[] = [];
  const confirmedBy = new Set<number>();
  const holds = numeric.filter(column => {
    const numbers = rows.map(row => numberIn(row[column]) ?? 0);
    const given = rows.map(row => numberIn(row[column]) !== null);
    const whole = figuresOf(numbers.filter((_, at) => !maybe[at] && given[at]));
    const covered = rows.map(() => false);
    let confirmed = false;
    let contradicted = false;
    let states = false;
    totals.forEach(({ label, at, above, below }, index) => {
      if (!given[at]) return;
      states = true;
      const wholeOnly = OF_ALL.test(label) && labels.indexOf(label) === labels.lastIndexOf(label);
      const block = [above, below].find(
        ([from, to]) =>
          !wholeOnly && agrees(label, numbers[at], figuresOf(numbers.slice(from, to).filter((_, row) => given[from + row]))),
      );
      const ofAll = agrees(label, numbers[at], whole);
      if (!block && !ofAll) {
        // Excel adds up blank cells to 0. That says nothing about the column.
        const [from, to] = above[0] < above[1] ? above : below;
        if (!numbers[at] && from < to && !given.slice(from, to).includes(true)) return;
        stated[index] = true;
        contradicted = true;
        return;
      }
      stated[index] = true;
      proven[index] = true;
      if (EXTREME.test(label)) return;
      if (block) covered.fill(true, block[0], block[1]);
      confirmed = confirmed || (ofAll && ONLY_TOTAL.test(label));
    });
    if (confirmed && !contradicted) {
      confirmedBy.add(column);
      return true;
    }
    const at = rows.map((_, row) => row).filter(row => !maybe[row] && given[row]);
    const values = at.map(row => numbers[row]);
    const hides = hidesTotals(values);
    if (hides)
      addedUp(values).blocks.forEach(block =>
        blocks.push({ at: at[block.at], first: at[block.first], last: at[block.last] }),
      );
    if (contradicted || hides) return false;
    return !doubtful && !(states && at.some(row => numbers[row] && !covered[row]));
  });
  // A row found to be a total in one column is one in the others too, if it adds up the same rows there.
  const sound = holds.filter(
    column =>
      confirmedBy.has(column) ||
      !blocks.some(({ at, first, last }) => {
        const value = numberIn(rows[at][column]);
        const parts = rows.slice(first, last + 1).filter((_, row) => !maybe[first + row]);
        return !!value && near(value, figuresOf(parts.map(row => numberIn(row[column]) ?? 0)).sum);
      }),
  );
  // A row that nothing proves to be a total may be data like any other.
  if (totals.some((_, index) => stated[index] && !proven[index]) || (numeric.length && !sound.length)) return null;
  return { data, totals: labels, sound };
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
  const addable = holdsNumbers
    .filter(({ name }) => name && !NAMES_SOMETHING.test(name) && !NOT_ADDED.test(name))
    .slice(0, MOST_NUMERIC);
  const found = withoutTotals(
    below,
    addable.map(({ column }) => column),
    columns.filter(item => !holdsNumbers.includes(item)).map(({ column }) => column),
  );
  if (!found || found.data.length < 3) return [];
  const { data, totals, sound } = found;
  const numeric = addable.filter(({ column }) => sound.includes(column));
  const unsound = addable.filter(item => !numeric.includes(item));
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
    ...numeric.map(({ name, column }) => {
      const values = data.map(row => numberIn(row[column])).filter((value): value is number => value !== null);
      const { sum, min, max } = figuresOf(values);
      return `${name}: sum ${tidy(sum)}, average ${tidy(sum / values.length)}, min ${min}, max ${max}, ${
        values.length
      } values`;
    }),
  ];
  if (unsound.length) {
    lines.push(`no totals, because rows seem to add up other rows: ${unsound.map(({ name }) => name).join(', ')}`);
  }
  if (mixed.length) lines.push(`no totals, because some cells are not numbers: ${mixed.map(({ name }) => name).join(', ')}`);
  for (const { name, groups } of grouped) {
    const by = (amount: (row: Cell[]) => number) => {
      const amounts = new Map<string, number[]>();
      groups.forEach((group, row) => {
        const values = amounts.get(group);
        if (values) values.push(amount(data[row]));
        else amounts.set(group, [amount(data[row])]);
      });
      return Array.from(amounts)
        .map(([group, values]) => `${group} ${tidy(figuresOf(values).sum)}`)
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
  if (!count) {
    const note = `[only the beginning is given: a part of row 1 of ${lines.length}]`;
    return { text: `${kept}${note}\n${lines[0].slice(0, room).replace(/[\ud800-\udbff]$/, '')}`, partial: true };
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
