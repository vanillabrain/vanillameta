/** One end of a reference such as $B$2. A whole column (B:B) has no row, a whole row (2:2) no column. From 1. */
type End = { column?: number; row?: number; fixedColumn: boolean; fixedRow: boolean };
export type Reference = { from: End; to: End; range: boolean };
type Axis = 'row' | 'column';

export const columnLetters = (column: number): string =>
  column > 26
    ? columnLetters(Math.floor((column - 1) / 26)) + columnLetters(((column - 1) % 26) + 1)
    : String.fromCharCode(64 + column);
const columnNumber = (letters: string) =>
  Array.from(letters.toUpperCase()).reduce((total, letter) => total * 26 + letter.charCodeAt(0) - 64, 0);

const CELL = String.raw`\$?[A-Z]{1,3}\$?[1-9]\d{0,6}`;
// Texts and names in quotes come first, so that nothing inside them is taken for a reference. LOG10( is a function.
const TOKENS = new RegExp(
  String.raw`"(?:[^"]|"")*"|'(?:[^']|'')*'|(?<![\w.$])(?:${CELL}(?::${CELL})?|\$?[A-Z]{1,3}:\$?[A-Z]{1,3}|\$?[1-9]\d{0,6}:\$?[1-9]\d{0,6})(?![\w.(])`,
  'gi',
);

function endOf(text: string): End {
  const [, fixedColumn, letters, fixedRow, digits] = /^(\$?)([A-Z]*)(\$?)(\d*)$/i.exec(text) as RegExpExecArray;
  // In $2 the sign belongs to the row.
  const onlyRow = !letters;
  return {
    column: letters ? columnNumber(letters) : undefined,
    row: digits ? Number(digits) : undefined,
    fixedColumn: !onlyRow && !!fixedColumn,
    fixedRow: onlyRow ? !!fixedColumn : !!fixedRow,
  };
}
const written = ({ column, row, fixedColumn, fixedRow }: End) =>
  (column ? (fixedColumn ? '$' : '') + columnLetters(column) : '') + (row ? (fixedRow ? '$' : '') + row : '');

/** The formula with every reference replaced. Null is for one whose cells are gone. */
export function mapReferences(formula: string, change: (reference: Reference) => Reference | null) {
  return formula.replace(TOKENS, token => {
    if (/^["']/.test(token)) return token;
    const [from, to = from] = token.split(':').map(endOf);
    const reference = { from, to, range: token.includes(':') };
    const next = change(reference);
    if (next === reference) return token;
    if (!next) return '#REF!';
    return reference.range ? `${written(next.from)}:${written(next.to)}` : written(next.from);
  });
}

/** The formula as it has to be written on another sheet. */
export const seenFrom = (formula: string, sheet: string) =>
  formula.replace(TOKENS, (token, at) => (/^["']/.test(token) || formula[at - 1] === '!' ? token : `${sheet}!${token}`));

export function referencesIn(formula: string): Reference[] {
  const found: Reference[] = [];
  mapReferences(formula, reference => {
    found.push(reference);
    return reference;
  });
  return found;
}

/** Someone may write B9:B2. */
export function span({ from, to }: Reference, axis: Axis): [number, number] | null {
  const [a, b] = [from[axis], to[axis]];
  return a && b ? [Math.min(a, b), Math.max(a, b)] : null;
}

/** The reference over other rows or columns, from the smaller to the larger. */
export const spanning = (reference: Reference, axis: Axis, [first, last]: [number, number]): Reference => {
  const turned = (reference.from[axis] ?? 0) > (reference.to[axis] ?? 0);
  return {
    ...reference,
    from: { ...reference.from, [axis]: turned ? last : first },
    to: { ...reference.to, [axis]: turned ? first : last },
  };
};
